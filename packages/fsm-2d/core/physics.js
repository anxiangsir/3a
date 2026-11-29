// ============================================================================
// 3a/fsm-2d runtime: Physics2D. Rigidbody2D, Box / Circle / Polygon / EdgeCollider2D, the per-fixed-step simulation
// (Physics2D.Simulate after the FixedUpdates: rt.hooks.physics), collision / trigger callbacks into components,
// FSMs (Fsm.OnCollisionEnter2D …, PlayMakerUnity2DProxy delegates) and raycasts (Physics2D.Raycast).
// Settings from globalgamemanagers Physics2DSettings: gravity (0, -60), default material 'FrictionlessSurface'
// (friction 0, bounciness 0), defaultContactOffset 0.01, maxTranslationSpeed 100, queriesHitTriggers true,
// queriesStartInColliders false, callbacksOnDisable true. API: local://unity-runtime-api.md §8.
//
// Deviations from Box2D (documented in §8): one body at a time is integrated (gravity, drag, forces) and pushed out of
// the static and kinematic colliders it overlaps (minimum translation, approaching normal velocity removed: the
// contact solve of a frictionless, non-bouncy material); dynamic bodies do not push each other (no pair in these
// fights collides: Enemies 11 vs Player 9 is off in the layer matrix); rotation integrates angularVelocity only.
// ============================================================================
(function (root) {
  'use strict';
  const UR = root.ThreeA.Fsm2D;

  const GRAVITY = -60;                 // Physics2DSettings.m_Gravity.y
  const CONTACT_OFFSET = 0.01;         // m_DefaultContactOffset (each shape's skin)
  const TOUCH = 2 * CONTACT_OFFSET;    // contact / trigger overlap: shapes closer than both skins
  const REST_GAP = TOUCH - 0.005;      // Box2D position solve target: skins minus b2_linearSlop
  const MAX_SPEED = 100;               // m_MaxTranslationSpeed
  const DEG = Math.PI / 180;

  // RigidbodyConstraints2D
  const FREEZE_X = 1;
  const FREEZE_Y = 2;
  const FREEZE_ROT = 4;

  let colliderSeq = 1;

  // ---------------------------------------------------------------- geometry (world units)
  function matOf(go) {
    return go.transform.worldMatrix();
  }
  function apply(m, x, y) {
    return [m[0] * x + m[4] * y + m[12], m[1] * x + m[5] * y + m[13]];
  }
  function aabbOf(points, r = 0) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of points) {
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
    return [x0 - r, y0 - r, x1 + r, y1 + r];
  }
  function aabbOverlap(a, b, pad = 0) {
    return a[0] - pad <= b[2] && b[0] - pad <= a[2] && a[1] - pad <= b[3] && b[1] - pad <= a[3];
  }
  function polyArea(p) {
    let s = 0;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += (p[j][0] - p[i][0]) * (p[j][1] + p[i][1]);
    return s / 2;
  }
  function pointInPolygon(p, x, y) {
    let inside = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const [ax, ay] = p[i];
      const [bx, by] = p[j];
      if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
    }
    return inside;
  }
  // Ear clipping of a simple polygon (local points) into triangles (PolygonCollider2D's convex decomposition).
  function triangulate(points) {
    const pts = points.slice();
    if (pts.length < 3) return [];
    if (polyArea(pts) < 0) pts.reverse(); // counter-clockwise (y up)
    const idx = pts.map((_, i) => i);
    const tris = [];
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    let guard = 0;
    while (idx.length > 3 && guard++ < 10000) {
      let clipped = false;
      for (let i = 0; i < idx.length; i++) {
        const a = pts[idx[(i + idx.length - 1) % idx.length]];
        const b = pts[idx[i]];
        const c = pts[idx[(i + 1) % idx.length]];
        if (cross(a, b, c) <= 1e-12) continue;
        let ear = true;
        for (const k of idx) {
          const p = pts[k];
          if (p === a || p === b || p === c) continue;
          if (cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0) {
            ear = false;
            break;
          }
        }
        if (!ear) continue;
        tris.push([a, b, c]);
        idx.splice(i, 1);
        clipped = true;
        break;
      }
      if (!clipped) break; // degenerate rest: fan it
    }
    if (idx.length >= 3) for (let i = 1; i < idx.length - 1; i++) tris.push([pts[idx[0]], pts[idx[i]], pts[idx[i + 1]]]);
    return tris;
  }

  // SAT between two convex point sets (polygons or segments): { sep, nx, ny } with n pointing from b to a
  // (move a along n by -sep to separate when sep < 0). Segments contribute their normal and their direction.
  function axesOf(p, out) {
    const n = p.length;
    for (let i = 0; i < (n === 2 ? 1 : n); i++) {
      const a = p[i];
      const b = p[(i + 1) % n];
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const len = Math.hypot(ex, ey);
      if (len < 1e-12) continue;
      out.push([-ey / len, ex / len]);
      if (n === 2) out.push([ex / len, ey / len]);
    }
  }
  function project(p, ax, ay) {
    let lo = Infinity, hi = -Infinity;
    for (const q of p) {
      const d = q[0] * ax + q[1] * ay;
      if (d < lo) lo = d;
      if (d > hi) hi = d;
    }
    return [lo, hi];
  }
  function centroid(p) {
    let x = 0, y = 0;
    for (const q of p) {
      x += q[0];
      y += q[1];
    }
    return [x / p.length, y / p.length];
  }
  function satConvex(a, b) {
    const axes = [];
    axesOf(a, axes);
    axesOf(b, axes);
    let best = { sep: -Infinity, nx: 0, ny: 1 };
    const ca = centroid(a);
    const cb = centroid(b);
    for (const [ax, ay] of axes) {
      const [a0, a1] = project(a, ax, ay);
      const [b0, b1] = project(b, ax, ay);
      // Separation along the axis (positive = gap), pushing a away from b.
      const s1 = b0 - a1; // a on the negative side
      const s2 = a0 - b1; // a on the positive side
      let sep, nx, ny;
      if (s1 > s2) {
        sep = s1;
        nx = -ax;
        ny = -ay;
      } else {
        sep = s2;
        nx = ax;
        ny = ay;
      }
      // Penetrating along this axis: prefer the side the centres lie on (both overlaps equal for thin shapes).
      if (sep < 0 && Math.abs(s1 - s2) < 1e-9) {
        const d = (ca[0] - cb[0]) * ax + (ca[1] - cb[1]) * ay;
        nx = d >= 0 ? ax : -ax;
        ny = d >= 0 ? ay : -ay;
      }
      if (sep > best.sep) best = { sep, nx, ny };
    }
    return best;
  }
  function closestOnSegment(px, py, a, b) {
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const l2 = ex * ex + ey * ey;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - a[0]) * ex + (py - a[1]) * ey) / l2)) : 0;
    return [a[0] + t * ex, a[1] + t * ey];
  }
  // Circle (cx, cy, r) against a convex set b: { sep, nx, ny } (n from b to the circle).
  function satCircle(cx, cy, r, b) {
    let best = null;
    let bd = Infinity;
    const n = b.length;
    for (let i = 0; i < (n === 2 ? 1 : n); i++) {
      const q = closestOnSegment(cx, cy, b[i], b[(i + 1) % n]);
      const d = Math.hypot(cx - q[0], cy - q[1]);
      if (d < bd) {
        bd = d;
        best = q;
      }
    }
    const inside = n > 2 && pointInPolygon(b, cx, cy);
    let nx = cx - best[0], ny = cy - best[1];
    const len = Math.hypot(nx, ny) || 1;
    nx /= len;
    ny /= len;
    if (inside) return { sep: -bd - r, nx: -nx, ny: -ny };
    return { sep: bd - r, nx, ny };
  }

  // ---------------------------------------------------------------- colliders
  // World shape of a collider: { parts: [[x, y]…][] (convex, or 2-point segments), circle: [x, y, r] | null,
  // outline: [[x, y]…][] (closed loops / open polylines for raycasts), aabb }.
  function colliderShape(c) {
    const m = matOf(c.go);
    const k = c.kind;
    const off = c.offset;
    if (k === 'circle') {
      const s = c.go.transform.lossyScale;
      const r = c.radius * Math.max(Math.abs(s[0]), Math.abs(s[1]));
      const [x, y] = apply(m, off[0], off[1]);
      return { parts: [], circle: [x, y, r], outline: [], aabb: [x - r, y - r, x + r, y + r] };
    }
    if (k === 'box') {
      const hx = c.size[0] / 2, hy = c.size[1] / 2;
      const p = [[off[0] - hx, off[1] - hy], [off[0] + hx, off[1] - hy], [off[0] + hx, off[1] + hy], [off[0] - hx, off[1] + hy]]
        .map(([x, y]) => apply(m, x, y));
      return { parts: [p], circle: null, outline: [p], closed: true, aabb: aabbOf(p, c.edgeRadius) };
    }
    if (k === 'polygon') {
      const parts = [];
      const outline = [];
      for (const tri of c.localParts()) parts.push(tri.map(([x, y]) => apply(m, x + off[0], y + off[1])));
      for (const path of c.paths) outline.push(path.map(([x, y]) => apply(m, x + off[0], y + off[1])));
      const all = [].concat(...outline);
      return { parts, circle: null, outline, closed: true, aabb: all.length ? aabbOf(all) : [0, 0, 0, 0] };
    }
    // edge: segments
    const pts = c.points.map(([x, y]) => apply(m, x + off[0], y + off[1]));
    const parts = [];
    for (let i = 0; i + 1 < pts.length; i++) parts.push([pts[i], pts[i + 1]]);
    return { parts, circle: null, outline: [pts], closed: false, aabb: pts.length ? aabbOf(pts, c.edgeRadius) : [0, 0, 0, 0] };
  }

  // Separation between two collider shapes: the most separated pair of parts' minimum (deepest penetration
  // first): { sep, nx, ny } with n pushing `a` away from `b`.
  function shapeSeparation(sa, sb) {
    let best = null;
    const consider = (r) => {
      if (!best || r.sep < best.sep) best = r;
    };
    if (sa.circle && sb.circle) {
      const [ax, ay, ar] = sa.circle;
      const [bx, by, br] = sb.circle;
      const d = Math.hypot(ax - bx, ay - by);
      const nx = d > 1e-12 ? (ax - bx) / d : 0;
      const ny = d > 1e-12 ? (ay - by) / d : 1;
      return { sep: d - ar - br, nx, ny };
    }
    if (sa.circle) {
      for (const p of sb.parts) consider(satCircle(sa.circle[0], sa.circle[1], sa.circle[2], p));
      return best;
    }
    if (sb.circle) {
      for (const p of sa.parts) {
        const r = satCircle(sb.circle[0], sb.circle[1], sb.circle[2], p);
        consider({ sep: r.sep, nx: -r.nx, ny: -r.ny });
      }
      return best;
    }
    for (const pa of sa.parts) for (const pb of sb.parts) {
      if (!aabbOverlap(aabbOf(pa), aabbOf(pb), TOUCH)) continue;
      consider(satConvex(pa, pb));
    }
    return best;
  }

  // Ray (ox, oy) + t (dx, dy), t in [0, maxT] against a shape: smallest t with its normal, or null.
  function raySegment(ox, oy, dx, dy, a, b) {
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) return null;
    const t = ((a[0] - ox) * ey - (a[1] - oy) * ex) / den;
    const u = ((a[0] - ox) * dy - (a[1] - oy) * dx) / den;
    if (t < 0 || u < 0 || u > 1) return null;
    const len = Math.hypot(ex, ey);
    let nx = -ey / len, ny = ex / len;
    if (nx * dx + ny * dy > 0) {
      nx = -nx;
      ny = -ny;
    }
    return { t, nx, ny };
  }
  function rayShape(shape, ox, oy, dx, dy, maxT) {
    let best = null;
    if (shape.circle) {
      const [cx, cy, r] = shape.circle;
      const fx = ox - cx, fy = oy - cy;
      const b = fx * dx + fy * dy;
      const c = fx * fx + fy * fy - r * r;
      const disc = b * b - c;
      if (disc >= 0) {
        const t = -b - Math.sqrt(disc);
        if (t >= 0 && t <= maxT) {
          const px = ox + t * dx, py = oy + t * dy;
          best = { t, nx: (px - cx) / r, ny: (py - cy) / r };
        }
      }
      return best;
    }
    for (const loop of shape.outline) {
      const n = loop.length;
      const segs = shape.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) {
        const h = raySegment(ox, oy, dx, dy, loop[i], loop[(i + 1) % n]);
        if (h && h.t <= maxT && (!best || h.t < best.t)) best = h;
      }
    }
    return best;
  }
  function shapeContains(shape, x, y) {
    if (shape.circle) return Math.hypot(x - shape.circle[0], y - shape.circle[1]) < shape.circle[2];
    if (!shape.closed) return false;
    return shape.outline.some(loop => pointInPolygon(loop, x, y));
  }

  // Collider2D base: shared fields and the shape cache (component create).
  function colliderCreate(kind) {
    return function (c) {
      const f = c.fields;
      c.kind = kind;
      c.uid = colliderSeq++;
      c.isTrigger = !!f.isTrigger;
      c.offset = vec2(f.offset);
      c.size = vec2(f.size, [1, 1]);
      c.radius = f.radius !== undefined ? f.radius : 0.5;
      c.edgeRadius = f.edgeRadius || 0;
      c.paths = (f.paths || []).map(p => p.map(vec2));
      c.points = (f.points || []).map(vec2);
      c.material = f.material || null;
      c._parts = null;
      c.localParts = () => {
        if (!c._parts) c._parts = [].concat(...c.paths.map(triangulate));
        return c._parts;
      };
      // PolygonCollider2D.points / SetPath (tk2d Mesh colliders).
      c.setPaths = (paths) => {
        c.paths = paths.map(p => p.map(vec2));
        c._parts = null;
      };
      c.shape = () => colliderShape(c);
      // Collider2D.bounds: { min, max, center } (z ignored).
      c.bounds = () => {
        const a = colliderShape(c).aabb;
        return { min: [a[0], a[1]], max: [a[2], a[3]], center: [(a[0] + a[2]) / 2, (a[1] + a[3]) / 2] };
      };
      c.attachedRigidbody = () => attachedBody(c);
    };
  }
  function vec2(v, fallback = [0, 0]) {
    if (!v) return fallback.slice();
    if (Array.isArray(v)) return [v[0] || 0, v[1] || 0];
    return [v.x || 0, v.y || 0];
  }
  // A collider belongs to the Rigidbody2D on its object or the nearest ancestor (Unity attaches colliders upward).
  function attachedBody(c) {
    for (let g = c.go; g; g = g.parent) {
      const rb = g.getComponent('Rigidbody2D');
      if (rb) return rb;
    }
    return null;
  }

  const COLLIDER_BASE = { extends: ['Collider2D', 'Behaviour'], behaviour: true };
  UR.component('BoxCollider2D', Object.assign({}, COLLIDER_BASE, { create: colliderCreate('box') }));
  UR.component('CircleCollider2D', Object.assign({}, COLLIDER_BASE, { create: colliderCreate('circle') }));
  UR.component('PolygonCollider2D', Object.assign({}, COLLIDER_BASE, { create: colliderCreate('polygon') }));
  UR.component('EdgeCollider2D', Object.assign({}, COLLIDER_BASE, { create: colliderCreate('edge') }));

  // ---------------------------------------------------------------- Rigidbody2D
  UR.component('Rigidbody2D', {
    extends: ['Component'],
    behaviour: false,
    create(c) {
      const f = c.fields;
      c.bodyType = f.bodyType === undefined ? 'Dynamic' : typeof f.bodyType === 'number' ? ['Dynamic', 'Kinematic', 'Static'][f.bodyType] : f.bodyType;
      c.simulated = f.simulated !== false;
      c.gravityScale = f.gravityScale !== undefined ? f.gravityScale : 1;
      c.mass = f.mass || 1;
      c.linearDrag = f.linearDrag || f.drag || 0;
      c.angularDrag = f.angularDrag || 0;
      c.constraints = f.constraints || 0;
      c.useFullKinematicContacts = !!f.useFullKinematicContacts;
      c.velocity = [0, 0];
      c.angularVelocity = 0;
      c.force = [0, 0];
      c.movePosition = null;
      c.external = !!f.external; // moved by the platform (the hero proxy), never integrated
      Object.defineProperty(c, 'isKinematic', {
        get() { return c.bodyType === 'Kinematic'; },
        set(v) { c.bodyType = v ? 'Kinematic' : 'Dynamic'; }
      });
    },
    methods: {}
  });

  // ---------------------------------------------------------------- the world (one per runtime)
  class World {
    constructor(rt) {
      this.rt = rt;
      this.contacts = new Map(); // key -> { a, b, trigger }
      this.ignored = new Set();  // Physics2D.IgnoreCollision pairs (uid|uid)
      this.matrix = rt.data.physics && rt.data.physics.layerCollisionMatrix;
      this.fixedCycle = 0;       // CustomPlayerLoop.FixedUpdateCycle
    }

    layersCollide(la, lb) {
      if (!this.matrix) return true;
      return ((this.matrix[la] >>> lb) & 1) === 1;
    }

    ignore(ca, cb, on = true) {
      const key = ca.uid < cb.uid ? `${ca.uid}|${cb.uid}` : `${cb.uid}|${ca.uid}`;
      if (on) this.ignored.add(key);
      else this.ignored.delete(key);
    }

    colliders() {
      const out = [];
      for (const go of this.rt.objects.values()) {
        if (!go.activeInHierarchy) continue;
        for (const c of go.components) if (c.kind && c.enabled && !c._destroyed) out.push(c);
      }
      return out;
    }

    bodies() {
      const out = [];
      for (const go of this.rt.objects.values()) {
        if (!go.activeInHierarchy) continue;
        const rb = go.getComponent('Rigidbody2D');
        if (rb && rb.simulated && !rb.external && rb.bodyType !== 'Static') out.push(rb);
      }
      return out;
    }

    // Physics2D.Simulate(fixedDeltaTime).
    step(dt) {
      this.fixedCycle++;
      const all = this.colliders();
      for (const rb of this.bodies()) this.integrate(rb, dt, all);
      this.updateContacts(all);
    }

    integrate(rb, dt, all) {
      const t = rb.go.transform;
      const p = t.getPosition();
      if (rb.bodyType === 'Kinematic') {
        if (rb.movePosition) {
          const [mx, my] = rb.movePosition;
          rb.movePosition = null;
          t.setPosition([mx, my, p[2]]);
        } else if (rb.velocity[0] || rb.velocity[1]) {
          t.setPosition([p[0] + rb.velocity[0] * dt, p[1] + rb.velocity[1] * dt, p[2]]);
        }
        this.rotate(rb, dt);
        return;
      }
      // Dynamic: forces, gravity, drag (Box2D b2Island::Solve), constraints.
      const v = rb.velocity;
      v[0] += dt * (rb.force[0] / rb.mass);
      v[1] += dt * (GRAVITY * rb.gravityScale + rb.force[1] / rb.mass);
      rb.force[0] = rb.force[1] = 0;
      const drag = 1 / (1 + dt * rb.linearDrag);
      v[0] *= drag;
      v[1] *= drag;
      if (rb.constraints & FREEZE_X) v[0] = 0;
      if (rb.constraints & FREEZE_Y) v[1] = 0;
      const speed = Math.hypot(v[0], v[1]);
      if (speed > MAX_SPEED) {
        v[0] *= MAX_SPEED / speed;
        v[1] *= MAX_SPEED / speed;
      }
      if (rb.movePosition) {
        const [mx, my] = rb.movePosition;
        rb.movePosition = null;
        v[0] = (mx - p[0]) / dt;
        v[1] = (my - p[1]) / dt;
      }
      // Position: sub-steps of at most 0.25 u so thin terrain is not tunnelled through.
      const own = all.filter(c => !c.isTrigger && attachedBody(c) === rb);
      const dist = Math.hypot(v[0], v[1]) * dt;
      const n = Math.max(1, Math.ceil(dist / 0.25));
      let x = p[0], y = p[1];
      for (let i = 0; i < n; i++) {
        x += v[0] * dt / n;
        y += v[1] * dt / n;
        t.setPosition([x, y, p[2]]);
        if (own.length) [x, y] = this.resolve(rb, own, all, x, y, p[2]);
      }
      this.rotate(rb, dt);
    }

    rotate(rb, dt) {
      if (!rb.angularVelocity || (rb.constraints & FREEZE_ROT)) return;
      const t = rb.go.transform;
      const e = t.getEulerAngles();
      t.setEulerAngles([e[0], e[1], e[2] + rb.angularVelocity * dt]);
    }

    // Push the body out of the static / kinematic colliders it touches (REST_GAP), dropping the approaching
    // normal velocity (frictionless, bounciness 0).
    resolve(rb, own, all, x, y, z) {
      const t = rb.go.transform;
      for (let iter = 0; iter < 6; iter++) {
        let worst = null;
        for (const ca of own) {
          const sa = ca.shape();
          for (const cb of all) {
            if (cb.isTrigger || cb === ca) continue;
            const other = attachedBody(cb);
            if (other === rb) continue;
            if (other && other.bodyType === 'Dynamic' && !other.external) continue;
            if (other && other.external) continue;
            if (!this.layersCollide(ca.go.layer, cb.go.layer) || this.isIgnored(ca, cb)) continue;
            const sb = cb.shape();
            if (!aabbOverlap(sa.aabb, sb.aabb, TOUCH)) continue;
            const r = shapeSeparation(sa, sb);
            if (r && r.sep < REST_GAP - 1e-6 && (!worst || r.sep < worst.sep)) worst = r;
          }
        }
        if (!worst) break;
        const push = REST_GAP - worst.sep;
        x += worst.nx * push;
        y += worst.ny * push;
        t.setPosition([x, y, z]);
        const vn = rb.velocity[0] * worst.nx + rb.velocity[1] * worst.ny;
        if (vn < 0) {
          rb.velocity[0] -= vn * worst.nx;
          rb.velocity[1] -= vn * worst.ny;
        }
      }
      if (rb.constraints & FREEZE_X) rb.velocity[0] = 0;
      if (rb.constraints & FREEZE_Y) rb.velocity[1] = 0;
      return [x, y];
    }

    isIgnored(ca, cb) {
      if (!this.ignored.size) return false;
      return this.ignored.has(ca.uid < cb.uid ? `${ca.uid}|${cb.uid}` : `${cb.uid}|${ca.uid}`);
    }

    // Contact / trigger pairs after the step, diffed against the last step: Enter / Stay / Exit callbacks.
    updateContacts(all) {
      const shapes = new Map();
      const shapeOf = c => {
        let s = shapes.get(c);
        if (!s) shapes.set(c, (s = c.shape()));
        return s;
      };
      const now = new Map();
      for (let i = 0; i < all.length; i++) {
        const a = all[i];
        const ra = attachedBody(a);
        for (let j = i + 1; j < all.length; j++) {
          const b = all[j];
          const rbb = attachedBody(b);
          if (!ra && !rbb) continue;
          if (ra && ra === rbb) continue;
          if (!this.layersCollide(a.go.layer, b.go.layer) || this.isIgnored(a, b)) continue;
          const trigger = a.isTrigger || b.isTrigger;
          if (!trigger) {
            // Collision callbacks need a dynamic body (or a kinematic one with full kinematic contacts).
            const live = r => r && r.simulated && (r.bodyType === 'Dynamic' || r.useFullKinematicContacts);
            if (!live(ra) && !live(rbb)) continue;
          } else if (!(ra && ra.simulated) && !(rbb && rbb.simulated)) continue;
          const sa = shapeOf(a);
          const sb = shapeOf(b);
          if (!aabbOverlap(sa.aabb, sb.aabb, TOUCH)) continue;
          const r = shapeSeparation(sa, sb);
          if (!r || r.sep >= TOUCH) continue;
          const key = `${a.uid}|${b.uid}`;
          now.set(key, { a, b, trigger, n: [r.nx, r.ny], sep: r.sep });
        }
      }
      const prev = this.contacts;
      this.contacts = now;
      for (const [key, c] of prev) if (!now.has(key)) this.emit(c, 'Exit');
      for (const [key, c] of now) this.emit(c, prev.has(key) ? 'Stay' : 'Enter');
    }

    emit(contact, phase) {
      const { a, b, trigger } = contact;
      if (trigger) {
        this.send(a, `onTrigger${phase}2D`, b);
        this.send(b, `onTrigger${phase}2D`, a);
      } else {
        this.send(a, `onCollision${phase}2D`, this.collisionInfo(a, b, contact.n, 1));
        this.send(b, `onCollision${phase}2D`, this.collisionInfo(b, a, contact.n, -1));
      }
    }

    // Collision2D seen from `self`: gameObject = the other's rigidbody object (or its collider's), contacts with
    // the normal pointing from the other into self.
    collisionInfo(self, other, n, sign) {
      const orb = attachedBody(other);
      const srb = attachedBody(self);
      const sa = self.shape().aabb;
      const oa = other.shape().aabb;
      const point = [(Math.max(sa[0], oa[0]) + Math.min(sa[2], oa[2])) / 2, (Math.max(sa[1], oa[1]) + Math.min(sa[3], oa[3])) / 2];
      const rv = [(orb ? orb.velocity[0] : 0) - (srb ? srb.velocity[0] : 0), (orb ? orb.velocity[1] : 0) - (srb ? srb.velocity[1] : 0)];
      return {
        gameObject: orb ? orb.go : other.go, collider: other, otherCollider: self, rigidbody: orb, otherRigidbody: srb,
        contacts: [{ point, normal: [n[0] * sign, n[1] * sign] }], relativeVelocity: rv
      };
    }

    // The message goes to the collider's object and to its rigidbody's object (Unity), every component (disabled ones
    // too), every FSM (Fsm.OnCollisionEnter2D … when it handles the event) and the PlayMakerUnity2DProxy delegates.
    send(self, hook, info) {
      const targets = [self.go];
      const rb = attachedBody(self);
      if (rb && rb.go !== self.go) targets.push(rb.go);
      for (const go of targets) {
        if (!go.activeInHierarchy) continue;
        dispatch(go, hook, info);
      }
    }

    // Physics2D.Raycast: closest hit of colliders on `mask` layers (triggers included: queriesHitTriggers; colliders
    // holding the origin skipped: queriesStartInColliders false). { collider, point, normal, distance, fraction } | null.
    raycast(origin, dir, distance, mask = -1, opts = {}) {
      const len = Math.hypot(dir[0], dir[1]);
      if (len < 1e-12) return null;
      const dx = dir[0] / len, dy = dir[1] / len;
      const maxT = distance === undefined || distance === null || distance < 0 ? Infinity : distance;
      let best = null;
      for (const c of this.colliders()) {
        if (!(mask & (1 << c.go.layer))) continue;
        if (opts.noTriggers && c.isTrigger) continue;
        if (opts.minDepth !== undefined || opts.maxDepth !== undefined) {
          const z = c.go.transform.getPosition()[2];
          if (z < (opts.minDepth ?? -Infinity) || z > (opts.maxDepth ?? Infinity)) continue;
        }
        const s = c.shape();
        if (shapeContains(s, origin[0], origin[1])) continue;
        const h = rayShape(s, origin[0], origin[1], dx, dy, maxT);
        if (h && (!best || h.t < best.t)) best = Object.assign(h, { collider: c });
      }
      if (!best) return null;
      return {
        collider: best.collider, point: [origin[0] + best.t * dx, origin[1] + best.t * dy], normal: [best.nx, best.ny],
        distance: best.t, fraction: maxT === Infinity ? 0 : best.t / maxT
      };
    }

    // Physics2D.OverlapPoint / collider queries used by components.
    overlapPoint(x, y, mask = -1) {
      for (const c of this.colliders()) if ((mask & (1 << c.go.layer)) && shapeContains(c.shape(), x, y)) return c;
      return null;
    }

    // Do two colliders touch now (Collider2D.IsTouching)?
    touching(a, b) {
      const r = shapeSeparation(a.shape(), b.shape());
      return !!r && r.sep < TOUCH;
    }

    clear() {
      this.contacts.clear();
      this.ignored.clear();
    }
  }

  // A physics message to one object: components' hooks (`def.onTriggerEnter2D(c, other)` …), the FSMs and the 2D proxy
  // delegate lists (Collision2dEventLayer / Trigger2dEventLayer / CheckCollisionSide*).
  function dispatch(go, hook, info) {
    for (const c of go.components.slice()) {
      const fn = c.def && c.def[hook];
      if (fn && !c._destroyed) fn(c, info);
      if (c.fsm && typeof c.fsm.physicsEvent === 'function') c.fsm.physicsEvent(hook.slice(2, 3).toLowerCase() + hook.slice(3), info);
    }
    const proxy = go._proxy2d;
    if (proxy && proxy[hook]) for (const fn of proxy[hook].slice()) fn(info);
  }

  // PlayMakerUnity2DProxy: add / remove a delegate for `hook` ('onCollisionEnter2D', 'onTriggerStay2D', …).
  function proxyAdd(go, hook, fn) {
    const p = go._proxy2d || (go._proxy2d = {});
    (p[hook] || (p[hook] = [])).push(fn);
  }
  function proxyRemove(go, hook, fn) {
    const list = go._proxy2d && go._proxy2d[hook];
    if (!list) return;
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }

  function worldOf(rt) {
    if (!rt.physics2d) rt.physics2d = new World(rt);
    return rt.physics2d;
  }

  // ActionHelpers.LayerArrayToLayerMask
  function layerMask(layers, invert) {
    let mask = 0;
    for (const l of layers || []) mask |= 1 << l;
    return invert ? ~mask : mask;
  }

  UR.physics = {
    GRAVITY, CONTACT_OFFSET, TOUCH, FREEZE_X, FREEZE_Y, FREEZE_ROT, DEG,
    worldOf, attachedBody, colliderShape, shapeSeparation, rayShape, shapeContains, triangulate, proxyAdd, proxyRemove,
    dispatch, layerMask, vec2, pointInPolygon, World
  };
})(typeof window !== 'undefined' ? window : globalThis);
