// Nonogram solver. Cell codes are 0 unknown, 1 white, 2 black.
const input = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const output = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const LIMIT = Symbol('work limit');
const TOTAL_WORK = 850_000_000;

function parse(text) {
  const lines = text.trim().split(/\r?\n/);
  const [w, h] = lines.shift().trim().split(/\s+/).map(Number);
  return { w, h, clues: lines.map(line => line.trim().split(/\s+/).map(Number).filter(Boolean)) };
}

// State (j,s) has placed j runs and consumed s optional white cells.
// Its two outgoing edges emit one white cell or a whole run and its separator.
class Line {
  constructor(cells, runs) {
    this.cells = cells;
    this.runs = runs;
    const n = cells.length;
    const k = runs.length;
    const base = this.base = [0];
    for (let j = 0; j < k; j++) base.push(base[j] + runs[j] + (j + 1 < k));
    this.stride = n - base[k] + 1;
    this.size = this.stride * (k + 1);
    this.forward = new Float64Array(this.size);
    this.backward = new Float64Array(this.size);
    this.edge = new Float64Array(this.size);
    this.skip = new Uint8Array(this.size);
    this.white = new Float64Array(n);
    this.black = new Float64Array(n);
    this.zeros = new Uint16Array(n + 1);
    this.logPrefix = new Float64Array(n + 1);
    this.mask = new Uint32Array(2 * Math.ceil(n / 32));
    this.cache = new Array(64);
  }

  analyze(board, incoming) {
    const { cells, runs, base, stride, forward, backward, edge, skip, zeros, logPrefix } = this;
    const n = cells.length;
    const last = this.size - 1;
    let slot = 0;
    if (!incoming) {
      this.mask.fill(0);
      for (let i = 0; i < n; i++) {
        const v = board[cells[i]];
        if (v) this.mask[(i >>> 5) * 2 + v - 1] |= 1 << (i & 31);
      }
      let hash = 17;
      for (const word of this.mask) hash = Math.imul(hash ^ word, 16777619);
      slot = (hash ^ (hash >>> 16)) & 63;
      const hit = this.cache[slot];
      if (hit && hit.key.every((word, i) => word === this.mask[i])) return hit;
    }
    for (let i = 0; i < n; i++) {
      zeros[i + 1] = zeros[i] + (board[cells[i]] === 1);
      if (incoming) logPrefix[i + 1] = logPrefix[i] + incoming[cells[i]];
    }
    forward.fill(0);
    forward[0] = 1;
    for (let j = 0; j <= runs.length; j++) {
      const len = runs[j] || 0;
      const separator = j + 1 < runs.length;
      for (let s = 0; s < stride; s++) {
        const a = j * stride + s;
        const p = base[j] + s;
        const end = p + len;
        skip[a] = s + 1 < stride && board[cells[p]] !== 2;
        if (skip[a]) forward[a + 1] += forward[a];
        edge[a] = 0;
        if (len && zeros[end] === zeros[p] && (!separator || board[cells[end]] !== 2)) {
          edge[a] = incoming ? Math.exp(logPrefix[end] - logPrefix[p]) : 1;
          forward[a + stride] += forward[a] * edge[a];
        }
      }
    }
    const count = forward[last];
    const { white, black } = this;
    white.fill(0);
    black.fill(0);
    backward[last] = 1;
    if (count) for (let j = runs.length; j >= 0; j--) {
      const len = runs[j] || 0;
      for (let s = stride - 1; s >= 0; s--) {
        const a = j * stride + s;
        if (a === last) continue;
        const p = base[j] + s;
        const space = skip[a] ? backward[a + 1] : 0;
        const block = edge[a] ? backward[a + stride] * edge[a] : 0;
        backward[a] = space + block;
        if (!forward[a]) continue;
        if (space) white[p] += forward[a] * space;
        if (block) {
          const weight = forward[a] * block;
          for (let i = p; i < p + len; i++) black[i] += weight;
          if (j + 1 < runs.length) white[p + len] += weight;
        }
      }
    }
    if (incoming) return;
    const forced = [];
    const support = new Float64Array(n);
    if (count) for (let i = 0; i < n; i++) {
      support[i] = Math.min(black[i], white[i]);
      if (!board[cells[i]] && !support[i]) forced.push(cells[i] * 2 + Number(black[i] > 0));
    }
    return this.cache[slot] = { key: this.mask.slice(), count, forced, support };
  }

