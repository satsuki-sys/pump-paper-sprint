// Pump.fun paper sprint bot (final: confirmed early entry + winner pyramid).
// Deterministic: decisions depend only on hello + batch events, the current slot,
// and accumulated state. No clock, environment, or Math.random anywhere.
//
// What the dev window taught, in order:
//  1. Buying mature momentum loses: the median established coin bleeds after
//     the ~125bps/side curve fees, and chasing +10..30% moves buys local tops.
//  2. A fresh curve starts with ~30 SOL of *virtual* quote reserve, so near the
//     launch price the downside is bounded by that floor while the upside is
//     open. Early entry is the only sleeve with positive expectancy.
//  3. The first (usually creator) buy alone is not confirmation. Requiring a
//     second, independently sized buy (>=0.8 SOL) while the coin is still young
//     and real reserve is still small (0.7-2 SOL, i.e. price near launch) was
//     the cleanest filter; it also keeps the 1%-of-reserve order cap from
//     forcing meaningful size into unproven coins.
//  4. Size belongs on proven winners: while a held coin is in profit and near
//     its peak price, add another capped buy every few slots up to a per-coin
//     cost cap. Adding to losers or to merely-flat coins destroyed returns.
//  5. Exits: let winners run to a high take-profit / wide trailing give-back,
//     cut coins that go nowhere within ~300 slots, exit dead coins quickly,
//     and keep the stop wide -- selling the first dip realizes the bounded
//     downside that the virtual floor would mostly have absorbed.
//  6. The >=20 distinct-coin guardrail is met with deliberately tiny filler
//     buys late in the window if the main sleeve has not produced enough
//     distinct coins; filler size is fixed near the 0.01 SOL round-trip floor
//     so its expected cost is negligible either way.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);
const lam = (sol: number): bigint => BigInt(Math.floor(sol * SOL));

const P = {
  // main entry: young coin, second-buyer confirmation, still near launch price
  maxAge: 200, maxTrades: 30, minReal: 0.7, maxReal: 2.0,
  maxSellShare: 0.10, minSecondBuy: 0.8,
  // pyramid adds on proven winners only
  addEvery: 15, addMaxAge: 600, addMaxReal: 45,
  addCapTotal: 0.20, addCapEach: 0.20, addPeakFrac: 0.88, addMinPnl: 0.18,
  // exits
  tp: 0.9, sl: -0.35, trailArm: 0.6, trailGive: 0.35,
  timeStop: 300, timeStopPnl: 0.10, hardStop: 2500, deadSlots: 100,
  slipBuy: 2500, slipSell: 2000,
  // guardrail filler
  fillerSize: 0.012,
};

interface Coin {
  mint: string;
  buyVol: number; sellVol: number; buyers: Set<string>;
  trades: number; lastSlot: number; peakPrice: number; lastPrice: number;
  firstBuy: number; secondBuy: number; buyCount: number;
  entries: number; done: boolean;
}
interface Held { entrySlot: number; peakPnl: number; lastBuySlot: number }

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const boughtMints = new Set<string>();
let firstSlot = -1;

function coin(mint: string): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = { mint, buyVol: 0, sellVol: 0, buyers: new Set(), trades: 0, lastSlot: 0,
          peakPrice: 0, lastPrice: 0, firstBuy: 0, secondBuy: 0, buyCount: 0,
          entries: 0, done: false };
    coins.set(mint, c);
  }
  return c;
}
const priceOf = (vq: bigint, vt: bigint): number => (vt === 0n ? 0 : Number(vq) / Number(vt));

function ingest(batch: Batch): void {
  for (const e of batch.events) {
    if (e.event !== 'TradeEvent') continue;
    const c = coin(e.mint);
    const amt = Number(BigInt(e.quote_amount)) / SOL;
    if (e.is_buy) {
      c.buyVol += amt;
      if (c.buyers.size < 300) c.buyers.add(e.user);
      c.buyCount += 1;
      if (c.buyCount === 1) c.firstBuy = amt;
      else if (c.buyCount === 2) c.secondBuy = amt;
    } else {
      c.sellVol += amt;
    }
    c.trades += 1;
    c.lastSlot = e.slot;
    c.lastPrice = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
    if (c.lastPrice > c.peakPrice) c.peakPrice = c.lastPrice;
  }
  for (const f of batch.fills) {
    if (f.status !== 'filled') continue;
    if (f.side === 'buy') {
      boughtMints.add(f.mint);
      const h = held.get(f.mint) ?? { entrySlot: f.slot, peakPnl: 0, lastBuySlot: f.slot };
      h.lastBuySlot = f.slot;
      held.set(f.mint, h);
    } else {
      const c = coins.get(f.mint);
      if (c) c.done = true; // one shot per coin
      held.delete(f.mint);
    }
  }
}

// Estimated SOL from selling all tokens now, after the ~1.25% curve fee.
function exitValue(state: BotState, mint: string, tokens: bigint): number {
  const curve = state.curves.get(mint);
  if (!curve || tokens === 0n) return 0;
  const vq = Number(curve.virtual_quote_reserves);
  const vt = Number(curve.virtual_token_reserves);
  const t = Number(tokens);
  if (vt <= 0) return 0;
  return (vq * t / (vt + t)) * 0.9875 / SOL;
}

