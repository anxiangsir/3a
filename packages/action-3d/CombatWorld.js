// Multi-actor, team-based 3D combat world managing targeting (with taunt priority),
// hit resolution, pairwise actor separation, trigger boxes, projectiles, VFX, material curves, and audio.
import * as THREE from "three";
import { pointInBoxMarker } from "./math.js";
import { ProjectileSystem } from "./ProjectileSystem.js";
import { MaterialFx } from "./MaterialFx.js";

export class CombatWorld {
  constructor({ engine, stage, camera, collision, arenaJson }) {
    this.engine = engine;
    this.events = engine.events;
    this.timeScale = engine.timeScale;
    this.input = engine.input;
    this.assets = engine.assets;
    this.stage = stage;
    this.camera = camera;
    this.collision = collision;
    this.arena = arenaJson;

    this.actors = [];
    this.player = null;
    this.boss = null;
    this.bosses = [];
    this.hasPendingWave = null;
    this.damageModel = null;
    this.superArmorLevels = null;

    this.projectiles = new ProjectileSystem(this);
    this.materialFx = new MaterialFx();
    this.vfx = null;
    this.audio = null;

    this.simTime = 0;
    this.fighting = false;
    this.state = "ready";

    this._stepActors = [];
    this._sepActors = [];
    this._mouse = { dx: 0, dy: 0 };
    this._lockPos = new THREE.Vector3();
    this._hudPayload = { world: this, player: null, boss: null, bosses: this.bosses, lockPos: null };
  }

  log(entry) {
    this.engine.debug.record(entry);
  }

  addActor(actor, { role = null, addToScene = true } = {}) {
    if (!this.actors.includes(actor)) this.actors.push(actor);
    if (addToScene && actor.ch?.root && !actor.ch.root.parent) {
      this.stage.scene.add(actor.ch.root);
    }
    if (role === "player" || actor.isPlayer) this.player = actor;
    if (role === "boss") {
      if (!this.bosses.includes(actor)) this.bosses.push(actor);
      if (!this.boss || !this.boss.alive) this.boss = actor;
    }
    return actor;
  }

  removeActor(actor) {
    if (!actor) return;
    actor._removed = true;
    const i = this.actors.indexOf(actor);
    if (i >= 0) this.actors.splice(i, 1);
    const bi = this.bosses.indexOf(actor);
    if (bi >= 0) this.bosses.splice(bi, 1);
    if (actor.ch?.root?.parent) actor.ch.root.parent.remove(actor.ch.root);
    this.materialFx.unregisterActor(actor);
    if (this.boss === actor) {
      this.boss = this.bosses.find((b) => b.alive)
        || this.actors.find((a) => a.team === "enemy" && a.alive)
        || null;
    }
  }

  /** Removes all non-player actors from the world and scene. */
  clearNonPlayerActors() {
    for (const actor of [...this.actors]) {
      if (actor === this.player || actor.isPlayer) continue;
      this.removeActor(actor);
    }
    this.boss = null;
    this.bosses.length = 0;
  }

  /** Returns true if `other` is a living hostile unit relative to `actor`. */
  isHostile(actor, other) {
    return other !== actor && other.team !== actor.team && other.team !== "neutral" && other.alive;
  }

  /** Returns all living hostile actors relative to `actor`. Pass `out` to avoid allocation. */
  getHostiles(actor, out = null) {
    const res = out || [];
    res.length = 0;
    const actors = this.actors;
    for (let i = 0; i < actors.length; i++) {
      const other = actors[i];
      if (this.isHostile(actor, other)) res.push(other);
    }
    return res;
  }

  /** Selects the primary hostile target by highest taunt priority, breaking ties by horizontal distance. */
  getPrimaryTarget(actor) {
    const actors = this.actors;
    let best = null;
    let bestTaunt = -Infinity;
    let bestDist = Infinity;
    const p = actor.ch.position;
    for (let i = 0; i < actors.length; i++) {
      const h = actors[i];
      if (!this.isHostile(actor, h)) continue;
      const t = h.taunt ?? 0;
      const d = Math.hypot(h.ch.position.x - p.x, h.ch.position.z - p.z);
      if (t > bestTaunt || (t === bestTaunt && d < bestDist)) {
        best = h;
        bestTaunt = t;
        bestDist = d;
      }
    }
    return best;
  }

