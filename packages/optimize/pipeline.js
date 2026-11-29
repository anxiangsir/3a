// End-to-end 3D & 2D offline asset optimization pipeline for 3a.js game repositories:
// - `.glb`: mirror-scale baking -> screen-texel-density WebP resizing -> native `gltfpack` (`KHR_meshopt_compression` +
//           `KHR_mesh_quantization` + 30Hz resampled animations, fallback pure-JS meshopt when binary unavailable) ->
//           material `alphaMode` restoration -> Three.js `MeshoptDecoder` round-trip verification.
// - `collision.bin`: lossless bitwise-welded `WKC1` meshopt encoding + canonical triangle-set verification.
// - `*.anims.json`: numeric precision rounding (5 decimals) & minification.

import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, chmodSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve, relative, basename, dirname, isAbsolute } from "node:path";
import { homedir, tmpdir } from "node:os";
import { unmirrorNodes } from "./mirror.js";
import { compressTextures } from "./textures.js";
import { isCompactCollision, readRawCollision, encodeCollisionBinary, decodeCollisionBinary } from "./collision.js";

export const OPTIMIZE_MARK = "3a-optimize";
export const LEGACY_MARK = "wk-optimize";
export const OPTIMIZE_VERSION = 2;
const GLTFPACK_RELEASE = "v1.3";
const DEFAULT_GLTFPACK_ARGS = ["-cz", "-kn", "-km", "-ke", "-af", "30"];
const CHARACTER_NEAR = 2.0;
const ARENA_NEAR = 1.5;
const REGION_MARGIN = 7.0;
export const DEFAULT_ARENA_BUDGET_MB = 15;

export function parseGlbJson(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("Not a valid GLB binary");
  const len = dv.getUint32(12, true);
  return { json: JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + len))), len };
}

export function replaceGlbJson(bytes, json) {
  const { len } = parseGlbJson(bytes);
  const text = new TextEncoder().encode(JSON.stringify(json));
  const pad = (4 - (text.length % 4)) % 4;
  const jchunk = new Uint8Array(text.length + pad).fill(0x20);
  jchunk.set(text);
  const rest = bytes.subarray(20 + len);
  const out = new Uint8Array(12 + 8 + jchunk.length + rest.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, jchunk.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jchunk, 20);
  out.set(rest, 20 + jchunk.length);
  return out;
}

/** Decodes a meshopt-compressed GLB back into a plain uncompressed GLB for re-optimization or verification. */
export async function decodeMeshoptGlb(bytes, decoder = null) {
  const Dec = decoder || (await import("meshoptimizer")).MeshoptDecoder;
  await Dec.ready;
  const { json, len } = parseGlbJson(bytes);
  const key = (bv) => bv.extensions?.EXT_meshopt_compression || bv.extensions?.KHR_meshopt_compression;
  if (!json.bufferViews?.some(key)) return bytes;
  const binLen = new DataView(bytes.buffer, bytes.byteOffset).getUint32(20 + len, true);
  const bin = bytes.subarray(28 + len, 28 + len + binLen);
  const parts = [];
  let size = 0;
  for (const bv of json.bufferViews) {
    const ext = key(bv);
    let data;
    if (ext) {
      data = new Uint8Array(ext.count * ext.byteStride);
      const src = bin.subarray(ext.byteOffset || 0, (ext.byteOffset || 0) + ext.byteLength);
      Dec.decodeGltfBuffer(data, ext.count, ext.byteStride, src, ext.mode, ext.filter || "NONE");
      delete bv.extensions.EXT_meshopt_compression;
      delete bv.extensions.KHR_meshopt_compression;
      if (!Object.keys(bv.extensions).length) delete bv.extensions;
    } else {
      if (bv.buffer !== 0) throw new Error("Buffer view outside GLB BIN chunk");
      data = bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
    }
    size = (size + 3) & ~3;
    parts.push([size, data]);
    bv.buffer = 0;
    bv.byteOffset = size;
    bv.byteLength = data.length;
    size += data.length;
  }
  const out = new Uint8Array((size + 3) & ~3);
  for (const [o, d] of parts) out.set(d, o);
  json.buffers = [{ byteLength: out.length }];
  for (const k of ["extensionsUsed", "extensionsRequired"]) {
    if (!json[k]) continue;
    json[k] = json[k].filter((e) => e !== "EXT_meshopt_compression" && e !== "KHR_meshopt_compression");
    if (!json[k].length) delete json[k];
  }
  const head = replaceGlbJson(bytes.subarray(0, 20 + len), json);
  const glb = new Uint8Array(head.length + 8 + out.length);
  glb.set(head);
  const dv = new DataView(glb.buffer);
  dv.setUint32(head.length, out.length, true);
  dv.setUint32(head.length + 4, 0x004e4942, true);
  glb.set(out, head.length + 8);
  dv.setUint32(8, glb.length, true);
  return glb;
}

