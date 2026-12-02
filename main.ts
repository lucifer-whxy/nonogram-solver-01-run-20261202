// Nonogram solver for make.fun bounty nonogram-solver-01-run-20261202.
// Original implementation (no copied solver code): exact line solving by
// forward/backward DP over block placements, single-cell probing, and
// depth-first search with constraint propagation.
//
// Layout: /input/<id>/puzzle.txt -> /output/<id>/solution.txt
// (input/output dirs overridable with MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR,
// the same convention the kit's starter uses).
// puzzle.txt: "<width> <height>", then one line of block lengths per row,
// then one per column; an empty line's clue is "0".
// solution.txt: one line per row, '#' filled, '.' empty.
//
// Determinism: every cutoff is a deterministic work counter (propagation
// calls, probe calls, DFS nodes) shared across the set. The program never
// reads the wall clock, never uses randomness, and never reads anything
// outside /bot, /input, /output (plus the two env vars above). Two runs on
// the same set therefore produce byte-identical outputs.
//
// Work budget: the whole set shares one DFS node budget and one probe
// budget, spent smallest puzzle first so the easy instances are always
// finished. A puzzle that exhausts its share is answered with its best
// partial grid (unknown cells written '.'), which is a validly formatted
// answer worth 0 for that instance rather than an unanswered one.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Total deterministic work budget for the whole set (10 puzzles).
const TOTAL_DFS_NODES = 15000;
const PER_PUZZLE_DFS_NODES = 1200;
const TOTAL_PROBE_CALLS = 60000;

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

class Solver {
  constructor(p) {
    this.w = p.width;
    this.h = p.height;
    this.rows = p.rows;
    this.cols = p.cols;
    this.maxN = Math.max(p.width, p.height);
    this.maxK = 0;
    for (const c of [...p.rows, ...p.cols]) this.maxK = Math.max(this.maxK, c.length);
    const size = (this.maxK + 1) * (this.maxN + 1);
    this.fwd = new Uint8Array(size);
    this.bwd = new Uint8Array(size);
    this.buf = new Int8Array(this.maxN);
    this.forced = new Int8Array(this.maxN);
    this.nodes = 0;
    this.props = 0;
    this.probeCalls = 0;
    this.budgetHit = false;
  }

  // Exact line solve. buf[0..n-1] holds the line's known cells (-1/0/1).
  // Returns -1 on contradiction, else the number of cells forced by this
  // line alone (their values in this.forced, -1 where nothing is forced).
  // A cell is forced when every placement consistent with the known cells
  // agrees on it; fwd/bwd are the placement DP tables.
  lineForced(n, clues) {
    const k = clues.length;
    const fwd = this.fwd;
    const bwd = this.bwd;
    const buf = this.buf;
    const forced = this.forced;
    const stride = n + 1;
    fwd[0] = 1;
    for (let j = 1; j <= n; j++) fwd[j] = fwd[j - 1] && buf[j - 1] !== 1 ? 1 : 0;
    for (let i = 1; i <= k; i++) {
      const b = clues[i - 1];
      const base = i * stride;
      fwd[base] = 0;
      for (let j = 1; j <= n; j++) {
        let ok = 0;
        if (buf[j - 1] !== 1 && fwd[base + j - 1]) ok = 1;
        if (j >= b) {
          const s = j - b;
          let blk = 1;
          for (let c = s; c < j; c++) if (buf[c] === 0) { blk = 0; break; }
          if (blk) {
            if (i === 1) { if (fwd[s]) ok = 1; }
            else if (s > 0 && buf[s - 1] !== 1 && fwd[(i - 1) * stride + s - 1]) ok = 1;
          }
        }
        fwd[base + j] = ok;
      }
    }
    const kb = k * stride;
    bwd[kb + n] = 1;
    for (let j = n - 1; j >= 0; j--) bwd[kb + j] = bwd[kb + j + 1] && buf[j] !== 1 ? 1 : 0;
    for (let i = k - 1; i >= 0; i--) {
      const b = clues[i];
      const base = i * stride;
      bwd[base + n] = 0;
      for (let j = n; j >= 0; j--) {
        let ok = 0;
        if (j < n && buf[j] !== 1 && bwd[base + j + 1]) ok = 1;
        if (j + b <= n) {
          let blk = 1;
          for (let c = j; c < j + b; c++) if (buf[c] === 0) { blk = 0; break; }
          if (blk) {
            if (i === k - 1) { if (bwd[kb + j + b]) ok = 1; }
            else if (j + b < n && buf[j + b] !== 1 && bwd[(i + 1) * stride + j + b + 1]) ok = 1;
          }
        }
        bwd[base + j] = ok;
      }
    }
    if (!fwd[k * stride + n]) return -1;
    let cnt = 0;
    for (let c = 0; c < n; c++) {
      forced[c] = -1;
      if (buf[c] !== -1) continue;
      let canE = 0;
      let canF = 0;
      for (let i = 0; i <= k; i++) if (fwd[i * stride + c] && bwd[i * stride + c + 1]) { canE = 1; break; }
      for (let i = 0; i < k && !canF; i++) {
        const b = clues[i];
        for (let off = 0; off < b; off++) {
          const s = c - off;
          const e = s + b;
          if (s < 0 || e > n) continue;
          let blk = 1;
          for (let cc = s; cc < e; cc++) if (buf[cc] === 0) { blk = 0; break; }
          if (!blk) continue;
          const before = i === 0 ? fwd[s] : (s > 0 && buf[s - 1] !== 1 && fwd[i * stride + s - 1]);
          const after = i === k - 1 ? bwd[kb + e] : (e < n && buf[e] !== 1 && bwd[(i + 1) * stride + e + 1]);
          if (before && after) { canF = 1; break; }
        }
      }
      if (canF && !canE) { forced[c] = 1; cnt++; }
      else if (canE && !canF) { forced[c] = 0; cnt++; }
    }
    return cnt;
  }

