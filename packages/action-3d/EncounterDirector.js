// Multi-encounter & sequential Boss Rush gauntlet orchestrator for 3a/3d:
// - `disposeObject3D`: clean GPU geometry/material/texture teardown on unloaded groups
// - `frameBossDuel`: camera framing and a face-to-face start point scaled to the boss's body size
// - `ProceduralArenaBuilder`: deterministic biome-styled 3D arena + CollisionWorld mesh generator
// - `EncounterProgressStore`: persistent campaign / gauntlet completion & best-time tracker
// - `EncounterDirector`: hot-swaps arenas and single / dual / multi-wave boss encounters without reloading the page
import * as THREE from "three";
import { arenaYawToActorYaw } from "./math.js";
import { parseCollisionBinary } from "./CollisionWorld.js";

const TEX_KEYS = [
  "map", "normalMap", "roughnessMap", "metalnessMap", "emissiveMap",
  "aoMap", "alphaMap", "bumpMap", "displacementMap", "lightMap",
];

/** Recursively disposes geometries, materials, and textures owned by a Three.js Object3D subtree. */
export function disposeObject3D(root) {
  if (!root?.traverse) return;
  root.traverse((obj) => {
    if (obj.geometry?.dispose) {
      obj.geometry.boundsTree = null;
      obj.geometry.dispose();
    }
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const m of mats) {
      if (!m) continue;
      for (const k of TEX_KEYS) {
        if (m[k]?.isTexture) m[k].dispose?.();
      }
      m.dispose?.();
    }
  });
}

/**
 * Frames a one-on-one boss fight for bodies of any size (a 2 m monk up to a 160 m colossus on a shared arena): pulls
 * the camera back by the boss's body height and, with `placePlayer`, stands `player` in front of the boss (farther
 * for bigger bodies), clamped inside the arena (AIBrain only perceives a player inside the play area), on the ground
 * and facing it. The height comes from the collision capsule, since the mesh bounds of some units include far-off
 * helper bones. Returns that height.
 */
export function frameBossDuel(world, player, boss, camera = null, { placePlayer = true } = {}) {
  const cap = boss.ch.anims?.capsule;
  const height = cap?.halfHeight ? cap.halfHeight * 2 : (boss.ch.anims?.height ?? 3.0);
  const giant = height > 12;
  if (camera) {
    camera.distance = giant ? Math.min(22, 4 + height * 0.6) : height > 6 ? 10.2 : 7.2;
    camera.lockDistance = giant ? camera.distance + 1.6 : height > 6 ? 11.8 : 8.5;
    camera.height = giant ? Math.min(5, 2 + height * 0.1) : height > 6 ? 2.6 : 2.2;
  }
  if (!placePlayer) return height;
  const bp = boss.ch.position;
  const standDist = giant ? Math.min(30, 6 + height * 0.8) : height > 6 ? 13.5 : 10.0;
  const stand = new THREE.Vector3(bp.x + Math.sin(boss.ch.yaw) * standDist, bp.y, bp.z + Math.cos(boss.ch.yaw) * standDist);
  world.collision.clampToArena(stand, player.ctl?.radius ?? 0.5);
  const g = world.collision.groundAt(stand.x, stand.z, bp.y + 8, 24);
  const faceYaw = Math.atan2(bp.x - stand.x, bp.z - stand.z);
  player.ch.position.set(stand.x, g ? g.point.y : bp.y, stand.z);
  player.ch.setYaw(faceYaw);
  camera?.snap?.(faceYaw, -0.14);
  return height;
}