export async function ensureGltfpackBinary() {
  if (process.env.GLTFPACK && existsSync(process.env.GLTFPACK)) return process.env.GLTFPACK;
  const cacheDir = join(homedir(), ".cache", "3a", "bin");
  const exe = join(cacheDir, process.platform === "win32" ? "gltfpack.exe" : "gltfpack");
  if (existsSync(exe)) return exe;
  const osName = { win32: "windows", linux: "ubuntu", darwin: "macos" }[process.platform];
  if (!osName) throw new Error(`Unsupported platform for gltfpack auto-download: ${process.platform}`);
  const url = `https://github.com/zeux/meshoptimizer/releases/download/${GLTFPACK_RELEASE}/gltfpack-${osName}.zip`;
  const { unzipSync } = await import("fflate");
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
  const entry = Object.keys(files).find((k) => /gltfpack(\.exe)?$/.test(k));
  if (!entry) throw new Error(`${url}: no gltfpack binary inside archive`);
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(exe, files[entry]);
  if (process.platform !== "win32") chmodSync(exe, 0o755);
  return exe;
}

async function runGltfpack(inputBytes, gltfpackArgs = DEFAULT_GLTFPACK_ARGS) {
  const exe = await ensureGltfpackBinary();
  const dir = mkdtempSync(join(tmpdir(), "3a-opt-"));
  try {
    const src = join(dir, "in.glb");
    const dst = join(dir, "out.glb");
    writeFileSync(src, inputBytes);
    const proc = Bun.spawnSync([exe, "-i", src, "-o", dst, "-v", ...gltfpackArgs], { stdout: "pipe", stderr: "pipe" });
    const log = proc.stdout.toString() + proc.stderr.toString();
    if (proc.exitCode !== 0 || !existsSync(dst)) {
      throw new Error(`gltfpack failed (${proc.exitCode}):\n${log}`);
    }
    return { out: new Uint8Array(readFileSync(dst)), log };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function assertNoMirroredInstances(plainGlb, label) {
  const { json, len } = parseGlbJson(plainGlb);
  const bin = plainGlb.subarray(28 + len);
  for (const node of json.nodes || []) {
    const si = node.extensions?.EXT_mesh_gpu_instancing?.attributes?.SCALE;
    if (si == null) continue;
    const a = json.accessors[si];
    const bv = json.bufferViews[a.bufferView];
    if (a.componentType !== 5126) throw new Error(`${label}: non-float instance scale`);
    const stride = bv.byteStride || 12;
    const dv = new DataView(bin.buffer, bin.byteOffset + (bv.byteOffset || 0) + (a.byteOffset || 0));
    for (let i = 0; i < a.count; i++) {
      const o = i * stride;
      if (dv.getFloat32(o, true) * dv.getFloat32(o + 4, true) * dv.getFloat32(o + 8, true) < 0) {
        throw new Error(`${label}: mirrored instance in node ${node.name ?? "?"}`);
      }
    }
  }
}

function namesOf(json) {
  return {
    nodes: new Set((json.nodes || []).map((n) => n.name).filter(Boolean)),
    // gltfpack drops animations without channels (invalid glTF, nothing to play): they are not a loss
    anims: (json.animations || []).filter((a) => a.channels?.length).map((a) => a.name),
    mats: new Set((json.materials || []).map((m) => m.name).filter(Boolean)),
  };
}

function restoreAlphaModes(src, out) {
  const want = new Map((src.materials || []).map((m) => [m.name, m]));
  let fixed = 0;
  for (const m of out.materials || []) {
    const s = want.get(m.name);
    if (!s) continue;
    const mode = s.alphaMode || "OPAQUE";
    if ((m.alphaMode || "OPAQUE") === mode && (mode !== "MASK" || (m.alphaCutoff ?? 0.5) === (s.alphaCutoff ?? 0.5))) {
      continue;
    }
    if (mode === "OPAQUE") delete m.alphaMode;
    else m.alphaMode = mode;
    if (mode === "MASK") m.alphaCutoff = s.alphaCutoff ?? 0.5;
    else delete m.alphaCutoff;
    fixed++;
  }
  return fixed;
}

function inferTextureOptions(file, arenaBudgetBytes) {
  if (!file) return { region: null, nearDistance: CHARACTER_NEAR, budget: arenaBudgetBytes };
  const meta = join(dirname(file), basename(file, ".glb") + ".json");
  try {
    const a = JSON.parse(readFileSync(meta, "utf8"));
    if (a.playArea?.center && Number.isFinite(a.playArea.radius)) {
      const c = a.playArea.center;
      return {
        region: { a: c, b: c, radius: a.playArea.radius + REGION_MARGIN },
        nearDistance: ARENA_NEAR,
        budget: arenaBudgetBytes,
      };
    }
  } catch {}
  return { region: null, nearDistance: CHARACTER_NEAR, budget: Infinity };
}

let _threeDecoder = null;
async function getThreeMeshoptDecoder() {
  if (!_threeDecoder) {
    const mod = await import("three/addons/libs/meshopt_decoder.module.js");
    _threeDecoder = mod.MeshoptDecoder;
  }
  return _threeDecoder;
}

/**
 * Optimizes a GLB buffer in memory (mirror bake + texel-density WebP + optional `gltfpack` meshopt/quantization).
 */
export async function optimizeGlbBytes(bytes, {
  label = "memory.glb",
  textureOpts = null,
  arenaBudgetBytes = DEFAULT_ARENA_BUDGET_MB * 1048576,
  useGltfpack = true,
  gltfpackArgs = DEFAULT_GLTFPACK_ARGS,
} = {}) {
  const [{ NodeIO }, { ALL_EXTENSIONS }, { MeshoptDecoder, MeshoptEncoder }] = await Promise.all([
    import("@gltf-transform/core"),
    import("@gltf-transform/extensions"),
    import("meshoptimizer"),
  ]);
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);

  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      "meshopt.decoder": MeshoptDecoder,
      "meshopt.encoder": MeshoptEncoder,
    });

  const { json } = parseGlbJson(bytes);
  const before = namesOf(json);
  const decoded = await decodeMeshoptGlb(bytes, MeshoptDecoder);
  const doc = await io.readBinary(decoded);
  const mirrored = unmirrorNodes(doc);
  const tex = await compressTextures(doc, textureOpts || { region: null, nearDistance: CHARACTER_NEAR, budget: arenaBudgetBytes });
  const plain = await io.writeBinary(doc);

  let out = plain;
  let packSummary = null;
  if (useGltfpack) {
    const packed = await runGltfpack(plain, gltfpackArgs);
    out = packed.out;
    packSummary = packed.log.match(/buffers: (.*)/)?.[1] || null;
  }

  const { json: oj } = parseGlbJson(out);
  const after = namesOf(oj);
  const lostNodes = [...before.nodes].filter((n) => !after.nodes.has(n));
  const lostMats = [...before.mats].filter((n) => !after.mats.has(n));
  if (lostNodes.length) throw new Error(`${label}: dropped named nodes: ${lostNodes.slice(0, 10).join(", ")}`);
  if (lostMats.length) throw new Error(`${label}: dropped materials: ${lostMats.slice(0, 10).join(", ")}`);
  if (before.anims.join("\n") !== after.anims.join("\n")) throw new Error(`${label}: animation list changed`);

  const webDec = await getThreeMeshoptDecoder();
  assertNoMirroredInstances(await decodeMeshoptGlb(out, webDec), label);
  const alphaFixed = restoreAlphaModes(json, oj);
  oj.asset = oj.asset || { version: "2.0" };
  oj.asset.extras = {
    ...(oj.asset.extras || {}),
    [OPTIMIZE_MARK]: { version: OPTIMIZE_VERSION, source: json.asset?.generator || null, bytesIn: bytes.length },
  };
  out = replaceGlbJson(out, oj);
  return { out, before: bytes.length, after: out.length, mirrored, alphaFixed, tex, pack: packSummary };
}

