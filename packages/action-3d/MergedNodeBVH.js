// Merged-node block BVH for WebGL2 fragment-shader ray tracing (TODO A1).
// Implements J. Haydel, A. E. Kensler, E. Brunvand, C. Yuksel, "Memory-Efficient Bounding Volume Hierarchies with
// Merged Nodes for Hardware Ray Tracing", HPG 2026 / Proc. ACM Comput. Graph. Interact. Tech. 9(4), Article 48,
// doi:10.1145/3820018 (implemented from the paper; no official code):
// - 64 B node blocks (Fig. 6): internal-child base index, leaf base index, a per-axis quantization frame
//   (24-bit float anchor + 8-bit power-of-two extent exponent), an internal/leaf mask, a merge mask and up to 7
//   child boxes with 8-bit planes. Children of the same type use consecutive block indices; a merge bit makes a
//   child share the previous child's block, so merged nodes keep their own boxes (union-of-boxes bounds) and the
//   traversal pushes a shared block once, with the nearest entry distance (Sec. 3.2, 4.2).
// - 128 B primitive blocks (Fig. 5): first primitive id + counts, up to 8 triangles with 12-bit local indices and
//   up to 9 full-precision vertices (meshlet-style local index/vertex buffers, no indirection) (Sec. 3.1, 4.1).
// - Greedy construction (Sec. 3.4): binned-SAH binary BVH with one triangle per leaf, bottom-up leaf collapse while
//   the subtree fits one primitive block, top-down wide collapse (Wald et al. 2008: open the child with the largest
//   area until 7 children), then a top-down merging pass for node blocks and primitive blocks (Sec. 3.5).
// - Memory-based SAH (Eq. 3) reported as expected bytes fetched per ray.
// WebGL2 reduction: blocks live in RGBA32UI textures (4 / 8 texels per block); the traversal is a fragment-shader
// loop with a short stack instead of fixed-function hardware. GLSL `mergedTraceFirst` / `mergedOccluded` have the
// semantics of three-mesh-bvh's `bvhIntersectFirstHit` and reuse its ray/triangle test (three-mesh-bvh, MIT
// License, (c) Garrett Johnson) so hits are bit-identical; `MERGED_SCENE_BVH_GLSL` adds `mergedSceneTrace` /
// `mergedSceneOccluded` / `mergedSceneVisible` mirroring `sceneTrace` / `sceneOccluded` / `sceneVisible` of
// `GpuSceneBVH`. Static geometry: rebuild (greedy build is fast) instead of refitting.
import * as THREE from "three";

const NODE_TEXELS = 4; // 64 B
const PRIM_TEXELS = 8; // 128 B
const NODE_BYTES = 64;
const PRIM_BYTES = 128;
const MAX_CHILDREN = 7;
const MAX_TRIS = 8;
const MAX_VERTS = 9;
const TEX_WIDTH = 1024; // texels per row; multiple of 8 so no block straddles rows
const LEAF_FLAG = 0x80000000;
const BINS = 16;
const TRI_EPSILON = 1e-5;

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);
const f32 = Math.fround;
function floatBits(v) {
  _f32[0] = v;
  return _u32[0];
}
function bitsFloat(b) {
  _u32[0] = b >>> 0;
  return _f32[0];
}

/**
 * GLSL (ES 3.0) traversal of a `MergedNodeBVH` (standalone; may be combined with `GPU_SCENE_BVH_GLSL`).
 * Uniforms: spread `MergedNodeBVH.uniforms` (`mnbNodes`, `mnbPrims`, `mnbPrimIds`, `mnbPrimVerts`). Add
 * `precision highp usampler2D;`. Functions:
 *   bool mergedTraceFirst(vec3 ro, vec3 rd, out MergedHit hit)   closest hit (same rule as bvhIntersectFirstHit)
 *   bool mergedOccluded(vec3 ro, vec3 rd, float tMax)             any hit with dist < tMax (early exit)
 * `MergedHit.triangle` is the source triangle index (row of the source index buffer) and `MergedHit.vertices` its
 * three source vertex indices (for attribute fetches), read on hit only: `mnbPrimIds` (R32UI triangle id) and
 * `mnbPrimVerts` (RG32UI, three 21-bit vertex ids), 12 B per triangle. Define `MNB_COUNT_FETCHES` to get `mnbFetchCount`.
 */
