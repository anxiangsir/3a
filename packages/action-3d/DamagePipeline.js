// Data-driven damage formula pipeline (with UE elemental non-crit / zero-variance semantics).
const defaultRng = () => Math.random();

export function computeDamage(model, attackerStats, victim, effect, rng = null) {
  const rand = rng || defaultRng;
  const p = model.params;
  const vs = victim.stats;
  const pre =
    (attackerStats.attack * (effect.damageMult ?? 0) + (effect.flatDamage ?? 0)) *
    Math.max(
      p.minPreMultiplier,
      (1 - (vs.dmgDef ?? 0) / 10000) * (1 + (attackerStats.dmgAddition ?? 0) / 10000),
    );
  const T = attackerStats.trueDamageRatio ?? 0;
  const desired = victim.isPlayer ? p.playerDesiredHp : victim.maxHp;
  const trueD = (pre * T * victim.maxHp) / Math.max(desired, 1);
  const def = vs.defense ?? 0;
  const defMul = 1 - (p.defA * def) / (p.defB + p.defC * Math.abs(def));
  const isElemental = p.elementalNoCrit !== false && ((effect.element ?? 0) > 0 || (effect.damageType ?? 0) >= 3);
  const roll = isElemental ? 10001 : 1 + Math.floor(rand() * 10000);
  const isCrit = !isElemental && roll <= (attackerStats.critRate ?? 0);
  const crit = isCrit ? Math.max(1, p.critBase + (attackerStats.critMultiplier ?? 0) / 10000) : 1;
  const noise = isElemental ? 1 : p.noiseMin + rand() * (p.noiseMax - p.noiseMin);
  const physD = pre * (1 - T) * defMul * crit * noise;
  return { damage: Math.floor(trueD + physD), crit: isCrit, elemental: isElemental };
}
