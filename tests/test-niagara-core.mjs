// Deterministic tests of the Niagara emulator core (NiagaraParams / System / EmitterCPU / EmitterGPU / World).
//   bun tests/test-niagara-core.mjs
// Part 1 is self-contained. Part 2 runs real cooked systems from wukong-all/extract/artifacts/vfx2 (raw + abi + shaders;
// NIAGARA_VFX2 overrides the path) and is skipped when that directory is missing.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import * as THREE from "three";
import {
  packGpuSpawnInfos, ParticleConstantTable, SystemConstantTable, ExternalParams, EngineParams, ENGINE_PREFIX, fillOwner,
  composeUE, invert4, mul4, ExecState,
} from "../packages/action-3d/niagara/NiagaraParams.js";
import { NiagaraWorld } from "../packages/action-3d/niagara/NiagaraWorld.js";
import { NiagaraLibrary, diskFetch } from "../packages/action-3d/niagara/NiagaraLibrary.js";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log("ok  ", name); } catch (err) { console.log("FAIL", name); throw err; }
};
const b64 = (u8) => Buffer.from(u8).toString("base64");
const f32 = Math.fround;

// ---------------------------------------------------------------------------------------------------------------------
// Part 1

await test("GPU spawn-info packing matches the shader's group lookup", () => {
  const infos = [
    { count: 3, intervalDt: 0.1, interpStartDt: 0.01, spawnGroup: 7 },
    { count: 0, intervalDt: 9, interpStartDt: 9, spawnGroup: 9 }, // skipped: Count 0
    { count: 5, intervalDt: 0.2, interpStartDt: 0.02, spawnGroup: 8 },
    { count: 2, intervalDt: 0.3, interpStartDt: 0.03, spawnGroup: 9 },
  ];
  const buf = new ArrayBuffer(160);
  const offsets = new Int32Array(buf, 0, 8), params = new Int32Array(buf, 32, 32), pf = new Float32Array(buf, 32, 32);
  const total = packGpuSpawnInfos(infos, offsets, params);
  assert.equal(total, 10);
  assert.deepEqual([...offsets], [3, 8, 0x7fffffff, 0x7fffffff, 0x7fffffff, 0x7fffffff, 0x7fffffff, 0x7fffffff]);
  assert.deepEqual([pf[0], pf[1], params[2], params[3]], [f32(0.1), f32(0.01), 7, 0]);
  assert.deepEqual([pf[4], pf[5], params[6], params[7]], [f32(0.2), f32(0.02), 8, 3]);
  assert.deepEqual([pf[8], pf[9], params[10], params[11]], [f32(0.3), f32(0.03), 9, 8]);
  for (let k = 3; k < 8; k++) assert.deepEqual([pf[4 * k], pf[4 * k + 1], params[4 * k + 2], params[4 * k + 3]], [-1, 0, 0, 10]);
  // shader: infoIdx = Σ (spawnIndex >= offsets[k]); index in group = spawnIndex - params[infoIdx].w;
  // group size = params[infoIdx + 1].w - params[infoIdx].w (slot 7: NumSpawnedInstances - params[7].w)
  const expect = [[0, 0, 3], [0, 1, 3], [0, 2, 3], [1, 0, 5], [1, 1, 5], [1, 2, 5], [1, 3, 5], [1, 4, 5], [2, 0, 2], [2, 1, 2]];
  for (let s = 0; s < total; s++) {
    let idx = 0;
    for (let k = 0; k < 8; k++) idx += s >= offsets[k] ? 1 : 0;
    const start = params[4 * idx + 3];
    const size = (idx === 7 ? total : params[4 * (idx + 1) + 3]) - start;
    assert.deepEqual([idx, s - start, size], expect[s], `spawn index ${s}`);
  }
  // 9 groups: the 9th is dropped (8 slots)
  const many = Array.from({ length: 9 }, (_, k) => ({ count: 1, intervalDt: 0, interpStartDt: 0, spawnGroup: k }));
  assert.equal(packGpuSpawnInfos(many, offsets, params), 8);
});