export const MERGED_NODE_BVH_GLSL = /* glsl */ `
#ifndef MNB_STACK_DEPTH
#define MNB_STACK_DEPTH 64
#endif
#ifndef MNB_TRI_EPSILON
#define MNB_TRI_EPSILON 1e-5
#endif
#ifndef MNB_INFINITY
#define MNB_INFINITY 1e20
#endif
uniform highp usampler2D mnbNodes;
uniform highp usampler2D mnbPrims;
uniform highp usampler2D mnbPrimIds;
uniform highp usampler2D mnbPrimVerts;
#ifdef MNB_COUNT_FETCHES
int mnbFetchCount;
#endif

struct MergedHit {
  float dist;
  vec3 faceNormal; // geometric normal facing the ray (three-mesh-bvh convention: side * normalize(n))
  vec3 barycoord;  // weights of the triangle's a, b, c vertices
  float side;      // +1 front (CCW) face, -1 back face
  uint triangle;   // source triangle index
  uvec3 vertices;  // source vertex indices of the triangle's a, b, c
};

uvec4 mnbFetch(highp usampler2D tex, uint i) {
#ifdef MNB_COUNT_FETCHES
  mnbFetchCount++;
#endif
  uint w = uint(textureSize(tex, 0).x);
  return texelFetch(tex, ivec2(int(i % w), int(i / w)), 0);
}

vec3 mnbSafeDir(vec3 rd) {
  return rd + vec3(equal(rd, vec3(0.0))) * 1e-12;
}

// Ray / triangle test of three-mesh-bvh (bvh_ray_functions.glsl.js, MIT License) so results match sceneTrace.
bool mnbIntersectsTriangle(vec3 rayOrigin, vec3 rayDirection, vec3 a, vec3 b, vec3 c,
    out vec3 barycoord, out vec3 norm, out float dist, out float side) {
  vec3 edge1 = b - a;
  vec3 edge2 = c - a;
  norm = cross(edge1, edge2);
  float det = -dot(rayDirection, norm);
  float invdet = 1.0 / det;
  vec3 AO = rayOrigin - a;
  vec3 DAO = cross(AO, rayDirection);
  vec4 uvt;
  uvt.x = dot(edge2, DAO) * invdet;
  uvt.y = -dot(edge1, DAO) * invdet;
  uvt.z = dot(AO, norm) * invdet;
  uvt.w = 1.0 - uvt.x - uvt.y;
  barycoord = uvt.wxy;
  dist = uvt.z;
  side = sign(det);
  norm = side * normalize(norm);
  uvt += vec4(MNB_TRI_EPSILON);
  return all(greaterThanEqual(uvt, vec4(0.0)));
}

#define MNB_WORD(B, w) B[int((w) >> 2u)][int((w) & 3u)]
#define MNB_BYTE(B, k) ((MNB_WORD(B, (k) >> 2u) >> (((k) & 3u) * 8u)) & 0xffu)

bool mnbTraverse(vec3 ro, vec3 rd, bool anyHit, inout float tBest,
    out uint prim, out vec3 bary, out vec3 norm, out float side) {
  prim = 0u; bary = vec3(0.0); norm = vec3(0.0, 0.0, 1.0); side = 1.0;
  vec3 invDir = 1.0 / rd;
  uint stackId[MNB_STACK_DEPTH];
  float stackT[MNB_STACK_DEPTH];
  int sp = 1;
  stackId[0] = 0u;
  stackT[0] = 0.0;
  bool found = false;
  while (sp > 0) {
    sp--;
    uint id = stackId[sp];
    if (stackT[sp] > tBest) continue;
    if ((id & 0x80000000u) != 0u) {
      // 128 B primitive block: word 0 = base | (nt - 1) << 24 | (nv - 1) << 27, words 1..3 = 8 x 12-bit
      // local triangles, words 4.. = vertices.
      uint pb = (id & 0x7fffffffu) * 8u;
      uvec4 B[8];
      B[0] = mnbFetch(mnbPrims, pb);
      uint nt = ((B[0].x >> 24u) & 7u) + 1u;
      uint nv = (B[0].x >> 27u) + 1u;
      uint nTex = (7u + 3u * nv) >> 2u;
      for (uint k = 1u; k < 8u; k++) {
        if (k >= nTex) break;
        B[k] = mnbFetch(mnbPrims, pb + k);
      }
      for (uint t = 0u; t < 8u; t++) {
        if (t >= nt) break;
        uint bit = 32u + 12u * t;
        uint w = bit >> 5u;
        uint sh = bit & 31u;
        uint tri = MNB_WORD(B, w) >> sh;
        if (sh > 20u) tri |= MNB_WORD(B, w + 1u) << (32u - sh);
        uint ia = 4u + 3u * (tri & 15u);
        uint ib = 4u + 3u * ((tri >> 4u) & 15u);
        uint ic = 4u + 3u * ((tri >> 8u) & 15u);
        vec3 a = uintBitsToFloat(uvec3(MNB_WORD(B, ia), MNB_WORD(B, ia + 1u), MNB_WORD(B, ia + 2u)));
        vec3 b = uintBitsToFloat(uvec3(MNB_WORD(B, ib), MNB_WORD(B, ib + 1u), MNB_WORD(B, ib + 2u)));
        vec3 c = uintBitsToFloat(uvec3(MNB_WORD(B, ic), MNB_WORD(B, ic + 1u), MNB_WORD(B, ic + 2u)));
        vec3 lb, ln;
        float ld, ls;
        if (mnbIntersectsTriangle(ro, rd, a, b, c, lb, ln, ld, ls) && ld < tBest) {
          found = true;
          tBest = ld;
          prim = (B[0].x & 0xffffffu) + t;
          bary = lb;
          norm = ln;
          side = ls;
          if (anyHit) return true;
        }
      }
    } else {
      // 64 B node block: base indices, quantization frame, masks, 7 x 6 B child boxes (from byte 22).
      uint nb = id * 4u;
      uvec4 W[4];
      W[0] = mnbFetch(mnbNodes, nb);
      W[1] = mnbFetch(mnbNodes, nb + 1u);
      W[2] = mnbFetch(mnbNodes, nb + 2u);
      W[3] = mnbFetch(mnbNodes, nb + 3u);
      uvec3 frame = uvec3(W[0].z, W[0].w, W[1].x);
      vec3 anchor = uintBitsToFloat(frame & 0xffffff00u);
      vec3 scale = uintBitsToFloat((frame & 0xffu) << 23u);
      uint imask = W[1].y & 0xffu;
      uint mmask = (W[1].y >> 8u) & 0xffu;
      uint cId[7];
      float cT[7];
      int nc = 0;
      uint nI = 0u;
      uint nL = 0u;
      for (uint i = 0u; i < 7u; i++) {
        uint o = 22u + 6u * i;
        uvec3 qlo = uvec3(MNB_BYTE(W, o), MNB_BYTE(W, o + 1u), MNB_BYTE(W, o + 2u));
        uvec3 qhi = uvec3(MNB_BYTE(W, o + 3u), MNB_BYTE(W, o + 4u), MNB_BYTE(W, o + 5u));
        if (qlo.x > qhi.x) continue;
        bool merged = ((mmask >> i) & 1u) != 0u;
        uint target;
        if (((imask >> i) & 1u) != 0u) {
          if (!merged) nI++;
          target = W[0].x + nI - 1u;
        } else {
          if (!merged) nL++;
          target = (W[0].y + nL - 1u) | 0x80000000u;
        }
        vec3 lo = anchor + vec3(qlo) * scale;
        vec3 hi = anchor + vec3(qhi) * scale;
        vec3 tMinPlane = invDir * (lo - ro);
        vec3 tMaxPlane = invDir * (hi - ro);
        vec3 tMinHit = min(tMaxPlane, tMinPlane);
        vec3 tMaxHit = max(tMaxPlane, tMinPlane);
        float t0 = max(max(tMinHit.x, tMinHit.y), tMinHit.z);
        float t1 = min(min(tMaxHit.x, tMaxHit.y), tMaxHit.z);
        float d = max(t0, 0.0);
        if (!(t1 >= d) || d > tBest) continue;
        bool dup = false;
        for (int j = 0; j < 7; j++) {
          if (j >= nc) break;
          if (cId[j] == target) { cT[j] = min(cT[j], d); dup = true; }
        }
        if (!dup) { cId[nc] = target; cT[nc] = d; nc++; }
      }
      // Push farthest first so the nearest child is popped next.
      for (int i = 1; i < 7; i++) {
        if (i >= nc) break;
        uint ki = cId[i];
        float kt = cT[i];
        int j = i - 1;
        while (j >= 0 && cT[j] < kt) { cId[j + 1] = cId[j]; cT[j + 1] = cT[j]; j--; }
        cId[j + 1] = ki;
        cT[j + 1] = kt;
      }
      for (int i = 0; i < 7; i++) {
        if (i >= nc || sp >= MNB_STACK_DEPTH) break;
        stackId[sp] = cId[i];
        stackT[sp] = cT[i];
        sp++;
      }
    }
  }
  return found;
}

bool mergedTraceFirst(vec3 ro, vec3 rd, out MergedHit hit) {
#ifdef MNB_COUNT_FETCHES
  mnbFetchCount = 0;
#endif
  float t = MNB_INFINITY;
  uint prim;
  hit.dist = 0.0;
  hit.triangle = 0u;
  hit.vertices = uvec3(0u);
  if (!mnbTraverse(ro, mnbSafeDir(rd), false, t, prim, hit.barycoord, hit.faceNormal, hit.side)) return false;
  hit.dist = t;
  hit.triangle = mnbFetch(mnbPrimIds, prim).r;
  uvec2 p = mnbFetch(mnbPrimVerts, prim).xy;
  hit.vertices = uvec3(p.x & 0x1fffffu, (p.x >> 21u) | ((p.y & 0x3ffu) << 11u), p.y >> 10u);
  return true;
}

bool mergedOccluded(vec3 ro, vec3 rd, float tMax) {
#ifdef MNB_COUNT_FETCHES
  mnbFetchCount = 0;
#endif
  float t = tMax;
  uint prim;
  vec3 bary, norm;
  float side;
  return mnbTraverse(ro, mnbSafeDir(rd), true, t, prim, bary, norm, side);
}
`;

