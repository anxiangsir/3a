// Constant-table layout proof for the Niagara emulator (NiagaraParams.js header).   bun tests/test-niagara-core-layout.mjs [rawDir] [--step N]
//
// Checks, on every cooked script with bytecode in the raw extraction (wukong-all/extract/artifacts/vfx2/raw):
//  A. system scripts: every constant read lies in [Global 32][External E][Literals] (E = parameterSize), Global reads
//     are type-consistent and External reads (at 32 + offset) hit declared parameters;
//  B. CPU particle scripts: with L = 624 + E (2·(624 + E) for ParticleSpawnScriptInterpolated) every constant read lies
//     below L + literalBytes, every read inside the engine prefix hits a struct field whose type (float / int) agrees
//     with the instruction reading it, and every read inside the External block hits a declared parameter (PREV_ copies
//     for the second block); the alternative layouts (no interpolation copy / always interpolated / prefix without the
//     Emitter struct …) are each contradicted by some script;
//  C. the system binding tables: every Spawn/UpdateInstance{System,Owner,Emitter}Binding ParameterOffset names the
//     struct field of the data-set variable it fills.
// Skips (exit 0) when the raw directory does not exist.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decode, opArity } from "../packages/action-3d/niagara/VectorVM.js";
import { ENGINE_PREFIX, STRUCT_BASE, STRUCT_FIELDS, classifyEngineOffset, b64ToBytes } from "../packages/action-3d/niagara/NiagaraParams.js";

const args = process.argv.slice(2);
const rawDir = args.find((a) => !a.startsWith("--")) || process.env.NIAGARA_RAW || "C:/Users/11111/project/3a_games/wukong-all/extract/artifacts/vfx2/raw";
const step = +(args[args.indexOf("--step") + 1] || 1) || 1;
if (!existsSync(rawDir)) {
  console.log(`skip: ${rawDir} not found`);
  process.exit(0);
}

const FLOAT_OPS = new Set(("add sub mul div mad lerp rcp rsq sqrt neg abs exp exp2 log log2 sin cos tan asin acos atan atan2 ceil floor " +
  "fmod frac trunc clamp min max pow round sign step random noise noise2D noise3D cmplt cmple cmpgt cmpge cmpeq cmpneq f2i f2b").split(" "));
const INT_OPS = new Set(("addi subi muli divi clampi mini maxi absi negi signi randomi cmplti cmplei cmpgti cmpgei cmpeqi cmpneqi " +
  "bit_and bit_or bit_xor bit_not bit_lshift bit_rshift logic_and logic_or logic_xor logic_not i2f i2b b2i b2f").split(" "));

/** constant reads of a decoded program: [{off, kind: 'f'|'i'|null}] */
function constReads(instructions) {
  const out = [];
  for (const ins of instructions) {
    const op = ins[1];
    if (opArity(op) && ins.length === 5) {
      const kind = FLOAT_OPS.has(op) ? "f" : INT_OPS.has(op) ? "i" : null;
      ins[3].forEach((v, j) => { if (ins[2] & (1 << j)) out.push({ off: v, kind: op === "select" ? (j === 0 ? "i" : null) : kind }); });
    } else if (op.startsWith("outputdata")) {
      if (ins[2] & 1) out.push({ off: ins[5], kind: op.endsWith("float") ? "f" : op.endsWith("int32") ? "i" : null });
    } else if (op === "acquireindex") {
      if (ins[2] & 1) out.push({ off: ins[4], kind: "i" });
    } else if (op === "external_func_call") {
      // cooked encoding: input operand bit 15 set = register, clear = constant table offset
      for (const v of ins[4]) if (!(v & 0x8000)) out.push({ off: v, kind: null });
    }
  }
  return out;
}

