/**
 * VectorVM.js — UE5 Niagara VectorVM (legacy cooked bytecode) decoder + JIT to JS kernels.
 *
 * ============================================================================================
 *  API FOR THE EMULATOR AUTHOR
 * ============================================================================================
 *
 *  Bytecode is `UNiagaraScript.CachedScriptVM.ByteCode` exactly as cooked (vm-full.json
 *  `byteCode`, base64). Decode + compile once per script, run every tick:
 *
 *    import { compileScript, buildConstantTable, ParamStore, RandomStream, createDataSet } from ".../niagara/VectorVM.js";
 *    const kernel = compileScript({
 *      byteCode,                 // Uint8Array
 *      externalFunctions,        // script.externalFunctions: [{name, inputs, outputs}] (CalledVMExternalFunctions)
 *      numTempRegisters,         // optional, the compiler sizes the register file from the code anyway
 *      name,                     // optional, for error messages / generated source name
 *    });
 *    kernel.instructions         // decoded program (same tuples as wukong/extract/tools/vvm.py decode())
 *    kernel.source               // generated JS (debugging)
 *    kernel.run(ctx) -> ctx      // run `ctx.numInstances` instances
 *
 *  Run context (all fields read once per run(); arrays are mutated in place):
 *    {
 *      numInstances,             // instances to execute
 *      startInstance = 0,        // base of exec_index (exec_index = startInstance + i)
 *      constants,                // constant table: {u8, f32, i32, dv} from buildConstantTable(), or ArrayBuffer/Uint8Array
 *      dataSets: [ DataSetBinding, ... ]   // index = the bytecode's data set index (see below)
 *      externals: [ fn, ... ]    // one JS callback per script.externalFunctions[k] (data interfaces)
 *      random: RandomStream      // FRandomStream used by `random` / `randomi` (seedable)
 *      noise: NoiseTable         // optional, lattice for the `noise*` ops (default: NoiseTable(0))
 *      chunkSize = 128           // instances per chunk (UE legacy VM chunk); affects random draw order only
 *    }
 *
 *  DataSetBinding (structure-of-arrays, one typed array per component; use createDataSet()):
 *    inputF[c]: Float32Array, inputI[c]: Int32Array, inputH[c]: Uint16Array (half bits)
 *    inputOffset            first instance read by inputdata_* (instance i reads [inputOffset + i])
 *                           inputdata_noadvance_* reads [inputOffset] for every instance
 *    outputF/outputI/outputH  component arrays written by outputdata_* (may alias the inputs)
 *    outputOffset           outputdata_* writes element [outputOffset + index] where index comes
 *                           from the index register produced by `acquireindex`
 *    outputCount            acquireindex counter: an instance whose keep flag is non-zero gets
 *                           index = outputCount++ ; otherwise -1 and every write is skipped
 *                           (this is how dead particles are compacted out). Reset to 0 per run.
 *    idTable, freeIds, numFreeIds, maxUsedId, idAcquireTag   persistent IDs (acquire_id / update_id)
 *
 *  Data set index convention (Niagara compiler): 0 = the script's main data set (particles for
 *  particle scripts, the system-instance data set for system scripts); system scripts use 1 for the
 *  spawn/update instance-parameter data set (vvm.py run_system: {0: system, 1: instance}).
 *
 *  Running scripts:
 *   - System script (SystemSpawnScript once, then SystemUpdateScript each tick): 1 instance per
 *     system instance. dataSets[0] = system data set with inputs and outputs aliased (same arrays),
 *     dataSets[1] = spawnInstance / updateInstance parameter data set (User.*, Engine.* values).
 *     Constants = buildConstantTable(script.executionParamStore, literals): [FNiagaraGlobalParameters 32 B]
 *     [External store][literals]; write EngineDeltaTime (offset 0) etc. into the first 32 bytes before a run.
 *     After the run, per-emitter values (Emitter.SpawnBurst..., ExecutionState) are in dataSets[0].
 *   - CPU particle spawn script: numInstances = particles to spawn, startInstance = 0,
 *     inputs = none needed (spawn reads only constants / exec_index), outputs = particle arrays with
 *     outputOffset = current particle count, outputCount = 0. New count = old + ctx.dataSets[0].outputCount.
 *   - CPU particle update script: numInstances = live count, inputs = current arrays (inputOffset 0),
 *     outputs = a second set of arrays (double buffer, outputOffset 0, outputCount 0) — aliasing
 *     input==output is also safe since an instance's write index never exceeds its read index.
 *     New live count = outputCount (killed particles were compacted out).
 *   - Parameters: the kernel reads constants at the start of each run. Engine values (delta time, owner
 *     transform, emitter age ...) live in the engine structs at the front of the table (NiagaraParams.js
 *     fills them); the External parameters follow and can be addressed by name through a ParamStore.
 *
 *  External functions (data interfaces). externals[k] is called once per chunk:
 *      fn(call) with call = {
 *        n,                      // instances in this chunk
 *        chunkStart,             // index of the chunk's first instance (relative to the run)
 *        startInstance,          // ctx.startInstance
 *        inF[j]/inI[j]           // Float32Array / Int32Array views (length >= n) of input j; a
 *                                // constant input is broadcast into a scratch register first
 *        inConst[j]              // byte offset in the constant table if input j is a constant, else -1
 *                                // (DI user-pointer / instance-data index inputs are constants)
 *        outF[j]/outI[j]         // views to write output j (unused outputs go to a scratch register)
 *        ctx                     // the run context
 *      }
 *    Inputs / outputs are counted in 32-bit components (a float3 = 3 inputs), in the order of
 *    script.externalFunctions[k].inputs/outputs. Missing externals: outputs are left 0 (opts.missingExternal).
 *
 *  Encoding (pinned by vvm.py, 997/997 scripts decode to `done` with zero trailing bytes):
 *    unary/binary/ternary   op u8 srcTypeBits (bit j set = source j is a constant) + u16 per source + u16 dst
 *    constant operand       = BYTE offset in the constant table [engine structs][External store][literals]
 *    enter_stat_scope       op u16 ; exit_stat_scope / done: op only
 *    exec_index             op u16 dst
 *    inputdata_*            op u16 dataSet, u16 component, u16 dst
 *    outputdata_*           op u8 srcType(bit0 = src const) u16 dataSet, u16 indexReg, u16 src, u16 component
 *    acquireindex           op u8 srcType u16 dataSet, u16 keepSrc, u16 dst
 *    acquire_id             op u16 dataSet, u16 idIndexDst, u16 idTagDst
 *    update_id              op u16 dataSet, u16 idReg, u16 indexReg
 *    external_func_call     op u8 funcIndex, inputs x u16, outputs x u16 (counts from externalFunctions);
 *                           input operand: bit 15 SET = temp register (index = v & 0x7fff), CLEAR = constant
 *                           (v = byte offset in the constant table), as UE's FExternalFuncInputHandler::IsRegister();
 *                           output operand: register = v & 0x7fff, 0x7fff = discarded (FExternalFuncRegisterHandler).
 *                           Checked on all 12,697 cooked B1 scripts: bit 15 === !InputParamLocations[j] for
 *                           32,032 / 32,032 inputs; every discarded output is 0xFFFF.
 *
 *  Semantics (UE5 legacy VectorVM.cpp + UnrealMathSSE, ported per op; float32 rounding after each
 *  SSE instruction, i.e. mad / lerp / fmod round their intermediate products):
 *    Registers are untyped 32-bit (Float32Array and Int32Array views of one buffer).
 *    Comparisons produce masks: true = -1 (0xFFFFFFFF), false = 0 (Niagara bool True = -1).
 *    select(mask, a, b) = mask ? a : b, bitwise like UE's VectorSelect(Mask, A, B): (a & mask) | (b & ~mask).
 *      hlslcc flattens `if (c) V = x;` into `V = select(c, x, V)`: in the cooked B1 scripts the previous value of a
 *      data-set attribute is the third operand in 61,779 of 62,290 such selects. (vvm.py assumed (cond, false, true),
 *      which only looked right at t = 0; with that order every system completes on its first tick.)
 *    logic_and/or/xor/not = bitwise. b2i = mask & 1, b2f = mask & bits(1.0f), i2b = x > 0, f2b = x > 0.
 *    f2i = cvttps (truncation, NaN/overflow -> INT_MIN). divi: C truncation, /0 -> 0 [INFERENCE].
 *    bit_rshift = arithmetic shift (C++ int32 >>) [INFERENCE]. Shift counts use the low 5 bits.
 *    min/max/clamp follow _mm_min_ps/_mm_max_ps NaN behaviour (second operand wins).
 *    frac(x) = x - trunc(x) (UE VectorFractional). fmod = UE5 VectorMod (x - trunc(x/y)*y clamped to |y|).
 *    sign(x) = x >= 0 ? 1 : -1 (UE VectorSign). step(a, b) = (b - a) >= 0 ? 1 : 0. round = nearest-even.
 *    random(x) = x * FRandomStream.GetFraction(); randomi(x) = int(GetFraction() * RAND_MAX(32767)) & x
 *      [INFERENCE: randomi from memory of FVectorIntKernelRandom]. The legacy VM draws 4 values per SIMD
 *      vector, so each random instruction draws ceil(n/4)*4 numbers per chunk (padding lanes included).
 *      UE seeds the stream from the platform clock unless deterministic; here the seed is yours.
 *    Transcendentals use JS Math (UE uses SSE polynomial approximations: last-ulp differences).
 *    noise / noise2D / noise3D: see NoiseTable below.
 */

