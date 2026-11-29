// DXBC decoder / disassembler parity and DXBC -> JS kernel semantics.
//
//   bun tests/test-niagara-dxbc.mjs
//
// Kernels are HLSL cs_5_0 sources compiled by d3dcompiler_47 (Windows, through bun:ffi) and
// cached with their D3DDisassemble text in tests/fixtures/dxbc/kernels.json, so the test also
// runs where d3dcompiler is unavailable. On Windows, the cooked Niagara shaders dumped under
// $NIAGARA_DXBC_DIR (default: wukong-all extract/artifacts/vfx2/shaders) are disassembled by both
// D3DDisassemble and Dxbc.js and compared (NIAGARA_DXBC_LIMIT caps the count, default 300).
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeDxbc, disassemble, parseUEShaderCode, findDxbc, buildDxbc, dxbcChecksum } from "../packages/action-3d/niagara/Dxbc.js";
import { compileKernel, f32ToF16, f16ToF32 } from "../packages/action-3d/niagara/DxbcToJs.js";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const FIX = join(HERE, "fixtures", "dxbc");
const CACHE = join(FIX, "kernels.json");

// ---------------------------------------------------------------------------------------------
// d3dcompiler_47 bridge (optional)

async function loadD3D() {
  if (process.platform !== "win32" || typeof Bun === "undefined") return null;
  const dll = "C:/Windows/System32/d3dcompiler_47.dll";
  if (!existsSync(dll)) return null;
  const { dlopen, ptr, read, CFunction, toArrayBuffer } = await import("bun:ffi");
  const lib = dlopen(dll, {
    D3DCompile: { args: ["ptr", "usize", "ptr", "ptr", "ptr", "ptr", "ptr", "u32", "u32", "ptr", "ptr"], returns: "i32" },
    D3DDisassemble: { args: ["ptr", "usize", "u32", "ptr", "ptr"], returns: "i32" },
    D3DStripShader: { args: ["ptr", "usize", "u32", "ptr"], returns: "i32" },
  });
  const cstr = (s) => Buffer.from(s + "\0", "latin1");
  const blob = (p) => {
    const vt = read.ptr(p, 0);
    const getPtr = CFunction({ ptr: read.ptr(vt, 24), args: ["ptr"], returns: "ptr" });
    const getSize = CFunction({ ptr: read.ptr(vt, 32), args: ["ptr"], returns: "usize" });
    const release = CFunction({ ptr: read.ptr(vt, 16), args: ["ptr"], returns: "u32" });
    const n = Number(getSize(p));
    const out = new Uint8Array(toArrayBuffer(getPtr(p), 0, n)).slice();
    release(p);
    return out;
  };
  return {
    compile(src) {
      const s = cstr(src);
      const code = new BigUint64Array(1), err = new BigUint64Array(1);
      const hr = lib.symbols.D3DCompile(s, s.length - 1, cstr("k.hlsl"), null, null, cstr("main"), cstr("cs_5_0"), 0, 0, ptr(code), ptr(err));
      if (hr !== 0) throw new Error(err[0] ? new TextDecoder().decode(blob(Number(err[0]))) : `D3DCompile hr ${hr}`);
      let b = blob(Number(code[0]));
      const o = new BigUint64Array(1);
      // strip reflection / debug / test blobs: the cooked UE shaders carry no RDEF either
      if (lib.symbols.D3DStripShader(b, b.length, 7, ptr(o)) === 0) b = blob(Number(o[0]));
      return b;
    },
    disasm(b) {
      const o = new BigUint64Array(1);
      const hr = lib.symbols.D3DDisassemble(b, b.length, 0, null, ptr(o));
      if (hr !== 0) throw new Error(`D3DDisassemble hr ${hr}`);
      let t = new TextDecoder("latin1").decode(blob(Number(o[0])));
      if (t.endsWith("\0")) t = t.slice(0, -1);
      return t;
    },
  };
}

const d3d = await loadD3D();

function hashText(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16);
}

const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {};
let cacheDirty = false;

function compiled(name, hlsl) {
  const h = hashText(hlsl);
  let e = cache[name];
  if (!e || e.hash !== h) {
    if (!d3d) throw new Error(`kernel ${name} not in fixture cache and d3dcompiler_47 unavailable`);
    const b = d3d.compile(hlsl);
    e = cache[name] = { hash: h, dxbc: Buffer.from(b).toString("base64"), disasm: d3d.disasm(b) };
    cacheDirty = true;
  }
  return { bytes: new Uint8Array(Buffer.from(e.dxbc, "base64")), disasm: e.disasm };
}

// ---------------------------------------------------------------------------------------------
// helpers

const f32 = Math.fround;
const N = 64;
let failures = 0;
let passes = 0;
const coverage = new Set();

function close(got, exp, tol = 1e-6) {
  if (Number.isNaN(exp)) return Number.isNaN(got);
  if (exp === Infinity || exp === -Infinity) return got === exp;
  return Math.abs(got - exp) <= tol * Math.max(1, Math.abs(exp));
}
function expectF(arr, exp, tol, label) {
  for (let i = 0; i < exp.length; i++) {
    if (exp[i] === undefined) continue;
    if (!close(arr[i], exp[i], tol)) throw new Error(`${label}[${i}] = ${arr[i]}, expected ${exp[i]}`);
  }
}
function expectI(arr, exp, label) {
  for (let i = 0; i < exp.length; i++) {
    if (exp[i] === undefined) continue;
    if ((arr[i] | 0) !== (exp[i] | 0)) throw new Error(`${label}[${i}] = ${arr[i] | 0}, expected ${exp[i] | 0}`);
  }
}

const KERNELS = [];
function kernel(name, hlsl, run) {
  KERNELS.push({ name, hlsl, run });
}

const fbuf = (data, components = 1, format = "float") => ({ kind: "buffer", format, components, data });
const ibuf = (data, components = 1) => ({ kind: "buffer", format: "sint", components, data });
const ubuf = (data, components = 1) => ({ kind: "buffer", format: "uint", components, data });

// deterministic inputs
const FA = new Float32Array(N + 16);
const FB = new Float32Array(N + 16);
for (let i = 0; i < FA.length; i++) {
  FA[i] = f32(Math.sin(i * 1.7) * 10 * (i % 5 === 0 ? 0.01 : 1));
  FB[i] = f32(i % 7 === 3 ? 0 : Math.cos(i * 0.9) * 5 + (i % 3) * 0.25);
}
[2.5, -2.5, 0.5, 1.5, -0.5, 3.49, -7.75, 0].forEach((v, i) => (FA[i] = v));
const IA = new Int32Array(N + 16);
const IB = new Int32Array(N + 16);
for (let i = 0; i < IA.length; i++) {
  IA[i] = (Math.imul(i, 0x9e3779b1) | 0) >> ((i % 4) * 8);
  IB[i] = ((i * 7919) % 97) - 40;
}
[0, 1, -1, 7, -8, 2147483647, -2147483648, 123456].forEach((v, i) => (IA[i] = v));
[3, 0, -5, 31, 32, 33, 1, -1].forEach((v, i) => (IB[i] = v));

const HDR = `
Buffer<float> A : register(t0);
Buffer<float> Bv : register(t1);
Buffer<int> IA : register(t2);
Buffer<int> IB : register(t3);
RWBuffer<float> O : register(u0);
RWBuffer<int> OI : register(u1);
`;
function stdEnv(outF = N * 8, outI = N * 8) {
  return {
    srv: [fbuf(FA), fbuf(FB), ibuf(IA), ibuf(IB)],
    uav: [fbuf(new Float32Array(outF)), ibuf(new Int32Array(outI))],
  };
}
const per = (n, fn) => {
  const out = [];
  for (let i = 0; i < N; i++) {
    const r = fn(i);
    for (let k = 0; k < n; k++) out[i * n + k] = r[k];
  }
  return out;
};

// ---------------------------------------------------------------------------------------------
// float ALU

kernel("f_arith", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float a = A[i], b = Bv[i];
  O[i*4+0] = a + b; O[i*4+1] = a - b; O[i*4+2] = a * b; O[i*4+3] = a / b;
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectF(env.uav[0].data, per(4, (i) => [f32(FA[i] + FB[i]), f32(FA[i] - FB[i]), f32(FA[i] * FB[i]), f32(FA[i] / FB[i])]), 0, "O");
  // fast path over a sub-range of threads gives the same values
  const env2 = stdEnv();
  k.runThreads(env2, [1, 1, 1], 0, 20);
  k.runThreads(env2, [1, 1, 1], 20, 44);
  expectF(env2.uav[0].data, Array.from(env.uav[0].data), 0, "O(range)");
});

kernel("f_mad", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  O[i] = mad(A[i], Bv[i], A[i+1]);
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectF(env.uav[0].data, per(1, (i) => [f32(FA[i] * FB[i] + FA[i + 1])]), 1e-7, "O");
});

