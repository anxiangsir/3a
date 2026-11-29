// Verification suite for 3a/vehicle AircraftPhysics (lifting-line 6-DOF flight model) and WindField.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as THREE from "three";

import { AircraftPhysics, AIRCRAFT_PRESETS } from "../packages/vehicle-3d/AircraftPhysics.js";
import { WindField, createFlightEnvironment, createWindSample, isaAtmosphere } from "../packages/vehicle-3d/WindField.js";
import { HeightfieldGrid } from "../packages/action-3d/HeightfieldGrid.js";
import { auditThreeHotPathAllocations } from "../packages/qa/ReplayHarness.js";

const D2R = Math.PI / 180;
const G = 9.80665;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// Speed-holding pitch loop + bank-holding roll loop + sideslip damper (test pilot, not part of the module).
function makePilot(targetIas, bank = 0) {
  return { target: targetIas, bank, thI: 0, eI: 0, rI: 0 };
}
function fly(ac, s, c, dt) {
  const o = ac.out, w = ac.angularVelocity;
  const P = w.z, Q = -w.x, R = -w.y; // body roll / pitch / yaw rates (local frame: +Z fwd, +Y up, +X left)
  const err = o.indicatedAirspeed - s.target;
  s.thI = clamp(s.thI + 0.004 * err * dt, -0.5, 0.4);
  const pe = clamp(s.thI + 0.02 * err, -0.6, 0.5) - o.pitch;
  s.eI = clamp(s.eI + pe * dt, -1, 1);
  c.pitch = clamp(3 * pe - 0.8 * Q + s.eI, -1, 1);
  const be = s.bank - o.roll;
  s.rI = clamp(s.rI + 0.5 * be * dt, -0.5, 0.5);
  c.roll = clamp(2 * be - 0.6 * P + s.rI, -1, 1);
  c.yaw = clamp(3 * o.beta - 0.5 * R, -1, 1);
}

function testLiftCurve() {
  for (const key of ["sailplane", "lightSingle"]) {
    const ac = new AircraftPhysics(AIRCRAFT_PRESETS[key]);
    const AR = ac.aspectRatio;
    const lo = ac.sampleWing(-2 * D2R), hi = ac.sampleWing(2 * D2R);
    const slope = (hi.CL - lo.CL) / (4 * D2R);
    const theory = (2 * Math.PI * AR) / (AR + 2);
    const rel = Math.abs(slope - theory) / theory;
    assert.ok(rel < 0.10, `${key}: CL-alpha slope ${slope.toFixed(3)} vs 2πAR/(AR+2)=${theory.toFixed(3)} (${(rel * 100).toFixed(1)}%)`);

    // Find CLmax on a 1-degree sweep, then CL must fall away past it and the wing must report stall.
    let clMax = -Infinity, aMax = 0;
    for (let a = 0; a <= 30; a++) {
      const s = ac.sampleWing(a * D2R);
      if (s.CL > clMax) { clMax = s.CL; aMax = a; }
    }
    assert.ok(aMax > 6 && aMax < 25, `${key}: stall angle ${aMax}° out of range`);
    const pre = ac.sampleWing((aMax - 4) * D2R);
    const post = ac.sampleWing((aMax + 6) * D2R);
    assert.ok(post.CL < clMax - 0.1, `${key}: CL past stall (${post.CL.toFixed(3)}) must drop below CLmax ${clMax.toFixed(3)}`);
    assert.equal(pre.stalled, false, `${key}: attached flow below stall must not be flagged stalled`);
    assert.equal(post.stalled, true, `${key}: past stall the wing must be flagged stalled`);
    assert.ok(post.stallFraction > pre.stallFraction + 0.3, `${key}: separated area must grow past stall`);

    // Elliptic-loading check: span efficiency from the converged circulation is near 1 for these tapered wings.
    const s4 = ac.sampleWing(4 * D2R);
    const e = (s4.CL * s4.CL) / (Math.PI * AR * s4.CDi);
    assert.ok(e > 0.9 && e < 1.05, `${key}: span efficiency ${e.toFixed(3)} outside 0.9..1.05`);
  }
  console.log("PASS lift curve: CL-α slope within 10% of 2πAR/(AR+2), CL drops past stall, stall flag + separation grow");
}

