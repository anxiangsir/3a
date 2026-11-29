// Sharp 2D fluid brushes for progressive marbling / mixing (TODO F12).
//
// D. L. James, E. James, "Mixwell: Sharp 2D Fluid Brushes for Progressive Physics-Based Mixing", ACM TOG 45(4),
// Article 79 (SIGGRAPH 2026), DOI 10.1145/3811312. Official code: https://github.com/dougjam/mixwell-2026
// (GLSL/HLSL/OpenCL, MIT License, Copyright (c) 2026 Doug L. James and Ethan James). The brush kernel, the 1D
// Maxwell drift series (Appendix B), rdLine / rdSegment / rdNonpareil / rdGelGit / rdTriWave(Comb) below are ports
// of `public/code/glsl/MixwellBrush.glsl` under that license (renamed with an `mxw` prefix), with rdSegment following
// the paper's body-frame Algorithm 1. Implemented here:
//   • cusped Kelvinlet-form Mixwell brush K_ε(r) = A_ε(r) I + B_ε(r) r rᵀ (Eq. 26–27), velocity v_W = K_ε(p − x) ẋ;
//   • Maxwell drift ξ(η∞) for infinite strokes: exact elliptic form (Eq. 15, Carlson RF/RD) + fast series;
//   • finite strokes: reverse / forward drift by adaptive midpoint integration of dr/dt = K^B_ε(r) dx/dt (Alg. 1);
//   • Reverse-Drift Functions (RDFs) and their composition p += RDF_i(p), i = n…1 (§5.2), stroke lists on the GPU;
//   • period-exploiting composition of periodic RDF passes on canonical domains with lcm periods (§6.2.2, Eq. 40–46).
// `MixwellMarbling` renders a source (texture or procedural pattern) through a stroke list into a sharp render
// target (decal / sigil / blood-in-water texture); `mode: "resample"` is the semi-Lagrangian bilinear baseline that
// resamples the image after every stroke.
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";

/** Default RDF localization cutoff, in tine radii (paper §5.4.2, γ = 10). */
export const MIXWELL_MASK_FACTOR = 10;
/** Iteration cap of the adaptive midpoint integrator (shared by JS and GLSL so both agree). */
export const MIXWELL_MAX_STEPS = 1024;

export const MIXWELL_STROKE = Object.freeze({ SEGMENT: 0, LINE: 1, NONPAREIL: 2, GELGIT: 3, TRIWAVE: 4 });

// ----------------------------------------------------------------------------------------------------------------
// Brush kernel and drift
// ----------------------------------------------------------------------------------------------------------------

/**
 * World-frame Mixwell brush matrix K_ε(r) = A I + B r rᵀ, A = 1 − r (r² + 2ε²)/r_ε³, B = ε²/(r r_ε³) (Eq. 27).
 * Writes `[Kxx, Kxy, Kyy]` to `out`. K_ε(0) = I (the tip moves with the brush); far field decays as O(1/r²).
 */
export function mixwellBrushMatrix(rx, ry, eps, out) {
  const R2 = rx * rx + ry * ry, e2 = eps * eps, s = R2 + e2;
  const invD = 1 / (s * Math.sqrt(s));
  const R = Math.sqrt(R2);
  const A = 1 - R * (R2 + 2 * e2) * invD;
  const B = R > 1e-30 ? (e2 * invD) / R : 0;
  out[0] = A + B * rx * rx;
  out[1] = B * rx * ry;
  out[2] = A + B * ry * ry;
  return out;
}

const _K = new Float64Array(3);

/** Instantaneous world-frame velocity at p of a radius-ε brush tip at (tipX, tipY) moving with (tipVx, tipVy). */
export function mixwellVelocity(px, py, tipX, tipY, tipVx, tipVy, eps, out) {
  mixwellBrushMatrix(px - tipX, py - tipY, eps, _K);
  out[0] = _K[0] * tipVx + _K[1] * tipVy;
  out[1] = _K[1] * tipVx + _K[2] * tipVy;
  return out;
}

// Body-frame kernel K^B = K − I applied to d: (A−1) d + B r (r·d).
let _kbx = 0, _kby = 0;
function kbApply(rx, ry, e2, dx, dy) {
  const R2 = rx * rx + ry * ry, s = R2 + e2;
  const invD = 1 / (s * Math.sqrt(s));
  const R = Math.sqrt(R2);
  const am1 = -R * (R2 + 2 * e2) * invD;
  const rb = R > 1e-30 ? ((rx * dx + ry * dy) * e2 * invD) / R : 0;
  _kbx = am1 * dx + rb * rx;
  _kby = am1 * dy + rb * ry;
}

/**
 * Reverse drift of a radius-ε brush stroke a→b at p (paper Algorithm 1, adaptive midpoint, step α·max(ε, |r|)):
 * the brush is moved in reverse b→a and the particle integrated in body coordinates. No localization mask.
 * Forward drift of a→b is `rdSegmentRaw(p, ε, b, a)`. Writes `[dx, dy]` to `out`.
 */
