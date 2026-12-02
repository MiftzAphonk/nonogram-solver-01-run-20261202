// Nonogram solver: exact line solving by forward/backward feasibility DP,
// iterated to a fixed point, probing (each unknown cell tried both ways,
// a contradicting value ruled out, cells both trials agree on fixed),
// and deterministic depth-first search over single-cell branches.
//
// Determinism: every choice is made in a fixed order and all work is
// budgeted by node count and line solves, never by the wall clock, so two
// executions write byte-identical output.
//
// Usage: node main.ts — reads /input/<id>/puzzle.txt (or
// MAKEFUN_INPUT_DIR) and writes /output/<id>/solution.txt (or
// MAKEFUN_OUTPUT_DIR). Plain JavaScript, Node 22, no dependencies.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Node budgets per puzzle, scaled by size (nodes, not seconds).
const NODE_BUDGET_SMALL = 40000; // up to 30x30
const NODE_BUDGET_MED = 120000; // up to 50x50
const NODE_BUDGET_LARGE = 400000; // 60x70 and up
// Work budgets per puzzle, counted in line solves (never the wall clock).
// Sized so the whole set finishes well inside the 60 s wall even when a
// puzzle is unsolvable within budget: the big loose puzzles need far more
// work than any feasible budget (the kit's own reference search fails them
// past 2,000,000 line solves), so a large budget there only burns wall.
const WORK_BUDGET_SMALL = 100000;
const WORK_BUDGET_MED = 300000;
const WORK_BUDGET_LARGE = 60000;

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.split('\n');
  const [w, h] = lines[0].trim().split(/\s+/).map(Number);
  const clueOf = (s) => {
    const t = s.trim();
    if (t === '' || t === '0') return [];
    return t.split(/\s+/).map(Number);
  };
  const rows = [];
  const cols = [];
  for (let y = 0; y < h; y++) rows.push(clueOf(lines[1 + y] ?? '0'));
  for (let x = 0; x < w; x++) cols.push(clueOf(lines[1 + h + x] ?? '0'));
  return { width: w, height: h, rows, cols };
}

function cluesOfGrid(grid, width, height) {
  const out = [];
  for (let y = 0; y < height; y++) {
    const line = [];
    let run = 0;
    for (let x = 0; x < width; x++) {
      if (grid[y * width + x] === FILLED) run++;
      else if (run > 0) {
        line.push(run);
        run = 0;
      }
    }
    if (run > 0) line.push(run);
    out.push(line);
  }
  for (let x = 0; x < width; x++) {
    const line = [];
    let run = 0;
    for (let y = 0; y < height; y++) {
      if (grid[y * width + x] === FILLED) run++;
      else if (run > 0) {
        line.push(run);
        run = 0;
      }
    }
    if (run > 0) line.push(run);
    out.push(line);
  }
  return out;
}

