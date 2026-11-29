import { SortMode, particleSortKey, radixSortU32 } from "./NiagaraRenderMath.js";
/**
 * NiagaraRenderCommon.js — shared plumbing of the Niagara renderers: particle attribute / parameter
 * bindings, UE ↔ three.js frames, camera in UE space, growable instanced buffers.
 *
 * Particle data contract (emulator → renderers):
 *   emitter.data = { count, floatComponents: Float32Array[], intComponents: Int32Array[], halfComponents: Float32Array[] }
 *   emitter.layout = particleDataSet variables (array, Map or object keyed by name), names without "Particles."
 *   emitter.localSpace, emitter.ownerToWorld (THREE.Matrix4, UE local cm → three world m)
 *   emitter.getParameter(name) → number | number[] | undefined
 */
import * as THREE from "three";

export const CM = 0.01;

// ---------------------------------------------------------------------------------------------
// Layout / bindings

/** Normalises `emitter.layout` (array of variables, Map, or object) to a Map name → variable. */
export function layoutMap(layout) {
  if (!layout) return new Map();
  if (layout instanceof Map) return layout;
  const m = new Map();
  const list = Array.isArray(layout) ? layout : Array.isArray(layout.variables) ? layout.variables : null;
  if (list) for (const v of list) m.set(v.name.startsWith("Particles.") ? v.name.slice(10) : v.name, v);
  else for (const k of Object.keys(layout)) m.set(k, layout[k]);
  return m;
}

const SRC_FLOAT = 0, SRC_HALF = 1, SRC_INT = 2, SRC_CONST = 3;

/**
 * One bound value with `n` components. Particle attributes read straight from the emulator's component
 * arrays (`c[k][i]`); parameters and defaults are expanded into a shared constant array so every
 * renderer loop reads `acc.c[k][i]` uniformly. `fetch(data, count)` once per frame before reading.
 */
export class Accessor {
  constructor(n, defaults) {
    this.n = n;
    this.src = SRC_CONST;
    this.start = 0;
    this.param = null;
    this.emitter = null;
    this.defaults = Float64Array.from(defaults ?? new Array(n).fill(0));
    this.value = Float64Array.from(this.defaults);
    this.c = new Array(4).fill(null);
    this._const = [];
    this._constLen = 0;
    this._constVal = new Float64Array(4).fill(NaN);
  }

  /** True when the value varies per particle. */
  get perParticle() { return this.src !== SRC_CONST; }

  fetch(data, count) {
    if (this.src === SRC_FLOAT || this.src === SRC_HALF || this.src === SRC_INT) {
      const comps = this.src === SRC_FLOAT ? data.floatComponents : this.src === SRC_HALF ? data.halfComponents : data.intComponents;
      for (let k = 0; k < this.n; k++) this.c[k] = comps[this.start + k];
      return this;
    }
    if (this.param) {
      const v = this.emitter.getParameter(this.param);
      if (v === undefined || v === null) for (let k = 0; k < this.n; k++) this.value[k] = this.defaults[k];
      else if (typeof v === "number" || typeof v === "boolean") { this.value[0] = +v; for (let k = 1; k < this.n; k++) this.value[k] = this.defaults[k]; }
      else for (let k = 0; k < this.n; k++) this.value[k] = k < v.length ? +v[k] : this.defaults[k];
    }
    const len = Math.max(count, 1);
    let grow = len > this._constLen;
    if (grow) {
      this._constLen = Math.max(len, this._constLen * 2, 64);
      for (let k = 0; k < this.n; k++) this._const[k] = new Float32Array(this._constLen);
    }
    for (let k = 0; k < this.n; k++) {
      if (grow || this._constVal[k] !== this.value[k]) { this._const[k].fill(this.value[k]); this._constVal[k] = this.value[k]; }
      this.c[k] = this._const[k];
    }
    return this;
  }
}