export function rdSegmentRaw(px, py, eps, ax, ay, bx, by, out, alpha = 0.1) {
  let dx = ax - bx, dy = ay - by;
  let L = Math.sqrt(dx * dx + dy * dy);
  if (L <= 1e-20) { out[0] = 0; out[1] = 0; return out; }
  dx /= L; dy /= L;
  const e2 = eps * eps;
  let rx = px - bx, ry = py - by, xx = bx, xy = by;
  for (let it = 0; it < MIXWELL_MAX_STEPS && L > 0; it++) {
    const R = Math.sqrt(rx * rx + ry * ry);
    const dL = Math.min(L, alpha * Math.max(eps, R));
    L -= dL;
    const sx = dL * dx, sy = dL * dy;
    kbApply(rx, ry, e2, sx, sy);
    kbApply(rx + 0.5 * _kbx, ry + 0.5 * _kby, e2, sx, sy);
    rx += _kbx; ry += _kby;
    xx += sx; xy += sy;
  }
  out[0] = xx + rx - px;
  out[1] = xy + ry - py;
  return out;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax, pay = py - ay, bax = bx - ax, bay = by - ay;
  const h = Math.min(1, Math.max(0, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function smoothstep(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** rdSegment with the paper's localization mask (zero beyond `maskFactor`·ε, smoothstep from half of it). */
export function rdSegment(px, py, eps, ax, ay, bx, by, out, alpha = 0.1, maskFactor = MIXWELL_MASK_FACTOR) {
  let mask = 1;
  if (maskFactor > 0) {
    const d = sdSegment(px, py, ax, ay, bx, by), dMax = maskFactor * eps;
    if (d >= dMax) { out[0] = 0; out[1] = 0; return out; }
    mask = 1 - smoothstep(0.5 * dMax, dMax, d);
  }
  rdSegmentRaw(px, py, eps, ax, ay, bx, by, out, alpha);
  out[0] *= mask;
  out[1] *= mask;
  return out;
}

/**
 * 1D reverse drift ξ of an infinite stroke at signed distance `height` from the tine path, radius r
 * (matched asymptotic series of the paper's Appendix B / official `rdLine1DS`; ξ < 0, ξ(η=1) ≈ −0.393175 r).
 */
export function maxwellDrift1D(height, r) {
  let y = height / r;
  y = Math.sqrt(y * y + 0.002 * 0.002);
  let dx;
  if (y > 6.50416858646776) {
    const h = 1 / y, h2 = h * h, h3 = h * h2;
    const poly = (((6615 * h2 - 1960) * h2 + 600) * h2 - 192) * h2 + 64;
    dx = -(Math.PI / 256) * h3 * poly;
  } else if (y > 0.8220844420096408) {
    const dy = y - 2.3;
    const num = ((((-1.01973e-7 * dy + 1.77539e-6) * dy - 0.0068946) * dy - 0.043355) * dy - 0.0937878) * dy - 0.0413839;
    const den = (((((0.00875686 * dy + 0.115772) * dy + 0.665761) * dy + 2.08615) * dy + 3.66495) * dy + 3.26035) * dy + 1.0;
    dx = num / den;
  } else {
    const z = y * y;
    const A = (((0.00015811568 * z - 0.00096477622) * z + 0.0076619254) * z - 0.16369764) * z - 0.039720771;
    const B = (((-0.00018775463 * z + 0.0010681152) * z - 0.0073242188) * z + 0.09375) * z + 0.5;
    dx = A + B * Math.log(y);
  }
  return 2 * r * dx;
}

// Carlson symmetric elliptic integrals (duplication method, B. C. Carlson 1995).
function carlsonRF(x, y, z) {
  for (let i = 0; i < 64; i++) {
    const sx = Math.sqrt(x), sy = Math.sqrt(y), sz = Math.sqrt(z);
    const lam = sx * sy + sy * sz + sz * sx;
    x = 0.25 * (x + lam); y = 0.25 * (y + lam); z = 0.25 * (z + lam);
    const mu = (x + y + z) / 3;
    if (Math.max(Math.abs(x - mu), Math.abs(y - mu), Math.abs(z - mu)) < 1e-10 * mu) break;
  }
  const mu = (x + y + z) / 3;
  const X = 1 - x / mu, Y = 1 - y / mu, Z = -X - Y;
  const E2 = X * Y - Z * Z, E3 = X * Y * Z;
  return (1 - E2 / 10 + E3 / 14 + (E2 * E2) / 24 - (3 * E2 * E3) / 44) / Math.sqrt(mu);
}
function carlsonRD(x, y, z) {
  let sum = 0, fac = 1;
  for (let i = 0; i < 64; i++) {
    const sx = Math.sqrt(x), sy = Math.sqrt(y), sz = Math.sqrt(z);
    const lam = sx * sy + sy * sz + sz * sx;
    sum += fac / (sz * (z + lam));
    fac *= 0.25;
    x = 0.25 * (x + lam); y = 0.25 * (y + lam); z = 0.25 * (z + lam);
    const mu = (x + y + 3 * z) / 5;
    if (Math.max(Math.abs(x - mu), Math.abs(y - mu), Math.abs(z - mu)) < 1e-10 * mu) break;
  }
  const mu = (x + y + 3 * z) / 5;
  const X = 1 - x / mu, Y = 1 - y / mu, Z = -(X + Y) / 3;
  const ea = X * Y, eb = Z * Z, ec = ea - eb, ed = ea - 6 * eb, ee = ed + ec + ec;
  const s = 1 + ed * (-3 / 14 + (9 / 88) * ed - (9 / 52) * Z * ee) + Z * ((1 / 6) * ee + Z * (-(9 / 22) * ec + (3 / 26) * Z * ea));
  return 3 * sum + (fac * s) / (mu * Math.sqrt(mu));
}

/**
 * Exact infinite-stroke drift ξ(η∞) = −((η²+2) K[−4/η²] − η² E[−4/η²]) / |η| (Eq. 15), scaled to radius r.
 * Reference for `maxwellDrift1D`; uses the same tiny singularity regularization (η² + 0.002²).
 */
export function maxwellDrift1DExact(height, r) {
  const y2 = (height / r) ** 2 + 0.002 * 0.002;
  const y = Math.sqrt(y2);
  const m = -4 / y2;
  const rf = carlsonRF(0, 1 - m, 1);
  const K = rf;
  const E = rf - (m / 3) * carlsonRD(0, 1 - m, 1);
  return (r * (y2 * E - (y2 + 2) * K)) / y;
}

/** Infinite-stroke RDF (Eq. 33): ε ξ(|p·d̂⊥|/ε) d̂ for a tine moving along unit d̂ through the origin. */
export function rdLine(px, py, r, dx, dy, out) {
  const xi = maxwellDrift1D(-dy * px + dx * py, r);
  out[0] = xi * dx;
  out[1] = xi * dy;
  return out;
}

const fract = (x) => x - Math.floor(x);
const minCombDist = (y, hy) => hy * Math.abs(fract(y / hy - 0.5) - 0.5);

/** Nonpareil comb RDF: `nPasses` interleaved line combs with tine spacing `gap` (official `rdNonpareil`). */
export function rdNonpareil(px, py, r, dx, dy, gap, nPasses, out) {
  const y = -dy * px + dx * py, passGap = nPasses * gap;
  let s = 0;
  for (let k = 0; k < nPasses; k++) s += maxwellDrift1D(minCombDist(y + k * gap, passGap), r);
  out[0] = s * dx;
  out[1] = s * dy;
  return out;
}

/** Gel-Git comb RDF: alternating forward / backward line combs (official `rdGelGit`). */
export function rdGelGit(px, py, r, dx, dy, gap, nPasses, out) {
  const y = -dy * px + dx * py, passGap = nPasses * gap * 2;
  let s = 0;
  for (let k = 0; k < nPasses; k++) s -= maxwellDrift1D(minCombDist(y + (0.5 + k) * gap * 2, passGap), r);
  for (let k = 0; k < nPasses; k++) s += maxwellDrift1D(minCombDist(y + k * gap * 2, passGap), r);
  out[0] = s * dx;
  out[1] = s * dy;
  return out;
}

const _seg = new Float64Array(2);

/**
 * Triangle-wave RDF from composed rdSegments (official `rdTriWave`): wavelength L, signed amplitude A along unit d̂.
 * `broken` reverses every segment (hatched wave), `dashed` keeps every other one. Writes the drift to `out`.
 */
export function rdTriWave(px, py, r, dx, dy, L, A, broken, dashed, out, alpha = 0.1, maskFactor = MIXWELL_MASK_FACTOR) {
  const p0x = px, p0y = py;
  if (broken) { dx = -dx; dy = -dy; }
  const x = px * dx + py * dy;
  const y = Math.abs(-dy * px + dx * py);
  const mf = maskFactor > 0 ? maskFactor : MIXWELL_MASK_FACTOR;
  const R = r * mf + Math.sqrt(A * A + (L * L) / 16);
  const H = L * 0.5;
  const disc = R * R - y * y;
  out[0] = 0; out[1] = 0;
  if (disc <= 0 || H <= 0) return out;
  const Rx = Math.sqrt(disc);
  const iR = Math.ceil((x + Rx) / H), iL = Math.floor((x - Rx) / H);
  const vdx = 0.5 * H * dx, vdy = 0.5 * H * dy, vpx = -A * dy, vpy = A * dx;
  for (let i = iR; i >= iL; i--) {
    const si = Math.abs(i) % 2 === 0 ? -1 : 1;
    if (dashed && si > 0) continue;
    const qx = dx * H * i, qy = dy * H * i;
    const ax = qx - vdx + si * vpx, ay = qy - vdy + si * vpy;
    const bx = qx + vdx - si * vpx, by = qy + vdy - si * vpy;
    if (broken) rdSegment(px, py, r, bx, by, ax, ay, _seg, alpha, mf);
    else rdSegment(px, py, r, ax, ay, bx, by, _seg, alpha, mf);
    px += _seg[0];
    py += _seg[1];
  }
  out[0] = px - p0x;
  out[1] = py - p0y;
  return out;
}

const _tw = new Float64Array(2);

/** Comb of triangle waves spaced `gap` apart (official `rdTriWaveComb`): per-wave RDFs summed. */
export function rdTriWaveComb(px, py, r, dx, dy, L, A, broken, dashed, gap, out, alpha = 0.1, maskFactor = MIXWELL_MASK_FACTOR) {
  out[0] = 0; out[1] = 0;
  if (!(gap > 0)) return rdTriWave(px, py, r, dx, dy, L, A, broken, dashed, out, alpha, maskFactor);
  const nx = -dy, ny = dx, y = nx * px + ny * py;
  const mf = maskFactor > 0 ? maskFactor : MIXWELL_MASK_FACTOR;
  const R = Math.abs(A) + r * mf;
  const dk = Math.ceil(R / gap), kp = Math.round(y / gap);
  let sx = 0, sy = 0;
  for (let k = kp - dk; k <= kp + dk; k++) {
    const yk = k * gap;
    rdTriWave(px - yk * nx, py - yk * ny, r, dx, dy, L, A, broken, dashed, _tw, alpha, maskFactor);
    sx += _tw[0];
    sy += _tw[1];
  }
  out[0] = sx;
  out[1] = sy;
  return out;
}

// ----------------------------------------------------------------------------------------------------------------
// Stroke lists (JS evaluation + GPU texture)
// ----------------------------------------------------------------------------------------------------------------

const STRIDE = 12; // 3 RGBA texels per stroke: (ax, ay, bx, by) (eps, type, p0, p1) (p2, p3, 0, 0)
const _r = new Float64Array(2);

/**
 * Ordered list of Mixwell strokes (physical order) with JS RDF composition and a float texture for `MIXWELL_GLSL`.
 * Pattern strokes (line / combs / waves) are anchored at `a` (origin) with direction `b`.
 */
export class MixwellStrokeList {
  /** @param {{ capacity?: number, alpha?: number, maskFactor?: number }} [opts] */
  constructor({ capacity = 1024, alpha = 0.1, maskFactor = MIXWELL_MASK_FACTOR } = {}) {
    this.capacity = capacity;
    this.alpha = alpha;
    this.maskFactor = maskFactor;
    this.count = 0;
    this.data = new Float32Array(capacity * STRIDE);
    this.texture = new THREE.DataTexture(this.data, 3, capacity, THREE.RGBAFormat, THREE.FloatType);
    this.texture.minFilter = this.texture.magFilter = THREE.NearestFilter;
    this.texture.needsUpdate = true;
    this.uniforms = {
      uMxwStrokes: { value: this.texture },
      uMxwStrokeCount: { value: 0 },
      uMxwAlpha: { value: alpha },
      uMxwMaskFactor: { value: maskFactor },
    };
  }

  _push(type, ax, ay, bx, by, eps, p0 = 0, p1 = 0, p2 = 0, p3 = 0) {
    if (this.count >= this.capacity) return -1;
    const i = this.count++, d = this.data, o = i * STRIDE;
    d[o] = ax; d[o + 1] = ay; d[o + 2] = bx; d[o + 3] = by;
    d[o + 4] = eps; d[o + 5] = type; d[o + 6] = p0; d[o + 7] = p1;
    d[o + 8] = p2; d[o + 9] = p3; d[o + 10] = 0; d[o + 11] = 0;
    this._dirty();
    return i;
  }

  _dirty() {
    this.texture.needsUpdate = true;
    this.uniforms.uMxwStrokeCount.value = this.count;
    this.uniforms.uMxwAlpha.value = this.alpha;
    this.uniforms.uMxwMaskFactor.value = this.maskFactor;
  }

  /** Finite stroke a→b of a radius-ε tine (rdSegment). Returns the stroke index or −1 when full. */
  addSegment(ax, ay, bx, by, eps) {
    return this._push(MIXWELL_STROKE.SEGMENT, ax, ay, bx, by, eps);
  }

  /** Polyline stroke split into segments no longer than `maxSegment` (default 8ε) to bound per-segment cost. */
  addPolyline(points, eps, maxSegment = 8 * eps) {
    for (let k = 2; k + 1 < points.length; k += 2) {
      const ax = points[k - 2], ay = points[k - 1], bx = points[k], by = points[k + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / maxSegment));
      for (let j = 0; j < n; j++) {
        const t0 = j / n, t1 = (j + 1) / n;
        if (this.addSegment(ax + (bx - ax) * t0, ay + (by - ay) * t0, ax + (bx - ax) * t1, ay + (by - ay) * t1, eps) < 0) return this;
      }
    }
    return this;
  }

  /** Infinite straight stroke through (px, py) along (dx, dy) (rdLine). */
  addLine(px, py, dx, dy, eps) {
    const l = Math.hypot(dx, dy) || 1;
    return this._push(MIXWELL_STROKE.LINE, px, py, dx / l, dy / l, eps);
  }

  /** Nonpareil comb: `nPasses` interleaved passes of line tines spaced `gap`. */
  addNonpareil(ox, oy, dx, dy, eps, gap, nPasses = 1) {
    const l = Math.hypot(dx, dy) || 1;
    return this._push(MIXWELL_STROKE.NONPAREIL, ox, oy, dx / l, dy / l, eps, gap, nPasses);
  }

  /** Gel-Git comb (alternating directions). */
  addGelGit(ox, oy, dx, dy, eps, gap, nPasses = 1) {
    const l = Math.hypot(dx, dy) || 1;
    return this._push(MIXWELL_STROKE.GELGIT, ox, oy, dx / l, dy / l, eps, gap, nPasses);
  }

  /** Triangle wave (or comb of waves when `combGap > 0`) along (dx, dy), wavelength L, amplitude A. */
  addTriWave(ox, oy, dx, dy, eps, L, A, { combGap = 0, broken = false, dashed = false } = {}) {
    const l = Math.hypot(dx, dy) || 1;
    return this._push(MIXWELL_STROKE.TRIWAVE, ox, oy, dx / l, dy / l, eps, L, A, combGap, (broken ? 1 : 0) | (dashed ? 2 : 0));
  }

  clear() {
    this.count = 0;
    this._dirty();
    return this;
  }

  /** RDF of stroke i at (px, py) into out. */
  rdf(i, px, py, out) {
    const d = this.data, o = i * STRIDE;
    const ax = d[o], ay = d[o + 1], bx = d[o + 2], by = d[o + 3], eps = d[o + 4], type = d[o + 5];
    const alpha = this.alpha, mf = this.maskFactor;
    switch (type) {
      case MIXWELL_STROKE.SEGMENT: return rdSegment(px, py, eps, ax, ay, bx, by, out, alpha, mf);
      case MIXWELL_STROKE.LINE: return rdLine(px - ax, py - ay, eps, bx, by, out);
      case MIXWELL_STROKE.NONPAREIL: return rdNonpareil(px - ax, py - ay, eps, bx, by, d[o + 6], d[o + 7], out);
      case MIXWELL_STROKE.GELGIT: return rdGelGit(px - ax, py - ay, eps, bx, by, d[o + 6], d[o + 7], out);
      default: {
        const f = d[o + 9];
        return rdTriWaveComb(px - ax, py - ay, eps, bx, by, d[o + 6], d[o + 7], (f & 1) !== 0, (f & 2) !== 0, d[o + 8], out, alpha, mf);
      }
    }
  }

  /**
   * Composed reverse drift of strokes [lo, hi) at p: q = p; q += RDF_i(q) for i = hi−1 … lo; returns q − p (§5.2).
   * `p + out` is where the material now at p came from.
   */
  composeRdf(px, py, out, lo = 0, hi = this.count) {
    let qx = px, qy = py;
    for (let i = hi - 1; i >= lo; i--) {
      this.rdf(i, qx, qy, _r);
      qx += _r[0];
      qy += _r[1];
    }
    out[0] = qx - px;
    out[1] = qy - py;
    return out;
  }

  /**
   * Forward drift of material at p through strokes [lo, hi) in physical order (segments: brush integrated a→b without
   * mask; lines / combs: exact inverse −RDF, since their drift is a shear along d̂). Triangle waves are unsupported.
   */
  forwardDrift(px, py, out, lo = 0, hi = this.count) {
    const d = this.data;
    let qx = px, qy = py;
    for (let i = lo; i < hi; i++) {
      const o = i * STRIDE, type = d[o + 5];
      if (type === MIXWELL_STROKE.SEGMENT) {
        rdSegmentRaw(qx, qy, d[o + 4], d[o + 2], d[o + 3], d[o], d[o + 1], _r, this.alpha);
        qx += _r[0];
        qy += _r[1];
      } else if (type === MIXWELL_STROKE.TRIWAVE) {
        throw new Error("MixwellStrokeList.forwardDrift: TRIWAVE strokes have no forward map");
      } else {
        this.rdf(i, qx, qy, _r);
        qx -= _r[0];
        qy -= _r[1];
      }
    }
    out[0] = qx - px;
    out[1] = qy - py;
    return out;
  }

  dispose() {
    this.texture.dispose();
  }
}

// ----------------------------------------------------------------------------------------------------------------
// Period-exploiting composition (§6.2.2)
// ----------------------------------------------------------------------------------------------------------------

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}
const PERIOD_FIXED_POINT = 10000;
/** Smallest pixel-aligned period of a (possibly rational) period T (Eq. 46); Infinity stays Infinity. */
export function pixelAlignedPeriod(T) {
  if (!Number.isFinite(T)) return Infinity;
  const Ts = Math.round(T * PERIOD_FIXED_POINT);
  return Ts / gcd(Ts, PERIOD_FIXED_POINT); // lcm(Ts, s) / s
}
const lcmInf = (a, b) => (!Number.isFinite(a) || !Number.isFinite(b) ? Infinity : (a / gcd(a, b)) * b);
const pmod = (x, T) => (Number.isFinite(T) ? x - T * Math.floor(x / T) : x);

/**
 * Composes periodic RDF passes on a width×height pixel grid (pixel centres, pixel units) with the period-exploiting
 * recurrence D_k(p) = D_{k+1}(p mod T̄_{k+1}) + RDF_k((p + D_{k+1}) mod T_k), T̄_k = lcm(T_k, T̄_{k+1}) (Eq. 40–45):
 * each composite drift map is only evaluated on its canonical domain min(T̄_k, image).
 * @param {Array<{ rdf: (x:number, y:number, out:Float64Array) => any, period?: [number, number] }>} passes physical order
 * @returns {{ dx: Float32Array, dy: Float32Array, evals: number, domains: Array<[number, number]> }}
 */
export function composePeriodicDriftMaps(passes, width, height) {
  let Tbx = 1, Tby = 1, w = 1, h = 1;
  let Dx = new Float64Array(1), Dy = new Float64Array(1);
  let evals = 0;
  const domains = [];
  const out = new Float64Array(2);
  for (let k = passes.length - 1; k >= 0; k--) {
    const P = passes[k].period || [Infinity, Infinity];
    const Tx = pixelAlignedPeriod(P[0]), Ty = pixelAlignedPeriod(P[1]);
    const nTbx = lcmInf(Tx, Tbx), nTby = lcmInf(Ty, Tby);
    const nw = Math.min(width, Number.isFinite(nTbx) ? nTbx : width);
    const nh = Math.min(height, Number.isFinite(nTby) ? nTby : height);
    const nDx = new Float64Array(nw * nh), nDy = new Float64Array(nw * nh);
    const rdf = passes[k].rdf;
    for (let j = 0; j < nh; j++) {
      for (let i = 0; i < nw; i++) {
        const src = (j % h) * w + (i % w);
        const ddx = Dx[src], ddy = Dy[src];
        rdf(pmod(i + 0.5 + ddx, Tx), pmod(j + 0.5 + ddy, Ty), out);
        nDx[j * nw + i] = ddx + out[0];
        nDy[j * nw + i] = ddy + out[1];
      }
    }
    evals += nw * nh;
    domains.push([nw, nh]);
    Dx = nDx; Dy = nDy; w = nw; h = nh; Tbx = nTbx; Tby = nTby;
  }
  const dx = new Float32Array(width * height), dy = new Float32Array(width * height);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const src = (j % h) * w + (i % w);
      dx[j * width + i] = Dx[src];
      dy[j * width + i] = Dy[src];
    }
  }
  return { dx, dy, evals, domains };
}

