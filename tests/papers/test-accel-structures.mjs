// Acceleration-structure papers (TODO A2, A4, A1):
// - A2 TetCageRaycaster (Gruen et al., HPG 2026): tet-cage ray hits vs exact skinned-mesh raycasts, per-frame
//   update cost vs refitting / rebuilding three-mesh-bvh `SkinnedMeshBVH` for N = 1, 8, 32 characters.
// - A4 AlphaMaskDag (Chernaik et al., HPG 2026): lossless DAG, bits/texel vs raw 1-bit and RLE, aggregate
//   coverage == box filter on every level, GPU decode == JS, LOD coverage of the patched material vs alphaTest.
// - A1 MergedNodeBVH (Haydel et al., HPG 2026): GPU traversal == sceneTrace / sceneOccluded, memory footprint and
//   texel fetches per ray (CPU emulation of both GLSL traversals) below three-mesh-bvh's binary layout.
import assert from "node:assert/strict";
import * as THREE from "three";
import { SkinnedMeshBVH } from "three-mesh-bvh";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { withHarnessPage } from "./browser.mjs";
import { TetCage, TetCageRaycaster } from "../../packages/action-3d/TetCageRaycaster.js";
import { AlphaMaskDag } from "../../packages/action-3d/AlphaMaskDag.js";
import { encodeAlphaMaskDag, runLengthEncodedBytes, serializeAlphaMaskDag, deserializeAlphaMaskDag } from "../../packages/optimize/alphaMaskDag.js";

const T0 = performance.now();

function createSeededRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
const q = (arr, p) => {
  const a = arr.slice().sort((x, y) => x - y);
  return a.length ? a[Math.floor((a.length - 1) * p)] : NaN;
};

// ---------------------------------------------------------------------------------------------------------------
// A2 — tetrahedral cages
// ---------------------------------------------------------------------------------------------------------------

// Procedural skinned humanoid (~29k triangles, 12 bones, smooth weights at the joints).
function createCharacterGeometry() {
  const parts = [];
  const smooth = (e0, e1, x) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  const skin = (geo, fn) => {
    const p = geo.attributes.position;
    const si = [];
    const sw = [];
    for (let i = 0; i < p.count; i++) {
      const [a, b, w] = fn(p.getX(i), p.getY(i), p.getZ(i));
      si.push(a, b, 0, 0);
      sw.push(1 - w, w, 0, 0);
    }
    geo.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(si, 4));
    geo.setAttribute("skinWeight", new THREE.Float32BufferAttribute(sw, 4));
    geo.deleteAttribute("uv");
    parts.push(geo);
  };
  skin(new THREE.CylinderGeometry(0.22, 0.2, 0.7, 64, 48).translate(0, 1.15, 0), (x, y) => (y < 1.1 ? [0, 1, smooth(0.9, 1.1, y)] : [1, 2, smooth(1.2, 1.4, y)]));
  skin(new THREE.SphereGeometry(0.15, 48, 32).translate(0, 1.68, 0), () => [3, 3, 0]);
  skin(new THREE.CylinderGeometry(0.07, 0.07, 0.25, 24, 8).translate(0, 1.5, 0), (x, y) => [2, 3, smooth(1.45, 1.6, y)]);
  for (const s of [-1, 1]) {
    const L = s < 0 ? 0 : 1;
    skin(new THREE.CylinderGeometry(0.06, 0.07, 0.8, 40, 60).rotateZ(Math.PI / 2).translate(s * 0.6, 1.4, 0), (x) => {
      const ax = Math.abs(x);
      return ax < 0.3 ? [2, 4 + L, smooth(0.2, 0.3, ax)] : [4 + L, 6 + L, smooth(0.55, 0.65, ax)];
    });
    skin(new THREE.CylinderGeometry(0.09, 0.07, 0.8, 40, 60).translate(s * 0.2, 0.45, 0), (x, y) =>
      y > 0.75 ? [0, 8 + L, 1 - smooth(0.75, 0.85, y)] : [8 + L, 10 + L, 1 - smooth(0.4, 0.5, y)],
    );
  }
  return mergeGeometries(parts);
}

function createCharacter(geometry, material) {
  const b = Array.from({ length: 12 }, () => new THREE.Bone());
  const at = [[-1, 0, 0.85, 0], [0, 0, 0.25, 0], [1, 0, 0.3, 0], [2, 0, 0.15, 0], [2, -0.25, 0.05, 0], [2, 0.25, 0.05, 0],
    [4, -0.35, 0, 0], [5, 0.35, 0, 0], [0, -0.2, 0, 0], [0, 0.2, 0, 0], [8, 0, -0.4, 0], [9, 0, -0.4, 0]];
  at.forEach(([parent, x, y, z], i) => {
    b[i].position.set(x, y, z);
    if (parent >= 0) b[parent].add(b[i]);
  });
  const mesh = new THREE.SkinnedMesh(geometry, material);
  mesh.add(b[0]);
  mesh.bind(new THREE.Skeleton(b));
  return mesh;
}

function poseCharacter(mesh, p) {
  const b = mesh.skeleton.bones;
  const s = Math.sin(p);
  const c = Math.cos(p);
  b[0].position.y = 0.85 + 0.04 * Math.abs(c);
  b[0].rotation.set(0, 0.25 * s, 0);
  b[1].rotation.set(0.15 * c, 0.2 * s, 0.08 * s);
  b[2].rotation.set(0.1 * s, -0.25 * s, 0);
  b[3].rotation.set(0.2 * c, 0.4 * s, 0);
  b[4].rotation.set(0.5 * s, 0.3 * c, 0.7 + 0.2 * c);
  b[5].rotation.set(-0.5 * s, -0.3 * c, -0.7 - 0.2 * s);
  b[6].rotation.set(0, 0.7 + 0.4 * s, 0);
  b[7].rotation.set(0, -0.7 + 0.4 * c, 0);
  b[8].rotation.set(0.6 * s, 0, -0.08);
  b[9].rotation.set(-0.6 * s, 0, 0.08);
  b[10].rotation.set(0.45 * (1 + c), 0, 0);
  b[11].rotation.set(0.45 * (1 - c), 0, 0);
}