export const BIOME_THEMES = {
  forest_shrine: {
    label: "Forest Shrine",
    radius: 26,
    groundColor: 0x3b3d35,
    slabColor: 0x56574f,
    pillarColor: 0x48463e,
    accentColor: 0xc97b36,
    sun: { color: 0xffdfba, intensity: 3.4, direction: [-0.45, -0.72, -0.52] },
    sky: { skyColor: 0x7d8f94, groundColor: 0x2a2d24, hemiIntensity: 0.85 },
    fog: { mode: "exp2", color: 0x67736e, density: 0.0085 },
  },
  sand_canyon: {
    label: "Sand Canyon",
    radius: 28,
    groundColor: 0x8d724c,
    slabColor: 0x786244,
    pillarColor: 0x6a553a,
    accentColor: 0xe6a145,
    sun: { color: 0xffe2ad, intensity: 4.1, direction: [-0.55, -0.68, -0.48] },
    sky: { skyColor: 0xc9ab7c, groundColor: 0x52402b, hemiIntensity: 0.92 },
    fog: { mode: "exp2", color: 0xb59668, density: 0.0095 },
  },
  snow_pagoda: {
    label: "Snow Pagoda",
    radius: 28,
    groundColor: 0xaab4be,
    slabColor: 0x6e7580,
    pillarColor: 0x565c66,
    accentColor: 0x8cc6ff,
    sun: { color: 0xeaf3ff, intensity: 3.6, direction: [-0.38, -0.76, -0.52] },
    sky: { skyColor: 0xa5b9ce, groundColor: 0x4b535e, hemiIntensity: 1.0 },
    fog: { mode: "exp2", color: 0x9cb0c4, density: 0.0078 },
  },
  spider_cavern: {
    label: "Dark Cavern",
    radius: 25,
    groundColor: 0x32343a,
    slabColor: 0x494b52,
    pillarColor: 0x3b3842,
    accentColor: 0x9ad468,
    sun: { color: 0xc5d8b6, intensity: 2.6, direction: [-0.3, -0.85, -0.42] },
    sky: { skyColor: 0x424e4a, groundColor: 0x1b1d22, hemiIntensity: 0.72 },
    fog: { mode: "exp2", color: 0x2c3532, density: 0.011 },
  },
  lava_crater: {
    label: "Volcanic Crater",
    radius: 28,
    groundColor: 0x2c2321,
    slabColor: 0x42332f,
    pillarColor: 0x362724,
    accentColor: 0xff5e1f,
    sun: { color: 0xffb380, intensity: 3.5, direction: [-0.48, -0.74, -0.46] },
    sky: { skyColor: 0x6e3b2c, groundColor: 0x241411, hemiIntensity: 0.8 },
    fog: { mode: "exp2", color: 0x572d21, density: 0.0095 },
  },
  cloud_peak: {
    label: "Cloud Peak",
    radius: 30,
    groundColor: 0x4d5947,
    slabColor: 0x6d6f66,
    pillarColor: 0x5c5e56,
    accentColor: 0xffd269,
    sun: { color: 0xfff0d4, intensity: 3.9, direction: [-0.42, -0.78, -0.46] },
    sky: { skyColor: 0x9ab8d4, groundColor: 0x3c4538, hemiIntensity: 0.95 },
    fog: { mode: "exp2", color: 0x8ea4b5, density: 0.0062 },
  },
};

/**
 * Generates a deterministic, self-contained Three.js arena scene, indexed BVH collision geometry,
 * and `arenaJson` descriptor for any biome (`forest_shrine`, `sand_canyon`, `snow_pagoda`, `spider_cavern`, `lava_crater`, `cloud_peak`).
 */
export class ProceduralArenaBuilder {
  static build(biomeId = "forest_shrine", opts = {}) {
    const theme = BIOME_THEMES[biomeId] || BIOME_THEMES.forest_shrine;
    const radius = opts.radius ?? theme.radius;
    const seed = opts.seed ?? 108;

    const rng = (() => {
      let s = (seed >>> 0) || 1;
      return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 4294967296;
      };
    })();

    const scene = new THREE.Group();
    scene.name = `procedural-arena:${biomeId}`;

    // 1. Subdivided circular courtyard floor with subtle outer rim elevation
    const segs = 48;
    const rings = 16;
    const outerR = radius + 12;
    const positions = [0, 0, 0];
    const uvs = [0.5, 0.5];
    const indices = [];

    const heightAt = (x, z) => {
      const r = Math.hypot(x, z);
      if (r <= radius - 2) return 0;
      const t = Math.min(1, (r - (radius - 2)) / 14);
      return t * t * 1.35;
    };

    for (let ri = 1; ri <= rings; ri++) {
      const rr = (ri / rings) * outerR;
      for (let si = 0; si < segs; si++) {
        const a = (si / segs) * Math.PI * 2;
        const x = Math.cos(a) * rr;
        const z = Math.sin(a) * rr;
        positions.push(x, heightAt(x, z), z);
        uvs.push(0.5 + x / (outerR * 2), 0.5 + z / (outerR * 2));
      }
    }
    for (let si = 0; si < segs; si++) {
      const next = (si + 1) % segs;
      indices.push(0, 1 + next, 1 + si);
    }
    for (let ri = 1; ri < rings; ri++) {
      const ringA = 1 + (ri - 1) * segs;
      const ringB = 1 + ri * segs;
      for (let si = 0; si < segs; si++) {
        const next = (si + 1) % segs;
        const a0 = ringA + si, a1 = ringA + next;
        const b0 = ringB + si, b1 = ringB + next;
        indices.push(a0, b1, b0, a0, a1, b1);
      }
    }

