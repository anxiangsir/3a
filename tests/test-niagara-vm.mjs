// Unit tests + benchmark for packages/action-3d/niagara/VectorVM.js.   bun tests/test-niagara-vm.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  OPCODES, OPCODE_INDEX, decode, disassemble, compileScript, buildConstantTable, constantTableFromBytes, ParamStore,
  RandomStream, NoiseTable, createDataSet, vmod, f2i, halfToFloat, floatToHalf, opArity,
} from "../packages/action-3d/niagara/VectorVM.js";

// ---------- tiny assembler ----------
const asm = (...parts) => new Uint8Array(parts.flat());
const u16 = (v) => [v & 255, v >> 8];
const op = (name) => {
  assert.ok(name in OPCODE_INDEX, name);
  return OPCODE_INDEX[name];
};
/** arithmetic op; sources: number = register, {c: byteOffset} = constant */
const A = (name, srcs, dst) => {
  let t = 0;
  const enc = srcs.flatMap((s, j) => (typeof s === "object" ? ((t |= 1 << j), u16(s.c)) : u16(s)));
  return [op(name), t, ...enc, ...u16(dst)];
};
const IN = (kind, ds, comp, dst) => [op("inputdata_" + kind), ...u16(ds), ...u16(comp), ...u16(dst)];
const OUT = (kind, ds, idxReg, src, comp) =>
  [op("outputdata_" + kind), typeof src === "object" ? 1 : 0, ...u16(ds), ...u16(idxReg), ...u16(typeof src === "object" ? src.c : src), ...u16(comp)];
const ACQ = (ds, keep, dst) => [op("acquireindex"), typeof keep === "object" ? 1 : 0, ...u16(ds), ...u16(typeof keep === "object" ? keep.c : keep), ...u16(dst)];
const DONE = [op("done")];

/** consts: array of [kind, value] -> table with byte offsets 0,4,8.. */
const table = (vals) => {
  const t = constantTableFromBytes(new Uint8Array(vals.length * 4));
  vals.forEach(([k, v], j) => (k === "f" ? t.dv.setFloat32(4 * j, v, true) : t.dv.setInt32(4 * j, v, true)));
  return t;
};
const C = (j) => ({ c: 4 * j });
const f32 = Math.fround;

/** run a one-instance-per-input program: input float comps 0..k, outputs float/int comps. */
function runOps(code, { n = 1, inF = [], inI = [], consts = [], outF = 0, outI = 0, ext, random } = {}) {
  const inp = createDataSet(inF.length, inI.length, n);
  inF.forEach((a, c) => inp.inputF[c].set(a));
  inI.forEach((a, c) => inp.inputI[c].set(a));
  const out = createDataSet(outF, outI, n);
  const k = compileScript({ byteCode: asm(...code, DONE), externalFunctions: ext?.defs || [] });
  const ctx = {
    numInstances: n, constants: table(consts), dataSets: [{ ...inp, outputF: out.outputF, outputI: out.outputI, outputCount: 0 }],
    externals: ext?.fns, random,
  };
  k.run(ctx);
  return { F: out.outputF, I: out.outputI, ctx, k };
}