function runTetCage() {
  const geo = createCharacterGeometry();
  const mat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const cage = new TetCage(geo, { resolution: 16 });
  const coarse = new TetCage(geo, { resolution: 6 });

  // Accuracy: 4 characters in different walk phases, rays from a shell around the group aimed at random points
  // inside the characters' boxes. Reference: exact skinned triangles (SkinnedMeshBVH, refit to the pose).
  const scene = new THREE.Scene();
  const chars = [];
  for (let i = 0; i < 4; i++) {
    const m = createCharacter(geo, mat);
    m.position.set((i % 2) * 1.6 - 0.8, 0, Math.floor(i / 2) * 1.6 - 0.8);
    m.rotation.y = i * 0.9;
    scene.add(m);
    chars.push(m);
  }
  const rest = chars.map((m) => {
    const r = createCharacter(geo, mat);
    r.position.copy(m.position);
    r.rotation.copy(m.rotation);
    scene.add(r);
    r.visible = false;
    return r;
  });
  const fine = new TetCageRaycaster();
  const low = new TetCageRaycaster();
  const control = new TetCageRaycaster(); // negative control: cage left in the rest pose (rigid transform only)
  for (let i = 0; i < chars.length; i++) {
    fine.add(chars[i], cage);
    low.add(chars[i], coarse);
    control.add(rest[i], cage);
  }
  const rng = createSeededRng(7);
  const acc = { fine: { agree: 0, err: [] }, low: { agree: 0, err: [] }, control: { agree: 0, err: [] }, rays: 0, refHits: 0 };
  const caster = new THREE.Raycaster();
  caster.firstHitOnly = true;
  const o = new THREE.Vector3();
  const d = new THREE.Vector3();
  const tgt = new THREE.Vector3();
  for (const phase of [0.4, 1.9, 3.3, 5.1]) {
    chars.forEach((m, i) => poseCharacter(m, phase + i * 0.7));
    scene.updateMatrixWorld(true);
    fine.update();
    low.update();
    control.update();
    // indirect: the characters share one geometry, so the BVHs must not reorder its index buffer.
    const ref = chars.map((m) => new SkinnedMeshBVH(m, { indirect: true }));
    for (let k = 0; k < 1000; k++) {
      // Aim at a jittered point of the exactly skinned surface (silhouettes included), so most rays hit.
      const m = chars[Math.floor(rng() * chars.length)];
      m.getVertexPosition(Math.floor(rng() * geo.attributes.position.count), tgt).applyMatrix4(m.matrixWorld);
      o.set(rng() - 0.5, rng() * 0.6, rng() - 0.5).normalize().multiplyScalar(4).add(new THREE.Vector3(0, 1, 0));
      tgt.x += (rng() - 0.5) * 0.06;
      tgt.y += (rng() - 0.5) * 0.06;
      tgt.z += (rng() - 0.5) * 0.06;
      d.subVectors(tgt, o).normalize();
      caster.set(o, d);
      let refDist = Infinity;
      for (let c = 0; c < chars.length; c++) {
        const h = ref[c].raycastObject3D(chars[c], caster, [])[0];
        if (h && h.distance < refDist) refDist = h.distance;
      }
      const refHit = refDist < Infinity;
      acc.rays++;
      if (refHit) acc.refHits++;
      for (const [key, rc] of [["fine", fine], ["low", low], ["control", control]]) {
        const h = rc.raycastFirst(o, d);
        if (!!h === refHit) acc[key].agree++;
        if (h && refHit) acc[key].err.push(Math.abs(h.distance - refDist));
      }
    }
  }

  // Per-frame update cost: tet cage (skin cage + affine maps + top-level rebuild) vs SkinnedMeshBVH refit / rebuild.
  const scaling = [];
  for (const N of [1, 8, 32]) {
    const crowd = new THREE.Scene();
    const ms = [];
    for (let i = 0; i < N; i++) {
      const m = createCharacter(geo, mat);
      m.position.set((i % 8) * 1.5, 0, Math.floor(i / 8) * 1.5);
      crowd.add(m);
      ms.push(m);
    }
    const rc = new TetCageRaycaster();
    for (const m of ms) rc.add(m, cage);
    const pose = (f) => {
      ms.forEach((m, i) => poseCharacter(m, f * 0.3 + i));
      crowd.updateMatrixWorld(true);
    };
    pose(0);
    rc.update();
    const bvhs = ms.map((m) => new SkinnedMeshBVH(m, { indirect: true }));
    const F = 4;
    let tTet = 0;
    let tRefit = 0;
    let tBuild = 0;
    for (let f = 1; f <= F; f++) {
      pose(f);
      let t = performance.now();
      rc.update();
      tTet += performance.now() - t;
      t = performance.now();
      for (const b of bvhs) b.refit();
      tRefit += performance.now() - t;
      if (f === 1) {
        t = performance.now();
        for (const m of ms) new SkinnedMeshBVH(m, { indirect: true });
        tBuild += performance.now() - t;
      }
    }
    let skinnedBytes = 0;
    for (const b of bvhs) {
      skinnedBytes += b._indirectBuffer.byteLength;
      for (const r of b._roots) skinnedBytes += r.byteLength;
    }
    const mem = rc.memoryBytes;
    // Query cost (informative): 200 rays into the crowd.
    const r2 = createSeededRng(11);
    const qc = new THREE.Raycaster();
    qc.firstHitOnly = true;
    let tq = 0;
    let tqRef = 0;
    for (let k = 0; k < 200; k++) {
      o.set(-3 + r2() * 16, 0.2 + r2() * 1.8, -3);
      d.set(r2() - 0.5, (r2() - 0.5) * 0.2, 1).normalize();
      let t = performance.now();
      rc.raycastFirst(o, d);
      tq += performance.now() - t;
      qc.set(o, d);
      t = performance.now();
      for (let c = 0; c < N; c++) bvhs[c].raycastObject3D(ms[c], qc, []);
      tqRef += performance.now() - t;
    }
    scaling.push({ N, tet: tTet / F, refit: tRefit / F, rebuild: tBuild, tetMem: mem.total, tetPerInstance: mem.perInstance, skinnedBvhBytes: skinnedBytes, queryUs: (tq / 200) * 1000, queryRefUs: (tqRef / 200) * 1000 });
  }
  return { cage: cage.stats, coarse: coarse.stats, acc, scaling };
}

// ---------------------------------------------------------------------------------------------------------------
// A4 — common-subtree-merged alpha masks
// ---------------------------------------------------------------------------------------------------------------

