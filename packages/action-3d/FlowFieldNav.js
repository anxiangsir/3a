// Grid flow-field navigation: walkability raster (slope / obstacle / water), multi-goal 8-connected
// Dijkstra distance field (binary heap, integer 10/14 costs, no corner cutting, frame-budgeted),
// and zero-allocation steepest-descent steering queries for AIBrain / EQS consumers.
// Portions ported from Leonxlnx/valle-morta src/game/zombies.js — MIT, Copyright (c) 2026 Valle Morta contributors
import * as THREE from "three";

/** Raw distance value of cells the current field cannot reach (blocked, disconnected, or never seeded). */
export const FLOW_UNREACHABLE = 0xffffffff;
/** Walkability codes stored in `FlowFieldNav.walk`. */
export const FLOW_BLOCKED = 0;
export const FLOW_WALKABLE = 1;
export const FLOW_SLOW = 2;

const COST_STRAIGHT = 10;
const COST_DIAGONAL = 14;
const INV_SQRT2 = Math.SQRT1_2;
const TAN_22_5 = Math.SQRT2 - 1;

// 4 straight neighbours first, then 4 diagonals (k >= 4).
const DI = new Int8Array([1, -1, 0, 0, 1, 1, -1, -1]);
const DJ = new Int8Array([0, 0, 1, -1, 1, -1, 1, -1]);
// (sx + 1) * 3 + (sz + 1) -> neighbour index k (-1 for the zero vector).
const SECTOR_K = new Int8Array([7, 1, 6, 3, -1, 2, 5, 0, 4]);

const _box = new THREE.Box3();
const _identity = new THREE.Matrix4();
const _hit = { point: new THREE.Vector3(), normal: new THREE.Vector3(), distance: 0 };

/**
 * Builds a `blocked(x, z, y)` callback that reports a cell as obstructed when the CollisionWorld BVH
 * intersects the body box standing on the ground at `y` (from `y + stepClearance` to `y + bodyHeight`).
 * @param {{ bvh: { intersectsBox(box: THREE.Box3, boxToMesh: THREE.Matrix4): boolean } }} world  CollisionWorld
 * @param {object} [opts]
 * @param {number} [opts.halfExtent=0.675]   Horizontal half-size of the probe box (default 0.45 × 1.5 m cell)
 * @param {number} [opts.stepClearance=0.45] Height above ground ignored by the probe (steps, curbs, the floor itself)
 * @param {number} [opts.bodyHeight=1.5]     Top of the probe box above ground
 * @returns {(x: number, z: number, y: number) => boolean}
 */
export function collisionBoxBlocker(world, { halfExtent = 0.675, stepClearance = 0.45, bodyHeight = 1.5 } = {}) {
  const bvh = world.bvh;
  return (x, z, y) => {
    _box.min.set(x - halfExtent, y + stepClearance, z - halfExtent);
    _box.max.set(x + halfExtent, y + bodyHeight, z + halfExtent);
    return bvh.intersectsBox(_box, _identity);
  };
}

/**
 * Uniform-grid flow field. Cell `(i, j)` covers `[minX + i·cellSize, minX + (i+1)·cellSize) ×
 * [minZ + j·cellSize, …)`, row-major index `j·cols + i`. Distances are integer path costs where a
 * straight step costs 10 and a diagonal 14; walking through a `FLOW_SLOW` cell adds `slowCost`.
 *
 * Typical AI usage (zero allocation per frame):
 * ```js
 * nav.update(player.x, player.z);                   // or beginUpdate/addGoal/step(budget) across frames
 * if (nav.sample(self.x, self.z, dir, true)) brain.locomote(dir, speed, "move", dt);
 * const metres = nav.distanceAt(candidate.x, candidate.z); // EQS: path distance instead of straight-line
 * ```
 */
