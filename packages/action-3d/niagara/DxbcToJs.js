// DXBC (SM5 compute shader) -> JavaScript kernel generator.
//
// Temp registers are split per component into live ranges ("webs", from reaching definitions
// over the structured control flow); every web is one JS local holding either an f32-exact
// number ("float domain") or an int32 ("int domain"). A static analysis picks each web's domain
// so that bit patterns survive (int domain whenever raw bits flow to an integer/bit consumer);
// the rare reads in the other domain reinterpret through a scratch Float32Array/Int32Array.
// Float ops round with Math.fround (mad is fused). Statically indexed constant-buffer reads are
// hoisted out of the thread loop.
//
// ---------------------------------------------------------------------------------------------
// API
//
//   import { compileKernel } from "./DxbcToJs.js";
//   const k = compileKernel(dxbcBytesOrDecodedProgram);
//   k.threadGroup            [tx, ty, tz] from dcl_thread_group;  k.program: decoded Program
//   k.usesGroupShared        true when the shader declares groupshared (tgsm) memory
//   k.mode                   'threads'   no groupshared memory and no group barrier
//                            'phases'    groupshared/barriers, every barrier at top level: each group
//                                        runs phase by phase, all threads of the group per phase;
//                                        registers live across a barrier are saved per thread
//                            'generator' a barrier inside control flow: one generator per thread,
//                                        yielding at barriers, round-robin per group
//   k.dispatch(env, gx, gy = 1, gz = 1)           run the whole grid (group order x, y, z)
//   k.runGroups(env, [gx, gy, gz], first, count)  run linear groups [first, first+count)
//   k.runThreads(env, [gx, gy, gz], first, count) mode 'threads' only: run linear threads
//                            [first, first+count) of the grid; thread i has
//                            vThreadID = (i % W, (i / W) % H, i / (W*H)), W = gx*tx, H = gy*ty
//   k.source(env)            generated JS source for the env's binding layout (debugging)
//   Kernels are specialised (and cached) per binding layout: resource kind / format / channel
//   count per slot. Changing data arrays or cb contents between calls costs nothing. Threads of
//   a group (and groups) run sequentially in index order, so atomics are deterministic.
//   Cooked UE shaders: parseUEShaderCode(bytes) (Dxbc.js) gives the DXBC and the uniform buffer
//   names per CB slot ("" = $Globals) to fill env.cb.
//
// env = {
//   cb:  [cb0, cb1, ...]     constant buffers by slot: Uint32Array / Int32Array / Float32Array /
//                            ArrayBuffer (raw 16-byte rows). Shorter than declared -> zero-padded copy.
//   srv: [res, ...]          t# slots
//   uav: [res, ...]          u# slots
//   sampler: [smp, ...]      s# slots
// }
// res kinds (selected by res.kind, default 'buffer'):
//   typed buffer   { kind:'buffer', format, components = 1, data: TypedArray, count? }
//        format: 'float' (Float32Array) | 'half' (Uint16Array) | 'sint' (Int32Array) | 'uint' (Uint32Array)
//                'unorm8' (Uint8Array) | 'unorm16' (Uint16Array) | 'snorm8' (Int8Array) | 'snorm16' (Int16Array)
//                'sint8' | 'sint16' | 'uint8' | 'uint16'
//        element i, channel c lives at data[i*components + c]; missing channels read (0,0,0,1);
//        out-of-range reads return 0, out-of-range writes are dropped. count defaults to
//        data.length / components.
//   raw buffer     { kind:'raw', data: Uint32Array | Int32Array | Float32Array | ArrayBuffer }  (bytes = 4*dwords)
//   structured     { kind:'structured', stride, data: (as raw), counter?: number }
//                  counter is the hidden UAV counter used by imm_atomic_alloc / consume
//                  (Append/Consume buffers); the kernel updates res.counter in place.
//   texture        { kind:'texture', dim: '1d'|'1darray'|'2d'|'2darray'|'3d'|'cube'|'cubearray',
//                    width, height = 1, depth = 1 (3d), layers = 1 (arrays; cube = 6 faces per
//                    cube, face order +x,-x,+y,-y,+z,-z), format, components = 4,
//                    mips: [TypedArray, ...] }  level l has max(1, dim >> l) texels per axis,
//                  texel (x, y, z|layer), channel c at ((z*h + y)*w + x)*components + c.
//                  RWTexture UAVs use the same object (writes go to res.uavMip ?? 0).
// smp = { filter: 'linear'|'point' (min/mag, default linear), mipFilter: 'linear'|'point'
//         (default linear), address: 'wrap'|'clamp'|'mirror'|'mirror_once'|'border' or
//         [u, v, w] (default wrap), borderColor: [r,g,b,a], minLod = 0, maxLod = 1000,
//         mipLodBias = 0, compare: 'never'|'less'|'equal'|'less_equal'|'greater'|'not_equal'|
//         'greater_equal'|'always' (comparison samplers, default 'less_equal') }
// Groupshared memory and indexable temps are allocated by the kernel.
//
// Semantics notes: D3D robust-buffer rules (OOB read 0 / write dropped) for typed, raw and
// structured buffers; udiv by 0 -> 0xffffffff; ftoi/ftou saturate, NaN -> 0; min/max return the
// non-NaN operand; f32tof16 rounds to nearest even; denormals are not flushed.

import { decodeDxbc, OP, OPERAND } from "./Dxbc.js";

const COMP = "xyzw";

// ---------------------------------------------------------------------------------------------
// Runtime helpers shared by generated kernels

const _cf = new Float32Array(1);
const _ci = new Int32Array(_cf.buffer);

function f2i(x) {
  _cf[0] = x;
  return _ci[0];
}
function i2f(x) {
  _ci[0] = x;
  return _cf[0];
}
// D3D11 float math flushes denormals to (sign-preserved) zero on input and output.
function ftz(x) {
  return x < 1.1754943508222875e-38 && x > -1.1754943508222875e-38 ? x * 0 : x;
}
function fmin(a, b) {
  return a < b || b !== b ? a : b;
}
function fmax(a, b) {
  return a > b || b !== b ? a : b;
}
function sat(x) {
  return x > 0 ? (x < 1 ? x : 1) : 0;
}
function rne(x) {
  const r = Math.round(x);
  return r - x === 0.5 && r % 2 !== 0 ? r - 1 : r;
}
function ftoi(x) {
  return x >= 2147483647 ? 2147483647 : x <= -2147483648 ? -2147483648 : x | 0;
}
function ftou(x) {
  return x >= 4294967295 ? -1 : x <= 0 ? 0 : x >>> 0 | 0;
}
export function f32ToF16(x) {
  _cf[0] = x;
  const f = _ci[0];
  const sign = (f >>> 16) & 0x8000;
  const exp = (f >>> 23) & 0xff;
  let man = f & 0x7fffff;
  if (exp === 255) return sign | 0x7c00 | (man ? 0x200 | (man >>> 13) : 0);
  const e = exp - 112;
  if (e >= 31) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    man |= 0x800000;
    const shift = 14 - e;
    let h = man >>> shift;
    const rem = man & ((1 << shift) - 1);
    const half = 1 << (shift - 1);
    if (rem > half || (rem === half && h & 1)) h++;
    return sign | h;
  }
  let h = (e << 10) | (man >>> 13);
  const rem = man & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && h & 1)) h++;
  return sign | h;
}
// The f32tof16 instruction truncates (round toward zero; finite overflow -> 0x7bff, NaN -> 0x7fff),
// unlike format conversion on typed stores (f32ToF16, round to nearest even). Measured on NVIDIA and WARP.
export function f32ToF16Rtz(x) {
  _cf[0] = x;
  const f = _ci[0];
  const sign = (f >>> 16) & 0x8000;
  const exp = (f >>> 23) & 0xff;
  const man = f & 0x7fffff;
  if (exp === 255) return sign | (man ? 0x7fff : 0x7c00);
  const e = exp - 112;
  if (e >= 31) return sign | 0x7bff;
  if (e <= 0) return e < -10 ? sign : sign | ((man | 0x800000) >>> (14 - e));
  return sign | (e << 10) | (man >>> 13);
}
export function f16ToF32(h) {
  const s = h & 0x8000 ? -1 : 1;
  const e = (h >>> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return s * m * 5.960464477539063e-8;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}
function umulhi(a, b) {
  a >>>= 0;
  b >>>= 0;
  const al = a & 0xffff, ah = a >>> 16, bl = b & 0xffff, bh = b >>> 16;
  const lo = al * bl;
  const mid1 = ah * bl;
  const mid2 = al * bh;
  const carry = ((lo >>> 16) + (mid1 & 0xffff) + (mid2 & 0xffff)) >>> 16;
  return (ah * bh + (mid1 >>> 16) + (mid2 >>> 16) + carry) | 0;
}
function imulhi(a, b) {
  let hi = umulhi(a, b);
  if (a < 0) hi = (hi - b) | 0;
  if (b < 0) hi = (hi - a) | 0;
  return hi;
}
function ubfe(w, o, x) {
  w &= 31;
  o &= 31;
  if (w === 0) return 0;
  if (w + o < 32) return (x << (32 - w - o)) >>> (32 - w) | 0;
  return (x >>> o) | 0;
}
function ibfe(w, o, x) {
  w &= 31;
  o &= 31;
  if (w === 0) return 0;
  if (w + o < 32) return (x << (32 - w - o)) >> (32 - w);
  return x >> o;
}
function bfi(w, o, ins, base) {
  w &= 31;
  o &= 31;
  const mask = (((w === 32 ? 0 : 1 << w) - 1) << o) | 0;
  return ((ins << o) & mask) | (base & ~mask);
}
function bfrev(x) {
  x = ((x >>> 1) & 0x55555555) | ((x & 0x55555555) << 1);
  x = ((x >>> 2) & 0x33333333) | ((x & 0x33333333) << 2);
  x = ((x >>> 4) & 0x0f0f0f0f) | ((x & 0x0f0f0f0f) << 4);
  x = ((x >>> 8) & 0x00ff00ff) | ((x & 0x00ff00ff) << 8);
  return (x >>> 16) | (x << 16);
}
function countbits(x) {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24) | 0;
}
function firstbitHi(x) {
  return x === 0 ? -1 : Math.clz32(x);
}
function firstbitLo(x) {
  return x === 0 ? -1 : 31 - Math.clz32(x & -x);
}
function firstbitShi(x) {
  const y = x < 0 ? ~x : x;
  return y === 0 ? -1 : Math.clz32(y);
}

// ---- textures ----

const DIM_INFO = {
  "1d": { coords: 1, array: false, cube: false },
  "1darray": { coords: 1, array: true, cube: false },
  "2d": { coords: 2, array: false, cube: false },
  "2darray": { coords: 2, array: true, cube: false },
  "3d": { coords: 3, array: false, cube: false },
  cube: { coords: 3, array: false, cube: true },
  cubearray: { coords: 3, array: true, cube: true },
};

const FORMAT_READ = {
  float: (v) => v,
  half: f16ToF32,
  unorm8: (v) => Math.fround(v / 255),
  unorm16: (v) => Math.fround(v / 65535),
  snorm8: (v) => Math.max(Math.fround(v / 127), -1),
  snorm16: (v) => Math.max(Math.fround(v / 32767), -1),
};
const INT_FORMATS = new Set(["sint", "uint", "sint8", "sint16", "uint8", "uint16"]);

function prepareTexture(res) {
  if (res._prep) return res._prep;
  const dim = res.dim ?? "2d";
  const info = DIM_INFO[dim];
  if (!info) throw new Error(`unsupported texture dim ${dim}`);
  const C = res.components ?? 4;
  const format = res.format ?? "float";
  const isInt = INT_FORMATS.has(format);
  const conv = isInt ? (v) => v | 0 : FORMAT_READ[format];
  if (!conv) throw new Error(`unsupported texture format ${format}`);
  const w0 = res.width, h0 = info.coords >= 2 ? res.height ?? 1 : 1;
  const d0 = dim === "3d" ? res.depth ?? 1 : 1;
  const layers = info.array || info.cube ? (res.layers ?? (info.cube ? 6 : 1)) : 1;
  const levels = res.mips.map((data, l) => ({
    data,
    w: Math.max(1, w0 >> l),
    h: Math.max(1, h0 >> l),
    d: Math.max(1, d0 >> l),
  }));
  const prep = { dim, info, C, isInt, conv, layers, levels, w0, h0, d0 };
  Object.defineProperty(res, "_prep", { value: prep, configurable: true, writable: true });
  return prep;
}

function texel(p, L, x, y, z, c) {
  if (c >= p.C) return c === 3 ? 1 : 0;
  return p.conv(L.data[((z * L.h + y) * L.w + x) * p.C + c]);
}

function addr(mode, i, n) {
  switch (mode) {
    case "clamp":
      return i < 0 ? 0 : i >= n ? n - 1 : i;
    case "mirror": {
      const period = 2 * n;
      let m = i % period;
      if (m < 0) m += period;
      return m < n ? m : period - 1 - m;
    }
    case "mirror_once": {
      const a = i < 0 ? -i - 1 : i;
      return a >= n ? n - 1 : a;
    }
    case "border":
      return i < 0 || i >= n ? -1 : i;
    default: {
      const m = i % n;
      return m < 0 ? m + n : m;
    }
  }
}

