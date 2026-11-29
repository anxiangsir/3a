// Open-world spatial chunk streaming & frame-budgeted GPU commit scheduler for 3a/3d.
// Keeps startup hitch-free by draining async chunk tasks within a strict per-frame millisecond budget,
// prioritizing chunks closest to the focus target, and evicting far chunks via distance + LRU.

export class ChunkStreamer {
  constructor({
    chunks = [],
    macroChunk = null,
    activeDist = 135,
    midDist = 205,
    hideDist = 250,
    urgentDist = 105,
    maxLoaded = 9,
    maxFetches = 2,
    checkIntervalMs = 220,
    frameBudgetMs = 3.5,
    urgentBudgetMs = 7.5,
    minBatch = 2,
    urgentMinBatch = 5,
    loadChunk,
    onChunkVisibility,
    onEvictChunk,
    onStats,
  } = {}) {
    this.chunks = chunks;
    this.macroChunk = macroChunk;
    this.activeDist = activeDist;
    this.midDist = midDist;
    this.hideDist = hideDist;
    this.urgentDist = urgentDist;
    this.maxLoaded = maxLoaded;
    this.maxFetches = maxFetches;
    this.checkIntervalMs = checkIntervalMs;
    this.frameBudgetMs = frameBudgetMs;
    this.urgentBudgetMs = urgentBudgetMs;
    this.minBatch = minBatch;
    this.urgentMinBatch = urgentMinBatch;

    this.loadChunk = loadChunk || (async () => []);
    this.onChunkVisibility = onChunkVisibility || null;
    this.onEvictChunk = onEvictChunk || null;
    this.onChunkReady = null;
    this.onStats = onStats || null;

    this.loaded = new Map(); // id -> { id, cx, cz, center, state, data, lastUsed, detailVisible, visible }
    this.commitQueue = [];   // Array<() => void> with .chunkId and .urgent
    this.activeFetches = 0;
    this.lastCheckTime = -Infinity;
    this.coreReady = false;
    this.primaryChunkId = null;
  }

  /** Enqueues a frame-budgeted GPU commit closure associated with `chunkId`. */
  enqueueCommit(chunkId, fn, urgent = false) {
    fn.chunkId = chunkId;
    fn.urgent = !!urgent;
    if (urgent) this.commitQueue.unshift(fn);
    else this.commitQueue.push(fn);
  }

  /** Cancels all pending commit tasks belonging to an evicted chunk. */
  cancelCommits(chunkId) {
    for (let i = this.commitQueue.length - 1; i >= 0; i--) {
      if (this.commitQueue[i].chunkId === chunkId) {
        this.commitQueue.splice(i, 1);
      }
    }
  }

  /** Drains queued GPU commit tasks within the per-frame millisecond budget (zero main-thread freeze!). */
  drainCommits(nowFn = () => performance.now()) {
    if (this.commitQueue.length === 0) return 0;
    const t0 = nowFn();
    const isUrgent = !this.coreReady || !!this.commitQueue[0]?.urgent;
    const minB = isUrgent ? this.urgentMinBatch : this.minBatch;
    const budget = isUrgent ? this.urgentBudgetMs : this.frameBudgetMs;
    let count = 0;
    while (this.commitQueue.length > 0 && (count < minB || nowFn() - t0 < budget)) {
      const fn = this.commitQueue.shift();
      fn?.();
      count++;
    }
    this.onStats?.(this);
    return count;
  }

  async _startChunk(meta, urgent = false) {
    if (this.loaded.has(meta.id)) return this.loaded.get(meta.id);
    const rec = {
      id: meta.id,
      cx: meta.cx ?? 0,
      cz: meta.cz ?? 0,
      center: meta.center || [0, 0],
      file: meta.file,
      state: "loading",
      data: null,
      lastUsed: typeof performance !== "undefined" ? performance.now() : 0,
      visible: true,
      detailVisible: true,
    };
    this.loaded.set(meta.id, rec);
    this.activeFetches++;
    try {
      let allDone = false;
      await this.loadChunk(rec, {
        urgent,
        enqueue: (fn, isUrg = urgent) => this.enqueueCommit(rec.id, fn, isUrg),
        markReady: () => {
          if (rec.state === "evicted" || allDone) return;
          allDone = true;
          rec.state = "ready";
          this._checkCoreReady();
          this.onStats?.(this);
          this.onChunkReady?.(rec);
        },
      });
    } catch (err) {
      if (rec.state !== "evicted") rec.state = "error";
      console.warn?.("[3a/ChunkStreamer] loadChunk error:", meta.id, err);
    } finally {
      this.activeFetches = Math.max(0, this.activeFetches - 1);
    }
    return rec;
  }