// ------------------------------------------------------------------------------------------
// Opcode table: EVectorVMOp from Wukong_Release.usmap (wukong/out/vfxvm/opcodes.json).
// ------------------------------------------------------------------------------------------
export const OPCODES = Object.freeze(
  ("done add sub mul div mad lerp rcp rsq sqrt neg abs exp exp2 log log2 sin cos tan asin acos atan atan2 " +
    "ceil floor fmod frac trunc clamp min max pow round sign step random noise cmplt cmple cmpgt cmpge cmpeq " +
    "cmpneq select addi subi muli divi clampi mini maxi absi negi signi randomi cmplti cmplei cmpgti cmpgei " +
    "cmpeqi cmpneqi bit_and bit_or bit_xor bit_not bit_lshift bit_rshift logic_and logic_or logic_xor " +
    "logic_not f2i i2f f2b b2f i2b b2i inputdata_float inputdata_int32 inputdata_half inputdata_noadvance_float " +
    "inputdata_noadvance_int32 inputdata_noadvance_half outputdata_float outputdata_int32 outputdata_half " +
    "acquireindex external_func_call exec_index noise2D noise3D enter_stat_scope exit_stat_scope update_id " +
    "acquire_id NumOpcodes").split(" "),
);
export const OPCODE_INDEX = Object.freeze(Object.fromEntries(OPCODES.map((n, i) => [n, i])));

const N1 = new Set(("rcp rsq sqrt neg abs exp exp2 log log2 sin cos tan asin acos atan ceil floor frac trunc " +
  "round sign random absi negi signi randomi bit_not logic_not f2i i2f f2b b2f i2b b2i noise").split(" "));
const N2 = new Set(("add sub mul div atan2 fmod min max pow step cmplt cmple cmpgt cmpge cmpeq cmpneq addi subi " +
  "muli divi mini maxi cmplti cmplei cmpgti cmpgei cmpeqi cmpneqi bit_and bit_or bit_xor " +
  "bit_lshift bit_rshift logic_and logic_or logic_xor noise2D").split(" "));
const N3 = new Set("mad lerp clamp select clampi noise3D".split(" "));

/** Source count of an arithmetic op (1..3), or 0 for data/control ops. */
export function opArity(op) {
  return N1.has(op) ? 1 : N2.has(op) ? 2 : N3.has(op) ? 3 : 0;
}

