// Pure-code, zero-neural-network player command reading, trajectory goal recognition,
// and forward-simulation counter-planning algorithms for real-time action & fighting games:
//   1. MarkovCommandPredictor — Sliding-window m-th order Markov Chains over discrete inputs
//      (Ferreira, Pontarolo & Fulber-Garcia, COTB 2026) + DFA motion-command parser (236P / 623P).
//   2. OnlinePathSignatureDtwRecognizer — Chen's iterated-integral Path Signatures (levels 1 & 2)
//      + streaming Spring/subsequence Dynamic Time Warping (Tesch et al., IJCAI 2026).
//   3. ContextNGramTrie + OpponentModelMcts + OpponentModelRhea — Context-bucketed decaying N-gram
//      Trie with Katz/stupid-backoff coupled with Simultaneous-Move MCTS (DUCT) & Rolling Horizon
//      Evolutionary Planning over a deterministic forward model (IEEE CoG FightingICE 2025-2026).

const EPS = 1e-9;

function defaultRng() {
  return Math.random();
}

function sampleFromDistribution(probs, rng = defaultRng) {
  const entries = Object.entries(probs);
  if (entries.length === 0) return null;
  let total = 0;
  for (let i = 0; i < entries.length; i++) total += entries[i][1];
  if (total <= EPS) return entries[Math.floor(rng() * entries.length)][0];
  let r = rng() * total;
  for (let i = 0; i < entries.length; i++) {
    r -= entries[i][1];
    if (r <= 0) return entries[i][0];
  }
  return entries[entries.length - 1][0];
}

// ============================================================================
// 0. Ring Input Buffer & DFA Motion-Command Parser (e.g. 236P Hadoken, 623P DP)
// ============================================================================

export const DEFAULT_MOTION_COMMANDS = [
  { id: "DP", name: "623P (Shoryuken)", sequence: ["6", "2", "3", "P"], maxFrames: 18 },
  { id: "DP", name: "623K (Anti-Air)", sequence: ["6", "2", "6", "P"], maxFrames: 18 },
  { id: "QCF", name: "236P (Fireball)", sequence: ["2", "3", "6", "P"], maxFrames: 16 },
  { id: "QCF_SHORT", name: "26P (Fireball)", sequence: ["2", "6", "P"], maxFrames: 14 },
  { id: "DASH", name: "66 (Forward Dash)", sequence: ["6", "5", "6"], maxFrames: 12 },
  { id: "BACKDASH", name: "44 (Backdash)", sequence: ["4", "5", "4"], maxFrames: 12 },
];

/**
 * Fixed-capacity ring buffer + non-strict subsequence DFA matcher that translates raw
 * directional/button frame events into discrete combat symbols (e.g. `DP`, `QCF`, `DASH`).
 */
export class MotionCommandParser {
  constructor({
    commands = DEFAULT_MOTION_COMMANDS,
    capacity = 60,
  } = {}) {
    this.capacity = Math.max(8, capacity | 0);
    this.commands = commands.map((c) => ({
      id: c.id,
      name: c.name || c.id,
      sequence: [...c.sequence],
      maxFrames: c.maxFrames ?? 16,
    }));
    this._tokens = new Array(this.capacity);
    this._frames = new Array(this.capacity);
    this._head = 0;
    this._size = 0;
    this._lastConsumedFrame = -1;
  }

  reset() {
    this._head = 0;
    this._size = 0;
    this._lastConsumedFrame = -1;
  }

  /**
   * Pushes a discrete input token at `frame` and returns either the matched motion-command ID
   * (priority ordered) or `null` if no composite motion completed on this frame.
   */
  push(token, frame) {
    const idx = (this._head + this._size) % this.capacity;
    if (this._size < this.capacity) {
      this._size++;
    } else {
      this._head = (this._head + 1) % this.capacity;
    }
    this._tokens[idx] = String(token);
    this._frames[idx] = frame;

    for (let c = 0; c < this.commands.length; c++) {
      const cmd = this.commands[c];
      const seq = cmd.sequence;
      if (seq[seq.length - 1] !== token) continue;

      let seqIdx = seq.length - 1;
      let startFrame = frame;
      for (let i = this._size - 1; i >= 0 && seqIdx >= 0; i--) {
        const bufIdx = (this._head + i) % this.capacity;
        const f = this._frames[bufIdx];
        if (f <= this._lastConsumedFrame) break;
        if (frame - f > cmd.maxFrames) break;
        if (this._tokens[bufIdx] === seq[seqIdx]) {
          startFrame = f;
          seqIdx--;
        }
      }

      if (seqIdx < 0 && frame - startFrame <= cmd.maxFrames) {
        this._lastConsumedFrame = frame;
        return cmd.id;
      }
    }
    return null;
  }

  recent(limit = 12) {
    const n = Math.min(limit, this._size);
    const out = new Array(n);
    const start = this._size - n;
    for (let i = 0; i < n; i++) {
      const bufIdx = (this._head + start + i) % this.capacity;
      out[i] = { token: this._tokens[bufIdx], frame: this._frames[bufIdx] };
    }
    return out;
  }
}

// ============================================================================
// 1. Sliding-Window m-th Order Markov Chain Predictor (COTB 2026)
// ============================================================================

/**
 * Pure statistical m-th order Markov Chain over discrete player command tokens
 * (`P(a_t | a_{t-m}, ..., a_{t-1})`) with exact sliding-window eviction, Laplace smoothing,
 * optional phase/situation partitioning (e.g. `neutral`, `wakeup`, `pressure`), and
 * variable-order backoff (`m -> m-1 -> ... -> 1 -> unigram`).
 */
export class MarkovCommandPredictor {
  constructor({
    order = 3,
    windowSize = 96,
    smoothing = 0.15,
    actions = [],
    backoff = true,
  } = {}) {
    if (!Number.isInteger(order) || order < 1) {
      throw new Error("MarkovCommandPredictor: order must be an integer >= 1");
    }
    this.order = order;
    this.windowSize = Math.max(order + 2, windowSize | 0);
    this.smoothing = Math.max(0, smoothing);
    this.backoff = !!backoff;
    this.vocab = new Set(actions.map(String));
    this._phases = new Map();
    this.totalObservations = 0;
  }

  _ensurePhase(phase) {
    let p = this._phases.get(phase);
    if (!p) {
      // tables[k] stores k-th order transitions (k = 0 is unigram counts Map<action, count>)
      const tables = new Array(this.order + 1);
      for (let k = 0; k <= this.order; k++) tables[k] = new Map();
      p = {
        history: [],
        transitions: [], // ring-evicted records: { keys: string[], next: string }
        tables,
        unigramTotal: 0,
      };
      this._phases.set(phase, p);
    }
    return p;
  }

  reset(phase = null) {
    if (phase != null) {
      this._phases.delete(phase);
      return;
    }
    this._phases.clear();
    this.totalObservations = 0;
  }

