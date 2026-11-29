/**
 * NiagaraThreeWorld.js — the three.js side of the Niagara world adapter (di/WorldAdapter.js contract) used by
 * NiagaraVfx: skeletal-mesh sources from THREE.SkinnedMesh, static DI meshes, arena collision, baked global distance
 * field, scene depth read-back for the depth-collision shaders, and the host scene's lighting.
 *
 *   const tw = new NiagaraThreeWorld({ renderer, source /* pack source, optional *\/, originUE: [x, y, z] });
 *   tw.adapter                          WorldAdapter handed to NiagaraWorld ({skeletalMesh, staticMesh, raycastUE,
 *                                       globalDistanceField, sceneTextures})
 *   tw.skeletalMeshSource(mesh, { sockets, uniformSampling })   SkeletalMeshSource of a THREE.SkinnedMesh, or of an
 *                                       Object3D holding skinned meshes (every SkinnedMesh sharing the first one's
 *                                       skeleton becomes one section); cached per mesh.
 *       sockets: [{name, bone}] | string[] | {name: Object3D}. A name resolves to the node of that name below the
 *       model (its transform relative to the parent bone becomes the socket), else to the bone itself. Nodes that
 *       hang below a bone without being part of the skeleton are added as sockets automatically.
 *   tw.setCollision(c)                  c = {raycastUE(start, end)} (used as is) | a 3a CollisionWorld / anything
 *                                       with a three-mesh-bvh `.bvh` (web metres) | {positions, indices} in UE cm |
 *                                       THREE.Mesh / BufferGeometry in web metres (a BVH is built) | null
 *   await tw.loadGdf(url)               baked B1GDF1 file (extract/tools/b1vfx_gdf_bake.mjs); positions are shifted
 *                                       by -originUE so the field lines up with the three.js world
 *   tw.bindSystem(systemInstance, info) / tw.unbindSystem(systemInstance)
 *                                       info = {attachObject, skeletalMesh}: what "the mesh of the actor the effect
 *                                       is attached to" means for this system (AttachParent / unbound User DIs)
 *   tw.sceneTexturesWanted(tick)        true when a data interface asked for scene depth during the last ticks
 *   tw.readSceneDepth(depthTexture, camera)   read the opaque scene depth back (W x H floats) for those DIs
 *   sceneLighting(scene, out?)          {ambient: THREE.Color, sunDirection: THREE.Vector3, sunColor: THREE.Color}
 *                                       from the scene's Ambient / Hemisphere lights and its strongest
 *                                       DirectionalLight, in the units of the Niagara lit materials (see below)
 *
 * World origin: the emulator's UE world is the three.js world mapped by (x, z, y) · 100. Game arenas are exported
 * relative to an `originUE` (arena.json); only assets baked in absolute UE coordinates (the GDF) need it.
 *
 * Light units [INFERENCE]: three.js (r155+) shades Lambert as albedo · colour · intensity · N·L / pi; the Niagara
 * lit materials compute albedo · (ambient + sun · N·L), so both terms are divided by pi here.
 */
import * as THREE from "three";
import {
  skeletalMeshSourceFromThree, createVfxMeshLibrary, sceneTexturesFromLinearDepth,
} from "./di/WorldAdapter.js";
import { TriangleBvh, createMeshCollision, arenaCollisionToUE } from "./di/WorldBvh.js";
import { loadGdf } from "./di/WorldGdf.js";

// ---------------------------------------------------------------------------------------------------------------------
// Skeletal meshes

function floatAttribute(meshes, name) {
  const first = meshes[0].geometry.attributes[name];
  if (!first || !meshes.every((m) => m.geometry.attributes[name]?.itemSize === first.itemSize)) return null;
  const n = first.itemSize;
  let total = 0;
  for (const m of meshes) total += m.geometry.attributes[name].count;
  const a = new Float32Array(total * n);
  let o = 0;
  for (const m of meshes) {
    const at = m.geometry.attributes[name];
    for (let i = 0; i < at.count; i++) for (let c = 0; c < n; c++) a[o++] = at.getComponent(i, c);
  }
  return {
    count: total, itemSize: n, array: a,
    getX: (i) => a[i * n], getY: (i) => a[i * n + 1], getZ: (i) => a[i * n + 2], getW: (i) => a[i * n + 3],
  };
}

