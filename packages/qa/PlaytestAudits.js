// Playtest QA utilities exported by `3a/qa`:
// - KinematicsTelemetry: zero-alloc per-frame skeletal/yaw/gait/IK stability tracker
// - normalizeSelfTestAssertions: normalizes `__3A_DEBUG__.runSelfTests()` / `__omGame.runSelfTests()` results
// - auditKinematicsTelemetry: validates frame-rate-independent kinematic thresholds
// - audit3dKinematicsSource: static scanner for 3D bone-snap, 30 Hz gait flicker, and DIY skinning anti-patterns
// - evaluateMobileViewportAudit: evaluates 390x844 mobile horizontal overflow metrics

function r2(n) {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : n;
}

function r3(n) {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : n;
}

function shortestAngleDelta(current, target) {
  return Math.atan2(Math.sin(target - current), Math.cos(target - current));
}

/**
 * Zero-allocation per-frame kinematics stability tracker for 3D humanoid/rigged actors.
 * Detects 30 Hz square-wave gait flicker, single-frame bone snaps, yaw spin-jitter, and chronic IK over-extension.
 */
export class KinematicsTelemetry {
  constructor({
    bones = null,
    walkHigh = 0.15,
    walkLow = 0.01,
    minDt = 1 / 120,
    warmupFrames = 2,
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
    if (bones) this.setBones(bones);
  }

  /** Binds the tracked bone list (any object with `.quaternion.{x,y,z,w}`) and allocates a flat history buffer once. */
  setBones(bones) {
    const list = [];
    if (bones && typeof bones[Symbol.iterator] === "function") {
      for (const b of bones) {
        if (b && b.quaternion) list.push(b);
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

  /** Resets accumulated metrics and re-baselines previous pose/heading/gait state. */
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

  /** Records an IK solve distance against its real limb reach; returns true when over-extended. */
  recordIkReach(rawDist, maxReach) {
    if (Number.isFinite(rawDist) && Number.isFinite(maxReach) && rawDist > maxReach) {
      this.overExtendedIkCount++;
      return true;
    }
    return false;
  }

  /**
   * Samples one animation/render frame with zero heap allocations.
   * Returns peak single-frame bone angle delta (radians) observed this frame.
   */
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
        if (yawStep > this.maxYawStepRad) this.maxYawStepRad = yawStep;
        if (safeDt > 1e-4) {
          const yawRate = yawStep / rateDt;
          if (yawRate > this.maxYawRadPerSec) this.maxYawRadPerSec = yawRate;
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
      for (let i = 0; i < count; i++) {
        const q = list[i].quaternion;
        let qx = q.x;
        let qy = q.y;
        let qz = q.z;
        let qw = q.w;
        const lenSq = qx * qx + qy * qy + qz * qz + qw * qw;
        if (lenSq > 1e-12 && Math.abs(lenSq - 1) > 1e-6) {
          const inv = 1 / Math.sqrt(lenSq);
          qx *= inv;
          qy *= inv;
          qz *= inv;
          qw *= inv;
        }
        const off = i * 4;
        if (this._hasPrevQuats) {
          let dot = prev[off] * qx + prev[off + 1] * qy + prev[off + 2] * qz + prev[off + 3] * qw;
          if (dot < 0) dot = -dot;
          if (dot > 1) dot = 1;
          const angle = 2 * Math.acos(dot);
          if (angle > frameMaxBoneStep) frameMaxBoneStep = angle;
        }
        prev[off] = qx;
        prev[off + 1] = qy;
        prev[off + 2] = qz;
        prev[off + 3] = qw;
      }
      if (this._hasPrevQuats && warmed) {
        if (frameMaxBoneStep > this.maxBoneStepRad) this.maxBoneStepRad = frameMaxBoneStep;
        if (safeDt > 1e-4) {
          const boneRate = frameMaxBoneStep / rateDt;
          if (boneRate > this.maxBoneRadPerSec) this.maxBoneRadPerSec = boneRate;
        }
      }
      this._hasPrevQuats = true;
    }

    if (ikOverExtended) this.overExtendedIkCount++;
    this.frames++;
    return frameMaxBoneStep;
  }

  /** Returns a JSON-serializable telemetry snapshot suitable for `__3A_DEBUG__.stats().kinematics`. */
  snapshot() {
    return {
      frames: this.frames,
      boneCount: this._bones.length,
      walkZeroFlips: this.walkZeroFlips,
      maxBoneStepRad: r3(this.maxBoneStepRad),
      maxBoneRadPerSec: r2(this.maxBoneRadPerSec),
      maxYawStepRad: r3(this.maxYawStepRad),
      maxYawRadPerSec: r2(this.maxYawRadPerSec),
      overExtendedIkCount: this.overExtendedIkCount,
    };
  }
}

/**
 * Normalizes any project self-test output (`window.__3A_DEBUG__.runSelfTests()` or `window.__omGame.runSelfTests()`)
 * into standard `QaCheckResult[]` items (`{ name, ok, expected, actual, issues }`).
 */
export function normalizeSelfTestAssertions(raw, { maxChecks = 50 } = {}) {
  if (!raw || typeof raw !== "object") return [];
  if (typeof raw.__error === "string") {
    return [{
      name: "self-test",
      ok: false,
      expected: "runSelfTests() succeeds",
      actual: raw.__error,
      issues: [raw.__error],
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
        issues: entry ? [] : ["Self-test returned false"],
      });
    } else if (entry && typeof entry === "object") {
      const ok = typeof entry.ok === "boolean"
        ? entry.ok
        : typeof entry.pass === "boolean"
          ? entry.pass
          : typeof entry.passed === "boolean"
            ? entry.passed
            : false;
      const detail = entry.detail ?? entry.reason ?? entry.message;
      const issues = ok
        ? []
        : Array.isArray(entry.issues) && entry.issues.length > 0
          ? entry.issues.map((v) => String(v))
          : [typeof detail === "string" && detail ? detail : "Self-test failed"];
      rows.push({
        name: `self-test:${cleanName}`,
        ok,
        expected: typeof entry.expected === "string" ? entry.expected : "self-test passes",
        actual: detail ?? entry.actual ?? ok,
        issues,
      });
    }
  };

  if (Array.isArray(raw)) {
    raw.forEach((entry, idx) => pushItem(entry?.name ?? String(idx), entry));
  } else if (Array.isArray(raw.checks)) {
    raw.checks.forEach((entry, idx) => pushItem(entry?.name ?? String(idx), entry));
  } else {
    for (const [key, value] of Object.entries(raw)) {
      if (key === "ok" || key === "pass" || key === "passed") continue;
      pushItem(key, value);
    }
  }
  return rows.slice(0, Math.max(1, maxChecks));
}

/**
 * Evaluates kinematics telemetry (single rig snapshot or `{ [rigName]: snapshot }` map)
 * against frame-rate-independent stability bounds and returns `QaCheckResult[]`.
 */
export function auditKinematicsTelemetry(raw, {
  minFrames = 5,
  minIkFrames = 10,
  maxWalkZeroFlips = 1,
  maxBoneRadPerSec = 22,
  maxBoneStepRad = 0.65,
  maxYawRadPerSec = 18,
  maxYawStepRad = 0.45,
  maxOverExtendedIkRatio = 0.35,
  maxRigs = 8,
} = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const isSingle = typeof raw.frames === "number"
    || typeof raw.maxBoneRadPerSec === "number"
    || typeof raw.maxBoneStepRad === "number"
    || typeof raw.maxYawRadPerSec === "number"
    || typeof raw.walkZeroFlips === "number";

  const entries = isSingle
    ? [["", raw]]
    : Object.entries(raw).filter(([, value]) => value && typeof value === "object" && !Array.isArray(value));

  const results = [];
  for (const [label, m] of entries.slice(0, Math.max(1, maxRigs))) {
    const frames = typeof m.frames === "number" ? m.frames : minFrames;
    if (frames < minFrames) continue;
    const prefix = label ? `kinematics:${label}:` : "kinematics:";

    if (typeof m.walkZeroFlips === "number" && Number.isFinite(m.walkZeroFlips)) {
      const ok = m.walkZeroFlips <= maxWalkZeroFlips;
      results.push({
        name: `${prefix}no-walk-flicker`,
        ok,
        expected: `walkZeroFlips <= ${maxWalkZeroFlips}`,
        actual: m.walkZeroFlips,
        issues: ok ? [] : [`Detected ${m.walkZeroFlips} adjacent-frame walk-blend drop-to-zero oscillations (30 Hz gait flicker)`],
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
        issues: ok ? [] : [`Peak bone angular rate ${val} rad/s exceeds ${maxBoneRadPerSec} rad/s`],
      });
    } else if (typeof m.maxBoneStepRad === "number" && Number.isFinite(m.maxBoneStepRad)) {
      const ok = m.maxBoneStepRad <= maxBoneStepRad;
      const val = r3(m.maxBoneStepRad);
      results.push({
        name: `${prefix}smooth-bone-motion`,
        ok,
        expected: `maxBoneStepRad <= ${maxBoneStepRad} rad/frame`,
        actual: val,
        issues: ok ? [] : [`Peak single-frame bone step ${val} rad exceeds ${maxBoneStepRad} rad`],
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
        issues: ok ? [] : [`Peak yaw angular rate ${val} rad/s exceeds ${maxYawRadPerSec} rad/s`],
      });
    } else if (typeof m.maxYawStepRad === "number" && Number.isFinite(m.maxYawStepRad)) {
      const ok = m.maxYawStepRad <= maxYawStepRad;
      const val = r3(m.maxYawStepRad);
      results.push({
        name: `${prefix}smooth-yaw`,
        ok,
        expected: `maxYawStepRad <= ${maxYawStepRad} rad/frame`,
        actual: val,
        issues: ok ? [] : [`Peak single-frame yaw step ${val} rad exceeds ${maxYawStepRad} rad`],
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
        issues: ok ? [] : [`IK targets exceeded limb reach ${m.overExtendedIkCount}/${frames} frames (${Math.round(ratio * 100)}% > ${Math.round(maxOverExtendedIkRatio * 100)}%)`],
      });
    }
  }
  return results;
}

/** Strips JS line and block comments while keeping string literals intact so URLs like `http://` stay untouched. */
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
        if (c === quote) break;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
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

const SKIP_STATIC_PATH_RE = /(?:^|\/)(?:vendor|node_modules|build|_site|\.git)\//i;

/**
 * Static audit for high-frequency 3D humanoid kinematics anti-patterns across JS/HTML source maps:
 * 1. Bone `.quaternion.copy()` resets without slerp / AnimationMixer / 3a skeletal blenders (1-frame joint snaps)
 * 2. Fixed-tick gait booleans derived directly from raw `Math.hypot` frame displacement (30 Hz leg flicker)
 * 3. Runtime DIY `skinIndex`/`skinWeight` synthesis on humanoid GLTF geometry
 */
export function audit3dKinematicsSource(sources, { hasFixedLogicTick = false } = {}) {
  const entries = sources instanceof Map
    ? [...sources.entries()]
    : Array.isArray(sources)
      ? sources
      : sources && typeof sources === "object"
        ? Object.entries(sources)
        : [];

  const warnings = [];
  let scannedFiles = 0;

  for (const [relative, raw] of entries) {
    if (typeof raw !== "string") continue;
    const normPath = String(relative).replaceAll("\\", "/");
    if (normPath === "logic.js" || SKIP_STATIC_PATH_RE.test(normPath)) continue;
    scannedFiles++;
    const code = stripJsComments(raw);

    const usesManagedRig = /\b(?:HumanoidRigController|createHumanoidRig|Animator|AclClipPlayer|DualClipBlender|LegIKRig)\b/.test(code);
    if (!usesManagedRig) {
      const touchesBones = /\bisBone\b|mixamorig|\bsk\s*\[|\bbones\s*\[/.test(code);
      const copiesRestQuat = /\.quaternion\.copy\s*\(/.test(code);
      const hasSmoothing = /\.slerp\s*\(|\bslerpQuaternions\s*\(|\bAnimationMixer\b|\bapplySkeletonClip\b/.test(code);
      if (touchesBones && copiesRestQuat && !hasSmoothing) {
        warnings.push(
          `[bone-snap] ${normPath}: bone quaternions reset via .quaternion.copy() without Quaternion.slerp, AnimationMixer, or 3a Animator/AclClipPlayer — state switches will snap in 1 frame.`,
        );
      }

      const usesFrameDeltaGait = hasFixedLogicTick
        && /Math\.hypot\s*\([^)]*-[^)]*,[^)]*-[^)]*\)/.test(code)
        && /\b(?:walking|moving|isWalking|isMoving)\s*=\s*[a-zA-Z_$][\w$]*\s*>/.test(code)
        && !/Math\.exp\s*\(|\bdamp\s*\(|\bSmoothDamp\b|smoothWalk|walkBlend/.test(code);
      if (usesFrameDeltaGait) {
        warnings.push(
          `[gait-flicker] ${normPath}: walking/gait boolean derived from raw render-frame Math.hypot displacement under fixed-tick simulation without exponential smoothing — causes 30 Hz leg flicker on 60/120 Hz displays.`,
        );
      }

      const diyHumanoidSkinning = /(?:GLTFLoader|loadModel)/.test(code)
        && /setAttribute\s*\(\s*['"]skin(?:Index|Weight)['"]/.test(code)
        && /mixamorig|RightArm|LeftArm|RightUpLeg|LeftUpLeg|Spine/.test(code);
      if (diyHumanoidSkinning) {
        warnings.push(
          `[diy-skinning] ${normPath}: manual runtime skinIndex/skinWeight synthesis detected on humanoid geometry; use a rigged GLB instead.`,
        );
      }
    }
  }

  return {
    name: "kinematics-static-audit",
    ok: warnings.length === 0,
    scannedFiles,
    warningCount: warnings.length,
    warnings,
    issues: warnings,
  };
}

/**
 * Evaluates a mobile portrait viewport layout measurement (default 390x844) for horizontal overflow.
 */
export function evaluateMobileViewportAudit(metrics, {
  expectedWidth = 390,
  expectedHeight = 844,
  maxScrollOverflowPx = 1,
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
    issues,
  };
}