// ----------------------------------------------------------------------------------------------------------------
// GLSL
// ----------------------------------------------------------------------------------------------------------------

/**
 * GLSL ES 3.00 Mixwell library (port of the official MixwellBrush.glsl, MIT) plus stroke-list composition.
 * Uniforms from `MixwellStrokeList.uniforms`. API: `vec2 mxwRdSegment(p, eps, a, b, alpha, maskFactor)`,
 * `float mxwDrift1D(h, r)`, `vec2 mxwRdLine/mxwRdNonpareil/mxwRdGelGit/mxwRdTriWaveComb(...)`,
 * `vec2 mxwStrokeRdf(int i, vec2 p)`, `vec2 mxwComposeRange(vec2 p, int lo, int hi)` and `vec2 mxwCompose(vec2 p)`
 * (both return the reverse-drift displacement).
 */
export const MIXWELL_GLSL = /* glsl */ `
// SPDX-License-Identifier: MIT - Mixwell brush library, Copyright (c) 2026 Doug L. James and Ethan James (ported).
#ifndef MXW_MAX_STEPS
#define MXW_MAX_STEPS ${MIXWELL_MAX_STEPS}
#endif
#ifndef MXW_DEFAULT_MASK
#define MXW_DEFAULT_MASK ${MIXWELL_MASK_FACTOR.toFixed(1)}
#endif
uniform highp sampler2D uMxwStrokes;
uniform int uMxwStrokeCount;
uniform float uMxwAlpha;
uniform float uMxwMaskFactor;

float mxwSdSegment(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
vec2 mxwRot90(vec2 v) { return vec2(-v.y, v.x); }
float mxwHash(float n) { return fract(sin(n) * 43758.5453); }

// Body-frame brush kernel K^B = K - I applied to d (paper Eq. 27, Alg. 1).
vec2 mxwKB(vec2 r, float e2, vec2 d) {
  float R2 = dot(r, r);
  float s = R2 + e2;
  float invD = 1.0 / (s * sqrt(s));
  float R = sqrt(R2);
  float am1 = -R * (R2 + 2.0 * e2) * invD;
  float rb = R > 1e-30 ? dot(r, d) * e2 * invD / R : 0.0;
  return am1 * d + rb * r;
}
// World-frame brush matrix K_eps(r) = A I + B r r^T.
mat2 mxwBrushMatrix(vec2 r, float eps) {
  float R2 = dot(r, r), e2 = eps * eps, s = R2 + e2;
  float invD = 1.0 / (s * sqrt(s));
  float R = sqrt(R2);
  float A = 1.0 - R * (R2 + 2.0 * e2) * invD;
  float B = R > 1e-30 ? e2 * invD / R : 0.0;
  return mat2(A + B * r.x * r.x, B * r.x * r.y, B * r.x * r.y, A + B * r.y * r.y);
}
// Reverse drift of stroke a->b: brush moved b->a, particle integrated in body frame (adaptive midpoint, Alg. 1).
vec2 mxwRdSegmentRaw(vec2 p0, float eps, vec2 a, vec2 b, float alpha) {
  vec2 u = a - b;
  float L = length(u);
  if (L <= 1e-20) return vec2(0.0);
  vec2 dir = u / L;
  float e2 = eps * eps;
  vec2 r = p0 - b;
  vec2 x = b;
  for (int it = 0; it < MXW_MAX_STEPS; it++) {
    if (L <= 0.0) break;
    float dL = min(L, alpha * max(eps, length(r)));
    L -= dL;
    vec2 dx = dL * dir;
    vec2 k = mxwKB(r, e2, dx);
    r += mxwKB(r + 0.5 * k, e2, dx);
    x += dx;
  }
  return x + r - p0;
}
vec2 mxwRdSegment(vec2 p, float eps, vec2 a, vec2 b, float alpha, float maskFactor) {
  float mask = 1.0;
  if (maskFactor > 0.0) {
    float d = mxwSdSegment(p, a, b);
    float dMax = maskFactor * eps;
    if (d >= dMax) return vec2(0.0);
    mask = 1.0 - smoothstep(0.5 * dMax, dMax, d);
  }
  return mask * mxwRdSegmentRaw(p, eps, a, b, alpha);
}
// Infinite-stroke Maxwell drift: matched asymptotic series (paper Appendix B).
float mxwDrift1D(float height, float r) {
  float y = height / r;
  y = sqrt(y * y + 0.002 * 0.002);
  float dx;
  if (y > 6.50416858646776) {
    float h = 1.0 / y; float h2 = h * h; float h3 = h * h2;
    float poly = ((((6615.0 * h2 - 1960.0) * h2 + 600.0) * h2 - 192.0) * h2 + 64.0);
    dx = -(3.14159265358979323846 / 256.0) * h3 * poly;
  } else if (y > 0.8220844420096408) {
    float dy = y - 2.3;
    float num = (((((-1.01973e-7 * dy + 1.77539e-6) * dy - 0.0068946) * dy - 0.043355) * dy - 0.0937878) * dy - 0.0413839);
    float den = ((((((0.00875686 * dy + 0.115772) * dy + 0.665761) * dy + 2.08615) * dy + 3.66495) * dy + 3.26035) * dy + 1.0);
    dx = num / den;
  } else {
    float z = y * y;
    float A = ((((0.00015811568 * z - 0.00096477622) * z + 0.0076619254) * z - 0.16369764) * z - 0.039720771);
    float B = ((((-0.00018775463 * z + 0.0010681152) * z - 0.0073242188) * z + 0.09375) * z + 0.5);
    dx = A + B * log(y);
  }
  return 2.0 * r * dx;
}
vec2 mxwRdLine(vec2 p, float r, vec2 dir) {
  return mxwDrift1D(dot(p, mxwRot90(dir)), r) * dir;
}
float mxwMinCombDist(float y, float hy) { return hy * abs(fract(y / hy - 0.5) - 0.5); }
vec2 mxwRdNonpareil(vec2 p, float r, vec2 dir, float gap, int nPasses) {
  float y = dot(p, mxwRot90(dir));
  float passGap = float(nPasses) * gap;
  float s = 0.0;
  for (int k = 0; k < nPasses; k++) s += mxwDrift1D(mxwMinCombDist(y + float(k) * gap, passGap), r);
  return s * dir;
}
vec2 mxwRdGelGit(vec2 p, float r, vec2 dir, float gap, int nPasses) {
  float y = dot(p, mxwRot90(dir));
  float passGap = float(nPasses) * gap * 2.0;
  float s = 0.0;
  for (int k = 0; k < nPasses; k++) s -= mxwDrift1D(mxwMinCombDist(y + (0.5 + float(k)) * gap * 2.0, passGap), r);
  for (int k = 0; k < nPasses; k++) s += mxwDrift1D(mxwMinCombDist(y + float(k) * gap * 2.0, passGap), r);
  return s * dir;
}
vec2 mxwRdTriWave(vec2 p, float r, vec2 dir, float L, float A, bool broken, bool dashed, float alpha, float maskFactor) {
  vec2 p0 = p;
  if (broken) dir = -dir;
  float x = dot(p, dir);
  float y = abs(dot(p, mxwRot90(dir)));
  float mf = maskFactor > 0.0 ? maskFactor : MXW_DEFAULT_MASK;
  float R = r * mf + sqrt(A * A + L * L / 16.0);
  float H = L * 0.5;
  float disc = R * R - y * y;
  if (disc <= 0.0 || H <= 0.0) return vec2(0.0);
  float Rx = sqrt(disc);
  int iR = int(ceil((x + Rx) / H));
  int iL = int(floor((x - Rx) / H));
  vec2 vd = 0.5 * H * dir;
  vec2 vp = A * mxwRot90(dir);
  for (int i = iR; i >= iL; i--) {
    float si = (abs(i) % 2 == 0) ? -1.0 : 1.0;
    if (dashed && si > 0.0) continue;
    vec2 q = dir * H * float(i);
    vec2 ai = q - vd + si * vp;
    vec2 bi = q + vd - si * vp;
    p += broken ? mxwRdSegment(p, r, bi, ai, alpha, mf) : mxwRdSegment(p, r, ai, bi, alpha, mf);
  }
  return p - p0;
}
vec2 mxwRdTriWaveComb(vec2 p, float r, vec2 dir, float L, float A, bool broken, bool dashed, float gap, float alpha, float maskFactor) {
  if (!(gap > 0.0)) return mxwRdTriWave(p, r, dir, L, A, broken, dashed, alpha, maskFactor);
  vec2 n = mxwRot90(dir);
  float y = dot(p, n);
  float mf = maskFactor > 0.0 ? maskFactor : MXW_DEFAULT_MASK;
  float R = abs(A) + r * mf;
  int dk = int(ceil(R / gap));
  int kp = int(round(y / gap));
  vec2 s = vec2(0.0);
  for (int k = kp - dk; k <= kp + dk; k++) s += mxwRdTriWave(p - float(k) * gap * n, r, dir, L, A, broken, dashed, alpha, maskFactor);
  return s;
}
vec2 mxwStrokeRdf(int i, vec2 p) {
  vec4 t0 = texelFetch(uMxwStrokes, ivec2(0, i), 0);
  vec4 t1 = texelFetch(uMxwStrokes, ivec2(1, i), 0);
  int type = int(t1.y + 0.5);
  if (type == 0) return mxwRdSegment(p, t1.x, t0.xy, t0.zw, uMxwAlpha, uMxwMaskFactor);
  vec2 q = p - t0.xy;
  if (type == 1) return mxwRdLine(q, t1.x, t0.zw);
  if (type == 2) return mxwRdNonpareil(q, t1.x, t0.zw, t1.z, int(t1.w + 0.5));
  if (type == 3) return mxwRdGelGit(q, t1.x, t0.zw, t1.z, int(t1.w + 0.5));
  vec4 t2 = texelFetch(uMxwStrokes, ivec2(2, i), 0);
  int flags = int(t2.y + 0.5);
  return mxwRdTriWaveComb(q, t1.x, t0.zw, t1.z, t1.w, (flags & 1) != 0, (flags & 2) != 0, t2.x, uMxwAlpha, uMxwMaskFactor);
}
vec2 mxwComposeRange(vec2 p, int lo, int hi) {
  vec2 q = p;
  for (int i = hi - 1; i >= lo; i--) q += mxwStrokeRdf(i, q);
  return q - p;
}
vec2 mxwCompose(vec2 p) { return mxwComposeRange(p, 0, uMxwStrokeCount); }
`;