const files = readdirSync(rawDir).filter((f) => f.endsWith(".json") && f !== "index.json" && f !== "sources.json").filter((_, i) => i % step === 0);
const st = {
  systems: 0, systemScripts: 0, systemReads: 0, systemBad: [], systemExtReads: 0, systemExtInPriorGap: 0, systemGlobalReads: 0, systemGlobalNotParam: 0,
  particleScripts: 0, interpScripts: 0, particleReads: 0, engineReads: 0, externalReads: 0, literalReads: 0,
  typeChecked: 0, typeBad: [], extBad: [], outOfRange: [], lastLiteralRead: 0, scriptsWithLiterals: 0,
  fieldHits: {}, alt: {},
  bindings: 0, bindingBad: [],
};
/** byte offset inside the External store for a constant read (current block, then PREV block), or -1 */
function externalOffset(off, P, E, interp) {
  if (off >= P && off < P + E) return off - P;
  if (interp && off >= 2 * P + E && off < 2 * (P + E)) return off - P - P;
  return -1;
}

/** Does a script's constant usage contradict the layout [engine prefix P][External E] (+ copy when interp)? */
function contradicts(reads, lit, params, P, E, interp) {
  const L = interp ? 2 * (P + E) : P + E;
  for (const r of reads) {
    if (r.off >= L + lit) return true;
    if (r.off >= L) continue;
    const ext = externalOffset(r.off, P, E, interp);
    if (ext >= 0) {
      if (!params.some((q) => ext >= q.offset && ext < q.offset + q.size)) return true;
      continue;
    }
    if (P !== ENGINE_PREFIX) continue; // other prefixes: only range / External evidence
    const c = classifyEngineOffset(r.off, E, interp);
    if (!c || c.field?.startsWith("_") || (r.kind && c.kind && r.kind !== c.kind)) return true;
  }
  return false;
}

const fieldMap = {
  System: { "Engine.Owner.TimeSinceRendered": "TimeSinceRendered", "Engine.Owner.LODDistance": "LODDistance", "Engine.Owner.LODDistanceFraction": "LODDistanceFraction",
    "Engine.System.Age": "SystemAge", "Engine.Owner.ExecutionState": "ExecutionState", "Engine.System.TickCount": "TickCount", "Engine.System.NumEmitters": "NumEmitters",
    "Engine.System.NumEmittersAlive": "NumEmittersAlive", "Engine.System.SignificanceIndex": "SignificanceIndex", "Engine.System.RandomSeed": "RandomSeed" },
  Owner: { "Engine.Owner.SystemLocalToWorld": "LocalToWorld", "Engine.Owner.SystemWorldToLocal": "WorldToLocal", "Engine.Owner.SystemLocalToWorldTransposed": "LocalToWorldTransposed",
    "Engine.Owner.SystemWorldToLocalTransposed": "WorldToLocalTransposed", "Engine.Owner.SystemLocalToWorldNoScale": "LocalToWorldNoScale",
    "Engine.Owner.SystemWorldToLocalNoScale": "WorldToLocalNoScale", "Engine.Owner.Rotation": "Rotation", "Engine.Owner.Position": "Position", "Engine.Owner.Velocity": "Velocity",
    "Engine.Owner.SystemXAxis": "XAxis", "Engine.Owner.SystemYAxis": "YAxis", "Engine.Owner.SystemZAxis": "ZAxis", "Engine.Owner.Scale": "Scale", "Engine.Owner.LWCTile": "LWCTile" },
  Emitter: { NumParticles: "NumParticles", TotalSpawnedParticles: "TotalSpawnedParticles", SpawnCountScale: "SpawnCountScale", Age: "Age", RandomSeed: "RandomSeed", InstanceSeed: "InstanceSeed" },
};
const compOf = (ds, kind, comp) => {
  for (const v of ds.variables) {
    const s = kind === "f" ? v.floatStart : v.intStart, n = kind === "f" ? v.numFloat : v.numInt;
    if (n && comp >= s && comp < s + n) return [v.name, comp - s, kind === "f" ? v.layout?.FloatComponentByteOffsets?.[comp - s] : v.layout?.Int32ComponentByteOffsets?.[comp - s]];
  }
  return [null, 0, 0];
};

