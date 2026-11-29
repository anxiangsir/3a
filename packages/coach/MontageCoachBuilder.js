// Automatic data-driven move-hint & Link-Time slow-motion coach script builder (`3a/coach`).
// Integrates `Animator` montage `playRate` / `speedRate` curves so variable-speed delayed-attack impact timestamps,
// multi-hit dodge rhythm lanes, jump-dodge shockwaves (`groundSmash`), parry-block warnings, and post-combo
// punish windows work automatically for any 3D boss with zero hardcoded frame timestamps.

/**
 * Integrates variable `playRate` / `speedRate` windows across `[0, duration]` into a piecewise-linear
 * lookup table mapping animation clip time -> elapsed real seconds (`dt` at `1.0x` actor speed).
 */
export function buildClipRealTimeMap(clipMeta, sampleStep = 1 / 120) {
  const dur = Math.max(0, clipMeta?.duration ?? 0);
  if (dur <= 0) return { dur: 0, step: sampleStep, realAt: new Float32Array([0]) };
  const events = clipMeta.events || [];
  const rateWindows = events.filter((e) => e.type === "playRate" || e.type === "speedRate");
  if (!rateWindows.length) return { dur, step: 0, realAt: null };

  const n = Math.max(2, Math.ceil(dur / sampleStep) + 1);
  const dtClip = dur / (n - 1);
  const realAt = new Float32Array(n);
  let acc = 0;
  for (let i = 1; i < n; i++) {
    const mid = (i - 0.5) * dtClip;
    let rate = 1;
    for (let j = 0; j < rateWindows.length; j++) {
      const w = rateWindows[j];
      if (mid >= w.start && mid < w.end) {
        if (w.keys?.length) {
          const keys = w.keys;
          if (mid <= keys[0][0]) rate *= Math.max(0.05, keys[0][1]);
          else if (mid >= keys[keys.length - 1][0]) rate *= Math.max(0.05, keys[keys.length - 1][1]);
          else {
            for (let k = 1; k < keys.length; k++) {
              if (mid <= keys[k][0]) {
                const [t0, v0] = keys[k - 1];
                const [t1, v1] = keys[k];
                const v = v0 + ((v1 - v0) * (mid - t0)) / Math.max(1e-6, t1 - t0);
                rate *= Math.max(0.05, v);
                break;
              }
            }
          }
        } else {
          rate *= Math.max(0.05, w.rate ?? 1);
        }
      }
    }
    acc += dtClip / Math.max(0.05, rate);
    realAt[i] = acc;
  }
  return { dur, step: dtClip, realAt };
}

/** Evaluates real seconds elapsed between `fromClipTime` and `toClipTime` using a prebuilt map. */
export function clipSpanToRealSeconds(map, fromClipTime, toClipTime) {
  if (toClipTime <= fromClipTime) return 0;
  if (!map?.realAt) return toClipTime - fromClipTime;
  const evalAt = (t) => {
    const clamped = Math.max(0, Math.min(map.dur, t));
    const idx = clamped / map.step;
    const i0 = Math.min(map.realAt.length - 1, idx | 0);
    const i1 = Math.min(map.realAt.length - 1, i0 + 1);
    const frac = idx - i0;
    return map.realAt[i0] + (map.realAt[i1] - map.realAt[i0]) * frac;
  };
  return Math.max(0, evalAt(toClipTime) - evalAt(fromClipTime));
}

/** Extracts clustered impact threats (`sweep`, `bullet`, `groundSmash`) from normalized montage events. */
export function extractMontageThreats(clipMeta, { minClusterGap = 0.22 } = {}) {
  const events = clipMeta?.events || [];
  const raw = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.type === "sweep" || e.type === "hit") {
      const s = e.start ?? e.time ?? 0;
      raw.push({ clipAt: s, clipEnd: e.end ?? s + 0.12, kind: "sweep" });
    } else if (e.type === "groundSmash") {
      const s = e.time ?? e.start ?? 0;
      raw.push({ clipAt: s, clipEnd: e.end ?? s + 0.14, kind: "groundSmash" });
    } else if (e.type === "bullet" || e.type === "projectile") {
      const s = e.start ?? e.time ?? 0;
      raw.push({ clipAt: s, clipEnd: e.end ?? s + 0.15, kind: "bullet" });
    }
  }
  raw.sort((a, b) => a.clipAt - b.clipAt);

  const merged = [];
  for (const item of raw) {
    const prev = merged[merged.length - 1];
    if (prev && item.clipAt - prev.clipAt < minClusterGap) {
      if (item.kind === "groundSmash") prev.kind = "groundSmash";
      prev.clipEnd = Math.max(prev.clipEnd, item.clipEnd);
    } else {
      merged.push({ ...item });
    }
  }
  return merged;
}

