/**
 * NiagaraSpace.js — conversions between the three.js host scene and the UE space the Niagara emulator runs in.
 *
 *   three.js: metres, Y up, right-handed, column vectors (Matrix4.elements column-major), quaternions (x, y, z, w)
 *   UE:       cm, Z up, left-handed (X forward, Y right), row-vector FMatrix (16 numbers row-major, translation in
 *             m[12..14]), FQuat [x, y, z, w], FRotator [pitch, yaw, roll] in degrees
 *
 * The map between the two worlds is one fixed axis swap plus the unit scale: UE (x, y, z) = three (x, z, y) · 100.
 * The swap is a reflection, so handedness flips: a rotation by +a about UE Z is the rotation by -a about three Y
 * (quaternion (x, y, z, w) <-> (-x, -z, -y, w), an involution).
 *
 *   ueMatrixFromObject3D(obj, out?)    Float64Array(16) local -> world of an Object3D (world matrix refreshed)
 *   ueMatrixFromThree(matrix4, out?)   same for a THREE.Matrix4 (or its 16 elements)
 *   threeMatrixFromUE(m, out?)         THREE.Matrix4 of a UE matrix (cm -> m)
 *   ueTransformFromObject3D(obj)       {position: [cm], rotation: [qx, qy, qz, qw], scale: [x, y, z]}
 *   uePointFromThree(v, out?)          [x, y, z] cm of a THREE.Vector3 / [x, y, z] in metres
 *   threePointFromUE(p, out?)          THREE.Vector3 (metres) of a UE point
 *   ueDirFromThree(v, out?) / threeDirFromUE(d, out?)   directions (axis swap only)
 *   ueQuatFromThree(q, out?)           [x, y, z, w] of a THREE.Quaternion / array
 *   threeQuatFromUE(q, out?)           THREE.Quaternion
 *   ueQuatFromRotator([pitch, yaw, roll])   FRotator::Quaternion
 *   ueRotatorFromQuat(q)               FQuat::Rotator -> [pitch, yaw, roll] degrees
 *   ueCameraFromThree(camera, viewportSize?, out?)   the camera object NiagaraWorld.tick expects
 *
 * The maths lives in NiagaraRenderMath.js (rotators, quaternion swap), di/WorldAdapter.js (matrix conjugation) and
 * NiagaraParams.js (decomposition); this module only gives them the facade's names and three.js argument types.
 */
import * as THREE from "three";
import { rotatorToQuat, ueQuatToThree } from "./NiagaraRenderMath.js";
import { threeMatrixToUE } from "./di/WorldAdapter.js";
import { decomposeUE } from "./NiagaraParams.js";

const RAD2DEG = 180 / Math.PI;

/** THREE.Matrix4 (or 16 column-major elements) -> UE row-vector matrix (cm). */
export function ueMatrixFromThree(matrix, out = new Float64Array(16)) {
  return threeMatrixToUE(matrix.elements ?? matrix, out);
}

/** World matrix of an Object3D (bone, socket node, any scene object) as a UE local -> world matrix. */
export function ueMatrixFromObject3D(obj, out = new Float64Array(16)) {
  obj.updateWorldMatrix(true, false);
  return threeMatrixToUE(obj.matrixWorld.elements, out);
}

/** UE row-vector matrix (cm) -> THREE.Matrix4 (m). */
export function threeMatrixFromUE(m, out = new THREE.Matrix4()) {
  // inverse of threeMatrixToUE: A(P[r], P[c]) = m[c * 4 + r], translation A(P[r], 3) = m[12 + r] / 100, P = [0, 2, 1]
  out.set(
    m[0], m[8], m[4], m[12] * 0.01,
    m[2], m[10], m[6], m[14] * 0.01,
    m[1], m[9], m[5], m[13] * 0.01,
    0, 0, 0, 1,
  );
  return out;
}

/** {position, rotation, scale} (UE world) of an Object3D. */
export function ueTransformFromObject3D(obj) {
  return decomposeUE(ueMatrixFromObject3D(obj));
}