kernel("f_minmax_sat_mod", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float a = A[i], b = Bv[i];
  O[i*4+0] = min(a, b); O[i*4+1] = max(a, b); O[i*4+2] = saturate(a * 0.1); O[i*4+3] = -abs(a) + abs(b);
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectF(env.uav[0].data, per(4, (i) => [Math.min(FA[i], FB[i]), Math.max(FA[i], FB[i]), Math.min(1, Math.max(0, f32(FA[i] * f32(0.1)))), f32(-Math.abs(FA[i]) + Math.abs(FB[i]))]), 0, "O");
});

kernel("f_sqrt_rsq_rcp", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float a = A[i], b = Bv[i];
  O[i*4+0] = sqrt(abs(a)); O[i*4+1] = rsqrt(abs(a) + 1); O[i*4+2] = rcp(b);
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectF(env.uav[0].data, per(4, (i) => [f32(Math.sqrt(Math.abs(FA[i]))), f32(1 / Math.sqrt(f32(Math.abs(FA[i]) + 1))), f32(1 / FB[i]), undefined]), 1e-6, "O");
});

kernel("f_exp_log_pow", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float a = A[i];
  O[i*4+0] = exp2(a * 0.25); O[i*4+1] = log2(abs(a) + 1); O[i*4+2] = pow(abs(a) + 0.5, 1.5); O[i*4+3] = exp(a * 0.1);
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectF(env.uav[0].data, per(4, (i) => [2 ** (FA[i] * 0.25), Math.log2(Math.abs(FA[i]) + 1), (Math.abs(FA[i]) + 0.5) ** 1.5, Math.exp(FA[i] * 0.1)]), 2e-6, "O");
});

kernel("f_sincos", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float s, c; sincos(A[i], s, c);
  O[i*4+0] = s; O[i*4+1] = c; O[i*4+2] = sin(Bv[i]); O[i*4+3] = cos(Bv[i]);
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectF(env.uav[0].data, per(4, (i) => [Math.sin(FA[i]), Math.cos(FA[i]), Math.sin(FB[i]), Math.cos(FB[i])]), 1e-6, "O");
});

kernel("f_round", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float a = A[i];
  O[i*8+0] = round(a); O[i*8+1] = floor(a); O[i*8+2] = ceil(a); O[i*8+3] = trunc(a); O[i*8+4] = frac(a);
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  const rne = (x) => {
    const r = Math.round(x);
    return r - x === 0.5 && r % 2 !== 0 ? r - 1 : r;
  };
  expectF(env.uav[0].data, per(8, (i) => [rne(FA[i]), Math.floor(FA[i]), Math.ceil(FA[i]), Math.trunc(FA[i]), f32(FA[i] - Math.floor(FA[i]))]), 0, "O");
  assert.deepEqual(Array.from(env.uav[0].data.subarray(0, 8 * 5).filter((_, j) => j % 8 === 0)), [2, -2, 0, 2, -0]);
});

kernel("f_dot_length", `
Buffer<float4> V : register(t0);
RWBuffer<float> O : register(u0);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float4 a = V[i], b = V[i+1];
  O[i*4+0] = dot(a, b); O[i*4+1] = dot(a.xyz, b.zyx); O[i*4+2] = dot(a.xy, b.yx); O[i*4+3] = length(a.xyz);
}`, (k) => {
  const V = new Float32Array((N + 1) * 4);
  for (let i = 0; i < V.length; i++) V[i] = f32(Math.sin(i * 0.37) * 3);
  const env = { srv: [fbuf(V, 4)], uav: [fbuf(new Float32Array(N * 4))] };
  k.dispatch(env, 1);
  const v = (i, c) => V[i * 4 + c];
  expectF(env.uav[0].data, per(4, (i) => [
    v(i, 0) * v(i + 1, 0) + v(i, 1) * v(i + 1, 1) + v(i, 2) * v(i + 1, 2) + v(i, 3) * v(i + 1, 3),
    v(i, 0) * v(i + 1, 2) + v(i, 1) * v(i + 1, 1) + v(i, 2) * v(i + 1, 0),
    v(i, 0) * v(i + 1, 1) + v(i, 1) * v(i + 1, 0),
    Math.hypot(v(i, 0), v(i, 1), v(i, 2)),
  ]), 1e-6, "O");
});

kernel("f_compare", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float a = A[i], b = Bv[i];
  OI[i*4+0] = a < b; OI[i*4+1] = a >= b; OI[i*4+2] = a == b + 1; OI[i*4+3] = a != b;
  O[i] = a > b ? a : b * 2;
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectI(env.uav[1].data, per(4, (i) => [+(FA[i] < FB[i]), +(FA[i] >= FB[i]), +(FA[i] === f32(FB[i] + 1)), +(FA[i] !== FB[i])]), "OI");
  expectF(env.uav[0].data, per(1, (i) => [FA[i] > FB[i] ? FA[i] : f32(FB[i] * 2)]), 0, "O");
});