export class FlowFieldNav {
  /**
   * @param {object} spec
   * @param {number} spec.minX
   * @param {number} spec.minZ
   * @param {number} [spec.cellSize=1.5]
   * @param {number} spec.cols
   * @param {number} spec.rows
   * @param {number} [spec.slowCost=10]       Extra integer cost for stepping into a `FLOW_SLOW` cell
   * @param {number} [spec.maxStep=Infinity]  Max ground-height difference (m) between connected cells
   * @param {number} [spec.goalSnapRadius=5]  Cells searched for a walkable substitute when a goal sits on a blocked cell
   */
  constructor({ minX, minZ, cellSize = 1.5, cols, rows, slowCost = 10, maxStep = Infinity, goalSnapRadius = 5 }) {
    if (!(cols > 0 && rows > 0) || !Number.isInteger(cols) || !Number.isInteger(rows)) {
      throw new Error(`FlowFieldNav: cols/rows must be positive integers (got ${cols}x${rows})`);
    }
    if (!(cellSize > 0)) throw new Error(`FlowFieldNav: cellSize must be > 0 (got ${cellSize})`);
    this.minX = minX;
    this.minZ = minZ;
    this.cellSize = cellSize;
    this.cols = cols;
    this.rows = rows;
    this.slowCost = slowCost | 0;
    this.maxStep = maxStep;
    this.goalSnapRadius = goalSnapRadius | 0;
    const n = cols * rows;
    this.cellCount = n;
    /** Walkability per cell: `FLOW_BLOCKED` / `FLOW_WALKABLE` / `FLOW_SLOW`. Defaults to all walkable. */
    this.walk = new Uint8Array(n).fill(FLOW_WALKABLE);
    /** Ground height per cell centre (used by `maxStep`). */
    this.height = new Float32Array(n);
    /** Published distance field (raw integer cost units); `FLOW_UNREACHABLE` where unreachable. */
    this.dist = new Uint32Array(n).fill(FLOW_UNREACHABLE);
    /** Incremented each time a completed field is published. */
    this.version = 0;
    this._work = new Uint32Array(n).fill(FLOW_UNREACHABLE);
    this._heap = new Int32Array(n);
    this._heapPos = new Int32Array(n).fill(-1);
    this._heapSize = 0;
    this._pending = false;
    this._sx = 0;
    this._sz = 0;
  }

  /**
   * Creates a field covering a HeightfieldGrid's bounds and rasterizes walkability from its heights.
   * @param {import("./HeightfieldGrid.js").HeightfieldGrid} grid
   * @param {object} [opts]  Constructor spec overrides plus `buildWalkable` options; `collision` (a
   *   CollisionWorld) additionally blocks cells whose body box hits its BVH (see `collisionBoxBlocker`).
   * @returns {FlowFieldNav}
   */
  static fromHeightfield(grid, opts = {}) {
    const b = grid.bounds;
    const cellSize = opts.cellSize ?? 1.5;
    const nav = new FlowFieldNav({
      ...opts,
      minX: opts.minX ?? b.minX,
      minZ: opts.minZ ?? b.minZ,
      cellSize,
      cols: opts.cols ?? Math.max(1, Math.ceil((b.maxX - b.minX) / cellSize)),
      rows: opts.rows ?? Math.max(1, Math.ceil((b.maxZ - b.minZ) / cellSize)),
    });
    const userBlocked = opts.blocked;
    const boxBlocked = opts.collision
      ? collisionBoxBlocker(opts.collision, { halfExtent: cellSize * 0.45, ...opts.boxProbe })
      : null;
    nav.buildWalkable({
      ...opts,
      heightAt: (x, z) => grid.sampleHeight(x, z),
      blocked: userBlocked && boxBlocked
        ? (x, z, y) => userBlocked(x, z, y) || boxBlocked(x, z, y)
        : userBlocked || boxBlocked,
    });
    return nav;
  }