  // Propagate forced cells until fixpoint. Lines are encoded as
  // 0..h-1 (rows) and h..h+w-1 (columns). rowUnk/colUnk count the unknown
  // cells per line and are kept in step. Returns false on contradiction.
  propagate(g, rowUnk, colUnk, queue) {
    const { w, h, rows, cols } = this;
    const q = [];
    let qh = 0;
    const inQ = new Uint8Array(w + h);
    for (const e of queue) if (!inQ[e]) { inQ[e] = 1; q.push(e); }
    while (qh < q.length) {
      const e = q[qh++];
      inQ[e] = 0;
      this.props++;
      let n;
      let clues;
      if (e < h) {
        n = w;
        clues = rows[e];
        for (let x = 0; x < w; x++) this.buf[x] = g[e * w + x];
      } else {
        const x = e - h;
        n = h;
        clues = cols[x];
        for (let y = 0; y < h; y++) this.buf[y] = g[y * w + x];
      }
      const r = this.lineForced(n, clues);
      if (r === -1) return false;
      if (r === 0) continue;
      for (let c = 0; c < n; c++) {
        const v = this.forced[c];
        if (v === -1) continue;
        if (e < h) {
          const pos = e * w + c;
          if (g[pos] === -1) {
            g[pos] = v;
            rowUnk[e]--;
            colUnk[c]--;
            const ce = h + c;
            if (!inQ[ce]) { inQ[ce] = 1; q.push(ce); }
          }
        } else {
          const x = e - h;
          const pos = c * w + x;
          if (g[pos] === -1) {
            g[pos] = v;
            rowUnk[c]--;
            colUnk[x]--;
            if (!inQ[c]) { inQ[c] = 1; q.push(c); }
          }
        }
      }
    }
    return true;
  }

  initialQueue() {
    const q = [];
    for (let y = 0; y < this.h; y++) q.push(y);
    for (let x = 0; x < this.w; x++) q.push(this.h + x);
    return q;
  }

  unknownCount(rowUnk) {
    let unk = 0;
    for (let i = 0; i < rowUnk.length; i++) unk += rowUnk[i];
    return unk;
  }

  // Single-cell probing: for each unknown cell, try both values with
  // propagation; a value that contradicts forces the other one. Runs in
  // passes over the unknown cells. A pass is only followed by another
  // while it still pays: the unknown count must drop by at least 2% of
  // what the pass started with, unless the puzzle is already in the
  // endgame (<= 60 unknowns), where probing is cheap. Measured on the
  // practice set, productive puzzles drop 8-98% per pass while stalled
  // ones drop under 1.5%, so one pass is all a stalled puzzle pays for.
  probe(g, rowUnk, colUnk, shared) {
    const { w, h } = this;
    let prevUnk = this.unknownCount(rowUnk);
    for (let round = 0; round < 12; round++) {
      for (let cell = 0; cell < g.length; cell++) {
        if (g[cell] !== -1) continue;
        if (shared.probeCalls >= TOTAL_PROBE_CALLS) return true;
        const y = (cell / w) | 0;
        const x = cell % w;
        let can1 = true;
        let can0 = true;
        for (const v of [1, 0]) {
          shared.probeCalls++;
          this.probeCalls++;
          const g2 = g.slice();
          const r2 = rowUnk.slice();
          const c2 = colUnk.slice();
          g2[cell] = v;
          r2[y]--;
          c2[x]--;
          if (!this.propagate(g2, r2, c2, [y, h + x])) {
            if (v === 1) can1 = false; else can0 = false;
          }
        }
        if (!can1 && !can0) return false;
        if (!can1 || !can0) {
          // Exactly one value survives: force it (can1 false => 0, can0 false => 1).
          const v = can1 ? 1 : 0;
          g[cell] = v;
          rowUnk[y]--;
          colUnk[x]--;
          if (!this.propagate(g, rowUnk, colUnk, [y, h + x])) return false;
        }
      }
      const unk = this.unknownCount(rowUnk);
      const drop = prevUnk - unk;
      if (unk === 0 || drop === 0) break;
      if (unk > 60 && drop * 50 < prevUnk) break;
      prevUnk = unk;
    }
    return true;
  }