function leafCard(N, seed, leaves = 14, stamped = false) {
  const r = createSeededRng(seed);
  const a = new Uint8Array(N * N);
  for (let i = 0; i < leaves; i++) {
    let cx = (0.15 + 0.7 * r()) * N, cy = (0.15 + 0.7 * r()) * N, ang = r() * Math.PI * 2;
    let len = (0.12 + 0.1 * r()) * N, wid = 0.35 + 0.15 * r(), serr = 9 + Math.floor(r() * 6);
    if (stamped) {
      // One leaf sprite stamped on a 16-texel lattice: the repeated content the DAG merges.
      cx = Math.round(cx / 16) * 16;
      cy = Math.round(cy / 16) * 16;
      ang = 0;
      len = 0.17 * N;
      wid = 0.4;
      serr = 12;
    }
    const c = Math.cos(ang), s = Math.sin(ang), R = Math.ceil(len * 1.1);
    for (let y = Math.max(0, Math.floor(cy - R)); y < Math.min(N, cy + R); y++) {
      for (let x = Math.max(0, Math.floor(cx - R)); x < Math.min(N, cx + R); x++) {
        const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
        const u = (dx * c + dy * s) / len, v = (-dx * s + dy * c) / len;
        if (u < -1 || u > 1) continue;
        const half = wid * Math.sqrt(Math.max(0, 1 - u * u)) * (1 + 0.08 * Math.sin((u + 1) * serr * Math.PI));
        const vein = Math.abs(v) < 0.012 && u > -0.9;
        if (Math.abs(v) < half && !vein) a[y * N + x] = 255;
      }
    }
  }
  return a;
}
function grassCard(W, H, seed) {
  const r = createSeededRng(seed);
  const a = new Uint8Array(W * H);
  for (let b = 0; b < 40; b++) {
    const x0 = r() * W, bend = (r() - 0.5) * 0.6 * W, h = (0.5 + 0.5 * r()) * H, w = (0.01 + 0.015 * r()) * W;
    for (let y = 0; y < H; y++) {
      const t = (H - 1 - y) / h;
      if (t > 1) continue;
      const cx = x0 + bend * t * t, hw = w * (1 - t);
      for (let x = Math.max(0, Math.floor(cx - hw)); x <= Math.min(W - 1, cx + hw); x++) a[y * W + x] = 255;
    }
  }
  return a;
}
function noiseCard(W, H, seed) {
  const r = createSeededRng(seed);
  return Uint8Array.from({ length: W * H }, () => (r() < 0.5 ? 255 : 0));
}

function checkDag(name, alpha, W, H) {
  const t = performance.now();
  const enc = encodeAlphaMaskDag(alpha, W, H);
  const encodeMs = performance.now() - t;
  const dag = new AlphaMaskDag(deserializeAlphaMaskDag(serializeAlphaMaskDag(enc)));
  let wrong = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (dag.sample(x, y) !== (alpha[y * W + x] >= 128 ? 1 : 0)) wrong++;
  // Aggregate opacity vs exact box filter on every aligned 2^k block that lies inside the mask, all levels.
  let maxCovErr = 0;
  let blocks = 0;
  const integ = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      integ[(y + 1) * (W + 1) + x + 1] = (alpha[y * W + x] >= 128 ? 1 : 0) + integ[y * (W + 1) + x + 1] + integ[(y + 1) * (W + 1) + x] - integ[y * (W + 1) + x];
    }
  }
  for (let k = 1; k <= dag.maxLevel; k++) {
    const s = 1 << k;
    for (let by = 0; by + s <= H; by += s) {
      for (let bx = 0; bx + s <= W; bx += s) {
        const sum = integ[(by + s) * (W + 1) + bx + s] - integ[by * (W + 1) + bx + s] - integ[(by + s) * (W + 1) + bx] + integ[by * (W + 1) + bx];
        maxCovErr = Math.max(maxCovErr, Math.abs(dag.coverage(bx + (s >> 1), by + s - 1, k) - sum / (s * s)));
        blocks++;
      }
    }
  }
  const rle = runLengthEncodedBytes(alpha, W, H);
  return {
    name, W, H, wrong, maxCovErr, blocks, encodeMs,
    bpt: enc.stats.bitsPerTexel,
    ratioRaw: W * H / (enc.words.length * 32),
    rleBpt: (rle * 8) / (W * H),
    dagBytes: enc.words.byteLength,
    rleBytes: rle,
    unique: enc.stats.nodesUnique,
    logical: enc.stats.nodesLogical,
    levels: enc.levels,
  };
}