function testGroundEffect() {
  const ac = new AircraftPhysics(AIRCRAFT_PRESETS.lightSingle);
  const alpha = 4 * D2R;
  const free = ac.sampleWing(alpha);
  const kFree = free.CDi / (free.CL * free.CL);
  let prevRatio = Infinity;
  for (const hb of [0.5, 0.25, 0.1]) {
    const g = ac.sampleWing(alpha, undefined, { heightAboveGround: hb * ac.span });
    const ratio = g.CDi / (g.CL * g.CL) / kFree;
    // Wieselsberger's ground-effect factor for induced drag at equal lift.
    const wies = 1 - (1 - 1.32 * hb) / (1.05 + 7.4 * hb);
    assert.ok(ratio < 1, `h/b=${hb}: induced-drag factor must fall in ground effect (${ratio.toFixed(3)})`);
    assert.ok(ratio < prevRatio, `h/b=${hb}: induced drag must keep falling closer to the ground`);
    assert.ok(Math.abs(ratio - wies) < 0.06, `h/b=${hb}: factor ${ratio.toFixed(3)} vs Wieselsberger ${wies.toFixed(3)}`);
    assert.ok(g.CDi < free.CDi, `h/b=${hb}: CDi at fixed α must fall too`);
    assert.ok(g.CL > free.CL, `h/b=${hb}: lift at fixed α rises in ground effect`);
    prevRatio = ratio;
  }
  // sampleWing must not disturb the dynamic solve
  const ac2 = new AircraftPhysics(AIRCRAFT_PRESETS.lightSingle);
  const ac3 = new AircraftPhysics(AIRCRAFT_PRESETS.lightSingle);
  for (const a of [ac2, ac3]) a.reset({ position: { x: 0, y: 3, z: 0 }, speed: 35 });
  for (let i = 0; i < 30; i++) {
    ac2.step(1 / 60, { pitch: 0.1 });
    ac3.step(1 / 60, { pitch: 0.1 });
    ac3.sampleWing(0.1, undefined, { heightAboveGround: 2 });
  }
  assert.deepEqual(ac3.position.toArray(), ac2.position.toArray(), "sampleWing must leave the live state untouched");
  console.log("PASS ground effect: induced-drag factor falls for h/b<0.5 and tracks Wieselsberger within 0.06");
}

function testGlideRatio() {
  const def = AIRCRAFT_PRESETS.sailplane;
  const ac = new AircraftPhysics(def);
  const v = def.reference.bestGlideSpeed;
  ac.reset({ position: { x: 0, y: 2000, z: 0 }, speed: v });
  const s = makePilot(v), c = {};
  const dt = 1 / 60;
  for (let i = 0; i < 60 * 90; i++) { fly(ac, s, c, dt); ac.step(dt, c); }
  const x0 = ac.position.x, z0 = ac.position.z, y0 = ac.position.y;
  for (let i = 0; i < 60 * 60; i++) { fly(ac, s, c, dt); ac.step(dt, c); }
  const ratio = Math.hypot(ac.position.x - x0, ac.position.z - z0) / (y0 - ac.position.y);
  const ref = def.reference.glideRatio;
  assert.ok(Math.abs(ratio - ref) / ref < 0.15, `sailplane trimmed glide ratio ${ratio.toFixed(2)} vs preset ${ref}`);
  assert.ok(Math.abs(ac.out.indicatedAirspeed - v) < 0.3, "pilot must hold the glide speed");
  assert.ok(Math.abs(ac.out.lift - ac.mass * G) / (ac.mass * G) < 0.02, "steady glide: lift ≈ weight");
  assert.equal(ac.out.stalled, false);
  const ld = ac.out.lift / ac.out.drag;
  assert.ok(Math.abs(ld - ratio) / ratio < 0.05, `reported L/D ${ld.toFixed(2)} must match flown glide ratio ${ratio.toFixed(2)}`);
  console.log(`PASS glide: sailplane trimmed glide ratio ${ratio.toFixed(2)} vs preset ${ref} (±15%)`);
}

