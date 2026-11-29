// 2D easing curves, critically damped spring smoothing (SmoothDamp), and lock-zone camera helpers.

export const EASE_2D = {
  linear: (t) => t,
  outQuint: (t) => 1 - (1 - t) ** 5,
  inQuint: (t) => t ** 5,
  outCubic: (t) => 1 - (1 - t) ** 3,
  outSine: (t) => Math.sin((t * Math.PI) / 2),
  inSine: (t) => 1 - Math.cos((t * Math.PI) / 2),
};

/** Critically damped spring smoothing step returning `[nextValue, nextVelocity]`. */
export function smoothDamp(current, target, velocity, smoothTime, dt) {
  const omega = 2 / Math.max(smoothTime, 1e-4);
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (velocity + omega * change) * dt;
  let v = (velocity - omega * temp) * decay;
  let out = target + (change + temp) * decay;
  if ((target - current > 0) === (out > target)) {
    out = target;
    v = 0;
  }
  return [out, v];
}

/** Selects the highest-priority camera lock rectangle whose trigger overlaps `rect = { cx, cy, rx, ry }`. */
export function pickCameraLockArea(areas, rect, currentArea = null) {
  let best = null;
  for (const a of areas) {
    const [x0, x1, y0, y1] = a.trigger;
    if (rect.cx + rect.rx < x0 || rect.cx - rect.rx > x1 || rect.cy + rect.ry < y0 || rect.cy - rect.ry > y1) continue;
    if (!best || a.priority > best.priority || (a.priority === best.priority && a === currentArea)) best = a;
  }
  if (best) return best;
  if (currentArea && areas.includes(currentArea)) return currentArea;
  return areas.reduce((m, a) => (a.priority > m.priority ? a : m));
}
