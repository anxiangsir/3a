/**
 * NiagaraPack.js — asset sources of the Niagara emulator: the web pack written by wukong-all
 * extract/tools/vfx2_pack.mjs (assets/vfx2) and, with the same interface, the unpacked extraction layout
 * (extract/artifacts/vfx2) for development and tests. Browser + Bun / Node, no dependencies.
 *
 *   const source = createPackSource("/assets/vfx2/");            // or createArtifactSource("/extract/artifacts/vfx2/")
 *   const library = new NiagaraLibrary({ fetch: source.libraryFetch, diData });
 *   await source.preload(["/Game/…/NG_A", …], { onProgress });   // optional: one request per system, 6 at a time
 *   const asset = await library.loadSystem("/Game/…/NG_A");      // served from the bundle (fetched once)
 *
 * Source interface (both factories; options {fetchImpl(url) -> Promise<Response>, concurrency = 6}):
 *   libraryFetch(rel, kind)   drop-in for `new NiagaraLibrary({fetch})`: "raw/<stem>.json", "abi/bysystem/<stem>.json",
 *                             "abi/<mapHash>.json", "shaders/<hash>.dxbc" ("abi/index.json" answers {scripts: {}}: a
 *                             system without GPU ABI gets {emitters: {}} from abi/bysystem instead of the 94 MB index).
 *                             <stem> may be the stem of an alias key. Unknown system: Error "NiagaraPack: unknown system …".
 *   recipe(materialKey)       -> Promise<recipe | null>. materialKey = UE material key as in renderer
 *                             materials[].ref.path ("/Game/…/MI_X"); the object of materials/recipes/<Game__…__MI_X>.json.
 *                             Recipes of a loaded system's renderers come from its bundle, any other key costs one request
 *                             (recipes/<Game__…>.json.gz); null when there is no recipe (never throws for a missing one).
 *   url(rel)                  -> URL of a shared file, pack-relative names:
 *                               "tex/<file>.webp" (recipe texture entries' `file` is already "tex/…"), "tex/textures.json",
 *                               "meshes/index.json", "meshes/glb/<file>.glb" (= "meshes/" + index entry `file`),
 *                               "vat/vat.json", "vat/<file>" (file names of vat.json: "<id>.bin", "tex/<name>.bin"),
 *                               "didata/…" (DIDataLibrary baseUrl = url("didata/")), "gdf/<arena>.gdf.bin" / ".gdf.json".
 *                             createArtifactSource maps tex/* -> materials/tex/*, tex/textures.json ->
 *                             materials/textures.json, gdf/* -> diworld/*; everything else is the same path.
 *   index()                   -> Promise<{systems: {key: {stem, bytes, aliases?, emitters, gpuEmitters, renderersByKind,
 *                                sources?}}, aliases: {aliasKey: key}, totals}>; bytes = size of the system's download.
 *   has(key)                  -> boolean, aliases resolved; synchronous, valid once index() (or preload) resolved —
 *                                throws before that.
 *   resolve(key)              -> canonical system key or null (same precondition as has). Keys may be written
 *                                "/Game/A/NG_X", "/Game/A/NG_X.NG_X" or "b1/Content/A/NG_X".
 *   preload(keys, {onProgress, concurrency}) -> Promise<{loaded: [key], missing: [key], failed: [{key, error}]}>
 *                             fetches + decodes the bundles (at most `concurrency` requests in flight); unknown keys are
 *                             reported in `missing`, not thrown. onProgress({loaded, total, key, bytesLoaded, bytesTotal}).
 *   release(key)              drop a system's decoded bundle from memory (NiagaraLibrary keeps what it already took).
 *   stats                     {bundles, bundleBytes, requests}
 *
 * Bundle (sys/<stem>.bin.gz): gzip of
 *   u32 "NGPK" | u32 format (1) | u32 jsonBytes | JSON utf8 | blobs
 *   JSON = {key, stem, raw, abiSystem | null, abiMaps: {"abi/<hash>.json": map}, shaders: {hash: [offset, bytes]}
 *           (offsets into the blob section, DXBC verbatim), recipes: {materialKey: recipe}}
 * `raw` is the raw system def (wukong-all extract/B1Vfx/README.md) minus the fields listed in PRUNED_RAW_PATHS of
 * wukong-all extract/tools/vfx2_pack_prune.mjs (compile metadata no runtime module reads; the list and its proof are in
 * assets/vfx2/build/). Everything else — ABI JSON, DXBC, recipes — is unmodified. Number values survive exactly (-0 too).
 * Decompression: node:zlib under Bun / Node, DecompressionStream in the browser; a response a server already inflated
 * (Content-Encoding) is detected by its magic and used as is.
 */

