// Behavior tree executor supporting selectors, sequences, decorators, observer aborts
// (Self / LowerPriority / Both), weighted combo chaining, EQS strafe tasks, waits, buff tasks,
// `forceSuccess` nodes and `once` nodes (run at most once per fight, e.g. a one-shot phase transition).
// Decorators: fsmState, hpPctAtMost, distanceAtMost/AtLeast, comboBudgetAtMost, watchTimeRemaining,
// hasBuff, targetHasBuff, buffLayer (stack count above / below a value), skillReady, targetInAngle, hasTarget,
// probability, cooldown (UE's BTDecorator_Cooldown: the node passes again `seconds` after it last finished).
import * as THREE from "three";
import { pickStrafePoint } from "./EqsSampler.js";

const randRange = (a, b) => a + Math.random() * (b - a);
const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const _dir = new THREE.Vector3();
const _rel = { dist: Infinity, angle: 0, yawTo: 0, dz: 0 };
const _fwd = new THREE.Vector3();
const _warnedDecorators = new Set();

function sectorOf(a) {
  if (a >= 0) return Math.min(3, Math.floor(a / 45));
  return 4 + Math.min(3, Math.floor((a + 180) / 45));
}

function weightedLength(lw) {
  const total = lw.reduce((s, x) => s + x.weight, 0);
  let r = Math.random() * total;
  for (const x of lw) { r -= x.weight; if (r <= 0) return x.length; }
  return lw[lw.length - 1].length;
}

export function findBtService(node, type) {
  if (!node) return null;
  for (const s of node.services || []) if (s.type === type) return s;
  for (const c of node.children || []) {
    const r = findBtService(c, type);
    if (r) return r;
  }
  return null;
}

class ComboTask {
  constructor(brain, node) {
    this.b = brain;
    this.n = node;
  }

  start() {
    const b = this.b, n = this.n;
    this.length = Math.min(weightedLength(n.lengthWeights), n.stages.length);
    this.stage = 0;
    this.casted = new Set();
    this.prev = null;
    this.attemptedWindow = null;
    this.ending = false;
    this.turned = false;
    this.retry = 0;
    this.chasing = false;
    this.exited = false;

    const stage0 = n.stages[0].filter((id) => b.skills[String(id)]?.ai);
    if (b.actor.state === "skill" || stage0.every((id) => b.onCooldown(id))) {
      this.exit();
      return "success";
    }
    b.log({ ev: "combo", node: n.id, length: this.length });
    return "running";
  }

  exit() {
    if (!this.exited) {
      this.exited = true;
      this.b.comboBudget -= 1;
    }
  }

  abort() {
    if (this.n.interruptReducesBudget !== false) this.exit();
  }

  candidates(stage) {
    const b = this.b, rel = b.relation();
    const ids = [...new Set(this.n.stages[stage] || [])].map(String);
    const first = stage === 0 || !this.prev;
    const prevAi = this.prev ? b.skills[this.prev]?.ai : null;
    const out = [];
    for (const id of ids) {
      const s = b.skills[id];
      const ai = s?.ai;
      if (!ai || !b.actor.ch.has(s.clip)) continue;
      if (b.onCooldown(id)) continue;
      if (b.battleTime < (s.preCooldown ?? 0)) continue;
      if (rel.dist < ai.rangeMin || rel.dist > ai.rangeMax) continue;
      if (Math.abs(rel.dz) > ai.heightMax) continue;
      const sec = sectorOf(rel.angle);
      if (!ai.angleScores[sec]) continue;
      if (this.casted.has(id)) continue;

      const sc = b.aiData.scoreConfig;
      let score = ai.angleScores[sec];
      const last = b.lastCast.get(id);
      score += last == null
        ? ai.cooldownScoreMax
        : Math.min((b.battleTime - last) * ai.cooldownScorePerSec, ai.cooldownScoreMax);
      if (!ai.next?.length) score += stage === this.length - 1 ? sc.endSkillAddition : sc.endSkillSubtraction;
      if (first) score += sc.firstSkillRealComboAddition * (this.length - sc.firstSkillRealComboSkillReduceNum);
      else if (prevAi?.next?.map(String).includes(id)) score += sc.realComboAddition * stage;
      else if (Object.values(b.skills).some((o) => o.ai?.next?.map(String).includes(id))) {
        score += sc.otherComboSkillSubtraction * stage;
      }
      if (rel.dist >= ai.optimalMin && rel.dist <= ai.optimalMax) score += ai.optimalScore;
      out.push({ id, score });
    }
    return out;
  }