    const floorGeo = new THREE.BufferGeometry();
    floorGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    floorGeo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    floorGeo.setIndex(indices);
    floorGeo.computeVertexNormals();

    const floorMat = new THREE.MeshStandardMaterial({
      name: `Mat_ArenaFloor_${biomeId}`,
      color: theme.groundColor,
      roughness: 0.88,
      metalness: 0.05,
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.receiveShadow = true;
    scene.add(floorMesh);

    // 2. Central carved stone ring slabs + perimeter monolith pillars / braziers
    const slabMat = new THREE.MeshStandardMaterial({
      color: theme.slabColor,
      roughness: 0.8,
      metalness: 0.08,
    });
    const pillarMat = new THREE.MeshStandardMaterial({
      color: theme.pillarColor,
      roughness: 0.76,
      metalness: 0.1,
    });
    const brazierMat = new THREE.MeshStandardMaterial({
      color: theme.accentColor,
      emissive: theme.accentColor,
      emissiveIntensity: 1.8,
      roughness: 0.4,
    });

    const ringGeo = new THREE.CylinderGeometry(radius * 0.48, radius * 0.5, 0.08, 32);
    const ringMesh = new THREE.Mesh(ringGeo, slabMat);
    ringMesh.position.y = 0.01;
    ringMesh.receiveShadow = true;
    scene.add(ringMesh);

    const pillarCount = 12;
    const fillLights = [];
    const pillarGeo = new THREE.CylinderGeometry(0.62, 0.78, 5.4, 10);
    const orbGeo = new THREE.SphereGeometry(0.32, 10, 8);
    for (let i = 0; i < pillarCount; i++) {
      const a = (i / pillarCount) * Math.PI * 2 + 0.26;
      const pr = radius + 2.4 + (rng() - 0.5) * 0.8;
      const px = Math.cos(a) * pr;
      const pz = Math.sin(a) * pr;
      const py = heightAt(px, pz);
      const hScale = 0.82 + rng() * 0.45;
      const pMesh = new THREE.Mesh(pillarGeo, pillarMat);
      pMesh.scale.set(1, hScale, 1);
      pMesh.position.set(px, py + 2.7 * hScale - 0.3, pz);
      pMesh.castShadow = true;
      pMesh.receiveShadow = true;
      scene.add(pMesh);

      if (i % 3 === 0) {
        const orb = new THREE.Mesh(orbGeo, brazierMat);
        orb.position.set(px * 0.92, py + 2.1, pz * 0.92);
        scene.add(orb);
        fillLights.push({
          pos: [px * 0.92, py + 2.4, pz * 0.92],
          color: theme.accentColor,
          intensity: 7.5,
          distance: 14,
          decay: 1.8,
        });
      }
    }

    const collisionGeometry = floorGeo.clone();
    const arenaJson = {
      id: biomeId,
      label: opts.label || theme.label,
      playArea: {
        center: [0, 0, 0],
        radius,
      },
      playerSpawn: { pos: [0, 0, radius * 0.52], yaw: Math.PI / 2 },
      bossSpawn: { pos: [0, 0, -radius * 0.36], yaw: -Math.PI / 2 },
      markers: {
        playerStart: { pos: [0, 0, radius * 0.52], yaw: Math.PI / 2 },
        bossSpawn: { pos: [0, 0, -radius * 0.36], yaw: -Math.PI / 2 },
        forceFightBox: {
          center: [0, 1.5, 0],
          halfExtents: [radius * 0.95, 6, radius * 0.95],
          yaw: 0,
        },
      },
      sun: theme.sun,
      sky: theme.sky,
      fog: theme.fog,
      fillLights,
    };

    return {
      arenaGltf: { scene },
      collisionGeometry,
      arenaJson,
    };
  }
}

/** Persistent campaign & gauntlet progress tracker with safe in-memory fallback for Node/headless tests. */
export class EncounterProgressStore {
  constructor(storageKey = "3a.encounterProgress.v1") {
    this.storageKey = storageKey;
    this.records = new Map();
    this._load();
  }