  /**
   * Creates a field over a CollisionWorld: ground height comes from downward BVH raycasts (no hit ⇒
   * blocked), slope from the hit normal, obstacles from a body-box BVH test. `maxStep` defaults to
   * 0.6 m so roofs and ledges stay disconnected from the ground below.
   * @param {import("./CollisionWorld.js").CollisionWorld} world
   * @param {object} [opts]  Constructor spec (bounds default to `playBounds` or the `playRadius` square) plus
   *   `probeTop` (default playCenter.y + 50), `probeDepth` (default 200), `maxSlope`, `waterDepth`, `blocked`, `boxProbe`.
   * @returns {FlowFieldNav}
   */
  static fromCollisionWorld(world, opts = {}) {
    const cellSize = opts.cellSize ?? 1.5;
    const pb = world.playBounds;
    const pc = world.playCenter;
    const minX = opts.minX ?? (pb ? pb.minX : pc.x - world.playRadius);
    const minZ = opts.minZ ?? (pb ? pb.minZ : pc.z - world.playRadius);
    const spanX = pb ? pb.maxX - pb.minX : world.playRadius * 2;
    const spanZ = pb ? pb.maxZ - pb.minZ : world.playRadius * 2;
    const nav = new FlowFieldNav({
      maxStep: 0.6,
      ...opts,
      minX,
      minZ,
      cellSize,
      cols: opts.cols ?? Math.max(1, Math.ceil(spanX / cellSize)),
      rows: opts.rows ?? Math.max(1, Math.ceil(spanZ / cellSize)),
    });
    const probeTop = opts.probeTop ?? pc.y + 50;
    const probeDepth = opts.probeDepth ?? 200;
    const maxSlope = opts.maxSlope ?? 0.95;
    const minNormalY = 1 / Math.sqrt(1 + maxSlope * maxSlope);
    const userBlocked = opts.blocked;
    const boxBlocked = collisionBoxBlocker(world, { halfExtent: cellSize * 0.45, ...opts.boxProbe });
    let lastNy = 1;
    nav.buildWalkable({
      waterDepth: opts.waterDepth,
      maxWaterDepth: opts.maxWaterDepth,
      slowWaterDepth: opts.slowWaterDepth,
      heightAt: (x, z) => {
        const g = world.groundAt(x, z, probeTop, probeDepth, _hit);
        if (!g) return NaN;
        lastNy = g.normal.y;
        return g.point.y;
      },
      maxSlope: Infinity,
      blocked: (x, z, y) => lastNy < minNormalY || boxBlocked(x, z, y) || (userBlocked ? userBlocked(x, z, y) : false),
    });
    return nav;
  }

  /**
   * Rasterizes `walk` / `height` from callbacks, evaluated at each cell centre in row-major order.
   * A cell is blocked when its height is not finite, its central-difference slope (rise/run) exceeds
   * `maxSlope`, `blocked(x, z, y)` returns true, or water is deeper than `maxWaterDepth`; water deeper
   * than `slowWaterDepth` marks it `FLOW_SLOW`. Invalidates the published field.
   * @param {object} [opts]
   * @param {(x: number, z: number) => number} [opts.heightAt]  Ground height (default 0, no slope test)
   * @param {number} [opts.maxSlope=0.95]
   * @param {number} [opts.slopeProbe=1]  Half-distance (m) of the central-difference slope probe
   * @param {(x: number, z: number, y: number) => boolean} [opts.blocked]
   * @param {(x: number, z: number) => number} [opts.waterDepth]
   * @param {number} [opts.maxWaterDepth=1.5]
   * @param {number} [opts.slowWaterDepth=0.25]
   * @returns {this}
   */
  buildWalkable({
    heightAt = null,
    maxSlope = 0.95,
    slopeProbe = 1,
    blocked = null,
    waterDepth = null,
    maxWaterDepth = 1.5,
    slowWaterDepth = 0.25,
  } = {}) {
    const { cols, rows, cellSize, walk, height } = this;
    const e = slopeProbe;
    for (let j = 0; j < rows; j++) {
      const z = this.minZ + (j + 0.5) * cellSize;
      for (let i = 0; i < cols; i++) {
        const x = this.minX + (i + 0.5) * cellSize;
        const c = j * cols + i;
        const h = heightAt ? heightAt(x, z) : 0;
        height[c] = Number.isFinite(h) ? h : 0;
        let w = Number.isFinite(h) ? FLOW_WALKABLE : FLOW_BLOCKED;
        if (w && heightAt && maxSlope !== Infinity) {
          const sx = Math.abs(heightAt(x + e, z) - heightAt(x - e, z));
          const sz = Math.abs(heightAt(x, z + e) - heightAt(x, z - e));
          if (!(Math.max(sx, sz) / (2 * e) <= maxSlope)) w = FLOW_BLOCKED;
        }
        if (w && blocked && blocked(x, z, h)) w = FLOW_BLOCKED;
        if (w && waterDepth) {
          const wd = waterDepth(x, z);
          if (wd > maxWaterDepth) w = FLOW_BLOCKED;
          else if (wd > slowWaterDepth) w = FLOW_SLOW;
        }
        walk[c] = w;
      }
    }
    this.invalidate();
    return this;
  }

  /** Sets the walkability code of the cell containing `(x, z)` (e.g. to punch doorways); returns false when outside. */
  setWalkableAt(x, z, code) {
    const c = this.cellOf(x, z);
    if (c < 0) return false;
    this.walk[c] = code;
    return true;
  }