function gridMatches(grid, puzzle) {
  const got = cluesOfGrid(grid, puzzle.width, puzzle.height);
  const want = [...puzzle.rows, ...puzzle.cols];
  for (let i = 0; i < want.length; i++) {
    const a = got[i];
    const b = want[i];
    if (a.length !== b.length) return false;
    for (let j = 0; j < a.length; j++) if (a[j] !== b[j]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Exact line solving
// ---------------------------------------------------------------------------
//
// solveLine(cells, clue, forced, scratch) — cells is an Int8Array of length n
// holding UNKNOWN/FILLED/EMPTY, clue is the block-length list. Writes into
// `forced` (length n) the value each UNKNOWN cell is forced to (0 = not
// forced), and returns the number of cells newly forced, or -1 when no
// arrangement of the blocks fits the known cells.
//
// Method: forward table fwd[j][i] (first j blocks fit inside the prefix of
// length i) and backward table bwd[j][i] (blocks j..k-1 fit inside the suffix
// starting at i). A cell can be empty iff some split point j leaves the
// prefix and suffix feasible around it; a cell can be filled iff some block
// placement covering it is feasible on both sides. Cells forced one way in
// every feasible arrangement are fixed.

class LineSolver {
  constructor(maxLen, maxBlocks) {
    const W = maxLen + 1;
    this.W = W;
    this.fwd = new Uint8Array((maxBlocks + 1) * W);
    this.bwd = new Uint8Array((maxBlocks + 1) * W);
    this.preE = new Int32Array(W);
    this.preF = new Int32Array(W);
    this.canEmpty = new Uint8Array(maxLen);
    this.diff = new Int32Array(maxLen + 1);
    this.line = new Int8Array(maxLen);
    this.forced = new Int8Array(maxLen);
  }

  solve(cells, clue) {
    const n = cells.length;
    const k = clue.length;
    const W = this.W;
    const { fwd, bwd, preE, preF, canEmpty, diff } = this;
    // Scratch tables persist across calls, and the recurrences below never
    // write the boundary entries fwd[j][0] (j >= 1) and bwd[j][n] (j < k):
    // clear both tables first so no stale 1 survives from another line.
    fwd.fill(0);
    bwd.fill(0);
    for (let i = 0; i < n; i++) {
      preE[i + 1] = preE[i] + (cells[i] === EMPTY ? 1 : 0);
      preF[i + 1] = preF[i] + (cells[i] === FILLED ? 1 : 0);
    }
    const noEmpty = (a, b) => preE[b] - preE[a] === 0;
    const noFilled = (a, b) => preF[b] - preF[a] === 0;

    for (let i = 0; i <= n; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const row = j * W;
      const prev = (j - 1) * W;
      for (let i = 1; i <= n; i++) {
        let ok = 0;
        if (cells[i - 1] !== FILLED && fwd[row + i - 1]) ok = 1;
        const s = i - len;
        if (!ok && s >= 0 && noEmpty(s, i)) {
          if (j === 1) ok = fwd[s] ? 1 : 0;
          else if (s >= 1 && cells[s - 1] !== FILLED && fwd[prev + s - 1]) ok = 1;
        }
        fwd[row + i] = ok;
      }
    }
    if (!fwd[k * W + n]) return -1;

    for (let i = 0; i <= n; i++) bwd[k * W + i] = noFilled(i, n) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const row = j * W;
      const next = (j + 1) * W;
      for (let i = n - 1; i >= 0; i--) {
        let ok = 0;
        if (cells[i] !== FILLED && bwd[row + i + 1]) ok = 1;
        const e = i + len;
        if (!ok && e <= n && noEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * W + e] ? 1 : 0;
          else if (e < n && cells[e] !== FILLED && bwd[next + e + 1]) ok = 1;
        }
        bwd[row + i] = ok;
      }
    }

    for (let c = 0; c < n; c++) {
      canEmpty[c] = 0;
      if (cells[c] === FILLED) continue;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W + c] && bwd[j * W + c + 1]) {
          canEmpty[c] = 1;
          break;
        }
      }
    }
    for (let i = 0; i <= n; i++) diff[i] = 0;
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      const row = j * W;
      const next = (j + 1) * W;
      for (let s = 0; s + len <= n; s++) {
        if (!noEmpty(s, s + len)) continue;
        let left;
        if (j === 0) left = fwd[s] ? 1 : 0;
        else left = s >= 1 && cells[s - 1] !== FILLED && fwd[row + s - 1] ? 1 : 0;
        if (!left) continue;
        const e = s + len;
        let right;
        if (j === k - 1) right = bwd[k * W + e] ? 1 : 0;
        else right = e < n && cells[e] !== FILLED && bwd[next + e + 1] ? 1 : 0;
        if (!right) continue;
        diff[s]++;
        diff[e]--;
      }
    }

    const forced = this.forced;
    let changed = 0;
    let run = 0;
    for (let c = 0; c < n; c++) {
      run += diff[c];
      const canFill = run > 0;
      forced[c] = 0;
      if (cells[c] === UNKNOWN) {
        if (!canEmpty[c] && !canFill) return -1;
        if (!canEmpty[c]) {
          forced[c] = FILLED;
          changed++;
        } else if (!canFill) {
          forced[c] = EMPTY;
          changed++;
        }
      } else if (cells[c] === FILLED) {
        if (!canFill) return -1;
      } else if (!canEmpty[c]) {
        return -1;
      }
    }
    return changed;
  }
}

// ---------------------------------------------------------------------------
// Puzzle solver: propagation to a fixed point, probing, then search
// ---------------------------------------------------------------------------