function samplerInfo(s) {
  if (!s) s = {};
  if (s._prep) return s._prep;
  const a = Array.isArray(s.address) ? s.address : [s.address, s.address, s.address];
  const prep = {
    linear: (s.filter ?? "linear") === "linear",
    mipLinear: (s.mipFilter ?? "linear") === "linear",
    au: s.addressU ?? a[0] ?? "wrap",
    av: s.addressV ?? a[1] ?? "wrap",
    aw: s.addressW ?? a[2] ?? "wrap",
    border: s.borderColor ?? [0, 0, 0, 0],
    minLod: s.minLod ?? 0,
    maxLod: s.maxLod ?? 1000,
    bias: s.mipLodBias ?? 0,
    compare: s.compare ?? "less_equal",
  };
  if (typeof s === "object") Object.defineProperty(s, "_prep", { value: prep, configurable: true, writable: true });
  return prep;
}

function cubeFace(x, y, z, out) {
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  let face, sc, tc, ma;
  if (ax >= ay && ax >= az) {
    ma = ax;
    face = x >= 0 ? 0 : 1;
    sc = x >= 0 ? -z : z;
    tc = -y;
  } else if (ay >= az) {
    ma = ay;
    face = y >= 0 ? 2 : 3;
    sc = x;
    tc = y >= 0 ? z : -z;
  } else {
    ma = az;
    face = z >= 0 ? 4 : 5;
    sc = z >= 0 ? x : -x;
    tc = -y;
  }
  out[0] = (sc / ma + 1) * 0.5;
  out[1] = (tc / ma + 1) * 0.5;
  return face;
}

const _cube = new Float64Array(2);

// Texture filtering follows the measured NVIDIA (D3D11) fixed-point model: axis fractions rounded
// to 8 bits; 2D weights w11 = q8(ax*ay), w10 = ax - w11, w01 = ay - w11, w00 = 1 - ax - ay + w11;
// 3D: xz-plane weights q8(fx*fz) per corner, split along y as hi = q8(ay*w), lo = w - hi.
const q8 = (x) => Math.floor(x * 256 + 0.5) / 256;
const _w8 = new Float64Array(8);

// Filtered fetch of one mip level into out[0..3]; layer = array slice / cube face index.
function sampleLevelOne(p, s, l, u, v, w, layer, offs, out, compareRef) {
  const L = p.levels[l];
  const nd = p.dim === "3d" ? 3 : p.info.coords === 1 ? 1 : 2;
  const fx = u * L.w - 0.5, fy = v * L.h - 0.5, fz = w * L.d - 0.5;
  const ox = offs ? offs[0] : 0, oy = offs ? offs[1] : 0, oz = offs ? offs[2] : 0;
  let x0, y0, z0, ax = 0, ay = 0, az = 0;
  if (s.linear) {
    x0 = Math.floor(fx);
    ax = q8(fx - x0);
    y0 = Math.floor(fy);
    ay = q8(fy - y0);
    z0 = Math.floor(fz);
    az = q8(fz - z0);
  } else {
    x0 = Math.floor(u * L.w);
    y0 = Math.floor(v * L.h);
    z0 = Math.floor(w * L.d);
  }
  x0 += ox;
  y0 += oy;
  z0 += oz;
  if (nd < 2) {
    y0 = 0;
    ay = 0;
  }
  if (nd < 3) {
    z0 = 0;
    az = 0;
  }
  const zBase = nd === 3 ? 0 : layer;
  const am = p.info.cube ? "clamp" : null;
  for (let c = 0; c < 4; c++) out[c] = 0;
  const nx = s.linear && nd >= 1 ? 2 : 1, ny = s.linear && nd >= 2 ? 2 : 1, nz = s.linear && nd === 3 ? 2 : 1;
  // corner weights, index k*4 + j*2 + i
  if (!s.linear) _w8[0] = 1;
  else if (nd === 1) {
    _w8[0] = 1 - ax;
    _w8[1] = ax;
  } else if (nd === 2) {
    const w11 = q8(ax * ay);
    _w8[0] = 1 - ax - ay + w11;
    _w8[1] = ax - w11;
    _w8[2] = ay - w11;
    _w8[3] = w11;
  } else {
    for (let k = 0; k < 2; k++) for (let i = 0; i < 2; i++) {
      const wp = q8((i ? ax : 1 - ax) * (k ? az : 1 - az));
      const hi = q8(ay * wp);
      _w8[k * 4 + 2 + i] = hi;
      _w8[k * 4 + i] = wp - hi;
    }
  }
  for (let k = 0; k < nz; k++) {
    const zi = nd === 3 ? addr(am ?? s.aw, z0 + k, L.d) : zBase;
    for (let j = 0; j < ny; j++) {
      const yi = nd >= 2 ? addr(am ?? s.av, y0 + j, L.h) : 0;
      for (let i = 0; i < nx; i++) {
        const wgt = _w8[k * 4 + j * 2 + i];
        if (wgt === 0) continue;
        const xi = addr(am ?? s.au, x0 + i, L.w);
        if (xi < 0 || yi < 0 || zi < 0) {
          for (let c = 0; c < 4; c++) out[c] += wgt * (compareRef === undefined ? s.border[c] : cmp(s.compare, compareRef, s.border[0]));
          continue;
        }
        if (compareRef !== undefined) {
          const t = cmp(s.compare, compareRef, texel(p, L, xi, yi, zi, 0));
          for (let c = 0; c < 4; c++) out[c] += wgt * t;
        } else {
          for (let c = 0; c < 4; c++) out[c] += wgt * texel(p, L, xi, yi, zi, c);
        }
      }
    }
  }
}

function cmp(mode, ref, v) {
  switch (mode) {
    case "never": return 0;
    case "less": return ref < v ? 1 : 0;
    case "equal": return ref === v ? 1 : 0;
    case "greater": return ref > v ? 1 : 0;
    case "not_equal": return ref !== v ? 1 : 0;
    case "greater_equal": return ref >= v ? 1 : 0;
    case "always": return 1;
    default: return ref <= v ? 1 : 0;
  }
}

const _tmp4 = new Float64Array(4);

function resolveCoords(p, u, v, w, a) {
  // returns [u, v, w, layer]
  let layer = 0;
  const info = p.info;
  if (info.cube) {
    const face = cubeFace(u, v, w, _cube);
    const slice = info.array ? Math.max(0, Math.min((p.layers / 6 | 0) - 1, rne(a))) : 0;
    layer = slice * 6 + face;
    return [_cube[0], _cube[1], 0, layer];
  }
  if (info.array) {
    const ac = info.coords === 1 ? v : w;
    layer = Math.max(0, Math.min(p.layers - 1, rne(ac)));
  }
  return [u, info.coords >= 2 ? v : 0, p.dim === "3d" ? w : 0, layer];
}

function texSample(res, smp, u, v, w, a, lod, offs, out, compareRef) {
  if (!res) return out.fill(0), undefined;
  const p = prepareTexture(res);
  const s = samplerInfo(smp);
  const [cu, cv, cw, layer] = resolveCoords(p, u, v, w, a);
  const n = p.levels.length;
  let l = lod + s.bias;
  if (!(l >= s.minLod)) l = s.minLod;
  if (l > s.maxLod) l = s.maxLod;
  if (l > n - 1) l = n - 1;
  if (l < 0) l = 0;
  // mip blend weight: lod fraction truncated to 8 bits (measured)
  const l0 = Math.floor(l), f = Math.floor((l - l0) * 256) / 256;
  if (s.mipLinear && f !== 0) {
    sampleLevelOne(p, s, l0, cu, cv, cw, layer, offs, out, compareRef);
    sampleLevelOne(p, s, l0 + 1, cu, cv, cw, layer, offs, _tmp4, compareRef);
    for (let c = 0; c < 4; c++) out[c] = out[c] * (1 - f) + _tmp4[c] * f;
  } else {
    sampleLevelOne(p, s, s.mipLinear ? l0 : Math.floor(l + 0.5), cu, cv, cw, layer, offs, out, compareRef);
  }
  for (let c = 0; c < 4; c++) out[c] = Math.fround(out[c]);
}

function texGather(res, smp, u, v, w, a, channel, offs, out, compareRef) {
  if (!res) return out.fill(0), undefined;
  const p = prepareTexture(res);
  const s = samplerInfo(smp);
  const [cu, cv, , layer] = resolveCoords(p, u, v, w, a);
  const L = p.levels[0];
  const x0 = Math.floor(cu * L.w - 0.5) + (offs ? offs[0] : 0);
  const y0 = Math.floor(cv * L.h - 0.5) + (offs ? offs[1] : 0);
  const am = p.info.cube ? "clamp" : null;
  // D3D order: (x0,y1), (x1,y1), (x1,y0), (x0,y0)
  const pts = [0, 1, 1, 1, 1, 0, 0, 0];
  for (let k = 0; k < 4; k++) {
    const xi = addr(am ?? s.au, x0 + pts[k * 2], L.w);
    const yi = addr(am ?? s.av, y0 + pts[k * 2 + 1], L.h);
    let t;
    if (xi < 0 || yi < 0) t = s.border[channel];
    else t = texel(p, L, xi, yi, layer, channel);
    out[k] = compareRef === undefined ? t : cmp(s.compare, compareRef, t);
  }
}

function texLoad(res, x, y, z, mip, offs, out) {
  if (!res) return out.fill(0), undefined;
  const p = prepareTexture(res);
  const L = p.levels[mip >>> 0];
  if (!L) {
    out[0] = out[1] = out[2] = out[3] = 0;
    return;
  }
  x += offs ? offs[0] : 0;
  y += offs ? offs[1] : 0;
  const nd = p.dim === "3d" ? 3 : p.info.coords;
  const zl = nd === 3 ? z : p.info.array || p.info.cube ? (p.info.coords === 1 ? y : z) : 0;
  if (p.info.coords === 1) y = 0;
  const zmax = nd === 3 ? L.d : p.layers;
  if (x >>> 0 >= L.w || y >>> 0 >= L.h || zl >>> 0 >= zmax) {
    out[0] = out[1] = out[2] = out[3] = 0;
    return;
  }
  for (let c = 0; c < 4; c++) out[c] = texel(p, L, x, y, zl, c);
}

function texStore(res, x, y, z, v) {
  const p = prepareTexture(res);
  const L = p.levels[res.uavMip ?? 0];
  const nd = p.dim === "3d" ? 3 : p.info.coords;
  const zl = nd === 3 ? z : p.info.array ? (p.info.coords === 1 ? y : z) : 0;
  if (p.info.coords === 1) y = 0;
  const zmax = nd === 3 ? L.d : p.layers;
  if (x >>> 0 >= L.w || y >>> 0 >= L.h || zl >>> 0 >= zmax) return;
  const base = ((zl * L.h + y) * L.w + x) * p.C;
  const fmt = res.format ?? "float";
  for (let c = 0; c < p.C; c++) L.data[base + c] = encodeChannel(fmt, v[c]);
}

function encodeChannel(fmt, v) {
  switch (fmt) {
    case "half": return f32ToF16(v);
    case "unorm8": return rne(sat(v) * 255);
    case "unorm16": return rne(sat(v) * 65535);
    case "snorm8": return rne(Math.max(-1, Math.min(1, v || 0)) * 127);
    case "snorm16": return rne(Math.max(-1, Math.min(1, v || 0)) * 32767);
    default: return v;
  }
}

function texInfo(res, mip, out) {
  if (!res) return out.fill(0), undefined;
  const p = prepareTexture(res);
  const L = p.levels[mip >>> 0];
  const n = p.levels.length;
  if (!L) {
    out[0] = out[1] = out[2] = 0;
    out[3] = n;
    return;
  }
  out[0] = L.w;
  out[1] = p.info.coords >= 2 ? L.h : p.info.array ? p.layers : 0;
  out[2] = p.dim === "3d" ? L.d : p.info.array && p.info.coords >= 2 ? (p.info.cube ? p.layers / 6 : p.layers) : 0;
  out[3] = n;
}

function texAtomic(res, x, y, z, fn) {
  const p = prepareTexture(res);
  const L = p.levels[res.uavMip ?? 0];
  const nd = p.dim === "3d" ? 3 : p.info.coords;
  const zl = nd === 3 ? z : p.info.array ? (p.info.coords === 1 ? y : z) : 0;
  if (p.info.coords === 1) y = 0;
  if (x >>> 0 >= L.w || y >>> 0 >= L.h) return 0;
  const i = ((zl * L.h + y) * L.w + x) * p.C;
  const old = L.data[i] | 0;
  L.data[i] = fn(old);
  return old;
}

const HELPERS = {
  f2i, i2f, ftz, fmin, fmax, sat, rne, ftoi, ftou, f2h: f32ToF16Rtz, h2f: f16ToF32, umulhi, imulhi, ubfe, ibfe, bfi,
  bfrev, countbits, firstbitHi, firstbitLo, firstbitShi, texSample, texGather, texLoad, texStore, texInfo,
  texAtomic, encodeChannel,
};

// ---------------------------------------------------------------------------------------------
// Binding

const TYPED_FORMATS = {
  float: { dom: "f", read: (e) => e },
  half: { dom: "f", read: (e) => `h2f(${e})` },
  unorm8: { dom: "f", read: (e) => `Math.fround(${e} / 255)` },
  unorm16: { dom: "f", read: (e) => `Math.fround(${e} / 65535)` },
  snorm8: { dom: "f", read: (e) => `Math.max(Math.fround(${e} / 127), -1)` },
  snorm16: { dom: "f", read: (e) => `Math.max(Math.fround(${e} / 32767), -1)` },
  sint: { dom: "i", read: (e) => `(${e} | 0)` },
  uint: { dom: "i", read: (e) => `(${e} | 0)` },
  sint8: { dom: "i", read: (e) => `(${e} | 0)` },
  sint16: { dom: "i", read: (e) => `(${e} | 0)` },
  uint8: { dom: "i", read: (e) => `(${e} | 0)` },
  uint16: { dom: "i", read: (e) => `(${e} | 0)` },
};

