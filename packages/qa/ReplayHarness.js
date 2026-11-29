// Deterministic fixed-timestep replay, seeded Math.random override, state digesting,
// and hot-path constructor/clone allocation auditing utilities exported by `3a/qa`.

import { createDeterministicRng } from "../core/DeterministicRng.js";

export { createDeterministicRng };

/**
 * Runs a synchronous or asynchronous callback with `Math.random` deterministically
 * overridden by a seeded Mulberry32 sequence, restoring `Math.random` unconditionally in `finally`.
 */
export async function withSeededMathRandom(seed, fn) {
  const orig = Math.random;
  Math.random = createDeterministicRng(seed);
  try {
    return await fn();
  } finally {
    Math.random = orig;
  }
}

/** Quantizes nested numbers to fixed precision so snapshots stay stable and compact. */
export function quantizeSnapshot(value, decimals = 3) {
  const factor = 10 ** decimals;
  const walk = (v) => {
    if (typeof v === "number") {
      if (!Number.isFinite(v)) return String(v);
      const q = Math.round(v * factor) / factor;
      return Object.is(q, -0) ? 0 : q;
    }
    if (Array.isArray(v)) return v.map(walk);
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

/** Computes a compact FNV-1a 32-bit hex digest over any JSON-serializable snapshot list. */
export function digestSnapshots(snapshots) {
  const str = JSON.stringify(quantizeSnapshot(snapshots, 3));
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * Deterministic fixed-timestep input replay runner.
 *
 * Tape event format:
 *   `{ frame: number, key?: string, down?: boolean, look?: [number, number], stick?: [number, number], action?: (ctx) => void }`
 */
export class ReplayHarness {
  constructor({
    dt = 1 / 60,
    seed = 20260417,
    input = null,
    onKey = null,
    stepFrame,
    sampleState = null,
    sampleEvery = 15,
    debugBridge = null,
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
        if (isDown) this.input.down(ev.key);
        else this.input.up(ev.key);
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
    const byFrame = new Map();
    for (const ev of tape) {
      const f = Math.max(0, ev.frame | 0);
      let bucket = byFrame.get(f);
      if (!bucket) byFrame.set(f, (bucket = []));
      bucket.push(ev);
    }

    const snapshots = [];
    const origRandom = Math.random;
    Math.random = createDeterministicRng(this.seed);
    try {
      for (let frame = 0; frame < totalFrames; frame++) {
        const events = byFrame.get(frame);
        if (events) {
          for (let i = 0; i < events.length; i++) {
            this._applyEvent(events[i], frame);
          }
        }
        this.stepFrame(this.dt, frame);

        if (this.sampleState && ((frame + 1) % this.sampleEvery === 0 || frame === totalFrames - 1)) {
          const snap = quantizeSnapshot({
            frame: frame + 1,
            t: (frame + 1) * this.dt,
            ...this.sampleState(frame + 1),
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
      digest: digestSnapshots({ snapshots, debugLog }),
    };
  }
}

/**
 * Audits hot-path Three.js math temporary allocations (`.clone()` calls) across a synchronous block.
 */
export function auditThreeHotPathAllocations(THREE, fn) {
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
    totalClones: 0,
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
    [THREE.Sphere?.prototype, "clone", "sphereClone"],
  ];

  const originals = patches.map(([proto, method]) => proto?.[method]);
  for (let i = 0; i < patches.length; i++) {
    const [proto, method, key] = patches[i];
    const orig = originals[i];
    if (!proto || typeof orig !== "function") continue;
    proto[method] = function (...args) {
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
    for (let i = 0; i < patches.length; i++) {
      const [proto, method] = patches[i];
      if (proto && originals[i]) proto[method] = originals[i];
    }
  }

  return { counts, elapsedMs };
}
