// Templatized physics & open-world health checks exported by `3a/qa`.
// Works identically in headless Bun/Node unit tests AND inside live browser sessions via DebugBridge.

function r3(n) {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : n;
}

/**
 * Verifies frame-rate-independent jump height across multiple tick rates (default 20 / 60 / 120 FPS)
 * plus optional variable short-tap jump-cut responsiveness.
 */
export function auditCrossFpsJumpParity({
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
  shortTapHoldSec = 0.08,
} = {}) {
  const issues = [];
  const runs = {};

  const runJump = (fps, holdSec) => {
    const dt = 1 / fps;
    reset();
    const maxSettle = Math.max(4, Math.ceil(settleSec * fps));
    for (let i = 0; i < maxSettle; i++) {
      step(dt, { jumpHeld: false });
      if (i >= 2 && isOnGround()) break;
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

    for (let i = 0; i < maxSteps; i++) {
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
      if (y > peakY) peakY = y;
      if (i > Math.max(2, Math.round(0.12 * fps)) && isOnGround()) {
        landed = true;
        break;
      }
    }
    if (!released) releaseJump?.();

    const endY = getY();
    return {
      fps,
      startY: r3(startY),
      peakY: r3(peakY),
      rise: r3(peakY - startY),
      endY: r3(endY),
      landed,
      nan,
    };
  };

  const rises = [];
  for (const fps of rates) {
    const res = runJump(fps, 0.85);
    runs[`fps${fps}`] = res;
    if (res.nan) issues.push(`NaN height during ${fps}fps jump`);
    if (!res.landed) issues.push(`Jump at ${fps}fps never returned to ground within ${maxDurationSec}s`);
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
    if (shortTap.nan) issues.push("NaN height during short-tap jump");
    if (!shortTap.landed) issues.push("Short-tap jump did not land cleanly");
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
    issues,
  };
}

/**
 * Drops an actor/vehicle from high altitude at a coarse step (`1/30s` default) to verify:
 *  - gravity accelerates downward cleanly up to a bounded terminal velocity,
 *  - no NaN positions/velocities appear,
 *  - swept ground detection prevents tunneling through floors.
 */
export function auditHighSpeedFall({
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
  maxTunnelErrorM = 0.30,
} = {}) {
  const issues = [];
  reset(dropHeight);
  const startY = getY();
  const expectedGroundY = getGroundY ? getGroundY() : 0;

  let minVy = 0;
  let minY = startY;
  let landedStep = -1;
  let nan = false;

  for (let i = 0; i < maxSteps; i++) {
    step(dt);
    const y = getY();
    const vy = getVy();
    if (!Number.isFinite(y) || !Number.isFinite(vy)) {
      nan = true;
      break;
    }
    if (vy < minVy) minVy = vy;
    if (y < minY) minY = y;
    if (landedStep < 0 && isOnGround()) {
      landedStep = i + 1;
      break;
    }
  }

  const finalY = getY();
  const finalVy = getVy();

  if (nan) issues.push("NaN detected during high-speed fall");
  if (landedStep < 0) issues.push(`Actor dropped from ${dropHeight}m did not land within ${maxSteps} steps (finalY=${r3(finalY)})`);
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
    issues,
  };
}

/**
 * Audits an `ObbSpatialGrid` (or raw spatial hash `Map`) for phantom flat-top road AABBs
 * created when sloped/tilted road meshes get registered as thick horizontal bounding boxes.
 */
export function auditSlopedSurfaceAabbs(gridOrWorld, {
  roadCategory = "road",
  maxFlatThickness = 0.45,
  maxAllowed = 0,
  sampleLimit = 10,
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
      issues: ["Expected ObbSpatialGrid or Map instance"],
    };
  }

  const seen = new Set();
  let roadColliders = 0;
  const phantoms = [];

  for (const list of map.values()) {
    if (!Array.isArray(list)) continue;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (!b || seen.has(b)) continue;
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
            cz: r3(b.cz ?? (b.minZ + b.maxZ) * 0.5),
          });
        }
      }
    }
  }

  if (phantoms.length > maxAllowed) {
    issues.push(
      `Found ${phantoms.length} sloped/thick '${roadCategory}' flat-top AABBs (sy > ${maxFlatThickness}m, allowed <= ${maxAllowed})`,
    );
  }

  return {
    name: "sloped-surface-aabbs",
    ok: issues.length === 0,
    totalColliders: seen.size,
    roadColliders,
    phantomCount: phantoms.length,
    samples: phantoms.slice(0, sampleLimit),
    issues,
  };
}

/**
 * Verifies upward jumps/climbs bonk cleanly against a solid ceiling underside instead of phasing through.
 */
