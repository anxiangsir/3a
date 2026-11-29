// Verification suite for WfcChunkGen: deterministic chunked WFC, hashed border sockets, fallback fill,
// ChunkRevealScheduler (reveal radius / forward bias / ripple / hysteresis) and FloatingOrigin.
import assert from "node:assert/strict";

import { ChunkStreamer } from "../packages/action-3d/ChunkStreamer.js";
import { createSeededRng } from "../packages/action-3d/InstancedScatter.js";
import {
  WfcTileset,
  WfcChunkGen,
  createDemoWfcTileset,
  DEMO_WFC_CHANNELS,
  ChunkRevealScheduler,
  FloatingOrigin,
} from "../packages/action-3d/WfcChunkGen.js";

const N = 8;

/** Generates chunks [x0, x0+w) x [z0, z0+h) in `order` and assembles a world grid of variant ids. */
function assemble(gen, x0, z0, w, h, order) {
  const size = gen.chunkSize;
  const W = w * size;
  const grid = new Int16Array(W * h * size);
  const meta = [];
  const out = gen.createResult();
  for (const [cx, cz] of order) {
    gen.generate(cx, cz, out);
    meta.push({ cx, cz, ok: out.ok, fallback: out.fallback });
    for (let lz = 0; lz < size; lz++) {
      for (let lx = 0; lx < size; lx++) {
        grid[((cz - z0) * size + lz) * W + (cx - x0) * size + lx] = out.cells[lz * size + lx];
      }
    }
  }
  return { grid, W, H: h * size, meta };
}

function rowMajor(x0, z0, w, h) {
  const o = [];
  for (let z = z0; z < z0 + h; z++) for (let x = x0; x < x0 + w; x++) o.push([x, z]);
  return o;
}

