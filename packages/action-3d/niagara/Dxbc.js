// DXBC container parser, Shader Model 4/5 token decoder and a disassembler whose text matches
// D3DDisassemble (d3dcompiler_47) for shaders without reflection data (RDEF stripped, as in
// UE's cooked shader library).
//
// API
//   findDxbc(bytes) -> { offset, size } | null          locate 'DXBC' (skips UE's header)
//   parseUEShaderCode(bytes) -> { prefix, dxbc, optional, uniformBufferNames, resourceCounts }
//       UE cooked D3D shader code: [prefix][DXBC][optional data entries][u32 optionalSize].
//       optional: Map<char, Uint8Array>; 'u' = uniform buffer names indexed by CB slot ("" = $Globals),
//       'p' = packed resource counts { flags, samplers, srvs, cbs, uavs }.
//   parseDxbc(bytes) -> { chunks: [{ fourcc, offset, size, data }], chunk(fourcc) }
//   buildDxbc([{ fourcc, data }]) -> Uint8Array          container with a valid checksum
//   dxbcChecksum(bytes) -> Uint8Array(16)                the container hash (bytes 4..20)
//   decodeProgram(u32Tokens) -> Program                   decode a SHEX/SHDR token stream
//   decodeDxbc(bytes) -> Program (+ .container, .inputSignature, .outputSignature, .instructionSlots)
//   disassemble(bytesOrProgram) -> string                D3DDisassemble-compatible text
//   operandName / OP / OPERAND / opcodeName              tables
//
// Program = {
//   type: 'cs'|'ps'|..., major, minor,
//   instructions: Instr[]         // declarations and code, in token order
//   tempCount, indexableTemps: Map<reg,{size,components}>, tgsm: Map<g,{raw,stride,count,bytes}>,
//   threadGroup: [x,y,z], cbs: Map<slot,{size,dynamic}>, samplers: Map<slot,{mode}>,
//   srvs / uavs: Map<slot,{kind:'typed'|'raw'|'structured', dim, returnType:[4], stride, glc, counter}>,
//   inputs: Operand[] (dcl_input), icb: Uint32Array|null, globalFlags }
// Instr = { op, name, length, operands: Operand[], saturate, test ('z'|'nz'), precise (mask),
//   resinfoType, syncFlags, offsets:[u,v,w]|null, resDim|null, resStride, resReturn:[4]|null,
//   decl-specific fields (count, size, components, stride, flags, dims, returnType, mode, icb) }
// Operand = { type, numComponents (0|1|4|n), selMode ('mask'|'swizzle'|'select1'|null), mask (4 bits),
//   swizzle:[4] (component per lane), indices: [{ imm, rel: Operand|null }], modifier (0 none,
//   1 neg, 2 abs, 3 -|abs|), imm: Uint32Array (literal bits), minPrecision, nonUniform }

export const OPERAND = {
  TEMP: 0, INPUT: 1, OUTPUT: 2, INDEXABLE_TEMP: 3, IMM32: 4, IMM64: 5, SAMPLER: 6, RESOURCE: 7,
  CONSTANT_BUFFER: 8, IMMEDIATE_CONSTANT_BUFFER: 9, LABEL: 10, INPUT_PRIMITIVEID: 11, OUTPUT_DEPTH: 12,
  NULL: 13, RASTERIZER: 14, OUTPUT_COVERAGE_MASK: 15, STREAM: 16, FUNCTION_BODY: 17, FUNCTION_TABLE: 18,
  INTERFACE: 19, FUNCTION_INPUT: 20, FUNCTION_OUTPUT: 21, OUTPUT_CONTROL_POINT_ID: 22,
  INPUT_FORK_INSTANCE_ID: 23, INPUT_JOIN_INSTANCE_ID: 24, INPUT_CONTROL_POINT: 25,
  OUTPUT_CONTROL_POINT: 26, INPUT_PATCH_CONSTANT: 27, INPUT_DOMAIN_POINT: 28, THIS_POINTER: 29,
  UAV: 30, TGSM: 31, THREAD_ID: 32, THREAD_GROUP_ID: 33, THREAD_ID_IN_GROUP: 34, INPUT_COVERAGE_MASK: 35,
  THREAD_ID_IN_GROUP_FLATTENED: 36, INPUT_GS_INSTANCE_ID: 37, OUTPUT_DEPTH_GE: 38, OUTPUT_DEPTH_LE: 39,
  CYCLE_COUNTER: 40,
};

const OPERAND_PREFIX = [
  "r", "v", "o", "x", "l", "d", "s", "t", "cb", "icb", "label", "vPrim", "oDepth", "null", "rasterizer",
  "oMask", "m", "fb", "ft", "fp", "fi", "fo", "vOutputControlPointID", "vForkInstanceID",
  "vJoinInstanceID", "vicp", "vocp", "vpc", "vDomain", "this", "u", "g", "vThreadID", "vThreadGroupID",
  "vThreadIDInGroup", "vCoverage", "vThreadIDInGroupFlattened", "vGSInstanceID", "oDepthGE", "oDepthLE",
  "vCycleCounter",
];

export function operandName(type) {
  return OPERAND_PREFIX[type] ?? `operand${type}`;
}

