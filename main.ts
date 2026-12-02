// Nonogram solver: exact line solving by forward/backward feasibility DP,
// iterated to a fixed point, plus deterministic depth-first search that
// branches on whole-line placements (falling back to single-cell branches
// when a line has too many placements to enumerate).
//
// Determinism: every choice is made in a fixed order and all work is
// budgeted by node count and puzzle size, never by the wall clock, so two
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

// How many placements of one line we are willing to enumerate and branch on.
const ENUM_CAP = 512;
// Node budgets per puzzle, scaled by size (nodes, not seconds).
const NODE_BUDGET_SMALL = 40000; // up to 30x30
const NODE_BUDGET_MED = 120000; // up to 50x50
const NODE_BUDGET_LARGE = 400000; // 60x70 and up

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
    this.cnt = new Int32Array((maxBlocks + 1) * W);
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

  // Number of block arrangements consistent with the known cells, capped
  // at `cap`. Same feasibility recurrence, counting instead of boolean-or.
  count(cells, clue, cap) {
    const n = cells.length;
    const k = clue.length;
    const W = this.W;
    const { cnt, preE, preF } = this;
    for (let i = 0; i < n; i++) {
      preE[i + 1] = preE[i] + (cells[i] === EMPTY ? 1 : 0);
      preF[i + 1] = preF[i] + (cells[i] === FILLED ? 1 : 0);
    }
    const noEmpty = (a, b) => preE[b] - preE[a] === 0;
    const noFilled = (a, b) => preF[b] - preF[a] === 0;
    for (let i = 0; i <= n; i++) cnt[i] = noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const row = j * W;
      const prev = (j - 1) * W;
      for (let i = 1; i <= n; i++) {
        let v = cells[i - 1] !== FILLED ? cnt[row + i - 1] : 0;
        const s = i - len;
        if (s >= 0 && noEmpty(s, i)) {
          let left = 0;
          if (j === 1) left = cnt[s];
          else if (s >= 1 && cells[s - 1] !== FILLED) left = cnt[prev + s - 1];
          v += left;
          if (v > cap) v = cap;
        }
        cnt[row + i] = v;
      }
    }
    return cnt[k * W + n];
  }
}

