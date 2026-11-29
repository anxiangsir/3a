// Deterministic forward-simulation coaching planner & runtime probe.
// Extracted from Hollow Knight: Silksong's coach-plan.js & unity-coach.js and generalized for
// both 2D and 3D action games backed by CoachEngine.

const DUE = 1e-6;

/**
 * Scans a discrete fixed-timestep interval `[from, to]` to find the widest contiguous valid press window.
 *
 * @param {(t: number) => { ok: boolean, hit?: boolean, t0?: number, by?: any }} evaluateAt
 * @param {number} from
 * @param {number} to
 * @param {{ dt?: number, safetyFrames?: number, edgeRatio?: number }} [opts]
 * @returns {{ window: { early: number, late: number, at: number, frames: number } | null, latestFailure: { t: number, t0: number } | null }}
 */
export function scanTimingWindow(evaluateAt, from, to, { dt = 1 / 60, safetyFrames = 1, edgeRatio = 0.5 } = {}) {
  const safeFrom = from;
  const safeTo = Math.max(from, to);
  let bestStart = -1;
  let bestEnd = -1;
  let curStart = -1;
  let curEnd = -1;
  let latestFailure = null;

  const steps = Math.max(0, Math.floor((safeTo - safeFrom) / dt + DUE));
  for (let i = 0; i <= steps; i++) {
    const t = safeFrom + i * dt;
    const res = evaluateAt(t);
    if (res?.ok) {
      if (curStart < 0) curStart = i;
      curEnd = i;
      if (curEnd - curStart > bestEnd - bestStart) {
        bestStart = curStart;
        bestEnd = curEnd;
      }
    } else {
      curStart = -1;
      curEnd = -1;
      if (res && res.by?.kind !== "invalid" && Number.isFinite(res.t0)) {
        if (!latestFailure || res.t0 > latestFailure.t0 + 1e-9) {
          latestFailure = { t, t0: res.t0 };
        }
      }
    }
  }

  if (bestStart < 0) return { window: null, latestFailure };

  const rawFrames = bestEnd - bestStart + 1;
  const trim = rawFrames > safetyFrames * 2 + 1 ? safetyFrames : 0;
  const sIdx = bestStart + trim;
  const eIdx = bestEnd - trim;
  const early = safeFrom + sIdx * dt;
  const late = safeFrom + eIdx * dt;
  const at = early + (late - early) * Math.max(0, Math.min(1, edgeRatio));
  return {
    window: { early, late, at, frames: eIdx - sIdx + 1 },
    latestFailure,
  };
}

/**
 * Evaluates untimed, timed, and fallback move families against a deterministic forward simulator,
 * ranks clean solutions, optionally checks a `then` continuation predicate, and falls back to
 * the latest-hit (`leastDamage`) response if no clean dodge exists.
 *
 * @param {object} spec
 * @param {(plan: Array<object>, horizon: number, opts?: object) => { hit: boolean, t0?: number, by?: any, endX?: number }} spec.simulate
 * @param {number} spec.now
 * @param {number} [spec.horizon=1.4]
 * @param {number} [spec.scanSpan=1.2]
 * @param {number} [spec.dt=1/60]
 * @param {Array<object>} [spec.untimed=[]]
 * @param {Array<object>} [spec.timed=[]]
 * @param {Array<object>} [spec.fallbacks=[]]
 * @param {string[]} [spec.prefer=[]]
 * @param {(option: object) => number} [spec.scoreOption]
 * @param {(plan: Array<object>, option: object) => boolean} [spec.then]
 * @param {number} [spec.thenTries=4]
 */