// prettier-ignore
const OPCODE_NAMES = [
  "add", "and", "break", "breakc", "call", "callc", "case", "continue", "continuec", "cut", "default",
  "deriv_rtx", "deriv_rty", "discard", "div", "dp2", "dp3", "dp4", "else", "emit", "emit_then_cut",
  "endif", "endloop", "endswitch", "eq", "exp", "frc", "ftoi", "ftou", "ge", "iadd", "if", "ieq", "ige",
  "ilt", "imad", "imax", "imin", "imul", "ine", "ineg", "ishl", "ishr", "itof", "label", "ld", "ld_ms",
  "log", "loop", "lt", "mad", "min", "max", "customdata", "mov", "movc", "mul", "ne", "nop", "not", "or",
  "resinfo", "ret", "retc", "round_ne", "round_ni", "round_pi", "round_z", "rsq", "sample", "sample_c",
  "sample_c_lz", "sample_l", "sample_d", "sample_b", "sqrt", "switch", "sincos", "udiv", "ult", "uge",
  "umul", "umad", "umax", "umin", "ushr", "utof", "xor",
  "dcl_resource", "dcl_constantbuffer", "dcl_sampler", "dcl_indexRange", "dcl_outputtopology",
  "dcl_inputprimitive", "dcl_maxout", "dcl_input", "dcl_input_sgv", "dcl_input_siv", "dcl_input_ps",
  "dcl_input_ps_sgv", "dcl_input_ps_siv", "dcl_output", "dcl_output_sgv", "dcl_output_siv", "dcl_temps",
  "dcl_indexableTemp", "dcl_globalFlags", "reserved107",
  "lod", "gather4", "samplepos", "sampleinfo", "reserved112",
  "hs_decls", "hs_control_point_phase", "hs_fork_phase", "hs_join_phase", "emit_stream", "cut_stream",
  "emit_then_cut_stream", "fcall", "bufinfo", "deriv_rtx_coarse", "deriv_rtx_fine", "deriv_rty_coarse",
  "deriv_rty_fine", "gather4_c", "gather4_po", "gather4_po_c", "rcp", "f32tof16", "f16tof32", "uaddc",
  "usubb", "countbits", "firstbit_hi", "firstbit_lo", "firstbit_shi", "ubfe", "ibfe", "bfi", "bfrev",
  "swapc", "dcl_stream", "dcl_function_body", "dcl_function_table", "dcl_interface",
  "dcl_input_control_point_count", "dcl_output_control_point_count", "dcl_tessellator_domain",
  "dcl_tessellator_partitioning", "dcl_tessellator_output_primitive", "dcl_hs_max_tessfactor",
  "dcl_hs_fork_phase_instance_count", "dcl_hs_join_phase_instance_count", "dcl_thread_group",
  "dcl_uav_typed", "dcl_uav_raw", "dcl_uav_structured", "dcl_tgsm_raw", "dcl_tgsm_structured",
  "dcl_resource_raw", "dcl_resource_structured", "ld_uav_typed", "store_uav_typed", "ld_raw",
  "store_raw", "ld_structured", "store_structured", "atomic_and", "atomic_or", "atomic_xor",
  "atomic_cmp_store", "atomic_iadd", "atomic_imax", "atomic_imin", "atomic_umax", "atomic_umin",
  "imm_atomic_alloc", "imm_atomic_consume", "imm_atomic_iadd", "imm_atomic_and", "imm_atomic_or",
  "imm_atomic_xor", "imm_atomic_exch", "imm_atomic_cmp_exch", "imm_atomic_imax", "imm_atomic_imin",
  "imm_atomic_umax", "imm_atomic_umin", "sync", "dadd", "dmax", "dmin", "dmul", "deq", "dge", "dlt",
  "dne", "dmov", "dmovc", "dtof", "ftod", "eval_snapped", "eval_sample_index", "eval_centroid",
  "dcl_gsinstances", "abort", "debug_break", "reserved209", "ddiv", "dfma", "drcp", "msad", "dtoi",
  "dtou", "itod", "utod",
];

export const OP = Object.freeze(Object.fromEntries(OPCODE_NAMES.map((n, i) => [n.toUpperCase(), i])));

export function opcodeName(op) {
  return OPCODE_NAMES[op] ?? `opcode${op}`;
}

export const RESOURCE_DIM = [
  "unknown", "buffer", "texture1d", "texture2d", "texture2dms", "texture3d", "texturecube",
  "texture1darray", "texture2darray", "texture2dmsarray", "texturecubearray", "raw_buffer",
  "structured_buffer",
];
export const RETURN_TYPE = ["", "unorm", "snorm", "sint", "uint", "float", "mixed", "double", "continued", "unused"];

const PROGRAM_TYPE = ["ps", "vs", "gs", "hs", "ds", "cs"];

// ---------------------------------------------------------------------------------------------
// Container

export function findDxbc(bytes) {
  const b = toU8(bytes);
  for (let i = 0; i + 32 <= b.length; i++) {
    if (b[i] === 0x44 && b[i + 1] === 0x58 && b[i + 2] === 0x42 && b[i + 3] === 0x43) {
      const dv = new DataView(b.buffer, b.byteOffset + i);
      const size = dv.getUint32(24, true);
      if (size >= 32 && i + size <= b.length) return { offset: i, size };
    }
  }
  return null;
}

export function parseUEShaderCode(bytes) {
  const b = toU8(bytes);
  const loc = findDxbc(b);
  if (!loc) throw new Error("no DXBC container found");
  const prefix = b.subarray(0, loc.offset);
  const dxbc = b.subarray(loc.offset, loc.offset + loc.size);
  const tail = b.subarray(loc.offset + loc.size);
  const optional = new Map();
  let uniformBufferNames = null;
  let resourceCounts = null;
  if (tail.length >= 4) {
    const dv = new DataView(tail.buffer, tail.byteOffset, tail.length);
    const optSize = dv.getUint32(tail.length - 4, true);
    if (optSize === tail.length) {
      let p = 0;
      while (p + 5 <= tail.length - 4) {
        const key = String.fromCharCode(tail[p]);
        const len = dv.getUint32(p + 1, true);
        if (p + 5 + len > tail.length - 4) break;
        optional.set(key, tail.subarray(p + 5, p + 5 + len));
        p += 5 + len;
      }
      const p5 = optional.get("p");
      if (p5 && p5.length >= 5) {
        resourceCounts = { flags: p5[0], samplers: p5[1], srvs: p5[2], cbs: p5[3], uavs: p5[4] };
      }
      const u = optional.get("u");
      if (u && u.length >= 4) uniformBufferNames = readFStringArray(u);
    }
  }
  return { prefix, dxbc, optional, uniformBufferNames, resourceCounts };
}

function readFStringArray(u) {
  const dv = new DataView(u.buffer, u.byteOffset, u.length);
  const n = dv.getInt32(0, true);
  const out = [];
  let p = 4;
  for (let i = 0; i < n && p + 4 <= u.length; i++) {
    const len = dv.getInt32(p, true);
    p += 4;
    if (len === 0) out.push("");
    else if (len > 0) {
      let s = "";
      for (let k = 0; k < len - 1; k++) s += String.fromCharCode(u[p + k]);
      out.push(s);
      p += len;
    } else {
      let s = "";
      for (let k = 0; k < -len - 1; k++) s += String.fromCharCode(dv.getUint16(p + k * 2, true));
      out.push(s);
      p += -len * 2;
    }
  }
  return out;
}

