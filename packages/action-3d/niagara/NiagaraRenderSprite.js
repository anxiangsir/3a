/**
 * NiagaraRenderSprite.js — UNiagaraSpriteRendererProperties → one instanced quad draw per renderer.
 *
 * Per frame on the CPU (UE does the same maths in NiagaraSpriteVertexFactory.ush): simulation → UE world
 * position, camera offset, alignment/facing basis (`spriteTangents`), sort / cull / budget; the vertex shader
 * only expands the corner: P + Right*|Size.x|*(u - Pivot.x) + Up*|Size.y|*(v - Pivot.y) and selects the
 * sub-UV frames. Buffers are reused; no allocation per frame after warm-up.
 */
import * as THREE from "three";
import {
  RendererBase, DynamicAttributes, Scratch, cullSortBudget, vec, hasParticleAttr, bindingVar, rendererMaterialKeys,
} from "./NiagaraRenderCommon.js";
import {
  SpriteAlignment, SpriteFacing, SortMode, enumValue, spriteTangents, spriteCameraFacingBlend, rendererNeedsSort,
} from "./NiagaraRenderMath.js";
import { NiagaraMaterials } from "./NiagaraMaterial.js";

const SPEC = [["iCenter", 4], ["iRight", 4], ["iUp", 4], ["iColor", 4], ["iDyn0", 4], ["iDyn1", 4], ["iDyn2", 4], ["iDyn3", 4], ["iUV", 4]];

function quadGeometry() {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute("corner", new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(12), 3));
  g.setIndex([0, 2, 1, 0, 3, 2]);
  return g;
}

const DEG = Math.PI / 180;

export class NiagaraSpriteRenderer extends RendererBase {
  constructor(emitter, desc, ctx) {
    super(emitter, desc, ctx);
    const s = desc.settings ?? {};
    this.alignment = enumValue(SpriteAlignment, s.Alignment, 0);
    this.facing = enumValue(SpriteFacing, s.FacingMode, 0);
    this.sortMode = enumValue(SortMode, s.SortMode, 0);
    this.subImageSize = vec(s.SubImageSize, [1, 1]);
    this.subImageBlend = !!s.bSubImageBlend;
    this.pivot = vec(s.PivotInUVSpace, [0.5, 0.5]);
    this.sortOnlyWhenTranslucent = s.bSortOnlyWhenTranslucent !== false;
    this.cullDistance = s.bEnableCameraDistanceCulling ? [s.MinCameraDistance ?? 0, s.MaxCameraDistance ?? 1000] : null;
    this.blend = spriteCameraFacingBlend(s.MinFacingCameraBlendDistance ?? 0, s.MaxFacingCameraBlendDistance ?? 0);
    // SetupVertexFactory: CustomFacingVector / CustomAlignment without data fall back (FaceCamera / Unaligned)
    const facingVar = bindingVar(desc, "SpriteFacingBinding"), alignVar = bindingVar(desc, "SpriteAlignmentBinding");
    if (this.facing === SpriteFacing.CustomFacingVector && !hasParticleAttr(this.layout, facingVar) && !(facingVar && !facingVar.startsWith("Particles."))) this.facing = SpriteFacing.FaceCamera;
    if (this.alignment === SpriteAlignment.CustomAlignment && !hasParticleAttr(this.layout, alignVar) && !(alignVar && !alignVar.startsWith("Particles."))) this.alignment = SpriteAlignment.Unaligned;

    // Bindings with the UE vertex-factory defaults (NiagaraRendererSprites.cpp CreateViewUniformBuffer)
    this.aPos = this.bind("PositionBinding", 3, [0, 0, 0]);
    this.aColor = this.bind("ColorBinding", 4, [1, 1, 1, 1]);
    this.aVel = this.bind("VelocityBinding", 3, [0, 0, 0]);
    this.aRot = this.bind("SpriteRotationBinding", 1, [0]);
    this.aSize = this.bind("SpriteSizeBinding", 2, [50, 50]);
    this.aFacing = this.bind("SpriteFacingBinding", 3, [1, 0, 0]);
    this.aAlign = this.bind("SpriteAlignmentBinding", 3, [1, 0, 0]);
    this.aSub = this.bind("SubImageIndexBinding", 1, [0]);
    this.aDyn = [this.bind("DynamicMaterialBinding", 4, [1, 1, 1, 1]), this.bind("DynamicMaterial1Binding", 4, [1, 1, 1, 1]), this.bind("DynamicMaterial2Binding", 4, [1, 1, 1, 1]), this.bind("DynamicMaterial3Binding", 4, [1, 1, 1, 1])];
    this.aCamOff = this.bind("CameraOffsetBinding", 1, [0]);
    this.aUVScale = this.bind("UVScaleBinding", 2, [1, 1]);
    this.aPivot = this.bind("PivotOffsetBinding", 2, this.pivot);
    this.aRandom = this.bind("MaterialRandomBinding", 1, [0]);
    this.aAge = this.bind("NormalizedAgeBinding", 1, [0]);
    this.aCustom = this.bind("CustomSortingBinding", 1, [0]);
    this.aVisTag = this.bind("RendererVisibilityTagBinding", 1, [0]);
    this.visibility = desc.props?.RendererVisibility ?? 0;
    this.accessors = [this.aPos, this.aColor, this.aVel, this.aRot, this.aSize, this.aFacing, this.aAlign, this.aSub, this.aCamOff, this.aUVScale, this.aPivot, this.aRandom, this.aAge, this.aCustom, this.aVisTag, ...this.aDyn];
    this.dynC = this.aDyn.map((a) => a.c);

    this.scratch = new Scratch();
    this.buffers = new DynamicAttributes(SPEC, true, quadGeometry, 64);
    this.mesh = this.addObject(new THREE.Mesh(this.buffers.geometry, new THREE.MeshBasicMaterial({ visible: false })), false);
    this.mesh.visible = false;
    this.material = null;
    this.translucent = false;
    this._tan = new Float64Array(6);
    this._w = new Float64Array(3);
    const key = rendererMaterialKeys(desc)[0] ?? null;
    this.ready = this.makeMaterial(key, {
      kind: "sprite", subUV: this.subImageSize[0] * this.subImageSize[1] > 1,
      subImageSize: this.subImageSize, subImageBlend: this.subImageBlend,
    }).then((res) => {
      if (!res) return;
      this.material = res.material;
      this.translucent = res.desc.translucent;
      this.mesh.material = res.material;
      this.mesh.renderOrder = (ctx.renderOrderBase ?? 0) + (this.translucent ? this.sortOrderHint : 0);
    });
  }