// ----------------------------------------------------------------------------------------------------------------
// Renderable
// ----------------------------------------------------------------------------------------------------------------

/** Procedural source patterns for `MixwellMarbling` (`pattern` option). */
export const MIXWELL_PATTERNS = Object.freeze({ marble: 0, checker: 1, blood: 2, sigil: 3 });

const MARBLE_VS = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const PATTERN_GLSL = /* glsl */ `
uniform vec2 uSize;
uniform int uPattern;
uniform int uUseSource;
uniform sampler2D uSource;
float mxwCell(vec2 c) { return fract(sin(dot(c, vec2(127.1, 311.7))) * 43758.5453); }
vec3 mxwPattern(vec2 p) {
  vec2 q = p / max(uSize.x, uSize.y);
  if (uPattern == 1) {
    vec2 c = floor(q * 12.0);
    return mix(vec3(0.08, 0.09, 0.12), vec3(0.92, 0.88, 0.78), mod(c.x + c.y, 2.0));
  }
  if (uPattern == 2) {
    vec3 water = vec3(0.32, 0.42, 0.46);
    float blood = 0.0;
    vec2 g = q * 7.0;
    vec2 c = floor(g);
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 cc = c + vec2(i, j);
      float h = mxwCell(cc);
      vec2 o = vec2(mxwCell(cc + 17.0), mxwCell(cc + 31.0));
      float rad = 0.18 + 0.22 * h;
      if (h >= 0.35) blood = max(blood, 1.0 - smoothstep(rad - 0.02, rad + 0.02, length(g - cc - o)));
    }
    blood = clamp(blood, 0.0, 1.0);
    return mix(water, vec3(0.42, 0.02, 0.03), blood);
  }
  if (uPattern == 3) {
    vec2 d = q - vec2(0.5);
    float r = length(d), a = atan(d.y, d.x);
    float rings = smoothstep(0.012, 0.0, abs(fract(r * 9.0) - 0.5) / 9.0 - 0.01);
    float spokes = smoothstep(0.03, 0.0, abs(sin(a * 6.0)) * r) * step(r, 0.42);
    return mix(vec3(0.05, 0.03, 0.10), vec3(0.95, 0.72, 1.4), max(rings, spokes) * step(r, 0.45));
  }
  float s = sin(q.y * 6.2831853 * 9.0);
  float band = smoothstep(-0.08, 0.08, s);
  float thin = smoothstep(0.012, 0.0, abs(fract(q.y * 9.0 + 0.25) - 0.5) - 0.02);
  vec3 c = mix(vec3(0.07, 0.16, 0.36), vec3(0.93, 0.86, 0.70), band);
  return mix(c, vec3(0.75, 0.12, 0.10), thin);
}
vec3 mxwSourceColor(vec2 p) {
  return uUseSource == 1 ? texture2D(uSource, p / uSize).rgb : mxwPattern(p);
}
`;