kernel("f_trig_heavy", `
Buffer<float> A : register(t0); Buffer<float> Bv : register(t1); RWBuffer<float> O : register(u0);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float a = A[i], b = Bv[i];
  float3 n = normalize(float3(a, b, 1));
  float3 c = cross(n, float3(0, 1, 0));
  O[i*8+0] = atan2(a, b + 0.1); O[i*8+1] = asin(clamp(a * 0.1, -1, 1)); O[i*8+2] = acos(clamp(b * 0.2, -1, 1));
  O[i*8+3] = n.x; O[i*8+4] = c.z; O[i*8+5] = tan(a * 0.1); O[i*8+6] = smoothstep(-2, 3, a); O[i*8+7] = lerp(a, b, 0.3);
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  const cl = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  expectF(env.uav[0].data, per(8, (i) => {
    const a = FA[i], b = FB[i];
    const l = Math.hypot(a, b, 1);
    const n = [a / l, b / l, 1 / l];
    const t = cl((a + 2) / 5, 0, 1);
    return [Math.atan2(a, f32(b + 0.1)), Math.asin(cl(a * 0.1, -1, 1)), Math.acos(cl(b * 0.2, -1, 1)), n[0], n[0], Math.tan(a * 0.1), t * t * (3 - 2 * t), a + (b - a) * 0.3];
  }), 2e-4, "O");
});

kernel("f_nan_inf", `
cbuffer C : register(b0) { float nanv; float infv; float zero; float one; };
Buffer<float> A : register(t0); RWBuffer<float> O : register(u0); RWBuffer<int> OI : register(u1);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float a = A[i];
  O[i*4+0] = min(a, nanv); O[i*4+1] = max(nanv, a); O[i*4+2] = a / zero; O[i*4+3] = sqrt(-one - abs(a));
  OI[i*2+0] = asint(a / zero); OI[i*2+1] = isinf(a / zero);
}`, (k) => {
  const cb = new Float32Array([NaN, Infinity, 0, 1]);
  const env = { cb: [cb], srv: [fbuf(FA)], uav: [fbuf(new Float32Array(N * 4)), ibuf(new Int32Array(N * 2))] };
  k.dispatch(env, 1);
  expectF(env.uav[0].data, per(4, (i) => [FA[i], FA[i], FA[i] / 0, NaN]), 0, "O");
  expectI(env.uav[1].data, per(2, (i) => [FA[i] === 0 ? undefined : FA[i] > 0 ? 0x7f800000 : 0xff800000, FA[i] !== 0 ? 1 : 0]), "OI");
});

// ---------------------------------------------------------------------------------------------
// integer ALU

kernel("i_arith", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  int x = IA[i], y = IB[i];
  OI[i*8+0] = x + y; OI[i*8+1] = x * y; OI[i*8+2] = x * y + IA[i+1]; OI[i*8+3] = -x;
  OI[i*8+4] = x / (y | 1); OI[i*8+5] = x % (y | 1); OI[i*8+6] = abs(y); OI[i*8+7] = sign(y);
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectI(env.uav[1].data, per(8, (i) => {
    const x = IA[i], y = IB[i], d = y | 1;
    return [x + y, Math.imul(x, y), Math.imul(x, y) + IA[i + 1], -x, (x / d) | 0, (x % d) | 0, Math.abs(y), Math.sign(y)];
  }), "OI");
});

kernel("i_compare_minmax", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  int x = IA[i], y = IB[i];
  OI[i*8+0] = x < y; OI[i*8+1] = x >= y; OI[i*8+2] = x == y; OI[i*8+3] = x != y;
  OI[i*8+4] = min(x, y); OI[i*8+5] = max(x, y);
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectI(env.uav[1].data, per(8, (i) => {
    const x = IA[i], y = IB[i];
    return [+(x < y), +(x >= y), +(x === y), +(x !== y), Math.min(x, y), Math.max(x, y)];
  }), "OI");
});

kernel("u_compare_div", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  uint x = asuint(IA[i]), y = asuint(IB[i]);
  OI[i*8+0] = x < y; OI[i*8+1] = x >= y; OI[i*8+2] = min(x, y); OI[i*8+3] = max(x, y);
  OI[i*8+4] = x / y; OI[i*8+5] = x % y; OI[i*8+6] = x / 7; OI[i*8+7] = x > 0xfffffff0u;
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectI(env.uav[1].data, per(8, (i) => {
    const x = IA[i] >>> 0, y = IB[i] >>> 0;
    return [+(x < y), +(x >= y), Math.min(x, y), Math.max(x, y), y ? Math.floor(x / y) : -1, y ? x % y : -1, Math.floor(x / 7), +(x > 0xfffffff0)];
  }), "OI");
});

kernel("i_bitwise_shift", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  int x = IA[i], y = IB[i];
  OI[i*8+0] = x & y; OI[i*8+1] = x | y; OI[i*8+2] = x ^ y; OI[i*8+3] = ~x;
  OI[i*8+4] = x << y; OI[i*8+5] = x >> y; OI[i*8+6] = asuint(x) >> y; OI[i*8+7] = x >> 3;
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectI(env.uav[1].data, per(8, (i) => {
    const x = IA[i], y = IB[i];
    return [x & y, x | y, x ^ y, ~x, x << y, x >> y, x >>> y, x >> 3];
  }), "OI");
});

kernel("i_bitfield", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  uint x = asuint(IA[i]), y = asuint(IB[i]);
  OI[i*4+0] = (x >> 5) & 0x3ff; OI[i*4+1] = (IA[i] << 7) >> 20; OI[i*4+2] = (x & ~0xff0u) | ((y << 4) & 0xff0u);
  OI[i*4+3] = (x >> (y & 15)) & ((1u << (IB[i+1] & 15)) - 1);
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectI(env.uav[1].data, per(4, (i) => {
    const x = IA[i], y = IB[i];
    return [(x >>> 5) & 0x3ff, (x << 7) >> 20, (x & ~0xff0) | ((y << 4) & 0xff0), (x >>> (y & 15)) & ((1 << (IB[i + 1] & 15)) - 1)];
  }), "OI");
});

kernel("i_bitcount", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  uint x = asuint(IA[i]);
  OI[i*8+0] = reversebits(x); OI[i*8+1] = countbits(x); OI[i*8+2] = firstbithigh(x); OI[i*8+3] = firstbitlow(x);
  OI[i*8+4] = firstbithigh(IA[i]);
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  const rev = (x) => {
    let r = 0;
    for (let b = 0; b < 32; b++) if (x & (1 << b)) r |= 1 << (31 - b);
    return r;
  };
  const pop = (x) => {
    let n = 0;
    for (let b = 0; b < 32; b++) if (x & (1 << b)) n++;
    return n;
  };
  const hi = (x) => (x === 0 ? -1 : 31 - Math.clz32(x));
  const lo = (x) => (x === 0 ? -1 : 31 - Math.clz32(x & -x));
  const shi = (x) => (x === 0 || x === -1 ? -1 : 31 - Math.clz32(x < 0 ? ~x : x));
  expectI(env.uav[1].data, per(8, (i) => [rev(IA[i]), pop(IA[i]), hi(IA[i]), lo(IA[i]), shi(IA[i])]), "OI");
});

kernel("conversions", `
Buffer<float> A : register(t0); Buffer<int> IA : register(t2);
RWBuffer<float> O : register(u0); RWBuffer<int> OI : register(u1);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float a = A[i]; int x = IA[i];
  OI[i*2+0] = (int)a; OI[i*2+1] = (uint)a;
  O[i*2+0] = (float)x; O[i*2+1] = (float)asuint(x);
}`, (k) => {
  const A = Float32Array.from(FA);
  [3e9, -3e9, NaN, -0.7, 5e9, -5.5, 2147483520, 4294967040].forEach((v, i) => (A[8 + i] = v));
  const env = { srv: [fbuf(A), null, ibuf(IA)], uav: [fbuf(new Float32Array(N * 2)), ibuf(new Int32Array(N * 2))] };
  k.dispatch(env, 1);
  const ftoi = (v) => (v !== v ? 0 : v >= 2147483647 ? 2147483647 : v <= -2147483648 ? -2147483648 : Math.trunc(v));
  const ftou = (v) => (v !== v || v <= 0 ? 0 : v >= 4294967295 ? -1 : Math.trunc(v) | 0);
  expectI(env.uav[1].data, per(2, (i) => [ftoi(A[i]), ftou(A[i])]), "OI");
  expectF(env.uav[0].data, per(2, (i) => [f32(IA[i]), f32(IA[i] >>> 0)]), 0, "O");
});

kernel("f16_conversions", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  OI[i*2+0] = f32tof16(A[i] * 1000); OI[i*2+1] = f32tof16(A[i] * 1e-6);
  O[i*2+0] = f16tof32(asuint(IA[i])); O[i*2+1] = f16tof32(f32tof16(Bv[i]));
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  const h16 = new Float16Array(1), u16 = new Uint16Array(h16.buffer);
  const fromH = (h) => ((u16[0] = h & 0xffff), h16[0]);
  // f32tof16 truncates toward zero (finite overflow -> max half), measured on NVIDIA and WARP
  const toH = (x) => {
    h16[0] = x;
    let h = u16[0];
    if (Math.abs(h16[0]) > Math.abs(x)) h = Number.isFinite(x) || x !== x ? h - 1 : h;
    return h;
  };
  expectI(env.uav[1].data, per(2, (i) => [toH(f32(FA[i] * 1000)), toH(f32(FA[i] * f32(1e-6)))]), "OI");
  expectF(env.uav[0].data, per(2, (i) => [fromH(IA[i]), fromH(toH(FB[i]))]), 0, "O");
  assert.equal(f32ToF16(65520), 0x7c00);
  assert.equal(f16ToF32(0x3c00), 1);
});

kernel("domains_bits", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float a = A[i];
  int v = a > 0 ? -1 : IA[i];
  uint u = asuint(a) ^ 0x80000000;
  OI[i*4+0] = v; O[i*4+0] = asfloat(v); O[i*4+1] = asfloat(u); OI[i*4+1] = asint(asfloat(u) * 2);
  OI[i*4+2] = asint(a) + 1;
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  const bits = new Float32Array(1), ib = new Int32Array(bits.buffer);
  const asf = (x) => ((ib[0] = x), bits[0]);
  const asi = (x) => ((bits[0] = x), ib[0]);
  expectI(env.uav[1].data, per(4, (i) => {
    const v = FA[i] > 0 ? -1 : IA[i];
    return [v, asi(f32(asf(asi(FA[i]) ^ 0x80000000) * 2)), (asi(FA[i]) + 1) | 0, undefined];
  }), "OI");
  // asfloat(-1) is a NaN: compare the stored bit patterns
  const outBits = new Int32Array(env.uav[0].data.buffer);
  expectI(outBits, per(4, (i) => [FA[i] > 0 ? -1 : IA[i], asi(FA[i]) ^ 0x80000000, undefined, undefined]), "O bits");
});

// ---------------------------------------------------------------------------------------------
// moves / flow control

kernel("movc_vector", `
Buffer<float4> V : register(t0); Buffer<float> A : register(t1); RWBuffer<float4> O4 : register(u0);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float4 r = A[i] > 0 ? V[i] : V[i+1].wzyx;
  O4[i] = r;
}`, (k) => {
  const V = new Float32Array((N + 1) * 4).map((_, j) => j * 0.5 - 7);
  const out = new Float32Array(N * 4);
  const env = { srv: [fbuf(V, 4), fbuf(FA)], uav: [fbuf(out, 4)] };
  k.dispatch(env, 1);
  expectF(out, per(4, (i) => (FA[i] > 0 ? [0, 1, 2, 3].map((c) => V[i * 4 + c]) : [3, 2, 1, 0].map((c) => V[(i + 1) * 4 + c]))), 0, "O4");
});

kernel("if_else_nested", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  int x = IA[i], y = IB[i];
  float r;
  [branch] if (x > y) {
    [branch] if (y & 1) r = A[i] * 2; else r = A[i] + 100;
  } else {
    [branch] if (x == 0) r = -1; else r = Bv[i];
  }
  O[i] = r;
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectF(env.uav[0].data, per(1, (i) => {
    const x = IA[i], y = IB[i];
    return [x > y ? (y & 1 ? f32(FA[i] * 2) : f32(FA[i] + 100)) : x === 0 ? -1 : FB[i]];
  }), 0, "O");
});

kernel("loop_break_continue", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  int x = IA[i] & 0xff, n = IB[i] & 15, s = 0;
  [loop] for (int k = 0; k < n; k++) {
    if (k == 3) continue;
    if (k * x > 700) break;
    s += k * x + 1;
  }
  OI[i] = s;
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectI(env.uav[1].data, per(1, (i) => {
    const x = IA[i] & 0xff, n = IB[i] & 15;
    let s = 0;
    for (let q = 0; q < n; q++) {
      if (q === 3) continue;
      if (q * x > 700) break;
      s += q * x + 1;
    }
    return [s];
  }), "OI");
});

kernel("switch_case", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float r;
  [forcecase] switch (IA[i] & 7) {
    case 0: r = 1; break;
    case 1: case 2: r = A[i] * 2; break;
    case 5: r = -1; break;
    default: r = 7 + Bv[i]; break;
  }
  O[i] = r;
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectF(env.uav[0].data, per(1, (i) => {
    const c = IA[i] & 7;
    return [c === 0 ? 1 : c === 1 || c === 2 ? f32(FA[i] * 2) : c === 5 ? -1 : f32(7 + FB[i])];
  }), 0, "O");
});

kernel("early_return", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  O[i] = -5;
  [branch] if (IA[i] < 0) return;
  float s = 0;
  [loop] for (int k = 0; k < 8; k++) { s += k; [branch] if (s > Bv[i] + 10) return; O[i] = s; }
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectF(env.uav[0].data, per(1, (i) => {
    if (IA[i] < 0) return [-5];
    let s = 0, o = -5;
    for (let q = 0; q < 8; q++) {
      s += q;
      if (s > f32(FB[i] + 10)) return [o];
      o = s;
    }
    return [o];
  }), 0, "O");
});

kernel("indexable_temp", HDR + `
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float t[8];
  [loop] for (int k = 0; k < 8; k++) t[k] = A[i + k] * k;
  int j = IB[i] & 7;
  t[j] += 1;
  O[i] = t[j] + t[(IB[i] + 3) & 7];
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  expectF(env.uav[0].data, per(1, (i) => {
    const t = [];
    for (let q = 0; q < 8; q++) t[q] = f32(FA[i + q] * q);
    const j = IB[i] & 7;
    t[j] = f32(t[j] + 1);
    return [f32(t[j] + t[(IB[i] + 3) & 7])];
  }), 0, "O");
});