// ---------------------------------------------------------------------------
// Puzzle solver: propagation to a fixed point, then placement-branch search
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
    this.exhausted = false;
  }

  // Copy the cells of one line (row y if isRow, else column x) into ls.line.
  readLine(isRow, idx) {
    const { W, ls } = this;
    const line = ls.line;
    if (isRow) {
      for (let x = 0; x < W; x++) line[x] = this.grid[idx * W + x];
      return W;
    }
    for (let y = 0; y < this.H; y++) line[y] = this.grid[y * W + idx];
    return this.H;
  }

  clueOf(isRow, idx) {
    return isRow ? this.puzzle.rows[idx] : this.puzzle.cols[idx];
  }

  // Propagate every line to a fixed point. Returns false on contradiction.
  propagate(grid) {
    const { W, H, ls } = this;
    const queue = [];
    const inRow = new Uint8Array(H);
    const inCol = new Uint8Array(W);
    for (let y = 0; y < H; y++) {
      queue.push(y);
      inRow[y] = 1;
    }
    for (let x = 0; x < W; x++) {
      queue.push(H + x);
      inCol[x] = 1;
    }
    let head = 0;
    const line = new Int8Array(Math.max(W, H));
    while (head < queue.length) {
      const id = queue[head++];
      const isRow = id < H;
      const idx = isRow ? id : id - H;
      const n = isRow ? W : H;
      if (isRow) {
        for (let x = 0; x < W; x++) line[x] = grid[idx * W + x];
      } else {
        for (let y = 0; y < H; y++) line[y] = grid[y * W + idx];
      }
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

  unknownCount() {
    let n = 0;
    for (let i = 0; i < this.grid.length; i++) if (this.grid[i] === UNKNOWN) n++;
    return n;
  }

  // Pick the branching line: the row or column with the fewest unknown
  // cells (rows first on ties, then lowest index). Returns
  // {isRow, idx, unknowns}.
  pickBranchLine(grid) {
    const { W, H } = this;
    let best = null;
    for (let y = 0; y < H; y++) {
      let u = 0;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) u++;
      if (u > 0 && (best === null || u < best.unknowns)) {
        best = { isRow: true, idx: y, unknowns: u };
        if (u === 1) return best;
      }
    }
    for (let x = 0; x < W; x++) {
      let u = 0;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) u++;
      if (u > 0 && (best === null || u < best.unknowns)) {
        best = { isRow: false, idx: x, unknowns: u };
        if (u === 1) return best;
      }
    }
    return best;
  }

  // Enumerate every placement of `clue` consistent with `cells`, in
  // left-to-right order. Each placement is an Int8Array of FILLED/EMPTY.
  // Stops once `limit` placements are found.
  enumPlacements(cells, clue, limit) {
    const n = cells.length;
    const k = clue.length;
    const out = [];
    const starts = new Int32Array(k);
    const fits = (p) => {
      for (let c = 0; c < n; c++) {
        if (cells[c] === EMPTY && p[c] === FILLED) return false;
        if (cells[c] === FILLED && p[c] !== FILLED) return false;
      }
      return true;
    };
    const rec = (j, minS) => {
      if (out.length >= limit) return;
      if (j === k) {
        const p = new Int8Array(n);
        for (let b = 0; b < k; b++) {
          for (let t = 0; t < clue[b]; t++) p[starts[b] + t] = FILLED;
        }
        for (let c = 0; c < n; c++) if (p[c] === 0) p[c] = EMPTY;
        if (fits(p)) out.push(p);
        return;
      }
      const len = clue[j];
      let rem = 0;
      for (let b = j; b < k; b++) rem += clue[b];
      const maxS = n - rem - (k - 1 - j);
      for (let s = minS; s <= maxS; s++) {
        if (out.length >= limit) return;
        let blocked = false;
        for (let t = 0; t < len; t++) if (cells[s + t] === EMPTY) {
          blocked = true;
          break;
        }
        if (blocked) continue;
        if (j > 0 && s === starts[j - 1] + clue[j - 1]) continue; // no separator
        starts[j] = s;
        rec(j + 1, s + len + 1);
      }
    };
    rec(0, 0);
    return out;
  }

  applyPlacement(grid, isRow, idx, placement) {
    const { W } = this;
    if (isRow) {
      for (let x = 0; x < W; x++) {
        if (grid[idx * W + x] === UNKNOWN) grid[idx * W + x] = placement[x];
      }
    } else {
      for (let y = 0; y < this.H; y++) {
        if (grid[y * W + idx] === UNKNOWN) grid[y * W + idx] = placement[y];
      }
    }
  }

  // Depth-first search. Returns a solved grid, or null.
  search(grid) {
    this.nodes++;
    if (this.nodes > this.budget) {
      this.exhausted = true;
      return null;
    }
    if (!this.propagate(grid)) return null;
    let firstUnknown = -1;
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] === UNKNOWN) {
        firstUnknown = i;
        break;
      }
    }
    if (firstUnknown < 0) {
      return gridMatches(grid, this.puzzle) ? grid : null;
    }
    const branch = this.pickBranchLine(grid);
    const n = branch.isRow ? this.W : this.H;
    const line = new Int8Array(n);
    if (branch.isRow) {
      for (let x = 0; x < this.W; x++) line[x] = grid[branch.idx * this.W + x];
    } else {
      for (let y = 0; y < this.H; y++) line[y] = grid[y * this.W + branch.idx];
    }
    const clue = this.clueOf(branch.isRow, branch.idx);
    const count = this.ls.count(line, clue, ENUM_CAP + 1);
    if (count >= 1 && count <= ENUM_CAP) {
      const placements = this.enumPlacements(line, clue, ENUM_CAP);
      for (const p of placements) {
        const g2 = grid.slice();
        this.applyPlacement(g2, branch.isRow, branch.idx, p);
        const r = this.search(g2);
        if (r !== null) return r;
        if (this.exhausted) return null;
      }
      return null;
    }
    // Too many placements to enumerate: branch on the first unknown cell
    // of the chosen line, FILLED first.
    let cell = -1;
    if (branch.isRow) {
      for (let x = 0; x < this.W; x++) {
        if (grid[branch.idx * this.W + x] === UNKNOWN) {
          cell = branch.idx * this.W + x;
          break;
        }
      }
    } else {
      for (let y = 0; y < this.H; y++) {
        if (grid[y * this.W + branch.idx] === UNKNOWN) {
          cell = y * this.W + branch.idx;
          break;
        }
      }
    }
    for (const v of [FILLED, EMPTY]) {
      const g2 = grid.slice();
      g2[cell] = v;
      const r = this.search(g2);
      if (r !== null) return r;
      if (this.exhausted) return null;
    }
    return null;
  }

  solve() {
    const cells = this.W * this.H;
    this.budget = cells <= 900 ? NODE_BUDGET_SMALL : cells <= 2500 ? NODE_BUDGET_MED : NODE_BUDGET_LARGE;
    this.nodes = 0;
    this.exhausted = false;
    const start = this.grid.slice();
    const solved = this.search(start);
    if (solved !== null) return solved;
    // Budget out or unsatisfiable under the search: return the best-effort
    // grid (propagation from scratch, unknowns left empty) so the answer
    // is always well-formed.
    const g = this.grid.slice();
    this.propagate(g);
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