await test("particle constant table: [Global][System][Owner][Emitter][External] (+PREV copy) [Literals]", () => {
  const lit = new Float32Array([1.5, -2.25]);
  const eps = {
    parameterSize: 8, data: b64(new Uint8Array(new Float32Array([0, 0, 0, 0]).buffer)),
    parameters: [{ name: "E.A", type: "NiagaraFloat", offset: 0, size: 4 }, { name: "E.N", type: "NiagaraInt32", offset: 4, size: 4 },
      { name: "PREV_E.A", type: "NiagaraFloat", offset: 8, size: 4 }, { name: "PREV_E.N", type: "NiagaraInt32", offset: 12, size: 4 }],
  };
  const script = { literals: b64(new Uint8Array(lit.buffer)) };
  const eng = new EngineParams(2);
  const vals = { "E.A": 0.5, "E.N": 3 };
  const ext = new ExternalParams(eps.parameters, null, 16);
  const resolve = (name, dv, off) => { if (name === "E.A") dv.setFloat32(off, vals[name], true); else dv.setInt32(off, vals[name], true); return true; };
  ext.update(resolve); // first update: PREV = current
  eng.setGlobal(1 / 60, 10);
  eng.system.cur.i32[5] = 42;
  eng.owner.cur.f32[100] = 123;
  eng.emitters[1].cur.i32[1] = 77;
  eng.rotate(); // prev <- cur
  eng.setGlobal(1 / 30, 11);
  eng.emitters[1].cur.i32[1] = 88;
  vals["E.A"] = 0.75; vals["E.N"] = 4;
  ext.update(resolve);
  const t = new ParticleConstantTable(script, ext, true);
  t.refresh(eng, 1);
  const T = t.table, L = 2 * (ENGINE_PREFIX + 8);
  assert.equal(T.literalStart, L);
  assert.equal(T.dv.getFloat32(0, true), f32(1 / 30));                  // Global.EngineDeltaTime
  assert.equal(T.dv.getFloat32(4, true), f32(30));                      // Global.EngineInvDeltaTime
  assert.equal(T.dv.getFloat32(8, true), 11);                           // Global.EngineTime
  assert.equal(T.dv.getInt32(32 + 20, true), 42);                       // System.TickCount
  assert.equal(T.dv.getFloat32(80 + 400, true), 123);                   // Owner.Position.x
  assert.equal(T.dv.getInt32(592 + 4, true), 88);                       // Emitter.TotalSpawnedParticles
  assert.equal(T.dv.getFloat32(624, true), 0.75);                       // External current
  assert.equal(T.dv.getInt32(628, true), 4);
  const P = ENGINE_PREFIX + 8;
  assert.equal(T.dv.getFloat32(P + 0, true), f32(1 / 60));              // PREV Global
  assert.equal(T.dv.getInt32(P + 592 + 4, true), 77);                   // PREV Emitter
  assert.equal(T.dv.getFloat32(P + 624, true), 0.5);                    // PREV External (second half of the store)
  assert.equal(T.dv.getInt32(P + 628, true), 3);
  assert.equal(T.dv.getFloat32(L, true), 1.5);
  assert.equal(T.dv.getFloat32(L + 4, true), -2.25);
  // non-interpolated + system layouts
  const ext2 = new ExternalParams(eps.parameters.slice(0, 2), null, 8);
  ext2.update(resolve);
  const t2 = new ParticleConstantTable(script, ext2, false);
  t2.refresh(eng, 1);
  assert.equal(t2.table.literalStart, ENGINE_PREFIX + 8);
  assert.equal(t2.table.dv.getFloat32(ENGINE_PREFIX + 8, true), 1.5);
  const ts = new SystemConstantTable(script, ext2);
  ts.refresh(eng);
  assert.equal(ts.table.literalStart, 40);
  assert.equal(ts.table.dv.getFloat32(32, true), 0.75);
  assert.equal(ts.table.dv.getFloat32(40, true), 1.5);
});

await test("owner struct matrices and the UE -> three.js owner matrix", () => {
  const q = [0, 0, Math.sin(Math.PI / 4), Math.cos(Math.PI / 4)]; // 90° about Z
  const m = composeUE([100, 200, 300], q, [2, 2, 2]);
  const eng = new EngineParams(0);
  fillOwner(eng.owner.cur, m, [1, 2, 3]);
  const f = eng.owner.cur.f32;
  const L2W = Float64Array.from(f.subarray(0, 16)), W2L = Float64Array.from(f.subarray(16, 32));
  const I = mul4(L2W, W2L);
  for (let k = 0; k < 16; k++) assert.ok(Math.abs(I[k] - (k % 5 === 0 ? 1 : 0)) < 1e-5);
  // local X (1,0,0) rotated 90° about Z -> world +Y, scaled 2, plus translation
  const p = [1 * L2W[0] + L2W[12], 1 * L2W[1] + L2W[13], 1 * L2W[2] + L2W[14]];
  assert.deepEqual(p.map((x) => Math.round(x * 1e4) / 1e4 + 0), [100, 202, 300]);
  assert.deepEqual([f[100], f[101], f[102]], [100, 200, 300]);                 // Position
  assert.deepEqual([...f.subarray(120, 123)].map((x) => Math.round(x * 1e5) / 1e5 + 0), [2, 2, 2]); // Scale
  assert.deepEqual([...f.subarray(108, 111)].map((x) => Math.round(x * 1e5) / 1e5 + 0), [0, 1, 0]); // XAxis (no scale)
  assert.deepEqual([f[104], f[105], f[106]], [1, 2, 3]);                       // Velocity
  // NoScale = rotation + translation
  assert.ok(Math.abs(f[64 + 1] - 1) < 1e-6 && Math.abs(f[64 + 12] - 100) < 1e-6);
  assert.ok(invert4(L2W)[15] !== 0);
});