export function parseDxbc(bytes) {
  let b = toU8(bytes);
  const loc = findDxbc(b);
  if (!loc) throw new Error("no DXBC container found");
  b = b.subarray(loc.offset, loc.offset + loc.size);
  const dv = new DataView(b.buffer, b.byteOffset, b.length);
  const count = dv.getUint32(28, true);
  const chunks = [];
  for (let i = 0; i < count; i++) {
    const off = dv.getUint32(32 + i * 4, true);
    const fourcc = String.fromCharCode(b[off], b[off + 1], b[off + 2], b[off + 3]);
    const size = dv.getUint32(off + 4, true);
    chunks.push({ fourcc, offset: off + 8, size, data: b.subarray(off + 8, off + 8 + size) });
  }
  return { bytes: b, chunks, chunk: (cc) => chunks.find((c) => c.fourcc === cc) ?? null };
}

// DXBC container hash: MD5 over bytes [20, end) with D3D's own final-block layout.
export function dxbcChecksum(bytes) {
  const b = toU8(bytes);
  const data = b.subarray(20);
  const size = data.length;
  const nbits = (size * 8) >>> 0;
  const part2 = ((nbits >>> 2) | 1) >>> 0;
  const st = new Uint32Array([0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]);
  const blk = new Uint8Array(64);
  const words = new Uint32Array(16);
  const run = (u8) => {
    for (let i = 0; i < 16; i++) words[i] = u8[i * 4] | (u8[i * 4 + 1] << 8) | (u8[i * 4 + 2] << 16) | (u8[i * 4 + 3] << 24);
    md5Block(st, words);
  };
  const full = size - (size % 64);
  for (let i = 0; i < full; i += 64) run(data.subarray(i, i + 64));
  const left = data.subarray(full);
  const dv = new DataView(blk.buffer);
  blk.fill(0);
  if (left.length >= 56) {
    blk.set(left);
    blk[left.length] = 0x80;
    run(blk);
    blk.fill(0);
    dv.setUint32(0, nbits, true);
    dv.setUint32(60, part2, true);
    run(blk);
  } else {
    dv.setUint32(0, nbits, true);
    blk.set(left, 4);
    blk[4 + left.length] = 0x80;
    dv.setUint32(60, part2, true);
    run(blk);
  }
  return new Uint8Array(st.buffer.slice(0));
}

const MD5_S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

function md5Block(st, m) {
  let a = st[0], b = st[1], c = st[2], d = st[3];
  for (let i = 0; i < 64; i++) {
    let f, g;
    if (i < 16) {
      f = (b & c) | (~b & d);
      g = i;
    } else if (i < 32) {
      f = (d & b) | (~d & c);
      g = (5 * i + 1) & 15;
    } else if (i < 48) {
      f = b ^ c ^ d;
      g = (3 * i + 5) & 15;
    } else {
      f = c ^ (b | ~d);
      g = (7 * i) & 15;
    }
    f = (f + a + MD5_K[i] + m[g]) | 0;
    a = d;
    d = c;
    c = b;
    const s = MD5_S[(i >> 4) * 4 + (i & 3)];
    b = (b + ((f << s) | (f >>> (32 - s)))) | 0;
  }
  st[0] += a;
  st[1] += b;
  st[2] += c;
  st[3] += d;
}

export function buildDxbc(chunks) {
  const n = chunks.length;
  let size = 32 + 4 * n;
  for (const c of chunks) size += 8 + c.data.byteLength;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  out.set([0x44, 0x58, 0x42, 0x43]);
  dv.setUint32(20, 1, true);
  dv.setUint32(24, size, true);
  dv.setUint32(28, n, true);
  let p = 32 + 4 * n;
  chunks.forEach((c, i) => {
    dv.setUint32(32 + i * 4, p, true);
    for (let k = 0; k < 4; k++) out[p + k] = c.fourcc.charCodeAt(k);
    dv.setUint32(p + 4, c.data.byteLength, true);
    out.set(toU8(c.data), p + 8);
    p += 8 + c.data.byteLength;
  });
  out.set(dxbcChecksum(out), 4);
  return out;
}

function toU8(bytes) {
  if (bytes instanceof Uint8Array) return bytes;
  if (bytes instanceof ArrayBuffer) return new Uint8Array(bytes);
  if (ArrayBuffer.isView(bytes)) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  throw new TypeError("expected bytes");
}

function chunkU32(chunk) {
  const d = chunk.data;
  if ((d.byteOffset & 3) === 0) return new Uint32Array(d.buffer, d.byteOffset, d.length >>> 2);
  return new Uint32Array(d.slice().buffer, 0, d.length >>> 2);
}

function parseSignature(chunk) {
  if (!chunk) return [];
  const d = chunk.data;
  const dv = new DataView(d.buffer, d.byteOffset, d.length);
  const n = dv.getUint32(0, true);
  const stride = chunk.fourcc === "ISG1" || chunk.fourcc === "OSG1" ? 32 : 24;
  const base = stride === 32 ? 12 : 8;
  const out = [];
  for (let i = 0; i < n; i++) {
    let p = 8 + i * stride;
    if (stride === 32) p += 4; // stream
    const nameOff = dv.getUint32(p, true);
    let name = "";
    for (let k = nameOff; k < d.length && d[k]; k++) name += String.fromCharCode(d[k]);
    out.push({
      name,
      semanticIndex: dv.getUint32(p + 4, true),
      systemValue: dv.getUint32(p + 8, true),
      componentType: dv.getUint32(p + 12, true),
      register: dv.getUint32(p + 16, true),
      mask: d[p + 20],
      rwMask: d[p + 21],
    });
  }
  void base;
  return out;
}

// ---------------------------------------------------------------------------------------------
// Token decoding