function shuffled(list, seed) {
  const rand = createSeededRng(seed);
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Counts adjacency violations over the whole grid, split into in-chunk and cross-chunk pairs. */
function auditAdjacency(ts, grid, W, H, size) {
  let pairs = 0;
  let cross = 0;
  let bad = 0;
  let unresolved = 0;
  const S = ts.variantSockets;
  for (let z = 0; z < H; z++) {
    for (let x = 0; x < W; x++) {
      const a = grid[z * W + x];
      if (a < 0) { unresolved++; continue; }
      if (x + 1 < W) {
        const b = grid[z * W + x + 1];
        pairs++;
        if ((x + 1) % size === 0) cross++;
        if (b < 0 || S[a * 4 + 1] !== S[b * 4 + 3]) bad++;
      }
      if (z + 1 < H) {
        const b = grid[(z + 1) * W + x];
        pairs++;
        if ((z + 1) % size === 0) cross++;
        if (b < 0 || S[a * 4 + 2] !== S[b * 4 + 0]) bad++;
      }
    }
  }
  return { pairs, cross, bad, unresolved };
}

// ---------------------------------------------------------------------------
// 1. Tileset: rotation variants, socket rotation, weight split, terminators
// ---------------------------------------------------------------------------
function testTileset() {
  const ts = createDemoWfcTileset();
  const G = ts.socketIndex("grass");
  const R = ts.socketIndex("road");
  const Wt = ts.socketIndex("river");
  const variantsOf = (id) => {
    const ti = ts.tileIndex(id);
    const vs = [];
    for (let v = 0; v < ts.variantCount; v++) if (ts.variantTile[v] === ti) vs.push(v);
    return vs;
  };
  assert.equal(variantsOf("grass").length, 1, "symmetric tile has one variant");
  assert.equal(variantsOf("road_straight").length, 2, "180°-symmetric straight dedupes to 2 rotations");
  assert.equal(variantsOf("road_corner").length, 4);
  assert.equal(variantsOf("road_cross").length, 1);

  // road_corner [n=R, e=R, s=G, w=G] rotated one quarter turn clockwise => [G, R, R, G]
  const corner1 = variantsOf("road_corner").find((v) => ts.variantRot[v] === 1);
  assert.deepEqual([0, 1, 2, 3].map((d) => ts.variantSocket(corner1, d)), [G, R, R, G]);

  const total = variantsOf("road_corner").reduce((s, v) => s + ts.variantWeight[v], 0);
  assert.ok(Math.abs(total - 1.6) < 1e-12, "tile weight is split across its rotations");

  // every channel socket has a one-sided terminator on each side
  for (const s of [R, Wt]) {
    assert.ok(ts.canTerminate(s));
    for (let d = 0; d < 4; d++) {
      const v = ts.terminators[s * 4 + d];
      for (let e = 0; e < 4; e++) assert.equal(ts.variantSocket(v, e), e === d ? s : G);
    }
  }
  assert.equal(ts.variantTileId(ts.fillerVariant), "grass");
  assert.throws(() => new WfcTileset({ sockets: ["a"], tiles: [{ id: "x", sockets: ["a", "a", "b", "a"] }] }), /unknown socket/);
  console.log("PASS [1/8] WfcTileset rotation variants, weight split and terminators");
}

// ---------------------------------------------------------------------------
// 2. Determinism + order independence
// ---------------------------------------------------------------------------
function testDeterminismAndOrder() {
  const ts = createDemoWfcTileset();
  const make = (seed) => new WfcChunkGen({ tileset: ts, seed, channels: DEMO_WFC_CHANNELS });
  const a = make(1234);
  const b = make(1234);
  const r1 = a.generate(3, -7);
  a.generate(-40, 99); // unrelated chunk in between must not leak state
  const r2 = a.generate(3, -7);
  const r3 = b.generate(3, -7);
  assert.deepEqual(r1.cells, r2.cells, "same (seed, cx, cz) on the same generator");
  assert.deepEqual(r1.cells, r3.cells, "same (seed, cx, cz) on a fresh generator");

  const other = make(4321);
  let differs = 0;
  for (let i = 0; i < 8; i++) {
    const p = make(1234).generate(i, 2 * i);
    const q = other.generate(i, 2 * i);
    if (p.cells.some((v, k) => v !== q.cells[k])) differs++;
  }
  assert.ok(differs >= 6, `seed must matter (${differs}/8 chunks differ)`);

  const order = rowMajor(-5, -5, 10, 10);
  const fwd = assemble(make(99), -5, -5, 10, 10, order);
  const genShuffled = make(99);
  const shuffledOrder = shuffled(order, 7);
  // interleave far-away chunks to prove nothing carries over between calls
  const noisy = [];
  for (let i = 0; i < shuffledOrder.length; i++) {
    noisy.push(shuffledOrder[i]);
    if (i % 7 === 0) genShuffled.generate(1000 + i, -1000 - i);
  }
  const shuf = assemble(genShuffled, -5, -5, 10, 10, noisy);
  const rev = assemble(make(99), -5, -5, 10, 10, order.slice().reverse());
  assert.deepEqual(shuf.grid, fwd.grid, "shuffled generation order gives the identical world");
  assert.deepEqual(rev.grid, fwd.grid, "reverse generation order gives the identical world");
  console.log("PASS [2/8] Determinism per (seed, cx, cz) and generation-order independence (10x10 chunks)");
}

// ---------------------------------------------------------------------------
// 3. Seam agreement + full adjacency audit on 10x10 chunks
// ---------------------------------------------------------------------------
function testAdjacency() {
  const ts = createDemoWfcTileset();
  const G = ts.fillerSocket;
  const river = ts.socketIndex("river");
  const road = ts.socketIndex("road");
  let totalCrossRiver = 0;
  let totalCrossRoad = 0;
  for (const seed of [1, 77, 2026]) {
    const gen = new WfcChunkGen({ tileset: ts, seed, channels: DEMO_WFC_CHANNELS });
    // border sockets: east of (cx,cz) == west of (cx+1,cz); south of (cx,cz) == north of (cx,cz+1)
    const A = new Int16Array(4 * N);
    const B = new Int16Array(4 * N);
    for (let cz = -5; cz < 5; cz++) {
      for (let cx = -5; cx < 5; cx++) {
        gen.borderSockets(cx, cz, A);
        gen.borderSockets(cx + 1, cz, B);
        for (let k = 0; k < N; k++) assert.equal(A[1 * N + k], B[3 * N + k], "east/west seam sockets agree");
        gen.borderSockets(cx, cz + 1, B);
        for (let k = 0; k < N; k++) assert.equal(A[2 * N + k], B[0 * N + k], "south/north seam sockets agree");
        // corner cells never carry a crossing; parity channel => even river crossings per chunk
        let rivers = 0;
        let roads = 0;
        for (let d = 0; d < 4; d++) {
          assert.equal(A[d * N], G);
          assert.equal(A[d * N + N - 1], G);
          for (let k = 0; k < N; k++) { if (A[d * N + k] === river) rivers++; if (A[d * N + k] === road) roads++; }
        }
        assert.equal(rivers % 2, 0, `chunk (${cx},${cz}) has an odd number of river crossings`);
        assert.ok(roads >= 1, "tree channel: every chunk owns at least one road crossing");
      }
    }

    const { grid, W, H, meta } = assemble(gen, -5, -5, 10, 10, rowMajor(-5, -5, 10, 10));
    const audit = auditAdjacency(ts, grid, W, H, N);
    assert.equal(audit.unresolved, 0);
    assert.equal(audit.bad, 0, `seed ${seed}: ${audit.bad} incompatible adjacencies`);
    assert.equal(audit.pairs, 2 * 80 * 79);
    assert.equal(audit.cross, 2 * 9 * 80, "cross-chunk pairs are part of the audit");
    assert.ok(meta.every((m) => m.ok));
    for (let z = 0; z < H; z++) {
      for (let x = 7; x + 1 < W; x += 8) {
        const s = ts.variantSockets[grid[z * W + x] * 4 + 1];
        if (s === river) totalCrossRiver++;
        if (s === road) totalCrossRoad++;
      }
    }
    assert.ok(gen.stats.fallbackChunks <= 2, `demo tileset should rarely need the stub fill (${gen.stats.fallbackChunks})`);
  }
  assert.ok(totalCrossRiver > 10 && totalCrossRoad > 10, `rivers (${totalCrossRiver}) and roads (${totalCrossRoad}) cross seams`);
  console.log(`PASS [3/8] 10x10 chunks x 3 seeds: 0 incompatible in-chunk / cross-chunk adjacencies (${totalCrossRiver} river + ${totalCrossRoad} road seam crossings)`);
}

// ---------------------------------------------------------------------------
// 4. Backtracking + fallback => contradiction rate 0
// ---------------------------------------------------------------------------
function testFallback() {
  // Straight-only rivers with zero-weight springs: a river entering one side can only leave on the opposite
  // side at the same slot, so most river chunks are unsolvable for the solver; springs are fallback-only.
  const G = "grass";
  const R = "road";
  const Wv = "river";
  const hard = new WfcTileset({
    sockets: [G, R, Wv],
    fillerSocket: G,
    tiles: [
      { id: "grass", sockets: [G, G, G, G], weight: 6 },
      { id: "road_straight", sockets: [R, G, R, G], weight: 2, rotations: true },
      { id: "road_corner", sockets: [R, R, G, G], weight: 1.5, rotations: true },
      { id: "road_t", sockets: [R, R, G, R], weight: 0.3, rotations: true },
      { id: "road_end", sockets: [R, G, G, G], weight: 0.1, rotations: true },
      { id: "river_straight", sockets: [Wv, G, Wv, G], weight: 2, rotations: true },
      { id: "river_spring", sockets: [Wv, G, G, G], weight: 0, rotations: true },
    ],
  });
  const opts = { tileset: hard, seed: 5, channels: DEMO_WFC_CHANNELS, maxAttempts: 2, maxBacktracks: 64 };
  const order = rowMajor(-5, -5, 10, 10);

  const strict = new WfcChunkGen({ ...opts, fallback: false });
  const s = assemble(strict, -5, -5, 10, 10, order);
  const failed = s.meta.filter((m) => !m.ok).length;
  assert.ok(failed > 0, "without fallback the hard tileset must produce contradictions");
  assert.equal(strict.stats.failedChunks, failed);

  // Backtracking: closed-loop roads (straight + corner only, rare grass). Arc consistency cannot see that a path
  // will dead-end at the grass border, so contradictions appear deep in the search and must be undone.
  const loops = new WfcTileset({
    sockets: [G, R],
    tiles: [
      { id: "grass", sockets: [G, G, G, G], weight: 0.1 },
      { id: "straight", sockets: [R, G, R, G], weight: 3, rotations: true },
      { id: "corner", sockets: [R, R, G, G], weight: 3, rotations: true },
    ],
  });
  const noBt = new WfcChunkGen({ tileset: loops, seed: 3, maxBacktracks: 0, maxAttempts: 1, fallback: false });
  const withBt = new WfcChunkGen({ tileset: loops, seed: 3, maxBacktracks: 256, maxAttempts: 1, fallback: false });
  const loopOrder = rowMajor(0, 0, 10, 10);
  assemble(noBt, 0, 0, 10, 10, loopOrder);
  const lb = assemble(withBt, 0, 0, 10, 10, loopOrder);
  assert.ok(noBt.stats.failedChunks > 0, "without backtracking single attempts hit contradictions");
  assert.equal(withBt.stats.failedChunks, 0, "backtracking resolves them within one attempt");
  assert.ok(withBt.stats.backtracks > 0);
  assert.equal(auditAdjacency(loops, lb.grid, lb.W, lb.H, N).bad, 0, "backtracked solutions are valid");

  const safe = new WfcChunkGen({ ...opts, fallback: true });
  const f = assemble(safe, -5, -5, 10, 10, order);
  const contradictions = f.meta.filter((m) => !m.ok).length;
  assert.equal(contradictions, 0, "with fallback the contradiction rate is 0");
  assert.equal(f.meta.filter((m) => m.fallback).length, failed, "exactly the unsolvable chunks used the stub fill");
  const audit = auditAdjacency(hard, f.grid, f.W, f.H, N);
  assert.equal(audit.unresolved, 0);
  assert.equal(audit.bad, 0, "fallback chunks stay compatible with every neighbour");
  // solved chunks are identical with or without fallback
  for (let i = 0; i < s.meta.length; i++) {
    if (!s.meta[i].ok) continue;
    const { cx, cz } = s.meta[i];
    assert.deepEqual(strict.generate(cx, cz).cells, safe.generate(cx, cz).cells);
  }

  // fallback requested but no terminator for the channel socket => explicit error
  const noEnds = new WfcTileset({ sockets: [G, Wv], tiles: [{ id: "g", sockets: [G, G, G, G] }, { id: "r", sockets: [Wv, G, Wv, G], rotations: true }] });
  assert.throws(() => new WfcChunkGen({ tileset: noEnds, channels: [{ socket: Wv, mode: "parity" }] }), /terminator/);
  assert.doesNotThrow(() => new WfcChunkGen({ tileset: noEnds, channels: [{ socket: Wv, mode: "parity" }], fallback: false }));
  console.log(`PASS [4/8] Backtracking (${noBt.stats.failedChunks}/100 fail without, 0/100 with ${withBt.stats.backtracks} backtracks) + stub fallback (${failed}/100 contradictions without, 0/100 with)`);
}

// ---------------------------------------------------------------------------
// 5. Zero allocation (generate with out buffer, scheduler update)
// ---------------------------------------------------------------------------
// JSC (bun) only refreshes heap counters at GC, so transient garbage is invisible here. The probe runs in a V8
// child (`node --expose-gc`, large semi-space => no scavenge mid-probe), where heapUsed counts every allocation —
// V8 is also the engine that would box doubles. All probe arguments are small ints so the caller boxes nothing.
const ALLOC_PROBE = (moduleUrl) => `
const { WfcChunkGen, createDemoWfcTileset, DEMO_WFC_CHANNELS, ChunkRevealScheduler } = await import(${JSON.stringify(moduleUrl)});
// min over several measured runs: one-off JIT tier-ups land in some samples, a real per-call allocation in all of them
const probe = (fn) => { for (let k = 0; k < 8; k++) fn(); let best = Infinity; for (let k = 0; k < 6; k++) { gc(); const a = process.memoryUsage().heapUsed; fn(); best = Math.min(best, process.memoryUsage().heapUsed - a); } return best; };
const gen = new WfcChunkGen({ tileset: createDemoWfcTileset(), seed: 3, channels: DEMO_WFC_CHANNELS });
const out = gen.createResult();
probe(() => {}); // warm the probe itself (first gc()/memoryUsage() round costs ~3 KB once)
const genOut = probe(() => { for (let i = 0; i < 400; i++) gen.generate(i % 20, (i - (i % 20)) / 20, out); });
const genFresh = probe(() => { for (let i = 0; i < 400; i++) gen.generate(i % 20, (i - (i % 20)) / 20); });
let requests = 0;
const sched = new ChunkRevealScheduler({ revealRadius: 6, rippleDelay: 0.5, rippleJitter: 0.25, enterDuration: 3, exitDuration: 2, minToggleInterval: 2, onRequest: () => { requests++; } });
const schedRun = probe(() => { for (let i = 0; i < 600; i++) sched.update(1, i < 300 ? i : i - 300, i < 300 ? 0 : 1, 1, 0); });
console.log(JSON.stringify({ genOut, genFresh, schedRun, requests, active: sched.activeCount }));
`;

function testZeroAlloc() {
  const node = Bun.which("node");
  if (!node) {
    console.log("SKIP [5/8] Zero-alloc probe needs `node` (V8) on PATH");
    return;
  }
  const url = new URL("../packages/action-3d/WfcChunkGen.js", import.meta.url).href;
  // --single-threaded: synchronous optimizing compiles, so tier-up (and boxing) does not depend on machine load.
  const proc = Bun.spawnSync([node, "--expose-gc", "--single-threaded", "--max-semi-space-size=64", "--input-type=module", "-e", ALLOC_PROBE(url)]);
  assert.equal(proc.exitCode, 0, proc.stderr.toString());
  const r = JSON.parse(proc.stdout.toString().trim().split("\n").pop());
  // sensitivity control: one result object + Int16Array per chunk must be visible
  assert.ok(r.genFresh > 400 * 64, `probe must see per-call allocations (${r.genFresh} B)`);
  assert.ok(r.genOut < 2048, `generate(cx, cz, out) allocated ${r.genOut} B over 400 chunks`);
  assert.ok(r.requests > 600, "the moving focus keeps requesting / releasing cells");
  assert.ok(r.schedRun < 2048, `scheduler.update allocated ${r.schedRun} B over 600 frames`);
  console.log(`PASS [5/8] Zero-alloc hot paths under V8 (generate(out): ${r.genOut} B / 400 chunks vs ${r.genFresh} B without out; update: ${r.schedRun} B / 600 frames, ${r.requests} requests)`);
}

// ---------------------------------------------------------------------------
// 6. Reveal scheduler: radius, forward bias, ripple, frame-rate independence, ChunkStreamer hookup
// ---------------------------------------------------------------------------
function collect(s, maxDist = Infinity, fx = 0.5, fz = 0.5) {
  const m = new Map();
  for (let i = 0; i < s.activeCount; i++) {
    const h = s.activeAt(i);
    if (Math.hypot(s.cellX(h) + 0.5 - fx, s.cellZ(h) + 0.5 - fz) > maxDist) continue;
    m.set(`${s.cellX(h)},${s.cellZ(h)}`, { state: s.state(h), progress: s.progress(h), enterAt: s.enterTime(h) });
  }
  return m;
}

function testRevealScheduler() {
  const base = { revealRadius: 4, nearRadius: 1.5, forwardBias: 2, hysteresis: 1, rippleDelay: 0.1, rippleJitter: 0, enterDuration: 0.5 };
  // stationary focus at the centre of cell (0,0), heading +x
  const s = new ChunkRevealScheduler(base);
  s.update(0, 0.5, 0.5, 1, 0, false); // first update is instant
  s.update(1 / 60, 0.5, 0.5, 1, 0);
  const shown = collect(s);
  for (let cz = -8; cz <= 8; cz++) {
    for (let cx = -8; cx <= 8; cx++) {
      const dF = Math.hypot(cx - 2, cz);
      const dT = Math.hypot(cx, cz);
      const inside = dF < 4 || dT < 1.5;
      assert.equal(shown.has(`${cx},${cz}`), inside, `cell (${cx},${cz}) membership`);
      if (inside) assert.equal(shown.get(`${cx},${cz}`).state, ChunkRevealScheduler.SHOWN);
    }
  }
  assert.ok(shown.has("5,0") && !shown.has("-5,0"), "forward bias reveals further ahead than behind");

  // ripple: entry time grows with distance from the focus (moving focus => non-instant requests)
  const r = new ChunkRevealScheduler({ ...base, forwardBias: 0 });
  r.update(0, 1000.5, 0.5); // instant bootstrap far away
  r.update(1 / 60, 0.5, 0.5); // jump: all cells around the origin are new requests
  const rip = collect(r, 50);
  const byDist = [...rip.entries()].map(([k, v]) => {
    const [x, z] = k.split(",").map(Number);
    return { d: Math.hypot(x, z), enterAt: v.enterAt };
  }).sort((a, b) => a.d - b.d);
  assert.ok(byDist.length > 30);
  for (let i = 1; i < byDist.length; i++) assert.ok(byDist[i].enterAt >= byDist[i - 1].enterAt - 1e-12, "ripple: nearer cells enter first");
  const far = byDist[byDist.length - 1];
  assert.ok(Math.abs(far.enterAt - far.d * 0.1) < 1e-9, "entry time = request time (0) + distance * rippleDelay");

  // frame-rate independence: progress at t = 0.5 s matches across 30 / 60 / 144 fps
  const runAt = (fps) => {
    const q = new ChunkRevealScheduler({ ...base, forwardBias: 0 });
    q.update(0, 1000.5, 0.5);
    const steps = Math.round(0.5 * fps);
    for (let i = 0; i < steps; i++) q.update(1 / fps, 0.5, 0.5);
    return collect(q, 50);
  };
  const p30 = runAt(30);
  const p60 = runAt(60);
  const p144 = runAt(144);
  let compared = 0;
  for (const [k, v] of p60) {
    if (v.state === ChunkRevealScheduler.PENDING) continue;
    for (const other of [p30, p144]) {
      const o = other.get(k);
      if (!o || o.state === ChunkRevealScheduler.PENDING) continue;
      assert.ok(Math.abs(o.progress - v.progress) < 1e-9, `progress of ${k} depends on frame rate (${o.progress} vs ${v.progress})`);
      compared++;
    }
  }
  assert.ok(compared > 20, `compared ${compared} cells across frame rates`);

  // ChunkStreamer hookup: requests enqueue frame-budgeted commits, cancels drop them
  const streamer = new ChunkStreamer();
  const built = new Set();
  const gen = new WfcChunkGen({ tileset: createDemoWfcTileset(), seed: 11, channels: DEMO_WFC_CHANNELS });
  const out = gen.createResult();
  const hook = new ChunkRevealScheduler({
    ...base,
    cellSize: 16,
    onRequest: (cx, cz) => streamer.enqueueCommit(ChunkRevealScheduler.keyOf(cx, cz), () => { gen.generate(cx, cz, out); built.add(`${cx},${cz}`); }),
    onCancel: (cx, cz) => streamer.cancelCommits(ChunkRevealScheduler.keyOf(cx, cz)),
  });
  hook.update(0, 8, 8, 1, 0);
  const requested = hook.activeCount;
  let frames = 0;
  while (streamer.commitQueue.length > 0 && frames++ < 1000) streamer.drainCommits();
  assert.equal(built.size, requested, "every requested chunk was generated through ChunkStreamer");
  console.log(`PASS [6/8] Reveal radius + forward bias, ripple ordering, fps-independent progress (${compared} cells), ChunkStreamer commits`);
}

// ---------------------------------------------------------------------------
// 7. Hysteresis: no flicker when the focus jitters across a boundary
// ---------------------------------------------------------------------------
function testHysteresis() {
  const run = (hysteresis, minToggleInterval) => {
    let enters = 0;
    let exits = 0;
    const s = new ChunkRevealScheduler({
      revealRadius: 3,
      nearRadius: 0,
      forwardBias: 0,
      hysteresis,
      minToggleInterval,
      rippleDelay: 0,
      rippleJitter: 0,
      enterDuration: 0.1,
      exitDuration: 0.1,
      onEnter: (cx, cz) => { if (cx === 3 && cz === 0) enters++; },
      onExit: (cx, cz) => { if (cx === 3 && cz === 0) exits++; },
    });
    // focus jitters around x = 0.5 ± 0.3: cell (3,0) centre sits at distance 3 ± 0.3 from it, i.e. on the boundary
    s.update(0, 0.5, 0.5);
    for (let i = 0; i < 600; i++) s.update(1 / 60, 0.5 + 0.3 * Math.sin(i * 0.7), 0.5);
    return { enters, exits, final: s.find(3, 0) };
  };
  const loose = run(0, 0);
  assert.ok(loose.exits > 10, `without hysteresis the boundary cell flickers (${loose.exits} exits)`);
  const firm = run(1, 0);
  assert.equal(firm.exits, 0, "hysteresis keeps the boundary cell revealed");
  assert.ok(firm.enters >= 1 && firm.final >= 0);
  const timed = run(0, 0.5);
  assert.ok(timed.exits <= Math.ceil(10 / 0.5) && timed.exits < loose.exits, "minToggleInterval rate-limits flips");

  // leaving for real still exits and releases everything
  let released = 0;
  let requested = 0;
  const s = new ChunkRevealScheduler({
    revealRadius: 3,
    hysteresis: 1,
    minToggleInterval: 0.2,
    onRequest: () => requested++,
    onRelease: () => released++,
    onCancel: () => released++,
  });
  s.update(0, 0.5, 0.5);
  for (let i = 0; i < 120; i++) s.update(1 / 60, 0.5, 0.5);
  for (let i = 0; i < 300; i++) s.update(1 / 60, 0.5 + i * 0.5, 0.5, 1, 0); // run away along +x
  for (let i = 0; i < 300; i++) s.update(1 / 60, 500, 500);
  const before = s.activeCount;
  assert.ok(before > 0);
  assert.equal(s.find(0, 0), -1, "origin cell exited and was released after leaving");
  assert.equal(requested - released, before, "every request is either still tracked or released exactly once");
  console.log(`PASS [7/8] Hysteresis: boundary cell exits ${loose.exits}x without, 0x with hysteresis; ${timed.exits}x with minToggleInterval only`);
}

// ---------------------------------------------------------------------------
// 8. Floating origin
// ---------------------------------------------------------------------------
function testFloatingOrigin() {
  const fo = new FloatingOrigin({ threshold: 64, snap: 64 });
  const rand = createSeededRng(9);
  const worldPts = [];
  // world positions on a 1/1024 grid: render-space offsets stay exactly representable
  for (let i = 0; i < 50; i++) worldPts.push({ x: Math.round((rand() - 0.5) * 2e9) / 1024, z: Math.round((rand() - 0.5) * 2e9) / 1024 });
  // objects live in render space
  const render = worldPts.map((p) => ({ position: fo.toLocal(p.x, p.z, { x: 0, z: 0 }) }));
  const tmp = { x: 0, z: 0 };
  let rebases = 0;
  let fx = 0.25;
  let fz = -0.75;
  for (let i = 0; i < 4000; i++) {
    fx += 37.3;
    fz -= 11.9;
    const moved = fo.update(fx, fz);
    if (moved) {
      rebases++;
      for (const o of render) fo.shiftObject(o);
      assert.ok(fo.originX % 64 === 0 && fo.originZ % 64 === 0, "origin snaps to the 64-unit grid");
    }
    assert.ok(Math.abs(fx - fo.originX) <= 64 && Math.abs(fz - fo.originZ) <= 64, "focus stays near the origin");
  }
  assert.equal(rebases, fo.rebases);
  assert.ok(rebases > 1000, `rebased ${rebases} times`);
  for (let i = 0; i < worldPts.length; i++) {
    fo.toWorld(render[i].position.x, render[i].position.z, tmp);
    assert.equal(tmp.x, worldPts[i].x, "world x preserved exactly across rebases");
    assert.equal(tmp.z, worldPts[i].z, "world z preserved exactly across rebases");
  }
  assert.equal(fo.update(fx + 10, fz), false, "no rebase inside the threshold");
  assert.equal(fo.shiftX, 0);
  console.log(`PASS [8/8] FloatingOrigin: ${rebases} rebases, world coords exact for 50 render-space objects`);
}

testTileset();
testDeterminismAndOrder();
testAdjacency();
testFallback();
testZeroAlloc();
testRevealScheduler();
testHysteresis();
testFloatingOrigin();