kernel("immediate_cb", HDR + `
static const float K[6] = { 1.5, -2, 3.25, 100, -0.125, 7 };
static const int KI[4] = { -1, 0x7fffffff, 5, -100000 };
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  O[i] = K[asuint(IA[i]) % 6] * A[i];
  OI[i] = KI[IB[i] & 3];
}`, (k) => {
  const env = stdEnv();
  k.dispatch(env, 1);
  const K = [1.5, -2, 3.25, 100, -0.125, 7], KI = [-1, 0x7fffffff, 5, -100000];
  expectF(env.uav[0].data, per(1, (i) => [f32(K[(IA[i] >>> 0) % 6] * FA[i])]), 0, "O");
  expectI(env.uav[1].data, per(1, (i) => [KI[IB[i] & 3]]), "OI");
});

kernel("cb_dynamic_index", `
cbuffer P : register(b0) { float4 Pts[8]; int4 Ints[2]; };
Buffer<int> IB : register(t3); RWBuffer<float> O : register(u0); RWBuffer<int> OI : register(u1);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  O[i] = Pts[IB[i] & 7].y + Pts[(IB[i] + 1) & 7].w;
  OI[i] = Ints[IB[i] & 1].z;
}`, (k) => {
  const cb = new ArrayBuffer(160);
  const cf = new Float32Array(cb), ci = new Int32Array(cb);
  for (let j = 0; j < 32; j++) cf[j] = j * 1.25 - 3;
  ci.set([1, 2, -77, 4, 5, 6, 0x12345678, 8], 32);
  const env = { cb: [cb], srv: [null, null, null, ibuf(IB)], uav: [fbuf(new Float32Array(N)), ibuf(new Int32Array(N))] };
  k.dispatch(env, 1);
  expectF(env.uav[0].data, per(1, (i) => [f32(cf[(IB[i] & 7) * 4 + 1] + cf[((IB[i] + 1) & 7) * 4 + 3])]), 0, "O");
  expectI(env.uav[1].data, per(1, (i) => [(IB[i] & 1) ? 0x12345678 : -77]), "OI");
});

// ---------------------------------------------------------------------------------------------
// typed / raw / structured buffers

kernel("typed_formats", `
Buffer<float4> T4 : register(t0); Buffer<float> TH : register(t1); Buffer<float4> TU8 : register(t2);
Buffer<int2> TI2 : register(t3); Buffer<float4> TF1 : register(t4); Buffer<float2> TS16 : register(t5);
RWBuffer<float> O : register(u0); RWBuffer<int> OI : register(u1);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float4 a = T4[i], u = TU8[i], f = TF1[i]; float2 s = TS16[i];
  O[i*16+0] = a.x; O[i*16+1] = a.y; O[i*16+2] = a.z; O[i*16+3] = a.w;
  O[i*16+4] = TH[i]; O[i*16+5] = u.x; O[i*16+6] = u.w; O[i*16+7] = f.x; O[i*16+8] = f.y; O[i*16+9] = f.w;
  O[i*16+10] = s.x; O[i*16+11] = s.y; O[i*16+12] = T4[i + 1000].w; O[i*16+13] = TF1[i + 1000].w;
  int2 v = TI2[i]; OI[i*2+0] = v.x; OI[i*2+1] = v.y;
}`, (k) => {
  const T4 = new Float32Array(N * 4).map((_, j) => j * 0.75 - 9);
  const TH = new Uint16Array(N).map((_, j) => f32ToF16(j * 0.5 - 3.3));
  const TU8 = new Uint8Array(N * 4).map((_, j) => (j * 37) & 255);
  const TI2 = new Int32Array(N * 2).map((_, j) => j * 1000003 - 5e8);
  const TF1 = new Float32Array(N).map((_, j) => j - 31.5);
  const TS16 = new Int16Array(N * 2).map((_, j) => j * 1021 - 32768);
  const env = {
    srv: [fbuf(T4, 4), fbuf(TH, 1, "half"), fbuf(TU8, 4, "unorm8"), ibuf(TI2, 2), fbuf(TF1, 1), fbuf(TS16, 2, "snorm16")],
    uav: [fbuf(new Float32Array(N * 16)), ibuf(new Int32Array(N * 2))],
  };
  k.dispatch(env, 1);
  expectF(env.uav[0].data, per(16, (i) => [
    T4[i * 4], T4[i * 4 + 1], T4[i * 4 + 2], T4[i * 4 + 3], f16ToF32(TH[i]), f32(TU8[i * 4] / 255), f32(TU8[i * 4 + 3] / 255),
    TF1[i], 0, 1, Math.max(-1, f32(TS16[i * 2] / 32767)), Math.max(-1, f32(TS16[i * 2 + 1] / 32767)), 0, 0,
  ]), 0, "O");
  expectI(env.uav[1].data, Array.from(TI2), "OI");
});

kernel("rw_typed", `
RWBuffer<uint> U : register(u0); RWBuffer<float4> O4 : register(u1); RWBuffer<float> OH : register(u2); RWBuffer<float4> O8 : register(u3);
Buffer<float> A : register(t0);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  U[i] = U[i] * 3 + 1;
  O4[i] = float4(A[i], i, -A[i], 2);
  OH[i] = A[i] * 0.5;
  O8[i] = float4(A[i] * 0.1, 0.5, 2, -1);
}`, (k) => {
  const U = new Uint32Array(N).map((_, j) => j * 1000 + 7);
  const U0 = U.slice();
  const env = {
    srv: [fbuf(FA)],
    uav: [ubuf(U), fbuf(new Float32Array(N * 4), 4), fbuf(new Uint16Array(N), 1, "half"), fbuf(new Uint8Array(N * 4), 4, "unorm8")],
  };
  k.dispatch(env, 1);
  expectI(U, Array.from(U0, (v) => v * 3 + 1), "U");
  expectF(env.uav[1].data, per(4, (i) => [FA[i], i, -FA[i], 2]), 0, "O4");
  const h16 = new Float16Array(1), u16 = new Uint16Array(h16.buffer);
  expectI(env.uav[2].data, per(1, (i) => [((h16[0] = f32(FA[i] * 0.5)), u16[0])]), "OH");
  const un = (x) => Math.round(Math.min(1, Math.max(0, x)) * 255);
  expectI(env.uav[3].data, per(4, (i) => [un(f32(FA[i] * f32(0.1))), 128, 255, 0]), "O8");
});

kernel("raw_buffers", `
ByteAddressBuffer RB : register(t0); RWByteAddressBuffer WB : register(u0);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  uint4 v = RB.Load4(i * 16); uint2 w = RB.Load2(i * 8 + 4);
  WB.Store4(i * 32, v + 1); WB.Store2(i * 32 + 16, w);
  WB.Store(i * 32 + 24, asuint(asfloat(v.x) * 2)); WB.Store(i * 32 + 28, RB.Load(i * 4 + (1 << 20)));
}`, (k) => {
  const R = new Uint32Array(N * 4 + 4).map((_, j) => Math.imul(j + 1, 0x01000193) >>> 0);
  const W = new Uint32Array(N * 8).fill(0xdeadbeef);
  const env = { srv: [{ kind: "raw", data: R }], uav: [{ kind: "raw", data: W }] };
  k.dispatch(env, 1);
  const bits = new Float32Array(1), ub = new Uint32Array(bits.buffer);
  const dbl = (u) => ((ub[0] = u), (bits[0] = bits[0] * 2), ub[0]);
  expectI(W, per(8, (i) => [R[i * 4] + 1, R[i * 4 + 1] + 1, R[i * 4 + 2] + 1, R[i * 4 + 3] + 1, R[i * 2 + 1], R[i * 2 + 2], dbl(R[i * 4]), 0]), "W");
});