/**
 * Builds a complete `CoachEngine` encounter script factory from any `CombatWorld`'s active boss(es).
 * Automatically reads `Animator` montage threat windows + variable `playRate` curves, announces moves
 * (triggering Link-Time slow-motion), grades `Space` dodges / `jumpKey` shockwave jumps, warns on
 * active block buffs, and prompts post-combo punish windows.
 */
export function createMontageCoachScript(world, {
  moveCatalog = {},
  blockBuffIds = [],
  dodgeKey = "Space",
  jumpKey = null,
  lightKey = "Mouse0",
  heavyKey = "Mouse2",
  earlyWindow = 0.22,
  lateWindow = 0.08,
  maxLeadSec = 1.65,
  punishMaxDist = 7.5,
  labels = {},
} = {}) {
  const L = {
    defaultTarget: "Boss",
    dodgeLabel: "Dodge",
    jumpLabel: "Jump / Dodge",
    lightComboLabel: "Light Combo",
    heavyFinisherLabel: "Heavy Finisher",
    punishStrikeLabel: "Punish",
    blockWarnTitle: "Guard Stance — Hold Attack!",
    blockWarnHint: "Front light attacks will rebound and charge a counter; wait or break guard with a heavy skill",
    immoTitle: "Target Stunned — Punish Now!",
    immoHint: "Chain light attacks into a heavy finisher before recovery",
    punishTitle: "Recovery Opening — Counter!",
    punishHint: "Land 2–3 quick hits during recovery, then watch the next startup",
    defaultIntro: "Read the startup cadence and press Dodge as the cursor enters the highlighted sweetspot",
    defaultHint: "Press Dodge inside the highlighted timing window",
    moveFallbackName: (bossName, skillId, threatsCount) =>
      `${bossName}${threatsCount >= 3 ? ` · ${threatsCount}-Hit Combo` : " · Heavy Attack"} (${skillId})`,
    ...labels,
  };

  const mapCache = new WeakMap();
  const threatsCache = new WeakMap();
  const blockSet = new Set(blockBuffIds.map(String));

  const getMap = (meta) => {
    let m = mapCache.get(meta);
    if (!m) mapCache.set(meta, (m = buildClipRealTimeMap(meta)));
    return m;
  };
  const getThreats = (meta) => {
    let t = threatsCache.get(meta);
    if (!t) threatsCache.set(meta, (t = extractMontageThreats(meta)));
    return t;
  };

  return (ctx) => {
    let lastSkillToken = null;
    let lastThreatIdx = -1;
    let lastPunishToken = null;

    const pickActiveBoss = () => {
      const list = world.bosses?.length ? world.bosses : (world.boss ? [world.boss] : []);
      let best = null;
      let bestDist = Infinity;
      const p = world.player?.ch?.position;
      for (const b of list) {
        if (!b?.alive) continue;
        const d = p ? Math.hypot(b.ch.position.x - p.x, b.ch.position.z - p.z) : 0;
        const attackingBonus = b.state === "skill" && !b.brain?.skill?.reaction ? -100 : 0;
        if (d + attackingBonus < bestDist) {
          bestDist = d + attackingBonus;
          best = b;
        }
      }
      return best;
    };

    return {
      get name() {
        const b = pickActiveBoss();
        return b?.d?.name || b?.id || L.defaultTarget;
      },
      reset() {
        lastSkillToken = null;
        lastThreatIdx = -1;
        lastPunishToken = null;
      },
      update() {
        const boss = pickActiveBoss();
        const player = world.player;
        if (!boss?.alive || !player?.alive) return;

        // 1. Immobilized / stunned punish prompt
        if (boss.hasState?.("immobilized")) {
          if (ctx.current?.kind !== "punish:immo") {
            ctx.show({
              kind: "punish:immo",
              title: L.immoTitle,
              hint: L.immoHint,
              type: "punish",
              steps: [
                { key: lightKey, label: L.lightComboLabel },
                { key: heavyKey, label: L.heavyFinisherLabel },
              ],
              endsAt: ctx.now + 2.8,
            });
          }
          return;
        }

        // 2. Active parry / guard stance warning
        for (const bid of blockSet) {
          if (boss.hasBuff?.(bid)) {
            if (ctx.current?.kind !== `block:${bid}`) {
              ctx.announce({ key: `block:${bid}`, name: L.blockWarnTitle, intro: L.blockWarnHint, slow: false });
            }
            return;
          }
        }

        const cur = boss.ch?.cur;
        const skillObj = boss.brain?.skill;
        if (boss.state !== "skill" || !cur?.meta || !skillObj || skillObj.reaction) {
          if (lastSkillToken && lastPunishToken !== lastSkillToken && boss.brain?.aware && !ctx.current) {
            const dist = Math.hypot(
              boss.ch.position.x - player.ch.position.x,
              boss.ch.position.z - player.ch.position.z,
            );
            lastPunishToken = lastSkillToken;
            if (dist <= punishMaxDist) {
              ctx.show({
                kind: `punish:${lastSkillToken}`,
                title: L.punishTitle,
                hint: L.punishHint,
                type: "punish",
                steps: [{ key: lightKey, label: L.punishStrikeLabel }],
                endsAt: ctx.now + 1.15,
              });
            }
          }
          return;
        }

        const skillId = String(skillObj.id);
        const clipName = cur.name || skillObj.clip || "";
        const token = `${boss.id}:${skillId}:${cur.playId ?? clipName}`;
        if (token !== lastSkillToken) {
          lastSkillToken = token;
          lastThreatIdx = -1;
        }

        const threats = getThreats(cur.meta);
        if (!threats.length) return;

        const bossTitle = boss.d?.name || boss.id || L.defaultTarget;
        const catEntry = moveCatalog[skillId] || moveCatalog[clipName] || null;
        const moveName = catEntry?.name || L.moveFallbackName(bossTitle, skillId, threats.length);
        const moveIntro = catEntry?.intro || L.defaultIntro;

        ctx.announce({
          key: `${boss.id}:${skillId}`,
          name: moveName,
          intro: moveIntro,
          slow: catEntry?.slow !== false,
        });

        // Find the next upcoming impact window
        const clipTime = cur.time ?? 0;
        let nextIdx = -1;
        for (let i = 0; i < threats.length; i++) {
          if (threats[i].clipEnd >= clipTime - 0.02 && i > lastThreatIdx) {
            nextIdx = i;
            break;
          }
        }
        if (nextIdx < 0 || ctx.current?.kind === `dodge:${token}:${nextIdx}`) return;

        const threat = threats[nextIdx];
        const rtMap = getMap(cur.meta);
        const leadSec = clipSpanToRealSeconds(rtMap, clipTime, threat.clipAt);
        if (leadSec > maxLeadSec || leadSec < -lateWindow) return;

        lastThreatIdx = nextIdx;
        const impactAt = ctx.now + Math.max(0.02, leadSec);
        const isJump = threat.kind === "groundSmash" && !!jumpKey;
        const stepKey = isJump ? [dodgeKey, jumpKey] : dodgeKey;
        const stepLabel = isJump
          ? L.jumpLabel
          : (threats.length > 1 ? `${L.dodgeLabel} (${nextIdx + 1}/${threats.length})` : L.dodgeLabel);

        ctx.show({
          kind: `dodge:${token}:${nextIdx}`,
          title: moveName,
          hint: catEntry?.hint || L.defaultHint,
          type: "dodge",
          steps: [
            {
              key: stepKey,
              label: stepLabel,
              at: impactAt,
              early: Math.min(earlyWindow, Math.max(0.08, leadSec * 0.85)),
              late: lateWindow,
            },
          ],
          endsAt: impactAt + lateWindow + 0.14,
        });
      },
    };
  };
}