const MARBLE_FS = /* glsl */ `
precision highp float;
precision highp int;
${MIXWELL_GLSL}
${PATTERN_GLSL}
uniform int uLo;
uniform int uHi;
uniform int uSamples;
uniform int uFrame;
uniform vec2 uRes;
varying vec2 vUv;
void main() {
  vec3 acc = vec3(0.0);
  for (int k = 0; k < 64; k++) {
    if (k >= uSamples) break;
    // Roberts R2 low-discrepancy sub-pixel jitter (paper sec. 6.1).
    vec2 j = uSamples > 1 ? fract(vec2(0.5) + float(k + uFrame * uSamples) * vec2(0.7548776662466927, 0.5698402909980532)) - 0.5 : vec2(0.0);
    vec2 p = (vUv + j / uRes) * uSize;
    acc += mxwSourceColor(p + mxwComposeRange(p, uLo, uHi));
  }
  gl_FragColor = vec4(acc / float(max(uSamples, 1)), 1.0);
}
`;

const RESAMPLE_FS = /* glsl */ `
precision highp float;
precision highp int;
${MIXWELL_GLSL}
uniform vec2 uSize;
uniform sampler2D uPrev;
uniform int uLo;
uniform int uHi;
varying vec2 vUv;
void main() {
  vec2 p = vUv * uSize;
  vec2 q = p + mxwComposeRange(p, uLo, uHi);
  gl_FragColor = vec4(texture2D(uPrev, q / uSize).rgb, 1.0);
}
`;

