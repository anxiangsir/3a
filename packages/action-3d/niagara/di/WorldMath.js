// WorldMath.js — UE-space math shared by the world data interfaces (WorldDIs.js).
//
// Conventions (UE, see WorldAdapter.js):
//   vectors  [x, y, z] in cm, UE axes (X forward, Y right, Z up, left-handed)
//   quat     [x, y, z, w] (FQuat); a ⊗ b applies b first, then a (FQuat operator*)
//   transform {translation:[3], rotation:[4], scale:[3]} (FTransform)
//   matrix   16 numbers, row-major FMatrix M[r][c] = m[r*4+c], row-vector convention p' = p * M,
//            translation in m[12..14] (FTransform::ToMatrixWithScale layout). This is also the byte
//            layout of a `float4x4` DI parameter in the GPU constant buffers (rows = cb registers).

export const IDENTITY_TRANSFORM = Object.freeze({ translation: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

export function identityMatrix(out = new Float64Array(16)) {
  out.fill(0);
  out[0] = out[5] = out[10] = out[15] = 1;
  return out;
}

/** FTransform::ToMatrixWithScale. */
export function transformToMatrix(t, out = new Float64Array(16)) {
  const [x, y, z, w] = t.rotation;
  const [sx, sy, sz] = t.scale;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  out[0] = (1 - (yy + zz)) * sx; out[1] = (xy + wz) * sx; out[2] = (xz - wy) * sx; out[3] = 0;
  out[4] = (xy - wz) * sy; out[5] = (1 - (xx + zz)) * sy; out[6] = (yz + wx) * sy; out[7] = 0;
  out[8] = (xz + wy) * sz; out[9] = (yz - wx) * sz; out[10] = (1 - (xx + yy)) * sz; out[11] = 0;
  out[12] = t.translation[0]; out[13] = t.translation[1]; out[14] = t.translation[2]; out[15] = 1;
  return out;
}

/** a * b (row-vector: apply a, then b). */
export function mulMatrix(a, b, out = new Float64Array(16)) {
  const r = new Float64Array(16);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 4; j++)
      r[i * 4 + j] = a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j] + a[i * 4 + 3] * b[12 + j];
  out.set(r);
  return out;
}

