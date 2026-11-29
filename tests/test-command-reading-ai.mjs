// Comprehensive unit & adversarial gameplay benchmark tests for pure-code player command
// reading, Path-Signature + DTW online goal recognition, and N-Gram Trie + MCTS/RHEA counter AI.
import assert from "node:assert/strict";
import {
  MotionCommandParser,
  MarkovCommandPredictor,
  computeTruncatedPathSignature,
  computeDtwDistance,
  buildSignatureFeatureStream,
  OnlinePathSignatureDtwRecognizer,
  ContextNGramTrie,
  createFightingForwardModel,
  OpponentModelMcts,
  OpponentModelRhea,
} from "../packages/core/index.js";

function makeSeededRng(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function testMotionParser() {
  const parser = new MotionCommandParser();
  assert.equal(parser.push("2", 10), null);
  assert.equal(parser.push("3", 13), null);
  assert.equal(parser.push("6", 16), null);
  assert.equal(parser.push("P", 19), "QCF");

  // Shoryuken 6 -> 2 -> 3 -> P within 18 frames
  assert.equal(parser.push("6", 30), null);
  assert.equal(parser.push("2", 34), null);
  assert.equal(parser.push("3", 38), null);
  assert.equal(parser.push("P", 41), "DP");

  // Too slow (> 18 frames) must NOT trigger false positive DP
  parser.reset();
  parser.push("6", 0);
  parser.push("2", 12);
  parser.push("3", 20);
  assert.equal(parser.push("P", 25), null);
  console.log("PASS MotionCommandParser (236P / 623P frame-window DFA)");
}

function testMarkovPredictor() {
  const actions = ["LIGHT", "HEAVY", "DP", "THROW", "BLOCK", "FIREBALL"];
  const markov = new MarkovCommandPredictor({
    order: 2,
    windowSize: 18,
    smoothing: 0.05,
    actions,
  });

  // Habit 1: Player repeatedly mashes LIGHT -> LIGHT -> DP in neutral
  const combo = ["LIGHT", "LIGHT", "DP"];
  for (let rep = 0; rep < 6; rep++) {
    for (const a of combo) markov.observe(a, "neutral");
  }

  const predAfterLL = markov.predict("neutral", ["LIGHT", "LIGHT"]);
  assert.equal(predAfterLL.action, "DP");
  assert.equal(predAfterLL.matchedOrder, 2);
  assert.ok(predAfterLL.probability > 0.80, `Expected P(DP|L,L) > 0.80, got ${predAfterLL.probability}`);

  // Phase isolation: wakeup habit (BLOCK -> THROW) should not pollute neutral
  for (let rep = 0; rep < 5; rep++) {
    markov.observe("BLOCK", "wakeup");
    markov.observe("THROW", "wakeup");
  }
  assert.equal(markov.predict("wakeup", ["BLOCK"]).action, "THROW");
  assert.equal(markov.predict("neutral", ["LIGHT", "LIGHT"]).action, "DP");

  // Sliding-window adaptation: player switches habit from L->L->DP to L->L->THROW!
  for (let rep = 0; rep < 8; rep++) {
    markov.observe("LIGHT", "neutral");
    markov.observe("LIGHT", "neutral");
    markov.observe("THROW", "neutral");
  }
  const adapted = markov.predict("neutral", ["LIGHT", "LIGHT"]);
  assert.equal(adapted.action, "THROW", "Sliding window must evict stale DP habit after player adapts");
  assert.ok(adapted.probability > 0.75);
  console.log("PASS MarkovCommandPredictor (m-th order transitions, phase isolation & window eviction)");
}

function testPathSignatureAndOnlineDtw() {
  // 1. Verify Levy signed area distinguishes clockwise vs counter-clockwise quarter-circle motions
  // even when start and end displacements (Level-1 signature) are identical!
  const qcfArc = [[0, 0], [0, -1], [0.7, -0.7], [1, 0]]; // Down -> Down-Forward -> Forward
  const jumpArc = [[0, 0], [0, 1], [0.7, 0.7], [1, 0]];  // Up -> Up-Forward -> Forward
  const sigQcf = computeTruncatedPathSignature(qcfArc, { depth: 2, includePoint: false, normalizeScale: false });
  const sigJump = computeTruncatedPathSignature(jumpArc, { depth: 2, includePoint: false, normalizeScale: false });

  // Level-1 displacement (dx=1, dy=0) is identical!
  assert.ok(Math.abs(sigQcf[0] - sigJump[0]) < 1e-9);
  assert.ok(Math.abs(sigQcf[1] - sigJump[1]) < 1e-9);
  // Level-2 signed area (S^{x,y} - S^{y,x}) has opposite sign!
  const areaQcf = 0.5 * (sigQcf[3] - sigQcf[4]);
  const areaJump = 0.5 * (sigJump[3] - sigJump[4]);
  assert.ok(areaQcf * areaJump < 0, `Signed Levy area must have opposite signs: ${areaQcf} vs ${areaJump}`);

  // 2. Verify time-warping invariance + online recognition across 4 distinct player movement intents
  const recognizer = new OnlinePathSignatureDtwRecognizer({
    sigWindow: 5,
    depth: 2,
    temperature: 0.25,
    subsequenceMode: true,
  });

  // 2D relative movement trajectories [normDist, heightY]
  const tplJumpIn = [
    [0.80, 0.0], [0.70, 0.35], [0.58, 0.68], [0.45, 0.85], [0.32, 0.65], [0.20, 0.30], [0.12, 0.0],
  ];
  const tplGroundDash = [
    [0.80, 0.0], [0.68, 0.0], [0.55, 0.0], [0.42, 0.0], [0.28, 0.0], [0.16, 0.0], [0.10, 0.0],
  ];
  const tplRetreatZone = [
    [0.45, 0.0], [0.54, 0.0], [0.64, 0.0], [0.74, 0.0], [0.84, 0.0], [0.92, 0.0],
  ];
  const tplShimmyBait = [
    [0.42, 0.0], [0.30, 0.0], [0.22, 0.0], [0.34, 0.0], [0.48, 0.0], [0.32, 0.0], [0.18, 0.0],
  ];

  recognizer.registerGoal("JUMP_IN", tplJumpIn);
  recognizer.registerGoal("DASH_GRAB", tplGroundDash);
  recognizer.registerGoal("RETREAT_ZONE", tplRetreatZone);
  recognizer.registerGoal("SHIMMY_BAIT", tplShimmyBait);

  // Feed a 2x time-stretched (slowed down + noisy) jump-in trajectory and check online recognition BEFORE landing!
  const slowNoisyJump = [
    [0.82, 0.0], [0.77, 0.16], [0.71, 0.34], [0.65, 0.52],
    [0.58, 0.70], [0.51, 0.83], [0.44, 0.84], [0.37, 0.72], [0.30, 0.54],
  ];
  let res = null;
  for (const pt of slowNoisyJump) res = recognizer.observe(pt);
  assert.equal(res.topGoal, "JUMP_IN", `Expected JUMP_IN on stretched arc, got ${res.topGoal}`);
  assert.ok(res.probability > 0.55, `Expected high posterior for JUMP_IN, got ${res.probability}`);

  // Immediately transition into a ground retreat without resetting stream (tests subsequence/Spring adaptability)
  const retreatStream = [
    [0.44, 0.0], [0.52, 0.0], [0.60, 0.0], [0.69, 0.0], [0.78, 0.0], [0.86, 0.0], [0.93, 0.0],
  ];
  for (const pt of retreatStream) res = recognizer.observe(pt);
  assert.equal(res.topGoal, "RETREAT_ZONE", `Expected RETREAT_ZONE after direction switch, got ${res.topGoal}`);

  // Offline DTW sanity check
  const f1 = buildSignatureFeatureStream(tplJumpIn);
  const f2 = buildSignatureFeatureStream(slowNoisyJump);
  const f3 = buildSignatureFeatureStream(tplRetreatZone);
  assert.ok(computeDtwDistance(f1, f2) < computeDtwDistance(f3, f2));
  console.log("PASS OnlinePathSignatureDtwRecognizer (Chen Depth-2 Levy area + streaming DTW)");
}

function testNGramTrieMctsAndRhea() {
  const fm = createFightingForwardModel();
  const rng = makeSeededRng(20261127);

  const trie = new ContextNGramTrie({
    maxN: 3,
    decay: 0.90,
    actions: fm.moveList,
  });

  // Scenario A: Player always wake-up / close-range mashes DP (Shoryuken) after LIGHT -> BLOCK
  for (let i = 0; i < 10; i++) {
    trie.observe("DP", "close", ["LIGHT", "BLOCK"]);
  }
  const predA = trie.predict("close", ["LIGHT", "BLOCK"]);
  assert.equal(predA.action, "DP");
  assert.equal(predA.matchedDepth, 2);
  assert.ok(predA.probability > 0.75);

  const rootClose = {
    ai: { x: -30, hp: 200, maxHp: 200, move: "IDLE", frame: 0, stun: 0, hitUsed: false },
    player: { x: 30, hp: 200, maxHp: 200, move: "IDLE", frame: 0, stun: 0, hitUsed: false },
    frame: 0,
    playerHistory: ["LIGHT", "BLOCK"],
  };

  // MCTS coupled with N-Gram Trie should anticipate DP (invuln frames 1-8, -14 blockstun on guard)
  // and choose BLOCK or BACKDASH to bait & punish, NEVER throwing LIGHT or THROW into an invulnerable DP!
  const mcts = new OpponentModelMcts({
    forwardModel: fm,
    opponentModel: trie,
    iterations: 220,
    maxDepth: 3,
    opponentExploreEps: 0.05,
    rng,
  });
  const decisionA = mcts.search(rootClose);
  assert.ok(
    decisionA.action === "BLOCK" || decisionA.action === "BACKDASH",
    `Against habitual wakeup DP, MCTS should bait with BLOCK or BACKDASH, got ${decisionA.action}`,
  );
  assert.ok(decisionA.expectedValue > 5, `Expected positive punish EV, got ${decisionA.expectedValue}`);

  // RHEA coupled with N-Gram Trie should also discover BLOCK -> heavy punish sequence!
  const rhea = new OpponentModelRhea({
    forwardModel: fm,
    opponentModel: trie,
    horizon: 3,
    populationSize: 20,
    generations: 12,
    rng,
  });
  const rheaRes = rhea.search(rootClose);
  assert.ok(
    rheaRes.action === "BLOCK" || rheaRes.action === "BACKDASH",
    `Against habitual wakeup DP, RHEA should start with BLOCK or BACKDASH, got ${rheaRes.bestPlan.join(" -> ")}`,
  );

  // Scenario B: Player adapts! Stops doing DP and turtles with BLOCK every time at close range.
  for (let i = 0; i < 24; i++) {
    trie.observe("BLOCK", "close", ["LIGHT", "BLOCK"]);
  }
  const predB = trie.predict("close", ["LIGHT", "BLOCK"]);
  assert.equal(predB.action, "BLOCK", "Exponential decay must forget DP and lock onto BLOCK");

  const decisionB = mcts.search(rootClose);
  assert.equal(
    decisionB.action,
    "THROW",
    `Against habitual close-range BLOCK turtle, MCTS must pick THROW to crack guard, got ${decisionB.action}`,
  );

  // Scenario C: Mid-range player spams FIREBALL after BACKDASH -> MCTS jumps over projectile with JUMP_IN!
  for (let i = 0; i < 15; i++) {
    trie.observe("FIREBALL", "mid", ["BACKDASH"]);
  }
  const rootMid = {
    ai: { x: -75, hp: 200, maxHp: 200, move: "IDLE", frame: 0, stun: 0, hitUsed: false },
    player: { x: 75, hp: 200, maxHp: 200, move: "IDLE", frame: 0, stun: 0, hitUsed: false },
    frame: 0,
    playerHistory: ["BACKDASH"],
  };
  const decisionC = mcts.search(rootMid);
  assert.equal(
    decisionC.action,
    "JUMP_IN",
    `Against habitual mid-range FIREBALL, MCTS should fly over projectile with JUMP_IN, got ${decisionC.action}`,
  );

  // Scenario D: Multi-round tournament (10 rounds) — Opponent-Model MCTS vs Blind MCTS
  // against an aggressive human-style mixup bot (wakeup DP after LIGHT, mid-range FIREBALL after BACKDASH, BLOCK turtle after HEAVY)
  let winsModeled = 0;
  let totalDiffModeled = 0;
  let totalDiffBlind = 0;

  for (const useModel of [true, false]) {
    const matchRng = makeSeededRng(9001);
    const liveTrie = new ContextNGramTrie({ maxN: 3, decay: 0.96, actions: fm.moveList });
    const agent = new OpponentModelMcts({
      forwardModel: fm,
      opponentModel: useModel ? liveTrie : null,
      iterations: 140,
      maxDepth: 2,
      opponentExploreEps: 0.08,
      rng: matchRng,
    });

    for (let round = 0; round < 8; round++) {
      let state = {
        ai: { x: -55, hp: 200, maxHp: 200, move: "IDLE", frame: 0, stun: 0, hitUsed: false },
        player: { x: 55, hp: 200, maxHp: 200, move: "IDLE", frame: 0, stun: 0, hitUsed: false },
        frame: 0,
        playerHistory: [],
      };

      for (let turn = 0; turn < 28 && !fm.isTerminal(state); turn++) {
        const ctx = fm.contextOf(state);
        const aiMove = agent.search(state).action;
        const dist = Math.abs(state.ai.x - state.player.x);
        const lastPl = state.playerHistory[state.playerHistory.length - 1] || "IDLE";

        // Strong conditional habits that blind uniform MCTS mis-evaluates:
        // - Close range: mashes invincible DP after LIGHT or IDLE, turtles with BLOCK after DP
        // - Mid range: spams FIREBALL
        let plMove;
        if (dist < 115) {
          plMove = lastPl === "DP" ? "BLOCK" : "DP";
        } else if (dist < 215) {
          plMove = "FIREBALL";
        } else {
          plMove = "WALK_F";
        }

        liveTrie.observe(plMove, ctx, state.playerHistory);
        state = fm.stepMacro(state, aiMove, plMove);
      }

      const diff = state.ai.hp - state.player.hp;
      if (useModel) {
        totalDiffModeled += diff;
        if (diff > 0) winsModeled++;
      } else {
        totalDiffBlind += diff;
      }
    }
  }

  assert.ok(winsModeled >= 7, `Opponent-Model MCTS should win >=7/8 rounds (won ${winsModeled}/8)`);
  assert.ok(
    totalDiffModeled > totalDiffBlind + 150,
    `Opponent-Model MCTS (${totalDiffModeled}) must significantly outperform blind MCTS (${totalDiffBlind})`,
  );
  console.log(`PASS ContextNGramTrie + OpponentModelMcts & RHEA (8-round Modeled HP diff: +${totalDiffModeled} vs Blind: +${totalDiffBlind})`);
}

testMotionParser();
testMarkovPredictor();
testPathSignatureAndOnlineDtw();
testNGramTrieMctsAndRhea();
console.log("ALL PURE-CODE PLAYER COMMAND READING ALGORITHMS VERIFIED.");