async function webpLosslessBytes(alpha, W, H) {
  try {
    const sharp = (await import("sharp")).default;
    const buf = await sharp(Buffer.from(alpha), { raw: { width: W, height: H, channels: 1 } }).webp({ lossless: true, effort: 6 }).toBuffer();
    return buf.length;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------------------------------------------

const tet = runTetCage();
const T1 = performance.now();

const masks = [
  ["leaves-1024", leafCard(1024, 7), 1024, 1024],
  ["leaves-4096", leafCard(4096, 7), 4096, 4096],
  ["stamped-4096", leafCard(4096, 9, 14, true), 4096, 4096],
  ["grass-1000x700", grassCard(1000, 700, 3), 1000, 700],
  ["grass-4096", grassCard(4096, 4096, 3), 4096, 4096],
];
const dagResults = [];
for (const [name, a, W, H] of masks) {
  const r = checkDag(name, a, W, H);
  r.webpBytes = await webpLosslessBytes(a, W, H);
  dagResults.push(r);
}
const noise = checkDag("noise-512 (control)", noiseCard(512, 512, 5), 512, 512);
// Negative control for the lossless check: flip one stored leaf bit -> the per-texel comparison must catch it.
const enc = encodeAlphaMaskDag(masks[0][1], 1024, 1024);
const corrupt = new AlphaMaskDag({ ...enc, words: enc.words.slice() });
let flipped = -1;
for (let i = corrupt.words.length - 1; i >= 0 && flipped < 0; i--) {
  // The last stored words belong to the root's level; pick the last non-root word with low bits set.
  if ((corrupt.words[i] & 0xffff) !== 0 && i !== enc.root) flipped = i;
}
corrupt.words[flipped] ^= 1;
let corruptWrong = 0;
for (let y = 0; y < 1024; y++) for (let x = 0; x < 1024; x++) if (corrupt.sample(x, y) !== (masks[0][1][y * 1024 + x] >= 128 ? 1 : 0)) corruptWrong++;
const T2 = performance.now();

// GPU: A4 decode + material LOD, A1 merged-node traversal vs sceneTrace.
const gpu = await withHarnessPage(async (page, ctx) => {
  const out = await page.evaluate(async () => {
    const THREE = await import("three");
    const { FullScreenQuad } = await import("three/addons/postprocessing/Pass.js");
    const { AlphaMaskDag, ALPHA_MASK_DAG_GLSL, patchAlphaMaskDagMaterial } = await import("/packages/action-3d/AlphaMaskDag.js");
    const { encodeAlphaMaskDag } = await import("/packages/optimize/alphaMaskDag.js");
    const { GpuSceneBVH, GPU_SCENE_BVH_GLSL } = await import("/packages/action-3d/GpuSceneBVH.js");
    const { MergedNodeBVH, MERGED_NODE_BVH_GLSL, MERGED_SCENE_BVH_GLSL, traceMeshBVHTextures, meshBVHTextureBytes } = await import("/packages/action-3d/MergedNodeBVH.js");
    const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("c") });
    const res = {};
    const rngOf = (seed) => {
      let s = seed >>> 0;
      return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
      };
    };
    const blobMask = (W, H, seed) => {
      const r = rngOf(seed);
      const a = new Uint8Array(W * H);
      const blobs = Array.from({ length: 24 }, () => [r() * W, r() * H, (0.03 + 0.08 * r()) * Math.min(W, H), 2 + r() * 6]);
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          for (const [cx, cy, rad, f] of blobs) {
            const dx = x - cx, dy = y - cy;
            const ang = Math.atan2(dy, dx);
            if (Math.hypot(dx, dy) < rad * (1 + 0.25 * Math.sin(f * ang))) {
              a[y * W + x] = 255;
              break;
            }
          }
        }
      }
      return a;
    };
    const readRT = (rt, w, h) => {
      const buf = new Float32Array(w * h * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, w, h, buf);
      return buf;
    };

    // ---- A4: GPU decode == JS decode (sample + coverage on every level) on a non-power-of-two mask.
    {
      const W = 200, H = 120;
      const alpha = blobMask(W, H, 21);
      const dag = new AlphaMaskDag(encodeAlphaMaskDag(alpha, W, H));
      dag.getTexture();
      const mat = new THREE.ShaderMaterial({
        uniforms: { ...dag.uniforms, uLevel: { value: 0 } },
        vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }",
        fragmentShader: `precision highp float; precision highp int; precision highp usampler2D;
          ${ALPHA_MASK_DAG_GLSL}
          uniform int uLevel;
          void main() {
            ivec2 t = ivec2(gl_FragCoord.xy);
            gl_FragColor = vec4(alphaMaskDagSample(t), alphaMaskDagCoverage(t, uLevel), 0.0, 1.0);
          }`,
      });
      const quad = new FullScreenQuad(mat);
      const rt = new THREE.WebGLRenderTarget(W, H, { type: THREE.FloatType });
      let sampleWrong = 0, covMaxErr = 0, covChecked = 0;
      for (let level = 1; level <= dag.maxLevel; level++) {
        mat.uniforms.uLevel.value = level;
        renderer.setRenderTarget(rt);
        quad.render(renderer);
        const buf = readRT(rt, W, H);
        for (let y = 0; y < H; y++) {
          for (let x = 0; x < W; x++) {
            const i = (y * W + x) * 4;
            if (level === 1 && buf[i] !== dag.sample(x, y)) sampleWrong++;
            covMaxErr = Math.max(covMaxErr, Math.abs(buf[i + 1] - dag.coverage(x, y, level)));
            covChecked++;
          }
        }
      }
      renderer.setRenderTarget(null);
      res.decode = { W, H, sampleWrong, covMaxErr, covChecked, levels: dag.maxLevel, words: dag.words.length };
      dag.dispose();
      rt.dispose();
      mat.dispose();
    }

    // ---- A4: patched material on thin grass blades (2-4 texels wide). Paper claim checked on the GPU material
    // path: in mode "alpha" the rendered value at a 2^k-texel footprint is the aggregate opacity, i.e. the exact
    // box-filtered coverage of that block. Coverage-preserving LOD is compared fairly against three.js
    // `alphaHash` on the mipmapped alphaMap (stochastic vs stochastic), and "threshold" against `alphaTest: 0.5`.
    {
      const N = 512;
      const alpha = new Uint8Array(N * N);
      const rb = rngOf(33);
      for (let b = 0; b < 90; b++) {
        const x0 = rb() * N, bend = (rb() - 0.5) * 0.5 * N, h = (0.4 + 0.6 * rb()) * N, w = 1 + 1.2 * rb();
        for (let y = 0; y < N; y++) {
          const t = y / h;
          if (t > 1) continue;
          const cx = x0 + bend * t * t;
          for (let x = Math.max(0, Math.floor(cx - w)); x <= Math.min(N - 1, cx + w); x++) alpha[y * N + x] = 255;
        }
      }
      let opaque = 0;
      for (const v of alpha) opaque += v >= 128;
      const trueCov = opaque / (N * N);
      const dag = new AlphaMaskDag(encodeAlphaMaskDag(alpha, N, N));
      const rgba = new Uint8Array(N * N * 4);
      for (let i = 0; i < N * N; i++) rgba.fill(alpha[i] >= 128 ? 255 : 0, i * 4, i * 4 + 4);
      const alphaMap = new THREE.DataTexture(rgba, N, N);
      alphaMap.generateMipmaps = true;
      alphaMap.minFilter = THREE.LinearMipmapLinearFilter;
      alphaMap.magFilter = THREE.NearestFilter;
      alphaMap.needsUpdate = true;
      const basic = () => new THREE.MeshBasicMaterial({ color: 0xffffff });
      const dagDither = patchAlphaMaskDagMaterial(basic(), dag, { mode: "dither", flipY: false });
      const dagThreshold = patchAlphaMaskDagMaterial(basic(), dag, { mode: "threshold", flipY: false });
      // NoBlending: three.js then leaves the computed alpha in the output instead of forcing 1 (OPAQUE).
      const dagAlpha = patchAlphaMaskDagMaterial(new THREE.MeshBasicMaterial({ color: 0xffffff, blending: THREE.NoBlending }), dag, { mode: "alpha", flipY: false });
      const hashMat = new THREE.MeshBasicMaterial({ color: 0xffffff, alphaMap, alphaHash: true });
      const testMat = new THREE.MeshBasicMaterial({ color: 0xffffff, alphaMap, alphaTest: 0.5 });
      const scene = new THREE.Scene();
      const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), dagThreshold);
      scene.add(plane);
      const cam = new THREE.OrthographicCamera(-0.5, 0.5, 0.5, -0.5, 0.1, 10);
      cam.position.z = 1;
      const render = (S, material) => {
        plane.material = material;
        const rt = new THREE.WebGLRenderTarget(S, S, { type: THREE.FloatType });
        renderer.setRenderTarget(rt);
        renderer.setClearColor(0x000000, 0);
        renderer.clear();
        renderer.render(scene, cam);
        const buf = readRT(rt, S, S);
        renderer.setRenderTarget(null);
        rt.dispose();
        return buf;
      };
      const near = render(N, dagThreshold);
      let nearWrong = 0;
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if ((near[(y * N + x) * 4 + 3] > 0.5 ? 1 : 0) !== (alpha[y * N + x] >= 128 ? 1 : 0)) nearWrong++;
      // Aggregate opacity read back from the material vs the exact box filter of each pixel's aligned block.
      // Control: the same values against the neighbouring block (px ^ 1) must disagree.
      const aggregate = [];
      for (const S of [512, 128, 64, 32, 16]) {
        const k = N / S;
        const buf = render(S, dagAlpha);
        const box = new Float64Array(S * S);
        for (let py = 0; py < S; py++) {
          for (let px = 0; px < S; px++) {
            let c = 0;
            for (let y = py * k; y < (py + 1) * k; y++) for (let x = px * k; x < (px + 1) * k; x++) c += alpha[y * N + x] >= 128;
            box[py * S + px] = c / (k * k);
          }
        }
        let maxErr = 0, shiftedErr = 0, sum = 0;
        for (let i = 0; i < S * S; i++) {
          const v = buf[i * 4 + 3];
          maxErr = Math.max(maxErr, Math.abs(v - box[i]));
          shiftedErr = Math.max(shiftedErr, Math.abs(v - box[i ^ 1]));
          sum += v;
        }
        aggregate.push({ S, level: Math.log2(k), maxErr, shiftedErr, mean: sum / (S * S) });
      }
      const far = [];
      for (const S of [128, 64, 32, 16]) {
        const cov = (buf) => {
          let c = 0;
          for (let i = 0; i < S * S; i++) c += buf[i * 4 + 3] > 0.5;
          return c / (S * S);
        };
        far.push({ S, dagDither: cov(render(S, dagDither)), alphaHash: cov(render(S, hashMat)), dagThreshold: cov(render(S, dagThreshold)), alphaTest: cov(render(S, testMat)) });
      }
      res.material = { N, trueCov, nearWrong, aggregate, far };
      dag.dispose();
      alphaMap.dispose();
    }

    // ---- A1: merged-node BVH vs sceneTrace on the same scene.
    {
      const r = rngOf(3);
      const scene = new THREE.Scene();
      scene.add(new THREE.Mesh(new THREE.PlaneGeometry(14, 14, 16, 16).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x808080 })));
      const geos = [new THREE.TorusKnotGeometry(0.5, 0.17, 96, 12), new THREE.SphereGeometry(0.55, 24, 16), new THREE.BoxGeometry(0.9, 0.9, 0.9, 3, 3, 3), new THREE.IcosahedronGeometry(0.5, 2)];
      for (let i = 0; i < 28; i++) {
        const m = new THREE.Mesh(geos[i % 4], new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(r(), 0.7, 0.5), roughness: r() }));
        m.position.set((r() - 0.5) * 11, 0.6 + r() * 1.6, (r() - 0.5) * 11);
        m.rotation.set(r() * 3, r() * 3, r() * 3);
        scene.add(m);
      }
      const tracer = new GpuSceneBVH().build(scene);
      const merged = MergedNodeBVH.fromSceneBVH(tracer);
      const plain = MergedNodeBVH.fromSceneBVH(tracer, { mergeNodes: false, mergeLeaves: false });
      const S = 96;
      const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
      camera.position.set(6, 5, 7);
      camera.lookAt(0, 0.5, 0);
      camera.updateMatrixWorld();
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          ...tracer.uniforms,
          ...merged.uniforms,
          uCamWorld: { value: camera.matrixWorld },
          uInvProj: { value: camera.projectionMatrixInverse },
          uMerged: { value: 0 },
          uMode: { value: 0 },
          uLight: { value: new THREE.Vector3(2, 6, 3) },
        },
        vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
        fragmentShader: `precision highp float; precision highp int; precision highp usampler2D; precision highp sampler2D;
          ${GPU_SCENE_BVH_GLSL}
          ${MERGED_NODE_BVH_GLSL}
          ${MERGED_SCENE_BVH_GLSL}
          uniform mat4 uCamWorld; uniform mat4 uInvProj; uniform int uMerged; uniform int uMode; uniform vec3 uLight;
          varying vec2 vUv;
          float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
          void main() {
            vec3 ro, rd;
            ndcToCameraRay(vUv * 2.0 - 1.0, uCamWorld, uInvProj, ro, rd);
            rd = normalize(rd);
            if (uMode >= 2) {
              // Incoherent rays: random origins over the scene, random directions.
              vec2 p = gl_FragCoord.xy;
              ro = vec3(hash(p) * 12.0 - 6.0, 0.2 + hash(p + 7.1) * 2.5, hash(p + 3.3) * 12.0 - 6.0);
              rd = normalize(vec3(hash(p + 1.7), hash(p + 9.2), hash(p + 4.4)) * 2.0 - 1.0);
            }
            SceneHit h;
            bool hit = uMerged == 1 ? mergedSceneTrace(ro, rd, h) : sceneTrace(ro, rd, h);
            if (!hit) { gl_FragColor = vec4(-1.0); return; }
            if (uMode == 0 || uMode == 2) { gl_FragColor = vec4(h.dist, float(h.triangle), h.albedo.r + h.albedo.g * 2.0 + h.albedo.b * 4.0, h.frontFace); return; }
            // Shadow ray toward the light (sceneVisible / mergedSceneVisible) + bounded occlusion query.
            bool vis = uMerged == 1 ? mergedSceneVisible(h.position, h.faceNormal, uLight) : sceneVisible(h.position, h.faceNormal, uLight);
            vec3 o2 = h.position + h.faceNormal * 1e-3;
            bool occ = uMerged == 1 ? mergedSceneOccluded(o2, normalize(uLight - o2), 1.5) : sceneOccluded(o2, normalize(uLight - o2), 1.5);
            gl_FragColor = vec4(vis ? 1.0 : 0.0, occ ? 1.0 : 0.0, h.dist, float(h.triangle));
          }`,
      });
      const quad = new FullScreenQuad(mat);
      const rt = new THREE.WebGLRenderTarget(S, S, { type: THREE.FloatType });
      const run = (useMerged, mode) => {
        mat.uniforms.uMerged.value = useMerged;
        mat.uniforms.uMode.value = mode;
        renderer.setRenderTarget(rt);
        quad.render(renderer);
        const b = readRT(rt, S, S);
        renderer.setRenderTarget(null);
        return b;
      };
      const compare = (a, b, mode) => {
        let hitAgree = 0, triAgree = 0, hits = 0, maxDistErr = 0, attrAgree = 0;
        for (let i = 0; i < S * S; i++) {
          const hitA = a[i * 4] !== -1;
          const hitB = b[i * 4] !== -1;
          if (hitA !== hitB) continue;
          hitAgree++;
          if (!hitA) continue;
          hits++;
          if (mode === 0 || mode === 2) {
            if (a[i * 4 + 1] === b[i * 4 + 1]) triAgree++;
            maxDistErr = Math.max(maxDistErr, Math.abs(a[i * 4] - b[i * 4]));
            if (a[i * 4 + 2] === b[i * 4 + 2] && a[i * 4 + 3] === b[i * 4 + 3]) attrAgree++;
          } else {
            if (a[i * 4 + 3] === b[i * 4 + 3]) triAgree++;
            if (a[i * 4] === b[i * 4] && a[i * 4 + 1] === b[i * 4 + 1]) attrAgree++;
          }
        }
        return { pixels: S * S, hitAgree, hits, triAgree, attrAgree, maxDistErr };
      };
      const cmp = {};
      for (const mode of [0, 1, 2, 3]) cmp[mode] = compare(run(0, mode), run(1, mode), mode);

      // Negative control: halve every quantization step (boxes shrink toward their anchor) -> results must differ.
      const saved = merged.nodeTexture.image.data.slice();
      const data = merged.nodeTexture.image.data;
      for (let b = 0; b < merged.nodeBlockCount; b++) for (let k = 0; k < 3; k++) data[b * 16 + 2 + k] -= 1;
      merged.nodeTexture.needsUpdate = true;
      const broken = compare(run(0, 0), run(1, 0), 0);
      data.set(saved);
      merged.nodeTexture.needsUpdate = true;

      // SwiftShader timings (informative only).
      const time = (useMerged, mode) => {
        run(useMerged, mode);
        const t = performance.now();
        for (let k = 0; k < 3; k++) run(useMerged, mode);
        return (performance.now() - t) / 3;
      };
      const timing = { binaryPrimary: time(0, 0), mergedPrimary: time(1, 0), binaryIncoherent: time(0, 2), mergedIncoherent: time(1, 2) };

      // CPU emulation of both GLSL traversals: texel fetches / bytes per ray.
      const fetches = {};
      const o = new THREE.Vector3();
      const d = new THREE.Vector3();
      const ndc = new THREE.Vector3();
      for (const kind of ["primary", "incoherent"]) {
        const sM = { texels: 0, bytes: 0, nodeBlocks: 0, primBlocks: 0, triangleTests: 0 };
        const sP = { texels: 0, bytes: 0, nodeBlocks: 0, primBlocks: 0, triangleTests: 0 };
        const sB = { texels: 0, bytes: 0, triangleTests: 0 };
        let agree = 0;
        const rr = rngOf(17);
        const n = 6000;
        for (let i = 0; i < n; i++) {
          if (kind === "primary") {
            ndc.set(rr() * 2 - 1, rr() * 2 - 1, 0.5).unproject(camera);
            o.copy(camera.position);
            d.copy(ndc).sub(o).normalize();
          } else {
            o.set(rr() * 12 - 6, 0.2 + rr() * 2.5, rr() * 12 - 6);
            d.set(rr() * 2 - 1, rr() * 2 - 1, rr() * 2 - 1).normalize();
          }
          const a = merged.raycastFirst(o, d, { stats: sM });
          const ad = a ? a.distance : -1;
          const at = a ? a.triangle : -1;
          plain.raycastFirst(o, d, { stats: sP });
          const b = traceMeshBVHTextures(tracer.uniformStruct, o, d, sB);
          if ((b ? b.distance : -1) === ad && (b ? b.triangle : -1) === at) agree++;
        }
        fetches[kind] = {
          rays: n,
          agree,
          merged: { texels: sM.texels / n, bytes: sM.bytes / n, tests: sM.triangleTests / n },
          noMerge: { texels: sP.texels / n, bytes: sP.bytes / n },
          binary: { texels: sB.texels / n, bytes: sB.bytes / n, tests: sB.triangleTests / n },
        };
      }
      res.mnb = {
        triangles: tracer.triangleCount,
        stats: merged.stats,
        plainStats: plain.stats,
        binaryBytes: meshBVHTextureBytes(tracer.uniformStruct),
        cmp,
        broken,
        timing,
        fetches,
      };
      merged.dispose();
      plain.dispose();
      tracer.dispose();
      rt.dispose();
    }
    return res;
  });
  ctx.assertNoErrors("accel-structures");
  return out;
});
const T3 = performance.now();

