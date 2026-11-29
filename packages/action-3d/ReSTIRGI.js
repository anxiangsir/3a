// ReSTIR GI: one-bounce indirect illumination by spatiotemporal resampling of reconnection samples, on WebGL2
// fragment passes over the shared ReSTIR G-buffer and the GpuSceneBVH tracer.
//
// Implements Y. Ouyang, S. Liu, M. Kettunen, M. Pharr, J. Pantaleoni, "ReSTIR GI: Path Resampling for
// Real-Time Path Tracing", Computer Graphics Forum 40(8), HPG 2021, doi:10.1111/cgf.14378:
// - initial sample: cosine-sampled direction from the visible point x_v, traced to the sample point x_s; the
//   sample stores (x_s, n_s, L_o) with L_o = emission + next-event estimation at x_s (RIS over the many-light
//   buffer, one shadow ray; Lambertian at x_s);
// - temporal reuse from the reprojected pixel and spatial reuse from neighbors (Bitterli-style random disk or
//   Junkins 2026 compatibility-guided selection, shared with ReSTIRDirectLighting), each reused sample is
//   checked with a visibility ray from the current visible point (Ouyang §4.3 "unbiased" spatial reuse);
// - reservoirs are kept in the area measure of x_s, which makes the reconnection-shift Jacobian
//   (|cos φ_r| / |cos φ_q|) (|x_q - x_s|² / |x_r - x_s|²) implicit; targets p̂ = luminance of the reconnection
//   contribution f = BRDF · cos θ_v · L_o · cos φ_s / d² times visibility (x_s uses its geometric normal for the
//   area-measure conversion). Temporal MIS is the two-domain confidence-weighted balance heuristic, spatial MIS
//   defensive pairwise MIS with confidence weights (GRIS, Lin et al. 2022; official ReSTIR PT / CGNS code), each
//   tracing the cross visibility rays so every term uses p̂·V (unbiased for static scenes).
// Reductions: one bounce only (no recursive path), L_o assumed view-independent (diffuse at x_s), stale L_o
// of temporally reused samples is not re-validated (bounded by `maxConfidence`).
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import {
  createReSTIRCommonUniforms,
  updateReSTIRCommonUniforms,
  createReSTIRPassMaterial,
  createReSTIRTarget,
  RESTIR_MAX_SPATIAL_NEIGHBORS,
} from "./ReSTIRDirectLighting.js";

const GI_COMMON = /* glsl */ `
// Reservoir layout (3 MRT): (x_s, W_area), (n_s, confidence), (L_o, valid)
struct GiSample { vec3 x; vec3 n; vec3 Lo; float W; float c; bool valid; };
GiSample giFetch(sampler2D a, sampler2D b, sampler2D c, ivec2 px) {
  vec4 A = texelFetch(a, px, 0), B = texelFetch(b, px, 0), C = texelFetch(c, px, 0);
  GiSample g; g.x = A.xyz; g.W = A.w; g.n = B.xyz; g.c = B.w; g.Lo = C.rgb; g.valid = C.a > 0.5;
  return g;
}
// Reconnection contribution at surface s in the area measure of x_s (unshadowed).
vec3 giContribution(RsSurface s, GiSample g) {
  if (!g.valid) return vec3(0.0);
  vec3 d = g.x - s.pos;
  float d2 = max(dot(d, d), 1e-4);
  vec3 l = d * inversesqrt(d2);
  float cs = dot(g.n, -l);
  if (cs <= 0.0 || dot(s.n, l) <= 0.0) return vec3(0.0);
  vec3 diff, spec;
  rsBrdf(s, l, diff, spec);
  return (diff + spec) * g.Lo * (cs / d2);
}
float giTarget(RsSurface s, GiSample g) { return rsLum(giContribution(s, g)); }
bool giVisible(RsSurface s, GiSample g) { return sceneVisible(s.pos, s.n, g.x + g.n * SCENE_RAY_EPSILON); }
`;

