/*
 * unity-particles.js — a small Unity Shuriken (ParticleSystem) emulator for the bosses' effects.
 *
 * Data: particle sets, one generated file per boss or effect (e.g. bosses/last-judge/last-judge-particles.js), each
 * written by scripts/build_particles.py from an extractor manifest:
 *   ((opts && opts.initialSets) || (window.ThreeA && window.ThreeA.particleSets) = (opts && opts.initialSets) || (window.ThreeA && window.ThreeA.particleSets) || []).push({ name, textures, nodes, systems });
 * Sets are registered at runtime (addSet) and can be removed again (removeSet): a boss module's set comes and goes
 * with its asset group. Texture indices are global and append-only (a set's renderer indices are offset by the
 * textures registered before it; a removed set's slots stay empty), so the other sets' emitters are untouched. Two
 * registered sets may define the same system / node path (a boss's set is added before the previous boss's is
 * removed): the most recently added set wins, and removing it restores the previous definition. Paths below
 * (play / playTree / anchor) address the registered systems.
 *
 * API
 *   ThreeA.Particles2D.init({ loadImage })
 *       Registers every set already in (opts && opts.initialSets) || (window.ThreeA && window.ThreeA.particleSets) (the page's static sets) with loadImage(pngUrl)
 *       (the game's loader: requests the .webp copy); loadImage stays the default loader of later addSet calls.
 *       Call once at startup.
 *   ThreeA.Particles2D.addSet(set, { loadImage } = {}) -> boolean
 *       Registers one set (false if a set of that name is registered already); its textures go through
 *       loadImage (default: init's), e.g. a boss asset group's lazy image(pngUrl).
 *   ThreeA.Particles2D.removeSet(name) -> boolean
 *       Unregisters a set: its emitters are cleared (by system identity), its definitions dropped (paths it won fall
 *       back to the previous set still defining them), transform chains / tinted copies released and its texture
 *       images released from this module.
 *   ThreeA.Particles2D.hasSet(name) -> boolean;  ThreeA.Particles2D.setNames() -> [name]
 *   ThreeA.Particles2D.play(path, root) -> Emitter | null
 *       Plays one system, e.g. 'Last Judge Flame Wave/Flame'. Unknown path -> null (warned once).
 *   ThreeA.Particles2D.playTree(prefix, root, { onlyPlayOnAwake = true } = {}) -> Group
 *       Plays every system whose path === prefix or starts with prefix + '/', in data order. With
 *       onlyPlayOnAwake (= activating a GameObject in Unity) systems whose playOnAwake is off are skipped; pass
 *       false to emulate ParticleSystem.Play(withChildren).
 *   ThreeA.Particles2D.update(dt)            dt in seconds (clamped to 0.1).
 *   ThreeA.Particles2D.draw(ctx, layer, camX, camY = 0) layer 'world' | 'over'. The caller has already
 *       applied ctx.translate(-camX, -camY) (+ camera shake); systems at world z != 0 get the camera parallax
 *       p = 38.1 / (38.1 + z): screen = (camX + 720 + (x - camX - 720) * p, camY + 405 + (y - camY - 405) * p),
 *       size * p.
 *   ThreeA.Particles2D.clear()   removes every emitter and particle.
 *   ThreeA.Particles2D.count()   live particles.
 *
 *   root: { x, y, scaleX = 1, scaleY = 1, rotation = 0, anchor, layer = 'world', follow, floorY }
 *     anchor   hierarchy path whose CURRENT world transform x/y/scale/rotation describe. Default: the system's
 *              group root (a set's scene anchor, e.g. 'Boss Scene/Last Judge', or the prefab root, e.g.
 *              'Last Judge Flame Wave', 'Corpse Last Judge', 'Gas Explosion Recycle M'). The local transforms
 *              (position, full 3D rotation, scale incl. negative scales) from the system up to, excluding, the
 *              anchor are composed from the set's nodes.
 *     x, y     anchor world position, game px (y down). 1 Unity unit = 48 px at the z = 0 play plane.
 *     scaleX/Y anchor world scale in Unity terms (the Judge is (-1, 1) facing right; a pool spawn with Euler
 *              (0, 0, 180) is rotation PI or scale (-1, -1); Euler (180, 0, 180) is scale (-1, 1)).
 *     rotation anchor world rotation, radians, Unity convention (counter-clockwise in a y-up world).
 *     layer    draw layer the emitter belongs to.
 *     follow() optional, polled every update; returns { x, y, scaleX, scaleY, rotation } (any subset) so the
 *              emitter (and Local-space particles) move with a moving anchor. Returning null keeps the last one.
 *     floorY   optional floor height in game px: systems with a World CollisionModule (rocks) bounce on it.
 *   Emitter / Group: { stop(), clear(), get alive() } — stop = stop emitting, live particles finish;
 *     clear = remove now; alive = still emitting or has particles.
 *   emitter.path       the system's hierarchy path.
 *   emitter.overrides  plain object read every update (what an Animator writes into the Shuriken modules);
 *                      missing / null keys = serialized values:
 *       rateOverTime  number, particles/s; replaces EmissionModule.rateOverTime (also when it is 0 or the
 *                     EmissionModule is disabled). Bursts and rateOverDistance are unaffected.
 *       startSpeed    [min, max] constants (u/s), random between them per particle; replaces startSpeed.
 *       shapeArc      degrees; replaces ShapeModule.arc.value (Cone / Circle / Donut arcs).
 *     e.g. em.overrides.rateOverTime = 3000; em.overrides.startSpeed = [30, 40]; delete em.overrides.rateOverTime;
 *   group.emitters     array of { path, emitter } in data order (playTree), e.g.
 *     group.emitters.find((x) => x.path.endsWith('/ember_burst')).emitter.overrides.rateOverTime = 500;
 *
 * Emulated (Unity semantics, 2D side view; z only drives parallax and is simulated in 3D):
 *   main: duration, looping, startDelay, prewarm, simulationSpeed, startLifetime, startSpeed, startSize (+ size3D
 *     X/Y), startRotation + randomizeRotationDirection (flips start rotation and spin), startColor (Color,
 *     TwoColors, Gradient, TwoGradients, RandomColor; evaluated at normalized system time), gravityModifier
 *     (9.81 u/s^2 per unit, world -Y), maxParticles, simulationSpace Local/World, scalingMode (Shape: transform
 *     scale only moves/shapes the emission; Hierarchy/Local also scale size and speed).
 *   emission: rateOverTime (constant/curve/two constants), rateOverDistance, bursts (time/count/cycles/interval/
 *     probability); sub-frame emission times and emitter-position interpolation for moving emitters.
 *   shape: Sphere/Hemisphere (+shells), Cone/ConeShell/ConeVolume(+Shell), Box/BoxShell/BoxEdge, Circle/CircleEdge,
 *     SingleSidedEdge, Donut, Rectangle; arc/radius modes Random/Loop/PingPong/BurstSpread with spread and speed;
 *     radiusThickness; shape position/rotation/scale; randomDirection/sphericalDirection/randomPosition amounts;
 *     alignToDirection. Mesh/Sprite shapes emit from the origin in a random direction (approximation).
 *   velocityOverLifetime (local/world, radial, speedModifier), limitVelocityOverLifetime (magnitude or separate
 *     axes, dampen per 1/60 s like game.js, drag), forceOverLifetime (local/world, randomizePerFrame),
 *     inheritVelocity (Initial; Current treated as Initial), colorOverLifetime, sizeOverLifetime (separate axes),
 *     rotationOverLifetime, rotationBySpeed, textureSheetAnimation (whole sheet / single row, rowMode Custom or
 *     Random, frameOverTime, startFrame as a 0..1 fraction, cycles, timeMode Lifetime/Speed/FPS),
 *     World collisions against root.floorY (bounce, dampen, lifetimeLoss, radiusScale, minKillSpeed).
 *   renderer: Billboard; Stretch (velocity aligned, length = size * lengthScale + speed * velocityScale, texture
 *     top = direction of travel); Horizontal/Vertical/Mesh drawn as billboards; material texture, blend
 *     (Additive (Soft) = 'screen', Additive = 'lighter', Multiply = 'multiply', else alpha), material tint
 *     (Sprites _Color, legacy particles 2 * _TintColor), pivot, flip, min/maxParticleSize (fraction of the
 *     810 px view height, billboards only), sortingLayer (Default < Over) / sortingOrder / depth ordering.
 * Skipped: noise (unused by these systems), orbital velocity, sub emitters, trails, lights, 3D start rotation
 *   X/Y, renderAlignment other than View. Local-space axes include a mirrored anchor's reflection (Unity keeps
 *   transform.rotation unmirrored) so asymmetric local velocities flip with the Judge's facing.
 */