/**
 * Renders a source texture / procedural pattern through a Mixwell stroke list into `texture` (a render target
 * usable as a decal map). Domain coordinates are `uv · size`. `mode: "rdf"` re-evaluates the composed RDF per pixel
 * (`samples` jittered sub-samples, sharp at any stroke count); `mode: "resample"` is the semi-Lagrangian baseline that
 * bilinearly resamples the previous image once per new stroke.
 */
export class MixwellMarbling {
  /**
   * @param {{ width?: number, height?: number, size?: [number, number], source?: THREE.Texture | null,
   *   pattern?: keyof typeof MIXWELL_PATTERNS, strokes?: MixwellStrokeList, capacity?: number, mode?: "rdf" | "resample",
   *   samples?: number, type?: THREE.TextureDataType }} [opts]
   */
  constructor({
    width = 512,
    height = 512,
    size = [1, 1],
    source = null,
    pattern = "marble",
    strokes = null,
    capacity = 1024,
    mode = "rdf",
    samples = 1,
    type = THREE.HalfFloatType,
  } = {}) {
    this.width = width;
    this.height = height;
    this.mode = mode;
    this.samples = samples;
    this.strokes = strokes || new MixwellStrokeList({ capacity });
    this._ownsStrokes = !strokes;
    const rtOpts = { type, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping };
    this._rts = [new THREE.WebGLRenderTarget(width, height, rtOpts), new THREE.WebGLRenderTarget(width, height, rtOpts)];
    this._cur = 0;
    this._applied = -1; // strokes already baked into the resample image (−1: not rasterized yet)
    this._frame = 0;
    this._dirty = true;
    const sizeV = new THREE.Vector2(size[0], size[1]);
    this.uniforms = {
      ...this.strokes.uniforms,
      uSize: { value: sizeV },
      uPattern: { value: MIXWELL_PATTERNS[pattern] ?? 0 },
      uUseSource: { value: source ? 1 : 0 },
      uSource: { value: source },
      uLo: { value: 0 },
      uHi: { value: 0 },
      uSamples: { value: samples },
      uFrame: { value: 0 },
      uRes: { value: new THREE.Vector2(width, height) },
    };
    this.material = new THREE.ShaderMaterial({ uniforms: this.uniforms, vertexShader: MARBLE_VS, fragmentShader: MARBLE_FS, depthTest: false, depthWrite: false });
    this.resampleMaterial = new THREE.ShaderMaterial({
      uniforms: { ...this.strokes.uniforms, uSize: this.uniforms.uSize, uPrev: { value: null }, uLo: { value: 0 }, uHi: { value: 0 } },
      vertexShader: MARBLE_VS,
      fragmentShader: RESAMPLE_FS,
      depthTest: false,
      depthWrite: false,
    });
    this._quad = new FullScreenQuad(this.material);
  }

