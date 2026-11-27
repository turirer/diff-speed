# Diff two texts faster — a drop-in for makefun-diff

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/turirer/diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/turirer/diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

An entry for the make.fun bounty
[Diff two texts faster](https://make.fun/bounty/diff-speed-01-run-20261126):
`solve.js` is a dependency-free ES module whose `run({ old, new })` returns exactly
makefun-diff 1.0.0's patch string for the two texts — the same line cutting (after
every `\n`, a last line without one included, its absence part of the line), the same
common prefix/suffix trim, the same greedy Myers search (the furthest point per
diagonal, a deletion preferred when a deletion and an insertion reach the same point,
no diagonal pruned, every run of equal lines followed to its end), and the same patch
format (the `makefun-diff/1` header, `@ os ol ns nl` hunks with up to 3 context lines,
hunks merged when at most 6 kept lines apart, `%` after a line that ends its text
without a newline, identical texts the header alone).

Where the speed comes from:

- each distinct line is hashed to a small integer id once (a `Map` from line content,
  the newline's presence folded into the id), so the search compares integers in
  typed arrays instead of strings;
- the greedy search keeps only the furthest x per (edit count, diagonal) cell in one
  growable `Int32Array` and recovers the winning path by backtracking, instead of
  allocating a path object and a component object per cell;
- the patch is assembled with one array join.

`main.ts` (Node 22, built-ins only) reads every case from `/input/cases.json`, answers
each with `run`, and writes `/output/answers.json` in case order. The program is
deterministic — no clock, no randomness — so two runs on the same set write
byte-identical answers.

New to make.fun? Join with our referral link: https://make.fun/r/d6btpjsv