export function decodeDxbc(bytes) {
  const c = parseDxbc(bytes);
  const shex = c.chunk("SHEX") ?? c.chunk("SHDR");
  if (!shex) throw new Error("DXBC has no SHEX/SHDR chunk (DXIL/SM6 is not supported)");
  const prog = decodeProgram(chunkU32(shex));
  prog.container = c;
  // null when the chunk is absent: D3DDisassemble prints its comment header (and the slot-count
  // footer) only when both signature chunks exist
  const isg = c.chunk("ISGN") ?? c.chunk("ISG1");
  const osg = c.chunk("OSGN") ?? c.chunk("OSG1") ?? c.chunk("OSG5");
  prog.inputSignature = isg ? parseSignature(isg) : null;
  prog.outputSignature = osg ? parseSignature(osg) : null;
  const stat = c.chunk("STAT");
  prog.instructionSlots = stat && stat.size >= 4 ? new DataView(stat.data.buffer, stat.data.byteOffset).getUint32(0, true) : 0;
  return prog;
}

export function decodeProgram(tokens) {
  const ver = tokens[0];
  const prog = {
    type: PROGRAM_TYPE[ver >>> 16] ?? `type${ver >>> 16}`,
    major: (ver >>> 4) & 0xf,
    minor: ver & 0xf,
    instructions: [],
    tempCount: 0,
    indexableTemps: new Map(),
    tgsm: new Map(),
    threadGroup: [1, 1, 1],
    cbs: new Map(),
    samplers: new Map(),
    srvs: new Map(),
    uavs: new Map(),
    inputs: [],
    icb: null,
    globalFlags: 0,
  };
  const end = Math.min(tokens[1], tokens.length);
  let p = 2;
  while (p < end) {
    const ins = decodeInstruction(tokens, p, prog);
    prog.instructions.push(ins);
    p += ins.length;
  }
  return prog;
}