  _increment(table, ctxKey, action, delta) {
    if (ctxKey === null) {
      const nextVal = (table.get(action) || 0) + delta;
      if (nextVal <= EPS) table.delete(action);
      else table.set(action, nextVal);
      return;
    }
    let row = table.get(ctxKey);
    if (!row) {
      if (delta <= 0) return;
      row = { total: 0, counts: new Map() };
      table.set(ctxKey, row);
    }
    const c = (row.counts.get(action) || 0) + delta;
    if (c <= EPS) row.counts.delete(action);
    else row.counts.set(action, c);
    row.total += delta;
    if (row.total <= EPS || row.counts.size === 0) table.delete(ctxKey);
  }

  /**
   * Records a newly observed discrete player action in `phase` (e.g. `"neutral"`, `"wakeup"`),
   * updating orders `0..m` and evicting transitions older than `this.windowSize`.
   */
  observe(action, phase = "default") {
    const act = String(action);
    this.vocab.add(act);
    const p = this._ensurePhase(phase);
    const hist = p.history;
    const maxK = Math.min(this.order, hist.length);
    const keys = new Array(maxK + 1);
    keys[0] = null;

    this._increment(p.tables[0], null, act, 1);
    p.unigramTotal += 1;

    for (let k = 1; k <= maxK; k++) {
      const key = hist.slice(hist.length - k).join("\u001f");
      keys[k] = key;
      this._increment(p.tables[k], key, act, 1);
    }

    p.transitions.push({ keys, act });
    if (p.transitions.length > this.windowSize) {
      const old = p.transitions.shift();
      this._increment(p.tables[0], null, old.act, -1);
      p.unigramTotal = Math.max(0, p.unigramTotal - 1);
      for (let k = 1; k < old.keys.length; k++) {
        if (old.keys[k] != null) this._increment(p.tables[k], old.keys[k], old.act, -1);
      }
    }

    hist.push(act);
    if (hist.length > this.order) hist.shift();
    this.totalObservations++;
  }

  /**
   * Computes `P(a_t | history)` for the active `phase` (or an explicit `recentSeq` array).
   * Returns `{ action, probability, confidence, entropy, matchedOrder, distribution, support }`.
   */
  predict(phase = "default", recentSeq = null) {
    const p = this._phases.get(phase);
    const vocabList = [...this.vocab];
    const V = vocabList.length;
    if (V === 0) {
      return {
        action: null,
        probability: 0,
        confidence: 0,
        entropy: 0,
        matchedOrder: 0,
        support: 0,
        distribution: {},
      };
    }

    const seq = recentSeq ? recentSeq.map(String) : (p ? p.history : []);
    let matchedOrder = 0;
    let matchedRow = null;

    if (p) {
      const startK = Math.min(this.order, seq.length);
      const minK = this.backoff ? 1 : startK;
      for (let k = startK; k >= minK; k--) {
        if (k <= 0) break;
        const key = seq.slice(seq.length - k).join("\u001f");
        const row = p.tables[k].get(key);
        if (row && row.total > EPS) {
          matchedOrder = k;
          matchedRow = row;
          break;
        }
      }
    }

    const dist = {};
    const alpha = this.smoothing;
    let support = 0;

    if (matchedRow) {
      support = matchedRow.total;
      const denom = matchedRow.total + alpha * V;
      for (let i = 0; i < V; i++) {
        const a = vocabList[i];
        dist[a] = ((matchedRow.counts.get(a) || 0) + alpha) / denom;
      }
    } else if (p && p.unigramTotal > EPS && this.backoff) {
      support = p.unigramTotal;
      const denom = p.unigramTotal + alpha * V;
      for (let i = 0; i < V; i++) {
        const a = vocabList[i];
        dist[a] = ((p.tables[0].get(a) || 0) + alpha) / denom;
      }
    } else {
      const u = 1 / V;
      for (let i = 0; i < V; i++) dist[vocabList[i]] = u;
    }

    let bestAction = vocabList[0];
    let bestProb = -1;
    let entropy = 0;
    for (let i = 0; i < V; i++) {
      const a = vocabList[i];
      const pr = dist[a];
      if (pr > bestProb) {
        bestProb = pr;
        bestAction = a;
      }
      if (pr > EPS) entropy -= pr * Math.log2(pr);
    }

    const maxEntropy = V > 1 ? Math.log2(V) : 1;
    const normCertainty = V > 1 ? Math.max(0, 1 - entropy / maxEntropy) : 1;
    const sampleFactor = support / (support + 3);
    const confidence = normCertainty * sampleFactor;

    return {
      action: bestAction,
      probability: bestProb,
      confidence,
      entropy,
      matchedOrder,
      support,
      distribution: dist,
    };
  }

  /** Inspects top Markov transition rules learned in `phase` for debug / HUD visualization. */
  topRules(phase = "default", limit = 8) {
    const p = this._phases.get(phase);
    if (!p) return [];
    const rules = [];
    for (let k = this.order; k >= 1; k--) {
      for (const [key, row] of p.tables[k].entries()) {
        let bestAct = null;
        let bestCnt = 0;
        for (const [a, c] of row.counts.entries()) {
          if (c > bestCnt) {
            bestCnt = c;
            bestAct = a;
          }
        }
        if (bestAct) {
          rules.push({
            order: k,
            context: key.split("\u001f"),
            predicted: bestAct,
            probability: bestCnt / row.total,
            support: row.total,
          });
        }
      }
    }
    rules.sort((a, b) => (b.support * b.probability) - (a.support * a.probability));
    return rules.slice(0, limit);
  }
}

// ============================================================================
// 2. Online Goal Recognition via Path Signature & Dynamic Time Warping (IJCAI 2026)
// ============================================================================

/**
 * Computes the truncated Chen iterated-integral Path Signature up to Depth 2
 * for a prefix of a `d`-dimensional piecewise-linear path `points[0..endIdx]`.
 *
 * - Level 1 (`d` dims): Total displacement `\Delta X^i = X_T^i - X_0^i`
 * - Level 2 (`d * d` dims): Iterated integrals `S^{i,j} = \int_{0<u<v<T} dX_u^i dX_v^j`,
 *   capturing signed Levy areas `(S^{i,j} - S^{j,i}) / 2` (curvature / winding order,
 *   completely invariant to traversal speed / time-warping!).
 */
