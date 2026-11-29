/**
 * NiagaraDirectorMath.js — the UE 5.0 FTransform / FQuat / FRotator / FRotationMatrix operations the Niagara director
 * needs, ported operation for operation so its transform resolution matches the game's
 * (`Internal_ResolveSpawnNiagaraTransformInfo`, `DoSnapGround`). No three.js, no allocation in the hot helpers
 * when an `out` is given.
 *
 * Conventions (all UE): cm, Z up, left-handed.
 *   vec       [x, y, z]
 *   quat      [x, y, z, w]                         FQuat
 *   rotator   [pitch, yaw, roll] degrees           FRotator
 *   matrix    Float64Array(16) row-major, row-vector: rows 0..2 = X / Y / Z axes, m[12..14] = translation   FMatrix
 *   transform {t: vec, q: quat, s: vec}             FTransform (Translation, Rotation, Scale3D)
 *
 *   quatFromRotator(r, out?)            FRotator::Quaternion
 *   rotatorFromQuat(q, out?)            FQuat::Rotator
 *   quatMul(a, b, out?)                 FQuat a * b (b applied first)
 *   quatInverse(q, out?) / quatRotate(q, v, out?) / quatNormalize(q)
 *   rotatorAdd(a, b, out?)              component-wise FRotator + FRotator
 *   rotationMatrixAxes(r)               FRotationMatrix(r) -> [X, Y, Z] axis vectors
 *   rotatorFromAxes(x, y, z, out?)      FMatrix::Rotator of the matrix with those axes
 *   makeRotFromX(x) / makeRotFromXZ(x, z) / makeRotFromYZ(y, z)   UKismetMathLibrary::MakeRotFromX / XZ / YZ -> rotator
 *   transformFromMatrix(m, out?)        FTransform(FMatrix) (negative determinant -> X scale negated, like UE)
 *   matrixFromTransform(tr, out?)       FTransform::ToMatrixWithScale
 *   transformMul(a, b, out?)            FTransform a * b (a applied first; a = child relative, b = parent)
 *   relativeTransform(a, b, out?)       a.GetRelativeTransform(b)
 *   transformPosition / transformPositionNoScale / transformVector / transformVectorNoScale (tr, v, out?)
 *   makeTransform(t?, q?, s?) / copyTransform(src, out?) / IDENTITY_TRANSFORM (frozen)
 */

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;
const KINDA_SMALL_NUMBER = 1e-4;
const SMALL_NUMBER = 1e-8;

export const makeTransform = (t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) => ({ t: [t[0], t[1], t[2]], q: [q[0], q[1], q[2], q[3]], s: [s[0], s[1], s[2]] });

export const IDENTITY_TRANSFORM = Object.freeze({ t: Object.freeze([0, 0, 0]), q: Object.freeze([0, 0, 0, 1]), s: Object.freeze([1, 1, 1]) });

export function copyTransform(src, out = makeTransform()) {
  out.t[0] = src.t[0]; out.t[1] = src.t[1]; out.t[2] = src.t[2];
  out.q[0] = src.q[0]; out.q[1] = src.q[1]; out.q[2] = src.q[2]; out.q[3] = src.q[3];
  out.s[0] = src.s[0]; out.s[1] = src.s[1]; out.s[2] = src.s[2];
  return out;
}

/** FRotator::NormalizeAxis: (-180, 180]. */
export function normalizeAxis(a) {
  a %= 360;
  if (a < 0) a += 360;
  return a > 180 ? a - 360 : a;
}

/** FRotator::Quaternion. */
export function quatFromRotator(r, out = [0, 0, 0, 1]) {
  const hp = (r[0] % 360) * DEG * 0.5, hy = (r[1] % 360) * DEG * 0.5, hr = (r[2] % 360) * DEG * 0.5;
  const sp = Math.sin(hp), cp = Math.cos(hp), sy = Math.sin(hy), cy = Math.cos(hy), sr = Math.sin(hr), cr = Math.cos(hr);
  out[0] = cr * sp * sy - sr * cp * cy;
  out[1] = -cr * sp * cy - sr * cp * sy;
  out[2] = cr * cp * sy - sr * sp * cy;
  out[3] = cr * cp * cy + sr * sp * sy;
  return out;
}