/**
 * `sceneTrace` / `sceneOccluded` / `sceneVisible` equivalents over a `MergedNodeBVH` built with
 * `MergedNodeBVH.fromSceneBVH(tracer)`. Include after `GPU_SCENE_BVH_GLSL` and `MERGED_NODE_BVH_GLSL`, with the
 * uniforms of both (`{ ...tracer.uniforms, ...merged.uniforms }`). Only the per-vertex attribute textures of the
 * GpuSceneBVH (normal / albedo / emissive) are read; its BVH, index and position textures are never fetched.
 */
export const MERGED_SCENE_BVH_GLSL = /* glsl */ `
bool mergedSceneTrace(vec3 ro, vec3 rd, out SceneHit hit) {
  MergedHit m;
  if (!mergedTraceFirst(ro, sceneSafeDir(rd), m)) return false;
  uvec3 fi = m.vertices;
  hit.dist = m.dist;
  hit.position = ro + rd * m.dist;
  hit.faceNormal = m.faceNormal;
  vec3 n = normalize(textureSampleBarycoord(sceneBvhNormal, m.barycoord, fi).xyz) * m.side;
  hit.normal = dot(n, m.faceNormal) > 0.0 ? n : m.faceNormal;
  vec4 alb = textureSampleBarycoord(sceneBvhAlbedo, m.barycoord, fi);
  hit.albedo = alb.rgb;
  hit.roughness = alb.a;
  hit.emissive = textureSampleBarycoord(sceneBvhEmissive, m.barycoord, fi).rgb;
  hit.frontFace = m.side;
  hit.triangle = m.triangle;
  return true;
}

bool mergedSceneOccluded(vec3 ro, vec3 rd, float tMax) {
  return mergedOccluded(ro, sceneSafeDir(rd), tMax);
}

bool mergedSceneVisible(vec3 from, vec3 fromNormal, vec3 to) {
  vec3 d = to - from;
  float len = length(d);
  if (len <= SCENE_RAY_EPSILON) return true;
  vec3 rd = d / len;
  vec3 ro = from + fromNormal * (dot(fromNormal, rd) >= 0.0 ? SCENE_RAY_EPSILON : -SCENE_RAY_EPSILON);
  return !mergedSceneOccluded(ro, rd, length(to - ro) - SCENE_RAY_EPSILON);
}
`;

// ---------------------------------------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------------------------------------

function area(b, o = 0) {
  const dx = b[o + 3] - b[o];
  const dy = b[o + 4] - b[o + 1];
  const dz = b[o + 5] - b[o + 2];
  return dx < 0 ? 0 : 2 * (dx * dy + dy * dz + dz * dx);
}

function emptyBox() {
  return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
}

function unionInto(dst, src, o = 0) {
  for (let k = 0; k < 3; k++) {
    if (src[o + k] < dst[k]) dst[k] = src[o + k];
    if (src[o + k + 3] > dst[k + 3]) dst[k + 3] = src[o + k + 3];
  }
  return dst;
}

