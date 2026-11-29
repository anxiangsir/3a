/**
 * NiagaraVfx.js — the one object a three.js game creates to play emulated Niagara systems (Black Myth: Wukong cooked
 * data): library + emulator world + data interfaces + three.js world adapter + renderers behind one facade.
 *
 *   import { NiagaraVfx } from ".../niagara/NiagaraVfx.js";
 *   const vfx = new NiagaraVfx({
 *     renderer, scene,                 // THREE.WebGLRenderer + the host scene (the Niagara root group is added to it)
 *     source,                          // pack source (NiagaraPack.js createPackSource / createArtifactSource, or
 *                                      // createLocalArtifactSource(url) below over the unpacked artifacts)
 *     collision,                       // optional arena collision: 3a CollisionWorld, {raycastUE}, THREE.Mesh, … (NiagaraThreeWorld.js)
 *     gdfUrl, originUE,                // optional baked global distance field + the UE position of the three.js origin
 *     budgets: { systems: 96, sprites, meshes, ribbonVertices, decals, … },   // NiagaraRenderers DEFAULT_BUDGETS + live systems
 *     lights: 8,                       // Niagara light pool size
 *     scalability: { spawnCountScale, maxParticlesPerEmitter, maxParticlesPerSystem },   // NiagaraWorld
 *     seed, qualityLevel: 3, backend: "js",
 *     renderOrderBase: 0,              // see "Draw order"
 *     capture: "auto",                 // "auto": capture the opaque scene only while a live system samples it;
 *                                      // false: never (the host calls setSceneTextures itself)
 *   });
 *   await vfx.preload(keys, { onProgress });     // bundles, raw systems, VM / GPU kernels, recipes, textures, meshes
 *   vfx.has(key) -> boolean                      // "/Game/…/NG_X" (an ".NG_X" object suffix and aliases are resolved);
 *                                                // answers from the index, so await vfx.ready (or preload) first
 *   const fx = vfx.spawn(key, {
 *     attach,          // () => ({matrix: Float64Array(16) UE row-vector local->world cm, velocity?: [x, y, z] cm/s})
 *                      // or a THREE.Object3D (bone, socket node, any scene object)
 *     transform,       // {position: [cm], rotation: [qx, qy, qz, qw], scale: [x, y, z]} UE world when not attached;
 *                      // with `attach` it is the offset in the attach target's space (PlayNiagara Location /
 *                      // Rotation offset, Scale)
 *     userParameters,  // {"User.X": number | boolean | number[]}
 *     userObjects,     // {"User.GS_EfxSelfSkeletalMesh": THREE.SkinnedMesh | Object3D holding one | SkeletalMeshSource}
 *     skeletalMesh,    // mesh for AttachParent / unbound skeletal-mesh DIs (default: the SkinnedMesh `attach` belongs to)
 *     seed, warmup,
 *   }) -> handle | null   // synchronous. null: unknown key (index loaded) or over the systems budget.
 *                         // A system that is not loaded yet loads in the background and starts when ready; the handle
 *                         // is usable at once and commands issued before the start are applied in order.
 *   fx.setUserParameter(name, value); fx.setUserObject(name, obj);
 *   fx.setAttach(fnOrObject3DOrNull, { transform }?)   // null = detach and keep the current world transform; a new
 *                                                      // target starts with an identity offset unless given
 *   fx.setTransform(t); fx.setScale([x, y, z]);        // world transform, or the offset while attached
 *   fx.deactivate();   // stop spawning, finish naturally       fx.kill();   // remove now
 *   fx.complete, fx.started, fx.paused (rw), fx.timeDilation (rw), fx.key, fx.onComplete (callback(handle)), fx.system
 *
 *   vfx.update(dt, camera);            // once per frame before renderer.render(scene, camera)
 *   vfx.setCollectionParameter(name, value, type?)   // "NPC.<Collection>.<Name>" for every system
 *   vfx.skeletalMeshSource(skinnedMesh, { sockets })  // cached per mesh; pass it as a user object / skeletalMesh
 *   vfx.setCollision(c); await vfx.loadGdf(url); vfx.setLighting({ambient, sunDirection, sunColor} | null /* auto *\/)
 *   vfx.setSceneTextures({ depthTexture, colorTexture } | null)   // host-owned depth pre-pass / screen copy
 *   vfx.stats() -> { systems, emitters, particles, tickMs, renderMs, captureMs, updateMs, drawCalls, drawn, dropped,
 *                    droppedSystems, pending, lights, capture: {depth, color, diDepth}, loaded, failures }
 *   vfx.dispose();
 *
 * Per frame (update): start the handles whose assets arrived -> scene capture when needed (depth for soft particles,
 * decals and depth-collision shaders; a screen copy for distortion) -> camera into the UE frame -> world.tick ->
 * completed systems release their renderers and fire onComplete -> lighting (ambient + main directional light of the
 * scene, refreshed every 30 frames) -> renderers.update.
 *
 * Draw order: opaque / masked VFX materials go through the opaque pass with depth writes. Translucent ones are
 * transparent three.js objects with renderOrder = renderOrderBase + the Niagara renderer's SortOrderHint, positioned
 * at the centre of their particles, so three.js sorts them back to front together with the host scene's transparent
 * objects of the same renderOrder. Convention: host transparent content keeps renderOrder 0 (water, glass, hair cards
 * sort with the VFX by distance); UI-like overlays use a renderOrder above renderOrderBase + 100; pass a positive
 * renderOrderBase to draw every VFX after the host's transparent content.
 *
 * Space: everything the game hands in is either three.js objects or UE values (cm, Z up; NiagaraSpace.js converts).
 */