  // Lazy traversal keeps memory bounded even when billions of placements exist.
  *patterns(board, guidance) {
    this.analyze(board, guidance);
    const { stride, cells, runs, base } = this;
    // Snapshot the DAG because descendant searches reuse this line's scratch space.
    const skip = this.skip.slice(), edge = this.edge.slice(), suffix = this.backward.slice();
    const pattern = new Uint8Array(cells.length).fill(1);
    function* visit(j, s) {
      const a = j * stride + s;
      if (a === suffix.length - 1) { yield pattern; return; }
      const p = base[j] + s;
      const blank = skip[a] ? suffix[a + 1] : 0;
      const fill = edge[a] ? edge[a] * suffix[a + stride] : 0;
      if (blank > fill) yield* visit(j, s + 1);
      if (fill) {
        pattern.fill(2, p, p + runs[j]);
        yield* visit(j + 1, s);
        pattern.fill(1, p, p + runs[j]);
      }
      if (blank && blank <= fill) yield* visit(j, s + 1);
    }
    yield* visit(0, 0);
  }
}

class Solver {
  constructor({ w, h, clues }, budget) {
    this.w = w;
    this.h = h;
    this.work = 0;
    this.limit = this.budget = budget;
    this.lines = clues.map((runs, id) => new Line(Array.from(
      { length: id < h ? w : h }, (_, i) => id < h ? id * w + i : i * w + id - h), runs));
    this.best = new Uint8Array(w * h);
    this.bestLeft = w * h;
    this.root = { board: this.best.slice(), info: [], left: w * h };
    this.msg = [new Float64Array(w * h), new Float64Array(w * h)];
  }

  charge(amount) {
    if (this.work + amount > this.limit) throw LIMIT;
    this.work += amount;
  }

  clone(state) {
    this.charge(1 + (state.board.length >>> 6));
    return { board: state.board.slice(), info: state.info.slice(), left: state.left };
  }

  save(state) {
    if (state.left < this.bestLeft) {
      this.bestLeft = state.left;
      this.best = state.board.slice();
    }
  }

  propagate(state, seeds, initial = false, changes = null) {
    const { board, info } = state;
    const queue = [], queued = new Uint8Array(this.lines.length);
    const enqueue = id => {
      if (!queued[id]) { queued[id] = 1; queue.push(id); }
    };
    const assign = (cell, value, source) => {
      if (board[cell]) return board[cell] === value;
      board[cell] = value;
      if (changes) changes.push(cell);
      state.left--;
      const row = (cell / this.w) | 0, col = this.h + cell % this.w;
      if (row !== source) enqueue(row);
      if (col !== source) enqueue(col);
      return true;
    };
    if (initial) this.lines.forEach((_, id) => enqueue(id));
    for (const code of seeds) if (!assign(code >>> 1, 1 + (code & 1), -1)) return false;
    for (let head = 0; head < queue.length; head++) {
      const id = queue[head], line = this.lines[id];
      queued[id] = 0;
      this.charge(line.size + line.cells.length);
      const result = info[id] = line.analyze(board);
      if (!result.count) return false;
      for (const code of result.forced) assign(code >>> 1, 1 + (code & 1), id);
    }
    return true;
  }

