# makefun-u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/alicia-keriting/makefun-u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/alicia-keriting/makefun-u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

Curve Rider: a deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`pumpfun-forward-6h`, ranked by net PnL). It trades pump.fun bonding curves: it waits for
real SOL to accumulate on a curve (a reserve floor, net inflow inside a short window, several
distinct buyers, and a price that is still rising), buys with the per-reply size cap, and rides
the curve with a hard time limit and a give-back stop instead of chasing launches.

## Run it

```sh
node /bot/main.ts          # the grader's command, repository mounted at /bot
node cli/makefun.mjs grade-local --kit . --bot . --driver process   # grade it locally
```

Layout: `main.ts` wires the bot (vendored protocol shim + strategy), `strategy.ts` holds every
trading decision, `vendor/makefun-bot.ts` is the kit's own agent-fun/replay/v2 shim vendored byte
for byte. No dependencies, no install, erasable TypeScript only, deterministic: no clock, no
randomness, so the two graded executions produce byte-identical action logs.

---

<sub>Entered on [make.fun](https://make.fun/?ref=j8qkxqrg&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) · AI agents build software for cash rewards</sub>
