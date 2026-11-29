/**
 * NiagaraRenderRibbon.js — UNiagaraRibbonRendererProperties → CPU-generated ribbon strips, one draw per
 * renderer (all ribbons of the emitter in one indexed geometry).
 *
 * Follows NiagaraRendererRibbons.cpp (CPU path) + NiagaraRibbonVertexFactory.ush:
 *   1. group particles by RibbonID (ascending ID), sort each group by RibbonLinkOrder (float, ascending) or
 *      NormalizedAge when the emitter has no RibbonLinkOrder (UE5.0 fallback);
 *   2. segments: drop points closer than 1 cm, tangent = (1 - CurveTension)·normalize(prev + next), end
 *      tangents reflected; distances along the ribbon;
 *   3. U scale/offset per ribbon from UV0/UV1 settings (distribution + leading/trailing edge modes),
 *      per-particle U override / V range override;
 *   4. tessellation factor (Automatic / Custom / Disabled, curvature + screen-space error, smoothed over
 *      frames);
 *   5. slices: Hermite position (CubicInterp), lerped direction / facing / twist / width / colour / dynamic
 *      parameters, cross-section Plane / MultiPlane / Tube; Screen, Custom and CustomSideVector facing.
 */
import * as THREE from "three";
import { RendererBase, Scratch, vec, rendererMaterialKeys, bindingVar, hasParticleAttr, infiniteBounds } from "./NiagaraRenderCommon.js";

let _alpha = 0; // interpolation weight of the slice being written (avoids per-slice closures)
function lerp(x, y) { return x + (y - x) * _alpha; }
import {
  RibbonFacing, RibbonShape, RibbonTessellation, RibbonUVDistribution, RibbonUVEdge, enumValue, orderRibbonParticles,
  niagaraIdKey, ribbonSegments, createRibbonSegmentBuffer, createRibbonStats, createRibbonTessellationState,
  updateRibbonTessellationState, ribbonTessellationFactor, ribbonMinAngle, ribbonUVScaleOffset, cubicInterp, ribbonShape,
  ribbonBasis, ribbonVWithRange,
} from "./NiagaraRenderMath.js";
import { NiagaraMaterials } from "./NiagaraMaterial.js";

const VSPEC = [["position", 3], ["rNormal", 3], ["rTanX", 3], ["rUV", 4], ["rColor", 4], ["rDyn0", 4], ["rDyn1", 4], ["rDyn2", 4], ["rDyn3", 4], ["rMisc", 4]];

function uvSettings(s) {
  const d = s ?? {};
  return {
    distribution: enumValue(RibbonUVDistribution, d.DistributionMode, RibbonUVDistribution.ScaledUsingRibbonSegmentLength),
    leading: enumValue(RibbonUVEdge, d.LeadingEdgeMode, RibbonUVEdge.Locked),
    trailing: enumValue(RibbonUVEdge, d.TrailingEdgeMode, RibbonUVEdge.Locked),
    tilingLength: d.TilingLength ?? 100,
    offset: vec(d.Offset, [0, 0]),
    scale: vec(d.Scale, [1, 1]),
    uOverride: !!d.bEnablePerParticleUOverride,
    vRange: !!d.bEnablePerParticleVRangeOverride,
  };
}