  pick(stage) {
    const c = this.candidates(stage);
    if (!c.length) return null;
    c.sort((x, y) => y.score - x.score);
    const top = Math.max(1, Math.floor((c.length * this.n.topRandomPercent) / 100));
    const p = c[Math.floor(Math.random() * top)].id;
    if (stage > 0 && this.prev) {
      const nx = this.b.skills[this.prev]?.ai?.next?.map(String) || [];
      if (!nx.includes(p)) return null;
    }
    return p;
  }

  castStage(id, section) {
    this.b.cast(id, section, this.n.id);
    this.casted.add(String(id));
    this.prev = String(id);
    this.stage++;
    this.attemptedWindow = null;
    this.chasing = false;
  }

  update(dt) {
    const b = this.b, a = b.actor;
    if (a.state === "hit" || a.state === "dead") { this.exit(); return "success"; }
    if (a.state === "skill") {
      if (b.skill && b.skill.id !== this.prev && b.skill.id !== "react") {
        this.prev = b.skill.id;
        this.casted.add(b.skill.id);
      }
      if (this.ending || this.stage >= this.length) return "running";
      const cw = a.ch.firstActiveEvent ? a.ch.firstActiveEvent("comboWindow") : a.ch.activeEvents("comboWindow")[0];
      if (cw && this.attemptedWindow !== cw) {
        this.attemptedWindow = cw;
        const p = this.pick(this.stage);
        if (p) this.castStage(p, "ing");
        else if (this.n.forceComboRelation && b.skills[this.prev]?.ai?.next?.length) this.ending = true;
      }
      return "running";
    }
    if (this.ending || (this.stage > 0 && this.stage >= this.length)) { this.exit(); return "success"; }
    const p = this.pick(this.stage);
    if (p) { this.castStage(p, null); return "running"; }
    if (this.stage > 0) { this.exit(); return "success"; }

    const rel = b.relation(_rel);
    if (!this.turned && this.n.useTurnSkills && Math.abs(rel.angle) > this.n.beginRotateAngle) {
      const ts = b.aiData.turnSkills;
      const small = Math.abs(rel.angle) <= ts.smallMaxAngle;
      const id = rel.angle < 0 ? (small ? ts.leftSmall : ts.leftBig) : (small ? ts.rightSmall : ts.rightBig);
      this.turned = true;
      if (!b.onCooldown(id) && b.cast(id, null, this.n.id + ":turn")) return "running";
    }

    const usableRanges = this.n.stages[0]
      .map((id) => String(id))
      .filter((id) => !b.onCooldown(id) && b.battleTime >= (b.skills[id]?.preCooldown ?? 0) && !this.casted.has(id))
      .map((id) => b.skills[id]?.ai?.rangeMax)
      .filter((rm) => rm != null && rm > 0);
    const lower = usableRanges.filter((rm) => rm < rel.dist);
    const targetDist = lower.length ? Math.max(1.5, Math.max(...lower) - 0.5) : 3.5;
    this.retry -= dt;
    const arrived = rel.dist <= targetDist;
    if (arrived && this.chasing) { this.chasing = false; this.retry = 0; }
    if (!arrived) {
      this.chasing = true;
      _dir.set(Math.sin(rel.yawTo), 0, Math.cos(rel.yawTo));
      b.locomote(_dir, b.runSpeed(this.n.moveSpeed), "move", dt);
    } else {
      b.idle();
      b.turnTowards(rel.yawTo, a.stats.turnSpeed, dt);
    }
    if (this.retry <= 0) { this.retry = 2; this.turned = false; }
    return "running";
  }
}

class EqsMoveTask {
  constructor(brain, node) {
    this.b = brain;
    this.n = node;
  }

  start() {
    const b = this.b, a = b.actor, foe = b.foe;
    if (!foe) return "failure";
    const best = pickStrafePoint(
      a.world.collision,
      a.ch.position,
      a.ch.forward(_fwd),
      foe.ch.position,
      b.aiData.eqs.generator,
      a.capsule.radius * 2,
    );
    if (!best) return "failure";
    this.goal = best;
    this.accept = this.n.acceptRadius + 2 * a.capsule.radius;
    this.time = 0;
    b.log({ ev: "eqsMove", goal: best.toArray().map((v) => +v.toFixed(1)) });
    return "running";
  }