kernel("structured_buffers", `
struct P { float3 pos; uint id; float2 uv; };
StructuredBuffer<P> SB : register(t0); RWStructuredBuffer<P> SO : register(u0);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  P p = SB[i]; P q;
  q.pos = p.pos * 2; q.id = p.id + 1; q.uv = p.uv.yx;
  SO[i] = q;
}`, (k) => {
  const S = new ArrayBuffer(N * 24), sf = new Float32Array(S), si = new Uint32Array(S);
  for (let i = 0; i < N; i++) {
    sf.set([i * 1.5, -i, i * 0.25], i * 6);
    si[i * 6 + 3] = i * 77 + 3;
    sf.set([i * 0.01, 1 - i * 0.02], i * 6 + 4);
  }
  const D = new ArrayBuffer(N * 24);
  const env = { srv: [{ kind: "structured", stride: 24, data: S }], uav: [{ kind: "structured", stride: 24, data: D }] };
  k.dispatch(env, 1);
  const df = new Float32Array(D), di = new Uint32Array(D);
  for (let i = 0; i < N; i++) {
    expectF(df.subarray(i * 6, i * 6 + 3), [f32(i * 3), f32(-i * 2), f32(i * 0.5)], 0, "pos");
    assert.equal(di[i * 6 + 3], i * 77 + 4);
    expectF(df.subarray(i * 6 + 4, i * 6 + 6), [sf[i * 6 + 5], sf[i * 6 + 4]], 0, "uv");
  }
});

kernel("bufinfo", `
Buffer<float> A : register(t0); ByteAddressBuffer RB : register(t1); StructuredBuffer<float3> SB : register(t2);
RWBuffer<uint> U : register(u0); RWStructuredBuffer<uint2> SU : register(u1); RWBuffer<int> OI : register(u2);
[numthreads(1,1,1)] void main() {
  uint a, b, c, s, d, e, s2;
  A.GetDimensions(a); RB.GetDimensions(b); SB.GetDimensions(c, s); U.GetDimensions(d); SU.GetDimensions(e, s2);
  OI[0] = a; OI[1] = b; OI[2] = c; OI[3] = s; OI[4] = d; OI[5] = e; OI[6] = s2;
}`, (k) => {
  const env = {
    srv: [fbuf(new Float32Array(37)), { kind: "raw", data: new Uint32Array(25) }, { kind: "structured", stride: 12, data: new Uint32Array(30) }],
    uav: [ubuf(new Uint32Array(11)), { kind: "structured", stride: 8, data: new Uint32Array(14) }, ibuf(new Int32Array(8))],
  };
  k.dispatch(env, 1);
  expectI(env.uav[2].data, [37, 100, 10, 12, 11, 7, 8], "OI");
});

// ---------------------------------------------------------------------------------------------
// textures

function makeTex(dim, w, h, depthOrLayers, comps, fn, mips = 1) {
  const levels = [];
  for (let l = 0; l < mips; l++) {
    const lw = Math.max(1, w >> l), lh = Math.max(1, h >> l);
    const ld = dim === "3d" ? Math.max(1, depthOrLayers >> l) : depthOrLayers;
    const data = new Float32Array(lw * lh * ld * comps);
    for (let z = 0; z < ld; z++) for (let y = 0; y < lh; y++) for (let x = 0; x < lw; x++) for (let c = 0; c < comps; c++) {
      data[((z * lh + y) * lw + x) * comps + c] = fn(x, y, z, c, l);
    }
    levels.push(data);
  }
  return { kind: "texture", dim, width: w, height: h, depth: dim === "3d" ? depthOrLayers : 1, layers: dim === "3d" ? 1 : depthOrLayers, components: comps, format: "float", mips: levels };
}

// independent bilinear reference for 2D textures
function refSample2D(tex, u, v, lod, mode, layer = 0) {
  const sampleLevel = (l) => {
    const w = Math.max(1, tex.width >> l), h = Math.max(1, tex.height >> l), C = tex.components;
    const d = tex.mips[l];
    const wrap = (i, n) => (mode === "clamp" ? Math.min(n - 1, Math.max(0, i)) : ((i % n) + n) % n);
    const fx = u * w - 0.5, fy = v * h - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), ax = fx - x0, ay = fy - y0;
    const out = [0, 0, 0, 0];
    for (const [dx, dy, wt] of [[0, 0, (1 - ax) * (1 - ay)], [1, 0, ax * (1 - ay)], [0, 1, (1 - ax) * ay], [1, 1, ax * ay]]) {
      const x = wrap(x0 + dx, w), y = wrap(y0 + dy, h);
      for (let c = 0; c < 4; c++) out[c] += wt * (c < C ? d[((layer * h + y) * w + x) * C + c] : c === 3 ? 1 : 0);
    }
    return out;
  };
  const l = Math.min(Math.max(lod, 0), tex.mips.length - 1);
  const l0 = Math.floor(l), f = l - l0;
  const a = sampleLevel(l0);
  if (f === 0) return a;
  const b = sampleLevel(l0 + 1);
  return a.map((x, c) => x + (b[c] - x) * f);
}

kernel("tex2d_sample_level", `
Texture2D<float4> T : register(t0); SamplerState SW : register(s0); SamplerState SC : register(s1);
Buffer<float> A : register(t1); RWBuffer<float4> O4 : register(u0);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  float2 uv = float2(A[i] * 0.37, A[i + 1] * 0.21);
  float lod = frac(abs(A[i + 2])) * 2.5;
  O4[i * 2] = T.SampleLevel(SW, uv, lod);
  O4[i * 2 + 1] = T.SampleLevel(SC, uv, 0);
}`, (k) => {
  const tex = makeTex("2d", 8, 4, 1, 4, (x, y, z, c, l) => (x * 3 + y * 7 + c * 0.5 + 1) * (l + 1), 3);
  const out = new Float32Array(N * 8);
  const env = { srv: [tex, fbuf(FA)], uav: [fbuf(out, 4)], sampler: [{ address: "wrap" }, { address: "clamp" }] };
  k.dispatch(env, 1);
  expectF(out, per(8, (i) => {
    const u = f32(FA[i] * f32(0.37)), v = f32(FA[i + 1] * f32(0.21));
    const lod = f32(f32(Math.abs(FA[i + 2]) - Math.floor(Math.abs(FA[i + 2]))) * 2.5);
    return [...refSample2D(tex, u, v, lod, "wrap"), ...refSample2D(tex, u, v, 0, "clamp")];
  }), 1e-5, "O4");
});

kernel("tex3d_point_offsets", `
Texture3D<float> T : register(t0); SamplerState S : register(s0); RWBuffer<float> O : register(u0);
[numthreads(4,4,4)] void main(uint3 t : SV_DispatchThreadID) {
  float3 uvw = (float3(t) + 0.5) / float3(4, 4, 4);
  uint idx = (t.z * 4 + t.y) * 4 + t.x;
  O[idx * 2] = T.SampleLevel(S, uvw, 0);
  O[idx * 2 + 1] = T.SampleLevel(S, uvw, 0, int3(1, 0, -1));
}`, (k) => {
  const tex = makeTex("3d", 4, 4, 4, 1, (x, y, z) => x + y * 10 + z * 100);
  const out = new Float32Array(128);
  const env = { srv: [tex], uav: [fbuf(out)], sampler: [{ filter: "point", address: "clamp" }] };
  k.dispatch(env, 1);
  const exp = [];
  for (let z = 0; z < 4; z++) for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const idx = (z * 4 + y) * 4 + x;
    exp[idx * 2] = x + y * 10 + z * 100;
    exp[idx * 2 + 1] = Math.min(3, x + 1) + y * 10 + Math.max(0, z - 1) * 100;
  }
  expectF(out, exp, 0, "O");
});

kernel("tex_load_resinfo", `
Texture2D<float4> T : register(t0); RWBuffer<float4> O4 : register(u0); RWBuffer<uint> OU : register(u1);
[numthreads(4,2,1)] void main(uint3 t : SV_DispatchThreadID) {
  uint idx = t.y * 4 + t.x;
  O4[idx * 3] = T.Load(int3(t.x, t.y, 0));
  O4[idx * 3 + 1] = T.Load(int3(t.x >> 1, t.y >> 1, 1), int2(1, 0));
  O4[idx * 3 + 2] = T.Load(int3(t.x + 100, t.y, 0));
  uint w, h, n; T.GetDimensions(1, w, h, n);
  OU[idx * 3] = w; OU[idx * 3 + 1] = h; OU[idx * 3 + 2] = n;
}`, (k) => {
  const tex = makeTex("2d", 4, 2, 1, 4, (x, y, z, c, l) => x + y * 10 + c * 100 + l * 1000, 2);
  const out = new Float32Array(8 * 12);
  const ou = new Uint32Array(24);
  const env = { srv: [tex], uav: [fbuf(out, 4), ubuf(ou)] };
  k.dispatch(env, 1);
  const exp = [];
  for (let y = 0; y < 2; y++) for (let x = 0; x < 4; x++) {
    const idx = y * 4 + x;
    for (let c = 0; c < 4; c++) {
      exp[idx * 12 + c] = x + y * 10 + c * 100;
      const lx = (x >> 1) + 1, ly = y >> 1;
      exp[idx * 12 + 4 + c] = lx < 2 && ly < 1 ? lx + ly * 10 + c * 100 + 1000 : 0;
      exp[idx * 12 + 8 + c] = 0;
    }
  }
  expectF(out, exp, 0, "O4");
  expectI(ou, per(3, () => [2, 1, 2]).slice(0, 24), "OU");
});