/**
 * Decode bytecode. Returns {instructions, error}; error === null when the stream ends exactly on `done`.
 * Instruction tuples (identical to vvm.py):
 *   [at, "done"] | [at, "exit_stat_scope"] | [at, "enter_stat_scope", id] | [at, "exec_index", dst]
 *   [at, "inputdata_*", dataSet, component, dst]
 *   [at, "outputdata_*", srcType, dataSet, indexReg, src, component]
 *   [at, "acquireindex", srcType, dataSet, src, dst]
 *   [at, "acquire_id"|"update_id", dataSet, a, b]
 *   [at, "external_func_call", funcIndex, name, srcs[], dsts[]]
 *   [at, op, srcType, srcs[], dst]
 * error: ["unknown", code, at] | ["trailing", at, bytesLeft] | ["extidx", fi, at] | ["noarity", op, at]
 *        | ["overrun", op, at] | ["nodone", null, at]
 */
export function decode(bytes, externalFunctions = []) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const out = [];
  let i = 0;
  const u16 = () => {
    const v = b[i] | (b[i + 1] << 8);
    i += 2;
    return v;
  };
  while (i < b.length) {
    const at = i;
    const code = b[i++];
    const op = code < OPCODES.length - 1 ? OPCODES[code] : undefined;
    if (op === undefined) return { instructions: out, error: ["unknown", code, at] };
    if (op === "done") {
      out.push([at, "done"]);
      return { instructions: out, error: i === b.length ? null : ["trailing", at, b.length - i] };
    }
    if (op === "enter_stat_scope" || op === "exec_index") out.push([at, op, u16()]);
    else if (op === "exit_stat_scope") out.push([at, op]);
    else if (op.startsWith("inputdata")) out.push([at, op, u16(), u16(), u16()]);
    else if (op.startsWith("outputdata")) {
      const t = b[i++];
      out.push([at, op, t, u16(), u16(), u16(), u16()]);
    } else if (op === "acquireindex") {
      const t = b[i++];
      out.push([at, op, t, u16(), u16(), u16()]);
    } else if (op === "acquire_id" || op === "update_id") out.push([at, op, u16(), u16(), u16()]);
    else if (op === "external_func_call") {
      const fi = b[i++];
      if (fi >= externalFunctions.length) return { instructions: out, error: ["extidx", fi, at] };
      const f = externalFunctions[fi];
      const srcs = [], dsts = [];
      for (let k = 0; k < f.inputs; k++) srcs.push(u16());
      for (let k = 0; k < (f.outputs || 0); k++) dsts.push(u16());
      out.push([at, op, fi, f.name, srcs, dsts]);
    } else {
      const k = opArity(op);
      if (!k) return { instructions: out, error: ["noarity", op, at] };
      const t = b[i++];
      const srcs = [];
      for (let j = 0; j < k; j++) srcs.push(u16());
      out.push([at, op, t, srcs, u16()]);
    }
    if (i > b.length) return { instructions: out, error: ["overrun", op, at] };
  }
  return { instructions: out, error: ["nodone", null, i] };
}

/** Human-readable listing (one line per instruction). */
export function disassemble(instructions) {
  const src = (t, j, v) => (t & (1 << j) ? `c[${v}]` : `r${v}`);
  return instructions.map((ins) => {
    const [at, op] = ins;
    let s;
    if (opArity(op) && ins.length === 5) s = `r${ins[4]} = ${op}(${ins[3].map((v, j) => src(ins[2], j, v)).join(", ")})`;
    else if (op === "external_func_call")
      s = `[${ins[5].map((v) => (extOutputIsDiscarded(v) ? "_" : "r" + extOperandRegister(v))).join(", ")}] = ${ins[3]}#${ins[2]}(${ins[4].map((v) => (extInputIsConstant(v) ? `c[${v}]` : "r" + extOperandRegister(v))).join(", ")})`;
    else s = `${op} ${ins.slice(2).join(" ")}`;
    return `${String(at).padStart(5)}: ${s}`;
  }).join("\n");
}

/**
 * external_func_call operand encoding (UE VectorVM.h, VVM_EXT_FUNC_INPUT_LOC_BIT = 1 << 15).
 * Input: bit 15 clear = constant, the operand is its byte offset in the constant table; bit 15 set = temp register.
 * Output: register = low 15 bits; 0x7fff means the caller discards that output.
 */
export function extInputIsConstant(v) { return (v & 0x8000) === 0; }
export function extOperandRegister(v) { return v & 0x7fff; }
export function extOutputIsDiscarded(v) { return (v & 0x7fff) === 0x7fff; }

// ------------------------------------------------------------------------------------------
// Random stream (UE FRandomStream) and noise lattice
// ------------------------------------------------------------------------------------------

/** Exact port of UE FRandomStream (Seed = Seed * 196314165 + 907633515; fraction from 23 mantissa bits). */
export class RandomStream {
  constructor(seed = 0) {
    this.initialSeed = seed | 0;
    this.seed = seed >>> 0;
  }
  reset(seed = this.initialSeed) {
    this.initialSeed = seed | 0;
    this.seed = seed >>> 0;
  }
  /** GetFraction(): [0, 1) */
  frac() {
    this.seed = (Math.imul(this.seed, 196314165) + 907633515) >>> 0;
    return (this.seed >>> 9) / 8388608;
  }
  /** FRandRange(min, max) */
  range(min, max) {
    return min + (max - min) * this.frac();
  }
}

/**
 * Lattice for the noise ops. Port of the legacy FVectorKernelNoise (UE4/UE5 VectorVM.cpp):
 *   table[17][17][17] of float4, each component FMath::FRandRange(-1, 1). UE fills it at module start-up
 *   from the unseeded global FMath::FRand, so its exact values are not reproducible; here the fill uses
 *   RandomStream(seed) in i, j, k, component order.
 *   noise(src): the legacy kernel works on one SIMD register = 4 consecutive instances. Lanes 0..2 of
 *   the 4-instance group are used as the x, y, z coordinate (yes, across instances: that is what the
 *   UE code does), with one octave i = 1:
 *     Di = 0.2 / 2 = 0.1;  C = VectorMod(|src * Di|, 16);  cell = int(C);  f = C - trunc(C)
 *     XV1 = T[x][y][z]*fx + T[x+1][y][z]*(1-fx)  (same for y+1, z+1, y+1z+1: weights deliberately as UE)
 *     YV1 = XV1*fy + XV2*(1-fy);  YV2 = XV3*fy + XV4*(1-fy);  ZV = YV1*fz + YV2*(1-fz)
 *     dst lanes 0..3 of the group = ZV.xyzw * Di
 *   noise2D(x, y) / noise3D(x, y, z): the legacy VM has no kernel for them [INFERENCE]; the Niagara
 *   compiler never emits them for the wukong data (0 uses in 997 scripts). Implemented here as the same
 *   lattice evaluated per instance with coordinates (x, y, 0) / (x, y, z), returning component x.
 */