/** Optimizes a `.glb` file on disk (idempotent unless `force` or `rebuild` is set). */
export async function optimizeGlbFile(file, {
  force = false,
  rebuild = false,
  rawRoot = null,
  assetsRoot = null,
  arenaBudgetBytes = DEFAULT_ARENA_BUDGET_MB * 1048576,
  useGltfpack = true,
} = {}) {
  const rawBackup = rawRoot && assetsRoot && !relative(assetsRoot, file).startsWith("..") && !isAbsolute(relative(assetsRoot, file))
    ? join(rawRoot, relative(assetsRoot, file))
    : null;

  let bytes = new Uint8Array(await readFile(file));
  const sizeBefore = bytes.length;
  const { json } = parseGlbJson(bytes);
  const mark = json.asset?.extras?.[OPTIMIZE_MARK] || json.asset?.extras?.[LEGACY_MARK];
  if (mark) {
    if ((rebuild || (mark.version ?? 0) < OPTIMIZE_VERSION) && rawBackup && existsSync(rawBackup)) {
      bytes = new Uint8Array(await readFile(rawBackup));
    } else if (!force) {
      return { skipped: true, before: sizeBefore, after: sizeBefore };
    }
  } else if (rawBackup && !existsSync(rawBackup)) {
    mkdirSync(dirname(rawBackup), { recursive: true });
    writeFileSync(rawBackup, bytes);
  }

  const res = await optimizeGlbBytes(bytes, {
    label: file,
    textureOpts: inferTextureOptions(file, arenaBudgetBytes),
    arenaBudgetBytes,
    useGltfpack,
  });
  await writeFile(file, res.out);
  return res;
}