  _load() {
    try {
      const raw = typeof localStorage !== "undefined" ? localStorage.getItem(this.storageKey) : null;
      if (!raw) return;
      const parsed = JSON.parse(raw);
      for (const [k, v] of Object.entries(parsed || {})) {
        this.records.set(k, v);
      }
    } catch { /* ignore storage errors */ }
  }

  _save() {
    try {
      if (typeof localStorage === "undefined") return;
      localStorage.setItem(this.storageKey, JSON.stringify(Object.fromEntries(this.records)));
    } catch { /* ignore quota/security errors */ }
  }

  get(id) {
    return this.records.get(id) || { attempts: 0, wins: 0, cleared: false, bestTimeSec: null, bestCoachRate: null };
  }

  recordAttempt(id) {
    const cur = this.get(id);
    const next = { ...cur, attempts: cur.attempts + 1 };
    this.records.set(id, next);
    this._save();
    return next;
  }

  isCleared(id) {
    return !!this.records.get(id)?.cleared;
  }

  recordVictory(id, opts = {}) {
    const o = typeof opts === "number" ? { timeSec: opts } : (opts || {});
    const cur = this.get(id);
    const bestTimeSec = o.timeSec != null
      ? (cur.bestTimeSec == null ? +o.timeSec.toFixed(2) : Math.min(cur.bestTimeSec, +o.timeSec.toFixed(2)))
      : cur.bestTimeSec;
    const bestCoachRate = o.coachRate != null
      ? (cur.bestCoachRate == null ? o.coachRate : Math.max(cur.bestCoachRate, o.coachRate))
      : cur.bestCoachRate;
    const next = {
      attempts: Math.max(1, cur.attempts),
      wins: cur.wins + 1,
      cleared: true,
      bestTimeSec,
      bestCoachRate,
    };
    this.records.set(id, next);
    this._save();
    return next;
  }

  summary(encounterIdsOrTotal = []) {
    if (typeof encounterIdsOrTotal === "number") {
      let cleared = 0;
      for (const rec of this.records.values()) {
        if (rec?.cleared) cleared++;
      }
      return { total: encounterIdsOrTotal, cleared };
    }
    const list = encounterIdsOrTotal.length ? encounterIdsOrTotal : [...this.records.keys()];
    let cleared = 0;
    for (const id of list) {
      if (this.records.get(id)?.cleared) cleared++;
    }
    return { total: list.length, cleared };
  }

  reset() {
    this.records.clear();
    this._save();
  }
}

/**
 * Orchestrates hot-swapping across dozens of boss encounters & arenas on a single `Action3DEngine`:
 * - Lazy-loads per-arena and per-boss asset groups via `AssetManager` (or synthesizes procedural biome arenas)
 * - Disposes unloaded boss/arena GPU resources cleanly
 * - Supports Single Boss, Dual/Trio Bosses (`createBosses` returning an Array), Multi-Wave sequential spawns (`waves`),
 *   and Boss Rush Gauntlet queues (`startGauntlet(ids)`).
 */
export class EncounterDirector {
  constructor(engine, {
    storageKey = "3a.encounterProgress.v1",
    createPlayer = null,
    setupWorldSystems = null,
    meshoptDecoder = null,
    releasePreviousBossAssets = true,
    releasePreviousArenaAssets = false,
  } = {}) {
    this.engine = engine;
    this.catalog = engine.catalog;
    this.progress = new EncounterProgressStore(storageKey);
    this.createPlayer = createPlayer;
    this.setupWorldSystems = setupWorldSystems;
    this.meshoptDecoder = meshoptDecoder;
    this.releasePreviousBossAssets = releasePreviousBossAssets;
    this.releasePreviousArenaAssets = releasePreviousArenaAssets;

    this.activeEncounterId = null;
    this.activeEntry = null;
    this.activeModule = null;
    this.activeArenaKey = null;
    this._activeBossAssetGroup = null;
    this._activeArenaAssetGroup = null;
    this._proceduralArenaRoot = null;

    this.waveIndex = 0;
    this.totalWaves = 1;
    this.gauntletQueue = [];
    this.gauntletIndex = -1;

    this._unsubs = [
      engine.events.on("actor:dead", ({ actor }) => this._onActorDead(actor)),
      engine.events.on("fight:end", ({ result }) => this._onFightEnd(result)),
    ];
  }