/** FQuat::Rotator. */
export function rotatorFromQuat(q, out = [0, 0, 0]) {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const singularity = z * x - w * y;
  const yawY = 2 * (w * z + x * y);
  const yawX = 1 - 2 * (y * y + z * z);
  const THRESHOLD = 0.4999995;
  const yaw = Math.atan2(yawY, yawX) * RAD;
  if (singularity < -THRESHOLD) {
    out[0] = -90; out[1] = yaw; out[2] = normalizeAxis(-yaw - 2 * Math.atan2(x, w) * RAD);
  } else if (singularity > THRESHOLD) {
    out[0] = 90; out[1] = yaw; out[2] = normalizeAxis(yaw - 2 * Math.atan2(x, w) * RAD);
  } else {
    out[0] = Math.asin(2 * singularity) * RAD;
    out[1] = yaw;
    out[2] = Math.atan2(-2 * (w * x + y * z), 1 - 2 * (x * x + y * y)) * RAD;
  }
  return out;
}

/** FQuat a * b: the rotation that applies b first, then a. */
export function quatMul(a, b, out = [0, 0, 0, 1]) {
  const ax = a[0], ay = a[1], az = a[2], aw = a[3], bx = b[0], by = b[1], bz = b[2], bw = b[3];
  out[0] = aw * bx + ax * bw + ay * bz - az * by;
  out[1] = aw * by - ax * bz + ay * bw + az * bx;
  out[2] = aw * bz + ax * by - ay * bx + az * bw;
  out[3] = aw * bw - ax * bx - ay * by - az * bz;
  return out;
}

export function quatInverse(q, out = [0, 0, 0, 1]) {
  out[0] = -q[0]; out[1] = -q[1]; out[2] = -q[2]; out[3] = q[3];
  return out;
}

export function quatNormalize(q) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  if (l < SMALL_NUMBER) { q[0] = 0; q[1] = 0; q[2] = 0; q[3] = 1; return q; }
  q[0] /= l; q[1] /= l; q[2] /= l; q[3] /= l;
  return q;
}

/** FQuat::RotateVector: v + 2w(q x v) + 2q x (q x v). */
export function quatRotate(q, v, out = [0, 0, 0]) {
  const qx = q[0], qy = q[1], qz = q[2], qw = q[3], vx = v[0], vy = v[1], vz = v[2];
  const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
  out[0] = vx + qw * tx + (qy * tz - qz * ty);
  out[1] = vy + qw * ty + (qz * tx - qx * tz);
  out[2] = vz + qw * tz + (qx * ty - qy * tx);
  return out;
}

export function rotatorAdd(a, b, out = [0, 0, 0]) {
  out[0] = a[0] + b[0]; out[1] = a[1] + b[1]; out[2] = a[2] + b[2];
  return out;
}

