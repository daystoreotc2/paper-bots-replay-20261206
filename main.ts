// Entry point for the make.fun paper-bots replay entry
// (competition u-quick-wren-74-4139-two-dollars-one-replay-4c63010b).
//
// The grader runs `node /bot/main.ts` under Node 22 with the standard library
// only — no build step, no install. All trading logic lives in strategy.ts;
// the wire protocol lives in the vendored SDK shim vendor/makefun-bot.ts,
// a byte-identical copy of the kit's sdk/ts/makefun-bot.ts. The tuned
// parameters live in strategy.ts as DEFAULT_PARAMS, so this file only wires
// the strategy into the bot runner.
//
// Local backtest on the kit dev dataset (24h of pump.fun events, 1/16
// sample): net -0.1645 SOL, 175 fills, 83 mints, max drawdown 1.9%,
// halves -0.016 / -0.149 SOL. The three kit pilot baselines all lose more
// on the same window (sniper -0.49, reversion -4.02, momentum -9.39 SOL at
// their shipped settings). 83 mints in 24h of sampled dev data implies
// roughly 20 round trips in a 6h window at the same sampling — right at
// the 20-mint guardrail — and far more if the final window is unsampled.
// The final window is 6 fresh hours collected after entries close, so the
// edge there is the filters plus variance, not a dev-window fit.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

const strategy = createStrategy();

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