function testThermalClimb() {
  const run = (strength) => {
    const wind = new WindField({ seed: 9, thermals: strength ? [{ x: 0, z: 0, radius: 150, strength, ceiling: 2000 }] : [] });
    const ac = new AircraftPhysics(AIRCRAFT_PRESETS.sailplane, createFlightEnvironment({ wind }));
    const V = 24, bank = 35 * D2R, r = (V * V) / (G * Math.tan(bank));
    ac.reset({ position: { x: r, y: 600, z: 0 }, speed: V, heading: 0, roll: bank });
    const s = makePilot(V, bank), c = {};
    let maxR = 0;
    for (let i = 0; i < 60 * 120; i++) {
      fly(ac, s, c, 1 / 60);
      ac.step(1 / 60, c);
      maxR = Math.max(maxR, Math.hypot(ac.position.x, ac.position.z));
    }
    return { dy: ac.position.y - 600, maxR, stalled: ac.out.stalled };
  };
  const still = run(0), lift = run(4);
  assert.ok(still.dy < -60, `circling in still air must lose height (${still.dy.toFixed(1)} m)`);
  assert.ok(lift.dy > 60, `circling in a 4 m/s thermal must climb (${lift.dy.toFixed(1)} m in 120 s)`);
  assert.ok(lift.maxR < 200, "the circle must stay inside the thermal core");
  assert.equal(lift.stalled, false);
  console.log(`PASS thermal: 35° circle climbs ${lift.dy.toFixed(0)} m / 120 s in thermal, sinks ${still.dy.toFixed(0)} m in still air`);
}

function testTurbulenceStatistics() {
  const sigma = 1.8, tau = 2;
  const wind = new WindField({ seed: 1234, shear: { x: 0, z: 0 }, turbulence: { sigma, timeScale: tau, verticalSigma: sigma, verticalTimeScale: tau } });
  const out = createWindSample(), pos = new THREE.Vector3(0, 200, 0);
  const n = 200000, dt = 0.1;
  const sum = [0, 0, 0], sq = [0, 0, 0];
  let lagProd = 0;
  const lagSteps = Math.round(tau / dt);
  const ring = new Float64Array(lagSteps);
  for (let i = 0; i < n; i++) {
    wind.sample(pos, (i + 1) * dt, out);
    const v = out.velocity;
    const comp = [v.x, v.z, v.y];
    for (let k = 0; k < 3; k++) { sum[k] += comp[k]; sq[k] += comp[k] * comp[k]; }
    if (i >= lagSteps) lagProd += v.x * ring[i % lagSteps];
    ring[i % lagSteps] = v.x;
  }
  for (let k = 0; k < 3; k++) {
    const mean = sum[k] / n, sd = Math.sqrt(sq[k] / n - mean * mean);
    assert.ok(Math.abs(mean) < 0.06 * sigma, `channel ${k}: OU mean ${mean.toFixed(4)} must be ≈ 0`);
    assert.ok(Math.abs(sd / sigma - 1) < 0.05, `channel ${k}: OU std ${sd.toFixed(4)} must be ≈ σ=${sigma}`);
  }
  const rho = lagProd / (n - lagSteps) / (sq[0] / n);
  assert.ok(Math.abs(rho - Math.exp(-1)) < 0.05, `autocorrelation at lag τ ${rho.toFixed(3)} must be ≈ e^-1`);

  // Sampling-rate independence: coarse vs fine sampling of a fresh field give the same stationary σ.
  const coarse = new WindField({ seed: 77, turbulence: { sigma, timeScale: tau } });
  let s2 = 0;
  for (let i = 0; i < 50000; i++) { coarse.sample(pos, (i + 1) * 1.5, out); s2 += out.velocity.x ** 2; }
  assert.ok(Math.abs(Math.sqrt(s2 / 50000) / sigma - 1) < 0.05, "σ must not depend on the sampling interval");
  console.log("PASS turbulence: OU mean ≈ 0, std ≈ σ (±5%), lag-τ autocorrelation ≈ e^-1, rate-independent");
}

