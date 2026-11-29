// Portions ported from xikhar/papertrails src/world/wfc.js — MIT, Copyright (c) 2026 Shikhar
// Portions ported from xikhar/papertrails src/world/world.js — MIT, Copyright (c) 2026 Shikhar
//
// Deterministic, order-independent chunked Wave Function Collapse for 3a/3d, plus a reveal scheduler and a
// floating-origin helper for endless tile worlds.
//
//  * A chunk is solved from (seed, cx, cz) ONLY: the same chunk is identical whatever order chunks are generated or
//    evicted in. All scratch lives on the generator instance; nothing carries over between `generate()` calls.
//  * Border sockets are decided before any collapse by stateless hash fields keyed by the shared border, so both
//    neighbours of a seam see the same sockets:
//      - `parity` channels (rivers): every chunk corner gets a 0/1 stripe label; a border carries the feature iff its
//        two corners differ. Any labelling gives every chunk an even number of crossings => no dead ends at seams.
//      - `tree` channels (roads): every chunk owns one link to its north or east neighbour, plus hashed extra links.
//      - `random` channels: a border carries the feature with probability `density`.
//    Crossings never sit on a chunk corner cell, so a fallback fill can always terminate them.
//  * Inside the chunk: lowest-Shannon-entropy collapse, weighted pick, arc propagation to a fixpoint, chronological
//    backtracking (ban the failed pick) within a budget, restarts with a new RNG stream, and finally a guaranteed
//    stub fill (filler tile + one terminator tile per crossing) so the contradiction rate is 0 with fallback on.
//
// Simulation code: no Math.random / Date / performance. Everything derives from hashes of (seed, coords).

const DX = [0, 1, 0, -1]; // n e s w
const DZ = [-1, 0, 1, 0];
const OPP = [2, 3, 0, 1];

const MODE_PARITY = 0;
const MODE_TREE = 1;
const MODE_RANDOM = 2;

function mix32(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h; // int32: stays unboxed in V8 across call boundaries
}

/** Stateless 32-bit hash of three int32 values. */
function hash3(a, b, c) {
  return mix32(Math.imul(a | 0, 0x9e3779b1) ^ mix32(Math.imul(b | 0, 0x85ebca77) ^ mix32(c | 0)));
}

const u01 = (a, b, c) => (hash3(a, b, c) >>> 0) / 4294967296;

