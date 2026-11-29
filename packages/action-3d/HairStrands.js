// Strand-based hair / fur for WebGL2: procedural guide + interpolated child strands, instanced camera-facing
// ribbon rendering, a d'Eon / Chiang-style R/TT/TRT fiber BCSDF (CPU + GLSL), light-space deep fiber-coverage
// maps for self-shadowing, and three shading modes over a deferred strand G-buffer:
//   "single": explicit-fiber single scattering with deep-opacity shadows;
//   "dual":   Dual Scattering — Arno Zinke, Cem Yuksel, Andreas Weber, John Keyser, "Dual Scattering Approximation
//             for Fast Multiple Scattering in Hair", ACM TOG 27(3) (SIGGRAPH 2008), DOI 10.1145/1360612.1360631
//             (global forward-scattering transmittance/spread from the coverage map + local backscatter f_back);
//   "m2":     Ruike Hu, Junqiu Zhu, Minghao Lin, Ruian Zhang, Lu Wang, Jie Guo, Yanwen Guo, Ling-Qi Yan,
//             "Efficient Fur and Hair Multiple Scattering Using Volumetric Approximation", ACM TOG 45(4) 2026,
//             DOI 10.1145/3811343 — explicit fibers for direct light; higher orders through an anisotropic
//             participating-medium proxy of the hair (fiber-coverage volume accumulated on the GPU), one stochastic
//             scattering event per pixel (BCSDF-sampled continuation + free-flight in the medium) whose next-event
//             estimate sums "octaves" (albedo^i, transmittance^(a^i), phase blended to isotropic by c^i).
//             Re-implemented from the paper and the structure of the official `hairvolume` integrator
//             (https://github.com/NJUCG/efficient-fur-hair-ms-vol-approx, GPLv3); no code was copied.
// Fiber BCSDF: E. d'Eon et al. EGSR 2011 longitudinal M_p; M. J.-Y. Chiang et al. CGF 2016 (A_p, trimmed-logistic
// N_p, roughness mappings, exact lobe sampling). Deep opacity maps: Yuksel & Keyser, CGF 2008.
import * as THREE from "three";

const PI = Math.PI;
const HALF_PI = PI * 0.5;
const TWO_PI = PI * 2;
const SQRT_PI_OVER_8 = 0.626657069;

// ---------------------------------------------------------------------------------------------------------------
// Procedural strands
// ---------------------------------------------------------------------------------------------------------------

const _q = new THREE.Quaternion();
const _n0 = new THREE.Vector3();
const _n1 = new THREE.Vector3();
const _off = new THREE.Vector3();
const _box = new THREE.Box3();

/**
 * A set of polyline strands with a fixed vertex count. `positions` holds `strandCount * vertsPerStrand` xyz
 * triples, root first. `core` is the optional opaque sphere the strands grow from (skin / scalp).
 */
export class HairStrands {
  /**
   * @param {{ positions: Float32Array, strandCount: number, vertsPerStrand: number, radius: number,
   *   core?: { center: THREE.Vector3, radius: number, albedo: THREE.Color } | null, thickness?: number,
   *   guideCount?: number }} desc
   */
  constructor({ positions, strandCount, vertsPerStrand, radius, core = null, thickness = 0.3, guideCount = 0 }) {
    this.positions = positions;
    this.strandCount = strandCount;
    this.vertsPerStrand = vertsPerStrand;
    this.radius = radius;
    this.core = core;
    this.thickness = thickness;
    this.guideCount = guideCount;
    this.version = 0;
  }

  get segmentCount() {
    return this.strandCount * (this.vertsPerStrand - 1);
  }

  /** Call after editing `positions` in place (simulation, skinning) so GPU copies refresh. */
  markDirty() {
    this.version++;
  }

  /** Bounds of all strand vertices and the core sphere, padded by the fiber radius. */
  computeBounds(target = new THREE.Box3()) {
    target.makeEmpty();
    const p = this.positions;
    for (let i = 0; i < p.length; i += 3) {
      _off.set(p[i], p[i + 1], p[i + 2]);
      target.expandByPoint(_off);
    }
    if (this.core) {
      _box.min.copy(this.core.center).addScalar(-this.core.radius);
      _box.max.copy(this.core.center).addScalar(this.core.radius);
      target.union(_box);
    }
    return target.expandByScalar(this.radius * 2);
  }

  /**
   * Dense fur on a sphere: `guideCount` guides grown along the surface normal with lean, droop and curl; children
   * are rooted uniformly on the sphere and interpolate the 3 nearest guides (inverse-distance weights, guide offsets
   * rotated into the child's normal frame) plus clumping and tip frizz.
   */
  static furBall({
    center = new THREE.Vector3(), coreRadius = 0.5, furLength = 0.3, guideCount = 160, strandCount = 8000,
    vertsPerStrand = 8, radius = 0.004, lean = 0.55, droop = 0.35, curl = 0.25, frizz = 0.12, clump = 0.25,
    coreAlbedo = new THREE.Color(0.04, 0.03, 0.03), rng = Math.random,
  } = {}) {
    const V = vertsPerStrand;
    const guides = new Float32Array(guideCount * V * 3);
    const guideRoots = new Float32Array(guideCount * 3);
    const seg = furLength / (V - 1);
    const dir = new THREE.Vector3();
    const p = new THREE.Vector3();
    const side = new THREE.Vector3();
    for (let g = 0; g < guideCount; g++) {
      // Fibonacci sphere roots.
      const y = 1 - (2 * (g + 0.5)) / guideCount;
      const r = Math.sqrt(1 - y * y);
      const a = g * 2.399963229728653;
      _n0.set(Math.cos(a) * r, y, Math.sin(a) * r);
      guideRoots.set([_n0.x, _n0.y, _n0.z], g * 3);
      side.set(rng() - 0.5, rng() - 0.5, rng() - 0.5).cross(_n0).normalize();
      dir.copy(_n0).addScaledVector(side, lean * (0.5 + rng())).normalize();
      p.copy(_n0).multiplyScalar(coreRadius);
      const curlPhase = rng() * TWO_PI;
      for (let j = 0; j < V; j++) {
        guides.set([p.x - _n0.x * coreRadius, p.y - _n0.y * coreRadius, p.z - _n0.z * coreRadius], (g * V + j) * 3);
        dir.y -= droop / V;
        _n1.copy(side).applyAxisAngle(dir, curlPhase + j * 1.3);
        dir.addScaledVector(_n1, curl / V).normalize();
        p.addScaledVector(dir, seg);
        const d = p.length();
        if (d < coreRadius + seg * 0.25) p.multiplyScalar((coreRadius + seg * 0.25) / d);
      }
    }
    const positions = new Float32Array(strandCount * V * 3);
    const near = [0, 0, 0];
    const nearD = [0, 0, 0];
    const tipJ = new THREE.Vector3();
    for (let s = 0; s < strandCount; s++) {
      const u = rng() * 2 - 1;
      const phi = rng() * TWO_PI;
      const rr = Math.sqrt(1 - u * u);
      _n0.set(Math.cos(phi) * rr, u, Math.sin(phi) * rr);
      nearD[0] = nearD[1] = nearD[2] = Infinity;
      for (let g = 0; g < guideCount; g++) {
        const dx = guideRoots[g * 3] - _n0.x, dy = guideRoots[g * 3 + 1] - _n0.y, dz = guideRoots[g * 3 + 2] - _n0.z;
        const d = dx * dx + dy * dy + dz * dz;
        if (d < nearD[2]) {
          let k = 2;
          while (k > 0 && d < nearD[k - 1]) { nearD[k] = nearD[k - 1]; near[k] = near[k - 1]; k--; }
          nearD[k] = d; near[k] = g;
        }
      }
      let wsum = 0;
      const w = [0, 0, 0];
      for (let k = 0; k < 3; k++) { w[k] = 1 / (nearD[k] + 1e-4); wsum += w[k]; }
      const lenScale = 0.8 + rng() * 0.3;
      const clumpAmt = clump * rng();
      tipJ.set(rng() - 0.5, rng() - 0.5, rng() - 0.5).multiplyScalar(frizz * furLength);
      for (let j = 0; j < V; j++) {
        p.set(0, 0, 0);
        for (let k = 0; k < 3; k++) {
          const g = near[k];
          _n1.set(guideRoots[g * 3], guideRoots[g * 3 + 1], guideRoots[g * 3 + 2]);
          _q.setFromUnitVectors(_n1, _n0);
          const o = (g * V + j) * 3;
          _off.set(guides[o], guides[o + 1], guides[o + 2]).applyQuaternion(_q);
          p.addScaledVector(_off, w[k] / wsum);
        }
        // Clump toward the nearest guide's own (unrotated) shape near the tip.
        const g0 = near[0];
        const o0 = (g0 * V + j) * 3;
        const t = j / (V - 1);
        _off.set(guides[o0], guides[o0 + 1], guides[o0 + 2]);
        p.lerp(_off, clumpAmt * t * t).multiplyScalar(lenScale);
        p.addScaledVector(tipJ, t * t);
        p.addScaledVector(_n0, coreRadius);
        const d = p.length();
        if (j > 0 && d < coreRadius + furLength * 0.02) p.multiplyScalar((coreRadius + furLength * 0.02) / d);
        p.add(center);
        positions.set([p.x, p.y, p.z], (s * V + j) * 3);
      }
    }
    return new HairStrands({
      positions, strandCount, vertsPerStrand: V, radius, guideCount, thickness: furLength * 1.2,
      core: { center: center.clone(), radius: coreRadius, albedo: coreAlbedo.clone() },
    });
  }