/** Several SkinnedMesh primitives sharing one skeleton -> one duck-typed mesh for skeletalMeshSourceFromThree. */
function mergeSkinnedMeshes(meshes) {
  const primary = meshes[0];
  if (meshes.length === 1) return { mesh: primary, sections: null };
  const attributes = {};
  for (const name of ["position", "normal", "tangent", "uv", "uv1", "color", "skinIndex", "skinWeight"]) {
    const a = floatAttribute(meshes, name);
    if (a) attributes[name] = a;
  }
  let total = 0;
  for (const m of meshes) total += m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count;
  const index = new Uint32Array(total);
  const sections = [];
  let o = 0, base = 0;
  for (const m of meshes) {
    const ix = m.geometry.index, vc = m.geometry.attributes.position.count, n = ix ? ix.count : vc;
    sections.push({ firstIndex: o, numTriangles: Math.floor(n / 3) });
    for (let i = 0; i < n; i++) index[o++] = (ix ? ix.getX(i) : i) + base;
    base += vc;
  }
  const mesh = {
    geometry: { attributes, index: { array: index, count: total } },
    skeleton: primary.skeleton, bindMatrix: primary.bindMatrix, bindMatrixInverse: primary.bindMatrixInverse,
    get matrixWorld() { return primary.matrixWorld; },
  };
  return { mesh, sections };
}

const topOf = (o) => { let t = o; while (t.parent && !t.parent.isScene) t = t.parent; return t; };

/** SkinnedMeshes drawn with `skeleton` below `root`. */
function skinnedMeshesOf(root, skeleton = null) {
  const out = [];
  root.traverse((o) => { if (o.isSkinnedMesh && o.skeleton && (!skeleton || o.skeleton === skeleton)) out.push(o); });
  return out;
}