export function computeTruncatedPathSignature(points, {
  depth = 2,
  includePoint = true,
  normalizeScale = true,
} = {}) {
  if (!points || points.length === 0) return [];
  const d = points[0].length;
  const sig1 = new Float64Array(d);
  const sig2 = depth >= 2 ? new Float64Array(d * d) : null;

  let pathLen = 0;
  for (let t = 1; t < points.length; t++) {
    const prev = points[t - 1];
    const curr = points[t];
    let stepSq = 0;
    for (let i = 0; i < d; i++) {
      const dxi = curr[i] - prev[i];
      stepSq += dxi * dxi;
    }
    pathLen += Math.sqrt(stepSq);
  }
  const invScale = normalizeScale && pathLen > 1e-6 ? 1 / pathLen : 1;

  for (let t = 1; t < points.length; t++) {
    const prev = points[t - 1];
    const curr = points[t];
    if (sig2) {
      for (let i = 0; i < d; i++) {
        const s1i = sig1[i];
        for (let j = 0; j < d; j++) {
          const dxj = (curr[j] - prev[j]) * invScale;
          const dxi = (curr[i] - prev[i]) * invScale;
          // Chen's identity for linear segment: S_{0,t}^{i,j} = S_{0,t-1}^{i,j} + S_{0,t-1}^i * dx^j + 0.5 * dx^i * dx^j
          sig2[i * d + j] += s1i * dxj + 0.5 * dxi * dxj;
        }
      }
    }
    for (let i = 0; i < d; i++) {
      sig1[i] += (curr[i] - prev[i]) * invScale;
    }
  }

  const last = points[points.length - 1];
  const out = [];
  if (includePoint) {
    for (let i = 0; i < d; i++) out.push(last[i]);
  }
  for (let i = 0; i < d; i++) out.push(sig1[i]);
  if (sig2) {
    for (let k = 0; k < sig2.length; k++) out.push(sig2[k]);
  }
  return out;
}

/**
 * Converts a multi-point trajectory into a sequence of local sliding-window Path-Signature
 * feature vectors, so every step carries geometric direction + signed Levy curvature.
 */
export function buildSignatureFeatureStream(trajectory, {
  sigWindow = 6,
  depth = 2,
  pointWeight = 0.35,
  sig1Weight = 1.0,
  sig2Weight = 1.35,
} = {}) {
  if (!trajectory || trajectory.length === 0) return [];
  const d = trajectory[0].length;
  const out = new Array(trajectory.length);

  for (let t = 0; t < trajectory.length; t++) {
    const start = Math.max(0, t - sigWindow + 1);
    const slice = trajectory.slice(start, t + 1);
    const raw = computeTruncatedPathSignature(slice, { depth, includePoint: true, normalizeScale: true });
    const vec = new Float64Array(raw.length);
    for (let i = 0; i < d; i++) vec[i] = raw[i] * pointWeight;
    for (let i = 0; i < d; i++) vec[d + i] = raw[d + i] * sig1Weight;
    if (depth >= 2) {
      const base = 2 * d;
      for (let k = 0; k < d * d; k++) vec[base + k] = raw[base + k] * sig2Weight;
    }
    out[t] = vec;
  }
  return out;
}