  /** Clears the published field and aborts any in-progress update. */
  invalidate() {
    this._abort();
    this.dist.fill(FLOW_UNREACHABLE);
    this.version++;
  }

  /** Row-major cell index containing `(x, z)`, or -1 outside the grid. */
  cellOf(x, z) {
    const i = Math.floor((x - this.minX) / this.cellSize);
    const j = Math.floor((z - this.minZ) / this.cellSize);
    if (i < 0 || j < 0 || i >= this.cols || j >= this.rows) return -1;
    return j * this.cols + i;
  }

  /** True while a `beginUpdate` field is still being built by `step`. */
  get pending() {
    return this._pending;
  }

  /**
   * Starts a new field computation into the back buffer; `dist` keeps serving the last published
   * field until `step` finishes. Follow with `addGoal` calls, then `step(budget)` per frame.
   */
  beginUpdate() {
    this._abort();
    this._work.fill(FLOW_UNREACHABLE);
    this._pending = true;
  }

  /**
   * Seeds a goal for the pending update. Goals on blocked cells snap to the nearest walkable cell
   * within `goalSnapRadius`. `cost` (metres) biases this goal against others.
   * @returns {number} Seeded cell index, or -1 when outside the grid or nothing walkable nearby
   */
  addGoal(x, z, cost = 0) {
    if (!this._pending) this.beginUpdate();
    let c = this.cellOf(x, z);
    if (c < 0) return -1;
    if (!this.walk[c]) c = this._snapWalkable(c);
    if (c < 0) return -1;
    const d = Math.max(0, Math.round((cost / this.cellSize) * COST_STRAIGHT));
    if (d < this._work[c]) {
      this._work[c] = d;
      this._heapUpsert(c);
    }
    return c;
  }

  /**
   * Expands up to `maxNodes` cells of the pending Dijkstra; publishes the field into `dist` when done.
   * @param {number} [maxNodes=Infinity]
   * @returns {boolean} true when no update is pending (finished now or earlier)
   */
  step(maxNodes = Infinity) {
    if (!this._pending) return true;
    const { cols, rows, walk, height, _work: d } = this;
    const slow = this.slowCost;
    const maxStep = this.maxStep;
    const checkStep = maxStep !== Infinity;
    let budget = maxNodes;
    while (this._heapSize > 0 && budget-- > 0) {
      const c = this._heapPop();
      const cd = d[c];
      const ci = c % cols;
      const cj = (c - ci) / cols;
      const hc = height[c];
      for (let k = 0; k < 8; k++) {
        const i = ci + DI[k];
        const j = cj + DJ[k];
        if (i < 0 || j < 0 || i >= cols || j >= rows) continue;
        const nb = j * cols + i;
        const wn = walk[nb];
        if (!wn) continue;
        if (k >= 4 && (!walk[cj * cols + i] || !walk[j * cols + ci])) continue; // no corner cutting
        if (checkStep && !(Math.abs(height[nb] - hc) <= maxStep)) continue;
        const nd = cd + (k < 4 ? COST_STRAIGHT : COST_DIAGONAL) + (wn === FLOW_SLOW ? slow : 0);
        if (nd < d[nb]) {
          d[nb] = nd;
          this._heapUpsert(nb);
        }
      }
    }
    if (this._heapSize > 0) return false;
    this._work = this.dist;
    this.dist = d;
    this._pending = false;
    this.version++;
    return true;
  }

  /**
   * Synchronously rebuilds the field toward a single goal.
   * @returns {boolean} false when the goal is outside the grid or has no walkable cell nearby
   */
  update(goalX, goalZ) {
    this.beginUpdate();
    const c = this.addGoal(goalX, goalZ);
    this.step();
    return c >= 0;
  }

  /**
   * Synchronously rebuilds the field toward the nearest of several goals.
   * @param {ArrayLike<number>} goals  Interleaved `[x0, z0, x1, z1, …]`
   * @param {number} [count]  Number of goals (default `goals.length / 2`)
   * @returns {number} Number of goals that seeded a cell
   */
  updateGoals(goals, count = goals.length >> 1) {
    this.beginUpdate();
    let seeded = 0;
    for (let g = 0; g < count; g++) if (this.addGoal(goals[2 * g], goals[2 * g + 1]) >= 0) seeded++;
    this.step();
    return seeded;
  }