  update(dt) {
    const b = this.b, a = b.actor, P = a.ch.position;
    _dir.set(this.goal.x - P.x, 0, this.goal.z - P.z);
    if (_dir.length() <= this.accept || a.state === "skill") { b.idle(); return "success"; }
    this.time += dt;
    if (this.time > 15) { b.idle(); return "failure"; }
    b.locomote(_dir.normalize(), b.runSpeed("RUN"), "target", dt);
    return "running";
  }

  abort() { this.b.idle(); }
}

class WaitTask {
  constructor(brain, node) {
    this.b = brain;
    this.n = node;
  }

  start() {
    const dev = this.n.deviation ?? 0;
    this.left = (this.n.seconds ?? 0) + (dev ? randRange(-dev, dev) : 0);
    if (this.left <= 0) return "success";
    this.b.idle();
    return "running";
  }

  update(dt) {
    this.left -= dt;
    return this.left <= 0 ? "success" : "running";
  }

  abort() {}
}

export class BehaviorTree {
  constructor(brain, tree) {
    this.b = brain;
    this.tree = tree;
    this.task = null;
    this.taskNode = null;
    this.path = null;
    this.ran = new Set();
    this.time = 0;
    this.cooldownEnd = new Map();
  }

  reset() {
    this.task = null;
    this.taskNode = null;
    this.path = null;
    this.ran.clear();
    this.time = 0;
    this.cooldownEnd.clear();
  }

  decoratorPass(dec) {
    const b = this.b;
    let ok;
    switch (dec.type) {
      case "fsmState": ok = b.fsm === dec.state || b.fsm.startsWith(dec.state + "_"); break;
      case "hpPctAtMost": ok = b.actor.hpPct <= dec.value; break;
      case "distanceAtMost": ok = b.relation(_rel).dist <= dec.value; break;
      case "distanceAtLeast": ok = b.relation(_rel).dist >= dec.value; break;
      case "comboBudgetAtMost": ok = b.comboBudget <= dec.value; break;
      case "watchTimeRemaining": ok = b.watchTime > 0; break;
      case "hasBuff": ok = b.actor.hasBuff(dec.buff); break;
      case "targetHasBuff": ok = !!b.foe?.hasBuff?.(dec.buff); break;
      case "buffLayer": {
        const who = dec.target ? b.foe : b.actor;
        const n = who?.buffLayer ? who.buffLayer(dec.buff) : (who?.hasBuff?.(dec.buff) ? 1 : 0);
        ok = dec.above ? n > dec.value : n < dec.value;
        break;
      }
      case "skillReady": ok = !b.onCooldown(dec.skill); break;
      case "targetInAngle": {
        const ang = b.relation(_rel).angle;
        ok = ang >= dec.min && ang <= dec.max;
        break;
      }
      case "hasTarget": ok = !!b.foe?.alive; break;
      case "probability": ok = Math.random() * 100 < dec.value; break;
      case "cooldown": ok = !(this.cooldownEnd.get(dec) > this.time); break;
      default:
        if (!_warnedDecorators.has(dec.type)) {
          _warnedDecorators.add(dec.type);
          console.warn("[3a BT] unknown decorator (treated as passing)", dec.type);
        }
        ok = true;
    }
    return dec.invert ? !ok : ok;
  }

  nodePass(n) {
    const decs = n.decorators;
    if (!decs?.length) return true;
    for (let i = 0; i < decs.length; i++) {
      if (!this.decoratorPass(decs[i])) return false;
    }
    return true;
  }

  tick(dt) {
    if (!this.tree) return;
    this.time += dt;
    if (this.task) {
      if (this.checkAborts()) this.abortTask();
      else {
        const r = this.task.update(dt);
        if (r === "running") return;
        this.finishTask(r);
        return;
      }
    }
    const path = [];
    const r = this.exec(this.tree, path);
    if (r === "running") this.path = path;
  }

  exec(node, path) {
    // UE notifies ForceSuccess on a failed activation too: a node its decorators skip still succeeds
    if ((node.once && this.ran.has(node)) || !this.nodePass(node)) return node.forceSuccess ? "success" : "failure";
    const r = this.run(node, path);
    if (node.once && r !== "failure") this.ran.add(node);
    if (r !== "running") this._deactivate(node);
    return r === "failure" && node.forceSuccess ? "success" : r;
  }