/** Losslessly compacts a raw `collision.bin` file into `WKC1` format with full triangle-set verification. */
export async function compactCollisionFile(file, { force = false } = {}) {
  const bytes = new Uint8Array(await readFile(file));
  if (isCompactCollision(bytes) && !force) {
    return { skipped: true, before: bytes.length, after: bytes.length };
  }
  const { MeshoptDecoder } = await import("meshoptimizer");
  await MeshoptDecoder.ready;
  const raw = isCompactCollision(bytes) ? decodeCollisionBinary(bytes, MeshoptDecoder) : readRawCollision(bytes);
  const out = await encodeCollisionBinary(raw);

  // Bit-exact canonical triangle verification
  const back = decodeCollisionBinary(out, MeshoptDecoder);
  if (raw.idx.length !== back.idx.length) {
    throw new Error(`${file}: collision triangle count mismatch`);
  }
  const triKey = (pos, idx, t) => {
    const a = [];
    for (let k = 0; k < 3; k++) {
      const i = idx[t * 3 + k];
      a.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    }
    return [a, [...a.slice(3), ...a.slice(0, 3)], [...a.slice(6), ...a.slice(0, 6)]]
      .map((r) => r.join(","))
      .sort()[0];
  };
  const nTris = raw.idx.length / 3;
  const listA = new Array(nTris);
  const listB = new Array(nTris);
  for (let t = 0; t < nTris; t++) {
    listA[t] = triKey(raw.pos, raw.idx, t);
    listB[t] = triKey(back.pos, back.idx, t);
  }
  listA.sort();
  listB.sort();
  for (let t = 0; t < nTris; t++) {
    if (listA[t] !== listB[t]) throw new Error(`${file}: collision lossless round-trip mismatch at tri ${t}`);
  }

  await writeFile(file, out);
  return {
    before: bytes.length,
    after: out.length,
    vertices: [raw.pos.length / 3, back.pos.length / 3],
    triangles: nTris,
  };
}