function popcount(v) {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// ------------------------------------------------------------------------------------------------ tileset

/**
 * @typedef {object} WfcTileDef
 * @property {string} id Unique tile id.
 * @property {string[]} sockets Socket names on the [north, east, south, west] sides (north = -z).
 * @property {number} [weight=1] Relative frequency of the tile; split evenly over its distinct rotation variants.
 *   A weight of 0 keeps the tile out of the solver but still available to the fallback fill.
 * @property {boolean|number[]} [rotations=false] `true` = all four 90° clockwise rotations, or an explicit list of
 *   quarter turns. Rotations with identical socket signatures collapse into one variant.
 */

/**
 * Edge-socket tileset for {@link WfcChunkGen}. Two cells are compatible when the facing sockets are equal.
 * Every (tile, rotation) pair becomes a solver "variant"; results store variant indices.
 */
export class WfcTileset {
  /**
   * @param {object} options
   * @param {string[]} options.sockets Socket names; the index of a name is its socket id.
   * @param {WfcTileDef[]} options.tiles Tile definitions.
   * @param {string} [options.fillerSocket] Socket used on chunk borders where no channel crosses (default: first socket).
   * @param {string} [options.fallbackTile] Tile used by the fallback fill (default: heaviest all-filler variant).
   */
  constructor({ sockets, tiles, fillerSocket, fallbackTile } = {}) {
    if (!Array.isArray(sockets) || sockets.length === 0) throw new Error("WfcTileset: `sockets` must be a non-empty array of names");
    if (sockets.length > 255) throw new Error("WfcTileset: at most 255 sockets");
    if (!Array.isArray(tiles) || tiles.length === 0) throw new Error("WfcTileset: `tiles` must be a non-empty array");
    const sockIdx = new Map();
    sockets.forEach((name, i) => {
      if (sockIdx.has(name)) throw new Error(`WfcTileset: duplicate socket "${name}"`);
      sockIdx.set(name, i);
    });
    const resolve = (name, where) => {
      const i = sockIdx.get(name);
      if (i === undefined) throw new Error(`WfcTileset: unknown socket "${name}" in ${where}`);
      return i;
    };
    /** @type {readonly string[]} */
    this.sockets = Object.freeze(sockets.slice());
    this.socketCount = sockets.length;
    /** Socket id placed on chunk borders without a crossing. */
    this.fillerSocket = resolve(fillerSocket ?? sockets[0], "fillerSocket");
    this._sockIdx = sockIdx;
    this._tileIdx = new Map();

    const vTile = [];
    const vRot = [];
    const vSock = [];
    const vWeight = [];
    tiles.forEach((t, ti) => {
      if (!t || typeof t.id !== "string") throw new Error(`WfcTileset: tile #${ti} needs a string id`);
      if (this._tileIdx.has(t.id)) throw new Error(`WfcTileset: duplicate tile "${t.id}"`);
      if (!Array.isArray(t.sockets) || t.sockets.length !== 4) throw new Error(`WfcTileset: tile "${t.id}" needs 4 sockets [n, e, s, w]`);
      const weight = t.weight ?? 1;
      if (!(weight >= 0) || !Number.isFinite(weight)) throw new Error(`WfcTileset: tile "${t.id}" weight must be a finite number >= 0`);
      this._tileIdx.set(t.id, ti);
      const base = t.sockets.map((s) => resolve(s, `tile "${t.id}"`));
      const rots = t.rotations === true ? [0, 1, 2, 3] : Array.isArray(t.rotations) ? t.rotations : [0];
      const seen = new Set();
      const mine = [];
      for (const r of rots) {
        if (!Number.isInteger(r) || r < 0 || r > 3) throw new Error(`WfcTileset: tile "${t.id}" rotation ${r} is not 0..3`);
        const sig = [0, 0, 0, 0];
        for (let d = 0; d < 4; d++) sig[(d + r) & 3] = base[d];
        const key = sig.join(",");
        if (seen.has(key)) continue;
        seen.add(key);
        mine.push([r, sig]);
      }
      for (const [r, sig] of mine) {
        vTile.push(ti);
        vRot.push(r);
        vSock.push(...sig);
        vWeight.push(weight / mine.length);
      }
    });
    if (vTile.length > 32767) throw new Error("WfcTileset: too many variants");

    /** @type {readonly string[]} */
    this.tileIds = Object.freeze(tiles.map((t) => t.id));
    this.tileCount = tiles.length;
    this.variantCount = vTile.length;
    /** Tile index of each variant. */
    this.variantTile = Int16Array.from(vTile);
    /** Clockwise quarter turns of each variant. */
    this.variantRot = Uint8Array.from(vRot);
    /** Socket ids, 4 per variant in [n, e, s, w] order. */
    this.variantSockets = Uint8Array.from(vSock);
    /** Solver weight of each variant (tile weight / distinct rotations). */
    this.variantWeight = Float64Array.from(vWeight);
    /** 32-bit words per domain bitset. */
    this.wordCount = Math.ceil(this.variantCount / 32);

    const S = this.socketCount;
    const W = this.wordCount;
    const V = this.variantCount;
    // sideMask[(dir * S + socket) * W + word]: variants with `socket` on side `dir`
    this.sideMask = new Int32Array(4 * S * W);
    for (let v = 0; v < V; v++) {
      for (let d = 0; d < 4; d++) this.sideMask[(d * S + vSock[v * 4 + d]) * W + (v >> 5)] |= 1 << (v & 31);
    }

    const F = this.fillerSocket;
    const allFiller = (v) => vSock[v * 4] === F && vSock[v * 4 + 1] === F && vSock[v * 4 + 2] === F && vSock[v * 4 + 3] === F;
    /** Variant used for every non-crossing cell by the fallback fill (-1 = none). */
    this.fillerVariant = -1;
    if (fallbackTile !== undefined) {
      const ti = this._tileIdx.get(fallbackTile);
      if (ti === undefined) throw new Error(`WfcTileset: unknown fallbackTile "${fallbackTile}"`);
      for (let v = 0; v < V && this.fillerVariant < 0; v++) if (vTile[v] === ti && allFiller(v)) this.fillerVariant = v;
      if (this.fillerVariant < 0) throw new Error(`WfcTileset: fallbackTile "${fallbackTile}" must show the filler socket on all sides`);
    } else {
      for (let v = 0; v < V; v++) if (allFiller(v) && (this.fillerVariant < 0 || vWeight[v] > vWeight[this.fillerVariant])) this.fillerVariant = v;
    }
    /** terminators[socket * 4 + dir]: variant with `socket` on side `dir` and filler elsewhere (-1 = none). */
    this.terminators = new Int16Array(S * 4).fill(-1);
    for (let v = 0; v < V; v++) {
      let side = -1;
      let n = 0;
      for (let d = 0; d < 4; d++) if (vSock[v * 4 + d] !== F) { side = d; n++; }
      if (n !== 1) continue;
      const k = vSock[v * 4 + side] * 4 + side;
      const cur = this.terminators[k];
      if (cur < 0 || vWeight[v] > vWeight[cur]) this.terminators[k] = v;
    }
  }

  /** Socket id of a socket name, or -1. @param {string} name @returns {number} */
  socketIndex(name) {
    const i = this._sockIdx.get(name);
    return i === undefined ? -1 : i;
  }

  /** Tile index of a tile id, or -1. @param {string} id @returns {number} */
  tileIndex(id) {
    const i = this._tileIdx.get(id);
    return i === undefined ? -1 : i;
  }

  /** Socket id on side `dir` (0 n, 1 e, 2 s, 3 w) of a variant. @param {number} variant @param {number} dir @returns {number} */
  variantSocket(variant, dir) {
    return this.variantSockets[variant * 4 + dir];
  }

  /** Tile id string of a variant. @param {number} variant @returns {string} */
  variantTileId(variant) {
    return this.tileIds[this.variantTile[variant]];
  }

  /**
   * True when variant `b`, placed on side `dir` of variant `a`, shares the facing socket.
   * @param {number} a @param {number} dir @param {number} b @returns {boolean}
   */
  compatible(a, dir, b) {
    return this.variantSockets[a * 4 + dir] === this.variantSockets[b * 4 + OPP[dir]];
  }

  /** True when the fallback fill can terminate a crossing of `socket` on every side. @param {number} socket @returns {boolean} */
  canTerminate(socket) {
    if (socket === this.fillerSocket) return this.fillerVariant >= 0;
    for (let d = 0; d < 4; d++) if (this.terminators[socket * 4 + d] < 0) return false;
    return this.fillerVariant >= 0;
  }
}

/**
 * Demo grass / road / river tileset (sockets "grass", "road", "river"; filler "grass"). Pair it with
 * {@link DEMO_WFC_CHANNELS}. Includes road ends and river springs (fallback terminators) and a bridge.
 * @returns {WfcTileset}
 */
export function createDemoWfcTileset() {
  const G = "grass";
  const R = "road";
  const W = "river";
  return new WfcTileset({
    sockets: [G, R, W],
    fillerSocket: G,
    tiles: [
      { id: "grass", sockets: [G, G, G, G], weight: 14 },
      { id: "road_straight", sockets: [R, G, R, G], weight: 2, rotations: true },
      { id: "road_corner", sockets: [R, R, G, G], weight: 1.6, rotations: true },
      { id: "road_t", sockets: [R, R, G, R], weight: 0.35, rotations: true },
      { id: "road_cross", sockets: [R, R, R, R], weight: 0.08 },
      { id: "road_end", sockets: [R, G, G, G], weight: 0.12, rotations: true },
      { id: "river_straight", sockets: [W, G, W, G], weight: 2, rotations: true },
      { id: "river_corner", sockets: [W, W, G, G], weight: 1.4, rotations: true },
      { id: "river_spring", sockets: [W, G, G, G], weight: 0.04, rotations: true },
      { id: "bridge", sockets: [R, W, R, W], weight: 0.5, rotations: true },
    ],
  });
}

/**
 * @typedef {object} WfcChannelDef
 * @property {string} socket Socket name carried across chunk borders (must not be the filler socket).
 * @property {"parity"|"tree"|"random"} mode Border field. `parity`: corner stripe labels (even crossings per chunk).
 *   `tree`: each chunk links north or east, plus `extra` links. `random`: each border with probability `density`.
 * @property {number} [spacing=3] parity: stripe width in chunks.
 * @property {number} [warp=1.5] parity: stripe warp amplitude in chunks.
 * @property {number} [warpPeriod=6] parity: warp noise period in chunks.
 * @property {number} [tilt=0.5] parity: max |slope| of the stripe direction (picked from the seed).
 * @property {number} [extra=0.25] tree: probability of an extra link per chunk side.
 * @property {number} [density=0.3] random: probability that a border carries the socket.
 */

/** Demo border channels for {@link createDemoWfcTileset}: meandering endless rivers + a connected road network. */
export const DEMO_WFC_CHANNELS = Object.freeze([
  Object.freeze({ socket: "river", mode: "parity", spacing: 3, warp: 1.5, warpPeriod: 6, tilt: 0.5 }),
  Object.freeze({ socket: "road", mode: "tree", extra: 0.25 }),
]);

/**
 * @typedef {object} WfcChunkResult
 * @property {number} cx Chunk x.
 * @property {number} cz Chunk z.
 * @property {number} size Chunk edge in cells.
 * @property {Int16Array} cells Variant index per cell, row-major (`lz * size + lx`); -1 only when unsolved without fallback.
 * @property {boolean} ok Every cell holds a variant and every adjacency is compatible.
 * @property {boolean} fallback The stub fill was used.
 * @property {number} attempts Solver attempts used.
 * @property {number} backtracks Backtracks over all attempts.
 */

/**
 * Deterministic chunked WFC. `generate(cx, cz)` depends only on (seed, cx, cz); seams match in any generation order.
 * World cell (x, z) = (cx * size + lx, cz * size + lz); north is -z.
 *
 * Wiring to {@link ChunkStreamer}: from a {@link ChunkRevealScheduler} `onRequest(cx, cz)` call
 * `streamer.enqueueCommit(ChunkRevealScheduler.keyOf(cx, cz), () => build(gen.generate(cx, cz, out)))`
 * and `streamer.cancelCommits(key)` from `onCancel`.
 */
export class WfcChunkGen {
  /**
   * @param {object} options
   * @param {WfcTileset} options.tileset
   * @param {number} [options.chunkSize=8] Cells per chunk edge (>= 3, and >= channels + 2).
   * @param {number} [options.seed=1] World seed (int32).
   * @param {ReadonlyArray<WfcChannelDef>} [options.channels=[]] Border crossing channels.
   * @param {boolean} [options.fallback=true] Use the stub fill when every attempt fails (requires terminators).
   * @param {number} [options.maxAttempts=4] Restarts (each with a fresh RNG stream) before falling back.
   * @param {number} [options.maxBacktracks=256] Backtrack budget per attempt.
   */
  constructor({ tileset, chunkSize = 8, seed = 1, channels = [], fallback = true, maxAttempts = 4, maxBacktracks = 256 } = {}) {
    if (!(tileset instanceof WfcTileset)) throw new Error("WfcChunkGen: `tileset` must be a WfcTileset");
    if (!Number.isInteger(chunkSize) || chunkSize < 3 || chunkSize > 128) throw new Error("WfcChunkGen: chunkSize must be an integer in 3..128");
    if (channels.length > chunkSize - 2) throw new Error("WfcChunkGen: at most chunkSize - 2 channels");
    this.tileset = tileset;
    this.chunkSize = chunkSize;
    this.seed = seed | 0;
    this.fallback = !!fallback;
    this.maxAttempts = Math.max(1, maxAttempts | 0);
    this.maxBacktracks = Math.max(0, maxBacktracks | 0);

    this._channels = channels.map((c, ci) => {
      const socket = tileset.socketIndex(c.socket);
      if (socket < 0) throw new Error(`WfcChunkGen: unknown channel socket "${c.socket}"`);
      if (socket === tileset.fillerSocket) throw new Error("WfcChunkGen: a channel cannot carry the filler socket");
      const mode = c.mode === "parity" ? MODE_PARITY : c.mode === "tree" ? MODE_TREE : c.mode === "random" ? MODE_RANDOM : -1;
      if (mode < 0) throw new Error(`WfcChunkGen: unknown channel mode "${c.mode}"`);
      if (this.fallback && !tileset.canTerminate(socket)) {
        throw new Error(`WfcChunkGen: fallback needs a filler tile and a one-sided "${c.socket}" terminator for every side`);
      }
      const salt = Math.imul(this.seed, 31) + 1009 * (ci + 1);
      const tilt = c.tilt ?? 0.5;
      return {
        socket,
        mode,
        salt: salt | 0,
        spacing: Math.max(1e-6, c.spacing ?? 3),
        warp: c.warp ?? 1.5,
        warpPeriod: Math.max(1e-6, c.warpPeriod ?? 6),
        slope: (u01(this.seed, ci, 0x51a7) * 2 - 1) * tilt,
        // probabilities as uint32 cut-offs: compared against raw hashes (no float leaves a call)
        extraCut: Math.max(0, Math.min(1, c.extra ?? 0.25)) * 4294967296,
        densityCut: Math.max(0, Math.min(1, c.density ?? 0.3)) * 4294967296,
      };
    });
    if (this.fallback && tileset.fillerVariant < 0) throw new Error("WfcChunkGen: fallback needs an all-filler tile");

    const N = chunkSize;
    const NN = N * N;
    const W = tileset.wordCount;
    this._base = new Int32Array(W); // every variant with weight > 0
    for (let v = 0; v < tileset.variantCount; v++) if (tileset.variantWeight[v] > 0) this._base[v >> 5] |= 1 << (v & 31);
    this._wlogw = new Float64Array(tileset.variantCount);
    for (let v = 0; v < tileset.variantCount; v++) {
      const w = tileset.variantWeight[v];
      this._wlogw[v] = w > 0 ? w * Math.log(w) : 0;
    }
    this._border = new Int16Array(4 * N);
    this._taken = new Uint8Array(N);
    this._dom = new Int32Array(NN * W);
    this._res = new Int16Array(NN);
    this._ent = new Float64Array(NN);
    this._entOk = new Uint8Array(NN);
    this._queue = new Int32Array(NN);
    this._inQueue = new Uint8Array(NN);
    this._qHead = 0;
    this._qLen = 0;
    this._allowed = new Int32Array(W);
    this._stDom = new Int32Array((NN + 1) * NN * W);
    this._stRes = new Int16Array((NN + 1) * NN);
    this._stCell = new Int32Array(NN + 1);
    this._stVar = new Int32Array(NN + 1);
    this._rng = new Int32Array(1); // Mulberry32 state (typed slot: no boxed number stores)
    this._bt = 0;
    /** Cumulative solver counters. */
    this.stats = { chunks: 0, attempts: 0, backtracks: 0, fallbackChunks: 0, failedChunks: 0 };
  }

  /** Allocates a result buffer for {@link WfcChunkGen#generate}. @returns {WfcChunkResult} */
  createResult() {
    const N = this.chunkSize;
    return { cx: 0, cz: 0, size: N, cells: new Int16Array(N * N), ok: false, fallback: false, attempts: 0, backtracks: 0 };
  }

  /**
   * Solves chunk (cx, cz). Allocation-free when `out` is given.
   * @param {number} cx @param {number} cz
   * @param {WfcChunkResult} [out]
   * @returns {WfcChunkResult}
   */
  generate(cx, cz, out = this.createResult()) {
    cx |= 0;
    cz |= 0;
    if (out.cells.length !== this.chunkSize * this.chunkSize) throw new Error("WfcChunkGen: result buffer size mismatch");
    this._computeBorders(cx, cz, this._border);
    this._bt = 0;
    let done = false;
    let attempt = 0;
    while (attempt < this.maxAttempts && !done) {
      this._rng[0] = hash3(cx, cz, (Math.imul(this.seed, 31) + Math.imul(attempt, 7919) + 17) | 0);
      attempt++;
      done = this._solve();
    }
    let usedFallback = false;
    if (!done && this.fallback) {
      this._stubFill();
      usedFallback = true;
    }
    out.cx = cx;
    out.cz = cz;
    out.cells.set(this._res);
    out.ok = done || usedFallback;
    out.fallback = usedFallback;
    out.attempts = attempt;
    out.backtracks = this._bt;
    const st = this.stats;
    st.chunks++;
    st.attempts += attempt;
    st.backtracks += this._bt;
    if (usedFallback) st.fallbackChunks++;
    if (!out.ok) st.failedChunks++;
    return out;
  }

  /**
   * Pre-decided border sockets of chunk (cx, cz): `out[side * size + k]`, side 0 n, 1 e, 2 s, 3 w; k = local x on
   * n/s and local z on e/w. Neighbouring chunks always agree on their shared border.
   * @param {number} cx @param {number} cz
   * @param {Int16Array} [out]
   * @returns {Int16Array}
   */
  borderSockets(cx, cz, out = new Int16Array(4 * this.chunkSize)) {
    this._computeBorders(cx | 0, cz | 0, out);
    return out;
  }

  // ---------------------------------------------------------------------------------------------- border fields

  /** Stripe label (0/1) of chunk corner (kx, kz): warped bands, value noise inlined so only an int leaves the call. */
  _label(ch, kx, kz) {
    const gx = kx / ch.warpPeriod;
    const gz = kz / ch.warpPeriod;
    const x0 = Math.floor(gx);
    const z0 = Math.floor(gz);
    let fx = gx - x0;
    let fz = gz - z0;
    fx = fx * fx * (3 - 2 * fx);
    fz = fz * fz * (3 - 2 * fz);
    const a = u01(x0, z0, ch.salt);
    const b = u01(x0 + 1, z0, ch.salt);
    const c = u01(x0, z0 + 1, ch.salt);
    const d = u01(x0 + 1, z0 + 1, ch.salt);
    const top = a + (b - a) * fx;
    const noise = top + (c + (d - c) * fx - top) * fz;
    const f = (kz + kx * ch.slope + ch.warp * (noise * 2 - 1)) / ch.spacing;
    return Math.floor(f) & 1;
  }

  /** kind 0 = H(kx,kz): north border of chunk (kx,kz); kind 1 = V(kx,kz): west border of chunk (kx,kz). */
  _present(ch, kind, kx, kz) {
    if (ch.mode === MODE_PARITY) {
      return kind === 0 ? this._label(ch, kx, kz) !== this._label(ch, kx + 1, kz) : this._label(ch, kx, kz) !== this._label(ch, kx, kz + 1);
    }
    if (ch.mode === MODE_TREE) {
      const ox = kind === 0 ? kx : kx - 1; // chunk that owns the link
      const want = kind === 0 ? 0 : 1; // 0 = north link, 1 = east link
      return (hash3(ox, kz, ch.salt) & 1) === want || hash3(ox, kz, ch.salt + 1 + want) >>> 0 < ch.extraCut;
    }
    return hash3(kx, kz, ch.salt + 3 + kind) >>> 0 < ch.densityCut;
  }

  _placeBorder(kind, kx, kz, side, out) {
    const N = this.chunkSize;
    const taken = this._taken;
    taken.fill(0);
    const span = N - 2;
    for (let ci = 0; ci < this._channels.length; ci++) {
      const ch = this._channels[ci];
      if (!this._present(ch, kind, kx, kz)) continue;
      const start = (hash3(kx, kz, ch.salt + 7 + kind * 13) >>> 0) % span;
      let slot = -1;
      for (let t = 0; t < span && slot < 0; t++) {
        const q = 1 + ((start + t) % span);
        if (!taken[q] && !taken[q - 1] && !taken[q + 1]) slot = q;
      }
      for (let t = 0; t < span && slot < 0; t++) {
        const q = 1 + ((start + t) % span);
        if (!taken[q]) slot = q;
      }
      taken[slot] = 1;
      out[side * N + slot] = ch.socket;
    }
  }

  _computeBorders(cx, cz, out) {
    out.fill(this.tileset.fillerSocket);
    if (this._channels.length === 0) return;
    this._placeBorder(0, cx, cz, 0, out);
    this._placeBorder(1, cx + 1, cz, 1, out);
    this._placeBorder(0, cx, cz + 1, 2, out);
    this._placeBorder(1, cx, cz, 3, out);
  }

  // ---------------------------------------------------------------------------------------------- solver

  /** Mulberry32 step, bit-identical to `createSeededRng` but reseedable without allocating a closure. */
  _rand() {
    const s = (this._rng[0] = (this._rng[0] + 0x6d2b79f5) | 0);
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  _enqueue(i) {
    if (this._inQueue[i]) return;
    const NN = this._res.length;
    this._inQueue[i] = 1;
    this._queue[(this._qHead + this._qLen) % NN] = i;
    this._qLen++;
  }

  _clearQueue() {
    this._qHead = 0;
    this._qLen = 0;
    this._inQueue.fill(0);
  }

  _propagate() {
    const N = this.chunkSize;
    const NN = N * N;
    const ts = this.tileset;
    const W = ts.wordCount;
    const S = ts.socketCount;
    const mask = ts.sideMask;
    const dom = this._dom;
    const allowed = this._allowed;
    while (this._qLen > 0) {
      const i = this._queue[this._qHead];
      this._qHead = (this._qHead + 1) % NN;
      this._qLen--;
      this._inQueue[i] = 0;
      const x = i % N;
      const z = (i / N) | 0;
      const ib = i * W;
      for (let d = 0; d < 4; d++) {
        const x2 = x + DX[d];
        const z2 = z + DZ[d];
        if (x2 < 0 || z2 < 0 || x2 >= N || z2 >= N) continue;
        const j = z2 * N + x2;
        const jb = j * W;
        const od = OPP[d];
        allowed.fill(0);
        for (let s = 0; s < S; s++) {
          const mb = (d * S + s) * W;
          let hit = 0;
          for (let w = 0; w < W; w++) hit |= dom[ib + w] & mask[mb + w];
          if (hit === 0) continue;
          const ob = (od * S + s) * W;
          for (let w = 0; w < W; w++) allowed[w] |= mask[ob + w];
        }
        let changed = false;
        let any = 0;
        for (let w = 0; w < W; w++) {
          const nv = dom[jb + w] & allowed[w];
          if (nv !== dom[jb + w]) {
            dom[jb + w] = nv;
            changed = true;
          }
          any |= nv;
        }
        if (!changed) continue;
        this._entOk[j] = 0;
        if (any === 0) {
          this._clearQueue();
          return false;
        }
        this._enqueue(j);
      }
    }
    this._qHead = 0;
    return true;
  }

  _entropy(i) {
    const W = this.tileset.wordCount;
    const wt = this.tileset.variantWeight;
    const wl = this._wlogw;
    const dom = this._dom;
    let sum = 0;
    let sl = 0;
    for (let w = 0; w < W; w++) {
      let m = dom[i * W + w];
      while (m !== 0) {
        const v = (w << 5) + (31 - Math.clz32(m & -m));
        m &= m - 1;
        sum += wt[v];
        sl += wl[v];
      }
    }
    return Math.log(sum) - sl / sum + this._rand() * 1e-6;
  }

  _pick(i) {
    const W = this.tileset.wordCount;
    const wt = this.tileset.variantWeight;
    const dom = this._dom;
    let sum = 0;
    for (let w = 0; w < W; w++) {
      let m = dom[i * W + w];
      while (m !== 0) {
        sum += wt[(w << 5) + (31 - Math.clz32(m & -m))];
        m &= m - 1;
      }
    }
    let r = this._rand() * sum;
    let last = -1;
    for (let w = 0; w < W; w++) {
      let m = dom[i * W + w];
      while (m !== 0) {
        const v = (w << 5) + (31 - Math.clz32(m & -m));
        m &= m - 1;
        last = v;
        r -= wt[v];
        if (r < 0) return v;
      }
    }
    return last;
  }

  _countAndSingle(i) {
    const W = this.tileset.wordCount;
    const dom = this._dom;
    let n = 0;
    let single = -1;
    for (let w = 0; w < W; w++) {
      const m = dom[i * W + w];
      if (m === 0) continue;
      n += popcount(m);
      single = (w << 5) + (31 - Math.clz32(m));
    }
    return n === 1 ? single : n === 0 ? -2 : -1;
  }

  _solve() {
    const N = this.chunkSize;
    const NN = N * N;
    const ts = this.tileset;
    const W = ts.wordCount;
    const S = ts.socketCount;
    const mask = ts.sideMask;
    const dom = this._dom;
    const res = this._res;
    const base = this._base;
    const border = this._border;
    this._clearQueue();
    for (let i = 0; i < NN; i++) {
      for (let w = 0; w < W; w++) dom[i * W + w] = base[w];
      res[i] = -1;
      this._entOk[i] = 0;
    }
    for (let d = 0; d < 4; d++) {
      for (let k = 0; k < N; k++) {
        const i = d === 0 ? k : d === 1 ? k * N + N - 1 : d === 2 ? (N - 1) * N + k : k * N;
        const mb = (d * S + border[d * N + k]) * W;
        for (let w = 0; w < W; w++) dom[i * W + w] &= mask[mb + w];
      }
    }
    for (let i = 0; i < NN; i++) {
      let any = 0;
      for (let w = 0; w < W; w++) any |= dom[i * W + w];
      if (any === 0) return false;
      this._enqueue(i);
    }
    if (!this._propagate()) return false;

    const stDom = this._stDom;
    const stRes = this._stRes;
    const DW = NN * W;
    let depth = 0;
    let backtracks = 0;
    for (;;) {
      let best = -1;
      let bestE = Infinity;
      for (let i = 0; i < NN; i++) {
        if (res[i] >= 0) continue;
        const single = this._countAndSingle(i);
        if (single >= 0) {
          res[i] = single;
          continue;
        }
        if (!this._entOk[i]) {
          this._ent[i] = this._entropy(i);
          this._entOk[i] = 1;
        }
        if (this._ent[i] < bestE) {
          bestE = this._ent[i];
          best = i;
        }
      }
      if (best < 0) return true;
      // observe: snapshot, collapse the lowest-entropy cell
      const so = depth * DW;
      for (let k = 0; k < DW; k++) stDom[so + k] = dom[k];
      const ro = depth * NN;
      for (let k = 0; k < NN; k++) stRes[ro + k] = res[k];
      const v = this._pick(best);
      this._stCell[depth] = best;
      this._stVar[depth] = v;
      depth++;
      for (let w = 0; w < W; w++) dom[best * W + w] = (v >> 5) === w ? 1 << (v & 31) : 0;
      res[best] = v;
      this._entOk[best] = 0;
      this._enqueue(best);
      let ok = this._propagate();
      while (!ok) {
        // contradiction: undo the newest decision, ban it, retry from there
        this._bt++;
        if (++backtracks > this.maxBacktracks || depth === 0) return false;
        depth--;
        const bo = depth * DW;
        for (let k = 0; k < DW; k++) dom[k] = stDom[bo + k];
        const bro = depth * NN;
        for (let k = 0; k < NN; k++) res[k] = stRes[bro + k];
        this._entOk.fill(0);
        const c = this._stCell[depth];
        const b = this._stVar[depth];
        dom[c * W + (b >> 5)] &= ~(1 << (b & 31));
        let any = 0;
        for (let w = 0; w < W; w++) any |= dom[c * W + w];
        if (any === 0) continue;
        this._enqueue(c);
        ok = this._propagate();
      }
    }
  }

  /** Guaranteed-valid last resort: filler everywhere, each border crossing terminated where it enters. */
  _stubFill() {
    const N = this.chunkSize;
    const ts = this.tileset;
    const F = ts.fillerSocket;
    const res = this._res;
    res.fill(ts.fillerVariant);
    const border = this._border;
    for (let d = 0; d < 4; d++) {
      for (let k = 0; k < N; k++) {
        const s = border[d * N + k];
        if (s === F) continue;
        const i = d === 0 ? k : d === 1 ? k * N + N - 1 : d === 2 ? (N - 1) * N + k : k * N;
        res[i] = ts.terminators[s * 4 + d];
      }
    }
  }
}

// ------------------------------------------------------------------------------------------------ reveal scheduler

const ST_FREE = 0;
const ST_PENDING = 1;
const ST_ENTERING = 2;
const ST_SHOWN = 3;
const ST_EXITING = 4;

/**
 * Decides which grid cells (chunks or tiles) around a moving focus are revealed, and when.
 * - Revealed region: within `revealRadius` of a point `forwardBias` cells ahead along the heading, or within
 *   `nearRadius` of the focus, and no more than `behindLimit` cells behind the focus.
 * - Entry is delayed by `rippleDelay` seconds per cell of distance (+ deterministic jitter) => a ripple outward.
 * - Exit requires leaving the region grown by `hysteresis` cells, and `minToggleInterval` seconds since the last
 *   flip => no flicker at the boundary.
 * - Progress is 0..1, integrated by dt with sub-frame carry (frame-rate independent).
 * Records live in fixed typed-array pools (zero per-frame allocation). Handles passed to callbacks and returned by
 * {@link ChunkRevealScheduler#activeAt} stay valid until `onRelease` / `onCancel` for that handle.
 */
export class ChunkRevealScheduler {
  /**
   * @param {object} [options]
   * @param {number} [options.cellSize=1] World units per scheduled cell; cell (cx, cz) spans [cx, cx+1) * cellSize.
   * @param {number} [options.revealRadius=4] Cells.
   * @param {number} [options.nearRadius=2] Cells around the focus that are revealed regardless of heading.
   * @param {number} [options.forwardBias=1.5] Cells the reveal circle is pushed ahead along the heading.
   * @param {number} [options.behindLimit=Infinity] Cells behind the focus (along the heading) beyond which cells exit.
   * @param {number} [options.hysteresis=1] Extra cells a revealed cell must be outside before it exits.
   * @param {number} [options.rippleDelay=0.06] Entry delay in seconds per cell of distance from the focus.
   * @param {number} [options.rippleJitter=0.03] Max ± deterministic jitter added to entry delays (seconds).
   * @param {number} [options.exitStagger=0] Exit delay in seconds per cell of sideways distance from the heading line.
   * @param {number} [options.enterDuration=0.4] Seconds for progress 0 → 1.
   * @param {number} [options.exitDuration=0.3] Seconds for progress 1 → 0.
   * @param {number} [options.minToggleInterval=0.35] Min seconds between an enter and an exit flip of one cell.
   * @param {number} [options.maxStartsPerUpdate=Infinity] Max pending cells that may start entering per update.
   * @param {number} [options.capacity=1024] Max tracked cells.
   * @param {number} [options.seed=0] Jitter seed.
   * @param {(cx: number, cz: number, handle: number) => void} [options.onRequest] Cell became wanted (pending); start loading.
   * @param {(cx: number, cz: number, handle: number) => void} [options.onCancel] Pending cell no longer wanted; released.
   * @param {(cx: number, cz: number, handle: number) => void} [options.onEnter] Cell starts entering (progress rising).
   * @param {(cx: number, cz: number, handle: number) => void} [options.onExit] Cell starts exiting.
   * @param {(cx: number, cz: number, handle: number) => void} [options.onRelease] Exit finished; record released.
   */
  constructor({
    cellSize = 1,
    revealRadius = 4,
    nearRadius = 2,
    forwardBias = 1.5,
    behindLimit = Infinity,
    hysteresis = 1,
    rippleDelay = 0.06,
    rippleJitter = 0.03,
    exitStagger = 0,
    enterDuration = 0.4,
    exitDuration = 0.3,
    minToggleInterval = 0.35,
    maxStartsPerUpdate = Infinity,
    capacity = 1024,
    seed = 0,
    onRequest = null,
    onCancel = null,
    onEnter = null,
    onExit = null,
    onRelease = null,
  } = {}) {
    this.cellSize = cellSize;
    this.revealRadius = revealRadius;
    this.nearRadius = nearRadius;
    this.forwardBias = forwardBias;
    this.behindLimit = behindLimit;
    this.hysteresis = Math.max(0, hysteresis);
    this.rippleDelay = rippleDelay;
    this.rippleJitter = rippleJitter;
    this.exitStagger = exitStagger;
    this.enterDuration = enterDuration;
    this.exitDuration = exitDuration;
    this.minToggleInterval = minToggleInterval;
    this.maxStartsPerUpdate = maxStartsPerUpdate;
    this.seed = seed | 0;
    this.onRequest = onRequest;
    this.onCancel = onCancel;
    this.onEnter = onEnter;
    this.onExit = onExit;
    this.onRelease = onRelease;

    const cap = Math.max(1, capacity | 0);
    this.capacity = cap;
    this._x = new Int32Array(cap);
    this._z = new Int32Array(cap);
    this._state = new Uint8Array(cap);
    this._timer = new Float64Array(cap);
    this._progress = new Float64Array(cap);
    this._enterAt = new Float64Array(cap);
    this._exitAt = new Float64Array(cap);
    this._lastFlip = new Float64Array(cap);
    this._home = new Int32Array(cap);
    this._activePos = new Int32Array(cap);
    this._active = new Int32Array(cap);
    this._activeN = 0;
    this._free = new Int32Array(cap);
    for (let i = 0; i < cap; i++) this._free[i] = cap - 1 - i;
    this._freeN = cap;
    let tsz = 4;
    while (tsz < cap * 2) tsz <<= 1;
    this._table = new Int32Array(tsz); // record + 1, 0 = empty
    this._tmask = tsz - 1;
    /** Seconds since construction (advanced by update dt). */
    this.clock = 0;
    this._fresh = true;
  }

  /** Record states. */
  static PENDING = ST_PENDING;
  static ENTERING = ST_ENTERING;
  static SHOWN = ST_SHOWN;
  static EXITING = ST_EXITING;

  /** Packs integer cell coords (|c| < 2^25) into one exact number, e.g. a ChunkStreamer chunk id. */
  static keyOf(cx, cz) {
    return (cx + 33554432) * 67108864 + (cz + 33554432);
  }

  /** Number of tracked cells. */
  get activeCount() {
    return this._activeN;
  }

  /** Handle of the i-th tracked cell (0 <= i < activeCount). Order changes as records are released. */
  activeAt(i) {
    return this._active[i];
  }

  /** @param {number} h handle */
  cellX(h) {
    return this._x[h];
  }

  /** @param {number} h handle */
  cellZ(h) {
    return this._z[h];
  }

  /** PENDING / ENTERING / SHOWN / EXITING. @param {number} h handle */
  state(h) {
    return this._state[h];
  }

  /** Reveal progress 0..1 (linear). @param {number} h handle */
  progress(h) {
    return this._progress[h];
  }

  /** Clock time the last entry started (or is scheduled to start while pending). @param {number} h handle */
  enterTime(h) {
    return this._enterAt[h];
  }

  /** Clock time the current exit's progress starts falling (-1 if not exiting). @param {number} h handle */
  exitTime(h) {
    return this._exitAt[h];
  }

  /** Handle of a tracked cell, or -1. */
  find(cx, cz) {
    const t = this._table;
    const m = this._tmask;
    let s = hash3(cx, cz, 0x5bd1e995) & m;
    for (;;) {
      const r = t[s] - 1;
      if (r < 0) return -1;
      if (this._x[r] === cx && this._z[r] === cz) return r;
      s = (s + 1) & m;
    }
  }

  /** Reveal progress of a cell (0 when untracked). */
  progressAt(cx, cz) {
    const h = this.find(cx, cz);
    return h < 0 ? 0 : this._progress[h];
  }

  /** Drops every record without callbacks; the next update reveals instantly again. */
  reset() {
    while (this._activeN > 0) this._release(this._active[0]);
    this.clock = 0;
    this._fresh = true;
  }

  /**
   * Advances the schedule.
   * @param {number} dt Seconds.
   * @param {number} focusX World x of the focus (camera / player).
   * @param {number} focusZ World z.
   * @param {number} [headingX=0] Heading (any length; zero = no forward bias).
   * @param {number} [headingZ=0]
   * @param {boolean} [instant=false] Skip delays / transitions (also implied on the first update after construction
   *   or reset, e.g. after a teleport).
   */
  update(dt, focusX, focusZ, headingX = 0, headingZ = 0, instant = false) {
    dt = dt > 0 ? dt : 0;
    const inst = instant || this._fresh;
    this._fresh = false;
    const cs = this.cellSize;
    const px = focusX / cs;
    const pz = focusZ / cs;
    const hl = Math.sqrt(headingX * headingX + headingZ * headingZ);
    const hx = hl > 1e-9 ? headingX / hl : 0;
    const hz = hl > 1e-9 ? headingZ / hl : 0;
    const fwd = this.forwardBias;
    const fx = px + hx * fwd;
    const fz = pz + hz * fwd;
    const R = this.revealRadius;
    const NR = this.nearRadius;
    const H = this.hysteresis;
    const BL = this.behindLimit;

    // 1. request / re-enter cells inside the reveal region, nearest ring first
    const c0x = Math.floor(px);
    const c0z = Math.floor(pz);
    const rings = Math.ceil(Math.max(R + Math.abs(fwd), NR)) + 1;
    for (let r = 0; r <= rings; r++) {
      const side = r === 0 ? 1 : 2 * r;
      for (let k = 0; k < (r === 0 ? 1 : 4 * side); k++) {
        let cx;
        let cz;
        if (r === 0) {
          cx = c0x;
          cz = c0z;
        } else {
          const edge = (k / side) | 0;
          const o = (k % side) - r;
          if (edge === 0) { cx = c0x + o; cz = c0z - r; }
          else if (edge === 1) { cx = c0x + r; cz = c0z + o; }
          else if (edge === 2) { cx = c0x - o; cz = c0z + r; }
          else { cx = c0x - r; cz = c0z - o; }
        }
        const ox = cx + 0.5 - px;
        const oz = cz + 0.5 - pz;
        const dT = Math.sqrt(ox * ox + oz * oz);
        const ax = cx + 0.5 - fx;
        const az = cz + 0.5 - fz;
        const dF = Math.sqrt(ax * ax + az * az);
        const back = -(ox * hx + oz * hz);
        if (!((dF < R || dT < NR) && back < BL)) continue;
        let h = this.find(cx, cz);
        if (h < 0) {
          if (this._freeN === 0) continue;
          h = this._alloc(cx, cz);
          let delay = 0;
          if (!inst) {
            delay = dT * this.rippleDelay + (u01(cx, cz, this.seed) * 2 - 1) * this.rippleJitter;
            if (delay < 0) delay = 0;
          }
          this._state[h] = ST_PENDING;
          this._timer[h] = delay;
          this._progress[h] = 0;
          this._enterAt[h] = this.clock + delay;
          this._exitAt[h] = -1;
          this._lastFlip[h] = -Infinity;
          this.onRequest?.(cx, cz, h);
        } else if (this._state[h] === ST_EXITING && (inst || this.clock - this._lastFlip[h] >= this.minToggleInterval)) {
          this._state[h] = ST_ENTERING;
          this._enterAt[h] = this.clock;
          this._exitAt[h] = -1;
          this._lastFlip[h] = this.clock;
          this.onEnter?.(cx, cz, h);
        }
      }
    }

    // 2. advance every record
    this.clock += dt;
    let starts = 0;
    for (let i = this._activeN - 1; i >= 0; i--) {
      const h = this._active[i];
      const cx = this._x[h];
      const cz = this._z[h];
      const ox = cx + 0.5 - px;
      const oz = cz + 0.5 - pz;
      const dT = Math.sqrt(ox * ox + oz * oz);
      const ax = cx + 0.5 - fx;
      const az = cz + 0.5 - fz;
      const dF = Math.sqrt(ax * ax + az * az);
      const back = -(ox * hx + oz * hz);
      const stay = (dF < R + H || dT < NR + H) && back < BL + H;
      let st = this._state[h];
      if (st === ST_PENDING) {
        if (!stay) {
          this._release(h);
          this.onCancel?.(cx, cz, h);
          continue;
        }
        this._timer[h] -= dt;
        if (inst || (this._timer[h] <= 0 && starts < this.maxStartsPerUpdate)) {
          starts++;
          const carry = inst ? 0 : Math.min(-this._timer[h], dt);
          const startAt = this.clock - carry;
          this._state[h] = st = ST_ENTERING;
          this._enterAt[h] = startAt;
          this._lastFlip[h] = startAt;
          this._progress[h] = inst || this.enterDuration <= 0 ? 1 : carry / this.enterDuration;
          this.onEnter?.(cx, cz, h);
          if (this._progress[h] >= 1) {
            this._progress[h] = 1;
            this._state[h] = st = ST_SHOWN;
          }
        }
        continue;
      }
      if (st === ST_ENTERING) {
        const p = inst || this.enterDuration <= 0 ? 1 : this._progress[h] + dt / this.enterDuration;
        if (p >= 1) {
          this._progress[h] = 1;
          this._state[h] = st = ST_SHOWN;
        } else this._progress[h] = p;
      }
      if ((st === ST_ENTERING || st === ST_SHOWN) && !stay && (inst || this.clock - this._lastFlip[h] >= this.minToggleInterval)) {
        let delay = 0;
        if (!inst && this.exitStagger > 0) delay = Math.abs(ox * hz - oz * hx) * this.exitStagger;
        this._state[h] = ST_EXITING;
        this._timer[h] = delay;
        this._lastFlip[h] = this.clock;
        this._exitAt[h] = this.clock + delay;
        this.onExit?.(cx, cz, h);
        if (!inst) continue; // exit progress starts next update (after the stagger delay)
        st = ST_EXITING;
      }
      if (st === ST_EXITING) {
        let rem = dt;
        if (!inst && this._timer[h] > 0) {
          const used = Math.min(this._timer[h], rem);
          this._timer[h] -= used;
          rem -= used;
        }
        const p = inst || this.exitDuration <= 0 ? 0 : this._progress[h] - rem / this.exitDuration;
        if (p <= 0) {
          this._progress[h] = 0;
          this._release(h);
          this.onRelease?.(cx, cz, h);
        } else this._progress[h] = p;
      }
    }
  }

  _alloc(cx, cz) {
    const h = this._free[--this._freeN];
    this._x[h] = cx;
    this._z[h] = cz;
    const t = this._table;
    const m = this._tmask;
    let s = hash3(cx, cz, 0x5bd1e995) & m;
    while (t[s] !== 0) s = (s + 1) & m;
    t[s] = h + 1;
    this._home[h] = s;
    this._activePos[h] = this._activeN;
    this._active[this._activeN++] = h;
    return h;
  }

  _release(h) {
    // hash table: backward-shift deletion (linear probing)
    const t = this._table;
    const m = this._tmask;
    let i = this._home[h];
    while (t[i] !== h + 1) i = (i + 1) & m;
    t[i] = 0;
    let j = i;
    for (;;) {
      j = (j + 1) & m;
      if (t[j] === 0) break;
      const k = hash3(this._x[t[j] - 1], this._z[t[j] - 1], 0x5bd1e995) & m;
      const inRange = i <= j ? i < k && k <= j : i < k || k <= j;
      if (inRange) continue;
      t[i] = t[j];
      t[j] = 0;
      i = j;
    }
    // active list: swap-remove
    const pos = this._activePos[h];
    const last = this._active[--this._activeN];
    this._active[pos] = last;
    this._activePos[last] = pos;
    this._state[h] = ST_FREE;
    this._free[this._freeN++] = h;
  }
}

// ------------------------------------------------------------------------------------------------ floating origin

/**
 * Floating-origin helper: keeps render-space coordinates (world - origin) small. When the focus drifts more than
 * `threshold` from the origin, the origin jumps to the focus snapped to a multiple of `snap` (a power of two keeps the
 * shift exact in float math). Shift camera / scene roots by `-shiftX, -shiftZ` (see {@link FloatingOrigin#shiftObject}).
 */
export class FloatingOrigin {
  /**
   * @param {object} [options]
   * @param {number} [options.threshold=64] Max |focus - origin| per axis before rebasing (world units).
   * @param {number} [options.snap=64] Origin grid (world units).
   */
  constructor({ threshold = 64, snap = 64 } = {}) {
    this.threshold = threshold;
    this.snap = snap;
    this.originX = 0;
    this.originZ = 0;
    /** Origin delta of the last rebase (new - old). */
    this.shiftX = 0;
    this.shiftZ = 0;
    /** Number of rebases so far. */
    this.rebases = 0;
  }

  /**
   * Rebases when the focus is beyond the threshold. Returns true when the origin moved; then apply
   * `-shiftX / -shiftZ` to every object positioned in render space.
   * @param {number} focusWorldX @param {number} focusWorldZ
   * @returns {boolean}
   */
  update(focusWorldX, focusWorldZ) {
    if (Math.abs(focusWorldX - this.originX) <= this.threshold && Math.abs(focusWorldZ - this.originZ) <= this.threshold) {
      this.shiftX = 0;
      this.shiftZ = 0;
      return false;
    }
    const nx = Math.round(focusWorldX / this.snap) * this.snap;
    const nz = Math.round(focusWorldZ / this.snap) * this.snap;
    this.shiftX = nx - this.originX;
    this.shiftZ = nz - this.originZ;
    this.originX = nx;
    this.originZ = nz;
    this.rebases++;
    return true;
  }

  /** World → render space. Writes `out.x` / `out.z` only. @template {{x:number,z:number}} T @param {number} x @param {number} z @param {T} out @returns {T} */
  toLocal(x, z, out) {
    out.x = x - this.originX;
    out.z = z - this.originZ;
    return out;
  }

  /** Render → world space. Writes `out.x` / `out.z` only. @template {{x:number,z:number}} T @param {number} x @param {number} z @param {T} out @returns {T} */
  toWorld(x, z, out) {
    out.x = x + this.originX;
    out.z = z + this.originZ;
    return out;
  }

  /** Applies the last shift to a render-space object (`obj.position`, e.g. a THREE.Object3D, or a bare {x,z}). */
  shiftObject(obj) {
    const p = obj.position ?? obj;
    p.x -= this.shiftX;
    p.z -= this.shiftZ;
    return obj;
  }
}
