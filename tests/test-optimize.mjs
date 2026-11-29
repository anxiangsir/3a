// Automated tests for `3a/optimize` offline compression & packing algorithms:
// 1. WKC1 lossless meshopt collision codec -> browser `parseCollisionBinary` + `CollisionWorld` raycast parity
// 2. SSPK v1 binary pack encoder -> browser `streamAssetPack` streaming chunked reader parity
// 3. 3AGP zero-copy geometry pack re-export parity
// 4. Mirrored node baking (`unmirrorNodes`) + screen-texel-density WebP optimizer (`compressTextures` / `optimizeGlbBytes`)
import assert from "node:assert/strict";
import * as THREE from "three";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import sharp from "sharp";

import {
  WKC1_MAGIC,
  isCompactCollision,
  writeRawCollision,
  encodeCollisionBinary,
  decodeCollisionBinary,
  encodeAssetPack,
  decodeAssetPack,
  encodeGeometryPack,
  parseGeometryPack,
  unmirrorNodes,
  compressTextures,
  optimizeGlbBytes,
} from "../packages/optimize/index.js";
import { parseCollisionBinary, CollisionWorld } from "../packages/action-3d/CollisionWorld.js";
import { streamAssetPack } from "../packages/fsm-2d/assets/asset-packs.js";

await MeshoptDecoder.ready;

// 1. WKC1 Lossless Collision Codec + Browser CollisionWorld Raycast Parity
{
  // Build a multi-tile wavy terrain with duplicate shared seam vertices (so welding is exercised)
  const N = 16;
  const posList = [];
  const idxList = [];
  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      const h = (ix, iz) => Math.sin(ix * 0.4) * Math.cos(iz * 0.35) * 1.5;
      const base = posList.length / 3;
      posList.push(
        x, h(x, z), z,
        x + 1, h(x + 1, z), z,
        x + 1, h(x + 1, z + 1), z + 1,
        x, h(x, z + 1), z + 1,
      );
      idxList.push(base, base + 2, base + 1, base, base + 3, base + 2);
    }
  }
  const rawPos = new Float32Array(posList);
  const rawIdx = new Uint32Array(idxList);
  const rawBytes = writeRawCollision({ pos: rawPos, idx: rawIdx });
  assert.equal(isCompactCollision(rawBytes), false);

  const compact = await encodeCollisionBinary({ pos: rawPos, idx: rawIdx });
  assert.equal(isCompactCollision(compact), true);
  assert.equal(new DataView(compact.buffer).getUint32(0, true), WKC1_MAGIC);
  assert.ok(compact.byteLength < rawBytes.byteLength * 0.45, `Expected strong compression: ${compact.byteLength} vs ${rawBytes.byteLength}`);

  const decoded = decodeCollisionBinary(compact, MeshoptDecoder);
  assert.equal(decoded.pos.length / 3, (N + 1) * (N + 1), "Duplicate seam vertices must weld cleanly");

  // Browser runtime decoder parity (`parseCollisionBinary` + `CollisionWorld`)
  const geoRaw = parseCollisionBinary(rawBytes, null);
  const geoWkc = parseCollisionBinary(compact, MeshoptDecoder);
  const worldRaw = new CollisionWorld(geoRaw, { playArea: { center: [8, 0, 8], radius: 30 } });
  const worldWkc = new CollisionWorld(geoWkc, { playArea: { center: [8, 0, 8], radius: 30 } });

  const origin = new THREE.Vector3();
  const dir = new THREE.Vector3(0, -1, 0);
  for (let i = 0; i < 25; i++) {
    origin.set(0.35 + (i % 5) * 3.1, 10, 0.45 + Math.floor(i / 5) * 3.1);
    const hA = worldRaw.raycast(origin, dir, 30);
    const hB = worldWkc.raycast(origin, dir, 30);
    assert.ok(hA && hB);
    assert.ok(Math.abs(hA.distance - hB.distance) < 1e-6, `Bit-exact raycast parity failed: ${hA.distance} vs ${hB.distance}`);
  }
  console.log(`PASS [1/4] WKC1 collision codec (${rawBytes.byteLength}B -> ${compact.byteLength}B) & raycast parity`);
}

// 2. SSPK v1 Binary Pack Encoder + Streaming Chunked Browser Reader Parity
{
  const files = [
    { path: "sprites/hero_idle_0.webp", data: new Uint8Array([1, 2, 3, 4, 5, 6, 7]) },
    { path: "audio/slash.ogg", data: new Uint8Array(2048).map((_, i) => (i * 31) & 0xff) },
    { path: "fx/glow.webp", data: new Uint8Array(512).map((_, i) => (255 - i) & 0xff) },
  ];
  const packed = encodeAssetPack(files);
  const map = decodeAssetPack(packed);
  assert.equal(map.size, 3);
  for (const f of files) {
    assert.deepEqual(map.get(f.path), f.data);
  }

  // Simulate chunked HTTP ReadableStream into `3a/2d` streamAssetPack
  const origFetch = globalThis.fetch;
  const streamed = new Map();
  globalThis.fetch = async () => {
    const stream = new ReadableStream({
      start(ctrl) {
        for (let off = 0; off < packed.length; off += 137) {
          ctrl.enqueue(packed.subarray(off, Math.min(packed.length, off + 137)));
        }
        ctrl.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "Content-Length": String(packed.byteLength) } });
  };
  try {
    await streamAssetPack("https://test.local/common.pack", (p, bytes) => {
      streamed.set(p, new Uint8Array(bytes));
    });
  } finally {
    globalThis.fetch = origFetch;
  }
  assert.equal(streamed.size, 3);
  for (const f of files) {
    assert.deepEqual(streamed.get(f.path), f.data);
  }
  console.log(`PASS [2/4] SSPK v1 pack encoder & chunked streamAssetPack reader parity`);
}

