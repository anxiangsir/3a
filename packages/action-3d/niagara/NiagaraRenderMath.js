/**
 * NiagaraRenderMath.js — pure (three.js-free) maths of the UE5 Niagara renderers.
 *
 * Every function here is a transcription of the engine code the renderer it serves runs in UE, so the
 * browser draws the same geometry the game drew. References (Engine/Plugins/FX/Niagara, read from the 5.3
 * tree; the parts used here are unchanged since 5.0 unless noted):
 *   - sprite basis ............ Shaders/Private/NiagaraSpriteVertexFactory.ush  GetTangents / GetVertexFactoryIntermediates
 *   - sub-UV frames ........... same file, "SubUV" block (frame A/B + SubImageLerp)
 *   - sorting ................. Source/Niagara/Private/NiagaraRenderer.cpp  FParticleOrderAsUint / SortIndices
 *   - mesh particle transform . Shaders/Private/NiagaraMeshParticleUtils.ush  NiagaraCalculateMeshParticleSRT
 *   - ribbons ................. Source/Niagara/Private/NiagaraRendererRibbons.cpp  GenerateVertexBufferForRibbonPart,
 *                               CalculateUVScaleAndOffsets, CalculateTessellationFactor, GenerateShapeState*;
 *                               Shaders/Private/NiagaraRibbonVertexFactory.ush  CubicInterp / GetRibbonPositionIntermediates
 *   - lights .................. Source/Niagara/Private/NiagaraRendererLights.cpp + DeferredLightingCommon RadialAttenuation
 *   - decals .................. Source/Niagara/Private/NiagaraRendererDecals.cpp + Renderer DeferredDecal.usf (box UVs)
 *
 * All vectors are UE world space (cm, Z up, left-handed): the formulas are evaluated in the space UE evaluated
 * them in (cross products included) and converted to three.js only when written to GPU buffers
 * (`ueToThree*`), so handedness never leaks into the maths.
 */

// ---------------------------------------------------------------------------------------------
// Enums (UE value order)

export const SpriteAlignment = { Unaligned: 0, VelocityAligned: 1, CustomAlignment: 2 };
export const SpriteFacing = { FaceCamera: 0, FaceCameraPlane: 1, CustomFacingVector: 2, FaceCameraPosition: 3, FaceCameraDistanceBlend: 4 };
export const SortMode = { None: 0, ViewDepth: 1, ViewDistance: 2, CustomAscending: 3, CustomDecending: 4 };
export const MeshFacing = { Default: 0, Velocity: 1, CameraPosition: 2, CameraPlane: 3 };
export const LockedAxisSpace = { Simulation: 0, World: 1, Local: 2 };
export const RibbonFacing = { Screen: 0, Custom: 1, CustomSideVector: 2 };
export const RibbonShape = { Plane: 0, MultiPlane: 1, Tube: 2, Custom: 3 };
export const RibbonUVDistribution = { ScaledUniformly: 0, ScaledUsingRibbonSegmentLength: 1, TiledOverRibbonLength: 2, TiledFromStartOverRibbonLength: 3 };
export const RibbonUVEdge = { SmoothTransition: 0, Locked: 1 };
export const RibbonTessellation = { Automatic: 0, Custom: 1, Disabled: 2 };

/** `"ENiagaraSpriteAlignment::VelocityAligned"` → `SpriteAlignment.VelocityAligned`; unknown → `fallback`. */
export function enumValue(table, v, fallback = 0) {
  if (typeof v === "number") return v;
  if (typeof v !== "string") return fallback;
  const tail = v.slice(v.lastIndexOf(":") + 1);
  return tail in table ? table[tail] : fallback;
}

// ---------------------------------------------------------------------------------------------
// Sprites

/**
 * UE `GetTangents` (NiagaraSpriteVertexFactory.ush). Writes Right (out[0..2]) and Up (out[3..5]); the quad
 * vertex is `Position + CameraOffset + Size.x*(u - Pivot.x)*Right + Size.y*(v - Pivot.y)*Up` with u,v the
 * corner TexCoord (0,0 top-left).
 *
 * `cam` = { right:[3], up:[3] (ViewUp), forward:[3] (ViewForward), origin:[3] } in UE world space.
 * `facingDir` / `alignDir` are the already SafeNormalize()d custom vectors, `dir` the particle direction
 * (velocity normalised with fallback (0,0,1)). `blendY` / `blendZ` = CameraFacingBlend.yz (see
 * `spriteCameraFacingBlend`). `rotation` is radians.
 */