// Binned-SAH binary BVH with one triangle per leaf (Sec. 3.4 greedy builder input).
function buildBinary(triBox, triCent, n) {
  const cap = Math.max(1, 2 * n - 1);
  const bounds = new Float64Array(cap * 6);
  const left = new Int32Array(cap).fill(-1);
  const right = new Int32Array(cap).fill(-1);
  const start = new Uint32Array(cap);
  const count = new Uint32Array(cap);
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  let nodes = 1;
  start[0] = 0;
  count[0] = n;
  const stack = [0];
  const binBox = new Float64Array(BINS * 6);
  const binCnt = new Uint32Array(BINS);
  const rightArea = new Float64Array(BINS);
  const rightCnt = new Uint32Array(BINS);
  const tmp = emptyBox();
  while (stack.length) {
    const node = stack.pop();
    const s = start[node];
    const c = count[node];
    const nb = node * 6;
    bounds[nb] = bounds[nb + 1] = bounds[nb + 2] = Infinity;
    bounds[nb + 3] = bounds[nb + 4] = bounds[nb + 5] = -Infinity;
    let cmin0 = Infinity, cmin1 = Infinity, cmin2 = Infinity, cmax0 = -Infinity, cmax1 = -Infinity, cmax2 = -Infinity;
    for (let i = s; i < s + c; i++) {
      const t = order[i];
      for (let k = 0; k < 3; k++) {
        if (triBox[t * 6 + k] < bounds[nb + k]) bounds[nb + k] = triBox[t * 6 + k];
        if (triBox[t * 6 + k + 3] > bounds[nb + k + 3]) bounds[nb + k + 3] = triBox[t * 6 + k + 3];
      }
      const x = triCent[t * 3], y = triCent[t * 3 + 1], z = triCent[t * 3 + 2];
      if (x < cmin0) cmin0 = x;
      if (x > cmax0) cmax0 = x;
      if (y < cmin1) cmin1 = y;
      if (y > cmax1) cmax1 = y;
      if (z < cmin2) cmin2 = z;
      if (z > cmax2) cmax2 = z;
    }
    if (c === 1) continue;
    const ext = [cmax0 - cmin0, cmax1 - cmin1, cmax2 - cmin2];
    const cmin = [cmin0, cmin1, cmin2];
    let axis = ext[0] >= ext[1] && ext[0] >= ext[2] ? 0 : ext[1] >= ext[2] ? 1 : 2;
    let mid = s + (c >> 1);
    if (ext[axis] > 0) {
      let bestCost = Infinity;
      let bestAxis = -1;
      let bestSplit = -1;
      for (let a = 0; a < 3; a++) {
        if (!(ext[a] > 0)) continue;
        binCnt.fill(0);
        for (let b = 0; b < BINS; b++) {
          binBox[b * 6] = binBox[b * 6 + 1] = binBox[b * 6 + 2] = Infinity;
          binBox[b * 6 + 3] = binBox[b * 6 + 4] = binBox[b * 6 + 5] = -Infinity;
        }
        const k = BINS / ext[a];
        for (let i = s; i < s + c; i++) {
          const t = order[i];
          const b = Math.min(BINS - 1, Math.floor((triCent[t * 3 + a] - cmin[a]) * k));
          binCnt[b]++;
          for (let q = 0; q < 3; q++) {
            if (triBox[t * 6 + q] < binBox[b * 6 + q]) binBox[b * 6 + q] = triBox[t * 6 + q];
            if (triBox[t * 6 + q + 3] > binBox[b * 6 + q + 3]) binBox[b * 6 + q + 3] = triBox[t * 6 + q + 3];
          }
        }
        tmp.splice(0, 6, Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity);
        let rc = 0;
        for (let b = BINS - 1; b > 0; b--) {
          unionInto(tmp, binBox, b * 6);
          rc += binCnt[b];
          rightArea[b] = area(tmp);
          rightCnt[b] = rc;
        }
        tmp.splice(0, 6, Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity);
        let lc = 0;
        for (let b = 0; b < BINS - 1; b++) {
          unionInto(tmp, binBox, b * 6);
          lc += binCnt[b];
          if (!lc || !rightCnt[b + 1]) continue;
          const cost = area(tmp) * lc + rightArea[b + 1] * rightCnt[b + 1];
          if (cost < bestCost) {
            bestCost = cost;
            bestAxis = a;
            bestSplit = b;
          }
        }
      }
      if (bestAxis >= 0) {
        axis = bestAxis;
        const k = BINS / ext[axis];
        let i = s;
        let j = s + c - 1;
        while (i <= j) {
          const t = order[i];
          const b = Math.min(BINS - 1, Math.floor((triCent[t * 3 + axis] - cmin[axis]) * k));
          if (b <= bestSplit) i++;
          else {
            order[i] = order[j];
            order[j] = t;
            j--;
          }
        }
        mid = i;
        if (mid === s || mid === s + c) mid = s + (c >> 1);
      }
    }
    const l = nodes++;
    const r = nodes++;
    left[node] = l;
    right[node] = r;
    start[l] = s;
    count[l] = mid - s;
    start[r] = mid;
    count[r] = s + c - mid;
    stack.push(r, l);
  }
  return { bounds, left, right, start, count, order, nodes };
}

/**
 * Block-based wide BVH with merged nodes (64 B node blocks, 128 B primitive blocks) packed in RGBA32UI textures.
 * Build from any (indexed) `BufferGeometry` (positions in the space rays are given in) or from a `GpuSceneBVH`.
 */
export class MergedNodeBVH {
  /**
   * @param {{ mergeNodes?: boolean, mergeLeaves?: boolean }} [options] merging pass toggles (Sec. 3.5).
   */
  constructor({ mergeNodes = true, mergeLeaves = true } = {}) {
    this.mergeNodes = mergeNodes;
    this.mergeLeaves = mergeLeaves;
    this.nodeWords = new Uint32Array(0);
    this.primWords = new Uint32Array(0);
    this.primIds = new Uint32Array(0);
    this.primVerts = new Uint32Array(0);
    this.nodeBlockCount = 0;
    this.primBlockCount = 0;
    this.triangleCount = 0;
    this.stats = null;
    this.nodeTexture = null;
    this.primTexture = null;
    this.primIdTexture = null;
    this.primVertTexture = null;
    this.uniforms = { mnbNodes: { value: null }, mnbPrims: { value: null }, mnbPrimIds: { value: null }, mnbPrimVerts: { value: null } };
  }

  /** Builds over the baked world-space geometry of a `GpuSceneBVH`; `triangle` ids then match `sceneTrace`. */
  static fromSceneBVH(tracer, options) {
    return new MergedNodeBVH(options).build(tracer.geometry);
  }

