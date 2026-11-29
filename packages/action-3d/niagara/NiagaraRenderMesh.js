/**
 * NiagaraRenderMesh.js — UNiagaraMeshRendererProperties → one instanced draw per (mesh entry, section).
 *
 * Per particle (NiagaraMeshParticleUtils.ush NiagaraCalculateMeshParticleSRT, evaluated in simulation
 * space like UE, then composed with the local-space primitive transform):
 *   Scale = ParticleScale × Meshes[i].Scale
 *   Rotation = QuatTo3x3(normalize(MeshOrientation) × Meshes[i].Rotation) · FacingMatrix (FacingMode ≠ Default,
 *              LockedAxis optional)
 *   Translation = Position + CameraOffset·dirToCamera + PivotOffset (mesh space × ParticleScale, or world)
 * The UE-space affine transform is conjugated into three.js space (axis swap, cm → m) and uploaded as three
 * rows per instance; every section of the mesh shares the instance buffers. MeshIndex binding culls per
 * entry. VAT meshes (vat/vat.json) draw the baked point cloud of the current frame as camera-facing quads
 * (`kind: "vat"`), or — for the unbaked soft-body assets — displace the mesh from the raw position texture.
 */
import * as THREE from "three";
import {
  RendererBase, DynamicAttributes, Scratch, cullSortBudget, vec, rendererMaterialKeys, SimFrame, bindAccessor,
} from "./NiagaraRenderCommon.js";
import {
  MeshFacing, LockedAxisSpace, SortMode, enumValue, rotatorToQuat, meshFacingRows, meshParticleRows, rendererNeedsSort,
} from "./NiagaraRenderMath.js";
import { NiagaraMaterials } from "./NiagaraMaterial.js";

const SPEC = [["iM0", 4], ["iM1", 4], ["iM2", 4], ["iColor", 4], ["iDyn0", 4], ["iDyn1", 4], ["iDyn2", 4], ["iDyn3", 4], ["iMisc", 4]];
const PIVOT = { Mesh: 0, Simulation: 1, Local: 2, World: 3 };

/** Simulation-space camera (local-space emitters run the facing maths in sim space, as UE). */
class SimCamera {
  constructor() { this.origin = [0, 0, 0]; this.forward = [1, 0, 0]; this.up = [0, 0, 1]; this.right = [0, 1, 0]; this._v = new Float64Array(3); this._inv = new THREE.Matrix4(); }
  update(cam, frame) {
    if (!frame.local) { this.origin = cam.origin; this.forward = cam.forward; this.up = cam.up; this.right = cam.right; return this; }
    if (this.origin === cam.origin) { this.origin = [0, 0, 0]; this.forward = [1, 0, 0]; this.up = [0, 0, 1]; this.right = [0, 1, 0]; }
    const inv = this._inv.fromArray(frame.m).invert().elements;
    const o = cam.origin;
    this.origin[0] = inv[0] * o[0] + inv[4] * o[1] + inv[8] * o[2] + inv[12];
    this.origin[1] = inv[1] * o[0] + inv[5] * o[1] + inv[9] * o[2] + inv[13];
    this.origin[2] = inv[2] * o[0] + inv[6] * o[1] + inv[10] * o[2] + inv[14];
    frame.vectorToSim(this.forward, 0, cam.forward[0], cam.forward[1], cam.forward[2]);
    frame.vectorToSim(this.up, 0, cam.up[0], cam.up[1], cam.up[2]);
    frame.vectorToSim(this.right, 0, cam.right[0], cam.right[1], cam.right[2]);
    return this;
  }
}