// 3. 3AGP GeometryPack Re-export Parity
{
  const box = new THREE.BoxGeometry(2, 3, 4);
  const gpack = encodeGeometryPack({ pillar: [{ geometry: box, matName: "StoneMat" }] });
  const unpacked = parseGeometryPack(gpack);
  assert.equal(unpacked.pillar.length, 1);
  assert.equal(unpacked.pillar[0].matName, "StoneMat");
  assert.equal(unpacked.pillar[0].geometry.getAttribute("position").count, box.getAttribute("position").count);
  console.log(`PASS [3/4] 3AGP GeometryPack re-export parity (${gpack.byteLength}B)`);
}

// 4. Mirrored Node Baking + Perceptual Camera-Distance WebP Texture Optimizer
{
  // Create a 512x512 noisy PNG texture (large enough that oversampled distant mesh triggers downsizing + WebP)
  const rawRgba = new Uint8Array(512 * 512 * 3);
  for (let i = 0; i < rawRgba.length; i++) rawRgba[i] = (Math.imul(i, 2654435761) >>> 16) & 0xff;
  const pngBytes = new Uint8Array(await sharp(rawRgba, { raw: { width: 512, height: 512, channels: 3 } }).png().toBuffer());

  const doc = new Document();
  const buf = doc.createBuffer();
  const tex = doc.createTexture("WallAlbedo").setImage(pngBytes).setMimeType("image/png");
  const mat = doc.createMaterial("WallMat").setBaseColorTexture(tex);

  // Small 0.5m quad placed 60m away from the arena play region -> massively oversampled at 512px!
  const posAcc = doc.createAccessor().setType("VEC3").setArray(new Float32Array([
    0, 0, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0.5, 0,
  ])).setBuffer(buf);
  const nrmAcc = doc.createAccessor().setType("VEC3").setArray(new Float32Array([
    0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
  ])).setBuffer(buf);
  const uvAcc = doc.createAccessor().setType("VEC2").setArray(new Float32Array([
    0, 0, 1, 0, 1, 1, 0, 1,
  ])).setBuffer(buf);
  const idxAcc = doc.createAccessor().setType("SCALAR").setArray(new Uint16Array([0, 1, 2, 0, 2, 3])).setBuffer(buf);

  const prim = doc.createPrimitive()
    .setAttribute("POSITION", posAcc)
    .setAttribute("NORMAL", nrmAcc)
    .setAttribute("TEXCOORD_0", uvAcc)
    .setIndices(idxAcc)
    .setMaterial(mat);
  const mesh = doc.createMesh("DistantSign").addPrimitive(prim);

  // Place with negative X scale to verify `unmirrorNodes` bakes mirror + flips winding cleanly
  const node = doc.createNode("MirroredSignNode").setMesh(mesh).setTranslation([80, 2, 0]).setScale([-1, 1, 1]);
  const scene = doc.createScene("Scene").addChild(node);
  doc.getRoot().setDefaultScene(scene);

  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  const inputGlb = await io.writeBinary(doc);

  const res = await optimizeGlbBytes(inputGlb, {
    label: "distant-sign.glb",
    textureOpts: { region: { a: [0, 0, 0], b: [0, 0, 0], radius: 10 }, nearDistance: 1.5, budget: Infinity },
    useGltfpack: false,
  });

  assert.equal(res.mirrored, 1, "Mirrored node scale must be baked into mesh");
  assert.equal(res.tex.resized, 1, "Oversampled distant 512px PNG must downsize automatically");
  assert.ok(res.after < res.before * 0.25, `Expected dramatic PNG->WebP+resize savings: ${res.before}B -> ${res.after}B`);

  const outDoc = await io.readBinary(res.out);
  const outNode = outDoc.getRoot().listNodes().find((n) => n.getName() === "MirroredSignNode");
  assert.deepEqual(outNode.getScale(), [1, 1, 1]);
  assert.equal(outDoc.getRoot().listTextures()[0].getMimeType(), "image/webp");
  console.log(`PASS [4/4] unmirrorNodes + perceptual WebP compressor (${res.before}B -> ${res.after}B)`);
}

console.log("ALL 3A OPTIMIZE TESTS PASSED");