  _checkCoreReady() {
    if (this.coreReady) return;
    const macroOk = !this.macroChunk || this.loaded.get("macro")?.state === "ready";
    const spawnOk = this.loaded.get(this.primaryChunkId)?.state === "ready" ||
      (!this.primaryChunkId && Array.from(this.loaded.values()).some((r) => r.id !== "macro" && r.state === "ready"));
    if (macroOk && spawnOk) {
      this.coreReady = true;
    }
  }

  evict(chunkId) {
    if (chunkId === "macro") return false;
    const rec = this.loaded.get(chunkId);
    if (!rec) return false;
    rec.state = "evicted";
    this.cancelCommits(chunkId);
    this.onEvictChunk?.(rec);
    this.loaded.delete(chunkId);
    this.onStats?.(this);
    return true;
  }

  /** Kicks off macro + initial spawn chunk immediately. */
  async bootstrap(focusX = 0, focusZ = 0) {
    const jobs = [];
    if (this.macroChunk) {
      jobs.push(this._startChunk({ id: "macro", cx: 0, cz: 0, center: [0, 0], file: this.macroChunk }, true));
    }
    if (this.chunks.length > 0) {
      let best = this.chunks[0];
      let bestD = Infinity;
      for (let i = 0; i < this.chunks.length; i++) {
        const c = this.chunks[i];
        const d = Math.hypot(c.center[0] - focusX, c.center[1] - focusZ);
        if (d < bestD) { bestD = d; best = c; }
      }
      this.primaryChunkId = best.id;
      jobs.push(this._startChunk(best, true));
    }
    await Promise.all(jobs);
  }

  /** Periodic distance-sorted streaming update & strict LRU GPU eviction. */
  update(now, focusX, focusZ, force = false) {
    if (!force && (!this.coreReady || now - this.lastCheckTime < this.checkIntervalMs)) return;
    this.lastCheckTime = now;

    const sorted = this.chunks
      .map((c) => ({ c, dist: Math.hypot(c.center[0] - focusX, c.center[1] - focusZ) }))
      .sort((a, b) => a.dist - b.dist);

    // 1. Pre-evict very distant chunks first so cross-city teleports free queue & VRAM immediately!
    for (let i = 0; i < sorted.length; i++) {
      const { c, dist } = sorted[i];
      if (dist > this.hideDist && this.loaded.has(c.id) && this.loaded.size > 4) {
        this.evict(c.id);
      }
    }

    // 2. Schedule nearby chunks & toggle detail/skyline visibility tiers.
    for (let i = 0; i < sorted.length; i++) {
      const { c, dist } = sorted[i];
      const rec = this.loaded.get(c.id);
      if (dist <= this.midDist) {
        const urgent = dist <= this.urgentDist;
        const fetchCap = urgent ? this.maxFetches + 3 : this.maxFetches;
        if (!rec && this.activeFetches < fetchCap && (urgent || this.commitQueue.length < 64)) {
          this._startChunk(c, urgent);
        } else if (rec) {
          rec.lastUsed = now;
          rec.visible = true;
          rec.detailVisible = dist <= this.activeDist;
          this.onChunkVisibility?.(rec, true, rec.detailVisible);
        }
      } else if (rec) {
        const visible = dist <= this.hideDist;
        rec.visible = visible;
        rec.detailVisible = false;
        this.onChunkVisibility?.(rec, visible, false);
      }
    }

    // 3. Enforce strict maxLoaded cap via farthest-first eviction.
    if (this.loaded.size > this.maxLoaded) {
      const candidates = Array.from(this.loaded.values())
        .filter((r) => r.id !== "macro")
        .map((r) => ({ r, dist: Math.hypot(r.center[0] - focusX, r.center[1] - focusZ) }))
        .filter((x) => x.dist > this.midDist)
        .sort((a, b) => b.dist - a.dist);
      while (this.loaded.size > this.maxLoaded && candidates.length > 0) {
        this.evict(candidates.shift().r.id);
      }
    }

    this.onStats?.(this);
  }
}