function inferFormat(data) {
  if (data instanceof Float32Array) return "float";
  if (data instanceof Int32Array) return "sint";
  if (data instanceof Uint32Array) return "uint";
  if (data instanceof Uint16Array) return "half";
  if (data instanceof Uint8Array) return "unorm8";
  if (data instanceof Int8Array) return "snorm8";
  if (data instanceof Int16Array) return "snorm16";
  return "float";
}

const viewCache = new WeakMap();
function wordViews(data) {
  let v = viewCache.get(data);
  if (v) return v;
  const buf = data instanceof ArrayBuffer ? data : data.buffer;
  const off = data instanceof ArrayBuffer ? 0 : data.byteOffset;
  const len = (data instanceof ArrayBuffer ? data.byteLength : data.byteLength) >>> 2;
  v = { i: new Int32Array(buf, off, len), f: new Float32Array(buf, off, len), n: len };
  viewCache.set(data, v);
  return v;
}

function resKind(res) {
  if (!res) return null;
  return res.kind ?? "buffer";
}

function layoutKey(prog, env) {
  let k = "";
  for (const slot of prog.srvs.keys()) k += "t" + slot + slotKey(env.srv?.[slot]);
  for (const slot of prog.uavs.keys()) k += "u" + slot + slotKey(env.uav?.[slot]);
  return k;
}
function slotKey(res) {
  const kind = resKind(res);
  if (!kind) return "-";
  if (kind === "buffer") return `b${res.format ?? inferFormat(res.data)}${res.components ?? 1}`;
  if (kind === "texture") return `x${res.dim ?? "2d"}`;
  return kind[0];
}

function bindEnv(prog, env, scratch) {
  const B = scratch;
  B.cbI.length = 0;
  B.cbF.length = 0;
  for (const [slot, info] of prog.cbs) {
    let src = env.cb?.[slot];
    const need = Math.max(1, info.size) * 4;
    let v = src ? wordViews(src) : null;
    if (!v || v.n < need) {
      const padded = new Uint32Array(need);
      if (v) padded.set(new Uint32Array(v.i.buffer, v.i.byteOffset, v.n));
      v = wordViews(padded);
    }
    B.cbI[slot] = v.i;
    B.cbF[slot] = v.f;
  }
  bindSlots(prog.srvs, env.srv, B.srv, "t");
  bindSlots(prog.uavs, env.uav, B.uav, "u");
  for (const slot of prog.samplers.keys()) B.smp[slot] = env.sampler?.[slot] ?? null;
  return B;
}