  /**
   * Long hair on a spherical head: guides rooted on the scalp (upper / back cap) leave along the normal, bend
   * toward gravity and slide around the head sphere; children interpolate the 3 nearest guides with clumping and a
   * per-strand wave.
   */
  static longHair({
    center = new THREE.Vector3(), headRadius = 0.5, length = 1.1, guideCount = 140, strandCount = 6000,
    vertsPerStrand = 16, radius = 0.0035, wave = 0.04, clump = 0.35, frizz = 0.05,
    coreAlbedo = new THREE.Color(0.35, 0.22, 0.17), rng = Math.random,
  } = {}) {
    const V = vertsPerStrand;
    const seg = length / (V - 1);
    const scalp = (n) => n.y > -0.15 && !(n.z > 0.35 && n.y < 0.55);
    const roots = [];
    while (roots.length < guideCount) {
      const u = rng() * 2 - 1, phi = rng() * TWO_PI, rr = Math.sqrt(1 - u * u);
      const n = new THREE.Vector3(Math.cos(phi) * rr, u, Math.sin(phi) * rr);
      if (scalp(n)) roots.push(n);
    }
    const guides = new Float32Array(guideCount * V * 3);
    const p = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const minR = headRadius * 1.04;
    for (let g = 0; g < guideCount; g++) {
      const n = roots[g];
      p.copy(n).multiplyScalar(headRadius);
      dir.copy(n);
      for (let j = 0; j < V; j++) {
        guides.set([p.x, p.y, p.z], (g * V + j) * 3);
        dir.y -= 0.55;
        dir.z -= 0.08;
        dir.normalize();
        p.addScaledVector(dir, seg);
        const d = p.length();
        if (d < minR) {
          p.multiplyScalar(minR / d);
          _n1.copy(p).normalize();
          dir.addScaledVector(_n1, -dir.dot(_n1)).normalize();
        }
      }
    }
    const positions = new Float32Array(strandCount * V * 3);
    const near = [0, 0, 0];
    const nearD = [0, 0, 0];
    const w = [0, 0, 0];
    for (let s = 0; s < strandCount; s++) {
      do {
        const u = rng() * 2 - 1, phi = rng() * TWO_PI, rr = Math.sqrt(1 - u * u);
        _n0.set(Math.cos(phi) * rr, u, Math.sin(phi) * rr);
      } while (!scalp(_n0));
      nearD[0] = nearD[1] = nearD[2] = Infinity;
      for (let g = 0; g < guideCount; g++) {
        const d = roots[g].distanceToSquared(_n0);
        if (d < nearD[2]) {
          let k = 2;
          while (k > 0 && d < nearD[k - 1]) { nearD[k] = nearD[k - 1]; near[k] = near[k - 1]; k--; }
          nearD[k] = d; near[k] = g;
        }
      }
      let wsum = 0;
      for (let k = 0; k < 3; k++) { w[k] = 1 / (nearD[k] + 1e-4); wsum += w[k]; }
      const clumpAmt = clump * rng();
      const wavePhase = rng() * TWO_PI;
      const waveAmp = wave * (0.5 + rng());
      const fr = (rng() - 0.5) * frizz;
      for (let j = 0; j < V; j++) {
        const t = j / (V - 1);
        p.set(0, 0, 0);
        for (let k = 0; k < 3; k++) {
          const g = near[k];
          _q.setFromUnitVectors(roots[g], _n0);
          const o = (g * V + j) * 3;
          const o0 = g * V * 3;
          _off.set(guides[o] - guides[o0], guides[o + 1] - guides[o0 + 1], guides[o + 2] - guides[o0 + 2]).applyQuaternion(_q);
          p.addScaledVector(_off, w[k] / wsum);
        }
        p.addScaledVector(_n0, headRadius);
        const o0 = (near[0] * V + j) * 3;
        _off.set(guides[o0], guides[o0 + 1], guides[o0 + 2]);
        p.lerp(_off, clumpAmt * t);
        p.x += Math.sin(wavePhase + t * 9) * waveAmp * t + fr * t;
        p.z += Math.cos(wavePhase + t * 7) * waveAmp * t;
        const d = p.length();
        if (j > 0 && d < minR) p.multiplyScalar(minR / d);
        p.add(center);
        positions.set([p.x, p.y, p.z], (s * V + j) * 3);
      }
    }
    return new HairStrands({
      positions, strandCount, vertsPerStrand: V, radius, guideCount, thickness: headRadius * 0.6,
      core: { center: center.clone(), radius: headRadius, albedo: coreAlbedo.clone() },
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Fiber BCSDF (CPU)
// ---------------------------------------------------------------------------------------------------------------

function safeSqrt(x) {
  return Math.sqrt(x > 0 ? x : 0);
}
function safeAsin(x) {
  return Math.asin(x < -1 ? -1 : x > 1 ? 1 : x);
}
function besselI0(x) {
  let val = 0, x2i = 1, ifact = 1, i4 = 1;
  for (let i = 0; i < 10; i++) {
    if (i > 1) ifact *= i;
    val += x2i / (i4 * ifact * ifact);
    x2i *= x * x;
    i4 *= 4;
  }
  return val;
}
function logBesselI0(x) {
  return x > 12 ? x + 0.5 * (-Math.log(TWO_PI) + Math.log(1 / x) + 1 / (8 * x)) : Math.log(besselI0(x));
}
/** d'Eon longitudinal scattering function (normalized over cos(theta_i) d theta_i). */
export function hairLongitudinalM(cosThetaI, cosThetaO, sinThetaI, sinThetaO, v) {
  const a = (cosThetaI * cosThetaO) / v;
  const b = (sinThetaI * sinThetaO) / v;
  return v <= 0.1
    ? Math.exp(logBesselI0(a) - b - 1 / v + 0.6931 + Math.log(1 / (2 * v)))
    : (Math.exp(-b) * besselI0(a)) / (Math.sinh(1 / v) * 2 * v);
}
function fresnelDielectric(cosThetaI, eta) {
  const c = Math.min(1, Math.max(0, cosThetaI));
  const sinI = safeSqrt(1 - c * c);
  const sinT = sinI / eta;
  if (sinT >= 1) return 1;
  const cosT = safeSqrt(1 - sinT * sinT);
  const rPar = (eta * c - cosT) / (eta * c + cosT);
  const rPerp = (c - eta * cosT) / (c + eta * cosT);
  return 0.5 * (rPar * rPar + rPerp * rPerp);
}
function logistic(x, s) {
  const e = Math.exp(-Math.abs(x) / s);
  return e / (s * (1 + e) * (1 + e));
}
function logisticCdf(x, s) {
  return 1 / (1 + Math.exp(-x / s));
}
function trimmedLogistic(x, s) {
  return logistic(x, s) / (logisticCdf(PI, s) - logisticCdf(-PI, s));
}
function sampleTrimmedLogistic(u, s) {
  const lo = logisticCdf(-PI, s);
  const k = logisticCdf(PI, s) - lo;
  const x = -s * Math.log(1 / (u * k + lo) - 1);
  return Math.min(PI, Math.max(-PI, x));
}
function wrapPi(x) {
  while (x > PI) x -= TWO_PI;
  while (x < -PI) x += TWO_PI;
  return x;
}
function lobePhi(p, gammaO, gammaT) {
  return 2 * p * gammaT - 2 * gammaO + p * PI;
}

/**
 * Far-field hair fiber BCSDF with R, TT, TRT and a TRRT+ residual (d'Eon 2011 M_p, Chiang 2016 A_p / N_p), used by
 * every shading mode and by the path-traced reference. Local frame: x = fiber tangent (sin(theta) = w.x), the
 * azimuth phi is measured in the normal plane and `h` in [-1, 1] is the offset across the fiber. All `S` values
 * are f * |cos| so that L_o = integral of L_i * S d(omega_i); sum over lobes of A_p is the fiber albedo.
 */
export class HairFiberBCSDF {
  /**
   * @param {{ sigmaA?: number[], betaM?: number, betaN?: number, alphaDeg?: number, eta?: number }} [params]
   */
  constructor(params = {}) {
    this.sigmaA = new Float64Array(3);
    this.v = new Float64Array(4);
    this.sin2kAlpha = new Float64Array(3);
    this.cos2kAlpha = new Float64Array(3);
    this.ap = new Float64Array(12);
    this.apPdf = new Float64Array(4);
    this._s3 = new Float64Array(3);
    this.betaM = 0.3;
    this.betaN = 0.3;
    this.alphaDeg = 2;
    this.eta = 1.55;
    this.s = 0;
    this.gammaT = 0;
    this.version = 0;
    this.set({ sigmaA: [0.25, 0.4, 0.75], ...params });
  }

  /** Update parameters; recomputes the roughness-derived variances, logistic scale and cuticle tilt terms. */
  set({ sigmaA, betaM, betaN, alphaDeg, eta } = {}) {
    if (sigmaA) for (let c = 0; c < 3; c++) this.sigmaA[c] = sigmaA[c];
    if (betaM !== undefined) this.betaM = betaM;
    if (betaN !== undefined) this.betaN = betaN;
    if (alphaDeg !== undefined) this.alphaDeg = alphaDeg;
    if (eta !== undefined) this.eta = eta;
    const bm = this.betaM, bn = this.betaN;
    const v0 = (0.726 * bm + 0.812 * bm * bm + 3.7 * Math.pow(bm, 20)) ** 2;
    this.v[0] = v0;
    this.v[1] = 0.25 * v0;
    this.v[2] = 4 * v0;
    this.v[3] = 4 * v0;
    this.s = SQRT_PI_OVER_8 * (0.265 * bn + 1.194 * bn * bn + 5.372 * Math.pow(bn, 22));
    this.sin2kAlpha[0] = Math.sin((this.alphaDeg * PI) / 180);
    this.cos2kAlpha[0] = safeSqrt(1 - this.sin2kAlpha[0] ** 2);
    for (let i = 1; i < 3; i++) {
      this.sin2kAlpha[i] = 2 * this.cos2kAlpha[i - 1] * this.sin2kAlpha[i - 1];
      this.cos2kAlpha[i] = this.cos2kAlpha[i - 1] ** 2 - this.sin2kAlpha[i - 1] ** 2;
    }
    this.version++;
    return this;
  }

  /** Absorption coefficient from eumelanin / pheomelanin concentrations (Chiang et al. 2016 / pbrt-v3). */
  static sigmaAFromMelanin(eumelanin, pheomelanin = 0, out = [0, 0, 0]) {
    out[0] = eumelanin * 0.419 + pheomelanin * 0.187;
    out[1] = eumelanin * 0.697 + pheomelanin * 0.4;
    out[2] = eumelanin * 1.37 + pheomelanin * 1.05;
    return out;
  }

  /**
   * Hair color slider: t = 0 black-brown (eumelanin 8), 0.5 blond (0.3), 1 white (0.02); log-interpolated.
   * @returns {number[]} sigmaA
   */
  static sigmaAFromHairTone(t, out = [0, 0, 0]) {
    const k = Math.min(1, Math.max(0, t));
    const eu = k < 0.5 ? 8 * Math.pow(0.3 / 8, k * 2) : 0.3 * Math.pow(0.02 / 0.3, k * 2 - 1);
    const pheo = 0.12 * (1 - Math.abs(2 * k - 1));
    return HairFiberBCSDF.sigmaAFromMelanin(eu, pheo, out);
  }

  /** Lobe attenuations A_p(h) per RGB into `this.ap` ([p*3 + c]); sets `this.gammaT`. */
  attenuation(sinThetaO, cosThetaO, h) {
    const eta = this.eta;
    const cO = Math.max(cosThetaO, 1e-4);
    const sinThetaT = sinThetaO / eta;
    const cosThetaT = safeSqrt(1 - sinThetaT * sinThetaT);
    const etap = Math.sqrt(eta * eta - sinThetaO * sinThetaO) / cO;
    const sinGammaT = h / etap;
    const cosGammaT = safeSqrt(1 - sinGammaT * sinGammaT);
    this.gammaT = safeAsin(sinGammaT);
    const f = fresnelDielectric(cO * safeSqrt(1 - h * h), eta);
    const ap = this.ap;
    for (let c = 0; c < 3; c++) {
      const T = Math.exp(-this.sigmaA[c] * ((2 * cosGammaT) / cosThetaT));
      const a1 = (1 - f) * (1 - f) * T;
      const a2 = a1 * T * f;
      ap[c] = f;
      ap[3 + c] = a1;
      ap[6 + c] = a2;
      ap[9 + c] = (a2 * f * T) / (1 - T * f);
    }
    return ap;
  }

  _rotSin(p, sinO, cosO) {
    const s = this.sin2kAlpha, c = this.cos2kAlpha;
    if (p === 0) return sinO * c[1] - cosO * s[1];
    if (p === 1) return sinO * c[0] + cosO * s[0];
    if (p === 2) return sinO * c[2] + cosO * s[2];
    return sinO;
  }
  _rotCos(p, sinO, cosO) {
    const s = this.sin2kAlpha, c = this.cos2kAlpha;
    if (p === 0) return Math.abs(cosO * c[1] + sinO * s[1]);
    if (p === 1) return Math.abs(cosO * c[0] - sinO * s[0]);
    if (p === 2) return Math.abs(cosO * c[2] - sinO * s[2]);
    return cosO;
  }

  /**
   * S(wo, wi) = sum_p M_p A_p N_p (+ residual) for the local angles; phi = phi_i - phi_o. `vExtra` widens every
   * longitudinal lobe (dual-scattering spread / orientation variance). Writes RGB into `out` and returns it.
   */
  evalLocal(sinThetaO, cosThetaO, sinThetaI, cosThetaI, phi, h, vExtra, out) {
    const ap = this.attenuation(sinThetaO, cosThetaO, h);
    const gammaO = safeAsin(h);
    const gammaT = this.gammaT;
    out[0] = out[1] = out[2] = 0;
    for (let p = 0; p < 3; p++) {
      const m = hairLongitudinalM(cosThetaI, this._rotCos(p, sinThetaO, cosThetaO), sinThetaI,
        this._rotSin(p, sinThetaO, cosThetaO), this.v[p] + vExtra);
      const mn = m * trimmedLogistic(wrapPi(phi - lobePhi(p, gammaO, gammaT)), this.s);
      out[0] += mn * ap[p * 3];
      out[1] += mn * ap[p * 3 + 1];
      out[2] += mn * ap[p * 3 + 2];
    }
    const m3 = hairLongitudinalM(cosThetaI, cosThetaO, sinThetaI, sinThetaO, this.v[3] + vExtra) / TWO_PI;
    out[0] += m3 * ap[9];
    out[1] += m3 * ap[10];
    out[2] += m3 * ap[11];
    return out;
  }

  /**
   * Importance-samples wi for (wo, h) with four uniforms. `out` receives
   * [sinThetaI, cosThetaI, phi (= phi_i - phi_o), pdf, S.r, S.g, S.b]; returns the pdf (0 on failure).
   */
  sampleLocal(sinThetaO, cosThetaO, h, u0, u1, u2, u3, out) {
    const ap = this.attenuation(sinThetaO, cosThetaO, h);
    const gammaO = safeAsin(h);
    const gammaT = this.gammaT;
    const pdfAp = this.apPdf;
    let sum = 0;
    for (let k = 0; k < 4; k++) {
      pdfAp[k] = (ap[k * 3] + ap[k * 3 + 1] + ap[k * 3 + 2]) / 3;
      sum += pdfAp[k];
    }
    if (!(sum > 0)) return (out[3] = 0);
    for (let k = 0; k < 4; k++) pdfAp[k] /= sum;
    let p = 0;
    for (let acc = pdfAp[0]; p < 3 && u0 >= acc; acc += pdfAp[++p]);
    const sinOp = this._rotSin(p, sinThetaO, cosThetaO);
    const cosOp = this._rotCos(p, sinThetaO, cosThetaO);
    const v = this.v[p];
    const uu = Math.max(u2, 1e-5);
    const cosTheta = 1 + v * Math.log(uu + (1 - uu) * Math.exp(-2 / v));
    const sinTheta = safeSqrt(1 - cosTheta * cosTheta);
    const cosPhi = Math.cos(TWO_PI * u3);
    const sinThetaI = Math.min(1, Math.max(-1, -cosTheta * sinOp + sinTheta * cosPhi * cosOp));
    const cosThetaI = safeSqrt(1 - sinThetaI * sinThetaI);
    const dphi = p < 3 ? wrapPi(lobePhi(p, gammaO, gammaT) + sampleTrimmedLogistic(u1, this.s)) : TWO_PI * u1 - PI;
    let pdf = 0;
    for (let k = 0; k < 3; k++) {
      pdf += hairLongitudinalM(cosThetaI, this._rotCos(k, sinThetaO, cosThetaO), sinThetaI, this._rotSin(k, sinThetaO, cosThetaO), this.v[k])
        * pdfAp[k] * trimmedLogistic(wrapPi(dphi - lobePhi(k, gammaO, gammaT)), this.s);
    }
    pdf += (hairLongitudinalM(cosThetaI, cosThetaO, sinThetaI, sinThetaO, this.v[3]) * pdfAp[3]) / TWO_PI;
    out[0] = sinThetaI;
    out[1] = cosThetaI;
    out[2] = dphi;
    out[3] = pdf;
    this.evalLocal(sinThetaO, cosThetaO, sinThetaI, cosThetaI, dphi, h, 0, this._s3);
    out[4] = this._s3[0];
    out[5] = this._s3[1];
    out[6] = this._s3[2];
    return pdf;
  }

  /**
   * Precomputes the shading tables (RGBA rows over theta in [-pi/2, pi/2], `n` texel centers):
   * row 0 forward attenuation a_f (rgb) + mean forward shift; row 1 a_b + backward shift; row 2 A_b (Zinke eq. 11-14)
   * + forward variance beta_f^2; row 3 Delta_b (eq. 16) + backward variance beta_b^2; row 4 sigma_b^2 (eq. 17);
   * row 5 fiber albedo (sum A_p, h-averaged); row 6 transmissive albedo (TT + TRT + residual, the M2 medium
   * albedo); rows 7.. : N^G_p(theta, phi) (eq. 25, A_p-weighted, h-averaged) for
   * p = R, TT, TRT(+residual), phi along x. Returns { data, width, height }.
   */
  buildTables(n = 32, hSamples = 16, phiSamples = 64, spreadSamples = 16) {
    const width = n;
    const height = 7 + 3 * n;
    const data = new Float32Array(width * height * 4);
    const alphaRad = (this.alphaDeg * PI) / 180;
    const shift = [-2 * alphaRad, alphaRad, 4 * alphaRad, 0];
    const Ef = new Float64Array(12);
    const Eb = new Float64Array(12);
    const G = new Float64Array(3 * n * 3);
    const nPhi = new Float64Array(phiSamples);
    for (let i = 0; i < n; i++) {
      const theta = -HALF_PI + ((i + 0.5) / n) * PI;
      const sinO = Math.sin(theta), cosO = Math.cos(theta);
      Ef.fill(0);
      Eb.fill(0);
      G.fill(0, 0, 3 * n * 3);
      for (let k = 0; k < hSamples; k++) {
        const h = -1 + ((k + 0.5) / hSamples) * 2;
        const ap = this.attenuation(sinO, cosO, h);
        const gammaO = safeAsin(h);
        const gammaT = this.gammaT;
        for (let p = 0; p < 4; p++) {
          let fwd = 0.5;
          if (p < 3) {
            fwd = 0;
            for (let q = 0; q < phiSamples; q++) {
              const phi = -PI + ((q + 0.5) / phiSamples) * TWO_PI;
              const nv = trimmedLogistic(wrapPi(phi - lobePhi(p, gammaO, gammaT)), this.s);
              nPhi[q] = nv;
              if (Math.abs(phi) > HALF_PI) fwd += nv;
            }
            fwd *= TWO_PI / phiSamples;
            // N^G_p(theta, phi) = (1/pi) * integral_{-pi/2}^{pi/2} N_p(phi + phi') dphi'
            for (let m = 0; m < n; m++) {
              const phi = -PI + ((m + 0.5) / n) * TWO_PI;
              let ng = 0;
              for (let q = 0; q < spreadSamples; q++) {
                const pp = phi - HALF_PI + ((q + 0.5) / spreadSamples) * PI;
                ng += trimmedLogistic(wrapPi(pp - lobePhi(p, gammaO, gammaT)), this.s);
              }
              ng /= spreadSamples;
              for (let c = 0; c < 3; c++) G[(p * n + m) * 3 + c] += (ap[p * 3 + c] * ng) / hSamples;
            }
          } else {
            for (let m = 0; m < n; m++) for (let c = 0; c < 3; c++) G[(2 * n + m) * 3 + c] += ap[9 + c] / TWO_PI / hSamples;
          }
          for (let c = 0; c < 3; c++) {
            Ef[p * 3 + c] += (ap[p * 3 + c] * fwd) / hSamples;
            Eb[p * 3 + c] += (ap[p * 3 + c] * (1 - fwd)) / hSamples;
          }
        }
      }
      let wf = 0, wb = 0, af = 0, ab = 0, vf = 0, vb = 0;
      for (let p = 0; p < 4; p++) {
        const ef = (Ef[p * 3] + Ef[p * 3 + 1] + Ef[p * 3 + 2]) / 3;
        const eb = (Eb[p * 3] + Eb[p * 3 + 1] + Eb[p * 3 + 2]) / 3;
        wf += ef; wb += eb;
        af += ef * shift[p]; ab += eb * shift[p];
        vf += ef * this.v[p]; vb += eb * this.v[p];
      }
      const alphaF = wf > 0 ? af / wf : 0, alphaB = wb > 0 ? ab / wb : 0;
      const betaF2 = wf > 0 ? vf / wf : this.v[1], betaB2 = wb > 0 ? vb / wb : this.v[0];
      const betaF = Math.sqrt(betaF2), betaB = Math.sqrt(betaB2);
      const row = (r) => (r * width + i) * 4;
      for (let c = 0; c < 3; c++) {
        let aF = 0, aB = 0, alb = 0;
        for (let p = 0; p < 4; p++) { aF += Ef[p * 3 + c]; aB += Eb[p * 3 + c]; }
        alb = aF + aB;
        aF = Math.min(aF, 0.9999);
        const af2 = aF * aF;
        const one = 1 - af2;
        const A1 = (aB * af2) / one;
        const A3 = (aB ** 3 * af2) / one ** 3;
        const Ab = A1 + A3;
        const deltaB = alphaB * (1 - (2 * aB * aB) / (one * one)) + alphaF * ((2 * one * one + 4 * af2 * aB * aB) / one ** 3);
        const sigB = aB > 1e-6
          ? ((1 + 0.7 * af2) * (aB * Math.sqrt(2 * betaF2 + betaB2) + aB ** 3 * Math.sqrt(2 * betaF2 + 3 * betaB2)))
            / (aB + aB ** 3 * (2 * betaF + 3 * betaB))
          : betaB;
        data[row(0) + c] = aF;
        data[row(1) + c] = aB;
        data[row(2) + c] = Ab;
        data[row(3) + c] = deltaB;
        data[row(4) + c] = sigB * sigB;
        data[row(5) + c] = alb;
        data[row(6) + c] = alb - (Ef[c] + Eb[c]);
      }
      data[row(0) + 3] = alphaF;
      data[row(1) + 3] = alphaB;
      data[row(2) + 3] = betaF2;
      data[row(3) + 3] = betaB2;
      for (let p = 0; p < 3; p++) {
        for (let m = 0; m < n; m++) {
          const o = ((7 + p * n + i) * width + m) * 4;
          for (let c = 0; c < 3; c++) data[o + c] = G[(p * n + m) * 3 + c];
          data[o + 3] = 1;
        }
      }
    }
    return { data, width, height };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// GLSL fiber BCSDF (mirrors HairFiberBCSDF; uniforms set by HairRenderer)
// ---------------------------------------------------------------------------------------------------------------

/** GLSL (ES 3.0) port of `HairFiberBCSDF.evalLocal` / `sampleLocal` plus small helpers. */
export const HAIR_FIBER_GLSL = /* glsl */ `
#define HAIR_PI 3.14159265358979
#define HAIR_HALF_PI 1.5707963267949
#define HAIR_TWO_PI 6.28318530717959
uniform vec3 uSigmaA;
uniform vec4 uHairV;
uniform float uHairS;
uniform vec3 uSin2kAlpha;
uniform vec3 uCos2kAlpha;
uniform float uEta;
float hairSafeSqrt(float x) { return sqrt(max(x, 0.0)); }
float hairI0(float x) {
  float val = 0.0, x2i = 1.0, ifact = 1.0, i4 = 1.0;
  for (int i = 0; i < 10; i++) {
    if (i > 1) ifact *= float(i);
    val += x2i / (i4 * ifact * ifact);
    x2i *= x * x;
    i4 *= 4.0;
  }
  return val;
}
float hairLogI0(float x) {
  return x > 12.0 ? x + 0.5 * (-log(HAIR_TWO_PI) + log(1.0 / x) + 1.0 / (8.0 * x)) : log(hairI0(x));
}
float hairMp(float cosI, float cosO, float sinI, float sinO, float v) {
  float a = cosI * cosO / v;
  float b = sinI * sinO / v;
  if (v <= 0.1) return exp(hairLogI0(a) - b - 1.0 / v + 0.6931 + log(1.0 / (2.0 * v)));
  return exp(-b) * hairI0(a) / (sinh(1.0 / v) * 2.0 * v);
}
float hairFresnel(float cosI, float eta) {
  float c = clamp(cosI, 0.0, 1.0);
  float sinT = hairSafeSqrt(1.0 - c * c) / eta;
  if (sinT >= 1.0) return 1.0;
  float cosT = hairSafeSqrt(1.0 - sinT * sinT);
  float rPar = (eta * c - cosT) / (eta * c + cosT);
  float rPerp = (c - eta * cosT) / (c + eta * cosT);
  return 0.5 * (rPar * rPar + rPerp * rPerp);
}
float hairLogistic(float x, float s) { float e = exp(-abs(x) / s); return e / (s * (1.0 + e) * (1.0 + e)); }
float hairLogisticCdf(float x, float s) { return 1.0 / (1.0 + exp(-x / s)); }
float hairTrimmedLogistic(float x, float s) { return hairLogistic(x, s) / (hairLogisticCdf(HAIR_PI, s) - hairLogisticCdf(-HAIR_PI, s)); }
float hairSampleTrimmedLogistic(float u, float s) {
  float lo = hairLogisticCdf(-HAIR_PI, s);
  float k = hairLogisticCdf(HAIR_PI, s) - lo;
  return clamp(-s * log(1.0 / (u * k + lo) - 1.0), -HAIR_PI, HAIR_PI);
}
float hairWrapPi(float x) { return x - HAIR_TWO_PI * floor((x + HAIR_PI) / HAIR_TWO_PI); }
float hairLobePhi(float p, float gO, float gT) { return 2.0 * p * gT - 2.0 * gO + p * HAIR_PI; }
void hairRot(int p, float sinO, float cosO, out float s, out float c) {
  if (p == 0) { s = sinO * uCos2kAlpha.y - cosO * uSin2kAlpha.y; c = abs(cosO * uCos2kAlpha.y + sinO * uSin2kAlpha.y); }
  else if (p == 1) { s = sinO * uCos2kAlpha.x + cosO * uSin2kAlpha.x; c = abs(cosO * uCos2kAlpha.x - sinO * uSin2kAlpha.x); }
  else if (p == 2) { s = sinO * uCos2kAlpha.z + cosO * uSin2kAlpha.z; c = abs(cosO * uCos2kAlpha.z - sinO * uSin2kAlpha.z); }
  else { s = sinO; c = cosO; }
}
// A_p(h) for p = 0..3 (rgb); returns gammaT through the out parameter.
void hairAttenuation(float sinO, float cosO, float h, out vec3 a0, out vec3 a1, out vec3 a2, out vec3 a3, out float gammaT) {
  float cO = max(cosO, 1e-4);
  float sinT = sinO / uEta;
  float cosT = hairSafeSqrt(1.0 - sinT * sinT);
  float etap = sqrt(uEta * uEta - sinO * sinO) / cO;
  float sinGT = h / etap;
  float cosGT = hairSafeSqrt(1.0 - sinGT * sinGT);
  gammaT = asin(clamp(sinGT, -1.0, 1.0));
  float f = hairFresnel(cO * hairSafeSqrt(1.0 - h * h), uEta);
  vec3 T = exp(-uSigmaA * (2.0 * cosGT / cosT));
  a0 = vec3(f);
  a1 = (1.0 - f) * (1.0 - f) * T;
  a2 = a1 * T * f;
  a3 = a2 * f * T / (1.0 - T * f);
}
vec3 hairEval(float sinO, float cosO, float sinI, float cosI, float phi, float h, float vExtra) {
  vec3 a0, a1, a2, a3; float gT;
  hairAttenuation(sinO, cosO, h, a0, a1, a2, a3, gT);
  float gO = asin(clamp(h, -1.0, 1.0));
  vec3 sum = vec3(0.0);
  float s, c;
  hairRot(0, sinO, cosO, s, c);
  sum += hairMp(cosI, c, sinI, s, uHairV.x + vExtra) * hairTrimmedLogistic(hairWrapPi(phi - hairLobePhi(0.0, gO, gT)), uHairS) * a0;
  hairRot(1, sinO, cosO, s, c);
  sum += hairMp(cosI, c, sinI, s, uHairV.y + vExtra) * hairTrimmedLogistic(hairWrapPi(phi - hairLobePhi(1.0, gO, gT)), uHairS) * a1;
  hairRot(2, sinO, cosO, s, c);
  sum += hairMp(cosI, c, sinI, s, uHairV.z + vExtra) * hairTrimmedLogistic(hairWrapPi(phi - hairLobePhi(2.0, gO, gT)), uHairS) * a2;
  sum += hairMp(cosI, cosO, sinI, sinO, uHairV.w + vExtra) / HAIR_TWO_PI * a3;
  return sum;
}
// Importance sampling (Chiang 2016): returns S and writes the sampled local angles and pdf.
vec3 hairSample(float sinO, float cosO, float h, vec4 u, out float sinI, out float cosI, out float dphi, out float pdf) {
  vec3 a0, a1, a2, a3; float gT;
  hairAttenuation(sinO, cosO, h, a0, a1, a2, a3, gT);
  float gO = asin(clamp(h, -1.0, 1.0));
  vec4 w = vec4(dot(a0, vec3(1.0)), dot(a1, vec3(1.0)), dot(a2, vec3(1.0)), dot(a3, vec3(1.0)));
  float sw = w.x + w.y + w.z + w.w;
  pdf = 0.0; sinI = 0.0; cosI = 1.0; dphi = 0.0;
  if (!(sw > 0.0)) return vec3(0.0);
  w /= sw;
  int p = u.x < w.x ? 0 : (u.x < w.x + w.y ? 1 : (u.x < w.x + w.y + w.z ? 2 : 3));
  float sOp, cOp;
  hairRot(p, sinO, cosO, sOp, cOp);
  float v = p == 0 ? uHairV.x : (p == 1 ? uHairV.y : (p == 2 ? uHairV.z : uHairV.w));
  float uu = max(u.z, 1e-5);
  float cosT = 1.0 + v * log(uu + (1.0 - uu) * exp(-2.0 / v));
  float sinT = hairSafeSqrt(1.0 - cosT * cosT);
  sinI = clamp(-cosT * sOp + sinT * cos(HAIR_TWO_PI * u.w) * cOp, -1.0, 1.0);
  cosI = hairSafeSqrt(1.0 - sinI * sinI);
  dphi = p < 3 ? hairWrapPi(hairLobePhi(float(p), gO, gT) + hairSampleTrimmedLogistic(u.y, uHairS)) : HAIR_TWO_PI * u.y - HAIR_PI;
  float s, c;
  hairRot(0, sinO, cosO, s, c);
  pdf += hairMp(cosI, c, sinI, s, uHairV.x) * w.x * hairTrimmedLogistic(hairWrapPi(dphi - hairLobePhi(0.0, gO, gT)), uHairS);
  hairRot(1, sinO, cosO, s, c);
  pdf += hairMp(cosI, c, sinI, s, uHairV.y) * w.y * hairTrimmedLogistic(hairWrapPi(dphi - hairLobePhi(1.0, gO, gT)), uHairS);
  hairRot(2, sinO, cosO, s, c);
  pdf += hairMp(cosI, c, sinI, s, uHairV.z) * w.z * hairTrimmedLogistic(hairWrapPi(dphi - hairLobePhi(2.0, gO, gT)), uHairS);
  pdf += hairMp(cosI, cosO, sinI, sinO, uHairV.w) * w.w / HAIR_TWO_PI;
  return hairEval(sinO, cosO, sinI, cosI, dphi, h, 0.0);
}
`;

// ---------------------------------------------------------------------------------------------------------------
// GPU renderer
// ---------------------------------------------------------------------------------------------------------------

const RIBBON_VERT = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uStrandPos;
uniform int uVerts;
uniform int uTexW;
uniform vec3 uEyePos;
uniform vec3 uEyeDir;
uniform float uOrtho;
uniform float uRadius;
uniform float uMinHalfWidth;
in float aVert;
in float aSide;
out vec3 vPos;
out vec3 vTan;
out float vSide;
out float vVert;
out float vWeight;
flat out int vStrand;
vec3 strandP(int s, int j) {
  int idx = s * uVerts + j;
  return texelFetch(uStrandPos, ivec2(idx % uTexW, idx / uTexW), 0).xyz;
}
void main() {
  int s = gl_InstanceID;
  int j = int(aVert + 0.5);
  vec3 p = strandP(s, j);
  vec3 t = strandP(s, min(j + 1, uVerts - 1)) - strandP(s, max(j - 1, 0));
  t = normalize(t);
  vec3 toEye = uOrtho > 0.5 ? -uEyeDir : normalize(uEyePos - p);
  vec3 y = cross(toEye, t);
  float yl = length(y);
  y = yl > 1e-6 ? y / yl : normalize(cross(t, abs(t.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  float halfW = max(uRadius, uMinHalfWidth);
  vec3 wp = p + y * (aSide * halfW);
  vPos = wp;
  vTan = t;
  vSide = aSide * halfW / uRadius;
  vVert = aVert;
  vWeight = uRadius / halfW;
  vStrand = s;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const RIBBON_GBUF_FRAG = /* glsl */ `
precision highp float;
precision highp int;
uniform int uVerts;
in vec3 vPos;
in vec3 vTan;
in float vSide;
in float vVert;
in float vWeight;
flat in int vStrand;
layout(location = 0) out vec4 g0;
layout(location = 1) out vec4 g1;
void main() {
  int seg = vStrand * (uVerts - 1) + min(int(floor(vVert)), uVerts - 2);
  g0 = vec4(vPos, clamp(vSide, -1.0, 1.0));
  g1 = vec4(normalize(vTan), float(seg) + 1.0);
}
`;

const CORE_VERT = /* glsl */ `
out vec3 vPos;
out vec3 vNrm;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vPos = wp.xyz;
  vNrm = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const CORE_GBUF_FRAG = /* glsl */ `
precision highp float;
in vec3 vPos;
in vec3 vNrm;
layout(location = 0) out vec4 g0;
layout(location = 1) out vec4 g1;
void main() {
  g0 = vec4(vPos, 0.0);
  g1 = vec4(normalize(vNrm), -1.0);
}
`;

// Light-space depth pass: MAX blending of 1/(1+z) keeps the nearest hair (r) and core (g) depth per texel.
const LIGHT_DEPTH_FRAG = /* glsl */ `
precision highp float;
uniform vec3 uLightOrigin;
uniform vec3 uLightDir;
uniform float uIsCore;
in vec3 vPos;
layout(location = 0) out vec4 o;
void main() {
  float z = dot(vPos - uLightOrigin, -uLightDir);
  float e = 1.0 / (1.0 + max(z, 0.0));
  o = uIsCore > 0.5 ? vec4(0.0, e, 0.0, 0.0) : vec4(e, 0.0, 0.0, 0.0);
}
`;

const CORE_LIGHT_VERT = /* glsl */ `
out vec3 vPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

// Deep fiber-coverage map: additive count of fibers crossed in 8 cumulative layers behind the first fiber.
const LIGHT_LAYER_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D uDomDepth;
uniform vec3 uLightOrigin;
uniform vec3 uLightDir;
uniform vec4 uLayerA;
uniform vec4 uLayerB;
in vec3 vPos;
in float vWeight;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
void main() {
  float e = texelFetch(uDomDepth, ivec2(gl_FragCoord.xy), 0).r;
  float z0 = e > 0.0 ? 1.0 / e - 1.0 : 0.0;
  float x = dot(vPos - uLightOrigin, -uLightDir) - z0;
  o0 = vWeight * vec4(step(x, uLayerA.x), step(x, uLayerA.y), step(x, uLayerA.z), step(x, uLayerA.w));
  o1 = vWeight * vec4(step(x, uLayerB.x), step(x, uLayerB.y), step(x, uLayerB.z), step(x, uLayerB.w));
}
`;

// Fiber-coverage volume: one point per strand segment and trilinear corner, additive into a 2D-tiled 3D atlas.
const VOLUME_VERT = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
uniform sampler2D uStrandPos;
uniform int uVerts;
uniform int uTexW;
uniform vec3 uVolMin;
uniform vec3 uVolSize;
uniform float uVolRes;
uniform vec2 uVolTiles;
uniform vec2 uVolAtlas;
uniform vec3 uCorner;
uniform float uRadius;
out vec4 vVal;
vec3 strandP(int s, int j) {
  int idx = s * uVerts + j;
  return texelFetch(uStrandPos, ivec2(idx % uTexW, idx / uTexW), 0).xyz;
}
void main() {
  int seg = gl_VertexID;
  int s = seg / (uVerts - 1);
  int j = seg - s * (uVerts - 1);
  vec3 a = strandP(s, j);
  vec3 b = strandP(s, j + 1);
  vec3 d = b - a;
  float len = length(d);
  vec3 g = (0.5 * (a + b) - uVolMin) / uVolSize * uVolRes - 0.5;
  vec3 base = floor(g);
  vec3 f = g - base;
  vec3 cell = base + uCorner;
  vec3 wv = mix(1.0 - f, f, uCorner);
  vec3 vox = uVolSize / uVolRes;
  float dens = wv.x * wv.y * wv.z * 2.0 * uRadius * len / (vox.x * vox.y * vox.z);
  vVal = vec4(dens, dens * d / max(len, 1e-9));
  gl_PointSize = 1.0;
  if (len <= 0.0 || any(lessThan(cell, vec3(0.0))) || any(greaterThanEqual(cell, vec3(uVolRes)))) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  float tx = mod(cell.z, uVolTiles.x);
  float ty = floor(cell.z / uVolTiles.x);
  vec2 pix = vec2(tx * uVolRes + cell.x, ty * uVolRes + cell.y) + 0.5;
  gl_Position = vec4(pix / uVolAtlas * 2.0 - 1.0, 0.0, 1.0);
}
`;

const VOLUME_FRAG = /* glsl */ `
precision highp float;
in vec4 vVal;
layout(location = 0) out vec4 o;
void main() { o = vVal; }
`;

const QUAD_VERT = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = position.xy * 0.5 + 0.5;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const SHADE_FRAG = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
${HAIR_FIBER_GLSL}
uniform sampler2D uG0;
uniform sampler2D uG1;
uniform vec3 uCamPos;
uniform vec3 uLightDir;
uniform vec3 uLightE;
uniform vec3 uAmbient;
uniform int uMode;
uniform vec3 uCoreAlbedo;
uniform sampler2D uDomDepth;
uniform sampler2D uDomL0;
uniform sampler2D uDomL1;
uniform mat4 uLightVP;
uniform vec3 uLightOrigin;
uniform vec4 uLayerA;
uniform vec4 uLayerB;
uniform float uDomBias;
uniform vec2 uDomTexel;
uniform sampler2D uTables;
uniform float uTableN;
uniform float uTableRows;
uniform vec2 uDensity;
uniform sampler2D uVol;
uniform vec3 uVolMin;
uniform vec3 uVolSize;
uniform float uVolRes;
uniform vec2 uVolTiles;
uniform vec2 uVolAtlas;
uniform vec4 uM2;
uniform float uForceSurface;
uniform float uMediumOcclusion;
uniform float uFrame;
uniform float uSeed;
in vec2 vUv;
layout(location = 0) out vec4 oDirect;
layout(location = 1) out vec4 oMs;

uvec4 gRng;
void rngInit(uvec2 px, uint frame, uint seed) { gRng = uvec4(px, frame, seed); }
vec4 rand4() {
  gRng = gRng * 1664525u + 1013904223u;
  gRng.x += gRng.y * gRng.w; gRng.y += gRng.z * gRng.x; gRng.z += gRng.x * gRng.y; gRng.w += gRng.y * gRng.z;
  gRng ^= gRng >> 16u;
  gRng.x += gRng.y * gRng.w; gRng.y += gRng.z * gRng.x; gRng.z += gRng.x * gRng.y; gRng.w += gRng.y * gRng.z;
  return vec4(gRng >> 8u) * (1.0 / 16777216.0);
}

float domCountAt(vec2 uv, float z, out float coreVis) {
  vec2 e = texture(uDomDepth, uv).rg;
  float z0 = e.r > 0.0 ? 1.0 / e.r - 1.0 : 1e9;
  float zc = e.g > 0.0 ? 1.0 / e.g - 1.0 : 1e9;
  coreVis = z > zc + uDomBias ? 0.0 : 1.0;
  float x = z - uDomBias - z0;
  if (x <= 0.0) return 0.0;
  vec4 c0 = texture(uDomL0, uv);
  vec4 c1 = texture(uDomL1, uv);
  float d[8] = float[8](uLayerA.x, uLayerA.y, uLayerA.z, uLayerA.w, uLayerB.x, uLayerB.y, uLayerB.z, uLayerB.w);
  float c[8] = float[8](c0.x, c0.y, c0.z, c0.w, c1.x, c1.y, c1.z, c1.w);
  float pd = 0.0, pc = 0.0;
  for (int k = 0; k < 8; k++) {
    if (x <= d[k]) return mix(pc, c[k], (x - pd) / max(d[k] - pd, 1e-6));
    pd = d[k]; pc = c[k];
  }
  return c[7];
}
// 3x3 PCF over the deep fiber-coverage map. Per tap the realized fiber count n gives explicit-fiber visibility
// max(0, 1 - n) (opaque fibers) and the dual-scattering forward transmittance af^n; nbar is the mean count
// (= optical depth of the medium proxy), nCond the mean count of occluded taps.
void domLookup(vec3 p, vec3 af, out float nbar, out float T, out float coreVis, out vec3 Tf, out float nCond) {
  vec4 clip = uLightVP * vec4(p, 1.0);
  vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
  float z = dot(p - uLightOrigin, -uLightDir);
  nbar = 0.0; T = 0.0; coreVis = 0.0; Tf = vec3(0.0); nCond = 0.0;
  float occ = 0.0;
  for (int dy = -1; dy <= 1; dy++) for (int dx = -1; dx <= 1; dx++) {
    float cv;
    float n = domCountAt(uv + vec2(float(dx), float(dy)) * uDomTexel, z, cv);
    nbar += n;
    T += max(0.0, 1.0 - n) * cv;
    Tf += pow(af, vec3(n)) * cv;
    coreVis += cv;
    nCond += n * cv;
    occ += min(n, 1.0) * cv;
  }
  nbar /= 9.0;
  nCond /= max(occ, 1e-3);
  T /= 9.0;
  Tf /= 9.0;
  coreVis /= 9.0;
}

vec4 hairTable(float row, float theta) {
  float u = clamp((theta + HAIR_HALF_PI) / HAIR_PI, 0.5 / uTableN, 1.0 - 0.5 / uTableN);
  return texture(uTables, vec2(u, (row + 0.5) / uTableRows));
}
vec3 hairLobeG(float p, float theta, float phi) {
  float ft = clamp((theta + HAIR_HALF_PI) / HAIR_PI * uTableN - 0.5, 0.0, uTableN - 1.0);
  float i0 = floor(ft);
  float i1 = min(i0 + 1.0, uTableN - 1.0);
  float u = (phi + HAIR_PI) / HAIR_TWO_PI;
  vec3 a = texture(uTables, vec2(u, (7.0 + p * uTableN + i0 + 0.5) / uTableRows)).rgb;
  vec3 b = texture(uTables, vec2(u, (7.0 + p * uTableN + i1 + 0.5) / uTableRows)).rgb;
  return mix(a, b, ft - i0);
}
float gauss(float x, float var) { return exp(-x * x / (2.0 * var)) / sqrt(HAIR_TWO_PI * var); }

vec4 volSlice(float k, vec2 xy) {
  if (k < 0.0 || k > uVolRes - 1.0) return vec4(0.0);
  vec2 q = clamp(xy, vec2(0.0), vec2(uVolRes - 1.0));
  vec2 tile = vec2(mod(k, uVolTiles.x), floor(k / uVolTiles.x)) * uVolRes;
  return texture(uVol, (tile + q + 0.5) / uVolAtlas);
}
vec4 volSample(vec3 p) {
  vec3 g = (p - uVolMin) / uVolSize * uVolRes - 0.5;
  float k0 = floor(g.z);
  return mix(volSlice(k0, g.xy), volSlice(k0 + 1.0, g.xy), g.z - k0);
}
// Directional extinction of the fiber medium: sigma_t = density * E[sin(angle(ray, fiber))].
float volSigmaT(vec4 v, vec3 d) {
  if (v.x <= 1e-6) return 0.0;
  float tl = length(v.yzw);
  float kappa = clamp(tl / v.x, 0.0, 1.0);
  vec3 tb = tl > 1e-9 ? v.yzw / tl : vec3(0.0, 1.0, 0.0);
  float c = dot(d, tb);
  return v.x * (kappa * hairSafeSqrt(1.0 - c * c) + (1.0 - kappa) * 0.785398);
}
// Free-flight distance sampling by regular tracking through the coverage volume.
bool freeFlight(vec3 o, vec3 d, float u1, float u2, out vec3 y) {
  vec3 inv = 1.0 / d;
  vec3 ta = (uVolMin - o) * inv;
  vec3 tb = (uVolMin + uVolSize - o) * inv;
  vec3 tn = min(ta, tb), tf = max(ta, tb);
  float t0 = max(max(max(tn.x, tn.y), tn.z), 0.0);
  float t1 = min(min(tf.x, tf.y), tf.z);
  y = o;
  if (t1 <= t0) return false;
  float target = -log(max(1.0 - u1, 1e-7));
  float stepLen = max(max(uVolSize.x, uVolSize.y), uVolSize.z) / uVolRes * 0.75;
  float acc = 0.0;
  float t = t0;
  for (int i = 0; i < 128; i++) {
    float tn2 = min(t + stepLen, t1);
    float sig = volSigmaT(volSample(o + d * mix(t, tn2, u2)), d);
    float dt = sig * (tn2 - t);
    if (acc + dt >= target) { y = o + d * (t + (target - acc) / max(sig, 1e-6)); return true; }
    acc += dt;
    t = tn2;
    if (t >= t1) break;
  }
  return false;
}

void main() {
  vec4 g0 = texture(uG0, vUv);
  vec4 g1 = texture(uG1, vUv);
  oDirect = vec4(0.0);
  oMs = vec4(0.0);
  if (g1.w == 0.0) return;
  vec3 P = g0.xyz;
  vec3 L = uLightDir;
  float nbar, T, coreVis, nCond;
  vec3 Tf;
  float viewDist = length(uCamPos - P);
  if (g1.w < 0.0) {
    domLookup(P, vec3(0.5), nbar, T, coreVis, Tf, nCond);
    vec3 n = normalize(g1.xyz);
    oDirect = vec4(uCoreAlbedo / HAIR_PI * (max(dot(n, L), 0.0) * T * uLightE + uAmbient * HAIR_PI), -1.0);
    oMs = vec4(0.0, 0.0, 0.0, viewDist);
    return;
  }
  float h = clamp(g0.w, -1.0, 1.0);
  vec3 t = normalize(g1.xyz);
  vec3 wo = normalize(uCamPos - P);
  float sinO = clamp(dot(wo, t), -0.9999, 0.9999);
  float cosO = sqrt(1.0 - sinO * sinO);
  vec3 z = normalize(wo - sinO * t);
  vec3 y = cross(z, t);
  float sinI = clamp(dot(L, t), -0.9999, 0.9999);
  float cosI = sqrt(1.0 - sinI * sinI);
  float phi = hairWrapPi(atan(dot(L, z), dot(L, y)) - HAIR_HALF_PI);
  float thI = asin(sinI), thO = asin(sinO);
  vec4 rf = hairTable(0.0, thI);
  domLookup(P, rf.rgb, nbar, T, coreVis, Tf, nCond);
  vec3 S = hairEval(sinO, cosO, sinI, cosI, phi, h, 0.0);
  vec3 albedoO = hairTable(5.0, thO).rgb;
  vec3 ambient = uAmbient * albedoO;
  if (uMode == 1) {
    // Dual scattering (Zinke et al. 2008, Fig. 5): per-tap fiber counts along the shadow path give the direct
    // fraction, forward transmittance prod(a_f) and forward spread n * beta_f^2.
    float dF = T;
    float sigF2 = nCond * hairTable(2.0, thI).a;
    float thD = 0.5 * (thO - thI);
    vec3 Ab = hairTable(2.0, thD).rgb;
    vec3 Db = hairTable(3.0, thD).rgb;
    vec3 sb2 = hairTable(4.0, thD).rgb;
    float back = abs(phi) < HAIR_HALF_PI ? 1.0 : 0.0;
    float ov = max(0.0, 1.0 - abs(phi) / HAIR_PI);
    float invPiCos = 1.0 / (HAIR_PI * cosO);
    vec3 fBackD = Ab * vec3(gauss(thI + thO - Db.r, sb2.r), gauss(thI + thO - Db.g, sb2.g), gauss(thI + thO - Db.b, sb2.b)) * invPiCos * back;
    vec3 fBackS = Ab * vec3(gauss(thI + thO - Db.r, sb2.r + sigF2), gauss(thI + thO - Db.g, sb2.g + sigF2), gauss(thI + thO - Db.b, sb2.b + sigF2)) * invPiCos * ov;
    float s, c;
    vec3 fsS = vec3(0.0);
    hairRot(0, sinO, cosO, s, c);
    fsS += hairMp(cosI, c, sinI, s, uHairV.x + sigF2) * hairLobeG(0.0, thO, phi);
    hairRot(1, sinO, cosO, s, c);
    fsS += hairMp(cosI, c, sinI, s, uHairV.y + sigF2) * hairLobeG(1.0, thO, phi);
    hairRot(2, sinO, cosO, s, c);
    fsS += hairMp(cosI, c, sinI, s, uHairV.z + sigF2) * hairLobeG(2.0, thO, phi);
    vec3 F = dF * (S + uDensity.y * fBackD) + max(Tf - dF, 0.0) * uDensity.x * (fsS + uDensity.y * fBackS);
    oDirect = vec4(F * uLightE + ambient, 1.0);
    return;
  }
  oDirect = vec4(S * T * uLightE + ambient, 1.0);
  oMs = vec4(0.0, 0.0, 0.0, viewDist);
  if (uMode != 2) return;
  // M2: one stochastic scattering event in the fiber medium per pixel, octave-summed next-event estimate.
  rngInit(uvec2(gl_FragCoord.xy), uint(uFrame), uint(uSeed));
  vec4 u = rand4();
  vec4 u2 = rand4();
  float sI, cI, dphi, pdf;
  vec3 Sw = hairSample(sinO, cosO, h, u, sI, cI, dphi, pdf);
  if (!(pdf > 0.0)) return;
  vec3 w = Sw / pdf;
  float phiI = HAIR_HALF_PI + dphi;
  vec3 wi = normalize(sI * t + cI * (cos(phiI) * y + sin(phiI) * z));
  vec3 Y = P;
  if (uForceSurface < 0.5 && !freeFlight(P, wi, u2.x, u2.y, Y)) return;
  vec4 vol = volSample(Y);
  float tl = length(vol.yzw);
  vec3 ty = tl > 1e-6 ? vol.yzw / tl : t;
  float kappa = vol.x > 1e-6 ? clamp(tl / vol.x, 0.0, 1.0) : 1.0;
  float vGeo = min(2.0 * (1.0 - kappa), 1.0);
  vec3 wa = -wi;
  float sA = clamp(dot(wa, ty), -0.9999, 0.9999);
  float cA = sqrt(1.0 - sA * sA);
  vec3 za = normalize(wa - sA * ty);
  vec3 ya = cross(za, ty);
  float sL = clamp(dot(L, ty), -0.9999, 0.9999);
  float cL = sqrt(1.0 - sL * sL);
  float phiL = hairWrapPi(atan(dot(L, za), dot(L, ya)) - HAIR_HALF_PI);
  // Medium albedo = transmissive fiber energy (TT + TRT + ...); phase = fiber BCSDF / total scattered energy.
  vec3 rho = hairTable(6.0, asin(sA)).rgb;
  vec3 raw = hairEval(sA, cA, sL, cL, phiL, u2.z * 2.0 - 1.0, vGeo) / max(hairTable(5.0, asin(sA)).rgb, vec3(1e-4));
  float nY, TY, cvY, nCY;
  vec3 TfY;
  domLookup(Y, vec3(0.5), nY, TY, cvY, TfY, nCY);
  float iso = 1.0 / (4.0 * HAIR_PI);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    if (float(i) >= uM2.w) break;
    float fi = float(i);
    vec3 ci = pow(clamp(rho * uM2.z, 0.0, 0.9999), vec3(fi));
    vec3 ph = mix(raw, vec3(iso), 1.0 - pow(uM2.y, fi));
    sum += ci * ph * exp(-pow(uM2.x, fi) * nY);
  }
  vec3 thr = uForceSurface > 0.5 ? vec3(1.0) : rho;
  oMs = vec4(w * thr * sum * mix(1.0, cvY, uMediumOcclusion) * uLightE, viewDist);
}
`;

// Edge-aware 5x5 spatial filter + progressive temporal accumulation of the stochastic M2 term.
const RESOLVE_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D uMs;
uniform sampler2D uHistory;
uniform vec2 uTexel;
uniform float uAlpha;
uniform float uSpatial;
in vec2 vUv;
layout(location = 0) out vec4 o;
void main() {
  vec4 c = texture(uMs, vUv);
  vec3 acc = c.rgb;
  float wsum = 1.0;
  if (uSpatial > 0.5 && c.a > 0.0) {
    acc = vec3(0.0); wsum = 0.0;
    for (int dy = -2; dy <= 2; dy++) for (int dx = -2; dx <= 2; dx++) {
      vec4 s = texture(uMs, vUv + vec2(float(dx), float(dy)) * uTexel);
      if (s.a <= 0.0) continue;
      float dz = (s.a - c.a) / (0.02 * c.a);
      float w = exp(-0.5 * dz * dz - 0.15 * float(dx * dx + dy * dy));
      acc += s.rgb * w; wsum += w;
    }
  }
  vec3 cur = acc / max(wsum, 1e-6);
  vec3 hist = texture(uHistory, vUv).rgb;
  o = vec4(mix(hist, cur, uAlpha), c.a);
}
`;

const COMPOSITE_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D uDirect;
uniform sampler2D uMs;
uniform float uUseMs;
in vec2 vUv;
layout(location = 0) out vec4 o;
void main() {
  vec4 d = texture(uDirect, vUv);
  vec3 ms = uUseMs > 0.5 ? texture(uMs, vUv).rgb : vec3(0.0);
  o = vec4(d.rgb + ms, d.a);
}
`;

const PRESENT_FRAG = /* glsl */ `
precision highp float;
precision highp sampler2D;
uniform sampler2D uSrc;
uniform float uExposure;
uniform vec3 uBgTop;
uniform vec3 uBgBottom;
in vec2 vUv;
layout(location = 0) out vec4 o;
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec4 s = texture(uSrc, vUv);
  vec3 bg = mix(uBgBottom, uBgTop, vUv.y);
  vec3 c = s.a != 0.0 ? aces(s.rgb * uExposure) : bg;
  o = vec4(pow(c, vec3(1.0 / 2.2)), 1.0);
}
`;

function floatTarget(w, h, { count = 1, depth = false, filter = THREE.NearestFilter, type = THREE.FloatType } = {}) {
  const rt = new THREE.WebGLRenderTarget(w, h, {
    count, type, format: THREE.RGBAFormat, minFilter: filter, magFilter: filter, depthBuffer: depth,
    stencilBuffer: false, generateMipmaps: false,
  });
  return rt;
}

function quadMaterial(fragmentShader, uniforms) {
  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: QUAD_VERT, fragmentShader, uniforms, depthTest: false, depthWrite: false,
  });
}

const _lightDir = new THREE.Vector3();
const _center = new THREE.Vector3();
const _bounds = new THREE.Box3();
const _clear = new THREE.Color();
const MODE_IDS = { single: 0, dual: 1, m2: 2 };

/**
 * M2 octave parameters per subject (the paper ships per-hairstyle/material presets fitted to path tracing, e.g.
 * `scenes/presets/hairvolume/*.xml`).
 * - `fur`: grid search (a, c, gamma, octaves, occludeMedium; 320 combos) minimizing the MEAN block rel-L2 error
 *   against `HairPathReference` over a calibration set of `HairStrands.furBall` (tone 0.85, 8000 strands) with
 *   strand seeds 7 / 21 and 7 camera + light pairs (front, back, side, below, above and rim-lit). The tests
 *   evaluate it only on disjoint held-out views (strand seed 13, other cameras / lights, 2 of 4 backlit): mean
 *   error single 0.60 / dual 0.36 / M2 0.33 (1 frame) / 0.23 (32 frames). Known weakness: on rim-lit / backlit
 *   views M2 overshoots the reference mean (held-out x1.26-1.29; calibration rim view x1.39, where M2 0.294 is
 *   not better than dual 0.286); on the held-out rim view the 1-frame M2 (0.285) is worse than dual (0.273).
 * - `hair`: fitted on a single back-lit view of `HairStrands.longHair`; not validated on held-out views.
 */
export const HAIR_M2_PRESETS = {
  fur: { a: 0.2, c: 0.3, gamma: 0.9, octaves: 2, occludeMedium: true },
  hair: { a: 0.6, c: 0.7, gamma: 0.8, octaves: 3, occludeMedium: true },
};

/**
 * Deferred WebGL2 strand renderer. Per frame: strand G-buffer (instanced camera-facing ribbons + core sphere),
 * light-space depth + 8-layer deep fiber-coverage map (both reused while view, light and strands are static),
 * (on strand change) GPU-splatted fiber-coverage volume, one shading pass in `mode` "single" | "dual" | "m2",
 * M2 spatial/temporal resolve and composite into `output` (linear HDR, alpha = 1 hair / -1 core / 0 background).
 * `present()` tone-maps `output` to the canvas. M2 options: octave parameters `a` (transmittance exponent base),
 * `c` (phase eccentricity base), `gamma` (albedo scale), `octaves`; `forceScatterAtSurface` places the medium
 * event at the visible fiber (the official code's real-time-parity switch); `occludeMedium` applies the core
 * shadow to medium events. M2 history: camera / strand / parameter changes reset it (no reprojection); a light-only
 * change caps it at `lightMotionHistory` frames (exponential blend, slight lag). Set `profile = true` for
 * GPU-synchronized per-stage `timings`.
 */
export class HairRenderer {
  /**
   * @param {THREE.WebGLRenderer} renderer
   * @param {HairStrands} strands
   * @param {{ width?: number, height?: number, mode?: "single"|"dual"|"m2", fiber?: HairFiberBCSDF,
   *   domSize?: number, domBias?: number, volumeRes?: number, lightDir?: THREE.Vector3,
   *   lightIrradiance?: THREE.Color, ambient?: THREE.Color, densityFactors?: [number, number],
   *   m2?: { a?: number, c?: number, gamma?: number, octaves?: number, forceScatterAtSurface?: boolean,
   *   occludeMedium?: boolean }, temporal?: boolean, spatial?: boolean, maxHistory?: number,
   *   lightMotionHistory?: number, rng?: () => number }} [options]
   */
  constructor(renderer, strands, options = {}) {
    const {
      width = 256, height = 256, mode = "m2", fiber = new HairFiberBCSDF(), domSize = 512, volumeRes = 32,
      lightDir = new THREE.Vector3(0.5, 0.8, 0.35), lightIrradiance = new THREE.Color(3, 3, 3),
      ambient = new THREE.Color(0, 0, 0), densityFactors = [0.7, 0.7], m2 = {}, temporal = true, spatial = true,
      maxHistory = 32, lightMotionHistory = 4, domBias = 1.5, rng = Math.random,
    } = options;
    const floatBlend = renderer.extensions.get("EXT_float_blend");
    renderer.extensions.get("EXT_color_buffer_float");
    this.blendType = floatBlend ? THREE.FloatType : THREE.HalfFloatType;
    this.renderer = renderer;
    this.strands = strands;
    this.fiber = fiber;
    this.mode = mode;
    this.lightDir = lightDir.clone().normalize();
    this.lightIrradiance = lightIrradiance.clone();
    this.ambient = ambient.clone();
    this.densityFactors = densityFactors.slice();
    this.m2 = { ...HAIR_M2_PRESETS.fur, forceScatterAtSurface: false, occludeMedium: false, ...m2 };
    this.temporal = temporal;
    this.spatial = spatial;
    this.maxHistory = maxHistory;
    this.lightMotionHistory = lightMotionHistory;
    this.seed = Math.floor(rng() * 1e6);
    this.frame = 0;
    this.historyLength = 0;
    this.domSize = domSize;
    this.domBias = domBias;
    this.volumeRes = volumeRes;
    this.timings = { gbuffer: 0, dom: 0, volume: 0, shade: 0, total: 0 };
    /** When true, `render()` blocks on a 1-pixel readback after each stage so `timings` are GPU-inclusive (ms). */
    this.profile = false;
    this._syncPx = new Float32Array(4);
    this._fiberVersion = -1;
    this._strandVersion = -1;
    this._volumeDirty = true;
    this._lastKey = new Float64Array(40);
    this._lastMode = "";
    this._keyVals = new Float64Array(8);
    this._prevClear = new THREE.Color();

    // Strand position texture.
    const V = strands.vertsPerStrand;
    const total = strands.strandCount * V;
    this._texW = Math.min(4096, total);
    const texH = Math.ceil(total / this._texW);
    this._posData = new Float32Array(this._texW * texH * 4);
    this.strandTexture = new THREE.DataTexture(this._posData, this._texW, texH, THREE.RGBAFormat, THREE.FloatType);
    this.strandTexture.minFilter = this.strandTexture.magFilter = THREE.NearestFilter;

    // Ribbon geometry: one strip per instance.
    const geo = new THREE.InstancedBufferGeometry();
    const aVert = new Float32Array(V * 2), aSide = new Float32Array(V * 2), pos = new Float32Array(V * 6);
    const index = [];
    for (let j = 0; j < V; j++) {
      aVert[j * 2] = aVert[j * 2 + 1] = j;
      aSide[j * 2] = -1;
      aSide[j * 2 + 1] = 1;
      if (j < V - 1) {
        const a = j * 2;
        index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("aVert", new THREE.BufferAttribute(aVert, 1));
    geo.setAttribute("aSide", new THREE.BufferAttribute(aSide, 1));
    geo.setIndex(index);
    geo.instanceCount = strands.strandCount;
    this._ribbonGeo = geo;

    const ribbonUniforms = () => ({
      uStrandPos: { value: this.strandTexture }, uVerts: { value: V }, uTexW: { value: this._texW },
      uEyePos: { value: new THREE.Vector3() }, uEyeDir: { value: new THREE.Vector3() }, uOrtho: { value: 0 },
      uRadius: { value: strands.radius }, uMinHalfWidth: { value: 0 },
    });
    this._gbufHairMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: RIBBON_VERT, fragmentShader: RIBBON_GBUF_FRAG, uniforms: ribbonUniforms(),
      side: THREE.DoubleSide,
    });
    const lightU = { uLightOrigin: { value: new THREE.Vector3() }, uLightDir: { value: new THREE.Vector3() } };
    this._lightDepthHairMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: RIBBON_VERT, fragmentShader: LIGHT_DEPTH_FRAG,
      uniforms: { ...ribbonUniforms(), ...lightU, uIsCore: { value: 0 } }, side: THREE.DoubleSide,
      depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
    this._lightDepthCoreMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: CORE_LIGHT_VERT, fragmentShader: LIGHT_DEPTH_FRAG,
      uniforms: { ...lightU, uIsCore: { value: 1 } }, side: THREE.DoubleSide, depthTest: false, depthWrite: false,
      blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
    this._layerUniforms = { uLayerA: { value: new THREE.Vector4() }, uLayerB: { value: new THREE.Vector4() } };
    this._lightLayerMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: RIBBON_VERT, fragmentShader: LIGHT_LAYER_FRAG,
      uniforms: { ...ribbonUniforms(), ...lightU, uDomDepth: { value: null }, ...this._layerUniforms },
      side: THREE.DoubleSide, depthTest: false, depthWrite: false, blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
    this._lightU = lightU;
    this._ribbonLightMats = [this._lightDepthHairMat, this._lightLayerMat];

    const mk = (mat) => {
      const m = new THREE.Mesh(geo, mat);
      m.frustumCulled = false;
      return m;
    };
    this._gbufScene = new THREE.Scene();
    this._gbufScene.add(mk(this._gbufHairMat));
    this._lightDepthScene = new THREE.Scene();
    this._lightDepthScene.add(mk(this._lightDepthHairMat));
    this._lightLayerScene = new THREE.Scene();
    this._lightLayerScene.add(mk(this._lightLayerMat));
    this._coreGeo = null;
    if (strands.core) {
      this._coreGeo = new THREE.SphereGeometry(strands.core.radius, 64, 40);
      const coreG = new THREE.Mesh(this._coreGeo, new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3, vertexShader: CORE_VERT, fragmentShader: CORE_GBUF_FRAG,
      }));
      coreG.position.copy(strands.core.center);
      this._gbufScene.add(coreG);
      const coreL = new THREE.Mesh(this._coreGeo, this._lightDepthCoreMat);
      coreL.position.copy(strands.core.center);
      this._lightDepthScene.add(coreL);
    }
    this.lightCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 10);

    // Coverage volume (2D-tiled 3D atlas).
    const R = volumeRes;
    const tilesX = Math.ceil(Math.sqrt(R));
    const tilesY = Math.ceil(R / tilesX);
    this._volTiles = new THREE.Vector2(tilesX, tilesY);
    this._volAtlas = new THREE.Vector2(tilesX * R, tilesY * R);
    this.volumeTarget = floatTarget(tilesX * R, tilesY * R, { filter: THREE.LinearFilter, type: this.blendType });
    this.volumeBounds = new THREE.Box3();
    const segGeo = new THREE.BufferGeometry();
    segGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(strands.segmentCount * 3), 3));
    this._segGeo = segGeo;
    this._volumeMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: VOLUME_VERT, fragmentShader: VOLUME_FRAG,
      uniforms: {
        uStrandPos: { value: this.strandTexture }, uVerts: { value: V }, uTexW: { value: this._texW },
        uVolMin: { value: this.volumeBounds.min }, uVolSize: { value: new THREE.Vector3() }, uVolRes: { value: R },
        uVolTiles: { value: this._volTiles }, uVolAtlas: { value: this._volAtlas }, uCorner: { value: new THREE.Vector3() },
        uRadius: { value: strands.radius },
      },
      depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
    });
    const pts = new THREE.Points(segGeo, this._volumeMat);
    pts.frustumCulled = false;
    this._volumeScene = new THREE.Scene();
    this._volumeScene.add(pts);

    // Light-space maps.
    this.domDepthTarget = floatTarget(domSize, domSize, { type: this.blendType });
    this.domLayerTarget = floatTarget(domSize, domSize, { count: 2, type: this.blendType });
    this._lightLayerMat.uniforms.uDomDepth.value = this.domDepthTarget.texture;

    // Tables.
    this._tableN = 32;
    this.tableTexture = new THREE.DataTexture(new Float32Array(32 * (7 + 96) * 4), 32, 7 + 96, THREE.RGBAFormat, THREE.FloatType);
    this.tableTexture.minFilter = this.tableTexture.magFilter = THREE.LinearFilter;
    this.tableTexture.wrapS = THREE.RepeatWrapping;
    this.tableTexture.wrapT = THREE.ClampToEdgeWrapping;

    // Full-screen passes.
    this._quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const tri = new THREE.BufferGeometry();
    tri.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this._triGeo = tri;
    this._quad = new THREE.Mesh(tri);
    this._quad.frustumCulled = false;
    this._quadScene = new THREE.Scene();
    this._quadScene.add(this._quad);

    this._shadeMat = quadMaterial(SHADE_FRAG, {
      uG0: { value: null }, uG1: { value: null }, uCamPos: { value: new THREE.Vector3() },
      uLightDir: { value: new THREE.Vector3() }, uLightE: { value: new THREE.Vector3() }, uAmbient: { value: new THREE.Vector3() },
      uMode: { value: 2 }, uCoreAlbedo: { value: new THREE.Vector3() },
      uDomDepth: { value: this.domDepthTarget.texture }, uDomL0: { value: this.domLayerTarget.textures[0] },
      uDomL1: { value: this.domLayerTarget.textures[1] }, uLightVP: { value: new THREE.Matrix4() },
      uLightOrigin: { value: new THREE.Vector3() }, ...this._layerUniforms, uDomBias: { value: 0 },
      uDomTexel: { value: new THREE.Vector2(1 / domSize, 1 / domSize) }, uTables: { value: this.tableTexture },
      uTableN: { value: 32 }, uTableRows: { value: 7 + 96 }, uDensity: { value: new THREE.Vector2() },
      uVol: { value: this.volumeTarget.texture }, uVolMin: { value: this.volumeBounds.min },
      uVolSize: { value: this._volumeMat.uniforms.uVolSize.value }, uVolRes: { value: R }, uVolTiles: { value: this._volTiles },
      uVolAtlas: { value: this._volAtlas }, uM2: { value: new THREE.Vector4() }, uForceSurface: { value: 0 }, uMediumOcclusion: { value: 0 },
      uFrame: { value: 0 }, uSeed: { value: this.seed },
      uSigmaA: { value: new THREE.Vector3() }, uHairV: { value: new THREE.Vector4() }, uHairS: { value: 0 },
      uSin2kAlpha: { value: new THREE.Vector3() }, uCos2kAlpha: { value: new THREE.Vector3() }, uEta: { value: 1.55 },
    });
    this._resolveMat = quadMaterial(RESOLVE_FRAG, {
      uMs: { value: null }, uHistory: { value: null }, uTexel: { value: new THREE.Vector2() }, uAlpha: { value: 1 },
      uSpatial: { value: 1 },
    });
    this._compositeMat = quadMaterial(COMPOSITE_FRAG, { uDirect: { value: null }, uMs: { value: null }, uUseMs: { value: 0 } });
    this._presentMat = quadMaterial(PRESENT_FRAG, {
      uSrc: { value: null }, uExposure: { value: 1 }, uBgTop: { value: new THREE.Vector3(0.05, 0.06, 0.09) },
      uBgBottom: { value: new THREE.Vector3(0.01, 0.012, 0.02) },
    });
    this.exposure = 1;
    this.setSize(width, height);
    this._uploadStrands();
    this._uploadFiber();
  }

  /** Resize the screen-space targets (G-buffer, shading, history, output). */
  setSize(width, height) {
    this.width = width;
    this.height = height;
    for (const k of ["gbuffer", "shadeTarget", "_histA", "_histB", "output"]) this[k]?.dispose();
    this.gbuffer = floatTarget(width, height, { count: 2, depth: true });
    this.shadeTarget = floatTarget(width, height, { count: 2 });
    this._histA = floatTarget(width, height);
    this._histB = floatTarget(width, height);
    this.output = floatTarget(width, height);
    this._resolveMat.uniforms.uTexel.value.set(1 / width, 1 / height);
    this.resetHistory();
  }

  /** Restart M2 temporal accumulation (called automatically when camera, light, fiber or mode change). */
  resetHistory() {
    this.historyLength = 0;
    this._gbufValid = false;
    this._mapsValid = false;
  }

  /** Re-read strand positions (after `strands.markDirty()`); also rebuilds the coverage volume. */
  _uploadStrands() {
    const p = this.strands.positions;
    const d = this._posData;
    for (let i = 0, n = p.length / 3; i < n; i++) {
      d[i * 4] = p[i * 3];
      d[i * 4 + 1] = p[i * 3 + 1];
      d[i * 4 + 2] = p[i * 3 + 2];
      d[i * 4 + 3] = 1;
    }
    this.strandTexture.needsUpdate = true;
    this._strandVersion = this.strands.version;
    this.strands.computeBounds(_bounds);
    const size = _bounds.getSize(this._volumeMat.uniforms.uVolSize.value);
    const m = Math.max(size.x, size.y, size.z);
    _bounds.getCenter(_center);
    const pad = m / this.volumeRes;
    this.volumeBounds.min.copy(_center).addScalar(-0.5 * m - pad);
    this.volumeBounds.max.copy(_center).addScalar(0.5 * m + pad);
    this.volumeBounds.getSize(this._volumeMat.uniforms.uVolSize.value);
    let r2 = 0;
    for (let i = 0; i < p.length; i += 3) r2 = Math.max(r2, (p[i] - _center.x) ** 2 + (p[i + 1] - _center.y) ** 2 + (p[i + 2] - _center.z) ** 2);
    this._boundCenter = _center.clone();
    this._boundRadius = Math.sqrt(r2) + this.strands.radius * 2;
    this._volumeDirty = true;
  }

  _uploadFiber() {
    const f = this.fiber;
    const { data } = f.buildTables(this._tableN);
    this.tableTexture.image.data.set(data);
    this.tableTexture.needsUpdate = true;
    const u = this._shadeMat.uniforms;
    u.uSigmaA.value.fromArray(f.sigmaA);
    u.uHairV.value.fromArray(f.v);
    u.uHairS.value = f.s;
    u.uSin2kAlpha.value.fromArray(f.sin2kAlpha);
    u.uCos2kAlpha.value.fromArray(f.cos2kAlpha);
    u.uEta.value = f.eta;
    this._fiberVersion = f.version;
  }

  _renderVolume() {
    const r = this.renderer;
    r.setRenderTarget(this.volumeTarget);
    r.setClearColor(_clear.setRGB(0, 0, 0), 0);
    r.clear(true, false, false);
    const corner = this._volumeMat.uniforms.uCorner.value;
    for (let c = 0; c < 8; c++) {
      corner.set(c & 1, (c >> 1) & 1, (c >> 2) & 1);
      r.render(this._volumeScene, this._quadCam);
    }
    this._volumeDirty = false;
  }

  _renderLightMaps() {
    const r = this.renderer;
    const L = _lightDir.copy(this.lightDir).normalize();
    const R = this._boundRadius;
    const cam = this.lightCamera;
    cam.left = -R; cam.right = R; cam.top = R; cam.bottom = -R;
    cam.near = 0.01; cam.far = 2 * R + 0.2;
    cam.position.copy(this._boundCenter).addScaledVector(L, R + 0.1);
    cam.up.set(Math.abs(L.y) > 0.95 ? 1 : 0, Math.abs(L.y) > 0.95 ? 0 : 1, 0);
    cam.lookAt(this._boundCenter);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    this._lightU.uLightOrigin.value.copy(cam.position);
    this._lightU.uLightDir.value.copy(L);
    const texelWorld = (2 * R) / this.domSize;
    const ribbonLightMats = this._ribbonLightMats;
    for (let i = 0; i < ribbonLightMats.length; i++) {
      const m = ribbonLightMats[i];
      m.uniforms.uOrtho.value = 1;
      m.uniforms.uEyeDir.value.copy(L).negate();
      m.uniforms.uMinHalfWidth.value = 0.75 * texelWorld;
    }
    const T = this.strands.thickness;
    const d = (k) => (k < 7 ? (T * (k + 1) * (k + 1)) / 49 : 4 * R);
    this._layerUniforms.uLayerA.value.set(d(0), d(1), d(2), d(3));
    this._layerUniforms.uLayerB.value.set(d(4), d(5), d(6), d(7));
    r.setClearColor(_clear.setRGB(0, 0, 0), 0);
    r.setRenderTarget(this.domDepthTarget);
    r.clear(true, false, false);
    r.render(this._lightDepthScene, cam);
    r.setRenderTarget(this.domLayerTarget);
    r.clear(true, false, false);
    r.render(this._lightLayerScene, cam);
    const u = this._shadeMat.uniforms;
    u.uLightVP.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    u.uLightOrigin.value.copy(cam.position);
    u.uDomBias.value = this.domBias * this.strands.radius;
  }

  /**
   * Compares the current inputs with the last frame. Returns a bit mask: 4 = view, strands or size changed
   * (G-buffer, light maps and M2 history invalid), 2 = light direction changed (light maps invalid; the M2 history
   * is capped at `lightMotionHistory` frames since pixels still line up), 1 = only shading inputs changed (mode,
   * fiber, M2 parameters, irradiance: M2 history reset), 0 = static.
   */
  _historyKey(camera) {
    const k = this._lastKey;
    let flags = this._lastMode !== this.mode ? 1 : 0;
    const e = camera.matrixWorld.elements;
    const pe = camera.projectionMatrix.elements;
    for (let i = 0; i < 16; i++) {
      if (k[i] !== e[i]) { flags |= 4; k[i] = e[i]; }
      if (k[24 + i] !== pe[i]) { flags |= 4; k[24 + i] = pe[i]; }
    }
    const m2 = this.m2, li = this.lightIrradiance;
    const vals = this._keyVals;
    vals[0] = this.lightDir.x; vals[1] = this.lightDir.y; vals[2] = this.lightDir.z;
    vals[3] = this.strands.version; vals[4] = this.width * 4096 + this.height;
    vals[5] = this.fiber.version;
    vals[6] = m2.a + m2.c * 3 + m2.gamma * 7 + m2.octaves * 11 + (m2.forceScatterAtSurface ? 13 : 0) + (m2.occludeMedium ? 17 : 0);
    vals[7] = li.r + li.g * 3 + li.b * 7;
    for (let i = 0; i < 8; i++) {
      if (k[16 + i] === vals[i]) continue;
      k[16 + i] = vals[i];
      flags |= i < 3 ? 2 : i < 5 ? 4 : 1;
    }
    this._lastMode = this.mode;
    return flags;
  }

  /**
   * Renders one frame of `camera` into `this.output` (does not touch the canvas unless `present()` is called).
   * @param {THREE.Camera} camera
   */
  render(camera) {
    const r = this.renderer;
    const t0 = performance.now();
    const prevTarget = r.getRenderTarget();
    const prevAutoClear = r.autoClear;
    r.getClearColor(this._prevClear);
    const prevAlpha = r.getClearAlpha();
    r.autoClear = false;
    if (this.strands.version !== this._strandVersion) this._uploadStrands();
    if (this.fiber.version !== this._fiberVersion) this._uploadFiber();
    camera.updateMatrixWorld();
    const changed = this._historyKey(camera);
    if (changed & 5) this.historyLength = 0;
    else if (changed & 2) this.historyLength = Math.min(this.historyLength, this.lightMotionHistory - 1);
    if (changed & 4) this._gbufValid = false;
    if (changed & 6) this._mapsValid = false;
    // Static view / light / strands: the G-buffer and light-space maps are reused; only shading re-runs.
    const reuse = this._gbufValid;
    const reuseMaps = this._mapsValid;

    // G-buffer.
    const gu = this._gbufHairMat.uniforms;
    camera.getWorldPosition(gu.uEyePos.value);
    gu.uOrtho.value = camera.isOrthographicCamera ? 1 : 0;
    camera.getWorldDirection(gu.uEyeDir.value);
    if (!reuse) {
      r.setRenderTarget(this.gbuffer);
      r.setClearColor(_clear.setRGB(0, 0, 0), 0);
      r.clear(true, true, false);
      r.render(this._gbufScene, camera);
    }
    this._sync();
    const t1 = performance.now();
    this._gbufValid = true;
    if (!reuseMaps) this._renderLightMaps();
    this._mapsValid = true;
    this._sync();
    const t2 = performance.now();
    if (this._volumeDirty) this._renderVolume();
    this._sync();
    const t3 = performance.now();

    // Shading.
    const u = this._shadeMat.uniforms;
    u.uG0.value = this.gbuffer.textures[0];
    u.uG1.value = this.gbuffer.textures[1];
    u.uCamPos.value.copy(gu.uEyePos.value);
    u.uLightDir.value.copy(this.lightDir).normalize();
    u.uLightE.value.set(this.lightIrradiance.r, this.lightIrradiance.g, this.lightIrradiance.b);
    u.uAmbient.value.set(this.ambient.r, this.ambient.g, this.ambient.b);
    u.uMode.value = MODE_IDS[this.mode] ?? 2;
    const core = this.strands.core;
    if (core) u.uCoreAlbedo.value.set(core.albedo.r, core.albedo.g, core.albedo.b);
    u.uDensity.value.set(this.densityFactors[0], this.densityFactors[1]);
    u.uM2.value.set(this.m2.a, this.m2.c, this.m2.gamma, this.m2.octaves);
    u.uForceSurface.value = this.m2.forceScatterAtSurface ? 1 : 0;
    u.uMediumOcclusion.value = this.m2.occludeMedium ? 1 : 0;
    u.uFrame.value = this.frame;
    this._quad.material = this._shadeMat;
    r.setRenderTarget(this.shadeTarget);
    r.render(this._quadScene, this._quadCam);

    const useMs = u.uMode.value === 2;
    let msTex = null;
    if (useMs) {
      this.historyLength = Math.min(this.historyLength + 1, this.temporal ? this.maxHistory : 1);
      const ru = this._resolveMat.uniforms;
      ru.uMs.value = this.shadeTarget.textures[1];
      ru.uHistory.value = this._histA.texture;
      ru.uAlpha.value = 1 / this.historyLength;
      ru.uSpatial.value = this.spatial ? 1 : 0;
      this._quad.material = this._resolveMat;
      r.setRenderTarget(this._histB);
      r.render(this._quadScene, this._quadCam);
      const tmp = this._histA;
      this._histA = this._histB;
      this._histB = tmp;
      msTex = this._histA.texture;
    }
    const cu = this._compositeMat.uniforms;
    cu.uDirect.value = this.shadeTarget.textures[0];
    cu.uMs.value = msTex;
    cu.uUseMs.value = useMs ? 1 : 0;
    this._quad.material = this._compositeMat;
    r.setRenderTarget(this.output);
    r.render(this._quadScene, this._quadCam);

    this._sync();
    this.frame++;
    r.setRenderTarget(prevTarget);
    r.autoClear = prevAutoClear;
    r.setClearColor(this._prevClear, prevAlpha);
    const t4 = performance.now();
    this.timings.gbuffer = t1 - t0;
    this.timings.dom = t2 - t1;
    this.timings.volume = t3 - t2;
    this.timings.shade = t4 - t3;
    this.timings.total = t4 - t0;
    return this.output;
  }

  _sync() {
    if (this.profile) this.renderer.readRenderTargetPixels(this.output, 0, 0, 1, 1, this._syncPx);
  }

  /** Tone-maps `output` (ACES, exposure, sRGB) over a gradient background into `target` (null = canvas). */
  present(target = null) {
    const r = this.renderer;
    this._presentMat.uniforms.uSrc.value = this.output.texture;
    this._presentMat.uniforms.uExposure.value = this.exposure;
    this._quad.material = this._presentMat;
    const prev = r.getRenderTarget();
    r.setRenderTarget(target);
    r.render(this._quadScene, this._quadCam);
    r.setRenderTarget(prev);
  }

  dispose() {
    for (const t of [this.gbuffer, this.shadeTarget, this._histA, this._histB, this.output, this.volumeTarget,
      this.domDepthTarget, this.domLayerTarget]) t.dispose();
    for (const m of [this._gbufHairMat, this._lightDepthHairMat, this._lightDepthCoreMat, this._lightLayerMat,
      this._volumeMat, this._shadeMat, this._resolveMat, this._compositeMat, this._presentMat]) m.dispose();
    this._gbufScene.traverse((o) => { if (o.isMesh && o.material !== this._gbufHairMat) o.material.dispose(); });
    for (const g of [this._ribbonGeo, this._segGeo, this._triGeo, this._coreGeo]) g?.dispose();
    this.strandTexture.dispose();
    this.tableTexture.dispose();
  }
}
