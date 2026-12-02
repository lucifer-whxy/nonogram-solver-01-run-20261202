# Nonogram solver — make.fun bounty `nonogram-solver-01-run-20261202`

Deterministic nonogram solver in a single file, `main.ts` (plain
JavaScript in a `.ts` file, Node built-ins only, nothing installed).

## Approach

1. **Exact line solving.** Each row/column is solved by a forward/backward
   DP over its block placements: a cell is forced only when every placement
   consistent with the known cells agrees on it. Lines are re-solved
   through a work queue until fixpoint (or contradiction).
2. **Single-cell probing.** For each unknown cell, both values are tried
   with propagation; a value that contradicts forces the other one.
   Probing runs in passes and continues only while a pass cuts the
   unknown count by at least 2% (or the puzzle is in the endgame):
   on the practice set productive puzzles drop 8–98% per pass, stalled
   ones under 1.5%, so a stalled puzzle pays for one pass only.
3. **Backtracking search.** Depth-first search with propagation after
   every guess, branching on a cell of the line with the fewest unknowns
   (filled first). All cutoffs are deterministic work counters — no wall
   clock, no randomness — so two runs produce byte-identical outputs.

Work is budgeted across the set, smallest puzzle first: 15,000 DFS nodes
total, 1,200 per puzzle, 60,000 probe calls total. A puzzle that exhausts
its share is answered with its partial grid (unknowns as `.`), a valid
format worth 0 for that instance rather than no answer.

## Run

```sh
# As the grader runs it (reads /input, writes /output):
node main.ts
# Locally, on the kit's practice set:
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Practice result (kit's own `grade-local --driver process`)

Score **600,000** (6 of 10 instances solved: i001–i006; i007–i010
unsolved), all 10 answered. Two executions 11.1 s / 10.9 s of the 60 s
wall budget (19%, inside a third). The house baseline (`line-guess`
1.0.0) scores 200,000 on the same set, so this beats it by 3×.

Repo size is ~13 KB (one file plus the MIT LICENSE); the limit is 1 MiB.