/**
 * Resolves a renderer binding (`renderer.bindings[name].var`, e.g. "Particles.Position", "User.X") into an
 * Accessor. `Particles.*` names not in the layout fall back to `defaults` (UE uses the VF default then).
 */
export function bindAccessor(emitter, layout, varName, n, defaults) {
  const acc = new Accessor(n, defaults);
  if (!varName) return acc;
  if (varName.startsWith("Particles.")) {
    const v = layout.get(varName.slice(10));
    if (v) {
      if (v.numFloat > 0) { acc.src = SRC_FLOAT; acc.start = v.floatStart; acc.n = Math.min(n, v.numFloat); }
      else if (v.numHalf > 0) { acc.src = SRC_HALF; acc.start = v.halfStart; acc.n = Math.min(n, v.numHalf); }
      else if (v.numInt > 0) { acc.src = SRC_INT; acc.start = v.intStart; acc.n = Math.min(n, v.numInt); }
      // pad missing components with the defaults
      if (acc.src !== SRC_CONST && acc.n < n) {
        const real = acc.n;
        acc.n = n;
        const start = acc.start, src = acc.src;
        acc.fetch = function (data, count) {
          const comps = src === SRC_FLOAT ? data.floatComponents : src === SRC_HALF ? data.halfComponents : data.intComponents;
          for (let k = 0; k < real; k++) this.c[k] = comps[start + k];
          Accessor.prototype.fetch.call(padder, data, count);
          for (let k = real; k < n; k++) this.c[k] = padder.c[k];
          return this;
        };
        const padder = new Accessor(n, defaults);
      }
    }
    return acc;
  }
  acc.param = varName;
  acc.emitter = emitter;
  return acc;
}

/** Binding variable name of a renderer (`null` when unbound). */
export function bindingVar(renderer, name) {
  const b = renderer.bindings?.[name];
  return b && b.var && b.var !== "None" ? b.var : null;
}

/** True when the binding resolves to a particle attribute present in the layout. */
export function hasParticleAttr(layout, varName) {
  return !!varName && varName.startsWith("Particles.") && layout.has(varName.slice(10));
}

/** Renderer settings value with a fallback. */
export function setting(renderer, key, fallback) {
  const v = renderer.settings?.[key];
  return v === undefined || v === null ? fallback : v;
}

/** {X,Y} / {X,Y,Z} struct → array. */
export function vec(v, fallback) {
  if (!v) return fallback;
  if (Array.isArray(v)) return v;
  if ("X" in v) return "Z" in v ? [v.X, v.Y, v.Z] : [v.X, v.Y];
  if ("R" in v) return [v.R, v.G, v.B, v.A ?? 1];
  return fallback;
}

/**
 * RendererEnabledBinding: a renderer whose binding resolves to a false/0 parameter is skipped
 * (FNiagaraRenderer::IsRendererEnabled). Unbound → enabled.
 */
export function rendererEnabled(emitter, renderer) {
  if (renderer.enabled === false || renderer.settings?.bIsEnabled === false) return false;
  const v = bindingVar(renderer, "RendererEnabledBinding");
  if (!v) return true;
  const p = emitter.getParameter?.(v);
  if (p === undefined || p === null) return true;
  return Array.isArray(p) ? !!p[0] : !!p;
}

// ---------------------------------------------------------------------------------------------
// Frames

/**
 * Per-emitter simulation → UE world transform (cm, Z up). World-space emitters: identity.
 * Local-space: UE_from_three ∘ ownerToWorld, so formulas keep running in UE world space.
 */