  /**
   * Greedy build (Sec. 3.4 + 3.5) over `geometry` (indexed or not; draw range / groups ignored).
   * @param {THREE.BufferGeometry} geometry
   */
  build(geometry) {
    const t0 = performance.now();
    const pos = geometry.attributes.position;
    const index = geometry.index ? geometry.index.array : null;
    const n = (index ? index.length : pos.count) / 3;
    if (n < 1) throw new Error("MergedNodeBVH: geometry has no triangles");
    if (n >= 1 << 24) throw new Error("MergedNodeBVH: at most 2^24 triangles");
    if (pos.count > 1 << 21) throw new Error("MergedNodeBVH: at most 2^21 vertices (21-bit vertex ids per hit texel)");
    this.triangleCount = n;

    // Canonical vertices: bit-identical positions share one id so primitive blocks store each position once.
    const canonOf = new Uint32Array(pos.count);
    const canonPos = [];
    const map = new Map();
    for (let i = 0; i < pos.count; i++) {
      const x = f32(pos.getX(i)), y = f32(pos.getY(i)), z = f32(pos.getZ(i));
      const key = `${floatBits(x)},${floatBits(y)},${floatBits(z)}`;
      let id = map.get(key);
      if (id === undefined) {
        id = canonPos.length / 3;
        canonPos.push(x, y, z);
        map.set(key, id);
      }
      canonOf[i] = id;
    }
    const triV = new Uint32Array(n * 3);
    const triBox = new Float64Array(n * 6);
    const triCent = new Float64Array(n * 3);
    for (let t = 0; t < n; t++) {
      for (let j = 0; j < 3; j++) triV[t * 3 + j] = canonOf[index ? index[t * 3 + j] : t * 3 + j];
      for (let k = 0; k < 3; k++) {
        const a = canonPos[triV[t * 3] * 3 + k], b = canonPos[triV[t * 3 + 1] * 3 + k], c = canonPos[triV[t * 3 + 2] * 3 + k];
        triBox[t * 6 + k] = Math.min(a, b, c);
        triBox[t * 6 + k + 3] = Math.max(a, b, c);
        triCent[t * 3 + k] = (triBox[t * 6 + k] + triBox[t * 6 + k + 3]) * 0.5;
      }
    }
    const fits = (tris) => {
      if (tris.length > MAX_TRIS) return false;
      const seen = [];
      for (const t of tris) {
        for (let j = 0; j < 3; j++) {
          const v = triV[t * 3 + j];
          if (!seen.includes(v)) {
            seen.push(v);
            if (seen.length > MAX_VERTS) return false;
          }
        }
      }
      return true;
    };

    // 1) Binary BVH, 2) bottom-up leaf collapse while the subtree fits one primitive block.
    const bin = buildBinary(triBox, triCent, n);
    const isLeaf = (i) => bin.left[i] < 0;
    const rangeTris = (i) => Array.from(bin.order.subarray(bin.start[i], bin.start[i] + bin.count[i]));
    for (let i = bin.nodes - 1; i >= 0; i--) {
      if (isLeaf(i)) continue;
      const l = bin.left[i], r = bin.right[i];
      if (isLeaf(l) && isLeaf(r) && bin.count[i] <= MAX_TRIS && fits(rangeTris(i))) bin.left[i] = bin.right[i] = -1;
    }

    // 3) Top-down wide collapse: open the internal child with the largest area until 7 children.
    const boxOf = (i) => Array.from(bin.bounds.subarray(i * 6, i * 6 + 6));
    const collapse = (root) => {
      let kids = isLeaf(root) ? [root] : [bin.left[root], bin.right[root]];
      while (kids.length < MAX_CHILDREN) {
        let best = -1;
        let bestA = -1;
        for (let k = 0; k < kids.length; k++) {
          if (isLeaf(kids[k])) continue;
          const a = area(bin.bounds, kids[k] * 6);
          if (a > bestA) {
            bestA = a;
            best = k;
          }
        }
        if (best < 0) break;
        const o = kids[best];
        kids.splice(best, 1, bin.left[o], bin.right[o]);
      }
      return {
        entries: kids.map((k) =>
          isLeaf(k) ? { box: boxOf(k), leaf: true, target: { tris: rangeTris(k) } } : { box: boxOf(k), leaf: false, target: collapse(k) },
        ),
      };
    };
    const root = collapse(0);

    // 4) Top-down merging (Sec. 3.5): pack partially filled sibling node blocks / primitive blocks together,
    // keeping every child's own box. Greedy over consecutive siblings, new block only when the current is full.
    const queue = [root];
    for (let qi = 0; qi < queue.length; qi++) {
      const w = queue[qi];
      const inner = w.entries.filter((e) => !e.leaf);
      const leaves = w.entries.filter((e) => e.leaf);
      if (this.mergeNodes) {
        let group = null;
        for (const e of inner) {
          if (group && group.entries.length + e.target.entries.length <= MAX_CHILDREN) {
            group.entries.push(...e.target.entries);
            e.target = group;
          } else {
            group = { entries: e.target.entries.slice() };
            e.target = group;
          }
        }
      }
      if (this.mergeLeaves) {
        let group = null;
        for (const e of leaves) {
          if (group && fits(group.tris.concat(e.target.tris))) {
            group.tris.push(...e.target.tris);
            e.target = group;
          } else {
            group = { tris: e.target.tris.slice() };
            e.target = group;
          }
        }
      }
      w.entries = inner.concat(leaves);
      let last = null;
      for (const e of inner) {
        if (e.target !== last) queue.push(e.target);
        last = e.target;
      }
    }

    // 5) Layout: breadth-first; the distinct children of a block get consecutive block indices.
    const nodeBlocks = [root];
    const primBlocks = [];
    root.index = 0;
    for (let qi = 0; qi < nodeBlocks.length; qi++) {
      const w = nodeBlocks[qi];
      w.innerBase = nodeBlocks.length;
      w.leafBase = primBlocks.length;
      let lastI = null;
      let lastL = null;
      for (const e of w.entries) {
        if (!e.leaf) {
          e.merged = e.target === lastI;
          if (!e.merged) {
            e.target.index = nodeBlocks.length;
            nodeBlocks.push(e.target);
          }
          lastI = e.target;
        } else {
          e.merged = e.target === lastL;
          if (!e.merged) {
            e.target.index = primBlocks.length;
            primBlocks.push(e.target);
          }
          lastL = e.target;
        }
      }
    }
    this.nodeBlockCount = nodeBlocks.length;
    this.primBlockCount = primBlocks.length;
    this.nodeWords = new Uint32Array(nodeBlocks.length * 16);
    this.primWords = new Uint32Array(primBlocks.length * 32);
    // Per triangle (12 B, fetched on hit only): source triangle id + its three source vertex ids packed as 3 x 21 bits.
    this.primIds = new Uint32Array(n);
    this.primVerts = new Uint32Array(n * 2);
    for (const w of nodeBlocks) this._packNode(w);
    let primBase = 0;
    let trisInBlocks = 0;
    for (let b = 0; b < primBlocks.length; b++) {
      const tris = primBlocks[b].tris;
      const local = [];
      const o = b * 32;
      for (let t = 0; t < tris.length; t++) {
        let code = 0;
        for (let j = 0; j < 3; j++) {
          const v = triV[tris[t] * 3 + j];
          let li = local.indexOf(v);
          if (li < 0) {
            li = local.length;
            local.push(v);
          }
          code |= li << (4 * j);
        }
        const bit = 32 + 12 * t;
        const wi = bit >>> 5;
        const sh = bit & 31;
        this.primWords[o + wi] |= code << sh;
        if (sh > 20) this.primWords[o + wi + 1] |= code >>> (32 - sh);
        const src = tris[t];
        const va = index ? index[src * 3] : src * 3;
        const vb = index ? index[src * 3 + 1] : src * 3 + 1;
        const vc = index ? index[src * 3 + 2] : src * 3 + 2;
        const slot = (primBase + t) * 2;
        this.primIds[primBase + t] = src;
        this.primVerts[slot] = (va | (vb << 21)) >>> 0;
        this.primVerts[slot + 1] = ((vb >>> 11) | (vc << 10)) >>> 0;
      }
      this.primWords[o] = (primBase | ((tris.length - 1) << 24) | ((local.length - 1) << 27)) >>> 0;
      for (let k = 0; k < local.length; k++) {
        for (let q = 0; q < 3; q++) this.primWords[o + 4 + 3 * k + q] = floatBits(canonPos[local[k] * 3 + q]);
      }
      primBase += tris.length;
      trisInBlocks += tris.length;
    }

    // Statistics: memory-based SAH (Eq. 1 + 3) in bytes per ray, fullness, footprint.
    const rootArea = area(root.entries.reduce((b, e) => unionInto(b, e.box), emptyBox())) || 1;
    let msah = NODE_BYTES;
    let entries = 0;
    for (const w of nodeBlocks) {
      for (const e of w.entries) {
        msah += (area(e.box) / rootArea) * (e.leaf ? PRIM_BYTES : NODE_BYTES);
        entries++;
      }
    }
    this.stats = {
      triangles: n,
      nodeBlocks: nodeBlocks.length,
      primBlocks: primBlocks.length,
      nodesPerBlock: entries / nodeBlocks.length,
      trisPerPrimBlock: trisInBlocks / primBlocks.length,
      nodeBytes: nodeBlocks.length * NODE_BYTES,
      primBytes: primBlocks.length * PRIM_BYTES,
      primIdBytes: n * 12,
      bytesPerTriangle: (nodeBlocks.length * NODE_BYTES + primBlocks.length * PRIM_BYTES) / n,
      msahBytesPerRay: msah,
      buildMs: performance.now() - t0,
    };
    this._upload();
    return this;
  }