(function () {
  'use strict';

  const PPU = 48;
  const CAM_Z = 38.1;
  const VIEW_W = 1440;
  const VIEW_H = 810;
  const GRAVITY = 9.81;
  const MAX_LIVE = 3000;      // soft global cap; past it each emitter keeps at most its fair share
  const MAX_LIVE_HARD = 4000; // absolute global cap
  const TINT_CACHE_MAX = 512;
  const DAMPEN_FPS = 60; // game.js convention: dampen removes that fraction of the excess every 1/60 s
  const LAYER_RANK = { Default: 0, Over: 1 };

  // Registered sets: name -> { texBase, texCount, systems: [path], nodes: [path], compiled: Set of its systems }.
  // Several sets may define the same path (a boss set is added before the previous boss's is removed): each path
  // keeps a stack of { set, value } in registration order, the most recent set wins (`nodes` / `compiled` hold the
  // winners), and removeSet restores the previous definition of a path that is still registered.
  const sets = new Map();
  const nodes = Object.create(null);
  const nodeStack = new Map();
  const systemStack = new Map();
  let images = [];
  let defaultLoadImage = null;
  const compiled = new Map();
  const chainCache = new Map();
  const warned = new Set();
  let emitters = [];
  const drawList = [];
  const pool = [];
  let live = 0;
  let emitterSeq = 0;
  let activeEmitters = 1;

  // ------------------------------------------------------------------ curves & gradients
  function compileCurve(c) {
    if (c === undefined || c === null) return null;
    if (typeof c === 'number') return { m: 0, v: c };
    if (c[0] === 3) return { m: 3, a: c[1], b: c[2] };
    if (c[0] === 1) return { m: 1, mult: c[1], k1: Float64Array.from(c[2]) };
    return { m: 2, mult: c[1], k0: Float64Array.from(c[2]), k1: Float64Array.from(c[3]) };
  }

  function hermite(k, t) {
    const n = k.length;
    if (n === 0) return 0;
    if (t <= k[0] || n === 4) return k[1];
    if (t >= k[n - 4]) return k[n - 3];
    let i = 0;
    while (i + 4 < n - 4 && t >= k[i + 4]) i += 4;
    const t0 = k[i], v0 = k[i + 1], o0 = k[i + 3];
    const t1 = k[i + 4], v1 = k[i + 5], i1 = k[i + 6];
    const d = t1 - t0;
    if (d <= 0) return v1;
    if (Math.abs(o0) >= 1e8 || Math.abs(i1) >= 1e8) return v0; // stepped key
    const s = (t - t0) / d;
    const s2 = s * s;
    const s3 = s2 * s;
    return (2 * s3 - 3 * s2 + 1) * v0 + (s3 - 2 * s2 + s) * d * o0 + (-2 * s3 + 3 * s2) * v1 + (s3 - s2) * d * i1;
  }

  // t: normalized time (0..1), r: per-particle random (0..1) for the two-value modes.
  function ev(c, t, r) {
    switch (c.m) {
      case 0: return c.v;
      case 3: return c.a + (c.b - c.a) * r;
      case 1: return hermite(c.k1, t) * c.mult;
      default: {
        const lo = hermite(c.k0, t);
        return (lo + (hermite(c.k1, t) - lo) * r) * c.mult;
      }
    }
  }

  function compileGradient(g) {
    return { fixed: g[0] === 1, c: Float64Array.from(g[1]), a: Float64Array.from(g[2]) };
  }

  function gradientAt(g, t, out, o) {
    const c = g.c;
    const n = c.length;
    if (n === 0) {
      out[o] = out[o + 1] = out[o + 2] = 1;
    } else if (t <= c[0] || n === 4) {
      out[o] = c[1]; out[o + 1] = c[2]; out[o + 2] = c[3];
    } else if (t >= c[n - 4]) {
      out[o] = c[n - 3]; out[o + 1] = c[n - 2]; out[o + 2] = c[n - 1];
    } else {
      let i = 0;
      while (i + 4 < n - 4 && t >= c[i + 4]) i += 4;
      if (g.fixed) {
        const j = t > c[i] ? i + 4 : i;
        out[o] = c[j + 1]; out[o + 1] = c[j + 2]; out[o + 2] = c[j + 3];
      } else {
        const f = (t - c[i]) / Math.max(1e-6, c[i + 4] - c[i]);
        out[o] = c[i + 1] + (c[i + 5] - c[i + 1]) * f;
        out[o + 1] = c[i + 2] + (c[i + 6] - c[i + 2]) * f;
        out[o + 2] = c[i + 3] + (c[i + 7] - c[i + 3]) * f;
      }
    }
    const a = g.a;
    const m = a.length;
    if (m === 0) out[o + 3] = 1;
    else if (t <= a[0] || m === 2) out[o + 3] = a[1];
    else if (t >= a[m - 2]) out[o + 3] = a[m - 1];
    else {
      let i = 0;
      while (i + 2 < m - 2 && t >= a[i + 2]) i += 2;
      if (g.fixed) out[o + 3] = t > a[i] ? a[i + 3] : a[i + 1];
      else out[o + 3] = a[i + 1] + (a[i + 3] - a[i + 1]) * (t - a[i]) / Math.max(1e-6, a[i + 2] - a[i]);
    }
  }

  function compileMinMaxGradient(c) {
    if (!c) return null;
    switch (c[0]) {
      case 0: return { m: 0, c0: Float64Array.from(c[1]) };
      case 1: return { m: 1, g0: compileGradient(c[1]) };
      case 2: return { m: 2, c0: Float64Array.from(c[1]), c1: Float64Array.from(c[2]) };
      case 3: return { m: 3, g0: compileGradient(c[1]), g1: compileGradient(c[2]) };
      default: return { m: 4, g0: compileGradient(c[1]) };
    }
  }

  const gradTmp = new Float64Array(8);
  function colorAt(mg, t, r, out) {
    switch (mg.m) {
      case 0: out[0] = mg.c0[0]; out[1] = mg.c0[1]; out[2] = mg.c0[2]; out[3] = mg.c0[3]; return;
      case 1: gradientAt(mg.g0, t, out, 0); return;
      case 2:
        for (let i = 0; i < 4; i++) out[i] = mg.c0[i] + (mg.c1[i] - mg.c0[i]) * r;
        return;
      case 3:
        gradientAt(mg.g0, t, gradTmp, 0);
        gradientAt(mg.g1, t, gradTmp, 4);
        for (let i = 0; i < 4; i++) out[i] = gradTmp[i] + (gradTmp[i + 4] - gradTmp[i]) * r;
        return;
      default: gradientAt(mg.g0, r, out, 0);
    }
  }

  // ------------------------------------------------------------------ 3x4 affine matrices (row-major)
  function mat() { return new Float64Array(12); }

  function setTRS(out, px, py, pz, qx, qy, qz, qw, sx, sy, sz) {
    const xx = qx * qx, yy = qy * qy, zz = qz * qz;
    const xy = qx * qy, xz = qx * qz, yz = qy * qz, wx = qw * qx, wy = qw * qy, wz = qw * qz;
    out[0] = (1 - 2 * (yy + zz)) * sx; out[1] = 2 * (xy - wz) * sy; out[2] = 2 * (xz + wy) * sz; out[3] = px;
    out[4] = 2 * (xy + wz) * sx; out[5] = (1 - 2 * (xx + zz)) * sy; out[6] = 2 * (yz - wx) * sz; out[7] = py;
    out[8] = 2 * (xz - wy) * sx; out[9] = 2 * (yz + wx) * sy; out[10] = (1 - 2 * (xx + yy)) * sz; out[11] = pz;
    return out;
  }

  // Unity Euler angles (degrees) -> quaternion, applied Z, then X, then Y.
  function eulerQuat(ex, ey, ez) {
    const hx = ex * Math.PI / 360, hy = ey * Math.PI / 360, hz = ez * Math.PI / 360;
    const cx = Math.cos(hx), sx = Math.sin(hx), cy = Math.cos(hy), sy = Math.sin(hy), cz = Math.cos(hz), sz = Math.sin(hz);
    // q = qy * qx * qz
    const ax = cy * sx, ay = sy * cx, az = -sy * sx, aw = cy * cx; // qy * qx
    return [ax * cz + ay * sz, ay * cz - ax * sz, aw * sz + az * cz, aw * cz - az * sz];
  }

  function mul(a, b, out) {
    const a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7];
    const a8 = a[8], a9 = a[9], a10 = a[10], a11 = a[11];
    const b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3], b4 = b[4], b5 = b[5], b6 = b[6], b7 = b[7];
    const b8 = b[8], b9 = b[9], b10 = b[10], b11 = b[11];
    out[0] = a0 * b0 + a1 * b4 + a2 * b8; out[1] = a0 * b1 + a1 * b5 + a2 * b9;
    out[2] = a0 * b2 + a1 * b6 + a2 * b10; out[3] = a0 * b3 + a1 * b7 + a2 * b11 + a3;
    out[4] = a4 * b0 + a5 * b4 + a6 * b8; out[5] = a4 * b1 + a5 * b5 + a6 * b9;
    out[6] = a4 * b2 + a5 * b6 + a6 * b10; out[7] = a4 * b3 + a5 * b7 + a6 * b11 + a7;
    out[8] = a8 * b0 + a9 * b4 + a10 * b8; out[9] = a8 * b1 + a9 * b5 + a10 * b9;
    out[10] = a8 * b2 + a9 * b6 + a10 * b10; out[11] = a8 * b3 + a9 * b7 + a10 * b11 + a11;
    return out;
  }

  // Rotation (+ reflection) frame of an affine matrix: orthonormalized columns, handedness kept.
  function orthoFrame(w, out) {
    let x0 = w[0], x1 = w[4], x2 = w[8];
    let l = Math.hypot(x0, x1, x2);
    if (l < 1e-9) { x0 = 1; x1 = 0; x2 = 0; } else { x0 /= l; x1 /= l; x2 /= l; }
    let y0 = w[1], y1 = w[5], y2 = w[9];
    const d = y0 * x0 + y1 * x1 + y2 * x2;
    y0 -= d * x0; y1 -= d * x1; y2 -= d * x2;
    l = Math.hypot(y0, y1, y2);
    if (l < 1e-9) {
      if (Math.abs(x2) < 0.9) { y0 = -x1 * 1; y1 = x0; y2 = 0; } else { y0 = 0; y1 = -x2; y2 = x1; }
      l = Math.hypot(y0, y1, y2);
    }
    y0 /= l; y1 /= l; y2 /= l;
    let z0 = x1 * y2 - x2 * y1, z1 = x2 * y0 - x0 * y2, z2 = x0 * y1 - x1 * y0;
    const det = w[0] * (w[5] * w[10] - w[6] * w[9]) - w[1] * (w[4] * w[10] - w[6] * w[8]) + w[2] * (w[4] * w[9] - w[5] * w[8]);
    if (det < 0) { z0 = -z0; z1 = -z1; z2 = -z2; }
    out[0] = x0; out[1] = y0; out[2] = z0; out[3] = w[3];
    out[4] = x1; out[5] = y1; out[6] = z1; out[7] = w[7];
    out[8] = x2; out[9] = y2; out[10] = z2; out[11] = w[11];
    return out;
  }

  // ------------------------------------------------------------------ data
  function compileSystem(path, d, texBase) {
    const s = {
      path, def: d, anchor: d.a, poa: !!d.poa, dur: Math.max(1e-4, d.dur), loop: !!d.loop,
      delay: compileCurve(d.delay || 0), prewarm: !!d.pre, speed: d.spd || 1, world: d.sim === 1,
      scaling: d.sc === undefined ? 2 : d.sc,
      life: compileCurve(d.life), v: compileCurve(d.v), s: compileCurve(d.s), sy: compileCurve(d.sy),
      rot: compileCurve(d.rot || 0), rrd: d.rrd || 0, g: compileCurve(d.g || 0), max: d.max || 1000,
      c: compileMinMaxGradient(d.c),
      rate: null, dist: null, bursts: [],
      sh: d.sh || null, shapeMat: null, arcSpeed: null, radSpeed: null,
      vel: null, lim: null, force: null, iv: null, col: compileMinMaxGradient(d.col), szx: null, szy: null,
      rol: compileCurve(d.rol || 0), rbs: null, uv: null, coll: null, r: null
    };
    if (d.em) {
      s.rate = d.em.r !== undefined ? compileCurve(d.em.r) : null;
      s.dist = d.em.d !== undefined ? compileCurve(d.em.d) : null;
      for (const b of d.em.b || []) {
        s.bursts.push({ time: b[0], count: compileCurve(b[1]), cycles: b[2], interval: Math.max(0.01, b[3]), prob: b[4] });
      }
    }
    if (s.sh) {
      const sh = s.sh;
      const p = sh.pos || [0, 0, 0];
      const e = sh.rot || [0, 0, 0];
      const sc = sh.scl || [1, 1, 1];
      const q = eulerQuat(e[0], e[1], e[2]);
      s.shapeMat = setTRS(mat(), p[0], p[1], p[2], q[0], q[1], q[2], q[3], sc[0], sc[1], sc[2]);
      if (sh.arc && sh.arc.s !== undefined) s.arcSpeed = compileCurve(sh.arc.s);
      if (sh.r && sh.r.s !== undefined) s.radSpeed = compileCurve(sh.r.s);
    } else {
      s.shapeMat = setTRS(mat(), 0, 0, 0, 0, 0, 0, 1, 1, 1, 1);
    }
    if (d.vel) {
      const v = d.vel;
      s.vel = {
        x: v.x !== undefined ? compileCurve(v.x) : null, y: v.y !== undefined ? compileCurve(v.y) : null,
        z: v.z !== undefined ? compileCurve(v.z) : null, w: !!v.w,
        rad: v.rad !== undefined ? compileCurve(v.rad) : null, sm: v.sm !== undefined ? compileCurve(v.sm) : null
      };
    }
    if (d.lim) {
      const l = d.lim;
      s.lim = {
        d: l.d, m: l.m !== undefined ? compileCurve(l.m) : null,
        x: l.x !== undefined ? compileCurve(l.x) : null, y: l.y !== undefined ? compileCurve(l.y) : null,
        z: l.z !== undefined ? compileCurve(l.z) : null, w: !!l.w,
        drag: l.drag !== undefined ? compileCurve(l.drag) : null, ds: !!l.ds, dv: !!l.dv
      };
    }
    if (d.f) {
      s.force = {
        x: d.f.x !== undefined ? compileCurve(d.f.x) : null, y: d.f.y !== undefined ? compileCurve(d.f.y) : null,
        z: d.f.z !== undefined ? compileCurve(d.f.z) : null, w: !!d.f.w, rnd: !!d.f.rnd
      };
    }
    if (d.iv) s.iv = { m: d.iv.m, c: compileCurve(d.iv.c) };
    if (d.sz) {
      s.szx = compileCurve(d.sz.x);
      s.szy = d.sz.y !== undefined ? compileCurve(d.sz.y) : null;
    }
    if (d.rbs) s.rbs = { c: compileCurve(d.rbs.c), lo: d.rbs.r[0], hi: d.rbs.r[1] };
    if (d.uv) {
      const u = d.uv;
      s.uv = {
        tx: u.tx, ty: u.ty, whole: u.an !== 1, rm: u.rm || 0, row: u.row || 0, tm: u.tm || 0, fps: u.fps || 30,
        sr: u.sr || [0, 1], fot: compileCurve(u.fot), sf: compileCurve(u.sf || 0), cy: u.cy || 1,
        fu: u.fu || 0, fv: u.fv || 0
      };
      s.uv.frames = s.uv.whole ? u.tx * u.ty : u.tx;
    }
    if (d.col2d) {
      s.coll = { b: compileCurve(d.col2d.b), d: compileCurve(d.col2d.d), l: compileCurve(d.col2d.l), rs: d.col2d.rs, mk: d.col2d.mk || 0 };
    }
    const r = d.r || { m: 0, tex: -1 };
    s.r = {
      mode: r.m, tex: r.tex >= 0 ? r.tex + texBase : -1, blend: r.bl || 'source-over', tint: r.tint || null,
      ls: r.ls === undefined ? 1 : r.ls, vs: r.vs || 0, max: r.max === undefined ? 0.5 : r.max, min: r.min || 0,
      ord: r.ord || 0, rank: LAYER_RANK[r.lay || 'Default'] === undefined ? 0 : LAYER_RANK[r.lay || 'Default'],
      pvx: r.pv ? r.pv[0] : 0, pvy: r.pv ? r.pv[1] : 0, flx: r.fl ? r.fl[0] : 0, fly: r.fl ? r.fl[1] : 0,
      hidden: !!r.off || r.m === 5
    };
    return s;
  }

  function push(stack, path, setName, value) {
    const list = stack.get(path);
    if (list) list.push({ set: setName, value });
    else stack.set(path, [{ set: setName, value }]);
  }

  // Drop `setName`'s entry of a path; returns the path's new winner entry, or null when no set defines it any more.
  function pop(stack, path, setName) {
    const list = stack.get(path);
    const i = list.findIndex((x) => x.set === setName);
    if (i >= 0) list.splice(i, 1);
    if (!list.length) {
      stack.delete(path);
      return null;
    }
    return list[list.length - 1];
  }

  // Register one particle set: texture indices offset by the textures registered before it; its systems / nodes
  // win the lookups of their paths until it is removed (or a later set defines them too).
  function addSet(set, opts) {
    if (sets.has(set.name)) return false;
    const load = (opts && opts.loadImage) || defaultLoadImage;
    const texBase = images.length;
    for (const url of set.textures) images.push(load ? load(url) : null);
    for (const path of Object.keys(set.nodes)) {
      push(nodeStack, path, set.name, set.nodes[path]);
      nodes[path] = set.nodes[path];
    }
    const own = new Set();
    for (const path of Object.keys(set.systems)) {
      const sys = compileSystem(path, set.systems[path], texBase);
      own.add(sys);
      push(systemStack, path, set.name, sys);
      compiled.set(path, sys);
    }
    chainCache.clear(); // cached chains are keyed by path: a path may have a new winner
    sets.set(set.name, { texBase, texCount: set.textures.length, systems: Object.keys(set.systems),
                         nodes: Object.keys(set.nodes), compiled: own });
    return true;
  }

  // Unregister a set: its live emitters are cleared (by compiled-system identity: another set's emitters on the same
  // paths keep running), its entries dropped and each path it won restored to the previous registered definition.
  function removeSet(name) {
    const entry = sets.get(name);
    if (!entry) return false;
    emitters = emitters.filter((e) => {
      if (!entry.compiled.has(e.sys)) return true;
      e.clear();
      return false;
    });
    for (const path of entry.systems) {
      const top = pop(systemStack, path, name);
      if (top) compiled.set(path, top.value);
      else compiled.delete(path);
    }
    for (const path of entry.nodes) {
      const top = pop(nodeStack, path, name);
      if (top) nodes[path] = top.value;
      else delete nodes[path];
    }
    chainCache.clear();
    const texEnd = entry.texBase + entry.texCount;
    for (const key of [...tintCache.keys()]) {
      const tex = Math.floor(key / (256 * 32768));
      if (tex >= entry.texBase && tex < texEnd) tintCache.delete(key);
    }
    for (let i = entry.texBase; i < texEnd; i++) images[i] = null;
    sets.delete(name);
    return true;
  }

  // Local transform chain from the system up to (excluding) the anchor, and that chain times the shape matrix.
  function chainFor(sys, anchor) {
    const key = sys.path + '|' + anchor;
    let c = chainCache.get(key);
    if (c && c.sys === sys) return c;
    const chain = setTRS(mat(), 0, 0, 0, 0, 0, 0, 1, 1, 1, 1);
    const tmp = mat();
    const nodeMat = mat();
    let p = sys.path;
    let localScale = 1;
    while (p !== anchor) {
      const n = nodes[p];
      if (!n) return null;
      setTRS(nodeMat, n[0], n[1], n[2], n[3], n[4], n[5], n[6], n[7], n[8], n[9]);
      if (p === sys.path) localScale = (Math.abs(n[7]) + Math.abs(n[8])) / 2;
      mul(nodeMat, chain, tmp);
      chain.set(tmp);
      const cut = p.lastIndexOf('/');
      if (cut < 0) return null;
      p = p.slice(0, cut);
    }
    c = { sys, chain, shaped: mul(chain, sys.shapeMat, mat()), localScale };
    chainCache.set(key, c);
    return c;
  }

  // ------------------------------------------------------------------ particles
  function newParticle() {
    return {
      x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, tvx: 0, tvy: 0, tvz: 0,
      age: 0, life: 1, sx: 1, sy: 1, rot: 0, rsign: 1, cr: 1, cg: 1, cb: 1, ca: 1, grav: 0,
      row: 0, fx: 1, fy: 1, sf: 0, rS: 0, rR: 0, rV0: 0, rV1: 0, rV2: 0, rF0: 0, rF1: 0, rF2: 0, rC: 0, rL: 0, rU: 0
    };
  }

  function takeParticle() {
    return pool.length ? pool.pop() : newParticle();
  }

  // ------------------------------------------------------------------ emitter
  const shapeOut = new Float64Array(6); // px, py, pz, dx, dy, dz in shape space
  const colorTmp = new Float64Array(4);

  function randUnit(out, o) {
    const z = Math.random() * 2 - 1;
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(1 - z * z);
    out[o] = r * Math.cos(a); out[o + 1] = r * Math.sin(a); out[o + 2] = z;
  }

  function modeParam(param, phase, i, n) {
    let u;
    switch (param.m || 0) {
      case 1: u = phase - Math.floor(phase); break;
      case 2: { const q = phase - 2 * Math.floor(phase / 2); u = q < 1 ? q : 2 - q; break; }
      case 3: u = n > 0 ? i / n : 0; break;
      default: u = Math.random();
    }
    if (param.sp > 0) u = Math.floor(u / param.sp) * param.sp;
    return u;
  }

  function annulus(th) { // area-uniform normalized radius in [1 - th, 1]
    const inner = 1 - th;
    return Math.sqrt(inner * inner + (1 - inner * inner) * Math.random());
  }

  function sampleShape(sys, arcPhase, radPhase, i, n, arcDeg) {
    const sh = sys.sh;
    const o = shapeOut;
    o[0] = o[1] = o[2] = 0; o[3] = 0; o[4] = 0; o[5] = 1;
    if (!sh) return;
    const t = sh.t;
    const R = sh.r ? sh.r.v : 1;
    const th = sh.th === undefined ? 1 : sh.th;
    const radU = sh.r && sh.r.m ? modeParam(sh.r, radPhase, i, n) : -1;
    switch (t) {
      case 0: case 1: case 2: case 3: {
        randUnit(o, 3);
        if (t >= 2 && o[5] < 0) o[5] = -o[5];
        const shell = t === 1 || t === 3;
        const inner = 1 - th;
        const rr = shell ? 1 : (radU >= 0 ? radU : Math.cbrt(inner * inner * inner + (1 - inner * inner * inner) * Math.random()));
        o[0] = o[3] * R * rr; o[1] = o[4] * R * rr; o[2] = o[5] * R * rr;
        break;
      }
      case 4: case 7: case 8: case 9: {
        const phi = modeParam(sh.arc, arcPhase, i, n) * arcDeg * Math.PI / 180;
        const rho = t === 7 || t === 9 ? 1 : (radU >= 0 ? radU : annulus(th));
        const ang = Math.min(89.99, sh.ang || 0) * Math.PI / 180;
        const c = Math.cos(phi), s = Math.sin(phi);
        o[0] = c * rho * R; o[1] = s * rho * R; o[2] = 0;
        const tn = Math.tan(ang);
        let dx = c * rho * tn, dy = s * rho * tn, dz = 1;
        if (t === 8 || t === 9) {
          const along = (sh.len || 0) * Math.random();
          o[0] += dx * along; o[1] += dy * along; o[2] += along;
        }
        const l = Math.hypot(dx, dy, dz);
        o[3] = dx / l; o[4] = dy / l; o[5] = dz / l;
        break;
      }
      case 5: case 15: case 16: {
        if (t === 5) {
          o[0] = Math.random() - 0.5; o[1] = Math.random() - 0.5; o[2] = Math.random() - 0.5;
        } else {
          const axis = Math.floor(Math.random() * 3);
          const side = Math.random() < 0.5 ? -0.5 : 0.5;
          o[0] = Math.random() - 0.5; o[1] = Math.random() - 0.5; o[2] = Math.random() - 0.5;
          o[axis] = side;
          if (t === 16) {
            const other = (axis + 1 + Math.floor(Math.random() * 2)) % 3;
            o[other] = Math.random() < 0.5 ? -0.5 : 0.5;
          }
        }
        break;
      }
      case 10: case 11: {
        const phi = modeParam(sh.arc, arcPhase, i, n) * arcDeg * Math.PI / 180;
        const rho = t === 11 ? 1 : (radU >= 0 ? radU : annulus(th));
        const c = Math.cos(phi), s = Math.sin(phi);
        o[0] = c * rho * R; o[1] = s * rho * R; o[3] = c; o[4] = s; o[5] = 0;
        break;
      }
      case 12: {
        const u = radU >= 0 ? radU : Math.random();
        o[0] = (u * 2 - 1) * R; o[3] = 0; o[4] = 1; o[5] = 0;
        break;
      }
      case 17: {
        const phi = modeParam(sh.arc, arcPhase, i, n) * arcDeg * Math.PI / 180;
        const tube = Math.random() * Math.PI * 2;
        const tr = (sh.dr || 0) * annulus(th);
        const c = Math.cos(phi), s = Math.sin(phi);
        const ox = c * Math.cos(tube), oy = s * Math.cos(tube), oz = Math.sin(tube);
        o[0] = c * R + ox * tr; o[1] = s * R + oy * tr; o[2] = oz * tr;
        o[3] = ox; o[4] = oy; o[5] = oz;
        break;
      }
      case 18: {
        o[0] = Math.random() - 0.5; o[1] = Math.random() - 0.5;
        break;
      }
      default:
        randUnit(o, 3);
    }
    if (sh.rp) {
      const ux = o[3], uy = o[4], uz = o[5];
      randUnit(o, 3);
      const k = sh.rp * Math.cbrt(Math.random());
      o[0] += o[3] * k; o[1] += o[4] * k; o[2] += o[5] * k;
      o[3] = ux; o[4] = uy; o[5] = uz;
    }
    if (sh.sd) {
      const l = Math.hypot(o[0], o[1], o[2]);
      if (l > 1e-9) {
        o[3] += (o[0] / l - o[3]) * sh.sd; o[4] += (o[1] / l - o[4]) * sh.sd; o[5] += (o[2] / l - o[5]) * sh.sd;
      }
    }
    if (sh.rd) {
      const dx = o[3], dy = o[4], dz = o[5];
      randUnit(o, 3);
      o[3] = dx + (o[3] - dx) * sh.rd; o[4] = dy + (o[4] - dy) * sh.rd; o[5] = dz + (o[5] - dz) * sh.rd;
    }
  }

  class Emitter {
    constructor(sys, root, cached, group) {
      this.sys = sys;
      this.seq = emitterSeq++;
      this.layer = root.layer || 'world';
      this.follow = typeof root.follow === 'function' ? root.follow : null;
      this.floorY = typeof root.floorY === 'number' ? root.floorY : null;
      this.ax = 0; this.ay = 0; this.asx = 1; this.asy = 1; this.arot = 0;
      this.setAnchor(root);
      this.chain = cached.chain;
      this.shaped = cached.shaped;
      this.localScale = cached.localScale;
      this.A = mat(); this.W = mat(); this.WS = mat(); this.F = mat();
      this.particles = [];
      this.t = 0;
      this.delay = Math.max(0, ev(sys.delay, 0, Math.random()));
      this.st = 0; // system time (s) since the start delay
      this.emitting = true;
      this.dead = false;
      this.rateAcc = 0;
      this.distAcc = 0;
      this.arcPhase = 0;
      this.radPhase = 0;
      this.bNext = sys.bursts.map((b) => b.time);
      this.bDone = sys.bursts.map(() => 0);
      this.gx = 0; this.gy = -GRAVITY; this.gz = 0;
      this.ox = 0; this.oy = 0; this.oz = 0; // world origin this frame and last frame
      this.pox = 0; this.poy = 0; this.poz = 0;
      this.evx = 0; this.evy = 0; this.evz = 0;
      this.sizeScale = 1;
      this.depth = 0;
      this.frameDt = 0;
      this.overrides = {};
      this.path = sys.path;
      this.group = group || null;
      this.updateMatrices();
      this.pox = this.ox; this.poy = this.oy; this.poz = this.oz;
      if (sys.prewarm && sys.loop) {
        const step = 1 / 30;
        for (let tt = 0; tt < sys.dur; tt += step) this.step(step, true);
      }
    }

    setAnchor(r) {
      if (typeof r.x === 'number') this.ax = r.x / PPU;
      if (typeof r.y === 'number') this.ay = -r.y / PPU;
      if (typeof r.scaleX === 'number') this.asx = r.scaleX;
      if (typeof r.scaleY === 'number') this.asy = r.scaleY;
      if (typeof r.rotation === 'number') this.arot = r.rotation;
      if (typeof r.floorY === 'number') this.floorY = r.floorY;
      // Anchor world z (Unity units) for systems anchored at a node off the play plane.
      if (typeof r.z === 'number') this.az = r.z;
    }

    updateMatrices() {
      const A = this.A;
      const c = Math.cos(this.arot), s = Math.sin(this.arot);
      A[0] = c * this.asx; A[1] = -s * this.asy; A[2] = 0; A[3] = this.ax;
      A[4] = s * this.asx; A[5] = c * this.asy; A[6] = 0; A[7] = this.ay;
      A[8] = 0; A[9] = 0; A[10] = 1; A[11] = this.az || 0;
      mul(A, this.chain, this.W);
      mul(A, this.shaped, this.WS);
      const F = orthoFrame(this.W, this.F);
      this.ox = F[3]; this.oy = F[7]; this.oz = F[11];
      this.depth = F[11];
      const sc = this.sys.scaling;
      if (sc === 0) {
        const W = this.W;
        this.sizeScale = (Math.hypot(W[0], W[4], W[8]) + Math.hypot(W[1], W[5], W[9])) / 2;
      } else if (sc === 1) {
        this.sizeScale = this.localScale;
      } else {
        this.sizeScale = 1;
      }
      if (this.sys.world) {
        this.gx = 0; this.gy = -GRAVITY; this.gz = 0;
      } else { // world gravity in the local frame: F^T (0, -g, 0)
        this.gx = -GRAVITY * F[4]; this.gy = -GRAVITY * F[5]; this.gz = -GRAVITY * F[6];
      }
    }

    stop() { this.emitting = false; }

    clear() {
      for (const p of this.particles) pool.push(p);
      live -= this.particles.length;
      this.particles.length = 0;
      this.emitting = false;
      this.dead = true;
    }

    get alive() { return !this.dead && (this.emitting || this.particles.length > 0); }

    // Simulation-space vector -> world, written into out[o..o+2].
    toWorldVec(x, y, z, out, o) {
      if (this.sys.world) { out[o] = x; out[o + 1] = y; out[o + 2] = z; return; }
      const F = this.F;
      out[o] = F[0] * x + F[1] * y + F[2] * z;
      out[o + 1] = F[4] * x + F[5] * y + F[6] * z;
      out[o + 2] = F[8] * x + F[9] * y + F[10] * z;
    }

    step(dt, prewarm) {
      const sys = this.sys;
      if (!prewarm && this.follow) {
        const r = this.follow();
        if (r) {
          this.setAnchor(r);
          this.updateMatrices();
        }
      }
      dt *= sys.speed;
      this.frameDt = dt;
      if (dt > 0) {
        this.evx = (this.ox - this.pox) / dt; this.evy = (this.oy - this.poy) / dt; this.evz = (this.oz - this.poz) / dt;
      }
      this.updateParticles(dt);
      if (this.emitting) this.emit(dt);
      this.pox = this.ox; this.poy = this.oy; this.poz = this.oz;
      if (!this.emitting && this.particles.length === 0) this.dead = true;
    }

    emit(dt) {
      const sys = this.sys;
      const t0 = this.t;
      this.t += dt;
      if (this.t <= this.delay) return;
      let a = Math.max(0, t0 - this.delay); // frame start in system time
      const frameStart = t0 - this.delay;   // may be negative on the first frame
      let b = this.t - this.delay;
      // rate over distance: once per frame, spread over the frame
      if (sys.dist) {
        const moved = Math.hypot(this.ox - this.pox, this.oy - this.poy, this.oz - this.poz);
        this.distAcc += ev(sys.dist, Math.min(1, this.st / sys.dur), Math.random()) * moved;
        const n = Math.floor(this.distAcc);
        this.distAcc -= n;
        for (let i = 0; i < n; i++) this.spawn((i + 1) / n, this.st, i, n);
      }
      let cycleBase = this.st - (this.st % sys.dur);
      let localA = this.st - cycleBase;
      if (!sys.loop && this.st >= sys.dur) { this.emitting = false; return; }
      let remaining = b - a;
      while (remaining > 1e-9) {
        const segEnd = Math.min(sys.dur, localA + remaining);
        this.emitRange(localA, segEnd, frameStart, dt, cycleBase);
        const used = segEnd - localA;
        remaining -= used;
        this.st += used;
        if (segEnd >= sys.dur - 1e-9) {
          if (!sys.loop) { this.emitting = false; return; }
          cycleBase += sys.dur;
          localA = 0;
          for (let j = 0; j < sys.bursts.length; j++) { this.bNext[j] = sys.bursts[j].time; this.bDone[j] = 0; }
        } else {
          localA = segEnd;
        }
      }
      void a;
    }

    emitRange(a, b, frameStart, dt, cycleBase) {
      const sys = this.sys;
      const dur = sys.dur;
      const seg = b - a;
      const arcSpeed = sys.arcSpeed ? ev(sys.arcSpeed, a / dur, Math.random()) : 0;
      const radSpeed = sys.radSpeed ? ev(sys.radSpeed, a / dur, Math.random()) : 0;
      const arc0 = this.arcPhase, rad0 = this.radPhase;
      // bursts
      for (let j = 0; j < sys.bursts.length; j++) {
        const bu = sys.bursts[j];
        while ((bu.cycles === 0 || this.bDone[j] < bu.cycles) && this.bNext[j] >= a - 1e-9 && this.bNext[j] < b + (b >= dur - 1e-9 ? 1e-9 : 0)) {
          const te = this.bNext[j];
          if (Math.random() < bu.prob) {
            const n = Math.max(0, Math.round(ev(bu.count, te / dur, Math.random())));
            const frac = dt > 0 ? Math.min(1, Math.max(0, (cycleBase + te - frameStart) / dt)) : 1;
            this.arcPhase = arc0 + arcSpeed * (te - a);
            this.radPhase = rad0 + radSpeed * (te - a);
            for (let i = 0; i < n; i++) this.spawn(frac, te, i, n);
          }
          this.bDone[j]++;
          this.bNext[j] += bu.interval;
        }
      }
      // rate over time
      const rateOverride = this.overrides.rateOverTime;
      const hasOverride = typeof rateOverride === 'number' && Number.isFinite(rateOverride);
      if (hasOverride || sys.rate) {
        const rate = hasOverride ? rateOverride : ev(sys.rate, (a + seg * 0.5) / dur, Math.random());
        this.rateAcc += Math.max(0, rate) * seg;
        const n = Math.floor(this.rateAcc);
        this.rateAcc -= n;
        for (let i = 0; i < n; i++) {
          const te = a + seg * (i + 1) / n;
          this.arcPhase = arc0 + arcSpeed * (te - a);
          this.radPhase = rad0 + radSpeed * (te - a);
          const frac = dt > 0 ? Math.min(1, Math.max(0, (cycleBase + te - frameStart) / dt)) : 1;
          this.spawn(frac, te, i, n);
        }
      }
      this.arcPhase = arc0 + arcSpeed * seg;
      this.radPhase = rad0 + radSpeed * seg;
    }

    // frac: position of the emission inside the current frame (0 = frame start, 1 = now).
    spawn(frac, te, i, n) {
      const sys = this.sys;
      if (this.particles.length >= sys.max) return;
      // Global cap: past MAX_LIVE an emitter may still emit up to its fair share, so a 3000/s system cannot
      // starve the others; the hard limit bounds the total.
      if (live >= MAX_LIVE && (live >= MAX_LIVE_HARD || this.particles.length >= MAX_LIVE / activeEmitters)) return;
      const tn = Math.min(1, te / sys.dur);
      const life = ev(sys.life, tn, Math.random());
      if (!(life > 0)) return;
      const ov = this.overrides;
      const arcDeg = typeof ov.shapeArc === 'number' ? ov.shapeArc : (sys.sh && sys.sh.arc ? sys.sh.arc.v : 360);
      sampleShape(sys, this.arcPhase, this.radPhase, i, n, arcDeg);
      const o = shapeOut;
      const M = this.WS;
      let wx = M[0] * o[0] + M[1] * o[1] + M[2] * o[2] + M[3];
      let wy = M[4] * o[0] + M[5] * o[1] + M[6] * o[2] + M[7];
      let wz = M[8] * o[0] + M[9] * o[1] + M[10] * o[2] + M[11];
      let dx = M[0] * o[3] + M[1] * o[4] + M[2] * o[5];
      let dy = M[4] * o[3] + M[5] * o[4] + M[6] * o[5];
      let dz = M[8] * o[3] + M[9] * o[4] + M[10] * o[5];
      const dl = Math.hypot(dx, dy, dz);
      if (dl > 1e-12) { dx /= dl; dy /= dl; dz /= dl; } else { dx = 0; dy = 0; dz = 1; }
      const sv = ov.startSpeed;
      const speed = (sv && sv.length === 2 ? sv[0] + (sv[1] - sv[0]) * Math.random() : ev(sys.v, tn, Math.random())) * this.sizeScale;
      let vx = dx * speed, vy = dy * speed, vz = dz * speed;
      if (sys.iv) {
        const k = ev(sys.iv.c, tn, Math.random());
        vx += this.evx * k; vy += this.evy * k; vz += this.evz * k;
      }
      const back = 1 - frac; // emitted `back * dt` seconds ago
      if (sys.world) {
        // the emitter moved during the frame: place the particle where the emitter was at emission time
        wx -= (this.ox - this.pox) * back; wy -= (this.oy - this.poy) * back; wz -= (this.oz - this.poz) * back;
      }
      const p = takeParticle();
      if (sys.world) {
        p.x = wx; p.y = wy; p.z = wz; p.vx = vx; p.vy = vy; p.vz = vz;
      } else {
        const F = this.F;
        const rx = wx - F[3], ry = wy - F[7], rz = wz - F[11];
        p.x = F[0] * rx + F[4] * ry + F[8] * rz;
        p.y = F[1] * rx + F[5] * ry + F[9] * rz;
        p.z = F[2] * rx + F[6] * ry + F[10] * rz;
        p.vx = F[0] * vx + F[4] * vy + F[8] * vz;
        p.vy = F[1] * vx + F[5] * vy + F[9] * vz;
        p.vz = F[2] * vx + F[6] * vy + F[10] * vz;
      }
      const age = back * this.frameDt;
      p.x += p.vx * age; p.y += p.vy * age; p.z += p.vz * age;
      p.tvx = p.vx; p.tvy = p.vy; p.tvz = p.vz;
      p.age = age;
      p.life = life;
      const rs = Math.random();
      p.sx = ev(sys.s, tn, rs) * this.sizeScale;
      p.sy = sys.sy ? ev(sys.sy, tn, Math.random()) * this.sizeScale : p.sx;
      p.rsign = Math.random() < sys.rrd ? -1 : 1;
      p.rot = ev(sys.rot, tn, Math.random()) * p.rsign;
      if (sys.sh && sys.sh.al) {
        // align to direction: billboard 'up' follows the emission direction on screen
        p.rot += Math.atan2(dx, dy);
      }
      colorAt(sys.c, tn, Math.random(), colorTmp);
      const tint = sys.r.tint;
      p.cr = colorTmp[0]; p.cg = colorTmp[1]; p.cb = colorTmp[2]; p.ca = colorTmp[3];
      if (tint) { p.cr *= tint[0]; p.cg *= tint[1]; p.cb *= tint[2]; p.ca *= tint[3]; }
      p.grav = ev(sys.g, tn, Math.random());
      p.fx = Math.random() < sys.r.flx ? -1 : 1;
      p.fy = Math.random() < sys.r.fly ? -1 : 1;
      const uv = sys.uv;
      if (uv) {
        if (uv.fu > 0 && Math.random() < uv.fu) p.fx = -p.fx;
        if (uv.fv > 0 && Math.random() < uv.fv) p.fy = -p.fy;
        p.row = uv.whole ? 0 : (uv.rm === 1 ? Math.floor(Math.random() * uv.ty) : Math.min(uv.ty - 1, uv.row));
        p.sf = ev(uv.sf, tn, Math.random());
      }
      p.rS = Math.random(); p.rR = Math.random(); p.rC = Math.random(); p.rL = Math.random(); p.rU = Math.random();
      p.rV0 = Math.random(); p.rV1 = Math.random(); p.rV2 = Math.random();
      p.rF0 = Math.random(); p.rF1 = Math.random(); p.rF2 = Math.random();
      this.particles.push(p);
      live++;
    }

    updateParticles(dt) {
      const sys = this.sys;
      const list = this.particles;
      const F = this.F;
      const world = sys.world;
      const vel = sys.vel, lim = sys.lim, force = sys.force, rbs = sys.rbs, coll = sys.coll;
      const damp = lim ? Math.pow(1 - lim.d, dt * DAMPEN_FPS) : 1;
      const rol = sys.rol;
      const floor = coll && world && this.floorY !== null ? -this.floorY / PPU : null;
      let j = 0;
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        p.age += dt;
        if (p.age >= p.life) { pool.push(p); live--; continue; }
        const nt = p.age / p.life;
        // gravity (world -Y)
        if (p.grav !== 0) {
          const g = p.grav * dt;
          p.vx += this.gx * g; p.vy += this.gy * g; p.vz += this.gz * g;
        }
        // force over lifetime
        if (force) {
          let fx = force.x ? ev(force.x, nt, force.rnd ? Math.random() : p.rF0) : 0;
          let fy = force.y ? ev(force.y, nt, force.rnd ? Math.random() : p.rF1) : 0;
          let fz = force.z ? ev(force.z, nt, force.rnd ? Math.random() : p.rF2) : 0;
          if (force.w !== world) {
            if (world) { // local force, world simulation
              const x = F[0] * fx + F[1] * fy + F[2] * fz, y = F[4] * fx + F[5] * fy + F[6] * fz, z = F[8] * fx + F[9] * fy + F[10] * fz;
              fx = x; fy = y; fz = z;
            } else { // world force, local simulation
              const x = F[0] * fx + F[4] * fy + F[8] * fz, y = F[1] * fx + F[5] * fy + F[9] * fz, z = F[2] * fx + F[6] * fy + F[10] * fz;
              fx = x; fy = y; fz = z;
            }
          }
          p.vx += fx * dt; p.vy += fy * dt; p.vz += fz * dt;
        }
        // limit velocity over lifetime
        if (lim) {
          if (lim.m) {
            const l = ev(lim.m, nt, p.rL);
            const sp = Math.hypot(p.vx, p.vy, p.vz);
            if (sp > l) {
              const k = (l + (sp - l) * damp) / sp;
              p.vx *= k; p.vy *= k; p.vz *= k;
            }
          } else {
            if (lim.x) { const l = ev(lim.x, nt, p.rL); const a = Math.abs(p.vx); if (a > l) p.vx = Math.sign(p.vx) * (l + (a - l) * damp); }
            if (lim.y) { const l = ev(lim.y, nt, p.rL); const a = Math.abs(p.vy); if (a > l) p.vy = Math.sign(p.vy) * (l + (a - l) * damp); }
            if (lim.z) { const l = ev(lim.z, nt, p.rL); const a = Math.abs(p.vz); if (a > l) p.vz = Math.sign(p.vz) * (l + (a - l) * damp); }
          }
          if (lim.drag) {
            let d = ev(lim.drag, nt, p.rL);
            if (lim.ds) d *= p.sx * p.sx * 0.25;
            if (lim.dv) d *= Math.hypot(p.vx, p.vy, p.vz);
            const k = Math.max(0, 1 - d * dt);
            p.vx *= k; p.vy *= k; p.vz *= k;
          }
        }
        // velocity over lifetime (animated, not accumulated)
        let tvx = p.vx, tvy = p.vy, tvz = p.vz;
        if (vel) {
          let ax = vel.x ? ev(vel.x, nt, p.rV0) : 0;
          let ay = vel.y ? ev(vel.y, nt, p.rV1) : 0;
          let az = vel.z ? ev(vel.z, nt, p.rV2) : 0;
          if (vel.w !== world) {
            if (world) {
              const x = F[0] * ax + F[1] * ay + F[2] * az, y = F[4] * ax + F[5] * ay + F[6] * az, z = F[8] * ax + F[9] * ay + F[10] * az;
              ax = x; ay = y; az = z;
            } else {
              const x = F[0] * ax + F[4] * ay + F[8] * az, y = F[1] * ax + F[5] * ay + F[9] * az, z = F[2] * ax + F[6] * ay + F[10] * az;
              ax = x; ay = y; az = z;
            }
          }
          if (vel.rad) {
            const rr = ev(vel.rad, nt, p.rV0);
            let rx = p.x, ry = p.y, rz = p.z;
            if (world) { rx -= this.ox; ry -= this.oy; rz -= this.oz; }
            const l = Math.hypot(rx, ry, rz);
            if (l > 1e-9) { ax += rx / l * rr; ay += ry / l * rr; az += rz / l * rr; }
          }
          tvx += ax; tvy += ay; tvz += az;
          if (vel.sm) {
            const k = ev(vel.sm, nt, p.rV0);
            tvx *= k; tvy *= k; tvz *= k;
          }
        }
        p.x += tvx * dt; p.y += tvy * dt; p.z += tvz * dt;
        p.tvx = tvx; p.tvy = tvy; p.tvz = tvz;
        // world collision with a horizontal floor
        if (floor !== null) {
          const radius = p.sx * 0.5 * coll.rs;
          if (p.y - radius < floor && p.vy < 0) {
            p.y = floor + radius;
            const bounce = ev(coll.b, nt, p.rC);
            const dampen = ev(coll.d, nt, p.rC);
            p.vy = -p.vy * bounce;
            p.vx *= 1 - dampen; p.vy *= 1 - dampen; p.vz *= 1 - dampen;
            p.life -= ev(coll.l, nt, p.rC) * p.life;
            if (Math.hypot(p.vx, p.vy, p.vz) < coll.mk || p.age >= p.life) { pool.push(p); live--; continue; }
          }
        }
        // rotation
        let spin = rol.m === 0 && rol.v === 0 ? 0 : ev(rol, nt, p.rR) * p.rsign;
        if (rbs) {
          const sp = Math.hypot(tvx, tvy, tvz);
          const u = rbs.hi > rbs.lo ? Math.min(1, Math.max(0, (sp - rbs.lo) / (rbs.hi - rbs.lo))) : 0;
          spin += ev(rbs.c, u, p.rR) * p.rsign;
        }
        p.rot += spin * dt;
        list[j++] = p;
      }
      list.length = j;
    }
  }

  class Group {
    constructor(list) { this.emitters = list; } // [{ path, emitter }]
    stop() { for (const x of this.emitters) x.emitter.stop(); }
    clear() { for (const x of this.emitters) x.emitter.clear(); }
    get alive() { return this.emitters.some((x) => x.emitter.alive); }
  }

  function warnOnce(msg) {
    if (warned.has(msg)) return;
    warned.add(msg);
    console.warn(`ThreeA.Particles2D: ${msg}`);
  }

  function play(path, root, group) {
    const sys = compiled.get(path);
    if (!sys) { warnOnce(`unknown particle system '${path}'`); return null; }
    root = root || {};
    let anchor = root.anchor || sys.anchor;
    let cached = (path === anchor || path.startsWith(anchor + '/')) ? chainFor(sys, anchor) : null;
    if (!cached) {
      if (anchor !== sys.anchor) warnOnce(`anchor '${anchor}' is not an ancestor of '${path}' within the exported chain; using '${sys.anchor}'`);
      anchor = sys.anchor;
      cached = chainFor(sys, anchor);
      if (!cached) { warnOnce(`no transform chain for '${path}'`); return null; }
    }
    const e = new Emitter(sys, root, cached, group);
    emitters.push(e);
    return e;
  }

  // ------------------------------------------------------------------ tinting
  const tintCache = new Map();
  let tintClock = 0;

  // Texture frame multiplied by an RGB colour (5 bits per channel), alpha kept (game.js tintedSprite recipe).
  function tinted(texIndex, img, cell, sx, sy, sw, sh, qr, qg, qb) {
    const key = ((texIndex * 256 + cell) * 32768) + ((qr << 10) | (qg << 5) | qb);
    let entry = tintCache.get(key);
    if (!entry) {
      if (tintCache.size >= TINT_CACHE_MAX) {
        let oldestKey = -1, oldest = Infinity;
        for (const [k, v] of tintCache) if (v.used < oldest) { oldest = v.used; oldestKey = k; }
        tintCache.delete(oldestKey);
      }
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(sw));
      canvas.height = Math.max(1, Math.round(sh));
      const c = canvas.getContext('2d');
      c.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      c.globalCompositeOperation = 'multiply';
      c.fillStyle = `rgb(${Math.round(qr * 255 / 31)},${Math.round(qg * 255 / 31)},${Math.round(qb * 255 / 31)})`;
      c.fillRect(0, 0, canvas.width, canvas.height);
      c.globalCompositeOperation = 'destination-in';
      c.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      entry = { canvas, used: 0 };
      tintCache.set(key, entry);
    }
    entry.used = tintClock;
    return entry.canvas;
  }

  // ------------------------------------------------------------------ public API
  function init(opts) {
    defaultLoadImage = (opts && opts.loadImage) || null;
    for (const set of (opts && opts.initialSets) || (window.ThreeA && window.ThreeA.particleSets) || []) addSet(set);
  }

  function playTree(prefix, root, opts) {
    const only = !opts || opts.onlyPlayOnAwake === undefined ? true : !!opts.onlyPlayOnAwake;
    const list = [];
    const group = new Group(list);
    for (const [path, sys] of compiled) {
      if (path !== prefix && !path.startsWith(prefix + '/')) continue;
      if (only && !sys.poa) continue;
      const e = play(path, root, group);
      if (e) list.push({ path, emitter: e });
    }
    if (!list.length) warnOnce(`playTree('${prefix}') matched no system${only ? ' with playOnAwake' : ''}`);
    return group;
  }

  function update(dt) {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.1);
    activeEmitters = Math.max(1, emitters.length);
    let j = 0;
    for (let i = 0; i < emitters.length; i++) {
      const e = emitters[i];
      if (!e.dead) e.step(dt, false);
      if (!e.dead) emitters[j++] = e;
    }
    emitters.length = j;
  }

  function compareEmitters(a, b) {
    const ra = a.sys.r, rb = b.sys.r;
    return (ra.rank - rb.rank) || (ra.ord - rb.ord) || (b.depth - a.depth) || (a.seq - b.seq);
  }

  const vTmp = new Float64Array(3);

  function draw(ctx, layer, camX, camY) {
    camX = camX || 0;
    camY = camY || 0;
    drawList.length = 0;
    for (const e of emitters) {
      if (e.layer === layer && e.particles.length && !e.sys.r.hidden) drawList.push(e);
    }
    if (!drawList.length) return;
    drawList.sort(compareEmitters);
    tintClock++;
    const base = ctx.getTransform();
    const ba = base.a, bb = base.b, bc = base.c, bd = base.d, be = base.e, bf = base.f;
    const prevAlpha = ctx.globalAlpha;
    const prevOp = ctx.globalCompositeOperation;
    const maxPx = VIEW_H;
    for (const e of drawList) {
      const sys = e.sys;
      const r = sys.r;
      const img = r.tex >= 0 ? images[r.tex] : null;
      const imgW = img ? img.naturalWidth || img.width : 0;
      const imgH = img ? img.naturalHeight || img.height : 0;
      if (!imgW || !imgH) continue;
      ctx.globalCompositeOperation = r.blend;
      const uv = sys.uv;
      const tx = uv ? uv.tx : 1, ty = uv ? uv.ty : 1;
      const cw = imgW / tx, ch = imgH / ty;
      const F = e.F;
      const world = sys.world;
      const stretch = r.mode === 1;
      for (const p of e.particles) {
        if (p.age < 0) continue;
        const nt = p.age / p.life;
        // colour
        let cr = p.cr, cg = p.cg, cb = p.cb, ca = p.ca;
        if (sys.col) {
          colorAt(sys.col, nt, p.rC, colorTmp);
          cr *= colorTmp[0]; cg *= colorTmp[1]; cb *= colorTmp[2]; ca *= colorTmp[3];
        }
        if (ca <= 0.002) continue;
        // world position
        let X, Y, Z;
        if (world) { X = p.x; Y = p.y; Z = p.z; } else {
          X = F[0] * p.x + F[1] * p.y + F[2] * p.z + F[3];
          Y = F[4] * p.x + F[5] * p.y + F[6] * p.z + F[7];
          Z = F[8] * p.x + F[9] * p.y + F[10] * p.z + F[11];
        }
        const denom = CAM_Z + Z;
        if (denom <= 0.5) continue;
        const par = CAM_Z / denom;
        const px = X * PPU, py = -Y * PPU;
        const sxp = camX + VIEW_W / 2 + (px - camX - VIEW_W / 2) * par;
        const syp = camY + VIEW_H / 2 + (py - camY - VIEW_H / 2) * par;
        // size
        let w = p.sx, h = p.sy;
        if (sys.szx) {
          const k = ev(sys.szx, nt, p.rS);
          w *= k;
          h *= sys.szy ? ev(sys.szy, nt, p.rS) : k;
        }
        w *= PPU * par; h *= PPU * par;
        let angle;
        if (stretch) {
          e.toWorldVec(p.tvx, p.tvy, p.tvz, vTmp, 0);
          const vx = vTmp[0], vy = vTmp[1], vz = vTmp[2];
          const sp = Math.hypot(vx, vy, vz);
          const base3 = h / (PPU * par) * r.ls;
          let lx, ly;
          if (sp > 1e-6) {
            const k = r.vs + base3 / sp; // stretch = v * velocityScale + v^ * size * lengthScale
            lx = vx * k; ly = vy * k;
            void vz;
          } else { lx = 0; ly = base3; }
          const len = Math.hypot(lx, ly) * PPU * par;
          if (len < 1e-3) continue;
          angle = Math.atan2(lx, ly);
          h = len;
        } else {
          angle = p.rot;
          const big = Math.max(w, h);
          if (r.max > 0 && big > r.max * maxPx) { const k = r.max * maxPx / big; w *= k; h *= k; }
          if (r.min > 0 && big < r.min * maxPx && big > 0) { const k = r.min * maxPx / big; w *= k; h *= k; }
        }
        if (w <= 0.05 || h <= 0.05) continue;
        // texture sheet frame
        let col = 0, row = 0;
        if (uv) {
          let frame;
          if (uv.tm === 2) frame = Math.floor(p.age * uv.fps + p.sf * uv.frames);
          else {
            let x;
            if (uv.tm === 1) {
              const sp = Math.hypot(p.tvx, p.tvy, p.tvz);
              x = uv.sr[1] > uv.sr[0] ? Math.min(1, Math.max(0, (sp - uv.sr[0]) / (uv.sr[1] - uv.sr[0]))) : 0;
            } else {
              x = nt * uv.cy;
              x -= Math.floor(x);
            }
            frame = Math.floor((ev(uv.fot, x, p.rU) + p.sf) * uv.frames);
          }
          frame %= uv.frames;
          if (frame < 0) frame += uv.frames;
          if (uv.whole) { col = frame % tx; row = Math.floor(frame / tx); } else { col = frame; row = p.row; }
        }
        const srcX = col * cw, srcY = row * ch;
        // tint (white skips the cache)
        const qr = Math.max(0, Math.min(31, Math.round(cr * 31)));
        const qg = Math.max(0, Math.min(31, Math.round(cg * 31)));
        const qb = Math.max(0, Math.min(31, Math.round(cb * 31)));
        let src = img, ssx = srcX, ssy = srcY, ssw = cw, ssh = ch;
        if (qr !== 31 || qg !== 31 || qb !== 31) {
          src = tinted(r.tex, img, row * tx + col, srcX, srcY, cw, ch, qr, qg, qb);
          ssx = 0; ssy = 0; ssw = src.width; ssh = src.height;
        }
        // local quad: rotate (clockwise on screen), scale, pivot (+y = up / direction of travel)
        const cos = Math.cos(angle), sin = Math.sin(angle);
        const fw = w * p.fx, fh = h * p.fy;
        const la = cos * fw, lb = sin * fw, lc = -sin * fh, ld = cos * fh;
        const pvx = r.pvx * w, pvy = -r.pvy * h;
        const le = sxp + cos * pvx - sin * pvy;
        const lf = syp + sin * pvx + cos * pvy;
        ctx.setTransform(
          ba * la + bc * lb, bb * la + bd * lb,
          ba * lc + bc * ld, bb * lc + bd * ld,
          ba * le + bc * lf + be, bb * le + bd * lf + bf);
        ctx.globalAlpha = ca > 1 ? 1 : ca;
        ctx.drawImage(src, ssx, ssy, ssw, ssh, -0.5, -0.5, 1, 1);
      }
    }
    ctx.setTransform(base);
    ctx.globalAlpha = prevAlpha;
    ctx.globalCompositeOperation = prevOp;
  }

  function clear() {
    for (const e of emitters) e.clear();
    emitters = [];
  }

  function count() { return live; }

  window.ThreeA = window.ThreeA || {};
  window.ThreeA.Particles2D = {
    init,
    addSet,
    removeSet,
    hasSet: (name) => sets.has(name),
    setNames: () => [...sets.keys()],
    play: (path, root) => play(path, root, null),
    playTree,
    update,
    draw,
    clear,
    count
  };
})();
