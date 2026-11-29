// Zero-copy multi-GLB binary container ("3AGP" v1) for 3a/3d open-world streaming.
// Replaces 500~1,000 tiny per-chunk GLB HTTP requests + JSON parses with a SINGLE binary fetch!
//
// Binary layout:
//   [0..4)    magic "3AGP" (0x50474133 little-endian)
//   [4..8)    version uint32 = 1
//   [8..12)   headerByteLen uint32
//   [12..12+headerByteLen) UTF-8 JSON index: { meshes: { [id]: { prims: [{ v, i, i32, pos, nrm?, uv?, col?, mat? }] } } }
//   [aligned 4-byte payload) tightly packed Float32 / Uint16 / Uint32 / Uint8 typed arrays!
import * as THREE from "three";

export const GEOPACK_MAGIC = 0x50474133; // "3AGP" in little-endian

/**
 * Encodes a map of `{ [meshId]: Array<{ geometry, matName? }> }` into a single `Uint8Array` 3AGP binary buffer.
 * Useful in Node/Bun asset pipeline scripts as well as unit tests.
 */
export function encodeGeometryPack(meshPrimMap) {
  const indexMeshes = {};
  const chunks = [];
  let cursor = 0;

  const pushAligned = (u8) => {
    const pad = (4 - (cursor % 4)) % 4;
    if (pad > 0) {
      chunks.push(new Uint8Array(pad));
      cursor += pad;
    }
    const offset = cursor;
    chunks.push(u8);
    cursor += u8.byteLength;
    return [offset, u8.byteLength];
  };

  for (const [meshId, prims] of Object.entries(meshPrimMap)) {
    const outPrims = [];
    for (const p of prims) {
      const geo = p.geometry;
      const posAttr = geo.getAttribute("position");
      if (!posAttr) continue;
      const vCount = posAttr.count;
      const posF32 = posAttr.array instanceof Float32Array && !posAttr.isInterleavedBufferAttribute
        ? posAttr.array
        : Float32Array.from({ length: vCount * 3 }, (_, k) => posAttr.getComponent(Math.floor(k / 3), k % 3));
      const posRange = pushAligned(new Uint8Array(posF32.buffer, posF32.byteOffset, posF32.byteLength));

      let nrmRange = null;
      const nrmAttr = geo.getAttribute("normal");
      if (nrmAttr) {
        const nrmF32 = nrmAttr.array instanceof Float32Array && !nrmAttr.isInterleavedBufferAttribute
          ? nrmAttr.array
          : Float32Array.from({ length: vCount * 3 }, (_, k) => nrmAttr.getComponent(Math.floor(k / 3), k % 3));
        nrmRange = pushAligned(new Uint8Array(nrmF32.buffer, nrmF32.byteOffset, nrmF32.byteLength));
      }

      let uvRange = null;
      const uvAttr = geo.getAttribute("uv");
      if (uvAttr) {
        const uvF32 = uvAttr.array instanceof Float32Array && !uvAttr.isInterleavedBufferAttribute
          ? uvAttr.array
          : Float32Array.from({ length: vCount * 2 }, (_, k) => uvAttr.getComponent(Math.floor(k / 2), k % 2));
        uvRange = pushAligned(new Uint8Array(uvF32.buffer, uvF32.byteOffset, uvF32.byteLength));
      }

      let colRange = null;
      const colAttr = geo.getAttribute("color") || geo.getAttribute("_ue_color_0");
      if (colAttr) {
        const colU8 = new Uint8Array(vCount);
        for (let vi = 0; vi < vCount; vi++) {
          const raw = colAttr.getX(vi);
          colU8[vi] = (colAttr.normalized || raw <= 1.0) ? Math.round(raw * 255) : Math.round(raw);
        }
        colRange = pushAligned(colU8);
      }

      let idxRange = null;
      let iCount = 0;
      let i32 = false;
      const idxAttr = geo.getIndex();
      if (idxAttr) {
        iCount = idxAttr.count;
        i32 = vCount > 65535 || idxAttr.array instanceof Uint32Array;
        const idxArr = i32 ? new Uint32Array(iCount) : new Uint16Array(iCount);
        for (let k = 0; k < iCount; k++) idxArr[k] = idxAttr.getX(k);
        idxRange = pushAligned(new Uint8Array(idxArr.buffer, idxArr.byteOffset, idxArr.byteLength));
      }

      outPrims.push({
        v: vCount,
        i: iCount,
        i32,
        pos: posRange,
        nrm: nrmRange,
        uv: uvRange,
        col: colRange,
        idx: idxRange,
        mat: p.matName || "",
      });
    }
    indexMeshes[meshId] = outPrims;
  }

  const headerBytes = new TextEncoder().encode(JSON.stringify({ meshes: indexMeshes }));
  const headerPad = (4 - ((12 + headerBytes.byteLength) % 4)) % 4;
  const payloadStart = 12 + headerBytes.byteLength + headerPad;
  const totalBytes = payloadStart + cursor;

  const out = new Uint8Array(totalBytes);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, GEOPACK_MAGIC, true);
  dv.setUint32(4, 1, true);
  dv.setUint32(8, headerBytes.byteLength, true);
  out.set(headerBytes, 12);

  let writePos = payloadStart;
  for (const c of chunks) {
    out.set(c, writePos);
    writePos += c.byteLength;
  }
  return out;
}

