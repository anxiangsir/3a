// WebGL2 fragment-shader ray tracing scene (TODO B1). Bakes static, instanced and skinned meshes into one
// world-space three-mesh-bvh `MeshBVH`, packs it into `MeshBVHUniformStruct` textures plus per-vertex
// normal / albedo+roughness / emissive attribute textures, and ships GLSL `sceneTrace()` /
// `sceneOccluded()` / `sceneVisible()` helpers. Dynamic (skinned or flagged) meshes are re-baked on the CPU
// and the BVH is refit in place. Shared foundation for the ReSTIR, DDGI and radiance-cache passes.
import * as THREE from "three";
import { MeshBVH, MeshBVHUniformStruct, FloatVertexAttributeTexture, BVHShaderGLSL, SAH } from "three-mesh-bvh";

const _v = new THREE.Vector3();
const _n = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _col = new THREE.Color();
const _instCol = new THREE.Color();
const _m4 = new THREE.Matrix4();
const _inst = new THREE.Matrix4();
const _nm = new THREE.Matrix3();
const _ray = new THREE.Ray();

/**
 * GLSL (ES 3.0) block declaring `uniform BVH sceneBvh`, the attribute samplers and the scene query helpers.
 * Include it in a `ShaderMaterial` fragment shader whose uniforms are spread from `GpuSceneBVH.uniforms`.
 * `SCENE_RAY_EPSILON` (default `1e-3`) offsets secondary-ray origins along the surface normal.
 */
export const GPU_SCENE_BVH_GLSL = /* glsl */ `
${BVHShaderGLSL.common_functions}
${BVHShaderGLSL.bvh_struct_definitions}
${BVHShaderGLSL.bvh_ray_functions}
#ifndef SCENE_RAY_EPSILON
#define SCENE_RAY_EPSILON 1e-3
#endif
uniform BVH sceneBvh;
uniform sampler2D sceneBvhNormal;
uniform sampler2D sceneBvhAlbedo;
uniform sampler2D sceneBvhEmissive;

struct SceneHit {
  vec3 position;
  vec3 normal;      // interpolated shading normal, oriented toward the ray origin
  vec3 faceNormal;  // geometric normal, oriented toward the ray origin
  vec3 albedo;      // linear material color (x vertex / instance color)
  float roughness;
  vec3 emissive;    // linear emissive * emissiveIntensity
  float dist;
  float frontFace;  // +1 when the ray hit the triangle's front (CCW) face, -1 for its back face
  uint triangle;    // primitive index in the merged (BVH-ordered) index buffer
};

// Exactly-zero direction components make the slab test compute inf * 0 = NaN against bounds planes that
// pass through the ray origin; nudge them to a tiny signed value.
vec3 sceneSafeDir(vec3 rd) {
  return rd + vec3(equal(rd, vec3(0.0))) * 1e-12;
}

bool sceneTrace(vec3 ro, vec3 rd, out SceneHit hit) {
  uvec4 faceIndices = uvec4(0u);
  vec3 faceNormal = vec3(0.0, 0.0, 1.0);
  vec3 barycoord = vec3(0.0);
  float side = 1.0;
  float dist = 0.0;
  if (!bvhIntersectFirstHit(sceneBvh, ro, sceneSafeDir(rd), faceIndices, faceNormal, barycoord, side, dist)) return false;
  hit.dist = dist;
  hit.position = ro + rd * dist;
  hit.faceNormal = faceNormal;
  vec3 n = normalize(textureSampleBarycoord(sceneBvhNormal, barycoord, faceIndices.xyz).xyz) * side;
  hit.normal = dot(n, faceNormal) > 0.0 ? n : faceNormal;
  vec4 alb = textureSampleBarycoord(sceneBvhAlbedo, barycoord, faceIndices.xyz);
  hit.albedo = alb.rgb;
  hit.roughness = alb.a;
  hit.emissive = textureSampleBarycoord(sceneBvhEmissive, barycoord, faceIndices.xyz).rgb;
  hit.frontFace = side;
  hit.triangle = faceIndices.w;
  return true;
}

// Any geometry along ro + t * rd for t in (0, tMax)? Skips attribute fetches.
bool sceneOccluded(vec3 ro, vec3 rd, float tMax) {
  uvec4 faceIndices = uvec4(0u);
  vec3 faceNormal = vec3(0.0, 0.0, 1.0);
  vec3 barycoord = vec3(0.0);
  float side = 1.0;
  float dist = 0.0;
  return bvhIntersectFirstHit(sceneBvh, ro, sceneSafeDir(rd), faceIndices, faceNormal, barycoord, side, dist) && dist < tMax;
}

// Mutual visibility between a surface point (with normal) and a target point, with self-hit offsetting.
bool sceneVisible(vec3 from, vec3 fromNormal, vec3 to) {
  vec3 d = to - from;
  float len = length(d);
  if (len <= SCENE_RAY_EPSILON) return true;
  vec3 rd = d / len;
  vec3 ro = from + fromNormal * (dot(fromNormal, rd) >= 0.0 ? SCENE_RAY_EPSILON : -SCENE_RAY_EPSILON);
  return !sceneOccluded(ro, rd, length(to - ro) - SCENE_RAY_EPSILON);
}
`;

