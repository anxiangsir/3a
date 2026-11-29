// Off-main-thread asynchronous texture loader using Web Worker-backed `createImageBitmap` + automatic format fallback (e.g. WebP -> PNG).
// Eliminates main-thread PNG/JPEG decode frame stalls during open-world streaming in 3a/3d!
import * as THREE from "three";

export class AsyncTexturePool {
  constructor({
    baseUrl = "",
    preferWebp = false,
    anisotropy = 8,
    maxConcurrent = 8,
    fetchFn = null,
    batchUploadBudget = false,
  } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.preferWebp = preferWebp;
    this.anisotropy = anisotropy;
    this.maxConcurrent = maxConcurrent;
    this.fetchFn = fetchFn; // Optional custom byte fetcher `(url) => Promise<Uint8Array | Blob>`
    this.batchUploadBudget = batchUploadBudget; // When true, queues decoded bitmaps for frame-budgeted `drainUploads()`!
    this.cache = new Map();
    this._active = 0;
    this._queue = [];
    this._uploadQueue = [];
    this._fallbackLoader = new THREE.TextureLoader();
  }

  /**
   * Drains up to `maxPerFrame` decoded `ImageBitmap` textures onto the GPU per rAF frame.
   * Prevents 20+ concurrent `gl.texImage2D` + mipmap generations from stalling a single frame!
   */
  drainUploads(maxPerFrame = 2) {
    let n = 0;
    while (n < maxPerFrame && this._uploadQueue.length > 0) {
      const item = this._uploadQueue.shift();
      item.tex.image = item.bmp;
      item.tex.flipY = item.flipY;
      item.tex.needsUpdate = true;
      n++;
    }
    return n;
  }

  _resolveUrl(relPath) {
    let p = relPath;
    if (this.preferWebp && /\.png$/i.test(p)) {
      p = p.replace(/\.png$/i, ".webp");
    }
    if (!this.baseUrl || /^https?:\/\//.test(p) || p.startsWith("/")) return p;
    return `${this.baseUrl}/${p}`;
  }

  /**
   * Synchronously returns a cached or placeholder `THREE.Texture` immediately (just like `THREE.TextureLoader.load`),
   * while decoding the image off the main thread via `createImageBitmap` (`imageOrientation: 'none'`) and uploading cleanly when ready!
   */
  load(relPath, { isColor = true, flipY = false, repeat = null } = {}) {
    if (!relPath) return null;
    const key = `${relPath}|${isColor}|${flipY}`;
    if (this.cache.has(key)) return this.cache.get(key);

    const tex = new THREE.Texture();
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.flipY = flipY;
    tex.anisotropy = this.anisotropy;
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    if (repeat) tex.repeat.set(repeat[0], repeat[1]);
    this.cache.set(key, tex);

    this._enqueue(async () => {
      const primaryUrl = this._resolveUrl(relPath);
      const fallbackUrl = this.preferWebp && primaryUrl !== relPath
        ? (this.baseUrl && !/^https?:\/\//.test(relPath) && !relPath.startsWith("/") ? `${this.baseUrl}/${relPath}` : relPath)
        : null;

      const tryDecodeBitmap = async (url) => {
        let blob;
        if (this.fetchFn) {
          const raw = await this.fetchFn(url);
          blob = raw instanceof Blob ? raw : new Blob([raw]);
        } else {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          blob = await res.blob();
        }
        if (typeof createImageBitmap === "function") {
          return createImageBitmap(blob, {
            imageOrientation: flipY ? "flipY" : "none",
            premultiplyAlpha: "none",
            colorSpaceConversion: "none",
          });
        }
        return null;
      };

      try {
        let bmp = null;
        try {
          bmp = await tryDecodeBitmap(primaryUrl);
        } catch (err) {
          if (fallbackUrl) bmp = await tryDecodeBitmap(fallbackUrl);
          else throw err;
        }
        if (bmp) {
          if (this.batchUploadBudget) {
            this._uploadQueue.push({ tex, bmp, flipY: false });
          } else {
            tex.image = bmp;
            tex.flipY = false;
            tex.needsUpdate = true;
          }
          return;
        }
      } catch { /* fallback below */ }

      // Graceful fallback for headless/non-ImageBitmap environments
      const finalUrl = fallbackUrl || primaryUrl;
      this._fallbackLoader.load(finalUrl, (loaded) => {
        if (this.batchUploadBudget) {
          this._uploadQueue.push({ tex, bmp: loaded.image, flipY });
        } else {
          tex.image = loaded.image;
          tex.flipY = flipY;
          tex.needsUpdate = true;
        }
      });
    });

    return tex;
  }

  _enqueue(task) {
    if (this._active < this.maxConcurrent) {
      this._run(task);
    } else {
      this._queue.push(task);
    }
  }

  async _run(task) {
    this._active++;
    try {
      await task();
    } finally {
      this._active--;
      if (this._queue.length > 0) {
        const next = this._queue.shift();
        this._run(next);
      }
    }
  }

  dispose() {
    for (const tex of this.cache.values()) {
      tex.image?.close?.();
      tex.dispose();
    }
    this.cache.clear();
  }
}