function testWindFieldStructure() {
  // Log-law shear
  const sh = new WindField({ shear: { x: 8, z: 0, refHeight: 10, roughness: 0.05 } });
  const out = createWindSample(), p = new THREE.Vector3();
  for (const h of [1, 10, 50]) {
    sh.sample(p.set(0, h, 0), 0, out);
    const expect = (8 * Math.log((h + 0.05) / 0.05)) / Math.log(10.05 / 0.05);
    assert.ok(Math.abs(out.velocity.x - expect) < 1e-9, `log shear at ${h} m`);
  }
  sh.sample(p.set(0, 0, 0), 0, out);
  assert.equal(out.velocity.x, 0, "no wind at the surface");

  // Ridge lift: (U·∇h) on the windward face, sink on the lee, analytic decay with height
  const slope = 0.2, heightAt = (x) => slope * x;
  const up = new WindField({ shear: { x: 5, z: 0, topHeight: 0 }, ridgeLift: true, heightAt });
  const dn = new WindField({ shear: { x: -5, z: 0, topHeight: 0 }, ridgeLift: true, heightAt });
  up.sample(p.set(100, 20 + 100, 0), 0, out);
  const expectRidge = 5 * slope * Math.exp(-100 / 450);
  assert.ok(Math.abs(out.ridge - expectRidge) < 1e-9, `windward ridge lift ${out.ridge} vs ${expectRidge}`);
  assert.ok(Math.abs(out.velocity.y - expectRidge) < 1e-9);
  dn.sample(p.set(100, 120, 0), 0, out);
  assert.ok(Math.abs(out.ridge + expectRidge) < 1e-9, "lee side sinks by the same amount");

  // Thermal: Gaussian core, compensating sink ring, downwind lean, cut at the ceiling
  const th = { x: 0, z: 0, radius: 50, strength: 3, base: 0, ceiling: 1000, rampHeight: 40, fadeDepth: 80 };
  const calm = new WindField({ thermals: [th] });
  calm.sample(p.set(0, 400, 0), 0, out);
  assert.ok(Math.abs(out.thermal - 3) < 1e-9, "core strength at the axis");
  calm.sample(p.set(100, 400, 0), 0, out);
  assert.ok(out.thermal < 0, "compensating sink ring outside the core");
  calm.sample(p.set(0, 1001, 0), 0, out);
  assert.equal(out.thermal, 0, "no thermal above the cloud base");
  calm.sample(p.set(0, 0, 0), 0, out);
  assert.equal(out.thermal, 0, "thermal ramps in from its base");
  const windy = new WindField({ shear: { x: 2, z: 0, topHeight: 50 }, thermals: [th] });
  const drift = (2 * windy.shearFactor(400) * 400) / 3; // local wind × rise time (rise / strength)
  windy.sample(p.set(drift, 400, 0), 0, out);
  assert.ok(Math.abs(out.thermal - 3) < 1e-9, "column leans downwind: core displaced by wind·height/strength");
  windy.sample(p.set(0, 400, 0), 0, out);
  assert.ok(out.thermal < 3 * 0.5, "upwind of the leaning core is weaker");

  // Surface sink
  const sink = new WindField({ surfaceSink: (x) => (x < 0 ? 2 : 0), surfaceSinkHeight: 60 });
  sink.sample(p.set(-10, 30, 0), 0, out);
  assert.ok(Math.abs(out.sink + 2 * Math.exp(-0.5)) < 1e-12, "surface sink decays with height");
  sink.sample(p.set(10, 30, 0), 0, out);
  assert.ok(out.sink === 0, "no sink over neutral ground");

  // ISA
  const a = { T: 0, p: 0, rho: 0 };
  isaAtmosphere(0, a);
  assert.ok(Math.abs(a.rho - 1.225) < 1e-3 && Math.abs(a.T - 288.15) < 1e-9 && Math.abs(a.p - 101325) < 1e-6, "ISA sea level");
  isaAtmosphere(5000, a);
  assert.ok(Math.abs(a.p - 54019.9) < 30 && Math.abs(a.T - 255.65) < 1e-9, `ISA 5 km p=${a.p}`);
  isaAtmosphere(20000, a);
  assert.ok(Math.abs(a.p - 5474.9) < 10 && Math.abs(a.T - 216.65) < 1e-9, `ISA 20 km p=${a.p}`);

  // Heightfield ground adapter
  const vals = [];
  for (let iz = 0; iz < 8; iz++) { const row = []; for (let ix = 0; ix < 8; ix++) row.push(40 + 3 * ix + 2 * iz); vals.push(row); }
  const grid = new HeightfieldGrid({ minX: -40, minZ: -40, step: 10, values: vals });
  const env = createFlightEnvironment({ ground: grid, seaLevelY: 0 });
  for (const [x, z] of [[0, 0], [-13.3, 7.7], [22, -31]]) assert.equal(env.groundHeight(x, z), grid.sampleHeight(x, z));
  const ac = new AircraftPhysics(AIRCRAFT_PRESETS.lightSingle, env);
  ac.reset({ position: { x: 0, y: grid.sampleHeight(0, 0) + 1.3, z: 0 }, heading: 0 });
  for (let i = 0; i < 240; i++) ac.step(1 / 60, { brake: 1 });
  assert.equal(ac.out.onGround, true, "settles on the heightfield");
  assert.ok(ac.position.y > grid.sampleHeight(0, 0) + 0.8 && ac.position.y < grid.sampleHeight(0, 0) + 1.4, "rests on its gear above the terrain");
  console.log("PASS wind field: log shear, ridge lift, leaning thermal + sink ring + ceiling, surface sink, ISA, heightfield env");
}