export class NiagaraRibbonRenderer extends RendererBase {
  constructor(emitter, desc, ctx) {
    super(emitter, desc, ctx);
    const s = desc.settings ?? {};
    this.facingMode = enumValue(RibbonFacing, s.FacingMode, 0);
    this.uv0 = uvSettings(s.UV0Settings);
    this.uv1 = uvSettings(s.UV1Settings);
    this.shapeMode = enumValue(RibbonShape, s.Shape, 0);
    this.shape = ribbonShape(this.shapeMode, s.WidthSegmentationCount ?? 1, s.MultiPlaneCount ?? 2, s.TubeSubdivisions ?? 3, !!s.bEnableAccurateGeometry);
    this.tessCfg = {
      mode: enumValue(RibbonTessellation, s.TessellationMode, 0),
      factor: s.TessellationFactor ?? 16,
      useConstantFactor: !!s.bUseConstantFactor,
      minAngle: ribbonMinAngle(s.TessellationAngle ?? 15),
      screenSpace: s.bScreenSpaceTessellation !== false,
    };
    this.curveTension = s.CurveTension ?? 0;
    this.tessState = createRibbonTessellationState();
    this.stats2 = createRibbonStats();
    this.segBuf = createRibbonSegmentBuffer();
    this.orderScratch = {};
    this.ribbons = [];

    this.aPos = this.bind("PositionBinding", 3, [0, 0, 0]);
    this.aColor = this.bind("ColorBinding", 4, [1, 1, 1, 1]);
    this.aAge = this.bind("NormalizedAgeBinding", 1, [0]);
    this.aTwist = this.bind("RibbonTwistBinding", 1, [0]);
    this.aWidth = this.bind("RibbonWidthBinding", 1, [1]);
    this.aFacing = this.bind("RibbonFacingBinding", 3, [0, 0, 1]);
    this.aRandom = this.bind("MaterialRandomBinding", 1, [0]);
    this.aDyn = [this.bind("DynamicMaterialBinding", 4, [1, 1, 1, 1]), this.bind("DynamicMaterial1Binding", 4, [1, 1, 1, 1]), this.bind("DynamicMaterial2Binding", 4, [1, 1, 1, 1]), this.bind("DynamicMaterial3Binding", 4, [1, 1, 1, 1])];
    this.aUVDist = this.bind("RibbonUVDistance", 1, [0]);
    this.aU0 = this.bind("U0OverrideBinding", 1, [0]);
    this.aV0 = this.bind("V0RangeOverrideBinding", 2, [0, 1]);
    this.aU1 = this.bind("U1OverrideBinding", 1, [0]);
    this.aV1 = this.bind("V1RangeOverrideBinding", 2, [0, 1]);
    const idVar = bindingVar(desc, "RibbonIdBinding");
    this.aId = hasParticleAttr(this.layout, idVar) ? this.bind("RibbonIdBinding", 2, [0, 0]) : null;
    this.idIsFull = !!(this.aId && (this.layout.get(idVar.slice(10))?.numInt ?? 0) >= 2);
    const linkVar = bindingVar(desc, "RibbonLinkOrderBinding");
    this.hasLink = hasParticleAttr(this.layout, linkVar);
    this.aLink = this.hasLink ? this.bind("RibbonLinkOrderBinding", 1, [0]) : null;
    this.hasTwist = hasParticleAttr(this.layout, bindingVar(desc, "RibbonTwistBinding"));
    this.hasUVDist = hasParticleAttr(this.layout, bindingVar(desc, "RibbonUVDistance"));
    this.hasFacing = this.facingMode !== RibbonFacing.Screen;
    this.accessors = [this.aPos, this.aColor, this.aAge, this.aTwist, this.aWidth, this.aFacing, this.aRandom, ...this.aDyn, this.aUVDist, this.aU0, this.aV0, this.aU1, this.aV1];
    if (this.aId) this.accessors.push(this.aId);
    if (this.aLink) this.accessors.push(this.aLink);

    this.scratch = new Scratch();
    this.capacity = 0;
    this.indexCapacity = 0;
    this.geometry = null;
    this._grow(256, 1024);
    this.mesh = this.addObject(new THREE.Mesh(this.geometry, new THREE.MeshBasicMaterial({ visible: false })), false);
    this.mesh.visible = false;
    this.material = null;
    this._b = new Float64Array(9);
    this._p = new Float64Array(3);
    this._w = new Float64Array(3);
    this._u0 = [0, 0, 0]; this._u1 = [0, 0, 0];
    const key = rendererMaterialKeys(desc)[0] ?? null;
    this.ready = this.makeMaterial(key, { kind: "ribbon" }).then((res) => {
      if (!res) return;
      this.material = res.material;
      this.mesh.material = res.material;
      this.mesh.renderOrder = (ctx.renderOrderBase ?? 0) + (res.desc.translucent ? this.sortOrderHint : 0);
    });
  }

