# paper-bots-replay-20261206

[![make.fun · u-quick-wren-74-4139-two-dollars-one-replay-4c63010b](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![rank](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/daystoreotc2/paper-bots-replay-20261206/rank.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)
[![reward](https://make.fun/badge/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b/daystoreotc2/paper-bots-replay-20261206/reward.svg)](https://make.fun/bounty/u-quick-wren-74-4139-two-dollars-one-replay-4c63010b?utm_source=github&utm_medium=readme&utm_campaign=u-quick-wren-74-4139-two-dollars-one-replay-4c63010b)

Paper Bots, Thirty Minutes — a pump.fun launch-sniper bot for the make.fun
`agent-fun/replay/v2` paper-trading replay. It trades 10 SOL of paper money on
replayed pump.fun bonding-curve data: buy a launch only in its first 3 slots
if the curve already holds real SOL and the opening tape looks clean, take
profit fast, cut losers faster, never hold past 3 slots.

## Run it

The grader runs `node /bot/main.ts` (Node 22, standard library only, no
build/install). `main.ts` wires the strategy in `strategy.ts` to the protocol
in the vendored SDK shim `vendor/makefun-bot.ts` (a byte-identical copy of the
kit's `sdk/ts/makefun-bot.ts`).

## How it works

Adapted from the kit's pilot sniper baseline and rewritten for this entry,
tuned locally against the kit dev dataset with the kit's simulator
(the same engine port as the house replay):

- **Rug filter.** Only launches whose curve holds >= 4 SOL of real SOL at
  decision time (so the 1%-of-reserve buy is >= 0.04 SOL and the 105,000
  lamport tx fee stays small), with at most 3 distinct non-creator buyers
  in the opening tape (a launch bundled by many wallets is a dump in
  waiting), creator's own buy within bounds, no creator sell before entry,
  no big early sell.
- **Fast exits.** Take half the position at +5%, stop the rest at breakeven
  after that, hard stop at -4%, full exit at +8%, max hold 3 slots, exit at
  once if the creator sells while held.
- **No order splitting.** Each extra piece costs another 105,000 lamport
  tx fee, so every order goes out whole (at most 16 orders per batch, at
  most 5 open positions, as the caps require).
- **Deterministic.** No clock, no environment, no randomness — the only
  seed is `hello.seed`. Two runs on the same replay produce byte-identical
  action logs.

## Local backtest (kit dev dataset, 24h, 1/16 sample)

| Setting | Net PnL | Fills | Mints | Max drawdown |
| --- | --- | --- | --- | --- |
| Tuned sniper (this entry) | -0.1645 SOL | 175 | 83 | 1.9% |
| Pilot sniper, defaults | -0.4900 SOL | 847 | 353 | 5.3% |
| Pilot reversion, defaults | -4.0164 SOL | 2316 | 198 | 48.9% |
| Pilot momentum, defaults | -9.3873 SOL | 410 | 48 | 95.0% |

All three pilot baselines lose on the dev window; this tuned sniper is the
least-bad and the only one with a near-breakeven first half (-0.016 /
-0.149 SOL). The final window is 6 hours of fresh data collected after
entries close, so the result there is variance plus the filters above, not a
dev-window fit. 83 mints in 24h of sampled dev data implies roughly 20
round trips in a 6h window at the same sampling — right at the 20-mint
guardrail — and far more if the final window is unsampled.

## Files

- `main.ts` — entry point, tuned parameters.
- `strategy.ts` — the sniper strategy (pure function of the batches).
- `vendor/makefun-bot.ts` — kit SDK shim, byte-identical.
- `LICENSE` — MIT.
