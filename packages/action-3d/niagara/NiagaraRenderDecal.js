/**
 * NiagaraRenderDecal.js — UNiagaraDecalRendererProperties → box-projected decals (one instanced draw per
 * renderer) and NiagaraSceneCapture, a minimal helper that renders the opaque scene into a colour + depth
 * target for decals, soft particles and distortion.
 *
 * Decal per particle (FNiagaraRendererDecals::GenerateDynamicData): visible & visibility tag →
 * FTransform(SimToWorld(Orientation), SimToWorld(Position), Size × 0.5) on the unit box [-1, 1]³, fade =
 * DecalFade (lifetime opacity), colour = DecalColor, sort by DecalSortOrder. The fragment reconstructs the
 * scene position from the depth texture, transforms it into the box and maps
 * UV = OSPosition.zy × (0.5, -0.5) + 0.5 (DeferredDecal.usf); points outside the box are discarded.
 * Decals need `NiagaraRenderers.setSceneDepth(depthTexture, camera)`; without depth they draw nothing.
 */
import * as THREE from "three";
import { RendererBase, DynamicAttributes, Scratch, rendererMaterialKeys } from "./NiagaraRenderCommon.js";
import { DECAL_DEFAULTS, sortKeyUint, radixSortU32, quatMul } from "./NiagaraRenderMath.js";
import { NiagaraMaterials } from "./NiagaraMaterial.js";

const SPEC = [["iPos", 4], ["iQuat", 4], ["iHalf", 4], ["iColor", 4]];

function boxGeometry() {
  const b = new THREE.BoxGeometry(2, 2, 2);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute("position", b.getAttribute("position"));
  g.setIndex(b.getIndex());
  return g;
}

export class NiagaraDecalRenderer extends RendererBase {
  constructor(emitter, desc, ctx) {
    super(emitter, desc, ctx);
    this.aPos = this.bind("PositionBinding", 3, [0, 0, 0]);
    this.aRot = this.bind("DecalOrientationBinding", 4, DECAL_DEFAULTS.orientation);
    this.aSize = this.bind("DecalSizeBinding", 3, DECAL_DEFAULTS.size);
    this.aColor = this.bind("DecalColorBinding", 4, [1, 1, 1, 1]);
    this.aFade = this.bind("DecalFadeBinding", 1, [DECAL_DEFAULTS.fade]);
    this.aSort = this.bind("DecalSortOrderBinding", 1, [DECAL_DEFAULTS.sortOrder]);
    this.aVisible = this.bind("DecalVisibleBinding", 1, [1]);
    this.aVisTag = this.bind("RendererVisibilityTagBinding", 1, [0]);
    this.visibility = desc.props?.RendererVisibility ?? 0;
    this.accessors = [this.aPos, this.aRot, this.aSize, this.aColor, this.aFade, this.aSort, this.aVisible, this.aVisTag];
    this.scratch = new Scratch();
    this.buffers = new DynamicAttributes(SPEC, true, boxGeometry, 16);
    this.mesh = this.addObject(new THREE.Mesh(this.buffers.geometry, new THREE.MeshBasicMaterial({ visible: false })), true);
    this.mesh.visible = false;
    this.material = null;
    this._w = new Float64Array(3);
    this._q = new Float64Array(4);
    this._fq = new Float64Array(4);
    const key = rendererMaterialKeys(desc)[0] ?? null;
    this.ready = this.makeMaterial(key, { kind: "decal" }).then((res) => {
      if (!res) return;
      this.material = res.material;
      // decals blend over the receiving surface: translucent output whatever the decal blend mode
      if (!res.desc.translucent) {
        this.material.transparent = true;
        this.material.blending = THREE.NormalBlending;
      }
      this.material.depthWrite = false;
      this.mesh.material = this.material;
    });
  }