const GI_INITIAL = /* glsl */ `
uniform int uLightCandidates;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  o0 = vec4(0.0); o1 = vec4(0.0, 1.0, 0.0, 1.0); o2 = vec4(0.0);
  RsSurface s;
  if (!rsLoad(px, s)) { o1.w = 0.0; return; }
  uint seed = rsSeed(px, 0x61u);
  // Cosine-weighted direction around n.
  float u1 = rsRand(seed), u2 = rsRand(seed);
  float r = sqrt(u1), phi = 2.0 * RS_PI * u2;
  vec3 t = normalize(abs(s.n.y) < 0.99 ? cross(s.n, vec3(0.0, 1.0, 0.0)) : cross(s.n, vec3(1.0, 0.0, 0.0)));
  vec3 b = cross(s.n, t);
  vec3 dir = normalize(t * (r * cos(phi)) + b * (r * sin(phi)) + s.n * sqrt(max(0.0, 1.0 - u1)));
  float cosv = dot(s.n, dir);
  if (cosv <= 1e-4) return;
  SceneHit hit;
  if (!sceneTrace(s.pos + s.n * SCENE_RAY_EPSILON, dir, hit)) return;
  // Outgoing radiance at x_s: emission + RIS next-event estimation (Lambertian at x_s).
  RsSurface h;
  h.pos = hit.position; h.depth = hit.dist; h.n = hit.normal; h.rough = 1.0; h.albedo = hit.albedo; h.metal = 0.0; h.view = -dir;
  vec3 Lo = hit.emissive;
  if (uLightCount > 0) {
    float wSum = 0.0, pY = 0.0;
    int y = -1;
    for (int m = 0; m < 64; m++) {
      if (m >= uLightCandidates) break;
      float pdf;
      int i = rsSampleLight(uLights, uLightCount, seed, pdf);
      if (pdf <= 0.0) continue;
      vec3 d, g;
      rsLightTerms(h, rsLight(uLights, i), d, g);
      float ph = rsLum(d);
      float w = ph / pdf;
      wSum += w;
      if (w > 0.0 && rsRand(seed) * wSum < w) { y = i; pY = ph; }
    }
    if (y >= 0) {
      RsLight L = rsLight(uLights, y);
      if (sceneVisible(h.pos, h.n, L.pos)) {
        vec3 d, g;
        rsLightTerms(h, L, d, g);
        Lo += d * (wSum / (float(uLightCandidates) * pY));
      }
    }
  }
  // The area-measure conversion (pdf, Jacobian, target cos φ_s) uses the geometric normal; the shading normal is only
  // used for the Lambertian NEE at x_s above.
  GiSample smp;
  smp.x = hit.position; smp.n = hit.faceNormal; smp.Lo = Lo; smp.c = 1.0; smp.valid = true;
  float p = giTarget(s, smp);
  // Source pdf in the area measure: (cos θ_v / π) · cos φ_s / d².
  vec3 dd = hit.position - s.pos;
  float d2 = max(dot(dd, dd), 1e-4);
  float pdfA = (cosv / RS_PI) * max(dot(hit.faceNormal, -dir), 0.0) / d2;
  float W = p > 0.0 && pdfA > 0.0 ? 1.0 / pdfA : 0.0;
  o0 = vec4(hit.position, W);
  o1 = vec4(hit.faceNormal, 1.0);
  o2 = vec4(Lo, p > 0.0 ? 1.0 : 0.0);
}`;