// 1. opcode table and decoder
{
  assert.equal(OPCODES.length, 96);
  assert.equal(OPCODES[0], "done");
  assert.equal(OPCODES[95], "NumOpcodes");
  assert.equal(OPCODE_INDEX.select, 43);
  assert.equal(OPCODE_INDEX.acquire_id, 94);
  assert.equal(opArity("mad"), 3);
  const code = asm(A("mad", [0, C(1), 2], 3), [op("enter_stat_scope"), ...u16(7)], [op("exit_stat_scope")],
    [op("external_func_call"), 0, ...u16(4), ...u16(0x8001), ...u16(2), ...u16(0xffff)], DONE);
  const { instructions, error } = decode(code, [{ name: "Foo", inputs: 2, outputs: 2 }]);
  assert.equal(error, null);
  assert.deepEqual(instructions[0], [0, "mad", 2, [0, 4, 2], 3]);
  assert.deepEqual(instructions[3], [14, "external_func_call", 0, "Foo", [4, 0x8001], [2, 0xffff]]);
  assert.match(disassemble(instructions), /r3 = mad\(r0, c\[4\], r2\)/);
  // external call operands: input bit 15 set = register, clear = constant byte offset; output 0xffff = discarded
  assert.match(disassemble(instructions), /\[r2, _\] = Foo#0\(c\[4\], r1\)/);
  assert.deepEqual(decode(asm(DONE, [0])).error, ["trailing", 0, 1]);
  assert.deepEqual(decode(asm([200])).error, ["unknown", 200, 0]);
  assert.deepEqual(decode(asm([op("external_func_call"), 3])).error, ["extidx", 3, 0]);
  assert.deepEqual(decode(asm(A("add", [0, 1], 2))).error, ["nodone", null, 8]);
}

// 2. float arithmetic family (float32 rounding per SSE op)
{
  const x = [1.5, -2.25, 0, 7, -0.5], y = [0.1, 3, -4, 0, 2];
  const ops = ["add", "sub", "mul", "div", "atan2", "fmod", "min", "max", "pow", "step"];
  const code = ops.flatMap((o, j) => [...IN("float", 0, 0, 0), ...IN("float", 0, 1, 1), ...A(o, [0, 1], 2), ...(j ? [] : ACQ(0, { c: 0 }, 9)), ...OUT("float", 0, 9, 2, j)]);
  const { F } = runOps(code, { n: 5, inF: [x, y], consts: [["i", -1]], outF: ops.length });
  const X = x.map(f32), Y = y.map(f32);
  const ref = {
    add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, div: (a, b) => a / b, atan2: Math.atan2,
    fmod: vmod, min: (a, b) => (a < b ? a : b), max: (a, b) => (a > b ? a : b), pow: Math.pow, step: (a, b) => (b - a >= 0 ? 1 : 0),
  };
  ops.forEach((o, j) => X.forEach((a, i) => assert.ok(Object.is(F[j][i], f32(ref[o](a, Y[i]))), `${o}(${a},${Y[i]}) = ${F[j][i]}`)));
  assert.equal(vmod(5.5, 2), 1.5);
  assert.equal(vmod(-5.5, 2), -1.5);
  assert.equal(Math.abs(vmod(1, 0)), 0); // NaN remainder is clamped to [-|y|, |y|] by the SSE min/max

  const un = ["rcp", "rsq", "sqrt", "neg", "abs", "exp", "exp2", "log", "log2", "sin", "cos", "tan", "asin", "acos", "atan",
    "ceil", "floor", "frac", "trunc", "round", "sign"];
  const v = [2.5, -2.5, 0.25, 0, 3.5];
  const code2 = un.flatMap((o, j) => [...IN("float", 0, 0, 0), ...A(o, [0], 2), ...(j ? [] : ACQ(0, { c: 0 }, 9)), ...OUT("float", 0, 9, 2, j)]);
  const { F: G } = runOps(code2, { n: 5, inF: [v], consts: [["i", -1]], outF: un.length });
  const want = {
    rcp: [0.4, -0.4, 4, Infinity, 1 / 3.5], neg: [-2.5, 2.5, -0.25, -0, -3.5], abs: [2.5, 2.5, 0.25, 0, 3.5],
    ceil: [3, -2, 1, 0, 4], floor: [2, -3, 0, 0, 3], frac: [0.5, -0.5, 0.25, 0, 0.5], trunc: [2, -2, 0, 0, 3],
    round: [2, -2, 0, 0, 4], sign: [1, -1, 1, 1, 1], sqrt: [Math.sqrt(2.5), NaN, 0.5, 0, Math.sqrt(3.5)],
  };
  for (const [o, w] of Object.entries(want)) w.forEach((e, i) => assert.ok(Object.is(G[un.indexOf(o)][i], f32(e)), `${o}(${v[i]}) = ${G[un.indexOf(o)][i]} want ${e}`));
  assert.equal(G[un.indexOf("rsq")][2], 2);
  assert.ok(Math.abs(G[un.indexOf("sin")][0] - Math.sin(2.5)) < 1e-6);

  // ternary: mad / lerp round the intermediate; clamp NaN behaviour
  const code3 = [...IN("float", 0, 0, 0), ...IN("float", 0, 1, 1), ...IN("float", 0, 2, 2), ...ACQ(0, { c: 0 }, 9),
    ...A("mad", [0, 1, 2], 3), ...OUT("float", 0, 9, 3, 0), ...A("lerp", [0, 1, 2], 4), ...OUT("float", 0, 9, 4, 1),
    ...A("clamp", [0, 1, 2], 5), ...OUT("float", 0, 9, 5, 2)];
  const a = [0.1, 5, NaN], b = [0.2, 1, 0], c = [0.3, 3, 1];
  const { F: H } = runOps(code3, { n: 3, inF: [a, b, c], consts: [["i", -1]], outF: 3 });
  assert.equal(H[0][0], f32(f32(f32(0.1) * f32(0.2)) + f32(0.3)));
  assert.equal(H[1][1], 5 + (1 - 5) * 3);
  assert.equal(H[2][1], 3); // clamp(5, 1, 3)
  assert.equal(H[2][2], 0); // _mm_max_ps(NaN, 0) = 0
}

// 3. comparisons, select, logic, conversions (masks: true = -1)
{
  const x = [1, 2, 3, NaN], y = [2, 2, 2, 2];
  const cmps = ["cmplt", "cmple", "cmpgt", "cmpge", "cmpeq", "cmpneq"];
  const code = cmps.flatMap((o, j) => [...IN("float", 0, 0, 0), ...IN("float", 0, 1, 1), ...A(o, [0, 1], 2), ...(j ? [] : ACQ(0, { c: 0 }, 9)), ...OUT("int32", 0, 9, 2, j)]);
  const { I } = runOps(code, { n: 4, inF: [x, y], consts: [["i", -1]], outI: 6 });
  assert.deepEqual([...I[0]], [-1, 0, 0, 0]);
  assert.deepEqual([...I[1]], [-1, -1, 0, 0]);
  assert.deepEqual([...I[2]], [0, 0, -1, 0]);
  assert.deepEqual([...I[3]], [0, -1, -1, 0]);
  assert.deepEqual([...I[4]], [0, -1, 0, 0]);
  assert.deepEqual([...I[5]], [-1, 0, -1, -1]);

  // select(mask, a, b) = mask ? a : b (bitwise), b2i, b2f, i2b, f2b, f2i, i2f, logic_*
  const code2 = [...IN("int32", 0, 0, 0), ...IN("float", 0, 0, 1), ...ACQ(0, { c: 0 }, 9),
    ...A("select", [0, C(1), C(2)], 2), ...OUT("float", 0, 9, 2, 0),
    ...A("b2f", [0], 3), ...OUT("float", 0, 9, 3, 1),
    ...A("b2i", [0], 4), ...OUT("int32", 0, 9, 4, 0),
    ...A("logic_not", [0], 5), ...OUT("int32", 0, 9, 5, 1),
    ...A("f2i", [1], 6), ...OUT("int32", 0, 9, 6, 2),
    ...A("f2b", [1], 7), ...OUT("int32", 0, 9, 7, 3),
    ...A("i2b", [0], 8), ...OUT("int32", 0, 9, 8, 4),
    ...A("i2f", [0], 10), ...OUT("float", 0, 9, 10, 2),
    ...A("logic_and", [0, C(0)], 11), ...OUT("int32", 0, 9, 11, 5),
    ...A("logic_xor", [0, C(0)], 12), ...OUT("int32", 0, 9, 12, 6)];
  const { F, I: J } = runOps(code2, { n: 3, inI: [[-1, 0, 5]], inF: [[-2.7, 1e10, NaN]], consts: [["i", -1], ["f", 10], ["f", 20]], outF: 3, outI: 7 });
  const bitsF = (i) => new Float32Array(new Int32Array([i]).buffer)[0];
  assert.deepEqual([...F[0]], [10, 20, bitsF((f2iBits(10) & 5) | (f2iBits(20) & ~5))]);
  assert.deepEqual([...F[1]], [1, 0, 0]); // 5 & bits(1.0f) = 0
  assert.deepEqual([...J[0]], [1, 0, 1]);
  assert.deepEqual([...J[1]], [0, -1, ~5]);
  assert.deepEqual([...J[2]], [-2, -2147483648, -2147483648]);
  assert.deepEqual([...J[3]], [0, -1, 0]);
  assert.deepEqual([...J[4]], [0, 0, -1]);
  assert.deepEqual([...F[2]], [-1, 0, 5]);
  assert.deepEqual([...J[5]], [-1, 0, 5]);
  assert.deepEqual([...J[6]], [0, -1, ~5]);
}
function f2iBits(f) { return new Int32Array(new Float32Array([f]).buffer)[0]; }

// 4. integer family
{
  const a = [7, -7, 2147483647, -2147483648, 0], b = [2, 2, 1, -1, 0];
  const ops = ["addi", "subi", "muli", "divi", "mini", "maxi", "bit_and", "bit_or", "bit_xor", "bit_lshift", "bit_rshift",
    "cmplti", "cmplei", "cmpgti", "cmpgei", "cmpeqi", "cmpneqi"];
  const code = ops.flatMap((o, j) => [...IN("int32", 0, 0, 0), ...IN("int32", 0, 1, 1), ...A(o, [0, 1], 2), ...(j ? [] : ACQ(0, { c: 0 }, 9)), ...OUT("int32", 0, 9, 2, j)]);
  const { I } = runOps(code, { n: 5, inI: [a, b], consts: [["i", -1]], outI: ops.length });
  const ref = {
    addi: (x, y) => (x + y) | 0, subi: (x, y) => (x - y) | 0, muli: Math.imul, divi: (x, y) => (y === 0 ? 0 : x === -2147483648 && y === -1 ? x : (x / y) | 0),
    mini: Math.min, maxi: Math.max, bit_and: (x, y) => x & y, bit_or: (x, y) => x | y, bit_xor: (x, y) => x ^ y,
    bit_lshift: (x, y) => x << y, bit_rshift: (x, y) => x >> y, cmplti: (x, y) => -(x < y), cmplei: (x, y) => -(x <= y),
    cmpgti: (x, y) => -(x > y), cmpgei: (x, y) => -(x >= y), cmpeqi: (x, y) => -(x === y), cmpneqi: (x, y) => -(x !== y),
  };
  ops.forEach((o, j) => a.forEach((x, i) => assert.equal(I[j][i], ref[o](x, b[i]) | 0, `${o}(${x},${b[i]})`)));
  assert.equal(I[ops.indexOf("divi")][1], -3);
  const un = ["absi", "negi", "signi", "bit_not"];
  const code2 = [...un.flatMap((o, j) => [...IN("int32", 0, 0, 0), ...A(o, [0], 2), ...(j ? [] : ACQ(0, { c: 0 }, 9)), ...OUT("int32", 0, 9, 2, j)]),
    ...IN("int32", 0, 0, 0), ...A("clampi", [0, C(1), C(2)], 3), ...OUT("int32", 0, 9, 3, 4)];
  const { I: J } = runOps(code2, { n: 5, inI: [a], consts: [["i", -1], ["i", -5], ["i", 5]], outI: 5 });
  assert.deepEqual([...J[0]], [7, 7, 2147483647, -2147483648, 0]);
  assert.deepEqual([...J[1]], [-7, 7, -2147483647, -2147483648, 0]);
  assert.deepEqual([...J[2]], [1, -1, 1, -1, 0]);
  assert.deepEqual([...J[3]], a.map((x) => ~x));
  assert.deepEqual([...J[4]], [5, -5, 5, -5, 0]);
  assert.equal(f2i(-0.9), 0);
}

// 5. random / randomi: exact FRandomStream, 4 draws per SIMD vector, per-chunk order
{
  const rs = new RandomStream(0);
  let seed = 0;
  for (let k = 0; k < 10; k++) {
    seed = (Math.imul(seed, 196314165) + 907633515) >>> 0;
    assert.equal(rs.frac(), new Float32Array(new Uint32Array([0x3f800000 | (seed >>> 9)]).buffer)[0] - 1);
  }
  const code = [...ACQ(0, { c: 0 }, 9), ...A("random", [C(1)], 0), ...OUT("float", 0, 9, 0, 0), ...A("random", [C(1)], 1), ...OUT("float", 0, 9, 1, 1),
    ...A("randomi", [C(2)], 2), ...OUT("int32", 0, 9, 2, 0)];
  const { F, I } = runOps(code, { n: 5, consts: [["i", -1], ["f", 10], ["i", 0xff]], outF: 2, outI: 1, random: new RandomStream(42) });
  const r = new RandomStream(42), d = Array.from({ length: 24 }, () => r.frac());
  assert.deepEqual([...F[0]], d.slice(0, 5).map((x) => f32(x * 10))); // draws 0..7 (8 lanes for 5 instances)
  assert.deepEqual([...F[1]], d.slice(8, 13).map((x) => f32(x * 10)));
  assert.deepEqual([...I[0]], d.slice(16, 21).map((x) => Math.trunc(f32(x * 32767)) & 0xff));
  for (const x of F[0]) assert.ok(x >= 0 && x < 10);
}

// 6. data: exec_index, compaction (acquireindex / outputdata), noadvance, half, constants
{
  const code = [[op("exec_index"), ...u16(0)], ...IN("float", 0, 0, 1), ...A("cmplt", [1, C(1)], 2), ...ACQ(0, 2, 3),
    ...OUT("int32", 0, 3, 0, 0), ...OUT("float", 0, 3, 1, 0), ...IN("noadvance_float", 0, 1, 4), ...OUT("float", 0, 3, 4, 1),
    ...IN("half", 0, 0, 5), ...A("add", [5, C(2)], 6), ...OUT("half", 0, 3, 6, 0), ...OUT("int32", 0, 3, { c: 12 }, 1)];
  const inp = createDataSet(2, 0, 6, 1);
  inp.inputF[0].set([1, 9, 2, 9, 9, 3]);
  inp.inputF[1].set([0, 0, 0, 77, 0, 0]);
  inp.inputH[0].set([0, 0, 0, floatToHalf(1.5), floatToHalf(2), floatToHalf(-3)]);
  inp.inputOffset = 3;
  const out = createDataSet(2, 2, 8, 1);
  const k = compileScript({ byteCode: asm(...code, DONE) });
  const d0 = { ...inp, outputF: out.outputF, outputI: out.outputI, outputH: out.outputH, outputOffset: 2, outputCount: 0 };
  k.run({ numInstances: 3, startInstance: 100, constants: table([["i", 0], ["f", 5], ["f", 0.5], ["i", 1234]]), dataSets: [d0], chunkSize: 2 });
  // instances read [3,4,5] -> floats 9,9,3 ; keep where < 5 -> only instance 2 (exec index 102)
  assert.equal(d0.outputCount, 1);
  assert.equal(out.outputI[0][2], 102);
  assert.equal(out.outputF[0][2], 3);
  assert.equal(out.outputF[1][2], 77); // noadvance reads [inputOffset]
  assert.equal(halfToFloat(out.outputH[0][2]), -2.5);
  assert.equal(out.outputI[1][2], 1234);
  assert.equal(out.outputI[0][3], 0);
  assert.equal(halfToFloat(floatToHalf(65504)), 65504);
  assert.equal(halfToFloat(floatToHalf(6e-8)), halfToFloat(1)); // subnormal 2^-24
  assert.equal(halfToFloat(floatToHalf(1e-7)), halfToFloat(2));
}

// 7. external functions (constant inputs broadcast, discarded outputs), IDs
{
  const defs = [{ name: "Sample", inputs: 2, outputs: 2 }];
  const code = [...ACQ(0, { c: 0 }, 9), ...IN("float", 0, 0, 0), [op("external_func_call"), 0, ...u16(4), ...u16(0x8000), ...u16(1), ...u16(0xffff)],
    ...OUT("float", 0, 9, 1, 0), [op("acquire_id"), ...u16(0), ...u16(2), ...u16(3)], ...OUT("int32", 0, 9, 2, 0), ...OUT("int32", 0, 9, 3, 1),
    [op("update_id"), ...u16(0), ...u16(2), ...u16(9)]];
  const seen = [];
  const fns = [(c) => {
    seen.push([c.n, c.inConst[0], c.inConst[1], c.name]);
    for (let i = 0; i < c.n; i++) { c.outF[0][i] = c.inF[1][i] * 2 + c.inI[0][i]; c.outF[1][i] = 99; }
  }];
  const { F, I, ctx } = runOps(code, { n: 3, inF: [[1, 2, 3]], consts: [["i", -1], ["i", 100]], outF: 1, outI: 2, ext: { defs, fns } });
  assert.deepEqual([...F[0]], [102, 104, 106]);
  assert.deepEqual(seen, [[3, 4, -1, "Sample"]]);
  assert.deepEqual([...I[0]], [0, 1, 2]);
  assert.deepEqual(ctx.dataSets[0].idTable, [0, 1, 2]);
  const missing = compileScript({ byteCode: asm(...code, DONE), externalFunctions: defs, missingExternal: "throw" });
  assert.throws(() => missing.run({ numInstances: 1, constants: table([["i", -1], ["i", 0]]), dataSets: [createDataSet(1, 2, 1)] }), /not bound/);
}

// 8. noise: deterministic lattice, legacy lane semantics
{
  const nt = new NoiseTable(3), out = new Float32Array(4);
  nt.sample(0, 0, 0, out); // all fractions 0 -> UE weights pick corner [1][1][1]
  for (let c = 0; c < 4; c++) assert.equal(out[c], f32(nt.t[((1 * 17 + 1) * 17 + 1) * 4 + c] * f32(0.1)));
  const code = [...IN("float", 0, 0, 0), ...A("noise", [0], 1), ...ACQ(0, { c: 0 }, 9), ...OUT("float", 0, 9, 1, 0),
    ...IN("float", 0, 0, 0), ...A("noise3D", [0, 0, 0], 2), ...OUT("float", 0, 9, 2, 1)];
  const xs = [12.3, 45.6, 78.9, 1];
  const { F } = runOps(code, { n: 4, inF: [xs], consts: [["i", -1]], outF: 2 });
  const ref = new NoiseTable(0).sample(xs[0], xs[1], xs[2], new Float32Array(4));
  assert.deepEqual([...F[0]], [...ref]);
  for (const v of F[1]) assert.ok(Math.abs(v) <= 0.1 + 1e-6);
}

// 9. constant table / param store: [engine structs][External store][literals]
{
  const pd = new Uint8Array(16);
  new DataView(pd.buffer).setFloat32(0, 2.5, true);
  const lit = new Uint8Array([0, 0, 128, 63]);
  const t = buildConstantTable({ parameterSize: 16, parameterData: pd }, lit);
  assert.equal(t.externalStart, 32);
  assert.equal(t.literalStart, 48);
  assert.equal(t.dv.getFloat32(0, true), 0); // FNiagaraGlobalParameters: left for the caller
  assert.equal(t.dv.getFloat32(32, true), 2.5);
  assert.equal(t.dv.getFloat32(48, true), 1);
  const ps = new ParamStore(t, [{ name: "User.Scale", offset: 0, type: "NiagaraFloat" }, { name: "Emitter.V", offset: 4, type: "Vector2f" }, { name: "B", offset: 12, type: "NiagaraBool" }]);
  assert.equal(ps.get("User.Scale"), 2.5);
  assert.equal(ps.offset("Emitter.V"), 36);
  ps.set("Emitter.V", [1, 2]); ps.set("B", true);
  assert.deepEqual(ps.get("Emitter.V"), [1, 2]);
  assert.equal(t.i32[(32 + 12) / 4], -1);
  assert.equal(ps.get("B"), true);
  assert.equal(buildConstantTable({ parameterSize: 4, data: "AAAgQA==" }, null, { engineSize: 624 }).dv.getFloat32(624, true), 2.5);
}

// 10. benchmark: CPU particle update (gravity + drag + integrate + age/kill)
{
  // consts: 0 dt, 4 gravity z, 8 drag, 12 lifetime
  const R = { px: 0, py: 1, pz: 2, vx: 3, vy: 4, vz: 5, age: 6, t: 7, k: 8, idx: 9, d: 10 };
  const code = [
    ...IN("float", 0, 0, R.px), ...IN("float", 0, 1, R.py), ...IN("float", 0, 2, R.pz),
    ...IN("float", 0, 3, R.vx), ...IN("float", 0, 4, R.vy), ...IN("float", 0, 5, R.vz), ...IN("float", 0, 6, R.age),
    ...A("mad", [{ c: 4 }, { c: 0 }, R.vz], R.vz),
    ...A("mul", [{ c: 8 }, { c: 0 }], R.d), ...A("sub", [{ c: 16 }, R.d], R.d), ...A("max", [R.d, { c: 20 }], R.d),
    ...A("mul", [R.vx, R.d], R.vx), ...A("mul", [R.vy, R.d], R.vy), ...A("mul", [R.vz, R.d], R.vz),
    ...A("mad", [R.vx, { c: 0 }, R.px], R.px), ...A("mad", [R.vy, { c: 0 }, R.py], R.py), ...A("mad", [R.vz, { c: 0 }, R.pz], R.pz),
    ...A("add", [R.age, { c: 0 }], R.age), ...A("div", [R.age, { c: 12 }], R.t), ...A("cmplt", [R.age, { c: 12 }], R.k),
    ...ACQ(0, R.k, R.idx),
    ...OUT("float", 0, R.idx, R.px, 0), ...OUT("float", 0, R.idx, R.py, 1), ...OUT("float", 0, R.idx, R.pz, 2),
    ...OUT("float", 0, R.idx, R.vx, 3), ...OUT("float", 0, R.idx, R.vy, 4), ...OUT("float", 0, R.idx, R.vz, 5),
    ...OUT("float", 0, R.idx, R.age, 6), ...OUT("float", 0, R.idx, R.t, 7),
  ];
  const k = compileScript({ byteCode: asm(...code, DONE), name: "BenchUpdate" });
  const N = 100000;
  const a = createDataSet(8, 0, N), b = createDataSet(8, 0, N);
  for (let i = 0; i < N; i++) { a.inputF[3][i] = Math.sin(i); a.inputF[5][i] = 300; a.inputF[6][i] = (i % 1000) * 0.001; }
  const consts = table([["f", 1 / 60], ["f", -980], ["f", 0.5], ["f", 1e9], ["f", 1], ["f", 0]]);
  let live = N;
  const step = () => {
    const d = { ...a, outputF: b.outputF, outputI: b.outputI, outputOffset: 0, outputCount: 0 };
    k.run({ numInstances: live, constants: consts, dataSets: [d] });
    live = d.outputCount;
    [a.inputF, b.outputF] = [b.outputF, a.inputF];
  };
  for (let i = 0; i < 20; i++) step();
  assert.equal(live, N);
  const iters = 100, t0 = performance.now();
  for (let i = 0; i < iters; i++) step();
  const dt = performance.now() - t0;
  console.log(`bench synthetic update (${code.length} B bytecode): ${((N * iters) / (dt / 1000) / 1e6).toFixed(1)} M instances/s`);

  // real CPU particle update script from the wukong data, if available
  const P = "C:/Users/11111/project/wukong/out/vfxvm/vm-full.json";
  if (existsSync(P)) {
    const vm = JSON.parse(readFileSync(P, "utf8"));
    const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    let best = null;
    for (const s of vm.systems) for (const sc of s.scripts)
      if (sc.usage === "ENiagaraScriptUsage::ParticleUpdateScript" && sc.byteCodeBytes && (!best || +sc.byteCodeBytes > +best.sc.byteCodeBytes) && +sc.byteCodeBytes < 4000)
        best = { s, sc, em: s.emitters.find((e) => e.name === sc.emitter) };
    const { s, sc, em } = best;
    const kr = compileScript({ byteCode: b64(sc.byteCode), externalFunctions: sc.externalFunctions || [], name: sc.name });
    const pds = em.particleDataSet, M = 20000;
    const mk = () => createDataSet(pds.totalFloatComponents, pds.totalInt32Components, M);
    const src = mk(), dst = mk();
    const consts2 = buildConstantTable(sc.executionParamStore, sc.literals ? b64(sc.literals) : null, { engineSize: 4096 });
    const ext = (sc.externalFunctions || []).map(() => () => {});
    const run = () => {
      const d = { ...src, outputF: dst.outputF, outputI: dst.outputI, outputCount: 0 };
      kr.run({ numInstances: M, constants: consts2, dataSets: [d], externals: ext });
    };
    for (let i = 0; i < 5; i++) run();
    const t1 = performance.now();
    for (let i = 0; i < 30; i++) run();
    const dt1 = performance.now() - t1;
    console.log(`bench real ${s.name}/${sc.emitter} update (${sc.byteCodeBytes} B, ${kr.instructions.length} instr): ${((M * 30) / (dt1 / 1000) / 1e6).toFixed(2)} M instances/s`);
  }
}

console.log("test-niagara-vm: ok");
