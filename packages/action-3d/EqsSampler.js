// Spatial environment query sampler (donut / ring generation and scoring for strafing, teleports, and summons).
import * as THREE from "three";

const _tmp = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _rayHit = { point: new THREE.Vector3(), normal: new THREE.Vector3(), distance: 0 };

/** Generates grounded candidate points on concentric rings around `center` inside the play area. */
export function sampleDonutPoints(world, center, {
  innerRadius = 6,
  outerRadius = 12,
  rings = 2,
  pointsPerRing = 12,
  margin = 1.0,
  probeUp = 6,
  probeDown = 20,
} = {}) {
  const pts = [];
  for (let ring = 0; ring < rings; ring++) {
    const rad = rings > 1
      ? innerRadius + ((outerRadius - innerRadius) * ring) / (rings - 1)
      : innerRadius;
    for (let i = 0; i < pointsPerRing; i++) {
      const a = (i / pointsPerRing) * Math.PI * 2;
      const x = center.x + Math.cos(a) * rad;
      const z = center.z + Math.sin(a) * rad;
      let y = center.y;
      if (world) {
        if (Math.hypot(x - world.playCenter.x, z - world.playCenter.z) > world.playRadius - margin) continue;
        const g = world.groundAt(x, z, center.y + probeUp, probeDown, _rayHit);
        if (!g) continue;
        y = g.point.y;
      }
      pts.push({ point: new THREE.Vector3(x, y, z), angle: a, radius: rad });
    }
  }
  return pts;
}

/** Scores ring candidates to pick a wander/strafe destination keeping the target in view. */
export function pickStrafePoint(world, selfPos, selfFwd, targetPos, generator, radiusMargin) {
  const raw = sampleDonutPoints(world, selfPos, {
    innerRadius: generator.innerRadius,
    outerRadius: generator.outerRadius,
    rings: generator.rings,
    pointsPerRing: generator.pointsPerRing,
    margin: radiusMargin,
  });
  if (!raw.length) return null;

  let loQ = Infinity, hiQ = -Infinity;
  let loP = Infinity, hiP = -Infinity;
  let loD = Infinity, hiD = -Infinity;
  const pts = new Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    const p = raw[i].point;
    const dq = Math.hypot(p.x - selfPos.x, p.z - selfPos.z);
    const dp = Math.hypot(p.x - targetPos.x, p.z - targetPos.z);
    const dot = selfFwd.dot(_tmp.set(p.x - selfPos.x, 0, p.z - selfPos.z).normalize());
    if (dq < loQ) loQ = dq; if (dq > hiQ) hiQ = dq;
    if (dp < loP) loP = dp; if (dp > hiP) hiP = dp;
    if (dot < loD) loD = dot; if (dot > hiD) hiD = dot;
    pts[i] = { p, dq, dp, dot };
  }

  let best = null;
  let bestScore = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const x = pts[i];
    const nq = hiQ > loQ ? (x.dq - loQ) / (hiQ - loQ) : 1;
    const np = hiP > loP ? (x.dp - loP) / (hiP - loP) : 1;
    const nd = hiD > loD ? (x.dot - loD) / (hiD - loD) : 1;
    const s = (1 - nq) + np + 2 * nd;
    if (s > bestScore) { bestScore = s; best = x.p; }
  }
  return best;
}

/** Picks a grounded point on a ring around `targetPos` most aligned with the camera's forward ray. */
export function pickCameraFrontPoint(world, camera, targetPos, { radius = 15, samples = 24, margin = 1 } = {}) {
  camera.getWorldDirection(_fwd);
  _fwd.y = 0;
  _fwd.normalize();
  const pts = sampleDonutPoints(world, targetPos, {
    innerRadius: radius,
    outerRadius: radius,
    rings: 1,
    pointsPerRing: samples,
    margin,
    probeUp: 8,
    probeDown: 30,
  });
  let best = null;
  let bestS = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const q = pts[i].point;
    const s = _fwd.dot(_tmp.set(q.x - camera.position.x, 0, q.z - camera.position.z).normalize());
    if (s > bestS) { bestS = s; best = q; }
  }
  return best;
}
