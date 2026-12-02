# Nonogram Solver — Propagation + Backtracking Search

One program, `main.ts` (plain JavaScript, Node 22, no dependencies), that
answers a whole set of 10 nonogram puzzles in a single run.

## How it works

1. **Exact line solving.** Each row and column is solved exactly with a
   forward/backward dynamic-programming feasibility table over its block
   clues: a cell is fixed when every arrangement consistent with the known
   cells agrees on it. Lines are re-solved to a fixed point through a
   worklist — when a cell changes, only its row and column are re-queued.
2. **Deterministic backtracking search.** When propagation stalls, the
   search picks the row or column with the fewest unknown cells and
   branches over that line's placements (enumerated left-to-right), falling
   back to branching on a single cell when a line has too many placements
   to enumerate. Search work is budgeted by node count scaled to puzzle
   size — never by the wall clock — so two executions produce
   byte-identical output.
3. **Verification.** Every finished grid is checked against all row and
   column clues before it is written. If a puzzle is not solved within its
   node budget, the best-effort propagated grid is still written in the
   correct format, so every instance is always answered.

Puzzles are solved smallest-first so the easy ones finish fast and the
large ones get the remaining budget.

## Run

```
node main.ts
```

Reads `/input/<id>/puzzle.txt` and writes `/output/<id>/solution.txt`
(`MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the directories for
local testing). One line per row, `#` filled, `.` empty.

## License

MIT