export const BUNDLE_FORMAT = 1;
const MAGIC = 0x4b50474e; // "NGPK" little endian
const NEG_ZERO = "\u0000-0"; // JSON.stringify cannot write -0: tagged as a string, patched in the text
const NEG_ZERO_JSON = JSON.stringify(NEG_ZERO);

/** "/Game/A/NG_X" for any spelling of a system key ("/Game/A/NG_X.NG_X", "b1/Content/A/NG_X"). */
export function normalizeKey(key) {
  let k = String(key);
  if (k.startsWith("b1/Content/")) k = "/Game/" + k.slice(11);
  const slash = k.lastIndexOf("/"), dot = k.indexOf(".", slash + 1);
  if (dot > 0 && k.slice(dot + 1) === k.slice(slash + 1, dot)) k = k.slice(0, dot);
  return k;
}

/** File stem of a system key (same rule as NiagaraLibrary.keyToStem). */
export const keyToStem = (key) => key.replace(/^\/Game\//, "").replace(/^b1\/Content\//, "").replace(/\//g, ".");

/** UE package key "/Game/A/B" -> recipe file stem "Game__A__B" (NiagaraRenderAssets.recipeFileName without ".json"). */
export const recipeStem = (key) => key.replace(/^\/+/, "").split("/").join("__");

/** JSON text of `value` that parses back to exactly the same numbers (-0 kept). */
export function stringifyExact(value) {
  let tagged = false;
  const text = JSON.stringify(value, (k, v) => (v === 0 && 1 / v < 0 ? ((tagged = true), NEG_ZERO) : v));
  return tagged ? text.replaceAll(NEG_ZERO_JSON, "-0") : text;
}

/**
 * Serialise one system bundle (uncompressed container; the builder gzips it).
 * @param {{key: string, stem: string, raw: object, abiSystem?: object|null, abiMaps?: Record<string, object>,
 *          shaders?: Record<string, Uint8Array>, recipes?: Record<string, object>}} parts
 * @returns {Uint8Array}
 */
export function encodeBundle({ key, stem, raw, abiSystem = null, abiMaps = {}, shaders = {}, recipes = {} }) {
  const table = {};
  let blobBytes = 0;
  for (const [hash, bytes] of Object.entries(shaders)) { table[hash] = [blobBytes, bytes.length]; blobBytes += bytes.length; }
  const json = new TextEncoder().encode(stringifyExact({ key, stem, raw, abiSystem, abiMaps, shaders: table, recipes }));
  const out = new Uint8Array(12 + json.length + blobBytes);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true); dv.setUint32(4, BUNDLE_FORMAT, true); dv.setUint32(8, json.length, true);
  out.set(json, 12);
  let o = 12 + json.length;
  for (const bytes of Object.values(shaders)) { out.set(bytes, o); o += bytes.length; }
  return out;
}

/** Inverse of encodeBundle: {key, stem, raw, abiSystem, abiMaps, shaders: {hash: Uint8Array}, recipes}. */
export function decodeBundle(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 12 || dv.getUint32(0, true) !== MAGIC) throw new Error("NiagaraPack: not a system bundle (bad magic)");
  const format = dv.getUint32(4, true);
  if (format !== BUNDLE_FORMAT) throw new Error(`NiagaraPack: bundle format ${format}, this loader reads ${BUNDLE_FORMAT} (rebuild the pack or update the engine)`);
  const jsonBytes = dv.getUint32(8, true);
  const b = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + jsonBytes)));
  const blobs = bytes.subarray(12 + jsonBytes);
  const shaders = {};
  for (const [hash, [off, len]] of Object.entries(b.shaders)) shaders[hash] = blobs.subarray(off, off + len);
  b.shaders = shaders;
  return b;
}

const isGzip = (u8) => u8.length > 2 && u8[0] === 0x1f && u8[1] === 0x8b;
let zlibPromise = null;

/** Inflate a gzip buffer (returned as is when it is not gzip: a server may have decoded it already). */
export async function gunzip(u8) {
  if (!isGzip(u8)) return u8;
  if (typeof process !== "undefined" && process.versions?.node) {
    const zlib = await (zlibPromise ||= import("node:zlib"));
    const out = zlib.gunzipSync(u8);
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  }
  const stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Run `job(item)` over `items` with at most `limit` in flight. */
async function pool(items, limit, job) {
  let next = 0;
  const run = async () => { while (next < items.length) await job(items[next++]); };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, run));
}