  update() {
    if (!this.material || !this.enabledThisFrame()) { this.hide(); return; }
    const em = this.emitter, data = em.data, n = data.count;
    const cam = this.ctx.camera;
    const frame = this.frame.update(em);
    for (const a of this.accessors) a.fetch(data, n);

    // world positions + visibility tag
    const pos = this.scratch.f64("pos", n * 3);
    const P = this.aPos.c, vt = this.aVisTag;
    const vis = vt.perParticle ? this.scratch.f32("vis", n) : null;
    for (let i = 0; i < n; i++) {
      frame.point(pos, 3 * i, P[0][i], P[1][i], P[2][i]);
      if (vis) vis[i] = vt.c[0][i] === this.visibility ? 1 : 0;
    }
    const budget = Math.min(this.ctx.budgets.spritesPerRenderer, this.ctx.budgetLeft("sprites"));
    const m = cullSortBudget(n, pos, vis, {
      camera: cam, cullDistance: this.cullDistance, sortMode: this.sortMode,
      sort: rendererNeedsSort(this.sortMode, this.translucent, this.sortOnlyWhenTranslucent),
      custom: this.aCustom.c[0], budget,
    }, this.scratch, this.stats);
    this.ctx.consumeBudget("sprites", m);
    const order = this.scratch.arrays.order;

    if (this.buffers.ensure(m)) this.mesh.geometry = this.buffers.geometry;
    const A = this.buffers.arrays;
    const C = A.iCenter, R = A.iRight, U = A.iUp, CO = A.iColor, UV = A.iUV;
    const D = [A.iDyn0, A.iDyn1, A.iDyn2, A.iDyn3];
    const col = this.aColor.c, vel = this.aVel.c, rot = this.aRot.c[0], size = this.aSize.c, fac = this.aFacing.c, al = this.aAlign.c;
    const sub = this.aSub.c[0], camOff = this.aCamOff.c[0], uvs = this.aUVScale.c, piv = this.aPivot.c, rnd = this.aRandom.c[0], age = this.aAge.c[0];
    const dyn = this.dynC;
    const tan = this._tan, w = this._w;
    const local = frame.local;
    const needVel = this.alignment === SpriteAlignment.VelocityAligned;
    const needFacing = this.facing === SpriteFacing.CustomFacingVector;
    const needAlign = this.alignment === SpriteAlignment.CustomAlignment;
    const blendY = this.blend[0], blendZ = this.blend[1];
    for (let k = 0; k < m; k++) {
      const i = order[k];
      let px = pos[3 * i], py = pos[3 * i + 1], pz = pos[3 * i + 2];
      // ParticleDirection = SafeNormalizeWithFallback(velocity, (0,0,1)); custom vectors SafeNormalize()d
      let dx = 0, dy = 0, dz = 1;
      if (needVel) {
        if (local) frame.vector(w, 0, vel[0][i], vel[1][i], vel[2][i]); else { w[0] = vel[0][i]; w[1] = vel[1][i]; w[2] = vel[2][i]; }
        const l = Math.hypot(w[0], w[1], w[2]);
        if (l > 1e-6) { dx = w[0] / l; dy = w[1] / l; dz = w[2] / l; }
      }
      let fx = 0, fy = 0, fz = 0, ax = 0, ay = 0, az = 0;
      if (needFacing) {
        if (local) frame.vector(w, 0, fac[0][i], fac[1][i], fac[2][i]); else { w[0] = fac[0][i]; w[1] = fac[1][i]; w[2] = fac[2][i]; }
        const l = Math.max(Math.hypot(w[0], w[1], w[2]), 1e-6); fx = w[0] / l; fy = w[1] / l; fz = w[2] / l;
      }
      if (needAlign) {
        if (local) frame.vector(w, 0, al[0][i], al[1][i], al[2][i]); else { w[0] = al[0][i]; w[1] = al[1][i]; w[2] = al[2][i]; }
        const l = Math.max(Math.hypot(w[0], w[1], w[2]), 1e-6); ax = w[0] / l; ay = w[1] / l; az = w[2] / l;
      }
      spriteTangents(tan, this.alignment, this.facing, cam, px, py, pz, rot[i] * DEG, fx, fy, fz, ax, ay, az, dx, dy, dz, blendY, blendZ);
      // CameraOffset = SafeNormalize(CameraOrigin - P) * offset
      const co = camOff[i];
      if (co !== 0) {
        const cx = cam.origin[0] - px, cy = cam.origin[1] - py, cz = cam.origin[2] - pz;
        const l = Math.max(Math.hypot(cx, cy, cz), 1e-6);
        px += cx / l * co; py += cy / l * co; pz += cz / l * co;
      }
      const sx = size[0][i], sy = size[1][i];
      const ax2 = Math.abs(sx), ay2 = Math.abs(sy);
      const o = 4 * k;
      C[o] = px; C[o + 1] = py; C[o + 2] = pz; C[o + 3] = age[i];
      R[o] = tan[0] * ax2; R[o + 1] = tan[1] * ax2; R[o + 2] = tan[2] * ax2; R[o + 3] = rnd[i];
      U[o] = tan[3] * ay2; U[o + 1] = tan[4] * ay2; U[o + 2] = tan[5] * ay2; U[o + 3] = sub[i];
      CO[o] = col[0][i]; CO[o + 1] = col[1][i]; CO[o + 2] = col[2][i]; CO[o + 3] = col[3][i];
      UV[o] = uvs[0][i] * (sx < 0 ? -1 : 1); UV[o + 1] = uvs[1][i] * (sy < 0 ? -1 : 1); UV[o + 2] = piv[0][i]; UV[o + 3] = piv[1][i];
      for (let d = 0; d < 4; d++) {
        const dd = D[d], src = dyn[d];
        dd[o] = src[0][i]; dd[o + 1] = src[1][i]; dd[o + 2] = src[2][i]; dd[o + 3] = src[3][i];
      }
    }
    this.buffers.commit(m);
    this.buffers.geometry.instanceCount = m;
    this.applyMaterialBindings(this.material, NiagaraMaterials.setParameter);
    this.mesh.visible = m > 0;
    this.stats.drawn = m;
  }

  dispose() { this.buffers.dispose(); super.dispose(); }
}
