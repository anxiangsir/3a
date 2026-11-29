// Free-flight 2D projectile pool for action-platformers: pins, boomerangs, homing shots,
// gravity bombs and bouncing projectiles. Positions are pixels, velocities px/s, +y down.
//
// The lane-based Projectile2DSystem (grid/lane-combat-2d.js) is for PvZ-style rows; this
// system is for arbitrary 2D vectors and is what the Silksong 2D combat port needs.

const TAU = Math.PI * 2;

function wrapAngle(a) {
  a %= TAU;
  if (a > Math.PI) a -= TAU;
  else if (a < -Math.PI) a += TAU;
  return a;
}

/**
 * Pooled 2D projectile system. `spawn()` returns the live projectile;
 * `update(dt, targets, onHit)` advances every projectile and resolves circular hits.
 *
 * Targets need `{ x, y, radius? | hitRadius? }`; `id` is used to avoid duplicate hits.
 * `onHit(projectile, target)` applies game-specific damage; mutate `p.alive = false`
 * there if the hit should consume the projectile.
 */
export class VectorProjectile2DSystem {
  constructor({ limit = 1024 } = {}) {
    this.items = [];
    this.limit = Math.max(1, limit | 0);
    this._nextId = 1;
  }

  spawn({
    x = 0,
    y = 0,
    vx = 0,
    vy = 0,
    radius = 8,
    life = 2,
    gravity = 0,
    drag = 0,
    angle = null,
    spin = 0,
    faceVelocity = true,
    pierce = false,
    maxHits = pierce ? Infinity : 1,
    hitCooldown = 0,
    homing = 0,
    target = null,
    bounce = 0,
    bounds = null,
    data = null,
  } = {}) {
    const p = {
      id: this._nextId++,
      x, y, vx, vy,
      radius,
      life,
      maxLife: life,
      age: 0,
      gravity,
      drag,
      angle: angle ?? Math.atan2(vy, vx),
      spin,
      faceVelocity,
      pierce,
      maxHits,
      hitCooldown,
      homing,
      target,
      bounce,
      bounds,
      data,
      hits: 0,
      alive: true,
      _hitAt: new Map(),
    };
    this.items.push(p);
    if (this.items.length > this.limit) this.items.shift();
    return p;
  }

  /** Advances all projectiles. Returns the number of live projectiles. */
  update(dt, targets = [], onHit = null) {
    if (!(dt > 0)) return this.items.length;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const p = this.items[i];
      p.age += dt;
      p.life -= dt;
      if (p.life <= 0 || !p.alive) {
        p.alive = false;
        this.items.splice(i, 1);
        continue;
      }

      // Homing: steer the current heading toward the target at `homing` rad/s.
      if (p.homing > 0 && p.target) {
        const tx = p.target.x, ty = p.target.y;
        if (Number.isFinite(tx) && Number.isFinite(ty)) {
          const speed = Math.hypot(p.vx, p.vy);
          if (speed > 1e-6) {
            const current = Math.atan2(p.vy, p.vx);
            const desired = Math.atan2(ty - p.y, tx - p.x);
            const diff = wrapAngle(desired - current);
            const turn = Math.max(-p.homing * dt, Math.min(p.homing * dt, diff));
            const next = current + turn;
            p.vx = Math.cos(next) * speed;
            p.vy = Math.sin(next) * speed;
          }
        }
      }

      p.vy += p.gravity * dt;
      if (p.drag > 0) {
        const k = Math.max(0, 1 - p.drag * dt);
        p.vx *= k;
        p.vy *= k;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      if (p.spin !== 0) p.angle += p.spin * dt;
      else if (p.faceVelocity) p.angle = Math.atan2(p.vy, p.vx);

      // Rectangular bounds bounce (radius-aware); each reflection spends one bounce.
      if (p.bounds && p.bounce > 0) {
        const b = p.bounds;
        if (b.left != null && p.x - p.radius < b.left) {
          p.x = b.left + p.radius;
          p.vx = Math.abs(p.vx);
          p.bounce--;
        } else if (b.right != null && p.x + p.radius > b.right) {
          p.x = b.right - p.radius;
          p.vx = -Math.abs(p.vx);
          p.bounce--;
        }
        if (b.top != null && p.y - p.radius < b.top) {
          p.y = b.top + p.radius;
          p.vy = Math.abs(p.vy);
          p.bounce--;
        } else if (b.bottom != null && p.y + p.radius > b.bottom) {
          p.y = b.bottom - p.radius;
          p.vy = -Math.abs(p.vy);
          p.bounce--;
        }
      }

      if (targets?.length) {
        let consumed = false;
        for (let j = 0; j < targets.length; j++) {
          const t = targets[j];
          if (!t || t.dead) continue;
          const id = t.id ?? t;
          const last = p._hitAt.get(id);
          if (last != null && (!p.hitCooldown || p.age - last < p.hitCooldown)) continue;
          const rr = p.radius + (t.radius ?? t.hitRadius ?? 0);
          const dx = p.x - t.x, dy = p.y - t.y;
          if (dx * dx + dy * dy > rr * rr) continue;

          p.hits++;
          p._hitAt.set(id, p.age);
          onHit?.(p, t);

          if (!p.alive) { consumed = true; break; }
          if (!p.pierce || p.hits >= p.maxHits) { p.alive = false; consumed = true; break; }
        }
        if (consumed) {
          this.items.splice(i, 1);
          continue;
        }
      }
    }
    return this.items.length;
  }

  clear() {
    this.items.length = 0;
  }

  get count() {
    return this.items.length;
  }
}