export class NoiseTable {
  constructor(seed = 0) {
    const rs = new RandomStream(seed);
    this.t = new Float32Array(17 * 17 * 17 * 4);
    for (let i = 0; i < this.t.length; i++) this.t[i] = rs.range(-1, 1);
  }
  /** Trilinear lattice sample (UE weights) -> writes 4 components to out. */
  sample(x, y, z, out) {
    const fr = Math.fround;
    const D = fr(0.1);
    const cx = vmod(fr(Math.abs(fr(x * D))), 16), cy = vmod(fr(Math.abs(fr(y * D))), 16), cz = vmod(fr(Math.abs(fr(z * D))), 16);
    const ix = cx | 0, iy = cy | 0, iz = cz | 0;
    const ax = fr(cx - Math.trunc(cx)), ay = fr(cy - Math.trunc(cy)), az = fr(cz - Math.trunc(cz));
    const t = this.t;
    const at = (a, b, c, k) => t[(((a * 17 + b) * 17 + c) << 2) + k];
    for (let k = 0; k < 4; k++) {
      const l = (a, b, c) => fr(fr(at(a, b, c, k) * ax) + fr(at(a + 1, b, c, k) * fr(1 - ax)));
      const xv1 = l(ix, iy, iz), xv2 = l(ix, iy + 1, iz), xv3 = l(ix, iy, iz + 1), xv4 = l(ix, iy + 1, iz + 1);
      const yv1 = fr(fr(xv1 * ay) + fr(xv2 * fr(1 - ay)));
      const yv2 = fr(fr(xv3 * ay) + fr(xv4 * fr(1 - ay)));
      const zv = fr(fr(yv1 * az) + fr(yv2 * fr(1 - az)));
      out[k] = fr(zv * D);
    }
    return out;
  }
}

// ------------------------------------------------------------------------------------------
// Scalar helpers used by the generated code
// ------------------------------------------------------------------------------------------
const fround = Math.fround;

/** UE5 VectorMod (UnrealMathSSE), float32 at every step. */
export function vmod(x, y) {
  const div = fround(x / y);
  const t = Math.abs(div) >= 8388608 || div !== div ? div : Math.trunc(div);
  const r = fround(x - fround(y * t));
  const ay = Math.abs(y);
  const mn = r < ay ? r : ay; // _mm_min_ps(r, |y|)
  return -ay > mn ? -ay : mn; // _mm_max_ps(-|y|, mn)
}

/** _mm_round_ps nearest-even */
export function roundEven(x) {
  if (!isFinite(x)) return x;
  const f = Math.floor(x), d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** cvttps2dq */
export function f2i(x) {
  return x >= -2147483648 && x < 2147483648 ? x | 0 : -2147483648;
}

export function divi(a, b) {
  if (b === 0) return 0;
  if (a === -2147483648 && b === -1) return a;
  return (a / b) | 0;
}

const _h = new Float32Array(1), _hi = new Uint32Array(_h.buffer);
/** IEEE half bits -> float */
export function halfToFloat(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023;
  if (e === 0) return s * m * 5.960464477539063e-8;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}
/** float -> IEEE half bits, round-to-nearest-even */
export function floatToHalf(f) {
  _h[0] = f;
  const x = _hi[0];
  const sign = (x >>> 16) & 0x8000;
  const e = (x >>> 23) & 0xff;
  let m = x & 0x7fffff;
  if (e === 0xff) return sign | 0x7c00 | (m ? 0x200 : 0);
  let he = e - 127 + 15;
  if (he >= 31) return sign | 0x7c00;
  if (he <= 0) {
    if (he < -10) return sign;
    m |= 0x800000;
    const shift = 14 - he;
    let hm = m >>> shift;
    const rem = m & ((1 << shift) - 1), half = 1 << (shift - 1);
    if (rem > half || (rem === half && hm & 1)) hm++;
    return sign | hm;
  }
  let hm = m >>> 13;
  const rem = m & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && hm & 1)) {
    hm++;
    if (hm === 0x400) { hm = 0; he++; if (he >= 31) return sign | 0x7c00; }
  }
  return sign | (he << 10) | hm;
}

const HELPERS = { fround, vmod, roundEven, f2i, divi, halfToFloat, floatToHalf };

// ------------------------------------------------------------------------------------------
// Constant table / parameter store
// ------------------------------------------------------------------------------------------

const b64 = (s) => (s ? Uint8Array.from(atob(s), (c) => c.charCodeAt(0)) : new Uint8Array(0));
const asBytes = (x) => (x == null ? new Uint8Array(0) : typeof x === "string" ? b64(x) : x instanceof Uint8Array ? x : new Uint8Array(x));

/** Wrap bytes as a constant table {u8, f32, i32, dv, literalStart}. */
export function constantTableFromBytes(bytes, literalStart = 0) {
  const len = (bytes.length + 3) & ~3;
  const u8 = new Uint8Array(len);
  u8.set(bytes);
  return { u8, f32: new Float32Array(u8.buffer), i32: new Int32Array(u8.buffer), dv: new DataView(u8.buffer), literalStart };
}