  /** True when `(x, z)` is inside the grid on a non-blocked cell. */
  isWalkable(x, z) {
    const c = this.cellOf(x, z);
    return c >= 0 && this.walk[c] !== FLOW_BLOCKED;
  }

  /** True when the published field reaches the cell containing `(x, z)`. */
  reachable(x, z) {
    const c = this.cellOf(x, z);
    return c >= 0 && this.dist[c] !== FLOW_UNREACHABLE;
  }

  /** Path distance (metres) from `(x, z)` to the nearest goal; `Infinity` when unreachable or outside. */
  distanceAt(x, z) {
    const c = this.cellOf(x, z);
    if (c < 0) return Infinity;
    const d = this.dist[c];
    return d === FLOW_UNREACHABLE ? Infinity : (d * this.cellSize) / COST_STRAIGHT;
  }

  /**
   * Writes the XZ unit direction toward the nearest goal into `out` (`y = 0`). Unsmoothed, the
   * direction is the steepest-descent neighbour (never cutting blocked corners). With `smooth`, the
   * four nearest cell directions are bilinearly blended; the blend is kept only when its 8-way
   * sector from the current cell is a legal descending step, otherwise the cell direction is used.
   * Agents standing on a blocked or unreachable cell are steered to the best reachable neighbour.
   * @param {number} x
   * @param {number} z
   * @param {{ x: number, y: number, z: number }} out  e.g. THREE.Vector3 (fed to `AIBrain.locomote`)
   * @param {boolean} [smooth=false]
   * @returns {boolean} false (and `out` zeroed) at the goal cell, outside the grid, or with no way down
   */
  sample(x, z, out, smooth = false) {
    const c = this.cellOf(x, z);
    out.y = 0;
    if (c >= 0 && this.dist[c] !== 0 && this._descend(c)) {
      let ox = this._sx;
      let oz = this._sz;
      if (smooth && this.walk[c] && this.dist[c] !== FLOW_UNREACHABLE) {
        const { cols, rows, cellSize } = this;
        const gx = (x - this.minX) / cellSize - 0.5;
        const gz = (z - this.minZ) / cellSize - 0.5;
        const i0 = Math.floor(gx);
        const j0 = Math.floor(gz);
        const fx = gx - i0;
        const fz = gz - j0;
        let ax = 0;
        let az = 0;
        for (let q = 0; q < 4; q++) {
          const i = i0 + (q & 1);
          const j = j0 + (q >> 1);
          if (i < 0 || j < 0 || i >= cols || j >= rows) continue;
          const w = ((q & 1) ? fx : 1 - fx) * ((q >> 1) ? fz : 1 - fz);
          const cc = j * cols + i;
          if (w > 0 && this.walk[cc] && this.dist[cc] !== FLOW_UNREACHABLE && this.dist[cc] !== 0 && this._descend(cc)) {
            ax += this._sx * w;
            az += this._sz * w;
          }
        }
        const len = Math.sqrt(ax * ax + az * az);
        if (len > 1e-6) {
          ax /= len;
          az /= len;
          const ab = Math.abs(ax);
          const bb = Math.abs(az);
          const sx = ab > TAN_22_5 * bb ? (ax > 0 ? 1 : -1) : 0;
          const sz = bb > TAN_22_5 * ab ? (az > 0 ? 1 : -1) : 0;
          const k = SECTOR_K[(sx + 1) * 3 + (sz + 1)];
          if (k >= 0 && this._legalDescent(c, k)) {
            ox = ax;
            oz = az;
          }
        }
      }
      out.x = ox;
      out.z = oz;
      return true;
    }
    out.x = 0;
    out.z = 0;
    return false;
  }

