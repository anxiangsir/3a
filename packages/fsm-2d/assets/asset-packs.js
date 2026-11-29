// Streaming binary pack reader (SSPK v1) and lazy grouped 2D image/audio/particle asset manager.
// Supports WebP/PNG pack switching, retry-on-error image loading, on-demand group loading, and memory release.

const PACK_MAGIC = 0x5353504b; // "SSPK"

/**
 * Streams a binary pack file and invokes `onFile(path, bytesView)` as soon as each entry completes.
 * Silently degrades on network/parse error so callers can fall back to per-file fetches.
 */
export async function streamAssetPack(url, onFile) {
  try {
    const response = await fetch(url);
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    const reader = response.body.getReader();
    let buf = new Uint8Array(Number(response.headers.get("Content-Length")) || 1 << 20);
    let len = 0, index = null, base = 0, next = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (len + value.length > buf.length) {
        const grown = new Uint8Array(Math.max(buf.length * 2, len + value.length));
        grown.set(buf.subarray(0, len));
        buf = grown;
      }
      buf.set(value, len);
      len += value.length;
      if (!index && len >= 12) {
        const head = new DataView(buf.buffer, 0, 12);
        if (head.getUint32(0) !== PACK_MAGIC || head.getUint32(4, true) !== 1) {
          throw new Error("Invalid SSPK v1 header");
        }
        const size = head.getUint32(8, true);
        if (len >= 12 + size) {
          index = JSON.parse(new TextDecoder().decode(buf.subarray(12, 12 + size)));
          base = 12 + size;
        }
      }
      while (index && next < index.length && base + index[next][1] + index[next][2] <= len) {
        const [path, offset, size] = index[next++];
        onFile(path, buf.subarray(base + offset, base + offset + size));
      }
    }
  } catch (error) {
    console.warn(`[3a/asset-packs] Pack fetch failed, falling back to individual files: ${url}`, error);
  }
}

/**
 * Opens a streaming pack and returns `get(path) -> Promise<Uint8Array | null>`.
 * Resolves to null for paths absent from the pack or if the stream ends early.
 */
export function openAssetPack(url) {
  const slots = new Map();
  let ended = false;
  const slot = (path) => {
    let s = slots.get(path);
    if (!s) {
      s = {};
      s.promise = new Promise((resolve) => { s.resolve = resolve; });
      slots.set(path, s);
      if (ended) s.resolve(null);
    }
    return s;
  };
  streamAssetPack(url, (path, bytes) => slot(path).resolve(bytes)).then(() => {
    ended = true;
    for (const s of slots.values()) s.resolve(null);
  });
  return (path) => slot(path).promise;
}

/** Loads an Image from the first working URL in `urls`, retrying the final fallback twice on failure. */
export function loadImageWithFallback(entry, urls) {
  const { img } = entry;
  let i = 0;
  let retries = 0;
  img.onload = entry.settle;
  img.onerror = () => {
    if (i < urls.length - 1) {
      img.src = urls[++i];
      return;
    }
    if (retries === 2) return entry.settle?.();
    retries++;
    setTimeout(() => { if (entry.settle) img.src = `${urls[i]}?retry=${retries}`; }, 500 * retries);
  };
  img.src = urls[0];
}