/**
 * Build a VM constant table = [engine parameter structs][External parameter store][literals], the order of UE's
 * BuildConstantBufferTable. `engineSize` = bytes of engine structs in front of the External store, left zero for
 * the caller to fill:
 *   system scripts   32 = FNiagaraGlobalParameters (EngineDeltaTime at 0). Checked on all 5,578 cooked B1 system
 *                    scripts: each of their 102,178 non-literal constant reads is at 0 / 8 / 16 or at 32 + an
 *                    External parameter offset. (vvm.py's [store][32 B][literals] has the same literal start but
 *                    leaves 5,706 of those reads in its gap.)
 *   particle scripts Global + System + Owner + Emitter, and the same again plus a second External block for the
 *                    PREV_ values when the script spawns interpolated: NiagaraParams.js builds those tables.
 * The returned table carries `externalStart` (= engineSize) and `literalStart`.
 * @param {{parameterSize?:number, parameterData?:string|Uint8Array, data?:string|Uint8Array}} paramStore  executionParamStore
 * @param {string|Uint8Array} literals  ScriptLiterals bytes (base64 accepted)
 */
export function buildConstantTable(paramStore = {}, literals, { engineSize = 32 } = {}) {
  const pd = asBytes(paramStore.parameterData ?? paramStore.data);
  const lit = asBytes(literals);
  const size = +(paramStore.parameterSize ?? pd.length) || 0;
  const literalStart = engineSize + size;
  const bytes = new Uint8Array(literalStart + lit.length);
  bytes.set(pd.subarray(0, size), engineSize);
  bytes.set(lit, literalStart);
  const table = constantTableFromBytes(bytes, literalStart);
  table.externalStart = engineSize;
  return table;
}

const TYPE_COMPONENTS = {
  NiagaraFloat: ["f", 1], Float: ["f", 1], NiagaraInt32: ["i", 1], Int32: ["i", 1], NiagaraBool: ["i", 1],
  Bool: ["i", 1], Vector2f: ["f", 2], Vector2D: ["f", 2], Vector3f: ["f", 3], Vector: ["f", 3],
  NiagaraPosition: ["f", 3], Vector4f: ["f", 4], Vector4: ["f", 4], LinearColor: ["f", 4], Quat4f: ["f", 4],
  Quat: ["f", 4], Matrix44f: ["f", 16], Matrix: ["f", 16], NiagaraID: ["i", 2], NiagaraSpawnInfo: ["i", 4],
};
/** [kind 'f'|'i', components] for a Niagara type name (null = unknown, e.g. data interfaces). */
export function typeLayout(type) {
  return TYPE_COMPONENTS[type] || null;
}

/**
 * Named access to the External parameters of a constant table through an executionParamStore parameter list
 * ([{name, offset, type}], offsets in bytes into the store data). The store data starts at `base` in the table:
 * table.externalStart for tables from buildConstantTable.
 */
export class ParamStore {
  constructor(table, offsets = [], base = table.externalStart || 0) {
    this.table = table;
    this.base = base;
    this.byName = new Map(offsets.map((o) => [o.name, o]));
  }
  has(name) {
    return this.byName.has(name);
  }
  /** Byte offset of the parameter in the constant table (-1 when absent). */
  offset(name) {
    const o = this.byName.get(name);
    return o ? this.base + o.offset : -1;
  }
  /** number for 1-component types, array otherwise; bools return true/false. */
  get(name) {
    const o = this.byName.get(name);
    if (!o) return undefined;
    const [k, n] = typeLayout(o.type) || ["f", 1];
    const dv = this.table.dv, at = this.base + o.offset, out = [];
    for (let j = 0; j < n; j++) out.push(k === "f" ? dv.getFloat32(at + 4 * j, true) : dv.getInt32(at + 4 * j, true));
    if (o.type === "NiagaraBool" || o.type === "Bool") return out[0] !== 0;
    return n === 1 ? out[0] : out;
  }
  /** value: number | boolean | number[]; bools are stored as -1 / 0 (FNiagaraBool). */
  set(name, value) {
    const o = this.byName.get(name);
    if (!o) return false;
    const [k, n] = typeLayout(o.type) || ["f", Array.isArray(value) ? value.length : 1];
    const vals = typeof value === "boolean" ? [value ? -1 : 0] : Array.isArray(value) || ArrayBuffer.isView(value) ? value : [value];
    const dv = this.table.dv, at = this.base + o.offset;
    for (let j = 0; j < Math.min(n, vals.length); j++) {
      if (k === "f") dv.setFloat32(at + 4 * j, vals[j], true);
      else dv.setInt32(at + 4 * j, vals[j], true);
    }
    return true;
  }
}

// ------------------------------------------------------------------------------------------
// Data sets
// ------------------------------------------------------------------------------------------

/**
 * Allocate a structure-of-arrays data set binding with input == output arrays.
 * @param {number} numFloat  float components   @param {number} numInt int32 components
 * @param {number} capacity  instances           @param {number} numHalf half components
 */
export function createDataSet(numFloat, numInt, capacity, numHalf = 0) {
  const F = Array.from({ length: numFloat }, () => new Float32Array(capacity));
  const I = Array.from({ length: numInt }, () => new Int32Array(capacity));
  const H = Array.from({ length: numHalf }, () => new Uint16Array(capacity));
  return {
    inputF: F, inputI: I, inputH: H, inputOffset: 0,
    outputF: F, outputI: I, outputH: H, outputOffset: 0, outputCount: 0,
    idTable: [], freeIds: [], numFreeIds: 0, maxUsedId: -1, idAcquireTag: 0,
  };
}

/** Variable name -> {float:[component...], int:[...], half:[...]} from a cooked FNiagaraDataSetCompiledData. */
export function dataSetLayout(ds) {
  const m = new Map();
  const vars = ds.variables || [], lays = ds.variableLayouts || [];
  for (let k = 0; k < vars.length; k++) {
    const L = lays[k] || {}, li = L.LayoutInfo || {};
    const nf = (li.FloatComponentByteOffsets || []).length, ni = (li.Int32ComponentByteOffsets || []).length;
    const nh = (li.HalfComponentByteOffsets || []).length;
    m.set(vars[k].name, {
      float: Array.from({ length: nf }, (_, j) => L.FloatComponentStart + j),
      int: Array.from({ length: ni }, (_, j) => L.Int32ComponentStart + j),
      half: Array.from({ length: nh }, (_, j) => (L.HalfComponentStart || 0) + j),
    });
  }
  return m;
}

// ------------------------------------------------------------------------------------------
// Compiler
// ------------------------------------------------------------------------------------------