  /** The node finished or was aborted: its cooldown decorators start counting (UE's OnNodeDeactivation). */
  _deactivate(node) {
    const decs = node?.decorators;
    if (!decs?.length) return;
    for (let i = 0; i < decs.length; i++) {
      if (decs[i].type === "cooldown") this.cooldownEnd.set(decs[i], this.time + (decs[i].seconds ?? 0));
    }
  }

  run(node, path) {
    const b = this.b;
    switch (node.type) {
      case "selector":
      case "sequence": return this.runChildren(node, 0, path);
      case "enterAttack":
        b.comboBudget = randInt(node.comboBudget[0], node.comboBudget[1]);
        b.fsm = "BATTLE_ATTACK";
        b.log({ ev: "enterAttack", budget: b.comboBudget });
        return "success";
      case "enterWander":
        b.watchTime = randRange(node.watchTime[0], node.watchTime[1]);
        b.fsm = "BATTLE_WANDER";
        b.log({ ev: "enterWander", watch: +b.watchTime.toFixed(2) });
        return "success";
      case "combo": return this.startTask(new ComboTask(b, node), node, path);
      case "eqsMove": return this.startTask(new EqsMoveTask(b, node), node, path);
      case "wait": return this.startTask(new WaitTask(b, node), node, path);
      case "buff":
        for (const id of node.add || []) b.actor.addBuff(id, node.seconds);
        for (const id of node.remove || []) b.actor.removeBuff(id);
        return "success";
      default: console.warn("[3a BT] unknown node", node.type); return "failure";
    }
  }

  runChildren(node, from, path) {
    const kids = node.children || [];
    for (let i = from; i < kids.length; i++) {
      path.push({ node, i });
      const r = this.exec(kids[i], path);
      if (r === "running") return r;
      path.pop();
      if (node.type === "selector" && r === "success") return "success";
      if (node.type === "sequence" && r === "failure") return "failure";
    }
    return node.type === "selector" ? "failure" : "success";
  }

  startTask(task, node) {
    const r = task.start();
    if (r !== "running") return r;
    this.task = task;
    this.taskNode = node;
    return "running";
  }

  _selfAbortNode(n) {
    const decs = n?.decorators;
    if (!decs?.length) return false;
    for (let i = 0; i < decs.length; i++) {
      const d = decs[i];
      if ((d.abort === "Self" || d.abort === "Both") && !this.decoratorPass(d)) return true;
    }
    return false;
  }

  checkAborts() {
    const path = this.path;
    for (let p = 0; p < path.length; p++) {
      if (this._selfAbortNode(path[p].node)) return true;
    }
    if (this._selfAbortNode(this.taskNode)) return true;
    for (let p = 0; p < path.length; p++) {
      const { node, i } = path[p];
      if (node.type !== "selector") continue;
      for (let j = 0; j < i; j++) {
        const sib = node.children[j];
        const decs = sib.decorators;
        if (!decs?.length) continue;
        let hasLower = false;
        for (let d = 0; d < decs.length; d++) {
          const ab = decs[d].abort;
          if (ab === "LowerPriority" || ab === "Both") { hasLower = true; break; }
        }
        if (!hasLower) continue;
        let allPass = true;
        for (let d = 0; d < decs.length; d++) {
          if (!this.decoratorPass(decs[d])) { allPass = false; break; }
        }
        if (allPass) return true;
      }
    }
    return false;
  }

  abortTask() {
    if (!this.task) return;
    this.b.log({ ev: "btAbort", node: this.taskNode?.id });
    this.task.abort();
    this.finishTask("failure", true);
  }

  finishTask(result, aborted = false) {
    const taskNode = this.taskNode;
    this.task = null;
    this.taskNode = null;
    const path = this.path || [];
    this.path = null;
    this._deactivate(taskNode);
    if (aborted) {
      for (let p = path.length - 1; p >= 0; p--) this._deactivate(path[p].node);
      return;
    }
    let r = result === "failure" && taskNode?.forceSuccess ? "success" : result;
    while (path.length) {
      const { node, i } = path.pop();
      if ((node.type === "sequence" && r === "success") || (node.type === "selector" && r === "failure")) {
        const res = this.runChildren(node, i + 1, path);
        if (res === "running") { this.path = path; return; }
        r = res;
      }
      if (r === "failure" && node.forceSuccess) r = "success";
      this._deactivate(node);
    }
  }
}