/** FRotationMatrix(r): the three axis rows. */
export function rotationMatrixAxes(r) {
  const p = r[0] * DEG, y = r[1] * DEG, ro = r[2] * DEG;
  const sp = Math.sin(p), cp = Math.cos(p), sy = Math.sin(y), cy = Math.cos(y), sr = Math.sin(ro), cr = Math.cos(ro);
  return [
    [cp * cy, cp * sy, sp],
    [sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, -sr * cp],
    [-(cr * sp * cy + sr * sy), cy * sr - cr * sp * sy, cr * cp],
  ];
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function safeNormal(v) {
  const sq = dot(v, v);
  if (sq === 1) return [v[0], v[1], v[2]];
  if (sq < SMALL_NUMBER) return [0, 0, 0];
  const k = 1 / Math.sqrt(sq);
  return [v[0] * k, v[1] * k, v[2] * k];
}

/** FMatrix::Rotator for the rotation matrix whose rows are x, y, z. */
export function rotatorFromAxes(x, y, z, out = [0, 0, 0]) {
  out[0] = Math.atan2(x[2], Math.hypot(x[0], x[1])) * RAD;
  out[1] = Math.atan2(x[1], x[0]) * RAD;
  out[2] = 0;
  const sy = rotationMatrixAxes(out)[1];
  out[2] = Math.atan2(dot(z, sy), dot(y, sy)) * RAD;
  return out;
}

/** UKismetMathLibrary::MakeRotFromX = FRotationMatrix::MakeFromX(x).Rotator(). */
export function makeRotFromX(xAxis, out = [0, 0, 0]) {
  const nx = safeNormal(xAxis);
  const up = Math.abs(nx[2]) < 1 - KINDA_SMALL_NUMBER ? [0, 0, 1] : [1, 0, 0];
  const ny = safeNormal(cross(up, nx));
  return rotatorFromAxes(nx, ny, cross(nx, ny), out);
}

/** UKismetMathLibrary::MakeRotFromXZ = FRotationMatrix::MakeFromXZ(x, z).Rotator(). */
export function makeRotFromXZ(xAxis, zAxis, out = [0, 0, 0]) {
  const nx = safeNormal(xAxis);
  let norm = safeNormal(zAxis);
  if (Math.abs(dot(nx, norm)) > 1 - KINDA_SMALL_NUMBER) norm = Math.abs(nx[2]) < 1 - KINDA_SMALL_NUMBER ? [0, 0, 1] : [1, 0, 0];
  const ny = safeNormal(cross(norm, nx));
  return rotatorFromAxes(nx, ny, cross(nx, ny), out);
}

/** UKismetMathLibrary::MakeRotFromYZ = FRotationMatrix::MakeFromYZ(y, z).Rotator(). */
export function makeRotFromYZ(yAxis, zAxis, out = [0, 0, 0]) {
  const ny = safeNormal(yAxis);
  let norm = safeNormal(zAxis);
  if (Math.abs(dot(ny, norm)) > 1 - KINDA_SMALL_NUMBER) norm = Math.abs(ny[2]) < 1 - KINDA_SMALL_NUMBER ? [0, 0, 1] : [1, 0, 0];
  const nx = safeNormal(cross(ny, norm));
  return rotatorFromAxes(nx, ny, cross(nx, ny), out);
}

/** FTransform(FMatrix): ExtractScaling, negative determinant folded into X, FQuat(FMatrix). */
export function transformFromMatrix(m, out = makeTransform()) {
  let sx = Math.hypot(m[0], m[1], m[2]), sy = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10]);
  const ix = sx > SMALL_NUMBER ? 1 / sx : 0, iy = sy > SMALL_NUMBER ? 1 / sy : 0, iz = sz > SMALL_NUMBER ? 1 / sz : 0;
  let m00 = m[0] * ix, m01 = m[1] * ix, m02 = m[2] * ix;
  const m10 = m[4] * iy, m11 = m[5] * iy, m12 = m[6] * iy;
  const m20 = m[8] * iz, m21 = m[9] * iz, m22 = m[10] * iz;
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[1] * (m[4] * m[10] - m[6] * m[8]) + m[2] * (m[4] * m[9] - m[5] * m[8]);
  if (det < 0) { sx = -sx; m00 = -m00; m01 = -m01; m02 = -m02; }
  const q = out.q;
  const tr = m00 + m11 + m22;
  if (tr > 0) {
    const root = Math.sqrt(tr + 1), s = 0.5 / root;
    q[3] = 0.5 * root;
    q[0] = (m12 - m21) * s; q[1] = (m20 - m02) * s; q[2] = (m01 - m10) * s;
  } else {
    const M = [m00, m01, m02, m10, m11, m12, m20, m21, m22];
    let i = 0;
    if (m11 > m00) i = 1;
    if (m22 > M[i * 4]) i = 2;
    const j = (i + 1) % 3, k = (j + 1) % 3;
    const root = Math.sqrt(M[i * 4] - M[j * 4] - M[k * 4] + 1), s = 0.5 / root;
    q[i] = 0.5 * root;
    q[3] = (M[j * 3 + k] - M[k * 3 + j]) * s;
    q[j] = (M[i * 3 + j] + M[j * 3 + i]) * s;
    q[k] = (M[i * 3 + k] + M[k * 3 + i]) * s;
  }
  quatNormalize(q);
  out.t[0] = m[12]; out.t[1] = m[13]; out.t[2] = m[14];
  out.s[0] = sx; out.s[1] = sy; out.s[2] = sz;
  return out;
}

