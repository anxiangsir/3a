/**
 * NiagaraRenderers.js — draws emulated Niagara emitters with UE5.0 renderer semantics (3a.js, three.js r186).
 *
 * =============================================================================================
 *  API
 * =============================================================================================
 *
 *   import { NiagaraRenderers, NiagaraSceneCapture } from ".../niagara/NiagaraRenderers.js";
 *
 *   const nr = new NiagaraRenderers({
 *     renderer,                     // THREE.WebGLRenderer (drawing-buffer size, scene capture)
 *     scene,                        // nr.root (THREE.Group) is added here
 *     assetsBaseUrl: "/vfx2/",      // wukong-all extract/artifacts/vfx2 served over HTTP (materials/, meshes/, vat/)
 *     source,                       // or a pack source (NiagaraPack.js contract: recipe(key), url(rel)) instead
 *     budgets: { sprites: 65536, ... },   // optional, see DEFAULT_BUDGETS
 *     lights: 8,                    // THREE.PointLights in the pool (brightest N Niagara lights)
 *     renderOrderBase: 0,           // added to every translucent draw's SortOrderHint
 *   });
 *
 *   // Register one emulated emitter (the emulator's object, see "Particle data contract" below). Every
 *   // raw `renderers[]` entry (sprite | mesh | ribbon | light | decal | component) becomes a renderer;
 *   // assets (recipes, textures, meshes, VAT) load asynchronously and the renderer draws once ready.
 *   const handle = nr.addEmitter(emitter);          // or nr.addEmitter(emitter, rawRenderers)
 *   await handle.ready;                            // optional: all materials / meshes resolved
 *
 *   // Per frame, after the emulator ticked and before renderer.render(scene, camera):
 *   nr.update(camera, { time });                    // time = seconds (material panners / flicker)
 *
 *   handle.dispose();                              // remove one emitter's renderers
 *   nr.dispose();                                  // everything (materials, textures, lights, buffers)
 *
 *  Scene hooks
 *   nr.setSceneDepth(depthTexture, camera)  — opaque scene depth (THREE.DepthTexture) for soft particles
 *                                             (DepthFade), decals (required) and camera-depth logic. Same
 *                                             camera as the frame; size may differ from the screen.
 *   nr.setScreenCopy(colorTexture)          — copy of the scene colour behind the particles, sampled by
 *                                             distortion / refraction materials (UV + view normal × (IOR-1)).
 *   nr.setLighting({ ambient, sunDirection, sunColor }) — lit (DefaultLit / Subsurface / TwoSidedFoliage)
 *                                             materials: ambient + main directional light (three world
 *                                             direction towards the light) + the Niagara light pool.
 *   NiagaraSceneCapture (NiagaraRenderDecal.js) renders the scene without `nr.root` into colour + depth:
 *     const cap = new NiagaraSceneCapture(renderer);
 *     cap.capture(scene, camera, nr.root); nr.setSceneDepth(cap.depthTexture, camera); nr.setScreenCopy(cap.colorTexture);
 *   Output is linear HDR (no clamping); tone mapping + bloom belong to the post chain. When drawing straight
 *   to the canvas the materials apply three's tone mapping / output colour space like built-in materials.
 *
 *  Draw order: opaque / masked materials write depth and draw in the opaque pass. Every translucent draw is a
 *  transparent three.js object with renderOrder = renderOrderBase + the renderer's SortOrderHint and its object
 *  position at the centre of its live particles, so three.js sorts it back to front against the other emitters and
 *  the host scene's transparent objects of the same renderOrder (UE: translucency sort priority, then distance).
 *  Hosts that want all VFX above their own transparent content pass a positive renderOrderBase.
 *  nr.needs() -> {depth, color}: whether a registered emitter with live particles samples scene depth / colour.
 *
 *  Budgets (per frame; counters reset in update): sprites, meshes, ribbonVertices, decals, vatInstances, plus
 *  per-renderer caps (`spritesPerRenderer` …). A renderer over budget keeps its nearest particles when
 *  sorted (back-to-front order keeps the tail) and its first ones otherwise; drops are counted in
 *  `nr.stats()`. Lights: the pool keeps the brightest N (peak colour × radius²).
 *
 *  Particle data contract (emulator → renderers):
 *   emitter.data = { count, floatComponents: Float32Array[], intComponents: Int32Array[], halfComponents: Float32Array[] }
 *   emitter.layout = particleDataSet.variables (array / Map / object; names without "Particles.")
 *   emitter.localSpace + emitter.ownerToWorld (THREE.Matrix4, UE local cm → three.js world m); world-space
 *     positions are UE world cm and map to three.js as (X, Z, Y) / 100.
 *   emitter.getParameter(name) → number | number[] | undefined   (User.* / System.* / Emitter.* / <Emitter>.*)
 *   emitter.renderers = raw renderers[] (unchanged); component renderers also need the PointLightComponent
 *     template: `emitter.otherExports` (raw system otherExports) or `renderer.template`.
 *   Renderers read the arrays every frame (no copies); swap `emitter.data` freely between frames.
 */