export function spriteTangents(out, alignment, facing, cam, px, py, pz, rotation, fx, fy, fz, ax, ay, az, dx, dy, dz, blendY = 0, blendZ = 0) {
  const vr = cam.right, vu = cam.up, vf = cam.forward, o = cam.origin;
  // CameraRight = ViewRight, CameraUp = -ViewUp, CameraFacingVector = -ViewForward
  const crx = vr[0], cry = vr[1], crz = vr[2];
  const cux = -vu[0], cuy = -vu[1], cuz = -vu[2];
  const cfx = -vf[0], cfy = -vf[1], cfz = -vf[2];
  const cvx = o[0] - px, cvy = o[1] - py, cvz = o[2] - pz;
  const cvl = Math.max(Math.hypot(cvx, cvy, cvz), 1e-6);
  const cdx = cvx / cvl, cdy = cvy / cvl, cdz = cvz / cvl; // CameraDirection
  let rx, ry, rz, ux, uy, uz;
  if (alignment === SpriteAlignment.Unaligned) {
    if (facing === SpriteFacing.FaceCameraDistanceBlend) {
      const t = Math.min(1, Math.max(0, (cvx * cvx + cvy * cvy + cvz * cvz) * blendY - blendZ));
      // Right = cross(CameraDirection, (0,0,1)); Up = cross(CameraDirection, Right)  (not normalised, as UE)
      let r0 = cdy, r1 = -cdx, r2 = 0;
      let u0 = cdy * r2 - cdz * r1, u1 = cdz * r0 - cdx * r2, u2 = cdx * r1 - cdy * r0;
      rx = r0 + (crx - r0) * t; ry = r1 + (cry - r1) * t; rz = r2 + (crz - r2) * t;
      ux = u0 + (cux - u0) * t; uy = u1 + (cuy - u1) * t; uz = u2 + (cuz - u2) * t;
    } else if (facing === SpriteFacing.FaceCamera) {
      rx = crx; ry = cry; rz = crz; ux = cux; uy = cuy; uz = cuz;
    } else if (facing === SpriteFacing.FaceCameraPlane) {
      // Right = SafeNormalize(cross(CameraFacingVector, ViewUp)); Up = cross(CameraFacingVector, Right)
      let r0 = cfy * vu[2] - cfz * vu[1], r1 = cfz * vu[0] - cfx * vu[2], r2 = cfx * vu[1] - cfy * vu[0];
      const l = Math.max(Math.hypot(r0, r1, r2), 1e-6);
      rx = r0 / l; ry = r1 / l; rz = r2 / l;
      ux = cfy * rz - cfz * ry; uy = cfz * rx - cfx * rz; uz = cfx * ry - cfy * rx;
    } else if (facing === SpriteFacing.CustomFacingVector) {
      let r0 = fy * vu[2] - fz * vu[1], r1 = fz * vu[0] - fx * vu[2], r2 = fx * vu[1] - fy * vu[0];
      const l = Math.max(Math.hypot(r0, r1, r2), 1e-6);
      rx = r0 / l; ry = r1 / l; rz = r2 / l;
      ux = fy * rz - fz * ry; uy = fz * rx - fx * rz; uz = fx * ry - fy * rx;
    } else { // FaceCameraPosition
      let r0 = cdy, r1 = -cdx, r2 = 0; // cross(CameraDirection, (0,0,1))
      const l = Math.max(Math.hypot(r0, r1, r2), 1e-6);
      rx = r0 / l; ry = r1 / l; rz = r2 / l;
      ux = cdy * rz - cdz * ry; uy = cdz * rx - cdx * rz; uz = cdx * ry - cdy * rx;
    }
  } else {
    const custom = facing === SpriteFacing.CustomFacingVector;
    const ffx = custom ? fx : cdx, ffy = custom ? fy : cdy, ffz = custom ? fz : cdz;
    const ddx = alignment === SpriteAlignment.CustomAlignment ? ax : dx;
    const ddy = alignment === SpriteAlignment.CustomAlignment ? ay : dy;
    const ddz = alignment === SpriteAlignment.CustomAlignment ? az : dz;
    let r0 = ffy * ddz - ffz * ddy, r1 = ffz * ddx - ffx * ddz, r2 = ffx * ddy - ffy * ddx;
    const l = Math.max(Math.hypot(r0, r1, r2), 1e-6);
    rx = r0 / l; ry = r1 / l; rz = r2 / l;
    if (custom) { ux = ffy * rz - ffz * ry; uy = ffz * rx - ffx * rz; uz = ffx * ry - ffy * rx; }
    else { ux = -ddx; uy = -ddy; uz = -ddz; }
  }
  const s = Math.sin(rotation), c = Math.cos(rotation);
  // OutRight = Up*sin + Right*cos; OutUp = Up*cos - Right*sin
  out[0] = ux * s + rx * c; out[1] = uy * s + ry * c; out[2] = uz * s + rz * c;
  out[3] = ux * c - rx * s; out[4] = uy * c - ry * s; out[5] = uz * c - rz * s;
  return out;
}

/** CameraFacingBlend.yz for FaceCameraDistanceBlend (NiagaraRendererSprites.cpp CreateViewUniformBuffer). */
export function spriteCameraFacingBlend(minDistance, maxDistance) {
  const minSq = minDistance * minDistance, maxSq = maxDistance * maxDistance;
  const inv = 1 / Math.max(maxSq - minSq, 1);
  return [inv, minSq * inv];
}

/**
 * Sub-UV frame selection exactly as the sprite VF: frame A = floor(index), frame B = A + 1, blend weight =
 * frac(index) when bSubImageBlend else 0. Returns cell coordinates; the texture coordinate of corner uv is
 * `(cell + uv) / (SizeX, SizeY)`. Writes [aCol, aRow, bCol, bRow, lerp].
 */
export function subUVFrames(out, index, sizeX, sizeY, blend) {
  const lerp = index - Math.floor(index);
  const a = index - lerp + 0.5; // UE adds 0.5 to avoid precision issues at row boundaries
  const b = a + 1;
  const invX = 1 / sizeX;
  out[0] = Math.floor(fmod(a, sizeX));
  out[1] = Math.floor(a * invX);
  out[2] = Math.floor(fmod(b, sizeX));
  out[3] = Math.floor(b * invX);
  out[4] = blend ? lerp : 0;
  return out;
}

/** HLSL fmod (sign of the dividend). */
export function fmod(a, b) { return a - b * Math.trunc(a / b); }

// ---------------------------------------------------------------------------------------------
// Sorting (NiagaraRenderer.cpp FParticleOrderAsUint + SortIndices)

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);

/**
 * FParticleOrderAsUint::SetAsUint<bStrictlyPositive, bAscending>(float): maps a float key to a uint whose
 * ascending order is the requested order. ViewDepth / ViewDistance use <true,false> (back to front),
 * CustomAscending <false,true>, CustomDecending <false,false>.
 */
export function sortKeyUint(value, strictlyPositive, ascending) {
  _f32[0] = value;
  let u = _u32[0];
  u = (strictlyPositive || value >= 0) ? (u | 0x80000000) >>> 0 : (~u) >>> 0;
  return ascending ? u : (~u) >>> 0;
}

/**
 * Stable LSD radix sort of `count` uint32 keys (4 × 8-bit passes), carrying `indices`. `keys`, `indices`,
 * `tmpKeys`, `tmpIdx` must hold ≥ count entries; the result lands in `keys` / `indices`. No allocation.
 */