  _packNode(w) {
    const o = w.index * 16;
    const words = this.nodeWords;
    words[o] = w.innerBase;
    words[o + 1] = w.leafBase;
    const lo = emptyBox();
    for (const e of w.entries) unionInto(lo, e.box);
    const anchor = [0, 0, 0];
    const scale = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      // 24-bit float anchor (sign, 8-bit exponent, 15-bit significand) rounded toward -inf.
      let b = floatBits(f32(lo[k])) >>> 8;
      let a = bitsFloat(b << 8);
      while (a > lo[k]) {
        b = b & 0x800000 ? b + 1 : b === 0 ? 0x800001 : b - 1;
        a = bitsFloat(b << 8);
      }
      // Smallest power-of-two step whose 255 steps reach the frame maximum.
      const ext = Math.max(lo[k + 3] - a, 0);
      let e = Math.min(254, Math.max(1, 127 + Math.ceil(Math.log2(Math.max(ext / 255, 1e-38))) - 1));
      while (e < 254 && f32(a + 255 * 2 ** (e - 127)) < lo[k + 3]) e++;
      anchor[k] = a;
      scale[k] = 2 ** (e - 127);
      words[o + 2 + k] = ((b << 8) | e) >>> 0;
    }
    let imask = 0;
    let mmask = 0;
    const bytes = new Uint8Array(42).fill(0);
    for (let i = 0; i < MAX_CHILDREN; i++) {
      const e = w.entries[i];
      if (!e) {
        bytes.set([255, 255, 255, 0, 0, 0], i * 6);
        continue;
      }
      if (!e.leaf) imask |= 1 << i;
      if (e.merged) mmask |= 1 << i;
      for (let k = 0; k < 3; k++) {
        const a = anchor[k];
        const s = scale[k];
        let ql = Math.min(255, Math.max(0, Math.floor((e.box[k] - a) / s)));
        while (ql > 0 && f32(a + ql * s) > e.box[k]) ql--;
        let qh = Math.min(255, Math.max(0, Math.ceil((e.box[k + 3] - a) / s)));
        while (qh < 255 && f32(a + qh * s) < e.box[k + 3]) qh++;
        bytes[i * 6 + k] = ql;
        bytes[i * 6 + 3 + k] = qh;
      }
    }
    words[o + 5] = imask | (mmask << 8);
    // Bytes 22..63 = child boxes.
    for (let k = 0; k < 42; k++) {
      const byte = 22 + k;
      words[o + (byte >> 2)] |= bytes[k] << ((byte & 3) * 8);
    }
  }

  _upload() {
    this.dispose();
    const make = (words, texelsPerItem, items, format, internalFormat, comps) => {
      const texels = Math.max(1, items * texelsPerItem);
      const width = Math.min(TEX_WIDTH, texels);
      const height = Math.ceil(texels / width);
      const data = new Uint32Array(width * height * comps);
      data.set(words);
      const tex = new THREE.DataTexture(data, width, height, format, THREE.UnsignedIntType);
      tex.internalFormat = internalFormat;
      tex.minFilter = tex.magFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
      return tex;
    };
    this.nodeTexture = make(this.nodeWords, NODE_TEXELS, this.nodeBlockCount, THREE.RGBAIntegerFormat, "RGBA32UI", 4);
    this.primTexture = make(this.primWords, PRIM_TEXELS, this.primBlockCount, THREE.RGBAIntegerFormat, "RGBA32UI", 4);
    this.primIdTexture = make(this.primIds, 1, this.triangleCount, THREE.RedIntegerFormat, "R32UI", 1);
    this.primVertTexture = make(this.primVerts, 1, this.triangleCount, THREE.RGIntegerFormat, "RG32UI", 2);
    this.uniforms.mnbNodes.value = this.nodeTexture;
    this.uniforms.mnbPrims.value = this.primTexture;
    this.uniforms.mnbPrimIds.value = this.primIdTexture;
    this.uniforms.mnbPrimVerts.value = this.primVertTexture;
    this.stats.textureBytes = this.nodeTexture.image.data.byteLength + this.primTexture.image.data.byteLength;
    this.stats.primIdTextureBytes = this.primIdTexture.image.data.byteLength + this.primVertTexture.image.data.byteLength;
  }

  /**
   * CPU emulation of the GLSL traversal on the packed words (same block decoding, same push order).
   * Returns `{ distance, triangle, vertices: [a, b, c], barycoord: [a, b, c], side }` or `null`; `stats` (optional) accumulates
   * `texels` (16 B texel fetches), `bytes`, `nodeBlocks`, `primBlocks`, `triangleTests`.
   * @param {THREE.Vector3} origin
   * @param {THREE.Vector3} direction
   * @param {{ tMax?: number, anyHit?: boolean, stats?: object }} [opts]
   */
  raycastFirst(origin, direction, { tMax = 1e20, anyHit = false, stats = null } = {}) {
    const N = this.nodeWords;
    const P = this.primWords;
    const ro = [origin.x, origin.y, origin.z];
    const rd = [direction.x || 1e-12, direction.y || 1e-12, direction.z || 1e-12];
    const inv = [1 / rd[0], 1 / rd[1], 1 / rd[2]];
    const stackId = _stackId;
    const stackT = _stackT;
    let sp = 1;
    stackId[0] = 0;
    stackT[0] = 0;
    let best = tMax;
    let hitPrim = -1;
    const res = _res;
    const cId = _cId;
    const cT = _cT;
    while (sp > 0) {
      sp--;
      const id = stackId[sp];
      if (stackT[sp] > best) continue;
      if (id & LEAF_FLAG) {
        const o = (id & 0x7fffffff) * 32;
        const h = P[o];
        const nt = ((h >>> 24) & 7) + 1;
        const nv = (h >>> 27) + 1;
        if (stats) {
          const tx = (7 + 3 * nv) >> 2;
          stats.texels += tx;
          stats.bytes += tx * 16;
          stats.primBlocks++;
        }
        for (let t = 0; t < nt; t++) {
          const bit = 32 + 12 * t;
          const wi = bit >>> 5;
          const sh = bit & 31;
          let code = P[o + wi] >>> sh;
          if (sh > 20) code |= P[o + wi + 1] << (32 - sh);
          const ia = o + 4 + 3 * (code & 15), ib = o + 4 + 3 * ((code >>> 4) & 15), ic = o + 4 + 3 * ((code >>> 8) & 15);
          if (stats) stats.triangleTests++;
          if (intersectTriangle(ro, rd, P, ia, ib, ic, res) && res[3] < best) {
            best = res[3];
            hitPrim = (h & 0xffffff) + t;
            _hit.barycoord[0] = res[0];
            _hit.barycoord[1] = res[1];
            _hit.barycoord[2] = res[2];
            _hit.side = res[4];
            if (anyHit) {
              sp = 0;
              break;
            }
          }
        }
      } else {
        const o = id * 16;
        if (stats) {
          stats.texels += NODE_TEXELS;
          stats.bytes += NODE_BYTES;
          stats.nodeBlocks++;
        }
        const imask = N[o + 5] & 0xff;
        const mmask = (N[o + 5] >>> 8) & 0xff;
        let nc = 0;
        let nI = 0;
        let nL = 0;
        for (let k = 0; k < 3; k++) {
          _anchor[k] = bitsFloat(N[o + 2 + k] & 0xffffff00);
          _scale[k] = 2 ** ((N[o + 2 + k] & 0xff) - 127);
        }
        for (let i = 0; i < MAX_CHILDREN; i++) {
          const byte0 = 22 + 6 * i;
          for (let q = 0; q < 6; q++) {
            const b = byte0 + q;
            _q[q] = (N[o + (b >> 2)] >>> ((b & 3) * 8)) & 0xff;
          }
          if (_q[0] > _q[3]) continue;
          const merged = (mmask >> i) & 1;
          let target;
          if ((imask >> i) & 1) {
            if (!merged) nI++;
            target = N[o] + nI - 1;
          } else {
            if (!merged) nL++;
            target = (N[o + 1] + nL - 1) | LEAF_FLAG;
          }
          let t0 = -Infinity;
          let t1 = Infinity;
          for (let k = 0; k < 3; k++) {
            const lo = f32(_anchor[k] + _q[k] * _scale[k]);
            const hi = f32(_anchor[k] + _q[k + 3] * _scale[k]);
            const a = inv[k] * (lo - ro[k]);
            const b = inv[k] * (hi - ro[k]);
            t0 = Math.max(t0, Math.min(a, b));
            t1 = Math.min(t1, Math.max(a, b));
          }
          const d = Math.max(t0, 0);
          if (!(t1 >= d) || d > best) continue;
          let dup = false;
          for (let j = 0; j < nc; j++) {
            if (cId[j] === target) {
              cT[j] = Math.min(cT[j], d);
              dup = true;
            }
          }
          if (!dup) {
            cId[nc] = target;
            cT[nc] = d;
            nc++;
          }
        }
        for (let i = 1; i < nc; i++) {
          const ki = cId[i];
          const kt = cT[i];
          let j = i - 1;
          while (j >= 0 && cT[j] < kt) {
            cId[j + 1] = cId[j];
            cT[j + 1] = cT[j];
            j--;
          }
          cId[j + 1] = ki;
          cT[j + 1] = kt;
        }
        for (let i = 0; i < nc && sp < _stackId.length; i++) {
          stackId[sp] = cId[i];
          stackT[sp] = cT[i];
          sp++;
        }
      }
    }
    if (hitPrim < 0) return null;
    if (stats) {
      stats.texels += 2;
      stats.bytes += 12;
    }
    const x = this.primVerts[hitPrim * 2];
    const y = this.primVerts[hitPrim * 2 + 1];
    _hit.distance = best;
    _hit.triangle = this.primIds[hitPrim];
    _hit.vertices[0] = x & 0x1fffff;
    _hit.vertices[1] = (x >>> 21) | ((y & 0x3ff) << 11);
    _hit.vertices[2] = y >>> 10;
    return _hit;
  }

  dispose() {
    this.nodeTexture?.dispose();
    this.primTexture?.dispose();
    this.primIdTexture?.dispose();
    this.primVertTexture?.dispose();
    this.nodeTexture = this.primTexture = this.primIdTexture = this.primVertTexture = null;
    this.uniforms.mnbNodes.value = this.uniforms.mnbPrims.value = this.uniforms.mnbPrimIds.value = this.uniforms.mnbPrimVerts.value = null;
  }
}

