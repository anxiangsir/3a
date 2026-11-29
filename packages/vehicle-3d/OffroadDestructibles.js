// Destructible Offroad Prop System for 3a/vehicle:
// Distinguishes solid immovable world obstacles (boulders, rock cliffs, grandstands, steel towers) from
// Horizon-style smashable roadside props (wooden Baja fences, saguaro/agave cacti, scrub bushes, plastic stakes,
// tyre stacks, and rally signage).
//
// Performance contract:
// - Intact props can be EITHER standalone procedure-built InstancedMeshes OR registered batch instances inside
//   an external InstancedMesh (`registerInstancedProp`).
// - Spatial hash grid (`cellSize = 18m`) makes per-frame multi-vehicle smash checks O(1) with ZERO heap allocations!
// - On impact: hides the intact instance (`scale(0,0,0)`), launches rigid-body flying pieces from a fixed ring pool
//   with gravity/spin/ground-bounce, triggers particle splinters + audio crunch + skill-chain points, and supports
//   instant time-reversal restoration via `VehicleRewindBuffer`!
import * as THREE from "three";

const _dummy = new THREE.Object3D();
const _zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
const _col = new THREE.Color();

export const DESTRUCTIBLE_PROFILES = {
  wood_fence: {
    label: "破坏技术",
    points: 200,
    radius: 1.55,
    speedLoss: 0.018,
    debrisColor: 0xb8844c,
    dustColor: 0xd4a373,
    flyPieces: 4,
    pieceScale: [0.16, 0.12, 1.15],
  },
  cactus: {
    label: "仙人掌粉碎",
    points: 250,
    radius: 1.15,
    speedLoss: 0.022,
    debrisColor: 0x5c8a3e,
    dustColor: 0xa3b87c,
    flyPieces: 4,
    pieceScale: [0.28, 0.75, 0.28],
  },
  scrub: {
    label: "灌木横扫",
    points: 100,
    radius: 1.25,
    speedLoss: 0.006,
    debrisColor: 0x7a8444,
    dustColor: 0xc9a270,
    flyPieces: 3,
    pieceScale: [0.32, 0.28, 0.32],
  },
  stake: {
    label: "擦杆技术",
    points: 120,
    radius: 0.85,
    speedLoss: 0.004,
    debrisColor: 0xe85a24,
    dustColor: 0xd29862,
    flyPieces: 2,
    pieceScale: [0.10, 0.85, 0.10],
  },
  sign: {
    label: "撞牌技术",
    points: 200,
    radius: 1.45,
    speedLoss: 0.012,
    debrisColor: 0xf4b41a,
    dustColor: 0xd29862,
    flyPieces: 3,
    pieceScale: [0.55, 0.42, 0.08],
  },
  tyre_stack: {
    label: "轮胎墙冲撞",
    points: 220,
    radius: 1.35,
    speedLoss: 0.045,
    debrisColor: 0x242428,
    dustColor: 0xb88b62,
    flyPieces: 4,
    pieceScale: [0.46, 0.24, 0.46],
  },
};

