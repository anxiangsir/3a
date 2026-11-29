// Niagara renderer maths: sprite bases, sub-UV, sorting, culling/budget, mesh transforms, ribbons
// (ordering, segments, UV distribution, tessellation, shapes), lights, decals, bindings and frames.
//
//   bun tests/test-niagara-render-math.mjs
//
// Expected values are derived from the UE5 engine formulas quoted in packages/action-3d/niagara/
// NiagaraRenderMath.js (NiagaraSpriteVertexFactory.ush, NiagaraRenderer.cpp, NiagaraRendererRibbons.cpp …).
import assert from "node:assert/strict";
import * as THREE from "three";
import * as M from "../packages/action-3d/niagara/NiagaraRenderMath.js";
import { bindAccessor, layoutMap, SimFrame, UECamera, cullSortBudget, Scratch, materialParameterBindings, rendererMaterialKeys } from "../packages/action-3d/niagara/NiagaraRenderCommon.js";

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; } catch (e) { console.error(`FAIL ${name}`); throw e; }
}
const near = (a, b, eps = 1e-5, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`);
const nearV = (a, b, eps = 1e-5, msg = "") => { for (let i = 0; i < b.length; i++) near(a[i], b[i], eps, `${msg}[${i}]`); };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);

// Camera at the origin looking down +X (UE forward), right +Y, up +Z.
const cam = { origin: [0, 0, 0], forward: [1, 0, 0], right: [0, 1, 0], up: [0, 0, 1] };
const out = new Float64Array(6);
const R = (o) => [o[0], o[1], o[2]], U = (o) => [o[3], o[4], o[5]];

// ---------------------------------------------------------------------------------------------
// Sprites

test("FaceCamera unaligned = view right / -view up, rotation turns the basis", () => {
  M.spriteTangents(out, 0, 0, cam, 500, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1);
  nearV(R(out), [0, 1, 0]); nearV(U(out), [0, 0, -1]);
  M.spriteTangents(out, 0, 0, cam, 500, 0, 0, Math.PI / 2, 0, 0, 0, 0, 0, 0, 0, 0, 1);
  // OutRight = Up*sin + Right*cos = (0,0,-1); OutUp = Up*cos - Right*sin = (0,-1,0)
  nearV(R(out), [0, 0, -1]); nearV(U(out), [0, -1, 0]);
});

test("FaceCameraPlane uses the camera plane, not the particle direction", () => {
  M.spriteTangents(out, 0, M.SpriteFacing.FaceCameraPlane, cam, 500, 300, 200, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1);
  // Right = normalize(cross(-forward, ViewUp)) = cross((-1,0,0),(0,0,1)) = (0,1,0); Up = cross(-forward, Right) = (0,0,-1)
  nearV(R(out), [0, 1, 0]); nearV(U(out), [0, 0, -1]);
});

test("FaceCameraPosition: right ⟂ world Z and the camera vector", () => {
  M.spriteTangents(out, 0, M.SpriteFacing.FaceCameraPosition, cam, 300, 400, 100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1);
  const cd = [-300, -400, -100].map((x) => x / Math.hypot(300, 400, 100));
  near(out[2], 0); near(len(R(out)), 1); near(dot(R(out), cd), 0);
  near(dot(U(out), R(out)), 0, 1e-6);
});

test("CustomFacingVector: plane ⟂ facing, right = cross(facing, view up)", () => {
  const f = [-1, 0, 0];
  M.spriteTangents(out, 0, M.SpriteFacing.CustomFacingVector, cam, 0, 0, 0, 0, ...f, 0, 0, 0, 0, 0, 1);
  near(dot(R(out), f), 0); near(dot(U(out), f), 0); near(len(R(out)), 1);
  nearV(R(out), [0, 1, 0]); // cross((-1,0,0),(0,0,1)) = (0,1,0); a facing parallel to ViewUp degenerates as in UE
});

test("VelocityAligned: up = -direction, right ⟂ direction and camera direction", () => {
  const d = [0, 0, 1];
  M.spriteTangents(out, M.SpriteAlignment.VelocityAligned, 0, cam, 500, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...d);
  nearV(U(out), [0, 0, -1]);
  near(dot(R(out), d), 0); near(len(R(out)), 1);
  // camera direction from (500,0,0) is -X → Right = normalize(cross(-X, Z)) = (0,1,0)
  nearV(R(out), [0, 1, 0]);
});

test("CustomAlignment + CustomFacingVector: Up = cross(Facing, Right)", () => {
  const f = [-1, 0, 0], a = [0, 0, 1];
  M.spriteTangents(out, M.SpriteAlignment.CustomAlignment, M.SpriteFacing.CustomFacingVector, cam, 500, 0, 0, 0, ...f, ...a, 1, 0, 0);
  const r = R(out);
  nearV(r, [0, 1, 0]); // cross((-1,0,0),(0,0,1)) = (0,1,0)
  nearV(U(out), [f[1] * r[2] - f[2] * r[1], f[2] * r[0] - f[0] * r[2], f[0] * r[1] - f[1] * r[0]]);
});

test("FaceCameraDistanceBlend: FaceCameraPosition near, FaceCamera far", () => {
  const [by, bz] = M.spriteCameraFacingBlend(100, 1000);
  near(by, 1 / (1000 * 1000 - 100 * 100)); near(bz, 100 * 100 * by);
  M.spriteTangents(out, 0, M.SpriteFacing.FaceCameraDistanceBlend, cam, 2000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, by, bz);
  nearV(R(out), cam.right); nearV(U(out), [0, 0, -1]);
  M.spriteTangents(out, 0, M.SpriteFacing.FaceCameraDistanceBlend, cam, 0, 50, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, by, bz);
  // within min distance: cross(CameraDirection(0,-1,0), Z) = (-1,0,0)
  nearV(R(out), [-1, 0, 0]);
});

test("sprite corner = P + Size·(uv - pivot) along Right/Up", () => {
  M.spriteTangents(out, 0, 0, cam, 500, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1);
  const size = [40, 20], pivot = [0.5, 0.9];
  const corner = (u, v) => [0, 1, 2].map((k) => [500, 0, 0][k] + out[k] * size[0] * (u - pivot[0]) + out[3 + k] * size[1] * (v - pivot[1]));
  nearV(corner(0, 0), [500, -20, 18]); // top-left: up is -Z, so v=0 lies 0.9*20 above P
  nearV(corner(1, 1), [500, 20, -2]);
});

test("sub-UV frames A/B and blend weight (sprite VF)", () => {
  const f = new Float64Array(5);
  M.subUVFrames(f, 5.25, 4, 4, true); assert.deepEqual([...f], [1, 1, 2, 1, 0.25]);
  M.subUVFrames(f, 5.25, 4, 4, false); near(f[4], 0);
  M.subUVFrames(f, 3.9, 4, 4, true); assert.deepEqual([...f.slice(0, 4)], [3, 0, 0, 1]); near(f[4], 0.9);
  M.subUVFrames(f, 0, 8, 8, true); assert.deepEqual([...f], [0, 0, 1, 0, 0]);
  M.subUVFrames(f, 15, 16, 1, true); assert.deepEqual([...f.slice(0, 4)], [15, 0, 0, 1]); // B runs past the sheet: UE samples the next row (wrap)
});

// ---------------------------------------------------------------------------------------------
// Sorting / culling / budget

test("sort keys: ViewDepth / ViewDistance back to front, custom asc / desc with negatives", () => {
  const k = (d) => M.particleSortKey(M.SortMode.ViewDepth, d, 0, 0, [0, 0, 0], [1, 0, 0], 0);
  assert.ok(k(900) < k(100), "farther sorts first");
  const asc = (v) => M.sortKeyUint(v, false, true), desc = (v) => M.sortKeyUint(v, false, false);
  assert.ok(asc(-5) < asc(-1) && asc(-1) < asc(0) && asc(0) < asc(3));
  assert.ok(desc(3) < desc(0) && desc(0) < desc(-1));
});

test("radix sort = stable reference sort", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  for (const n of [5, 47, 1000]) {
    const keys = new Uint32Array(n), idx = new Int32Array(n);
    const vals = Array.from({ length: n }, () => Math.floor(rnd() * 40) - 20);
    for (let i = 0; i < n; i++) { keys[i] = M.sortKeyUint(vals[i], false, true); idx[i] = i; }
    M.radixSortU32(keys, idx, n, new Uint32Array(n), new Int32Array(n));
    const ref = vals.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[1]);
    assert.deepEqual([...idx], ref);
  }
});

test("cullSortBudget: distance cull, back-to-front, budget keeps the nearest", () => {
  const n = 6, pos = new Float64Array(n * 3);
  [100, 600, 300, 2000, 50, 400].forEach((x, i) => { pos[3 * i] = x; });
  const stats = {}, scratch = new Scratch();
  const m = cullSortBudget(n, pos, null, { camera: cam, cullDistance: [80, 1000], sortMode: M.SortMode.ViewDistance, sort: true, budget: 3 }, scratch, stats);
  assert.equal(m, 3); assert.equal(stats.culled, 2); assert.equal(stats.dropped, 1);
  assert.deepEqual([...scratch.arrays.order.slice(0, 3)], [5, 2, 0]); // 400, 300, 100 (600 dropped: farthest)
  const m2 = cullSortBudget(n, pos, null, { camera: cam, sortMode: M.SortMode.None, sort: false, budget: 2 }, scratch, stats);
  assert.equal(m2, 2); assert.deepEqual([...scratch.arrays.order.slice(0, 2)], [0, 1]);
});

test("rendererNeedsSort follows bSortOnlyWhenTranslucent", () => {
  assert.equal(M.rendererNeedsSort(M.SortMode.ViewDepth, false, true), false);
  assert.equal(M.rendererNeedsSort(M.SortMode.ViewDepth, false, false), true);
  assert.equal(M.rendererNeedsSort(M.SortMode.None, true, false), false);
});

// ---------------------------------------------------------------------------------------------
// Mesh particles

test("FRotator → FQuat and row matrices", () => {
  const q = M.rotatorToQuat(0, 90, 0);
  const rows = M.quatToRows(new Float64Array(9), ...q);
  nearV(rows.subarray(0, 3), [0, 1, 0]); // yaw 90°: X axis → Y
  nearV(rows.subarray(6, 9), [0, 0, 1]);
  const p = M.quatToRows(new Float64Array(9), ...M.rotatorToQuat(90, 0, 0));
  nearV(p.subarray(0, 3), [0, 0, 1]); // pitch 90°: X axis → Z
});

test("mesh rotation = particle quat × mesh quat, then facing matrix", () => {
  const rows = new Float64Array(9);
  M.meshParticleRows(rows, 0, 0, 0, 1, M.rotatorToQuat(0, 90, 0), null);
  nearV(rows.subarray(0, 3), [0, 1, 0]);
  const facing = M.meshFacingRows(new Float64Array(9), M.MeshFacing.Velocity, 0, 0, 0, 0, 0, 1, 10, cam, null);
  nearV(facing.subarray(0, 3), [0, 0, 1]); // X axis along velocity
  M.meshParticleRows(rows, 0, 0, 0, 1, [0, 0, 0, 1], facing);
  nearV(rows.subarray(0, 3), [0, 0, 1]);
  const locked = M.meshFacingRows(new Float64Array(9), M.MeshFacing.CameraPosition, 500, 0, 0, 0, 0, 0, 0, cam, [0, 0, 1]);
  nearV(locked.subarray(6, 9), [0, 0, 1]); // Z locked
  nearV(locked.subarray(0, 3), [-1, 0, 0]); // X as close as possible to the camera direction
  const plane = M.meshFacingRows(new Float64Array(9), M.MeshFacing.CameraPlane, 0, 0, 0, 0, 0, 0, 0, cam, null);
  nearV(plane.subarray(0, 3), [-1, 0, 0]); // faces -ViewForward
});

// ---------------------------------------------------------------------------------------------
// Ribbons

test("ribbon ordering: groups by ID, link order ascending, NormalizedAge fallback", () => {
  const ids = [2, 1, 2, 1, 2];
  const link = [3, 9, 1, 2, 2];
  const r = M.orderRibbonParticles(5, ids, link, {});
  assert.deepEqual([...r.indices.slice(0, 5)], [3, 1, 2, 4, 0]);
  assert.deepEqual(r.groups, [0, 2, 2, 5]);
  const age = [0.9, 0.1, 0.5];
  const r2 = M.orderRibbonParticles(3, null, age, {});
  assert.deepEqual([...r2.indices.slice(0, 3)], [1, 2, 0]);
  assert.equal(M.niagaraIdKey(1, 0) > M.niagaraIdKey(0, 99), true);
});

test("ribbon segments: <1 cm points dropped, distances, curve tension, reflected end tangents", () => {
  const px = [0, 0.5, 100, 200, 300], py = [0, 0, 0, 0, 0], pz = [0, 0, 0, 100, 100];
  const buf = M.createRibbonSegmentBuffer(4), stats = M.createRibbonStats();
  const r = M.ribbonSegments(Int32Array.from([0, 1, 2, 3, 4]), 0, 5, px, py, pz, 0.5, buf, stats);
  assert.deepEqual([...buf.sorted.slice(0, buf.count)], [0, 2, 3, 4]); // particle 1 (0.5 cm away) skipped
  near(r.totalDistance, 100 + Math.SQRT2 * 100 + 100, 1e-4);
  near(buf.tangents[4 * 1 + 3], 100); near(buf.tangents[4 * 2 + 3], 100 + Math.SQRT2 * 100, 1e-4);
  // interior tangent = 0.5 * normalize((1,0,0) + (1,0,1)/√2)
  const t = [1 + Math.SQRT1_2, 0, Math.SQRT1_2], tl = Math.hypot(...t);
  nearV(buf.tangents.slice(4, 7), t.map((x) => 0.5 * x / tl), 1e-6);
  // first tangent reflected: 2·dot(T0,T1)·T0 - T1 with T0 = (1,0,0)
  const t1 = t.map((x) => 0.5 * x / tl);
  nearV(buf.tangents.slice(0, 3), [2 * t1[0] - t1[0], -t1[1], -t1[2]], 1e-6);
  near(stats.totalSegmentLength, Math.SQRT2 * 100 + 100, 1e-4);
});

test("ribbon UV distribution modes and edge modes (CalculateUVScaleAndOffsets)", () => {
  const sorted = Int32Array.from([0, 1, 2, 3]);
  const tan = new Float32Array([0, 0, 0, 0, 0, 0, 0, 100, 0, 0, 0, 250, 0, 0, 0, 400]);
  const base = { leading: M.RibbonUVEdge.Locked, trailing: M.RibbonUVEdge.Locked, tilingLength: 100, scale: [1, 1], offset: [0, 0] };
  const o = [0, 0, 0];
  M.ribbonUVScaleOffset({ ...base, distribution: M.RibbonUVDistribution.ScaledUniformly }, sorted, tan, null, 0, 3, 400, o);
  nearV(o, [1, 0, 1 / 3]);
  M.ribbonUVScaleOffset({ ...base, distribution: M.RibbonUVDistribution.ScaledUsingRibbonSegmentLength }, sorted, tan, null, 0, 3, 400, o);
  nearV(o, [1, 0, 1 / 400]);
  M.ribbonUVScaleOffset({ ...base, distribution: M.RibbonUVDistribution.TiledOverRibbonLength, tilingLength: 1500 }, sorted, tan, null, 0, 3, 400, o);
  nearV(o, [400 / 1500, 0, 1 / 400]);
  M.ribbonUVScaleOffset({ ...base, distribution: M.RibbonUVDistribution.TiledFromStartOverRibbonLength, scale: [2, 1], offset: [0.25, 0] }, sorted, tan, null, 0, 3, 400, o);
  nearV(o, [2 * 4, 0.25, 1 / 400]);
  // SmoothTransition leading edge: first age 0.05, step 0.1 → offset 0.5 of the first segment
  const age = [0.05, 0.15, 0.25, 0.35];
  M.ribbonUVScaleOffset({ ...base, leading: M.RibbonUVEdge.SmoothTransition, distribution: M.RibbonUVDistribution.ScaledUniformly }, sorted, tan, age, 0, 3, 400, o);
  near(o[0], 3 / 2.5); near(o[1], -(0.5 / 3) * (3 / 2.5));
  M.ribbonUVScaleOffset({ ...base, leading: M.RibbonUVEdge.SmoothTransition, distribution: M.RibbonUVDistribution.ScaledUsingRibbonSegmentLength }, sorted, tan, age, 0, 3, 400, o);
  near(o[0], 400 / 350); near(o[1], -(50 / 400) * (400 / 350));
});

test("ribbon V range override (verbatim VF formula) and shapes", () => {
  near(M.ribbonVWithRange(0, 0.2, 0.8), 1); near(M.ribbonVWithRange(1, 0.2, 0.8), 1.6);
  const plane = M.ribbonShape(M.RibbonShape.Plane, 2);
  assert.deepEqual(plane.positions, [-0.5, 0, 0, 0, 0.5, 0]); assert.deepEqual(plane.v, [0, 0.5, 1]);
  const tube = M.ribbonShape(M.RibbonShape.Tube, 1, 2, 4);
  assert.equal(tube.positions.length / 2, 5); assert.equal(tube.segments.length, 4);
  near(Math.hypot(tube.positions[2], tube.positions[3]), 0.5);
  const multi = M.ribbonShape(M.RibbonShape.MultiPlane, 1, 2);
  assert.equal(multi.positions.length / 2, 4); assert.equal(multi.flipNormalToView, true);
  nearV(multi.positions.slice(4, 6), [0, -0.5]); // second plane rotated 90°
});

test("ribbon tessellation factor (Automatic / Custom / Disabled)", () => {
  const state = M.createRibbonTessellationState();
  const straight = { totalSegmentLength: 300, averageSegmentLength: 300 * 100, averageSegmentAngle: 0, averageTwistAngle: 0, averageWidth: 0 };
  M.updateRibbonTessellationState(state, straight, false);
  assert.equal(M.ribbonTessellationFactor({ mode: M.RibbonTessellation.Automatic }, state, 1e6), 1);
  const s2 = M.createRibbonTessellationState();
  const curved = { totalSegmentLength: 300, averageSegmentLength: 300 * 100, averageSegmentAngle: 300 * 0.6, averageTwistAngle: 0, averageWidth: 0 };
  M.updateRibbonTessellationState(s2, curved, false);
  const t = M.ribbonTessellationFactor({ mode: M.RibbonTessellation.Automatic }, s2, 1e4);
  assert.ok(t > 1 && t <= 16, `curved tess ${t}`);
  const far = M.ribbonTessellationFactor({ mode: M.RibbonTessellation.Automatic }, s2, 1e12);
  assert.ok(far <= t, "screen-space error lowers tessellation with distance");
  assert.equal(M.ribbonTessellationFactor({ mode: M.RibbonTessellation.Disabled }, s2, 1e4), 1);
  assert.equal(M.ribbonTessellationFactor({ mode: M.RibbonTessellation.Custom, factor: 5, useConstantFactor: true }, s2, 1e4), 5);
  assert.ok(M.ribbonTessellationFactor({ mode: M.RibbonTessellation.Custom, factor: 2, minAngle: M.ribbonMinAngle(15), screenSpace: true }, s2, 1e4) <= 2);
});

test("ribbon cubic interpolation and basis", () => {
  const o = new Float64Array(3);
  M.cubicInterp(o, 0, 0, 0, 0, 1, 0, 0, 100, 0, 0, 1, 0, 0, 0.5, 100);
  nearV(o, [50, 0, 0]);
  const b = new Float64Array(9);
  M.ribbonBasis(b, 1, 0, 0, 0, 0, 1, M.RibbonFacing.Screen, 0);
  nearV(b.subarray(0, 3), [0, 1, 0]); // Right = cross(Facing (0,0,1), Dir (1,0,0))
  nearV(b.subarray(3, 6), [0, 0, 1]); // GeoUp = cross(Dir, Right)
  M.ribbonBasis(b, 1, 0, 0, 0, 1, 0, M.RibbonFacing.CustomSideVector, 0);
  nearV(b.subarray(0, 3), [0, -1, 0]); // CustomSide: Right = -Facing
  M.ribbonBasis(b, 1, 0, 0, 0, 0, 1, M.RibbonFacing.Screen, Math.PI / 2);
  nearV(b.subarray(0, 3), [0, 0, 1]); // twist 90° turns Right into Facing
});

// ---------------------------------------------------------------------------------------------
// Lights

test("light falloff and entries", () => {
  near(M.radialAttenuation(0, 100, 2), 1); near(M.radialAttenuation(50, 100, 1), 0.75); near(M.radialAttenuation(100, 100, 3), 0);
  near(M.radialAttenuation(50, 100, 2), 0.5625);
  near(M.inverseSquaredAttenuation(0, 100), 1); near(M.inverseSquaredAttenuation(10, 1000), (1 / 101) * (1 - 1e-8) ** 2, 1e-12);
  near(M.inverseSquaredAttenuation(500, 1000), (1 / 250001) * (1 - 0.0625) ** 2, 1e-12);
  near(M.inverseSquaredAttenuation(1000, 1000), 0);
  const e = {};
  M.niagaraLightEntry(e, 2, 1, 0.5, 0.5, 300, 4, { alphaScalesBrightness: true, colorAdd: [0.1, 0, 0], radiusScale: 2, inverseSquared: false });
  nearV([e.r, e.g, e.b, e.radius, e.exponent], [1.1, 0.5, 0.25, 600, 4]);
  M.niagaraLightEntry(e, 1, 1, 1, 1, 100, 4, { alphaScalesBrightness: false, colorAdd: [0, 0, 0], radiusScale: 1, inverseSquared: true });
  near(e.exponent, 0);
  const c = M.colorTemperature(6500); const mx = Math.max(...c);
  assert.ok(c.every((x) => x / mx > 0.9), `6500K is near white ${c}`);
  const warm = M.colorTemperature(2000); assert.ok(warm[0] > warm[1] && warm[1] > warm[2], "2000K is orange");
  assert.ok(M.lightImportance(1, 1, 1, 200) > M.lightImportance(2, 2, 2, 100));
});

// ---------------------------------------------------------------------------------------------
// Decals

test("decal box projection (DeferredDecal UVs)", () => {
  const o = [0, 0, 0, 0];
  const q = [0, 0, 0, 1];
  M.decalProject(o, 0, 0, 0, 0, 0, 0, q, 25, 50, 100);
  assert.deepEqual(o.slice(0, 3), [1, 0.5, 0.5]);
  M.decalProject(o, 0, 0, 100, 0, 0, 0, q, 25, 50, 100); nearV(o.slice(0, 3), [1, 1, 0.5]); // +Z edge → u = 1
  M.decalProject(o, 0, 50, 0, 0, 0, 0, q, 25, 50, 100); nearV(o.slice(0, 3), [1, 0.5, 0]); // +Y edge → v = 0
  M.decalProject(o, 30, 0, 0, 0, 0, 0, q, 25, 50, 100); near(o[0], 0); // beyond the projection depth
  // default orientation (pitch -90): the decal X axis points down -Z; a point below the centre is inside
  const d = M.DECAL_DEFAULTS.orientation;
  M.decalProject(o, 0, 0, -20, 0, 0, 0, d, 25, 25, 25); near(o[0], 1); near(o[3], 0.8);
});

test("UE ↔ three quaternion conversion matches the axis-swap conjugation", () => {
  const q = M.rotatorToQuat(10, 70, -30);
  const rows = M.quatToRows(new Float64Array(9), ...q);
  const t = M.ueQuatToThree([0, 0, 0, 0], ...q);
  const m = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion(...t));
  // UE vector v = (1,2,3) rotated: v.x*row0 + v.y*row1 + v.z*row2; then swap y/z
  const v = [1, 2, 3];
  const ue = [0, 1, 2].map((k) => v[0] * rows[k] + v[1] * rows[3 + k] + v[2] * rows[6 + k]);
  const three = new THREE.Vector3(v[0], v[2], v[1]).applyMatrix4(m);
  nearV([three.x, three.y, three.z], [ue[0], ue[2], ue[1]], 1e-6);
});

// ---------------------------------------------------------------------------------------------
// Bindings / frames

test("bindings: particle floats, halves, ints, parameters, defaults and padding", () => {
  const layout = layoutMap([
    { name: "Position", floatStart: 0, numFloat: 3, numInt: 0, numHalf: 0 },
    { name: "SpriteSize", floatStart: 3, numFloat: 2, numInt: 0, numHalf: 0 },
    { name: "Color", floatStart: 0, numFloat: 0, numInt: 0, numHalf: 3, halfStart: 0 },
    { name: "RibbonID", floatStart: 0, numFloat: 0, numInt: 2, intStart: 0, numHalf: 0 },
  ]);
  const data = {
    count: 2,
    floatComponents: [Float32Array.of(1, 2), Float32Array.of(3, 4), Float32Array.of(5, 6), Float32Array.of(10, 20), Float32Array.of(30, 40)],
    halfComponents: [Float32Array.of(0.5, 0.25), Float32Array.of(0.1, 0.2), Float32Array.of(0.3, 0.4)],
    intComponents: [Int32Array.of(7, 8), Int32Array.of(1, 1)],
  };
  const emitter = { getParameter: (n) => ({ "User.Size": [11, 12], "System.Scalar": 3 })[n] };
  const pos = bindAccessor(emitter, layout, "Particles.Position", 3, [0, 0, 0]).fetch(data, 2);
  assert.equal(pos.c[2][1], 6);
  const col = bindAccessor(emitter, layout, "Particles.Color", 4, [1, 1, 1, 1]).fetch(data, 2);
  near(col.c[0][1], 0.25); near(col.c[3][0], 1); // padded alpha from the defaults
  const id = bindAccessor(emitter, layout, "Particles.RibbonID", 2, [0, 0]).fetch(data, 2);
  assert.equal(id.c[0][1], 8);
  const p = bindAccessor(emitter, layout, "User.Size", 2, [50, 50]).fetch(data, 2);
  assert.equal(p.perParticle, false); assert.equal(p.c[1][1], 12);
  const missing = bindAccessor(emitter, layout, "Particles.SpriteRotation", 1, [0]).fetch(data, 2);
  assert.equal(missing.c[0][0], 0);
  const sc = bindAccessor(emitter, layout, "System.Scalar", 2, [9, 9]).fetch(data, 2);
  assert.deepEqual([sc.c[0][0], sc.c[1][0]], [3, 9]);
});

test("local-space frame: ownerToWorld (UE local cm → three m) becomes UE world cm", () => {
  // owner at three (1, 2, 3) m, yaw 90° in UE terms, no scale
  const ue2three = new THREE.Matrix4().set(0.01, 0, 0, 0, 0, 0, 0.01, 0, 0, 0.01, 0, 0, 0, 0, 0, 1);
  const yaw = new THREE.Matrix4().makeRotationZ(Math.PI / 2); // UE yaw about Z (UE space)
  const owner = new THREE.Matrix4().makeTranslation(1, 2, 3).multiply(ue2three).multiply(yaw);
  const f = new SimFrame().setFromOwner(owner);
  const o = new Float64Array(3);
  f.point(o, 0, 0, 0, 0); nearV(o, [100, 300, 200], 1e-9);
  f.point(o, 0, 100, 0, 0); nearV(o, [100, 400, 200], 1e-9);
  f.vector(o, 0, 1, 0, 0); nearV(o, [0, 1, 0], 1e-9);
  const q = f.quat([0, 0, 0, 0]);
  nearV(M.quatToRows(new Float64Array(9), ...q).subarray(0, 3), [0, 1, 0], 1e-9);
});

test("UE camera from a three.js camera", () => {
  const c = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  c.position.set(1, 2, 3); c.lookAt(1, 2, -10); c.updateMatrixWorld();
  const u = new UECamera().update(c);
  nearV(u.origin, [100, 300, 200]); nearV(u.forward, [0, -1, 0]); nearV(u.up, [0, 0, 1]); nearV(u.right, [1, 0, 0]);
});

test("renderer material slots and MaterialParameters bindings", () => {
  const r = {
    materials: [{ slot: "OverrideMaterials[1]", ref: { path: "/Game/B" } }, { slot: "OverrideMaterials[0]", ref: { path: "/Game/A" } }],
    props: { MaterialParameters: { AttributeBindings: [{ MaterialParameterName: "MeshFadeIntensity", NiagaraVariable: { Name: "Emitter.X" }, ResolvedNiagaraVariable: { Name: "Em.X", TypeDef: "NiagaraFloat" } }] } },
  };
  assert.deepEqual(rendererMaterialKeys(r), ["/Game/A", "/Game/B"]);
  assert.deepEqual(materialParameterBindings(r), [{ param: "MeshFadeIntensity", variable: "Em.X", type: "NiagaraFloat" }]);
});

console.log(`niagara render math: ${passed} tests passed`);