  pickCell(g, rowUnk, colUnk) {
    const { w, h } = this;
    let best = -1;
    let bestN = 1e9;
    let bestIsRow = true;
    for (let y = 0; y < h; y++) if (rowUnk[y] > 0 && rowUnk[y] < bestN) { bestN = rowUnk[y]; best = y; bestIsRow = true; }
    for (let x = 0; x < w; x++) if (colUnk[x] > 0 && colUnk[x] < bestN) { bestN = colUnk[x]; best = x; bestIsRow = false; }
    if (best < 0) return -1;
    if (bestIsRow) {
      for (let x = 0; x < w; x++) if (g[best * w + x] === -1) return best * w + x;
    } else {
      for (let y = 0; y < h; y++) if (g[y * w + best] === -1) return y * w + best;
    }
    return -1;
  }

  // DFS with propagation. Returns 1 solved, -1 no solution under the
  // current assignment, 0 shared node budget exhausted (sets budgetHit).
  dfs(g, rowUnk, colUnk, shared) {
    this.nodes++;
    shared.nodes++;
    if (shared.nodes > TOTAL_DFS_NODES || shared.nodes - this.dfsStart > PER_PUZZLE_DFS_NODES) { this.budgetHit = true; return 0; }
    if (this.unknownCount(rowUnk) === 0) return 1;
    const cell = this.pickCell(g, rowUnk, colUnk);
    if (cell < 0) return 1;
    const y = (cell / this.w) | 0;
    const x = cell % this.w;
    for (const v of [1, 0]) {
      const g2 = g.slice();
      const r2 = rowUnk.slice();
      const c2 = colUnk.slice();
      g2[cell] = v;
      r2[y]--;
      c2[x]--;
      if (this.propagate(g2, r2, c2, [y, this.h + x])) {
        const r = this.dfs(g2, r2, c2, shared);
        if (r === 1) { g.set(g2); rowUnk.set(r2); colUnk.set(c2); return 1; }
        if (r === 0) return 0;
      }
      if (this.budgetHit) return 0;
    }
    return -1;
  }

  // Solve one puzzle. Returns true when a grid satisfying every clue was
  // found; otherwise the grid holds the best partial assignment.
  solve(p, shared) {
    const w = p.width;
    const h = p.height;
    const g = new Int8Array(w * h).fill(-1);
    const rowUnk = new Int32Array(h).fill(w);
    const colUnk = new Int32Array(w).fill(h);
    if (!this.propagate(g, rowUnk, colUnk, this.initialQueue())) return { grid: g, solved: false };
    if (this.unknownCount(rowUnk) === 0) return { grid: g, solved: true };
    if (!this.probe(g, rowUnk, colUnk, shared)) return { grid: g, solved: false };
    if (this.unknownCount(rowUnk) === 0) return { grid: g, solved: true };
    this.dfsStart = shared.nodes;
    const r = this.dfs(g, rowUnk, colUnk, shared);
    return { grid: g, solved: r === 1 };
  }
}

function gridText(p, g) {
  const lines = [];
  for (let y = 0; y < p.height; y++) {
    let s = '';
    for (let x = 0; x < p.width; x++) s += g[y * p.width + x] === 1 ? '#' : '.';
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

const ids = readdirSync(INPUT_DIR).sort();
const puzzles = ids.map((id) => ({
  id,
  puzzle: parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8')),
}));
// Smallest first: the shared budget is spent where it finishes puzzles.
puzzles.sort((a, b) => (a.puzzle.width * a.puzzle.height) - (b.puzzle.width * b.puzzle.height));

const shared = { nodes: 0, probeCalls: 0 };
for (const { id, puzzle } of puzzles) {
  const solver = new Solver(puzzle);
  const { grid } = solver.solve(puzzle, shared);
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puzzle, grid));
}