function decodeInstruction(tk, start, prog) {
  const t0 = tk[start];
  const op = t0 & 0x7ff;
  let length = (t0 >>> 24) & 0x7f;
  const ins = {
    op,
    name: opcodeName(op),
    offset: start,
    length,
    operands: [],
    saturate: false,
    test: null,
    precise: 0,
    offsets: null,
    resDim: null,
    resStride: 0,
    resReturn: null,
  };
  if (op === OP.CUSTOMDATA) {
    ins.customClass = t0 >>> 11;
    ins.length = length = tk[start + 1];
    if (ins.customClass === 3) {
      ins.icb = tk.slice(start + 2, start + length);
      prog.icb = ins.icb;
    }
    return ins;
  }
  if (length === 0) throw new Error(`zero-length instruction ${ins.name} at token ${start}`);
  const end = start + length;
  let p = start + 1;
  // extended opcode tokens
  let ext = t0 >>> 31;
  while (ext) {
    const e = tk[p++];
    ext = e >>> 31;
    const et = e & 0x3f;
    if (et === 1) {
      ins.offsets = [sext4(e >>> 9), sext4(e >>> 13), sext4(e >>> 17)];
    } else if (et === 2) {
      ins.resDim = (e >>> 6) & 0x1f;
      ins.resStride = (e >>> 11) & 0xfff;
    } else if (et === 3) {
      ins.resReturn = [(e >>> 6) & 0xf, (e >>> 10) & 0xf, (e >>> 14) & 0xf, (e >>> 18) & 0xf];
    }
  }
  const ctl = t0 >>> 11;
  switch (op) {
    case OP.DCL_GLOBALFLAGS:
      ins.flags = ctl & 0x1fff;
      prog.globalFlags = ins.flags;
      return ins;
    case OP.DCL_TEMPS:
      ins.count = tk[p];
      prog.tempCount = ins.count;
      return ins;
    case OP.DCL_INDEXABLETEMP:
      ins.reg = tk[p];
      ins.size = tk[p + 1];
      ins.components = tk[p + 2];
      prog.indexableTemps.set(ins.reg, { size: ins.size, components: ins.components });
      return ins;
    case OP.DCL_THREAD_GROUP:
      ins.dims = [tk[p], tk[p + 1], tk[p + 2]];
      prog.threadGroup = ins.dims;
      return ins;
    case OP.DCL_HS_MAX_TESSFACTOR:
      ins.value = tk[p];
      return ins;
    case OP.DCL_FUNCTION_BODY:
    case OP.DCL_FUNCTION_TABLE:
    case OP.DCL_INTERFACE:
    case OP.DCL_INPUT_CONTROL_POINT_COUNT:
    case OP.DCL_OUTPUT_CONTROL_POINT_COUNT:
    case OP.DCL_TESSELLATOR_DOMAIN:
    case OP.DCL_TESSELLATOR_PARTITIONING:
    case OP.DCL_TESSELLATOR_OUTPUT_PRIMITIVE:
    case OP.DCL_GSINSTANCES:
    case OP.DCL_MAXOUT:
    case OP.DCL_HS_FORK_PHASE_INSTANCE_COUNT:
    case OP.DCL_HS_JOIN_PHASE_INSTANCE_COUNT:
      ins.raw = tk.slice(p, end);
      return ins;
    default:
      break;
  }
  switch (op) {
    case OP.DCL_RESOURCE: {
      ins.dim = ctl & 0x1f;
      ins.sampleCount = (ctl >>> 5) & 0x7f;
      ins.operands.push(decodeOperand(tk, p, (o, np) => (p = np)));
      const rt = tk[p++];
      ins.returnType = [rt & 0xf, (rt >>> 4) & 0xf, (rt >>> 8) & 0xf, (rt >>> 12) & 0xf];
      prog.srvs.set(ins.operands[0].indices[0].imm, { kind: "typed", dim: ins.dim, returnType: ins.returnType, stride: 0 });
      return ins;
    }
    case OP.DCL_UAV_TYPED: {
      ins.dim = ctl & 0x1f;
      ins.glc = (ctl >>> 5) & 1;
      ins.rov = (ctl >>> 6) & 1;
      ins.operands.push(decodeOperand(tk, p, (o, np) => (p = np)));
      const rt = tk[p++];
      ins.returnType = [rt & 0xf, (rt >>> 4) & 0xf, (rt >>> 8) & 0xf, (rt >>> 12) & 0xf];
      prog.uavs.set(ins.operands[0].indices[0].imm, { kind: "typed", dim: ins.dim, returnType: ins.returnType, stride: 0, glc: ins.glc });
      return ins;
    }
    case OP.DCL_UAV_RAW:
    case OP.DCL_RESOURCE_RAW: {
      ins.glc = (ctl >>> 5) & 1;
      ins.rov = (ctl >>> 6) & 1;
      ins.operands.push(decodeOperand(tk, p, (o, np) => (p = np)));
      const m = op === OP.DCL_UAV_RAW ? prog.uavs : prog.srvs;
      m.set(ins.operands[0].indices[0].imm, { kind: "raw", dim: 11, returnType: [6, 6, 6, 6], stride: 4, glc: ins.glc });
      return ins;
    }
    case OP.DCL_UAV_STRUCTURED:
    case OP.DCL_RESOURCE_STRUCTURED: {
      ins.glc = (ctl >>> 5) & 1;
      ins.rov = (ctl >>> 6) & 1;
      ins.counter = (ctl >>> 12) & 1;
      ins.operands.push(decodeOperand(tk, p, (o, np) => (p = np)));
      ins.stride = tk[p++];
      const m = op === OP.DCL_UAV_STRUCTURED ? prog.uavs : prog.srvs;
      m.set(ins.operands[0].indices[0].imm, { kind: "structured", dim: 12, returnType: [6, 6, 6, 6], stride: ins.stride, glc: ins.glc, counter: ins.counter });
      return ins;
    }
    case OP.DCL_TGSM_RAW:
      ins.operands.push(decodeOperand(tk, p, (o, np) => (p = np)));
      ins.bytes = tk[p++];
      prog.tgsm.set(ins.operands[0].indices[0].imm, { raw: true, stride: 4, count: ins.bytes >>> 2, bytes: ins.bytes });
      return ins;
    case OP.DCL_TGSM_STRUCTURED:
      ins.operands.push(decodeOperand(tk, p, (o, np) => (p = np)));
      ins.stride = tk[p++];
      ins.count = tk[p++];
      prog.tgsm.set(ins.operands[0].indices[0].imm, { raw: false, stride: ins.stride, count: ins.count, bytes: ins.stride * ins.count });
      return ins;
    case OP.DCL_CONSTANTBUFFER: {
      ins.dynamic = ctl & 1;
      ins.operands.push(decodeOperand(tk, p, (o, np) => (p = np)));
      const o = ins.operands[0];
      prog.cbs.set(o.indices[0].imm, { size: o.indices[1]?.imm ?? 0, dynamic: !!ins.dynamic });
      return ins;
    }
    case OP.DCL_SAMPLER:
      ins.mode = ctl & 0xf;
      ins.operands.push(decodeOperand(tk, p, (o, np) => (p = np)));
      prog.samplers.set(ins.operands[0].indices[0].imm, { mode: ins.mode });
      return ins;
    case OP.DCL_INPUT_SIV:
    case OP.DCL_INPUT_SGV:
    case OP.DCL_OUTPUT_SIV:
    case OP.DCL_OUTPUT_SGV:
    case OP.DCL_INPUT_PS_SIV:
    case OP.DCL_INPUT_PS_SGV:
      ins.interp = ctl & 0xf;
      ins.operands.push(decodeOperand(tk, p, (o, np) => (p = np)));
      ins.systemValue = tk[p++];
      return ins;
    case OP.DCL_INPUT:
    case OP.DCL_INPUT_PS:
    case OP.DCL_OUTPUT:
      ins.interp = ctl & 0xf;
      ins.operands.push(decodeOperand(tk, p, (o, np) => (p = np)));
      if (op === OP.DCL_INPUT) prog.inputs.push(ins.operands[0]);
      return ins;
    case OP.DCL_INDEXRANGE:
      ins.operands.push(decodeOperand(tk, p, (o, np) => (p = np)));
      ins.count = tk[p++];
      return ins;
    case OP.DCL_INPUTPRIMITIVE:
    case OP.DCL_OUTPUTTOPOLOGY:
      ins.value = ctl & 0x3f;
      return ins;
    case OP.DCL_STREAM:
      ins.operands.push(decodeOperand(tk, p, (o, np) => (p = np)));
      return ins;
    default:
      break;
  }
  // regular instruction controls
  ins.saturate = !!((ctl >>> 2) & 1);
  ins.precise = (ctl >>> 8) & 0xf;
  if (
    op === OP.IF || op === OP.BREAKC || op === OP.CONTINUEC || op === OP.RETC || op === OP.CALLC ||
    op === OP.DISCARD
  ) {
    ins.test = (ctl >>> 7) & 1 ? "nz" : "z";
  }
  if (op === OP.RESINFO) ins.resinfoType = ctl & 3;
  if (op === OP.SAMPLEINFO) ins.resinfoType = ctl & 1 ? 2 : 0;
  if (op === OP.SYNC) ins.syncFlags = ctl & 0xf;
  while (p < end) {
    ins.operands.push(decodeOperand(tk, p, (o, np) => (p = np)));
  }
  return ins;
}


function sext4(v) {
  v &= 0xf;
  return v & 8 ? v - 16 : v;
}

function decodeOperand(tk, p, setP) {
  const t = tk[p++];
  const nc = t & 3;
  const o = {
    type: (t >>> 12) & 0xff,
    numComponents: nc === 0 ? 0 : nc === 1 ? 1 : nc === 2 ? 4 : (t >>> 4) & 0xff,
    selMode: null,
    mask: 0,
    swizzle: null,
    indices: [],
    modifier: 0,
    imm: null,
    minPrecision: 0,
    nonUniform: false,
  };
  if (nc === 2) {
    const sm = (t >>> 2) & 3;
    if (sm === 0) {
      o.selMode = "mask";
      o.mask = (t >>> 4) & 0xf;
    } else if (sm === 1) {
      o.selMode = "swizzle";
      o.swizzle = [(t >>> 4) & 3, (t >>> 6) & 3, (t >>> 8) & 3, (t >>> 10) & 3];
    } else {
      o.selMode = "select1";
      const c = (t >>> 4) & 3;
      o.swizzle = [c, c, c, c];
    }
  }
  if (t >>> 31) {
    let e = tk[p++];
    for (;;) {
      if ((e & 0x3f) === 1) {
        o.modifier = (e >>> 6) & 0xff;
        o.minPrecision = (e >>> 14) & 7;
        o.nonUniform = !!((e >>> 17) & 1);
      }
      if (!(e >>> 31)) break;
      e = tk[p++];
    }
  }
  const dimCount = (t >>> 20) & 3;
  if (o.type === OPERAND.IMM32) {
    const n = o.numComponents;
    o.imm = tk.slice(p, p + n);
    p += n;
  } else if (o.type === OPERAND.IMM64) {
    const n = o.numComponents * 2;
    o.imm = tk.slice(p, p + n);
    p += n;
  }
  for (let d = 0; d < dimCount; d++) {
    const rep = (t >>> (22 + d * 3)) & 7;
    const idx = { imm: 0, rel: null };
    if (rep === 0 || rep === 3) idx.imm = tk[p++];
    else if (rep === 1 || rep === 4) {
      idx.imm = tk[p + 1]; // low dword of 64-bit index (hi first)
      p += 2;
    }
    if (rep === 2 || rep === 3 || rep === 4) {
      idx.rel = decodeOperand(tk, p, (oo, np) => (p = np));
    }
    o.indices.push(idx);
  }
  setP(o, p);
  return o;
}