import * as THREE from "three";
import { UECamera } from "./NiagaraRenderCommon.js";
import { NiagaraAssets } from "./NiagaraRenderAssets.js";
import { NiagaraMaterials, MAX_SHADER_LIGHTS } from "./NiagaraMaterial.js";
import "./NiagaraMaterialFamilies.js";
import { NiagaraSpriteRenderer } from "./NiagaraRenderSprite.js";
import { NiagaraMeshRenderer } from "./NiagaraRenderMesh.js";
import { NiagaraRibbonRenderer } from "./NiagaraRenderRibbon.js";
import { NiagaraLightRenderer, NiagaraComponentRenderer, NiagaraLightPool } from "./NiagaraRenderLight.js";
import { NiagaraDecalRenderer, NiagaraSceneCapture } from "./NiagaraRenderDecal.js";

export { NiagaraSceneCapture, NiagaraMaterials, NiagaraAssets };

export const DEFAULT_BUDGETS = Object.freeze({
  sprites: 65536, spritesPerRenderer: 16384,
  meshes: 16384, meshesPerRenderer: 4096,
  ribbonVertices: 262144, ribbonVerticesPerRenderer: 65536,
  decals: 1024, decalsPerRenderer: 256,
  vatInstances: 64, vatInstancesPerRenderer: 32, vatPointsPerRenderer: 600000,
});

const KINDS = {
  sprite: NiagaraSpriteRenderer,
  mesh: NiagaraMeshRenderer,
  ribbon: NiagaraRibbonRenderer,
  light: NiagaraLightRenderer,
  decal: NiagaraDecalRenderer,
  component: NiagaraComponentRenderer,
};

export class NiagaraRenderers {
  constructor({ renderer = null, scene = null, assetsBaseUrl = "", source = null, assets = null, budgets = {}, lights = 8, renderOrderBase = 0, fetch: fetchFn } = {}) {
    this.renderer = renderer;
    this.root = new THREE.Group();
    this.root.name = "NiagaraRenderers";
    this.root.matrixAutoUpdate = false;
    scene?.add(this.root);
    this.assets = assets ?? new NiagaraAssets({ baseUrl: assetsBaseUrl, source, fetch: fetchFn });
    this.materials = new NiagaraMaterials(this.assets);
    this.camera = new UECamera();
    this.budgets = { ...DEFAULT_BUDGETS, ...budgets };
    this.used = Object.create(null);
    this.lightPool = new NiagaraLightPool(this.root, this.materials.globals, lights, MAX_SHADER_LIGHTS);
    this.handles = new Set();
    this.unsupported = Object.create(null);
    this._time = 0;
    this._size = new THREE.Vector2();
    this._vat = null;
    this._vatPoints = new Map();
    this._vatTextures = new Map();
    const self = this;
    this.ctx = {
      root: this.root, materials: this.materials, assets: this.assets, camera: this.camera, lightPool: this.lightPool,
      renderOrderBase, budgets: this.budgets,
      budgetLeft(name) { return Math.max(0, (self.budgets[name] ?? Infinity) - (self.used[name] ?? 0)); },
      consumeBudget(name, n) { self.used[name] = (self.used[name] ?? 0) + n; },
      hasSceneDepth() { return self.materials.globals.uDepthParams.value.w > 0.5; },
      vatFor: (meshKey) => this._vatFor(meshKey),
      vatPoints: (asset) => this._vatPointsFor(asset),
      vatTexture: (tex) => this._vatTextureFor(tex),
    };
  }