function collectMeshes(roots, filter) {
  const out = [];
  const list = Array.isArray(roots) ? roots : [roots];
  for (const root of list) {
    // updateMatrixWorld (not updateWorldMatrix) so attached SkinnedMesh.bindMatrixInverse is refreshed too.
    root.updateWorldMatrix(true, false);
    root.updateMatrixWorld(true);
    root.traverseVisible((o) => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      if (filter && !filter(o)) return;
      out.push(o);
    });
  }
  return out;
}

function materialAt(mesh, triangle) {
  const m = mesh.material;
  if (!Array.isArray(m)) return m;
  for (const g of mesh.geometry.groups) {
    if (triangle * 3 >= g.start && triangle * 3 < g.start + g.count) return m[g.materialIndex] ?? m[0];
  }
  return m[0];
}

/**
 * One merged world-space BVH of a scene plus everything a WebGL2 fragment shader needs to trace it.
 * Build once with `build(roots)`, call `update()` after animating dynamic meshes, and spread `uniforms`
 * into a `ShaderMaterial` whose fragment shader includes `GPU_SCENE_BVH_GLSL`.
 * Albedo comes from `material.color` (x vertex / instance colors); texture maps are not sampled.
 */
export class GpuSceneBVH {
  constructor({ defaultRoughness = 0.6, targetLeafSize = 8 } = {}) {
    this.defaultRoughness = defaultRoughness;
    this.targetLeafSize = targetLeafSize;
    this.geometry = null;
    this.bvh = null;
    this.entries = [];
    this.bounds = new THREE.Box3();
    this.triangleCount = 0;
    this.vertexCount = 0;
    this.uniformStruct = new MeshBVHUniformStruct();
    this.normalTexture = new FloatVertexAttributeTexture();
    this.albedoTexture = new FloatVertexAttributeTexture();
    this.emissiveTexture = new FloatVertexAttributeTexture();
    this.uniforms = {
      sceneBvh: { value: this.uniformStruct },
      sceneBvhNormal: { value: this.normalTexture },
      sceneBvhAlbedo: { value: this.albedoTexture },
      sceneBvhEmissive: { value: this.emissiveTexture },
    };
  }