kernel("tex2darray_gather_cmp", `
Texture2DArray<float4> TA : register(t0); Texture2D<float4> T : register(t1); Texture2D<float> D : register(t2);
SamplerState S : register(s0); SamplerComparisonState SCmp : register(s1);
RWBuffer<float4> O4 : register(u0);
[numthreads(4,4,1)] void main(uint3 t : SV_DispatchThreadID) {
  uint idx = t.y * 4 + t.x;
  float2 uv = (float2(t.xy) + 0.5) / 4;
  O4[idx * 4 + 0] = TA.SampleLevel(S, float3(uv, t.x & 1), 0);
  O4[idx * 4 + 1] = T.GatherRed(S, uv + 0.125);
  O4[idx * 4 + 2] = T.GatherGreen(S, uv + 0.125);
  O4[idx * 4 + 3] = D.SampleCmpLevelZero(SCmp, uv, 0.5).xxxx;
}`, (k) => {
  const ta = makeTex("2darray", 4, 4, 2, 4, (x, y, z, c) => x + y * 4 + z * 100 + c * 1000);
  const t2 = makeTex("2d", 4, 4, 1, 4, (x, y, z, c) => (c === 0 ? x + y * 4 : -(x + y * 4)));
  const dt = makeTex("2d", 4, 4, 1, 1, (x, y) => (x + y) / 6);
  const out = new Float32Array(16 * 16);
  const env = {
    srv: [ta, t2, dt],
    uav: [fbuf(out, 4)],
    sampler: [{ filter: "point", address: "clamp" }, { filter: "point", address: "clamp", compare: "less" }],
  };
  k.dispatch(env, 1);
  const exp = [];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    const idx = y * 4 + x, z = x & 1;
    for (let c = 0; c < 4; c++) exp[idx * 16 + c] = x + y * 4 + z * 100 + c * 1000;
    // gather footprint at uv + 1/8: texel (x, y) .. (x+1, y+1); order (x0,y1),(x1,y1),(x1,y0),(x0,y0)
    const cx = (i) => Math.min(3, i), g = (xx, yy) => cx(xx) + cx(yy) * 4;
    const quad = [g(x, y + 1), g(x + 1, y + 1), g(x + 1, y), g(x, y)];
    quad.forEach((v, j) => {
      exp[idx * 16 + 4 + j] = v;
      exp[idx * 16 + 8 + j] = -v;
    });
    for (let c = 0; c < 4; c++) exp[idx * 16 + 12 + c] = 0.5 < f32((x + y) / 6) ? 1 : 0;
  }
  expectF(out, exp, 0, "O4");
});

kernel("rwtexture2d", `
RWTexture2D<float4> RT : register(u0); RWTexture2D<float> RF : register(u1);
[numthreads(4,4,1)] void main(uint3 t : SV_DispatchThreadID) {
  RT[t.xy] = float4(t.x, t.y, 0.5, 1);
  RF[t.xy] = RF[t.xy] * 2 + 1;
}`, (k) => {
  const rt = makeTex("2d", 4, 4, 1, 4, () => 0);
  const rf = makeTex("2d", 4, 4, 1, 1, (x, y) => x * 4 + y);
  k.dispatch({ uav: [rt, rf] }, 1);
  const e1 = [], e2 = [];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
    e1.push(x, y, 0.5, 1);
    e2.push((x * 4 + y) * 2 + 1);
  }
  expectF(rt.mips[0], e1, 0, "RT");
  expectF(rf.mips[0], e2, 0, "RF");
});

// ---------------------------------------------------------------------------------------------
// atomics

kernel("atomics_raw", `
RWByteAddressBuffer WB : register(u0); Buffer<int> IA : register(t2);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  uint x = asuint(IA[i]);
  WB.InterlockedAdd(0, 1);
  uint old; WB.InterlockedAdd(4, i, old); WB.Store(256 + i * 4, old);
  WB.InterlockedMax(8, x); WB.InterlockedMin(12, x); WB.InterlockedAnd(16, x | 0x0f0f0f0f);
  WB.InterlockedOr(20, x & 0x1111); WB.InterlockedXor(24, x);
  WB.InterlockedCompareStore(28, 0, i + 1);
  uint ex; WB.InterlockedExchange(32, i, ex); WB.Store(512 + i * 4, ex);
  uint ce; WB.InterlockedCompareExchange(36, i, i + 1, ce); WB.Store(768 + i * 4, ce);
}`, (k) => {
  const W = new Uint32Array(256 + 64);
  W[3] = 0xffffffff;
  W[4] = 0xffffffff;
  const env = { srv: [null, null, ibuf(IA)], uav: [{ kind: "raw", data: W }] };
  k.dispatch(env, 1);
  let max = 0, min = 0xffffffff, and = 0xffffffff, or = 0, xor = 0;
  for (let i = 0; i < N; i++) {
    const x = IA[i] >>> 0;
    max = Math.max(max, x);
    min = Math.min(min, x);
    and &= x | 0x0f0f0f0f;
    or |= x & 0x1111;
    xor ^= x;
  }
  expectI(W, [64, 2016, max, min, and, or, xor, 1, 63, 64], "W");
  // sequential execution: thread i observes the sum of earlier threads
  expectI(W.subarray(64, 128), per(1, (i) => [(i * (i - 1)) / 2]), "old");
  expectI(W.subarray(128, 192), per(1, (i) => [i === 0 ? 0 : i - 1]), "exchange");
  expectI(W.subarray(192, 256), per(1, (i) => [i]), "cmpxchg");
});

kernel("atomics_typed", `
RWBuffer<int> AI : register(u0); RWBuffer<uint> AU : register(u1); Buffer<int> IA : register(t2);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  int x = IA[i];
  InterlockedMin(AI[0], x); InterlockedMax(AI[1], x);
  InterlockedMin(AU[0], asuint(x)); InterlockedMax(AU[1], asuint(x));
  uint old; InterlockedCompareExchange(AU[2], i, i + 1, old); AU[8 + i] = old;
  int prev; InterlockedAdd(AI[2], 3, prev); AI[8 + i] = prev;
}`, (k) => {
  const AI = new Int32Array(80), AU = new Uint32Array(80);
  AU[0] = 0xffffffff;
  const env = { srv: [null, null, ibuf(IA)], uav: [ibuf(AI), ubuf(AU)] };
  k.dispatch(env, 1);
  const xs = Array.from(IA.subarray(0, N));
  expectI(AI, [Math.min(0, ...xs), Math.max(0, ...xs), 192], "AI");
  expectI(AU, [Math.min(...xs.map((v) => v >>> 0)), Math.max(...xs.map((v) => v >>> 0)), 64], "AU");
  expectI(AU.subarray(8, 72), per(1, (i) => [i]), "AU old");
  expectI(AI.subarray(8, 72), per(1, (i) => [3 * i]), "AI prev");
});

kernel("append_consume", `
AppendStructuredBuffer<uint> AP : register(u0); ConsumeStructuredBuffer<uint> CS : register(u1);
[numthreads(64,1,1)] void main(uint i : SV_DispatchThreadID) {
  uint v = CS.Consume();
  AP.Append(v * 2 + i);
}`, (k) => {
  const src = new Uint32Array(N).map((_, j) => j * 5 + 1);
  const ap = { kind: "structured", stride: 4, data: new Uint32Array(N), counter: 0 };
  const cs = { kind: "structured", stride: 4, data: src, counter: N };
  k.dispatch({ uav: [ap, cs] }, 1);
  assert.equal(ap.counter, N);
  assert.equal(cs.counter, 0);
  expectI(ap.data, per(1, (i) => [src[N - 1 - i] * 2 + i]), "append");
});

// ---------------------------------------------------------------------------------------------
// groupshared memory / barriers / thread ids