function sqEuclidean(a, b) {
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

/**
 * Exact Dynamic Time Warping distance between two feature sequences `seqA` and `seqB`
 * with optional Sakoe-Chiba warping band. Zero training parameters.
 */
export function computeDtwDistance(seqA, seqB, { bandRatio = 1.0, normalizeByLength = true } = {}) {
  const n = seqA.length;
  const m = seqB.length;
  if (n === 0 || m === 0) return Infinity;
  const band = bandRatio >= 1 ? Math.max(n, m) : Math.max(Math.abs(n - m), Math.ceil(Math.max(n, m) * bandRatio));

  let prevRow = new Float64Array(m + 1).fill(Infinity);
  let currRow = new Float64Array(m + 1).fill(Infinity);
  prevRow[0] = 0;

  for (let i = 1; i <= n; i++) {
    currRow.fill(Infinity);
    const jMin = Math.max(1, i - band);
    const jMax = Math.min(m, i + band);
    const a = seqA[i - 1];
    for (let j = jMin; j <= jMax; j++) {
      const cost = sqEuclidean(a, seqB[j - 1]);
      const bestPrev = Math.min(prevRow[j], currRow[j - 1], prevRow[j - 1]);
      currRow[j] = cost + bestPrev;
    }
    const tmp = prevRow;
    prevRow = currRow;
    currRow = tmp;
  }

  const raw = prevRow[m];
  return normalizeByLength ? raw / (n + m) : raw;
}

/**
 * Online Goal / Intent Recognizer using Incremental Path-Signature Streams + Open-End DTW
 * (adapted from Tesch et al., IJCAI 2026: "Online Goal Recognition Using Path Signature and DTW").
 *
 * Each candidate player goal (e.g. `jump_in`, `dash_grab`, `bait_whiff`, `fireball_zone`, `retreat`)
 * holds one or more reference exemplar trajectories of arbitrary speed. As the player moves or
 * tilts the stick frame-by-frame, `pushObservation(vec)` updates only a single O(M) DTW column
 * per template and outputs calibrated Boltzmann posterior probabilities `P(Goal | O_{1:t})`.
 */
export class OnlinePathSignatureDtwRecognizer {
  constructor({
    sigWindow = 6,
    depth = 2,
    maxStreamLength = 32,
    temperature = 0.35,
    pointWeight = 0.25,
    sig1Weight = 1.0,
    sig2Weight = 1.35,
    subsequenceMode = true,
  } = {}) {
    this.sigWindow = Math.max(2, sigWindow | 0);
    this.depth = depth;
    this.maxStreamLength = Math.max(this.sigWindow + 2, maxStreamLength | 0);
    this.temperature = Math.max(0.02, temperature);
    this.pointWeight = pointWeight;
    this.sig1Weight = sig1Weight;
    this.sig2Weight = sig2Weight;
    this.subsequenceMode = !!subsequenceMode;

    this.goals = new Map(); // goalId -> { id, label, prior, exemplars: Array<{ features, dtwCol, lenCol }> }
    this.rawBuffer = [];
  }

  /**
   * Registers a candidate player goal/intent and one or more reference trajectories `number[][]`.
   */
  registerGoal(goalId, exemplars, { label = goalId, prior = 1.0 } = {}) {
    const list = Array.isArray(exemplars[0]?.[0]) ? exemplars : [exemplars];
    const compiled = list.map((traj) => {
      const features = buildSignatureFeatureStream(traj, {
        sigWindow: this.sigWindow,
        depth: this.depth,
        pointWeight: this.pointWeight,
        sig1Weight: this.sig1Weight,
        sig2Weight: this.sig2Weight,
      });
      return {
        raw: traj,
        features,
        dtwCol: new Float64Array(features.length + 1).fill(Infinity),
        lenCol: new Uint16Array(features.length + 1),
      };
    });
    for (const ex of compiled) this._resetExemplarColumns(ex);
    this.goals.set(String(goalId), {
      id: String(goalId),
      label,
      prior: Math.max(1e-4, prior),
      exemplars: compiled,
    });
  }

  _resetExemplarColumns(ex) {
    ex.dtwCol.fill(Infinity);
    ex.lenCol.fill(0);
    ex.dtwCol[0] = 0;
  }

  resetStream() {
    this.rawBuffer.length = 0;
    for (const g of this.goals.values()) {
      for (const ex of g.exemplars) this._resetExemplarColumns(ex);
    }
  }

  _latestFeatureVector() {
    const n = this.rawBuffer.length;
    const start = Math.max(0, n - this.sigWindow);
    const slice = this.rawBuffer.slice(start, n);
    const raw = computeTruncatedPathSignature(slice, {
      depth: this.depth,
      includePoint: true,
      normalizeScale: true,
    });
    const d = slice[0].length;
    const vec = new Float64Array(raw.length);
    for (let i = 0; i < d; i++) vec[i] = raw[i] * this.pointWeight;
    for (let i = 0; i < d; i++) vec[d + i] = raw[d + i] * this.sig1Weight;
    if (this.depth >= 2) {
      const base = 2 * d;
      for (let k = 0; k < d * d; k++) vec[base + k] = raw[base + k] * this.sig2Weight;
    }
    return vec;
  }

  _stepExemplarDtw(ex, obsFeature) {
    const m = ex.features.length;
    const nextCol = new Float64Array(m + 1);
    const nextLen = new Uint16Array(m + 1);
    // In Spring/subsequence mode, a new player gesture may start at any frame (cost 0 at j=0)
    nextCol[0] = this.subsequenceMode ? 0 : Infinity;
    nextLen[0] = 0;

    let minPrefixDist = Infinity;
    let bestProgress = 0;

    for (let j = 1; j <= m; j++) {
      const localCost = sqEuclidean(obsFeature, ex.features[j - 1]);
      // Compare 3 predecessors: (i-1, j) insertion, (i, j-1) deletion, (i-1, j-1) match
      let bestCost = ex.dtwCol[j - 1];
      let bestSteps = ex.lenCol[j - 1];

      if (ex.dtwCol[j] < bestCost) {
        bestCost = ex.dtwCol[j];
        bestSteps = ex.lenCol[j];
      }
      if (nextCol[j - 1] < bestCost) {
        bestCost = nextCol[j - 1];
        bestSteps = nextLen[j - 1];
      }

      const totalCost = localCost + bestCost;
      const steps = bestSteps + 1;
      nextCol[j] = totalCost;
      nextLen[j] = steps;

      // Online open-end prefix matching: evaluate partial completion across the second half of the goal trajectory
      // (or full trajectory when enough frames have arrived) with mild incompleteness penalty.
      const progress = j / m;
      if (progress >= 0.35) {
        const normDist = totalCost / Math.max(1, steps) + 0.08 * (1 - progress);
        if (normDist < minPrefixDist) {
          minPrefixDist = normDist;
          bestProgress = progress;
        }
      }
    }

    ex.dtwCol = nextCol;
    ex.lenCol = nextLen;
    return { distance: minPrefixDist, progress: bestProgress };
  }

  /**
   * Feeds one frame/sample `point` (e.g. `[relDx, relDy, stickX, stickY]`) and returns
   * ranked goal probabilities `{ topGoal, confidence, probabilities, distances, progress }`.
   */
  observe(point) {
    this.rawBuffer.push(Array.from(point));
    if (this.rawBuffer.length > this.maxStreamLength) {
      this.rawBuffer.shift();
    }

    if (this.goals.size === 0) {
      return { topGoal: null, confidence: 0, probabilities: {}, distances: {}, progress: {} };
    }

    const feat = this._latestFeatureVector();
    const distances = {};
    const progress = {};
    let minD = Infinity;

    for (const [id, g] of this.goals.entries()) {
      let bestD = Infinity;
      let bestProg = 0;
      for (let k = 0; k < g.exemplars.length; k++) {
        const res = this._stepExemplarDtw(g.exemplars[k], feat);
        if (res.distance < bestD) {
          bestD = res.distance;
          bestProg = res.progress;
        }
      }
      distances[id] = bestD;
      progress[id] = bestProg;
      if (bestD < minD) minD = bestD;
    }

    // Numerically stable Boltzmann posterior P(G | O) \propto P(G) * exp(-(d - minD) / T)
    const probabilities = {};
    let z = 0;
    for (const [id, g] of this.goals.entries()) {
      const d = distances[id];
      const w = Number.isFinite(d) ? g.prior * Math.exp(-(d - minD) / this.temperature) : 0;
      probabilities[id] = w;
      z += w;
    }

    let topGoal = null;
    let bestProb = -1;
    let secondProb = 0;
    const invZ = z > EPS ? 1 / z : 1 / this.goals.size;

    for (const id of this.goals.keys()) {
      const p = z > EPS ? probabilities[id] * invZ : invZ;
      probabilities[id] = p;
      if (p > bestProb) {
        secondProb = Math.max(secondProb, bestProb);
        bestProb = p;
        topGoal = id;
      } else if (p > secondProb) {
        secondProb = p;
      }
    }

    const warmup = Math.min(1, this.rawBuffer.length / Math.max(2, this.sigWindow - 1));
    const margin = Math.max(0, bestProb - secondProb);
    return {
      topGoal,
      probability: Math.max(0, bestProb),
      confidence: margin * warmup,
      probabilities,
      distances,
      progress,
    };
  }
}

// ============================================================================
// 3A. Context-Bucketed Decaying N-Gram Trie Opponent Model (FightingICE Standard)
// ============================================================================

class TrieNode {
  constructor() {
    this.children = new Map(); // prevToken -> TrieNode (stored in reverse suffix order!)
    this.counts = new Map();   // nextAction -> exponentially decayed weight
    this.total = 0;
  }

  decay(gamma) {
    if (gamma >= 0.999999) return;
    this.total *= gamma;
    for (const [k, v] of this.counts.entries()) {
      const nv = v * gamma;
      if (nv < 1e-4) this.counts.delete(k);
      else this.counts.set(k, nv);
    }
  }
}

/**
 * Context-conditioned N-Gram Suffix Trie with exponential time decay and Katz/Interpolation
 * Backoff (`N -> N-1 -> ... -> 1 -> 0`).
 *
 * Designed specifically for real-time fighting/action AI:
 * - Buckets player habits by spatial/tactical context (e.g. `close`, `mid`, `far`, `corner_wakeup`).
 * - Applies exponential decay `gamma < 1` so if the human adapts mid-match, stale habits fade fast.
 * - Provides O(N) zero-training sampling for MCTS / RHEA forward rollouts.
 */
export class ContextNGramTrie {
  constructor({
    maxN = 3,
    decay = 0.94,
    backoffAlpha = 0.4,
    smoothing = 0.08,
    actions = [],
  } = {}) {
    this.maxN = Math.max(1, maxN | 0);
    this.decay = Math.min(1, Math.max(0.5, decay));
    this.backoffAlpha = Math.min(1, Math.max(0.05, backoffAlpha));
    this.smoothing = Math.max(0, smoothing);
    this.actions = [...new Set(actions.map(String))];
    this.globalRoot = new TrieNode();
    this.contextRoots = new Map(); // contextKey -> TrieNode
    this.recentHistory = [];
  }

  registerActions(actions) {
    for (const a of actions) {
      const s = String(a);
      if (!this.actions.includes(s)) this.actions.push(s);
    }
  }

  reset() {
    this.globalRoot = new TrieNode();
    this.contextRoots.clear();
    this.recentHistory.length = 0;
  }

  _getRoot(contextKey) {
    if (!contextKey) return this.globalRoot;
    let r = this.contextRoots.get(contextKey);
    if (!r) {
      r = new TrieNode();
      this.contextRoots.set(contextKey, r);
    }
    return r;
  }

  _insertIntoTree(root, history, nextAction) {
    let node = root;
    node.decay(this.decay);
    node.counts.set(nextAction, (node.counts.get(nextAction) || 0) + 1);
    node.total += 1;

    const depth = Math.min(this.maxN, history.length);
    for (let d = 1; d <= depth; d++) {
      const tok = history[history.length - d];
      let child = node.children.get(tok);
      if (!child) {
        child = new TrieNode();
        node.children.set(tok, child);
      }
      child.decay(this.decay);
      child.counts.set(nextAction, (child.counts.get(nextAction) || 0) + 1);
      child.total += 1;
      node = child;
    }
  }

  /**
   * Records that under `contextKey` (e.g. `"close"`), after `historyOverride ?? this.recentHistory`,
   * the player executed `action`.
   */
  observe(action, contextKey = "any", historyOverride = null) {
    const act = String(action);
    if (!this.actions.includes(act)) this.actions.push(act);
    const hist = historyOverride ? historyOverride.map(String) : this.recentHistory;

    this._insertIntoTree(this.globalRoot, hist, act);
    if (contextKey && contextKey !== "any") {
      this._insertIntoTree(this._getRoot(contextKey), hist, act);
    }

    if (!historyOverride) {
      this.recentHistory.push(act);
      if (this.recentHistory.length > this.maxN + 4) {
        this.recentHistory.shift();
      }
    }
  }

  _walkDeepest(root, history) {
    const matched = [{ depth: 0, node: root }];
    let node = root;
    const maxD = Math.min(this.maxN, history.length);
    for (let d = 1; d <= maxD; d++) {
      const tok = history[history.length - d];
      const child = node.children.get(tok);
      if (!child || child.total <= 1e-3) break;
      matched.push({ depth: d, node: child });
      node = child;
    }
    return matched;
  }

  /**
   * Predicts the player's next action distribution under `contextKey` & `history`,
   * blending the deepest context-specific suffix match with backoff to shorter suffixes and global priors.
   */
  predict(contextKey = "any", history = null) {
    const V = this.actions.length;
    if (V === 0) {
      return { action: null, probability: 0, matchedDepth: 0, contextHit: false, distribution: {} };
    }
    const hist = history ? history.map(String) : this.recentHistory;
    const ctxRoot = contextKey && contextKey !== "any" ? this.contextRoots.get(contextKey) : null;
    const ctxChain = ctxRoot && ctxRoot.total > 1e-3 ? this._walkDeepest(ctxRoot, hist) : [];
    const glbChain = this.globalRoot.total > 1e-3 ? this._walkDeepest(this.globalRoot, hist) : [];

    const scores = new Float64Array(V);
    let weightSum = 0;
    let matchedDepth = 0;
    let contextHit = false;

    const accumulateChain = (chain, baseScale) => {
      for (let i = chain.length - 1; i >= 0; i--) {
        const { depth, node } = chain[i];
        if (node.total <= 1e-3) continue;
        // Higher suffix depth commands exponentially higher weight; small counts smoothly trust backoff
        const reliability = node.total / (node.total + 1.5);
        const w = baseScale * Math.pow(1 / this.backoffAlpha, depth) * reliability;
        const denom = node.total + this.smoothing * V;
        for (let aIdx = 0; aIdx < V; aIdx++) {
          const act = this.actions[aIdx];
          const p = ((node.counts.get(act) || 0) + this.smoothing) / denom;
          scores[aIdx] += w * p;
        }
        weightSum += w;
      }
    };

    if (ctxChain.length > 0) {
      contextHit = true;
      matchedDepth = ctxChain[ctxChain.length - 1].depth;
      accumulateChain(ctxChain, 1.0);
    }
    if (glbChain.length > 0) {
      if (!contextHit) matchedDepth = glbChain[glbChain.length - 1].depth;
      accumulateChain(glbChain, contextHit ? 0.25 : 1.0);
    }

    const distribution = {};
    let bestAction = this.actions[0];
    let bestProb = -1;

    if (weightSum <= EPS) {
      const u = 1 / V;
      for (let i = 0; i < V; i++) distribution[this.actions[i]] = u;
      bestProb = u;
    } else {
      for (let i = 0; i < V; i++) {
        const p = scores[i] / weightSum;
        const act = this.actions[i];
        distribution[act] = p;
        if (p > bestProb) {
          bestProb = p;
          bestAction = act;
        }
      }
    }

    return {
      action: bestAction,
      probability: bestProb,
      matchedDepth,
      contextHit,
      distribution,
    };
  }

  sample(contextKey = "any", history = null, rng = defaultRng) {
    const { distribution } = this.predict(contextKey, history);
    return sampleFromDistribution(distribution, rng);
  }
}

// ============================================================================
// 3B. Simultaneous-Move MCTS & RHEA Coupled with N-Gram Opponent Model
// ============================================================================

/**
 * Built-in deterministic frame-data combat forward model (`ForwardModel`) for 1v1 fighting /
 * boss encounters so MCTS and RHEA work out-of-the-box or can wrap any custom game state.
 */
export const DEFAULT_FIGHTING_MOVES = {
  IDLE: {
    id: "IDLE", startup: 1, active: 1, recovery: 2, range: 0, damage: 0, chip: 0,
    vx: 0, invulnEnd: 0, guard: false, antiAir: false, throwMove: false, airborne: false,
  },
  WALK_F: {
    id: "WALK_F", startup: 1, active: 4, recovery: 1, range: 0, damage: 0, chip: 0,
    vx: 22, invulnEnd: 0, guard: false, antiAir: false, throwMove: false, airborne: false,
  },
  BLOCK: {
    id: "BLOCK", startup: 1, active: 14, recovery: 1, range: 0, damage: 0, chip: 0,
    vx: -4, invulnEnd: 0, guard: true, antiAir: false, throwMove: false, airborne: false,
  },
  BACKDASH: {
    id: "BACKDASH", startup: 1, active: 6, recovery: 4, range: 0, damage: 0, chip: 0,
    vx: -48, invulnEnd: 7, guard: false, antiAir: false, throwMove: false, airborne: false,
  },
  LIGHT: {
    id: "LIGHT", startup: 4, active: 3, recovery: 6, range: 92, damage: 12, chip: 2,
    vx: 8, invulnEnd: 0, guard: false, antiAir: false, throwMove: false, airborne: false, hitstun: 11, blockstun: 6,
  },
  HEAVY: {
    id: "HEAVY", startup: 9, active: 4, recovery: 13, range: 145, damage: 28, chip: 5,
    vx: 14, invulnEnd: 0, guard: false, antiAir: false, throwMove: false, airborne: false, hitstun: 18, blockstun: 10,
  },
  THROW: {
    id: "THROW", startup: 5, active: 2, recovery: 14, range: 68, damage: 26, chip: 0,
    vx: 6, invulnEnd: 0, guard: false, antiAir: false, throwMove: true, airborne: false, hitstun: 22, blockstun: 0,
  },
  JUMP_IN: {
    id: "JUMP_IN", startup: 11, active: 6, recovery: 6, range: 165, damage: 30, chip: 4,
    vx: 68, invulnEnd: 0, guard: false, antiAir: false, throwMove: false, airborne: true,
    projectileImmune: true, hitstun: 20, blockstun: 12,
  },
  FIREBALL: {
    id: "FIREBALL", startup: 9, active: 10, recovery: 16, range: 360, damage: 20, chip: 4,
    vx: 0, invulnEnd: 0, guard: false, antiAir: false, throwMove: false, airborne: false,
    projectile: true, hitstun: 16, blockstun: 9,
  },
  DP: {
    id: "DP", startup: 4, active: 4, recovery: 24, range: 108, damage: 32, chip: 3,
    vx: 10, invulnEnd: 8, guard: false, antiAir: true, throwMove: false, airborne: false, hitstun: 24, blockstun: -22,
  },
};

/**
 * Fast, allocation-light deterministic 1v1 combat forward simulator resolving simultaneous
 * macro-decisions (`stepMacro(state, aiAction, playerAction, ticks)`).
 * Captures fighting-game Rock-Paper-Scissors triangle:
 * - `BLOCK` beats `DP` / `HEAVY` / `LIGHT` (leaving `DP` in massive recovery for punish!)
 * - `THROW` beats `BLOCK` (unblockable at close range)
 * - `DP` (frame 1-8 invulnerable + anti-air) beats `THROW`, `LIGHT`, and `JUMP_IN`
 * - `JUMP_IN` (projectile-immune) flies over `FIREBALL` for a full combo punish
 * - `BACKDASH` (invuln frames + retreat) whiffs `THROW` and short pokes
 */
export function createFightingForwardModel(moves = DEFAULT_FIGHTING_MOVES, {
  stageHalfWidth = 380,
  decisionTicks = 12,
} = {}) {
  const moveList = Object.keys(moves);

  function cloneFighter(f) {
    return {
      x: f.x,
      hp: f.hp,
      maxHp: f.maxHp ?? 200,
      move: f.move || "IDLE",
      frame: f.frame || 0,
      stun: f.stun || 0,
      hitUsed: !!f.hitUsed,
    };
  }

  function cloneState(s) {
    return {
      ai: cloneFighter(s.ai),
      player: cloneFighter(s.player),
      frame: s.frame || 0,
      playerHistory: s.playerHistory ? [...s.playerHistory] : [],
    };
  }

  function contextOf(s) {
    const dist = Math.abs(s.ai.x - s.player.x);
    return dist < 115 ? "close" : dist < 215 ? "mid" : "far";
  }

  function legalActions(fighter) {
    if (fighter.stun > 0) return ["IDLE"];
    const m = moves[fighter.move];
    if (m && m.id !== "IDLE" && m.id !== "WALK_F" && m.id !== "BLOCK") {
      const total = m.startup + m.active + m.recovery;
      if (fighter.frame < total) return [fighter.move];
    }
    return moveList;
  }

  function startActionIfReady(f, actionId) {
    if (f.stun > 0) return;
    const cur = moves[f.move];
    const busy = cur && cur.id !== "IDLE" && cur.id !== "WALK_F" && cur.id !== "BLOCK" &&
      f.frame < (cur.startup + cur.active + cur.recovery);
    if (busy) return;
    f.move = moves[actionId] ? actionId : "IDLE";
    f.frame = 0;
    f.hitUsed = false;
  }

  function tryResolveHit(attackerSnap, defenderSnap, attackerLive, defenderLive, dir) {
    if (attackerSnap.stun > 0 || attackerSnap.hitUsed) return 0;
    const m = moves[attackerSnap.move];
    if (!m || m.damage <= 0) return 0;
    if (attackerSnap.frame < m.startup || attackerSnap.frame >= m.startup + m.active) return 0;

    const dist = Math.abs(attackerSnap.x - defenderSnap.x);
    if (dist > m.range) return 0;

    const defMove = moves[defenderSnap.move] || moves.IDLE;
    const defInvuln = defenderSnap.stun <= 0 && defenderSnap.frame < (defMove.invulnEnd || 0);
    if (defInvuln) return 0;
    if (m.projectile && defMove.projectileImmune && defenderSnap.frame < defMove.startup + defMove.active) {
      return 0;
    }

    attackerLive.hitUsed = true;

    // Anti-air bonus against airborne jump-in
    const antiAirCrit = m.antiAir && defMove.airborne ? 1.25 : 1.0;

    // Guard check (throws bypass guard; airborne cannot block)
    const isGuarding = defenderSnap.stun <= 0 && defMove.guard && !m.throwMove && !defMove.airborne;
    if (isGuarding) {
      const dmg = m.chip || 0;
      defenderLive.hp = Math.max(0, defenderLive.hp - dmg);
      if ((m.blockstun || 0) > 0) {
        defenderLive.stun = Math.max(defenderLive.stun, m.blockstun);
      } else if ((m.blockstun || 0) < 0) {
        // Blocked DP / unsafe special -> attacker suffers extra punish recovery!
        attackerLive.stun = Math.max(attackerLive.stun, Math.abs(m.blockstun));
      }
      defenderLive.x = Math.max(-stageHalfWidth, Math.min(stageHalfWidth, defenderLive.x + dir * 10));
      return dmg;
    }

    const dmg = Math.round(m.damage * antiAirCrit);
    defenderLive.hp = Math.max(0, defenderLive.hp - dmg);
    defenderLive.move = "IDLE";
    defenderLive.frame = 0;
    defenderLive.stun = Math.max(defenderLive.stun, m.hitstun || 14);
    defenderLive.x = Math.max(-stageHalfWidth, Math.min(stageHalfWidth, defenderLive.x + dir * 18));
    return dmg;
  }

  function stepMacro(state, aiAction, playerAction, ticks = decisionTicks) {
    const next = cloneState(state);
    startActionIfReady(next.ai, aiAction);
    startActionIfReady(next.player, playerAction);
    if (playerAction) {
      next.playerHistory.push(playerAction);
      if (next.playerHistory.length > 6) next.playerHistory.shift();
    }

    for (let t = 0; t < ticks; t++) {
      next.frame++;
      if (next.ai.hp <= 0 || next.player.hp <= 0) break;

      const dirAiToPl = next.player.x >= next.ai.x ? 1 : -1;

      for (const [f, dir] of [[next.ai, dirAiToPl], [next.player, -dirAiToPl]]) {
        if (f.stun > 0) {
          f.stun--;
          continue;
        }
        const m = moves[f.move] || moves.IDLE;
        if (f.frame < m.startup + m.active && m.vx !== 0) {
          f.x = Math.max(-stageHalfWidth, Math.min(stageHalfWidth, f.x + dir * (m.vx / ticks)));
        }
      }

      // Prevent character overlap while keeping ordering consistent
      const minGap = 36;
      if (Math.abs(next.player.x - next.ai.x) < minGap) {
        const mid = 0.5 * (next.player.x + next.ai.x);
        next.ai.x = mid - dirAiToPl * (minGap * 0.5);
        next.player.x = mid + dirAiToPl * (minGap * 0.5);
      }

      // Simultaneous hit checks: snapshot pre-tick state so both fighters' hits are resolved symmetrically!
      const aiSnap = cloneFighter(next.ai);
      const plSnap = cloneFighter(next.player);
      tryResolveHit(aiSnap, plSnap, next.ai, next.player, dirAiToPl);
      tryResolveHit(plSnap, aiSnap, next.player, next.ai, -dirAiToPl);

      for (const f of [next.ai, next.player]) {
        if (f.stun <= 0) {
          f.frame++;
          const m = moves[f.move] || moves.IDLE;
          if (f.frame >= m.startup + m.active + m.recovery) {
            f.move = "IDLE";
            f.frame = 0;
            f.hitUsed = false;
          }
        }
      }
    }
    return next;
  }

  function evaluate(state, rootState) {
    const aiDmgDealt = (rootState.player.hp - state.player.hp);
    const aiDmgTaken = (rootState.ai.hp - state.ai.hp);
    const frameAdvantage = (state.player.stun - state.ai.stun) * 0.85;
    // Penalize being stuck in long whiff recovery right in front of an active player
    const aiMove = moves[state.ai.move] || moves.IDLE;
    const aiRemRecovery = Math.max(0, (aiMove.startup + aiMove.active + aiMove.recovery) - state.ai.frame);
    const plMove = moves[state.player.move] || moves.IDLE;
    const plRemRecovery = Math.max(0, (plMove.startup + plMove.active + plMove.recovery) - state.player.frame);
    const distPenalty = Math.abs(state.ai.x - state.player.x) > 220 ? -1.5 : 0;
    const recoveryDiff = (plRemRecovery - aiRemRecovery) * 0.45;
    const koBonus = state.player.hp <= 0 ? 80 : state.ai.hp <= 0 ? -80 : 0;
    return (aiDmgDealt * 1.35 - aiDmgTaken * 1.55) + frameAdvantage + recoveryDiff + distPenalty + koBonus;
  }

  return {
    moves,
    moveList,
    cloneState,
    contextOf,
    legalActions: (state, who) => legalActions(who === "ai" ? state.ai : state.player),
    stepMacro,
    isTerminal: (state) => state.ai.hp <= 0 || state.player.hp <= 0,
    evaluate,
  };
}

class MctsNode {
  constructor(state, depth, aiActions) {
    this.state = state;
    this.depth = depth;
    this.visits = 0;
    this.aiStats = new Map();
    for (let i = 0; i < aiActions.length; i++) {
      this.aiStats.set(aiActions[i], { visits: 0, valueSum: 0 });
    }
    this.children = new Map(); // `${aiAct}|${plAct}` -> MctsNode
  }
}

/**
 * Simultaneous-Move Monte Carlo Tree Search (Open-Loop / DUCT variant used in FightingICE)
 * directly guided by an online `opponentModel` (`ContextNGramTrie` or `MarkovCommandPredictor`).
 *
 * Instead of assuming a uniform random or omniscient minimax opponent, opponent moves at every
 * tree node and rollout step are sampled from `P_opp(a_player | context, recentHistory)` with
 * configurable exploration mixing `epsilon`, yielding crisp punishes against habitual patterns.
 */
export class OpponentModelMcts {
  constructor({
    forwardModel = createFightingForwardModel(),
    opponentModel = null,
    iterations = 140,
    maxDepth = 3,
    ucbC = 1.35,
    opponentExploreEps = 0.12,
    discount = 0.94,
    rng = defaultRng,
  } = {}) {
    this.fm = forwardModel;
    this.opponentModel = opponentModel;
    this.iterations = Math.max(8, iterations | 0);
    this.maxDepth = Math.max(1, maxDepth | 0);
    this.ucbC = ucbC;
    this.opponentExploreEps = Math.min(1, Math.max(0, opponentExploreEps));
    this.discount = discount;
    this.rng = rng;
  }

  _sampleOpponentAction(state) {
    const legal = this.fm.legalActions(state, "player");
    if (legal.length === 1) return legal[0];
    if (!this.opponentModel || this.rng() < this.opponentExploreEps) {
      return legal[Math.floor(this.rng() * legal.length)];
    }

    const ctx = this.fm.contextOf(state);
    const pred = typeof this.opponentModel.predict === "function"
      ? this.opponentModel.predict(ctx, state.playerHistory)
      : null;

    if (!pred || !pred.distribution) {
      return legal[Math.floor(this.rng() * legal.length)];
    }

    const filtered = {};
    for (let i = 0; i < legal.length; i++) {
      const a = legal[i];
      filtered[a] = pred.distribution[a] ?? 1e-3;
    }
    return sampleFromDistribution(filtered, this.rng) || legal[0];
  }

  _selectAiActionUcb(node) {
    let bestAct = null;
    let bestScore = -Infinity;
    const logParent = Math.log(Math.max(1, node.visits));

    for (const [act, st] of node.aiStats.entries()) {
      if (st.visits === 0) {
        // Random tie-break among unvisited actions
        const unvisitedScore = 1e6 + this.rng();
        if (unvisitedScore > bestScore) {
          bestScore = unvisitedScore;
          bestAct = act;
        }
        continue;
      }
      const mean = st.valueSum / st.visits;
      // Normalize reward roughly by scale 40 so UCB constant stays well-calibrated
      const ucb = (mean / 40) + this.ucbC * Math.sqrt(logParent / st.visits);
      if (ucb > bestScore) {
        bestScore = ucb;
        bestAct = act;
      }
    }
    return bestAct;
  }

  /**
   * Runs `this.iterations` MCTS simulations from `rootState` and returns
   * `{ action, expectedValue, ranking, opponentPrediction, simulations }`.
   */
  search(rootState) {
    const rootAiActions = this.fm.legalActions(rootState, "ai");
    const rootCtx = this.fm.contextOf(rootState);
    const oppPred = this.opponentModel?.predict
      ? this.opponentModel.predict(rootCtx, rootState.playerHistory)
      : null;

    if (rootAiActions.length === 1) {
      return {
        action: rootAiActions[0],
        expectedValue: 0,
        ranking: [{ action: rootAiActions[0], visits: 1, meanValue: 0 }],
        opponentPrediction: oppPred,
        simulations: 0,
      };
    }

    const root = new MctsNode(this.fm.cloneState(rootState), 0, rootAiActions);

    for (let it = 0; it < this.iterations; it++) {
      const path = [];
      let node = root;

      // 1. Selection & Expansion along simultaneous (aiAct, sampledPlayerAct) pairs
      while (node.depth < this.maxDepth && !this.fm.isTerminal(node.state)) {
        const aiAct = this._selectAiActionUcb(node);
        const plAct = this._sampleOpponentAction(node.state);
        const edgeKey = `${aiAct}|${plAct}`;
        path.push({ node, aiAct });

        let child = node.children.get(edgeKey);
        if (!child) {
          const nextState = this.fm.stepMacro(node.state, aiAct, plAct);
          const nextAiLegal = this.fm.legalActions(nextState, "ai");
          child = new MctsNode(nextState, node.depth + 1, nextAiLegal);
          node.children.set(edgeKey, child);
          node = child;
          break;
        }
        node = child;
      }

      // 2. Opponent-Model-Guided Rollout to `maxDepth` (epsilon-greedy tactical policy on punish frames)
      let rollState = node.state;
      let d = node.depth;
      while (d < this.maxDepth && !this.fm.isTerminal(rollState)) {
        const aiLegal = this.fm.legalActions(rollState, "ai");
        let aiRollAct;
        if (rollState.player.stun > 0 && aiLegal.includes("HEAVY") && this.rng() < 0.7) {
          const dist = Math.abs(rollState.ai.x - rollState.player.x);
          aiRollAct = dist <= 145 ? "HEAVY" : aiLegal.includes("WALK_F") ? "WALK_F" : aiLegal[0];
        } else {
          aiRollAct = aiLegal[Math.floor(this.rng() * aiLegal.length)];
        }
        const plRollAct = this._sampleOpponentAction(rollState);
        rollState = this.fm.stepMacro(rollState, aiRollAct, plRollAct);
        d++;
      }

      // 3. Heuristic evaluation & Backpropagation
      const value = this.fm.evaluate(rollState, rootState) * Math.pow(this.discount, d - 1);
      node.visits++;
      for (let i = path.length - 1; i >= 0; i--) {
        const step = path[i];
        step.node.visits++;
        const st = step.node.aiStats.get(step.aiAct);
        st.visits++;
        st.valueSum += value;
      }
    }

    const ranking = [];
    for (const [action, st] of root.aiStats.entries()) {
      ranking.push({
        action,
        visits: st.visits,
        meanValue: st.visits > 0 ? st.valueSum / st.visits : -Infinity,
      });
    }
    // Robust-max child selection (highest visit count, breaking ties by meanValue)
    ranking.sort((a, b) => (b.visits - a.visits) || (b.meanValue - a.meanValue));
    const best = ranking[0];

    return {
      action: best.action,
      expectedValue: best.meanValue,
      ranking,
      opponentPrediction: oppPred,
      simulations: this.iterations,
    };
  }
}

/**
 * Rolling Horizon Evolutionary Algorithm (RHEA) with Opponent-Model Rollouts
 * (Tang et al. / FightingICE track alternative to MCTS).
 * Evolves a population of short macro-action sequences `[a_0, a_1, ..., a_{H-1}]` via
 * tournament selection, uniform crossover, and mutation against N-Gram sampled player replies.
 */
export class OpponentModelRhea {
  constructor({
    forwardModel = createFightingForwardModel(),
    opponentModel = null,
    horizon = 3,
    populationSize = 16,
    generations = 10,
    mutationRate = 0.28,
    evalSamples = 5,
    rng = defaultRng,
  } = {}) {
    this.fm = forwardModel;
    this.opponentModel = opponentModel;
    this.horizon = Math.max(1, horizon | 0);
    this.populationSize = Math.max(4, populationSize | 0);
    this.generations = Math.max(1, generations | 0);
    this.mutationRate = mutationRate;
    this.evalSamples = Math.max(1, evalSamples | 0);
    this.rng = rng;
  }

  _sampleOpp(state) {
    const legal = this.fm.legalActions(state, "player");
    if (legal.length === 1 || !this.opponentModel) {
      return legal[Math.floor(this.rng() * legal.length)];
    }
    const ctx = this.fm.contextOf(state);
    const pred = this.opponentModel.predict(ctx, state.playerHistory);
    if (!pred?.distribution) return legal[Math.floor(this.rng() * legal.length)];
    const filtered = {};
    for (let i = 0; i < legal.length; i++) filtered[legal[i]] = pred.distribution[legal[i]] ?? 1e-3;
    return sampleFromDistribution(filtered, this.rng) || legal[0];
  }

  _scoreGenome(rootState, genome) {
    let total = 0;
    for (let s = 0; s < this.evalSamples; s++) {
      let cur = rootState;
      for (let h = 0; h < genome.length && !this.fm.isTerminal(cur); h++) {
        const oppAct = this._sampleOpp(cur);
        cur = this.fm.stepMacro(cur, genome[h], oppAct);
      }
      total += this.fm.evaluate(cur, rootState);
    }
    return total / this.evalSamples;
  }

  search(rootState) {
    const firstLegal = this.fm.legalActions(rootState, "ai");
    const allMoves = this.fm.moveList;
    if (firstLegal.length === 1) {
      return { action: firstLegal[0], bestPlan: [firstLegal[0]], fitness: 0 };
    }

    const randomGene = (stepIdx) => {
      const pool = stepIdx === 0 ? firstLegal : allMoves;
      return pool[Math.floor(this.rng() * pool.length)];
    };

    let pop = Array.from({ length: this.populationSize }, () => {
      const genes = new Array(this.horizon);
      for (let h = 0; h < this.horizon; h++) genes[h] = randomGene(h);
      return { genes, fitness: -Infinity };
    });

    for (let i = 0; i < pop.length; i++) {
      pop[i].fitness = this._scoreGenome(rootState, pop[i].genes);
    }

    for (let g = 0; g < this.generations; g++) {
      pop.sort((a, b) => b.fitness - a.fitness);
      const elites = Math.max(2, Math.floor(this.populationSize * 0.25));
      const nextPop = pop.slice(0, elites);

      const pickParent = () => {
        const i1 = Math.floor(this.rng() * pop.length);
        const i2 = Math.floor(this.rng() * pop.length);
        return pop[i1].fitness >= pop[i2].fitness ? pop[i1] : pop[i2];
      };

      while (nextPop.length < this.populationSize) {
        const p1 = pickParent();
        const p2 = pickParent();
        const childGenes = new Array(this.horizon);
        for (let h = 0; h < this.horizon; h++) {
          let gene = this.rng() < 0.5 ? p1.genes[h] : p2.genes[h];
          if (this.rng() < this.mutationRate) gene = randomGene(h);
          childGenes[h] = gene;
        }
        nextPop.push({
          genes: childGenes,
          fitness: 0,
        });
      }
      // Re-evaluate all genomes (including elites) against fresh stochastic rollouts to prevent lucky noise freezing!
      for (let i = 0; i < nextPop.length; i++) {
        const fresh = this._scoreGenome(rootState, nextPop[i].genes);
        nextPop[i].fitness = i < elites ? 0.5 * (nextPop[i].fitness + fresh) : fresh;
      }
      pop = nextPop;
    }

    pop.sort((a, b) => b.fitness - a.fitness);
    return {
      action: pop[0].genes[0],
      bestPlan: [...pop[0].genes],
      fitness: pop[0].fitness,
    };
  }
}
