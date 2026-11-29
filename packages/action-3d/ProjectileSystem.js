// Team-aware 3D projectile system: polls timeline spawn/destroy events on any Actor and runs sweep hit checks.
import * as THREE from "three";
import { segSegDist2 } from "./HitSweep.js";

const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _prev = new THREE.Vector3();
const _best = new THREE.Vector3();
const _rayHit = { point: new THREE.Vector3(), normal: new THREE.Vector3(), distance: 0 };
const _evBuf = [];

function nearestSocket(ch, prefix, from, out = _best) {
  let found = false, bd = Infinity;
  for (const [name, node] of ch.bones) {
    if (!name.startsWith(prefix)) continue;
    node.getWorldPosition(_v);
    const d = _v.distanceToSquared(from);
    if (d < bd) { bd = d; out.copy(_v); found = true; }
  }
  return found ? out : null;
}

export class ProjectileSystem {
  constructor(world) {
    this.world = world;
    this.list = [];
    this.group = new THREE.Group();
    world.stage.scene.add(this.group);
    this.mat = new THREE.MeshBasicMaterial({
      color: 0xcfe3ea,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }

  reset() {
    for (const h of this.list) if (h.obj) this.group.remove(h.obj);
    this.list = [];
  }

  rowFor(actor, clip, ev) {
    const rows = actor.d?.montages?.[clip]?.bullets || [];
    return rows.find((r) => Math.abs(r.start - ev.start) < 0.02) || null;
  }

  pollActor(actor) {
    if (!actor.alive || actor.state !== "skill" || !actor.d?.bullets) return;
    const ch = actor.ch;
    const spawned = ch.crossed("bullet", _evBuf);
    for (let i = 0; i < spawned.length; i++) {
      const ev = spawned[i];
      const row = this.rowFor(actor, ch.clipName, ev);
      const id = ev.bulletId ?? row?.bullet;
      if (id == null) {
        this.world.log({ ev: "bulletNoId", actor: actor.id, clip: ch.clipName });
        continue;
      }
      this.spawnFromActor(actor, String(id), ev.socket ?? row?.socket, row?.direction ?? "LookAtTargetPos", row?.speed ?? 0);
    }
    const destroyed = ch.crossed("destroyProjectile", _evBuf);
    for (let i = 0; i < destroyed.length; i++) this.destroy(destroyed[i].ids);
  }

  spawnFromActor(owner, id, socket, direction, speed) {
    const def = owner.d?.bullets?.[id];
    if (!def) {
      this.world.log({ ev: "bulletUnknown", actor: owner.id, id });
      return null;
    }
    const node = socket && owner.ch.bone(socket);
    const pos = node ? node.getWorldPosition(new THREE.Vector3()) : owner.lockPoint();
    const target = this.world.getPrimaryTarget(owner);
    let dir;
    if (direction === "UseSlotDir" && node) {
      dir = new THREE.Vector3(1, 0, 0).applyQuaternion(node.getWorldQuaternion(_q));
    } else if (direction === "BaseActorRot" || !target) {
      dir = owner.ch.forward();
    } else {
      dir = new THREE.Vector3().subVectors(target.ch.position, pos);
    }
    dir.y = 0;
    if (dir.lengthSq() < 1e-6) dir.copy(owner.ch.forward());
    dir.normalize();

    const h = {
      id,
      def,
      owner,
      team: owner.team,
      socket: node,
      pos,
      dir,
      speed: speed || 0,
      age: 0,
      nextSweep: def.sweepDelay ?? 0,
      hits: 0,
      dead: false,
      follow: !!node && (speed || 0) === 0 && def.moveMode === "StraightMode",
      traceSocketPrefix: def.moveMode === "TraceMode" && def.moveInt?.[0] === 2 ? def.moveStr?.[0] : null,
      obj: this.visual(def),
    };
    h.obj.visible = !this.world.vfx;
    this.group.add(h.obj);
    this.place(h);
    this.list.push(h);
    this.world.log({ ev: "bullet", owner: owner.id, id, socket, speed: h.speed });
    return h;
  }

  visual(def) {
    const s = def.shape || {};
    let geo;
    if (s.box) geo = new THREE.BoxGeometry(s.box[1] * 2, s.box[2] * 2, s.box[0] * 2);
    else if (s.capsule) geo = new THREE.CylinderGeometry(s.capsule.radius * 2.2, s.capsule.radius * 0.6, s.capsule.halfHeight * 2, 16, 1, true);
    else geo = new THREE.SphereGeometry(s.sphere ?? 1, 16, 12);
    const m = new THREE.Mesh(geo, this.mat);
    m.renderOrder = 10;
    return m;
  }

  place(h) {
    if (!h.obj) return;
    h.obj.position.copy(h.pos);
    const s = h.def.shape;
    if (s?.capsule) h.obj.position.y += s.capsule.halfHeight * 0.5;
    h.obj.rotation.set(0, Math.atan2(h.dir.x, h.dir.z), 0);
  }

  destroy(ids) {
    const set = new Set(ids.map(String));
    for (const h of this.list) if (set.has(h.id)) h.dead = true;
  }

  switchBullets(from, to) {
    for (const h of this.list) {
      if (h.id !== String(from)) continue;
      const nextDef = h.owner.d?.bullets?.[String(to)];
      if (nextDef) { h.id = String(to); h.def = nextDef; h.age = 0; }
      else h.dead = true;
    }
    this.world.log({ ev: "switchBullet", from, to });
  }

  update(dt) {
    const actors = this.world.actors;
    for (let i = 0; i < actors.length; i++) {
      this.pollActor(actors[i]);
    }

    const list = this.list;
    let w = 0;
    for (let i = 0; i < list.length; i++) {
      const h = list[i];
      const stepDt = dt * (h.owner?.timeScale ?? 1) * this.world.timeScale.channel(h.team);
      h.age += stepDt;
      if (h.age >= h.def.lifeTime) { h.dead = true; }
      if (!h.dead) {
        _prev.copy(h.pos);
        if (h.follow && h.socket) {
          h.socket.getWorldPosition(h.pos);
        } else if (h.traceSocketPrefix) {
          const target = nearestSocket(h.owner.ch, h.traceSocketPrefix, h.pos);
          if (target) this.steer(h, target, stepDt);
        } else if (h.def.moveMode === "TraceMode") {
          const tgt = this.world.getPrimaryTarget(h.owner);
          if (tgt) this.steer(h, tgt.ch.position, stepDt);
          h.pos.addScaledVector(h.dir, h.speed * stepDt);
        } else {
          h.pos.addScaledVector(h.dir, h.speed * stepDt);
        }

        if (h.def.shape?.capsule && !h.follow && this.world.collision) {
          const g = this.world.collision.groundAt(h.pos.x, h.pos.z, h.pos.y + 4, 12, _rayHit);
          if (g) h.pos.y = g.point.y;
        }

        this.place(h);
        this.world.vfx?.bulletTick(h, stepDt);

        if (h.age >= h.nextSweep && this.world.fighting) {
          for (let ai = 0; ai < actors.length; ai++) {
            const victim = actors[ai];
            if (!this.world.isHostile(h.owner, victim)) continue;
            if (!this.overlaps(h, _prev, victim)) continue;
            h.nextSweep = h.age + (h.def.sweepInterval ?? 99);
            const hitEffects = h.def.hitEffects;
            if (hitEffects) {
              for (let ei = 0; ei < hitEffects.length; ei++) {
                const eid = hitEffects[ei];
                const e = h.owner.d?.effects?.[String(eid)];
                if (e?.type === "damage") {
                  const dealt = victim.receiveHit(h.owner, e, h.pos.clone(), { effectId: eid, bullet: h.id });
                  if ((typeof dealt === "number" ? dealt : dealt?.damage) > 0) {
                    this.world.audio?.bulletHit(h.id, victim, h.pos);
                  }
                }
              }
            }
            break;
          }
        }
      }
      if (h.dead) {
        if (h.obj) this.group.remove(h.obj);
      } else {
        list[w++] = h;
      }
    }
    list.length = w;
  }

  steer(h, target, dt) {
    const want = _v.subVectors(target, h.pos).setY(0);
    if (want.lengthSq() < 1e-4) return;
    want.normalize();
    const rate = h.def.moveFloat?.[0] ?? 0;
    const a = Math.atan2(h.dir.x, h.dir.z), b = Math.atan2(want.x, want.z);
    let d = b - a;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    const step = Math.max(-rate * dt, Math.min(rate * dt, d));
    h.dir.set(Math.sin(a + step), 0, Math.cos(a + step));
    if (h.traceSocketPrefix) h.pos.lerp(target, Math.min(1, rate * dt));
  }

  overlaps(h, prev, victim) {
    const cap = victim.hurtCapsule();
    const s = h.def.shape;
    if (s.sphere != null) {
      const r = s.sphere + cap.r;
      return segSegDist2(prev, h.pos, cap.a, cap.b) <= r * r;
    }
    if (s.capsule) {
      const r = s.capsule.radius + cap.r;
      const a = _v.copy(h.pos);
      const b = _w.copy(h.pos).setY(h.pos.y + s.capsule.halfHeight * 2);
      return segSegDist2(a, b, cap.a, cap.b) <= r * r;
    }
    if (s.box) {
      const yaw = Math.atan2(h.dir.x, h.dir.z), c = Math.cos(-yaw), sn = Math.sin(-yaw);
      for (let i = 0; i <= 4; i++) {
        const p = _v.copy(cap.a).lerp(cap.b, i / 4).sub(h.pos);
        const lx = p.x * c + p.z * sn, lz = -p.x * sn + p.z * c;
        if (Math.abs(lz) <= s.box[0] + cap.r && Math.abs(lx) <= s.box[1] + cap.r && Math.abs(p.y) <= s.box[2] + cap.r) {
          return true;
        }
      }
    }
    return false;
  }
}