export function radixSortU32(keys, indices, count, tmpKeys, tmpIdx, hist = new Uint32Array(256)) {
  if (count < 2) return;
  if (count <= 48) { insertionSortU32(keys, indices, count); return; }
  let srcK = keys, srcI = indices, dstK = tmpKeys, dstI = tmpIdx;
  for (let shift = 0; shift < 32; shift += 8) {
    hist.fill(0);
    for (let i = 0; i < count; i++) hist[(srcK[i] >>> shift) & 255]++;
    let sum = 0;
    for (let b = 0; b < 256; b++) { const h = hist[b]; hist[b] = sum; sum += h; }
    for (let i = 0; i < count; i++) {
      const k = srcK[i];
      const d = hist[(k >>> shift) & 255]++;
      dstK[d] = k; dstI[d] = srcI[i];
    }
    const tk = srcK; srcK = dstK; dstK = tk;
    const ti = srcI; srcI = dstI; dstI = ti;
  }
  // 4 passes: result is back in `keys` / `indices`.
}

function insertionSortU32(keys, idx, n) {
  for (let i = 1; i < n; i++) {
    const k = keys[i], v = idx[i];
    let j = i - 1;
    while (j >= 0 && keys[j] > k) { keys[j + 1] = keys[j]; idx[j + 1] = idx[j]; j--; }
    keys[j + 1] = k; idx[j + 1] = v;
  }
}

/**
 * Sort key of one particle (UE BuildParticleOrder): ViewDepth = dot(P - ViewOrigin, ViewDirection),
 * ViewDistance = |P - ViewOrigin|², Custom* = the custom attribute.
 */
export function particleSortKey(mode, px, py, pz, origin, dir, custom) {
  switch (mode) {
    case SortMode.ViewDepth: return sortKeyUint((px - origin[0]) * dir[0] + (py - origin[1]) * dir[1] + (pz - origin[2]) * dir[2], true, false);
    case SortMode.ViewDistance: { const x = px - origin[0], y = py - origin[1], z = pz - origin[2]; return sortKeyUint(x * x + y * y + z * z, true, false); }
    case SortMode.CustomAscending: return sortKeyUint(custom, false, true);
    case SortMode.CustomDecending: return sortKeyUint(custom, false, false);
    default: return 0;
  }
}

/** UE: a renderer sorts when SortMode != None and (translucent blend or !bSortOnlyWhenTranslucent). */
export function rendererNeedsSort(mode, translucent, sortOnlyWhenTranslucent) {
  return mode !== SortMode.None && (translucent || !sortOnlyWhenTranslucent);
}

// ---------------------------------------------------------------------------------------------
// Quaternions / rotators (UE conventions, x y z w)

/** FRotator(Pitch, Yaw, Roll) degrees → FQuat (UnrealMath.cpp FRotator::Quaternion). */
export function rotatorToQuat(pitch, yaw, roll, out = new Float64Array(4)) {
  const h = Math.PI / 360;
  const sp = Math.sin(pitch * h), cp = Math.cos(pitch * h);
  const sy = Math.sin(yaw * h), cy = Math.cos(yaw * h);
  const sr = Math.sin(roll * h), cr = Math.cos(roll * h);
  out[0] = cr * sp * sy - sr * cp * cy;
  out[1] = -cr * sp * cy - sr * cp * sy;
  out[2] = cr * cp * sy - sr * sp * cy;
  out[3] = cr * cp * cy + sr * sp * sy;
  return out;
}

/** NiagaraQuatMul (= FQuat Q1*Q2: rotate by Q2 then Q1). */
export function quatMul(out, a0, a1, a2, a3, b0, b1, b2, b3) {
  out[0] = b0 * a3 + a0 * b3 + (a1 * b2 - a2 * b1);
  out[1] = b1 * a3 + a1 * b3 + (a2 * b0 - a0 * b2);
  out[2] = b2 * a3 + a2 * b3 + (a0 * b1 - a1 * b0);
  out[3] = a3 * b3 - (a0 * b0 + a1 * b1 + a2 * b2);
  return out;
}

/**
 * NiagaraQuatTo3x3, row-vector form: row i (out[3i..3i+2]) is the image of basis axis i, so a vector v maps
 * to v.x*row0 + v.y*row1 + v.z*row2.
 */