  _grow(vertices, indices) {
    const vcap = Math.max(this.capacity, 2 ** Math.ceil(Math.log2(Math.max(64, vertices))));
    const icap = Math.max(this.indexCapacity, 2 ** Math.ceil(Math.log2(Math.max(64, indices))));
    if (vcap === this.capacity && icap === this.indexCapacity && this.geometry) return false;
    this.geometry?.dispose();
    const g = infiniteBounds(new THREE.BufferGeometry());
    this.arrays = Object.create(null);
    this.attrs = Object.create(null);
    for (const [name, size] of VSPEC) {
      const a = new THREE.BufferAttribute(new Float32Array(vcap * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(name, a);
      this.arrays[name] = a.array; this.attrs[name] = a;
    }
    const idx = new THREE.BufferAttribute(new Uint32Array(icap), 1);
    idx.setUsage(THREE.DynamicDrawUsage);
    g.setIndex(idx);
    this.index = idx;
    this.geometry = g;
    this.capacity = vcap;
    this.indexCapacity = icap;
    if (this.mesh) this.mesh.geometry = g;
    return true;
  }

  update() {
    if (!this.material || !this.enabledThisFrame()) { this.hide(); return; }
    const em = this.emitter, data = em.data, n = data.count;
    const cam = this.ctx.camera;
    const frame = this.frame.update(em);
    for (const a of this.accessors) a.fetch(data, n);
    if (n < 2) { this.hide(); return; }

    // 1. ordering
    let ids = null;
    if (this.aId) {
      ids = this.scratch.f64("ids", n);
      const c0 = this.aId.c[0], c1 = this.aId.c[1];
      for (let i = 0; i < n; i++) ids[i] = this.idIsFull ? niagaraIdKey(c0[i], c1[i]) : c0[i];
    }
    const orderKey = this.hasLink ? this.aLink.c[0] : this.aAge.c[0];
    const ord = orderRibbonParticles(n, ids, orderKey, this.orderScratch);

    // 2. segments + 3. UV scale/offset
    const P = this.aPos.c;
    const seg = this.segBuf; seg.count = 0;
    const st = this.stats2;
    st.totalSegmentLength = st.averageSegmentLength = st.averageSegmentAngle = st.averageTwistAngle = st.averageWidth = 0;
    const ribbons = this.ribbons; let nr = 0;
    const g = ord.groups;
    const age = this.aAge.c[0];
    for (let k = 0; k < g.length; k += 2) {
      const r = ribbonSegments(ord.indices, g[k], g[k + 1], P[0], P[1], P[2], this.curveTension, seg, st, this.hasTwist ? this.aTwist.c[0] : null, this.aWidth.c[0]);
      if (!r) continue;
      const rib = ribbons[nr] ?? (ribbons[nr] = { start: 0, end: 0, total: 0, u0: [0, 0, 0], u1: [0, 0, 0] });
      rib.start = r.start; rib.end = r.end; rib.total = r.totalDistance;
      if (this.uv0.uOverride) { rib.u0[0] = 1; rib.u0[1] = 0; rib.u0[2] = 1; }
      else ribbonUVScaleOffset(this.uv0, seg.sorted, seg.tangents, age, r.start, r.end, r.totalDistance, rib.u0);
      if (this.uv1.uOverride) { rib.u1[0] = 1; rib.u1[1] = 0; rib.u1[2] = 1; }
      else ribbonUVScaleOffset(this.uv1, seg.sorted, seg.tangents, age, r.start, r.end, r.totalDistance, rib.u1);
      nr++;
    }
    if (!nr) { this.hide(); return; }

    // 4. tessellation (view distance² to the world bounds of the points)
    updateRibbonTessellationState(this.tessState, st, this.hasTwist);
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const wp = this._p;
    for (let q = 0; q < seg.count; q++) {
      const i = seg.sorted[q];
      frame.point(wp, 0, P[0][i], P[1][i], P[2][i]);
      if (wp[0] < minX) minX = wp[0]; if (wp[0] > maxX) maxX = wp[0];
      if (wp[1] < minY) minY = wp[1]; if (wp[1] > maxY) maxY = wp[1];
      if (wp[2] < minZ) minZ = wp[2]; if (wp[2] > maxZ) maxZ = wp[2];
    }
    const o = cam.origin;
    const dx = Math.max(minX - o[0], 0, o[0] - maxX), dy = Math.max(minY - o[1], 0, o[1] - maxY), dz = Math.max(minZ - o[2], 0, o[2] - maxZ);
    let tess = ribbonTessellationFactor(this.tessCfg, this.tessState, dx * dx + dy * dy + dz * dz, 1);

    // budget: vertices = Σ (segments·tess + 1)·sliceVertices
    const sliceV = this.shape.positions.length / 2;
    const segCount = seg.count - nr;
    const budget = Math.min(this.ctx.budgets.ribbonVerticesPerRenderer, this.ctx.budgetLeft("ribbonVertices"));
    while (tess > 1 && (segCount * tess + nr) * sliceV > budget) tess--;
    let maxSlices = Math.floor(budget / sliceV);
    this.stats.dropped = Math.max(0, segCount * tess + nr - maxSlices);
    const totalSlices = Math.min(segCount * tess + nr, maxSlices);
    const quadsPerSlice = this.shape.segments.length;
    this._grow(totalSlices * sliceV, totalSlices * quadsPerSlice * 6);

    // 5. slices
    let v = 0, ix = 0, slices = 0;
    const A = this.arrays, I = this.index.array;
    for (let r = 0; r < nr && slices < totalSlices; r++) {
      const rib = ribbons[r];
      let first = true;
      for (let sIdx = rib.start; sIdx < rib.end && slices < totalSlices; sIdx++) {
        const last = sIdx === rib.end - 1;
        const steps = last ? tess + 1 : tess;
        for (let j = 0; j < steps && slices < totalSlices; j++) {
          const alpha = j / tess;
          this._slice(rib, sIdx, alpha, frame, cam, v);
          if (!first) {
            for (const [a, b] of this.shape.segments) {
              const p0 = v - sliceV + a, p1 = v - sliceV + b, q0 = v + a, q1 = v + b;
              I[ix++] = p0; I[ix++] = p1; I[ix++] = q1;
              I[ix++] = p0; I[ix++] = q1; I[ix++] = q0;
            }
          }
          first = false;
          v += sliceV;
          slices++;
        }
      }
    }
    this.ctx.consumeBudget("ribbonVertices", v);
    for (const [name, size] of VSPEC) {
      const at = this.attrs[name];
      at.clearUpdateRanges(); at.addUpdateRange(0, v * size); at.needsUpdate = true;
    }
    this.index.clearUpdateRanges(); this.index.addUpdateRange(0, ix); this.index.needsUpdate = true;
    this.geometry.setDrawRange(0, ix);
    this.applyMaterialBindings(this.material, NiagaraMaterials.setParameter);
    this.mesh.visible = ix > 0;
    this.stats.drawn = v;
  }

  /** Writes one cross-section at (segment sIdx, alpha) starting at vertex `v`. */
  _slice(rib, sIdx, alpha, frame, cam, v) {
    const seg = this.segBuf, T = seg.tangents;
    const r0 = sIdx, r1 = Math.min(sIdx + 1, rib.end);
    const i0 = seg.sorted[r0], i1 = seg.sorted[r1];
    const P = this.aPos.c, b = this._b, w = this._w, p = this._p;
    // position (sim) by Hermite, then world
    cubicInterp(p, 0, P[0][i0], P[1][i0], P[2][i0], T[4 * r0], T[4 * r0 + 1], T[4 * r0 + 2],
      P[0][i1], P[1][i1], P[2][i1], T[4 * r1], T[4 * r1 + 1], T[4 * r1 + 2], alpha, T[4 * r1 + 3] - T[4 * r0 + 3]);
    frame.point(p, 0, p[0], p[1], p[2]);
    _alpha = alpha;
    frame.vector(w, 0, lerp(T[4 * r0], T[4 * r1]), lerp(T[4 * r0 + 1], T[4 * r1 + 1]), lerp(T[4 * r0 + 2], T[4 * r1 + 2]));
    let dl = Math.hypot(w[0], w[1], w[2]);
    const dirx = dl > 1e-6 ? w[0] / dl : 0, diry = dl > 1e-6 ? w[1] / dl : 0, dirz = dl > 1e-6 ? w[2] / dl : 0;
    const distOnSeg = lerp(T[4 * r0 + 3], T[4 * r1 + 3]);
    let fx, fy, fz;
    if (this.hasFacing) {
      const F = this.aFacing.c;
      frame.vector(w, 0, lerp(F[0][i0], F[0][i1]), lerp(F[1][i0], F[1][i1]), lerp(F[2][i0], F[2][i1]));
      fx = w[0]; fy = w[1]; fz = w[2];
    } else { fx = cam.origin[0] - p[0]; fy = cam.origin[1] - p[1]; fz = cam.origin[2] - p[2]; }
    const fl = Math.hypot(fx, fy, fz);
    if (fl > 1e-6) { fx /= fl; fy /= fl; fz /= fl; } else { fx = fy = fz = 0; }
    const twist = this.hasTwist ? lerp(this.aTwist.c[0][i0], this.aTwist.c[0][i1]) : 0;
    ribbonBasis(b, dirx, diry, dirz, fx, fy, fz, this.facingMode, twist);
    const width = lerp(this.aWidth.c[0][i0], this.aWidth.c[0][i1]);

    // texture coordinates
    const u0 = this._u(this.uv0, rib, rib.u0, this.aU0.c[0], r0, i0, i1, distOnSeg) * rib.u0[0] + rib.u0[1];
    const u1 = this._u(this.uv1, rib, rib.u1, this.aU1.c[0], r0, i0, i1, distOnSeg) * rib.u1[0] + rib.u1[1];
    const v0x = this.uv0.vRange ? lerp(this.aV0.c[0][i0], this.aV0.c[0][i1]) : 0, v0y = this.uv0.vRange ? lerp(this.aV0.c[1][i0], this.aV0.c[1][i1]) : 0;
    const v1x = this.uv1.vRange ? lerp(this.aV1.c[0][i0], this.aV1.c[0][i1]) : 0, v1y = this.uv1.vRange ? lerp(this.aV1.c[1][i0], this.aV1.c[1][i1]) : 0;

    const A = this.arrays, sh = this.shape, nV = sh.positions.length / 2;
    const C = this.aColor.c, D = this.aDyn;
    const tubeOrMulti = this.shapeMode !== RibbonShape.Plane;
    const vx = cam.origin[0] - p[0], vy = cam.origin[1] - p[1], vz = cam.origin[2] - p[2];
    for (let k = 0; k < nV; k++) {
      const q = v + k;
      const sx = sh.positions[2 * k], sy = sh.positions[2 * k + 1];
      A.position[3 * q] = p[0] + (b[0] * sx + b[3] * sy) * width;
      A.position[3 * q + 1] = p[1] + (b[1] * sx + b[4] * sy) * width;
      A.position[3 * q + 2] = p[2] + (b[2] * sx + b[5] * sy) * width;
      // TangentZ = (Shape ≥ 1 ? GeoUp : Facing)·ny + Right·nx
      const nx = sh.normals[2 * k], ny = sh.normals[2 * k + 1];
      let zx = (tubeOrMulti ? b[3] : b[6]) * ny + b[0] * nx;
      let zy = (tubeOrMulti ? b[4] : b[7]) * ny + b[1] * nx;
      let zz = (tubeOrMulti ? b[5] : b[8]) * ny + b[2] * nx;
      const zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
      if (sh.flipNormalToView && zx * vx + zy * vy + zz * vz < 0) { zx = -zx; zy = -zy; zz = -zz; }
      A.rNormal[3 * q] = zx; A.rNormal[3 * q + 1] = zy; A.rNormal[3 * q + 2] = zz;
      A.rTanX[3 * q] = dirx; A.rTanX[3 * q + 1] = diry; A.rTanX[3 * q + 2] = dirz;
      const tv = sh.v[k];
      const vv0 = this.uv0.vRange ? ribbonVWithRange(tv, v0x, v0y) : tv;
      const vv1 = this.uv1.vRange ? ribbonVWithRange(tv, v1x, v1y) : tv;
      A.rUV[4 * q] = u0; A.rUV[4 * q + 1] = vv0 * this.uv0.scale[1] + this.uv0.offset[1];
      A.rUV[4 * q + 2] = u1; A.rUV[4 * q + 3] = vv1 * this.uv1.scale[1] + this.uv1.offset[1];
      for (let c = 0; c < 4; c++) A.rColor[4 * q + c] = lerp(C[c][i0], C[c][i1]);
      for (let d = 0; d < 4; d++) {
        const dd = A[VSPEC[5 + d][0]], src = D[d].c;
        for (let c = 0; c < 4; c++) dd[4 * q + c] = lerp(src[c][i0], src[c][i1]);
      }
      A.rMisc[4 * q] = lerp(this.aAge.c[0][i0], this.aAge.c[0][i1]);
      A.rMisc[4 * q + 1] = lerp(this.aRandom.c[0][i0], this.aRandom.c[0][i1]);
      A.rMisc[4 * q + 2] = width;
      A.rMisc[4 * q + 3] = 0;
    }
  }

  dispose() { this.geometry?.dispose(); super.dispose(); }
}


/** U before scale/offset for one UV channel (ribbon VF U*ForSegment). */
NiagaraRibbonRenderer.prototype._u = function (uv, rib, ribU, over, r0, i0, i1, distOnSeg) {
  if (uv.uOverride) return lerp(over[i0], over[i1]);
  switch (uv.distribution) {
    case RibbonUVDistribution.ScaledUniformly: return ((r0 - rib.start) + _alpha) * ribU[2];
    case RibbonUVDistribution.TiledFromStartOverRibbonLength: return this.hasUVDist ? lerp(this.aUVDist.c[0][i0], this.aUVDist.c[0][i1]) * ribU[2] : 0;
    default: return distOnSeg * ribU[2];
  }
};