  /** Registers an emitter; returns { renderers, ready, dispose() }. */
  addEmitter(emitter, rawRenderers = emitter.renderers ?? []) {
    const renderers = [];
    for (const desc of rawRenderers) {
      if (!desc) continue;
      const Cls = KINDS[desc.kind];
      if (!Cls) { this.unsupported[desc.kind] = (this.unsupported[desc.kind] ?? 0) + 1; continue; }
      renderers.push(new Cls(emitter, desc, this.ctx));
    }
    const handle = {
      emitter, renderers,
      ready: Promise.all(renderers.map((r) => r.ready)).then(() => handle),
      dispose: () => { for (const r of renderers) r.dispose(); renderers.length = 0; this.handles.delete(handle); },
    };
    this.handles.add(handle);
    return handle;
  }

  removeEmitter(handle) { handle?.dispose(); }

  setSceneDepth(depthTexture, camera) {
    const g = this.materials.globals;
    g.uSceneDepth.value = depthTexture ?? null;
    g.uDepthParams.value.set(camera?.near ?? 0.1, camera?.far ?? 1000, camera?.isOrthographicCamera ? 0 : 1, depthTexture ? 1 : 0);
  }

  setScreenCopy(colorTexture) {
    const g = this.materials.globals;
    g.uSceneColor.value = colorTexture ?? null;
    g.uHasSceneColor.value = colorTexture ? 1 : 0;
  }

  setLighting({ ambient, sunDirection, sunColor } = {}) {
    const g = this.materials.globals;
    if (ambient) g.uAmbient.value.copy(ambient.isColor ? ambient : new THREE.Color(...ambient));
    if (sunDirection) g.uSunDir.value.copy(sunDirection.isVector3 ? sunDirection : new THREE.Vector3(...sunDirection)).normalize();
    if (sunColor) g.uSunColor.value.copy(sunColor.isColor ? sunColor : new THREE.Color(...sunColor));
  }

  /** Per-frame update: camera, shared uniforms, budgets, every renderer, light pool. */
  update(camera, { time, dt = 1 / 60 } = {}) {
    this._time = time ?? this._time + dt;
    const g = this.materials.globals;
    g.uTime.value = this._time;
    this.camera.update(camera);
    if (this.renderer) this.renderer.getDrawingBufferSize(this._size);
    else this._size.set(globalThis.innerWidth ?? 1, globalThis.innerHeight ?? 1);
    g.uViewport.value.set(this._size.x, this._size.y, 1 / Math.max(1, this._size.x), 1 / Math.max(1, this._size.y));
    if (g.uSceneDepth.value) g.uDepthParams.value.set(camera.near, camera.far, camera.isOrthographicCamera ? 0 : 1, 1);
    const tanHalf = Math.tan(((camera.fov ?? 50) * Math.PI) / 360);
    g.uDistortion.value.set(1 / tanHalf, 1 / (camera.aspect ?? 1), g.uDistortion.value.z, 0);
    g.uInvProj.value.copy(camera.projectionMatrixInverse);
    g.uCamWorld.value.copy(camera.matrixWorld);
    for (const k in this.used) this.used[k] = 0;
    this.lightPool.begin();
    let draws = 0;
    for (const h of this.handles) for (const r of h.renderers) {
      r.update();
      if (r.stats.drawn > 0) r.updateSortCenter?.();
      for (const o of r.objects) if (o.visible) draws++;
    }
    this.drawCalls = draws;
    this.lightPool.end();
  }

  /**
   * Scene hooks the registered emitters with live particles sample: {depth, color}. Hosts capture the opaque scene
   * (NiagaraSceneCapture or their own pre-pass) only while one of them is true.
   */
  needs(out = { depth: false, color: false }) {
    out.depth = out.color = false;
    for (const h of this.handles) {
      if (!(h.emitter.data?.count > 0)) continue;
      for (const r of h.renderers) for (const m of r.materials) {
        const u = m.userData.niagara;
        if (u?.usesSceneDepth) out.depth = true;
        if (u?.usesSceneColor) out.color = true;
      }
      if (out.depth && out.color) break;
    }
    return out;
  }