// ---------------------------------------------------------------------------------------------------------------
// Assertions + report
// ---------------------------------------------------------------------------------------------------------------

// A2 accuracy.
const { acc } = tet;
const rate = (k) => acc[k].agree / acc.rays;
const p95 = (k) => q(acc[k].err, 0.95);
const med = (k) => q(acc[k].err, 0.5);
assert.ok(acc.refHits > acc.rays * 0.5, `A2: most rays must hit characters (${acc.refHits}/${acc.rays})`);
assert.ok(rate("fine") >= 0.985, `A2: tet-cage hit/miss agreement ${rate("fine")}`);
assert.ok(p95("fine") <= 0.02, `A2: tet-cage p95 distance error ${p95("fine")} m (character 1.8 m tall)`);
assert.ok(rate("control") < rate("fine") - 0.1 && p95("control") > 5 * p95("fine"), `A2 control (unskinned cage) must be clearly worse: agree ${rate("control")}, p95 ${p95("control")}`);
assert.ok(p95("low") > p95("fine"), `A2: coarser cage must be less accurate (${p95("low")} vs ${p95("fine")})`);
console.log(
  `PASS A2 tet-cage accuracy: cage ${tet.cage.tets} tets / ${tet.cage.cageVertices} cage verts for ${tet.cage.sourceTriangles} tris ` +
    `(clipped ${tet.cage.clippedTriangles} tris), ${acc.rays} rays vs exact skinned mesh: agreement ${(rate("fine") * 100).toFixed(2)}%, ` +
    `|dt| median ${(med("fine") * 1000).toFixed(2)} mm p95 ${(p95("fine") * 1000).toFixed(1)} mm; coarse ${tet.coarse.tets}-tet cage ${(rate("low") * 100).toFixed(2)}% / p95 ${(p95("low") * 1000).toFixed(1)} mm; ` +
    `control (cage not skinned) ${(rate("control") * 100).toFixed(2)}% / p95 ${(p95("control") * 1000).toFixed(0)} mm`,
);
// A2 update cost scaling.
for (const s of tet.scaling) {
  assert.ok(s.tet < s.refit, `A2 N=${s.N}: tet update ${s.tet.toFixed(2)} ms must beat SkinnedMeshBVH refit ${s.refit.toFixed(2)} ms`);
}
const s32 = tet.scaling.at(-1);
assert.ok(s32.refit / s32.tet >= 5, `A2 N=32: speed-up vs refit ${(s32.refit / s32.tet).toFixed(1)}x (expected >= 5x)`);
assert.ok(s32.tetMem < s32.skinnedBvhBytes, `A2 N=32: tet-cage memory ${s32.tetMem} must be below SkinnedMeshBVH buffers ${s32.skinnedBvhBytes}`);
console.log(
  "PASS A2 per-frame update (ms): " +
    tet.scaling
      .map((s) => `N=${s.N}: tet ${s.tet.toFixed(2)} | refit ${s.refit.toFixed(1)} | rebuild ${s.rebuild.toFixed(1)} (x${(s.refit / s.tet).toFixed(1)} vs refit)`)
      .join("; ") +
    `; memory N=32: tet ${(s32.tetMem / 1e6).toFixed(2)} MB (shared uBLAS ${(tet.cage.blasBytes / 1e6).toFixed(2)} MB + ${(s32.tetPerInstance / 32 / 1e3).toFixed(1)} KB/char) vs SkinnedMeshBVH ${(s32.skinnedBvhBytes / 1e6).toFixed(2)} MB (+ skinned positions each); ` +
    `query us/ray N=32: tet ${s32.queryUs.toFixed(1)} vs SkinnedMeshBVH ${s32.queryRefUs.toFixed(1)} (informative)`,
);