const _stackId = new Uint32Array(64);
const _stackT = new Float64Array(64);
const _cId = new Uint32Array(MAX_CHILDREN);
const _cT = new Float64Array(MAX_CHILDREN);
const _q = new Uint32Array(6);
const _anchor = new Float64Array(3);
const _scale = new Float64Array(3);
const _res = new Float64Array(5);
const _hit = { distance: 0, triangle: 0, vertices: [0, 0, 0], barycoord: [0, 0, 0], side: 1 };
const _e1 = new Float64Array(3);
const _e2 = new Float64Array(3);
const _nn = new Float64Array(3);
const _ao = new Float64Array(3);
const _dao = new Float64Array(3);

// three-mesh-bvh `intersectsTriangle` (GLSL) in JS; vertices read as float32 bits from `W` at word offsets.
function intersectTriangle(ro, rd, W, ia, ib, ic, out) {
  for (let k = 0; k < 3; k++) {
    const a = bitsFloat(W[ia + k]);
    _e1[k] = bitsFloat(W[ib + k]) - a;
    _e2[k] = bitsFloat(W[ic + k]) - a;
    _ao[k] = ro[k] - a;
  }
  return triangleCore(rd, out);
}

function triangleCore(rd, out) {
  _nn[0] = _e1[1] * _e2[2] - _e1[2] * _e2[1];
  _nn[1] = _e1[2] * _e2[0] - _e1[0] * _e2[2];
  _nn[2] = _e1[0] * _e2[1] - _e1[1] * _e2[0];
  const det = -(rd[0] * _nn[0] + rd[1] * _nn[1] + rd[2] * _nn[2]);
  const invdet = 1 / det;
  _dao[0] = _ao[1] * rd[2] - _ao[2] * rd[1];
  _dao[1] = _ao[2] * rd[0] - _ao[0] * rd[2];
  _dao[2] = _ao[0] * rd[1] - _ao[1] * rd[0];
  const u = (_e2[0] * _dao[0] + _e2[1] * _dao[1] + _e2[2] * _dao[2]) * invdet;
  const v = -(_e1[0] * _dao[0] + _e1[1] * _dao[1] + _e1[2] * _dao[2]) * invdet;
  const t = (_ao[0] * _nn[0] + _ao[1] * _nn[1] + _ao[2] * _nn[2]) * invdet;
  const w = 1 - u - v;
  out[0] = w;
  out[1] = u;
  out[2] = v;
  out[3] = t;
  out[4] = Math.sign(det);
  return u + TRI_EPSILON >= 0 && v + TRI_EPSILON >= 0 && t + TRI_EPSILON >= 0 && w + TRI_EPSILON >= 0;
}