  hasPendingWave() {
    return this.waveIndex + 1 < this.totalWaves;
  }

  async _resolveArena(arenaKey, arenaSpec = {}, onProgress = null) {
    const hasManifest = arenaSpec.manifest && (Array.isArray(arenaSpec.manifest) ? arenaSpec.manifest.length > 0 : Object.keys(arenaSpec.manifest).length > 0);
    if (hasManifest) {
      const groupId = arenaSpec.assetGroup || `arena:${arenaKey}`;
      const manifestObj = Array.isArray(arenaSpec.manifest)
        ? Object.fromEntries(arenaSpec.manifest.map((it) => [it.key, it]))
        : arenaSpec.manifest;
      const files = await this.engine.assets.loadManifest(manifestObj, {
        group: groupId,
        onProgress: (frac, label) => onProgress?.(frac, 1, label),
      });
      const rawCol = files[arenaSpec.collisionKey || "arenaCollision"];
      const collisionGeometry = rawCol?.isBufferGeometry
        ? rawCol
        : parseCollisionBinary(rawCol, this.meshoptDecoder);
      return {
        groupId,
        arenaGltf: files[arenaSpec.gltfKey || "arenaGlb"],
        collisionGeometry,
        arenaJson: files[arenaSpec.jsonKey || "arenaJson"],
        rvtTexture: arenaSpec.rvtKey ? (files[arenaSpec.rvtKey]?.scene ? null : files[arenaSpec.rvtKey]) : null,
        topLayerTexture: arenaSpec.topLayerKey ? files[arenaSpec.topLayerKey] : null,
        skyDomeTexture: arenaSpec.skyKey ? files[arenaSpec.skyKey] : null,
      };
    }
    const built = ProceduralArenaBuilder.build(arenaSpec.biome || arenaKey || "forest_shrine", {
      radius: arenaSpec.radius,
      label: arenaSpec.label,
      seed: arenaSpec.seed,
    });
    return { groupId: null, ...built, isProcedural: true };
  }