import { NiagaraWorld } from "./NiagaraWorld.js";
import { NiagaraLibrary } from "./NiagaraLibrary.js";
import { DataDataInterfaces } from "./di/DataDIs.js";
import { GridDataInterfaces } from "./di/DataGridDIs.js";
import { DIDataLibrary } from "./di/DIDataLibrary.js";
import { WorldDataInterfaces, bindWorldResourceTable } from "./di/WorldDIs.js";
import { mulMatrix } from "./di/WorldMath.js";
import { composeUE, decomposeUE } from "./NiagaraParams.js";
import { NiagaraThreeWorld, sceneLighting } from "./NiagaraThreeWorld.js";
import { ueMatrixFromObject3D, ueCameraFromThree } from "./NiagaraSpace.js";

const now = () => performance.now();
const IDENTITY_T = Object.freeze({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

/** "/Game/A/NG_X.NG_X" -> "/Game/A/NG_X". */
export function normalizeSystemKey(key) {
  if (typeof key !== "string") return key;
  const slash = key.lastIndexOf("/"), dot = key.indexOf(".", slash + 1);
  return dot > 0 ? key.slice(0, dot) : key;
}

/**
 * Pack-source interface (contract of NiagaraPack.js) over the unpacked extract/artifacts/vfx2 directory served at
 * `baseUrl`: libraryFetch(rel, kind), recipe(key), url(rel), index(), has(key), preload(keys).
 */
export function createLocalArtifactSource(baseUrl, { fetchImpl } = {}) {
  const base = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
  const f = fetchImpl ?? ((u) => fetch(u));
  const url = (rel) => {
    if (rel === "tex/textures.json") return base + "materials/textures.json";
    if (rel.startsWith("tex/")) return base + "materials/" + rel;
    if (rel.startsWith("gdf/")) return base + "diworld/" + rel.slice(4);
    return base + rel;
  };
  const recipes = new Map();
  let index = null, systems = null;
  return {
    kind: "artifacts",
    url,
    async libraryFetch(rel, kind) {
      const r = await f(base + rel);
      if (!r.ok) throw new Error(`${r.status} ${base + rel}`);
      return kind === "json" ? r.json() : new Uint8Array(await r.arrayBuffer());
    },
    recipe(key) {
      let p = recipes.get(key);
      if (!p) {
        p = f(base + "materials/recipes/" + key.replace(/^\/+/, "").split("/").join("__") + ".json").then((r) => (r.ok ? r.json() : null)).catch(() => null);
        recipes.set(key, p);
      }
      return p;
    },
    index() {
      index ??= f(base + "raw/index.json").then((r) => { if (!r.ok) throw new Error(`${r.status} raw/index.json`); return r.json(); }).then((raw) => {
        const out = {};
        for (const [key, e] of Object.entries(raw.systems ?? {})) {
          out[key] = { stem: String(e.file ?? "").replace(/\.json$/, ""), bytes: e.bytes, emitters: e.emitters, gpuEmitters: e.gpuEmitters, renderersByKind: e.renderersByKind, sources: [e.source] };
        }
        for (const [alias, key] of Object.entries(raw.aliases ?? {})) if (out[key]) (out[key].aliases ??= []).push(alias);
        systems = out;
        return { systems: out };
      });
      return index;
    },
    has(key) { return !!systems?.[key]; },
    async preload() {},
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Handle

export class NiagaraVfxHandle {
  constructor(vfx, key, opts) {
    this.vfx = vfx;
    this.key = key;
    this.system = null;
    this.started = false;
    this.complete = false;
    this.error = null;
    this.onComplete = opts.onComplete ?? null;
    this.paused = false;
    this.timeDilation = 1;
    this._opts = opts;
    this._queue = [];
    this._renderHandles = [];
    this._attachFn = null;
    this._attachObject = null;
    this._t = { ...IDENTITY_T };
    this._local = new Float64Array(16);
    this._hasLocal = false;
    this._out = { matrix: new Float64Array(16), velocity: null };
    this._skeletalMesh = opts.skeletalMesh ?? null;
    this._setAttach(opts.attach ?? null);
    this._setT(opts.transform ?? IDENTITY_T);
  }

  // -- transform ----------------------------------------------------------------------------------------------

  _setT(t) {
    this._t = { position: [...(t.position ?? [0, 0, 0])], rotation: [...(t.rotation ?? [0, 0, 0, 1])], scale: [...(t.scale ?? [1, 1, 1])] };
    composeUE(this._t.position, this._t.rotation, this._t.scale, this._local);
    const p = this._t.position, q = this._t.rotation, s = this._t.scale;
    this._hasLocal = !!(p[0] || p[1] || p[2] || q[0] || q[1] || q[2] || q[3] !== 1 || s[0] !== 1 || s[1] !== 1 || s[2] !== 1);
  }

  _setAttach(a) {
    this._attachObject = null;
    if (!a) this._attachFn = null;
    else if (typeof a === "function") this._attachFn = a;
    else if (a.isObject3D) {
      const rec = { matrix: new Float64Array(16) };
      this._attachObject = a;
      this._attachFn = () => { ueMatrixFromObject3D(a, rec.matrix); return rec; };
    } else if (a.getUEMatrix) this._attachFn = () => a.getUEMatrix();
    else if (a.matrix) this._attachFn = () => a;
    else throw new Error("NiagaraVfx: attach must be a function, a THREE.Object3D or null");
  }

  /** Owner matrix provider handed to the emulator (called every tick). */
  _owner() {
    const out = this._out;
    if (this._attachFn) {
      const a = this._attachFn();
      const m = a?.matrix ?? a;
      if (m) {
        if (this._hasLocal) mulMatrix(this._local, m, out.matrix); else out.matrix.set(m);
      }
      out.velocity = a?.velocity ?? null;
    } else {
      out.matrix.set(this._local);
      out.velocity = null;
    }
    return out;
  }

  setTransform(t) { this._setT({ ...this._t, ...t }); return this; }
  setScale(s) { this._setT({ ...this._t, scale: typeof s === "number" ? [s, s, s] : s }); return this; }

  setAttach(a, { transform = null } = {}) {
    if (!a) {
      if (this._attachFn) {
        const world = decomposeUE(this._owner().matrix);
        this._setAttach(null);
        this._setT(world);
      }
      return this;
    }
    this._setAttach(a);
    this._setT(transform ?? IDENTITY_T);
    return this;
  }

  // -- parameters ---------------------------------------------------------------------------------------------

  _do(fn) {
    if (this.complete) return this;
    if (this.system) fn(this.system); else this._queue.push(fn);
    return this;
  }

  setUserParameter(name, value) { return this._do((s) => s.setUserParameter(name, value)); }
  setUserObject(name, obj) { return this._do((s) => s.setUserObject(name, this.vfx._userObject(obj))); }

  // -- lifecycle ----------------------------------------------------------------------------------------------

  deactivate() { return this._do((s) => s.deactivate()); }

  kill() {
    if (this.complete) return;
    if (this.system) this.vfx.world.release(this.system);
    this._finish("killed");
  }

  get age() { return this.system ? this.system.age : 0; }

  _start(asset) {
    const vfx = this.vfx, o = this._opts;
    const info = { attachObject: () => this._attachObject, skeletalMesh: () => this._skeletalMesh };
    const userObjects = {};
    for (const [k, v] of Object.entries(o.userObjects ?? {})) userObjects[k.startsWith("User.") ? k : "User." + k] = vfx._userObject(v);
    vfx.three.spawning = info;
    let sys;
    try {
      sys = vfx.world.spawnSync(asset, {
        attachTo: () => this._owner(), userParameters: o.userParameters, userObjects, seed: o.seed, warmup: o.warmup, autoRelease: true,
      });
    } finally {
      vfx.three.spawning = null;
    }
    vfx.three.bindSystem(sys, info);
    this.system = sys;
    this.started = true;
    // per-handle pause / time dilation: the world ticks every system with its own dt
    const tick = sys.tick.bind(sys);
    sys.tick = (dt, frame) => {
      if (this.paused) return;
      const k = this.timeDilation;
      if (k === 1) tick(dt, frame);
      else if (k > 0) tick(dt * k, { ...frame, deltaTime: dt * k });
    };
    if (vfx.renderers) for (const em of sys.emitters) if (em) this._renderHandles.push(vfx.renderers.addEmitter(em));
    const q = this._queue;
    this._queue = [];
    for (const fn of q) fn(sys);
  }

  _finish(reason) {
    if (this.complete) return;
    this.complete = true;
    this.completionReason = reason ?? this.system?.completionReason ?? null;
    for (const h of this._renderHandles) h.dispose();
    this._renderHandles.length = 0;
    if (this.system) this.vfx.three.unbindSystem(this.system);
    this._queue.length = 0;
    this.vfx._handles.delete(this);
    const cb = this.onComplete;
    if (cb) { try { cb(this); } catch (err) { console.error("[niagara] onComplete", err); } }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Facade

export class NiagaraVfx {
  constructor({
    renderer = null, scene = null, source, collision = null, gdfUrl = null, originUE = [0, 0, 0], budgets = {}, lights = 8,
    scalability = {}, seed = 1, qualityLevel = 3, backend = "js", renderOrderBase = 0, capture = "auto", maxDeltaTime = 0.1,
    world = null, library = null, renderers = undefined, three = null,
  } = {}) {
    if (!source && !(world && library)) throw new Error("NiagaraVfx: source required");
    if (backend !== "js") console.warn(`[niagara] backend "${backend}" is not available, using "js"`);
    this.backend = "js";
    this.renderer = renderer;
    this.scene = scene;
    this.source = source ?? null;
    this.budgets = { systems: 96, ...budgets };
    this.capture = capture;
    this.maxDeltaTime = maxDeltaTime;
    this.three = three ?? new NiagaraThreeWorld({ renderer, source, originUE });
    this.library = library ?? new NiagaraLibrary({
      fetch: (rel, kind) => source.libraryFetch(rel, kind),
      diData: source.url ? new DIDataLibrary({ baseUrl: source.url("didata/") }) : null,
    });
    this.world = world ?? new NiagaraWorld({
      library: this.library,
      dataInterfaces: { ...DataDataInterfaces, ...GridDataInterfaces, ...WorldDataInterfaces },
      worldAdapter: this.three.adapter, resourceTableBinder: bindWorldResourceTable,
      scalability, qualityLevel, seed,
    });
    this.renderers = renderers !== undefined ? renderers : null;
    this._rendererOpts = renderers === undefined && renderer ? { renderer, scene, source, budgets, lights: typeof lights === "number" ? lights : lights?.pool ?? 8, renderOrderBase } : null;
    this._renderersReady = null;
    this._handles = new Set();
    this._loads = new Map(); // key -> Promise<asset>
    this._assets = new Map(); // key -> asset (ready to spawnSync)
    this._startQueue = [];
    this._systems = null;
    this._alias = new Map();
    this._cap = null;
    this._hostTextures = null;
    this._lighting = null;
    this._autoLight = {};
    this._frame = 0;
    this._needs = { depth: false, color: false };
    this._size = [1920, 1080];
    this._stats = { tickMs: 0, renderMs: 0, captureMs: 0, updateMs: 0, droppedSystems: 0, spawned: 0, completed: 0, capture: { depth: false, color: false, diDepth: false } };
    this.failures = [];
    this.disposed = false;
    if (collision) this.three.setCollision(collision);
    this.gdfReady = gdfUrl ? this.three.loadGdf(gdfUrl).catch((err) => { this.failures.push({ kind: "gdf", error: String(err?.message || err) }); return null; }) : null;
    this.ready = this._init();
  }

  async _init() {
    if (this._rendererOpts) {
      // the renderers pull in the three.js loaders: imported on demand so headless hosts (tests, tools) stay light
      this._renderersReady = import("./NiagaraRenderers.js").then((m) => {
        if (this.disposed) return;
        this._renderMod = m;
        this.renderers = new m.NiagaraRenderers(this._rendererOpts);
      });
      await this._renderersReady;
    }
    if (this.source?.index) {
      try {
        const idx = await this.source.index();
        this._systems = idx.systems ?? {};
        for (const [key, e] of Object.entries(this._systems)) for (const a of e.aliases ?? []) this._alias.set(a, key);
      } catch (err) {
        this.failures.push({ kind: "index", error: String(err?.message || err) });
      }
    }
    return this;
  }

  // -- keys ---------------------------------------------------------------------------------------------------

  /** Canonical system key (object suffix stripped, alias resolved). */
  resolveKey(key) {
    const k = normalizeSystemKey(key);
    return this._alias.get(k) ?? k;
  }

  has(key) {
    const k = this.resolveKey(key);
    if (this._assets.has(k)) return true;
    if (this._systems) return !!this._systems[k];
    return !!this.source?.has?.(k);
  }

  /** Index entries ({key: {stem, bytes, …}}) once `ready` resolved. */
  get systems() { return this._systems ?? {}; }

  // -- loading ------------------------------------------------------------------------------------------------

  _load(key) {
    let p = this._loads.get(key);
    if (!p) {
      p = (async () => {
        await this.ready;
        const stem = this._systems?.[key]?.stem;
        const asset = await this.library.loadSystem(stem && !this.source?.kind ? key : key);
        await Promise.all([
          this.three.preloadStaticMeshes?.(asset.def),
          this._preloadRenderAssets(asset.def),
        ]);
        this._assets.set(key, asset);
        return asset;
      })();
      p.catch((err) => { this.failures.push({ kind: "load", key, error: String(err?.message || err) }); });
      this._loads.set(key, p);
    }
    return p;
  }

  /** Recipes, textures, meshes and VAT data of a raw system: its renderers are built once against an empty emitter. */
  async _preloadRenderAssets(def) {
    const nr = this.renderers;
    if (!nr) return;
    const handles = [];
    for (const e of def.emitters ?? []) {
      if (!e.found || e.enabled === false || !e.renderers?.length) continue;
      const dummy = {
        name: e.uniqueName || e.name, layout: e.particleDataSet?.variables ?? [], localSpace: !!e.localSpace,
        data: { count: 0, floatComponents: [], intComponents: [], halfComponents: [] },
        renderers: e.renderers, otherExports: def.otherExports, getParameter: () => undefined,
      };
      handles.push(nr.addEmitter(dummy));
    }
    try {
      await Promise.all(handles.map((h) => h.ready.catch(() => null)));
      await nr.assets.whenIdle?.();
    } finally {
      for (const h of handles) h.dispose();
    }
  }

  /**
   * Load everything `keys` need: pack bundles, raw systems + GPU ABIs / shaders, VM and GPU kernels (compiled now),
   * DI data, material recipes, textures, meshes, VAT. onProgress({phase, loaded, total, key}).
   */
  async preload(keys, { onProgress = null, warmup = true, concurrency = 4 } = {}) {
    await this.ready;
    const list = [...new Set((keys ?? []).map((k) => this.resolveKey(k)))].filter((k) => !this._systems || this._systems[k]);
    const total = list.length;
    if (this.source?.preload) await this.source.preload(list, { onProgress: (p) => onProgress?.({ phase: "bundles", total, ...(typeof p === "object" ? p : { loaded: p }) }) });
    let loaded = 0, next = 0;
    const failed = [];
    const run = async () => {
      while (next < list.length) {
        const key = list[next++];
        try {
          const asset = await this._load(key);
          if (warmup) {
            this.library.warmup(asset);
            await new Promise((ok) => setTimeout(ok, 0)); // kernel compilation is synchronous: let the page breathe
          }
        } catch (err) {
          failed.push(key);
        }
        onProgress?.({ phase: "systems", loaded: ++loaded, total, key });
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, total)) }, run));
    await this.renderers?.assets.whenIdle?.();
    onProgress?.({ phase: "done", loaded, total });
    return { loaded: loaded - failed.length, failed };
  }

  // -- spawning -----------------------------------------------------------------------------------------------

  _userObject(obj) {
    if (obj?.isObject3D) return this.three.skeletalMeshSource(obj) ?? obj;
    return obj;
  }

  skeletalMeshSource(mesh, opts) { return this.three.skeletalMeshSource(mesh, opts); }

  spawn(key, opts = {}) {
    if (this.disposed) return null;
    const k = this.resolveKey(key);
    if (this._systems && !this._systems[k] && !this._assets.has(k)) return null;
    if (this._handles.size >= this.budgets.systems) { this._stats.droppedSystems++; return null; }
    const h = new NiagaraVfxHandle(this, k, opts);
    this._handles.add(h);
    this._stats.spawned++;
    const asset = this._assets.get(k);
    if (asset) this._startHandle(h, asset);
    else {
      this._load(k).then(
        (a) => { if (!h.complete) this._startQueue.push([h, a]); },
        (err) => { h.error = err; h._finish("load failed"); },
      );
    }
    return h;
  }

  _startHandle(h, asset) {
    try {
      h._start(asset);
    } catch (err) {
      h.error = err;
      this.failures.push({ kind: "spawn", key: h.key, error: String(err?.stack || err) });
      h._finish("spawn failed");
    }
  }

  // -- world --------------------------------------------------------------------------------------------------

  setCollectionParameter(name, value, type) { this.world.setCollectionParameter(name, value, type); }
  setCollision(c) { return this.three.setCollision(c); }
  loadGdf(url) { return (this.gdfReady = this.three.loadGdf(url)); }

  /** Fixed lighting for lit materials; null returns to the scene's ambient + main directional light. */
  setLighting(l) {
    this._lighting = l ?? null;
    if (l && this.renderers) this.renderers.setLighting(l);
  }

  /** Host-owned opaque depth (THREE.DepthTexture) / scene colour copy; null returns to the built-in capture. */
  setSceneTextures(t) { this._hostTextures = t ?? null; }

  // -- frame --------------------------------------------------------------------------------------------------

  update(dt, camera = null) {
    if (this.disposed) return;
    const t0 = now();
    const st = this._stats;
    this._frame++;
    if (this._startQueue.length) {
      const q = this._startQueue;
      this._startQueue = [];
      for (const [h, asset] of q) if (!h.complete) this._startHandle(h, asset);
    }
    const nr = this.renderers, tw = this.three;
    tw.beginTick?.();

    // scene capture: only while something live samples it
    let tc = t0;
    if (nr && camera) {
      const needs = nr.needs(this._needs);
      const diDepth = !!tw.sceneTexturesWanted?.();
      let depthTex = null, colorTex = null;
      const host = this._hostTextures;
      if (host) { depthTex = host.depthTexture ?? null; colorTex = host.colorTexture ?? null; }
      else if (this.capture && this.scene && this.renderer && (needs.depth || needs.color || diDepth)) {
        this._cap ??= new this._renderMod.NiagaraSceneCapture(this.renderer);
        this._cap.capture(this.scene, camera, nr.root);
        depthTex = this._cap.depthTexture;
        colorTex = needs.color ? this._cap.colorTexture : null;
      }
      nr.setSceneDepth(depthTex, camera);
      nr.setScreenCopy(colorTex);
      if (diDepth && depthTex) tw.readSceneDepth(depthTex, camera);
      st.capture.depth = needs.depth; st.capture.color = needs.color; st.capture.diDepth = diDepth;
      tc = now();
      st.captureMs = tc - t0;
    }

    // simulation
    const step = Math.min(dt, this.maxDeltaTime);
    if (step > 0) {
      let frame = {};
      if (camera) {
        if (this.renderer) { const s = this.renderer.getDrawingBufferSize(this._v2 ??= { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; return this; } }); this._size[0] = s.x; this._size[1] = s.y; }
        frame = { camera: ueCameraFromThree(camera, this._size) };
      }
      this.world.tick(step, frame);
    }
    for (const h of this._handles) if (h.system?.complete) { st.completed++; h._finish(); }
    const tt = now();
    st.tickMs = tt - tc;

    // drawing
    if (nr && camera) {
      if (!this._lighting && this.scene && (this._frame % 30 === 1)) nr.setLighting(sceneLighting(this.scene, this._autoLight));
      nr.update(camera, { time: this.world.time });
      st.renderMs = now() - tt;
    }
    st.updateMs = now() - t0;
  }

  stats() {
    const w = this.world.stats, st = this._stats;
    const out = {
      systems: w.systems, emitters: w.emitters, particles: w.particles,
      tickMs: st.tickMs, renderMs: st.renderMs, captureMs: st.captureMs, updateMs: st.updateMs,
      drawCalls: 0, drawn: {}, dropped: {}, droppedSystems: st.droppedSystems, lights: null,
      handles: this._handles.size, pending: 0, spawned: st.spawned, completed: st.completed,
      capture: { ...st.capture }, loaded: this._assets.size, failures: this.failures.length + (this.library.failures?.length ?? 0),
    };
    for (const h of this._handles) if (!h.started) out.pending++;
    if (this.renderers) {
      const r = this.renderers.stats();
      out.drawCalls = r.drawCalls; out.drawn = r.drawn; out.dropped = r.dropped; out.lights = r.lights; out.culled = r.culled;
    }
    return out;
  }

  dispose() {
    if (this.disposed) return;
    for (const h of [...this._handles]) { h.onComplete = null; h.kill(); }
    this.disposed = true;
    this.world.dispose();
    this.renderers?.dispose();
    this._cap?.dispose();
    this.three.dispose?.();
    this._loads.clear();
    this._assets.clear();
  }
}