/** State both sources share: base URL, index, key / alias / stem resolution, bounded preload. */
class SourceBase {
  constructor(baseUrl, { fetchImpl = null, concurrency = 6 } = {}) {
    this.base = String(baseUrl ?? "").replace(/\/?$/, "/");
    this.fetchImpl = fetchImpl || ((u) => fetch(u));
    this.concurrency = concurrency;
    this.stats = { bundles: 0, bundleBytes: 0, requests: 0 };
    this._index = null;      // Promise<index>
    this._idx = null;        // resolved index
    this._stems = null;      // Map stem (canonical or alias) -> canonical key
    this._systems = new Map(); // canonical key -> Promise<loaded system>
    for (const m of ["libraryFetch", "recipe", "url", "index", "has", "resolve", "preload", "release"]) this[m] = this[m].bind(this);
  }

  async _get(rel, optional = false) {
    this.stats.requests++;
    const r = await this.fetchImpl(this.base + rel);
    if (!r.ok) {
      if (optional && (r.status === 404 || r.status === 0)) return null;
      throw new Error(`NiagaraPack: ${this.base + rel}: HTTP ${r.status}`);
    }
    return r;
  }
  async _json(rel, optional) { const r = await this._get(rel, optional); return r ? r.json() : null; }
  async _bytes(rel, optional) { const r = await this._get(rel, optional); return r ? new Uint8Array(await r.arrayBuffer()) : null; }

  index() {
    return (this._index ||= this._loadIndex().then((idx) => {
      const stems = new Map();
      for (const [key, s] of Object.entries(idx.systems)) {
        stems.set(s.stem, key);
        for (const a of s.aliases || []) stems.set(keyToStem(a), key);
      }
      this._stems = stems;
      this._idx = idx;
      return idx;
    }, (err) => { this._index = null; throw err; }));
  }

  _needIndex(what) {
    if (!this._idx) throw new Error(`NiagaraPack: ${what} needs the index: await source.index() (or preload) first`);
    return this._idx;
  }

  resolve(key) {
    const idx = this._needIndex("resolve()/has()");
    const k = normalizeKey(key);
    if (idx.systems[k]) return k;
    return idx.aliases?.[k] ?? this._stems.get(k) ?? null; // also accepts a stem
  }
  has(key) { return this.resolve(key) !== null; }

  _unknown(what) {
    return new Error(`NiagaraPack: unknown system "${what}" (not in ${this.base}index and no alias; ${Object.keys(this._idx.systems).length} systems)`);
  }

  /** Loaded system record of a canonical key (one fetch, shared by every caller). */
  _system(key) {
    let p = this._systems.get(key);
    if (!p) {
      p = this._loadSystem(key, this._idx.systems[key]);
      this._systems.set(key, p);
      p.catch(() => { if (this._systems.get(key) === p) this._systems.delete(key); }); // a failed download may be retried
    }
    return p;
  }

  async _systemOfStem(stem) {
    await this.index();
    const key = this._stems.get(stem);
    if (!key) throw this._unknown(stem);
    return this._system(key);
  }

  async preload(keys, { onProgress = null, concurrency = this.concurrency } = {}) {
    const idx = await this.index();
    const out = { loaded: [], missing: [], failed: [] };
    const todo = [];
    for (const k of new Set(keys)) {
      const key = this.resolve(k);
      if (!key) out.missing.push(k); else if (!todo.includes(key)) todo.push(key);
    }
    const bytesTotal = todo.reduce((a, k) => a + (idx.systems[k].bytes || 0), 0);
    let bytesLoaded = 0, done = 0;
    await pool(todo, concurrency, async (key) => {
      try { await this._system(key); out.loaded.push(key); } catch (err) { out.failed.push({ key, error: String(err?.message || err) }); }
      bytesLoaded += idx.systems[key].bytes || 0;
      onProgress?.({ loaded: ++done, total: todo.length, key, bytesLoaded, bytesTotal });
    });
    return out;
  }

  release(key) {
    const k = this._idx ? this.resolve(key) : null;
    if (k) this._systems.delete(k);
  }
}

const SHADER_REL = /^shaders\/([0-9A-Fa-f]+)\.dxbc$/;

class PackSource extends SourceBase {
  constructor(baseUrl, opts) {
    super(baseUrl, opts);
    this._abiMaps = new Map();  // "abi/<hash>.json" -> object   (from every decoded bundle)
    this._shaders = new Map();  // hash -> Uint8Array
    this._recipes = new Map();  // materialKey -> recipe | Promise<recipe | null>
  }

  async _loadIndex() {
    const idx = await this._json("index.json");
    if (idx.bundleFormat !== BUNDLE_FORMAT) throw new Error(`NiagaraPack: ${this.base}index.json has bundle format ${idx.bundleFormat}, this loader reads ${BUNDLE_FORMAT}`);
    return idx;
  }