const t0 = performance.now();
for (const f of files) {
  const s = JSON.parse(readFileSync(join(rawDir, f), "utf8"));
  st.systems++;
  const uniq = new Set(s.emitters.filter((e) => e.found).map((e) => e.uniqueName));
  // C. bindings
  const cd = s.system.compiledData || {};
  for (const [ph, dsk] of [["Spawn", "spawnInstance"], ["Update", "updateInstance"]]) {
    const ds = cd.dataSets?.[dsk];
    if (!ds) continue;
    const check = (struct, b, emitterName) => {
      for (const [fk, kind] of [["FloatOffsets", "f"], ["Int32Offsets", "i"]]) for (const e of b?.[fk] || []) {
        st.bindings++;
        const [name, comp, byteOff] = compOf(ds, kind, e.DataSetComponentOffset);
        let key = name;
        if (struct === "Emitter") key = name?.startsWith(`Engine.${emitterName}.`) ? name.slice(8 + emitterName.length) : name;
        const field = fieldMap[struct][key];
        const def = field && STRUCT_FIELDS[struct][field];
        const expect = def ? def[0] + (byteOff ?? 4 * comp) : -1;
        if (!def || expect !== e.ParameterOffset || def[1] !== kind) st.bindingBad.push(`${s.key} ${ph}${struct} ${name}#${comp} @${e.ParameterOffset}`);
      }
    };
    check("System", cd[`${ph}InstanceSystemBinding`]);
    check("Owner", cd[`${ph}InstanceOwnerBinding`]);
    (cd[`${ph}InstanceEmitterBindings`] || []).forEach((b, i) => check("Emitter", b, s.emitters[i]?.uniqueName || s.emitters[i]?.name));
  }
  for (const sc of Object.values(s.scripts)) {
    if (!sc.byteCode) continue;
    const { instructions, error } = decode(b64ToBytes(sc.byteCode), sc.externalFunctions);
    assert.equal(error, null, `${s.key} script ${sc.export} decode`);
    const reads = constReads(instructions);
    const lit = sc.literalBytes || 0, E = sc.executionParamStore?.parameterSize || 0;
    if (sc.usage === "SystemSpawnScript" || sc.usage === "SystemUpdateScript") {
      st.systemScripts++;
      const L = 32 + E;
      const sparams = (sc.executionParamStore?.parameters || []).filter((p) => p.size != null && !String(p.type).startsWith("Class:"));
      const hit = (o) => sparams.some((q) => o >= q.offset && o < q.offset + q.size);
      for (const r of reads) {
        st.systemReads++;
        if (r.off >= L + lit) st.systemBad.push(`${s.key}#${sc.export} @${r.off} L=${L} lit=${lit}`);
        else if (r.off >= 32 && r.off < L) {
          // External block at 32: must hit a declared parameter; prior-art order [External][32 B gap] would read the gap
          st.systemExtReads++;
          if (!hit(r.off - 32)) st.systemBad.push(`${s.key}#${sc.export} ext@${r.off - 32} not a parameter`);
          if (r.off >= E) st.systemExtInPriorGap++;
        } else if (r.off < 32) {
          st.systemGlobalReads++;
          const c = classifyEngineOffset(r.off);
          if (c.field.startsWith("_") || (r.kind && r.kind !== c.kind)) st.systemBad.push(`${s.key}#${sc.export} Global@${r.off} read as ${r.kind}`);
          if (E > 0 && r.off < E && !hit(r.off)) st.systemGlobalNotParam++;
        }
      }
      continue;
    }
    if (!sc.usage.startsWith("Particle")) continue;
    st.particleScripts++;
    const interp = sc.usage === "ParticleSpawnScriptInterpolated";
    if (interp) st.interpScripts++;
    const L = interp ? 2 * (ENGINE_PREFIX + E) : ENGINE_PREFIX + E;
    const params = (sc.executionParamStore?.parameters || []).filter((p) => p.size != null && !String(p.type).startsWith("Class:"));
    let maxOff = -1;
    for (const r of reads) {
      st.particleReads++;
      maxOff = Math.max(maxOff, r.off);
      if (r.off >= L + lit) { st.outOfRange.push(`${s.key}#${sc.export} ${sc.usage} @${r.off} L=${L} lit=${lit}`); continue; }
      if (r.off >= L) { st.literalReads++; continue; }
      const ext = externalOffset(r.off, ENGINE_PREFIX, E, interp);
      if (ext >= 0) {
        st.externalReads++;
        const p = params.find((q) => ext >= q.offset && ext < q.offset + q.size);
        if (!p || (interp && p.name.startsWith("PREV_") !== ext >= E)) st.extBad.push(`${s.key}#${sc.export} ext@${ext} ${p ? p.name : "-"}`);
        continue;
      }
      const c = classifyEngineOffset(r.off, E, interp);
      assert.ok(c, `offset ${r.off} unclassified`);
      st.engineReads++;
      const key = `${c.prev ? "PREV_" : ""}${c.struct}.${c.field}`;
      st.fieldHits[key] = (st.fieldHits[key] || 0) + 1;
      if (c.field?.startsWith("_")) st.typeBad.push(`${s.key}#${sc.export} @${r.off} ${key} (padding)`);
      else if (r.kind && c.kind) {
        st.typeChecked++;
        if (r.kind !== c.kind) st.typeBad.push(`${s.key}#${sc.export} @${r.off} ${key} read as ${r.kind}`);
      }
    }
    if (lit) {
      st.scriptsWithLiterals++;
      if (maxOff === L + lit - 4) st.lastLiteralRead++;
    }
    // alternative layouts: a script contradicts one when a read lands past its literal end, on padding, on a struct
    // field of the other type, or inside its External block but outside every declared parameter
    const padded = sc.executionParamStore?.paddedParameterSize || 0;
    const alts = {
      noInterpCopy: [ENGINE_PREFIX, E, false],
      alwaysInterp: [ENGINE_PREFIX, E, true],
      paddedExternal: [ENGINE_PREFIX, padded, interp],
      noEmitterStruct: [ENGINE_PREFIX - 32, E, interp],
      noOwnerStruct: [ENGINE_PREFIX - 512, E, interp],
      systemLike: [32, E, interp],
    };
    for (const [name, [P, Eh, ih]] of Object.entries(alts)) {
      if (P === ENGINE_PREFIX && Eh === E && ih === interp) continue; // identical to the proven layout for this script
      if (contradicts(reads, lit, params, P, Eh, ih)) st.alt[name] = (st.alt[name] || 0) + 1;
    }
  }
}
const ms = performance.now() - t0;
const show = (a) => `${a.length}${a.length ? " e.g. " + a.slice(0, 3).join(" | ") : ""}`;
console.log(`systems ${st.systems}, ${ms.toFixed(0)} ms`);
console.log(`A. system scripts ${st.systemScripts}, constant reads ${st.systemReads}, out of [Global][External][Literals]: ${show(st.systemBad)}`);
console.log(`   Global reads ${st.systemGlobalReads} (type-consistent), External reads at 32+offset ${st.systemExtReads} all on declared parameters; ` +
  `${st.systemExtInPriorGap} of them would fall in the 32 B gap and ${st.systemGlobalNotParam} Global reads outside any parameter under the prior-art order [External][32 B][Literals]`);
