// 2D lane-combat primitives: 3-tier layered armor damage (bypassable shield -> helmet -> body),
// straight / piercing / parabolic lobbed projectiles, and floating text popups + banner queue.
// Extracted from Plants vs. Zombies (I, Zombie Endless).

/**
 * Applies damage through a 3-layer armor model (`armor2` front shield -> `armor1` headgear -> `hp`).
 * Piercing or lobbed attacks (`bypassArmor2: true`) skip `armor2` (e.g. Fume-shroom / lobbed catapults vs Screen Door).
 * Returns transition flags suitable for driving ReanimPlayer part visibility / damage-stage swaps.
 */
export function applyLayeredDamage(entity, amount, { bypassArmor2 = false, chillDuration = 0, explosive = false } = {}) {
  let rem = Math.max(0, amount);
  let armor2Damage = 0;
  let armor1Damage = 0;
  let bodyDamage = 0;
  let armor2Broken = false;
  let armor1Broken = false;

  if (chillDuration > 0 && !bypassArmor2 && (entity.armor2 ?? 0) > 0) {
    // Front shield absorbs chill unless bypassed
  } else if (chillDuration > 0) {
    entity.chillTimer = Math.max(entity.chillTimer ?? 0, chillDuration);
  }

  if (rem > 0 && !bypassArmor2 && (entity.armor2 ?? 0) > 0) {
    const take = Math.min(entity.armor2, rem);
    entity.armor2 -= take;
    armor2Damage = take;
    rem -= take;
    if (entity.armor2 <= 0) {
      entity.armor2 = 0;
      armor2Broken = true;
    }
  }

  if (rem > 0 && (entity.armor1 ?? 0) > 0) {
    const take = Math.min(entity.armor1, rem);
    entity.armor1 -= take;
    armor1Damage = take;
    rem -= take;
    if (entity.armor1 <= 0) {
      entity.armor1 = 0;
      armor1Broken = true;
    }
  }

  if (rem > 0 && (entity.hp ?? 0) > 0) {
    const take = Math.min(entity.hp, rem);
    entity.hp -= take;
    bodyDamage = take;
    rem -= take;
  }

  const killed = (entity.hp ?? 0) <= 0;
  if (killed) entity.dead = true;

  // Normalized 3-tier armor wear stage (0 = pristine, 1 = chipped, 2 = heavily damaged, 3 = broken)
  const calcStage = (cur, max) => {
    if (!max || max <= 0 || cur <= 0) return 3;
    const ratio = cur / max;
    return ratio > 0.66 ? 0 : ratio > 0.33 ? 1 : 2;
  };

  return {
    armor2Damage,
    armor1Damage,
    bodyDamage,
    totalDamage: armor2Damage + armor1Damage + bodyDamage,
    armor2Broken,
    armor1Broken,
    armor1Stage: calcStage(entity.armor1 ?? 0, entity.maxArmor1 ?? 0),
    armor2Stage: calcStage(entity.armor2 ?? 0, entity.maxArmor2 ?? 0),
    explosive,
    killed,
  };
}

/**
 * 2D lane projectile simulator supporting straight shots, piercing shots, and parabolic lobbed arcs
 * with splash radius and hit callbacks.
 */
export class Projectile2DSystem {
  constructor() {
    this.items = [];
    this._nextId = 1;
  }

  spawn({
    kind = "straight", // "straight" | "pierce" | "lob"
    row = 0,
    x = 0,
    y = 0,
    vx = 360,
    vy = 0,
    targetX = null,
    targetY = null,
    flightTime = 0.65,
    arcHeight = 95,
    damage = 20,
    radius = 16,
    splashRadius = 0,
    bypassArmor2 = false,
    chillDuration = 0,
    maxX = 1200,
    minX = -100,
    data = null,
  }) {
    const p = {
      id: this._nextId++,
      kind,
      row,
      x,
      y,
      startX: x,
      startY: y,
      vx,
      vy,
      targetX: targetX ?? x + vx * flightTime,
      targetY: targetY ?? y,
      flightTime: Math.max(0.05, flightTime),
      arcHeight,
      elapsed: 0,
      damage,
      radius,
      splashRadius,
      bypassArmor2: bypassArmor2 || kind === "pierce" || kind === "lob",
      chillDuration,
      minX,
      maxX,
      hitIds: new Set(),
      data,
      alive: true,
    };
    this.items.push(p);
    return p;
  }