/**
 * Zero-copy decodes a `Uint8Array` 3AGP buffer into `{ [meshId]: Array<{ geometry, matName }> }`
 * by slicing typed-array views directly over the underlying `ArrayBuffer`!
 */
export function parseGeometryPack(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 12 || dv.getUint32(0, true) !== GEOPACK_MAGIC) {
    throw new Error("Invalid 3AGP GeometryPack magic header");
  }
  const version = dv.getUint32(4, true);
  if (version !== 1) throw new Error(`Unsupported 3AGP version: ${version}`);
  const headerLen = dv.getUint32(8, true);
  const headerJson = new TextDecoder().decode(bytes.subarray(12, 12 + headerLen));
  const header = JSON.parse(headerJson);
  const headerPad = (4 - ((12 + headerLen) % 4)) % 4;
  const baseOffset = bytes.byteOffset + 12 + headerLen + headerPad;
  const buf = bytes.buffer;

  // Ensure 4-byte alignment relative to ArrayBuffer start; copy payload once only if caller passed an unaligned subarray.
  const alignedBuf = (baseOffset % 4 === 0) ? buf : bytes.slice(12 + headerLen + headerPad).buffer;
  const pBase = (baseOffset % 4 === 0) ? baseOffset : 0;

  const result = {};
  const meshes = header.meshes || {};
  for (const [meshId, primSpecs] of Object.entries(meshes)) {
    const prims = [];
    for (let pi = 0; pi < primSpecs.length; pi++) {
      const s = primSpecs[pi];
      const geo = new THREE.BufferGeometry();
      const posArr = new Float32Array(alignedBuf, pBase + s.pos[0], s.v * 3);
      geo.setAttribute("position", new THREE.BufferAttribute(posArr, 3));

      if (s.nrm) {
        const nrmArr = new Float32Array(alignedBuf, pBase + s.nrm[0], s.v * 3);
        geo.setAttribute("normal", new THREE.BufferAttribute(nrmArr, 3));
      }
      if (s.uv) {
        const uvArr = new Float32Array(alignedBuf, pBase + s.uv[0], s.v * 2);
        geo.setAttribute("uv", new THREE.BufferAttribute(uvArr, 2));
      }
      if (s.col) {
        // Store 1-byte raw palette index in normalized Uint8 BufferAttribute `color` (4x smaller than RGBA!)
        const colArr = new Uint8Array(alignedBuf, pBase + s.col[0], s.v);
        geo.setAttribute("color", new THREE.BufferAttribute(colArr, 1, true));
      }
      if (s.idx && s.i > 0) {
        const idxArr = s.i32
          ? new Uint32Array(alignedBuf, pBase + s.idx[0], s.i)
          : new Uint16Array(alignedBuf, pBase + s.idx[0], s.i);
        geo.setIndex(new THREE.BufferAttribute(idxArr, 1));
      }
      prims.push({ geometry: geo, matName: s.mat || "" });
    }
    result[meshId] = prims;
  }
  return result;
}