/** Byte size of the four three-mesh-bvh `MeshBVHUniformStruct` textures (the binary layout `sceneTrace` walks). */
export function meshBVHTextureBytes(struct) {
  return {
    bounds: struct.bvhBounds.image.data.byteLength,
    contents: struct.bvhContents.image.data.byteLength,
    index: struct.index.image.data.byteLength,
    position: struct.position.image.data.byteLength,
    total:
      struct.bvhBounds.image.data.byteLength +
      struct.bvhContents.image.data.byteLength +
      struct.index.image.data.byteLength +
      struct.position.image.data.byteLength,
  };
}

/**
 * CPU emulation of three-mesh-bvh's GLSL `_bvhIntersectFirstHit` (the traversal behind `sceneTrace`) on the packed
 * `MeshBVHUniformStruct` textures, counting texel fetches: 2 bounds texels per popped node, 1 contents texel per
 * visited node, 1 index + 3 position texels per tested triangle. Returns `{ distance, triangle }` or `null`.
 */
export function traceMeshBVHTextures(struct, origin, direction, stats = null) {
  const bounds = struct.bvhBounds.image.data;
  const contents = struct.bvhContents.image.data;
  const index = struct.index.image.data;
  const position = struct.position.image.data;
  const ro = [origin.x, origin.y, origin.z];
  const rd = [direction.x || 1e-12, direction.y || 1e-12, direction.z || 1e-12];
  const stack = _binStack;
  let sp = 0;
  stack[0] = 0;
  let best = 1e20;
  let tri = -1;
  while (sp > -1 && sp < stack.length) {
    const node = stack[sp--];
    if (stats) {
      stats.texels += 2;
      stats.bytes += 32;
    }
    let t0 = -Infinity;
    let t1 = Infinity;
    for (let k = 0; k < 3; k++) {
      const inv = 1 / rd[k];
      const a = inv * (bounds[node * 8 + k] - ro[k]);
      const b = inv * (bounds[node * 8 + 4 + k] - ro[k]);
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
    }
    const d = Math.max(t0, 0);
    if (!(t1 >= d) || d > best) continue;
    if (stats) {
      stats.texels++;
      stats.bytes += 8;
    }
    const x = contents[node * 2];
    const y = contents[node * 2 + 1];
    if (x & 0xffff0000) {
      const count = x & 0xffff;
      for (let i = y; i < y + count; i++) {
        if (stats) {
          stats.texels += 4;
          stats.bytes += 64;
          stats.triangleTests++;
        }
        const ia = index[i * 4], ib = index[i * 4 + 1], ic = index[i * 4 + 2];
        for (let k = 0; k < 3; k++) {
          const a = position[ia * 4 + k];
          _e1[k] = position[ib * 4 + k] - a;
          _e2[k] = position[ic * 4 + k] - a;
          _ao[k] = ro[k] - a;
        }
        if (triangleCore(rd, _res) && _res[3] < best) {
          best = _res[3];
          tri = i;
        }
      }
    } else {
      const left = node + 1;
      const right = node + y;
      const leftToRight = rd[x & 0xffff] >= 0;
      stack[++sp] = leftToRight ? right : left;
      stack[++sp] = leftToRight ? left : right;
    }
  }
  if (tri < 0) return null;
  _binHit.distance = best;
  _binHit.triangle = tri;
  return _binHit;
}

const _binStack = new Uint32Array(60);
const _binHit = { distance: 0, triangle: 0 };