  /**
   * Advances projectiles and checks hits against `targets`.
   * Calls `onHit(projectile, target, damageResult)` for each hit.
   */
  update(dt, targets = [], onHit = null) {
    if (!(dt > 0)) return;
    for (let i = this.items.length - 1; i >= 0; i--) {
      const p = this.items[i];
      p.elapsed += dt;

      if (p.kind === "lob") {
        const t = Math.min(1, p.elapsed / p.flightTime);
        p.x = p.startX + (p.targetX - p.startX) * t;
        p.y = p.startY + (p.targetY - p.startY) * t - 4 * p.arcHeight * t * (1 - t);
        if (t >= 1) {
          this._resolveImpact(p, targets, onHit);
          p.alive = false;
          this.items.splice(i, 1);
        }
        continue;
      }

      p.x += p.vx * dt;
      p.y += p.vy * dt;

      if (p.x < p.minX || p.x > p.maxX) {
        p.alive = false;
        this.items.splice(i, 1);
        continue;
      }

      for (let j = 0; j < targets.length; j++) {
        const tgt = targets[j];
        if (!tgt || tgt.dead || tgt.row !== p.row) continue;
        if (p.hitIds.has(tgt.id ?? tgt)) continue;
        const hitR = p.radius + (tgt.hitRadius ?? 22);
        if (Math.abs(tgt.x - p.x) <= hitR) {
          p.hitIds.add(tgt.id ?? tgt);
          const res = applyLayeredDamage(tgt, p.damage, {
            bypassArmor2: p.bypassArmor2,
            chillDuration: p.chillDuration,
          });
          onHit?.(p, tgt, res);
          if (p.kind !== "pierce") {
            if (p.splashRadius > 0) this._applySplash(p, targets, tgt, onHit);
            p.alive = false;
            this.items.splice(i, 1);
            break;
          }
        }
      }
    }
  }

  _resolveImpact(p, targets, onHit) {
    const hitRange = Math.max(p.radius, p.splashRadius || 28);
    for (let j = 0; j < targets.length; j++) {
      const tgt = targets[j];
      if (!tgt || tgt.dead || tgt.row !== p.row) continue;
      if (Math.abs(tgt.x - p.x) <= hitRange + (tgt.hitRadius ?? 20)) {
        const res = applyLayeredDamage(tgt, p.damage, {
          bypassArmor2: p.bypassArmor2,
          chillDuration: p.chillDuration,
        });
        onHit?.(p, tgt, res);
        if (!(p.splashRadius > 0)) break;
      }
    }
  }

  _applySplash(p, targets, primary, onHit) {
    for (let j = 0; j < targets.length; j++) {
      const tgt = targets[j];
      if (!tgt || tgt.dead || tgt === primary) continue;
      if (Math.abs((tgt.row ?? 0) - p.row) > 1) continue;
      if (Math.abs(tgt.x - p.x) <= p.splashRadius) {
        const res = applyLayeredDamage(tgt, Math.round(p.damage * 0.5), {
          bypassArmor2: true,
          chillDuration: p.chillDuration,
        });
        onHit?.(p, tgt, res);
      }
    }
  }

  clear() {
    this.items.length = 0;
  }
}

/** Pooled floating text pops (`+25`, `BOOM!`) and timed banner queue for 2D Canvas HUDs. */
export class FloatingFeedback2D {
  constructor() {
    this.pops = [];
    this.banners = [];
  }

  spawnPop({ text, x, y, color = "#ffd447", vy = -38, duration = 0.9 }) {
    const rec = { text, x, y, color, vy, age: 0, duration };
    this.pops.push(rec);
    return rec;
  }

  pushBanner({ title, subtitle = "", duration = 2.2 }) {
    const rec = { title, subtitle, age: 0, duration };
    this.banners.push(rec);
    return rec;
  }

  get activeBanner() {
    return this.banners[0] || null;
  }

  update(dt) {
    if (!(dt > 0)) return;
    for (let i = this.pops.length - 1; i >= 0; i--) {
      const p = this.pops[i];
      p.age += dt;
      p.y += p.vy * dt;
      if (p.age >= p.duration) this.pops.splice(i, 1);
    }
    if (this.banners.length) {
      const b = this.banners[0];
      b.age += dt;
      if (b.age >= b.duration) this.banners.shift();
    }
  }

  clear() {
    this.pops.length = 0;
    this.banners.length = 0;
  }
}