const GI_TEMPORAL = /* glsl */ `
uniform sampler2D uIn0; uniform sampler2D uIn1; uniform sampler2D uIn2;
uniform sampler2D uHist0; uniform sampler2D uHist1; uniform sampler2D uHist2;
uniform float uMaxConfidence;
uniform int uReproject;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  o0 = texelFetch(uIn0, px, 0); o1 = texelFetch(uIn1, px, 0); o2 = texelFetch(uIn2, px, 0);
  RsSurface s;
  if (!rsLoad(px, s)) return;
  ivec2 q = uReproject != 0 ? rsReproject(s.pos) : px;
  if (q.x < 0) return;
  RsSurface sp;
  if (!rsLoadPrev(q, sp)) return;
  if (dot(s.n, sp.n) < 0.9063 || abs(sp.depth - distance(s.pos, uPrevCamPos)) > 0.1 * sp.depth) return;
  GiSample a = giFetch(uIn0, uIn1, uIn2, px);
  GiSample b = giFetch(uHist0, uHist1, uHist2, q);
  b.c = min(b.c, uMaxConfidence);
  if (b.c <= 0.0) return;
  float pac = a.valid ? giTarget(s, a) : 0.0;
  float pap = a.valid ? giTarget(sp, a) : 0.0;
  float pbc = b.valid ? giTarget(s, b) : 0.0;
  float pbp = b.valid ? giTarget(sp, b) : 0.0;
  if (pbc > 0.0 && !giVisible(s, b)) pbc = 0.0;
  if (pap > 0.0 && !giVisible(sp, a)) pap = 0.0;
  // Balance heuristic over the two domains; both domains only ever hold samples visible from their own
  // surface, so the cross terms include visibility (unbiased reconnection reuse).
  float ma = a.c * pac > 0.0 ? a.c * pac / (a.c * pac + b.c * pap) : 0.0;
  float mb = b.c * pbp > 0.0 ? b.c * pbp / (a.c * pbc + b.c * pbp) : 0.0;
  float wa = ma * pac * a.W;
  float wb = mb * pbc * b.W;
  float wSum = wa + wb;
  uint seed = rsSeed(px, 0x62u);
  bool takeB = wSum > 0.0 && rsRand(seed) * wSum < wb;
  GiSample y = a;
  if (takeB) y = b;
  float pY = takeB ? pbc : pac;
  o0 = vec4(y.x, pY > 0.0 ? wSum / pY : 0.0);
  o1 = vec4(y.n, a.c + b.c);
  o2 = vec4(y.Lo, y.valid && pY > 0.0 ? 1.0 : 0.0);
}`;

const GI_SPATIAL = /* glsl */ `
uniform sampler2D uIn0; uniform sampler2D uIn1; uniform sampler2D uIn2;
uniform uint uPassSalt;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
// Defensive pairwise MIS with confidence weights (same form as ReSTIRDirectLighting's spatial pass) with p̂·V
// targets: per neighbor j exactly two cross visibility rays, V_c(x_s,j) and V_j(x_s,c).
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  o0 = texelFetch(uIn0, px, 0); o1 = texelFetch(uIn1, px, 0); o2 = texelFetch(uIn2, px, 0);
  RsSurface s;
  if (!rsLoad(px, s)) return;
  uint seed = rsSeed(px, 0x63u ^ uPassSalt);
  ivec2 nb[RS_MAXN];
  int k = rsSelectNeighbors(s, px, seed, nb);
  if (k == 0) return;
  GiSample gc = giFetch(uIn0, uIn1, uIn2, px);
  float pcc = gc.valid && gc.W > 0.0 ? giTarget(s, gc) : 0.0;
  bool hasC = pcc > 0.0;
  float cc = gc.c, C = gc.c;
  for (int j = 0; j < RS_MAXN; j++) { if (j >= k) break; C += texelFetch(uIn1, nb[j], 0).w; }
  float ccK = cc / float(k);
  float wSum = 0.0, pY = 0.0, mC = 0.0;
  GiSample y = gc;
  bool picked = false;
  for (int j = 0; j < RS_MAXN; j++) {
    if (j >= k) break;
    RsSurface sj;
    rsLoad(nb[j], sj);
    GiSample gj = giFetch(uIn0, uIn1, uIn2, nb[j]);
    float cj = gj.c;
    bool hasJ = gj.valid && gj.W > 0.0;
    float pjj = hasJ ? giTarget(sj, gj) : 0.0;
    float pcj = hasJ ? giTarget(s, gj) : 0.0;
    if (pcj > 0.0 && !giVisible(s, gj)) pcj = 0.0;
    float pjc = hasC ? giTarget(sj, gc) : 0.0;
    if (pjc > 0.0 && !giVisible(sj, gc)) pjc = 0.0;
    float pij = 1.0 / float(k + 1);
    if (hasC) mC += pij * ccK * pcc / (ccK * pcc + cj * pjc);
    if (pcj > 0.0) {
      float w = pij * cj * pjj / (ccK * pcj + cj * pjj) * pcj * gj.W;
      wSum += w;
      if (rsRand(seed) * wSum < w) { y = gj; pY = pcj; picked = true; }
    }
  }
  mC += 1.0 / float(k + 1);
  if (hasC) {
    float w = mC * pcc * gc.W;
    wSum += w;
    if (rsRand(seed) * wSum < w) { y = gc; pY = pcc; picked = true; }
  }
  if (!picked || pY <= 0.0) { o0 = vec4(gc.x, 0.0); o1 = vec4(gc.n, C); o2 = vec4(gc.Lo, 0.0); return; }
  o0 = vec4(y.x, wSum / pY);
  o1 = vec4(y.n, C);
  o2 = vec4(y.Lo, 1.0);
}`;

