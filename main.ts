// Curve Rider, the entrypoint for the make.fun pump.fun paper sprint
// (agent-fun/replay/v2). The grader runs this file as `node /bot/main.ts` with
// the repository mounted at /bot, so it imports the vendored protocol shim that
// sits beside it and hands the whole run to the strategy in strategy.ts.
//
// The build: main.ts holds the bot's wiring (this file) and strategy.ts holds
// every trading decision; vendor/makefun-bot.ts is the kit's own protocol shim,
// vendored byte for byte so the entry carries no dependency outside the
// repository. No network, no install, erasable TypeScript only.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
