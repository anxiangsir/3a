// SSPK v1 binary pack encoder & decoder for 2D sprite/audio/particle streaming groups.
// Pairs directly with `streamAssetPack` / `openAssetPack` in `3a/2d` (`packages/fsm-2d/assets/asset-packs.js`).
//
// Binary layout:
//   [0..4)    magic "SSPK" (big-endian 0x5353504b, i.e. ASCII 'S','S','P','K')
//   [4..8)    uint32 little-endian version = 1
//   [8..12)   uint32 little-endian headerByteLen
//   [12..12+headerByteLen) UTF-8 JSON array: [[path, offsetFromPayloadStart, byteLen], ...]
//   [12+headerByteLen..)   concatenated raw file payloads

import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const SSPK_MAGIC_BE = 0x5353504b; // "SSPK"

/**
 * Encodes an ordered list of `{ path: string, data: Uint8Array }` entries into a single SSPK v1 `Uint8Array`.
 */
export function encodeAssetPack(entries) {
  const index = [];
  const blobs = [];
  let offset = 0;
  for (const item of entries) {
    const u8 = item.data instanceof Uint8Array ? item.data : new Uint8Array(item.data);
    index.push([item.path, offset, u8.byteLength]);
    blobs.push(u8);
    offset += u8.byteLength;
  }
  const head = new TextEncoder().encode(JSON.stringify(index));
  const out = new Uint8Array(12 + head.byteLength + offset);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, SSPK_MAGIC_BE, false);
  dv.setUint32(4, 1, true);
  dv.setUint32(8, head.byteLength, true);
  out.set(head, 12);
  let cursor = 12 + head.byteLength;
  for (const b of blobs) {
    out.set(b, cursor);
    cursor += b.byteLength;
  }
  return out;
}

/**
 * Decodes an SSPK v1 `Uint8Array` into a `Map<string, Uint8Array>` using zero-copy subarray slices.
 */
export function decodeAssetPack(bytes) {
  if (bytes.byteLength < 12) throw new Error("SSPK buffer too short");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, false) !== SSPK_MAGIC_BE || dv.getUint32(4, true) !== 1) {
    throw new Error("Invalid SSPK v1 header");
  }
  const headLen = dv.getUint32(8, true);
  const base = 12 + headLen;
  if (bytes.byteLength < base) throw new Error("Truncated SSPK v1 index");
  const index = JSON.parse(new TextDecoder().decode(bytes.subarray(12, base)));
  const out = new Map();
  for (const [path, offset, size] of index) {
    out.set(path, bytes.subarray(base + offset, base + offset + size));
  }
  return out;
}

/**
 * Builds an SSPK `.pack` file on disk from `relativePaths` under `rootDir` and returns `{ bytes, count, missing, sha1 }`.
 */
export async function writeAssetPackFile(outFile, rootDir, relativePaths) {
  const entries = [];
  const missing = [];
  for (const rel of relativePaths) {
    try {
      const data = new Uint8Array(await readFile(join(rootDir, rel)));
      entries.push({ path: rel, data });
    } catch {
      missing.push(rel);
    }
  }
  if (!entries.length) return { bytes: 0, count: 0, missing, sha1: null };
  const packed = encodeAssetPack(entries);
  const sha1 = createHash("sha1").update(packed).digest("hex").slice(0, 12);
  await mkdir(dirname(outFile), { recursive: true });
  await writeFile(outFile, packed);
  return { bytes: packed.byteLength, count: entries.length, missing, sha1 };
}