const GI_SHADE = /* glsl */ `
uniform sampler2D uIn0; uniform sampler2D uIn1; uniform sampler2D uIn2;
layout(location = 0) out vec4 oColor;
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  oColor = vec4(0.0, 0.0, 0.0, 1.0);
  RsSurface s;
  if (!rsLoad(px, s)) return;
  GiSample g = giFetch(uIn0, uIn1, uIn2, px);
  if (!g.valid || g.W <= 0.0) return;
  // Every stored sample was visibility-checked from this pixel's visible point when it was (re)selected.
  oColor = vec4(giContribution(s, g) * g.W, 1.0);
}`;

/**
 * One-bounce ReSTIR GI (Ouyang et al. 2021) sharing `direct`'s G-buffer, light buffer and tracer. Call
 * `render()` after `direct.render(scene, camera)` each frame; `texture` holds the linear HDR indirect radiance
 * (already multiplied by the visible point's BRDF). `{ temporal: false, spatialPasses: 0 }` gives the plain
 * one-sample path-traced estimator (used for references and as the no-reuse baseline).
 */
export class ReSTIRGI {
  constructor(renderer, {
    direct,
    tracer = direct?.tracer,
    lightCandidates = 8,
    temporal = true,
    reprojection = true,
    maxConfidence = 20,
    spatialPasses = 1,
    spatialNeighbors = 3,
    spatialRadius = 30,
    neighborSelection = "random",
    compatibilityCandidates = 32,
    compatibilityOmega = 0.05,
    compatibilityBeta = 8,
    earlyStop = true,
    geometryRejection = true,
    outputType = THREE.HalfFloatType,
    rng = Math.random,
  } = {}) {
    if (!direct) throw new Error("ReSTIRGI: `direct` (ReSTIRDirectLighting) is required for its G-buffer and lights");
    this.renderer = renderer;
    this.direct = direct;
    this.tracer = tracer;
    this.lightCandidates = lightCandidates;
    this.temporal = temporal;
    this.reprojection = reprojection;
    this.maxConfidence = maxConfidence;
    this.spatialPasses = spatialPasses;
    this.spatialNeighbors = spatialNeighbors;
    this.spatialRadius = spatialRadius;
    this.neighborSelection = neighborSelection;
    this.compatibilityCandidates = compatibilityCandidates;
    this.compatibilityOmega = compatibilityOmega;
    this.compatibilityBeta = compatibilityBeta;
    this.earlyStop = earlyStop;
    this.geometryRejection = geometryRejection;
    this.outputType = outputType;
    this.rng = rng;
    this.frame = 0;
    const u = (this.common = createReSTIRCommonUniforms());
    const T = tracer.uniforms;
    const io = () => ({ uIn0: { value: null }, uIn1: { value: null }, uIn2: { value: null } });
    this.initialMaterial = createReSTIRPassMaterial(GI_INITIAL, { ...u, ...T, uLightCandidates: { value: lightCandidates } }, GI_COMMON);
    this.temporalMaterial = createReSTIRPassMaterial(GI_TEMPORAL, {
      ...u, ...T, ...io(), uHist0: { value: null }, uHist1: { value: null }, uHist2: { value: null },
      uMaxConfidence: { value: maxConfidence }, uReproject: { value: 1 },
    }, GI_COMMON);
    this.spatialMaterial = createReSTIRPassMaterial(GI_SPATIAL, { ...u, ...T, ...io(), uPassSalt: { value: 0 } }, GI_COMMON);
    this.shadeMaterial = createReSTIRPassMaterial(GI_SHADE, { ...u, ...T, ...io() }, GI_COMMON);
    this.quad = new FullScreenQuad(this.initialMaterial);
    this.width = 0;
    this.height = 0;
    this._allocate();
  }