  // Steepest-descent unit direction of cell `c` into `_sx/_sz`.
  _descend(c) {
    const { cols, rows, dist, walk } = this;
    const ci = c % cols;
    const cj = (c - ci) / cols;
    let cur = dist[c];
    const free = walk[c] !== FLOW_BLOCKED && cur !== FLOW_UNREACHABLE;
    if (!free) {
      // Off the field: pretend to sit one diagonal step behind the best neighbour.
      let lo = FLOW_UNREACHABLE;
      for (let k = 0; k < 8; k++) {
        const i = ci + DI[k];
        const j = cj + DJ[k];
        if (i < 0 || j < 0 || i >= cols || j >= rows) continue;
        if (k >= 4 && (!walk[cj * cols + i] || !walk[j * cols + ci])) continue;
        const dn = dist[j * cols + i];
        if (dn < lo) lo = dn;
      }
      if (lo === FLOW_UNREACHABLE) return false;
      cur = lo + COST_DIAGONAL + 1;
    }
    let best = 0;
    let bk = -1;
    for (let k = 0; k < 8; k++) {
      const i = ci + DI[k];
      const j = cj + DJ[k];
      if (i < 0 || j < 0 || i >= cols || j >= rows) continue;
      const dn = dist[j * cols + i];
      if (dn >= cur) continue;
      if (k >= 4 && (!walk[cj * cols + i] || !walk[j * cols + ci])) continue;
      if (free && !this._stepOk(c, j * cols + i)) continue;
      const slope = (cur - dn) * (k < 4 ? 1 : INV_SQRT2);
      if (slope > best) {
        best = slope;
        bk = k;
      }
    }
    if (bk < 0) return false;
    const s = bk < 4 ? 1 : INV_SQRT2;
    this._sx = DI[bk] * s;
    this._sz = DJ[bk] * s;
    return true;
  }

  // True when moving from cell `c` toward neighbour `k` is a legal, strictly descending step.
  _legalDescent(c, k) {
    const { cols, rows, dist, walk } = this;
    const ci = c % cols;
    const cj = (c - ci) / cols;
    const i = ci + DI[k];
    const j = cj + DJ[k];
    if (i < 0 || j < 0 || i >= cols || j >= rows) return false;
    const nb = j * cols + i;
    if (!walk[nb] || dist[nb] >= dist[c]) return false;
    if (k >= 4 && (!walk[cj * cols + i] || !walk[j * cols + ci])) return false;
    return this._stepOk(c, nb);
  }

  _stepOk(a, b) {
    return this.maxStep === Infinity || Math.abs(this.height[a] - this.height[b]) <= this.maxStep;
  }

  // Nearest walkable cell to blocked cell `c` within goalSnapRadius (by squared cell distance, scan order on ties).
  _snapWalkable(c) {
    const { cols, rows, walk } = this;
    const ci = c % cols;
    const cj = (c - ci) / cols;
    const R = this.goalSnapRadius;
    let found = -1;
    let bestD2 = Infinity;
    for (let r = 1; r <= R; r++) {
      if (r * r > bestD2) break;
      for (let dj = -r; dj <= r; dj++) {
        const j = cj + dj;
        if (j < 0 || j >= rows) continue;
        const edge = dj === -r || dj === r;
        for (let di = -r; di <= r; di += edge ? 1 : 2 * r) {
          const i = ci + di;
          if (i < 0 || i >= cols) continue;
          const nb = j * cols + i;
          const d2 = di * di + dj * dj;
          if (walk[nb] && d2 < bestD2) {
            bestD2 = d2;
            found = nb;
          }
        }
      }
    }
    return found;
  }

  _abort() {
    const heap = this._heap;
    const pos = this._heapPos;
    for (let h = 0; h < this._heapSize; h++) pos[heap[h]] = -1;
    this._heapSize = 0;
    this._pending = false;
  }

  // Indexed binary min-heap keyed by `_work`: insert or decrease-key.
  _heapUpsert(c) {
    const heap = this._heap;
    const pos = this._heapPos;
    const key = this._work;
    let h = pos[c];
    if (h < 0) h = this._heapSize++;
    const kc = key[c];
    while (h > 0) {
      const p = (h - 1) >> 1;
      const pc = heap[p];
      if (key[pc] <= kc) break;
      heap[h] = pc;
      pos[pc] = h;
      h = p;
    }
    heap[h] = c;
    pos[c] = h;
  }

  _heapPop() {
    const heap = this._heap;
    const pos = this._heapPos;
    const key = this._work;
    const top = heap[0];
    pos[top] = -1;
    const n = --this._heapSize;
    if (n > 0) {
      const last = heap[n];
      const kl = key[last];
      let h = 0;
      for (;;) {
        let ch = 2 * h + 1;
        if (ch >= n) break;
        if (ch + 1 < n && key[heap[ch + 1]] < key[heap[ch]]) ch++;
        if (key[heap[ch]] >= kl) break;
        heap[h] = heap[ch];
        pos[heap[h]] = h;
        h = ch;
      }
      heap[h] = last;
      pos[last] = h;
    }
    return top;
  }
}