// ---------------------------------------------------------------------------------------------
// Disassembler

const COMP = "xyzw";
const LIT_F = 1; // float-typed source
const LIT_I = 2; // integer-typed source
const LIT_X = 3; // typeless source (mov, movc, stores)

const FLOAT_OPS = new Set([
  OP.ADD, OP.DIV, OP.DP2, OP.DP3, OP.DP4, OP.EQ, OP.GE, OP.LT, OP.NE, OP.EXP, OP.FRC, OP.FTOI, OP.FTOU,
  OP.LOG, OP.MAD, OP.MIN, OP.MAX, OP.MUL, OP.ROUND_NE, OP.ROUND_NI, OP.ROUND_PI, OP.ROUND_Z, OP.RSQ,
  OP.SQRT, OP.SINCOS, OP.RCP, OP.F32TOF16, OP.DERIV_RTX, OP.DERIV_RTY, OP.DERIV_RTX_COARSE,
  OP.DERIV_RTX_FINE, OP.DERIV_RTY_COARSE, OP.DERIV_RTY_FINE, OP.SAMPLE, OP.SAMPLE_C, OP.SAMPLE_C_LZ,
  OP.SAMPLE_L, OP.SAMPLE_D, OP.SAMPLE_B, OP.GATHER4, OP.GATHER4_C, OP.LOD, OP.FTOD, OP.EVAL_SNAPPED,
  OP.EVAL_SAMPLE_INDEX, OP.EVAL_CENTROID,
]);
const TYPELESS_OPS = new Set([
  OP.MOV, OP.MOVC, OP.SWAPC, OP.STORE_UAV_TYPED, OP.STORE_RAW, OP.STORE_STRUCTURED,
]);

function literalType(ins, srcIndex) {
  const op = ins.op;
  if (op === OP.GATHER4_PO || op === OP.GATHER4_PO_C) return srcIndex === 2 ? LIT_I : LIT_F;
  if (FLOAT_OPS.has(op)) return LIT_F;
  if (TYPELESS_OPS.has(op)) return LIT_X;
  return LIT_I;
}

const F32 = new Float32Array(1);
const U32 = new Uint32Array(F32.buffer);

export function f32FromBits(u) {
  U32[0] = u;
  return F32[0];
}

// Exact C "%f" (6 decimals, round-half-even) of a float32 given by its bits, with MSVC's
// legacy spellings for infinities / NaNs.
export function formatFloatBits(u) {
  u >>>= 0;
  const sign = u >>> 31 ? "-" : "";
  const exp = (u >>> 23) & 0xff;
  const man = u & 0x7fffff;
  if (exp === 255) {
    if (man === 0) return sign + "1.#INF00";
    if (man & 0x400000) return sign && man === 0x400000 ? "-1.#IND00" : sign + "1.#QNAN0";
    return sign + "1.#SNAN0";
  }
  if (exp === 0 && man === 0) return sign + "0.000000";
  const m = BigInt(exp === 0 ? man : man | 0x800000);
  const e = (exp === 0 ? 1 : exp) - 150;
  let q;
  if (e >= 0) q = (m << BigInt(e)) * 1000000n;
  else {
    const sh = BigInt(-e);
    const n = m * 1000000n;
    q = n >> sh;
    const r = n - (q << sh);
    const half = 1n << (sh - 1n);
    if (r > half || (r === half && (q & 1n) === 1n)) q += 1n;
  }
  const s = q.toString().padStart(7, "0");
  return sign + s.slice(0, -6) + "." + s.slice(-6);
}

function formatIntBits(u) {
  const i = u | 0;
  if (i >= -10000 && i <= 10000) return String(i);
  return "0x" + (u >>> 0).toString(16).padStart(8, "0");
}

function formatTypelessBits(u) {
  const i = u | 0;
  if (i >= -10000 && i <= 10000) return String(i);
  const exp = (u >>> 23) & 0xff;
  if ((exp !== 0 && exp !== 255) || u >>> 0 === 0x80000000) return formatFloatBits(u);
  return "0x" + (u >>> 0).toString(16).padStart(8, "0");
}

function formatImm(o, lt) {
  const parts = [];
  if (o.type === OPERAND.IMM64) {
    for (let i = 0; i < o.imm.length; i += 2) {
      const dv = new DataView(new ArrayBuffer(8));
      dv.setUint32(0, o.imm[i], true);
      dv.setUint32(4, o.imm[i + 1], true);
      parts.push(dv.getFloat64(0, true).toFixed(6) + "l");
    }
    return `d(${parts.join(", ")})`;
  }
  for (const u of o.imm) {
    parts.push(lt === LIT_F ? formatFloatBits(u) : lt === LIT_I ? formatIntBits(u) : formatTypelessBits(u));
  }
  return `l(${parts.join(lt === LIT_X ? "," : ", ")})`;
}

function formatComponents(o) {
  if (o.numComponents !== 4) return "";
  if (o.selMode === "mask") {
    if (o.mask === 0) return "";
    let s = ".";
    for (let c = 0; c < 4; c++) if (o.mask & (1 << c)) s += COMP[c];
    return s;
  }
  if (o.selMode === "swizzle") return "." + o.swizzle.map((c) => COMP[c]).join("");
  if (o.selMode === "select1") return "." + COMP[o.swizzle[0]];
  return "";
}