export function searchMoveAnswer(spec) {
  const {
    simulate,
    now = 0,
    horizon = 1.4,
    scanSpan = 1.2,
    dt = 1 / 60,
    safetyFrames = 1,
    untimed = [],
    timed = [],
    fallbacks = [],
    prefer = [],
    scoreOption = null,
    then = null,
    thenTries = 4,
    simOpts = null,
  } = spec;

  const to = now + scanSpan;
  const options = [];
  let worst = null;
  const noteFailure = (o, latest) => {
    if (latest && Number.isFinite(latest.t0) && (!worst || latest.t0 > worst.latest.t0 + 1e-9)) {
      worst = { ...o, latest };
    }
  };

  for (const u of untimed) {
    const plan = typeof u.plan === "function" ? u.plan() : (u.plan || []);
    const res = simulate(plan, horizon, simOpts);
    const ok = !res.hit && (!u.need || u.need(res));
    if (ok) options.push({ ...u, planResolved: plan, sim: res });
    else if (!u.need && res.by?.kind !== "invalid") noteFailure(u, { t: now, t0: res.t0 });
  }

  const tryTimed = (o) => {
    const from = typeof o.from === "function" ? o.from() : (o.from ?? now);
    const runScan = () =>
      scanTimingWindow(
        (t) => {
          const plan = o.plan(t);
          const res = simulate(plan, horizon, simOpts);
          return {
            ok: !res.hit && (!o.need || o.need(res, t)),
            hit: res.hit,
            t0: res.t0,
            by: res.by,
          };
        },
        from,
        o.to ?? to,
        { dt, safetyFrames, edgeRatio: o.edgeRatio ?? 0.5 },
      );

    const { window: w, latestFailure } = runScan();
    if (w) {
      options.push({ ...o, window: w, rescan: () => runScan().window });
    } else if (!o.need) {
      noteFailure(o, latestFailure);
    }
  };

  for (const tOpt of timed) tryTimed(tOpt);
  if (options.length === 0) {
    for (const fb of fallbacks) tryTimed(fb);
  }

  const defaultScore = (o) => {
    const keys = o.keys ?? 1;
    const frames = o.window ? o.window.frames : 99;
    const prefBonus = prefer.includes(o.family) ? 1.5 : 0;
    const goalBonus = o.need ? 1.5 : 0;
    const narrowPenalty = frames < 4 ? 1.0 : 0;
    const widthBonus = Math.min(frames, 40) / 400;
    const extra = scoreOption ? scoreOption(o) : 0;
    return keys - prefBonus - goalBonus + narrowPenalty - widthBonus + extra;
  };

  options.sort((a, b) => defaultScore(a) - defaultScore(b));

  let pick = options[0] || null;
  if (pick && then) {
    const planOf = (o) => (o.window ? o.plan(o.window.at) : (o.planResolved || []));
    pick = options.slice(0, thenTries).find((o) => then(planOf(o), o)) || pick;
  }

  if (!pick) {
    if (!worst) return null;
    const w = worst.plan
      ? { early: worst.latest.t, late: worst.latest.t, at: worst.latest.t, frames: 1 }
      : null;
    return {
      option: worst,
      family: worst.family,
      window: w,
      leastDamage: true,
      candidatesCount: 0,
    };
  }

  return {
    option: pick,
    family: pick.family,
    window: pick.window || null,
    rescan: pick.rescan || null,
    leastDamage: false,
    candidatesCount: options.length,
  };
}

/**
 * Per-frame threat / punish / positioning arbitrator that bridges forward-simulated plans
 * into `CoachEngine` (`setPrompt`, live window refresh, urgent threat preemption, answer caching).
 */
export class CoachPlanner {
  constructor({
    coach = null,
    getNow,
    getCandidates,
    onSwitch = null,
    handOver = null,
    cacheFrames = 3,
    refreshInterval = 0.08,
    dt = 1 / 60,
  }) {
    this.coach = coach;
    this.getNow = getNow;
    this.getCandidates = getCandidates;
    this.onSwitch = onSwitch;
    this.handOver = handOver;
    this.cacheFrames = cacheFrames;
    this.refreshInterval = refreshInterval;
    this.dt = dt;

    this.current = null; // { cand, prompt }
    this._refreshAt = 0;
    this._cache = new Map();
    this._frame = 0;
  }

  reset() {
    this.current = null;
    this._refreshAt = 0;
    this._cache.clear();
    this._frame = 0;
  }

  _isPromptBusy(p) {
    if (!p) return false;
    const steps = p.steps || [];
    if ((p.index ?? 0) < steps.length) return true;
    return steps.some((st) => st.hold === true && st.holding);
  }

  _hasPromptStarted(p, now) {
    if (!p) return false;
    const idx = p.index ?? 0;
    if (idx > 0) return true;
    const st = p.steps?.[0];
    return !!st && st.timed && now >= (st.early ?? st.at ?? Infinity) - 2 * this.dt;
  }

  _nextDueTime(p, now) {
    if (!p?.steps?.length) return Infinity;
    const st = p.steps[p.index ?? 0];
    if (!st) return Infinity;
    return st.timed ? (st.at ?? now) : now;
  }

  _resolveCandidate(cand) {
    const hit = this._cache.get(cand.key);
    if (hit && this._frame - hit.frame < this.cacheFrames) return hit.def;
    const def = cand.make();
    this._cache.set(cand.key, { frame: this._frame, def });
    return def;
  }