export function auditCeilingCollision({
  reset,
  step,
  getY,
  getVy = null,
  ceilingY,
  headHeight = 1.65,
  dt = 1 / 60,
  steps = 30,
  toleranceM = 0.06,
} = {}) {
  const issues = [];
  reset();
  let peakHeadY = -Infinity;
  let bonked = false;

  for (let i = 0; i < steps; i++) {
    step(dt);
    const y = getY();
    const vy = getVy ? getVy() : null;
    const headY = y + headHeight;
    if (headY > peakHeadY) peakHeadY = headY;
    if (vy != null && vy <= 0 && i < steps - 1) bonked = true;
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
    issues,
  };
}

/**
 * Verifies aerodynamic glide/hover invariants:
 *  - Hands-off descent under gravity (unless `allowZeroGravityHover: true`)
 *  - Power dive increases speed and vertical sink
 *  - Releasing dive flares excess speed into upward climb
 *  - Pressing descend while hovering drops vertically without forward lurch
 */
export function auditGlideEnergy({
  enterGlideAtHeight,
  setControls,
  step,
  getY,
  getVy,
  getHorizSpeed,
  dt = 1 / 30,
  aerodynamicGlider = false,
  minForwardAirspeed = 4.0,
  allowZeroGravityHover = false,
  minDiveSpeedGain = 4.0,
  minFlareClimbM = 1.5,
  maxHoverDescendHorizSpeed = 1.0,
} = {}) {
  const issues = [];

  // 1. Hands-off glide/hover check
  enterGlideAtHeight(100);
  setControls({ forward: false, descend: false, ascend: false });
  for (let i = 0; i < 35; i++) step(dt);
  const handsOff = { y: r3(getY()), vy: r3(getVy()), spd: r3(getHorizSpeed()) };
  if (!allowZeroGravityHover && handsOff.vy >= -0.1) {
    issues.push(`Hands-off glide/hover violates gravity (vy=${handsOff.vy} m/s, expected gentle sink < -0.1)`);
  }
  if (aerodynamicGlider && handsOff.spd < minForwardAirspeed) {
    issues.push(`Aerodynamic glider stalled to ${handsOff.spd} m/s (expected forward airspeed >= ${minForwardAirspeed} m/s)`);
  }

  // 2. Hover vertical descent (only for hover-capable flight) OR Dive-from-idle check (for aerodynamic gliders)
  let hoverDescend = null;
  if (!aerodynamicGlider) {
    setControls({ forward: false, descend: true, ascend: false });
    let maxHoverDescSpd = 0;
    for (let i = 0; i < 25; i++) {
      step(dt);
      maxHoverDescSpd = Math.max(maxHoverDescSpd, getHorizSpeed());
    }
    hoverDescend = { y: r3(getY()), vy: r3(getVy()), maxHorizSpd: r3(maxHoverDescSpd) };
    if (maxHoverDescSpd > maxHoverDescendHorizSpeed) {
      issues.push(`Hover descent lurched forward (horizSpeed=${r3(maxHoverDescSpd)} m/s > ${maxHoverDescendHorizSpeed})`);
    }
    if (hoverDescend.vy >= -3.0) {
      issues.push(`Hover descent too slow (vy=${hoverDescend.vy} m/s)`);
    }
  }

  // 3. Forward cruise -> Power dive -> Energy-conserving flare swoop
  enterGlideAtHeight(100);
  setControls({ forward: true, descend: false, ascend: false });
  for (let i = 0; i < 35; i++) step(dt);
  const cruise = { y: r3(getY()), vy: r3(getVy()), spd: r3(getHorizSpeed()) };

  const yBeforeDive = getY();
  setControls({ forward: true, descend: true, ascend: false });
  for (let i = 0; i < 45; i++) step(dt);
  const dive = { y: r3(getY()), vy: r3(getVy()), spd: r3(getHorizSpeed()), dropM: r3(yBeforeDive - getY()) };

  const yAtRelease = getY();
  let peakY = yAtRelease;
  let peakVy = -Infinity;
  setControls({ forward: false, descend: false, ascend: false });
  for (let i = 0; i < 75; i++) {
    step(dt);
    const y = getY();
    const vy = getVy();
    if (y > peakY) peakY = y;
    if (vy > peakVy) peakVy = vy;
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
    issues,
  };
}

/**
 * Orchestrates any subset of open-world health checks into a unified QA report.
 */
export async function auditOpenWorldSuite(adapter = {}) {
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
    if (Array.isArray(extra)) results.push(...extra);
  }

  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok).length;
  return {
    ok: failed === 0,
    passed,
    failed,
    total: results.length,
    results,
  };
}
