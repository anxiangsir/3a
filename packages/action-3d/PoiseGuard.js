// Souls-style stance/poise durability meter, front critical riposte alignment,
// and directional shield guard + stability / elemental chip damage resolver.

function wrapAngle(a) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

/**
 * Tracks superArmor / stance poise (`maxPoise`), delayed recovery (`regenDelay`, `regenRate`),
 * airborne knock deferral (`airLiftThreshold`), and front critical-hit riposte eligibility.
 */
export class PoiseMeter {
  constructor({
    maxPoise = 80,
    regenDelay = 6.0,
    regenRate = 13.0,
    airLiftThreshold = 0.55,
  } = {}) {
    this.maxPoise = maxPoise;
    this.regenDelay = regenDelay;
    this.regenRate = regenRate;
    this.airLiftThreshold = airLiftThreshold;
    this.poise = maxPoise;
    this.wait = 0;
  }

  reset() {
    this.poise = this.maxPoise;
    this.wait = 0;
  }

  update(dt, { paused = false } = {}) {
    if (paused) return this.poise;
    if (this.wait > 0) {
      this.wait = Math.max(0, this.wait - dt);
    } else if (this.poise < this.maxPoise) {
      this.poise = Math.min(this.maxPoise, this.poise + this.regenRate * dt);
    }
    return this.poise;
  }

  /**
   * Applies `amount` of stance/poise damage. Returns `true` when stance breaks (`poise <= 0`).
   * If `lift > airLiftThreshold`, clamps `poise = 1` so airborne units finish landing before kneeling.
   */
  applyDamage(amount, { lift = 0, immune = false } = {}) {
    if (immune || !(amount > 0)) return false;
    this.poise -= amount;
    this.wait = this.regenDelay;
    if (this.poise <= 0) {
      if (lift > this.airLiftThreshold) {
        this.poise = 1;
        return false;
      }
      this.poise = this.maxPoise;
      this.wait = 0;
      return true;
    }
    return false;
  }

  /** Checks whether `attackerPos` stands inside `targetPos`'s front critical-hit cone during stance break. */
  canRiposte(attackerPos, targetPos, targetYaw, {
    active = true,
    time = 0.5,
    minTime = 0.12,
    maxTime = 2.75,
    maxDist = 3.05,
    minDist = 0.1,
    minDot = 0.35,
  } = {}) {
    if (!active || time < minTime || time > maxTime) return false;
    const dx = attackerPos.x - targetPos.x;
    const dz = attackerPos.z - targetPos.z;
    const dist = Math.hypot(dx, dz);
    if (dist > maxDist || dist < minDist) return false;
    const dot = (dx * Math.sin(targetYaw) + dz * Math.cos(targetYaw)) / dist;
    return dot >= minDot;
  }

  /** Snaps `attacker` (`{ pos, yaw, lift }`) onto the front critical-riposte point of `target` (`standoff` m ahead). */
  alignRipostePair(attacker, target, standoff = 2.05) {
    target.lift = 0;
    const fx = Math.sin(target.yaw);
    const fz = Math.cos(target.yaw);
    attacker.pos.set(target.pos.x + fx * standoff, target.pos.y, target.pos.z + fz * standoff);
    attacker.yaw = wrapAngle(target.yaw + Math.PI);
    attacker.lift = 0;
    this.reset();
  }
}

/**
 * Evaluates a directional shield guard against an incoming hit.
 * - `shield`: `{ phys: 0..100, elem: 0..100, stability: 0..100, minFrontDot?: number }`
 * - Returns `{ guarded, outcome: "block" | "break" | "hit", hpDamage, staminaSpent }`.
 */
export function resolveShieldGuard({
  guarding = false,
  defenderPos,
  defenderYaw,
  defenderHp,
  defenderStamina,
  attackerPos,
  damage,
  elemShare = 0,
  staminaImpact = damage,
  shield,
}) {
  if (guarding && shield) {
    const dx = attackerPos.x - defenderPos.x;
    const dz = attackerPos.z - defenderPos.z;
    const dist = Math.hypot(dx, dz);
    const minDot = shield.minFrontDot ?? 0.26;
    if (dist < 1e-6 || dx * Math.sin(defenderYaw) + dz * Math.cos(defenderYaw) >= dist * minDot) {
      const physCut = shield.phys ?? 100;
      const elemCut = shield.elem ?? shield.holy ?? 0;
      const stability = shield.stability ?? 0;
      const staminaSpent = staminaImpact * (1 - stability / 100);
      const cutPct = ((1 - elemShare) * physCut + elemShare * elemCut) / 100;
      const hpDamage = Math.round(damage * (1 - cutPct));
      const nextHp = Math.max(0, defenderHp - hpDamage);
      const nextStamina = Math.max(0, defenderStamina - staminaSpent);
      if (nextHp > 0) {
        return {
          guarded: true,
          outcome: nextStamina <= 0 ? "break" : "block",
          hpDamage,
          staminaSpent,
        };
      }
      return {
        guarded: false,
        outcome: "hit",
        hpDamage,
        staminaSpent,
      };
    }
  }
  return {
    guarded: false,
    outcome: "hit",
    hpDamage: damage,
    staminaSpent: 0,
  };
}