function bindSlots(decls, list, out, prefix) {
  for (const slot of decls.keys()) {
    const res = list?.[slot];
    const kind = resKind(res);
    if (!kind) {
      out[slot] = { res: null, d: new Float32Array(0), n: 0, i: new Int32Array(0), f: new Float32Array(0) };
      continue;
    }
    if (kind === "buffer") {
      const C = res.components ?? 1;
      out[slot] = { res, d: res.data, di: res.data instanceof Float32Array ? wordViews(res.data).i : null, n: res.count ?? Math.floor(res.data.length / C) };
    } else if (kind === "raw" || kind === "structured") {
      const v = wordViews(res.data);
      out[slot] = { res, i: v.i, f: v.f, n: v.n };
    } else if (kind === "texture") {
      out[slot] = { res };
    } else throw new Error(`${prefix}${slot}: unknown resource kind ${kind}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Instruction classification

const F_BIN = new Set([OP.ADD, OP.MUL, OP.DIV, OP.MIN, OP.MAX, OP.EQ, OP.NE, OP.LT, OP.GE]);
const F_UN = new Set([
  OP.FRC, OP.EXP, OP.LOG, OP.RSQ, OP.SQRT, OP.RCP, OP.ROUND_NE, OP.ROUND_NI, OP.ROUND_PI, OP.ROUND_Z,
  OP.DERIV_RTX, OP.DERIV_RTY, OP.DERIV_RTX_COARSE, OP.DERIV_RTX_FINE, OP.DERIV_RTY_COARSE, OP.DERIV_RTY_FINE,
]);
const I_BIN = new Set([
  OP.IADD, OP.AND, OP.OR, OP.XOR, OP.ISHL, OP.ISHR, OP.USHR, OP.IMAX, OP.IMIN, OP.UMAX, OP.UMIN,
  OP.IEQ, OP.INE, OP.ILT, OP.IGE, OP.ULT, OP.UGE,
]);
const I_UN = new Set([OP.NOT, OP.INEG, OP.BFREV, OP.COUNTBITS, OP.FIRSTBIT_HI, OP.FIRSTBIT_LO, OP.FIRSTBIT_SHI]);
const ATOMIC_NOIMM = new Set([
  OP.ATOMIC_AND, OP.ATOMIC_OR, OP.ATOMIC_XOR, OP.ATOMIC_CMP_STORE, OP.ATOMIC_IADD, OP.ATOMIC_IMAX,
  OP.ATOMIC_IMIN, OP.ATOMIC_UMAX, OP.ATOMIC_UMIN,
]);
const ATOMIC_IMM = new Set([
  OP.IMM_ATOMIC_IADD, OP.IMM_ATOMIC_AND, OP.IMM_ATOMIC_OR, OP.IMM_ATOMIC_XOR, OP.IMM_ATOMIC_EXCH,
  OP.IMM_ATOMIC_CMP_EXCH, OP.IMM_ATOMIC_IMAX, OP.IMM_ATOMIC_IMIN, OP.IMM_ATOMIC_UMAX, OP.IMM_ATOMIC_UMIN,
]);
const SAMPLE_OPS = new Set([
  OP.SAMPLE, OP.SAMPLE_L, OP.SAMPLE_B, OP.SAMPLE_D, OP.SAMPLE_C, OP.SAMPLE_C_LZ, OP.GATHER4, OP.GATHER4_C,
  OP.GATHER4_PO, OP.GATHER4_PO_C,
]);

function retDomain(rt) {
  const t = rt ? rt[0] : 5;
  return t === 1 || t === 2 || t === 5 ? "f" : "i";
}

function laneComp(o, lane) {
  if (o.numComponents === 1 || o.numComponents === 0) return 0;
  if (o.selMode === "mask") return lane;
  return o.swizzle[lane];
}

function maskLanes(o) {
  if (o.type === OPERAND.NULL) return [];
  if (o.numComponents !== 4) return [0];
  const out = [];
  for (let c = 0; c < 4; c++) if (o.mask & (1 << c)) out.push(c);
  return out;
}

// Describes, per instruction, which operands are written/read and with which type:
// 'f' float, 'i' int, 'x' typeless (value moves), 'b' raw-bits memory write into a register.
function describe(ins, prog) {
  const op = ins.op, o = ins.operands;
  const d = (k, t) => ({ k, t });
  // mov / movc / swapc move bits, except that a saturate or a source modifier makes them float ops
  if (op === OP.MOV) {
    const float = ins.saturate || o[1].modifier !== 0;
    return { dst: [d(0, float ? "f" : "x")], src: [d(1, float ? "f" : "x")] };
  }
  if (op === OP.MOVC) {
    const t = ins.saturate || o[2].modifier || o[3].modifier ? "f" : "x";
    return { dst: [d(0, t)], src: [d(1, "i"), d(2, t), d(3, t)] };
  }
  if (op === OP.SWAPC) {
    const t = o[3].modifier || o[4].modifier ? "f" : "x";
    return { dst: [d(0, t), d(1, t)], src: [d(2, "i"), d(3, t), d(4, t)] };
  }
  if (F_BIN.has(op)) {
    const cmp = op === OP.EQ || op === OP.NE || op === OP.LT || op === OP.GE;
    return { dst: [d(0, cmp ? "i" : "f")], src: [d(1, "f"), d(2, "f")] };
  }
  if (F_UN.has(op)) return { dst: [d(0, "f")], src: [d(1, "f")] };
  if (op === OP.MAD) return { dst: [d(0, "f")], src: [d(1, "f"), d(2, "f"), d(3, "f")] };
  if (op === OP.DP2 || op === OP.DP3 || op === OP.DP4) return { dst: [d(0, "f")], src: [d(1, "f"), d(2, "f")] };
  if (op === OP.SINCOS) return { dst: [d(0, "f"), d(1, "f")], src: [d(2, "f")] };
  if (op === OP.FTOI || op === OP.FTOU || op === OP.F32TOF16) return { dst: [d(0, "i")], src: [d(1, "f")] };
  if (op === OP.ITOF || op === OP.UTOF || op === OP.F16TOF32) return { dst: [d(0, "f")], src: [d(1, "i")] };
  if (I_BIN.has(op)) return { dst: [d(0, "i")], src: [d(1, "i"), d(2, "i")] };
  if (I_UN.has(op)) return { dst: [d(0, "i")], src: [d(1, "i")] };
  if (op === OP.IMAD || op === OP.UMAD) return { dst: [d(0, "i")], src: [d(1, "i"), d(2, "i"), d(3, "i")] };
  if (op === OP.IMUL || op === OP.UMUL || op === OP.UDIV || op === OP.UADDC || op === OP.USUBB) {
    return { dst: [d(0, "i"), d(1, "i")], src: [d(2, "i"), d(3, "i")] };
  }
  if (op === OP.UBFE || op === OP.IBFE) return { dst: [d(0, "i")], src: [d(1, "i"), d(2, "i"), d(3, "i")] };
  if (op === OP.BFI) return { dst: [d(0, "i")], src: [d(1, "i"), d(2, "i"), d(3, "i"), d(4, "i")] };
  if (op === OP.IF || op === OP.BREAKC || op === OP.CONTINUEC || op === OP.RETC || op === OP.SWITCH) return { dst: [], src: [d(0, "i")] };
  if (op === OP.LD || op === OP.LD_UAV_TYPED) {
    const decl = (o[2].type === OPERAND.UAV ? prog.uavs : prog.srvs).get(o[2].indices[0].imm);
    return { dst: [d(0, retDomain(ins.resReturn ?? decl?.returnType))], src: [d(1, "i")] };
  }
  if (op === OP.LD_RAW) return { dst: [d(0, "b")], src: [d(1, "i")] };
  if (op === OP.LD_STRUCTURED) return { dst: [d(0, "b")], src: [d(1, "i"), d(2, "i")] };
  if (op === OP.STORE_RAW) return { dst: [], src: [d(1, "i"), d(2, "b")] };
  if (op === OP.STORE_STRUCTURED) return { dst: [], src: [d(1, "i"), d(2, "i"), d(3, "b")] };
  if (op === OP.STORE_UAV_TYPED) {
    const decl = prog.uavs.get(o[0].indices[0].imm);
    return { dst: [], src: [d(1, "i"), d(2, retDomain(decl?.returnType))] };
  }
  if (op === OP.BUFINFO) return { dst: [d(0, "i")], src: [] };
  if (op === OP.RESINFO) return { dst: [d(0, ins.resinfoType === 2 ? "i" : "f")], src: [d(1, "i")] };
  if (SAMPLE_OPS.has(op)) {
    const decl = prog.srvs.get(o[2].indices[0].imm);
    const dom = op === OP.SAMPLE_C || op === OP.SAMPLE_C_LZ || op === OP.GATHER4_C || op === OP.GATHER4_PO_C ? "f" : retDomain(ins.resReturn ?? decl?.returnType);
    const src = [d(1, "f")];
    for (let k = 4; k < o.length; k++) src.push(d(k, op === OP.GATHER4_PO || op === OP.GATHER4_PO_C ? (k === 2 ? "i" : "f") : "f"));
    if (op === OP.GATHER4_PO || op === OP.GATHER4_PO_C) {
      // gather4_po dst, addr, offset, res, smp[, ref]
      return { dst: [d(0, dom)], src: [d(1, "f"), d(2, "i"), ...(o.length > 5 ? [d(5, "f")] : [])] };
    }
    return { dst: [d(0, dom)], src };
  }
  if (ATOMIC_NOIMM.has(op)) return { dst: [], src: o.slice(1).map((_, k) => d(k + 1, "i")) };
  if (ATOMIC_IMM.has(op)) return { dst: [d(0, "i")], src: o.slice(2).map((_, k) => d(k + 2, "i")) };
  if (op === OP.IMM_ATOMIC_ALLOC || op === OP.IMM_ATOMIC_CONSUME) return { dst: [d(0, "i")], src: [] };
  return { dst: [], src: [] };
}

// ---------------------------------------------------------------------------------------------
// Domain analysis

const RAW_FLOAT_WRITERS = new Set([OP.LD, OP.LD_UAV_TYPED, OP.LD_RAW, OP.LD_STRUCTURED]);

function isDenormBits(u) {
  return ((u >>> 23) & 0xff) === 0 && (u & 0x7fffff) !== 0;
}

function isNaNBits(u) {
  return ((u >>> 23) & 0xff) === 255 && (u & 0x7fffff) !== 0;
}

// Live ranges ("webs"): every temp component is split into the connected groups of definitions
// and uses (reaching definitions over the structured control flow graph). Each web becomes one
// JS local with its own float/int domain, so register reuse across types costs no conversions.
function buildWebs(prog, code) {
  const n = code.length;
  const NC = Math.max(prog.tempCount, 1) * 4;
  // --- control flow successors
  const succ = new Array(n);
  const info = new Array(n);
  const stack = [];
  for (let i = 0; i < n; i++) {
    const op = code[i].op;
    if (op === OP.IF) stack.push((info[i] = { kind: "if", i, else: -1, end: -1 }));
    else if (op === OP.ELSE) {
      const f = stack[stack.length - 1];
      f.else = i;
      info[i] = f;
    } else if (op === OP.ENDIF) stack.pop().end = i;
    else if (op === OP.LOOP) stack.push((info[i] = { kind: "loop", i, end: -1 }));
    else if (op === OP.ENDLOOP) {
      const f = stack.pop();
      f.end = i;
      info[i] = f;
    } else if (op === OP.SWITCH) stack.push((info[i] = { kind: "switch", i, end: -1, cases: [], hasDefault: false }));
    else if (op === OP.CASE || op === OP.DEFAULT) {
      const f = stack[stack.length - 1];
      f.cases.push(i);
      if (op === OP.DEFAULT) f.hasDefault = true;
    } else if (op === OP.ENDSWITCH) stack.pop().end = i;
    else if (op === OP.BREAK || op === OP.BREAKC) {
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s].kind !== "if") {
          info[i] = stack[s];
          break;
        }
      }
    } else if (op === OP.CONTINUE || op === OP.CONTINUEC) {
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s].kind === "loop") {
          info[i] = stack[s];
          break;
        }
      }
    }
  }
  for (let i = 0; i < n; i++) {
    const op = code[i].op, f = info[i];
    const next = i + 1 < n ? [i + 1] : [];
    let s;
    switch (op) {
      case OP.IF: s = [i + 1, f.else >= 0 ? f.else + 1 : f.end]; break;
      case OP.ELSE: s = [f.end]; break;
      case OP.ENDLOOP: s = [f.i]; break;
      case OP.BREAK: s = [f.end + 1]; break;
      case OP.BREAKC: s = [...next, f.end + 1]; break;
      case OP.CONTINUE: s = [f.i]; break;
      case OP.CONTINUEC: s = [...next, f.i]; break;
      case OP.SWITCH: s = f.hasDefault ? [...f.cases] : [...f.cases, f.end]; break;
      case OP.RET: s = []; break;
      default: s = next;
    }
    succ[i] = s.filter((x) => x < n);
  }
  // --- definitions: ids 0..NC-1 are the (undefined) entry values of each component
  const defComp = [], defAt = [];
  for (let k = 0; k < NC; k++) {
    defComp.push(k);
    defAt.push(-1);
  }
  const defsOfComp = Array.from({ length: NC }, (_, k) => [k]);
  const writes = new Array(n); // [[k, defId]]
  const reads = new Array(n); // Set<k>
  for (let i = 0; i < n; i++) {
    const ins = code[i];
    const d = describe(ins, prog);
    const r = new Set();
    const readOp = (o) => {
      for (const ix of o.indices) if (ix.rel) readOp(ix.rel);
      if (o.type !== OPERAND.TEMP) return;
      for (const c of readLanes(ins, o)) r.add(o.indices[0].imm * 4 + c);
    };
    for (const s of d.src) readOp(ins.operands[s.k]);
    const w = [];
    for (const t of d.dst) {
      const o = ins.operands[t.k];
      for (const ix of o.indices) if (ix.rel) readOp(ix.rel);
      if (o.type !== OPERAND.TEMP) continue;
      for (const c of maskLanes(o)) {
        const k = o.indices[0].imm * 4 + c;
        const id = defComp.length;
        defComp.push(k);
        defAt.push(i);
        defsOfComp[k].push(id);
        w.push([k, id]);
      }
    }
    reads[i] = r;
    writes[i] = w;
  }
  const D = defComp.length;
  const WD = (D + 31) >>> 5;
  const IN = new Uint32Array(n * WD);
  const OUT = new Uint32Array(n * WD);
  const preds = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) for (const s of succ[i]) preds[s].push(i);
  const work = [];
  const queued = new Uint8Array(n);
  for (let i = n - 1; i >= 0; i--) {
    work.push(i);
    queued[i] = 1;
  }
  const tmp = new Uint32Array(WD);
  while (work.length) {
    const i = work.pop();
    queued[i] = 0;
    const base = i * WD;
    tmp.fill(0);
    for (const p of preds[i]) for (let w = 0; w < WD; w++) tmp[w] |= OUT[p * WD + w];
    if (i === 0) for (let k = 0; k < NC; k++) tmp[k >>> 5] |= 1 << (k & 31);
    IN.set(tmp, base);
    for (const [k] of writes[i]) for (const d of defsOfComp[k]) tmp[d >>> 5] &= ~(1 << (d & 31));
    for (const [, id] of writes[i]) tmp[id >>> 5] |= 1 << (id & 31);
    let changed = false;
    for (let w = 0; w < WD; w++) {
      if (OUT[base + w] !== tmp[w]) {
        OUT[base + w] = tmp[w];
        changed = true;
      }
    }
    if (changed) {
      for (const s of succ[i]) {
        if (!queued[s]) {
          queued[s] = 1;
          work.push(s);
        }
      }
    }
  }
  // --- union every use with all of its reaching definitions
  const parent = new Int32Array(D).map((_, j) => j);
  const find = (x) => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  const useDef = new Array(n); // Map<k, a reaching def>
  for (let i = 0; i < n; i++) {
    const m = new Map();
    for (const k of reads[i]) {
      let first = -1;
      for (const d of defsOfComp[k]) {
        if (IN[i * WD + (d >>> 5)] & (1 << (d & 31))) {
          if (first < 0) first = d;
          else {
            const a = find(first), b = find(d);
            if (a !== b) parent[b] = a;
          }
        }
      }
      m.set(k, first < 0 ? k : first);
    }
    useDef[i] = m;
  }
  // --- number the webs
  const webOf = new Int32Array(D).fill(-1);
  const webs = []; // { comp, firstDef, lastUse, index, name }
  const perComp = new Uint32Array(NC);
  for (let d = 0; d < D; d++) {
    const r = find(d);
    if (webOf[r] < 0) {
      webOf[r] = webs.length;
      webs.push({ comp: defComp[r], firstDef: Infinity, lastUse: -1, index: perComp[defComp[r]]++ });
    }
    webOf[d] = webOf[r];
    if (defAt[d] >= 0) webs[webOf[d]].firstDef = Math.min(webs[webOf[d]].firstDef, defAt[d]);
  }
  for (let i = 0; i < n; i++) {
    for (const d of useDef[i].values()) {
      const wb = webs[webOf[d]];
      wb.lastUse = Math.max(wb.lastUse, i);
    }
  }
  for (const wb of webs) {
    const base = `r${wb.comp >> 2}_${COMP[wb.comp & 3]}`;
    wb.name = perComp[wb.comp] > 1 ? `${base}_${wb.index}` : base;
  }
  const index = new Map(code.map((ins, i) => [ins, i]));
  return {
    webs,
    // web id of component k as read / written by instruction ins
    read(ins, k) {
      const i = index.get(ins);
      return webOf[i === undefined ? k : useDef[i].get(k) ?? k];
    },
    write(ins, k) {
      const i = index.get(ins);
      if (i !== undefined) for (const [kk, id] of writes[i]) if (kk === k) return webOf[id];
      return webOf[k];
    },
  };
}

function analyzeDomains(prog, code, W) {
  const N = W.webs.length;
  const wI = new Uint8Array(N), wF = new Uint8Array(N), wBits = new Uint8Array(N);
  const rF = new Uint32Array(N), rI = new Uint32Array(N), memOut = new Uint8Array(N);
  // denormal tracking: raw = may hold a denormal (value not produced by flushing float math)
  const raw = new Uint8Array(N), keepReads = new Uint32Array(N);
  const moves = []; // [from, to]
  let cur = null;
  const tempIdx = (o, c) => W.write(cur, o.indices[0].imm * 4 + c);
  const readIdx = (o, c) => W.read(cur, o.indices[0].imm * 4 + c);
  for (const ins of code) {
    cur = ins;
    const info = describe(ins, prog);
    // reads
    for (const s of info.src) {
      const o = ins.operands[s.k];
      collectReads(o, s.t, info, ins);
    }
    // writes
    for (const w of info.dst) {
      const o = ins.operands[w.k];
      if (o.type !== OPERAND.TEMP) continue;
      for (const c of maskLanes(o)) {
        const k = tempIdx(o, c);
        if (w.t === "f") {
          wF[k] = 1;
          if (RAW_FLOAT_WRITERS.has(ins.op) || SAMPLE_OPS.has(ins.op)) raw[k] = 1;
        } else if (w.t === "i") {
          wI[k] = 1;
          raw[k] = 1;
        } else if (w.t === "b") {
          wBits[k] = 1;
          raw[k] = 1;
        }
        else {
          // typeless: look at the sources that feed this lane
          const srcs = ins.op === OP.MOVC ? [2, 3] : ins.op === OP.SWAPC ? [3, 4] : [1];
          for (const sk of srcs) {
            const so = ins.operands[sk];
            if (so.type === OPERAND.TEMP) moves.push([readIdx(so, laneComp(so, c)), k]);
            else if (so.type === OPERAND.IMM32) {
              const u = so.imm[so.numComponents === 1 ? 0 : c];
              if (isNaNBits(u)) wBits[k] = 1;
              if (isDenormBits(u)) raw[k] = 1;
            } else if (so.type === OPERAND.IMMEDIATE_CONSTANT_BUFFER && !so.indices[0].rel && prog.icb) {
              if (isNaNBits(prog.icb[so.indices[0].imm * 4 + laneComp(so, c)])) wBits[k] = 1;
            } else if (so.type >= OPERAND.THREAD_ID && so.type <= OPERAND.THREAD_ID_IN_GROUP_FLATTENED) {
              wI[k] = 1;
              raw[k] = 1;
            } else {
              wBits[k] = 1;
              raw[k] = 1;
            }
          }
        }
      }
    }
  }
  function collectReads(o, t, info, ins) {
    for (const idx of o.indices) if (idx.rel) collectReads(idx.rel, "i", info, ins);
    if (o.type !== OPERAND.TEMP) return;
    const lanes = readLanes(ins, o);
    for (const c of lanes) {
      const k = readIdx(o, c);
      if (t === "f") {
        rF[k]++;
        if (ins.op === OP.STORE_UAV_TYPED) keepReads[k]++;
      } else if (t === "i") {
        rI[k]++;
        keepReads[k]++;
      } else if (t === "b") {
        memOut[k] = 1;
        keepReads[k]++;
      }
    }
  }
  const dom = new Array(N).fill("f");
  const bitsIn = new Uint8Array(N), bitsOut = new Uint8Array(N);
  const into = Array.from({ length: N }, () => []), from = Array.from({ length: N }, () => []);
  for (const [a, b] of moves) {
    into[b].push(a);
    from[a].push(b);
  }
  // monotone (f -> i, 0 -> 1 only), so the iteration terminates
  for (let changed = true; changed; ) {
    changed = false;
    for (let k = 0; k < N; k++) {
      const bi = wBits[k] || into[k].some((a) => dom[a] === "i" || bitsIn[a]) ? 1 : 0;
      const bo = rI[k] > 0 || memOut[k] || from[k].some((b) => dom[b] === "i" || bitsOut[b]) ? 1 : 0;
      if (bi > bitsIn[k] || bo > bitsOut[k]) {
        bitsIn[k] |= bi;
        bitsOut[k] |= bo;
        changed = true;
      }
      let d;
      if (wI[k] || (bitsIn[k] && bitsOut[k])) d = "i";
      else if (wF[k]) d = "f";
      else d = rF[k] >= rI[k] ? "f" : "i";
      if (dom[k] === "i") d = "i";
      if (d !== dom[k]) {
        dom[k] = d;
        changed = true;
      }
    }
  }
  // a web is clean (never denormal) when all its values come from flushing float math or from
  // clean webs; unclean webs read only by float math are flushed once at their writes
  for (const [a] of moves) keepReads[a]++;
  for (let changed = true; changed; ) {
    changed = false;
    for (const [a, b] of moves) {
      if (raw[a] && !raw[b]) {
        raw[b] = 1;
        changed = true;
      }
    }
  }
  const flushOnWrite = new Uint8Array(N);
  for (let k = 0; k < N; k++) if (raw[k] && dom[k] === "f" && keepReads[k] === 0) flushOnWrite[k] = 1;
  return { dom, raw, flushOnWrite };
}

// Components of a source operand actually read, given the instruction's destination mask.
function readLanes(ins, o) {
  const op = ins.op;
  const dst = ins.operands[0];
  const comps = new Set();
  let lanes;
  if (op === OP.DP2) lanes = [0, 1];
  else if (op === OP.DP3) lanes = [0, 1, 2];
  else if (op === OP.DP4) lanes = [0, 1, 2, 3];
  else if (
    o.selMode === "select1" || o.numComponents !== 4 || isAddressLike(ins, o) ||
    op === OP.IF || op === OP.BREAKC || op === OP.CONTINUEC || op === OP.RETC || op === OP.SWITCH
  ) lanes = addressLanes(ins, o);
  else {
    // component-wise: lanes = union of destination masks
    lanes = [];
    const nd = ins.op === OP.SINCOS || ins.op === OP.UDIV || ins.op === OP.IMUL || ins.op === OP.UMUL ||
      ins.op === OP.UADDC || ins.op === OP.USUBB || ins.op === OP.SWAPC ? 2 : 1;
    if (op === OP.STORE_RAW || op === OP.STORE_STRUCTURED || op === OP.STORE_UAV_TYPED) lanes = maskLanes(dst);
    else for (let k = 0; k < nd; k++) lanes.push(...maskLanes(ins.operands[k]));
  }
  for (const l of lanes) comps.add(laneComp(o, l));
  return [...comps];
}

function isAddressLike(ins, o) {
  const op = ins.op;
  if (SAMPLE_OPS.has(op) || op === OP.LD || op === OP.LD_UAV_TYPED || op === OP.LD_RAW || op === OP.LD_STRUCTURED || op === OP.RESINFO) return o !== ins.operands[0];
  if (op === OP.STORE_RAW || op === OP.STORE_STRUCTURED || op === OP.STORE_UAV_TYPED) return o !== ins.operands[ins.operands.length - 1];
  if (ATOMIC_NOIMM.has(op) || ATOMIC_IMM.has(op)) return true;
  return false;
}

function addressLanes(ins, o) {
  if (o.selMode === "select1" || o.numComponents !== 4) return [0];
  return [0, 1, 2, 3];
}

// ---------------------------------------------------------------------------------------------
// Code generation

function f32Literal(u) {
  const v = (() => {
    _ci[0] = u;
    return _cf[0];
  })();
  if (v !== v) return "NaN";
  if (v === Infinity) return "Infinity";
  if (v === -Infinity) return "-Infinity";
  if (Object.is(v, -0)) return "-0";
  return String(v);
}

class Gen {
  constructor(prog, code, env) {
    this.prog = prog;
    this.env = env;
    this.webs = buildWebs(prog, code);
    const A = analyzeDomains(prog, code, this.webs);
    this.dom = A.dom;
    this.raw = A.raw;
    this.flushOnWrite = A.flushOnWrite;
    this.arith = true;
    this.cur = null; // instruction being generated
    this.hoist = new Map(); // name -> expr
    this.tmp = 0;
    this.usedInputs = new Set();
    this.mode = "threads";
    this.retStmt = "continue T;";
  }

  web(o, c, write) {
    const k = o.indices[0].imm * 4 + c;
    return write ? this.webs.write(this.cur, k) : this.webs.read(this.cur, k);
  }
  reg(o, c, write = false) {
    return this.webs.webs[this.web(o, c, write)].name;
  }
  regDom(o, c, write = false) {
    return this.dom[this.web(o, c, write)];
  }

  conv(expr, from, to) {
    if (from === to || to === "x") return expr;
    return from === "f" ? `f2i(${expr})` : `i2f(${expr})`;
  }

  // Source operand component as expression of type t ('f' | 'i').
  // Float math flushes denormal inputs (D3D11); `this.arith` is false for bit-preserving moves/stores.
  src(o, lane, t) {
    const c = laneComp(o, lane);
    const fz = t === "f" && this.arith;
    let e, from, flush = false;
    switch (o.type) {
      case OPERAND.TEMP: {
        e = this.reg(o, c);
        from = this.regDom(o, c);
        const w = this.web(o, c, false);
        flush = fz && (from === "i" || (this.raw[w] && !this.flushOnWrite[w]));
        break;
      }
      case OPERAND.IMM32: {
        let u = o.imm[o.numComponents === 1 ? 0 : lane] >>> 0;
        if (fz && isDenormBits(u)) u = (u & 0x80000000) >>> 0;
        e = t === "f" ? f32Literal(u) : String(u | 0);
        from = t;
        break;
      }
      case OPERAND.CONSTANT_BUFFER: {
        const slot = o.indices[0].imm;
        const ix = o.indices[1];
        const view = t === "f" ? "F" : "I";
        if (!ix.rel) {
          const k = ix.imm * 4 + c;
          const name = `c${slot}_${k}${view}${fz ? "z" : ""}`;
          if (!this.hoist.has(name)) this.hoist.set(name, fz ? `ftz(cbF${slot}[${k}])` : `cb${view}${slot}[${k}]`);
          e = name;
        } else {
          e = `cb${view}${slot}[(${this.src(ix.rel, 0, "i")} + ${ix.imm}) * 4 + ${c}]`;
          if (t === "i") e = `(${e} | 0)`;
          flush = fz;
        }
        from = t;
        break;
      }
      case OPERAND.IMMEDIATE_CONSTANT_BUFFER: {
        const ix = o.indices[0];
        if (!ix.rel && this.prog.icb) {
          let u = this.prog.icb[ix.imm * 4 + c] >>> 0;
          if (fz && isDenormBits(u)) u = (u & 0x80000000) >>> 0;
          e = t === "f" ? f32Literal(u) : String(u | 0);
        } else {
          e = `icb${t === "f" ? "F" : "I"}[(${this.src(ix.rel, 0, "i")} + ${ix.imm}) * 4 + ${c}]`;
          if (t === "i") e = `(${e} | 0)`;
          flush = fz;
        }
        from = t;
        break;
      }
      case OPERAND.INDEXABLE_TEMP: {
        const r = o.indices[0].imm;
        const ix = o.indices[1];
        const view = t === "f" ? "F" : "I";
        const idx = ix.rel ? `(${this.src(ix.rel, 0, "i")} + ${ix.imm})` : String(ix.imm);
        e = `x${r}${view}[xo${r} + ${idx} * 4 + ${c}]`;
        if (t === "i") e = `(${e} | 0)`;
        flush = fz;
        from = t;
        break;
      }
      case OPERAND.THREAD_ID:
        e = `tid_${COMP[c]}`;
        from = "i";
        this.usedInputs.add(e);
        break;
      case OPERAND.THREAD_GROUP_ID:
        e = `gid_${COMP[c]}`;
        from = "i";
        this.usedInputs.add(e);
        break;
      case OPERAND.THREAD_ID_IN_GROUP:
        e = `gtid_${COMP[c]}`;
        from = "i";
        this.usedInputs.add(e);
        break;
      case OPERAND.THREAD_ID_IN_GROUP_FLATTENED:
        e = "gti";
        from = "i";
        this.usedInputs.add(e);
        break;
      default:
        throw new Error(`unsupported source operand type ${o.type}`);
    }
    if (t === "x") t = from;
    e = this.conv(e, from, t);
    if (flush) e = `ftz(${e})`;
    if (o.modifier) {
      if (t === "f") {
        if (o.modifier === 1) e = `(-${e})`;
        else if (o.modifier === 2) e = `Math.abs(${e})`;
        else e = `(-Math.abs(${e}))`;
      } else if (o.modifier === 1) e = `(-${e} | 0)`;
      else if (o.modifier === 2) e = `Math.abs(${e})`;
      else e = `(-Math.abs(${e}) | 0)`;
    }
    return e;
  }

  // Natural domain of a typeless source lane.
  srcDom(o, lane) {
    if (o.type === OPERAND.TEMP) return this.regDom(o, laneComp(o, lane));
    if (o.type >= OPERAND.THREAD_ID && o.type <= OPERAND.THREAD_ID_IN_GROUP_FLATTENED) return "i";
    return null;
  }

  // Assign `value` (of type t) to destination lane c.
  assign(o, c, value, t, out) {
    if (o.type === OPERAND.NULL) return;
    if (o.type === OPERAND.TEMP) {
      const w = this.web(o, c, true);
      let v = this.conv(value, t, this.regDom(o, c, true));
      if (this.flushOnWrite[w]) v = `ftz(${v})`;
      out.push(`${this.reg(o, c, true)} = ${v};`);
      return;
    }
    if (o.type === OPERAND.INDEXABLE_TEMP) {
      const r = o.indices[0].imm;
      const ix = o.indices[1];
      const idx = ix.rel ? `(${this.src(ix.rel, 0, "i")} + ${ix.imm})` : String(ix.imm);
      out.push(`x${r}${t === "f" ? "F" : "I"}[xo${r} + ${idx} * 4 + ${c}] = ${value};`);
      return;
    }
    throw new Error(`unsupported destination operand type ${o.type}`);
  }

  // Emit per-lane assignments, staging through temporaries when a destination register is
  // also read by the same instruction.
  emitLanes(ins, dsts, list, out) {
    // list: [{ o, c, expr, t }]
    const written = new Set(dsts.filter((o) => o.type === OPERAND.TEMP).map((o) => o.indices[0].imm));
    const reads = (o) => o.type === OPERAND.TEMP && written.has(o.indices[0].imm) || o.indices.some((ix) => ix.rel && reads(ix.rel));
    const needStage = list.length > 1 && ins.operands.some((o) => !dsts.includes(o) && reads(o)) ||
      dsts.some((d) => d.type === OPERAND.INDEXABLE_TEMP && d.indices[1].rel && reads(d.indices[1].rel));
    if (!needStage) {
      for (const it of list) this.assign(it.o, it.c, this.wrapSat(ins, it.expr, it.t), it.t, out);
      return;
    }
    const names = list.map((it) => {
      const n = `s${this.tmp++}`;
      out.push(`const ${n} = ${this.wrapSat(ins, it.expr, it.t)};`);
      return n;
    });
    list.forEach((it, k) => this.assign(it.o, it.c, names[k], it.t, out));
  }

  wrapSat(ins, e, t) {
    return ins.saturate && t === "f" ? `sat(${e})` : e;
  }

  genInstruction(ins, out) {
    this.cur = ins;
    const op = ins.op, o = ins.operands;
    // inputs of float math are flushed; bit-preserving moves and stores are not
    this.arith = !(
      ((op === OP.MOV || op === OP.MOVC || op === OP.SWAPC) && describe(ins, this.prog).dst[0].t === "x") ||
      op === OP.STORE_UAV_TYPED || op === OP.STORE_RAW || op === OP.STORE_STRUCTURED
    );
    const one = (fn, t, srcT) => {
      const list = maskLanes(o[0]).map((c) => ({ o: o[0], c, t, expr: fn(...o.slice(1).map((s) => this.src(s, c, srcT))) }));
      this.emitLanes(ins, [o[0]], list, out);
    };
    switch (op) {
      // ---- float ----
      // results that can underflow into denormals are flushed (ftz); mad is fused
      case OP.ADD: return one((a, b) => `ftz(Math.fround(${a} + ${b}))`, "f", "f");
      case OP.MUL: return one((a, b) => `ftz(Math.fround(${a} * ${b}))`, "f", "f");
      case OP.DIV: return one((a, b) => `ftz(Math.fround(${a} / ${b}))`, "f", "f");
      case OP.MAD: return one((a, b, c) => `ftz(Math.fround(${a} * ${b} + ${c}))`, "f", "f");
      case OP.MIN: return one((a, b) => `fmin(${a}, ${b})`, "f", "f");
      case OP.MAX: return one((a, b) => `fmax(${a}, ${b})`, "f", "f");
      case OP.EQ: return one((a, b) => `(${a} === ${b} ? -1 : 0)`, "i", "f");
      case OP.NE: return one((a, b) => `(${a} !== ${b} ? -1 : 0)`, "i", "f");
      case OP.LT: return one((a, b) => `(${a} < ${b} ? -1 : 0)`, "i", "f");
      case OP.GE: return one((a, b) => `(${a} >= ${b} ? -1 : 0)`, "i", "f");
      case OP.FRC: return one((a) => `frc(${a})`, "f", "f");
      case OP.EXP: return one((a) => `ftz(Math.fround(2 ** ${a}))`, "f", "f");
      case OP.LOG: return one((a) => `Math.fround(Math.log2(${a}))`, "f", "f");
      case OP.RSQ: return one((a) => `Math.fround(1 / Math.sqrt(${a}))`, "f", "f");
      case OP.SQRT: return one((a) => `Math.fround(Math.sqrt(${a}))`, "f", "f");
      case OP.RCP: return one((a) => `ftz(Math.fround(1 / ${a}))`, "f", "f");
      case OP.ROUND_NE: return one((a) => `rne(${a})`, "f", "f");
      case OP.ROUND_NI: return one((a) => `Math.floor(${a})`, "f", "f");
      case OP.ROUND_PI: return one((a) => `Math.ceil(${a})`, "f", "f");
      case OP.ROUND_Z: return one((a) => `Math.trunc(${a})`, "f", "f");
      case OP.DERIV_RTX: case OP.DERIV_RTY: case OP.DERIV_RTX_COARSE: case OP.DERIV_RTX_FINE:
      case OP.DERIV_RTY_COARSE: case OP.DERIV_RTY_FINE:
        return one(() => "0", "f", "f");
      case OP.DP2: case OP.DP3: case OP.DP4: {
        const n = op === OP.DP2 ? 2 : op === OP.DP3 ? 3 : 4;
        // fused multiply-add chain in component order (matches NVIDIA hardware bit-exactly)
        let acc = `Math.fround(${this.src(o[1], 0, "f")} * ${this.src(o[2], 0, "f")})`;
        for (let k = 1; k < n; k++) acc = `Math.fround(${this.src(o[1], k, "f")} * ${this.src(o[2], k, "f")} + ${acc})`;
        const list = maskLanes(o[0]).map((c) => ({ o: o[0], c, t: "f", expr: `ftz(${acc})` }));
        return this.emitScalar(ins, list, out);
      }
      case OP.SINCOS: {
        const list = [];
        for (const c of maskLanes(o[0])) list.push({ o: o[0], c, t: "f", expr: `Math.fround(Math.sin(${this.src(o[2], c, "f")}))` });
        for (const c of maskLanes(o[1])) list.push({ o: o[1], c, t: "f", expr: `Math.fround(Math.cos(${this.src(o[2], c, "f")}))` });
        return this.emitLanes(ins, [o[0], o[1]], list, out);
      }
      case OP.FTOI: return one((a) => `ftoi(${a})`, "i", "f");
      case OP.FTOU: return one((a) => `ftou(${a})`, "i", "f");
      case OP.F32TOF16: return one((a) => `f2h(${a})`, "i", "f");
      case OP.ITOF: return one((a) => `Math.fround(${a})`, "f", "i");
      case OP.UTOF: return one((a) => `Math.fround(${a} >>> 0)`, "f", "i");
      case OP.F16TOF32: return one((a) => `h2f(${a} & 0xffff)`, "f", "i");
      // ---- integer ----
      case OP.IADD: return one((a, b) => `(${a} + ${b} | 0)`, "i", "i");
      case OP.AND: return one((a, b) => `(${a} & ${b})`, "i", "i");
      case OP.OR: return one((a, b) => `(${a} | ${b})`, "i", "i");
      case OP.XOR: return one((a, b) => `(${a} ^ ${b})`, "i", "i");
      case OP.NOT: return one((a) => `(~${a})`, "i", "i");
      case OP.INEG: return one((a) => `(-${a} | 0)`, "i", "i");
      case OP.ISHL: return one((a, b) => `(${a} << ${b})`, "i", "i");
      case OP.ISHR: return one((a, b) => `(${a} >> ${b})`, "i", "i");
      case OP.USHR: return one((a, b) => `(${a} >>> ${b} | 0)`, "i", "i");
      case OP.IMAX: return one((a, b) => `Math.max(${a}, ${b})`, "i", "i");
      case OP.IMIN: return one((a, b) => `Math.min(${a}, ${b})`, "i", "i");
      case OP.UMAX: return one((a, b) => `umax(${a}, ${b})`, "i", "i");
      case OP.UMIN: return one((a, b) => `umin(${a}, ${b})`, "i", "i");
      case OP.IEQ: return one((a, b) => `(${a} === ${b} ? -1 : 0)`, "i", "i");
      case OP.INE: return one((a, b) => `(${a} !== ${b} ? -1 : 0)`, "i", "i");
      case OP.ILT: return one((a, b) => `(${a} < ${b} ? -1 : 0)`, "i", "i");
      case OP.IGE: return one((a, b) => `(${a} >= ${b} ? -1 : 0)`, "i", "i");
      case OP.ULT: return one((a, b) => `(${a} >>> 0 < ${b} >>> 0 ? -1 : 0)`, "i", "i");
      case OP.UGE: return one((a, b) => `(${a} >>> 0 >= ${b} >>> 0 ? -1 : 0)`, "i", "i");
      case OP.IMAD: case OP.UMAD: return one((a, b, c) => `(Math.imul(${a}, ${b}) + ${c} | 0)`, "i", "i");
      case OP.BFREV: return one((a) => `bfrev(${a})`, "i", "i");
      case OP.COUNTBITS: return one((a) => `countbits(${a})`, "i", "i");
      case OP.FIRSTBIT_HI: return one((a) => `firstbitHi(${a})`, "i", "i");
      case OP.FIRSTBIT_LO: return one((a) => `firstbitLo(${a})`, "i", "i");
      case OP.FIRSTBIT_SHI: return one((a) => `firstbitShi(${a})`, "i", "i");
      case OP.UBFE: return one((w, f, x) => `ubfe(${w}, ${f}, ${x})`, "i", "i");
      case OP.IBFE: return one((w, f, x) => `ibfe(${w}, ${f}, ${x})`, "i", "i");
      case OP.BFI: return one((w, f, a, b) => `bfi(${w}, ${f}, ${a}, ${b})`, "i", "i");
      case OP.IMUL: case OP.UMUL: case OP.UDIV: case OP.UADDC: case OP.USUBB: {
        const list = [];
        const f0 = {
          [OP.IMUL]: (a, b) => `imulhi(${a}, ${b})`,
          [OP.UMUL]: (a, b) => `umulhi(${a}, ${b})`,
          [OP.UDIV]: (a, b) => `(${b} === 0 ? -1 : (${a} >>> 0) / (${b} >>> 0) | 0)`,
          [OP.UADDC]: (a, b) => `(${a} + ${b} | 0)`,
          [OP.USUBB]: (a, b) => `(${a} - ${b} | 0)`,
        }[op];
        const f1 = {
          [OP.IMUL]: (a, b) => `Math.imul(${a}, ${b})`,
          [OP.UMUL]: (a, b) => `Math.imul(${a}, ${b})`,
          [OP.UDIV]: (a, b) => `(${b} === 0 ? -1 : (${a} >>> 0) % (${b} >>> 0) | 0)`,
          [OP.UADDC]: (a, b) => `((${a} >>> 0) + (${b} >>> 0) > 4294967295 ? 1 : 0)`,
          [OP.USUBB]: (a, b) => `(${a} >>> 0 < ${b} >>> 0 ? 1 : 0)`,
        }[op];
        for (const c of maskLanes(o[0])) list.push({ o: o[0], c, t: "i", expr: f0(this.src(o[2], c, "i"), this.src(o[3], c, "i")) });
        for (const c of maskLanes(o[1])) list.push({ o: o[1], c, t: "i", expr: f1(this.src(o[2], c, "i"), this.src(o[3], c, "i")) });
        return this.emitLanes(ins, [o[0], o[1]], list, out, true);
      }
      // ---- moves ----
      case OP.MOV: {
        const float = ins.saturate || o[1].modifier;
        const list = maskLanes(o[0]).map((c) => {
          const t = float ? "f" : this.moveType(o[0], c, [o[1]]);
          return { o: o[0], c, t, expr: this.src(o[1], c, t) };
        });
        return this.emitLanes(ins, [o[0]], list, out);
      }
      case OP.MOVC: {
        const float = ins.saturate || o[2].modifier || o[3].modifier;
        const list = maskLanes(o[0]).map((c) => {
          const t = float ? "f" : this.moveType(o[0], c, [o[2], o[3]]);
          return { o: o[0], c, t, expr: `(${this.src(o[1], c, "i")} !== 0 ? ${this.src(o[2], c, t)} : ${this.src(o[3], c, t)})` };
        });
        return this.emitLanes(ins, [o[0]], list, out);
      }
      case OP.SWAPC: {
        const list = [];
        const float = o[3].modifier || o[4].modifier;
        for (const c of maskLanes(o[0])) {
          const t = float ? "f" : this.moveType(o[0], c, [o[3], o[4]]);
          list.push({ o: o[0], c, t, expr: `(${this.src(o[2], c, "i")} !== 0 ? ${this.src(o[4], c, t)} : ${this.src(o[3], c, t)})` });
        }
        for (const c of maskLanes(o[1])) {
          const t = float ? "f" : this.moveType(o[1], c, [o[3], o[4]]);
          list.push({ o: o[1], c, t, expr: `(${this.src(o[2], c, "i")} !== 0 ? ${this.src(o[3], c, t)} : ${this.src(o[4], c, t)})` });
        }
        return this.emitLanes(ins, [o[0], o[1]], list, out, true);
      }
      // ---- flow control ----
      case OP.IF: out.push(`if (${this.src(o[0], 0, "i")} ${ins.test === "nz" ? "!==" : "==="} 0) {`); return;
      case OP.ELSE: out.push("} else {"); return;
      case OP.ENDIF: case OP.ENDLOOP: case OP.ENDSWITCH: out.push("}"); return;
      case OP.LOOP: out.push("for (;;) {"); return;
      case OP.BREAK: out.push("break;"); return;
      case OP.BREAKC: out.push(`if (${this.src(o[0], 0, "i")} ${ins.test === "nz" ? "!==" : "==="} 0) break;`); return;
      case OP.CONTINUE: out.push("continue;"); return;
      case OP.CONTINUEC: out.push(`if (${this.src(o[0], 0, "i")} ${ins.test === "nz" ? "!==" : "==="} 0) continue;`); return;
      case OP.SWITCH: out.push(`switch (${this.src(o[0], 0, "i")}) {`); return;
      case OP.CASE: out.push(`case ${o[0].imm[0] | 0}:`); return;
      case OP.DEFAULT: out.push("default:"); return;
      case OP.RET: out.push(this.retStmt); return;
      case OP.RETC: out.push(`if (${this.src(o[0], 0, "i")} ${ins.test === "nz" ? "!==" : "==="} 0) { ${this.retStmt} }`); return;
      case OP.NOP: case OP.SYNC: return;
      // ---- resources ----
      case OP.LD: case OP.LD_UAV_TYPED: return this.genLoadTyped(ins, out);
      case OP.STORE_UAV_TYPED: return this.genStoreTyped(ins, out);
      case OP.LD_RAW: case OP.LD_STRUCTURED: return this.genLoadMem(ins, out);
      case OP.STORE_RAW: case OP.STORE_STRUCTURED: return this.genStoreMem(ins, out);
      case OP.BUFINFO: return this.genBufinfo(ins, out);
      case OP.RESINFO: return this.genResinfo(ins, out);
      case OP.IMM_ATOMIC_ALLOC: case OP.IMM_ATOMIC_CONSUME: {
        const u = o[1].indices[0].imm;
        const e = op === OP.IMM_ATOMIC_ALLOC ? `(u${u}r.counter = (u${u}r.counter | 0) + 1) - 1 | 0` : `(u${u}r.counter = (u${u}r.counter | 0) - 1) | 0`;
        const n = `s${this.tmp++}`;
        out.push(`const ${n} = ${e};`);
        for (const c of maskLanes(o[0])) this.assign(o[0], c, n, "i", out);
        return;
      }
      default:
        if (SAMPLE_OPS.has(op)) return this.genSample(ins, out);
        if (ATOMIC_NOIMM.has(op) || ATOMIC_IMM.has(op)) return this.genAtomic(ins, out);
        throw new Error(`unsupported instruction ${ins.name}`);
    }
  }

  emitScalar(ins, list, out) {
    if (list.length <= 1) return this.emitLanes(ins, [ins.operands[0]], list, out);
    const n = `s${this.tmp++}`;
    out.push(`const ${n} = ${this.wrapSat(ins, list[0].expr, "f")};`);
    for (const it of list) this.assign(it.o, it.c, n, "f", out);
  }

  // Type used for a typeless move into lane c of dst.
  moveType(dst, c, srcs) {
    if (dst.type === OPERAND.TEMP) return this.regDom(dst, c, true);
    // memory destination (x#): take the source's natural domain, int for bit-carrying sources
    for (const s of srcs) {
      const d = this.srcDom(s, c);
      if (d === "f") return "f";
    }
    return "i";
  }

  resInfo(o) {
    const slot = o.indices[0].imm;
    const isUav = o.type === OPERAND.UAV;
    const decl = (isUav ? this.prog.uavs : this.prog.srvs).get(slot);
    const res = isUav ? this.env.uav?.[slot] : this.env.srv?.[slot];
    const name = `${isUav ? "u" : "t"}${slot}`;
    const kind = resKind(res) ?? (decl?.kind === "typed" ? (decl.dim === 1 ? "buffer" : "texture") : decl?.kind ?? "buffer");
    return { slot, isUav, decl, res, name, kind };
  }

  addrLane(o, k) {
    return this.src(o, k, "i");
  }

  typedFormat(res) {
    const format = res ? res.format ?? inferFormat(res.data) : "float";
    const C = res ? res.components ?? 1 : 1;
    const f = TYPED_FORMATS[format];
    if (!f) throw new Error(`unsupported typed buffer format ${format}`);
    return { format, C, f };
  }

  genLoadTyped(ins, out) {
    const o = ins.operands;
    const R = this.resInfo(o[2]);
    const swz = o[2].swizzle ?? [0, 1, 2, 3];
    const lanes = maskLanes(o[0]);
    if (!lanes.length) return;
    out.push("{");
    if (R.kind === "texture") {
      const isLd = ins.op === OP.LD;
      const coords = [0, 1, 2, 3].map((k) => this.addrLane(o[1], k));
      out.push(`texLoad(${R.name}r, ${coords[0]}, ${coords[1]}, ${coords[2]}, ${isLd ? coords[3] : 0}, ${ins.offsets ? `[${ins.offsets}]` : "null"}, out4);`);
      const dom = retDomain(ins.resReturn ?? R.decl?.returnType);
      const list = lanes.map((c) => ({ o: o[0], c, t: dom, expr: dom === "f" ? `out4[${swz[c]}]` : `(out4[${swz[c]}] | 0)` }));
      for (const it of list) this.assign(it.o, it.c, it.expr, it.t, out);
      out.push("}");
      return;
    }
    if (R.kind !== "buffer") throw new Error(`${ins.name} on ${R.kind} resource ${R.name}`);
    const { C, f, format } = this.typedFormat(R.res);
    const wantDom = retDomain(ins.resReturn ?? R.decl?.returnType);
    out.push(`const a = ${this.addrLane(o[1], 0)} >>> 0;`);
    const list = lanes.map((c) => {
      const ch = swz[c];
      const idx = C === 1 ? "a" : `a * ${C} + ${ch}`;
      // R32_FLOAT data landing in an int-domain register: copy the bits (no NaN canonicalisation)
      const bits = format === "float" && o[0].type === OPERAND.TEMP && this.regDom(o[0], c, true) === "i";
      let e;
      if (ch < C) e = `(a < ${R.name}n ? ${bits ? `${R.name}di[${idx}]` : f.read(`${R.name}d[${idx}]`)} : 0)`;
      else e = ch === 3 ? `(a < ${R.name}n ? ${bits ? "0x3f800000" : "1"} : 0)` : "0";
      if (bits) return { o: o[0], c, t: "i", expr: e };
      return { o: o[0], c, t: wantDom, expr: this.conv(e, f.dom, wantDom) };
    });
    this.emitLanes(ins, [o[0]], list, out);
    out.push("}");
  }

  genStoreTyped(ins, out) {
    const o = ins.operands;
    const R = this.resInfo(o[0]);
    if (R.kind === "texture") {
      const dom = retDomain(R.decl?.returnType);
      const coords = [0, 1, 2].map((k) => this.addrLane(o[1], k));
      out.push(`texStore(${R.name}r, ${coords.join(", ")}, [${[0, 1, 2, 3].map((c) => this.src(o[2], c, dom)).join(", ")}]);`);
      return;
    }
    const { C, f, format } = this.typedFormat(R.res);
    out.push("{");
    out.push(`const a = ${this.addrLane(o[1], 0)} >>> 0;`);
    out.push(`if (a < ${R.name}n) {`);
    for (let ch = 0; ch < C; ch++) {
      if (!(o[0].mask & (1 << ch))) continue;
      const idx = C === 1 ? "a" : `a * ${C} + ${ch}`;
      if (format === "float" && this.srcDom(o[2], ch) === "i" && !o[2].modifier) {
        // int-domain value into R32_FLOAT: store the bits
        out.push(`${R.name}di[${idx}] = ${this.src(o[2], ch, "i")};`);
        continue;
      }
      const v = this.src(o[2], ch, f.dom);
      let w;
      if (format === "float" || f.dom === "i") w = v;
      else w = `encodeChannel(${JSON.stringify(format)}, ${v})`;
      out.push(`${R.name}d[${idx}] = ${w};`);
    }
    out.push("}");
    out.push("}");
  }

  // Raw / structured loads from SRV, UAV or groupshared memory.
  memTarget(o) {
    if (o.type === OPERAND.TGSM) {
      const g = o.indices[0].imm;
      const decl = this.prog.tgsm.get(g);
      return { i: `g${g}I`, f: `g${g}F`, n: null, stride: decl.stride, name: `g${g}` };
    }
    const R = this.resInfo(o);
    if (R.kind !== "raw" && R.kind !== "structured" && R.res) throw new Error(`raw/structured access to ${R.kind} resource ${R.name}`);
    return { i: `${R.name}i`, f: `${R.name}f`, n: `${R.name}n`, stride: R.decl?.stride ?? 4, name: R.name };
  }

  genLoadMem(ins, out) {
    const o = ins.operands;
    const structured = ins.op === OP.LD_STRUCTURED;
    const resOp = structured ? o[3] : o[2];
    const M = this.memTarget(resOp);
    const stride = structured ? (ins.resStride || M.stride) : 4;
    const swz = resOp.swizzle ?? [0, 1, 2, 3];
    const lanes = maskLanes(o[0]);
    if (!lanes.length) return;
    out.push("{");
    if (structured) out.push(`const a = (Math.imul(${this.addrLane(o[1], 0)}, ${stride}) + ${this.addrLane(o[2], 0)}) >>> 2;`);
    else out.push(`const a = ${this.addrLane(o[1], 0)} >>> 2;`);
    const list = lanes.map((c) => {
      const t = o[0].type === OPERAND.TEMP ? this.regDom(o[0], c, true) : "i";
      const idx = swz[c] ? `a + ${swz[c]}` : "a";
      const view = t === "f" ? M.f : M.i;
      const e = M.n ? `(${idx} < ${M.n} ? ${view}[${idx}] : 0)` : t === "f" ? `${view}[${idx}]` : `(${view}[${idx}] | 0)`;
      return { o: o[0], c, t, expr: e };
    });
    this.emitLanes(ins, [o[0]], list, out);
    out.push("}");
  }

  genStoreMem(ins, out) {
    const o = ins.operands;
    const structured = ins.op === OP.STORE_STRUCTURED;
    const M = this.memTarget(o[0]);
    const stride = M.stride;
    const val = structured ? o[3] : o[2];
    out.push("{");
    if (structured) out.push(`const a = (Math.imul(${this.addrLane(o[1], 0)}, ${stride}) + ${this.addrLane(o[2], 0)}) >>> 2;`);
    else out.push(`const a = ${this.addrLane(o[1], 0)} >>> 2;`);
    for (const c of maskLanes(o[0])) {
      const d = this.srcDom(val, c) ?? "i";
      const idx = c ? `a + ${c}` : "a";
      const st = `${d === "f" ? M.f : M.i}[${idx}] = ${this.src(val, c, d)};`;
      out.push(M.n ? `if (${idx} < ${M.n}) ${st}` : st);
    }
    out.push("}");
  }

  genBufinfo(ins, out) {
    const o = ins.operands;
    const R = this.resInfo(o[1]);
    const swz = o[1].swizzle ?? [0, 1, 2, 3];
    let e;
    if (R.kind === "buffer") e = `${R.name}n`;
    else if (R.kind === "raw") e = `${R.name}n * 4`;
    else if (R.kind === "structured") e = `((${R.name}n * 4 / ${ins.resStride || R.decl?.stride || 4}) | 0)`;
    else e = "0";
    for (const c of maskLanes(o[0])) this.assign(o[0], c, swz[c] === 0 ? e : "0", "i", out);
  }

  genResinfo(ins, out) {
    const o = ins.operands;
    const R = this.resInfo(o[2]);
    const swz = o[2].swizzle ?? [0, 1, 2, 3];
    out.push(`texInfo(${R.name}r, ${this.addrLane(o[1], 0)}, out4);`);
    for (const c of maskLanes(o[0])) {
      const ch = swz[c];
      let e = `out4[${ch}]`;
      let t = "f";
      if (ins.resinfoType === 2) t = "i";
      else if (ins.resinfoType === 1 && ch < 3) e = `Math.fround(1 / out4[${ch}])`;
      this.assign(o[0], c, t === "i" ? `(${e} | 0)` : e, t, out);
    }
  }

  genSample(ins, out) {
    const op = ins.op, o = ins.operands;
    const po = op === OP.GATHER4_PO || op === OP.GATHER4_PO_C;
    const resOp = po ? o[3] : o[2];
    const smpOp = po ? o[4] : o[3];
    const R = this.resInfo(resOp);
    const swz = resOp.swizzle ?? [0, 1, 2, 3];
    const s = `smp${smpOp.indices[0].imm}`;
    const a = [0, 1, 2, 3].map((k) => this.src(o[1], k, "f"));
    const extra = po ? o.slice(5) : o.slice(4);
    let offs = ins.offsets ? `[${ins.offsets}]` : "null";
    if (po) offs = `[${this.src(o[2], 0, "i")}, ${this.src(o[2], 1, "i")}, 0]`;
    const isCube = R.decl && (R.decl.dim === 6 || R.decl.dim === 10);
    const isArray1d = R.decl && R.decl.dim === 7;
    // array index lives after the coordinates: 1darray -> y, 2darray -> z, cubearray -> w
    const arrayIdx = isArray1d ? a[1] : isCube ? a[3] : a[2];
    let call;
    switch (op) {
      case OP.SAMPLE_L:
      case OP.SAMPLE_B:
        call = `texSample(${R.name}r, ${s}, ${a[0]}, ${a[1]}, ${a[2]}, ${arrayIdx}, ${this.src(extra[0], 0, "f")}, ${offs}, out4)`;
        break;
      case OP.SAMPLE:
      case OP.SAMPLE_D:
        call = `texSample(${R.name}r, ${s}, ${a[0]}, ${a[1]}, ${a[2]}, ${arrayIdx}, 0, ${offs}, out4)`;
        break;
      case OP.SAMPLE_C:
      case OP.SAMPLE_C_LZ:
        call = `texSample(${R.name}r, ${s}, ${a[0]}, ${a[1]}, ${a[2]}, ${arrayIdx}, 0, ${offs}, out4, ${this.src(extra[0], 0, "f")})`;
        break;
      default: {
        const ch = laneComp(smpOp, 0);
        const ref = op === OP.GATHER4_C || op === OP.GATHER4_PO_C ? `, ${this.src(extra[0], 0, "f")}` : "";
        call = `texGather(${R.name}r, ${s}, ${a[0]}, ${a[1]}, ${a[2]}, ${arrayIdx}, ${ch}, ${offs}, out4${ref})`;
      }
    }
    out.push(call + ";");
    const dom = this.prog && describe(ins, this.prog).dst[0].t;
    for (const c of maskLanes(o[0])) this.assign(o[0], c, dom === "i" ? `(out4[${swz[c]}] | 0)` : `out4[${swz[c]}]`, dom, out);
  }

  genAtomic(ins, out) {
    const op = ins.op, o = ins.operands;
    const imm = ATOMIC_IMM.has(op);
    const resOp = imm ? o[1] : o[0];
    const addrOp = imm ? o[2] : o[1];
    const vals = (imm ? o.slice(3) : o.slice(2)).map((v) => this.src(v, 0, "i"));
    const cmpx = op === OP.ATOMIC_CMP_STORE || op === OP.IMM_ATOMIC_CMP_EXCH;
    // v0 = value (compare value for cmp ops), v1 = new value for cmp ops
    const fn = (old) => {
      switch (op) {
        case OP.ATOMIC_AND: case OP.IMM_ATOMIC_AND: return `${old} & v0`;
        case OP.ATOMIC_OR: case OP.IMM_ATOMIC_OR: return `${old} | v0`;
        case OP.ATOMIC_XOR: case OP.IMM_ATOMIC_XOR: return `${old} ^ v0`;
        case OP.ATOMIC_IADD: case OP.IMM_ATOMIC_IADD: return `${old} + v0 | 0`;
        case OP.ATOMIC_IMAX: case OP.IMM_ATOMIC_IMAX: return `Math.max(${old}, v0)`;
        case OP.ATOMIC_IMIN: case OP.IMM_ATOMIC_IMIN: return `Math.min(${old}, v0)`;
        case OP.ATOMIC_UMAX: case OP.IMM_ATOMIC_UMAX: return `umax(${old}, v0)`;
        case OP.ATOMIC_UMIN: case OP.IMM_ATOMIC_UMIN: return `umin(${old}, v0)`;
        case OP.IMM_ATOMIC_EXCH: return "v0";
        default: return `${old} === v0 ? v1 : ${old}`;
      }
    };
    out.push("{");
    vals.forEach((v, k) => out.push(`const v${k} = ${v};`));
    let target;
    if (resOp.type === OPERAND.TGSM) {
      const M = this.memTarget(resOp);
      const structured = !this.prog.tgsm.get(resOp.indices[0].imm).raw;
      out.push(structured
        ? `const a = (Math.imul(${this.addrLane(addrOp, 0)}, ${M.stride}) + ${this.addrLane(addrOp, 1)}) >>> 2;`
        : `const a = ${this.addrLane(addrOp, 0)} >>> 2;`);
      target = { arr: M.i, n: null };
    } else {
      const R = this.resInfo(resOp);
      if (R.kind === "raw" || R.kind === "structured") {
        const M = this.memTarget(resOp);
        out.push(R.kind === "structured"
          ? `const a = (Math.imul(${this.addrLane(addrOp, 0)}, ${M.stride}) + ${this.addrLane(addrOp, 1)}) >>> 2;`
          : `const a = ${this.addrLane(addrOp, 0)} >>> 2;`);
        target = { arr: M.i, n: M.n };
      } else if (R.kind === "buffer") {
        out.push(`const a = ${this.addrLane(addrOp, 0)} >>> 0;`);
        const { C } = this.typedFormat(R.res);
        target = { arr: `${R.name}d`, n: `${R.name}n`, scale: C };
      } else {
        const coords = [0, 1, 2].map((k) => this.addrLane(addrOp, k));
        const cmpFn = cmpx ? `(old) => old === v0 ? v1 : old` : `(old) => ${fn("old")}`;
        const e = `texAtomic(${R.name}r, ${coords.join(", ")}, ${cmpFn})`;
        if (imm) {
          out.push(`const old = ${e};`);
          for (const c of maskLanes(o[0])) this.assign(o[0], c, "old", "i", out);
        } else out.push(e + ";");
        out.push("}");
        return;
      }
    }
    const idx = target.scale > 1 ? `a * ${target.scale}` : "a";
    const guard = target.n ? `if (a < ${target.n}) ` : "";
    if (imm) {
      out.push(`let old = 0;`);
      out.push(`${guard}{ old = ${target.arr}[${idx}] | 0; ${target.arr}[${idx}] = ${fn("old")}; }`);
      for (const c of maskLanes(o[0])) this.assign(o[0], c, "old", "i", out);
    } else {
      out.push(`${guard}{ const old = ${target.arr}[${idx}] | 0; ${target.arr}[${idx}] = ${fn("old")}; }`);
    }
    out.push("}");
  }
}

// ---------------------------------------------------------------------------------------------
// Program assembly

function syncIsBarrier(ins) {
  return ins.op === OP.SYNC && (ins.syncFlags & 1) !== 0;
}

function analyzeMode(prog) {
  let depth = 0, nested = false, barriers = 0;
  for (const ins of prog.instructions) {
    if (ins.op === OP.IF || ins.op === OP.LOOP || ins.op === OP.SWITCH) depth++;
    else if (ins.op === OP.ENDIF || ins.op === OP.ENDLOOP || ins.op === OP.ENDSWITCH) depth--;
    else if (syncIsBarrier(ins)) {
      barriers++;
      if (depth > 0) nested = true;
    }
  }
  if (nested) return "generator";
  if (barriers > 0 || prog.tgsm.size > 0) return "phases";
  return "threads";
}

function generateSource(prog, env, mode) {
  const code = prog.instructions.filter((ins) => !isDecl(ins));
  const g = new Gen(prog, code, env);
  g.mode = mode;
  const [TX, TY, TZ] = prog.threadGroup;
  const GT = TX * TY * TZ;

  // body generation (per phase for 'phases')
  const phases = [[]];
  if (mode === "phases") {
    for (const ins of code) {
      if (syncIsBarrier(ins)) phases.push([]);
      else phases[phases.length - 1].push(ins);
    }
  } else phases[0] = code;
  const phaseCode = phases.map((list, p) => {
    g.retStmt = mode === "threads" ? "continue T;" : mode === "phases" ? `{ done[tl] = 1; continue P${p}; }` : "return;";
    const out = [];
    for (const ins of list) {
      if (mode === "generator" && syncIsBarrier(ins)) {
        out.push("yield 0;");
        continue;
      }
      g.genInstruction(ins, out);
    }
    return out;
  });

  // webs live across each barrier: defined before it and used after it
  const liveAt = []; // liveAt[p] = web ids to restore at the start of phase p (p >= 1)
  let saved = [];
  if (mode === "phases" && phases.length > 1) {
    const barriers = [];
    code.forEach((ins, i) => syncIsBarrier(ins) && barriers.push(i));
    barriers.forEach((b, j) => {
      liveAt[j + 1] = [];
      g.webs.webs.forEach((w, id) => {
        if (w.firstDef < b && w.lastUse > b) liveAt[j + 1].push(id);
      });
    });
    saved = [...new Set(liveAt.flat())].sort((a, b) => a - b);
  }
  const slotOf = new Map(saved.map((k, j) => [k, j]));
  const regName = (id) => g.webs.webs[id].name;

  const L = [];
  L.push('"use strict";');
  L.push("const { f2i, i2f, ftz, fmin, fmax, sat, rne, ftoi, ftou, f2h, h2f, umulhi, imulhi, ubfe, ibfe, bfi, bfrev, countbits, firstbitHi, firstbitLo, firstbitShi, texSample, texGather, texLoad, texStore, texInfo, texAtomic, encodeChannel } = H;");
  L.push("const umax = (a, b) => (a >>> 0 > b >>> 0 ? a : b);");
  L.push("const umin = (a, b) => (a >>> 0 < b >>> 0 ? a : b);");
  L.push("const frc = (a) => Math.fround(a - Math.floor(a));");
  if (prog.icb) {
    L.push(`const icbI = new Int32Array([${Array.from(prog.icb, (u) => u | 0).join(", ")}]);`);
    L.push("const icbF = new Float32Array(icbI.buffer);");
  }
  L.push("return function kernel(B, D0, D1, D2, first, end) {");
  // bindings
  const P = [];
  for (const slot of prog.cbs.keys()) P.push(`const cbI${slot} = B.cbI[${slot}], cbF${slot} = B.cbF[${slot}];`);
  for (const [slot] of prog.srvs) P.push(bindLine(g, "t", slot, env.srv?.[slot]));
  for (const [slot] of prog.uavs) P.push(bindLine(g, "u", slot, env.uav?.[slot]));
  for (const slot of prog.samplers.keys()) P.push(`const smp${slot} = B.smp[${slot}];`);
  P.push("const out4 = B.out4;");
  for (const [name, expr] of g.hoist) P.push(`const ${name} = ${expr};`);
  const xDecl = [];
  for (const [r, info] of prog.indexableTemps) {
    const per = info.size * 4;
    const total = mode === "phases" ? per * GT : per;
    xDecl.push(`const x${r}I = new Int32Array(${total}), x${r}F = new Float32Array(x${r}I.buffer);`);
    if (mode !== "phases") xDecl.push(`const xo${r} = 0;`);
  }
  const regs = prog.tempCount > 0 ? g.webs.webs.map((w) => `${w.name} = 0`) : [];
  const regDecl = regs.length ? `let ${regs.join(", ")};` : "";
  const inputs = ["tid_x", "tid_y", "tid_z", "gid_x", "gid_y", "gid_z", "gtid_x", "gtid_y", "gtid_z", "gti"];
  const used = (n) => g.usedInputs.has(n);
  const needTid = inputs.slice(0, 3).some(used);
  const needGid = inputs.slice(3, 6).some(used);
  const needGtid = inputs.slice(6).some(used);

  L.push(...P);
  const tgsmDecl = [];
  for (const [gi, info] of prog.tgsm) {
    tgsmDecl.push(`const g${gi}I = new Int32Array(${Math.ceil(info.bytes / 4)}), g${gi}F = new Float32Array(g${gi}I.buffer);`);
  }

  if (mode === "threads") {
    L.push(...xDecl, regDecl);
    L.push(`const W = D0 * ${TX}, HH = D1 * ${TY};`);
    L.push("let tid_x = 0, tid_y = 0, tid_z = 0, gid_x = 0, gid_y = 0, gid_z = 0, gtid_x = 0, gtid_y = 0, gtid_z = 0, gti = 0;");
    L.push("T: for (let i = first; i < end; i++) {");
    L.push("tid_x = i % W; const q = (i - tid_x) / W; tid_y = q % HH; tid_z = (q - tid_y) / HH;");
    if (needGid || needGtid) {
      L.push(`gid_x = (tid_x / ${TX}) | 0; gid_y = (tid_y / ${TY}) | 0; gid_z = (tid_z / ${TZ}) | 0;`);
      L.push(`gtid_x = tid_x - gid_x * ${TX}; gtid_y = tid_y - gid_y * ${TY}; gtid_z = tid_z - gid_z * ${TZ};`);
      L.push(`gti = (gtid_z * ${TY} + gtid_y) * ${TX} + gtid_x;`);
    }
    L.push(...phaseCode[0]);
    L.push("}");
  } else {
    // group loop
    L.push(...tgsmDecl, ...xDecl);
    if (mode === "phases") {
      L.push(regDecl);
      L.push(`const done = new Uint8Array(${GT});`);
      if (saved.length) L.push(`const S = new Float64Array(${GT * saved.length});`);
      L.push("let tid_x = 0, tid_y = 0, tid_z = 0, gtid_x = 0, gtid_y = 0, gtid_z = 0, gti = 0;");
      for (const [r, info] of prog.indexableTemps) L.push(`let xo${r} = 0; const xs${r} = ${info.size * 4};`);
    }
    L.push("for (let grp = first; grp < end; grp++) {");
    L.push("const gid_x = grp % D0; const gq = (grp - gid_x) / D0; const gid_y = gq % D1; const gid_z = (gq - gid_y) / D1;");
    for (const [gi] of prog.tgsm) L.push(`g${gi}I.fill(0);`);
    const ids = [
      `gtid_x = tl % ${TX}; gtid_y = ((tl / ${TX}) | 0) % ${TY}; gtid_z = (tl / ${TX * TY}) | 0; gti = tl;`,
      `tid_x = gid_x * ${TX} + gtid_x; tid_y = gid_y * ${TY} + gtid_y; tid_z = gid_z * ${TZ} + gtid_z;`,
    ];
    if (mode === "phases") {
      L.push("done.fill(0);");
      phaseCode.forEach((body, p) => {
        L.push(`P${p}: for (let tl = 0; tl < ${GT}; tl++) {`);
        L.push("if (done[tl] !== 0) continue;");
        L.push(...ids);
        for (const [r] of prog.indexableTemps) L.push(`xo${r} = tl * xs${r};`);
        if (p > 0) for (const k of liveAt[p]) L.push(`${regName(k)} = S[tl * ${saved.length} + ${slotOf.get(k)}];`);
        L.push(...body);
        if (p < phaseCode.length - 1) for (const k of liveAt[p + 1]) L.push(`S[tl * ${saved.length} + ${slotOf.get(k)}] = ${regName(k)};`);
        L.push("}");
      });
    } else {
      L.push("const gens = [];");
      L.push(`for (let tl = 0; tl < ${GT}; tl++) gens.push(thread(tl, gid_x, gid_y, gid_z));`);
      L.push("let live = gens.length;");
      L.push("while (live > 0) { live = 0; for (let k = 0; k < gens.length; k++) { const gk = gens[k]; if (gk !== null) { if (gk.next().done) gens[k] = null; else live++; } } }");
    }
    L.push("}");
    if (mode === "generator") {
      L.push("function* thread(tl, gid_x, gid_y, gid_z) {");
      for (const [r, info] of prog.indexableTemps) {
        L.push(`const x${r}I = new Int32Array(${info.size * 4}), x${r}F = new Float32Array(x${r}I.buffer), xo${r} = 0;`);
      }
      L.push(regDecl);
      L.push("let tid_x = 0, tid_y = 0, tid_z = 0, gtid_x = 0, gtid_y = 0, gtid_z = 0, gti = 0;");
      L.push(...ids);
      L.push(...phaseCode[0]);
      L.push("}");
    }
  }
  L.push("};");
  void needTid;
  return indent(L);
}

function bindLine(g, prefix, slot, res) {
  const kind = resKind(res);
  const n = `${prefix}${slot}`;
  const b = `B.${prefix === "t" ? "srv" : "uav"}[${slot}]`;
  if (kind === "raw" || kind === "structured" || (!kind && isMemDecl(g.prog, prefix, slot))) {
    return `const ${n}i = ${b}.i, ${n}f = ${b}.f, ${n}n = ${b}.n, ${n}r = ${b}.res;`;
  }
  if (kind === "texture") return `const ${n}r = ${b}.res;`;
  return `const ${n}d = ${b}.d, ${n}di = ${b}.di, ${n}n = ${b}.n, ${n}r = ${b}.res;`;
}

function isMemDecl(prog, prefix, slot) {
  const d = (prefix === "t" ? prog.srvs : prog.uavs).get(slot);
  return d && d.kind !== "typed";
}

function isDecl(ins) {
  const op = ins.op;
  return (op >= OP.DCL_RESOURCE && op <= OP.DCL_GLOBALFLAGS) ||
    (op >= OP.DCL_STREAM && op <= OP.DCL_RESOURCE_STRUCTURED) || op === OP.DCL_GSINSTANCES ||
    op === OP.CUSTOMDATA;
}

function indent(lines) {
  let d = 0;
  const out = [];
  for (const raw of lines) {
    for (const l of raw.split("\n")) {
      if (!l) continue;
      const opens = (l.match(/\{/g) || []).length, closes = (l.match(/\}/g) || []).length;
      if (l.startsWith("}")) d = Math.max(0, d - 1);
      out.push("  ".repeat(d) + l);
      if (l.startsWith("}")) d += opens - closes + 1;
      else d += opens - closes;
      if (d < 0) d = 0;
    }
  }
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------------

export class DxbcKernel {
  constructor(program) {
    this.program = program;
    if (program.type !== "cs") throw new Error(`not a compute shader (${program.type})`);
    this.threadGroup = program.threadGroup;
    this.mode = analyzeMode(program);
    this.usesGroupShared = program.tgsm.size > 0;
    this._cache = new Map();
    this._B = { cbI: [], cbF: [], srv: [], uav: [], smp: [], out4: new Float64Array(4) };
  }

  _fn(env) {
    const key = layoutKey(this.program, env);
    let fn = this._cache.get(key);
    if (!fn) {
      const src = generateSource(this.program, env, this.mode);
      fn = new Function("H", src)(HELPERS);
      this._cache.set(key, fn);
    }
    return fn;
  }

  source(env) {
    return generateSource(this.program, env, this.mode);
  }

  dispatch(env, gx, gy = 1, gz = 1) {
    if (this.mode === "threads") {
      const [tx, ty, tz] = this.threadGroup;
      return this.runThreads(env, [gx, gy, gz], 0, gx * gy * gz * tx * ty * tz);
    }
    return this.runGroups(env, [gx, gy, gz], 0, gx * gy * gz);
  }

  runGroups(env, groups, first, count) {
    const fn = this._fn(env);
    const B = bindEnv(this.program, env, this._B);
    if (this.mode === "threads") {
      const [tx, ty, tz] = this.threadGroup;
      const per = tx * ty * tz;
      // whole groups map onto contiguous thread ranges only for 1-D grids of 1-D groups
      if (ty === 1 && tz === 1 && groups[1] === 1 && groups[2] === 1) {
        fn(B, groups[0], groups[1], groups[2], first * per, (first + count) * per);
        return;
      }
      for (let gIdx = first; gIdx < first + count; gIdx++) {
        // fall back: run each group's threads through the generic id mapping
        const gx = gIdx % groups[0], q = Math.floor(gIdx / groups[0]), gy = q % groups[1], gz = Math.floor(q / groups[1]);
        const W = groups[0] * tx, H = groups[1] * ty;
        for (let z = 0; z < tz; z++) for (let y = 0; y < ty; y++) {
          const row = ((gz * tz + z) * H + gy * ty + y) * W + gx * tx;
          fn(B, groups[0], groups[1], groups[2], row, row + tx);
        }
      }
      return;
    }
    fn(B, groups[0], groups[1], groups[2], first, first + count);
  }

  runThreads(env, groups, first, count) {
    if (this.mode !== "threads") throw new Error(`runThreads needs a kernel without groupshared memory / barriers (mode ${this.mode})`);
    const fn = this._fn(env);
    const B = bindEnv(this.program, env, this._B);
    fn(B, groups[0], groups[1] ?? 1, groups[2] ?? 1, first, first + count);
  }
}

export function compileKernel(input) {
  const prog = input && input.instructions ? input : decodeDxbc(input);
  return new DxbcKernel(prog);
}

// Analysis internals for tooling (oracle instruction tracer); not part of the kernel API.
export const _internals = { describe, buildWebs, readLanes, maskLanes, laneComp, isDecl };