  /** The marbled image (current render target texture). */
  get texture() {
    return this._rts[this._cur].texture;
  }

  /** Domain extent (world units of stroke coordinates). */
  get size() {
    return this.uniforms.uSize.value;
  }

  setPattern(name) {
    this.uniforms.uPattern.value = MIXWELL_PATTERNS[name] ?? 0;
    this.uniforms.uUseSource.value = 0;
    this.reset(false);
  }

  setSource(texture) {
    this.uniforms.uSource.value = texture;
    this.uniforms.uUseSource.value = texture ? 1 : 0;
    this.reset(false);
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this._applied = -1;
    this._dirty = true;
  }

  /** Marks the image stale (call after adding strokes). */
  invalidate() {
    this._dirty = true;
  }

  /** Re-rasterizes from the source; `clearStrokes` (default true) also empties the stroke list. */
  reset(clearStrokes = true) {
    if (clearStrokes) this.strokes.clear();
    this._applied = -1;
    this._dirty = true;
  }

  _pass(renderer, material, target) {
    this._quad.material = material;
    renderer.setRenderTarget(target);
    this._quad.render(renderer);
  }

  /** Brings `texture` up to date with the stroke list (no-op when nothing changed). Returns true when it rendered. */
  render(renderer) {
    const count = this.strokes.count;
    if (!this._dirty && (this.mode === "rdf" || this._applied === count)) return false;
    const prevTarget = renderer.getRenderTarget();
    const u = this.uniforms;
    u.uSamples.value = this.samples;
    u.uFrame.value = this._frame++;
    if (this.mode === "rdf") {
      u.uLo.value = 0;
      u.uHi.value = count;
      this._pass(renderer, this.material, this._rts[this._cur]);
    } else {
      if (this._applied < 0 || this._applied > count) {
        u.uLo.value = 0;
        u.uHi.value = 0;
        this._pass(renderer, this.material, this._rts[this._cur]);
        this._applied = 0;
      }
      const ru = this.resampleMaterial.uniforms;
      for (let i = this._applied; i < count; i++) {
        ru.uPrev.value = this._rts[this._cur].texture;
        ru.uLo.value = i;
        ru.uHi.value = i + 1;
        this._cur ^= 1;
        this._pass(renderer, this.resampleMaterial, this._rts[this._cur]);
      }
      this._applied = count;
    }
    renderer.setRenderTarget(prevTarget);
    this._dirty = false;
    return true;
  }

  dispose() {
    this._rts[0].dispose();
    this._rts[1].dispose();
    this.material.dispose();
    this.resampleMaterial.dispose();
    this._quad.dispose();
    if (this._ownsStrokes) this.strokes.dispose();
  }
}