// A4 compression.
for (const r of dagResults) {
  assert.equal(r.wrong, 0, `A4 ${r.name}: lossless decode`);
  assert.ok(r.maxCovErr <= 1e-4, `A4 ${r.name}: aggregate coverage vs box filter max err ${r.maxCovErr}`);
  assert.ok(r.ratioRaw > 1.5, `A4 ${r.name}: must compress vs raw 1-bit (${r.ratioRaw.toFixed(2)}x)`);
}
const big = dagResults.filter((r) => r.W === 4096);
for (const r of big) assert.ok(r.ratioRaw >= 10, `A4 ${r.name}: expected >= 10x vs raw 1-bit at 4096^2, got ${r.ratioRaw.toFixed(1)}x`);
assert.equal(noise.wrong, 0, "A4 noise mask must still be lossless");
assert.ok(noise.ratioRaw < 1, `A4 control: incompressible noise must not compress (${noise.ratioRaw.toFixed(2)}x)`);
assert.ok(corruptWrong > 0, "A4 control: a flipped DAG bit must be detected by the per-texel check");
for (const r of dagResults) {
  console.log(
    `PASS A4 ${r.name}: lossless ${r.W * r.H} texels, ${r.bpt.toFixed(4)} bit/texel (${r.ratioRaw.toFixed(1)}x vs raw 1-bit, ${r.dagBytes} B), ` +
      `RLE ${r.rleBpt.toFixed(4)} bit/texel (${r.rleBytes} B, sequential only)${r.webpBytes ? `, lossless WebP ${r.webpBytes} B (no random access)` : ""}; ` +
      `${r.unique}/${r.logical} nodes unique after subtree merging; coverage == box filter on ${r.blocks} blocks (max err ${r.maxCovErr.toExponential(1)}); encode ${r.encodeMs.toFixed(0)} ms`,
  );
}
console.log(`PASS A4 controls: noise ${noise.bpt.toFixed(3)} bit/texel (${noise.ratioRaw.toFixed(2)}x, no gain), one flipped DAG bit -> ${corruptWrong} wrong texels detected`);

