// 3D -> 2D screen-space AR waypoint / lock-on / checkpoint marker projector & race time formatter.
// Extracted & generalized for any 3D/2D viewport; works with Three.js cameras or plain projection callbacks.

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Formats elapsed seconds as `MM:SS.mmm`. */
export function fmtRaceTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "--:--.---";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.floor((sec % 1) * 1000);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}

/**
 * Projects a 3D world point through a Three.js-compatible camera into screen pixel coordinates,
 * computing distance, near-distance fade opacity, behind-camera status, and optional edge clamping.
 */
export function projectWorldToScreen(worldPos, camera, width, height, {
  heightOffset = 0,
  minDist = 0,
  fadeSpan = 0,
  clampEdge = false,
  marginX = 48,
  marginTop = 56,
  marginBottom = 56,
} = {}) {
  const wx = worldPos.x ?? worldPos[0] ?? 0;
  const wy = (worldPos.y ?? worldPos[1] ?? 0) + heightOffset;
  const wz = worldPos.z ?? worldPos[2] ?? 0;

  const camPos = camera?.position || { x: 0, y: 0, z: 0 };
  const dist = Math.hypot(wx - camPos.x, wy - camPos.y, wz - camPos.z);

  let ndcX = 0;
  let ndcY = 0;
  let ndcZ = 0;

  if (typeof camera?.projectPoint === "function") {
    const out = camera.projectPoint(wx, wy, wz);
    ndcX = out.x;
    ndcY = out.y;
    ndcZ = out.z;
  } else if (camera?.matrixWorldInverse && camera?.projectionMatrix) {
    // Manual MVP multiply (zero Three.js import needed!)
    const view = camera.matrixWorldInverse.elements;
    const proj = camera.projectionMatrix.elements;
    const vx = view[0] * wx + view[4] * wy + view[8] * wz + view[12];
    const vy = view[1] * wx + view[5] * wy + view[9] * wz + view[13];
    const vz = view[2] * wx + view[6] * wy + view[10] * wz + view[14];
    const vw = view[3] * wx + view[7] * wy + view[11] * wz + view[15];

    const cx = proj[0] * vx + proj[4] * vy + proj[8] * vz + proj[12] * vw;
    const cy = proj[1] * vx + proj[5] * vy + proj[9] * vz + proj[13] * vw;
    const cz = proj[2] * vx + proj[6] * vy + proj[10] * vz + proj[14] * vw;
    const cw = proj[3] * vx + proj[7] * vy + proj[11] * vz + proj[15] * vw;

    const invW = Math.abs(cw) > 1e-6 ? 1 / cw : 1;
    ndcX = cx * invW;
    ndcY = cy * invW;
    ndcZ = cz * invW;
    if (cw < 0) {
      // Behind camera plane
      ndcZ = 2;
      ndcX = -ndcX;
      ndcY = -ndcY;
    }
  }

  const behind = ndcZ > 1.0;
  const rawX = (ndcX * 0.5 + 0.5) * width;
  const rawY = (-ndcY * 0.5 + 0.5) * height;
  const onScreen = !behind && rawX >= 0 && rawX <= width && rawY >= 0 && rawY <= height;

  let x = rawX;
  let y = rawY;
  let clamped = false;
  if (clampEdge) {
    if (behind) {
      // Push to bottom/side edge while preserving left/right bearing
      x = clamp(rawX, marginX, width - marginX);
      y = height - marginBottom;
      clamped = true;
    } else {
      x = clamp(rawX, marginX, width - marginX);
      y = clamp(rawY, marginTop, height - marginBottom);
      clamped = x !== rawX || y !== rawY;
    }
  }

  let opacity = 1;
  if (minDist > 0 || fadeSpan > 0) {
    if (dist <= minDist) opacity = 0;
    else if (fadeSpan > 0) opacity = clamp((dist - minDist) / fadeSpan, 0, 1);
  }

  return {
    x,
    y,
    rawX,
    rawY,
    dist,
    behind,
    onScreen,
    clamped,
    visible: (!behind || clampEdge) && opacity > 0.001,
    opacity,
  };
}

/** Stateful helper managing multiple named AR waypoints / markers against one viewport & camera. */
export class ArWaypointProjector {
  constructor(defaults = {}) {
    this.defaults = {
      heightOffset: defaults.heightOffset ?? 0,
      minDist: defaults.minDist ?? 0,
      fadeSpan: defaults.fadeSpan ?? 0,
      clampEdge: defaults.clampEdge ?? false,
      marginX: defaults.marginX ?? 48,
      marginTop: defaults.marginTop ?? 56,
      marginBottom: defaults.marginBottom ?? 56,
    };
  }

  project(worldPos, camera, width, height, overrides = null) {
    const opts = overrides ? { ...this.defaults, ...overrides } : this.defaults;
    return projectWorldToScreen(worldPos, camera, width, height, opts);
  }

  projectBatch(items, camera, width, height) {
    return items.map((item) => ({
      ...item,
      projected: this.project(item.pos || item.position || item, camera, width, height, item.opts),
    }));
  }
}