class Puzzle {
  constructor(puzzle) {
    this.puzzle = puzzle;
    this.W = puzzle.width;
    this.H = puzzle.height;
    this.grid = new Int8Array(this.W * this.H);
    const maxLen = Math.max(this.W, this.H);
    let maxBlocks = 0;
    for (const c of [...puzzle.rows, ...puzzle.cols]) maxBlocks = Math.max(maxBlocks, c.length);
    this.ls = new LineSolver(maxLen, maxBlocks);
    this.nodes = 0;
    this.budget = 0;
    this.work = 0;
    this.workBudget = 0;
    this.exhausted = false;
  }

  clueOf(isRow, idx) {
    return isRow ? this.puzzle.rows[idx] : this.puzzle.cols[idx];
  }

  // Propagate lines to a fixed point. `dirtyRows` / `dirtyCols` are the
  // lines initially needing a solve; whenever a cell changes, its
  // perpendicular line is queued. Returns false on contradiction.
  propagate(grid, dirtyRows, dirtyCols) {
    const { W, H, ls } = this;
    const queue = [];
    const inRow = new Uint8Array(H);
    const inCol = new Uint8Array(W);
    for (const y of dirtyRows) {
      if (!inRow[y]) {
        queue.push(y);
        inRow[y] = 1;
      }
    }
    for (const x of dirtyCols) {
      if (!inCol[x]) {
        queue.push(H + x);
        inCol[x] = 1;
      }
    }
    let head = 0;
    const line = new Int8Array(Math.max(W, H));
    while (head < queue.length) {
      if (this.work > this.workBudget) {
        // Work budget spent: stop propagating (partial propagation only
        // ever sets forced cells, so the grid stays sound) and unwind.
        this.exhausted = true;
        return true;
      }
      const id = queue[head++];
      const isRow = id < H;
      const idx = isRow ? id : id - H;
      const n = isRow ? W : H;
      if (isRow) {
        for (let x = 0; x < W; x++) line[x] = grid[idx * W + x];
      } else {
        for (let y = 0; y < H; y++) line[y] = grid[y * W + idx];
      }
      this.work++;
      const changed = ls.solve(line.subarray(0, n), this.clueOf(isRow, idx));
      if (changed < 0) return false;
      if (changed > 0) {
        const forced = ls.forced;
        if (isRow) {
          for (let x = 0; x < W; x++) {
            if (forced[x] !== 0 && grid[idx * W + x] === UNKNOWN) {
              grid[idx * W + x] = forced[x];
              if (!inCol[x]) {
                queue.push(H + x);
                inCol[x] = 1;
              }
            }
          }
        } else {
          for (let y = 0; y < H; y++) {
            if (forced[y] !== 0 && grid[y * W + idx] === UNKNOWN) {
              grid[y * W + idx] = forced[y];
              if (!inRow[y]) {
                queue.push(y);
                inRow[y] = 1;
              }
            }
          }
        }
      }
      if (isRow) inRow[idx] = 0;
      else inCol[idx] = 0;
    }
    return true;
  }

  // Propagate from the dirty lines; classify the result. 'solved' when no
  // cell is unknown (a grid that survives propagation is verified by
  // construction: every line was re-solved after its last change), 'stuck'
  // when cells remain unknown, 'contradiction' when no arrangement fits.
  settle(grid, dirtyRows, dirtyCols) {
    if (!this.propagate(grid, dirtyRows, dirtyCols)) return 'contradiction';
    if (this.exhausted) return 'stuck';
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return gridMatches(grid, this.puzzle) ? 'solved' : 'contradiction';
  }

  // One trial: set one cell, propagate from its row and column, classify.
  trial(grid, cell, value) {
    const g = grid.slice();
    g[cell] = value;
    const y = (cell / this.W) | 0;
    const x = cell % this.W;
    return { status: this.settle(g, [y], [x]), grid: g };
  }