  /** Evaluates candidates for the current frame and updates the active coach prompt. */
  update() {
    const now = this.getNow();
    this._frame++;

    // Drop stale cache entries
    for (const [k, v] of this._cache) {
      if (this._frame - v.frame >= this.cacheFrames * 2) this._cache.delete(k);
    }

    const candidates = (this.getCandidates(now, this.current) || [])
      .slice()
      .sort((a, b) => (a.rank - b.rank) || ((a.deadline ?? Infinity) - (b.deadline ?? Infinity)));

    const curPrompt = this.current?.prompt || this.coach?.activePrompt || null;
    const busy = this._isPromptBusy(curPrompt);
    const shouldHandOver = !!(this.current && this.handOver?.(curPrompt, busy, now));

    if (this.current && (!busy || shouldHandOver || curPrompt?.isOver?.(now))) {
      this.current = null;
    }

    // Check if an urgent higher-priority threat preempts current prompt
    if (this.current && curPrompt) {
      const curRank = this.current.cand.rank ?? 1;
      const curNextDue = this._nextDueTime(curPrompt, now);
      const started = this._hasPromptStarted(curPrompt, now);

      for (const cand of candidates) {
        if (cand.key === this.current.cand.key) break;
        const isUrgentThreat = (cand.rank ?? 1) < curRank && (cand.deadline ?? Infinity) < curNextDue;
        if (!started || isUrgentThreat) {
          const def = this._resolveCandidate(cand);
          if (def) {
            this._activate(cand, def, now);
            return this.current;
          }
        }
      }

      // Periodically refresh live timing window for the active prompt
      if (now >= this._refreshAt && typeof curPrompt.refresh === "function") {
        curPrompt.refresh(curPrompt, now);
        this._refreshAt = now + this.refreshInterval;
      }
      return this.current;
    }

    // No active prompt: pick highest-ranked resolvable candidate
    for (const cand of candidates) {
      const def = this._resolveCandidate(cand);
      if (def) {
        this._activate(cand, def, now);
        return this.current;
      }
    }
    return null;
  }

  _activate(cand, def, now) {
    const prompt = this.coach?.setPrompt ? this.coach.setPrompt(def) : def;
    this.current = { cand, prompt };
    this._refreshAt = now + this.refreshInterval;
    this.onSwitch?.(cand, prompt);
  }
}

/**
 * Generic read-only runtime probe for `3a/2d` (`Fsm2D` / Unity-style) scenes so coach planners
 * can inspect GameObjects, active FSM states, Wait timers, animators, velocities, and hitboxes
 * without mutating live simulation state.
 */
export function createFsmRuntimeProbe(getView, { pixelsPerUnit = 50, unitToPx = null } = {}) {
  const view = () => (typeof getView === "function" ? getView() : getView);
  const rt = () => view()?.rt || null;

  const go = (path) => {
    if (!path) return null;
    if (typeof path !== "string") return path;
    return rt()?.byPath?.(path) || null;
  };

  const fsm = (target, name = "Control") => {
    const g = go(target);
    return g?.fsm?.(name) || null;
  };

  const state = (target, name = "Control") => {
    const f = fsm(target, name);
    if (!f?.activeState) return null;
    return { name: f.activeState.name, time: f.stateTime ?? 0, fsm: f };
  };

  const wait = (target, name = "Control") => {
    const f = fsm(target, name);
    const active = f?.activeState;
    if (!active?.actions) return null;
    for (const a of active.actions) {
      if (a && (a.type === "Wait" || a.type === "WaitRandom") && Number.isFinite(a._left)) {
        return { left: a._left, total: a._total ?? a._left };
      }
    }
    return null;
  };

  const variable = (target, varName, fsmName = "Control") => {
    const f = fsm(target, fsmName);
    if (f?.vars && varName in f.vars) return f.vars[varName];
    const gVars = rt()?.globals;
    return gVars && varName in gVars ? gVars[varName] : undefined;
  };

  const pos = (target) => {
    const g = go(target);
    if (!g) return [0, 0];
    if (typeof g.worldPos === "function") return g.worldPos();
    return [g.x ?? 0, g.y ?? 0];
  };

  const px = (target) => {
    const [ux, uy] = pos(target);
    if (unitToPx) return unitToPx(ux, uy);
    return { x: ux * pixelsPerUnit, y: -uy * pixelsPerUnit };
  };

  const velocity = (target) => {
    const g = go(target);
    const rb = g?.rigidbody2d || g?.rb;
    return rb ? [rb.vx ?? 0, rb.vy ?? 0] : [0, 0];
  };

  const facing = (target) => {
    const g = go(target);
    const sx = g?.scaleX ?? g?.transform?.sx ?? 1;
    return sx >= 0 ? -1 : 1;
  };

  const hp = (target) => {
    const g = go(target);
    const hm = g?.healthManager || g?.hm;
    return hm ? hm.hp : null;
  };

  const anim = (target) => {
    const g = go(target);
    const a = g?.animator;
    if (!a) return null;
    return {
      clip: a.clipName ?? a.clip?.name ?? null,
      frame: a.frame ?? 0,
      time: a.time ?? 0,
      fps: a.fps ?? a.clip?.fps ?? 12,
      frames: a.frames ?? a.clip?.frames?.length ?? 0,
      playing: !!a.playing,
    };
  };

  return { rt, go, fsm, state, wait, variable, pos, px, velocity, facing, hp, anim };
}