  update() {
    if (!this.material || !this.enabledThisFrame() || !this.ctx.hasSceneDepth()) { this.hide(); return; }
    const em = this.emitter, data = em.data, n = data.count;
    const frame = this.frame.update(em);
    for (const a of this.accessors) a.fetch(data, n);
    const order = this.scratch.i32("order", n);
    const keys = this.scratch.u32("keys", n);
    const V = this.aVisible.c[0], T = this.aVisTag.c[0], S = this.aSort.c[0];
    let m = 0;
    for (let i = 0; i < n; i++) {
      if (!V[i] || (this.aVisTag.perParticle && T[i] !== this.visibility)) continue;
      keys[m] = sortKeyUint(S[i], false, true);
      order[m++] = i;
    }
    radixSortU32(keys, order, m, this.scratch.u32("tk", m), this.scratch.i32("ti", m));
    const budget = Math.min(this.ctx.budgets.decalsPerRenderer, this.ctx.budgetLeft("decals"));
    this.stats.dropped = Math.max(0, m - budget);
    if (m > budget) m = budget;
    this.ctx.consumeBudget("decals", m);
    if (this.buffers.ensure(m)) this.mesh.geometry = this.buffers.geometry;
    const A = this.buffers.arrays, P = this.aPos.c, Q = this.aRot.c, Z = this.aSize.c, C = this.aColor.c, F = this.aFade.c[0];
    const w = this._w, q = this._q;
    if (frame.local) frame.quat(this._fq);
    for (let k = 0; k < m; k++) {
      const i = order[k], o = 4 * k;
      frame.point(w, 0, P[0][i], P[1][i], P[2][i]);
      let qx = Q[0][i], qy = Q[1][i], qz = Q[2][i], qw = Q[3][i];
      const l = Math.hypot(qx, qy, qz, qw) || 1; qx /= l; qy /= l; qz /= l; qw /= l;
      if (frame.local) { const f = this._fq; quatMul(q, f[0], f[1], f[2], f[3], qx, qy, qz, qw); qx = q[0]; qy = q[1]; qz = q[2]; qw = q[3]; }
      A.iPos[o] = w[0]; A.iPos[o + 1] = w[1]; A.iPos[o + 2] = w[2]; A.iPos[o + 3] = F[i];
      A.iQuat[o] = qx; A.iQuat[o + 1] = qy; A.iQuat[o + 2] = qz; A.iQuat[o + 3] = qw;
      A.iHalf[o] = Math.abs(Z[0][i]) * 0.5; A.iHalf[o + 1] = Math.abs(Z[1][i]) * 0.5; A.iHalf[o + 2] = Math.abs(Z[2][i]) * 0.5; A.iHalf[o + 3] = S[i];
      A.iColor[o] = C[0][i]; A.iColor[o + 1] = C[1][i]; A.iColor[o + 2] = C[2][i]; A.iColor[o + 3] = C[3][i];
    }
    this.buffers.commit(m);
    this.buffers.geometry.instanceCount = m;
    this.applyMaterialBindings(this.material, NiagaraMaterials.setParameter);
    this.mesh.visible = m > 0;
    this.stats.drawn = m;
  }

  dispose() { this.buffers.dispose(); super.dispose(); }
}

/**
 * Renders the scene without the Niagara root into a colour + depth target. Feed the result to
 * `NiagaraRenderers.setSceneDepth(capture.depthTexture, camera)` and `setScreenCopy(capture.colorTexture)`.
 * Integrations that already have a depth pre-pass / screen grab pass their own textures instead.
 */
export class NiagaraSceneCapture {
  constructor(renderer, { scale = 1, type = THREE.HalfFloatType } = {}) {
    this.renderer = renderer;
    this.scale = scale;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    this.target = new THREE.WebGLRenderTarget(Math.max(1, size.x * scale), Math.max(1, size.y * scale), {
      type, depthBuffer: true, samples: 0,
    });
    this.target.depthTexture = new THREE.DepthTexture(this.target.width, this.target.height, THREE.UnsignedIntType);
    this.target.depthTexture.minFilter = this.target.depthTexture.magFilter = THREE.NearestFilter;
    this.target.texture.colorSpace = THREE.LinearSRGBColorSpace;
    this._size = new THREE.Vector2();
  }
  get colorTexture() { return this.target.texture; }
  get depthTexture() { return this.target.depthTexture; }
  /** Renders `scene` from `camera` with `exclude` (the Niagara root) hidden. */
  capture(scene, camera, exclude) {
    const r = this.renderer;
    r.getDrawingBufferSize(this._size);
    const w = Math.max(1, Math.round(this._size.x * this.scale)), h = Math.max(1, Math.round(this._size.y * this.scale));
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);
    const vis = exclude ? exclude.visible : true;
    if (exclude) exclude.visible = false;
    const prev = r.getRenderTarget();
    const tm = r.toneMapping;
    r.toneMapping = THREE.NoToneMapping;
    r.setRenderTarget(this.target);
    r.render(scene, camera);
    r.setRenderTarget(prev);
    r.toneMapping = tm;
    if (exclude) exclude.visible = vis;
    return this;
  }
  dispose() { this.target.depthTexture?.dispose(); this.target.dispose(); }
}