export function quatToRows(out, x, y, z, w) {
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  out[0] = 1 - (yy + zz); out[1] = xy + wz; out[2] = xz - wy;
  out[3] = xy - wz; out[4] = 1 - (xx + zz); out[5] = yz + wx;
  out[6] = xz + wy; out[7] = yz - wx; out[8] = 1 - (xx + yy);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Mesh particles (NiagaraMeshParticleUtils.ush, evaluated in world space; local-space emitters convert
// their sim-space inputs to world space first — `rot`/`facing` matrices compose the same way)

const _q = new Float64Array(4);
const _fm = new Float64Array(9);

/**
 * NiagaraGetMeshFacingMatrix in world space. `vel` = velocity direction (unit) and magnitude, `cam` as for
 * sprites. Writes 3 rows (X, Y, Z axes). `lockedAxis` (unit, world space) or null.
 */
export function meshFacingRows(out, facing, px, py, pz, vdx, vdy, vdz, vmag, cam, lockedAxis) {
  let fx, fy, fz;
  if (facing === MeshFacing.Velocity) {
    if (vmag > 0) { fx = vdx; fy = vdy; fz = vdz; } else { fx = 0; fy = 0; fz = 1; }
  } else if (facing === MeshFacing.CameraPosition) {
    const x = cam.origin[0] - px, y = cam.origin[1] - py, z = cam.origin[2] - pz;
    const l = Math.hypot(x, y, z) || 1;
    fx = x / l; fy = y / l; fz = z / l;
  } else { // Default and CameraPlane
    fx = -cam.forward[0]; fy = -cam.forward[1]; fz = -cam.forward[2];
  }
  if (lockedAxis) {
    const lx = lockedAxis[0], ly = lockedAxis[1], lz = lockedAxis[2];
    if (Math.abs(fx * lx + fy * ly + fz * lz) > 0.99) {
      if (Math.abs(lz) > 0.99) { fx = 1; fy = 0; fz = 0; } else { fx = 0; fy = 0; fz = 1; }
    }
    // Z = locked; Y = normalize(cross(Z, Facing)); X = cross(Y, Z)
    let yx = ly * fz - lz * fy, yy = lz * fx - lx * fz, yz = lx * fy - ly * fx;
    const l = Math.hypot(yx, yy, yz) || 1; yx /= l; yy /= l; yz /= l;
    out[0] = yy * lz - yz * ly; out[1] = yz * lx - yx * lz; out[2] = yx * ly - yy * lx;
    out[3] = yx; out[4] = yy; out[5] = yz;
    out[6] = lx; out[7] = ly; out[8] = lz;
    return out;
  }
  let rx, ry, rz;
  if (facing === MeshFacing.CameraPlane) { rx = cam.up[0]; ry = cam.up[1]; rz = cam.up[2]; }
  else {
    const d = fz; // dot(Facing, WorldZ)
    if (Math.abs(d) > 0.99) { rx = -Math.sign(d); ry = 0; rz = 0; } else { rx = 0; ry = 0; rz = 1; }
  }
  // X = Facing; Y = normalize(cross(Ref, Facing)); Z = cross(X, Y)
  let yx = ry * fz - rz * fy, yy = rz * fx - rx * fz, yz = rx * fy - ry * fx;
  const l = Math.hypot(yx, yy, yz) || 1; yx /= l; yy /= l; yz /= l;
  out[0] = fx; out[1] = fy; out[2] = fz;
  out[3] = yx; out[4] = yy; out[5] = yz;
  out[6] = fy * yz - fz * yy; out[7] = fz * yx - fx * yz; out[8] = fx * yy - fy * yx;
  return out;
}

/**
 * Mesh particle rotation rows: QuatTo3x3(normalize(ParticleQuat) * MeshQuat), then `mul(Rotation, Facing)`
 * when FacingMode != Default (row-vector product: rotate in the facing frame, then apply the facing frame).
 * `pq` particle quaternion (world space), `mq` renderer mesh rotation.
 */
export function meshParticleRows(out, pq0, pq1, pq2, pq3, mq, facingRows) {
  const l = Math.hypot(pq0, pq1, pq2, pq3) || 1;
  quatMul(_q, pq0 / l, pq1 / l, pq2 / l, pq3 / l, mq[0], mq[1], mq[2], mq[3]);
  quatToRows(out, _q[0], _q[1], _q[2], _q[3]);
  if (facingRows) {
    const f = facingRows;
    for (let r = 0; r < 3; r++) {
      const a = out[3 * r], b = out[3 * r + 1], c = out[3 * r + 2];
      _fm[3 * r] = a * f[0] + b * f[3] + c * f[6];
      _fm[3 * r + 1] = a * f[1] + b * f[4] + c * f[7];
      _fm[3 * r + 2] = a * f[2] + b * f[5] + c * f[8];
    }
    for (let i = 0; i < 9; i++) out[i] = _fm[i];
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Ribbons

export const RIBBON_MIN_SEGMENT_LENGTH = 1; // GNiagaraRibbonMinSegmentLength (cm)
export const RIBBON_MAX_TESSELLATION = 16; // GNiagaraRibbonMaxTessellation
export const RIBBON_TESSELLATION_ANGLE = 15 * Math.PI / 180; // GNiagaraRibbonTessellationAngle
export const RIBBON_TESSELLATION_SCREEN_PERCENTAGE = 0.002; // GNiagaraRibbonTessellationScreenPercentage
export const RIBBON_TESSELLATION_MIN_DISPLACEMENT_ERROR = 0.5; // GNiagaraRibbonTessellationMinDisplacementError

/**
 * Ribbon ordering (GenerateVertexBufferCPU / GenerateVertexBufferForMultiRibbonInternal, UE5.0 accessor
 * fallback): particles are grouped by RibbonID (groups in ascending ID order, IDs compared as (Index,
 * AcquireTag) pairs for FNiagaraID), then each group is sorted by RibbonLinkOrder ascending (float), or,
 * when the emitter has no RibbonLinkOrder attribute, by NormalizedAge ascending (UE5.0
 * UNiagaraRibbonRendererProperties::CacheFromCompiledData).
 *
 * `ids` = array of numeric keys per particle (or null = one ribbon), `order` = float sort key per particle.
 * Returns `scratch` = { indices: Int32Array (grouped + sorted particle indices), groups: flat
 * [start0, end0, start1, end1, ...] (end exclusive) } reused across calls.
 */
export function orderRibbonParticles(count, ids, order, scratch = {}) {
  let indices = scratch.indices;
  if (!indices || indices.length < count) {
    const cap = Math.max(16, count * 2);
    indices = scratch.indices = new Int32Array(cap);
    scratch.tmp = new Int32Array(cap);
  }
  const groups = scratch.groups || (scratch.groups = []);
  groups.length = 0;
  for (let i = 0; i < count; i++) indices[i] = i;
  // Stable bottom-up merge sort on (id, order, index): no closures, no allocation after warm-up.
  let src = indices, dst = scratch.tmp;
  for (let w = 1; w < count; w *= 2) {
    for (let lo = 0; lo < count; lo += 2 * w) {
      const mid = Math.min(lo + w, count), hi = Math.min(lo + 2 * w, count);
      let a = lo, b = mid, o = lo;
      while (a < mid && b < hi) {
        const ia = src[a], ib = src[b];
        const d = ids ? ids[ia] - ids[ib] : 0;
        const takeB = d > 0 || (d === 0 && order[ia] > order[ib]);
        dst[o++] = takeB ? src[b++] : src[a++];
      }
      while (a < mid) dst[o++] = src[a++];
      while (b < hi) dst[o++] = src[b++];
    }
    const t = src; src = dst; dst = t;
  }
  if (src !== indices) indices.set(src.subarray(0, count));
  if (ids) {
    let s = 0;
    for (let i = 1; i <= count; i++) {
      if (i === count || ids[indices[i]] !== ids[indices[s]]) { groups.push(s, i); s = i; }
    }
  } else if (count) groups.push(0, count);
  return scratch;
}

/** Combines an FNiagaraID (Index, AcquireTag) into one sortable number (Index major). */
export function niagaraIdKey(index, tag) { return index * 4294967296 + (tag >>> 0); }

/**
 * GenerateVertexBufferForRibbonPart (segment pass) for one ribbon. `pos(i, out)` style access is avoided:
 * positions come as three component arrays indexed by particle. Appends into `out`:
 *   out.sorted (particle index per kept point), out.tangents (x,y,z,distance per kept point),
 * and returns { start, end, totalDistance } (indices into out.sorted, end inclusive) or null when the
 * ribbon has no segment. `stats` accumulates TotalSegmentLength / AverageSegmentLength / AverageSegmentAngle
 * (and twist/width when `twist`/`width` arrays are given) for automatic tessellation.
 */
export function ribbonSegments(indices, i0, i1, px, py, pz, curveTension, out, stats, twist = null, width = null) {
  const n = i1 - i0;
  if (n < 2) return null;
  const start = out.count;
  const first = indices[i0];
  const fpx = px[first], fpy = py[first], fpz = pz[first];
  let cpx = fpx, cpy = fpy, cpz = fpz;
  let lx = 0, ly = 0, lz = 0, lsize = 0, ltwist = 0, lwidth = 0;
  let total = 0;
  let cur = 1;
  while (cur < n) {
    const d = indices[i0 + cur];
    cpx = px[d]; cpy = py[d]; cpz = pz[d];
    lx = cpx - fpx; ly = cpy - fpy; lz = cpz - fpz;
    lsize = Math.hypot(lx, ly, lz);
    if (twist) { ltwist = twist[d]; lwidth = width ? width[d] : 1; }
    if (lsize > RIBBON_MIN_SEGMENT_LENGTH) {
      lx /= lsize; ly /= lsize; lz /= lsize;
      pushPoint(out, first, lx, ly, lz, 0);
      break;
    }
    lsize = 0;
    cur++;
  }
  let next = cur + 1;
  while (next < n) {
    const d = indices[i0 + next];
    let nx = px[d] - cpx, ny = py[d] - cpy, nz = pz[d] - cpz;
    const nsize = Math.hypot(nx, ny, nz);
    const ntwist = twist ? twist[d] : 0, nwidth = twist && width ? width[d] : 0;
    if (nsize > RIBBON_MIN_SEGMENT_LENGTH || next === n - 1) {
      const inv = 1 / Math.max(RIBBON_MIN_SEGMENT_LENGTH, nsize);
      nx *= inv; ny *= inv; nz *= inv;
      let tx = lx + nx, ty = ly + ny, tz = lz + nz;
      const tl = Math.hypot(tx, ty, tz);
      const k = tl > 1e-8 ? (1 - curveTension) / tl : 0; // GetSafeNormal() * (1 - CurveTension)
      tx *= k; ty *= k; tz *= k;
      total += lsize;
      pushPoint(out, indices[i0 + cur], tx, ty, tz, total);
      if (stats) {
        stats.totalSegmentLength += nsize;
        stats.averageSegmentLength += nsize * nsize;
        stats.averageSegmentAngle += nsize * acosFast(lx * nx + ly * ny + lz * nz);
        if (twist) {
          stats.averageTwistAngle += nsize * Math.abs(ntwist - ltwist);
          stats.averageWidth += nsize * lwidth;
        }
      } 
      cur = next;
      cpx = px[d]; cpy = py[d]; cpz = pz[d];
      lx = nx; ly = ny; lz = nz; lsize = nsize; ltwist = ntwist; lwidth = nwidth;
    }
    next++;
  }
  if (lsize > 0) {
    total += lsize;
    pushPoint(out, indices[i0 + cur], lx, ly, lz, total);
  }
  const end = out.count - 1;
  const segs = end - start;
  if (segs <= 0) { out.count = start; return null; }
  if (segs > 1) {
    // Reflect the end tangents so the curvature is continuous: T = 2*dot(T, N)*T - N
    reflectTangent(out.tangents, start, start + 1);
    reflectTangent(out.tangents, end, end - 1);
  }
  return { start, end, totalDistance: total };
}

function reflectTangent(t, a, b) {
  const ax = t[4 * a], ay = t[4 * a + 1], az = t[4 * a + 2];
  const bx = t[4 * b], by = t[4 * b + 1], bz = t[4 * b + 2];
  const d = 2 * (ax * bx + ay * by + az * bz);
  t[4 * a] = d * ax - bx; t[4 * a + 1] = d * ay - by; t[4 * a + 2] = d * az - bz;
}

function pushPoint(out, particle, tx, ty, tz, dist) {
  const i = out.count++;
  if (out.sorted.length <= i) {
    const s = new Int32Array(Math.max(64, out.sorted.length * 2)); s.set(out.sorted); out.sorted = s;
    const t = new Float32Array(s.length * 4); t.set(out.tangents); out.tangents = t;
  }
  out.sorted[i] = particle;
  const t = out.tangents;
  t[4 * i] = tx; t[4 * i + 1] = ty; t[4 * i + 2] = tz; t[4 * i + 3] = dist;
}

/** Creates the reusable segment output used by `ribbonSegments`. */
export function createRibbonSegmentBuffer(capacity = 256) {
  return { count: 0, sorted: new Int32Array(capacity), tangents: new Float32Array(capacity * 4) };
}

/** AcosFast (NiagaraRendererRibbons.cpp). */
export function acosFast(x) {
  const ax = Math.abs(x);
  let res = -0.156583 * ax + Math.PI / 2;
  res *= Math.sqrt(Math.max(0, 1 - ax));
  return x >= 0 ? res : Math.PI - res;
}

/**
 * CalculateUVScaleAndOffsets. `uv` = UVSettings {distribution, leading, trailing, tilingLength, scale:[x,y],
 * offset:[x,y]} (enum numbers), `normAge(i)` via array, `tangents` from `ribbonSegments` (w = distance),
 * `sorted` particle indices. Returns [UScale, UOffset, UDistributionScaler].
 */
export function ribbonUVScaleOffset(uv, sorted, tangents, normAge, start, end, total, out = [0, 0, 0]) {
  const numSegments = end - start;
  let lead = 0, trail = 0;
  if (uv.leading === RibbonUVEdge.SmoothTransition && normAge) {
    const firstAge = normAge[sorted[start]], secondAge = normAge[sorted[start + 1]];
    const step = secondAge - firstAge;
    const off = firstAge < step ? step - firstAge : 0;
    lead = step > 0 ? off / step : 0;
  }
  if (uv.trailing === RibbonUVEdge.SmoothTransition && normAge) {
    const prevAge = normAge[sorted[end - 1]], lastAge = normAge[sorted[end]];
    const step = lastAge - prevAge;
    const off = 1 - lastAge < step ? step - (1 - lastAge) : 0;
    trail = step > 0 ? off / step : 0;
  }
  let uScale, uOffset, dist;
  switch (uv.distribution) {
    case RibbonUVDistribution.ScaledUniformly: {
      const avail = numSegments - (lead + trail);
      uScale = numSegments / avail;
      uOffset = -((lead / numSegments) * uScale);
      dist = 1 / numSegments;
      break;
    }
    case RibbonUVDistribution.ScaledUsingRibbonSegmentLength: {
      const leadDist = tangents[4 * (start + 1) + 3] * lead;
      const trailDist = (tangents[4 * end + 3] - tangents[4 * (end - 1) + 3]) * trail;
      const avail = total - (leadDist + trailDist);
      uScale = total / avail;
      uOffset = -((leadDist / total) * uScale);
      dist = 1 / total;
      break;
    }
    case RibbonUVDistribution.TiledOverRibbonLength: {
      const leadDist = tangents[4 * (start + 1) + 3] * lead;
      uScale = total / uv.tilingLength;
      uOffset = -(leadDist / uv.tilingLength);
      dist = 1 / total;
      break;
    }
    case RibbonUVDistribution.TiledFromStartOverRibbonLength:
      uScale = total / uv.tilingLength;
      uOffset = 0;
      dist = 1 / total;
      break;
    default:
      uScale = 1; uOffset = 0; dist = 1;
  }
  out[0] = uScale * uv.scale[0];
  out[1] = uOffset * uv.scale[0] + uv.offset[0];
  out[2] = dist;
  return out;
}

/** Fresh tessellation smoothing state (FNiagaraRendererRibbons::TessellationSmoothingData). */
export function createRibbonTessellationState() {
  return { angle: 0, curvature: 0, twistAngle: 0, twistCurvature: 0, totalSegmentLength: 0 };
}

/** Fresh per-frame segment statistics accumulated by `ribbonSegments`. */
export function createRibbonStats() {
  return { totalSegmentLength: 0, averageSegmentLength: 0, averageSegmentAngle: 0, averageTwistAngle: 0, averageWidth: 0 };
}

/** End of GenerateVertexBufferCPU: blends this frame's curvature metrics into the smoothing state. */
export function updateRibbonTessellationState(state, stats, hasTwist) {
  const total = stats.totalSegmentLength;
  if (total > 0) {
    const inv = 1 / Math.max(1, total);
    const avgFactor = state.totalSegmentLength / (total + state.totalSegmentLength);
    state.totalSegmentLength = total;
    const angle = stats.averageSegmentAngle * inv;
    const length = stats.averageSegmentLength * inv;
    const curvature = length / Math.max(1e-8, Math.abs(Math.sin(angle)));
    state.angle = angle + (Math.max(state.angle, angle) - angle) * avgFactor;
    state.curvature = curvature + (Math.max(state.curvature, curvature) - curvature) * avgFactor;
    if (hasTwist) {
      const tw = stats.averageTwistAngle * inv, wd = stats.averageWidth * inv;
      state.twistAngle = tw + (Math.max(state.twistAngle, tw) - tw) * avgFactor;
      state.twistCurvature = wd + (Math.max(state.twistCurvature, wd) - wd) * avgFactor;
    }
  } else {
    state.angle = 0; state.curvature = 0; state.twistAngle = 0; state.twistCurvature = 0; state.totalSegmentLength = 0;
  }
  return state;
}

/**
 * CalculateTessellationFactor. `cfg` = {mode, factor, useConstantFactor, minAngle (radians), screenSpace},
 * `viewDistanceSq` = squared distance from the view origin to the system bounds (cm²), `lodDistanceFactor`
 * the view's LOD distance factor (1 at 90° FOV [INFERENCE: UE derives it from the projection]).
 */
export function ribbonTessellationFactor(cfg, state, viewDistanceSq, lodDistanceFactor = 1) {
  let constant = false;
  let factor = RIBBON_MAX_TESSELLATION;
  let minAngle = RIBBON_TESSELLATION_ANGLE;
  let screen = RIBBON_TESSELLATION_SCREEN_PERCENTAGE;
  if (cfg.mode === RibbonTessellation.Custom) {
    factor = Math.min(factor, cfg.factor);
    constant = !!cfg.useConstantFactor;
    minAngle = cfg.minAngle;
    screen = cfg.screenSpace && !constant ? RIBBON_TESSELLATION_SCREEN_PERCENTAGE : 0;
  } else if (cfg.mode === RibbonTessellation.Disabled) {
    factor = 1;
  }
  if (constant) return factor;
  let tess = 1;
  if (factor > 1 && state.curvature > 1e-8) {
    const minTess = (minAngle === 0 || constant) ? factor : Math.max(1, Math.max(state.twistAngle, state.angle) / Math.max(1e-8, minAngle));
    const MAX_CURVATURE_FACTOR = 0.002;
    const maxErr = Math.max(RIBBON_TESSELLATION_MIN_DISPLACEMENT_ERROR, screen * Math.sqrt(viewDistanceSq) / lodDistanceFactor);
    let t = state.angle / Math.max(MAX_CURVATURE_FACTOR, acosFast(state.curvature / (state.curvature + maxErr)));
    if (state.twistAngle > 0 && state.twistCurvature > 0) {
      const tw = state.twistAngle / Math.max(MAX_CURVATURE_FACTOR, acosFast(state.twistCurvature / (state.twistCurvature + maxErr)));
      t = Math.max(tw, t);
    }
    tess = Math.min(Math.max(roundToInt(t), roundToInt(minTess)), factor);
  }
  return tess;
}

function roundToInt(x) { return Math.floor(x + 0.5); }

/** UE tessellation angle setting → radians (InitializeTessellation: (0,1) degrees snap to 1). */
export function ribbonMinAngle(deg) { return (deg > 0 && deg < 1 ? 1 : deg) * Math.PI / 180; }

/** CubicInterp (NiagaraRibbonVertexFactory.ush): Hermite between P0,P1 with tangents scaled by TS. */
export function cubicInterp(out, o, p0x, p0y, p0z, t0x, t0y, t0z, p1x, p1y, p1z, t1x, t1y, t1z, a, ts) {
  const a2 = a * a, a3 = a2 * a;
  const h00 = 2 * a3 - 3 * a2 + 1, h10 = ts * (a3 - 2 * a2 + a), h01 = -2 * a3 + 3 * a2, h11 = ts * (a3 - a2);
  out[o] = h00 * p0x + h10 * t0x + h11 * t1x + h01 * p1x;
  out[o + 1] = h00 * p0y + h10 * t0y + h11 * t1y + h01 * p1y;
  out[o + 2] = h00 * p0z + h10 * t0z + h11 * t1z + h01 * p1z;
  return out;
}

/**
 * Ribbon cross-section (GenerateShapeStatePlane/MultiPlane/Tube): returns {positions:[x,y]*, normals:[x,y]*,
 * v:[...], segments:[[a,b],...] (slice edges), flipNormalToView}. Positions are in (GeoRight, GeoUp) units of
 * ribbon width.
 */
export function ribbonShape(shape, widthSegments = 1, multiPlaneCount = 2, tubeSubdivisions = 3, accurate = false) {
  const positions = [], normals = [], v = [], segments = [];
  const rot = (x, y, deg) => { const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r); return [c * x - s * y, s * x + c * y]; };
  if (shape === RibbonShape.MultiPlane) {
    const ws = Math.max(1, widthSegments);
    for (let side = 0; side < (accurate ? 2 : 1); side++) {
      for (let p = 0; p < multiPlaneCount; p++) {
        const ang = (p / Math.max(1, multiPlaneCount)) * 180;
        for (let i = 0; i <= ws; i++) {
          positions.push(...rot(i / ws - 0.5, 0, ang));
          normals.push(...rot(0, side ? -1 : 1, ang));
          v.push(i / ws);
        }
      }
    }
    const front = multiPlaneCount * (ws + 1);
    for (let p = 0; p < multiPlaneCount; p++) {
      const base = p * (ws + 1);
      for (let i = 0; i < ws; i++) segments.push([base + i, base + i + 1]);
      if (accurate) for (let i = 0; i < ws; i++) segments.push([front + base + i + 1, front + base + i]);
    }
    return { positions, normals, v, segments, flipNormalToView: !accurate };
  }
  if (shape === RibbonShape.Tube) {
    const n = Math.max(3, tubeSubdivisions);
    for (let i = 0; i <= n; i++) {
      const ang = (i / n) * -360;
      positions.push(...rot(-0.5, 0, ang));
      normals.push(...rot(-1, 0, ang));
      v.push(i / n);
    }
    for (let i = 0; i < n; i++) segments.push([i, i + 1]);
    return { positions, normals, v, segments, flipNormalToView: false };
  }
  const ws = Math.max(1, widthSegments);
  for (let i = 0; i <= ws; i++) { positions.push(i / ws - 0.5, 0); normals.push(0, 1); v.push(i / ws); }
  for (let i = 0; i < ws; i++) segments.push([i, i + 1]);
  return { positions, normals, v, segments, flipNormalToView: false };
}

/**
 * V coordinate with the per-particle range override, verbatim from the ribbon VF (UE 4.27–5.3):
 * `(1 - V * Range.x) + (V * Range.y)`.
 */
export function ribbonVWithRange(v, rx, ry) { return (1 - v * rx) + (v * ry); }

/**
 * Ribbon basis (GetRibbonPositionIntermediates): from the interpolated direction (unit), facing vector
 * (custom facing or camera vector, normalised by the caller), facing mode and twist (radians). Writes
 * GeoRight (out[0..2]) and GeoUp (out[3..5]), plus the surface "Facing" normal (out[6..8]).
 */
export function ribbonBasis(out, dirx, diry, dirz, fx, fy, fz, facingMode, twist) {
  // Right = SafeNormalize(cross(Facing, Direction))
  let rx = fy * dirz - fz * diry, ry = fz * dirx - fx * dirz, rz = fx * diry - fy * dirx;
  const rl = Math.hypot(rx, ry, rz);
  if (rl > 1e-6) { rx /= rl; ry /= rl; rz /= rl; } else { rx = 0; ry = 0; rz = 0; }
  if (facingMode === RibbonFacing.CustomSideVector) { // swap axes: Right = -Facing, Facing = Right
    const tx = rx, ty = ry, tz = rz;
    rx = -fx; ry = -fy; rz = -fz; fx = tx; fy = ty; fz = tz;
  }
  if (twist) {
    const s = Math.sin(twist), c = Math.cos(twist);
    const ox = rx, oy = ry, oz = rz;
    rx = c * ox + s * fx; ry = c * oy + s * fy; rz = c * oz + s * fz;
    fx = -s * ox + c * fx; fy = -s * oy + c * fy; fz = -s * oz + c * fz;
  }
  // GeoUp = cross(TangentY = Direction, TangentX = Right)
  out[0] = rx; out[1] = ry; out[2] = rz;
  out[3] = diry * rz - dirz * ry; out[4] = dirz * rx - dirx * rz; out[5] = dirx * ry - diry * rx;
  out[6] = fx; out[7] = fy; out[8] = fz;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Lights

/** UE RadialAttenuation (unitless lights, LightExponent): pow(1 - saturate(d²/r²), exponent). */
export function radialAttenuation(distance, radius, exponent) {
  const n = (distance * distance) / (radius * radius);
  return Math.pow(1 - Math.min(1, Math.max(0, n)), exponent);
}

/**
 * UE inverse-squared falloff with the radius window (GetLocalLightAttenuation, bInverseSquared):
 * 1/(d²+1) * saturate(1 - (d²/r²)²)², d in cm. three.js PointLight(decay 2, distance r) evaluates the same
 * window with 1/d² (metres), hence the 1e-4 intensity factor in NiagaraRenderLight.
 */
export function inverseSquaredAttenuation(distance, radius) {
  const d2 = distance * distance;
  const w = Math.min(1, Math.max(0, 1 - (d2 / (radius * radius)) ** 2));
  return (1 / (d2 + 1)) * w * w;
}

/** Light entry exactly as FNiagaraRendererLights::GenerateDynamicData (color*brightness + ColorAdd). */
export function niagaraLightEntry(out, r, g, b, a, radius, exponent, props) {
  const brightness = props.alphaScalesBrightness ? a : 1;
  out.r = r * brightness + props.colorAdd[0];
  out.g = g * brightness + props.colorAdd[1];
  out.b = b * brightness + props.colorAdd[2];
  out.radius = radius * props.radiusScale;
  out.exponent = props.inverseSquared ? 0 : exponent;
  return out;
}

/** FLinearColor::MakeFromColorTemperature (Planckian locus in CIE 1960 UCS → linear sRGB). */
export function colorTemperature(kelvin, out = [0, 0, 0]) {
  const t = Math.min(15000, Math.max(1000, kelvin));
  const u = (0.860117757 + 1.54118254e-4 * t + 1.28641212e-7 * t * t) / (1 + 8.42420235e-4 * t + 7.08145163e-7 * t * t);
  const v = (0.317398726 + 4.22806245e-5 * t + 4.20481691e-8 * t * t) / (1 - 2.89741816e-5 * t + 1.61456053e-7 * t * t);
  const x = 3 * u / (2 * u - 8 * v + 4), y = 2 * v / (2 * u - 8 * v + 4), z = 1 - x - y;
  const Y = 1, X = Y / y * x, Z = Y / y * z;
  out[0] = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
  out[1] = -0.9692660 * X + 1.8760108 * Y + 0.0415560 * Z;
  out[2] = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;
  return out;
}

/** Light importance used by the budgeted pool: peak channel × radius² (brightest and largest first). */
export function lightImportance(r, g, b, radius) { return Math.max(r, g, b) * radius * radius; }

// ---------------------------------------------------------------------------------------------
// Decals

/**
 * Decal projection (DeferredDecal.usf): world point → decal space through the decal transform
 * FTransform(Rotation, Position, Size*0.5) (NiagaraRendererDecals.cpp); the point is inside when every
 * |component| ≤ 1; DecalUVs = OSPosition.zy * (0.5, -0.5) + 0.5. `q` decal rotation (x,y,z,w), `half` the
 * half size (Size*0.5). Returns [inside(0/1), u, v, osX].
 */
export function decalProject(out, wx, wy, wz, px, py, pz, q, hx, hy, hz) {
  // inverse rotate (conjugate quaternion) the offset
  const x = wx - px, y = wy - py, z = wz - pz;
  const qx = -q[0], qy = -q[1], qz = -q[2], qw = q[3];
  // v' = v + 2w(q×v) + 2 q×(q×v)
  const cx = qy * z - qz * y, cy = qz * x - qx * z, cz = qx * y - qy * x;
  const rx = x + 2 * (qw * cx + (qy * cz - qz * cy));
  const ry = y + 2 * (qw * cy + (qz * cx - qx * cz));
  const rz = z + 2 * (qw * cz + (qx * cy - qy * cx));
  const ox = rx / hx, oy = ry / hy, oz = rz / hz;
  out[0] = Math.abs(ox) <= 1 && Math.abs(oy) <= 1 && Math.abs(oz) <= 1 ? 1 : 0;
  out[1] = oz * 0.5 + 0.5;
  out[2] = oy * -0.5 + 0.5;
  out[3] = ox;
  return out;
}

/** UNiagaraDecalRendererProperties defaults [INFERENCE: UE5.0 constructor values]. */
export const DECAL_DEFAULTS = Object.freeze({
  orientation: Object.freeze(rotatorToQuat(-90, 0, 0, [0, 0, 0, 0])),
  size: Object.freeze([50, 50, 50]),
  fade: 1,
  visible: true,
  sortOrder: 0,
});

// ---------------------------------------------------------------------------------------------
// UE ↔ three.js

/** UE world (cm, Z up) → three.js (m, Y up): (X, Z, Y) / 100 (the repo convention; flips handedness). */
export const UE_TO_THREE = 0.01;

/** Converts a UE quaternion to the three.js frame: the reflection P (swap y/z) maps q → (-x, -z, -y, w). */
export function ueQuatToThree(out, x, y, z, w) { out[0] = -x; out[1] = -z; out[2] = -y; out[3] = w; return out; }