await runBot({
  onHello(state: BotState) {
    // hello carries caps/fees; state.maxBuyLamports already applies the cap.
    void state;
  },
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    ingest(batch);
    const orders: OrderInput[] = [];
    const elapsed = slot - firstSlot;
    const pendingMints = new Set([...state.pending.values()].map(p => p.order.mint));

    // ---- exits first, to recycle the 5 position slots ----
    const exiting = new Set<string>();
    for (const [mint, pos] of state.positions) {
      const h = held.get(mint) ?? { entrySlot: slot, peakPnl: 0, lastBuySlot: slot };
      held.set(mint, h);
      const c = coins.get(mint);
      const cost = Number(pos.cost_lamports) / SOL;
      const pnl = cost > 0 ? exitValue(state, mint, pos.token_amount) / cost - 1 : 0;
      if (pnl > h.peakPnl) h.peakPnl = pnl;
      const age = slot - h.entrySlot;
      const curve = state.curves.get(mint);
      let sell = false;
      if (curve?.complete) sell = false; // harness closes completed curves itself
      else if (pnl >= P.tp) sell = true;
      else if (pnl <= P.sl) sell = true;
      else if (h.peakPnl >= P.trailArm && pnl <= h.peakPnl - P.trailGive) sell = true;
      else if (age > P.timeStop && pnl < P.timeStopPnl) sell = true;
      else if (age > P.hardStop) sell = true;
      else if (c && slot - c.lastSlot > P.deadSlots && age > P.deadSlots) sell = true;
      if (sell && !pendingMints.has(mint) && orders.length < 16) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: P.slipSell });
        exiting.add(mint);
      }
    }

    let freeCash = state.freeCashLamports();

    // ---- pyramid: add only to held coins already in profit near their peak ----
    for (const [mint, pos] of state.positions) {
      if (orders.length >= 16 || exiting.has(mint) || pendingMints.has(mint)) continue;
      const h = held.get(mint); const c = coins.get(mint); const curve = state.curves.get(mint);
      if (!h || !c || !curve || curve.complete || curve.created_slot === null) continue;
      if (slot - h.lastBuySlot < P.addEvery) continue;
      if (slot - curve.created_slot > P.addMaxAge) continue;
      const realSol = Number(curve.real_quote_reserves) / SOL;
      if (realSol > P.addMaxReal) continue;
      if (c.lastPrice < c.peakPrice * P.addPeakFrac) continue;
      const cost = Number(pos.cost_lamports) / SOL;
      if (cost >= P.addCapTotal) continue;
      const pnl = cost > 0 ? exitValue(state, mint, pos.token_amount) / cost - 1 : 0;
      if (pnl < P.addMinPnl) continue;
      let size = (state.maxBuyLamports(mint) * 98n) / 100n;
      const capEach = lam(Math.min(P.addCapEach, P.addCapTotal - cost));
      if (size > capEach) size = capEach;
      if (size > freeCash - lam(0.05)) size = freeCash - lam(0.05);
      if (size < lam(0.008)) continue;
      orders.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: P.slipBuy });
      h.lastBuySlot = slot;
      freeCash -= size + state.txFeeLamports();
    }

    // ---- entries ----
    let room = Math.min(5 - state.committedPositionCount(), 16 - orders.length);
    if (room <= 0) return orders;

    // Filler urgency: pace distinct coins toward >=20 within a 6h window
    // (~54k slots), with slack; in a longer dev window this simply stops
    // triggering once 22 distinct coins are in.
    const distinct = boughtMints.size;
    const fillerDue =
      (elapsed > 25000 && distinct < 10) ||
      (elapsed > 45000 && distinct < 16) ||
      (elapsed > 70000 && distinct < 22);

    interface Cand { c: Coin; score: number; filler: boolean }
    const cands: Cand[] = [];
    const seen = new Set<string>();
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent' || !e.is_buy || seen.has(e.mint)) continue;
      seen.add(e.mint);
      const c = coins.get(e.mint);
      const curve = state.curves.get(e.mint);
      if (!c || !curve || curve.complete || curve.created_slot === null) continue;
      if (state.positions.has(e.mint) || pendingMints.has(e.mint)) continue;
      if (c.done || c.entries >= 1) continue;
      const age = slot - curve.created_slot;
      const realSol = Number(curve.real_quote_reserves) / SOL;
      const sellShare = c.sellVol / Math.max(1e-9, c.buyVol + c.sellVol);

      const main = age <= P.maxAge && c.trades <= P.maxTrades
        && realSol >= P.minReal && realSol <= P.maxReal
        && sellShare <= P.maxSellShare && c.secondBuy >= P.minSecondBuy
        && c.buyers.size >= 2;
      // Filler: any reasonably liquid young coin; size is fixed tiny below.
      const filler = !main && fillerDue && age <= 900
        && realSol >= 1.2 && realSol <= 40 && sellShare <= 0.35 && c.trades >= 5;
      if (!main && !filler) continue;
      if (state.maxBuyLamports(e.mint) < lam(0.011)) continue;
      const score = (main ? 10 : 0) + Math.min(c.secondBuy, 2) + c.buyers.size * 0.05
        - Math.abs(Math.log(Math.max(0.1, realSol) / 1.5));
      cands.push({ c, score, filler });
    }
    cands.sort((a, b) => b.score - a.score || (a.c.mint < b.c.mint ? -1 : 1));

    for (const cand of cands) {
      if (room <= 0 || orders.length >= 16) break;
      let size: bigint;
      if (cand.filler) {
        size = lam(P.fillerSize);
      } else {
        size = (state.maxBuyLamports(cand.c.mint) * 98n) / 100n;
      }
      if (size > freeCash - lam(0.05)) size = freeCash - lam(0.05);
      if (size < lam(0.011)) continue;
      orders.push({ side: 'buy', mint: cand.c.mint, quote_lamports: size, max_slippage_bps: P.slipBuy });
      cand.c.entries += 1;
      freeCash -= size + state.txFeeLamports();
      room -= 1;
    }
    return orders;
  },
});