// ---------------------------------------------------------------------------------------------------------------------
// Part 2: real systems

const VFX2 = process.env.NIAGARA_VFX2 || "C:/Users/11111/project/3a_games/wukong-all/extract/artifacts/vfx2";
if (!existsSync(VFX2 + "/raw")) {
  console.log(`skip part 2: ${VFX2} not found (${passed} passed)`);
  process.exit(0);
}
const library = new NiagaraLibrary({ fetch: diskFetch(VFX2) });
const newWorld = () => new NiagaraWorld({ library, seed: 7 });
const DT = 1 / 60;
const FOOTHIT = "/Game/00Main/VFX/Characters/MGD/MGD_JSDS/Niagara/Water/NG_MGD_JSDS_foothit";

await test("lifecycle: bursts, Inactive -> Complete, system completion and auto-release", async () => {
  const world = newWorld();
  const sys = await world.spawn(FOOTHIT, { seed: 1 });
  const states = new Map();
  let t = 0;
  while (world.systems.length && t < 600) {
    world.tick(DT);
    t++;
    for (const e of sys.emitters) if (e) { const s = states.get(e.name) || new Set(); s.add(e.executionState); states.set(e.name, s); }
  }
  assert.equal(world.systems.length, 0, "released after completion");
  assert.ok(sys.complete);
  assert.equal(sys.completionReason, "all emitters complete");
  const spawned = Object.fromEntries(sys.emitters.map((e) => [e.name, e.stats.spawned]));
  assert.deepEqual(spawned, { Water002: 5, kuosan: 1, niuqu: 1, NE_B1_BaseEmitter002: 2 });
  for (const e of sys.emitters) {
    assert.ok(e.complete && e.count === 0);
    assert.ok(states.get(e.name).has(ExecState.Active) && states.get(e.name).has(ExecState.Inactive), `${e.name} went Active -> Inactive -> Complete`);
  }
  assert.ok(t > 30 && t < 300, `completes in a plausible time (${t} ticks)`);
});

const LOOPING = "/Game/00Main/VFX/Characters/CaiJiGuai/PDS_lingzhijing_03a/Niagara/NG_pds_lingzhijing_03a_bullet";
await test("deactivate stops spawning and completes; kill completes at once", async () => {
  const world = newWorld();
  const a = await world.spawn(LOOPING, { seed: 2 });
  const b = await world.spawn(LOOPING, { seed: 3 });
  for (let i = 0; i < 120; i++) world.tick(DT);
  const total = (s) => s.emitters.reduce((n, e) => n + (e ? e.stats.spawned : 0), 0);
  assert.ok(!a.complete && total(a) > 0, "looping system still running after 2 s");
  const s0 = total(a);
  for (let i = 0; i < 30; i++) world.tick(DT);
  assert.ok(total(a) > s0, "keeps spawning while active");
  a.deactivate();
  world.tick(DT);
  const s1 = total(a);
  let t = 0;
  while (!a.complete && t < 1200) { world.tick(DT); t++; }
  assert.equal(total(a), s1, "no spawn after deactivate");
  assert.ok(a.complete, "completes after deactivate");
  assert.ok(!world.systems.includes(a), "auto-released");
  assert.ok(!b.complete);
  b.kill();
  assert.ok(b.complete && b.emitters.every((e) => !e || (e.complete && e.count === 0)));
  world.tick(DT);
  assert.equal(world.systems.length, 0);
});