function formatIndex(idx) {
  if (!idx.rel) return String(idx.imm);
  return `${formatOperand(idx.rel, LIT_I)} + ${idx.imm}`;
}

export function formatOperand(o, lt = LIT_I) {
  let s;
  if (o.type === OPERAND.IMM32 || o.type === OPERAND.IMM64) s = formatImm(o, lt);
  else {
    s = operandName(o.type);
    const n = o.indices.length;
    if (o.type === OPERAND.CONSTANT_BUFFER || o.type === OPERAND.IMMEDIATE_CONSTANT_BUFFER) {
      // cb0[3] / icb[r0.x + 0]
      if (o.type === OPERAND.IMMEDIATE_CONSTANT_BUFFER) s += `[${formatIndex(o.indices[0])}]`;
      else {
        s += o.indices[0].rel ? `[${formatIndex(o.indices[0])}]` : String(o.indices[0].imm);
        for (let i = 1; i < n; i++) s += `[${formatIndex(o.indices[i])}]`;
      }
    } else if (n > 0) {
      const first = o.indices[0];
      if (o.type === OPERAND.INDEXABLE_TEMP || first.rel) s += first.rel ? `[${formatIndex(first)}]` : String(first.imm);
      else s += String(first.imm);
      for (let i = 1; i < n; i++) s += `[${formatIndex(o.indices[i])}]`;
    }
    s += formatComponents(o);
  }
  if (o.modifier === 1) s = "-" + s;
  else if (o.modifier === 2) s = `|${s}|`;
  else if (o.modifier === 3) s = `-|${s}|`;
  return s;
}

const GLOBAL_FLAG_NAMES = [
  "refactoringAllowed", "enableDoublePrecisionFloatOps", "forceEarlyDepthStencil",
  "enableRawAndStructuredBuffers", "skipOptimization", "enableMinimumPrecision",
  "enable11_1DoubleExtensions", "enable11_1ShaderExtensions",
];
const SAMPLER_MODES = ["mode_default", "mode_comparison", "mode_mono"];
const RESINFO_SUFFIX = ["", "_rcpFloat", "_uint"];

function returnTypeList(rt) {
  return `(${rt.map((t) => RETURN_TYPE[t]).join(",")})`;
}

function dimName(dim, sampleCount) {
  const n = RESOURCE_DIM[dim] ?? `dim${dim}`;
  if (dim === 4 || dim === 9) return `${n}(${sampleCount})`;
  return n;
}

function formatDecl(ins) {
  const o = ins.operands[0];
  switch (ins.op) {
    case OP.DCL_GLOBALFLAGS: {
      const names = [];
      for (let i = 0; i < GLOBAL_FLAG_NAMES.length; i++) if (ins.flags & (1 << i)) names.push(GLOBAL_FLAG_NAMES[i]);
      return `dcl_globalFlags ${names.join(" | ")}`;
    }
    case OP.DCL_TEMPS:
      return `dcl_temps ${ins.count}`;
    case OP.DCL_INDEXABLETEMP:
      return `dcl_indexableTemp x${ins.reg}[${ins.size}], ${ins.components}`;
    case OP.DCL_THREAD_GROUP:
      return `dcl_thread_group ${ins.dims.join(", ")}`;
    case OP.DCL_CONSTANTBUFFER:
      return `dcl_constantbuffer CB${o.indices[0].imm}[${o.indices[1]?.imm ?? 0}], ${ins.dynamic ? "dynamicIndexed" : "immediateIndexed"}`;
    case OP.DCL_SAMPLER:
      return `dcl_sampler ${formatOperand(o)}, ${SAMPLER_MODES[ins.mode] ?? `mode${ins.mode}`}`;
    case OP.DCL_RESOURCE:
      return `dcl_resource_${dimName(ins.dim, ins.sampleCount)} ${returnTypeList(ins.returnType)} ${formatOperand(o)}`;
    case OP.DCL_UAV_TYPED:
      return `dcl_uav_typed_${dimName(ins.dim, 0)}${ins.glc ? "_glc" : ""}${ins.rov ? "_rov" : ""} ${returnTypeList(ins.returnType)} ${formatOperand(o)}`;
    case OP.DCL_UAV_RAW:
      return `dcl_uav_raw${ins.glc ? "_glc" : ""}${ins.rov ? "_rov" : ""} ${formatOperand(o)}`;
    case OP.DCL_UAV_STRUCTURED:
      return `dcl_uav_structured${ins.glc ? "_glc" : ""}${ins.rov ? "_rov" : ""}${ins.counter ? "_opc" : ""} ${formatOperand(o)}, ${ins.stride}`;
    case OP.DCL_RESOURCE_RAW:
      return `dcl_resource_raw ${formatOperand(o)}`;
    case OP.DCL_RESOURCE_STRUCTURED:
      return `dcl_resource_structured ${formatOperand(o)}, ${ins.stride}`;
    case OP.DCL_TGSM_RAW:
      return `dcl_tgsm_raw ${formatOperand(o)}, ${ins.bytes}`;
    case OP.DCL_TGSM_STRUCTURED:
      return `dcl_tgsm_structured ${formatOperand(o)}, ${ins.stride}, ${ins.count}`;
    case OP.DCL_INPUT:
    case OP.DCL_OUTPUT:
    case OP.DCL_INPUT_PS:
      return `${ins.name} ${formatOperand(o)}`;
    case OP.DCL_INPUT_SIV:
    case OP.DCL_INPUT_SGV:
    case OP.DCL_OUTPUT_SIV:
    case OP.DCL_OUTPUT_SGV:
    case OP.DCL_INPUT_PS_SIV:
    case OP.DCL_INPUT_PS_SGV:
      return `${ins.name} ${formatOperand(o)}, sv${ins.systemValue}`;
    case OP.DCL_INDEXRANGE:
      return `dcl_indexRange ${formatOperand(o)} ${ins.count}`;
    case OP.DCL_STREAM:
      return `dcl_stream ${formatOperand(o)}`;
    default:
      return ins.raw ? `${ins.name} ${Array.from(ins.raw).join(", ")}` : ins.name;
  }
}