  orderedCells(state, cells) {
    const { info } = state;
    const rank = cell => {
      const x = cell % this.w, y = (cell / this.w) | 0;
      return Math.min(info[y].support[x], info[this.h + x].support[y]);
    };
    return cells.filter(c => !state.board[c]).sort((a, b) => rank(a) - rank(b) || a - b);
  }

  probe(state) {
    const cells = Array.from(state.board.keys());
    const test = group => {
      const branches = [];
      const changes = [];
      for (let bits = 0; bits < (1 << group.length); bits++) {
        const trial = this.clone(state);
        const seeds = group.map((c, i) => 2 * c + ((bits >> i) & 1));
        if (!branches.length) changes.length = 0;
        if (this.propagate(trial, seeds, false, branches.length ? null : changes)) {
          this.save(trial);
          if (!trial.left) return trial;
          branches.push(trial);
        }
      }
      if (!branches.length) return null;
      // Consequences common to all surviving alternatives hold at the parent.
      const common = [];
      const first = branches[0].board;
      this.charge(changes.length);
      for (const c of changes) {
        if (branches.every(b => b.board[c] === first[c]))
          common.push(2 * c + first[c] - 1);
      }
      if (common.length) {
        const next = this.clone(state);
        if (!this.propagate(next, common)) return null;
        Object.assign(state, next);
        this.save(state);
      }
      return state;
    };
    while (state.left) {
      const start = state.left;
      for (const c of this.orderedCells(state, cells)) if (!state.board[c]) {
        const result = test([c]);
        if (result !== state || !state.left) return result;
      }
      if (state.left < start) continue;
      const lines = this.lines.map((_, id) => id).filter(id => state.info[id].count > 1)
        .sort((a, b) => state.info[a].count - state.info[b].count || a - b);
      for (const id of lines.slice(0, 4)) {
        const candidates = this.orderedCells(state, this.lines[id].cells).slice(0, 8);
        for (let i = 0; i < candidates.length; i++) for (const b of candidates.slice(i + 1)) {
          const a = candidates[i];
          if (state.board[a] || state.board[b]) continue;
          const result = test([a, b]);
          if (result !== state || !state.left) return result;
        }
      }
      if (state.left === start) break;
    }
    return state;
  }

  // Sum-product messages estimate which placements agree across intersections.
  // They guide guesses only. Every accepted assignment passes exact propagation.
  beliefs(state, rounds) {
    for (let r = 0; r < rounds; r++) {
      let delta = 0;
      for (let id = 0; id < this.lines.length; id++) {
        if (state.info[id].count <= 1) continue;
        const side = Number(id >= this.h), line = this.lines[id];
        const incoming = this.msg[1 - side], outgoing = this.msg[side];
        this.charge(3 * line.size);
        line.analyze(state.board, incoming);
        for (let i = 0; i < line.cells.length; i++) {
          const cell = line.cells[i];
          if (state.board[cell]) continue;
          const raw = Math.log(line.black[i] / line.white[i]) - incoming[cell];
          const target = Math.max(-8, Math.min(8, raw));
          const step = 0.5 * (target - outgoing[cell]);
          outgoing[cell] += step;
          delta = Math.max(delta, Math.abs(step));
        }
      }
      if (delta < 0.015) break;
    }
  }

  search(state) {
    this.save(state);
    if (!state.left) return true;
    let best = -1;
    for (let id = 0; id < this.lines.length; id++) {
      const count = state.info[id].count;
      if (count > 1 && (best < 0 || count < state.info[best].count)) best = id;
    }
    const line = this.lines[best];
    this.charge(3 * line.size);
    for (const pattern of line.patterns(state.board, this.msg[Number(best < this.h)])) {
      const seeds = [];
      line.cells.forEach((c, i) => { if (!state.board[c]) seeds.push(2 * c + pattern[i] - 1); });
      const child = this.clone(state);
      if (this.propagate(child, seeds) && this.search(child)) return true;
    }
    return false;
  }

