// Manifest-driven asset loader supporting grouped lazy loading/unloading, byte-level progress
// (honoring X-Raw-Length for compressed transfers), transparent .gz decompression, bounded concurrency,
// exponential-backoff retries, baseUrl remapping, and local webkitdirectory fallback.

export async function gunzipBytes(bytes) {
  if (bytes.byteLength < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  if (typeof DecompressionStream === "function") {
    const ds = new DecompressionStream("gzip");
    const writer = ds.writable.getWriter();
    writer.write(bytes);
    writer.close();
    return new Uint8Array(await new Response(ds.readable).arrayBuffer());
  }
  const zlib = await import("node:zlib");
  return new Uint8Array(zlib.gunzipSync(bytes));
}

/** Runs `fn(item, index)` over `items` with at most `limit` concurrent tasks in flight. */
export async function mapConcurrent(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit | 0), items.length) }, worker));
  return out;
}

async function fetchStreamBytes(url, onProgress = null, fetchOpts = { cache: "no-store" }) {
  const res = await fetch(url, fetchOpts);
  if (!res.ok) {
    const err = new Error(`${url}: HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  const total = Number(res.headers.get("X-Raw-Length") || res.headers.get("Content-Length")) || 0;
  if (!res.body || !onProgress) {
    const b = new Uint8Array(await res.arrayBuffer());
    onProgress?.(b.length, b.length);
    return { bytes: b, response: res };
  }
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    onProgress(got, Math.max(total, got));
  }
  const out = new Uint8Array(got);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  onProgress(got, got);
  return { bytes: out, response: res };
}

/** Fetches `url` into a `Uint8Array`, retrying transient network / HTTP2 / 5xx failures with exponential backoff. */
export async function fetchBytesWithRetry(url, onProgress = null, retries = 3, retryBaseMs = 350, fetchOpts) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const { bytes } = await fetchStreamBytes(url, onProgress, fetchOpts);
      return bytes;
    } catch (err) {
      lastErr = err;
      if (err?.status && err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429) throw err;
      if (attempt < retries) {
        onProgress?.(0, 0);
        await new Promise((r) => setTimeout(r, retryBaseMs * (2 ** attempt)));
      }
    }
  }
  throw lastErr;
}

export class AssetManager {
  constructor({
    baseUrl = "",
    decoders = {},
    onUrlModifier = null,
    persistentCacheName = null,
    concurrency = 6,
    retries = 3,
    retryBaseMs = 350,
  } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.decoders = new Map(Object.entries(decoders));
    this.onUrlModifier = onUrlModifier;
    this.persistentCacheName = persistentCacheName;
    this.concurrency = concurrency;
    this.retries = retries;
    this.retryBaseMs = retryBaseMs;
    this._cachePromise = null;
    this.localFiles = null;
    this.objectUrls = new Map();
    this.groups = new Map();
    this.files = {};
  }

  /** Enables or switches persistent CacheStorage backing for instant repeat loads without a backend. */
  enablePersistentCache(cacheName = "3a-assets-v1") {
    this.persistentCacheName = cacheName;
    this._cachePromise = null;
    return this;
  }

  async _openCache() {
    if (!this.persistentCacheName || typeof caches === "undefined" || typeof caches?.open !== "function") return null;
    if (!this._cachePromise) {
      this._cachePromise = caches.open(this.persistentCacheName).catch(() => null);
    }
    return this._cachePromise;
  }

  registerDecoder(type, fn) {
    this.decoders.set(type, fn);
    return this;
  }

  /** Resolves a logical asset path (e.g. "assets/arena/arena.json") into a request URL. */
  resolveUrl(logicalPath) {
    if (!this.baseUrl) return logicalPath;
    if (/^https?:\/\//.test(logicalPath) || logicalPath.startsWith("/")) return logicalPath;
    const stripped = logicalPath.replace(/^assets\//, "");
    return `${this.baseUrl}/${stripped}`;
  }

  /** Probes whether the host serves remote assets. */
  async hasServerAssets(probePath) {
    try {
      const res = await fetch(this.resolveUrl(probePath), { method: "HEAD", cache: "no-store" });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Switches asset resolution to a user-picked local folder (<input webkitdirectory>).
   * Returns missing required logical paths; activates only when all required files are present.
   */
  useLocalFolder(fileList, requiredPaths = []) {
    const named = new Map();
    const loose = new Map();
    for (const f of fileList) {
      const parts = f.webkitRelativePath.split("/");
      const i = parts.indexOf("assets");
      if (i >= 0 && i < parts.length - 1) named.set(["assets", ...parts.slice(i + 1)].join("/"), f);
      else loose.set(["assets", ...parts.slice(1)].join("/"), f);
    }
    const files = named.size ? named : loose;
    const missing = requiredPaths.filter((p) => !files.has(p));
    if (missing.length) return missing;
    this.localFiles = files;
    if (this.onUrlModifier) {
      this.onUrlModifier((url) => this.resolveLocalObjectUrl(url));
    }
    return [];
  }

  resolveLocalObjectUrl(url) {
    if (!this.localFiles) return url;
    let logical = url;
    if (this.baseUrl && url.startsWith(this.baseUrl + "/")) {
      logical = "assets/" + url.slice(this.baseUrl.length + 1);
    }
    const f = this.localFiles.get(logical) || this.localFiles.get(url);
    if (!f) return url;
    if (!this.objectUrls.has(logical)) this.objectUrls.set(logical, URL.createObjectURL(f));
    return this.objectUrls.get(logical);
  }

  /** Fetches raw bytes for any asset path (from local folder, persistent CacheStorage if enabled, or HTTP). */
  async fetchBytes(logicalPath, onProgress = null) {
    const isGz = logicalPath.toLowerCase().endsWith(".gz");
    const maybeGunzip = (u8) => (isGz ? gunzipBytes(u8) : u8);

    const file = this.localFiles?.get(logicalPath);
    if (file) {
      const b = await maybeGunzip(new Uint8Array(await file.arrayBuffer()));
      onProgress?.(b.length, b.length);
      return b;
    }

    const url = this.resolveUrl(logicalPath);
    const cache = await this._openCache();
    if (cache) {
      try {
        const hit = await cache.match(url);
        if (hit && hit.ok) {
          const b = await maybeGunzip(new Uint8Array(await hit.arrayBuffer()));
          onProgress?.(b.length, b.length);
          return b;
        }
      } catch { /* fallback to network */ }
    }

    const out = await fetchBytesWithRetry(
      url,
      onProgress,
      this.retries,
      this.retryBaseMs,
      { cache: cache ? "default" : "no-store" },
    );
    if (cache) {
      try {
        cache.put(url, new Response(out.slice())).catch(() => {});
      } catch { /* ignore quota errors */ }
    }
    return maybeGunzip(out);
  }

  /**
   * Loads every entry in `manifest` (`{ key: { path, label?, type?, group? } | string }`).
   * Reports `(fraction, statusText, { label, got, total, done, count })` to `onProgress`.
   */
  async loadManifest(manifest, {
    group = "default",
    onProgress = null,
    prepare = null,
    formatProgress = null,
    concurrency = this.concurrency,
  } = {}) {
    const entries = Object.entries(manifest).map(([key, spec]) => {
      const obj = typeof spec === "string" ? { path: spec } : spec;
      const cleanPath = obj.path.replace(/\.gz$/i, "");
      const ext = cleanPath.split(".").pop()?.toLowerCase() || "";
      return {
        ...obj,
        key,
        path: obj.path,
        label: obj.label || key,
        type: obj.type || (ext === "json" ? "json" : ext),
        group: obj.group || group,
      };
    });

    const state = Object.fromEntries(entries.map((e) => [e.key, { got: 0, total: 0, done: false }]));
    const report = (cur) => {
      if (!onProgress) return;
      let got = 0, total = 0, done = 0;
      for (const e of entries) {
        const s = state[e.key];
        got += s.got;
        total += Math.max(s.total, s.got, 1);
        if (s.done) done++;
      }
      const info = { label: cur.label, got, total, done, count: entries.length };
      const text = formatProgress
        ? formatProgress(info)
        : `${cur.label}  ${(got / 1048576).toFixed(1)} MB  (${done}/${entries.length})`;
      onProgress(got / total, text, info);
    };

    const fetchAll = mapConcurrent(entries, concurrency, async (e) => {
      const bytes = await this.fetchBytes(e.path, (g, t) => {
        state[e.key].got = g;
        state[e.key].total = t;
        report(e);
      });
      state[e.key].done = true;
      report(e);
      return bytes;
    });

    const [rawList] = await Promise.all([fetchAll, prepare ? prepare() : null]);
    onProgress?.(1, "Decoding assets...", { stage: "decode" });

    const parsedList = await Promise.all(entries.map(async (e, i) => {
      const bytes = rawList[i];
      const dec = this.decoders.get(e.type);
      if (dec) return dec(bytes, e, this);
      if (e.type === "json") return JSON.parse(new TextDecoder().decode(bytes));
      return bytes;
    }));

    const result = {};
    entries.forEach((e, i) => {
      const val = parsedList[i];
      result[e.key] = val;
      this.files[e.key] = val;
      let gmap = this.groups.get(e.group);
      if (!gmap) this.groups.set(e.group, (gmap = new Map()));
      gmap.set(e.key, val);
    });
    return result;
  }

  /** Releases cached references belonging to an asset group. */
  releaseGroup(groupId, disposer = null) {
    const gmap = this.groups.get(groupId);
    if (!gmap) return;
    for (const [k, v] of gmap) {
      disposer?.(v, k);
      if (this.files[k] === v) delete this.files[k];
    }
    this.groups.delete(groupId);
  }
}