function formatIcb(ins) {
  const v = ins.icb;
  const rows = [];
  for (let i = 0; i + 3 < v.length; i += 4) {
    rows.push(`{ ${[v[i], v[i + 1], v[i + 2], v[i + 3]].map(formatTypelessBits).join(", ")}}`);
  }
  const lead = "dcl_immediateConstantBuffer { ";
  return lead + rows.join(",\n" + " ".repeat(lead.length)) + " }";
}

function syncName(f) {
  let s = "sync";
  if (f & 8) s += "_uglobal";
  if (f & 4) s += "_ugroup";
  if (f & 2) s += "_g";
  if (f & 1) s += "_t";
  return s;
}

function instructionHead(ins) {
  let name = ins.name;
  if (ins.op === OP.SYNC) return syncName(ins.syncFlags);
  if (ins.test) name += "_" + ins.test;
  if (ins.offsets) name += "_aoffimmi";
  if (ins.resDim !== null) name += "_indexable";
  if (ins.offsets) name += `(${ins.offsets.join(",")})`;
  if (ins.resDim !== null) {
    name += ins.resDim === 12 ? `(${RESOURCE_DIM[12]}, stride=${ins.resStride})` : `(${RESOURCE_DIM[ins.resDim] ?? ins.resDim})`;
  }
  if (ins.resReturn) name += returnTypeList(ins.resReturn);
  if (ins.op === OP.RESINFO || ins.op === OP.SAMPLEINFO) name += RESINFO_SUFFIX[ins.resinfoType] ?? "";
  if (ins.saturate) name += "_sat";
  if (ins.precise) {
    let m = "";
    for (let c = 0; c < 4; c++) if (ins.precise & (1 << c)) m += COMP[c];
    name += ` [precise(${m})]`;
  }
  return name;
}

function numDests(op) {
  switch (op) {
    case OP.SINCOS: case OP.UDIV: case OP.UMUL: case OP.IMUL: case OP.UADDC: case OP.USUBB: case OP.SWAPC:
      return 2;
    case OP.STORE_UAV_TYPED: case OP.STORE_RAW: case OP.STORE_STRUCTURED:
    case OP.ATOMIC_AND: case OP.ATOMIC_OR: case OP.ATOMIC_XOR: case OP.ATOMIC_CMP_STORE: case OP.ATOMIC_IADD:
    case OP.ATOMIC_IMAX: case OP.ATOMIC_IMIN: case OP.ATOMIC_UMAX: case OP.ATOMIC_UMIN:
      return 1;
    case OP.IF: case OP.BREAKC: case OP.CONTINUEC: case OP.RETC: case OP.SWITCH: case OP.CASE: case OP.DISCARD:
    case OP.CALL: case OP.CALLC: case OP.LABEL:
      return 0;
    default:
      return 1;
  }
}

export function isDeclaration(op) {
  return (
    (op >= OP.DCL_RESOURCE && op <= OP.DCL_GLOBALFLAGS) ||
    (op >= OP.DCL_STREAM && op <= OP.DCL_RESOURCE_STRUCTURED) ||
    op === OP.DCL_GSINSTANCES || op === OP.CUSTOMDATA
  );
}

export function formatInstruction(ins) {
  if (ins.op === OP.CUSTOMDATA) return ins.icb ? formatIcb(ins) : null;
  if (isDeclaration(ins.op)) return formatDecl(ins);
  const head = instructionHead(ins);
  if (ins.operands.length === 0) return ins.op === OP.SYNC ? head : head + " ";
  const nd = numDests(ins.op);
  const parts = ins.operands.map((o, i) => formatOperand(o, i < nd ? LIT_I : literalType(ins, i - nd)));
  return `${head} ${parts.join(", ")}`;
}

function signatureBlock(title, sig) {
  const lines = [
    "//",
    `// ${title} signature:`,
    "//",
    "// Name                 Index   Mask Register SysValue  Format   Used",
    "// -------------------- ----- ------ -------- -------- ------- ------",
  ];
  if (!sig.length) lines.push(`// no ${title}`);
  for (const e of sig) {
    const mask = maskString(e.mask);
    const used = maskString(title === "Output" ? 0xf & ~e.rwMask & e.mask : e.rwMask);
    const fmt = ["unknown", "uint", "int", "float"][e.componentType] ?? "unknown";
    lines.push(
      `// ${e.name.padEnd(20)} ${String(e.semanticIndex).padStart(5)}   ${mask} ${String(e.register).padStart(8)} ${svName(e.systemValue).padStart(8)} ${fmt.padStart(7)}   ${used}`,
    );
  }
  return lines;
}

function maskString(m) {
  let s = "";
  for (let c = 0; c < 4; c++) s += m & (1 << c) ? COMP[c] : " ";
  return s;
}

function svName(v) {
  return ["NONE", "POS", "CLIPDST", "CULLDST", "RTINDEX", "VPINDEX", "VERTID", "PRIMID", "INSTID", "FFACE", "SAMPLE"][v] ?? "NONE";
}

export function disassemble(input) {
  const prog = input && input.instructions ? input : decodeDxbc(input);
  const header = !!(prog.inputSignature && prog.outputSignature);
  const lines = header ? ["//", "// Generated by Microsoft (R) D3D Shader Disassembler", "//"] : [];
  if (header) {
    lines.push(...signatureBlock("Input", prog.inputSignature));
    lines.push(...signatureBlock("Output", prog.outputSignature));
  }
  lines.push(`${prog.type}_${prog.major}_${prog.minor}`);
  let depth = 0;
  for (const ins of prog.instructions) {
    const text = formatInstruction(ins);
    if (text === null) continue;
    const op = ins.op;
    if (op === OP.ELSE || op === OP.ENDIF || op === OP.ENDLOOP || op === OP.ENDSWITCH) depth = Math.max(0, depth - 1);
    lines.push("  ".repeat(depth) + text);
    if (op === OP.IF || op === OP.LOOP || op === OP.SWITCH || op === OP.ELSE) depth++;
  }
  if (header) lines.push(`// Approximately ${prog.instructionSlots ?? 0} instruction slots used`);
  return lines.join("\n") + "\n";
}