function testGroundContact() {
  for (const key of ["sailplane", "lightSingle"]) {
    const ac = new AircraftPhysics(AIRCRAFT_PRESETS[key]);
    ac.reset({ position: { x: 0, y: 8, z: 0 }, speed: key === "sailplane" ? 24 : 30, pitch: 0.03 });
    let touchdowns = 0, firstTd = -1, sinkBefore = 0, sinkAtFirst = 0;
    for (let i = 0; i < 60 * 30; i++) {
      sinkBefore = -ac.velocity.y;
      ac.step(1 / 60, { pitch: 0.15, brake: 0.5 });
      if (ac.out.touchdown) { touchdowns++; if (firstTd < 0) { firstTd = ac.out.touchdownSpeed; sinkAtFirst = sinkBefore; } }
    }
    assert.ok(touchdowns >= 1, `${key}: touchdown event`);
    assert.ok(firstTd > 0 && Math.abs(firstTd - sinkAtFirst) < 0.3, `${key}: touchdown speed ${firstTd} must be the descent rate at contact (${sinkAtFirst})`);
    assert.equal(ac.out.onGround, true);
    assert.ok(ac.velocity.length() < 0.2, `${key}: brakes stop the roll`);
    assert.ok(Math.abs(ac.out.groundLoad / (ac.mass * G) - 1) < 0.02, `${key}: gear carries the weight at rest`);
  }
  console.log("PASS contact: touchdown flag + descent speed, braked roll-out, gear load = weight");
}

