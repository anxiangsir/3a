// Deterministic terrain-aware InstancedMesh prop & foliage scatter builder.
// Extracted from Forza Horizon 5 Baja environment builder and generalized for any 3D open world.
import * as THREE from "three";

const _dummy = new THREE.Object3D();
const _up = new THREE.Vector3(0, 1, 0);
const _normal = new THREE.Vector3();
const _qTilt = new THREE.Quaternion();
const _qYaw = new THREE.Quaternion();

/** Fast deterministic Mulberry32 PRNG returning floats in [0, 1). */
export function createSeededRng(seed = 123456) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Builds a low-poly crossed-blade grass cluster BufferGeometry ready for InstancedMesh foliage.
 */
export function createGrassClusterGeometry({ blades = 4, width = 0.24, height = 0.72, spread = 0.28, seed = 42 } = {}) {
  const rand = createSeededRng(seed);
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i < blades; i++) {
    const angle = (i / blades) * Math.PI + (rand() - 0.5) * 0.4;
    const ox = (rand() - 0.5) * spread;
    const oz = (rand() - 0.5) * spread;
    const hw = width * (0.7 + rand() * 0.6) * 0.5;
    const h = height * (0.72 + rand() * 0.55);
    const lean = (rand() - 0.5) * 0.22;

    const cx = Math.cos(angle);
    const sz = Math.sin(angle);
    const base = positions.length / 3;

    // 3 vertices (tapered blade triangle)
    positions.push(
      ox - cx * hw, 0, oz - sz * hw,
      ox + cx * hw, 0, oz + sz * hw,
      ox + sz * lean, h, oz - cx * lean,
    );
    normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    uvs.push(0, 0, 1, 0, 0.5, 1);
    indices.push(base, base + 1, base + 2);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

/**
 * Collects transforms by template key and compiles them into shadow-ready `THREE.InstancedMesh` batches,
 * with helpers for deterministic terrain-snapped, slope-filtered, and road/spline-avoiding scatter.
 */
export class InstancedScatter {
  constructor({ sampleTerrain = null, onObstacle = null, seed = 2026 } = {}) {
    this.sampleTerrain = sampleTerrain;
    this.onObstacle = onObstacle;
    this.rand = createSeededRng(seed);
    /** @type {Map<string, Array<{ x: number, y: number, z: number, yaw: number, scale: number, normal?: number[] }>>} */
    this.queues = new Map();
  }

  clear() {
    this.queues.clear();
  }

  /**
   * Queues a single prop instance snapped to terrain height.
   */
  add(key, { x, z, y = null, yaw = 0, scale = 1, yOffset = 0, alignNormal = false, colliderRadius = 0 }) {
    const info = this.sampleTerrain ? this.sampleTerrain(x, z) : { y: y ?? 0, nx: 0, ny: 1, nz: 0 };
    const finalY = (y != null ? y : (info?.y ?? 0)) + yOffset;
    let q = this.queues.get(key);
    if (!q) {
      q = [];
      this.queues.set(key, q);
    }
    q.push({
      x,
      y: finalY,
      z,
      yaw,
      scale,
      normal: alignNormal && info?.ny != null ? [info.nx ?? 0, info.ny ?? 1, info.nz ?? 0] : null,
    });
    if (colliderRadius > 0 && this.onObstacle) {
      this.onObstacle(x, z, colliderRadius * scale, key);
    }
    return q.length;
  }

  /**
   * Scatters `count` instances inside rectangular `bounds` while filtering by slope, altitude, and
   * optional road/spline clearance predicate (`isClear(x, z)`).
   */
  scatterArea(key, {
    count = 100,
    bounds = { minX: -100, maxX: 100, minZ: -100, maxZ: 100 },
    minScale = 0.85,
    maxScale = 1.25,
    yOffset = 0,
    maxSlope = 0.55,
    minHeight = -Infinity,
    maxHeight = Infinity,
    alignNormal = false,
    colliderRadius = 0,
    isClear = null,
    maxAttempts = count * 4,
  }) {
    let placed = 0;
    const spanX = bounds.maxX - bounds.minX;
    const spanZ = bounds.maxZ - bounds.minZ;

    for (let attempt = 0; attempt < maxAttempts && placed < count; attempt++) {
      const x = bounds.minX + this.rand() * spanX;
      const z = bounds.minZ + this.rand() * spanZ;
      if (isClear && !isClear(x, z)) continue;
      const info = this.sampleTerrain ? this.sampleTerrain(x, z) : { y: 0, nx: 0, ny: 1, nz: 0 };
      const y = info?.y ?? 0;
      if (y < minHeight || y > maxHeight) continue;
      const ny = info?.ny ?? 1;
      const slope = Math.sqrt(Math.max(0, 1 - ny * ny));
      if (slope > maxSlope) continue;

      const scale = minScale + this.rand() * (maxScale - minScale);
      const yaw = this.rand() * Math.PI * 2;
      this.add(key, { x, y, z, yaw, scale, yOffset, alignNormal, colliderRadius });
      placed++;
    }
    return placed;
  }

  /**
   * Compiles all queued transforms into `THREE.InstancedMesh` children inside a `THREE.Group`.
   * Each template entry may be `{ geometry, material, castShadow?, receiveShadow? }` or a `THREE.Object3D` containing meshes.
   */
  buildGroup(templates, { name = "instanced_scatter" } = {}) {
    const group = new THREE.Group();
    group.name = name;
    const lookup = templates instanceof Map ? (k) => templates.get(k) : (k) => templates[k];

    for (const [key, items] of this.queues) {
      if (!items.length) continue;
      const tpl = lookup(key);
      if (!tpl) continue;

      const meshParts = [];
      if (tpl.geometry && tpl.material) {
        meshParts.push({
          geometry: tpl.geometry,
          material: tpl.material,
          castShadow: tpl.castShadow ?? true,
          receiveShadow: tpl.receiveShadow ?? true,
          localMatrix: null,
        });
      } else if (typeof tpl.traverse === "function") {
        tpl.updateMatrixWorld(true);
        const invRoot = tpl.matrixWorld.clone().invert();
        tpl.traverse((obj) => {
          if (obj.isMesh && obj.geometry && obj.material) {
            const localMatrix = invRoot.clone().multiply(obj.matrixWorld);
            meshParts.push({
              geometry: obj.geometry,
              material: obj.material,
              castShadow: obj.castShadow ?? true,
              receiveShadow: obj.receiveShadow ?? true,
              localMatrix,
            });
          }
        });
      }

      const combined = new THREE.Matrix4();
      for (const part of meshParts) {
        const im = new THREE.InstancedMesh(part.geometry, part.material, items.length);
        im.name = `${key}_instanced`;
        im.castShadow = part.castShadow;
        im.receiveShadow = part.receiveShadow;
        for (let i = 0; i < items.length; i++) {
          const it = items[i];
          _dummy.position.set(it.x, it.y, it.z);
          if (it.normal) {
            _normal.set(it.normal[0], it.normal[1], it.normal[2]).normalize();
            _qTilt.setFromUnitVectors(_up, _normal);
            _qYaw.setFromAxisAngle(_up, it.yaw);
            _dummy.quaternion.copy(_qTilt).multiply(_qYaw);
          } else {
            _dummy.rotation.set(0, it.yaw, 0);
          }
          _dummy.scale.setScalar(it.scale);
          _dummy.updateMatrix();
          if (part.localMatrix) {
            combined.multiplyMatrices(_dummy.matrix, part.localMatrix);
            im.setMatrixAt(i, combined);
          } else {
            im.setMatrixAt(i, _dummy.matrix);
          }
        }
        im.instanceMatrix.needsUpdate = true;
        group.add(im);
      }
    }
    return group;
  }

  get totalQueued() {
    let n = 0;
    for (const q of this.queues.values()) n += q.length;
    return n;
  }
}