/** FTransform::ToMatrixWithScale. */
export function matrixFromTransform(tr, out = new Float64Array(16)) {
  const x = tr.q[0], y = tr.q[1], z = tr.q[2], w = tr.q[3];
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, yy = y * y2, zz = z * z2, xy = x * y2, xz = x * z2, yz = y * z2, wx = w * x2, wy = w * y2, wz = w * z2;
  const sx = tr.s[0], sy = tr.s[1], sz = tr.s[2];
  out[0] = (1 - (yy + zz)) * sx; out[1] = (xy + wz) * sx; out[2] = (xz - wy) * sx; out[3] = 0;
  out[4] = (xy - wz) * sy; out[5] = (1 - (xx + zz)) * sy; out[6] = (yz + wx) * sy; out[7] = 0;
  out[8] = (xz + wy) * sz; out[9] = (yz - wx) * sz; out[10] = (1 - (xx + yy)) * sz; out[11] = 0;
  out[12] = tr.t[0]; out[13] = tr.t[1]; out[14] = tr.t[2]; out[15] = 1;
  return out;
}

const _v = [0, 0, 0];

/** FTransform a * b (a first, then b): child-relative a under parent b -> world. */
export function transformMul(a, b, out = makeTransform()) {
  _v[0] = a.t[0] * b.s[0]; _v[1] = a.t[1] * b.s[1]; _v[2] = a.t[2] * b.s[2];
  const tx = b.t[0], ty = b.t[1], tz = b.t[2];
  const sx = a.s[0] * b.s[0], sy = a.s[1] * b.s[1], sz = a.s[2] * b.s[2];
  quatRotate(b.q, _v, _v);
  quatMul(b.q, a.q, out.q);
  out.t[0] = _v[0] + tx; out.t[1] = _v[1] + ty; out.t[2] = _v[2] + tz;
  out.s[0] = sx; out.s[1] = sy; out.s[2] = sz;
  return out;
}

const safeRecip = (s) => (Math.abs(s) <= SMALL_NUMBER ? 0 : 1 / s);

/** a.GetRelativeTransform(b) = a * b^-1. */
export function relativeTransform(a, b, out = makeTransform()) {
  const rx = safeRecip(b.s[0]), ry = safeRecip(b.s[1]), rz = safeRecip(b.s[2]);
  const inv = quatInverse(b.q);
  const d = quatRotate(inv, [a.t[0] - b.t[0], a.t[1] - b.t[1], a.t[2] - b.t[2]]);
  const sx = a.s[0] * rx, sy = a.s[1] * ry, sz = a.s[2] * rz;
  quatMul(inv, a.q, out.q);
  out.t[0] = d[0] * rx; out.t[1] = d[1] * ry; out.t[2] = d[2] * rz;
  out.s[0] = sx; out.s[1] = sy; out.s[2] = sz;
  return out;
}

export function transformPosition(tr, v, out = [0, 0, 0]) {
  _v[0] = v[0] * tr.s[0]; _v[1] = v[1] * tr.s[1]; _v[2] = v[2] * tr.s[2];
  quatRotate(tr.q, _v, out);
  out[0] += tr.t[0]; out[1] += tr.t[1]; out[2] += tr.t[2];
  return out;
}

export function transformPositionNoScale(tr, v, out = [0, 0, 0]) {
  quatRotate(tr.q, v, out);
  out[0] += tr.t[0]; out[1] += tr.t[1]; out[2] += tr.t[2];
  return out;
}

export function transformVector(tr, v, out = [0, 0, 0]) {
  _v[0] = v[0] * tr.s[0]; _v[1] = v[1] * tr.s[1]; _v[2] = v[2] * tr.s[2];
  return quatRotate(tr.q, _v, out);
}

export function transformVectorNoScale(tr, v, out = [0, 0, 0]) {
  return quatRotate(tr.q, v, out);
}