export class NiagaraMeshRenderer extends RendererBase {
  constructor(emitter, desc, ctx) {
    super(emitter, desc, ctx);
    const s = desc.settings ?? {};
    this.facing = enumValue(MeshFacing, s.FacingMode, 0);
    this.sortMode = enumValue(SortMode, s.SortMode, 0);
    this.sortOnlyWhenTranslucent = s.bSortOnlyWhenTranslucent !== false;
    this.subImageSize = vec(s.SubImageSize, [1, 1]);
    this.subImageBlend = !!s.bSubImageBlend;
    this.lockedAxis = s.bLockedAxisEnable ? vec(s.LockedAxis, [0, 0, 1]) : null;
    this.lockedAxisSpace = enumValue(LockedAxisSpace, s.LockedAxisSpace, 0);
    this.cullDistance = s.bEnableCameraDistanceCulling ? [s.MinCameraDistance ?? 0, s.MaxCameraDistance ?? 1000] : null;
    this.overrideMaterials = !!(s.bOverrideMaterials ?? desc.overrideMaterials);
    this.overrideKeys = rendererMaterialKeys(desc);

    this.aPos = this.bind("PositionBinding", 3, [0, 0, 0]);
    this.aColor = this.bind("ColorBinding", 4, [1, 1, 1, 1]);
    this.aVel = this.bind("VelocityBinding", 3, [0, 0, 0]);
    this.aRot = this.bind("MeshOrientationBinding", 4, [0, 0, 0, 1]);
    this.aScale = this.bind("ScaleBinding", 3, [1, 1, 1]);
    this.aSub = this.bind("SubImageIndexBinding", 1, [0]);
    this.aDyn = [this.bind("DynamicMaterialBinding", 4, [1, 1, 1, 1]), this.bind("DynamicMaterial1Binding", 4, [1, 1, 1, 1]), this.bind("DynamicMaterial2Binding", 4, [1, 1, 1, 1]), this.bind("DynamicMaterial3Binding", 4, [1, 1, 1, 1])];
    this.aRandom = this.bind("MaterialRandomBinding", 1, [0]);
    this.aAge = this.bind("NormalizedAgeBinding", 1, [0]);
    this.aCustom = this.bind("CustomSortingBinding", 1, [0]);
    this.aCamOff = this.bind("CameraOffsetBinding", 1, [0]);
    this.aMeshIndex = this.bind("MeshIndexBinding", 1, [0]);
    this.aVisTag = this.bind("RendererVisibilityTagBinding", 1, [0]);
    this.accessors = [this.aPos, this.aColor, this.aVel, this.aRot, this.aScale, this.aSub, ...this.aDyn, this.aRandom, this.aAge, this.aCustom, this.aCamOff, this.aMeshIndex, this.aVisTag];
    // Particles.Age (seconds) drives VAT playback when present
    this.aAgeSeconds = null;
    if (this.layout.has("Age")) {
      this.aAgeSeconds = bindAccessor(emitter, this.layout, "Particles.Age", 1, [0]);
      this.accessors.push(this.aAgeSeconds);
    }
    this.visibility = desc.props?.RendererVisibility ?? 0;
    this.scratch = new Scratch();
    this.simCam = new SimCamera();
    this.ownerFrame = new SimFrame();
    this.entries = [];
    this.translucent = false;
    this._rows = new Float64Array(9);
    this._facing = new Float64Array(9);
    this._q = new Float64Array(4);
    this._v = new Float64Array(3);
    this._lock = new Float64Array(3);
    const meshes = desc.meshes ?? [];
    this.ready = Promise.all(meshes.map((m, i) => this._initEntry(m, i))).then(() => {
      this.translucent = this.entries.some((e) => e.translucent);
    });
  }