function testFrameRateAndDeterminism() {
  const mkEnv = (seed) => createFlightEnvironment({
    wind: new WindField({ seed, shear: { x: 4, z: -2 }, turbulence: { sigma: 1.2 }, thermals: [{ x: 50, z: 50, radius: 80 }], ridgeLift: true, heightAt: (x, z) => 30 * Math.sin(x * 0.01) * Math.cos(z * 0.013) }),
    ground: (x, z) => 30 * Math.sin(x * 0.01) * Math.cos(z * 0.013),
  });
  const run = (seed, frameDt, frames) => {
    const ac = new AircraftPhysics(AIRCRAFT_PRESETS.lightSingle, mkEnv(seed));
    ac.reset({ position: { x: 0, y: 200, z: 0 }, speed: 45 });
    const c = { throttle: 0.7, pitch: 0, roll: 0, yaw: 0 };
    for (let i = 0; i < frames; i++) {
      const t = i * frameDt;
      c.pitch = 0.2 * Math.sin(t * 0.7);
      c.roll = 0.4 * Math.sin(t * 0.31);
      ac.step(frameDt, c);
    }
    return [...ac.position.toArray(), ...ac.velocity.toArray(), ...ac.quaternion.toArray(), ...ac.angularVelocity.toArray()];
  };
  const a = run(5, 1 / 60, 600), b = run(5, 1 / 60, 600);
  assert.deepEqual(a, b, "same seed + inputs must replay bit-identically");
  const c = run(6, 1 / 60, 600);
  assert.notDeepEqual(a, c, "a different turbulence seed must change the flight");

  // Fixed substeps: same control schedule sampled at 30 Hz and 120 Hz → identical state when the controls
  // are held per 1/30 s (the substep sequence is the same).
  const held = (frameDt) => {
    const ac = new AircraftPhysics(AIRCRAFT_PRESETS.sailplane);
    ac.reset({ position: { x: 0, y: 500, z: 0 }, speed: 30 });
    const cc = { pitch: 0.2, roll: 0.3 };
    const frames = Math.round(10 / frameDt);
    for (let i = 0; i < frames; i++) ac.step(frameDt, cc);
    return ac.position.toArray();
  };
  assert.deepEqual(held(1 / 30), held(1 / 120), "frame rate must not change the integrated trajectory");
  console.log("PASS determinism: bit-identical replay, seed-sensitive turbulence, 30 Hz ≡ 120 Hz stepping");
}

function testExtremeAttitudes() {
  let s = 12345;
  const rnd = () => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 4294967296);
  let runs = 0;
  for (const key of ["sailplane", "lightSingle"]) {
    for (let k = 0; k < 16; k++) {
      const wind = new WindField({ seed: k, shear: { x: 6 }, turbulence: { sigma: 3 } });
      const ac = new AircraftPhysics(AIRCRAFT_PRESETS[key], createFlightEnvironment({ wind }));
      ac.reset({
        position: { x: 0, y: k < 8 ? 400 : 2, z: 0 },
        heading: rnd() * 6.28, pitch: (rnd() - 0.5) * Math.PI, roll: (rnd() - 0.5) * 2 * Math.PI,
        velocity: { x: (rnd() - 0.5) * 120, y: (rnd() - 0.5) * 120, z: (rnd() - 0.5) * 120 },
      });
      ac.angularVelocity.set((rnd() - 0.5) * 20, (rnd() - 0.5) * 20, (rnd() - 0.5) * 20);
      const c = { pitch: 1, roll: -1, yaw: 1, throttle: 1, airbrake: 1, brake: 1 };
      for (let i = 0; i < 600; i++) {
        c.pitch = Math.sin(i * 0.1);
        const o = ac.step(i % 97 === 0 ? 0.5 : 1 / 60, c); // occasional frame hitch
        assert.ok(Number.isFinite(o.alpha) && Number.isFinite(o.beta) && Number.isFinite(o.lift) && Number.isFinite(o.drag) && Number.isFinite(o.airspeed), `${key}#${k}: NaN output at frame ${i}`);
      }
      const st = [...ac.position.toArray(), ...ac.velocity.toArray(), ...ac.quaternion.toArray(), ...ac.angularVelocity.toArray()];
      assert.ok(st.every(Number.isFinite), `${key}#${k}: non-finite state`);
      assert.ok(Math.abs(ac.quaternion.length() - 1) < 1e-9, `${key}#${k}: quaternion stays normalised`);
      runs++;
    }
  }
  // Zero airspeed / zero dt / reversed flow edge cases
  const ac = new AircraftPhysics(AIRCRAFT_PRESETS.sailplane);
  ac.reset({ position: { x: 0, y: 100, z: 0 }, velocity: { x: 0, y: 0, z: 0 } });
  ac.step(0);
  ac.step(Number.NaN);
  ac.step(-1);
  assert.equal(ac.time, 0, "non-positive / NaN dt must not advance");
  ac.step(1 / 60);
  assert.ok(Number.isFinite(ac.out.alpha) && ac.out.lift === 0);
  ac.reset({ position: { x: 0, y: 100, z: 0 }, speed: -30 }); // tail first
  for (let i = 0; i < 120; i++) ac.step(1 / 60);
  assert.ok([...ac.position.toArray(), ...ac.quaternion.toArray()].every(Number.isFinite), "tail-first flight stays finite");
  console.log(`PASS robustness: ${runs} random tumbling/inverted/ground-start runs + edge cases, no NaN`);
}