function round5(x) {
  return Number.isInteger(x) ? x : Math.round(x * 1e5) / 1e5;
}

/** Minifies `.anims.json` / data JSON files while rounding float numbers to 5 decimals. */
export async function minifyAnimJsonFile(file) {
  const text = await readFile(file, "utf8");
  const out = JSON.stringify(JSON.parse(text), (_k, v) => (typeof v === "number" ? round5(v) : v));
  if (out === text) return { skipped: true, before: Buffer.byteLength(text), after: Buffer.byteLength(text) };
  await writeFile(file, out, "utf8");
  return { before: Buffer.byteLength(text), after: Buffer.byteLength(out) };
}

/** Walks a directory (or explicit file list) and optimizes `.glb`, `collision.bin`, and `*.anims.json`. */
export function discoverOptimizableFiles(targetPath) {
  const root = resolve(targetPath);
  const out = [];
  const SKIP_DIRS = new Set([".git", "node_modules", "vendor", "_site", "out"]);
  const walk = (p) => {
    for (const e of readdirSync(p, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(join(p, e.name));
      } else if (e.name.endsWith(".glb") || e.name.endsWith(".anims.json") || e.name === "collision.bin") {
        out.push(join(p, e.name));
      }
    }
  };
  walk(root);
  return out.sort();
}

export async function runAssetOptimizer(targets = [], {
  cwd = process.cwd(),
  force = false,
  rebuild = false,
  arenaBudgetMb = DEFAULT_ARENA_BUDGET_MB,
  useGltfpack = true,
  silent = false,
} = {}) {
  const arenaBudgetBytes = arenaBudgetMb === Infinity || arenaBudgetMb === "inf"
    ? Infinity
    : Number(arenaBudgetMb) * 1048576;

  const files = [];
  if (!targets.length) {
    files.push(...discoverOptimizableFiles(cwd));
  } else {
    for (const t of targets) {
      const full = resolve(cwd, t);
      if (existsSync(full) && readdirSyncSafe(full)) files.push(...discoverOptimizableFiles(full));
      else files.push(full);
    }
  }

  const fmtMb = (n) => `${(n / 1048576).toFixed(2)} MB`;
  let totalBefore = 0;
  let totalAfter = 0;
  const results = [];

  for (const file of files) {
    const rel = relative(cwd, file).replaceAll("\\", "/");
    const t0 = performance.now();
    let r;
    if (file.endsWith(".glb")) {
      r = await optimizeGlbFile(file, { force, rebuild, arenaBudgetBytes, useGltfpack });
    } else if (basename(file) === "collision.bin") {
      r = await compactCollisionFile(file, { force });
    } else if (file.endsWith(".json")) {
      r = await minifyAnimJsonFile(file);
    } else {
      continue;
    }
    totalBefore += r.before;
    totalAfter += r.after;
    const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
    results.push({ file: rel, ...r });
    if (!silent) {
      if (r.skipped) {
        console.log(`  skip ${rel} (${fmtMb(r.after)})`);
      } else {
        const pct = r.before > 0 ? ((r.after / r.before) * 100).toFixed(1) : "100.0";
        console.log(`  ✓ ${rel}: ${fmtMb(r.before)} -> ${fmtMb(r.after)} (${pct}%, ${elapsedSec}s)`);
      }
    }
  }

  if (!silent && results.length) {
    const pct = totalBefore > 0 ? ((totalAfter / totalBefore) * 100).toFixed(1) : "100.0";
    console.log(`[3a optimize] ${results.length} files: ${fmtMb(totalBefore)} -> ${fmtMb(totalAfter)} (${pct}%)`);
  }
  return { files: results, totalBefore, totalAfter };
}

function readdirSyncSafe(p) {
  try {
    readdirSync(p);
    return true;
  } catch {
    return false;
  }
}
