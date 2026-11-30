// 3a.js — QA & Physics Health Checks ESM Bundle
var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
  get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
}) : x)(function(x) {
  if (typeof require !== "undefined")
    return require.apply(this, arguments);
  throw Error('Dynamic require of "' + x + '" is not supported');
});

// packages/core/DeterministicRng.js
function createDeterministicRng(seed = 2026) {
  let s = seed >>> 0;
  return () => {
    s = s + 1831565813 >>> 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// packages/qa/ReplayHarness.js
async function withSeededMathRandom(seed, fn) {
  const orig = Math.random;
  Math.random = createDeterministicRng(seed);
  try {
    return await fn();
  } finally {
    Math.random = orig;
  }
}
function quantizeSnapshot(value, decimals = 3) {
  const factor = 10 ** decimals;
  const walk = (v) => {
    if (typeof v === "number") {
      if (!Number.isFinite(v))
        return String(v);
      const q = Math.round(v * factor) / factor;
      return Object.is(q, -0) ? 0 : q;
    }
    if (Array.isArray(v))
      return v.map(walk);
    if (v && typeof v === "object") {
      const out = {};
      for (const k of Object.keys(v).sort()) {
        out[k] = walk(v[k]);
      }
      return out;
    }
    return v;
  };
  return walk(value);
}
function digestSnapshots(snapshots) {
  const str = JSON.stringify(quantizeSnapshot(snapshots, 3));
  let h = 2166136261;
  for (let i = 0;i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

class ReplayHarness {
  constructor({
    dt = 1 / 60,
    seed = 20260417,
    input = null,
    onKey = null,
    stepFrame,
    sampleState = null,
    sampleEvery = 15,
    debugBridge = null
  }) {
    if (typeof stepFrame !== "function") {
      throw new Error("ReplayHarness requires stepFrame(dt, frameIndex)");
    }
    this.dt = dt;
    this.seed = seed;
    this.input = input;
    this.onKey = onKey;
    this.stepFrame = stepFrame;
    this.sampleState = sampleState;
    this.sampleEvery = Math.max(1, sampleEvery | 0);
    this.debugBridge = debugBridge;
  }
  _applyEvent(ev, frame) {
    if (typeof ev.action === "function") {
      ev.action({ frame, dt: this.dt, input: this.input });
    }
    if (ev.key != null) {
      const isDown = ev.down !== false;
      if (this.onKey) {
        this.onKey(ev.key, isDown, frame);
      } else if (this.input) {
        if (isDown)
          this.input.down(ev.key);
        else
          this.input.up(ev.key);
      }
    }
    if (ev.look && this.input?.look) {
      this.input.look(ev.look[0], ev.look[1]);
    }
    if (ev.stick && this.input?.setStick) {
      this.input.setStick(ev.stick[0], ev.stick[1]);
    }
  }
  run(tape = [], totalFrames = 120) {
    const byFrame = new Map;
    for (const ev of tape) {
      const f = Math.max(0, ev.frame | 0);
      let bucket = byFrame.get(f);
      if (!bucket)
        byFrame.set(f, bucket = []);
      bucket.push(ev);
    }
    const snapshots = [];
    const origRandom = Math.random;
    Math.random = createDeterministicRng(this.seed);
    try {
      for (let frame = 0;frame < totalFrames; frame++) {
        const events = byFrame.get(frame);
        if (events) {
          for (let i = 0;i < events.length; i++) {
            this._applyEvent(events[i], frame);
          }
        }
        this.stepFrame(this.dt, frame);
        if (this.sampleState && ((frame + 1) % this.sampleEvery === 0 || frame === totalFrames - 1)) {
          const snap = quantizeSnapshot({
            frame: frame + 1,
            t: (frame + 1) * this.dt,
            ...this.sampleState(frame + 1)
          });
          snapshots.push(snap);
          this.debugBridge?.record?.({ type: "replay:snapshot", ...snap });
        }
      }
    } finally {
      Math.random = origRandom;
    }
    const finalState = this.sampleState ? quantizeSnapshot(this.sampleState(totalFrames)) : null;
    const debugLog = this.debugBridge ? quantizeSnapshot(this.debugBridge.log) : [];
    return {
      frames: totalFrames,
      dt: this.dt,
      snapshots,
      finalState,
      debugLog,
      digest: digestSnapshots({ snapshots, debugLog })
    };
  }
}
function auditThreeHotPathAllocations(THREE, fn) {
  const counts = {
    vector2Clone: 0,
    vector3Clone: 0,
    vector4Clone: 0,
    quaternionClone: 0,
    eulerClone: 0,
    matrix4Clone: 0,
    colorClone: 0,
    box3Clone: 0,
    sphereClone: 0,
    totalClones: 0
  };
  const patches = [
    [THREE.Vector2?.prototype, "clone", "vector2Clone"],
    [THREE.Vector3?.prototype, "clone", "vector3Clone"],
    [THREE.Vector4?.prototype, "clone", "vector4Clone"],
    [THREE.Quaternion?.prototype, "clone", "quaternionClone"],
    [THREE.Euler?.prototype, "clone", "eulerClone"],
    [THREE.Matrix4?.prototype, "clone", "matrix4Clone"],
    [THREE.Color?.prototype, "clone", "colorClone"],
    [THREE.Box3?.prototype, "clone", "box3Clone"],
    [THREE.Sphere?.prototype, "clone", "sphereClone"]
  ];
  const originals = patches.map(([proto, method]) => proto?.[method]);
  for (let i = 0;i < patches.length; i++) {
    const [proto, method, key] = patches[i];
    const orig = originals[i];
    if (!proto || typeof orig !== "function")
      continue;
    proto[method] = function(...args) {
      counts[key]++;
      counts.totalClones++;
      return orig.apply(this, args);
    };
  }
  let elapsedMs = 0;
  try {
    const t0 = performance.now();
    fn();
    elapsedMs = performance.now() - t0;
  } finally {
    for (let i = 0;i < patches.length; i++) {
      const [proto, method] = patches[i];
      if (proto && originals[i])
        proto[method] = originals[i];
    }
  }
  return { counts, elapsedMs };
}
// packages/qa/PhysicsHealthChecks.js
function r3(n) {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : n;
}
function auditCrossFpsJumpParity({
  reset,
  triggerJump,
  releaseJump = null,
  step,
  getY,
  isOnGround,
  rates = [20, 60, 120],
  settleSec = 0.5,
  maxDurationSec = 2.4,
  maxSpreadM = 0.06,
  minJumpRiseM = 0.5,
  checkShortTap = true,
  shortTapHoldSec = 0.08
} = {}) {
  const issues = [];
  const runs = {};
  const runJump = (fps, holdSec) => {
    const dt = 1 / fps;
    reset();
    const maxSettle = Math.max(4, Math.ceil(settleSec * fps));
    for (let i = 0;i < maxSettle; i++) {
      step(dt, { jumpHeld: false });
      if (i >= 2 && isOnGround())
        break;
    }
    const startY = getY();
    if (!Number.isFinite(startY)) {
      return { startY, peakY: NaN, rise: NaN, endY: NaN, landed: false, nan: true };
    }
    let released = false;
    triggerJump();
    let peakY = startY;
    let landed = false;
    let nan = false;
    const maxSteps = Math.ceil(maxDurationSec * fps);
    for (let i = 0;i < maxSteps; i++) {
      const elapsed = i * dt;
      if (!released && elapsed >= holdSec) {
        released = true;
        releaseJump?.();
      }
      step(dt, { jumpHeld: !released });
      const y = getY();
      if (!Number.isFinite(y)) {
        nan = true;
        break;
      }
      if (y > peakY)
        peakY = y;
      if (i > Math.max(2, Math.round(0.12 * fps)) && isOnGround()) {
        landed = true;
        break;
      }
    }
    if (!released)
      releaseJump?.();
    const endY = getY();
    return {
      fps,
      startY: r3(startY),
      peakY: r3(peakY),
      rise: r3(peakY - startY),
      endY: r3(endY),
      landed,
      nan
    };
  };
  const rises = [];
  for (const fps of rates) {
    const res = runJump(fps, 0.85);
    runs[`fps${fps}`] = res;
    if (res.nan)
      issues.push(`NaN height during ${fps}fps jump`);
    if (!res.landed)
      issues.push(`Jump at ${fps}fps never returned to ground within ${maxDurationSec}s`);
    if (Number.isFinite(res.rise)) {
      rises.push(res.rise);
      if (res.rise < minJumpRiseM) {
        issues.push(`Jump rise at ${fps}fps too small (${res.rise}m < ${minJumpRiseM}m)`);
      }
    }
  }
  const spreadM = rises.length >= 2 ? r3(Math.max(...rises) - Math.min(...rises)) : 0;
  if (spreadM > maxSpreadM) {
    issues.push(`Cross-FPS jump height spread ${spreadM}m exceeds tolerance ${maxSpreadM}m (${JSON.stringify(rises)})`);
  }
  let shortTap = null;
  if (checkShortTap && releaseJump) {
    const baseFps = rates.includes(60) ? 60 : rates[0];
    shortTap = runJump(baseFps, shortTapHoldSec);
    const fullRef = runs[`fps${baseFps}`];
    if (shortTap.nan)
      issues.push("NaN height during short-tap jump");
    if (!shortTap.landed)
      issues.push("Short-tap jump did not land cleanly");
    if (fullRef && Number.isFinite(shortTap.rise) && shortTap.rise >= fullRef.rise - 0.12) {
      issues.push(`Short-tap jump (${shortTap.rise}m) not noticeably lower than full jump (${fullRef.rise}m)`);
    }
  }
  return {
    name: "cross-fps-jump-parity",
    ok: issues.length === 0,
    spreadM,
    maxSpreadM,
    runs,
    shortTap,
    issues
  };
}
function auditHighSpeedFall({
  reset,
  step,
  getY,
  getVy,
  isOnGround,
  getGroundY = null,
  dropHeight = 85,
  dt = 1 / 30,
  maxSteps = 180,
  minExpectedFallSpeed = 12,
  maxTerminalSpeed = 48,
  maxTunnelErrorM = 0.3
} = {}) {
  const issues = [];
  reset(dropHeight);
  const startY = getY();
  const expectedGroundY = getGroundY ? getGroundY() : 0;
  let minVy = 0;
  let minY = startY;
  let landedStep = -1;
  let nan = false;
  for (let i = 0;i < maxSteps; i++) {
    step(dt);
    const y = getY();
    const vy = getVy();
    if (!Number.isFinite(y) || !Number.isFinite(vy)) {
      nan = true;
      break;
    }
    if (vy < minVy)
      minVy = vy;
    if (y < minY)
      minY = y;
    if (landedStep < 0 && isOnGround()) {
      landedStep = i + 1;
      break;
    }
  }
  const finalY = getY();
  const finalVy = getVy();
  if (nan)
    issues.push("NaN detected during high-speed fall");
  if (landedStep < 0)
    issues.push(`Actor dropped from ${dropHeight}m did not land within ${maxSteps} steps (finalY=${r3(finalY)})`);
  if (Math.abs(minVy) < minExpectedFallSpeed) {
    issues.push(`Peak fall speed ${r3(minVy)} m/s slower than expected minimum -${minExpectedFallSpeed} m/s`);
  }
  if (Math.abs(minVy) > maxTerminalSpeed) {
    issues.push(`Peak fall speed ${r3(minVy)} m/s exceeded terminal cap ${maxTerminalSpeed} m/s`);
  }
  if (Number.isFinite(expectedGroundY) && minY < expectedGroundY - maxTunnelErrorM) {
    issues.push(`Floor tunneling detected: minY=${r3(minY)}m dipped below groundY=${r3(expectedGroundY)}m`);
  }
  return {
    name: "high-speed-fall",
    ok: issues.length === 0,
    startY: r3(startY),
    expectedGroundY: r3(expectedGroundY),
    minVy: r3(minVy),
    minY: r3(minY),
    finalY: r3(finalY),
    finalVy: r3(finalVy),
    landedStep,
    issues
  };
}
function auditSlopedSurfaceAabbs(gridOrWorld, {
  roadCategory = "road",
  maxFlatThickness = 0.45,
  maxAllowed = 0,
  sampleLimit = 10
} = {}) {
  const issues = [];
  const map = gridOrWorld?.grid instanceof Map ? gridOrWorld.grid : gridOrWorld;
  if (!(map instanceof Map)) {
    return {
      name: "sloped-surface-aabbs",
      ok: false,
      totalColliders: 0,
      roadColliders: 0,
      phantomCount: 0,
      samples: [],
      issues: ["Expected ObbSpatialGrid or Map instance"]
    };
  }
  const seen = new Set;
  let roadColliders = 0;
  const phantoms = [];
  for (const list of map.values()) {
    if (!Array.isArray(list))
      continue;
    for (let i = 0;i < list.length; i++) {
      const b = list[i];
      if (!b || seen.has(b))
        continue;
      seen.add(b);
      if (b.cat === roadCategory) {
        roadColliders++;
        const sy = (b.maxY ?? 0) - (b.minY ?? 0);
        if (sy > maxFlatThickness) {
          phantoms.push({
            chunkId: b.chunkId ?? null,
            minY: r3(b.minY),
            maxY: r3(b.maxY),
            sy: r3(sy),
            cx: r3(b.cx ?? (b.minX + b.maxX) * 0.5),
            cz: r3(b.cz ?? (b.minZ + b.maxZ) * 0.5)
          });
        }
      }
    }
  }
  if (phantoms.length > maxAllowed) {
    issues.push(`Found ${phantoms.length} sloped/thick '${roadCategory}' flat-top AABBs (sy > ${maxFlatThickness}m, allowed <= ${maxAllowed})`);
  }
  return {
    name: "sloped-surface-aabbs",
    ok: issues.length === 0,
    totalColliders: seen.size,
    roadColliders,
    phantomCount: phantoms.length,
    samples: phantoms.slice(0, sampleLimit),
    issues
  };
}
function auditCeilingCollision({
  reset,
  step,
  getY,
  getVy = null,
  ceilingY,
  headHeight = 1.65,
  dt = 1 / 60,
  steps = 30,
  toleranceM = 0.06
} = {}) {
  const issues = [];
  reset();
  let peakHeadY = -Infinity;
  let bonked = false;
  for (let i = 0;i < steps; i++) {
    step(dt);
    const y = getY();
    const vy = getVy ? getVy() : null;
    const headY = y + headHeight;
    if (headY > peakHeadY)
      peakHeadY = headY;
    if (vy != null && vy <= 0 && i < steps - 1)
      bonked = true;
  }
  if (peakHeadY > ceilingY + toleranceM) {
    issues.push(`Head clipped through ceiling: peakHeadY=${r3(peakHeadY)}m > ceilingY=${r3(ceilingY)}m`);
  }
  return {
    name: "ceiling-collision",
    ok: issues.length === 0,
    peakHeadY: r3(peakHeadY),
    ceilingY: r3(ceilingY),
    bonked,
    issues
  };
}
function auditGlideEnergy({
  enterGlideAtHeight,
  setControls,
  step,
  getY,
  getVy,
  getHorizSpeed,
  dt = 1 / 30,
  aerodynamicGlider = false,
  minForwardAirspeed = 4,
  allowZeroGravityHover = false,
  minDiveSpeedGain = 4,
  minFlareClimbM = 1.5,
  maxHoverDescendHorizSpeed = 1
} = {}) {
  const issues = [];
  enterGlideAtHeight(100);
  setControls({ forward: false, descend: false, ascend: false });
  for (let i = 0;i < 35; i++)
    step(dt);
  const handsOff = { y: r3(getY()), vy: r3(getVy()), spd: r3(getHorizSpeed()) };
  if (!allowZeroGravityHover && handsOff.vy >= -0.1) {
    issues.push(`Hands-off glide/hover violates gravity (vy=${handsOff.vy} m/s, expected gentle sink < -0.1)`);
  }
  if (aerodynamicGlider && handsOff.spd < minForwardAirspeed) {
    issues.push(`Aerodynamic glider stalled to ${handsOff.spd} m/s (expected forward airspeed >= ${minForwardAirspeed} m/s)`);
  }
  let hoverDescend = null;
  if (!aerodynamicGlider) {
    setControls({ forward: false, descend: true, ascend: false });
    let maxHoverDescSpd = 0;
    for (let i = 0;i < 25; i++) {
      step(dt);
      maxHoverDescSpd = Math.max(maxHoverDescSpd, getHorizSpeed());
    }
    hoverDescend = { y: r3(getY()), vy: r3(getVy()), maxHorizSpd: r3(maxHoverDescSpd) };
    if (maxHoverDescSpd > maxHoverDescendHorizSpeed) {
      issues.push(`Hover descent lurched forward (horizSpeed=${r3(maxHoverDescSpd)} m/s > ${maxHoverDescendHorizSpeed})`);
    }
    if (hoverDescend.vy >= -3) {
      issues.push(`Hover descent too slow (vy=${hoverDescend.vy} m/s)`);
    }
  }
  enterGlideAtHeight(100);
  setControls({ forward: true, descend: false, ascend: false });
  for (let i = 0;i < 35; i++)
    step(dt);
  const cruise = { y: r3(getY()), vy: r3(getVy()), spd: r3(getHorizSpeed()) };
  const yBeforeDive = getY();
  setControls({ forward: true, descend: true, ascend: false });
  for (let i = 0;i < 45; i++)
    step(dt);
  const dive = { y: r3(getY()), vy: r3(getVy()), spd: r3(getHorizSpeed()), dropM: r3(yBeforeDive - getY()) };
  const yAtRelease = getY();
  let peakY = yAtRelease;
  let peakVy = -Infinity;
  setControls({ forward: false, descend: false, ascend: false });
  for (let i = 0;i < 75; i++) {
    step(dt);
    const y = getY();
    const vy = getVy();
    if (y > peakY)
      peakY = y;
    if (vy > peakVy)
      peakVy = vy;
  }
  const flare = { swoopClimbM: r3(peakY - yAtRelease), peakVy: r3(peakVy) };
  if (dive.spd < cruise.spd + minDiveSpeedGain) {
    issues.push(`Power dive did not gain enough speed (${dive.spd} vs cruise ${cruise.spd} m/s)`);
  }
  if (flare.swoopClimbM < minFlareClimbM) {
    issues.push(`Releasing dive did not flare into upward climb (${flare.swoopClimbM}m < ${minFlareClimbM}m)`);
  }
  if (aerodynamicGlider && flare.swoopClimbM > dive.dropM + 0.5) {
    issues.push(`Energy conservation violated: flare climb (${flare.swoopClimbM}m) exceeded dive drop (${dive.dropM}m)`);
  }
  return {
    name: "glide-energy",
    ok: issues.length === 0,
    handsOff,
    hoverDescend,
    cruise,
    dive,
    flare,
    issues
  };
}
async function auditOpenWorldSuite(adapter = {}) {
  const results = [];
  if (adapter.slopedAabbs) {
    results.push(auditSlopedSurfaceAabbs(adapter.slopedAabbs.grid, adapter.slopedAabbs.opts));
  }
  if (adapter.jump) {
    results.push(auditCrossFpsJumpParity(adapter.jump));
  }
  if (adapter.fall) {
    results.push(auditHighSpeedFall(adapter.fall));
  }
  if (adapter.ceiling) {
    results.push(auditCeilingCollision(adapter.ceiling));
  }
  if (adapter.glide) {
    results.push(auditGlideEnergy(adapter.glide));
  }
  if (typeof adapter.customChecks === "function") {
    const extra = await adapter.customChecks();
    if (Array.isArray(extra))
      results.push(...extra);
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  return {
    ok: failed === 0,
    passed,
    failed,
    total: results.length,
    results
  };
}
// packages/qa/VfxMetrics.js
function r32(n) {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : n;
}
function r4(n) {
  return Number.isFinite(n) ? Math.round(n * 1e4) / 1e4 : n;
}
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
function percentile(sortedAsc, q) {
  if (!sortedAsc.length)
    return 0;
  const idx = clamp(Math.floor((sortedAsc.length - 1) * q), 0, sortedAsc.length - 1);
  return sortedAsc[idx];
}
function auditFluidConservationAndDynamics({
  shallowWater = null,
  freshBlood = null,
  bloodPool = null,
  step = null,
  sampleParticles = null,
  dt = 1 / 60,
  steps = 120,
  freeEvolutionAfterStep = 0,
  maxVolumeDriftRatio = 0.02,
  maxDiffusionMassErrorRatio = 0.03,
  maxDryLeakage = 0.000001,
  maxEnergyGainRatio = 0.015,
  minExpectedVorticity = 0,
  unforcedUpwardAccelTol = 0.75
} = {}) {
  const issues = [];
  const sw = shallowWater || bloodPool?.simulation || null;
  const fb = freshBlood || bloodPool?.fresh || null;
  const stepFn = step || ((stepDt) => {
    if (bloodPool)
      bloodPool.update(stepDt);
    else {
      sw?.update?.(stepDt);
      fb?.update?.(stepDt);
    }
  });
  const measureShallowWater = (sim) => {
    const { cols, rows, dx, dz, depths: d, height: h, velocity: v, dryThreshold: dry, gravity: g } = sim;
    const cellArea = dx * dz;
    const ix2 = 1 / (dx * dx);
    const iz2 = 1 / (dz * dz);
    let basinVolume = 0;
    let displacedVolume = 0;
    let dryLeakage = 0;
    let kineticE = 0;
    let potentialE = 0;
    let nanCount = 0;
    for (let y = 0;y < rows; y++) {
      for (let x = 0;x < cols; x++) {
        const i = y * cols + x;
        const hi = h[i];
        const vi = v[i];
        if (!Number.isFinite(hi) || !Number.isFinite(vi)) {
          nanCount++;
          continue;
        }
        if (d[i] < dry) {
          dryLeakage += (Math.abs(hi) + Math.abs(vi)) * cellArea;
          continue;
        }
        basinVolume += d[i] * cellArea;
        displacedVolume += hi * cellArea;
        kineticE += 0.5 * vi * vi * cellArea;
        if (x + 1 < cols && d[i + 1] >= dry) {
          const dh = h[i + 1] - hi;
          potentialE += 0.5 * g * Math.min(d[i], d[i + 1]) * dh * dh * ix2 * cellArea;
        }
        if (y + 1 < rows && d[i + cols] >= dry) {
          const dh = h[i + cols] - hi;
          potentialE += 0.5 * g * Math.min(d[i], d[i + cols]) * dh * dh * iz2 * cellArea;
        }
      }
    }
    let curlSum = 0;
    let curlMax = 0;
    let interiorWet = 0;
    for (let y = 1;y < rows - 1; y++) {
      for (let x = 1;x < cols - 1; x++) {
        const i = y * cols + x;
        if (d[i] < dry)
          continue;
        const qzR = -d[i + 1] * (h[Math.min(rows - 1, y + 1) * cols + (x + 1)] - h[Math.max(0, y - 1) * cols + (x + 1)]) / (2 * dz);
        const qzL = -d[i - 1] * (h[Math.min(rows - 1, y + 1) * cols + (x - 1)] - h[Math.max(0, y - 1) * cols + (x - 1)]) / (2 * dz);
        const qxU = -d[i + cols] * (h[(y + 1) * cols + Math.min(cols - 1, x + 1)] - h[(y + 1) * cols + Math.max(0, x - 1)]) / (2 * dx);
        const qxD = -d[i - cols] * (h[(y - 1) * cols + Math.min(cols - 1, x + 1)] - h[(y - 1) * cols + Math.max(0, x - 1)]) / (2 * dx);
        const curl = Math.abs((qzR - qzL) / (2 * dx) - (qxU - qxD) / (2 * dz));
        const lap = Math.abs((h[i + 1] - 2 * h[i] + h[i - 1]) * ix2 + (h[i + cols] - 2 * h[i] + h[i - cols]) * iz2);
        const detail = curl + 0.1 * lap;
        curlSum += detail;
        if (detail > curlMax)
          curlMax = detail;
        interiorWet++;
      }
    }
    return {
      basinVolume,
      displacedVolume,
      totalVolume: basinVolume + displacedVolume,
      dryLeakage,
      energy: kineticE + potentialE,
      vorticityMean: interiorWet > 0 ? curlSum / interiorWet : 0,
      vorticityPeak: curlMax,
      nanCount
    };
  };
  const measureFreshBlood = (sim) => {
    const { cols, rows, dx, dz, depths: d, value: val, dryThreshold: dry } = sim;
    const cellArea = dx * dz;
    let wetMass = 0;
    let dryMass = 0;
    let peakVal = 0;
    for (let i = 0;i < cols * rows; i++) {
      const v = val[i];
      if (d[i] < dry)
        dryMass += Math.abs(v) * cellArea;
      else {
        wetMass += v * cellArea;
        if (v > peakVal)
          peakVal = v;
      }
    }
    return { wetMass, dryMass, peakVal };
  };
  let initSw = sw ? measureShallowWater(sw) : null;
  let refVolume = initSw ? initSw.totalVolume : 0;
  let prevEnergy = initSw ? initSw.energy : 0;
  let peakEnergy = prevEnergy;
  let maxVolDriftRatio = 0;
  let maxDryLeak = initSw ? initSw.dryLeakage : 0;
  let energyGainViolations = 0;
  let maxEnergyJumpRatio = 0;
  let maxVorticityMean = initSw ? initSw.vorticityMean : 0;
  let maxVorticityPeak = initSw ? initSw.vorticityPeak : 0;
  let nanDetected = initSw ? initSw.nanCount > 0 : false;
  let initFb = fb ? measureFreshBlood(fb) : null;
  let refCompensatedMass = initFb ? initFb.wetMass : 0;
  let fbElapsedSimSec = 0;
  let maxFbMassErrorRatio = 0;
  const prevParticles = new Map;
  let unforcedUpwardAccelCount = 0;
  let maxUnforcedUpwardAccel = 0;
  let particleSamplesChecked = 0;
  for (let s = 0;s < steps; s++) {
    const fbClockBefore = fb ? fb.clock : 0;
    stepFn(dt, s);
    if (sw) {
      const cur = measureShallowWater(sw);
      if (cur.nanCount > 0)
        nanDetected = true;
      if (s === freeEvolutionAfterStep) {
        refVolume = cur.totalVolume;
        prevEnergy = cur.energy;
      }
      if (s >= freeEvolutionAfterStep && cur.basinVolume > 0.000000001) {
        const drift = Math.abs(cur.totalVolume - refVolume) / cur.basinVolume;
        if (drift > maxVolDriftRatio)
          maxVolDriftRatio = drift;
        if (prevEnergy > 0.000000001 && cur.energy > prevEnergy) {
          const jumpRatio = (cur.energy - prevEnergy) / Math.max(peakEnergy, 0.000000001);
          if (jumpRatio > maxEnergyGainRatio) {
            energyGainViolations++;
            if (jumpRatio > maxEnergyJumpRatio)
              maxEnergyJumpRatio = jumpRatio;
          }
        }
        prevEnergy = cur.energy;
      }
      if (cur.energy > peakEnergy)
        peakEnergy = cur.energy;
      if (cur.dryLeakage > maxDryLeak)
        maxDryLeak = cur.dryLeakage;
      if (cur.vorticityMean > maxVorticityMean)
        maxVorticityMean = cur.vorticityMean;
      if (cur.vorticityPeak > maxVorticityPeak)
        maxVorticityPeak = cur.vorticityPeak;
    }
    if (fb && initFb && initFb.wetMass > 0.000000001) {
      const maybeClock = fbClockBefore + Math.max(0, dt);
      if (fb.clock === 0 && maybeClock >= fb.interval) {
        fbElapsedSimSec += Math.min(maybeClock, 0.25);
      }
      const curFb = measureFreshBlood(fb);
      if (curFb.dryMass > maxDryLeak)
        maxDryLeak = curFb.dryMass;
      const compensated = curFb.wetMass * Math.exp(fbElapsedSimSec / Math.max(0.000001, fb.fade));
      const errRatio = Math.abs(compensated - refCompensatedMass) / refCompensatedMass;
      if (errRatio > maxFbMassErrorRatio)
        maxFbMassErrorRatio = errRatio;
    }
    if (typeof sampleParticles === "function") {
      const list = sampleParticles(s) || [];
      const seenNow = new Set;
      for (let pi = 0;pi < list.length; pi++) {
        const p = list[pi];
        const key = p.id ?? pi;
        seenNow.add(key);
        const prev = prevParticles.get(key);
        if (prev && dt > 0.000001 && (p.age == null || p.age > prev.age)) {
          particleSamplesChecked++;
          const ay = (p.vy - prev.vy) / dt;
          const grav = p.gravity ?? 9.81;
          const bounced = p.bounced || prev.vy < 0 && p.vy > 0;
          const dragAllowance = prev.vy < 0 ? Math.abs(prev.vy) * (p.drag ?? 2) : 0;
          const netUnexplainedAy = ay - (-grav + dragAllowance);
          if (!bounced && grav > 0 && ay > unforcedUpwardAccelTol && netUnexplainedAy > unforcedUpwardAccelTol) {
            unforcedUpwardAccelCount++;
            if (ay > maxUnforcedUpwardAccel)
              maxUnforcedUpwardAccel = ay;
          }
        }
        prevParticles.set(key, { vy: p.vy, age: p.age ?? 0 });
      }
      for (const k of prevParticles.keys()) {
        if (!seenNow.has(k))
          prevParticles.delete(k);
      }
    }
  }
  const finalSw = sw ? measureShallowWater(sw) : null;
  if (nanDetected)
    issues.push("NaN/Infinity detected in fluid simulation state");
  if (sw && maxVolDriftRatio > maxVolumeDriftRatio) {
    issues.push(`Fluid volume conservation drift ${(maxVolDriftRatio * 100).toFixed(3)}% > ${(maxVolumeDriftRatio * 100).toFixed(2)}%`);
  }
  if (fb && initFb?.wetMass > 0.000000001 && maxFbMassErrorRatio > maxDiffusionMassErrorRatio) {
    issues.push(`Diffusion mass conservation error ${(maxFbMassErrorRatio * 100).toFixed(3)}% > ${(maxDiffusionMassErrorRatio * 100).toFixed(2)}%`);
  }
  if (maxDryLeak > maxDryLeakage) {
    issues.push(`Dry-boundary fluid leakage ${maxDryLeak.toExponential(2)} > ${maxDryLeakage.toExponential(2)}`);
  }
  if (energyGainViolations > 0) {
    issues.push(`Unphysical wave energy spike detected (${energyGainViolations} step(s), maxJump=${(maxEnergyJumpRatio * 100).toFixed(2)}%)`);
  }
  if (minExpectedVorticity > 0 && maxVorticityPeak < minExpectedVorticity) {
    issues.push(`Peak curl/vorticity detail ${r4(maxVorticityPeak)} below minimum ${minExpectedVorticity}`);
  }
  if (unforcedUpwardAccelCount > 0) {
    issues.push(`Detected ${unforcedUpwardAccelCount} unforced anti-gravity particle acceleration(s) (maxAy=${r32(maxUnforcedUpwardAccel)} m/s^2)`);
  }
  return {
    name: "fluid-conservation-and-dynamics",
    ok: issues.length === 0,
    steps,
    basinVolumeM3: initSw ? r4(initSw.basinVolume) : null,
    maxVolumeDriftRatio: r4(maxVolDriftRatio),
    maxDiffusionMassErrorRatio: fb ? r4(maxFbMassErrorRatio) : null,
    maxDryLeakage: Number(maxDryLeak.toExponential(3)),
    peakWaveEnergy: sw ? r4(peakEnergy) : null,
    finalWaveEnergy: finalSw ? r4(finalSw.energy) : null,
    energyGainViolations,
    vorticityMean: r4(maxVorticityMean),
    vorticityPeak: r4(maxVorticityPeak),
    particleSamplesChecked,
    unforcedUpwardAccelCount,
    issues
  };
}
function toNormalizedScalarFrame(frame, srcW, srcH, dstW, dstH, isRgba = false, valueScale = 1) {
  const out = new Float32Array(dstW * dstH);
  const sx = srcW / dstW;
  const sy = srcH / dstH;
  for (let y = 0;y < dstH; y++) {
    const sy0 = Math.min(srcH - 1, Math.floor((y + 0.5) * sy));
    for (let x = 0;x < dstW; x++) {
      const sx0 = Math.min(srcW - 1, Math.floor((x + 0.5) * sx));
      const idx = sy0 * srcW + sx0;
      if (isRgba) {
        const o = idx * 4;
        out[y * dstW + x] = (0.2126 * frame[o] + 0.7152 * frame[o + 1] + 0.0722 * frame[o + 2]) / 255;
      } else {
        out[y * dstW + x] = frame[idx] * valueScale;
      }
    }
  }
  return out;
}
function bilinearSample(grid, w, h, fx, fy) {
  const x = clamp(fx, 0, w - 1.0001);
  const y = clamp(fy, 0, h - 1.0001);
  const x0 = x | 0;
  const y0 = y | 0;
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const tx = x - x0;
  const ty = y - y0;
  const a = grid[y0 * w + x0] * (1 - tx) + grid[y0 * w + x1] * tx;
  const b = grid[y1 * w + x0] * (1 - tx) + grid[y1 * w + x1] * tx;
  return a * (1 - ty) + b * ty;
}
function computeDenseOpticalFlowLK(prev, curr, w, h, maxFlowPx = 4) {
  const n = w * h;
  const ix = new Float32Array(n);
  const iy = new Float32Array(n);
  const it = new Float32Array(n);
  for (let y = 1;y < h - 1; y++) {
    const row = y * w;
    for (let x = 1;x < w - 1; x++) {
      const i = row + x;
      ix[i] = 0.25 * (prev[i + 1] - prev[i - 1] + (curr[i + 1] - curr[i - 1]));
      iy[i] = 0.25 * (prev[i + w] - prev[i - w] + (curr[i + w] - curr[i - w]));
      it[i] = curr[i] - prev[i];
    }
  }
  const u = new Float32Array(n);
  const v = new Float32Array(n);
  const reg = 0.0001;
  for (let y = 1;y < h - 1; y++) {
    for (let x = 1;x < w - 1; x++) {
      let sxx = reg, syy = reg, sxy = 0, sxt = 0, syt = 0;
      for (let dy = -1;dy <= 1; dy++) {
        const r = (y + dy) * w + x;
        for (let dx = -1;dx <= 1; dx++) {
          const k = r + dx;
          const gx = ix[k], gy = iy[k], gt = it[k];
          sxx += gx * gx;
          syy += gy * gy;
          sxy += gx * gy;
          sxt += gx * gt;
          syt += gy * gt;
        }
      }
      const det = sxx * syy - sxy * sxy;
      if (det > 0.0000000001) {
        const fu = (-syy * sxt + sxy * syt) / det;
        const fv = (sxy * sxt - sxx * syt) / det;
        const idx = y * w + x;
        u[idx] = clamp(fu, -maxFlowPx, maxFlowPx);
        v[idx] = clamp(fv, -maxFlowPx, maxFlowPx);
      }
    }
  }
  return { u, v };
}
function auditTemporalConsistency({
  frames = null,
  captureFrame = null,
  step = null,
  width,
  height,
  isRgba = false,
  valueScale = 1,
  dt = 1 / 60,
  numFrames = 24,
  maxAnalysisWidth = 128,
  maxFlowPx = 4,
  flickerDeltaThreshold = 0.055,
  activeDeltaThreshold = 0.004,
  maxWarpingError = 0.08,
  maxFlickerRatio = 0.12,
  maxTof = 1.6
} = {}) {
  const issues = [];
  const rawFrames = [];
  if (Array.isArray(frames) && frames.length > 0) {
    for (let i = 0;i < frames.length; i++)
      rawFrames.push(frames[i]);
  } else if (typeof captureFrame === "function") {
    for (let i = 0;i < numFrames; i++) {
      if (i > 0 && typeof step === "function")
        step(dt, i);
      rawFrames.push(captureFrame(i));
    }
  }
  if (rawFrames.length < 3 || !(width > 1) || !(height > 1)) {
    return {
      name: "temporal-consistency",
      ok: false,
      frameCount: rawFrames.length,
      issues: ["Expected at least 3 valid frames and width/height > 1"]
    };
  }
  const scale = width > maxAnalysisWidth ? maxAnalysisWidth / width : 1;
  const aw = Math.max(4, Math.round(width * scale));
  const ah = Math.max(4, Math.round(height * scale));
  const normFrames = rawFrames.map((f) => toNormalizedScalarFrame(f, width, height, aw, ah, isRgba, valueScale));
  const n = aw * ah;
  let warpErrSum = 0;
  let rawDiffSum = 0;
  let tofSum = 0;
  let tofCount = 0;
  let maxFrameJump = 0;
  let prevFlow = null;
  const flickerFlips = new Uint16Array(n);
  const activeMask = new Uint8Array(n);
  for (let t = 1;t < normFrames.length; t++) {
    const prev = normFrames[t - 1];
    const curr = normFrames[t];
    const flow = computeDenseOpticalFlowLK(prev, curr, aw, ah, maxFlowPx);
    let stepWarpSum = 0;
    let stepRawSum = 0;
    for (let y = 0;y < ah; y++) {
      for (let x = 0;x < aw; x++) {
        const i = y * aw + x;
        const dRaw = Math.abs(curr[i] - prev[i]);
        stepRawSum += dRaw;
        if (dRaw > activeDeltaThreshold)
          activeMask[i] = 1;
        if (dRaw > maxFrameJump)
          maxFrameJump = dRaw;
        const warpedPrev = bilinearSample(prev, aw, ah, x - flow.u[i], y - flow.v[i]);
        const occWeight = Math.exp(-12 * dRaw * dRaw);
        stepWarpSum += occWeight * Math.abs(curr[i] - warpedPrev);
        if (prevFlow) {
          const prevU = bilinearSample(prevFlow.u, aw, ah, x - flow.u[i], y - flow.v[i]);
          const prevV = bilinearSample(prevFlow.v, aw, ah, x - flow.u[i], y - flow.v[i]);
          tofSum += Math.hypot(flow.u[i] - prevU, flow.v[i] - prevV);
          tofCount++;
        }
      }
    }
    warpErrSum += stepWarpSum / n;
    rawDiffSum += stepRawSum / n;
    prevFlow = flow;
    if (t >= 2) {
      const prev2 = normFrames[t - 2];
      for (let i = 0;i < n; i++) {
        const d1 = prev[i] - prev2[i];
        const d2 = curr[i] - prev[i];
        if (d1 * d2 < 0 && Math.abs(d1) >= flickerDeltaThreshold && Math.abs(d2) >= flickerDeltaThreshold) {
          flickerFlips[i]++;
        }
      }
    }
  }
  const pairs = normFrames.length - 1;
  const triples = Math.max(1, normFrames.length - 2);
  const meanWarpingError = warpErrSum / pairs;
  const meanRawDiff = rawDiffSum / pairs;
  const meanTof = tofCount > 0 ? tofSum / tofCount : 0;
  let activePixels = 0;
  let flickeringPixels = 0;
  let totalFlipEvents = 0;
  for (let i = 0;i < n; i++) {
    if (activeMask[i])
      activePixels++;
    if (flickerFlips[i] > 0) {
      flickeringPixels++;
      totalFlipEvents += flickerFlips[i];
    }
  }
  const denom = Math.max(activePixels, Math.round(n * 0.02), 1);
  const flickerRatio = totalFlipEvents / (denom * triples);
  if (meanWarpingError > maxWarpingError) {
    issues.push(`Optical-flow warping error ${r4(meanWarpingError)} exceeds budget ${maxWarpingError}`);
  }
  if (flickerRatio > maxFlickerRatio) {
    issues.push(`High-frequency boiling/flicker ratio ${(flickerRatio * 100).toFixed(2)}% exceeds budget ${(maxFlickerRatio * 100).toFixed(1)}%`);
  }
  if (meanTof > maxTof) {
    issues.push(`Temporal optical-flow jitter (tOF=${r4(meanTof)} px) exceeds budget ${maxTof} px`);
  }
  return {
    name: "temporal-consistency",
    ok: issues.length === 0,
    frameCount: normFrames.length,
    analysisSize: [aw, ah],
    meanRawFrameDiff: r4(meanRawDiff),
    meanWarpingError: r4(meanWarpingError),
    meanTof: r4(meanTof),
    flickerRatio: r4(flickerRatio),
    flickeringPixels,
    activePixels,
    maxFrameJump: r4(maxFrameJump),
    issues
  };
}
function sphereVolume(r) {
  return 4 / 3 * Math.PI * r * r * r;
}
function sphericalCapVolume(r, depth) {
  if (!(r > 0))
    return depth > 0 ? 0.000001 : 0;
  const h = clamp(depth, 0, 2 * r);
  return Math.PI * h * h * (3 * r - h) / 3;
}
function collectBuiltInCollisionSamples({ flipbookPools = [], vfxSystem = null, boneChains = [], customSamples = null }) {
  const out = [];
  for (const pool of flipbookPools) {
    if (!pool?.particles)
      continue;
    for (let i = 0;i < pool.particles.length; i++) {
      const p = pool.particles[i];
      if (!p.alive || p.mode === 2)
        continue;
      const u = clamp(p.age / Math.max(0.0001, p.life), 0, 1);
      const sz = p.size0 + (p.size1 - p.size0) * (1 - (1 - u) * (1 - u));
      out.push({ x: p.px, y: p.py, z: p.pz, radius: Math.max(0.01, sz * 0.15) });
    }
  }
  if (vfxSystem?.layerList) {
    for (const layer of vfxSystem.layerList) {
      if (!layer || layer.mesh?.material?.uniforms?.uGround?.value > 0.5)
        continue;
      for (let i = 0;i < layer.n; i++) {
        const i3 = i * 3;
        const sz = layer.par[i * 4];
        out.push({
          x: layer.pos[i3],
          y: layer.pos[i3 + 1],
          z: layer.pos[i3 + 2],
          radius: Math.max(0.01, sz * 0.12)
        });
      }
    }
  }
  for (const bc of boneChains) {
    if (!bc?.bones)
      continue;
    for (const bone of Object.values(bc.bones)) {
      if (!bone?.matrixWorld)
        continue;
      bone.updateWorldMatrix?.(true, false);
      const e = bone.matrixWorld.elements;
      out.push({ x: e[12], y: e[13], z: e[14], radius: bc.collisionRadius ?? 0.04 });
    }
  }
  if (typeof customSamples === "function") {
    const extra = customSamples() || [];
    for (let i = 0;i < extra.length; i++)
      out.push(extra[i]);
  }
  return out;
}
function auditCollisionPenetration({
  flipbookPools = [],
  vfxSystem = null,
  boneChains = [],
  samplePoints = null,
  step = null,
  sampleGround = () => 0,
  collisionWorld = null,
  colliders = [],
  dt = 1 / 60,
  steps = 90,
  skinToleranceM = 0.03,
  useParticleRadius = false,
  maxPenetrationRate = 0.02,
  maxVolumePenetrationRatio = 0.015,
  maxAllowedDepthM = 0.12
} = {}) {
  const issues = [];
  let totalSamples = 0;
  let penetratingSamples = 0;
  let maxPenetrationDepthM = 0;
  let totalVolumeM3 = 0;
  let penetratingVolumeM3 = 0;
  const queryGroundY = (x, y, z) => {
    if (collisionWorld?.groundAt) {
      const hit = collisionWorld.groundAt(x, z, y + 3, 30);
      if (hit)
        return hit.point.y;
    }
    if (typeof sampleGround === "function") {
      const g = sampleGround(x, z);
      if (typeof g === "number")
        return g;
      if (g && typeof g.point?.y === "number")
        return g.point.y;
    }
    return -Infinity;
  };
  const queryColliderPenetration = (x, y, z, r) => {
    let worst = 0;
    for (let i = 0;i < colliders.length; i++) {
      const c = colliders[i];
      if (c.type === "sphere") {
        const d = Math.hypot(x - c.x, y - c.y, z - c.z);
        const pen = c.radius + r - d;
        if (pen > worst)
          worst = pen;
      } else if (c.type === "box") {
        const dx = c.halfX + r - Math.abs(x - c.x);
        const dy = c.halfY + r - Math.abs(y - c.y);
        const dz = c.halfZ + r - Math.abs(z - c.z);
        if (dx > 0 && dy > 0 && dz > 0) {
          const pen = Math.min(dx, dy, dz);
          if (pen > worst)
            worst = pen;
        }
      }
    }
    return worst;
  };
  for (let s = 0;s < steps; s++) {
    if (s > 0 && typeof step === "function")
      step(dt, s);
    const pts = collectBuiltInCollisionSamples({
      flipbookPools,
      vfxSystem,
      boneChains,
      customSamples: samplePoints ? () => samplePoints(s) : null
    });
    for (let i = 0;i < pts.length; i++) {
      const p = pts[i];
      const r = Math.max(0.005, p.radius ?? 0.05);
      const effR = useParticleRadius ? r : 0;
      totalSamples++;
      totalVolumeM3 += sphereVolume(r);
      const gy = queryGroundY(p.x, p.y, p.z);
      const groundPen = Number.isFinite(gy) ? gy - (p.y - effR) : 0;
      const obstaclePen = queryColliderPenetration(p.x, p.y, p.z, effR);
      const rawPen = Math.max(groundPen, obstaclePen);
      const excessPen = rawPen - skinToleranceM;
      if (excessPen > 0) {
        penetratingSamples++;
        if (excessPen > maxPenetrationDepthM)
          maxPenetrationDepthM = excessPen;
        penetratingVolumeM3 += sphericalCapVolume(r, excessPen);
      }
    }
  }
  const penetrationRate = totalSamples > 0 ? penetratingSamples / totalSamples : 0;
  const penetratingVolumeRatio = totalVolumeM3 > 0 ? penetratingVolumeM3 / totalVolumeM3 : 0;
  if (penetrationRate > maxPenetrationRate) {
    issues.push(`Collision penetration rate ${(penetrationRate * 100).toFixed(2)}% exceeds budget ${(maxPenetrationRate * 100).toFixed(1)}%`);
  }
  if (penetratingVolumeRatio > maxVolumePenetrationRatio) {
    issues.push(`Penetrating volume ratio ${(penetratingVolumeRatio * 100).toFixed(2)}% exceeds budget ${(maxVolumePenetrationRatio * 100).toFixed(1)}%`);
  }
  if (maxPenetrationDepthM > maxAllowedDepthM) {
    issues.push(`Max penetration depth ${r32(maxPenetrationDepthM)}m exceeds tolerance ${maxAllowedDepthM}m`);
  }
  return {
    name: "collision-penetration",
    ok: issues.length === 0,
    totalSamples,
    penetratingSamples,
    penetrationRate: r4(penetrationRate),
    penetratingVolumeRatio: r4(penetratingVolumeRatio),
    maxPenetrationDepthM: r32(maxPenetrationDepthM),
    issues
  };
}
function buildOverdrawHeatmapRgba(counts, width, height) {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0;i < width * height; i++) {
    const c = counts[i];
    const o = i * 4;
    let r = 8, g = 10, b = 16;
    if (c === 0) {
      r = 8;
      g = 10;
      b = 16;
    } else if (c === 1) {
      r = 20;
      g = 90;
      b = 210;
    } else if (c === 2) {
      r = 20;
      g = 175;
      b = 180;
    } else if (c <= 4) {
      r = 45;
      g = 205;
      b = 75;
    } else if (c <= 7) {
      r = 235;
      g = 210;
      b = 35;
    } else if (c <= 11) {
      r = 245;
      g = 85;
      b = 30;
    } else if (c <= 14) {
      r = 235;
      g = 25;
      b = 45;
    } else {
      r = 255;
      g = 245;
      b = 250;
    }
    out[o] = r;
    out[o + 1] = g;
    out[o + 2] = b;
    out[o + 3] = 255;
  }
  return out;
}
function summarizeOverdrawCounts(counts, width, height, { maxMeanOverdraw, maxRedZoneRatio, maxWhiteZoneRatio, redLayerThreshold, whiteLayerThreshold, includeHeatmap }) {
  const totalPixels = width * height;
  let sumAll = 0;
  let affectedPixels = 0;
  let redPixels = 0;
  let whitePixels = 0;
  let maxOverdraw = 0;
  const hist = new Uint32Array(256);
  for (let i = 0;i < totalPixels; i++) {
    const c = counts[i];
    sumAll += c;
    if (c > 0)
      affectedPixels++;
    if (c >= redLayerThreshold)
      redPixels++;
    if (c >= whiteLayerThreshold)
      whitePixels++;
    if (c > maxOverdraw)
      maxOverdraw = c;
    hist[Math.min(255, c)]++;
  }
  const p95Target = Math.floor(totalPixels * 0.95);
  let acc = 0;
  let p95Viewport = 0;
  for (let k = 0;k < 256; k++) {
    acc += hist[k];
    if (acc >= p95Target) {
      p95Viewport = k;
      break;
    }
  }
  let p95Affected = 0;
  if (affectedPixels > 0) {
    const affTarget = Math.floor(affectedPixels * 0.95);
    let affAcc = 0;
    for (let k = 1;k < 256; k++) {
      affAcc += hist[k];
      if (affAcc >= affTarget) {
        p95Affected = k;
        break;
      }
    }
  }
  const meanViewportOverdraw = totalPixels > 0 ? sumAll / totalPixels : 0;
  const meanAffectedOverdraw = affectedPixels > 0 ? sumAll / affectedPixels : 0;
  const coverageRatio = totalPixels > 0 ? affectedPixels / totalPixels : 0;
  const redZoneRatio = totalPixels > 0 ? redPixels / totalPixels : 0;
  const whiteZoneRatio = totalPixels > 0 ? whitePixels / totalPixels : 0;
  const issues = [];
  if (meanViewportOverdraw > maxMeanOverdraw) {
    issues.push(`Mean viewport overdraw ${r32(meanViewportOverdraw)}x exceeds budget ${maxMeanOverdraw}x`);
  }
  if (redZoneRatio > maxRedZoneRatio) {
    issues.push(`Red-zone overdraw (>=${redLayerThreshold} layers) covers ${(redZoneRatio * 100).toFixed(2)}% of screen (budget <= ${(maxRedZoneRatio * 100).toFixed(1)}%)`);
  }
  if (whiteZoneRatio > maxWhiteZoneRatio) {
    issues.push(`White-zone critical overdraw (>=${whiteLayerThreshold} layers) covers ${(whiteZoneRatio * 100).toFixed(2)}% of screen (budget <= ${(maxWhiteZoneRatio * 100).toFixed(1)}%)`);
  }
  const out = {
    width,
    height,
    meanViewportOverdraw: r32(meanViewportOverdraw),
    meanAffectedOverdraw: r32(meanAffectedOverdraw),
    p95ViewportOverdraw: p95Viewport,
    p95AffectedOverdraw: p95Affected,
    maxOverdraw,
    coverageRatio: r4(coverageRatio),
    redZoneRatio: r4(redZoneRatio),
    whiteZoneRatio: r4(whiteZoneRatio),
    issues
  };
  if (includeHeatmap)
    out.heatmapRgba = buildOverdrawHeatmapRgba(counts, width, height);
  return out;
}
function createShaderOverdrawClone(THREE, mat, keepDiscard = true) {
  const stepConst = "const float _3A_OD_STEP = 1.0 / 255.0;";
  const applyAdditive = (m) => {
    m.transparent = true;
    m.depthWrite = false;
    m.depthTest = mat.depthTest ?? true;
    m.side = mat.side ?? THREE.DoubleSide;
    m.blending = THREE.CustomBlending;
    m.blendEquation = THREE.AddEquation;
    m.blendSrc = THREE.OneFactor;
    m.blendDst = THREE.OneFactor;
    m.forceSinglePass = true;
    return m;
  };
  if (mat.isShaderMaterial || mat.isRawShaderMaterial) {
    let frag = mat.fragmentShader || "";
    if (!keepDiscard) {
      frag = `${stepConst}
void main() { gl_FragColor = vec4(_3A_OD_STEP, _3A_OD_STEP, _3A_OD_STEP, 1.0); }`;
    } else if (/void\s+main\s*\(\s*\)/.test(frag)) {
      frag = frag.replace(/#include\s*<tonemapping_fragment>/g, "").replace(/#include\s*<colorspace_fragment>/g, "").replace(/void\s+main\s*\(\s*\)/, `${stepConst}
void _3aOrigMain()`);
      frag += `
void main() {
        _3aOrigMain();
        if (gl_FragColor.a <= 0.002 && max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b)) <= 0.002) discard;
        gl_FragColor = vec4(_3A_OD_STEP, _3A_OD_STEP, _3A_OD_STEP, 1.0);
      }`;
    } else {
      frag = `${stepConst}
void main() { gl_FragColor = vec4(_3A_OD_STEP, _3A_OD_STEP, _3A_OD_STEP, 1.0); }`;
    }
    const cloned = mat.clone();
    cloned.uniforms = mat.uniforms;
    cloned.defines = { ...mat.defines || {} };
    cloned.fragmentShader = frag;
    return applyAdditive(cloned);
  }
  if (mat.isPointsMaterial) {
    const pm = new THREE.PointsMaterial({
      size: mat.size,
      sizeAttenuation: mat.sizeAttenuation,
      color: new THREE.Color(1 / 255, 1 / 255, 1 / 255),
      map: keepDiscard ? mat.map : null,
      alphaTest: keepDiscard ? Math.max(0.01, mat.alphaTest || 0.02) : 0
    });
    return applyAdditive(pm);
  }
  if (mat.isSpriteMaterial) {
    const sm = new THREE.SpriteMaterial({
      color: new THREE.Color(1 / 255, 1 / 255, 1 / 255),
      rotation: mat.rotation,
      map: keepDiscard ? mat.map : null,
      alphaTest: keepDiscard ? 0.02 : 0
    });
    return applyAdditive(sm);
  }
  const bm = new THREE.MeshBasicMaterial({
    color: new THREE.Color(1 / 255, 1 / 255, 1 / 255),
    map: keepDiscard ? mat.map || null : null,
    alphaMap: keepDiscard ? mat.alphaMap || null : null,
    alphaTest: keepDiscard && (mat.map || mat.alphaMap) ? Math.max(0.01, mat.alphaTest || 0.02) : 0
  });
  return applyAdditive(bm);
}
function isTransparentVfxMaterial(m) {
  if (!m)
    return false;
  return !!(m.transparent || m.blending != null && m.blending !== 1 || m.alphaTest > 0);
}
function estimateProjectedOverdraw(scene, camera, width, height, { vfxSystem = null, flipbookPools = [] } = {}) {
  const counts = new Uint16Array(width * height);
  camera.updateMatrixWorld?.(true);
  camera.projectionMatrixInverse?.copy?.(camera.projectionMatrix)?.invert?.();
  const vp = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse);
  const e = vp.elements;
  const fScaleY = camera.projectionMatrix.elements[5] || 1.732;
  const fScaleX = camera.projectionMatrix.elements[0] || fScaleY / (width / height);
  const splatScreenRect = (ndcX, ndcY, halfW, halfH) => {
    const x0 = clamp(Math.floor(((ndcX - halfW) * 0.5 + 0.5) * width), 0, width - 1);
    const x1 = clamp(Math.ceil(((ndcX + halfW) * 0.5 + 0.5) * width), 0, width);
    const y0 = clamp(Math.floor(((-ndcY - halfH) * 0.5 + 0.5) * height), 0, height - 1);
    const y1 = clamp(Math.ceil(((-ndcY + halfH) * 0.5 + 0.5) * height), 0, height);
    for (let y = y0;y < y1; y++) {
      const row = y * width;
      for (let x = x0;x < x1; x++) {
        if (counts[row + x] < 255)
          counts[row + x]++;
      }
    }
  };
  const projectSphereBillboard = (wx, wy, wz, worldSize, stretch = 1) => {
    const w = e[3] * wx + e[7] * wy + e[11] * wz + e[15];
    if (w <= 0.05)
      return;
    const ndcX = (e[0] * wx + e[4] * wy + e[8] * wz + e[12]) / w;
    const ndcY = (e[1] * wx + e[5] * wy + e[9] * wz + e[13]) / w;
    const ndcZ = (e[2] * wx + e[6] * wy + e[10] * wz + e[14]) / w;
    if (ndcZ < -1 || ndcZ > 1)
      return;
    const hw = worldSize * 0.5 * Math.abs(fScaleX) / w;
    const hh = worldSize * 0.5 * Math.max(1, stretch * 0.5) * Math.abs(fScaleY) / w;
    if (ndcX + hw < -1 || ndcX - hw > 1 || ndcY + hh < -1 || ndcY - hh > 1)
      return;
    splatScreenRect(ndcX, ndcY, hw, hh);
  };
  const handledMeshes = new Set;
  for (const pool of flipbookPools) {
    if (!pool?.particles)
      continue;
    if (pool.mesh)
      handledMeshes.add(pool.mesh);
    for (let i = 0;i < pool.particles.length; i++) {
      const p = pool.particles[i];
      if (!p.alive)
        continue;
      const u = clamp(p.age / Math.max(0.0001, p.life), 0, 1);
      const sz = p.size0 + (p.size1 - p.size0) * (1 - (1 - u) * (1 - u));
      projectSphereBillboard(p.px, p.py, p.pz, sz, p.mode === 1 ? p.stretch : 1);
    }
  }
  if (vfxSystem?.layerList) {
    for (const layer of vfxSystem.layerList) {
      if (layer.mesh)
        handledMeshes.add(layer.mesh);
      for (let i = 0;i < layer.n; i++) {
        const i3 = i * 3, i4 = i * 4;
        projectSphereBillboard(layer.pos[i3], layer.pos[i3 + 1], layer.pos[i3 + 2], layer.par[i4], 1 + Math.max(0, layer.par[i4 + 3]));
      }
    }
  }
  scene?.traverse?.((obj) => {
    if (!obj.visible || handledMeshes.has(obj))
      return;
    if (!obj.isMesh && !obj.isPoints && !obj.isSprite)
      return;
    if (obj.isInstancedMesh && (obj.count ?? 0) <= 0)
      return;
    if (obj.geometry?.isInstancedBufferGeometry && (obj.geometry.instanceCount ?? 0) <= 0)
      return;
    if (obj.geometry?.drawRange && obj.geometry.drawRange.count <= 0)
      return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    if (!mats.some(isTransparentVfxMaterial))
      return;
    if (obj.renderOrder >= 999 && mats.every((m2) => m2?.depthTest === false))
      return;
    obj.updateWorldMatrix?.(true, false);
    if (!obj.geometry?.boundingSphere)
      obj.geometry?.computeBoundingSphere?.();
    const bs = obj.geometry?.boundingSphere;
    if (!bs)
      return;
    const m = obj.matrixWorld.elements;
    const sx = Math.hypot(m[0], m[1], m[2]);
    const sy = Math.hypot(m[4], m[5], m[6]);
    const sz = Math.hypot(m[8], m[9], m[10]);
    const wx = m[0] * bs.center.x + m[4] * bs.center.y + m[8] * bs.center.z + m[12];
    const wy = m[1] * bs.center.x + m[5] * bs.center.y + m[9] * bs.center.z + m[13];
    const wz = m[2] * bs.center.x + m[6] * bs.center.y + m[10] * bs.center.z + m[14];
    projectSphereBillboard(wx, wy, wz, bs.radius * 2 * Math.max(sx, sy, sz), 1);
  });
  return counts;
}
async function auditOverdraw({
  THREE: threeIn = null,
  renderer = null,
  scene,
  camera,
  vfxSystem = null,
  flipbookPools = [],
  maxWidth = 480,
  mode = "pixel",
  measureQuadWaste = true,
  includeScreenPasses = false,
  includeHeatmap = false,
  redLayerThreshold = 8,
  whiteLayerThreshold = 15,
  maxMeanOverdraw = 3.5,
  maxRedZoneRatio = 0.08,
  maxWhiteZoneRatio = 0.015
} = {}) {
  const THREE = threeIn || globalThis.THREE || await import("three").catch(() => null);
  const gl = renderer?.getContext?.();
  const hasRealWebgl = !!(THREE && renderer && typeof renderer.readRenderTargetPixels === "function" && gl && typeof gl.readPixels === "function");
  if (!hasRealWebgl) {
    const w2 = maxWidth;
    const h2 = Math.max(1, Math.round(maxWidth / (camera?.aspect || 1.7777777777777777)));
    const counts = estimateProjectedOverdraw(scene, camera, w2, h2, { vfxSystem, flipbookPools });
    const summary2 = summarizeOverdrawCounts(counts, w2, h2, {
      maxMeanOverdraw,
      maxRedZoneRatio,
      maxWhiteZoneRatio,
      redLayerThreshold,
      whiteLayerThreshold,
      includeHeatmap
    });
    return {
      name: "vfx-overdraw",
      ok: summary2.issues.length === 0,
      backend: "projected-cpu",
      mode: "quad",
      ...summary2
    };
  }
  const sizeVec = new THREE.Vector2;
  renderer.getDrawingBufferSize(sizeVec);
  const scale = sizeVec.x > maxWidth ? maxWidth / Math.max(1, sizeVec.x) : 1;
  const w = Math.max(16, Math.round(sizeVec.x * scale));
  const h = Math.max(16, Math.round(sizeVec.y * scale));
  const rt = new THREE.WebGLRenderTarget(w, h, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: true,
    stencilBuffer: false
  });
  const savedRenderTarget = renderer.getRenderTarget();
  const savedAutoClear = renderer.autoClear;
  const savedBackground = scene.background;
  const savedFog = scene.fog;
  const savedToneMapping = renderer.toneMapping;
  const savedClearColor = new THREE.Color;
  renderer.getClearColor(savedClearColor);
  const savedClearAlpha = renderer.getClearAlpha();
  const opaqueObjs = [];
  const transObjs = [];
  const savedStates = [];
  const disposableMats = [];
  const noop = () => {};
  scene.traverse((obj) => {
    if (!obj.isMesh && !obj.isPoints && !obj.isSprite)
      return;
    savedStates.push({
      obj,
      visible: obj.visible,
      material: obj.material,
      onBeforeRender: obj.onBeforeRender
    });
    if (!obj.visible)
      return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const isTrans = mats.some(isTransparentVfxMaterial);
    if (isTrans) {
      if (!includeScreenPasses && obj.renderOrder >= 999 && mats.every((m) => m?.depthTest === false)) {
        obj.visible = false;
        return;
      }
      transObjs.push(obj);
    } else {
      opaqueObjs.push(obj);
    }
  });
  const runPass = (keepDiscard) => {
    scene.background = null;
    scene.fog = null;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0, 0);
    renderer.autoClear = false;
    renderer.clear(true, true, true);
    const depthOnlyMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true, depthTest: true });
    disposableMats.push(depthOnlyMat);
    for (let i = 0;i < transObjs.length; i++)
      transObjs[i].visible = false;
    for (let i = 0;i < opaqueObjs.length; i++) {
      const o = opaqueObjs[i];
      o.visible = true;
      o.onBeforeRender = noop;
      if (!o.isSkinnedMesh && !o.isInstancedMesh)
        o.material = depthOnlyMat;
    }
    renderer.render(scene, camera);
    renderer.clear(true, false, false);
    for (let i = 0;i < opaqueObjs.length; i++)
      opaqueObjs[i].visible = false;
    for (let i = 0;i < transObjs.length; i++) {
      const o = transObjs[i];
      const origMat = savedStates.find((s) => s.obj === o)?.material;
      o.visible = true;
      o.onBeforeRender = noop;
      if (Array.isArray(origMat)) {
        const arr = origMat.map((m) => {
          const cm = createShaderOverdrawClone(THREE, m, keepDiscard);
          disposableMats.push(cm);
          return cm;
        });
        o.material = arr;
      } else if (origMat) {
        const cm = createShaderOverdrawClone(THREE, origMat, keepDiscard);
        disposableMats.push(cm);
        o.material = cm;
      }
    }
    renderer.render(scene, camera);
    const rgba = new Uint8Array(w * h * 4);
    renderer.readRenderTargetPixels(rt, 0, 0, w, h, rgba);
    const counts = new Uint8Array(w * h);
    for (let i = 0;i < w * h; i++)
      counts[i] = rgba[i * 4];
    return counts;
  };
  let primaryCounts;
  let quadCounts = null;
  try {
    const keepDiscard = mode !== "quad";
    primaryCounts = runPass(keepDiscard);
    if (measureQuadWaste && keepDiscard) {
      quadCounts = runPass(false);
    }
  } finally {
    for (let i = 0;i < savedStates.length; i++) {
      const s = savedStates[i];
      s.obj.visible = s.visible;
      s.obj.material = s.material;
      s.obj.onBeforeRender = s.onBeforeRender;
    }
    for (let i = 0;i < disposableMats.length; i++)
      disposableMats[i].dispose?.();
    rt.dispose();
    scene.background = savedBackground;
    scene.fog = savedFog;
    renderer.toneMapping = savedToneMapping;
    renderer.autoClear = savedAutoClear;
    renderer.setClearColor(savedClearColor, savedClearAlpha);
    renderer.setRenderTarget(savedRenderTarget);
  }
  const summary = summarizeOverdrawCounts(primaryCounts, w, h, {
    maxMeanOverdraw,
    maxRedZoneRatio,
    maxWhiteZoneRatio,
    redLayerThreshold,
    whiteLayerThreshold,
    includeHeatmap
  });
  let quadSummary = null;
  if (quadCounts) {
    quadSummary = summarizeOverdrawCounts(quadCounts, w, h, {
      maxMeanOverdraw: Infinity,
      maxRedZoneRatio: Infinity,
      maxWhiteZoneRatio: Infinity,
      redLayerThreshold,
      whiteLayerThreshold,
      includeHeatmap: false
    });
  }
  return {
    name: "vfx-overdraw",
    ok: summary.issues.length === 0,
    backend: "webgl-offscreen-pass",
    mode,
    transparentMeshCount: transObjs.length,
    opaqueOccluderCount: opaqueObjs.length,
    ...summary,
    ...quadSummary ? {
      quadMeanViewportOverdraw: quadSummary.meanViewportOverdraw,
      quadMaxOverdraw: quadSummary.maxOverdraw,
      quadRedZoneRatio: quadSummary.redZoneRatio,
      quadCutoutWasteMultiplier: summary.meanViewportOverdraw > 0.0001 ? r32(quadSummary.meanViewportOverdraw / summary.meanViewportOverdraw) : 1
    } : {}
  };
}
function countActiveVfxPrimitives({
  scene = null,
  vfxSystem = null,
  flipbookPools = [],
  bladeRibbons = [],
  particles2d = null,
  extraCount = null
} = {}) {
  const seenMeshes = new Set;
  let activeParticles = 0;
  let activeTrailSegments = 0;
  let activeEmitters = 0;
  let totalCapacity = 0;
  if (vfxSystem) {
    activeEmitters += vfxSystem.live?.length || 0;
    for (const layer of vfxSystem.layerList || []) {
      activeParticles += layer.n || 0;
      totalCapacity += layer.max || 0;
      if (layer.mesh)
        seenMeshes.add(layer.mesh);
    }
    for (const rb of vfxSystem.ribbons?.values?.() || []) {
      activeTrailSegments += Math.max(0, (rb.count || 0) - 1);
      totalCapacity += rb.max || 0;
      if (rb.mesh)
        seenMeshes.add(rb.mesh);
    }
    if (vfxSystem.arcs?.list)
      activeParticles += vfxSystem.arcs.list.length;
    if (vfxSystem.ghosts?.list)
      activeParticles += vfxSystem.ghosts.list.length;
  }
  for (const pool of flipbookPools) {
    if (!pool)
      continue;
    if (pool.mesh)
      seenMeshes.add(pool.mesh);
    totalCapacity += pool.maxCount || 0;
    for (let i = 0;i < (pool.particles?.length || 0); i++) {
      if (pool.particles[i].alive)
        activeParticles++;
    }
  }
  for (const br of bladeRibbons) {
    if (!br)
      continue;
    if (br.mesh)
      seenMeshes.add(br.mesh);
    const drawIndices = br.mesh?.geometry?.drawRange?.count || 0;
    activeTrailSegments += Math.floor(drawIndices / 6);
    totalCapacity += br.maxSub || 0;
  }
  if (particles2d && typeof particles2d.count === "function") {
    activeParticles += particles2d.count();
  }
  if (scene?.traverse) {
    scene.traverse((obj) => {
      if (!obj.visible || seenMeshes.has(obj))
        return;
      if (obj.isPoints) {
        const dr = obj.geometry?.drawRange?.count;
        const posCnt = obj.geometry?.attributes?.position?.count || 0;
        const cnt = Number.isFinite(dr) && dr < Infinity ? Math.min(dr, posCnt) : posCnt;
        activeParticles += cnt;
        totalCapacity += posCnt;
      } else if (obj.isInstancedMesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        if (mats.some(isTransparentVfxMaterial) || /drop|spark|particle|vfx|stain|debris/i.test(obj.name || "")) {
          activeParticles += obj.count || 0;
          totalCapacity += obj.instanceMatrix ? obj.instanceMatrix.count : obj.count || 0;
        }
      } else if (obj.isMesh && obj.geometry?.isInstancedBufferGeometry) {
        const ic = obj.geometry.instanceCount || 0;
        activeParticles += ic;
      }
    });
  }
  if (typeof extraCount === "function") {
    activeParticles += extraCount() || 0;
  }
  return {
    activeParticles,
    activeTrailSegments,
    activeTotal: activeParticles + activeTrailSegments,
    activeEmitters,
    totalCapacity
  };
}
function auditActiveParticleCount({
  scene = null,
  vfxSystem = null,
  flipbookPools = [],
  bladeRibbons = [],
  particles2d = null,
  extraCount = null,
  triggerBurst = null,
  step = null,
  dt = 0.016666666666666666,
  burstSteps = 60,
  settleSteps = 150,
  maxPeakParticles = 1500,
  checkLifecycleDrain = true,
  maxResidualAboveBaseline = 0
} = {}) {
  const issues = [];
  const sample = () => countActiveVfxPrimitives({ scene, vfxSystem, flipbookPools, bladeRibbons, particles2d, extraCount });
  const baseline = sample();
  if (typeof triggerBurst === "function")
    triggerBurst();
  let peak = sample();
  let peakStep = 0;
  const totalSimSteps = burstSteps + (checkLifecycleDrain ? settleSteps : 0);
  for (let i = 0;i < totalSimSteps; i++) {
    if (typeof step === "function")
      step(dt, i);
    const cur = sample();
    if (cur.activeTotal > peak.activeTotal) {
      peak = cur;
      peakStep = i + 1;
    }
  }
  const final = sample();
  const residualAboveBaseline = Math.max(0, final.activeParticles - baseline.activeParticles);
  const poolUtilization = peak.totalCapacity > 0 ? peak.activeTotal / peak.totalCapacity : 0;
  if (peak.activeTotal > maxPeakParticles) {
    issues.push(`Peak active VFX primitives ${peak.activeTotal} exceeded platform budget ${maxPeakParticles}`);
  }
  if (checkLifecycleDrain && typeof step === "function" && residualAboveBaseline > maxResidualAboveBaseline) {
    issues.push(`Particle lifecycle leak: ${final.activeParticles} active particles remained after ${totalSimSteps} steps (baseline=${baseline.activeParticles}, excess=${residualAboveBaseline})`);
  }
  return {
    name: "active-particle-count",
    ok: issues.length === 0,
    baselineActive: baseline.activeTotal,
    peakActive: peak.activeTotal,
    peakParticles: peak.activeParticles,
    peakTrailSegments: peak.activeTrailSegments,
    peakStep,
    finalActive: final.activeTotal,
    totalCapacity: peak.totalCapacity,
    poolUtilizationRatio: r4(poolUtilization),
    residualAboveBaseline,
    issues
  };
}
function stripGlslComments(src) {
  if (!src)
    return "";
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}
function expandShaderChunks(src, shaderChunk) {
  if (!src || !shaderChunk)
    return src || "";
  let out = src;
  for (let pass = 0;pass < 4; pass++) {
    let changed = false;
    out = out.replace(/#include\s*<([a-zA-Z0-9_]+)>/g, (_, key) => {
      if (shaderChunk[key]) {
        changed = true;
        return shaderChunk[key];
      }
      return "";
    });
    if (!changed)
      break;
  }
  return out;
}
function countLoopWeightedGlsl(cleanSrc, regex, uniformValues = null) {
  let total = 0;
  const loopRe = /for\s*\(\s*int\s+(\w+)\s*=\s*(\d+)\s*;\s*\1\s*(<=|<)\s*([A-Za-z0-9_]+)\s*;[^)]*\)\s*(\{[\s\S]*?\}|[^;]+;)/g;
  const defs = {};
  const defRe = /#define\s+([A-Za-z0-9_]+)\s+(\d+)/g;
  let dm;
  while ((dm = defRe.exec(cleanSrc)) !== null)
    defs[dm[1]] = Number(dm[2]);
  let stripped = cleanSrc;
  let lm;
  while ((lm = loopRe.exec(cleanSrc)) !== null) {
    const start = Number(lm[2]);
    const op = lm[3];
    const rawBound = lm[4];
    const end = /^\d+$/.test(rawBound) ? Number(rawBound) : defs[rawBound] ?? 4;
    let trips = Math.max(1, op === "<=" ? end - start + 1 : end - start);
    const body = lm[5];
    const dynBreak = body.match(/if\s*\(\s*\w+\s*>=\s*([A-Za-z0-9_]+)\s*\)\s*break/);
    if (dynBreak) {
      const uName = dynBreak[1];
      const liveVal = uniformValues?.[uName]?.value;
      trips = typeof liveVal === "number" ? Math.max(1, Math.min(trips, liveVal)) : Math.min(trips, 4);
    }
    const matches = body.match(regex);
    if (matches)
      total += matches.length * trips;
    stripped = stripped.replace(lm[0], "");
  }
  const topMatches = stripped.match(regex);
  if (topMatches)
    total += topMatches.length;
  return total;
}
function resolveGlslConditionals(cleanSrc) {
  const defined = new Set;
  const lines = cleanSrc.split(`
`);
  const out = [];
  const stack = [];
  for (let i = 0;i < lines.length; i++) {
    const line = lines[i];
    const trim = line.trim();
    const isCurrentlyActive = stack.every((s) => s.active);
    const defMatch = trim.match(/^#define\s+([A-Za-z0-9_]+)/);
    if (defMatch && isCurrentlyActive) {
      defined.add(defMatch[1]);
      out.push(line);
      continue;
    }
    const ifdefMatch = trim.match(/^#ifdef\s+([A-Za-z0-9_]+)/);
    if (ifdefMatch) {
      const cond = isCurrentlyActive && defined.has(ifdefMatch[1]);
      stack.push({ active: cond, branchTaken: cond });
      continue;
    }
    const ifndefMatch = trim.match(/^#ifndef\s+([A-Za-z0-9_]+)/);
    if (ifndefMatch) {
      const cond = isCurrentlyActive && !defined.has(ifndefMatch[1]);
      stack.push({ active: cond, branchTaken: cond });
      continue;
    }
    if (/^#else\b/.test(trim) && stack.length > 0) {
      const parentActive = stack.slice(0, -1).every((s) => s.active);
      const top = stack[stack.length - 1];
      top.active = parentActive && !top.branchTaken;
      top.branchTaken = true;
      continue;
    }
    if (/^#endif\b/.test(trim) && stack.length > 0) {
      stack.pop();
      continue;
    }
    if (isCurrentlyActive)
      out.push(line);
  }
  return out.join(`
`);
}
function analyzeSingleGlslStage(rawSrc, shaderChunk, uniformValues = null) {
  const src = resolveGlslConditionals(stripGlslComments(expandShaderChunks(rawSrc, shaderChunk)));
  const callSrc = src.replace(/\b(?:float|vec[234]|void)\s+[A-Za-z0-9_]+\s*\(/g, "fn_decl(");
  const texSamples = countLoopWeightedGlsl(callSrc, /\b(texture2D|texture|textureCube|textureCubeUV|texture3D|texelFetch|textureLod|texture2DProj)\s*\(/g, uniformValues);
  const noiseOps = countLoopWeightedGlsl(callSrc, /\b(fbm|vnoise|snoise|cnoise|fxNoise|tbNoise|noise)\s*\(/g, uniformValues);
  const transcendentalOps = countLoopWeightedGlsl(src, /\b(sin|cos|tan|asin|acos|atan|pow|exp|exp2|log|log2|sqrt|inversesqrt)\s*\(/g, uniformValues);
  const mathOps = countLoopWeightedGlsl(src, /\b(dot|cross|normalize|reflect|refract|smoothstep|mix|clamp|step|length|distance|fract)\s*\(/g, uniformValues);
  const branches = (src.match(/\bif\s*\(/g) || []).length;
  const discards = (src.match(/\bdiscard\b/g) || []).length;
  const usesScreenGrab = /\b(uScreen|poolSceneColor|poolSceneDepth|DISTORT|DISTORT_TRAIL)\b/.test(src);
  const estimatedAlu = Math.round(texSamples * 4 + noiseOps * 14 + transcendentalOps * 3 + mathOps * 1.5 + branches * 2 + discards * 2);
  return {
    texSamples,
    noiseOps,
    transcendentalOps,
    branches,
    discards,
    usesScreenGrab,
    estimatedAlu
  };
}
function extractMaterialShaders(mat, THREE) {
  if (mat.isShaderMaterial || mat.isRawShaderMaterial) {
    let vs = mat.vertexShader || "";
    let fs = mat.fragmentShader || "";
    if (mat.defines) {
      const defHeader = Object.entries(mat.defines).map(([k, v]) => `#define ${k} ${v}`).join(`
`);
      vs = defHeader + `
` + vs;
      fs = defHeader + `
` + fs;
    }
    return { vertexShader: vs, fragmentShader: fs, isCustom: true };
  }
  const lib = THREE?.ShaderLib;
  if (lib) {
    const key = mat.isMeshPhysicalMaterial ? "physical" : mat.isMeshStandardMaterial ? "standard" : mat.isPointsMaterial ? "points" : mat.isSpriteMaterial ? "sprite" : "basic";
    const base = lib[key] || lib.basic;
    if (base) {
      const sh = {
        uniforms: {},
        vertexShader: base.vertexShader,
        fragmentShader: base.fragmentShader
      };
      if (typeof mat.onBeforeCompile === "function" && mat.onBeforeCompile.length >= 1) {
        try {
          mat.onBeforeCompile(sh, null);
          return { vertexShader: sh.vertexShader, fragmentShader: sh.fragmentShader, uniforms: sh.uniforms, isCustom: true, patchedPbr: true };
        } catch {}
      }
    }
  }
  const mapKeys = ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap", "bumpMap", "alphaMap", "lightMap"];
  let boundMaps = 0;
  for (const k of mapKeys)
    if (mat[k])
      boundMaps++;
  const baseAlu = mat.isMeshStandardMaterial || mat.isMeshPhysicalMaterial ? 38 : 8;
  return {
    vertexShader: mat.displacementMap ? "texture2D(displacementMap, uv);" : "",
    fragmentShader: "",
    boundMaps,
    baseAlu,
    isCustom: false
  };
}
async function auditShaderComplexity({
  THREE: threeIn = null,
  scene = null,
  materials = [],
  vfxSystem = null,
  postProcess = null,
  onlyVfxMaterials = false,
  maxFragmentTexSamples = 14,
  maxEstimatedAlu = 260,
  maxScreenGrabMaterials = 4,
  maxProceduralNoiseOps = 24
} = {}) {
  const THREE = threeIn || globalThis.THREE || await import("three").catch(() => null);
  const shaderChunk = THREE?.ShaderChunk || null;
  const matSet = new Set(materials.filter(Boolean));
  const ownerNames = new Map;
  scene?.traverse?.((obj) => {
    if (!obj.material)
      return;
    for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (m) {
        matSet.add(m);
        if (obj.name && !ownerNames.has(m))
          ownerNames.set(m, obj.name);
      }
    }
  });
  if (vfxSystem) {
    for (const l of vfxSystem.layerList || [])
      if (l.mesh?.material)
        matSet.add(l.mesh.material);
    for (const rb of vfxSystem.ribbons?.values?.() || [])
      if (rb.mesh?.material)
        matSet.add(rb.mesh.material);
    if (vfxSystem.arcs?.mat)
      matSet.add(vfxSystem.arcs.mat);
    if (vfxSystem.ghosts?.mat)
      matSet.add(vfxSystem.ghosts.mat);
    if (vfxSystem.post?.mesh?.material)
      matSet.add(vfxSystem.post.mesh.material);
  }
  if (postProcess?.composer?.passes) {
    for (const pass of postProcess.composer.passes) {
      if (pass?.material)
        matSet.add(pass.material);
    }
  }
  const reports = [];
  const issues = [];
  let screenGrabMaterialCount = 0;
  let peakFragTexSamples = 0;
  let peakAlu = 0;
  let peakNoiseOps = 0;
  for (const mat of matSet) {
    const isVfx = isTransparentVfxMaterial(mat) || mat.isShaderMaterial || mat.isRawShaderMaterial || mat.userData?.threeAFx || mat.userData?.skinnedBodyBlood;
    if (onlyVfxMaterials && !isVfx)
      continue;
    const extracted = extractMaterialShaders(mat, THREE);
    const liveUniforms = extracted.uniforms || mat.uniforms || null;
    let fragStats, vertStats;
    if (extracted.isCustom) {
      vertStats = analyzeSingleGlslStage(extracted.vertexShader, shaderChunk, liveUniforms);
      fragStats = analyzeSingleGlslStage(extracted.fragmentShader, shaderChunk, liveUniforms);
      if (extracted.patchedPbr && THREE?.ShaderLib?.standard) {
        const baseVert = analyzeSingleGlslStage(THREE.ShaderLib.standard.vertexShader, shaderChunk);
        const baseStandard = analyzeSingleGlslStage(THREE.ShaderLib.standard.fragmentShader, shaderChunk);
        const mapKeys = ["map", "normalMap", "roughnessMap", "metalnessMap", "aoMap", "emissiveMap", "bumpMap", "alphaMap"];
        let boundMaps = 0;
        for (const k of mapKeys)
          if (mat[k])
            boundMaps++;
        vertStats.texSamples = Math.max(0, vertStats.texSamples - baseVert.texSamples) + (mat.displacementMap ? 1 : 0);
        fragStats.texSamples = Math.max(0, fragStats.texSamples - baseStandard.texSamples) + boundMaps;
        fragStats.transcendentalOps = Math.max(0, fragStats.transcendentalOps - baseStandard.transcendentalOps) + 4;
        fragStats.estimatedAlu = Math.max(38, fragStats.estimatedAlu - baseStandard.estimatedAlu + 38 + boundMaps * 4);
      }
    } else {
      vertStats = analyzeSingleGlslStage(extracted.vertexShader, null);
      fragStats = {
        texSamples: extracted.boundMaps,
        noiseOps: 0,
        transcendentalOps: 0,
        branches: 0,
        discards: mat.alphaTest > 0 ? 1 : 0,
        usesScreenGrab: false,
        estimatedAlu: extracted.baseAlu + extracted.boundMaps * 4
      };
    }
    const rawCacheKey = typeof mat.customProgramCacheKey === "function" ? mat.customProgramCacheKey() : "";
    const shortCacheKey = rawCacheKey && rawCacheKey.length <= 48 && !rawCacheKey.startsWith("onBeforeCompile") ? rawCacheKey : "";
    const label = mat.name || ownerNames.get(mat) || shortCacheKey || mat.type || "Material";
    if (fragStats.usesScreenGrab)
      screenGrabMaterialCount++;
    if (fragStats.texSamples > peakFragTexSamples)
      peakFragTexSamples = fragStats.texSamples;
    if (fragStats.estimatedAlu > peakAlu)
      peakAlu = fragStats.estimatedAlu;
    if (fragStats.noiseOps > peakNoiseOps)
      peakNoiseOps = fragStats.noiseOps;
    if (fragStats.texSamples > maxFragmentTexSamples) {
      issues.push(`Material '${label}' uses ${fragStats.texSamples} fragment texture samples (budget <= ${maxFragmentTexSamples})`);
    }
    if (fragStats.estimatedAlu > maxEstimatedAlu) {
      issues.push(`Material '${label}' estimated ALU score ${fragStats.estimatedAlu} exceeds budget ${maxEstimatedAlu}`);
    }
    if (fragStats.noiseOps > maxProceduralNoiseOps) {
      issues.push(`Material '${label}' invokes ${fragStats.noiseOps} real-time procedural noise ops (budget <= ${maxProceduralNoiseOps})`);
    }
    reports.push({
      name: label,
      type: mat.type,
      transparent: !!mat.transparent,
      vertexTexSamples: vertStats.texSamples,
      fragmentTexSamples: fragStats.texSamples,
      noiseOps: fragStats.noiseOps,
      transcendentalOps: fragStats.transcendentalOps,
      discards: fragStats.discards,
      usesScreenGrab: fragStats.usesScreenGrab,
      estimatedAlu: fragStats.estimatedAlu
    });
  }
  if (screenGrabMaterialCount > maxScreenGrabMaterials) {
    issues.push(`Scene uses ${screenGrabMaterialCount} GrabPass/refraction materials (budget <= ${maxScreenGrabMaterials})`);
  }
  reports.sort((a, b) => b.estimatedAlu - a.estimatedAlu);
  return {
    name: "shader-complexity",
    ok: issues.length === 0,
    materialCount: reports.length,
    peakFragmentTexSamples: peakFragTexSamples,
    peakEstimatedAlu: peakAlu,
    peakProceduralNoiseOps: peakNoiseOps,
    screenGrabMaterialCount,
    materials: reports,
    issues
  };
}
function bytesPerTexel(tex, THREE) {
  const fmt = tex.format;
  const type = tex.type;
  if (fmt === (THREE?.DepthFormat ?? 1026) || tex.isDepthTexture)
    return 4;
  let channels = 4;
  if (fmt === (THREE?.RedFormat ?? 1028) || fmt === (THREE?.AlphaFormat ?? 1021))
    channels = 1;
  else if (fmt === (THREE?.RGFormat ?? 1030))
    channels = 2;
  else if (fmt === (THREE?.RGBFormat ?? 1022))
    channels = 3;
  let bpc = 1;
  if (type === (THREE?.HalfFloatType ?? 1016))
    bpc = 2;
  else if (type === (THREE?.FloatType ?? 1015) || type === (THREE?.UnsignedIntType ?? 1014))
    bpc = 4;
  return channels * bpc;
}
function estimateTextureVramBytes(tex, THREE, samples = 0) {
  if (tex.isCompressedTexture && Array.isArray(tex.mipmaps) && tex.mipmaps.length > 0) {
    return tex.mipmaps.reduce((sum, m) => sum + (m.data?.byteLength || 0), 0);
  }
  const img = tex.image || tex.source?.data;
  const w = img?.width || tex.width || 0;
  const h = img?.height || tex.height || 0;
  const d = img?.depth || (tex.isData3DTexture ? img?.depth || 1 : 1);
  if (!(w > 0 && h > 0))
    return 0;
  const base = w * h * d * bytesPerTexel(tex, THREE);
  const mipFactor = tex.generateMipmaps ? 1.3333333333333333 : 1;
  const msaaFactor = samples > 1 ? samples : 1;
  return Math.round(base * mipFactor * msaaFactor);
}
function readTexturePixelsRgba8(tex) {
  const img = tex.image || tex.source?.data;
  if (!img)
    return null;
  const w = img.width | 0;
  const h = img.height | 0;
  if (!(w > 0 && h > 0) || tex.isData3DTexture || tex.isDepthTexture)
    return null;
  if (img.data && ArrayBuffer.isView(img.data)) {
    const src = img.data;
    const pixels = w * h;
    const stride = Math.round(src.length / pixels);
    if (stride !== 1 && stride !== 4)
      return null;
    if (src instanceof Uint16Array)
      return null;
    const out = new Uint8Array(pixels * 4);
    if (stride === 4) {
      for (let i = 0;i < pixels * 4; i++)
        out[i] = src[i];
    } else {
      for (let i = 0;i < pixels; i++) {
        const v = src[i];
        out[i * 4] = v;
        out[i * 4 + 1] = v;
        out[i * 4 + 2] = v;
        out[i * 4 + 3] = 255;
      }
    }
    return { width: w, height: h, data: out };
  }
  if (typeof img.getContext === "function") {
    try {
      const ctx = img.getContext("2d", { willReadFrequently: true });
      if (ctx) {
        const id = ctx.getImageData(0, 0, w, h);
        return { width: w, height: h, data: id.data };
      }
    } catch {}
  }
  if (typeof document !== "undefined" && (img instanceof HTMLImageElement || typeof ImageBitmap !== "undefined" && img instanceof ImageBitmap)) {
    try {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0, w, h);
      return { width: w, height: h, data: ctx.getImageData(0, 0, w, h).data };
    } catch {}
  }
  return null;
}
function computeUvWasteStats(rgba, width, height, grid = [1, 1], alphaThresh = 5, lumaThresh = 6) {
  const total = width * height;
  let minAlpha = 255;
  for (let i = 3;i < rgba.length; i += 4) {
    if (rgba[i] < minAlpha)
      minAlpha = rgba[i];
  }
  const useAlpha = minAlpha < 250;
  let emptyPixels = 0;
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0;y < height; y++) {
    const row = y * width;
    for (let x = 0;x < width; x++) {
      const o = (row + x) * 4;
      const dead = useAlpha ? rgba[o + 3] <= alphaThresh : Math.max(rgba[o], rgba[o + 1], rgba[o + 2]) <= lumaThresh;
      if (dead) {
        emptyPixels++;
      } else {
        if (x < minX)
          minX = x;
        if (x > maxX)
          maxX = x;
        if (y < minY)
          minY = y;
        if (y > maxY)
          maxY = y;
      }
    }
  }
  const cols = Math.max(1, grid[0] | 0);
  const rows = Math.max(1, grid[1] | 0);
  const cellW = Math.max(1, Math.floor(width / cols));
  const cellH = Math.max(1, Math.floor(height / rows));
  let cellBboxAreaSum = 0;
  let nonEmptyCells = 0;
  for (let cy = 0;cy < rows; cy++) {
    for (let cx = 0;cx < cols; cx++) {
      const x0 = cx * cellW, y0 = cy * cellH;
      const x1 = cx === cols - 1 ? width : x0 + cellW;
      const y1 = cy === rows - 1 ? height : y0 + cellH;
      let cMinX = x1, cMinY = y1, cMaxX = -1, cMaxY = -1;
      for (let y = y0;y < y1; y++) {
        for (let x = x0;x < x1; x++) {
          const o = (y * width + x) * 4;
          const dead = useAlpha ? rgba[o + 3] <= alphaThresh : Math.max(rgba[o], rgba[o + 1], rgba[o + 2]) <= lumaThresh;
          if (!dead) {
            if (x < cMinX)
              cMinX = x;
            if (x > cMaxX)
              cMaxX = x;
            if (y < cMinY)
              cMinY = y;
            if (y > cMaxY)
              cMaxY = y;
          }
        }
      }
      if (cMaxX >= cMinX && cMaxY >= cMinY) {
        nonEmptyCells++;
        cellBboxAreaSum += (cMaxX - cMinX + 1) * (cMaxY - cMinY + 1);
      }
    }
  }
  const uvWasteRatio = total > 0 ? emptyPixels / total : 0;
  const tightBboxCoverage = maxX >= minX ? (maxX - minX + 1) * (maxY - minY + 1) / total : 0;
  const quadTrimSavingsRatio = total > 0 ? 1 - cellBboxAreaSum / total : 0;
  return {
    mode: useAlpha ? "alpha" : "luma-additive",
    uvWasteRatio: r4(uvWasteRatio),
    utilizationRatio: r4(1 - uvWasteRatio),
    tightBboxCoverage: r4(tightBboxCoverage),
    quadTrimSavingsRatio: r4(quadTrimSavingsRatio),
    grid: [cols, rows],
    nonEmptyCells,
    totalCells: cols * rows
  };
}
async function auditTextureMemoryAndUvWaste({
  THREE: threeIn = null,
  scene = null,
  textures = [],
  renderTargets = [],
  vfxSystem = null,
  flipbookPools = [],
  postProcess = null,
  maxTotalVramMB = 64,
  maxUvWasteRatio = 0.78,
  minWasteCheckTexels = 4096
} = {}) {
  const THREE = threeIn || globalThis.THREE || await import("three").catch(() => null);
  const texMeta = new Map;
  const rtSet = new Set(renderTargets.filter(Boolean));
  const registerTex = (tex, label, isVfxSprite = false, grid = [1, 1]) => {
    if (!tex || !tex.isTexture && !tex.image && !tex.source)
      return;
    const prev = texMeta.get(tex);
    if (!prev) {
      texMeta.set(tex, { label: tex.name || label || "Texture", isVfxSprite, grid });
    } else {
      if (isVfxSprite)
        prev.isVfxSprite = true;
      if (grid[0] > 1 || grid[1] > 1)
        prev.grid = grid;
    }
  };
  for (const item of textures) {
    if (item?.texture)
      registerTex(item.texture, item.name, item.isVfxSprite !== false, item.grid || [1, 1]);
    else
      registerTex(item, item?.name, true, [1, 1]);
  }
  for (const pool of flipbookPools) {
    const u = pool?.mesh?.material?.uniforms;
    if (u?.uMap?.value)
      registerTex(u.uMap.value, "FlipbookPool.uMap", true, [pool.cols || 1, pool.rows || 1]);
  }
  if (vfxSystem) {
    for (const [k, tx] of Object.entries(vfxSystem.tex || {})) {
      const fb = vfxSystem.d?.textures?.[k]?.flipbook || [1, 1];
      registerTex(tx, `vfx.${k}`, true, fb);
    }
    if (vfxSystem.screen?.rt)
      rtSet.add(vfxSystem.screen.rt);
    else if (vfxSystem.screen?.texture)
      registerTex(vfxSystem.screen.texture, "ScreenGrab.texture", false);
  }
  if (postProcess?.composer) {
    if (postProcess.composer.writeBuffer)
      rtSet.add(postProcess.composer.writeBuffer);
    if (postProcess.composer.readBuffer)
      rtSet.add(postProcess.composer.readBuffer);
  }
  if (scene) {
    if (scene.background?.isTexture)
      registerTex(scene.background, "scene.background", false);
    if (scene.environment?.isTexture)
      registerTex(scene.environment, "scene.environment", false);
    scene.traverse?.((obj) => {
      if (!obj.material)
        return;
      for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        if (!m)
          continue;
        const isVfx = isTransparentVfxMaterial(m) && !/3a-blood-basin|3a-blood-stains/.test(obj.name || "");
        const uGrid = m.uniforms?.uGrid?.value;
        const grid = uGrid ? [uGrid.x || 1, uGrid.y || 1] : [1, 1];
        for (const k of ["map", "alphaMap", "emissiveMap", "normalMap", "roughnessMap", "metalnessMap", "bumpMap"]) {
          if (m[k]?.isTexture)
            registerTex(m[k], `${m.name || obj.name || m.type}.${k}`, isVfx && (k === "map" || k === "alphaMap"), grid);
        }
        if (m.uniforms) {
          for (const [uk, uv] of Object.entries(m.uniforms)) {
            const val = uv?.value;
            if (val?.isTexture) {
              const spriteLike = isVfx && !/Scene|Depth|Mirror|State|Mask|Fresh|Ripple|Wave/i.test(uk);
              registerTex(val, `${m.name || obj.name || "Shader"}.${uk}`, spriteLike, grid);
            }
          }
        }
      }
    });
  }
  const issues = [];
  const items = [];
  let textureVramBytes = 0;
  let renderTargetVramBytes = 0;
  let worstUvWasteRatio = 0;
  for (const [tex, info] of texMeta.entries()) {
    const vramBytes = estimateTextureVramBytes(tex, THREE, 0);
    textureVramBytes += vramBytes;
    const img = tex.image || tex.source?.data;
    const w = img?.width || tex.width || 0;
    const h = img?.height || tex.height || 0;
    let waste = null;
    if (info.isVfxSprite && w * h >= minWasteCheckTexels) {
      const px = readTexturePixelsRgba8(tex);
      if (px) {
        waste = computeUvWasteStats(px.data, px.width, px.height, info.grid);
        if (waste.uvWasteRatio > worstUvWasteRatio)
          worstUvWasteRatio = waste.uvWasteRatio;
        if (waste.uvWasteRatio > maxUvWasteRatio) {
          issues.push(`VFX texture '${info.label}' (${w}x${h}) has ${(waste.uvWasteRatio * 100).toFixed(1)}% dead UV pixels (budget <= ${(maxUvWasteRatio * 100).toFixed(0)}%, trimSavings=${(waste.quadTrimSavingsRatio * 100).toFixed(1)}%)`);
        }
      }
    }
    items.push({
      name: info.label,
      size: [w, h],
      mipmaps: !!tex.generateMipmaps,
      vramKB: Math.round(vramBytes / 1024 * 10) / 10,
      isVfxSprite: info.isVfxSprite,
      ...waste || {}
    });
  }
  for (const rt of rtSet) {
    const samples = rt.samples || 0;
    let bytes = 0;
    if (rt.texture)
      bytes += estimateTextureVramBytes(rt.texture, THREE, samples);
    if (rt.depthTexture)
      bytes += estimateTextureVramBytes(rt.depthTexture, THREE, samples);
    else if (rt.depthBuffer)
      bytes += (rt.width || 0) * (rt.height || 0) * 4 * Math.max(1, samples);
    renderTargetVramBytes += bytes;
  }
  const totalVramMB = (textureVramBytes + renderTargetVramBytes) / 1048576;
  if (totalVramMB > maxTotalVramMB) {
    issues.push(`Total GPU texture + RenderTarget memory ${r32(totalVramMB)} MB exceeds budget ${maxTotalVramMB} MB`);
  }
  items.sort((a, b) => b.vramKB - a.vramKB);
  return {
    name: "texture-memory-and-uv-waste",
    ok: issues.length === 0,
    textureCount: texMeta.size,
    renderTargetCount: rtSet.size,
    textureVramMB: r32(textureVramBytes / 1048576),
    renderTargetVramMB: r32(renderTargetVramBytes / 1048576),
    totalVramMB: r32(totalVramMB),
    worstUvWasteRatio: r4(worstUvWasteRatio),
    textures: items,
    issues
  };
}
async function auditGpuFrameTimeDelta({
  renderer = null,
  renderFrame,
  stepBaseline = null,
  triggerVfx,
  stepActive = null,
  resetToBaseline = null,
  dt = 0.016666666666666666,
  warmupFrames = 6,
  baselineFrames = 16,
  activeFrames = 24,
  syncGlFinish = true,
  maxDeltaMeanMs = 2.5,
  maxDeltaPeakMs = 6,
  maxDrawCallsDelta = 40
} = {}) {
  const issues = [];
  if (typeof renderFrame !== "function") {
    return {
      name: "gpu-frame-time-delta",
      ok: false,
      issues: ["auditGpuFrameTimeDelta requires a renderFrame() callback"]
    };
  }
  const gl = renderer?.getContext?.() || null;
  const timerExt = gl && typeof gl.createQuery === "function" ? gl.getExtension?.("EXT_disjoint_timer_query_webgl2") || null : null;
  const savedAutoReset = renderer?.info ? renderer.info.autoReset : true;
  if (renderer?.info)
    renderer.info.autoReset = false;
  const measureSequence = async (count, stepCb) => {
    const cpuSyncMs = [];
    const callsList = [];
    const trisList = [];
    const queries = [];
    let sumCalls = 0;
    let sumTriangles = 0;
    let peakCalls = 0;
    let peakTriangles = 0;
    for (let i = 0;i < count; i++) {
      stepCb?.(dt, i);
      renderer?.info?.reset?.();
      if (syncGlFinish && gl?.finish)
        gl.finish();
      let q = null;
      if (timerExt) {
        try {
          q = gl.createQuery();
          gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
          queries.push(q);
        } catch {
          q = null;
        }
      }
      const t0 = performance.now();
      renderFrame(i);
      if (q) {
        try {
          gl.endQuery(timerExt.TIME_ELAPSED_EXT);
        } catch {}
      }
      if (syncGlFinish && gl?.finish)
        gl.finish();
      const elapsed = performance.now() - t0;
      cpuSyncMs.push(elapsed);
      const calls = renderer?.info?.render?.calls ?? 0;
      const tris = renderer?.info?.render?.triangles ?? 0;
      callsList.push(calls);
      trisList.push(tris);
      sumCalls += calls;
      sumTriangles += tris;
      if (calls > peakCalls)
        peakCalls = calls;
      if (tris > peakTriangles)
        peakTriangles = tris;
    }
    let gpuMeanMs = null;
    if (timerExt && queries.length > 0) {
      if (gl?.flush)
        gl.flush();
      if (gl?.finish)
        gl.finish();
      const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT);
      if (!disjoint) {
        const nsSamples = [];
        for (const q of queries) {
          const avail = gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE);
          if (avail) {
            const ns = gl.getQueryParameter(q, gl.QUERY_RESULT);
            if (Number.isFinite(ns) && ns >= 0)
              nsSamples.push(ns / 1e6);
          }
          gl.deleteQuery(q);
        }
        if (nsSamples.length > 0) {
          gpuMeanMs = nsSamples.reduce((a, b) => a + b, 0) / nsSamples.length;
        }
      } else {
        for (const q of queries)
          gl.deleteQuery(q);
      }
    }
    const sorted = [...cpuSyncMs].sort((a, b) => a - b);
    const trimmed = sorted.length >= 8 ? sorted.slice(0, -1) : sorted;
    const meanMs = trimmed.reduce((a, b) => a + b, 0) / Math.max(1, trimmed.length);
    const sortedCalls = [...callsList].sort((a, b) => a - b);
    const sortedTris = [...trisList].sort((a, b) => a - b);
    return {
      meanMs,
      medianMs: percentile(sorted, 0.5),
      p95Ms: percentile(sorted, 0.95),
      peakMs: sorted[sorted.length - 1] || 0,
      gpuMeanMs,
      meanCalls: sumCalls / Math.max(1, count),
      p75Calls: percentile(sortedCalls, 0.75),
      peakCalls,
      meanTriangles: sumTriangles / Math.max(1, count),
      p75Triangles: percentile(sortedTris, 0.75),
      peakTriangles
    };
  };
  let baseStats, activeStats;
  try {
    resetToBaseline?.();
    for (let i = 0;i < warmupFrames; i++) {
      stepBaseline?.(dt, i);
      renderer?.info?.reset?.();
      renderFrame(i);
    }
    if (timerExt && gl)
      gl.getParameter(timerExt.GPU_DISJOINT_EXT);
    baseStats = await measureSequence(baselineFrames, stepBaseline);
    triggerVfx?.();
    activeStats = await measureSequence(activeFrames, stepActive || stepBaseline);
  } finally {
    if (renderer?.info)
      renderer.info.autoReset = savedAutoReset;
  }
  const deltaMeanMs = activeStats.meanMs - baseStats.meanMs;
  const deltaMedianMs = activeStats.medianMs - baseStats.medianMs;
  const deltaPeakMs = activeStats.p95Ms - baseStats.medianMs;
  const gpuDeltaMeanMs = activeStats.gpuMeanMs != null && baseStats.gpuMeanMs != null ? activeStats.gpuMeanMs - baseStats.gpuMeanMs : null;
  const primaryDeltaMs = gpuDeltaMeanMs != null ? gpuDeltaMeanMs : deltaMeanMs;
  const drawCallsDelta = Math.round(activeStats.p75Calls - baseStats.p75Calls);
  const trianglesDelta = Math.round(activeStats.p75Triangles - baseStats.p75Triangles);
  if (primaryDeltaMs > maxDeltaMeanMs) {
    issues.push(`Single-VFX frame time increment +${r32(primaryDeltaMs)}ms exceeds budget +${maxDeltaMeanMs}ms`);
  }
  if (deltaPeakMs > maxDeltaPeakMs) {
    issues.push(`Single-VFX P95 peak frame time increment +${r32(deltaPeakMs)}ms exceeds budget +${maxDeltaPeakMs}ms`);
  }
  if (drawCallsDelta > maxDrawCallsDelta) {
    issues.push(`Single-VFX Draw Calls increment +${drawCallsDelta} exceeds budget +${maxDrawCallsDelta}`);
  }
  return {
    name: "gpu-frame-time-delta",
    ok: issues.length === 0,
    gpuTimerQuerySupported: !!timerExt,
    baselineMeanMs: r32(baseStats.meanMs),
    activeMeanMs: r32(activeStats.meanMs),
    deltaMeanMs: r32(deltaMeanMs),
    deltaMedianMs: r32(deltaMedianMs),
    deltaP95Ms: r32(deltaPeakMs),
    gpuBaselineMeanMs: baseStats.gpuMeanMs != null ? r32(baseStats.gpuMeanMs) : null,
    gpuActiveMeanMs: activeStats.gpuMeanMs != null ? r32(activeStats.gpuMeanMs) : null,
    gpuDeltaMeanMs: gpuDeltaMeanMs != null ? r32(gpuDeltaMeanMs) : null,
    baselineDrawCalls: Math.round(baseStats.meanCalls),
    activePeakDrawCalls: activeStats.peakCalls,
    drawCallsDelta,
    baselineTriangles: Math.round(baseStats.meanTriangles),
    activePeakTriangles: activeStats.peakTriangles,
    trianglesDelta,
    issues
  };
}
function auditVfxTimingAndSilhouette({
  frames = null,
  captureFrame = null,
  step = null,
  width,
  height,
  dt = 0.03333333333333333,
  numFrames = 16,
  backgroundRgb = null,
  activeDeltaThreshold = 0.04,
  minDecayToAttackRatio = 1.25,
  minPeakToMeanRatio = 1.25,
  maxEdgeClippingRatio = 0.14,
  maxDirtyBlackHaloRatio = 0.12,
  blackHaloDipThreshold = 0.055
} = {}) {
  const issues = [];
  const seq = [];
  if (Array.isArray(frames) && frames.length >= 4) {
    for (const f of frames)
      seq.push(f);
  } else if (typeof captureFrame === "function") {
    for (let i = 0;i < numFrames; i++) {
      if (i > 0)
        step?.(dt, i);
      seq.push(captureFrame(i));
    }
  }
  if (seq.length < 4 || !(width > 0 && height > 0)) {
    return {
      name: "vfx-timing-and-silhouette",
      ok: false,
      issues: ["auditVfxTimingAndSilhouette requires >= 4 RGBA frames and valid width/height"]
    };
  }
  let bgR = 0, bgG = 0, bgB = 0;
  if (Array.isArray(backgroundRgb) && backgroundRgb.length >= 3) {
    bgR = backgroundRgb[0];
    bgG = backgroundRgb[1];
    bgB = backgroundRgb[2];
  } else {
    const f0 = seq[0];
    const scale = f0 instanceof Float32Array ? 1 : 0.00392156862745098;
    const corners = [0, width - 1, (height - 1) * width, (height - 1) * width + (width - 1)];
    for (const ci of corners) {
      bgR += f0[ci * 4] * scale;
      bgG += f0[ci * 4 + 1] * scale;
      bgB += f0[ci * 4 + 2] * scale;
    }
    bgR *= 0.25;
    bgG *= 0.25;
    bgB *= 0.25;
  }
  const bgLuma = 0.2126 * bgR + 0.7152 * bgG + 0.0722 * bgB;
  const energies = new Float64Array(seq.length);
  const areas = new Float64Array(seq.length);
  let maxEdgeClip = 0;
  let maxDirtyHalo = 0;
  let peakEnergy = 0;
  let peakIdx = 0;
  let peakEccentricity = 0;
  const activeMask = new Uint8Array(width * height);
  for (let fi = 0;fi < seq.length; fi++) {
    const f = seq[fi];
    const scale = f instanceof Float32Array ? 1 : 0.00392156862745098;
    activeMask.fill(0);
    let energy = 0;
    let activeCount = 0;
    let borderActive = 0;
    let m10 = 0, m01 = 0;
    for (let y = 0;y < height; y++) {
      const isBorderY = y < 2 || y >= height - 2;
      for (let x = 0;x < width; x++) {
        const idx = y * width + x;
        const o = idx * 4;
        const r = f[o] * scale, g = f[o + 1] * scale, b = f[o + 2] * scale;
        const diff = Math.hypot(r - bgR, g - bgG, b - bgB);
        if (diff > activeDeltaThreshold) {
          activeMask[idx] = 1;
          energy += diff;
          activeCount++;
          m10 += x;
          m01 += y;
          if (isBorderY || x < 2 || x >= width - 2)
            borderActive++;
        }
      }
    }
    energies[fi] = energy;
    areas[fi] = activeCount / (width * height);
    if (energy > peakEnergy) {
      peakEnergy = energy;
      peakIdx = fi;
    }
    if (activeCount >= 16) {
      const edgeRatio = borderActive / activeCount;
      if (edgeRatio > maxEdgeClip)
        maxEdgeClip = edgeRatio;
      const cx = m10 / activeCount, cy = m01 / activeCount;
      let mu20 = 0, mu02 = 0, mu11 = 0;
      for (let y = 0;y < height; y++) {
        for (let x = 0;x < width; x++) {
          if (!activeMask[y * width + x])
            continue;
          const dx = x - cx, dy = y - cy;
          mu20 += dx * dx;
          mu02 += dy * dy;
          mu11 += dx * dy;
        }
      }
      const common = Math.sqrt((mu20 - mu02) * (mu20 - mu02) + 4 * mu11 * mu11);
      const lambda1 = Math.max(0.000001, 0.5 * (mu20 + mu02 + common));
      const lambda2 = Math.max(0, 0.5 * (mu20 + mu02 - common));
      const ecc = Math.sqrt(Math.max(0, 1 - lambda2 / lambda1));
      if (ecc > peakEccentricity)
        peakEccentricity = ecc;
      if (bgLuma > 0.08) {
        let fringeCount = 0;
        let darkDipCount = 0;
        for (let y = 2;y < height - 2; y++) {
          for (let x = 2;x < width - 2; x++) {
            const idx = y * width + x;
            const o = idx * 4;
            const luma = (0.2126 * f[o] + 0.7152 * f[o + 1] + 0.0722 * f[o + 2]) * scale;
            const nearBrightCore = luma <= bgLuma + 0.02 && (activeMask[idx - 1] || activeMask[idx + 1] || activeMask[idx - width] || activeMask[idx + width] || activeMask[idx - 2] || activeMask[idx + 2] || activeMask[idx - 2 * width] || activeMask[idx + 2 * width]);
            if (nearBrightCore) {
              fringeCount++;
              if (luma < bgLuma - blackHaloDipThreshold)
                darkDipCount++;
            }
          }
        }
        if (fringeCount >= 12) {
          const haloRatio = darkDipCount / fringeCount;
          if (haloRatio > maxDirtyHalo)
            maxDirtyHalo = haloRatio;
        }
      }
    }
  }
  const thresh10 = peakEnergy * 0.1;
  let onsetIdx = 0;
  for (let i = 0;i < seq.length; i++) {
    if (energies[i] >= thresh10) {
      onsetIdx = i;
      break;
    }
  }
  let tailIdx = seq.length - 1;
  for (let i = seq.length - 1;i >= 0; i--) {
    if (energies[i] >= thresh10) {
      tailIdx = i;
      break;
    }
  }
  const attackFrames = Math.max(1, peakIdx - onsetIdx);
  const decayFrames = Math.max(0, tailIdx - peakIdx);
  const decayToAttackRatio = decayFrames / attackFrames;
  const meanEnergy = energies.reduce((a, b) => a + b, 0) / seq.length;
  const peakToMeanRatio = peakEnergy / Math.max(0.00000001, meanEnergy);
  if (peakEnergy <= 0.00001) {
    issues.push("VFX sequence has near-zero visual energy above background");
  } else {
    if (peakToMeanRatio < minPeakToMeanRatio) {
      issues.push(`VFX lacks explosive climax (peakToMean=${r32(peakToMeanRatio)} < ${minPeakToMeanRatio}; looks static or boxcar-flat)`);
    }
    if (decayToAttackRatio < minDecayToAttackRatio) {
      issues.push(`VFX timing curve lacks punchy fast-attack / slow-dissipation asymmetry (decay/attack=${r32(decayToAttackRatio)} < ${minDecayToAttackRatio})`);
    }
    if (maxEdgeClip > maxEdgeClippingRatio) {
      issues.push(`VFX hard-clips against viewport borders (${(maxEdgeClip * 100).toFixed(1)}% > ${(maxEdgeClippingRatio * 100).toFixed(1)}%)`);
    }
    if (maxDirtyHalo > maxDirtyBlackHaloRatio) {
      issues.push(`Detected unpremultiplied alpha dirty black fringe around VFX (${(maxDirtyHalo * 100).toFixed(1)}% > ${(maxDirtyBlackHaloRatio * 100).toFixed(1)}%)`);
    }
  }
  return {
    name: "vfx-timing-and-silhouette",
    ok: issues.length === 0,
    frameCount: seq.length,
    onsetFrame: onsetIdx,
    peakFrame: peakIdx,
    tailFrame: tailIdx,
    attackTimeSec: r32(attackFrames * dt),
    decayTimeSec: r32(decayFrames * dt),
    decayToAttackRatio: r32(decayToAttackRatio),
    peakToMeanRatio: r32(peakToMeanRatio),
    peakAreaCoverage: r4(Math.max(...areas)),
    peakSilhouetteEccentricity: r32(peakEccentricity),
    edgeClippingRatio: r4(maxEdgeClip),
    dirtyBlackHaloRatio: r4(maxDirtyHalo),
    issues
  };
}
async function auditVfxSuite(adapter = {}) {
  const results = [];
  if (adapter.conservation) {
    results.push(auditFluidConservationAndDynamics(adapter.conservation));
  }
  if (adapter.temporal) {
    results.push(auditTemporalConsistency(adapter.temporal));
  }
  if (adapter.penetration) {
    results.push(auditCollisionPenetration(adapter.penetration));
  }
  if (adapter.overdraw) {
    results.push(await auditOverdraw(adapter.overdraw));
  }
  if (adapter.particles) {
    results.push(auditActiveParticleCount(adapter.particles));
  }
  if (adapter.shaders) {
    results.push(await auditShaderComplexity(adapter.shaders));
  }
  if (adapter.textures) {
    results.push(await auditTextureMemoryAndUvWaste(adapter.textures));
  }
  if (adapter.frameTime) {
    results.push(await auditGpuFrameTimeDelta(adapter.frameTime));
  }
  if (adapter.timing) {
    results.push(auditVfxTimingAndSilhouette(adapter.timing));
  }
  if (typeof adapter.customChecks === "function") {
    const extra = await adapter.customChecks();
    if (Array.isArray(extra))
      results.push(...extra);
  }
  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  return {
    ok: failed === 0,
    passed,
    failed,
    total: results.length,
    results
  };
}
// packages/qa/FlipMetric.js
function clamp2(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
function r42(n) {
  return Number.isFinite(n) ? Math.round(n * 1e4) / 1e4 : n;
}
function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function acesFilmic(x) {
  const v = Math.max(0, x);
  return clamp2(v * (2.51 * v + 0.03) / (v * (2.43 * v + 0.59) + 0.14), 0, 1);
}
function computeRelMse(testImg, refImg, { channels = 3, stride = 4, isSrgbBytes = false, epsilon = 0.01 } = {}) {
  const pixels = Math.floor(Math.min(testImg.length, refImg.length) / stride);
  if (pixels <= 0)
    return 0;
  let sum = 0;
  for (let i = 0;i < pixels; i++) {
    const o = i * stride;
    let pixErr = 0;
    for (let c = 0;c < channels; c++) {
      const t = isSrgbBytes ? srgbToLinear(testImg[o + c] / 255) : testImg[o + c];
      const r = isSrgbBytes ? srgbToLinear(refImg[o + c] / 255) : refImg[o + c];
      const diff = t - r;
      pixErr += diff * diff / (r * r + epsilon);
    }
    sum += pixErr / channels;
  }
  return sum / pixels;
}
function computePixelsPerDegree({ monitorDistanceM = 0.7, monitorWidthM = 0.6, monitorResolutionX = 3840 } = {}) {
  return monitorDistanceM * (monitorResolutionX / monitorWidthM) * (Math.PI / 180);
}
function separableGaussianBlur(src, width, height, sigmaPx, scratch, dst) {
  if (sigmaPx <= 0.25) {
    dst.set(src);
    return dst;
  }
  const rad = Math.min(24, Math.max(1, Math.ceil(3 * sigmaPx)));
  const kernel = new Float32Array(rad * 2 + 1);
  let kSum = 0;
  const twoS2 = 2 * sigmaPx * sigmaPx;
  for (let k = -rad;k <= rad; k++) {
    const w = Math.exp(-(k * k) / twoS2);
    kernel[k + rad] = w;
    kSum += w;
  }
  for (let i = 0;i < kernel.length; i++)
    kernel[i] /= kSum;
  for (let y = 0;y < height; y++) {
    const row = y * width;
    for (let x = 0;x < width; x++) {
      let acc = 0;
      for (let k = -rad;k <= rad; k++) {
        const sx = clamp2(x + k, 0, width - 1);
        acc += src[row + sx] * kernel[k + rad];
      }
      scratch[row + x] = acc;
    }
  }
  for (let y = 0;y < height; y++) {
    for (let x = 0;x < width; x++) {
      let acc = 0;
      for (let k = -rad;k <= rad; k++) {
        const sy = clamp2(y + k, 0, height - 1);
        acc += scratch[sy * width + x] * kernel[k + rad];
      }
      dst[y * width + x] = acc;
    }
  }
  return dst;
}
var D65_X = 0.95047;
var D65_Y = 1;
var D65_Z = 1.08883;
function linearRgbToYCxCz(r, g, b, out3) {
  const x = 0.4124564 * r + 0.3575761 * g + 0.1804375 * b;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = 0.0193339 * r + 0.119192 * g + 0.9503041 * b;
  out3[0] = 116 * (y / D65_Y) - 16;
  out3[1] = 500 * (x / D65_X - y / D65_Y);
  out3[2] = 200 * (y / D65_Y - z / D65_Z);
}
function labF(t) {
  return t > 0.00885645 ? Math.cbrt(t) : 7.787037 * t + 16 / 116;
}
function yCxCzToHuntLab(yy, cx, cz, out3) {
  const yNorm = Math.max(0, (yy + 16) / 116);
  const xNorm = Math.max(0, yNorm + cx / 500);
  const zNorm = Math.max(0, yNorm - cz / 200);
  const fy = labF(yNorm);
  const L = 116 * fy - 16;
  const huntFactor = 0.01 * L;
  const a = 500 * (labF(xNorm) - fy) * huntFactor;
  const b = 200 * (fy - labF(zNorm)) * huntFactor;
  out3[0] = L;
  out3[1] = a;
  out3[2] = b;
}
function summarizeErrorMap(errorMap) {
  const n = errorMap.length;
  if (n === 0)
    return { mean: 0, median: 0, p95: 0, max: 0 };
  let sum = 0;
  let max = 0;
  for (let i = 0;i < n; i++) {
    const v = errorMap[i];
    sum += v;
    if (v > max)
      max = v;
  }
  const sorted = Float32Array.from(errorMap).sort();
  return {
    mean: r42(sum / n),
    median: r42(sorted[Math.floor((n - 1) * 0.5)]),
    p95: r42(sorted[Math.floor((n - 1) * 0.95)]),
    max: r42(max)
  };
}
function computeLdrFlip(testData, refData, width, height, {
  stride = 4,
  inputIsLinear = false,
  pixelsPerDegree = 67
} = {}) {
  const n = width * height;
  const tY = new Float32Array(n), tCx = new Float32Array(n), tCz = new Float32Array(n);
  const rY = new Float32Array(n), rCx = new Float32Array(n), rCz = new Float32Array(n);
  const tmp3 = new Float64Array(3);
  for (let i = 0;i < n; i++) {
    const o = i * stride;
    const tr = inputIsLinear ? clamp2(testData[o], 0, 1) : srgbToLinear(testData[o] / 255);
    const tg = inputIsLinear ? clamp2(testData[o + 1], 0, 1) : srgbToLinear(testData[o + 1] / 255);
    const tb = inputIsLinear ? clamp2(testData[o + 2], 0, 1) : srgbToLinear(testData[o + 2] / 255);
    linearRgbToYCxCz(tr, tg, tb, tmp3);
    tY[i] = tmp3[0];
    tCx[i] = tmp3[1];
    tCz[i] = tmp3[2];
    const rr = inputIsLinear ? clamp2(refData[o], 0, 1) : srgbToLinear(refData[o] / 255);
    const rg = inputIsLinear ? clamp2(refData[o + 1], 0, 1) : srgbToLinear(refData[o + 1] / 255);
    const rb = inputIsLinear ? clamp2(refData[o + 2], 0, 1) : srgbToLinear(refData[o + 2] / 255);
    linearRgbToYCxCz(rr, rg, rb, tmp3);
    rY[i] = tmp3[0];
    rCx[i] = tmp3[1];
    rCz[i] = tmp3[2];
  }
  const sigmaA = 0.0042 * pixelsPerDegree;
  const sigmaRG = 0.0085 * pixelsPerDegree;
  const sigmaBY = 0.0145 * pixelsPerDegree;
  const sigmaFeat = Math.max(0.65, 0.011 * pixelsPerDegree);
  const scratch = new Float32Array(n);
  const ftY = separableGaussianBlur(tY, width, height, sigmaA, scratch, new Float32Array(n));
  const frY = separableGaussianBlur(rY, width, height, sigmaA, scratch, new Float32Array(n));
  const ftCx = separableGaussianBlur(tCx, width, height, sigmaRG, scratch, new Float32Array(n));
  const frCx = separableGaussianBlur(rCx, width, height, sigmaRG, scratch, new Float32Array(n));
  const ftCz = separableGaussianBlur(tCz, width, height, sigmaBY, scratch, new Float32Array(n));
  const frCz = separableGaussianBlur(rCz, width, height, sigmaBY, scratch, new Float32Array(n));
  const featTest = separableGaussianBlur(tY, width, height, sigmaFeat, scratch, new Float32Array(n));
  const featRef = separableGaussianBlur(rY, width, height, sigmaFeat, scratch, new Float32Array(n));
  const errorMap = new Float32Array(n);
  const labT = new Float64Array(3), labR = new Float64Array(3);
  const cmax = 42;
  const pExp = 0.95;
  const qExp = 0.5;
  for (let y = 0;y < height; y++) {
    const y0 = Math.max(0, y - 1), y1 = Math.min(height - 1, y + 1);
    for (let x = 0;x < width; x++) {
      const i = y * width + x;
      yCxCzToHuntLab(ftY[i], ftCx[i], ftCz[i], labT);
      yCxCzToHuntLab(frY[i], frCx[i], frCz[i], labR);
      const hyab = Math.abs(labT[0] - labR[0]) + Math.hypot(labT[1] - labR[1], labT[2] - labR[2]);
      const dColor = clamp2(Math.pow(hyab / cmax, pExp), 0, 1);
      const x0 = Math.max(0, x - 1), x1 = Math.min(width - 1, x + 1);
      const tGx = 0.5 * (featTest[y * width + x1] - featTest[y * width + x0]) / 100;
      const tGy = 0.5 * (featTest[y1 * width + x] - featTest[y0 * width + x]) / 100;
      const rGx = 0.5 * (featRef[y * width + x1] - featRef[y * width + x0]) / 100;
      const rGy = 0.5 * (featRef[y1 * width + x] - featRef[y0 * width + x]) / 100;
      const edgeDiff = Math.abs(Math.hypot(tGx, tGy) - Math.hypot(rGx, rGy));
      const tLap = (featTest[y * width + x0] + featTest[y * width + x1] + featTest[y0 * width + x] + featTest[y1 * width + x] - 4 * featTest[i]) / 100;
      const rLap = (featRef[y * width + x0] + featRef[y * width + x1] + featRef[y0 * width + x] + featRef[y1 * width + x] - 4 * featRef[i]) / 100;
      const pointDiff = Math.abs(Math.abs(tLap) - Math.abs(rLap));
      const dFeat = clamp2(Math.pow(Math.SQRT1_2 * Math.max(edgeDiff, pointDiff) * 2.2, qExp), 0, 1);
      errorMap[i] = Math.pow(dColor, Math.max(0.05, 1 - dFeat));
    }
  }
  return {
    ...summarizeErrorMap(errorMap),
    width,
    height,
    errorMap
  };
}
function computeHdrFlip(testHdr, refHdr, width, height, {
  stride = 4,
  exposures = null,
  numExposures = 5,
  pixelsPerDegree = 67
} = {}) {
  const n = width * height;
  let expList = exposures;
  if (!expList) {
    const lums = [];
    for (let i = 0;i < n; i += Math.max(1, n / 4096 | 0)) {
      const o = i * stride;
      const lum = 0.2126 * Math.max(0, refHdr[o]) + 0.7152 * Math.max(0, refHdr[o + 1]) + 0.0722 * Math.max(0, refHdr[o + 2]);
      if (lum > 0.00001)
        lums.push(lum);
    }
    lums.sort((a, b) => a - b);
    const medLum = lums.length ? lums[lums.length >> 1] : 0.18;
    const centerExp = Math.clamp ? Math.log2(0.18 / medLum) : clamp2(Math.log2(0.18 / medLum), -8, 8);
    expList = [];
    const halfSpan = 2.5;
    for (let k = 0;k < numExposures; k++) {
      const u = numExposures > 1 ? k / (numExposures - 1) : 0.5;
      expList.push(centerExp - halfSpan + u * 2 * halfSpan);
    }
  }
  const maxMap = new Float32Array(n);
  const tLdr = new Float32Array(n * 3);
  const rLdr = new Float32Array(n * 3);
  for (const ev of expList) {
    const gain = Math.pow(2, ev);
    for (let i = 0;i < n; i++) {
      const o = i * stride, d = i * 3;
      tLdr[d] = acesFilmic(testHdr[o] * gain);
      tLdr[d + 1] = acesFilmic(testHdr[o + 1] * gain);
      tLdr[d + 2] = acesFilmic(testHdr[o + 2] * gain);
      rLdr[d] = acesFilmic(refHdr[o] * gain);
      rLdr[d + 1] = acesFilmic(refHdr[o + 1] * gain);
      rLdr[d + 2] = acesFilmic(refHdr[o + 2] * gain);
    }
    const sub = computeLdrFlip(tLdr, rLdr, width, height, {
      stride: 3,
      inputIsLinear: true,
      pixelsPerDegree
    });
    for (let i = 0;i < n; i++) {
      if (sub.errorMap[i] > maxMap[i])
        maxMap[i] = sub.errorMap[i];
    }
  }
  return {
    ...summarizeErrorMap(maxMap),
    exposures: expList.map((e) => Math.round(e * 100) / 100),
    width,
    height,
    errorMap: maxMap
  };
}
function buildFlipMagmaHeatmapRgba(errorMap, width, height) {
  const stops = [
    [0, [4, 4, 20]],
    [0.25, [81, 18, 124]],
    [0.5, [183, 55, 121]],
    [0.75, [252, 137, 97]],
    [1, [252, 253, 191]]
  ];
  const out = new Uint8Array(width * height * 4);
  for (let i = 0;i < width * height; i++) {
    const v = clamp2(errorMap[i], 0, 1);
    let s0 = stops[0], s1 = stops[stops.length - 1];
    for (let k = 0;k < stops.length - 1; k++) {
      if (v >= stops[k][0] && v <= stops[k + 1][0]) {
        s0 = stops[k];
        s1 = stops[k + 1];
        break;
      }
    }
    const f = (v - s0[0]) / Math.max(0.000001, s1[0] - s0[0]);
    const o = i * 4;
    out[o] = Math.round(s0[1][0] + (s1[1][0] - s0[1][0]) * f);
    out[o + 1] = Math.round(s0[1][1] + (s1[1][1] - s0[1][1]) * f);
    out[o + 2] = Math.round(s0[1][2] + (s1[1][2] - s0[1][2]) * f);
    out[o + 3] = 255;
  }
  return out;
}
// packages/qa/PlaytestAudits.js
function r2(n) {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : n;
}
function r33(n) {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : n;
}
function shortestAngleDelta(current, target) {
  return Math.atan2(Math.sin(target - current), Math.cos(target - current));
}

class KinematicsTelemetry {
  constructor({
    bones = null,
    walkHigh = 0.15,
    walkLow = 0.01,
    minDt = 1 / 120,
    warmupFrames = 2
  } = {}) {
    this.walkHigh = walkHigh;
    this.walkLow = walkLow;
    this.minDt = minDt;
    this.warmupFrames = warmupFrames;
    this._bones = [];
    this._prevQuats = new Float64Array(0);
    this._hasPrevQuats = false;
    this._hasPrevYaw = false;
    this._prevYaw = 0;
    this._prevWalkA = 0;
    this._prevWalkB = 0;
    this._walkSamples = 0;
    this.frames = 0;
    this.maxBoneStepRad = 0;
    this.maxBoneRadPerSec = 0;
    this.maxYawStepRad = 0;
    this.maxYawRadPerSec = 0;
    this.walkZeroFlips = 0;
    this.overExtendedIkCount = 0;
    if (bones)
      this.setBones(bones);
  }
  setBones(bones) {
    const list = [];
    if (bones && typeof bones[Symbol.iterator] === "function") {
      for (const b of bones) {
        if (b && b.quaternion)
          list.push(b);
      }
    }
    this._bones = list;
    const needed = list.length * 4;
    if (this._prevQuats.length !== needed) {
      this._prevQuats = new Float64Array(needed);
    }
    this._hasPrevQuats = false;
    return this;
  }
  reset() {
    this.frames = 0;
    this.maxBoneStepRad = 0;
    this.maxBoneRadPerSec = 0;
    this.maxYawStepRad = 0;
    this.maxYawRadPerSec = 0;
    this.walkZeroFlips = 0;
    this.overExtendedIkCount = 0;
    this._hasPrevQuats = false;
    this._hasPrevYaw = false;
    this._prevYaw = 0;
    this._prevWalkA = 0;
    this._prevWalkB = 0;
    this._walkSamples = 0;
    return this;
  }
  recordIkReach(rawDist, maxReach) {
    if (Number.isFinite(rawDist) && Number.isFinite(maxReach) && rawDist > maxReach) {
      this.overExtendedIkCount++;
      return true;
    }
    return false;
  }
  sample({ dt = 1 / 60, yaw = null, walk01 = null, bones = null, ikOverExtended = false } = {}) {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0;
    const rateDt = Math.max(safeDt, this.minDt);
    const warmed = this.frames >= this.warmupFrames;
    if (bones && bones !== this._bones) {
      this.setBones(bones);
    }
    if (typeof yaw === "number" && Number.isFinite(yaw)) {
      if (this._hasPrevYaw && warmed) {
        const yawStep = Math.abs(shortestAngleDelta(this._prevYaw, yaw));
        if (yawStep > this.maxYawStepRad)
          this.maxYawStepRad = yawStep;
        if (safeDt > 0.0001) {
          const yawRate = yawStep / rateDt;
          if (yawRate > this.maxYawRadPerSec)
            this.maxYawRadPerSec = yawRate;
        }
      }
      this._prevYaw = yaw;
      this._hasPrevYaw = true;
    }
    if (typeof walk01 === "number" && Number.isFinite(walk01)) {
      if (this._walkSamples >= 2 && warmed) {
        if (this._prevWalkA > this.walkHigh && this._prevWalkB < this.walkLow && walk01 > this.walkHigh) {
          this.walkZeroFlips++;
        }
      }
      this._prevWalkA = this._prevWalkB;
      this._prevWalkB = walk01;
      this._walkSamples++;
    }
    let frameMaxBoneStep = 0;
    const list = this._bones;
    const prev = this._prevQuats;
    const count = list.length;
    if (count > 0) {
      for (let i = 0;i < count; i++) {
        const q = list[i].quaternion;
        let qx = q.x;
        let qy = q.y;
        let qz = q.z;
        let qw = q.w;
        const lenSq = qx * qx + qy * qy + qz * qz + qw * qw;
        if (lenSq > 0.000000000001 && Math.abs(lenSq - 1) > 0.000001) {
          const inv = 1 / Math.sqrt(lenSq);
          qx *= inv;
          qy *= inv;
          qz *= inv;
          qw *= inv;
        }
        const off = i * 4;
        if (this._hasPrevQuats) {
          let dot = prev[off] * qx + prev[off + 1] * qy + prev[off + 2] * qz + prev[off + 3] * qw;
          if (dot < 0)
            dot = -dot;
          if (dot > 1)
            dot = 1;
          const angle = 2 * Math.acos(dot);
          if (angle > frameMaxBoneStep)
            frameMaxBoneStep = angle;
        }
        prev[off] = qx;
        prev[off + 1] = qy;
        prev[off + 2] = qz;
        prev[off + 3] = qw;
      }
      if (this._hasPrevQuats && warmed) {
        if (frameMaxBoneStep > this.maxBoneStepRad)
          this.maxBoneStepRad = frameMaxBoneStep;
        if (safeDt > 0.0001) {
          const boneRate = frameMaxBoneStep / rateDt;
          if (boneRate > this.maxBoneRadPerSec)
            this.maxBoneRadPerSec = boneRate;
        }
      }
      this._hasPrevQuats = true;
    }
    if (ikOverExtended)
      this.overExtendedIkCount++;
    this.frames++;
    return frameMaxBoneStep;
  }
  snapshot() {
    return {
      frames: this.frames,
      boneCount: this._bones.length,
      walkZeroFlips: this.walkZeroFlips,
      maxBoneStepRad: r33(this.maxBoneStepRad),
      maxBoneRadPerSec: r2(this.maxBoneRadPerSec),
      maxYawStepRad: r33(this.maxYawStepRad),
      maxYawRadPerSec: r2(this.maxYawRadPerSec),
      overExtendedIkCount: this.overExtendedIkCount
    };
  }
}
function normalizeSelfTestAssertions(raw, { maxChecks = 50 } = {}) {
  if (!raw || typeof raw !== "object")
    return [];
  if (typeof raw.__error === "string") {
    return [{
      name: "self-test",
      ok: false,
      expected: "runSelfTests() succeeds",
      actual: raw.__error,
      issues: [raw.__error]
    }];
  }
  const rows = [];
  const pushItem = (name, entry) => {
    const cleanName = String(name || "check").replace(/\s+/g, "-").slice(0, 80);
    if (typeof entry === "boolean") {
      rows.push({
        name: `self-test:${cleanName}`,
        ok: entry,
        expected: "self-test passes",
        actual: entry,
        issues: entry ? [] : ["Self-test returned false"]
      });
    } else if (entry && typeof entry === "object") {
      const ok = typeof entry.ok === "boolean" ? entry.ok : typeof entry.pass === "boolean" ? entry.pass : typeof entry.passed === "boolean" ? entry.passed : false;
      const detail = entry.detail ?? entry.reason ?? entry.message;
      const issues = ok ? [] : Array.isArray(entry.issues) && entry.issues.length > 0 ? entry.issues.map((v) => String(v)) : [typeof detail === "string" && detail ? detail : "Self-test failed"];
      rows.push({
        name: `self-test:${cleanName}`,
        ok,
        expected: typeof entry.expected === "string" ? entry.expected : "self-test passes",
        actual: detail ?? entry.actual ?? ok,
        issues
      });
    }
  };
  if (Array.isArray(raw)) {
    raw.forEach((entry, idx) => pushItem(entry?.name ?? String(idx), entry));
  } else if (Array.isArray(raw.checks)) {
    raw.checks.forEach((entry, idx) => pushItem(entry?.name ?? String(idx), entry));
  } else {
    for (const [key, value] of Object.entries(raw)) {
      if (key === "ok" || key === "pass" || key === "passed")
        continue;
      pushItem(key, value);
    }
  }
  return rows.slice(0, Math.max(1, maxChecks));
}
function auditKinematicsTelemetry(raw, {
  minFrames = 5,
  minIkFrames = 10,
  maxWalkZeroFlips = 1,
  maxBoneRadPerSec = 22,
  maxBoneStepRad = 0.65,
  maxYawRadPerSec = 18,
  maxYawStepRad = 0.45,
  maxOverExtendedIkRatio = 0.35,
  maxRigs = 8
} = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return [];
  const isSingle = typeof raw.frames === "number" || typeof raw.maxBoneRadPerSec === "number" || typeof raw.maxBoneStepRad === "number" || typeof raw.maxYawRadPerSec === "number" || typeof raw.walkZeroFlips === "number";
  const entries = isSingle ? [["", raw]] : Object.entries(raw).filter(([, value]) => value && typeof value === "object" && !Array.isArray(value));
  const results = [];
  for (const [label, m] of entries.slice(0, Math.max(1, maxRigs))) {
    const frames = typeof m.frames === "number" ? m.frames : minFrames;
    if (frames < minFrames)
      continue;
    const prefix = label ? `kinematics:${label}:` : "kinematics:";
    if (typeof m.walkZeroFlips === "number" && Number.isFinite(m.walkZeroFlips)) {
      const ok = m.walkZeroFlips <= maxWalkZeroFlips;
      results.push({
        name: `${prefix}no-walk-flicker`,
        ok,
        expected: `walkZeroFlips <= ${maxWalkZeroFlips}`,
        actual: m.walkZeroFlips,
        issues: ok ? [] : [`Detected ${m.walkZeroFlips} adjacent-frame walk-blend drop-to-zero oscillations (30 Hz gait flicker)`]
      });
    }
    if (typeof m.maxBoneRadPerSec === "number" && Number.isFinite(m.maxBoneRadPerSec)) {
      const ok = m.maxBoneRadPerSec <= maxBoneRadPerSec;
      const val = r2(m.maxBoneRadPerSec);
      results.push({
        name: `${prefix}smooth-bone-motion`,
        ok,
        expected: `maxBoneRadPerSec <= ${maxBoneRadPerSec} rad/s`,
        actual: val,
        issues: ok ? [] : [`Peak bone angular rate ${val} rad/s exceeds ${maxBoneRadPerSec} rad/s`]
      });
    } else if (typeof m.maxBoneStepRad === "number" && Number.isFinite(m.maxBoneStepRad)) {
      const ok = m.maxBoneStepRad <= maxBoneStepRad;
      const val = r33(m.maxBoneStepRad);
      results.push({
        name: `${prefix}smooth-bone-motion`,
        ok,
        expected: `maxBoneStepRad <= ${maxBoneStepRad} rad/frame`,
        actual: val,
        issues: ok ? [] : [`Peak single-frame bone step ${val} rad exceeds ${maxBoneStepRad} rad`]
      });
    }
    if (typeof m.maxYawRadPerSec === "number" && Number.isFinite(m.maxYawRadPerSec)) {
      const ok = m.maxYawRadPerSec <= maxYawRadPerSec;
      const val = r2(m.maxYawRadPerSec);
      results.push({
        name: `${prefix}smooth-yaw`,
        ok,
        expected: `maxYawRadPerSec <= ${maxYawRadPerSec} rad/s`,
        actual: val,
        issues: ok ? [] : [`Peak yaw angular rate ${val} rad/s exceeds ${maxYawRadPerSec} rad/s`]
      });
    } else if (typeof m.maxYawStepRad === "number" && Number.isFinite(m.maxYawStepRad)) {
      const ok = m.maxYawStepRad <= maxYawStepRad;
      const val = r33(m.maxYawStepRad);
      results.push({
        name: `${prefix}smooth-yaw`,
        ok,
        expected: `maxYawStepRad <= ${maxYawStepRad} rad/frame`,
        actual: val,
        issues: ok ? [] : [`Peak single-frame yaw step ${val} rad exceeds ${maxYawStepRad} rad`]
      });
    }
    if (frames >= minIkFrames && typeof m.overExtendedIkCount === "number" && Number.isFinite(m.overExtendedIkCount)) {
      const ratio = m.overExtendedIkCount / frames;
      const ok = ratio <= maxOverExtendedIkRatio;
      results.push({
        name: `${prefix}ik-reach`,
        ok,
        expected: `overExtendedIkCount / frames <= ${maxOverExtendedIkRatio}`,
        actual: { overExtendedIkCount: m.overExtendedIkCount, frames, ratio: r2(ratio) },
        issues: ok ? [] : [`IK targets exceeded limb reach ${m.overExtendedIkCount}/${frames} frames (${Math.round(ratio * 100)}% > ${Math.round(maxOverExtendedIkRatio * 100)}%)`]
      });
    }
  }
  return results;
}
function stripJsComments(source) {
  let out = "";
  const n = source.length;
  let i = 0;
  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : "";
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        out += c;
        i++;
        if (c === "\\" && i < n) {
          out += source[i];
          i++;
          continue;
        }
        if (c === quote)
          break;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && source[i] !== `
`)
        i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === `
`)
          out += `
`;
        i++;
      }
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}
var SKIP_STATIC_PATH_RE = /(?:^|\/)(?:vendor|node_modules|build|_site|\.git)\//i;
function audit3dKinematicsSource(sources, { hasFixedLogicTick = false } = {}) {
  const entries = sources instanceof Map ? [...sources.entries()] : Array.isArray(sources) ? sources : sources && typeof sources === "object" ? Object.entries(sources) : [];
  const warnings = [];
  let scannedFiles = 0;
  for (const [relative, raw] of entries) {
    if (typeof raw !== "string")
      continue;
    const normPath = String(relative).replaceAll("\\", "/");
    if (normPath === "logic.js" || SKIP_STATIC_PATH_RE.test(normPath))
      continue;
    scannedFiles++;
    const code = stripJsComments(raw);
    const usesManagedRig = /\b(?:HumanoidRigController|createHumanoidRig|Animator|AclClipPlayer|DualClipBlender|LegIKRig)\b/.test(code);
    if (!usesManagedRig) {
      const touchesBones = /\bisBone\b|mixamorig|\bsk\s*\[|\bbones\s*\[/.test(code);
      const copiesRestQuat = /\.quaternion\.copy\s*\(/.test(code);
      const hasSmoothing = /\.slerp\s*\(|\bslerpQuaternions\s*\(|\bAnimationMixer\b|\bapplySkeletonClip\b/.test(code);
      if (touchesBones && copiesRestQuat && !hasSmoothing) {
        warnings.push(`[bone-snap] ${normPath}: bone quaternions reset via .quaternion.copy() without Quaternion.slerp, AnimationMixer, or 3a Animator/AclClipPlayer — state switches will snap in 1 frame.`);
      }
      const usesFrameDeltaGait = hasFixedLogicTick && /Math\.hypot\s*\([^)]*-[^)]*,[^)]*-[^)]*\)/.test(code) && /\b(?:walking|moving|isWalking|isMoving)\s*=\s*[a-zA-Z_$][\w$]*\s*>/.test(code) && !/Math\.exp\s*\(|\bdamp\s*\(|\bSmoothDamp\b|smoothWalk|walkBlend/.test(code);
      if (usesFrameDeltaGait) {
        warnings.push(`[gait-flicker] ${normPath}: walking/gait boolean derived from raw render-frame Math.hypot displacement under fixed-tick simulation without exponential smoothing — causes 30 Hz leg flicker on 60/120 Hz displays.`);
      }
      const diyHumanoidSkinning = /(?:GLTFLoader|loadModel)/.test(code) && /setAttribute\s*\(\s*['"]skin(?:Index|Weight)['"]/.test(code) && /mixamorig|RightArm|LeftArm|RightUpLeg|LeftUpLeg|Spine/.test(code);
      if (diyHumanoidSkinning) {
        warnings.push(`[diy-skinning] ${normPath}: manual runtime skinIndex/skinWeight synthesis detected on humanoid geometry; use a rigged GLB instead.`);
      }
    }
  }
  return {
    name: "kinematics-static-audit",
    ok: warnings.length === 0,
    scannedFiles,
    warningCount: warnings.length,
    warnings,
    issues: warnings
  };
}
function evaluateMobileViewportAudit(metrics, {
  expectedWidth = 390,
  expectedHeight = 844,
  maxScrollOverflowPx = 1
} = {}) {
  const width = Number(metrics?.width ?? 0);
  const height = Number(metrics?.height ?? 0);
  const scrollWidth = Number(metrics?.scrollWidth ?? 0);
  const overflowElements = Array.isArray(metrics?.overflowElements) ? metrics.overflowElements : [];
  const issues = [];
  if (width !== expectedWidth || height !== expectedHeight) {
    issues.push(`Expected mobile viewport ${expectedWidth}x${expectedHeight}, got ${width}x${height}`);
  }
  if (scrollWidth > expectedWidth + maxScrollOverflowPx) {
    issues.push(`Document scrollWidth ${scrollWidth}px exceeds ${expectedWidth + maxScrollOverflowPx}px at ${expectedWidth}x${expectedHeight}`);
  }
  if (overflowElements.length > 0) {
    issues.push(`Visible elements overflow viewport horizontally: ${overflowElements.join(", ")}`);
  }
  return {
    name: "mobile-horizontal-overflow",
    ok: issues.length === 0,
    width,
    height,
    scrollWidth,
    overflowElements,
    issues
  };
}
export {
  withSeededMathRandom,
  quantizeSnapshot,
  normalizeSelfTestAssertions,
  evaluateMobileViewportAudit,
  digestSnapshots,
  createDeterministicRng,
  countActiveVfxPrimitives,
  computeRelMse,
  computePixelsPerDegree,
  computeLdrFlip,
  computeHdrFlip,
  buildOverdrawHeatmapRgba,
  buildFlipMagmaHeatmapRgba,
  auditVfxTimingAndSilhouette,
  auditVfxSuite,
  auditThreeHotPathAllocations,
  auditTextureMemoryAndUvWaste,
  auditTemporalConsistency,
  auditSlopedSurfaceAabbs,
  auditShaderComplexity,
  auditOverdraw,
  auditOpenWorldSuite,
  auditKinematicsTelemetry,
  auditHighSpeedFall,
  auditGpuFrameTimeDelta,
  auditGlideEnergy,
  auditFluidConservationAndDynamics,
  auditCrossFpsJumpParity,
  auditCollisionPenetration,
  auditCeilingCollision,
  auditActiveParticleCount,
  audit3dKinematicsSource,
  ReplayHarness,
  KinematicsTelemetry
};