  /**
   * Collects visible meshes under `roots` (an `Object3D` or array), bakes their world-space triangles and
   * builds the BVH. `filter(mesh)` excludes meshes; `dynamic(mesh)` marks meshes re-baked by `update()`
   * (defaults to skinned meshes). Multi-material meshes are de-indexed so each triangle keeps its material.
   */
  build(roots, { filter = null, dynamic = (m) => !!m.isSkinnedMesh } = {}) {
    const meshes = collectMeshes(roots, filter);
    let vertexCount = 0;
    let triangleCount = 0;
    this.entries = meshes.map((mesh) => {
      const geo = mesh.geometry;
      const tris = (geo.index ? geo.index.count : geo.attributes.position.count) / 3;
      // De-index multi-material meshes: shared vertices would otherwise take the last material written.
      const remap = Array.isArray(mesh.material) && geo.index ? Uint32Array.from(geo.index.array) : null;
      const verts = remap ? remap.length : geo.attributes.position.count;
      const copies = mesh.isInstancedMesh ? mesh.count : 1;
      const entry = { mesh, vertexStart: vertexCount, vertices: verts, tris, copies, remap, dynamic: !!dynamic?.(mesh) };
      vertexCount += verts * copies;
      triangleCount += tris * copies;
      return entry;
    });

    const index = new Uint32Array(triangleCount * 3);
    let tri = 0;
    for (const e of this.entries) {
      const src = e.remap ? null : e.mesh.geometry.index;
      for (let k = 0; k < e.copies; k++) {
        const base = e.vertexStart + k * e.vertices;
        for (let t = 0; t < e.tris; t++, tri++) {
          index[tri * 3] = base + (src ? src.getX(t * 3) : t * 3);
          index[tri * 3 + 1] = base + (src ? src.getX(t * 3 + 1) : t * 3 + 1);
          index[tri * 3 + 2] = base + (src ? src.getX(t * 3 + 2) : t * 3 + 2);
        }
      }
    }

    this.geometry?.dispose();
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(vertexCount * 3), 3));
    this.geometry.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(vertexCount * 3), 3));
    this.geometry.setIndex(new THREE.BufferAttribute(index, 1));
    const albedo = new Float32Array(vertexCount * 4);
    const emissive = new Float32Array(vertexCount * 3);
    for (const e of this.entries) {
      this._bakeMaterial(e, albedo, emissive);
      this._bakeTransform(e);
    }
    this.albedoAttribute = new THREE.BufferAttribute(albedo, 4);
    this.emissiveAttribute = new THREE.BufferAttribute(emissive, 3);

    this.vertexCount = vertexCount;
    this.triangleCount = triangleCount;
    this.bvh = new MeshBVH(this.geometry, { strategy: SAH, targetLeafSize: this.targetLeafSize });
    this._upload(true);
    return this;
  }

  /** Re-bakes dynamic meshes (skinned / flagged), refits the BVH and re-uploads the GPU textures. */
  update() {
    if (!this.bvh) return false;
    let changed = false;
    for (const e of this.entries) {
      if (!e.dynamic) continue;
      e.mesh.updateWorldMatrix(true, false);
      e.mesh.updateMatrixWorld(true);
      if (e.mesh.isSkinnedMesh) e.mesh.skeleton?.update();
      this._bakeTransform(e);
      changed = true;
    }
    if (!changed) return false;
    this.bvh.refit();
    this._upload(false);
    return true;
  }

  /** CPU reference query on the same BVH: `{ distance, point, normal, faceIndex }` (normal faces the ray) or `null`. */
  raycastFirst(origin, direction, target = { point: new THREE.Vector3(), normal: new THREE.Vector3() }) {
    if (!this.bvh) return null;
    _ray.origin.copy(origin);
    _ray.direction.copy(direction).normalize();
    const hit = this.bvh.raycastFirst(_ray, THREE.DoubleSide);
    if (!hit) return null;
    target.distance = hit.distance;
    target.point.copy(hit.point);
    target.normal.copy(hit.face.normal);
    if (target.normal.dot(_ray.direction) > 0) target.normal.negate();
    target.faceIndex = hit.faceIndex;
    return target;
  }

  dispose() {
    this.geometry?.dispose();
    this.uniformStruct.dispose();
    this.normalTexture.dispose();
    this.albedoTexture.dispose();
    this.emissiveTexture.dispose();
    this.geometry = null;
    this.bvh = null;
    this.entries = [];
  }

  _upload(materials) {
    this.geometry.computeBoundingBox();
    this.bounds.copy(this.geometry.boundingBox);
    this.uniformStruct.updateFrom(this.bvh);
    this.normalTexture.updateFrom(this.geometry.attributes.normal);
    if (materials) {
      this.albedoTexture.updateFrom(this.albedoAttribute);
      this.emissiveTexture.updateFrom(this.emissiveAttribute);
    }
  }

  _bakeMaterial(e, albedo, emissive) {
    const { mesh, remap } = e;
    const geo = mesh.geometry;
    const colors = geo.attributes.color;
    for (let k = 0; k < e.copies; k++) {
      const base = e.vertexStart + k * e.vertices;
      const instanceColor = mesh.isInstancedMesh && mesh.instanceColor ? mesh.getColorAt(k, _instCol) : null;
      for (let t = 0; t < e.tris; t++) {
        const mat = materialAt(mesh, t) || {};
        const roughness = mat.roughness ?? this.defaultRoughness;
        const ei = mat.emissiveIntensity ?? 1;
        for (let j = 0; j < 3; j++) {
          const local = remap || !geo.index ? t * 3 + j : geo.index.getX(t * 3 + j);
          const src = remap ? remap[local] : local;
          const o = base + local;
          if (mat.color) _col.copy(mat.color);
          else _col.setRGB(1, 1, 1);
          if (mat.vertexColors && colors) {
            _col.r *= colors.getX(src);
            _col.g *= colors.getY(src);
            _col.b *= colors.getZ(src);
          }
          if (instanceColor) _col.multiply(instanceColor);
          albedo[o * 4] = _col.r;
          albedo[o * 4 + 1] = _col.g;
          albedo[o * 4 + 2] = _col.b;
          albedo[o * 4 + 3] = roughness;
          emissive[o * 3] = mat.emissive ? mat.emissive.r * ei : 0;
          emissive[o * 3 + 1] = mat.emissive ? mat.emissive.g * ei : 0;
          emissive[o * 3 + 2] = mat.emissive ? mat.emissive.b * ei : 0;
        }
      }
    }
  }

  _bakeTransform(e) {
    const { mesh, remap } = e;
    const geo = mesh.geometry;
    const pos = this.geometry.attributes.position.array;
    const nrm = this.geometry.attributes.normal.array;
    const srcN = mesh.isSkinnedMesh ? null : geo.attributes.normal;
    for (let k = 0; k < e.copies; k++) {
      const base = e.vertexStart + k * e.vertices;
      _m4.copy(mesh.matrixWorld);
      if (mesh.isInstancedMesh) _m4.multiply(mesh.getMatrixAt(k, _inst));
      _nm.getNormalMatrix(_m4);
      for (let i = 0; i < e.vertices; i++) {
        const src = remap ? remap[i] : i;
        if (mesh.isSkinnedMesh) mesh.getVertexPosition(src, _v);
        else _v.fromBufferAttribute(geo.attributes.position, src);
        _v.applyMatrix4(_m4);
        const o = (base + i) * 3;
        pos[o] = _v.x;
        pos[o + 1] = _v.y;
        pos[o + 2] = _v.z;
        if (srcN) {
          _n.fromBufferAttribute(srcN, src).applyMatrix3(_nm).normalize();
          nrm[o] = _n.x;
          nrm[o + 1] = _n.y;
          nrm[o + 2] = _n.z;
        }
      }
      if (!srcN) this._recomputeNormals(e, base, pos, nrm);
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.normal.needsUpdate = true;
  }

  // Area-weighted vertex normals for meshes without normals or deformed by skinning.
  _recomputeNormals(e, base, pos, nrm) {
    const index = e.remap ? null : e.mesh.geometry.index;
    nrm.fill(0, base * 3, (base + e.vertices) * 3);
    for (let t = 0; t < e.tris; t++) {
      const ia = base + (index ? index.getX(t * 3) : t * 3);
      const ib = base + (index ? index.getX(t * 3 + 1) : t * 3 + 1);
      const ic = base + (index ? index.getX(t * 3 + 2) : t * 3 + 2);
      _a.fromArray(pos, ia * 3);
      _b.fromArray(pos, ib * 3).sub(_a);
      _c.fromArray(pos, ic * 3).sub(_a);
      _n.crossVectors(_b, _c);
      nrm[ia * 3] += _n.x; nrm[ia * 3 + 1] += _n.y; nrm[ia * 3 + 2] += _n.z;
      nrm[ib * 3] += _n.x; nrm[ib * 3 + 1] += _n.y; nrm[ib * 3 + 2] += _n.z;
      nrm[ic * 3] += _n.x; nrm[ic * 3 + 1] += _n.y; nrm[ic * 3 + 2] += _n.z;
    }
    for (let i = base; i < base + e.vertices; i++) {
      _n.fromArray(nrm, i * 3).normalize();
      nrm[i * 3] = _n.x;
      nrm[i * 3 + 1] = _n.y;
      nrm[i * 3 + 2] = _n.z;
    }
  }
}
