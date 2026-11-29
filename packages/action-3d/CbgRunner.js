// Condition Behavior Graph (CBG) rule runner: handles montage tag triggers, polled conditional rules, and target-death hooks.
const cmp = (op, a, b) =>
  op === "<=" ? a <= b
  : op === "<" ? a < b
  : op === ">=" ? a >= b
  : op === ">" ? a > b
  : op === "==" ? a === b
  : false;

export class CbgRunner {
  constructor(brain, cbgData) {
    this.b = brain;
    this.cbg = cbgData || { rules: [] };
    this.cooldown = new Map();
    this._evBuf = [];
    this._rel = { dist: Infinity, angle: 0, yawTo: 0, dz: 0 };
  }

  reset() {
    this.cooldown.clear();
  }

  tick(dt) {
    const b = this.b, a = b.actor;
    for (const [k, v] of this.cooldown) this.cooldown.set(k, v - dt);
    const rules = this.cbg.rules;
    if (!rules?.length) return;
    const crossed = a.state === "skill" ? a.ch.crossed("behavior", this._evBuf) : null;
    const hasCrossed = !!(crossed && crossed.length);
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i];
      const t = rule.trigger;
      if (t.type === "montageTag") {
        if (hasCrossed) {
          for (let j = 0; j < crossed.length; j++) {
            if (crossed[j].tag === t.tag) {
              b.log({ ev: "cbgTag", tag: t.tag, node: rule.node });
              this.runAction(rule.action);
              break;
            }
          }
        }
      } else if (t.type === "poll") {
        if ((this.cooldown.get(rule.node) ?? 0) > 0) continue;
        if (this.testConditions(t)) {
          this.cooldown.set(rule.node, t.cooldown ?? 0);
          this.runAction(rule.action);
        }
      }
    }
  }

  onKilledTarget() {
    for (const rule of this.cbg.rules || []) {
      if (rule.trigger.type === "killedPlayer") this.runAction(rule.action);
    }
  }

  _evalCondition(c, unit) {
    const b = this.b, a = b.actor, foe = b.opponent;
    let ok;
    switch (c.type) {
      case "hasBuff":
        ok = unit === "self" ? a.hasBuff(c.buff) : foe?.hasBuff?.(c.buff) ?? false;
        break;
      case "simpleState":
        ok = c.state === "Immobilizing"
          ? a.hasState("immobilized")
          : c.state === "Frozen"
            ? a.hasState("frozen")
            : a.hasState(c.state);
        break;
      case "castingSkill": {
        const curId = String(unit === "self" ? a.currentSkillId() : foe?.currentSkillId?.());
        ok = false;
        const list = c.skills;
        for (let i = 0; i < list.length; i++) {
          if (String(list[i]) === curId) { ok = true; break; }
        }
        break;
      }
      case "hpPct":
        ok = cmp(c.op, a.hpPct, c.value);
        break;
      case "distance":
        ok = cmp(c.op, b.relation(this._rel).dist, c.value);
        break;
      case "skillOnCooldown":
        ok = b.onCooldown(c.skill);
        break;
      default:
        console.warn("[3a CBG] unknown condition", c.type);
        ok = false;
    }
    return c.not ? !ok : ok;
  }

  testConditions(n) {
    const conds = n.conditions;
    if (!conds?.length) return n.match !== "any";
    const unit = n.unit === "player" ? "player" : "self";
    if (n.match === "any") {
      for (let i = 0; i < conds.length; i++) {
        if (this._evalCondition(conds[i], unit)) return true;
      }
      return false;
    }
    for (let i = 0; i < conds.length; i++) {
      if (!this._evalCondition(conds[i], unit)) return false;
    }
    return true;
  }

  runAction(act) {
    if (!act) return;
    const b = this.b;
    switch (act.do) {
      case "cast":
        if (!b.skills[String(act.skill)]) {
          b.log({ ev: "cbgCastMissing", skill: act.skill });
          return;
        }
        b.cast(act.skill, act.section ?? null, "CBG");
        return;
      case "if":
        return this.runAction(this.testConditions(act) ? act.then : act.else);
      case "random":
        return this.runAction(Math.random() < act.chance ? act.then : act.else);
      case "sequence":
        for (const s of act.steps) this.runAction(s);
        return;
      case "addBuff":
        b.actor.addBuff(act.buff);
        return;
      case "removeBuff":
        b.actor.removeBuff(act.buff);
        return;
      case "triggerEffect":
        b.triggerEffect(act.effect);
        return;
      case "voiceLine":
        b.log({ ev: "voiceLine", ids: act.ids });
        return;
      default:
        console.warn("[3a CBG] unknown action", act.do);
    }
  }
}