const FLOAT_BIN = {
  add: (a, b) => `${a} + ${b}`, sub: (a, b) => `${a} - ${b}`, mul: (a, b) => `${a} * ${b}`, div: (a, b) => `${a} / ${b}`,
  atan2: (a, b) => `Math.atan2(${a}, ${b})`, fmod: (a, b) => `vmod(${a}, ${b})`, pow: (a, b) => `Math.pow(${a}, ${b})`,
};
const FLOAT_UN = {
  rcp: (a) => `1 / ${a}`, rsq: (a) => `1 / fround(Math.sqrt(${a}))`, sqrt: (a) => `Math.sqrt(${a})`, neg: (a) => `-${a}`,
  abs: (a) => `Math.abs(${a})`, exp: (a) => `Math.exp(${a})`, exp2: (a) => `Math.pow(2, ${a})`, log: (a) => `Math.log(${a})`,
  log2: (a) => `Math.log2(${a})`, sin: (a) => `Math.sin(${a})`, cos: (a) => `Math.cos(${a})`, tan: (a) => `Math.tan(${a})`,
  asin: (a) => `Math.asin(${a})`, acos: (a) => `Math.acos(${a})`, atan: (a) => `Math.atan(${a})`, ceil: (a) => `Math.ceil(${a})`,
  floor: (a) => `Math.floor(${a})`, frac: (a) => `${a} - Math.trunc(${a})`, trunc: (a) => `Math.trunc(${a})`,
  round: (a) => `roundEven(${a})`, sign: (a) => `(${a} >= 0 ? 1 : -1)`,
};
const FLOAT_CMP = { cmplt: "<", cmple: "<=", cmpgt: ">", cmpge: ">=", cmpeq: "===", cmpneq: "!==" };
const INT_CMP = { cmplti: "<", cmplei: "<=", cmpgti: ">", cmpgei: ">=", cmpeqi: "===", cmpneqi: "!==" };
const INT_BIN = {
  addi: (a, b) => `(${a} + ${b}) | 0`, subi: (a, b) => `(${a} - ${b}) | 0`, muli: (a, b) => `Math.imul(${a}, ${b})`,
  divi: (a, b) => `divi(${a}, ${b})`, bit_and: (a, b) => `${a} & ${b}`, bit_or: (a, b) => `${a} | ${b}`,
  bit_xor: (a, b) => `${a} ^ ${b}`, bit_lshift: (a, b) => `${a} << ${b}`, bit_rshift: (a, b) => `${a} >> ${b}`,
  logic_and: (a, b) => `${a} & ${b}`, logic_or: (a, b) => `${a} | ${b}`, logic_xor: (a, b) => `${a} ^ ${b}`,
};
const INT_UN = {
  absi: (a) => `Math.abs(${a}) | 0`, negi: (a) => `-${a} | 0`, signi: (a) => `(${a} > 0 ? 1 : ${a} < 0 ? -1 : 0)`,
  bit_not: (a) => `~${a}`, logic_not: (a) => `~${a}`, i2b: (a) => `(${a} > 0 ? -1 : 0)`, b2i: (a) => `${a} & 1`,
  b2f: (a) => `${a} & 0x3f800000`,
};

/**
 * Compile a script into a JS kernel. opts:
 *   byteCode (Uint8Array | base64) or instructions (decoded), externalFunctions, numTempRegisters, name,
 *   missingExternal: "zero" (default: outputs left as 0) | "throw"
 */