  /**
   * Loads and mounts an encounter by catalog ID, hot-swapping the arena (if changed) and spawning Wave 0 bosses.
   */
  async startEncounter(encounterId, {
    mode = "normal",
    coach = false,
    onProgress = null,
    warmUp = true,
  } = {}) {
    const entry = this.catalog.getEntry(encounterId);
    if (!entry) throw new Error(`Encounter '${encounterId}' not found in Catalog`);

    this.engine.clearEndTimers();
    this.engine.setState("loading");
    this.engine.events.emit("encounter:loading", { id: encounterId, entry });

    const arenaKeys = Object.keys(entry.arenas || {});
    const arenaKey = entry.defaultArena || arenaKeys[0] || entry.biome || "forest_shrine";
    const arenaSpec = entry.arenas?.[arenaKey] || { biome: entry.biome || "forest_shrine", label: entry.arenaLabel };

    // 1. Mount or swap arena if changed
    if (!this.engine.world || this.activeArenaKey !== arenaKey) {
      if (this._proceduralArenaRoot) {
        disposeObject3D(this._proceduralArenaRoot);
        this._proceduralArenaRoot = null;
      }
      if (this.releasePreviousArenaAssets && this._activeArenaAssetGroup && this._activeArenaAssetGroup !== `arena:${arenaKey}`) {
        this.engine.assets.releaseGroup(this._activeArenaAssetGroup, (val) => {
          if (val?.scene) disposeObject3D(val.scene);
        });
      }
      const arenaBundle = await this._resolveArena(arenaKey, arenaSpec, (frac, _total, label) => {
        onProgress?.(frac * 0.45, 1, label || "arena");
      });
      this._activeArenaAssetGroup = arenaBundle.groupId;
      if (arenaBundle.isProcedural) this._proceduralArenaRoot = arenaBundle.arenaGltf.scene;

      if (!this.engine.world) {
        const world = this.engine.createWorld(arenaBundle);
        world.hasPendingWave = () => this.hasPendingWave();
        await this.setupWorldSystems?.(world, this.engine);
        if (this.createPlayer && !world.player) {
          const player = await this.createPlayer({ engine: this.engine, world });
          world.addActor(player, { role: "player" });
        }
      } else {
        this.engine.world.clearNonPlayerActors();
        this.engine.swapArena(arenaBundle);
        this.engine.world.hasPendingWave = () => this.hasPendingWave();
      }
      this.activeArenaKey = arenaKey;
    } else {
      this.engine.world.clearNonPlayerActors();
    }

    // 2. Release previous boss asset group (keeping core/player & cached arena intact)
    const hasBossManifest = entry.manifest && (Array.isArray(entry.manifest) ? entry.manifest.length > 0 : Object.keys(entry.manifest).length > 0);
    const nextBossGroup = entry.assetGroup || (hasBossManifest ? `boss:${encounterId}` : null);
    if (this.releasePreviousBossAssets && this._activeBossAssetGroup && this._activeBossAssetGroup !== nextBossGroup) {
      this.engine.assets.releaseGroup(this._activeBossAssetGroup, (val) => {
        if (val?.scene) disposeObject3D(val.scene);
      });
    }
    this.catalog.releaseOthers(encounterId);

    // 3. Load boss manifest group & encounter module
    let bossFiles = this.engine.assets.files;
    if (hasBossManifest) {
      const manifestObj = Array.isArray(entry.manifest)
        ? Object.fromEntries(entry.manifest.map((it) => [it.key, it]))
        : entry.manifest;
      await this.engine.assets.loadManifest(manifestObj, {
        group: nextBossGroup,
        onProgress: (frac, label) => onProgress?.(0.45 + frac * 0.55, 1, label || "boss"),
      });
      bossFiles = this.engine.assets.files;
    }
    this._activeBossAssetGroup = nextBossGroup;

    const mod = await this.catalog.ensureLoaded(encounterId, {
      engine: this.engine,
      world: this.engine.world,
      assets: bossFiles,
      entry,
    });

    this.activeEncounterId = encounterId;
    this.activeEntry = entry;
    this.activeModule = mod;
    this.waveIndex = 0;
    this.totalWaves = Math.max(1, mod.waveCount ?? entry.waves?.length ?? 1);

    this._resetPositionsAndSpawnWave(0);

    if (this.engine.coach) {
      const scriptFactory = mod.createCoach ? mod.createCoach(this.engine.world) : null;
      if (scriptFactory) this.engine.coach.setEncounter(scriptFactory);
      this.engine.coach.reset();
      this.engine.coach.setEnabled(!!coach || mode === "coach");
    }

    if (warmUp) {
      await this.engine.warmUp();
    }

    this.progress.recordAttempt(encounterId);
    this.engine.setState("fight");
    this.engine.events.emit("fight:start", {
      encounterId,
      entry,
      coach: !!coach || mode === "coach",
      waveIndex: 0,
      totalWaves: this.totalWaves,
    });
    this.engine.events.emit("encounter:started", {
      id: encounterId,
      entry,
      bosses: [...this.engine.world.bosses],
      gauntlet: this.inGauntlet(),
      gauntletIndex: this.gauntletIndex,
      gauntletTotal: this.gauntletQueue.length,
    });

    return this.engine.world;
  }

  _resetPositionsAndSpawnWave(waveIdx, { resetPlayer = true } = {}) {
    const world = this.engine.world;
    world.clearNonPlayerActors();
    if (resetPlayer) world.resetSubsystems();

    const arenaMarkers = world.arena?.markers || {};
    const ps = world.arena?.playerSpawn || arenaMarkers.playerStart || { pos: [0, 0, 12], yaw: Math.PI / 2 };
    const bs = world.arena?.bossSpawn || arenaMarkers.bossSpawn || { pos: [0, 0, -10], yaw: -Math.PI / 2 };

    if (resetPlayer && world.player) {
      world.player.reset(new THREE.Vector3(...ps.pos), arenaYawToActorYaw(ps.yaw ?? 0));
      if (world.camera) {
        world.camera.yaw = world.player.ch.yaw;
        world.camera.pitch = -0.15;
        world.camera.first = true;
      }
    }

    const created = this.activeModule.createWave
      ? this.activeModule.createWave(waveIdx, { world, assets: this.engine.assets.files, entry: this.activeEntry })
      : (this.activeModule.createBosses
        ? this.activeModule.createBosses({ world, assets: this.engine.assets.files, entry: this.activeEntry })
        : [this.activeModule.createBoss({ world, assets: this.engine.assets.files, entry: this.activeEntry })]);

    const list = (Array.isArray(created) ? created : [created]).filter(Boolean);
    const baseSpawn = new THREE.Vector3(...bs.pos);
    const baseYaw = arenaYawToActorYaw(bs.yaw ?? 0);
    const rightX = Math.cos(baseYaw);
    const rightZ = -Math.sin(baseYaw);

    list.forEach((bossActor, idx) => {
      world.addActor(bossActor, { role: "boss" });
      const spread = list.length > 1 ? (idx - (list.length - 1) * 0.5) * 3.6 : 0;
      const spawnPos = bossActor.customSpawnPos
        ? new THREE.Vector3(...bossActor.customSpawnPos)
        : new THREE.Vector3(baseSpawn.x + rightX * spread, baseSpawn.y, baseSpawn.z + rightZ * spread);
      bossActor.reset(spawnPos, bossActor.customSpawnYaw ?? baseYaw);
    });
  }