export class SimFrame {
  constructor() {
    this.local = false;
    this.m = new Float64Array(16); // column-major 4x4, sim cm → UE world cm
    this.r = new Float64Array(9); // rotation only (columns normalised: UE LocalToWorldVec with InvNonUniformScale)
    this.identity();
  }
  identity() {
    this.local = false;
    this.m.fill(0); this.m[0] = this.m[5] = this.m[10] = this.m[15] = 1;
    this.r.fill(0); this.r[0] = this.r[4] = this.r[8] = 1;
    return this;
  }
  /** `ownerToWorld` maps UE local cm → three world m. */
  setFromOwner(ownerToWorld) {
    const o = ownerToWorld.elements;
    const m = this.m;
    // A = UE_from_three: row0 (100,0,0), row1 (0,0,100), row2 (0,100,0)
    for (let c = 0; c < 4; c++) {
      const x = o[4 * c], y = o[4 * c + 1], z = o[4 * c + 2];
      m[4 * c] = 100 * x; m[4 * c + 1] = 100 * z; m[4 * c + 2] = 100 * y; m[4 * c + 3] = o[4 * c + 3];
    }
    for (let c = 0; c < 3; c++) {
      const x = m[4 * c], y = m[4 * c + 1], z = m[4 * c + 2];
      const l = Math.hypot(x, y, z) || 1;
      this.r[3 * c] = x / l; this.r[3 * c + 1] = y / l; this.r[3 * c + 2] = z / l;
    }
    this.local = true;
    return this;
  }
  update(emitter) {
    if (emitter.localSpace && emitter.ownerToWorld) this.setFromOwner(emitter.ownerToWorld);
    else this.identity();
    return this;
  }
  point(out, o, x, y, z) {
    const m = this.m;
    out[o] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[o + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[o + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    return out;
  }
  vector(out, o, x, y, z) {
    const r = this.r;
    out[o] = r[0] * x + r[3] * y + r[6] * z;
    out[o + 1] = r[1] * x + r[4] * y + r[7] * z;
    out[o + 2] = r[2] * x + r[5] * y + r[8] * z;
    return out;
  }
  /** World vector → sim vector (transpose of the rotation). */
  vectorToSim(out, o, x, y, z) {
    const r = this.r;
    out[o] = r[0] * x + r[1] * y + r[2] * z;
    out[o + 1] = r[3] * x + r[4] * y + r[5] * z;
    out[o + 2] = r[6] * x + r[7] * y + r[8] * z;
    return out;
  }
  /** Rotation quaternion (x,y,z,w) of the sim → world frame (for orientation attributes). */
  quat(out) {
    const r = this.r;
    const m00 = r[0], m11 = r[4], m22 = r[8];
    const tr = m00 + m11 + m22;
    // column-major r: element (row i, col j) = r[3j+i]
    if (tr > 0) {
      const s = 0.5 / Math.sqrt(tr + 1);
      out[3] = 0.25 / s; out[0] = (r[5] - r[7]) * s; out[1] = (r[6] - r[2]) * s; out[2] = (r[1] - r[3]) * s;
    } else if (m00 > m11 && m00 > m22) {
      const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
      out[3] = (r[5] - r[7]) / s; out[0] = 0.25 * s; out[1] = (r[3] + r[1]) / s; out[2] = (r[6] + r[2]) / s;
    } else if (m11 > m22) {
      const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
      out[3] = (r[6] - r[2]) / s; out[0] = (r[3] + r[1]) / s; out[1] = 0.25 * s; out[2] = (r[7] + r[5]) / s;
    } else {
      const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
      out[3] = (r[1] - r[3]) / s; out[0] = (r[6] + r[2]) / s; out[1] = (r[7] + r[5]) / s; out[2] = 0.25 * s;
    }
    return out;
  }
}

/**
 * Camera in UE world space (cm): origin, right, up (ViewUp), forward (ViewForward) — the vectors UE's
 * `ResolvedView` gives the vertex factories. Refreshed once per frame.
 */
export class UECamera {
  constructor() {
    this.origin = [0, 0, 0];
    this.right = [0, 1, 0];
    this.up = [0, 0, 1];
    this.forward = [1, 0, 0];
    this.near = 0.1; this.far = 1000; this.perspective = true;
    this.fovY = 50; this.aspect = 1;
  }
  update(camera) {
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    // three world (x,y,z) → UE (x, z, y)*100 ; directions without scale
    this.origin[0] = e[12] * 100; this.origin[1] = e[14] * 100; this.origin[2] = e[13] * 100;
    setDir(this.right, e[0], e[2], e[1]);
    setDir(this.up, e[4], e[6], e[5]);
    setDir(this.forward, -e[8], -e[10], -e[9]);
    this.near = camera.near; this.far = camera.far;
    this.perspective = !!camera.isPerspectiveCamera;
    this.fovY = camera.fov ?? 50; this.aspect = camera.aspect ?? 1;
    return this;
  }
}
function setDir(o, x, y, z) { const l = Math.hypot(x, y, z) || 1; o[0] = x / l; o[1] = y / l; o[2] = z / l; }

// ---------------------------------------------------------------------------------------------
// GPU buffers

/**
 * Growable dynamic attribute set. `makeGeometry()` builds the static part (quad / mesh / box, index);
 * the dynamic attributes are attached on top. Buffers regrow (power of two, old geometry disposed) only
 * on overflow; `ensure` returns true then so the owner re-attaches `geometry` to its mesh.
 */
export class DynamicAttributes {
  /** `spec` = [[name, itemSize], ...]; `instanced` → InstancedBufferAttribute. */
  constructor(spec, instanced, makeGeometry, capacity = 64) {
    this.spec = spec;
    this.instanced = instanced;
    this.makeGeometry = makeGeometry;
    this.capacity = 0;
    this.arrays = Object.create(null);
    this.attrs = Object.create(null);
    this.geometry = null;
    this.ensure(capacity);
  }
  ensure(n) {
    if (n <= this.capacity && this.geometry) return false;
    const cap = Math.max(64, 2 ** Math.ceil(Math.log2(Math.max(n, 1))));
    this.capacity = cap;
    const old = this.geometry;
    const geo = infiniteBounds(this.makeGeometry());
    for (const [name, size] of this.spec) {
      const arr = new Float32Array(cap * size);
      const a = this.instanced ? new THREE.InstancedBufferAttribute(arr, size) : new THREE.BufferAttribute(arr, size);
      a.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, a);
      this.arrays[name] = arr;
      this.attrs[name] = a;
    }
    if (old) old.dispose();
    this.geometry = geo;
    return true;
  }
  /** Marks the first `n` items of every attribute for upload. */
  commit(n) {
    for (const [name, size] of this.spec) {
      const a = this.attrs[name];
      a.clearUpdateRanges();
      if (n > 0) a.addUpdateRange(0, n * size);
      a.needsUpdate = true;
    }
  }
  dispose() { this.geometry?.dispose(); this.geometry = null; }
}

/** Infinite bounds: particles move every frame and are culled by budget/distance instead. */
export function infiniteBounds(geo) {
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Infinity);
  geo.boundingBox = new THREE.Box3(new THREE.Vector3(-Infinity, -Infinity, -Infinity), new THREE.Vector3(Infinity, Infinity, Infinity));
  return geo;
}