  async _initEntry(m, index) {
    const key = m?.Mesh?.path ?? null;
    const entry = {
      index, key,
      scale: vec(m?.Scale, [1, 1, 1]),
      quat: rotatorToQuat(m?.Rotation?.Pitch ?? 0, m?.Rotation?.Yaw ?? 0, m?.Rotation?.Roll ?? 0),
      pivot: vec(m?.PivotOffset, [0, 0, 0]),
      pivotSpace: PIVOT[String(m?.PivotOffsetSpace ?? "Mesh").split("::").pop()] ?? 0,
      draws: [], buffers: null, vat: null, translucent: false, ready: false,
    };
    this.entries[index] = entry;
    if (!key) return;
    const vat = await this.ctx.vatFor(key);
    if (this.disposed) return;
    if (vat && vat.baked) return this._initVatEntry(entry, vat);
    const mesh = await this.ctx.assets.mesh(key);
    if (!mesh || this.disposed) return;
    entry.buffers = new DynamicAttributes(SPEC, true, () => new THREE.InstancedBufferGeometry(), 64);
    entry.info = mesh.info;
    for (const sec of mesh.sections) {
      const slot = sec.materialIndex;
      const meshMat = mesh.info.sections?.find((x) => x.section === sec.section)?.material ?? mesh.info.staticMaterials?.[slot]?.material ?? null;
      const matKey = (this.overrideMaterials && this.overrideKeys[slot]) || meshMat || this.overrideKeys[0] || null;
      const g = sec.geometry;
      const soft = vat && !vat.baked ? vat : null;
      const res = await this.makeMaterial(matKey, {
        kind: "mesh", subUV: this.subImageSize[0] * this.subImageSize[1] > 1, subImageSize: this.subImageSize, subImageBlend: this.subImageBlend,
        hasUV1: !!g.attributes.uv1, hasTangent: !!g.attributes.tangent, hasVertexColor: !!g.attributes.color, vatSoft: !!soft && !!g.attributes.uv1,
      });
      if (!res) return;
      if (soft && g.attributes.uv1) await this._bindSoftVat(res.material, soft, g);
      const draw = { section: sec, material: res.material, desc: res.desc, object: null };
      draw.object = this.addObject(new THREE.Mesh(this._sectionGeometry(g, entry.buffers), res.material), res.desc.translucent);
      draw.object.visible = false;
      entry.translucent ||= res.desc.translucent;
      entry.draws.push(draw);
    }
    entry.ready = true;
  }

  _sectionGeometry(g, buffers) {
    const geo = new THREE.InstancedBufferGeometry();
    for (const name of ["position", "normal", "uv", "uv1", "tangent", "color"]) if (g.attributes[name]) geo.setAttribute(name, g.attributes[name]);
    if (g.index) geo.setIndex(g.index);
    for (const [name] of SPEC) geo.setAttribute(name, buffers.attrs[name]);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
    return geo;
  }

  /** Raw soft-body VAT (assets the baker could not lay out): position texture sampled at UV1. */
  async _bindSoftVat(material, vat, geometry) {
    const tex = await this.ctx.vatTexture(vat.posTexture);
    if (!tex || this.disposed) return;
    material.uniforms.uVatPos = { value: tex.texture };
    // frames: material "Max Frame Count" / "FrameCount"; else rows spanned by UV1 [INFERENCE]
    const uv1 = geometry.attributes.uv1;
    let maxV = 0;
    for (let i = 0; i < uv1.count; i++) maxV = Math.max(maxV, uv1.getY(i));
    const rowsPerFrame = Math.max(1, Math.ceil(maxV * tex.height));
    const frames = vat.frames || Math.max(1, Math.round(tex.height / rowsPerFrame));
    material.uniforms.uVatInfo = { value: new THREE.Vector4(frames, vat.fps ?? 30, vat.displayFrame ?? 0, 1) };
    material.needsUpdate = true;
  }