kernel("groupshared_phases", `
Buffer<float> A : register(t0); RWBuffer<float> O : register(u0); RWBuffer<int> OI : register(u1);
groupshared float sm[64]; groupshared uint total; groupshared int big;
[numthreads(64,1,1)] void main(uint gi : SV_GroupIndex, uint3 t : SV_DispatchThreadID, uint3 g : SV_GroupID) {
  sm[gi] = A[t.x];
  if (gi == 0) { total = 0; big = -100; }
  GroupMemoryBarrierWithGroupSync();
  float nb = sm[(gi + 1) & 63] + sm[(gi + 63) & 63];
  InterlockedAdd(total, gi + g.x);
  InterlockedMax(big, (int)(A[t.x] * 10));
  GroupMemoryBarrierWithGroupSync();
  [unroll] for (uint s = 32; s > 0; s >>= 1) {
    if (gi < s) sm[gi] += sm[gi + s];
    GroupMemoryBarrierWithGroupSync();
  }
  O[t.x * 2] = nb; O[t.x * 2 + 1] = sm[0];
  OI[t.x * 2] = total; OI[t.x * 2 + 1] = big;
}`, (k) => {
  assert.equal(k.mode, "phases");
  const A = new Float32Array(256).map((_, j) => f32(Math.sin(j) * 4));
  const env = { srv: [fbuf(A)], uav: [fbuf(new Float32Array(512)), ibuf(new Int32Array(512))] };
  k.dispatch(env, 4);
  const exp = [], expI = [];
  for (let g = 0; g < 4; g++) {
    const sm = Array.from(A.subarray(g * 64, g * 64 + 64));
    let big = -100;
    for (const v of sm) big = Math.max(big, Math.trunc(f32(v * 10)));
    const nb = sm.map((_, gi) => f32(sm[(gi + 1) & 63] + sm[(gi + 63) & 63]));
    for (let s = 32; s > 0; s >>= 1) for (let gi = 0; gi < s; gi++) sm[gi] = f32(sm[gi] + sm[gi + s]);
    for (let gi = 0; gi < 64; gi++) {
      exp.push(nb[gi], sm[0]);
      expI.push(2016 + 64 * g, big);
    }
  }
  expectF(env.uav[0].data, exp, 0, "O");
  expectI(env.uav[1].data, expI, "OI");
  // group ranges compose
  const env2 = { srv: [fbuf(A)], uav: [fbuf(new Float32Array(512)), ibuf(new Int32Array(512))] };
  k.runGroups(env2, [4, 1, 1], 0, 1);
  k.runGroups(env2, [4, 1, 1], 1, 3);
  expectF(env2.uav[0].data, exp, 0, "O(groups)");
});

kernel("groupshared_loop_barrier", `
Buffer<float> A : register(t0); RWBuffer<float> O : register(u0);
groupshared float sm[64];
[numthreads(64,1,1)] void main(uint gi : SV_GroupIndex, uint3 t : SV_DispatchThreadID) {
  sm[gi] = A[t.x];
  GroupMemoryBarrierWithGroupSync();
  [loop] for (uint s = 32; s > 0; s >>= 1) {
    if (gi < s) sm[gi] += sm[gi + s];
    GroupMemoryBarrierWithGroupSync();
  }
  O[t.x] = sm[0] + gi;
}`, (k) => {
  assert.equal(k.mode, "generator");
  const A = new Float32Array(128).map((_, j) => f32(Math.cos(j) * 3));
  const env = { srv: [fbuf(A)], uav: [fbuf(new Float32Array(128))] };
  k.dispatch(env, 2);
  const exp = [];
  for (let g = 0; g < 2; g++) {
    const sm = Array.from(A.subarray(g * 64, g * 64 + 64));
    for (let s = 32; s > 0; s >>= 1) for (let gi = 0; gi < s; gi++) sm[gi] = f32(sm[gi] + sm[gi + s]);
    for (let gi = 0; gi < 64; gi++) exp.push(f32(sm[0] + gi));
  }
  expectF(env.uav[0].data, exp, 0, "O");
});

kernel("thread_ids_3d", `
RWBuffer<int> OI : register(u0);
[numthreads(4,2,2)] void main(uint3 t : SV_DispatchThreadID, uint3 g : SV_GroupID, uint3 gt : SV_GroupThreadID, uint gi : SV_GroupIndex) {
  uint idx = (t.z * 6 + t.y) * 8 + t.x;
  OI[idx * 4 + 0] = gi; OI[idx * 4 + 1] = g.x + g.y * 10 + g.z * 100;
  OI[idx * 4 + 2] = gt.x + gt.y * 10 + gt.z * 100; OI[idx * 4 + 3] = t.x + t.y * 10 + t.z * 100;
}`, (k) => {
  assert.equal(k.mode, "threads");
  const exp = [];
  for (let z = 0; z < 4; z++) for (let y = 0; y < 6; y++) for (let x = 0; x < 8; x++) {
    const idx = (z * 6 + y) * 8 + x;
    const gx = x >> 2, gy = y >> 1, gz = z >> 1, lx = x & 3, ly = y & 1, lz = z & 1;
    exp[idx * 4] = (lz * 2 + ly) * 4 + lx;
    exp[idx * 4 + 1] = gx + gy * 10 + gz * 100;
    exp[idx * 4 + 2] = lx + ly * 10 + lz * 100;
    exp[idx * 4 + 3] = x + y * 10 + z * 100;
  }
  const out = new Int32Array(192 * 4);
  k.dispatch({ uav: [ibuf(out)] }, 2, 3, 2);
  expectI(out, exp, "OI");
  const out2 = new Int32Array(192 * 4);
  for (let g = 0; g < 12; g++) k.runGroups({ uav: [ibuf(out2)] }, [2, 3, 2], g, 1);
  expectI(out2, exp, "OI(groups)");
  const out3 = new Int32Array(192 * 4);
  k.runThreads({ uav: [ibuf(out3)] }, [2, 3, 2], 0, 100);
  k.runThreads({ uav: [ibuf(out3)] }, [2, 3, 2], 100, 92);
  expectI(out3, exp, "OI(threads)");
});

kernel("niagara_like_random", `
cbuffer G : register(b0) { uint seed; uint count; float scale; float pad; };
RWBuffer<float> O : register(u0); RWBuffer<uint> OU : register(u1);
[numthreads(64,1,1)] void main(uint3 t : SV_DispatchThreadID) {
  if (t.x >= count) return;
  uint s = t.x * 1664525u + seed;
  s ^= s >> 16; s *= 0x7feb352du; s ^= s >> 15; s *= 0x846ca68bu; s ^= s >> 16;
  O[t.x] = (s & 0xffffff) / 16777216.0 * scale;
  OU[t.x] = s;
}`, (k) => {
  const cb = new ArrayBuffer(16);
  new Uint32Array(cb).set([12345, 200]);
  new Float32Array(cb)[2] = 3;
  const out = new Float32Array(256).fill(-1), ou = new Uint32Array(256);
  k.dispatch({ cb: [cb], uav: [fbuf(out), ubuf(ou)] }, 4);
  const expF = [], expU = [];
  for (let i = 0; i < 256; i++) {
    if (i >= 200) {
      expF.push(-1);
      expU.push(0);
      continue;
    }
    let s = (Math.imul(i, 1664525) + 12345) >>> 0;
    s = (s ^ (s >>> 16)) >>> 0;
    s = Math.imul(s, 0x7feb352d) >>> 0;
    s = (s ^ (s >>> 15)) >>> 0;
    s = Math.imul(s, 0x846ca68b) >>> 0;
    s = (s ^ (s >>> 16)) >>> 0;
    expU.push(s);
    expF.push(f32(f32((s & 0xffffff) / 16777216) * 3));
  }
  expectF(out, expF, 1e-7, "O");
  expectI(ou, expU, "OU");
});

const ALL_KERNELS = KERNELS.length;

// ---------------------------------------------------------------------------------------------
// hand-assembled program: ops HLSL cs_5_0 cannot express (swapc, uaddc, usubb, umul/imul hi)