/** Per-renderer counters exposed through NiagaraRenderers.stats. */
export function createStats() {
  return { drawn: 0, culled: 0, dropped: 0, sorted: false };
}

/** Translucent blend modes for UE sorting purposes (IsTranslucentOnlyBlendMode / AlphaComposite / Holdout). */
export function isTranslucentBlend(blendMode) {
  return blendMode !== "BLEND_Opaque" && blendMode !== "BLEND_Masked";
}

/** Material slot list → ordered material keys for a renderer (`Material`, `OverrideMaterials[i]`). */
export function rendererMaterialKeys(renderer) {
  const out = [];
  for (const m of renderer.materials ?? []) {
    const key = m.ref?.path ?? null;
    const slot = m.slot ?? "";
    const r = /OverrideMaterials\[(\d+)\]/.exec(slot);
    if (r) out[+r[1]] = key;
    else if (slot === "Material") out[0] = key;
    else if (!out.length) out[0] = key;
  }
  return out;
}

/**
 * MaterialParameters.AttributeBindings (UE5 FNiagaraRendererMaterialParameters): material parameter name ←
 * Niagara variable (resolved name). Returns [{param, variable, type}] (parameters only; particle-attribute
 * bindings are not allowed by UE for this list).
 */
export function materialParameterBindings(renderer) {
  const list = renderer.props?.MaterialParameters?.AttributeBindings ?? [];
  const out = [];
  for (const b of list) {
    const name = b.MaterialParameterName;
    const v = b.ResolvedNiagaraVariable?.Name ?? b.NiagaraVariable?.Name;
    if (!name || !v || v === "None") continue;
    out.push({ param: name, variable: v, type: b.ResolvedNiagaraVariable?.TypeDef ?? b.NiagaraVariable?.TypeDef ?? "" });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Renderer base

/**
 * Shared part of every Niagara renderer: bindings, simulation frame, material creation and run-time
 * MaterialParameters bindings, scene objects, stats. `ctx` = the NiagaraRenderers context
 * ({ root, materials, assets, camera (UECamera), budgets, lightPool, renderOrderBase }).
 */
export class RendererBase {
  constructor(emitter, desc, ctx) {
    this.emitter = emitter;
    this.desc = desc;
    this.ctx = ctx;
    this.kind = desc.kind;
    this.layout = layoutMap(emitter.layout);
    this.frame = new SimFrame();
    this.stats = createStats();
    this.matBindings = materialParameterBindings(desc);
    this.objects = [];
    this.materials = [];
    this.disposed = false;
    this.sortOrderHint = setting(desc, "SortOrderHint", 0);
  }

  bind(name, n, defaults) { return bindAccessor(this.emitter, this.layout, bindingVar(this.desc, name), n, defaults); }

  /** Creates the material for `recipeKey`; resolves to the ShaderMaterial (null after dispose). */
  async makeMaterial(recipeKey, opts) {
    const res = await this.ctx.materials.create(recipeKey, opts);
    if (this.disposed) { this.ctx.materials.release(res.material); return null; }
    this.materials.push(res.material);
    return res;
  }

  /** Pushes MaterialParameters bindings (material parameter ← Niagara parameter) into `material`. */
  applyMaterialBindings(material, setParameter) {
    for (const b of this.matBindings) {
      const v = this.emitter.getParameter?.(b.variable);
      if (v !== undefined && v !== null) setParameter(material, b.param, v);
    }
  }

  addObject(obj, translucent) {
    obj.frustumCulled = false;
    obj.renderOrder = (this.ctx.renderOrderBase ?? 0) + (translucent ? this.sortOrderHint : 0);
    obj.matrixAutoUpdate = false;
    obj.userData.niagaraRenderer = this;
    this.ctx.root.add(obj);
    this.objects.push(obj);
    return obj;
  }

  enabledThisFrame() {
    const d = this.emitter.data;
    return !this.disposed && d && d.count > 0 && rendererEnabled(this.emitter, this.desc);
  }

  hide() { for (const o of this.objects) o.visible = false; this.stats.drawn = 0; }

  /**
   * Places the (otherwise unused) object transform at the centre of the live particles, so three.js sorts this
   * renderer's translucent draws against the other emitters and the host scene's transparent objects by distance
   * (UE sorts translucent primitives by their bounds). The shaders ignore the model matrix.
   */
  updateSortCenter() {
    const a = this.aPos, n = this.emitter.data?.count ?? 0;
    if (!a || !n || !this.objects.length || !a.c[0]) return;
    const P = a.c, step = Math.max(1, Math.floor(n / 16));
    let x = 0, y = 0, z = 0, k = 0;
    for (let i = 0; i < n; i += step) { x += P[0][i]; y += P[1][i]; z += P[2][i]; k++; }
    if (!(k > 0) || !Number.isFinite(x + y + z)) return;
    const w = this.frame.point(this._sortW ?? (this._sortW = new Float64Array(3)), 0, x / k, y / k, z / k);
    for (const o of this.objects) {
      const e = o.matrix.elements, ew = o.matrixWorld.elements;
      e[12] = ew[12] = w[0] * 0.01; e[13] = ew[13] = w[2] * 0.01; e[14] = ew[14] = w[1] * 0.01;
    }
  }

  dispose() {
    this.disposed = true;
    for (const o of this.objects) { o.removeFromParent(); o.geometry?.dispose?.(); }
    for (const m of this.materials) this.ctx.materials.release(m);
    this.objects.length = 0;
    this.materials.length = 0;
  }
}

/** Growable scratch typed arrays (no per-frame allocation once warmed up). */
export class Scratch {
  constructor() { this.arrays = Object.create(null); }
  f32(name, n) { let a = this.arrays[name]; if (!a || a.length < n) a = this.arrays[name] = new Float32Array(Math.max(64, 2 ** Math.ceil(Math.log2(Math.max(n, 1))))); return a; }
  f64(name, n) { let a = this.arrays[name]; if (!a || a.length < n) a = this.arrays[name] = new Float64Array(Math.max(64, 2 ** Math.ceil(Math.log2(Math.max(n, 1))))); return a; }
  u32(name, n) { let a = this.arrays[name]; if (!a || a.length < n) a = this.arrays[name] = new Uint32Array(Math.max(64, 2 ** Math.ceil(Math.log2(Math.max(n, 1))))); return a; }
  i32(name, n) { let a = this.arrays[name]; if (!a || a.length < n) a = this.arrays[name] = new Int32Array(Math.max(64, 2 ** Math.ceil(Math.log2(Math.max(n, 1))))); return a; }
}

const _hist = new Uint32Array(256);

/**
 * Visibility, sort and budget pass shared by sprites and meshes (FNiagaraRenderer::SortAndCullIndices).
 * `pos` = UE world positions (xyz per particle), `vis` optional Uint8Array (0 = culled before this pass).
 * Distance culling keeps particles with min ≤ |P - camera| ≤ max. Sorting uses the UE keys (ViewDepth /
 * ViewDistance back to front, Custom asc/desc on `custom`). Over budget, the sorted order keeps its tail
 * (the nearest, drawn last) and the unsorted order its head. Returns the drawn count; indices in
 * `scratch.i32("order")`.
 */
export function cullSortBudget(n, pos, vis, o, scratch, stats) {
  const order = scratch.i32("order", n);
  const cam = o.camera;
  let m = 0;
  const cull = o.cullDistance;
  const min2 = cull ? cull[0] * cull[0] : 0, max2 = cull ? cull[1] * cull[1] : 0;
  for (let i = 0; i < n; i++) {
    if (vis && !vis[i]) continue;
    if (cull) {
      const dx = pos[3 * i] - cam.origin[0], dy = pos[3 * i + 1] - cam.origin[1], dz = pos[3 * i + 2] - cam.origin[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < min2 || d2 > max2) continue;
    }
    order[m++] = i;
  }
  stats.culled = n - m;
  stats.sorted = false;
  if (o.sort && o.sortMode !== SortMode.None && m > 1) {
    const keys = scratch.u32("keys", m), tk = scratch.u32("tkeys", m), ti = scratch.i32("tidx", m);
    const custom = o.custom;
    for (let k = 0; k < m; k++) {
      const i = order[k];
      keys[k] = particleSortKey(o.sortMode, pos[3 * i], pos[3 * i + 1], pos[3 * i + 2], cam.origin, cam.forward, custom ? custom[i] : 0);
    }
    radixSortU32(keys, order, m, tk, ti, _hist);
    stats.sorted = true;
  }
  const budget = o.budget ?? Infinity;
  if (m > budget) {
    stats.dropped = m - budget;
    if (stats.sorted) order.copyWithin(0, m - budget, m);
    m = budget;
  } else stats.dropped = 0;
  return m;
}