  // Recompute the row/column messages after fixing a small confidence tier.
  // All tiers are local to this attempt and may be discarded together.
  decimate(root) {
    const trial = this.clone(root);
    while (trial.left) {
      this.beliefs(trial, 12);
      const board = trial.board;
      const ranked = [];
      for (let c = 0; c < board.length; c++) if (!board[c])
        ranked.push({ c, odds: this.msg[0][c] + this.msg[1][c] });
      ranked.sort((a, b) => Math.abs(b.odds) - Math.abs(a.odds) || a.c - b.c);
      if (trial.left < 100 || Math.abs(ranked[0].odds) < 1.5) return this.search(trial);
      const take = Math.ceil(trial.left / 40);
      const floor = Math.abs(ranked[0].odds) * 0.75;
      const seeds = ranked.slice(0, take).filter(v => Math.abs(v.odds) >= floor)
        .map(v => 2 * v.c + Number(v.odds > 0));
      if (!this.propagate(trial, seeds)) return false;
      this.save(trial);
    }
    return true;
  }

  solve() {
    const root = this.root;
    try {
      if (!this.propagate(root, [], true)) return this.best;
    } catch (e) {
      if (e === LIMIT) return this.best;
      throw e;
    }
    this.save(root);
    if (!root.left) return this.best;
    this.limit = Math.floor(this.budget * 0.32);
    try {
      const result = this.probe(root);
      if (!result || !this.bestLeft) return this.best;
    } catch (e) { if (e !== LIMIT) throw e; }
    this.limit = this.budget;
    try {
      this.beliefs(root, 100);
      // Try a reversible batch of high-confidence guesses, then loosen it.
      for (const threshold of [6, 10, 14]) {
        const seeds = [];
        for (let c = 0; c < root.board.length; c++) {
          const odds = this.msg[0][c] + this.msg[1][c];
          if (!root.board[c] && Math.abs(odds) >= threshold) seeds.push(2 * c + Number(odds > 0));
        }
        if (!seeds.length) continue;
        const trial = this.clone(root);
        this.limit = Math.min(this.budget, this.work + Math.floor(this.budget * 0.1));
        try {
          if (this.propagate(trial, seeds) && this.search(trial)) return this.best;
        } catch (e) { if (e !== LIMIT) throw e; }
      }
      const original = this.msg.map(side => side.slice());
      this.limit = Math.min(this.budget, this.work + Math.floor(this.budget * 0.3));
      try {
        if (this.decimate(root)) return this.best;
      } catch (e) { if (e !== LIMIT) throw e; }
      this.msg = original;
      this.limit = this.budget;
      this.search(root);
    } catch (e) { if (e !== LIMIT) throw e; }
    return this.best;
  }
}

function gridText(p, board) {
  const rows = [];
  for (let y = 0; y < p.h; y++)
    rows.push(Array.from(board.subarray(y * p.w, (y + 1) * p.w), v => v === 2 ? '#' : '.').join(''));
  return rows.join('\n') + '\n';
}

async function main() {
  const { readdirSync, readFileSync, mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const puzzles = readdirSync(input, { withFileTypes: true }).filter(d => d.isDirectory())
    .map(d => ({ id: d.name, ...parse(readFileSync(join(input, d.name, 'puzzle.txt'), 'utf8')) }))
    .sort((a, b) => a.w * a.h - b.w * b.h || (a.id < b.id ? -1 : 1));
  let remaining = TOTAL_WORK;
  let totalWeight = puzzles.reduce((sum, p) => sum + p.w * p.h, 0);
  for (const p of puzzles) {
    const area = p.w * p.h;
    const budget = Math.min(200_000_000, Math.floor(remaining * area / totalWeight));
    const solver = new Solver(p, budget);
    const grid = solver.solve();
    remaining -= solver.work;
    totalWeight -= area;
    mkdirSync(join(output, p.id), { recursive: true });
    writeFileSync(join(output, p.id, 'solution.txt'), gridText(p, grid));
  }
}

main();