/** General 4x4 inverse (null if singular). */
export function invertMatrix(m, out = new Float64Array(16)) {
  const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3], a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
  const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11], a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
  const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return null;
  det = 1 / det;
  out[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
  out[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
  out[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
  out[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
  out[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
  out[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
  out[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
  out[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
  out[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
  out[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
  out[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
  out[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
  out[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
  out[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
  out[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
  out[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
  return out;
}

export function transposeMatrix(m, out = new Float64Array(16)) {
  const r = Float64Array.from(m);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) out[i * 4 + j] = r[j * 4 + i];
  return out;
}

/** FMatrix::TransformPosition (row vector). */
export function xformPoint(m, x, y, z, out, o = 0) {
  out[o] = x * m[0] + y * m[4] + z * m[8] + m[12];
  out[o + 1] = x * m[1] + y * m[5] + z * m[9] + m[13];
  out[o + 2] = x * m[2] + y * m[6] + z * m[10] + m[14];
  return out;
}

/** FMatrix::TransformVector (no translation). */
export function xformVector(m, x, y, z, out, o = 0) {
  out[o] = x * m[0] + y * m[4] + z * m[8];
  out[o + 1] = x * m[1] + y * m[5] + z * m[9];
  out[o + 2] = x * m[2] + y * m[6] + z * m[10];
  return out;
}

/** a ⊗ b (FQuat a * b). */
export function quatMul(a, b, out = new Float64Array(4)) {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3], bx = b[0], by = b[1], bz = b[2], bw = b[3];
  out[0] = aw * bx + ax * bw + ay * bz - az * by;
  out[1] = aw * by - ax * bz + ay * bw + az * bx;
  out[2] = aw * bz + ax * by - ay * bx + az * bw;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

/** FQuat::RotateVector. */
export function quatRotate(q, x, y, z, out, o = 0) {
  const qx = q[0], qy = q[1], qz = q[2], w = q[3];
  const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
  out[o] = x + w * tx + (qy * tz - qz * ty);
  out[o + 1] = y + w * ty + (qz * tx - qx * tz);
  out[o + 2] = z + w * tz + (qx * ty - qy * tx);
  return out;
}

export function quatNormalize(q) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  if (l > 0) for (let i = 0; i < 4; i++) q[i] /= l;
  else { q[0] = q[1] = q[2] = 0; q[3] = 1; }
  return q;
}

/** FQuat::Slerp (shortest path, normalized result). */
export function quatSlerp(a, b, t, out = new Float64Array(4)) {
  let cos = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const s = cos >= 0 ? 1 : -1;
  cos *= s;
  let k0, k1;
  if (cos < 0.9999) {
    const om = Math.acos(cos), inv = 1 / Math.sin(om);
    k0 = Math.sin((1 - t) * om) * inv;
    k1 = Math.sin(t * om) * inv * s;
  } else {
    k0 = 1 - t;
    k1 = t * s;
  }
  for (let i = 0; i < 4; i++) out[i] = k0 * a[i] + k1 * b[i];
  return quatNormalize(out);
}

/** Rotation quaternion of an (orthogonal, possibly scaled) row-vector matrix (FMatrix::ToQuat on the unscaled axes). */
export function matrixToQuat(m, out = new Float64Array(4)) {
  const r = new Float64Array(9);
  for (let i = 0; i < 3; i++) {
    const l = Math.hypot(m[i * 4], m[i * 4 + 1], m[i * 4 + 2]) || 1;
    r[i * 3] = m[i * 4] / l; r[i * 3 + 1] = m[i * 4 + 1] / l; r[i * 3 + 2] = m[i * 4 + 2] / l;
  }
  const tr = r[0] + r[4] + r[8];
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1);
    out[3] = 0.25 / s; out[0] = (r[5] - r[7]) * s; out[1] = (r[6] - r[2]) * s; out[2] = (r[1] - r[3]) * s;
  } else if (r[0] > r[4] && r[0] > r[8]) {
    const s = 2 * Math.sqrt(1 + r[0] - r[4] - r[8]);
    out[3] = (r[5] - r[7]) / s; out[0] = 0.25 * s; out[1] = (r[3] + r[1]) / s; out[2] = (r[6] + r[2]) / s;
  } else if (r[4] > r[8]) {
    const s = 2 * Math.sqrt(1 + r[4] - r[0] - r[8]);
    out[3] = (r[6] - r[2]) / s; out[0] = (r[3] + r[1]) / s; out[1] = 0.25 * s; out[2] = (r[7] + r[5]) / s;
  } else {
    const s = 2 * Math.sqrt(1 + r[8] - r[0] - r[4]);
    out[3] = (r[1] - r[3]) / s; out[0] = (r[6] + r[2]) / s; out[1] = (r[7] + r[5]) / s; out[2] = 0.25 * s;
  }
  return quatNormalize(out);
}

/** a ∘ b for FTransform (FTransform operator*: apply a, then b). */
export function composeTransforms(a, b) {
  const t = quatRotate(b.rotation, a.translation[0] * b.scale[0], a.translation[1] * b.scale[1], a.translation[2] * b.scale[2], [0, 0, 0]);
  return {
    translation: [t[0] + b.translation[0], t[1] + b.translation[1], t[2] + b.translation[2]],
    rotation: Array.from(quatMul(b.rotation, a.rotation)),
    scale: [a.scale[0] * b.scale[0], a.scale[1] * b.scale[1], a.scale[2] * b.scale[2]],
  };
}

// ------------------------------------------------------------------------------------------------
// Random numbers: FNDIRandomHelper (UE5.0 NiagaraDataInterfaceUtilities / NDI random helper).
// RandInfo = FNiagaraRandInfo {Seed1, Seed2, Seed3}: Seed3 == -1 (INDEX_NONE) -> the VM context's
// FRandomStream (ctx.random.frac()); otherwise a counter hash using ctx.randCounters[instance]++.

const F32 = new Float32Array(1);
const U32 = new Uint32Array(F32.buffer);
function bitsToUnit(v) {
  U32[0] = (v >>> 9) | 0x3f800000;
  return F32[0] - 1;
}

/** UE rand4 counter hash (FNDIRandomHelper::Rand4, deterministic path). */
export function rand4Hash(counter, s1, s2, s3, out = new Float32Array(4)) {
  let x = (Math.imul(counter, 1664525) + 1013904223) | 0;
  let y = (Math.imul(s1, 1664525) + 1013904223) | 0;
  let z = (Math.imul(s2, 1664525) + 1013904223) | 0;
  let w = (Math.imul(s3, 1664525) + 1013904223) | 0;
  for (let k = 0; k < 2; k++) {
    x = (x + Math.imul(y, w)) | 0;
    y = (y + Math.imul(z, x)) | 0;
    z = (z + Math.imul(x, y)) | 0;
    w = (w + Math.imul(y, z)) | 0;
  }
  out[0] = bitsToUnit(x); out[1] = bitsToUnit(y); out[2] = bitsToUnit(z); out[3] = bitsToUnit(w);
  return out;
}

/**
 * Per-call random helper. `inputs` = the three RandInfo input components (Int32Array views), `call` = VM external call.
 * ctx.randCounters: Int32Array indexed by instance (UE FVectorVMContext::RandCounters, zeroed per execution); the core
 * may supply a fresh one per run, otherwise one is allocated on the context and persists.
 */
export class RandomHelper {
  constructor(call, s1, s2, s3) {
    this.call = call;
    this.s1 = s1; this.s2 = s2; this.s3 = s3;
    this.i = 0;
    this.stream = call.ctx && call.ctx.random;
    this.tmp = new Float32Array(4);
  }
  /** Select instance j of the chunk. */
  at(j) {
    this.i = j;
    return this;
  }
  deterministic() {
    return this.s3 && this.s3[this.i] !== -1;
  }
  counters() {
    const ctx = this.call.ctx;
    const n = this.call.startInstance + this.call.chunkStart + this.call.n;
    if (!ctx.randCounters || ctx.randCounters.length < n) {
      const c = new Int32Array(Math.max(n, 1024));
      if (ctx.randCounters) c.set(ctx.randCounters);
      ctx.randCounters = c;
    }
    return ctx.randCounters;
  }
  rand4() {
    const inst = this.call.startInstance + this.call.chunkStart + this.i;
    const c = this.counters();
    return rand4Hash(c[inst]++, this.s1[this.i], this.s2[this.i], this.s3[this.i], this.tmp);
  }
  frac() {
    return this.stream ? this.stream.frac() : Math.random();
  }
  /** Rand(): one float in [0, 1). */
  rand() {
    return this.deterministic() ? this.rand4()[0] : this.frac();
  }
  /** Rand2(): two floats (one counter step in the deterministic path) [INFERENCE: Rand2 = Rand4().xy]. */
  rand2(out) {
    if (this.deterministic()) {
      const r = this.rand4();
      out[0] = r[0]; out[1] = r[1];
    } else {
      out[0] = this.frac(); out[1] = this.frac();
    }
    return out;
  }
  /** RandRange(min, max) inclusive. */
  randRange(min, max) {
    const range = max - min + 1;
    return min + (range > 0 ? Math.min(Math.trunc(this.rand() * range), range - 1) : 0);
  }
}

/** Fallback when the script passes no RandInfo (legacy functions): stream only. */
export function streamHelper(call) {
  return new RandomHelper(call, null, null, null);
}

// ------------------------------------------------------------------------------------------------
// Weighted sampling: FWeightedRandomSampler (Vose alias, UE Initialize()).

/**
 * Build prob/alias tables (UE FWeightedRandomSampler::Initialize). Returns {prob: Float32Array, alias: Int32Array, total}.
 * GetEntryIndex(r0, r1): i = min(int(r0 * n), n - 1); return r1 < prob[i] ? i : alias[i].
 */
export function buildAliasTable(weights) {
  const n = weights.length;
  const prob = new Float32Array(n);
  const alias = new Int32Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) total += weights[i];
  if (n === 0) return { prob, alias, total };
  if (!(total > 0)) {
    prob.fill(1);
    for (let i = 0; i < n; i++) alias[i] = i;
    return { prob, alias, total };
  }
  const scaled = new Float64Array(n);
  const small = [], large = [];
  for (let i = 0; i < n; i++) {
    scaled[i] = (weights[i] * n) / total;
    (scaled[i] < 1 ? small : large).push(i);
  }
  while (small.length && large.length) {
    const s = small.pop(), l = large.pop();
    prob[s] = scaled[s];
    alias[s] = l;
    scaled[l] = scaled[l] + scaled[s] - 1;
    (scaled[l] < 1 ? small : large).push(l);
  }
  while (large.length) { const l = large.pop(); prob[l] = 1; alias[l] = l; }
  while (small.length) { const s = small.pop(); prob[s] = 1; alias[s] = s; }
  return { prob, alias, total };
}

export function aliasSample(table, r0, r1) {
  const n = table.prob.length;
  if (!n) return -1;
  const i = Math.min(Math.trunc(r0 * n), n - 1);
  return r1 < table.prob[i] ? i : table.alias[i];
}

/** UE RandomBarycentricCoord: (1 - sqrt(r0), sqrt(r0) * (1 - r1), sqrt(r0) * r1). */
export function randomBarycentric(r0, r1, out, o = 0) {
  const s = Math.sqrt(r0);
  out[o] = 1 - s;
  out[o + 1] = s * (1 - r1);
  out[o + 2] = s * r1;
  return out;
}

/** Bit pattern of a float32 as uint (prob tables are stored as asuint(float) on the GPU). */
export function floatBits(f) {
  F32[0] = f;
  return U32[0];
}

export function triangleArea(p, i0, i1, i2) {
  const ax = p[i1 * 3] - p[i0 * 3], ay = p[i1 * 3 + 1] - p[i0 * 3 + 1], az = p[i1 * 3 + 2] - p[i0 * 3 + 2];
  const bx = p[i2 * 3] - p[i0 * 3], by = p[i2 * 3 + 1] - p[i0 * 3 + 1], bz = p[i2 * 3 + 2] - p[i0 * 3 + 2];
  const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
  return 0.5 * Math.sqrt(cx * cx + cy * cy + cz * cz);
}

/** Write a matrix (16 numbers) as the 64 bytes of an HLSL float4x4 DI parameter. */
export function matrixF32(m) {
  return Float32Array.from(m);
}