  _snapshotActors() {
    const snap = this._stepActors;
    const src = this.actors;
    snap.length = src.length;
    for (let i = 0; i < src.length; i++) snap[i] = src[i];
    return snap;
  }

  resetSubsystems() {
    this.projectiles.reset();
    this.vfx?.clear();
    this.materialFx.clear();
    this.audio?.reset();
    this.timeScale.reset();
    this.simTime = 0;
  }

  step(dt, state) {
    this.state = state;
    this.simTime += dt;
    const fighting = (this.fighting = state === "fight");

    if (this.input.wasPressed("Backquote") && this.collision?.mesh) {
      this.collision.mesh.visible = !this.collision.mesh.visible;
    }

    // Step player-team actors first so enemy channel slow-time windows take effect this frame.
    let snap = this._snapshotActors();
    for (let i = 0; i < snap.length; i++) {
      const actor = snap[i];
      if (actor.team === "player") actor.update(dt, fighting);
    }

    // Trigger arena forced-engagement box marker when the player crosses into it.
    const ff = this.arena?.markers?.forceFightBox;
    if (fighting && this.player && ff && pointInBoxMarker(ff, this.player.ch.position)) {
      const actors = this.actors;
      for (let i = 0; i < actors.length; i++) {
        const enemy = actors[i];
        if (enemy.team === "enemy" && enemy.brain && !enemy.brain.aware) {
          enemy.brain.becomeAware("forceFightBox");
        }
      }
    }

    snap = this._snapshotActors();
    for (let i = 0; i < snap.length; i++) {
      const actor = snap[i];
      if (actor.team !== "player") {
        actor.update(dt, fighting || state === "victory");
      }
    }

    this.projectiles.update(dt);
    this.vfx?.update(dt);
    this.materialFx.update(dt);

    if (fighting) {
      snap = this._snapshotActors();
      for (let i = 0; i < snap.length; i++) snap[i].resolveHits();
    }
    this._stepActors.length = 0;

    this.separateActors();

    this.syncView(dt);
    this.audio?.update(dt);
  }

  /**
   * Follows the player with the camera and shadow frustum and emits `frame:hud`. `step` runs it every frame; with
   * `dt = 0` it presents the current state without advancing time, as the debug bridge does after a reset.
   */
  syncView(dt) {
    const mouse = this.input.takeMouse(this._mouse);
    if (this.player) {
      const pb = this.player.brain;
      const lockActor = pb?.lockOn && pb.lockTarget?.canBeLocked() ? pb.lockTarget : null;
      const lockPos = lockActor ? lockActor.lockPoint(this._lockPos) : null;
      this.camera.update(dt, this.player.ch.position, mouse, lockPos);
      this.vfx?.applyShake(this.stage.camera);
      // `frame:hud` listeners project world points through this camera: give them this frame's pose, not the last rendered one.
      this.stage.camera.updateMatrixWorld();
      this.stage.followSun(this.player.ch.position);
      this._hudPayload.player = this.player;
      if (this.boss && !this.boss.alive && this.bosses.length > 1) {
        const livingBoss = this.bosses.find((b) => b.alive);
        if (livingBoss) this.boss = livingBoss;
      }
      this._hudPayload.boss = this.boss;
      this._hudPayload.bosses = this.bosses;
      this._hudPayload.lockPos = lockPos;
      this.events.emit("frame:hud", this._hudPayload);
    }
  }

  separateActors() {
    const list = this._sepActors;
    list.length = 0;
    const actors = this.actors;
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i];
      if (a.alive && !a.isDecoy && !a.passThrough() && a.ctl) list.push(a);
    }
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        const pa = a.ch.position, pb = b.ch.position;
        const dx = pa.x - pb.x, dz = pa.z - pb.z;
        const d = Math.hypot(dx, dz);
        const min = a.ctl.radius + b.ctl.radius;
        if (d < min && d > 1e-4) {
          const push = min - d;
          if (a.isPlayer && !b.isPlayer) {
            pa.x += (dx / d) * push;
            pa.z += (dz / d) * push;
          } else if (b.isPlayer && !a.isPlayer) {
            pb.x -= (dx / d) * push;
            pb.z -= (dz / d) * push;
          } else {
            pa.x += (dx / d) * push * 0.5;
            pa.z += (dz / d) * push * 0.5;
            pb.x -= (dx / d) * push * 0.5;
            pb.z -= (dz / d) * push * 0.5;
          }
        }
      }
    }
    list.length = 0;
  }
}
