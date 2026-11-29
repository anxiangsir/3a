// Lossless "WKC1" meshopt collision codec (bitwise-exact vertex welding + spatial/cache mesh reorder +
// meshoptimizer vertex/index stream compression). Decoded in browser by `parseCollisionBinary` in `3a/3d`.
//
// Binary layout (little-endian):
//   [0..4)    magic "WKC1" (0x31434b57)
//   [4..8)    uint32 vertexCount
//   [8..12)   uint32 triCount
//   [12..16)  uint32 vertexStreamBytes
//   [16..20)  uint32 indexStreamBytes
//   [20..20+vb)      meshopt vertex stream (Float32 xyz, stride 12)
//   [20+vb..20+vb+ib) meshopt index stream (Uint32 triangle list)

export const WKC1_MAGIC = 0x31434b57; // "WKC1" little-endian

export function isCompactCollision(bytes) {
  return bytes.byteLength >= 20 && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true) === WKC1_MAGIC;
}

export function readRawCollision(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vc = dv.getUint32(0, true);
  const tc = dv.getUint32(4, true);
  const need = 8 + vc * 12 + tc * 12;
  if (bytes.byteLength < need) {
    throw new Error(`collision.bin truncated: ${bytes.byteLength} < ${need}`);
  }
  return {
    pos: new Float32Array(bytes.slice(8, 8 + vc * 12).buffer),
    idx: new Uint32Array(bytes.slice(8 + vc * 12, need).buffer),
  };
}

export function writeRawCollision({ pos, idx }) {
  const vc = (pos.length / 3) | 0;
  const tc = (idx.length / 3) | 0;
  const out = new Uint8Array(8 + vc * 12 + tc * 12);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, vc, true);
  dv.setUint32(4, tc, true);
  out.set(new Uint8Array(pos.buffer, pos.byteOffset, vc * 12), 8);
  out.set(new Uint8Array(idx.buffer, idx.byteOffset, tc * 12), 8 + vc * 12);
  return out;
}

/**
 * Losslessly encodes `{ pos: Float32Array, idx: Uint32Array }` into a compact WKC1 `Uint8Array`.
 * Bitwise-identical vertices are welded and triangles are reordered for spatial/vertex-cache locality;
 * every raycast and capsule sweep yields bit-identical hits to the raw mesh.
 */
export async function encodeCollisionBinary({ pos, idx }, meshoptEncoder = null) {
  const Encoder = meshoptEncoder || (await import("meshoptimizer")).MeshoptEncoder;
  await Encoder.ready;

  // 1. Weld bitwise-identical float32 xyz vertices
  const bits = new Uint32Array(pos.buffer, pos.byteOffset, pos.length);
  const map = new Map();
  const remap0 = new Uint32Array(pos.length / 3);
  const welded = [];
  for (let i = 0; i < remap0.length; i++) {
    const key = `${bits[i * 3]},${bits[i * 3 + 1]},${bits[i * 3 + 2]}`;
    let j = map.get(key);
    if (j === undefined) {
      j = welded.length / 3;
      map.set(key, j);
      welded.push(bits[i * 3], bits[i * 3 + 1], bits[i * 3 + 2]);
    }
    remap0[i] = j;
  }

  // 2. Remap triangle indices (preserving every triangle) & reorder for locality
  const indices = new Uint32Array(idx.length);
  for (let i = 0; i < idx.length; i++) indices[i] = remap0[idx[i]];
  const wbits = new Uint32Array(welded);
  const [remap, unique] = Encoder.reorderMesh(indices, true, true);
  const vbits = new Uint32Array(unique * 3);
  for (let i = 0; i < remap.length; i++) {
    const r = remap[i];
    if (r === 0xffffffff) continue;
    vbits[r * 3] = wbits[i * 3];
    vbits[r * 3 + 1] = wbits[i * 3 + 1];
    vbits[r * 3 + 2] = wbits[i * 3 + 2];
  }

  // 3. Encode vertex + index streams
  const vb = Encoder.encodeVertexBuffer(new Uint8Array(vbits.buffer), unique, 12);
  const ib = Encoder.encodeIndexBuffer(new Uint8Array(indices.buffer), indices.length, 4);
  const out = new Uint8Array(20 + vb.length + ib.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, WKC1_MAGIC, true);
  dv.setUint32(4, unique, true);
  dv.setUint32(8, indices.length / 3, true);
  dv.setUint32(12, vb.length, true);
  dv.setUint32(16, ib.length, true);
  out.set(vb, 20);
  out.set(ib, 20 + vb.length);
  return out;
}

export function decodeCollisionBinary(bytes, decoder) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== WKC1_MAGIC) {
    return readRawCollision(bytes);
  }
  const vc = dv.getUint32(4, true);
  const tc = dv.getUint32(8, true);
  const vbl = dv.getUint32(12, true);
  const ibl = dv.getUint32(16, true);
  const pos = new Float32Array(vc * 3);
  const idx = new Uint32Array(tc * 3);
  decoder.decodeVertexBuffer(new Uint8Array(pos.buffer), vc, 12, bytes.subarray(20, 20 + vbl));
  decoder.decodeIndexBuffer(new Uint8Array(idx.buffer), tc * 3, 4, bytes.subarray(20 + vbl, 20 + vbl + ibl));
  return { pos, idx };
}