  async _initVatEntry(entry, vat) {
    entry.vat = vat;
    const pts = await this.ctx.vatPoints(vat.asset);
    if (!pts || this.disposed) return;
    entry.vatPoints = pts;
    const matKey = (this.overrideMaterials && this.overrideKeys[0]) || vat.asset.materials?.[0] || null;
    const res = await this.makeMaterial(matKey, { kind: "vat" });
    if (!res) return;
    const mat = res.material;
    entry.vatInst = new THREE.DataTexture(new Float32Array(64 * 6 * 4), 64, 6, THREE.RGBAFormat, THREE.FloatType);
    entry.vatInst.needsUpdate = true;
    mat.uniforms.uVatPoints = { value: pts.texture };
    mat.uniforms.uVatInst = { value: entry.vatInst };
    mat.uniforms.uVatTex = { value: new THREE.Vector4(pts.width, 1, 0, 0) };
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("corner", new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5]), 2));
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(12), 3));
    g.setIndex([0, 2, 1, 0, 3, 2]);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
    const obj = this.addObject(new THREE.Mesh(g, mat), res.desc.translucent);
    obj.visible = false;
    entry.draws.push({ material: mat, desc: res.desc, object: obj });
    entry.translucent = res.desc.translucent;
    entry.vatDyn = res.params.dynChannel("TimeFrame", "Frame", "Display Frame");
    entry.ready = true;
  }

  update() {
    if (!this.enabledThisFrame()) { this.hide(); return; }
    const em = this.emitter, data = em.data, n = data.count;
    const cam = this.ctx.camera;
    const frame = this.frame.update(em);
    const simCam = this.simCam.update(cam, frame);
    for (const a of this.accessors) a.fetch(data, n);
    const P = this.aPos.c;
    const pos = this.scratch.f64("pos", n * 3);
    for (let i = 0; i < n; i++) frame.point(pos, 3 * i, P[0][i], P[1][i], P[2][i]);
    let drawnTotal = 0;
    for (const entry of this.entries) {
      if (!entry || !entry.ready) continue;
      // MeshIndex culling (exact match, FNiagaraSortCullHelper) + visibility tag
      const vis = this.scratch.f32("vis", n);
      // MeshIndex: per-particle → exact-match cull; bound to a parameter → only that entry draws; absent → all
      const mi = this.aMeshIndex.perParticle ? this.aMeshIndex.c[0] : null;
      const vt = this.aVisTag.perParticle ? this.aVisTag.c[0] : null;
      for (let i = 0; i < n; i++) vis[i] = (!mi || Math.round(mi[i]) === entry.index) && (!vt || vt[i] === this.visibility) ? 1 : 0;
      if (!mi && this.aMeshIndex.param && Math.round(this.aMeshIndex.value[0]) !== entry.index) {
        for (const d of entry.draws) d.object.visible = false;
        continue;
      }
      const budgetKey = entry.vat ? "vatInstances" : "meshes";
      const budget = Math.min(entry.vat ? this.ctx.budgets.vatInstancesPerRenderer : this.ctx.budgets.meshesPerRenderer, this.ctx.budgetLeft(budgetKey));
      const m = cullSortBudget(n, pos, vis, {
        camera: cam, cullDistance: this.cullDistance, sortMode: this.sortMode,
        sort: rendererNeedsSort(this.sortMode, entry.translucent, this.sortOnlyWhenTranslucent),
        custom: this.aCustom.c[0], budget,
      }, this.scratch, this.stats);
      this.ctx.consumeBudget(budgetKey, m);
      if (entry.vat) this._fillVat(entry, m, simCam, frame);
      else this._fillMesh(entry, m, simCam, frame);
      drawnTotal += m;
    }
    this.stats.drawn = drawnTotal;
  }

  /** Writes the three.js-space 3x4 transform of particle `i` for `entry` into rows r0/r1/r2 at offset o. */
  _transform(entry, i, simCam, frame, M0, M1, M2, o) {
    const R = this.aRot.c, S = this.aScale.c, V = this.aVel.c, P = this.aPos.c;
    const px = P[0][i], py = P[1][i], pz = P[2][i];
    let facing = null;
    if (this.facing !== MeshFacing.Default) {
      const vx = V[0][i], vy = V[1][i], vz = V[2][i];
      const vm = Math.hypot(vx, vy, vz);
      let lock = null;
      if (this.lockedAxis) {
        const la = this.lockedAxis;
        const worldAxis = this.lockedAxisSpace === LockedAxisSpace.World || (this.lockedAxisSpace === LockedAxisSpace.Simulation && !frame.local);
        lock = this._lock;
        if (worldAxis && frame.local) frame.vectorToSim(lock, 0, la[0], la[1], la[2]);
        else if (!worldAxis && !frame.local && this.emitter.ownerToWorld) this.ownerFrame.setFromOwner(this.emitter.ownerToWorld).vector(lock, 0, la[0], la[1], la[2]);
        else { lock[0] = la[0]; lock[1] = la[1]; lock[2] = la[2]; }
      }
      facing = meshFacingRows(this._facing, this.facing, px, py, pz, vm > 0 ? vx / vm : 0, vm > 0 ? vy / vm : 0, vm > 0 ? vz / vm : 0, vm, simCam, lock);
    }
    const rows = meshParticleRows(this._rows, R[0][i], R[1][i], R[2][i], R[3][i], entry.quat, facing);
    const psx = S[0][i], psy = S[1][i], psz = S[2][i];
    const sx = psx * entry.scale[0], sy = psy * entry.scale[1], sz = psz * entry.scale[2];
    // translation (sim space): position + camera offset + mesh-space pivot
    let tx = px, ty = py, tz = pz;
    const co = this.aCamOff.c[0][i];
    if (co !== 0) {
      const cx = simCam.origin[0] - px, cy = simCam.origin[1] - py, cz = simCam.origin[2] - pz;
      const l = Math.hypot(cx, cy, cz) || 1;
      tx += cx / l * co; ty += cy / l * co; tz += cz / l * co;
    }
    const pv = entry.pivot;
    if (entry.pivotSpace === PIVOT.Mesh && (pv[0] || pv[1] || pv[2])) {
      const ox = pv[0] * psx, oy = pv[1] * psy, oz = pv[2] * psz;
      tx += ox * rows[0] + oy * rows[3] + oz * rows[6];
      ty += ox * rows[1] + oy * rows[4] + oz * rows[7];
      tz += ox * rows[2] + oy * rows[5] + oz * rows[8];
    }
    // column-form linear part L = [row0*sx | row1*sy | row2*sz] (sim), then world = frame.m * [L|t]
    const f = frame.m;
    const L = this._L ?? (this._L = new Float64Array(12));
    for (let c = 0; c < 3; c++) {
      const s = c === 0 ? sx : c === 1 ? sy : sz;
      const x = rows[3 * c] * s, y = rows[3 * c + 1] * s, z = rows[3 * c + 2] * s;
      L[3 * c] = f[0] * x + f[4] * y + f[8] * z;
      L[3 * c + 1] = f[1] * x + f[5] * y + f[9] * z;
      L[3 * c + 2] = f[2] * x + f[6] * y + f[10] * z;
    }
    let wx = f[0] * tx + f[4] * ty + f[8] * tz + f[12];
    let wy = f[1] * tx + f[5] * ty + f[9] * tz + f[13];
    let wz = f[2] * tx + f[6] * ty + f[10] * tz + f[14];
    if (entry.pivotSpace !== PIVOT.Mesh && (pv[0] || pv[1] || pv[2])) {
      if (entry.pivotSpace === PIVOT.World || (entry.pivotSpace === PIVOT.Simulation && !frame.local)) { wx += pv[0]; wy += pv[1]; wz += pv[2]; }
      else { wx += f[0] * pv[0] + f[4] * pv[1] + f[8] * pv[2]; wy += f[1] * pv[0] + f[5] * pv[1] + f[9] * pv[2]; wz += f[2] * pv[0] + f[6] * pv[1] + f[10] * pv[2]; }
    }
    // three.js space: M3 = P · L · P (P swaps y/z), translation P·t / 100
    // L (column-major, UE): element(r,c) = L[3c + r]; M3(r,c) = L(p(r), p(c)) with p = [0,2,1]
    M0[o] = L[0]; M0[o + 1] = L[6]; M0[o + 2] = L[3]; M0[o + 3] = wx * 0.01;
    M1[o] = L[2]; M1[o + 1] = L[8]; M1[o + 2] = L[5]; M1[o + 3] = wz * 0.01;
    M2[o] = L[1]; M2[o + 1] = L[7]; M2[o + 2] = L[4]; M2[o + 3] = wy * 0.01;
    return Math.max(Math.abs(sx), Math.abs(sy), Math.abs(sz));
  }

  _fillMesh(entry, m, simCam, frame) {
    const order = this.scratch.arrays.order;
    const buf = entry.buffers;
    if (buf.ensure(m)) for (const d of entry.draws) d.object.geometry = this._sectionGeometry(d.section.geometry, buf);
    const A = buf.arrays;
    const col = this.aColor.c, dyn = this.aDyn, sub = this.aSub.c[0], rnd = this.aRandom.c[0], age = this.aAge.c[0];
    for (let k = 0; k < m; k++) {
      const i = order[k], o = 4 * k;
      const sc = this._transform(entry, i, simCam, frame, A.iM0, A.iM1, A.iM2, o);
      A.iColor[o] = col[0][i]; A.iColor[o + 1] = col[1][i]; A.iColor[o + 2] = col[2][i]; A.iColor[o + 3] = col[3][i];
      for (let d = 0; d < 4; d++) {
        const dd = A[SPEC[4 + d][0]], src = dyn[d].c;
        dd[o] = src[0][i]; dd[o + 1] = src[1][i]; dd[o + 2] = src[2][i]; dd[o + 3] = src[3][i];
      }
      A.iMisc[o] = age[i]; A.iMisc[o + 1] = rnd[i]; A.iMisc[o + 2] = sub[i]; A.iMisc[o + 3] = sc * 100;
    }
    buf.commit(m);
    for (const d of entry.draws) {
      d.object.geometry.instanceCount = m;
      d.object.visible = m > 0;
      this.applyMaterialBindings(d.material, NiagaraMaterials.setParameter);
    }
  }

  /** Baked VAT: per-particle rows in a small float texture, instance = (particle, point of current frame). */
  _fillVat(entry, m, simCam, frame) {
    const order = this.scratch.arrays.order;
    const draw = entry.draws[0];
    if (!draw) return;
    const asset = entry.vat.asset, play = entry.vat;
    let tex = entry.vatInst;
    if (tex.image.width < m) {
      const w = 2 ** Math.ceil(Math.log2(m));
      tex.dispose();
      tex = entry.vatInst = new THREE.DataTexture(new Float32Array(w * 6 * 4), w, 6, THREE.RGBAFormat, THREE.FloatType);
      draw.material.uniforms.uVatInst.value = tex;
    }
    const W = tex.image.width, D = tex.image.data;
    const rowM = this.scratch.f32("vatRows", 12);
    const col = this.aColor.c, d0 = this.aDyn[0].c, age = this.aAge.c[0];
    const ageSec = this.aAgeSeconds?.c[0] ?? null;
    let peak = 0;
    const frames = asset.frames;
    for (let k = 0; k < m; k++) {
      const i = order[k];
      this._transform(entry, i, simCam, frame, rowM, rowM.subarray(4), rowM.subarray(8), 0);
      // [INFERENCE] frame: DynamicParameter channel named TimeFrame/Frame, else Particles.Age × Houdini FPS ×
      // Playback Speed, else NormalizedAge over the clip; clamped to the last frame.
      let f;
      if (entry.vatDyn >= 0) f = d0[entry.vatDyn][i];
      else if (ageSec) f = ageSec[i] * play.fps * play.speed;
      else f = age[i] * (frames - 1);
      f = Math.min(frames - 1, Math.max(0, Math.floor(f)));
      const start = asset.frameOffsets[f], cnt = asset.frameCounts[f];
      peak = Math.max(peak, cnt);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) D[(r * W + k) * 4 + c] = rowM[4 * r + c];
      D[(3 * W + k) * 4] = col[0][i]; D[(3 * W + k) * 4 + 1] = col[1][i]; D[(3 * W + k) * 4 + 2] = col[2][i]; D[(3 * W + k) * 4 + 3] = col[3][i];
      D[(4 * W + k) * 4] = start; D[(4 * W + k) * 4 + 1] = cnt; D[(4 * W + k) * 4 + 2] = (asset.pointSpacingCm ?? 5) * 0.01 * 1.5; D[(4 * W + k) * 4 + 3] = age[i];
      D[(5 * W + k) * 4] = d0[0][i]; D[(5 * W + k) * 4 + 1] = d0[1][i]; D[(5 * W + k) * 4 + 2] = d0[2][i]; D[(5 * W + k) * 4 + 3] = d0[3][i];
    }
    tex.needsUpdate = true;
    const u = draw.material.uniforms.uVatTex.value;
    u.y = Math.max(1, peak);
    const budget = this.ctx.budgets.vatPointsPerRenderer;
    draw.object.geometry.instanceCount = Math.min(m * peak, budget);
    if (m * peak > budget) this.stats.dropped += m * peak - budget;
    draw.object.visible = m > 0 && peak > 0;
    this.applyMaterialBindings(draw.material, NiagaraMaterials.setParameter);
  }

  hide() { super.hide(); }

  dispose() {
    for (const e of this.entries) { e?.buffers?.dispose(); e?.vatInst?.dispose(); }
    super.dispose();
  }
}

