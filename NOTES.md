# Notes — pump-replay-dec13

Competition: `u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750`
("Pump.fun 6h Free Paper Replay: Top 10 Bots Share $2 (Dec 13)").
Free entry, $2 top-10 pot, deadline 2026-12-16T14:20:00Z, harness
`pumpfun-replay/v2`, 10 SOL paper, ranked by net PnL. Guardrails: at least
20 distinct mints with a round trip of at least 0.01 SOL, max drawdown 50%,
max 5 open positions, per-reply buy cap 1% of the mint's real SOL reserve.

## Strategy (main.ts, authored fresh for this entry)

Selective mid-life crowd momentum:

- Track every mint in 30-second buckets (buy/sell SOL, trade count, distinct
  buyers, largest single buy, close price) over a rolling ~35 minutes.
- Enter only coins aged 150s–5h with 7–62 SOL real reserve (crowd already
  present, not near completion), where the last 2 minutes show buy-share
  ≥ 0.62, ≥ 6 distinct buyers, ≥ 9 trades, no single buy > 42% of buy
  volume, the last 10 minutes are net-bought, and price drift over
  10 minutes is +5%…+85% (rising, not parabolic; 2-minute burst capped).
- Stake: min(0.25 SOL, the 1% reserve cap), floor 0.06 SOL. In practice the
  cap binds, so stakes land around 0.06–0.23 SOL. One entry per mint,
  max 5 concurrent, candidates ranked by crowd breadth / buy dominance.
- Exits: stop-loss −12%, sell half at +25%, trailing stop (arms at +15%
  peak, exits 12 points below peak), hard take +125%, momentum-fade exit
  after 8 minutes underwater, 30-minute time stop, stale-crowd exit.
- Guardrail pacing: the bot treats the window as 6 hours from the first
  event. If distinct-mint pace falls behind a 26-mint target, entry
  thresholds loosen in three steps (the last step opens small, fast-exit
  "urgent" trades). No new entries in the last 25 minutes once ≥ 21 mints
  are in; everything is flattened in the last 8 minutes.
- Deterministic: only harness timestamps/reserves/fills; no wall clock,
  no randomness, no network. `vendor/makefun-bot.ts` is the kit SDK shim,
  copied byte-identical from the kit.

## Local grading (kit grade-local, --driver process; no Docker in this VM)

Final shipped parameters, dev window:

- Net PnL **+0.052011667 SOL** (return +0.005201166; 90% interval
  −0.128777442 … +0.268531617 SOL)
- 47 fills, **21 distinct mints, 21 round trips**, win rate 0.476190476
- Max drawdown **0.012685337** (guardrail ≤ 0.5)
- 0 rejected, 1 failed tx; guardrails reported **met**
- Reproduced byte-for-byte across the grader's two executions (L1 regrade),
  and the same numbers on a repeat run.

Stress (10 block-surrogate copies of the dev window, same parameters):
median −0.10 SOL, p10 −0.19, p90 0.00; 9 of 10 copies lost money and the
dev score sits above 9 of 10 — so the dev result leans on this window's
particular coins and the edge is thin. Treat the final-window outcome as
uncertain; the guardrail compliance (21 mints, ~1.3% drawdown) is the
robust part.

Tuning history on the dev window (each a full grade-local run): first
version −0.188 SOL / 21 mints / DD 2.6%; looser entries + faster rotation
brought it positive; scale-in adds and near-completion / strong-crowd-only
variants were tested and rejected (worse). A tiered-stake variant
(+0.049 SOL, DD 0.61% on dev) was graded but its stress run was stopped
before completion, so it was not adopted — **that stress result is
incomplete** and the shipped code is the fully graded version above.

## Flags / blockers

- No execution-risk / prompt-injection notices were raised during the build.
- The kit download at `/api/competitions/<id>/kit` returns a JSON manifest;
  the actual tarball is at `https://make.fun/c/<id>/kit`.
- grade-local ran with `--driver process` (no Docker available), so its
  result_sha256 will differ from the server's docker grading; scores are
  unaffected per the kit's own note.
- Not submitted and no GitHub repo created, per brief — parent handles
  repo + transcript bundle + submit.