  async _loadSystem(key, entry) {
    const gz = await this._bytes(`sys/${entry.stem}.bin.gz`);
    const b = decodeBundle(await gunzip(gz));
    this.stats.bundles++;
    this.stats.bundleBytes += gz.length;
    for (const [rel, map] of Object.entries(b.abiMaps)) if (!this._abiMaps.has(rel)) this._abiMaps.set(rel, map);
    for (const [hash, bytes] of Object.entries(b.shaders)) if (!this._shaders.has(hash)) this._shaders.set(hash, bytes);
    for (const [k, r] of Object.entries(b.recipes)) if (!this._recipes.has(k)) this._recipes.set(k, r);
    return b;
  }

  async libraryFetch(rel, kind) {
    if (rel.startsWith("raw/")) return (await this._systemOfStem(rel.slice(4, -5))).raw;
    if (rel.startsWith("abi/bysystem/")) return (await this._systemOfStem(rel.slice(13, -5))).abiSystem ?? { emitters: {} };
    if (rel === "abi/index.json") return { scripts: {} };
    const sh = SHADER_REL.exec(rel);
    const hit = sh ? this._shaders.get(sh[1]) : this._abiMaps.get(rel);
    if (hit) return hit;
    throw new Error(`NiagaraPack: ${rel} is not part of a loaded system bundle (load its system first: ${kind} requests are served from sys/<stem>.bin.gz)`);
  }

  recipe(materialKey) {
    let r = this._recipes.get(materialKey);
    if (r === undefined) {
      r = this._bytes(`recipes/${recipeStem(materialKey)}.json.gz`, true)
        .then(async (gz) => (gz ? JSON.parse(new TextDecoder().decode(await gunzip(gz))) : null))
        .catch((err) => { console.warn("[niagara] recipe", materialKey, err); return null; });
      this._recipes.set(materialKey, r);
    }
    return Promise.resolve(r);
  }

  url(rel) { return this.base + rel; }
}

class ArtifactSource extends SourceBase {
  constructor(baseUrl, opts) {
    super(baseUrl, opts);
    this._recipes = new Map();
    this._files = new Map(); // rel -> Promise (abi maps, shaders)
  }

  async _loadIndex() {
    const raw = await this._json("raw/index.json");
    const aliases = raw.aliases || {};
    const systems = {};
    for (const [key, s] of Object.entries(raw.systems)) {
      systems[key] = { stem: s.file.replace(/\.json$/, ""), bytes: s.bytes, emitters: s.emitters, gpuEmitters: s.gpuEmitters, renderersByKind: s.renderersByKind };
    }
    for (const [alias, key] of Object.entries(aliases)) if (systems[key]) (systems[key].aliases ||= []).push(alias);
    return { systems, aliases, totals: raw.totals };
  }

  async _loadSystem(key, entry) {
    const raw = await this._json(`raw/${entry.stem}.json`);
    let abiSystem = null;
    if (entry.gpuEmitters) {
      // the ABI export names the file after the key it was reached by, which can be an alias
      for (const stem of [entry.stem, ...(entry.aliases || []).map(keyToStem)]) if ((abiSystem = await this._json(`abi/bysystem/${stem}.json`, true))) break;
    }
    return { key, stem: entry.stem, raw, abiSystem };
  }

  async libraryFetch(rel, kind) {
    if (rel.startsWith("raw/")) return (await this._systemOfStem(rel.slice(4, -5))).raw;
    if (rel.startsWith("abi/bysystem/")) return (await this._systemOfStem(rel.slice(13, -5))).abiSystem ?? { emitters: {} };
    if (rel === "abi/index.json") return { scripts: {} };
    let p = this._files.get(rel);
    if (!p) {
      p = kind === "json" ? this._json(rel) : this._bytes(rel);
      this._files.set(rel, p);
      p.catch(() => this._files.delete(rel));
    }
    return p;
  }

  recipe(materialKey) {
    let r = this._recipes.get(materialKey);
    if (r === undefined) {
      r = this._json(`materials/recipes/${recipeStem(materialKey)}.json`, true).catch((err) => { console.warn("[niagara] recipe", materialKey, err); return null; });
      this._recipes.set(materialKey, r);
    }
    return r;
  }

  url(rel) {
    if (rel.startsWith("tex/")) return this.base + "materials/" + rel;
    if (rel.startsWith("gdf/")) return this.base + "diworld/" + rel.slice(4);
    return this.base + rel;
  }
}

/** Source over the web pack (wukong-all assets/vfx2). Interface: file header. */
export function createPackSource(baseUrl, opts) { return new PackSource(baseUrl, opts); }

/** The same interface over the unpacked extraction layout (wukong-all extract/artifacts/vfx2). */
export function createArtifactSource(baseUrl, opts) { return new ArtifactSource(baseUrl, opts); }
