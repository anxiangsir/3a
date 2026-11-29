// Angle, piecewise-linear curve, and oriented bounding-box marker helpers.
export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export function wrapAngle(a) {
  a = (a + Math.PI) % TAU;
  if (a < 0) a += TAU;
  return a - Math.PI;
}

/** Evaluates a piecewise-linear curve `[[x, y], ...]` clamped at both ends. */
export function curveAt(pts, x, fallback = null) {
  if (!pts?.length) return fallback;
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i][0]) {
      const [x0, y0] = pts[i - 1];
      const [x1, y1] = pts[i];
      return y0 + ((y1 - y0) * (x - x0)) / Math.max(1e-6, x1 - x0);
    }
  }
  return pts[pts.length - 1][1];
}

/** Tests whether point `p` lies inside an arena box marker `{ center, halfExtents, yaw }`. */
export function pointInBoxMarker(marker, p) {
  if (!marker) return false;
  const dx = p.x - marker.center[0];
  const dy = p.y - marker.center[1];
  const dz = p.z - marker.center[2];
  const c = Math.cos(marker.yaw || 0);
  const s = Math.sin(marker.yaw || 0);
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  return (
    Math.abs(lx) <= marker.halfExtents[0] &&
    Math.abs(dy) <= marker.halfExtents[1] &&
    Math.abs(lz) <= marker.halfExtents[2]
  );
}

/** Converts an +X-forward arena yaw (radians about +Y) to the +Z-forward actor yaw convention. */
export function arenaYawToActorYaw(yaw) {
  return (yaw || 0) + Math.PI / 2;
}

/** Converts horizontal FOV (degrees, UE AspectRatio_MaintainXFOV) to Three.js vertical FOV (degrees; aspect < 1 clamped to 1). */
export function hFovToVFovDeg(hFovDeg, aspect) {
  return (2 * Math.atan(Math.tan((hFovDeg * DEG) * 0.5) / Math.max(aspect || 1, 1))) / DEG;
}