// A4 GPU.
const dec = gpu.decode;
assert.equal(dec.sampleWrong, 0, `A4 GPU sample != JS on ${dec.sampleWrong} texels`);
assert.ok(dec.covMaxErr <= 1e-5, `A4 GPU coverage vs JS max err ${dec.covMaxErr}`);
const mm = gpu.material;
assert.equal(mm.nearWrong, 0, `A4 patched material (1 texel/pixel) must alpha-test exactly: ${mm.nearWrong} wrong pixels`);
// Paper claim on the GPU material path: rendered aggregate opacity == exact box filter of each pixel's block.
for (const a of mm.aggregate) {
  assert.ok(a.maxErr <= 2e-3, `A4 material aggregate opacity at level ${a.level} (${a.S}px) vs box filter: max err ${a.maxErr}`);
  assert.ok(a.level === 0 || a.shiftedErr > 0.1, `A4 control: neighbouring block must not match at level ${a.level} (${a.shiftedErr})`);
  assert.ok(Math.abs(a.mean - mm.trueCov) <= 2e-3, `A4 material mean coverage ${a.mean} vs true ${mm.trueCov} at ${a.S}px`);
}
const errOf = (key) => Math.max(...mm.far.map((f) => Math.abs(f[key] - mm.trueCov)));
const ditherErr = errOf("dagDither");
const hashErr = errOf("alphaHash");
const thresholdErr = errOf("dagThreshold");
const testErr = errOf("alphaTest");
assert.ok(ditherErr <= 0.03, `A4 DAG dithered LOD coverage error ${ditherErr.toFixed(3)}`);
console.log(
  `PASS A4 GPU: decode == JS on ${dec.W}x${dec.H} (${dec.covChecked} coverage lookups over ${dec.levels} levels, max err ${dec.covMaxErr.toExponential(1)}); ` +
    `patched material exact at 1 texel/px; rendered aggregate opacity == box filter per block at ` +
    mm.aggregate.map((a) => `L${a.level}: ${a.maxErr.toExponential(1)} (neighbour-block control ${a.shiftedErr.toFixed(2)})`).join(", "),
);
console.log(
  `PASS A4 LOD coverage (thin grass, true ${mm.trueCov.toFixed(3)}), stochastic: ` +
    mm.far.map((f) => `${f.S}px DAG-dither ${f.dagDither.toFixed(3)} / alphaHash ${f.alphaHash.toFixed(3)}`).join(", ") +
    ` (max |err| DAG ${ditherErr.toFixed(3)} vs alphaHash ${hashErr.toFixed(3)}: ` +
    (ditherErr < hashErr ? "DAG slightly better" : "alphaHash on the mipmapped alphaMap is as good or better") +
    `); thresholded: DAG-threshold ${thresholdErr.toFixed(3)} vs alphaTest ${testErr.toFixed(3)}. ` +
    `The DAG's gain is lossless random-access storage at low bit/texel with exact per-level coverage, not better dithering`,
);