  _allocate() {
    const { width, height } = this.direct.gbuffer;
    this.width = width;
    this.height = height;
    this._targets?.forEach((t) => t.dispose());
    this.output?.dispose();
    this._targets = [0, 1, 2, 3].map(() => createReSTIRTarget(width, height, 3));
    this.history = null;
    this.output = createReSTIRTarget(width, height, 1, this.outputType, this.outputType === THREE.FloatType ? THREE.NearestFilter : THREE.LinearFilter);
    this.texture = this.output.texture;
  }

  /** Clears temporal history (e.g. after a camera cut). */
  resetHistory() {
    this.history = null;
  }

  _draw(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.quad.render(this.renderer);
  }

  _bind(m, t) {
    m.uIn0.value = t.textures[0];
    m.uIn1.value = t.textures[1];
    m.uIn2.value = t.textures[2];
  }

  /** Runs initial sampling → temporal → spatial → shading on the direct pass's current G-buffer. */
  render() {
    const r = this.renderer;
    const gb = this.direct.gbuffer;
    if (gb.width !== this.width || gb.height !== this.height) this._allocate();
    const prevTarget = r.getRenderTarget();
    const u = this.common;
    updateReSTIRCommonUniforms(u, gb, this.direct.lights, this.frame, (this.rng() * 4294967296) >>> 0);
    u.uNeighborMode.value = this.neighborSelection === "compatibility" ? 1 : 0;
    u.uNeighbors.value = Math.min(this.spatialNeighbors, RESTIR_MAX_SPATIAL_NEIGHBORS);
    u.uRadius.value = this.spatialRadius;
    u.uCandidates.value = this.compatibilityCandidates;
    u.uOmega.value = this.compatibilityOmega;
    u.uBeta.value = this.compatibilityBeta;
    u.uEarlyStop.value = this.earlyStop ? 1 : 0;
    u.uGeometryRejection.value = this.geometryRejection ? 1 : 0;

    let a = null, b = null, c = null;
    for (const t of this._targets) {
      if (t === this.history) continue;
      if (!a) a = t;
      else if (!b) b = t;
      else if (!c) c = t;
    }
    this.initialMaterial.uniforms.uLightCandidates.value = this.lightCandidates;
    this._draw(this.initialMaterial, a);
    let cur = a;
    if (this.temporal && this.history && gb.frame > 1) {
      const tm = this.temporalMaterial.uniforms;
      this._bind(tm, cur);
      tm.uHist0.value = this.history.textures[0];
      tm.uHist1.value = this.history.textures[1];
      tm.uHist2.value = this.history.textures[2];
      tm.uMaxConfidence.value = this.maxConfidence;
      tm.uReproject.value = this.reprojection ? 1 : 0;
      this._draw(this.temporalMaterial, b);
      cur = b;
    }
    const sm = this.spatialMaterial.uniforms;
    for (let k = 0; k < this.spatialPasses; k++) {
      this._bind(sm, cur);
      sm.uPassSalt.value = k * 0x9e37 + 1;
      const dst = cur === b ? c : b;
      this._draw(this.spatialMaterial, dst);
      cur = dst;
    }
    this._bind(this.shadeMaterial.uniforms, cur);
    this._draw(this.shadeMaterial, this.output);
    this.history = this.temporal ? cur : null;
    r.setRenderTarget(prevTarget);
    this.frame++;
    return this.texture;
  }

  dispose() {
    this._targets.forEach((t) => t.dispose());
    this.output.dispose();
    for (const m of [this.initialMaterial, this.temporalMaterial, this.spatialMaterial, this.shadeMaterial]) m.dispose();
    this.quad.dispose();
  }
}