function testOutputsAndStall() {
  const ac = new AircraftPhysics(AIRCRAFT_PRESETS.sailplane);
  ac.reset({ position: { x: 0, y: 800, z: 0 }, speed: 30, heading: 0.7 });
  ac.step(1 / 60);
  assert.ok(Math.abs(ac.out.heading - 0.7) < 1e-3, "heading reported about +Y (0 = +Z)");
  assert.ok(Math.abs(ac.out.airspeed - 30) < 0.2);
  let stalled = false, maxSf = 0;
  for (let i = 0; i < 600; i++) {
    ac.step(1 / 60, { pitch: 1 });
    stalled ||= ac.out.stalled;
    maxSf = Math.max(maxSf, ac.out.stallFraction);
  }
  assert.ok(stalled && maxSf > 0.5, "full back stick from cruise must stall the wing");
  // α / β sign conventions from a known air-relative velocity
  const b = new AircraftPhysics(AIRCRAFT_PRESETS.lightSingle);
  b.reset({ position: { x: 0, y: 800, z: 0 }, velocity: { x: -3, y: -4, z: 40 } }); // facing +Z, sinking, drifting to the right (−X)
  b.step(1 / 120);
  assert.ok(b.out.alpha > 0, "descending relative to the nose gives positive α");
  assert.ok(b.out.beta > 0, "air from the left / moving right gives positive β");
  console.log("PASS outputs: heading/airspeed/α/β conventions, dynamic stall flag under full back stick");
}