const comp = (v, k) => (Array.isArray(v) || ArrayBuffer.isView(v) ? v[k] : k === 0 ? v.x : k === 1 ? v.y : k === 2 ? v.z : v.w);

export function uePointFromThree(v, out = [0, 0, 0]) {
  const x = comp(v, 0), y = comp(v, 1), z = comp(v, 2);
  out[0] = x * 100; out[1] = z * 100; out[2] = y * 100;
  return out;
}

export function threePointFromUE(p, out = new THREE.Vector3()) {
  return out.set(p[0] * 0.01, p[2] * 0.01, p[1] * 0.01);
}

export function ueDirFromThree(v, out = [0, 0, 0]) {
  const x = comp(v, 0), y = comp(v, 1), z = comp(v, 2);
  out[0] = x; out[1] = z; out[2] = y;
  return out;
}

export function threeDirFromUE(d, out = new THREE.Vector3()) {
  return out.set(d[0], d[2], d[1]);
}

export function ueQuatFromThree(q, out = [0, 0, 0, 1]) {
  return ueQuatToThree(out, comp(q, 0), comp(q, 1), comp(q, 2), comp(q, 3)); // the swap is its own inverse
}

const _q = [0, 0, 0, 1];
export function threeQuatFromUE(q, out = new THREE.Quaternion()) {
  ueQuatToThree(_q, q[0], q[1], q[2], q[3]);
  return out.set(_q[0], _q[1], _q[2], _q[3]);
}

/** FRotator [pitch, yaw, roll] (degrees) -> FQuat [x, y, z, w]. */
export function ueQuatFromRotator(r, out = [0, 0, 0, 1]) {
  return rotatorToQuat(r[0] || 0, r[1] || 0, r[2] || 0, out);
}

const normalizeAxis = (a) => { a %= 360; if (a < 0) a += 360; return a > 180 ? a - 360 : a; };

/** FQuat::Rotator (UnrealMath.cpp): [pitch, yaw, roll] in degrees, singularities at pitch ±90 handled like UE. */
export function ueRotatorFromQuat(q, out = [0, 0, 0]) {
  const X = q[0], Y = q[1], Z = q[2], W = q[3];
  const singularity = Z * X - W * Y;
  const yawY = 2 * (W * Z + X * Y), yawX = 1 - 2 * (Y * Y + Z * Z);
  const THRESHOLD = 0.4999995;
  const yaw = Math.atan2(yawY, yawX) * RAD2DEG;
  if (singularity < -THRESHOLD) {
    out[0] = -90; out[1] = yaw; out[2] = normalizeAxis(-yaw - 2 * Math.atan2(X, W) * RAD2DEG);
  } else if (singularity > THRESHOLD) {
    out[0] = 90; out[1] = yaw; out[2] = normalizeAxis(yaw - 2 * Math.atan2(X, W) * RAD2DEG);
  } else {
    out[0] = Math.asin(2 * singularity) * RAD2DEG;
    out[1] = yaw;
    out[2] = Math.atan2(-2 * (W * X + Y * Z), 1 - 2 * (X * X + Y * Y)) * RAD2DEG;
  }
  return out;
}

/**
 * three.js camera -> the camera NiagaraWorld.tick takes: {positionUE, forwardUE, upUE, fovDeg (vertical), aspect,
 * near, far (cm), viewportSize}. A fresh object per call unless `out` is given (the world compares identities).
 */
export function ueCameraFromThree(camera, viewportSize = null, out = {}) {
  camera.updateMatrixWorld();
  const e = camera.matrixWorld.elements;
  const dir = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return [x / l, z / l, y / l]; };
  out.positionUE = [e[12] * 100, e[14] * 100, e[13] * 100];
  out.forwardUE = dir(-e[8], -e[9], -e[10]);
  out.upUE = dir(e[4], e[5], e[6]);
  out.fovDeg = camera.fov ?? 60;
  out.aspect = camera.aspect ?? 1;
  out.near = (camera.near ?? 0.1) * 100;
  out.far = (camera.far ?? 1000) * 100;
  out.viewportSize = viewportSize ? [viewportSize[0], viewportSize[1]] : [1920, Math.round(1920 / (camera.aspect || 1))];
  return out;
}
