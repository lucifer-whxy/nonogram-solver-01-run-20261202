# Nonogram solver — make.fun bounty `nonogram-solver-01-run-20261202`

Deterministic nonogram solver in a single file, `main.ts` (plain
JavaScript in a `.ts` file, Node built-ins only, nothing installed).

## Approach

1. **Exact line solving.** Each row/column is solved by a forward/backward
   DP over its block placements, with a bitset cache of the line's known
   cells, so a line is re-analysed only when its known cells change.
2. **Single- and double-cell probing.** Every unknown cell is tried in both
   values with full propagation; consequences common to all surviving
   alternatives are forced at the parent. If single-cell probing stalls,
   pairs of cells on the most constrained lines are probed the same way.
3. **Line-branching search.** The search branches on a whole row or column
   — the one with the fewest remaining consistent placements — and tries
   each placement in turn, with propagation after each. Sum-product
   messages between rows and columns estimate which placements agree
   across intersections and guide the attempt order; a batch of
   high-confidence guesses is also tried before the full search.
4. **Deterministic budgets.** All cutoffs are deterministic work counters
   (shared 850M work units across the set, at most 200M per puzzle,
   smallest puzzle first) — no wall clock, no randomness — so two runs
   produce byte-identical outputs.

A puzzle that exhausts its share is answered with its best partial grid
(unknowns as `.`), a valid format worth 0 for that instance rather than
no answer.

## Run

```sh
# As the grader runs it (reads /input, writes /output):
node main.ts
# Locally, on the kit's practice set:
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Practice result (kit's own `grade-local --driver process`, run twice)

Score **1,000,000** (all 10 instances solved: i001–i010), answered 10/10,
passed. Two executions 5.6 s / 5.5 s and 5.8 s / 5.7 s of the 60 s wall
budget; the two grader runs reproduced byte for byte (same result hash).

Repo size is ~15 KB (one file plus the MIT LICENSE); the limit is 1 MiB.