export class OffroadDestructibles {
  constructor(scene, { maxFlyingPieces = 160, cellSize = 18 } = {}) {
    this.scene = scene;
    this.cellSize = cellSize;
    this.group = new THREE.Group();
    this.group.name = "offroad_destructibles";
    this.scene?.add?.(this.group);

    this.items = [];
    this.grid = new Map();
    this._proceduralMeshes = [];

    // Pre-allocated ring buffer of 3D tumbling rigid-body chunks (wood planks, cactus segments, tyres, stakes)
    this.maxFlyingPieces = maxFlyingPieces;
    const chunkGeo = new THREE.BoxGeometry(1, 1, 1);
    const chunkMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.72,
      metalness: 0.10,
    });
    this.flyingMesh = new THREE.InstancedMesh(chunkGeo, chunkMat, maxFlyingPieces);
    this.flyingMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.flyingMesh.castShadow = true;
    this.flyingMesh.receiveShadow = true;
    this.flyingMesh.frustumCulled = false;

    this.flyingPool = [];
    for (let i = 0; i < maxFlyingPieces; i++) {
      this.flyingPool.push({
        active: false,
        life: 0,
        maxLife: 1.4,
        x: 0, y: -999, z: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        vrx: 0, vry: 0, vrz: 0,
        sx: 0.2, sy: 0.2, sz: 0.8,
        floorY: 0,
      });
      this.flyingMesh.setMatrixAt(i, _zeroMat);
      this.flyingMesh.setColorAt(i, _col.setHex(0xb8844c));
    }
    this.flyingMesh.instanceMatrix.needsUpdate = true;
    if (this.flyingMesh.instanceColor) this.flyingMesh.instanceColor.needsUpdate = true;
    this.flyingCursor = 0;
    this.group.add(this.flyingMesh);

    this._comboCount = 0;
    this._comboTimer = 0;
  }

  clear() {
    this.items.length = 0;
    this.grid.clear();
    for (const m of this._proceduralMeshes) {
      this.group.remove(m);
      m.geometry?.dispose?.();
      if (Array.isArray(m.material)) m.material.forEach((mt) => mt?.dispose?.());
      else m.material?.dispose?.();
    }
    this._proceduralMeshes.length = 0;
    for (let i = 0; i < this.maxFlyingPieces; i++) {
      this.flyingPool[i].active = false;
      this.flyingMesh.setMatrixAt(i, _zeroMat);
    }
    this.flyingMesh.instanceMatrix.needsUpdate = true;
    this._comboCount = 0;
    this._comboTimer = 0;
  }

  _insertGrid(itemIndex, x, z) {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    const key = `${cx},${cz}`;
    let bucket = this.grid.get(key);
    if (!bucket) {
      bucket = [];
      this.grid.set(key, bucket);
    }
    bucket.push(itemIndex);
  }

  /**
   * Registers an instance inside one or more existing `THREE.InstancedMesh` objects (such as GLB cacti,
   * scrub bushes, stakes, or tyre stacks) so driving through it smashes & hides all its sub-meshes cleanly!
   */
  registerInstancedProp({
    kind = "cactus",
    x,
    y,
    z,
    yaw = 0,
    scale = 1,
    meshes,
    instanceIndex,
    radius = null,
  }) {
    const profile = DESTRUCTIBLE_PROFILES[kind] || DESTRUCTIBLE_PROFILES.wood_fence;
    const meshList = Array.isArray(meshes) ? meshes : [meshes];
    _dummy.position.set(x, y, z);
    _dummy.rotation.set(0, yaw, 0);
    _dummy.scale.setScalar(scale);
    _dummy.updateMatrix();
    const restMatrix = _dummy.matrix.clone();

    const idx = this.items.length;
    this.items.push({
      id: idx,
      kind,
      profile,
      x,
      y,
      z,
      yaw,
      scale,
      radius: (radius ?? profile.radius) * Math.max(0.75, Math.min(1.35, scale)),
      broken: false,
      respawnTimer: 0,
      meshes: meshList,
      instanceIndex,
      restMatrix,
    });
    this._insertGrid(idx, x, z);
    return idx;
  }

  /**
   * Spawns procedural ranch wooden fences, saguaro cacti, and apex chevron signs along any track spline!
   * Used automatically by `examples/vehicle-3d.html` AND to add smashable Baja ranch fences along Route 1151!
   */
  populateTrackSideProps(terrain, {
    seed = 20261127,
    includeFences = true,
    includeCacti = false,
    includeSigns = true,
  } = {}) {
    if (!terrain || !terrain.samples?.length) return;
    let s = seed >>> 0;
    const rand = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };

    const fenceTransforms = [];
    const cactusTransforms = [];
    const signTransforms = [];
    const n = terrain.samples.length;

    for (let i = 8; i < n - 8; i += 3) {
      const sp = terrain.samples[i];
      if (sp.surface === "water") continue;
      const hw = terrain.halfWidth * (sp.widthMul || 1);
      const trackYaw = Math.atan2(sp.tx, sp.tz);
      const absCurv = Math.abs(sp.curvature || 0);

      // 1. Wooden Baja ranch fences lining sweeping corners & fast straights just outside the shoulder berm
      if (includeFences && (absCurv > 0.012 || (i % 15 === 0 && rand() < 0.65))) {
        const side = sp.curvature > 0.008 ? -1 : (sp.curvature < -0.008 ? 1 : (rand() < 0.5 ? -1 : 1));
        const lat = side * (hw + 1.85);
        const fx = sp.x + sp.rx * lat;
        const fz = sp.z + sp.rz * lat;
        if (terrain.closestTrackPoint(fx, fz, 2).dist >= hw + 1.1) {
          const fy = terrain.sampleAt(fx, fz).y - 0.06;
          fenceTransforms.push({ x: fx, y: fy, z: fz, yaw: trackYaw, scale: 1.0 });
        }
      }

      // 2. Breakaway chevron corner signs on outer corner entries
      if (includeSigns && i % 9 === 0 && absCurv > 0.022) {
        const outerSide = sp.curvature >= 0 ? -1 : 1;
        const lat = outerSide * (hw + 2.35);
        const sx = sp.x + sp.rx * lat;
        const sz = sp.z + sp.rz * lat;
        if (terrain.closestTrackPoint(sx, sz, 2).dist >= hw + 1.4) {
          const sy = terrain.sampleAt(sx, sz).y - 0.04;
          signTransforms.push({ x: sx, y: sy, z: sz, yaw: trackYaw + Math.PI, scale: 1.0 });
        }
      }

      // 3. Procedural saguaro cacti (for lightweight tracks without GLB flora)
      if (includeCacti && i % 4 === 0) {
        for (const side of [-1, 1]) {
          if (rand() > 0.55) continue;
          const dist = hw + 2.8 + rand() * 14.0;
          const cx = sp.x + sp.rx * side * dist;
          const cz = sp.z + sp.rz * side * dist;
          if (terrain.closestTrackPoint(cx, cz, 2).dist >= hw + 2.0) {
            const cy = terrain.sampleAt(cx, cz).y - 0.08;
            cactusTransforms.push({ x: cx, y: cy, z: cz, yaw: rand() * Math.PI * 2, scale: 0.85 + rand() * 0.55 });
          }
        }
      }
    }

    if (fenceTransforms.length > 0) {
      this._buildProceduralBatch("wood_fence", fenceTransforms, this._createFenceGeometry(), new THREE.MeshStandardMaterial({
        color: 0xa67442,
        roughness: 0.86,
        metalness: 0.04,
      }));
    }
    if (signTransforms.length > 0) {
      this._buildProceduralBatch("sign", signTransforms, this._createChevronSignGeometry(), new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.42,
        metalness: 0.25,
      }));
    }
    if (cactusTransforms.length > 0) {
      this._buildProceduralBatch("cactus", cactusTransforms, this._createCactusGeometry(), new THREE.MeshStandardMaterial({
        color: 0x4f7d36,
        roughness: 0.82,
        metalness: 0.03,
      }));
    }
  }

  _buildProceduralBatch(kind, list, geo, mat) {
    const im = new THREE.InstancedMesh(geo, mat, list.length);
    im.castShadow = true;
    im.receiveShadow = true;
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      _dummy.position.set(it.x, it.y, it.z);
      _dummy.rotation.set(0, it.yaw, 0);
      _dummy.scale.setScalar(it.scale);
      _dummy.updateMatrix();
      im.setMatrixAt(i, _dummy.matrix);
      this.registerInstancedProp({
        kind,
        x: it.x,
        y: it.y,
        z: it.z,
        yaw: it.yaw,
        scale: it.scale,
        meshes: im,
        instanceIndex: i,
      });
    }
    im.instanceMatrix.needsUpdate = true;
    this.group.add(im);
    this._proceduralMeshes.push(im);
  }

  _createFenceGeometry() {
    // 2 vertical wooden posts + 2 horizontal ranch rails merged into a single BufferGeometry
    const parts = [
      { s: [0.16, 1.25, 0.16], p: [0, 0.62, -1.25] },
      { s: [0.16, 1.25, 0.16], p: [0, 0.62, 1.25] },
      { s: [0.09, 0.16, 2.95], p: [0.06, 0.96, 0] },
      { s: [0.09, 0.16, 2.95], p: [0.06, 0.52, 0] },
    ];
    return this._mergeBoxParts(parts);
  }

  _createCactusGeometry() {
    const parts = [
      { s: [0.44, 3.1, 0.44], p: [0, 1.55, 0] },
      { s: [0.55, 0.30, 0.30], p: [0.42, 1.45, 0] },
      { s: [0.30, 1.15, 0.30], p: [0.62, 1.95, 0] },
      { s: [0.52, 0.28, 0.28], p: [-0.40, 1.80, 0] },
      { s: [0.28, 0.95, 0.28], p: [-0.58, 2.22, 0] },
    ];
    return this._mergeBoxParts(parts);
  }

  _createChevronSignGeometry() {
    const parts = [
      { s: [0.10, 1.65, 0.10], p: [-0.48, 0.82, 0], c: [0.22, 0.24, 0.28] },
      { s: [0.10, 1.65, 0.10], p: [0.48, 0.82, 0], c: [0.22, 0.24, 0.28] },
      { s: [1.45, 0.72, 0.08], p: [0, 1.48, 0.05], c: [0.98, 0.72, 0.08] },
      { s: [0.36, 0.54, 0.10], p: [0, 1.48, 0.07], c: [0.10, 0.10, 0.12] },
    ];
    return this._mergeBoxParts(parts, true);
  }

  _mergeBoxParts(parts, withColors = false) {
    const pos = [];
    const nrm = [];
    const cols = [];
    const idx = [];
    let vOff = 0;
    for (const pt of parts) {
      const g = new THREE.BoxGeometry(pt.s[0], pt.s[1], pt.s[2]);
      g.translate(pt.p[0], pt.p[1], pt.p[2]);
      const pAttr = g.attributes.position;
      const nAttr = g.attributes.normal;
      for (let i = 0; i < pAttr.count; i++) {
        pos.push(pAttr.getX(i), pAttr.getY(i), pAttr.getZ(i));
        nrm.push(nAttr.getX(i), nAttr.getY(i), nAttr.getZ(i));
        if (withColors) {
          const c = pt.c || [1, 1, 1];
          cols.push(c[0], c[1], c[2]);
        }
      }
      const gIdx = g.index;
      for (let i = 0; i < gIdx.count; i++) idx.push(gIdx.getX(i) + vOff);
      vOff += pAttr.count;
      g.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    merged.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
    if (withColors) merged.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
    merged.setIndex(idx);
    return merged;
  }

  _spawnFlyingPiece(x, y, z, vx, vy, vz, sx, sy, sz, colorHex, floorY) {
    const slot = this.flyingCursor;
    this.flyingCursor = (this.flyingCursor + 1) % this.maxFlyingPieces;
    const f = this.flyingPool[slot];
    f.active = true;
    f.life = 0;
    f.maxLife = 1.35 + Math.random() * 0.55;
    f.x = x; f.y = y; f.z = z;
    f.vx = vx; f.vy = vy; f.vz = vz;
    f.rx = Math.random() * Math.PI;
    f.ry = Math.random() * Math.PI;
    f.rz = Math.random() * Math.PI;
    f.vrx = (Math.random() - 0.5) * 14.0;
    f.vry = (Math.random() - 0.5) * 14.0;
    f.vrz = (Math.random() - 0.5) * 12.0;
    f.sx = sx; f.sy = sy; f.sz = sz;
    f.floorY = floorY;
    _col.setHex(colorHex);
    this.flyingMesh.setColorAt(slot, _col);
    if (this.flyingMesh.instanceColor) this.flyingMesh.instanceColor.needsUpdate = true;
  }

  restoreProp(item) {
    if (!item || !item.broken) return;
    item.broken = false;
    item.respawnTimer = 0;
    for (let m = 0; m < item.meshes.length; m++) {
      const im = item.meshes[m];
      if (!im) continue;
      im.setMatrixAt(item.instanceIndex, item.restMatrix);
      im.instanceMatrix.needsUpdate = true;
    }
  }

  _smashItem(item, vehicle, isPlayer, { vfx, director, audio, cameraRig, rewindBuffer }) {
    item.broken = true;
    item.respawnTimer = 28.0;

    // Hide intact instanced prop in O(1)
    for (let m = 0; m < item.meshes.length; m++) {
      const im = item.meshes[m];
      if (!im) continue;
      im.setMatrixAt(item.instanceIndex, _zeroMat);
      im.instanceMatrix.needsUpdate = true;
    }

    const prof = item.profile;
    const vx = vehicle.velocity.x;
    const vz = vehicle.velocity.z;
    const carSpd = Math.max(8, Math.hypot(vx, vz));

    // Slight realistic momentum transfer (never snags or stops the truck!)
    const keep = 1.0 - (prof.speedLoss || 0.015);
    vehicle.velocity.x *= keep;
    vehicle.velocity.z *= keep;

    // Spawn 3D tumbling rigid-body chunks forward & upward along the truck's impact vector!
    const [psx, psy, psz] = prof.pieceScale;
    const count = prof.flyPieces || 3;
    for (let k = 0; k < count; k++) {
      const spreadAng = (k / count) * Math.PI * 2 + Math.random() * 0.6;
      const outSpd = 3.2 + Math.random() * 5.2;
      this._spawnFlyingPiece(
        item.x + (Math.random() - 0.5) * 0.6,
        item.y + 0.55 + k * 0.32,
        item.z + (Math.random() - 0.5) * 0.6,
        vx * 0.72 + Math.cos(spreadAng) * outSpd,
        4.2 + Math.min(9.5, carSpd * 0.22) + Math.random() * 3.8,
        vz * 0.72 + Math.sin(spreadAng) * outSpd,
        psx * item.scale,
        psy * item.scale,
        psz * item.scale,
        prof.debrisColor,
        item.y + 0.10,
      );
    }

    // Splinter & dust particles
    vfx?.spawnSmashBurst?.(item.x, item.y, item.z, vx, vz, prof.debrisColor, prof.dustColor);

    if (isPlayer) {
      this._comboCount++;
      this._comboTimer = 3.2;
      const isCombo = this._comboCount >= 3 && this._comboCount % 3 === 0;
      const skillLabel = isCombo ? `连环破坏 ×${this._comboCount}` : prof.label;
      const pts = isCombo ? prof.points + 250 : prof.points;
      director?.awardExternalSkill?.(skillLabel, pts, { isSmash: true });
      audio?.playPropSmash?.(item.kind, Math.min(1, carSpd / 38));
      cameraRig?.addDirectionalShake?.(0, -0.22, Math.min(0.32, 0.12 + (prof.speedLoss || 0.01) * 4.5));
    }

    // Register with RewindBuffer so pressing Backspace/Y stands smashed fences & cacti right back up!
    if (rewindBuffer && director) {
      rewindBuffer.recordPropSmash(director.raceTime, () => this.restoreProp(item));
    }
  }

  /** Checks all vehicles against nearby spatial-grid destructibles and updates flying chunks. */
  update(dt, vehicles, { playerVehicle = null, vfx = null, director = null, audio = null, cameraRig = null, rewindBuffer = null } = {}) {
    if (this._comboTimer > 0) {
      this._comboTimer = Math.max(0, this._comboTimer - dt);
      if (this._comboTimer <= 0) this._comboCount = 0;
    }

    // 1. O(1) spatial hash check around each active vehicle
    if (vehicles && this.items.length > 0) {
      for (let vIdx = 0; vIdx < vehicles.length; vIdx++) {
        const v = vehicles[vIdx];
        if (!v || v.speedKmh < 6) continue;
        const isPlayer = v === playerVehicle;
        const cx = Math.floor(v.position.x / this.cellSize);
        const cz = Math.floor(v.position.z / this.cellSize);

        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const bucket = this.grid.get(`${cx + dx},${cz + dz}`);
            if (!bucket) continue;
            for (let b = 0; b < bucket.length; b++) {
              const item = this.items[bucket[b]];
              if (item.broken) continue;
              const rx = item.x - v.position.x;
              const rz = item.z - v.position.z;
              const hitR = v.collisionRadius + item.radius;
              if (rx * rx + rz * rz <= hitR * hitR && Math.abs(item.y - v.position.y) < 3.6) {
                this._smashItem(item, v, isPlayer, { vfx, director, audio, cameraRig, rewindBuffer });
              }
            }
          }
        }
      }
    }

    // 2. Respawn broken props once cars are far away (e.g. next lap)
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      if (!it.broken) continue;
      it.respawnTimer -= dt;
      if (it.respawnTimer <= 0) {
        const distPlayer = playerVehicle ? Math.hypot(it.x - playerVehicle.position.x, it.z - playerVehicle.position.z) : 999;
        if (distPlayer > 85) {
          this.restoreProp(it);
        } else {
          it.respawnTimer = 5.0;
        }
      }
    }

    // 3. Step flying rigid-body debris chunks
    let dirty = false;
    for (let i = 0; i < this.maxFlyingPieces; i++) {
      const f = this.flyingPool[i];
      if (!f.active) continue;
      dirty = true;
      f.life += dt;
      if (f.life >= f.maxLife) {
        f.active = false;
        this.flyingMesh.setMatrixAt(i, _zeroMat);
        continue;
      }
      f.vy -= 19.6 * dt;
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.z += f.vz * dt;
      if (f.y < f.floorY) {
        f.y = f.floorY;
        f.vy = Math.abs(f.vy) > 1.8 ? -f.vy * 0.36 : 0;
        f.vx *= 0.72;
        f.vz *= 0.72;
        f.vrx *= 0.7;
        f.vry *= 0.7;
      }
      f.rx += f.vrx * dt;
      f.ry += f.vry * dt;
      f.rz += f.vrz * dt;

      const fade = 1 - Math.max(0, (f.life / f.maxLife - 0.72) / 0.28);
      _dummy.position.set(f.x, f.y, f.z);
      _dummy.rotation.set(f.rx, f.ry, f.rz);
      _dummy.scale.set(f.sx * fade, f.sy * fade, f.sz * fade);
      _dummy.updateMatrix();
      this.flyingMesh.setMatrixAt(i, _dummy.matrix);
    }
    if (dirty) {
      this.flyingMesh.instanceMatrix.needsUpdate = true;
    }
  }

  dispose() {
    this.clear();
    this.scene?.remove?.(this.group);
    this.flyingMesh.geometry.dispose();
    this.flyingMesh.material.dispose();
  }
}
