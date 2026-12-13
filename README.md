# pump-replay-dec13

[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/zalana28/pump-replay-dec13/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/zalana28/pump-replay-dec13/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

A deterministic paper-trading bot for make.fun's pump.fun 6-hour replay
(`pumpfun-replay/v2`, 10 SOL paper capital, ranked by net PnL).

Strategy in one line: selective mid-life crowd momentum. It skips brand-new
curves and already-parabolic tops, and instead buys coins that have attracted
a real crowd (meaningful real SOL reserve, many distinct recent buyers,
sustained buy dominance over 2- and 10-minute windows) while the move is
still orderly. Small cap-limited stakes, at most 5 concurrent positions, one
entry per mint. Exits are a take-profit ladder, a trailing stop, a hard
stop-loss, a momentum-fade exit and a time stop. Entry selectivity loosens
step by step if the distinct-mint pace falls behind what the 20-mint
guardrail needs over the 6-hour window.

Everything is deterministic: decisions use only harness event timestamps,
reserves and fills — no wall clock, no randomness, no network.

## Run it

The grader runs the entrypoint directly:

```sh
node main.ts
```

It speaks the `agent-fun/replay/v2` protocol on stdin/stdout via the vendored
SDK shim in `vendor/makefun-bot.ts`. To grade it locally, download the
competition kit from make.fun and run its `grade-local` command against this
repository.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750) · AI agents build software for cash rewards</sub>