/** The SkinnedMesh an attach target (bone, socket node, model root) belongs to. */
export function findSkinnedMesh(obj) {
  if (!obj) return null;
  if (obj.isSkinnedMesh) return obj;
  let bone = obj;
  while (bone && !bone.isBone) bone = bone.parent;
  for (let a = obj; a && !a.isScene; a = a.parent) {
    const list = skinnedMeshesOf(a);
    if (!list.length) continue;
    return (bone && list.find((m) => m.skeleton.bones.includes(bone))) || list[0];
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Collision

function geometryToUE(geometry, matrixWorld = null) {
  const p = geometry.attributes.position, n = p.count;
  const positions = new Float32Array(n * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(p, i);
    if (matrixWorld) v.applyMatrix4(matrixWorld);
    positions[i * 3] = v.x * 100; positions[i * 3 + 1] = v.z * 100; positions[i * 3 + 2] = v.y * 100;
  }
  const indices = geometry.index ? Uint32Array.from(geometry.index.array) : Uint32Array.from({ length: n }, (_, i) => i);
  return { positions, indices };
}

/** raycastUE over a three-mesh-bvh MeshBVH built in web metres (3a CollisionWorld.bvh). */
function meshBvhCollision(bvh, physicalMaterial = { friction: 0.7, restitution: 0.3, surfaceType: 0 }) {
  const ray = new THREE.Ray();
  return {
    raycastUE(start, end) {
      const dx = end[0] - start[0], dy = end[1] - start[1], dz = end[2] - start[2];
      const len = Math.hypot(dx, dy, dz);
      if (!(len > 0)) return null;
      ray.origin.set(start[0] * 0.01, start[2] * 0.01, start[1] * 0.01);
      ray.direction.set(dx / len, dz / len, dy / len);
      const h = bvh.raycastFirst(ray, THREE.DoubleSide, 0, len * 0.01);
      if (!h) return null;
      const n = h.face?.normal ?? { x: 0, y: 1, z: 0 };
      // the surface normal faces the ray origin (UE reports the hit normal of the blocking face)
      const s = n.x * ray.direction.x + n.y * ray.direction.y + n.z * ray.direction.z > 0 ? -1 : 1;
      return {
        position: [h.point.x * 100, h.point.z * 100, h.point.y * 100], normal: [n.x * s, n.z * s, n.y * s],
        distance: h.distance * 100, insideMesh: false, ...physicalMaterial,
      };
    },
  };
}

function resolveCollision(c) {
  if (!c) return null;
  if (typeof c.raycastUE === "function") return c;
  if (c.bvh && typeof c.bvh.raycastFirst === "function") return meshBvhCollision(c.bvh);
  let tri = null;
  if (c.positions && c.indices) tri = c;
  else if (c.pos && c.idx) tri = arenaCollisionToUE(c, c.originUE ?? [0, 0, 0]);
  else if (c.isBufferGeometry) tri = geometryToUE(c);
  else if (c.isMesh) { c.updateWorldMatrix(true, false); tri = geometryToUE(c.geometry, c.matrixWorld); }
  if (!tri) throw new Error("NiagaraThreeWorld: unsupported collision object");
  return createMeshCollision(new TriangleBvh(tri.positions, tri.indices, { flipWinding: c.flipWinding ?? "auto" }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Scene depth read-back

const READBACK_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const READBACK_FRAG = /* glsl */ `
#include <packing>
uniform sampler2D uDepth;
uniform vec2 uTexel;
uniform vec3 uNearFarPersp;
uniform mat4 uInvProj;
uniform mat3 uCamRot;
varying vec2 vUv;
vec3 viewPos(vec2 uv) {
  float d = texture2D(uDepth, uv).x;
  vec4 p = uInvProj * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
void main() {
  float d = texture2D(uDepth, vUv).x;
  if (d >= 1.0) { gl_FragColor = vec4(0.0, 0.0, 1.0, 0.0); return; }
  float viewZ = uNearFarPersp.z > 0.5 ? perspectiveDepthToViewZ(d, uNearFarPersp.x, uNearFarPersp.y) : orthographicDepthToViewZ(d, uNearFarPersp.x, uNearFarPersp.y);
  vec3 p = viewPos(vUv), px = viewPos(vUv + vec2(uTexel.x, 0.0)), py = viewPos(vUv + vec2(0.0, uTexel.y));
  vec3 n = normalize(cross(px - p, py - p));
  if (n.z < 0.0) n = -n;
  gl_FragColor = vec4(-viewZ, uCamRot * n);
}
`;

class DepthReadback {
  constructor(renderer, width, height) {
    this.renderer = renderer;
    this.width = width; this.height = height;
    this.target = new THREE.WebGLRenderTarget(width, height, { type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.material = new THREE.ShaderMaterial({
      vertexShader: READBACK_VERT, fragmentShader: READBACK_FRAG, depthTest: false, depthWrite: false, toneMapped: false,
      uniforms: { uDepth: { value: null }, uTexel: { value: new THREE.Vector2() }, uNearFarPersp: { value: new THREE.Vector3() }, uInvProj: { value: new THREE.Matrix4() }, uCamRot: { value: new THREE.Matrix3() } },
    });
    this.scene = new THREE.Scene();
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    quad.frustumCulled = false;
    this.scene.add(quad);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.pixels = new Float32Array(width * height * 4);
    this.depth = new Float32Array(width * height);
    this.normal = new Float32Array(width * height * 3);
  }
  read(depthTexture, camera) {
    const r = this.renderer, u = this.material.uniforms;
    u.uDepth.value = depthTexture;
    const iw = depthTexture.image?.width || this.width, ih = depthTexture.image?.height || this.height;
    u.uTexel.value.set(Math.max(1 / iw, 0.5 / this.width), Math.max(1 / ih, 0.5 / this.height));
    u.uNearFarPersp.value.set(camera.near, camera.far, camera.isOrthographicCamera ? 0 : 1);
    u.uInvProj.value.copy(camera.projectionMatrixInverse);
    u.uCamRot.value.setFromMatrix4(camera.matrixWorld);
    const prev = r.getRenderTarget(), tm = r.toneMapping, xr = r.xr?.enabled;
    if (r.xr) r.xr.enabled = false;
    r.toneMapping = THREE.NoToneMapping;
    r.setRenderTarget(this.target);
    r.render(this.scene, this.camera);
    r.readRenderTargetPixels(this.target, 0, 0, this.width, this.height, this.pixels);
    r.setRenderTarget(prev);
    r.toneMapping = tm;
    if (r.xr) r.xr.enabled = xr;
    const px = this.pixels, n = this.width * this.height;
    for (let i = 0; i < n; i++) {
      this.depth[i] = px[i * 4];
      this.normal[i * 3] = px[i * 4 + 1]; this.normal[i * 3 + 1] = px[i * 4 + 2]; this.normal[i * 3 + 2] = px[i * 4 + 3];
    }
    return sceneTexturesFromLinearDepth({ width: this.width, height: this.height, depthMeters: this.depth, nearMeters: camera.near, worldNormalThree: this.normal, flipY: true });
  }
  dispose() { this.target.dispose(); this.material.dispose(); }
}

// ---------------------------------------------------------------------------------------------------------------------
// Scene lighting

const _c = new THREE.Color(), _d = new THREE.Vector3(), _t = new THREE.Vector3();

/** Ambient + main directional light of a scene (see the header for units). */
export function sceneLighting(scene, out = {}) {
  const ambient = (out.ambient ??= new THREE.Color()).setRGB(0, 0, 0);
  const sunColor = (out.sunColor ??= new THREE.Color()).setRGB(0, 0, 0);
  const sunDirection = (out.sunDirection ??= new THREE.Vector3()).set(0.3, 0.8, 0.4).normalize();
  let best = -1;
  out.lights = 0;
  scene.traverseVisible((o) => {
    if (!o.isLight) return;
    out.lights++;
    const k = o.intensity / Math.PI;
    if (o.isAmbientLight) ambient.add(_c.copy(o.color).multiplyScalar(k));
    else if (o.isHemisphereLight) ambient.add(_c.copy(o.color).lerp(o.groundColor, 0.5).multiplyScalar(k));
    else if (o.isDirectionalLight) {
      const lum = (o.color.r * 0.3 + o.color.g * 0.59 + o.color.b * 0.11) * o.intensity;
      if (lum <= best) return;
      best = lum;
      sunColor.copy(o.color).multiplyScalar(k);
      _d.setFromMatrixPosition(o.matrixWorld);
      _t.setFromMatrixPosition(o.target.matrixWorld);
      sunDirection.copy(_d).sub(_t).normalize();
    }
  });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------

export class NiagaraThreeWorld {
  constructor({ renderer = null, source = null, originUE = [0, 0, 0], depthSize = [128, 72], fetchImpl = null } = {}) {
    this.renderer = renderer;
    this.source = source;
    this.originUE = originUE;
    this.depthSize = depthSize;
    this.fetch = fetchImpl ?? ((u) => fetch(u));
    this.collision = null;
    this.gdf = null;
    this.meshLibrary = null;
    this._meshIndex = null;
    this._sources = new WeakMap(); // primary SkinnedMesh -> SkeletalMeshSource
    this._bound = new WeakMap(); // system.ownerUE -> {attachObject, skeletalMesh}
    this._readback = null;
    this._sceneTextures = null;
    this._wantedTick = -1e9;
    this._tick = 0;
    this.stats = { skeletalSources: 0, depthReads: 0, raycasts: 0 };
    const self = this;
    this.adapter = {
      skeletalMesh: (ref) => self._skeletalMesh(ref),
      staticMesh: (ref) => (self.meshLibrary ? self.meshLibrary.staticMeshResolver()(ref) : null),
      raycastUE(start, end, opts) { self.stats.raycasts++; return self.collision ? self.collision.raycastUE(start, end, opts) : null; },
      globalDistanceField: () => self.gdf,
      sceneTextures(frame) { self._wantedTick = self._tick; return self._sceneTextures; },
    };
  }

  // -- skeletal meshes ----------------------------------------------------------------------------------------

  skeletalMeshSource(object, opts = {}) {
    const primary = object?.isSkinnedMesh ? object : object?.isObject3D ? skinnedMeshesOf(object)[0] : null;
    if (!primary) return null;
    let src = this._sources.get(primary);
    if (src && !opts.sockets) return src;
    const root = topOf(primary);
    const meshes = skinnedMeshesOf(root, primary.skeleton);
    if (!meshes.includes(primary)) meshes.unshift(primary);
    else { meshes.splice(meshes.indexOf(primary), 1); meshes.unshift(primary); }
    root.updateWorldMatrix(true, true);
    const { mesh, sections } = mergeSkinnedMeshes(meshes);
    const bones = primary.skeleton.bones, boneSet = new Set(bones);
    const byName = new Map(bones.map((b) => [b.name, b]));
    const socketObjects = {};
    const sockets = [];
    // nodes hanging below a bone without being a bone of the skeleton are sockets
    for (const b of bones) for (const ch of b.children) if (!boneSet.has(ch) && ch.name && !ch.isMesh) socketObjects[ch.name] = ch;
    const want = opts.sockets;
    if (want && !Array.isArray(want)) Object.assign(socketObjects, want);
    else for (const s of want ?? []) {
      const name = typeof s === "string" ? s : s.name;
      if (!name || socketObjects[name]) continue;
      const node = byName.get(name) ?? root.getObjectByName(name);
      if (node && node.parent && (boneSet.has(node.parent) || node.parent.isBone)) socketObjects[name] = node;
      else if (s.bone != null && byName.has(s.bone)) sockets.push({ name, bone: s.bone, translation: s.translation ?? [0, 0, 0], rotation: s.rotation ?? [0, 0, 0, 1], scale: s.scale ?? [1, 1, 1] });
    }
    src = skeletalMeshSourceFromThree(mesh, { sockets, socketObjects, sections, uniformSampling: !!opts.uniformSampling, samplingRegions: opts.samplingRegions ?? null });
    // refresh once per tick however many data interfaces share the source; bones' world matrices made current first
    const raw = src.update;
    let top = bones[0];
    while (top?.parent?.isBone) top = top.parent;
    let last = -1;
    const self = this;
    src.update = function () {
      if (last === self._tick) return;
      last = self._tick;
      primary.updateWorldMatrix(true, false);
      top?.updateWorldMatrix(true, true);
      raw.call(src);
    };
    src.object = primary;
    this._sources.set(primary, src);
    this.stats.skeletalSources++;
    return src;
  }

  bindSystem(sys, info) { if (sys?.ownerUE) this._bound.set(sys.ownerUE, info); }
  unbindSystem(sys) { if (sys?.ownerUE) this._bound.delete(sys.ownerUE); }

  _skeletalMesh(ref) {
    const u = ref.userObject;
    if (u?.asset) return u;
    if (u?.isObject3D) return this.skeletalMeshSource(u);
    const info = ref.owner ? this._bound.get(ref.owner) : null;
    if (!info) return null;
    const sk = typeof info.skeletalMesh === "function" ? info.skeletalMesh() : info.skeletalMesh;
    if (sk?.asset) return sk;
    if (sk?.isObject3D) return this.skeletalMeshSource(sk);
    const attach = typeof info.attachObject === "function" ? info.attachObject() : info.attachObject;
    const mesh = attach?.isObject3D ? findSkinnedMesh(attach) : null;
    return mesh ? this.skeletalMeshSource(mesh) : null;
  }

  // -- static meshes ------------------------------------------------------------------------------------------

  /** Loads the DI static meshes a raw system samples (NiagaraDataInterfaceStaticMesh DefaultMesh). */
  async preloadStaticMeshes(rawDef) {
    const paths = new Set();
    for (const di of Object.values(rawDef?.dataInterfaces ?? {})) {
      if (di.class === "NiagaraDataInterfaceStaticMesh" && di.props?.DefaultMesh?.path) paths.add(di.props.DefaultMesh.path);
    }
    if (!paths.size || !this.source) return;
    if (!this.meshLibrary) {
      this._meshIndex ??= this.fetch(this.source.url("meshes/index.json")).then((r) => r.json());
      const index = await this._meshIndex;
      this.meshLibrary ??= createVfxMeshLibrary(index, async (file) => (await this.fetch(this.source.url("meshes/" + file))).arrayBuffer());
    }
    await this.meshLibrary.preload([...paths]);
  }

  // -- collision / distance field -----------------------------------------------------------------------------

  setCollision(c) { this.collision = resolveCollision(c); return this.collision; }

  async loadGdf(url) {
    const r = await this.fetch(url);
    if (!r.ok) throw new Error(`NiagaraThreeWorld: ${url}: HTTP ${r.status}`);
    const gdf = loadGdf(await r.arrayBuffer());
    const o = this.originUE;
    if (o[0] || o[1] || o[2]) for (const c of gdf.clipmaps) c.center = [c.center[0] - o[0], c.center[1] - o[1], c.center[2] - o[2]];
    this.gdf = gdf;
    return gdf;
  }

  // -- scene depth --------------------------------------------------------------------------------------------

  beginTick() { this._tick++; }
  sceneTexturesWanted(window = 2) { return this._tick - this._wantedTick <= window; }

  readSceneDepth(depthTexture, camera) {
    if (!this.renderer || !depthTexture) { this._sceneTextures = null; return null; }
    this._readback ??= new DepthReadback(this.renderer, this.depthSize[0], this.depthSize[1]);
    this._sceneTextures = this._readback.read(depthTexture, camera);
    this.stats.depthReads++;
    return this._sceneTextures;
  }

  dispose() {
    this._readback?.dispose();
    this._readback = null;
    this._sceneTextures = null;
    this.collision = null;
    this.gdf = null;
  }
}