  /** Distortion strength multiplier (default 1). */
  setDistortionScale(s) { this.materials.globals.uDistortion.value.z = s; }

  stats() {
    const out = { renderers: 0, drawCalls: this.drawCalls ?? 0, drawn: {}, dropped: {}, culled: 0, lights: { ...this.lightPool.stats }, materials: this.materials.stats.built, templates: { ...this.materials.stats.templates }, unsupported: { ...this.unsupported } };
    for (const h of this.handles) for (const r of h.renderers) {
      out.renderers++;
      out.drawn[r.kind] = (out.drawn[r.kind] ?? 0) + r.stats.drawn;
      out.dropped[r.kind] = (out.dropped[r.kind] ?? 0) + r.stats.dropped;
      out.culled += r.stats.culled;
    }
    return out;
  }

  // -------------------------------------------------------------------------------------------
  // VAT

  async _vatIndex() {
    if (!this._vat) {
      this._vat = this.assets.vatIndex().then((doc) => {
        const byMesh = new Map();
        const playOf = (a) => {
          const p = Object.values(a.playback ?? {})[0] ?? {};
          return { fps: p["Houdini FPS"] || a.fps || 30, speed: p["Playback Speed"] ?? 1, displayFrame: p["Display Frame"] ?? 0, maxFrames: p["Max Frame Count"] ?? 0 };
        };
        for (const a of doc.assets ?? []) for (const m of a.meshes ?? []) byMesh.set(m.key, { baked: true, asset: a, ...playOf(a) });
        for (const a of doc.gaps ?? []) {
          const key = a.textures?.pos?.[0];
          const info = key ? doc.textures?.[key] : null;
          if (!info) continue;
          const pl = playOf(a);
          for (const m of a.meshes ?? []) if (!byMesh.has(m.key)) byMesh.set(m.key, { baked: false, asset: a, posTexture: info, frames: pl.maxFrames || 0, ...pl });
        }
        return byMesh;
      }).catch(() => new Map());
    }
    return this._vat;
  }

  async _vatFor(meshKey) { return (await this._vatIndex()).get(meshKey) ?? null; }

  /** Baked point cloud (RGBA16F per point) → DataTexture, 1024 points per row. */
  _vatPointsFor(asset) {
    let p = this._vatPoints.get(asset.id);
    if (!p) {
      p = this.assets.vatBin(asset.file).then((u16) => {
        const W = 1024, n = u16.length / 4, H = Math.max(1, Math.ceil(n / W));
        const data = new Uint16Array(W * H * 4);
        data.set(u16);
        const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.HalfFloatType);
        t.minFilter = t.magFilter = THREE.NearestFilter;
        t.needsUpdate = true;
        return { texture: t, width: W, height: H, points: n };
      }).catch((e) => { console.warn("[niagara] VAT", asset.id, e); return null; });
      this._vatPoints.set(asset.id, p);
    }
    return p;
  }

  /** Raw VAT texture (vat/tex/*.bin, RGBA16F rows from the top image row). */
  _vatTextureFor(info) {
    let p = this._vatTextures.get(info.file);
    if (!p) {
      p = this.assets.vatBin(info.file).then((u16) => {
        const [w, h] = info.size;
        const t = new THREE.DataTexture(u16.subarray(0, w * h * 4), w, h, THREE.RGBAFormat, THREE.HalfFloatType);
        t.minFilter = t.magFilter = THREE.NearestFilter;
        t.wrapT = THREE.RepeatWrapping;
        t.needsUpdate = true;
        return { texture: t, width: w, height: h };
      }).catch(() => null);
      this._vatTextures.set(info.file, p);
    }
    return p;
  }

  dispose() {
    for (const h of [...this.handles]) h.dispose();
    this.lightPool.dispose();
    this.materials.dispose();
    this.assets.dispose();
    for (const p of [...this._vatPoints.values(), ...this._vatTextures.values()]) p.then((x) => x?.texture.dispose());
    this.root.removeFromParent();
  }
}