await test("interpolated spawning spreads the spawn times of one tick", async () => {
  const world = newWorld();
  const sys = await world.spawn(LOOPING, { seed: 4 });
  const e = sys.findEmitter("B1_Base_RibbonRenderer002");
  assert.ok(e && !e.gpu && e.def.interpolatedSpawning);
  const age = e.dsInfo.variables.get("Age").floats[0][0];
  let checked = 0;
  for (let i = 0; i < 120; i++) {
    const before = e.totalSpawned;
    world.tick(DT);
    const n = e.totalSpawned - before;
    if (n < 2) continue;
    // particles spawned this tick were appended after the updated ones; each was advanced from its own spawn time inside
    // the tick (this emitter ages at dt·(1 + 2·(1 - |OwnVelocity|/600)), i.e. 3·dt with a static owner)
    const ages = Array.from(e.data.floatComponents[age].subarray(e.count - n, e.count));
    for (const x of ages) assert.ok(x >= -1e-6 && x <= 3 * DT + 1e-6, `age ${x} within the tick`);
    assert.ok(new Set(ages.map((x) => x.toFixed(6))).size > 1, "distinct interpolated ages");
    checked++;
  }
  assert.ok(checked > 0, "some tick spawned several particles");
});

function checkIDs(e, kind) {
  const id = e.dsInfo.variables.get("ID");
  const c = id.ints.find(([, b]) => b === 0)[0];
  const ids = e.data.intComponents[c];
  const seen = new Set();
  for (let i = 0; i < e.count; i++) {
    assert.ok(!seen.has(ids[i]), `${kind} ${e.name}: ID ${ids[i]} unique`);
    seen.add(ids[i]);
    const table = e.gpu ? e.idTable.data : e.binding.idTable;
    assert.equal(table[ids[i]], i, `${kind} ${e.name}: IDToIndex[${ids[i]}] == ${i}`);
  }
  if (e.gpu) {
    let mapped = 0;
    for (const x of e.idTable.data) if (x !== -1) mapped++;
    assert.equal(mapped, e.count, "table holds exactly the live particles");
  }
  return e.count;
}

const BAOFA = "/Game/00Main/VFX/Characters/HFM/HFM_Hou_01a/Niagara/NG_HFM_Hou_01a_Atk08_BaoFa";
await test("events: generator payloads drive SpawnedParticles handlers", async () => {
  const world = newWorld();
  const sys = await world.spawn(BAOFA, { seed: 6 });
  const handlers = sys.emitters.filter((e) => e && e.handlers?.length);
  assert.ok(handlers.length >= 2);
  for (let i = 0; i < 60; i++) world.tick(DT);
  for (const e of handlers) {
    assert.equal(e.handlers[0].mode, "SpawnedParticles");
    const src = sys.emitters.find((x) => x && x.id === e.handlers[0].sourceId);
    assert.ok(src && src.generators.size, `${e.name}: source ${src?.name} generates events`);
    assert.ok(e.stats.events > 0, `${e.name} consumed events`);
    assert.ok(e.stats.spawned > 0, `${e.name} spawned from events`);
  }
});

await test("compaction + persistent IDs (GPU free list / ID table, CPU acquire_id / update_id)", async () => {
  for (const [key, kind] of [["/Game/00Main/VFX/Characters/HFM/HFM_DuJiaoXian/Niagara/NG_hfm_dujiaoxian_dibo", "gpu"], [BAOFA, "cpu"]]) {
    const world = newWorld();
    const sys = await world.spawn(key, { seed: 5 });
    const ems = sys.emitters.filter((e) => e && e.def.requiresPersistentIDs && e.gpu === (kind === "gpu"));
    assert.ok(ems.length, `${key} has ${kind} emitters with persistent IDs`);
    let live = 0;
    for (let i = 0; i < 60 && !sys.complete; i++) {
      world.tick(DT);
      for (const e of ems) live = Math.max(live, checkIDs(e, kind));
    }
    assert.ok(live > 0, `${kind}: particles were alive`);
  }
});

await test("deterministic: same seed -> identical particle data", async () => {
  const run = async () => {
    const world = newWorld();
    const sys = await world.spawn(LOOPING, { seed: 11 });
    for (let i = 0; i < 60; i++) world.tick(DT);
    return sys.emitters.filter(Boolean).map((e) => e.data.floatComponents.map((a) => Array.from(a.subarray(0, e.count))));
  };
  assert.deepEqual(await run(), await run());
});

await test("ownerToWorld: UE (X, Y, Z) cm -> three.js (X, Z, Y) m", async () => {
  const world = newWorld();
  const sys = await world.spawn(FOOTHIT, { seed: 1, transform: { position: [100, 200, 300], rotation: [0, 0, 0, 1], scale: [1, 1, 1] } });
  const v = new THREE.Vector3(10, 20, 30).applyMatrix4(sys.ownerToWorld);
  assert.deepEqual([v.x, v.y, v.z].map((x) => Math.round(x * 1e6) / 1e6), [1.1, 3.3, 2.2]);
});

console.log(`${passed} passed`);