function assembleSynthetic() {
  const T = [];
  const op = (code, len, extra = 0) => code | (len << 24) | extra;
  const tempMask = (r, mask) => [2 | (mask << 4) | (1 << 20), r];
  const tempSwz = (r, s) => [2 | (1 << 2) | (s[0] << 4) | (s[1] << 6) | (s[2] << 8) | (s[3] << 10) | (1 << 20), r];
  const sw = (r, c) => tempSwz(r, [c, c, c, c]);
  const tid = [2 | (2 << 2) | (32 << 12)]; // vThreadID.x (select_1)
  const lit = (v) => [1 | (4 << 12), v >>> 0];
  const res = (type, n, swz = 0xe4) => [2 | (1 << 2) | (swz << 4) | (type << 12) | (1 << 20), n];
  const ins = (code, ...ops) => {
    const flat = ops.flat();
    T.push(op(code, flat.length + 1), ...flat);
  };
  T.push(op(88, 4, 1 << 11), (7 << 12) | (1 << 20), 0, 0x3333); // dcl_resource_buffer (sint,...) t0
  T.push(op(156, 4, 1 << 11), (30 << 12) | (1 << 20), 0, 0x3333); // dcl_uav_typed_buffer (sint,...) u0
  T.push(op(95, 2), 2 | (1 << 4) | (32 << 12)); // dcl_input vThreadID.x
  T.push(op(104, 2), 4); // dcl_temps 4
  T.push(op(155, 4), 64, 1, 1); // dcl_thread_group 64, 1, 1
  const X = 1, Y = 2, Z = 4, W = 8;
  ins(41, tempMask(0, X), tid, lit(1)); // ishl r0.x, vThreadID.x, l(1)
  ins(30, tempMask(0, Y), sw(0, 0), lit(1)); // iadd r0.y, r0.xxxx, l(1)
  ins(45, tempMask(1, X), sw(0, 0), res(7, 0)); // ld r1.x, r0.xxxx, t0.xyzw
  ins(45, tempMask(1, Y), sw(0, 1), res(7, 0, 0xe1)); // ld r1.y, r0.yyyy, t0.yxzw
  const a = sw(1, 0), b = sw(1, 1);
  ins(81, tempMask(2, X), tempMask(2, Y), a, b); // umul r2.x (hi), r2.y (lo)
  ins(38, tempMask(2, Z), tempMask(2, W), a, b); // imul r2.z (hi), r2.w (lo)
  ins(132, tempMask(3, X), tempMask(3, Y), a, b); // uaddc r3.x (sum), r3.y (carry)
  ins(133, tempMask(3, Z), tempMask(3, W), a, b); // usubb r3.z (diff), r3.w (borrow)
  ins(142, tempMask(0, Z), tempMask(0, W), b, a, b); // swapc r0.z, r0.w, cond = b
  ins(78, tempMask(1, Z), tempMask(1, W), a, b); // udiv r1.z (quot), r1.w (rem)
  const outs = [sw(2, 0), sw(2, 1), sw(2, 2), sw(2, 3), sw(3, 0), sw(3, 1), sw(3, 2), sw(3, 3), sw(0, 2), sw(0, 3), sw(1, 2), sw(1, 3)];
  outs.forEach((src, k) => {
    if (k === 11) {
      ins(1, tempMask(0, X), tid, lit(1)); // and r0.x, vThreadID.x, l(1)
      ins(63 | (1 << 18), [2 | (2 << 2) | (1 << 20), 0]); // retc_nz r0.x  (odd threads skip slot 11)
    }
    ins(35, tempMask(0, X), tid, lit(12), lit(k)); // imad r0.x, vThreadID.x, l(12), l(k)
    ins(164, [2 | (0xf << 4) | (30 << 12) | (1 << 20), 0], sw(0, 0), src); // store_uav_typed u0.xyzw, r0.xxxx, src
  });
  T.push(op(62, 1)); // ret
  const tokens = new Uint32Array([0x00050050, T.length + 2, ...T]);
  return buildDxbc([{ fourcc: "SHEX", data: tokens }]);
}

// ---------------------------------------------------------------------------------------------
// run

function section(name, fn) {
  try {
    fn();
    passes++;
    console.log(`ok   ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}: ${e.stack ?? e}`);
  }
}

// 1. UE cooked probe shader: container + UE optional data + disassembly parity
section("probe: UE shader code + disassembly parity", () => {
  const bin = readFileSync(join(FIX, "probe_sm5.bin"));
  const ue = parseUEShaderCode(bin);
  assert.deepEqual(ue.uniformBufferNames, ["", "FNiagaraGlobalParameters", "FNiagaraOwnerParameters", "FNiagaraEmitterParameters"]);
  assert.deepEqual(ue.resourceCounts, { flags: 1, samplers: 0, srvs: 3, cbs: 4, uavs: 3 });
  assert.equal(findDxbc(bin).offset, 40);
  const ref = readFileSync(join(FIX, "probe_sm5.txt"), "latin1");
  assert.equal(disassemble(ue.dxbc), ref);
  if (d3d) assert.equal(d3d.disasm(ue.dxbc), ref);
});

// 2. compiled kernels: disassembly parity + semantics
const counts = { kernels: 0, parity: 0 };
for (const K of KERNELS) {
  section(`kernel ${K.name}`, () => {
    const { bytes, disasm } = compiled(K.name, K.hlsl);
    const prog = decodeDxbc(bytes);
    for (const ins of prog.instructions) coverage.add(ins.name);
    assert.equal(disassemble(prog), disasm, "disassembly parity");
    counts.parity++;
    const k = compileKernel(prog);
    K.run(k, prog);
    counts.kernels++;
  });
}

section("synthetic: swapc / uaddc / usubb / umul / imul / udiv", () => {
  const prog = decodeDxbc(assembleSynthetic());
  const k = compileKernel(prog);
  const pairs = [[7, 3], [-1, -1], [0x80000000, 2], [12345678, -9], [5, 0], [-7, 3], [0xffffffff, 1], [100, 100]];
  const src = new Int32Array(N * 2);
  for (let i = 0; i < N; i++) {
    const p = pairs[i % pairs.length];
    src[i * 2] = p[0] | 0;
    src[i * 2 + 1] = (p[1] + i) | 0;
  }
  const out = new Int32Array(N * 12);
  k.dispatch({ srv: [ibuf(src)], uav: [ibuf(out)] }, 1);
  expectI(out, per(12, (i) => {
    const a = src[i * 2], b = src[i * 2 + 1];
    const up = BigInt(a >>> 0) * BigInt(b >>> 0), sp = BigInt(a) * BigInt(b);
    return [
      Number(BigInt.asIntN(32, up >> 32n)), Number(BigInt.asIntN(32, up)),
      Number(BigInt.asIntN(32, sp >> 32n)), Number(BigInt.asIntN(32, sp)),
      (a + b) | 0, (a >>> 0) + (b >>> 0) > 0xffffffff ? 1 : 0,
      (a - b) | 0, (a >>> 0) < (b >>> 0) ? 1 : 0,
      b !== 0 ? b : a, b !== 0 ? a : b,
      b ? Math.floor((a >>> 0) / (b >>> 0)) | 0 : -1, i & 1 ? 0 : b ? ((a >>> 0) % (b >>> 0)) | 0 : -1,
    ];
  }), "synthetic");
  for (const ins of prog.instructions) coverage.add(ins.name);
  if (d3d) assert.equal(disassemble(prog), d3d.disasm(assembleSynthetic()), "synthetic disassembly parity");
});

// 3. op-family coverage across all kernels
section("opcode coverage", () => {
  const need = [
    "add", "mul", "div", "mad", "min", "max", "sqrt", "rsq", "rcp", "exp", "log", "sincos", "frc", "round_ne",
    "round_ni", "round_pi", "round_z", "dp2", "dp3", "dp4", "lt", "ge", "eq", "ne", "iadd", "imul", "imad",
    "ineg", "ieq", "ine", "ilt", "ige", "imin", "imax", "ult", "uge", "umin", "umax", "udiv", "and", "or", "xor",
    "not", "ishl", "ishr", "ushr", "ubfe", "ibfe", "bfi", "bfrev", "countbits", "firstbit_hi", "firstbit_lo",
    "firstbit_shi", "ftoi", "ftou", "itof", "utof", "f32tof16", "f16tof32", "mov", "movc", "swapc", "uaddc",
    "usubb", "umul", "if", "else", "endif", "loop", "endloop", "break", "breakc", "continue", "switch", "case",
    "default", "endswitch", "ret", "retc", "ld", "ld_uav_typed", "store_uav_typed", "ld_raw", "store_raw",
    "ld_structured", "store_structured", "bufinfo", "resinfo", "sample_l", "sample_c_lz", "gather4",
    "atomic_iadd", "atomic_umax", "atomic_umin", "atomic_and", "atomic_or", "atomic_xor", "atomic_cmp_store",
    "atomic_imin", "atomic_imax", "imm_atomic_iadd", "imm_atomic_exch", "imm_atomic_cmp_exch",
    "imm_atomic_alloc", "imm_atomic_consume", "sync", "dcl_tgsm_structured", "dcl_tgsm_raw",
    "dcl_indexableTemp", "customdata",
  ];
  const missing = need.filter((n) => !coverage.has(n));
  assert.deepEqual(missing, [], `ops not exercised: ${missing.join(", ")}`);
});

// 4. cooked Niagara shader corpus (when dumped and d3dcompiler is present)
section("niagara shader corpus parity", () => {
  const dir = process.env.NIAGARA_DXBC_DIR ?? "C:/Users/11111/project/3a_games/wukong-all/extract/artifacts/vfx2/shaders";
  if (!d3d || !existsSync(dir)) {
    console.log("     (skipped: no d3dcompiler or no shader dump)");
    return;
  }
  const limit = Number(process.env.NIAGARA_DXBC_LIMIT ?? 300);
  const files = readdirSync(dir).filter((f) => f.endsWith(".dxbc")).slice(0, limit);
  let same = 0, dxil = 0;
  const bad = [];
  for (const f of files) {
    const b = readFileSync(join(dir, f));
    const loc = findDxbc(b);
    if (!loc) continue;
    const dx = b.subarray(loc.offset, loc.offset + loc.size);
    let ref;
    try {
      ref = d3d.disasm(dx);
    } catch {
      dxil++;
      continue;
    }
    let got;
    try {
      got = disassemble(dx);
    } catch (e) {
      got = String(e);
    }
    if (got === ref) same++;
    else bad.push(f);
  }
  console.log(`     ${same}/${files.length - dxil} identical${bad.length ? `, mismatches: ${bad.slice(0, 5).join(", ")}` : ""}`);
  assert.equal(bad.length, 0);
});

if (cacheDirty) {
  mkdirSync(FIX, { recursive: true });
  writeFileSync(CACHE, JSON.stringify(cache, null, 1));
}

console.log(`\n${passes} passed, ${failures} failed; ${counts.kernels}/${ALL_KERNELS} HLSL kernels verified, ${counts.parity} disassembly parity`);
if (failures) process.exit(1);