// A1.
const mnb = gpu.mnb;
for (const [mode, c] of Object.entries(mnb.cmp)) {
  assert.ok(c.hitAgree >= c.pixels * 0.999, `A1 mode ${mode}: hit/miss agreement ${c.hitAgree}/${c.pixels}`);
  assert.ok(c.triAgree >= c.hits * 0.998, `A1 mode ${mode}: identical triangle ${c.triAgree}/${c.hits}`);
  assert.ok(c.attrAgree >= c.hits * 0.998, `A1 mode ${mode}: identical attributes / visibility ${c.attrAgree}/${c.hits}`);
}
assert.ok(mnb.cmp[0].maxDistErr <= 1e-4 && mnb.cmp[2].maxDistErr <= 1e-4, `A1 distance mismatch ${mnb.cmp[0].maxDistErr} / ${mnb.cmp[2].maxDistErr}`);
assert.ok(mnb.broken.triAgree < mnb.broken.hits * 0.9 || mnb.broken.hitAgree < mnb.broken.pixels * 0.9, `A1 control: broken quantization must disagree (${JSON.stringify(mnb.broken)})`);
// Closest hit + shading: nodes + prims + per-hit ids (triangle + 3 vertex ids) vs bounds + contents + index + position;
// occlusion only: nodes + prims (no id texture) vs the same binary textures (its traversal needs all four).
const mergedHitBytes = mnb.stats.textureBytes + mnb.stats.primIdTextureBytes;
const mergedOccBytes = mnb.stats.textureBytes;
assert.ok(mergedHitBytes < mnb.binaryBytes.total, `A1 memory (closest hit + shading): merged ${mergedHitBytes} B must be below binary ${mnb.binaryBytes.total} B`);
assert.ok(mergedOccBytes < mnb.binaryBytes.total, `A1 memory (occlusion only): merged ${mergedOccBytes} B must be below binary ${mnb.binaryBytes.total} B`);
assert.ok(mnb.stats.nodeBlocks < mnb.plainStats.nodeBlocks, "A1: node merging must reduce node blocks");
for (const [kind, f] of Object.entries(mnb.fetches)) {
  assert.ok(f.agree >= f.rays * 0.998, `A1 ${kind}: CPU emulations must agree (${f.agree}/${f.rays})`);
  assert.ok(f.merged.texels < f.binary.texels && f.merged.bytes < f.binary.bytes, `A1 ${kind}: fetches merged ${JSON.stringify(f.merged)} vs binary ${JSON.stringify(f.binary)}`);
}
console.log(
  `PASS A1 GPU merged-node traversal == sceneTrace on ${mnb.triangles} tris: ` +
    Object.entries(mnb.cmp)
      .map(([m, c]) => `${["primary", "primary+shadow/occluded", "incoherent", "incoherent+shadow/occluded"][m]} ${c.hitAgree}/${c.pixels} hit, ${c.triAgree}/${c.hits} same tri, ${c.attrAgree}/${c.hits} same attrs`)
      .join("; ") +
    `; control (broken quantization) ${mnb.broken.triAgree}/${mnb.broken.hits} same tri`,
);
console.log(
  `PASS A1 memory: closest hit + shading merged ${(mergedHitBytes / 1024).toFixed(0)} KiB (no sceneBvh index/position fetch), occlusion only ${(mergedOccBytes / 1024).toFixed(0)} KiB, ` +
    `vs three-mesh-bvh binary ${(mnb.binaryBytes.total / 1024).toFixed(0)} KiB (${(mnb.binaryBytes.total / mnb.triangles).toFixed(1)} B/tri) for both; ` +
    `${mnb.stats.nodeBlocks} node blocks x 64 B, ${mnb.stats.primBlocks} prim blocks x 128 B, ${mnb.stats.nodesPerBlock.toFixed(2)} nodes/block, ${mnb.stats.trisPerPrimBlock.toFixed(2)} tris/block, ` +
    `${mnb.stats.bytesPerTriangle.toFixed(1)} B/tri + 12 B/tri hit ids, MSAH ${mnb.stats.msahBytesPerRay.toFixed(0)} B/ray, build ${mnb.stats.buildMs.toFixed(0)} ms; ` +
    `without merging ${mnb.plainStats.nodeBlocks} node blocks / ${mnb.plainStats.primBlocks} prim blocks`,
);
console.log(
  "PASS A1 fetches/ray (CPU emulation of both GLSL traversals): " +
    Object.entries(mnb.fetches)
      .map(([k, f]) => `${k}: merged ${f.merged.texels.toFixed(1)} texels / ${f.merged.bytes.toFixed(0)} B (no-merge ${f.noMerge.bytes.toFixed(0)} B) vs binary ${f.binary.texels.toFixed(1)} texels / ${f.binary.bytes.toFixed(0)} B`)
      .join("; ") +
    `; SwiftShader 96x96 ms (CPU-emulated GL, informative): primary binary ${mnb.timing.binaryPrimary.toFixed(0)} / merged ${mnb.timing.mergedPrimary.toFixed(0)}, incoherent binary ${mnb.timing.binaryIncoherent.toFixed(0)} / merged ${mnb.timing.mergedIncoherent.toFixed(0)}` +
    (mnb.timing.mergedPrimary > mnb.timing.binaryPrimary || mnb.timing.mergedIncoherent > mnb.timing.binaryIncoherent ? " (merged is slower here: only fetched bytes improve, not SwiftShader time)" : ""),
);
console.log(`PASS accel-structures in ${((performance.now() - T0) / 1000).toFixed(1)} s (A2 ${((T1 - T0) / 1000).toFixed(1)} s, A4 CPU ${((T2 - T1) / 1000).toFixed(1)} s, GPU ${((T3 - T2) / 1000).toFixed(1)} s)`);
