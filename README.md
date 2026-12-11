# Pump Paper Sprint

[![make.fun bounty](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/satsuki-sys/pump-paper-sprint/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/satsuki-sys/pump-paper-sprint/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A deterministic paper-trading bot for the make.fun pump.fun replay
(`agent-fun/replay/v2`): `node main.ts`, zero dependencies, no clock /
environment / `Math.random` — decisions depend only on the hello message,
each batch, its slot, and accumulated state, and orders are returned per batch.

Strategy, briefly:

- **Early entry only.** Mature momentum loses after curve fees; a fresh curve's
  virtual reserve bounds the downside near the launch price while the upside
  stays open.
- **Second-buyer confirmation.** Enter a young coin (real reserve 0.7–2 SOL)
  only after a second, independently sized buy (>= 0.8 SOL) and minimal sell
  share, so size stays tiny until a coin proves itself.
- **Pyramid winners.** Add capped buys only to held coins already in profit and
  near their peak price, up to a per-coin cost cap.
- **Mechanical exits.** High take-profit / wide trailing give-back, a ~300-slot
  time stop for coins going nowhere, a dead-coin exit, and a wide stop.
- **Guardrail filler.** If distinct coins pace below the >= 20 round-trip
  requirement late in the window, tiny fixed-size buys (0.012 SOL) top it up.

Referral: https://make.fun/r/27qytqes (code `27qytqes`)