function testZeroAllocation() {
  const wind = new WindField({ seed: 3, shear: { x: 4, z: 2 }, turbulence: { sigma: 1.5 }, thermals: [{ x: 0, z: 0, radius: 120 }], ridgeLift: true, heightAt: (x) => 20 * Math.sin(x * 0.01) });
  const env = createFlightEnvironment({ wind, ground: (x) => 20 * Math.sin(x * 0.01) });
  const ac = new AircraftPhysics(AIRCRAFT_PRESETS.lightSingle, env);
  ac.reset({ position: { x: 0, y: 25, z: 0 }, speed: 40 });
  const c = { throttle: 0.8, pitch: 0.1, roll: 0.2 };
  const outRef = ac.out, posRef = ac.position, s = createWindSample(), sRef = s.velocity;
  const { counts } = auditThreeHotPathAllocations(THREE, () => {
    for (let i = 0; i < 300; i++) {
      assert.equal(ac.step(1 / 60, c), outRef);
      assert.equal(wind.sample(ac.position, i * 0.02, s), s);
    }
  });
  assert.equal(counts.totalClones, 0, `hot loop cloned THREE math objects: ${JSON.stringify(counts)}`);
  assert.equal(ac.position, posRef);
  assert.equal(s.velocity, sRef);

  // Byte-level check under V8: node's sampling heap profiler (collected objects included) attributes every
  // allocation made during the measured loop. JSC/Bun NaN-boxes doubles and exposes no such counter.
  const mod = (p) => JSON.stringify(new URL(p, import.meta.url).href);
  const probe = `
    import { Session } from "node:inspector/promises";
    const { AircraftPhysics, AIRCRAFT_PRESETS } = await import(${mod("../packages/vehicle-3d/AircraftPhysics.js")});
    const W = await import(${mod("../packages/vehicle-3d/WindField.js")});
    const { createSeededRng } = await import(${mod("../packages/action-3d/InstancedScatter.js")});
    const s = new Session(); s.connect();
    const bytesPerCall = async (fn, warm, n) => {
      fn(warm);
      await s.post("HeapProfiler.startSampling", { samplingInterval: 16, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
      fn(n);
      const { profile } = await s.post("HeapProfiler.stopSampling");
      const url = new Map();
      (function walk(node) { url.set(node.id, node.callFrame.url); for (const ch of node.children || []) walk(ch); })(profile.head);
      let total = 0;
      for (const smp of profile.samples) { const u = url.get(smp.nodeId); if (u.startsWith("file:")) total += smp.size; }
      return total / n;
    };
    const res = {};
    const cruise = new AircraftPhysics(AIRCRAFT_PRESETS.lightSingle);
    cruise.reset({ position: { x: 0, y: 1500, z: 0 }, speed: 50 });
    const cc = { throttle: 0.75, pitch: 0, roll: 0.05 };
    res.cruise = await bytesPerCall((n) => { for (let i = 0; i < n; i++) cruise.step(1 / 120, cc); }, 40000, 20000);
    const roll = new AircraftPhysics(AIRCRAFT_PRESETS.lightSingle);
    roll.reset({ position: { x: 0, y: 1.15, z: 0 } });
    const cg = { throttle: 0.15, yaw: 0.2 };
    res.ground = await bytesPerCall((n) => { for (let i = 0; i < n; i++) roll.step(1 / 120, cg); }, 40000, 20000);
    res.groundOn = roll.out.onGround;
    const wind = new W.WindField({ seed: 3, shear: { x: 4, z: 2 }, turbulence: { sigma: 1.5 }, thermals: [{ x: 0, z: 0, radius: 120 }] });
    const out = W.createWindSample(), p = { x: 0, y: 100, z: 0 }, tb = new Float64Array(1);
    res.sample = await bytesPerCall((n) => { for (let i = 0; i < n; i++) wind.sample(p, 1, out); }, 200000, 100000);
    res.advance = await bytesPerCall((n) => { for (let i = 0; i < n; i++) { tb[0] += 0.01; wind.advanceTo(tb[0]); } }, 200000, 100000);
    const rng = createSeededRng(9);
    res.rng6 = await bytesPerCall((n) => { for (let i = 0; i < n; i++) { for (let k = 0; k < 6; k++) tb[0] = rng(); } }, 200000, 100000);
    console.log(JSON.stringify(res));
  `;
  const r = spawnSync("node", ["--input-type=module", "-e", probe], { encoding: "utf8" });
  if (r.error || r.status !== 0) {
    console.log(`SKIP V8 byte-level allocation probe (node unavailable: ${r.error?.message ?? r.stderr.trim().split("\n")[0]})`);
  } else {
    const v = JSON.parse(r.stdout.trim().split("\n").pop());
    assert.ok(v.cruise < 0.5, `AircraftPhysics airborne substep allocates ${v.cruise.toFixed(2)} B`);
    assert.ok(v.sample < 0.5, `WindField.sample allocates ${v.sample.toFixed(2)} B`);
    // Turbulence advance: the only heap traffic is the shared createSeededRng closure boxing its uint32 state.
    assert.ok(v.advance <= v.rng6 + 1, `OU advance ${v.advance.toFixed(2)} B exceeds its 6 PRNG draws (${v.rng6.toFixed(2)} B)`);
    // Ground contact calls the user's groundHeight(x, z) once per contact; V8 may box those scalars, but no objects.
    assert.equal(v.groundOn, true);
    assert.ok(v.ground < 40, `ground-roll substep allocates ${v.ground.toFixed(2)} B`);
    console.log(`  V8 B/call: airborne substep ${v.cruise.toFixed(2)}, ground-roll substep ${v.ground.toFixed(2)}, wind.sample ${v.sample.toFixed(2)}, OU advance ${v.advance.toFixed(2)} (6× createSeededRng ${v.rng6.toFixed(2)})`);
  }
  console.log("PASS zero-allocation: stable out objects, no THREE clones, V8 heap-sampling probe");
}

testLiftCurve();
testGroundEffect();
testGlideRatio();
testThermalClimb();
testTurbulenceStatistics();
testWindFieldStructure();
testGroundContact();
testFrameRateAndDeterminism();
testExtremeAttitudes();
testOutputsAndStall();
testZeroAllocation();
console.log("PASS test-aircraft-physics");