  _onActorDead(actor) {
    const world = this.engine.world;
    if (!world || this.engine.state !== "fight") return;
    if (!world.bosses.includes(actor) && actor !== world.boss) return;

    const allWaveDead = world.bosses.every((b) => !b.alive);
    if (allWaveDead && this.hasPendingWave()) {
      this.waveIndex++;
      this._resetPositionsAndSpawnWave(this.waveIndex, { resetPlayer: false });
      this.engine.events.emit("encounter:wave", {
        id: this.activeEncounterId,
        waveIndex: this.waveIndex,
        totalWaves: this.totalWaves,
        bosses: [...world.bosses],
      });
    }
  }

  _onFightEnd(result) {
    if (result !== "victory" || !this.activeEncounterId) return;
    const timeSec = this.engine.world?.simTime ?? null;
    const st = this.engine.coach?.stats;
    const coachRate = st && st.dodges > 0 ? Math.round((100 * st.dodged) / st.dodges) : null;
    const rec = this.progress.recordVictory(this.activeEncounterId, { timeSec, coachRate });
    this.engine.events.emit("encounter:cleared", {
      id: this.activeEncounterId,
      entry: this.activeEntry,
      record: rec,
      postFightNote: this.activeEntry?.postFightNote || null,
    });
  }

  /** Restarts the currently active encounter from Wave 0 without reloading assets. */
  restartCurrent({ coach = null } = {}) {
    if (!this.activeEncounterId) return false;
    this.engine.clearEndTimers();
    this.waveIndex = 0;
    this._resetPositionsAndSpawnWave(0, { resetPlayer: true });
    if (this.engine.coach) {
      this.engine.coach.reset();
      if (coach != null) this.engine.coach.setEnabled(!!coach);
    }
    this.progress.recordAttempt(this.activeEncounterId);
    this.engine.setState("fight");
    this.engine.events.emit("fight:start", {
      encounterId: this.activeEncounterId,
      entry: this.activeEntry,
      coach: !!this.engine.coach?.enabled,
      waveIndex: 0,
      totalWaves: this.totalWaves,
    });
    return true;
  }

  inGauntlet() {
    return this.gauntletQueue.length > 0 && this.gauntletIndex >= 0 && this.gauntletIndex < this.gauntletQueue.length;
  }

  /** Starts a sequential Boss Rush gauntlet across an ordered array of encounter IDs. */
  async startGauntlet(encounterIds, opts = {}) {
    this.gauntletQueue = [...encounterIds];
    this.gauntletIndex = 0;
    if (!this.gauntletQueue.length) return null;
    return this.startEncounter(this.gauntletQueue[0], opts);
  }

  /** Advances to the next encounter in an active Gauntlet, or returns null when the Gauntlet is complete. */
  async advanceGauntlet(opts = {}) {
    if (!this.inGauntlet()) return null;
    if (this.gauntletIndex + 1 >= this.gauntletQueue.length) {
      const completed = [...this.gauntletQueue];
      this.gauntletQueue.length = 0;
      this.gauntletIndex = -1;
      this.engine.events.emit("gauntlet:complete", { encounters: completed });
      return null;
    }
    this.gauntletIndex++;
    return this.startEncounter(this.gauntletQueue[this.gauntletIndex], opts);
  }

  dispose() {
    for (const off of this._unsubs) off?.();
    this._unsubs.length = 0;
    if (this._proceduralArenaRoot) {
      disposeObject3D(this._proceduralArenaRoot);
      this._proceduralArenaRoot = null;
    }
  }
}