export function compileScript(opts) {
  const externalFunctions = opts.externalFunctions || [];
  let instructions = opts.instructions;
  if (!instructions) {
    const { instructions: ins, error } = decode(asBytes(opts.byteCode), externalFunctions);
    if (error) throw new Error(`VectorVM decode failed (${opts.name || "script"}): ${JSON.stringify(error)}`);
    instructions = ins;
  }

  // register file size
  let maxReg = (opts.numTempRegisters | 0) - 1;
  const useReg = (r) => { if (r > maxReg) maxReg = r; };
  for (const ins of instructions) {
    const op = ins[1];
    if (opArity(op) && ins.length === 5) {
      ins[3].forEach((v, j) => { if (!(ins[2] & (1 << j))) useReg(v); });
      useReg(ins[4]);
    } else if (op === "exec_index") useReg(ins[2]);
    else if (op.startsWith("inputdata")) useReg(ins[4]);
    else if (op.startsWith("outputdata")) { useReg(ins[4]); if (!(ins[2] & 1)) useReg(ins[5]); }
    else if (op === "acquireindex") { if (!(ins[2] & 1)) useReg(ins[4]); useReg(ins[5]); }
    else if (op === "acquire_id" || op === "update_id") { useReg(ins[3]); useReg(ins[4]); }
    else if (op === "external_func_call") {
      for (const v of ins[4]) if (!extInputIsConstant(v)) useReg(extOperandRegister(v));
      for (const v of ins[5]) if (!extOutputIsDiscarded(v)) useReg(extOperandRegister(v));
    }
  }
  let nextScratch = maxReg + 1;
  const DISCARD = nextScratch++;

  const pro = []; // run-level prologue
  const body = []; // per-chunk statements (use n, cs = chunkStart, CH)
  const consts = new Map();
  const K = (off, kind) => {
    const key = kind + off;
    if (!consts.has(key)) {
      consts.set(key, true);
      pro.push(`const k${key} = C.dv.${kind === "f" ? "getFloat32" : "getInt32"}(${off}, true);`);
    }
    return `k${key}`;
  };
  const R = (r) => `${r} * CH + i`;
  const srcF = (t, j, v) => (t & (1 << j) ? K(v, "f") : `F[${R(v)}]`);
  const srcI = (t, j, v) => (t & (1 << j) ? K(v, "i") : `I[${R(v)}]`);
  const dsVars = new Map();
  const DS = (ds, what, comp) => {
    const key = `d${ds}_${what}${comp}`;
    if (!dsVars.has(key)) {
      dsVars.set(key, true);
      const arr = { inF: "inputF", inI: "inputI", inH: "inputH", outF: "outputF", outI: "outputI", outH: "outputH" }[what];
      pro.push(`const ${key} = D[${ds}].${arr}[${comp}];`);
      if (!pro.includes(`const d${ds} = D[${ds}];`)) pro.unshift(`const d${ds} = D[${ds}];`);
    }
    return key;
  };
  const loop = (stmt) => body.push(`for (let i = 0; i < n; i++) ${stmt}`);
  const usedDs = new Set();
  const extCalls = [];

  for (const ins of instructions) {
    const op = ins[1];
    if (op === "done" || op === "enter_stat_scope" || op === "exit_stat_scope") continue;
    if (op === "exec_index") { loop(`I[${R(ins[2])}] = base + i;`); continue; }
    if (op.startsWith("inputdata")) {
      const [, , ds, comp, dst] = ins;
      usedDs.add(ds);
      const kind = op.endsWith("float") ? "F" : op.endsWith("int32") ? "I" : "H";
      const arr = DS(ds, "in" + kind, comp);
      const idx = op.includes("noadvance") ? `d${ds}.inputOffset` : `io${ds} + i`;
      const v = kind === "H" ? `halfToFloat(${arr}[${idx}])` : `${arr}[${idx}]`;
      loop(`${kind === "I" ? "I" : "F"}[${R(dst)}] = ${v};`);
      continue;
    }
    if (op.startsWith("outputdata")) {
      const [, , t, ds, idxReg, sv, comp] = ins;
      usedDs.add(ds);
      const kind = op.endsWith("float") ? "F" : op.endsWith("int32") ? "I" : "H";
      const arr = DS(ds, "out" + kind, comp);
      const v = kind === "I" ? srcI(t, 0, sv) : kind === "F" ? srcF(t, 0, sv) : `floatToHalf(${srcF(t, 0, sv)})`;
      loop(`{ const x = I[${R(idxReg)}]; if (x !== -1) ${arr}[oo${ds} + x] = ${v}; }`);
      continue;
    }
    if (op === "acquireindex") {
      const [, , t, ds, sv, dst] = ins;
      usedDs.add(ds);
      loop(`I[${R(dst)}] = ${srcI(t, 0, sv)} !== 0 ? d${ds}.outputCount++ : -1;`);
      continue;
    }
    if (op === "acquire_id") {
      const [, , ds, idxDst, tagDst] = ins;
      usedDs.add(ds);
      loop(`{ I[${R(idxDst)}] = acquireId(d${ds}); I[${R(tagDst)}] = d${ds}.idAcquireTag; }`);
      continue;
    }
    if (op === "update_id") {
      const [, , ds, idReg, idxReg] = ins;
      usedDs.add(ds);
      loop(`updateId(d${ds}, I[${R(idReg)}], I[${R(idxReg)}]);`);
      continue;
    }
    if (op === "external_func_call") {
      const [, , fi, , srcs, dsts] = ins;
      const ci = extCalls.length;
      const inRegs = srcs.map((v) => (extInputIsConstant(v) ? nextScratch++ : extOperandRegister(v)));
      const inConst = srcs.map((v) => (extInputIsConstant(v) ? v : -1));
      const outRegs = dsts.map((v) => (extOutputIsDiscarded(v) ? DISCARD : extOperandRegister(v)));
      extCalls.push({ fi, inRegs, inConst, outRegs });
      srcs.forEach((v, j) => { if (extInputIsConstant(v)) loop(`I[${R(inRegs[j])}] = ${K(v, "i")};`); });
      body.push(`callExt(${ci}, n, cs);`);
      continue;
    }
    const k = opArity(op);
    if (!k || ins.length !== 5) throw new Error(`VectorVM: unhandled op ${op}`);
    const [, , t, s, dst] = ins;
    const f = (j) => srcF(t, j, s[j]);
    const n_ = (j) => srcI(t, j, s[j]);
    const D_F = `F[${R(dst)}]`, D_I = `I[${R(dst)}]`;
    if (FLOAT_BIN[op]) loop(`${D_F} = ${FLOAT_BIN[op](f(0), f(1))};`);
    else if (FLOAT_UN[op]) loop(`${D_F} = ${FLOAT_UN[op](f(0))};`);
    else if (FLOAT_CMP[op]) loop(`${D_I} = ${f(0)} ${FLOAT_CMP[op]} ${f(1)} ? -1 : 0;`);
    else if (INT_CMP[op]) loop(`${D_I} = ${n_(0)} ${INT_CMP[op]} ${n_(1)} ? -1 : 0;`);
    else if (INT_BIN[op]) loop(`${D_I} = ${INT_BIN[op](n_(0), n_(1))};`);
    else if (INT_UN[op]) loop(`${D_I} = ${INT_UN[op](n_(0))};`);
    else switch (op) {
      case "mad": loop(`${D_F} = fround(${f(0)} * ${f(1)}) + ${f(2)};`); break;
      case "lerp": loop(`{ const a = ${f(0)}; ${D_F} = fround(fround(${f(1)} - a) * ${f(2)}) + a; }`); break;
      case "min": loop(`{ const a = ${f(0)}, b = ${f(1)}; ${D_F} = a < b ? a : b; }`); break;
      case "max": loop(`{ const a = ${f(0)}, b = ${f(1)}; ${D_F} = a > b ? a : b; }`); break;
      case "clamp": loop(`{ const a = ${f(0)}, b = ${f(1)}, c = ${f(2)}; const m = a > b ? a : b; ${D_F} = m < c ? m : c; }`); break;
      case "step": loop(`${D_F} = fround(${f(1)} - ${f(0)}) >= 0 ? 1 : 0;`); break;
      case "select": loop(`{ const m = ${n_(0)}; ${D_I} = (${n_(1)} & m) | (${n_(2)} & ~m); }`); break;
      case "mini": loop(`{ const a = ${n_(0)}, b = ${n_(1)}; ${D_I} = a < b ? a : b; }`); break;
      case "maxi": loop(`{ const a = ${n_(0)}, b = ${n_(1)}; ${D_I} = a > b ? a : b; }`); break;
      case "clampi": loop(`{ const a = ${n_(0)}, b = ${n_(1)}, c = ${n_(2)}; const m = a > b ? a : b; ${D_I} = m < c ? m : c; }`); break;
      case "f2i": loop(`${D_I} = f2i(${f(0)});`); break;
      case "i2f": loop(`${D_F} = ${n_(0)};`); break;
      case "f2b": loop(`${D_I} = ${f(0)} > 0 ? -1 : 0;`); break;
      case "random": body.push(`for (let i = 0; i < n4; i++) { const r = RS.frac(); if (i < n) ${D_F} = r * ${f(0)}; }`); break;
      case "randomi": body.push(`for (let i = 0; i < n4; i++) { const r = Math.trunc(fround(RS.frac() * 32767)); if (i < n) ${D_I} = r & ${n_(0)}; }`); break;
      case "noise":
        body.push(`for (let g = 0; g < n4; g += 4) { let i = g; const x = i < n ? ${f(0)} : 0; i = g + 1; const y = i < n ? ${f(0)} : 0; i = g + 2; const z = i < n ? ${f(0)} : 0;` +
          ` NT.sample(x, y, z, NV); for (i = g; i < g + 4 && i < n; i++) ${D_F} = NV[i - g]; }`);
        break;
      case "noise2D": loop(`${D_F} = NT.sample(${f(0)}, ${f(1)}, 0, NV)[0];`); break;
      case "noise3D": loop(`${D_F} = NT.sample(${f(0)}, ${f(1)}, ${f(2)}, NV)[0];`); break;
      default: throw new Error(`VectorVM: unhandled op ${op}`);
    }
  }

  const numRegs = nextScratch;
  for (const ds of usedDs) {
    if (!pro.includes(`const d${ds} = D[${ds}];`)) pro.unshift(`const d${ds} = D[${ds}];`);
  }
  const ioDecl = [...usedDs].map((ds) => `const io${ds} = d${ds}.inputOffset + cs, oo${ds} = d${ds}.outputOffset;`).join(" ");
  const src =
    `"use strict";\n` +
    `const D = ctx.dataSets || [], C = ctx.constants, RS = ctx.random, NT = ctx.noise, NV = new Float32Array(4);\n` +
    `const CH = st.CH, F = st.F, I = st.I, total = ctx.numInstances | 0, start = ctx.startInstance | 0;\n` +
    pro.join("\n") + "\n" +
    `for (let cs = 0; cs < total; cs += CH) {\n` +
    `const n = Math.min(CH, total - cs), n4 = (n + 3) & ~3, base = start + cs; ${ioDecl}\n` +
    body.join("\n") + `\n}\nreturn ctx;`;
  const fnName = "vvm_" + (opts.name || "script").replace(/[^A-Za-z0-9_]/g, "_");
  const fn = new Function("H", "acquireId", "updateId", "callExt",
    `const { fround, vmod, roundEven, f2i, divi, halfToFloat, floatToHalf } = H;\nreturn function ${fnName}(ctx, st) {\n${src}\n};`)(
    HELPERS, acquireId, updateId, (ci, n, cs) => callExt(ci, n, cs));

  let state = null;
  const ensureState = (CH) => {
    if (state && state.CH === CH) return state;
    const buf = new ArrayBuffer(numRegs * CH * 4);
    const F = new Float32Array(buf), I = new Int32Array(buf);
    const views = (r) => ({ f: F.subarray(r * CH, r * CH + CH), i: I.subarray(r * CH, r * CH + CH) });
    const calls = extCalls.map((c) => {
      const ins = c.inRegs.map(views), outs = c.outRegs.map(views);
      return {
        fi: c.fi,
        call: { n: 0, chunkStart: 0, startInstance: 0, inF: ins.map((v) => v.f), inI: ins.map((v) => v.i), inConst: c.inConst,
          outF: outs.map((v) => v.f), outI: outs.map((v) => v.i), ctx: null, name: externalFunctions[c.fi]?.name },
      };
    });
    state = { CH, F, I, calls };
    return state;
  };
  let curCtx = null;
  const missing = opts.missingExternal || "zero";
  const callExt = (ci, n, cs) => {
    const c = state.calls[ci];
    const fn = curCtx.externals && curCtx.externals[c.fi];
    c.call.n = n; c.call.chunkStart = cs; c.call.startInstance = curCtx.startInstance | 0; c.call.ctx = curCtx;
    if (fn) fn(c.call);
    else if (missing === "throw") throw new Error(`VectorVM: external function #${c.fi} ${c.call.name} not bound`);
    else for (const o of c.call.outI) o.fill(0, 0, n);
  };
  return {
    name: opts.name,
    instructions,
    externalFunctions,
    numRegisters: numRegs,
    get source() { return src; },
    run(ctx) {
      const st = ensureState(ctx.chunkSize || 128);
      if (!ctx.constants) ctx.constants = constantTableFromBytes(new Uint8Array(4));
      else if (!ctx.constants.dv) ctx.constants = constantTableFromBytes(asBytes(ctx.constants));
      if (!ctx.random) ctx.random = new RandomStream(0);
      if (!ctx.noise) ctx.noise = defaultNoise || (defaultNoise = new NoiseTable(0));
      curCtx = ctx;
      try { return fn(ctx, st); } finally { curCtx = null; }
    },
  };
}
let defaultNoise = null;

/** acquire_id: pop a free ID (UE FreeIDTable[--NumFreeIDs]); when none is free a new ID = idTable.length is minted. */
function acquireId(d) {
  let id;
  if (d.numFreeIds > 0) id = d.freeIds[--d.numFreeIds];
  else { id = d.idTable.length; d.idTable.push(-1); }
  if (id > d.maxUsedId) d.maxUsedId = id;
  return id;
}
/** update_id: IDTable[id] = outputOffset + index; a killed instance (index -1) returns its ID to the free list. */
function updateId(d, id, index) {
  if (index === -1) {
    d.freeIds[d.numFreeIds++] = id;
    if (id < d.idTable.length) d.idTable[id] = -1;
  } else {
    while (d.idTable.length <= id) d.idTable.push(-1);
    d.idTable[id] = d.outputOffset + index;
    if (id > d.maxUsedId) d.maxUsedId = id;
  }
}
