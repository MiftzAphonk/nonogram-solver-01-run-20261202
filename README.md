# Nonogram Solver — Propagation + Backtracking Search

One program, `main.ts` (plain JavaScript, Node 22, no dependencies), that
answers a whole set of 10 nonogram puzzles in a single run.

## How it works

1. **Exact line solving.** Each row and column is solved exactly with a
   forward/backward dynamic-programming feasibility table over its block
   clues: a cell is fixed when every arrangement consistent with the known
   cells agrees on it. Lines are re-solved to a fixed point through a
   worklist — when a cell changes, only its row and column are re-queued.
2. **Probing.** Every unknown cell is tried both ways with propagation; a
   value that contradicts is ruled out (the other value, with its
   propagated consequences, is adopted), and cells both trials agree on
   are fixed. Whole passes repeat until nothing moves.
3. **Deterministic backtracking search.** When probing stalls, the search
   branches on the first unknown cell of the most constrained line
   (fewest unknowns), FILLED first, probing again at every node. Search
   work is budgeted by node count and line solves — never by the wall
   clock — so two executions produce byte-identical output.
4. **Verification.** Every finished grid is checked against all row and
   column clues before it is written. If a puzzle is not solved within its
   budgets, the best-effort propagated grid is still written in the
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