  // Probing: propagate, then try every unknown cell both ways. A value
  // that contradicts is ruled out (the other value, with its propagated
  // consequences, is adopted); cells both trials agree on are set. Repeats
  // whole passes until a pass moves nothing. Mutates `grid` in place.
  probe(grid, dirtyRows, dirtyCols) {
    let st = this.settle(grid, dirtyRows, dirtyCols);
    if (st !== 'stuck') return st;
    for (let moved = true; moved;) {
      moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (this.exhausted) return 'stuck';
        if (grid[cell] !== UNKNOWN) continue;
        const a = this.trial(grid, cell, FILLED);
        if (a.status === 'solved') {
          grid.set(a.grid);
          return 'solved';
        }
        const b = this.trial(grid, cell, EMPTY);
        if (b.status === 'solved') {
          grid.set(b.grid);
          return 'solved';
        }
        if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
        let changed = false;
        if (a.status === 'contradiction') {
          grid.set(b.grid);
          changed = true;
        } else if (b.status === 'contradiction') {
          grid.set(a.grid);
          changed = true;
        } else {
          // Intersection of the two trials: cells both agree on are forced.
          const dirtyRows = [];
          const dirtyCols = [];
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
              grid[i] = a.grid[i];
              dirtyRows.push((i / this.W) | 0);
              dirtyCols.push(i % this.W);
              changed = true;
            }
          }
          if (changed) {
            st = this.settle(grid, dirtyRows, dirtyCols);
            if (st !== 'stuck') return st;
          }
        }
        if (changed) moved = true;
      }
    }
    return 'stuck';
  }

  // The branching cell: the first unknown cell of the row or column with
  // the fewest unknown cells (rows first on ties, then lowest index).
  branchCell(grid) {
    const { W, H } = this;
    let best = -1;
    let bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0;
      let first = -1;
      for (let x = 0; x < W; x++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      let first = -1;
      for (let y = 0; y < H; y++) {
        if (grid[y * W + x] === UNKNOWN) {
          n++;
          if (first < 0) first = y * W + x;
        }
      }
      if (n > 0 && n < bestCount) {
        bestCount = n;
        best = first;
      }
    }
    return best;
  }

  // Depth-first search with probing at every node. `dirtyRows` /
  // `dirtyCols` are the lines the parent's assignment touched. Returns a
  // solved grid, or null.
  search(grid, dirtyRows, dirtyCols) {
    this.nodes++;
    if (this.nodes > this.budget) {
      this.exhausted = true;
      return null;
    }
    const st = this.probe(grid, dirtyRows, dirtyCols);
    if (this.exhausted) return null;
    if (st === 'contradiction') return null;
    if (st === 'solved') return grid;
    const cell = this.branchCell(grid);
    const y = (cell / this.W) | 0;
    const x = cell % this.W;
    for (const v of [FILLED, EMPTY]) {
      const g2 = grid.slice();
      g2[cell] = v;
      const r = this.search(g2, [y], [x]);
      if (r !== null) return r;
      if (this.exhausted) return null;
    }
    return null;
  }

  solve() {
    const cells = this.W * this.H;
    this.budget = cells <= 900 ? NODE_BUDGET_SMALL : cells <= 2500 ? NODE_BUDGET_MED : NODE_BUDGET_LARGE;
    this.workBudget = cells <= 900 ? WORK_BUDGET_SMALL : cells <= 2500 ? WORK_BUDGET_MED : WORK_BUDGET_LARGE;
    this.nodes = 0;
    this.work = 0;
    this.exhausted = false;
    const start = this.grid.slice();
    const allRows = [];
    const allCols = [];
    for (let y = 0; y < this.H; y++) allRows.push(y);
    for (let x = 0; x < this.W; x++) allCols.push(x);
    const solved = this.search(start, allRows, allCols);
    if (solved !== null) return solved;
    // Budget out or unsatisfiable under the search: return the best-effort
    // grid (propagation from scratch, unknowns left empty) so the answer
    // is always well-formed.
    const g = this.grid.slice();
    this.work = 0;
    this.workBudget = Infinity;
    this.exhausted = false;
    this.propagate(g, allRows, allCols);
    return g;
  }
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

function render(grid, width, height) {
  const lines = [];
  for (let y = 0; y < height; y++) {
    let s = '';
    for (let x = 0; x < width; x++) s += grid[y * width + x] === FILLED ? '#' : '.';
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir).sort();
  const jobs = [];
  for (const id of ids) {
    const text = readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8');
    const puzzle = parsePuzzle(text);
    jobs.push({ id, puzzle });
  }
  // Smallest puzzles first, so the easy ones finish fast and the big ones
  // get the remaining budget.
  jobs.sort((a, b) => a.puzzle.width * a.puzzle.height - b.puzzle.width * b.puzzle.height);
  for (const { id, puzzle } of jobs) {
    const solver = new Puzzle(puzzle);
    const grid = solver.solve();
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), render(grid, puzzle.width, puzzle.height));
  }
}

main();