console.log(`B. particle scripts ${st.particleScripts} (interpolated spawn ${st.interpScripts}), constant reads ${st.particleReads}: engine ${st.engineReads}, external ${st.externalReads}, literals ${st.literalReads}`);
console.log(`   past the literal end: ${show(st.outOfRange)}`);
console.log(`   engine reads type-checked ${st.typeChecked}, type / padding conflicts: ${show(st.typeBad)}`);
console.log(`   external reads outside a declared parameter (or PREV_ mismatch): ${show(st.extBad)}`);
console.log(`   scripts whose highest read is exactly the last literal word: ${st.lastLiteralRead} / ${st.scriptsWithLiterals}`);
console.log(`   alternative layouts contradicted (#scripts): ${Object.entries(st.alt).map(([k, v]) => `${k} ${v}`).join(", ")}`);
console.log(`   field hits: ${Object.entries(st.fieldHits).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ")}`);
console.log(`C. binding entries ${st.bindings}, mismatching the struct layout: ${show(st.bindingBad)}`);
assert.equal(st.systemBad.length, 0);
if (step === 1) assert.ok(st.systemExtInPriorGap > 0);
assert.equal(st.outOfRange.length, 0);
assert.equal(st.typeBad.length, 0);
assert.equal(st.extBad.length, 0);
assert.equal(st.bindingBad.length, 0);
if (step === 1) for (const k of ["noInterpCopy", "alwaysInterp", "paddedExternal", "noEmitterStruct", "noOwnerStruct", "systemLike"]) assert.ok(st.alt[k] > 0, k);
console.log("ok");
