// ============================================================================
// 3a/fsm-2d runtime: GameObjects, transforms, components, the PlayMaker interpreter and the frame loop.
// Ported from decomp/pm (PlayMaker.dll: Fsm.cs, FsmState.cs, FsmStateAction.cs, PlayMakerFSM.cs, DelayedEvent.cs,
// FsmVariables.cs, FsmExecutionStack.cs) and decomp/acs (ObjectPool.cs, FSMUtility.cs). API and rules:
// local://unity-runtime-api.md. No dependency on game.js: platform services come in through `rt.api` / `rt.hooks`.
// ============================================================================
(function (root) {
  'use strict';

  const ACTIONS = new Map();
  const COMPONENTS = new Map();
  const loggedMissing = new Set();

  function action(type, def) {
    ACTIONS.set(type, def);
    return def;
  }

  function component(type, def) {
    COMPONENTS.set(type, def);
    return def;
  }

  // ---------------------------------------------------------------- math (Unity: left-handed, y up, degrees)
  const DEG = Math.PI / 180;
  const RAD = 180 / Math.PI;

  // Quaternion.Euler: z, then x, then y (q = qy * qx * qz).
  function quatFromEuler(e) {
    const hx = e[0] * DEG / 2, hy = e[1] * DEG / 2, hz = e[2] * DEG / 2;
    const sx = Math.sin(hx), cx = Math.cos(hx), sy = Math.sin(hy), cy = Math.cos(hy);
    const sz = Math.sin(hz), cz = Math.cos(hz);
    return [
      cy * sx * cz + sy * cx * sz,
      sy * cx * cz - cy * sx * sz,
      cy * cx * sz - sy * sx * cz,
      cy * cx * cz + sy * sx * sz
    ];
  }

  function quatMul(a, b) {
    return [
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]
    ];
  }

  function quatInverse(q) {
    const n = q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3] || 1;
    return [-q[0] / n, -q[1] / n, -q[2] / n, q[3] / n];
  }

  function quatRotate(q, v) {
    const [x, y, z, w] = q;
    const tx = 2 * (y * v[2] - z * v[1]), ty = 2 * (z * v[0] - x * v[2]), tz = 2 * (x * v[1] - y * v[0]);
    return [v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx];
  }

  function rotMat3(q) {
    const [x, y, z, w] = q;
    return [
      1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
      2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
      2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)
    ];
  }

  // Quaternion.eulerAngles: R = Ry Rx Rz; each angle normalised to [0, 360).
  function norm360(a) {
    a %= 360;
    if (a < 0) a += 360;
    return a === 360 ? 0 : a + 0; // + 0 turns -0 into 0
  }

  function eulerFromQuat(q) {
    const m = rotMat3(q);
    const sx = Math.max(-1, Math.min(1, -m[5]));
    const x = Math.asin(sx);
    let y, z;
    if (Math.abs(sx) < 0.9999999) {
      y = Math.atan2(m[2], m[8]);
      z = Math.atan2(m[3], m[4]);
    } else {
      y = Math.atan2(-m[6], m[0]);
      z = 0;
    }
    return [norm360(x * RAD), norm360(y * RAD), norm360(z * RAD)];
  }

  // 4x4 column-major TRS.
  function mat4TRS(p, q, s) {
    const r = rotMat3(q);
    return Float64Array.of(
      r[0] * s[0], r[3] * s[0], r[6] * s[0], 0,
      r[1] * s[1], r[4] * s[1], r[7] * s[1], 0,
      r[2] * s[2], r[5] * s[2], r[8] * s[2], 0,
      p[0], p[1], p[2], 1);
  }

  function mat4Mul(a, b) {
    const o = new Float64Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }

  function mat4Point(m, v) {
    return [
      m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12],
      m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13],
      m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14]
    ];
  }

  function mat4Invert(m) {
    const inv = new Float64Array(16);
    inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
    inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
    inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
    inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
    inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
    inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
    inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
    inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
    inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
    inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
    inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
    inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
    inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
    inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
    inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
    inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];
    let det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
    if (det === 0) return inv;
    det = 1 / det;
    for (let i = 0; i < 16; i++) inv[i] *= det;
    return inv;
  }

  const math = {
    DEG, RAD, quatFromEuler, eulerFromQuat, quatMul, quatInverse, quatRotate, mat4TRS, mat4Mul, mat4Point,
    mat4Invert, norm360,
    // Mathf helpers with Unity semantics
    clamp: (v, a, b) => (v < a ? a : v > b ? b : v),
    clamp01: v => (v < 0 ? 0 : v > 1 ? 1 : v),
    lerp: (a, b, t) => a + (b - a) * (t < 0 ? 0 : t > 1 ? 1 : t),
    // Mathf.RoundToInt / Round: banker's rounding (System.Math.Round)
    roundToInt: v => {
      const f = Math.floor(v), d = v - f;
      if (d > 0.5) return f + 1;
      if (d < 0.5) return f;
      return f % 2 === 0 ? f : f + 1;
    },
    sign: v => (v >= 0 ? 1 : -1), // Mathf.Sign: 1 for 0
    deltaAngle: (cur, target) => {
      let d = (target - cur) % 360;
      if (d < 0) d += 360;
      if (d > 180) d -= 360;
      return d;
    },
    // Mathf.Atan2 in degrees
    angle2: (y, x) => Math.atan2(y, x) * RAD,
    approximately: (a, b) => Math.abs(b - a) < Math.max(1e-6 * Math.max(Math.abs(a), Math.abs(b)), 1.17549435e-38 * 8)
  };

  // ---------------------------------------------------------------- RNG (one per runtime, seedable)
  function mulberry32(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---------------------------------------------------------------- Transform
  const V3_ZERO = Object.freeze([0, 0, 0]);
  const V3_ONE = Object.freeze([1, 1, 1]);
  const Q_ID = Object.freeze([0, 0, 0, 1]);

  class Transform {
    constructor(go, p, r, s) {
      this.go = go;
      this.localPosition = p ? [p[0], p[1], p[2] || 0] : [0, 0, 0];
      this.localRotation = r ? [r[0], r[1], r[2], r[3]] : [0, 0, 0, 1];
      this.localScale = s ? [s[0], s[1], s[2] === undefined ? 1 : s[2]] : [1, 1, 1];
      this.parent = null;
      this.children = [];
      this._world = null;
      this._rot = null;
    }

    // Invariant: a valid cache implies valid caches on every ancestor, so a dirty node has dirty descendants.
    _dirty() {
      if (this._world === null && this._rot === null) return;
      this._world = null;
      this._rot = null;
      for (const c of this.children) c._dirty();
    }

    setLocalPosition(v) {
      this.localPosition = [v[0], v[1], v[2] === undefined ? this.localPosition[2] : v[2]];
      this._dirty();
    }

    setLocalRotation(q) {
      this.localRotation = [q[0], q[1], q[2], q[3]];
      this._dirty();
    }

    setLocalEulerAngles(e) {
      this.setLocalRotation(quatFromEuler(e));
    }

    get localEulerAngles() {
      return eulerFromQuat(this.localRotation);
    }

    setLocalScale(v) {
      this.localScale = [v[0], v[1], v[2] === undefined ? this.localScale[2] : v[2]];
      this._dirty();
    }

    worldMatrix() {
      if (this._world === null) {
        const local = mat4TRS(this.localPosition, this.localRotation, this.localScale);
        this._world = this.parent ? mat4Mul(this.parent.worldMatrix(), local) : local;
      }
      return this._world;
    }

    getPosition() {
      const m = this.worldMatrix();
      return [m[12], m[13], m[14]];
    }

    setPosition(v) {
      const z = v[2] === undefined ? this.getPosition()[2] : v[2];
      this.setLocalPosition(this.parent ? mat4Point(mat4Invert(this.parent.worldMatrix()), [v[0], v[1], z]) : [v[0], v[1], z]);
    }

    getRotation() {
      if (this._rot === null) {
        this._rot = this.parent ? quatMul(this.parent.getRotation(), this.localRotation) : this.localRotation.slice();
      }
      return this._rot;
    }

    setRotation(q) {
      this.setLocalRotation(this.parent ? quatMul(quatInverse(this.parent.getRotation()), q) : q);
    }

    getEulerAngles() {
      return eulerFromQuat(this.getRotation());
    }

    setEulerAngles(e) {
      this.setRotation(quatFromEuler(e));
    }

    // Transform.lossyScale: diag(inverse(worldRotation) * worldRotationAndScale).
    get lossyScale() {
      const m = this.worldMatrix();
      const inv = rotMat3(quatInverse(this.getRotation()));
      const col = i => [m[i * 4], m[i * 4 + 1], m[i * 4 + 2]];
      const c0 = col(0), c1 = col(1), c2 = col(2);
      return [
        inv[0] * c0[0] + inv[1] * c0[1] + inv[2] * c0[2],
        inv[3] * c1[0] + inv[4] * c1[1] + inv[5] * c1[2],
        inv[6] * c2[0] + inv[7] * c2[1] + inv[8] * c2[2]
      ];
    }

    transformPoint(v) {
      return mat4Point(this.worldMatrix(), [v[0], v[1], v[2] || 0]);
    }

    inverseTransformPoint(v) {
      return mat4Point(mat4Invert(this.worldMatrix()), [v[0], v[1], v[2] || 0]);
    }

    transformDirection(v) {
      return quatRotate(this.getRotation(), [v[0], v[1], v[2] || 0]);
    }

    transformVector(v) {
      const m = this.worldMatrix();
      return [m[0] * v[0] + m[4] * v[1] + m[8] * (v[2] || 0), m[1] * v[0] + m[5] * v[1] + m[9] * (v[2] || 0),
        m[2] * v[0] + m[6] * v[1] + m[10] * (v[2] || 0)];
    }

    // Transform.Translate(translation, relativeTo): Self moves along the local axes (TransformDirection).
    translate(v, space = 'Self') {
      const d = space === 'World' ? v : this.transformDirection(v);
      const p = this.getPosition();
      this.setPosition([p[0] + d[0], p[1] + d[1], p[2] + (d[2] || 0)]);
    }

    // Transform.Rotate(eulers, relativeTo)
    rotate(e, space = 'Self') {
      const q = quatFromEuler(e);
      if (space === 'Self') this.setLocalRotation(quatMul(this.localRotation, q));
      else {
        const w = this.getRotation();
        this.setRotation(quatMul(w, quatMul(quatMul(quatInverse(w), q), w)));
      }
    }

    setParent(parent, worldPositionStays = true) {
      const p = parent instanceof GameObject ? parent.transform : parent || null;
      if (p === this.parent) return;
      let pos, rot, scale;
      if (worldPositionStays) {
        pos = this.getPosition();
        rot = this.getRotation().slice();
        scale = this.lossyScale;
      }
      if (this.parent) {
        const i = this.parent.children.indexOf(this);
        if (i >= 0) this.parent.children.splice(i, 1);
      } else this.go.rt._removeRoot(this.go);
      const wasActive = this.go.activeInHierarchy;
      this.parent = p;
      if (p) p.children.push(this);
      else this.go.rt._addRoot(this.go);
      this._world = null;
      this._rot = null;
      for (const c of this.children) c._dirty();
      if (worldPositionStays) {
        this.setRotation(rot);
        this.setPosition(pos);
        // Unity keeps lossyScale where it can (axis-aligned parents): local = lossy / parent lossy.
        const ps = p ? p.lossyScale : V3_ONE;
        this.setLocalScale([ps[0] ? scale[0] / ps[0] : 0, ps[1] ? scale[1] / ps[1] : 0, ps[2] ? scale[2] / ps[2] : 0]);
      }
      const nowActive = this.go.activeInHierarchy;
      if (wasActive !== nowActive) {
        if (nowActive) this.go.rt._activateTree(this.go);
        else this.go.rt._deactivateTree(this.go);
      }
    }

    get childCount() {
      return this.children.length;
    }

    getChild(i) {
      return this.children[i] || null;
    }

    getSiblingIndex() {
      return this.parent ? this.parent.children.indexOf(this) : this.go.rt.scene.indexOf(this.go);
    }

    get root() {
      let t = this;
      while (t.parent) t = t.parent;
      return t;
    }

    // Transform.Find: a name or a/b/c path below this transform, inactive children included.
    find(path) {
      let t = this;
      for (const part of String(path).split('/')) {
        if (part === '') continue;
        t = t.children.find(c => c.go.name === part) || null;
        if (!t) return null;
      }
      return t;
    }
  }

  // ---------------------------------------------------------------- GameObject / Component
  class Component {
    constructor(go, type, fields, def) {
      this.go = go;
      this.rt = go.rt;
      this.type = type;
      this.fields = fields || {};
      this.def = def || null;
      this.enabled = !(fields && fields.m_Enabled === 0) && !(fields && fields.enabled === false);
      this._awoken = false;
      this._live = false; // OnEnable called without OnDisable
      this._started = false;
      this._startQueued = false;
      this._seq = 0;
    }

    get behaviour() {
      return !this.def || this.def.behaviour !== false;
    }

    get transform() {
      return this.go.transform;
    }

    get gameObject() {
      return this.go;
    }

    setEnabled(v) {
      v = !!v;
      if (this.enabled === v) return;
      this.enabled = v;
      if (!this.go.activeInHierarchy || !this._awoken) return;
      if (v) this.rt._enableComponent(this);
      else this.rt._disableComponent(this);
    }

    is(type) {
      if (this.type === type) return true;
      const ext = this.def && this.def.extends;
      if (!ext) return false;
      return Array.isArray(ext) ? ext.includes(type) : ext === type;
    }
  }

  class GameObject {
    constructor(rt, name, opts = {}) {
      this.rt = rt;
      this.id = opts.id !== undefined ? opts.id : rt._newId();
      this.name = name;
      this.tag = opts.tag || 'Untagged';
      this.layer = opts.layer || 0;
      this.activeSelf = opts.active !== false;
      this.transform = new Transform(this, opts.position, opts.rotation, opts.scale);
      this.components = [];
      this.isPrefabAsset = !!opts.isPrefabAsset;
      this.prefab = opts.prefab || null;
      this.destroyed = false;
      this._inst = opts.inst || null; // template GameObject -> copy, shared by an instantiated tree (ref remap)
      this._scope = null; // null = scene, else the prefab key whose `{obj: n}` refs this object's data uses
      this._template = null;
      this._src = opts.src || null;
    }

    get activeInHierarchy() {
      if (this.isPrefabAsset || this.destroyed) return false;
      for (let t = this.transform; t; t = t.parent) if (!t.go.activeSelf) return false;
      return true;
    }

    get parent() {
      return this.transform.parent ? this.transform.parent.go : null;
    }

    get children() {
      return this.transform.children.map(t => t.go);
    }

    get gameObject() {
      return this;
    }

    setActive(v) {
      v = !!v;
      if (this.activeSelf === v || this.destroyed) return;
      const was = this.activeInHierarchy;
      this.activeSelf = v;
      const now = this.activeInHierarchy;
      if (!was && now) this.rt._activateTree(this);
      else if (was && !now) this.rt._deactivateTree(this);
    }

    compareTag(tag) {
      return this.tag === tag;
    }

    getComponent(type) {
      if (type === 'Transform') return this.transform;
      for (const c of this.components) if (c.is(type)) return c;
      return null;
    }

    getComponents(type) {
      return this.components.filter(c => c.is(type));
    }

    getComponentInChildren(type, includeInactive = false) {
      if (includeInactive || this.activeInHierarchy) {
        const c = this.getComponent(type);
        if (c && (includeInactive || !c.behaviour || c.enabled)) return c;
      }
      for (const t of this.transform.children) {
        const c = t.go.getComponentInChildren(type, includeInactive);
        if (c) return c;
      }
      return null;
    }

    getComponentsInChildren(type, includeInactive = false, out = []) {
      if (includeInactive || this.activeInHierarchy) for (const c of this.components) if (c.is(type)) out.push(c);
      for (const t of this.transform.children) t.go.getComponentsInChildren(type, includeInactive, out);
      return out;
    }

    getComponentInParent(type) {
      for (let g = this; g; g = g.parent) {
        const c = g.getComponent(type);
        if (c) return c;
      }
      return null;
    }

    addComponent(type, fields) {
      return this.rt._addComponent(this, type, fields, true);
    }

    get fsms() {
      const out = [];
      for (const c of this.components) if (c.fsm) out.push(c.fsm);
      return out;
    }

    // FSMUtility.LocateFSM
    fsm(name) {
      for (const c of this.components) if (c.fsm && c.fsm.name === name) return c.fsm;
      return null;
    }

    // FSMUtility.SendEventToGameObject: Fsm.Event on every PlayMakerFSM (enabled or not) of the object.
    sendEvent(name, recursive = false) {
      for (const c of this.components.slice()) if (c.fsm) c.fsm.event(name);
      if (recursive) for (const t of this.transform.children.slice()) t.go.sendEvent(name, true);
    }

    // FSMUtility.SendEventUpwards
    sendEventUpwards(name) {
      for (let g = this; g; g = g.parent) for (const c of g.components.slice()) if (c.fsm) c.fsm.event(name);
    }

    // Unity SendMessage: every component of an active object that implements the method.
    sendMessage(method, arg, requireReceiver = false) {
      if (!this.activeInHierarchy) return false;
      let found = false;
      for (const c of this.components.slice()) {
        const fn = c.def && c.def.methods && c.def.methods[method];
        if (fn) {
          found = true;
          fn(c, arg);
        }
      }
      if (!found) this.rt._missingMethod(this, method, requireReceiver);
      return found;
    }

    broadcastMessage(method, arg) {
      let found = false;
      const visit = g => {
        if (!g.activeInHierarchy) return;
        for (const c of g.components.slice()) {
          const fn = c.def && c.def.methods && c.def.methods[method];
          if (fn) {
            found = true;
            fn(c, arg);
          }
        }
        for (const t of g.transform.children.slice()) visit(t.go);
      };
      visit(this);
      if (!found) this.rt._missingMethod(this, method, false);
      return found;
    }

    sendMessageUpwards(method, arg) {
      let found = false;
      for (let g = this; g; g = g.parent) {
        if (!g.activeInHierarchy) continue;
        for (const c of g.components.slice()) {
          const fn = c.def && c.def.methods && c.def.methods[method];
          if (fn) {
            found = true;
            fn(c, arg);
          }
        }
      }
      if (!found) this.rt._missingMethod(this, method, false);
      return found;
    }

    get path() {
      const names = [];
      for (let t = this.transform; t; t = t.parent) names.unshift(t.go.name);
      return names.join('/');
    }

    toString() {
      return `GameObject(${this.path})`;
    }
  }

  // ---------------------------------------------------------------- PlayMaker: params and variables
  // Variable: { name, type, value }. Values: numbers, booleans, strings, arrays for vectors / colours / quaternions
  // / rects, GameObject|null, objects (asset handles), { elementType, values } arrays, ints for enums.
  const VAR_DEFAULT = {
    Float: 0, Int: 0, Bool: false, String: '', Vector2: [0, 0], Vector3: [0, 0, 0], Color: [0, 0, 0, 0],
    Rect: [0, 0, 0, 0], Quaternion: [0, 0, 0, 1], GameObject: null, Object: null, Material: null, Texture: null,
    Enum: 0, Array: null
  };

  // A param is a literal, a variable reference, None, an object reference or a structured value; the exporter's
  // encoding is decoded in `paramKind` / `fsm.value` only (local://unity-fight-schema.md).
  function isObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function paramVarName(raw) {
    return isObj(raw) && typeof raw.var === 'string' && raw.var !== '' ? raw.var : null;
  }

  // NamedVariable.IsNone (schema: { none: true }); absent params are default-constructed (not None).
  function paramIsNone(raw) {
    return isObj(raw) && raw.none === true;
  }

  // Schema §4: a ref is an object whose keys are all ref keys (and `prefab`, if present, a string); anything else
  // (e.g. PersonalObjectPool's `{prefab: {prefab: 'X'}, amount}`) is a serialised struct.
  const REF_KEYS = new Set(['obj', 'comp', 'type', 'prefab', 'scene', 'asset', 'builtin', 'excluded', 'missing']);
  function isRef(v) {
    if (!isObj(v)) return false;
    let any = false;
    for (const k in v) {
      if (!REF_KEYS.has(k)) return false;
      if (k !== 'comp' && k !== 'type') any = true;
    }
    return any && (v.prefab === undefined || typeof v.prefab === 'string');
  }

  function copyValue(v) {
    if (Array.isArray(v)) return v.slice();
    if (isObj(v) && Array.isArray(v.values) && 'elementType' in v) return { elementType: v.elementType, values: v.values.slice() };
    return v;
  }

  // C# float.ToString() ("G", 7 significant digits on Mono) / bool.ToString().
  function csFloatString(f) {
    if (!isFinite(f)) return f > 0 ? 'Infinity' : f < 0 ? '-Infinity' : 'NaN';
    if (f === 0) return '0';
    const a = Math.abs(f);
    if (a >= 1e15 || a < 1e-5) {
      const [m, e] = f.toExponential(6).split('e');
      const exp = +e;
      return `${String(+m)}E${exp < 0 ? '-' : '+'}${String(Math.abs(exp)).padStart(2, '0')}`;
    }
    return String(+f.toPrecision(7));
  }

  // NamedVariable.ToFloat / ToInt / ToString per variable type (FsmFloat.cs, FsmInt.cs, FsmBool.cs, FsmString.cs,
  // FsmGameObject.cs, FsmObject.cs, FsmEnum.cs); bases return 0.
  function castValue(v, type) {
    const val = v.value;
    const toInt = () => {
      switch (v.type) {
        case 'Float': return Math.trunc(val);
        case 'Int': case 'Enum': return val | 0;
        case 'Bool': return val ? 1 : 0;
        case 'String': { const f = parseFloat(val); return isFinite(f) ? Math.trunc(f) : 0; }
        default: return 0;
      }
    };
    switch (type) {
      case 'Float':
        if (v.type === 'Int') return val;
        if (v.type === 'String') { const f = parseFloat(val); return isFinite(f) ? f : 0; }
        return 0;
      case 'Int':
        return toInt();
      case 'Bool':
        return toInt() > 0;
      case 'String':
        switch (v.type) {
          case 'Float': return csFloatString(val);
          case 'Int': case 'Enum': return String(val);
          case 'Bool': return val ? 'True' : 'False';
          case 'GameObject': return val ? val.name : 'None';
          case 'Object': case 'Material': case 'Texture':
            return val ? `${val.name || (val.go && val.go.name) || ''} (${val.type || ''})` : 'None';
          case 'Vector2': case 'Vector3': case 'Color': case 'Quaternion':
            return `(${val.map(x => x.toFixed(2)).join(', ')})`;
          default: return '';
        }
      default:
        return copyValue(VAR_DEFAULT[type]);
    }
  }

  class Variable {
    constructor(name, type, value) {
      this.name = name;
      this.type = type;
      this.value = value;
    }
  }

  // ---------------------------------------------------------------- PlayMaker: actions
  class Action {
    constructor(def, data, state, index) {
      this.type = data.type;
      this.def = def;
      this.p = data.params || {};
      this.enabled = data.enabled !== false;
      this.state = state;
      this.fsm = state.fsm;
      this.rt = state.fsm.rt;
      this.go = state.fsm.go;
      this.index = index;
      this.active = false;
      this._finished = false;
      this.entered = false;
      this.blocksFinish = def && def.blocksFinish === false ? false : true;
      if (def && def.create) def.create(this);
    }

    // FsmStateAction.Finished setter: true clears `active`.
    get finished() {
      return this._finished;
    }

    set finished(v) {
      if (v) this.active = false;
      this._finished = v;
    }

    // A named variable found nowhere: PlayMaker gives the action a fresh variable of its own (schema `missing`).
    _missingVar(raw) {
      if (!this._mv) this._mv = new Map();
      let v = this._mv.get(raw);
      if (!v) this._mv.set(raw, (v = new Variable(raw.var, raw.type || '', null)));
      return v;
    }

    // FsmArray literal: one mutable copy per action.
    _literalArray(raw) {
      if (!this._la) this._la = new Map();
      let v = this._la.get(raw);
      if (!v) this._la.set(raw, (v = this.rt._arrayValue(raw, this.go)));
      return v;
    }

    get dt() {
      return this.rt.time.deltaTime;
    }

    // FsmStateAction.Finish
    finish() {
      if (!this._finished) {
        this.active = false;
        this._finished = true;
        this.state.finishedActions.push(this);
      }
    }

    // Fsm.Event(FsmEvent): null / '' events are dropped.
    event(name) {
      this.fsm.event(name);
    }

    get(field) {
      return this.fsm.value(this.p[field], this);
    }

    set(field, value) {
      return this.fsm.assign(this.p[field], value, this);
    }

    none(field) {
      return paramIsNone(this.p[field]);
    }

    has(field) {
      return this.p[field] !== undefined;
    }

    // The Variable a param refers to (local, global or the action's own `missing` one), or null.
    variable(field) {
      const raw = this.p[field];
      if (!isObj(raw)) return null;
      if (typeof raw.var === 'string' && raw.var !== '') return raw.missing ? this._missingVar(raw) : this.fsm.getVariable(raw.var);
      if (typeof raw.global === 'string') return this.rt.globals.get(raw.global) || null;
      return null;
    }

    // FsmOwnerDefault -> GameObject (Fsm.GetOwnerDefaultTarget)
    owner(field) {
      return this.fsm.ownerDefault(this.p[field], this);
    }

    target(field) {
      return this.fsm.eventTargetOf(this.p[field], this);
    }

    // Fsm.DelayedEvent(target, event, delay)
    delayedEvent(target, name, delay) {
      return this.fsm.delayedEvent(target, name, delay);
    }

    toString() {
      return `${this.fsm}:${this.state.name}#${this.index} ${this.type}`;
    }
  }

  // ---------------------------------------------------------------- PlayMaker: states
  class FsmState {
    constructor(fsm, data) {
      this.fsm = fsm;
      this.name = data.name;
      this.isSequence = !!(data.sequence || data.isSequence);
      this.data = data;
      this.transitions = [];
      this.actions = [];
      this.activeActions = [];
      this.finishedActions = [];
      this.active = false;
      this.finished = false;
      this.activeAction = null;
      this.activeActionIndex = 0;
      this.loopCount = 0;
      this.maxLoopCount = 0;
      this.stateTime = 0;
      this.handlesOnEvent = false;
    }

    // FsmState.OnEnter (FsmState.cs:274)
    onEnter() {
      this.loopCount++;
      if (this.loopCount > this.maxLoopCount) this.maxLoopCount = this.loopCount;
      this.active = true;
      this.finished = false;
      this.finishedActions.length = 0;
      this.stateTime = 0;
      this.activeActions.length = 0;
      if (this.activateActions(0)) this.checkAllActionsFinished();
    }

    // FsmState.ActivateActions (FsmState.cs:293): an event that switches state stops the later actions.
    activateActions(startIndex) {
      const fsm = this.fsm;
      for (let i = startIndex; i < this.actions.length; i++) {
        this.activeActionIndex = i;
        const a = this.actions[i];
        if (!a.enabled) {
          a.finished = true;
          continue;
        }
        this.activeAction = a;
        a.active = true;
        a.finished = false;
        a.entered = true;
        fsm.rt._enter(a);
        if (!a.finished) this.activeActions.push(a);
        if (fsm.switchToState) return false;
        if (!a.finished && this.isSequence) return false;
      }
      return true;
    }

    // FsmState.OnEvent
    onEvent(name) {
      for (let i = 0; i < this.activeActions.length; i++) {
        const a = this.activeActions[i];
        if (a && a.def && a.def.event && a.def.event(a, name)) return true;
      }
      return !!this.fsm.switchToState;
    }

    onFixedUpdate() {
      for (let i = 0; i < this.activeActions.length; i++) this.fsm.rt._call(this.activeActions[i], 'fixedUpdate');
      this.checkAllActionsFinished();
    }

    onUpdate() {
      if (!this.finished || this.activeActions.length !== 0) {
        this.stateTime += this.fsm.rt.time.deltaTime;
        for (let i = 0; i < this.activeActions.length; i++) this.fsm.rt._call(this.activeActions[i], 'update');
        this.checkAllActionsFinished();
      }
    }

    onLateUpdate() {
      for (let i = 0; i < this.activeActions.length; i++) this.fsm.rt._call(this.activeActions[i], 'lateUpdate');
      this.checkAllActionsFinished();
    }

    removeFinishedActions() {
      for (const a of this.finishedActions) {
        const i = this.activeActions.indexOf(a);
        if (i >= 0) this.activeActions.splice(i, 1);
      }
      this.finishedActions.length = 0;
    }

    // FsmState.CheckAllActionsFinished (FsmState.cs:573)
    checkAllActionsFinished() {
      if (this.finished || !this.active || this.fsm.switchToState) return;
      this.removeFinishedActions();
      if (this.activeActions.length === 0) {
        if (!this.isSequence || ++this.activeActionIndex >= this.actions.length || this.activateActions(this.activeActionIndex)) {
          this.finished = true;
          this.fsm.eventTo(null, 'FINISHED');
        }
        return;
      }
      for (const a of this.activeActions) if (a.blocksFinish) return;
      this.finished = true;
      this.fsm.eventTo(null, 'FINISHED');
    }

    // FsmState.OnExit: every action ever entered gets OnExit (Entered is never reset).
    onExit() {
      this.active = false;
      this.finished = false;
      for (const a of this.actions) {
        if (a.entered) {
          this.activeAction = a;
          this.fsm.rt._call(a, 'exit');
        }
      }
    }

    resetLoopCount() {
      this.loopCount = 0;
    }
  }

  // ---------------------------------------------------------------- PlayMaker: delayed events
  class DelayedEvent {
    constructor(fsm, target, name, delay) {
      this.fsm = fsm;
      this.target = target;
      this.name = name;
      this.timer = delay;
      this.delay = delay;
      this.fired = false;
      const rt = fsm.rt;
      this.eventData = Object.assign({}, rt.eventData, {
        sentByFsm: rt.executingFsm(), sentByState: rt.executingState(), sentByAction: rt.executingAction()
      });
    }

    get finished() {
      return this.fired;
    }

    // DelayedEvent.Update: fires once the timer is strictly below 0.
    update() {
      const rt = this.fsm.rt;
      this.timer -= rt.time.deltaTime;
      if (this.timer < 0) {
        const saved = rt.eventData;
        rt.eventData = this.eventData;
        if (!this.target) this.fsm.event(this.name);
        else this.fsm.eventTo(this.target, this.name);
        this.fsm.updateStateChanges();
        this.fired = true;
        this.eventData = null;
        rt.eventData = saved;
      }
    }
  }

  // ---------------------------------------------------------------- PlayMaker: Fsm
  const TARGET_SELF = Object.freeze({ target: 'Self' });
  const PHYSICS_EVENTS = Object.freeze({
    triggerEnter2D: 'TRIGGER ENTER 2D', triggerStay2D: 'TRIGGER STAY 2D', triggerExit2D: 'TRIGGER EXIT 2D',
    collisionEnter2D: 'COLLISION ENTER 2D', collisionStay2D: 'COLLISION STAY 2D', collisionExit2D: 'COLLISION EXIT 2D'
  });

  class Fsm {
    constructor(rt, comp, data) {
      this.rt = rt;
      this.component = comp;
      this.go = comp.go;
      // data = the component's `fsm` (schema §5); the state graph is the shared body in data.fsmBodies.
      this.data = data;
      const body = (data.body !== undefined && rt.data.fsmBodies && rt.data.fsmBodies[data.body]) || data;
      this.body = body;
      this.name = data.name || 'FSM';
      this.startState = body.startState !== undefined ? body.startState : data.startState;
      this.restartOnEnable = data.restartOnEnable !== false;
      this.resetVariablesOnEnable = !!data.resetVariablesOnEnable;
      this.keepDelayedEventsOnStateExit = !!data.keepDelayedEventsOnStateExit;
      this.maxLoopCountOverride = data.maxLoopCount || 0;
      this.manualUpdate = !!data.manualUpdate;
      this.states = new Map();
      this.stateList = [];
      this.globalTransitions = [];
      this.variables = new Map();
      this.defaultVariableValues = null;
      this.activeState = null;
      this.activeStateEntered = false;
      this.previousActiveState = null;
      this.switchToState = null;
      this.lastTransition = null;
      this.switchedState = false;
      this.started = false;
      this.finished = false;
      this.disableSent = false;
      this.initialized = false;
      this.preprocessed = false;
      this.delayedEvents = [];
      this.eventTarget = null;
      this.host = null;
      this.subFsms = [];
      // Serialised handle* flags (the build preprocessed the FSM); actions' preprocess may add more.
      this.handleFixedUpdate = false;
      this.handleLateUpdate = false;
      this.handleTriggerEnter2D = false;
      this.handleTriggerStay2D = false;
      this.handleTriggerExit2D = false;
      this.handleCollisionEnter2D = false;
      this.handleCollisionStay2D = false;
      this.handleCollisionExit2D = false;
      const handles = data.handles || {};
      for (const k of Object.keys(handles)) if (handles[k]) this['handle' + k[0].toUpperCase() + k.slice(1)] = true;
      this.outputEvents = data.outputEvents || [];
      this.triggerCollider2D = null;
      this.trigger2dName = '';
      this.collision2DInfo = null;
      this.collision2dName = '';
      this._buildVariables();
    }

    _buildVariables() {
      for (const v of this.rt._fsmVariables(this.data)) {
        this.variables.set(v.name, new Variable(v.name, v.type, this.rt._variableValue(v, this.go)));
      }
    }

    get maxLoopCount() {
      return this.maxLoopCountOverride > 0 ? this.maxLoopCountOverride : 1000;
    }

    get activeStateName() {
      return this.activeState ? this.activeState.name : '';
    }

    // Fsm.Active
    get active() {
      return !this.go.destroyed && !this.finished && this.activeState !== null;
    }

    getState(name) {
      return this.states.get(name) || null;
    }

    hasState(name) {
      return this.states.has(name);
    }

    // FsmVariables.GetVariable: the FSM's variables, then the globals.
    getVariable(name) {
      if (!name) return null;
      return this.variables.get(name) || this.rt.globals.get(name) || null;
    }

    // FsmVariables.GetFsmX(name).Value for another FSM's variable (GetFsm* / SetFsm* actions): a variable of
    // another type reads through CastVariable; a missing one reads the type's default.
    getCast(name, type) {
      const v = this.getVariable(name);
      if (!v) return copyValue(VAR_DEFAULT[type]);
      return v.type === type ? v.value : castValue(v, type);
    }

    // FsmVariables.GetFsmX(name).Value = value: lost when the variable is missing or of another type.
    setTyped(name, type, value) {
      const v = this.getVariable(name);
      if (!v || v.type !== type) return false;
      v.value = value;
      return true;
    }

    getValue(name) {
      const v = this.getVariable(name);
      return v ? v.value : undefined;
    }

    setVariable(name, value) {
      const v = this.getVariable(name);
      if (v) v.value = value;
      return !!v;
    }

    // --- params
    value(raw, a) {
      if (raw === null || raw === undefined) return null;
      if (typeof raw !== 'object') return raw;
      if (Array.isArray(raw)) return raw.map(x => this.value(x, a));
      if (typeof raw.var === 'string' && raw.var !== '') {
        if (raw.missing) return a ? a._missingVar(raw).value : null;
        const v = this.getVariable(raw.var);
        if (!v) return null;
        return raw.type && raw.type !== v.type && VAR_DEFAULT[raw.type] !== undefined ? castValue(v, raw.type) : v.value;
      }
      if (typeof raw.global === 'string') {
        const v = this.rt.globals.get(raw.global);
        if (!v) return null;
        return raw.type && raw.type !== v.type && VAR_DEFAULT[raw.type] !== undefined ? castValue(v, raw.type) : v.value;
      }
      // None reads the wrapper's own default value (FsmFloat 0, FsmString '', …) when the type is known.
      if (raw.none) return raw.type && VAR_DEFAULT[raw.type] !== undefined ? copyValue(VAR_DEFAULT[raw.type]) : null;
      if ('v' in raw) {
        // FsmArray literals are mutable per action (ArrayShuffle etc. change them in place).
        if (raw.elementType !== undefined && Array.isArray(raw.v)) return a ? a._literalArray(raw) : this.rt._arrayValue(raw, this.go);
        return this.rt._literal(raw.v, this.go);
      }
      if (isRef(raw)) return this.rt.ref(raw, this.go);
      return raw;
    }

    assign(raw, value, a) {
      if (!isObj(raw)) return false;
      if (typeof raw.var === 'string' && raw.var !== '') {
        if (raw.missing) {
          if (a) a._missingVar(raw).value = value;
          return !!a;
        }
        const v = this.getVariable(raw.var);
        if (!v) return false;
        // A param of another type than its variable is a CastVariable wrapper: writes go to the wrapper (lost).
        if (raw.type && raw.type !== v.type && VAR_DEFAULT[raw.type] !== undefined) return false;
        v.value = value;
        return true;
      }
      if (typeof raw.global === 'string') {
        const v = this.rt.globals.get(raw.global);
        if (v) v.value = value;
        return !!v;
      }
      return false;
    }

    // FsmOwnerDefault (Fsm.GetOwnerDefaultTarget / FSMUtility.GetSafe): { owner: true } | { gameObject }.
    ownerDefault(raw, a) {
      // An absent param is default-constructed (paramsMissing): new FsmOwnerDefault() = UseOwner.
      if (raw === undefined) return this.go;
      if (raw === null) return null;
      if (isObj(raw) && raw.owner === true) return this.go;
      const go = isObj(raw) && 'gameObject' in raw ? this.value(raw.gameObject, a) : this.value(raw, a);
      return go instanceof GameObject ? go : null;
    }

    // FsmEventTarget -> { target, excludeSelf, go, fsmName, sendToChildren, fsm }
    eventTargetOf(raw, a) {
      if (!isObj(raw)) return TARGET_SELF;
      const name = raw.target === undefined ? 'Self' : raw.target;
      if (name === 'Self') return TARGET_SELF;
      return {
        target: name,
        excludeSelf: !!this.value(raw.excludeSelf, a),
        go: name === 'GameObject' || name === 'GameObjectFSM' ? this.ownerDefault(raw.gameObject, a) : null,
        fsmName: this.value(raw.fsmName, a) || '',
        sendToChildren: !!this.value(raw.sendToChildren, a),
        fsm: name === 'FSMComponent' ? this.rt._fsmComponentRef(raw.fsmComponent, this.go) : null
      };
    }

    // --- lifecycle (Fsm.Init / Preprocess / Awake)
    init() {
      if (!this.initialized) {
        this.initialized = true;
        const rt = this.rt;
        for (const sd of this.body.states || []) {
          const s = new FsmState(this, sd);
          this.states.set(s.name, s);
          this.stateList.push(s);
        }
        for (const s of this.stateList) {
          s.transitions = (s.data.transitions || []).map(t => ({ event: t.event || '', to: this.getState(t.to), toName: t.to }));
          (s.data.actions || []).forEach((ad, i) => {
            const def = rt._actionDef(ad.type);
            s.actions.push(new Action(def, ad, s, i));
            if (def && def.event) s.handlesOnEvent = true;
          });
        }
        this.globalTransitions = (this.body.globalTransitions || []).map(t => ({ event: t.event || '', to: this.getState(t.to), toName: t.to }));
      }
      if (!this.preprocessed) {
        for (const s of this.stateList) for (const a of s.actions) if (a.def && a.def.preprocess) a.def.preprocess(a);
        // Fsm.CheckFsmEventsForEventHandlers (Fsm.cs:1923): a 2D physics system event among the FSM's events sets
        // its handle on the root FSM (the PlayMakerTrigger/Collision*2D proxy then forwards it).
        let root = this;
        while (root.host) root = root.host;
        for (const ev of this.body.events || []) {
          const name = typeof ev === 'string' ? ev : ev && ev.system ? ev.name : null;
          for (const [kind, sys] of Object.entries(PHYSICS_EVENTS)) {
            if (name === sys) root['handle' + kind[0].toUpperCase() + kind.slice(1)] = true;
          }
        }
        this.preprocessed = true;
      }
      for (const s of this.stateList) for (const a of s.actions) if (a.def && a.def.awake) a.def.awake(a);
    }

    // Fsm.OnEnable (Fsm.cs:2091)
    onEnable() {
      this.finished = false;
      this.disableSent = false;
      if (this.resetVariablesOnEnable) {
        if (!this.defaultVariableValues) this.defaultVariableValues = this._copyVariables();
        else this._applyVariables(this.defaultVariableValues);
      }
      if (this.activeState === null || this.restartOnEnable) {
        if (this.activeState !== null) this.activeState.onExit();
        this.activeState = this.getState(this.startState);
        this.activeStateEntered = false;
        if (this.started) this.start();
      }
    }

    _copyVariables() {
      const m = new Map();
      for (const [k, v] of this.variables) m.set(k, copyValue(v.value));
      return m;
    }

    _applyVariables(m) {
      for (const [k, v] of m) {
        const target = this.variables.get(k);
        if (target) target.value = copyValue(v);
      }
    }

    // Fsm.Start (Fsm.cs:2148)
    start() {
      this.started = true;
      this.finished = false;
      const rt = this.rt;
      rt.stack.push(this);
      if (this.activeState === null) {
        this.activeState = this.getState(this.startState);
        this.activeStateEntered = false;
      }
      this.switchToState = this.activeState;
      this.updateStateChanges();
      rt.stack.pop();
    }

    // Fsm.Update (Fsm.cs:2180)
    update() {
      if (this.go.destroyed) return;
      const rt = this.rt;
      rt.stack.push(this);
      if (!this.activeStateEntered) this.activeStateEntered = true; // Continue()
      this.updateDelayedEvents();
      if (this.activeState !== null) {
        this.activeState.onUpdate();
        this.updateStateChanges();
      }
      rt.stack.pop();
    }

    // Fsm.UpdateDelayedEvents: iterates a copy, so events killed by an earlier one's transition still count down.
    updateDelayedEvents() {
      const list = this.delayedEvents.slice();
      const removed = [];
      for (const d of list) {
        d.update();
        if (d.finished) removed.push(d);
      }
      for (const d of removed) {
        const i = this.delayedEvents.indexOf(d);
        if (i >= 0) this.delayedEvents.splice(i, 1);
      }
    }

    killDelayedEvents() {
      this.delayedEvents.length = 0;
    }

    fixedUpdate() {
      this.rt.stack.push(this);
      if (this.activeState !== null && this.activeStateEntered) {
        this.activeState.onFixedUpdate();
        this.updateStateChanges();
      }
      this.rt.stack.pop();
    }

    lateUpdate() {
      this.rt.stack.push(this);
      if (this.activeState !== null && this.activeStateEntered) {
        this.activeState.onLateUpdate();
        this.updateStateChanges();
      }
      this.rt.stack.pop();
    }

    // Fsm.OnDisable -> Stop
    onDisable() {
      this.stop();
    }

    stop() {
      if (!this.disableSent) {
        this.disableSent = true;
        this.processEvent('DISABLE');
      }
      if (this.restartOnEnable) {
        this.rt.stack.push(this);
        if (this.activeState !== null && this.activeStateEntered) this.exitState(this.activeState);
        this.activeState = null;
        this.lastTransition = null;
        this.switchedState = false;
        this.rt.stack.pop();
      }
      this.finished = true;
    }

    // Fsm.ProcessEvent (Fsm.cs:2318)
    processEvent(name, eventData) {
      if (!this.active || !name) return;
      if (!this.started) this.start();
      if (!this.active) return;
      const rt = this.rt;
      if (eventData) {
        rt.eventData.sentByFsm = eventData.sentByFsm;
        rt.eventData.sentByState = eventData.sentByState;
        rt.eventData.sentByAction = eventData.sentByAction;
      }
      rt.stack.push(this);
      if (this.switchToState || (this.activeState.handlesOnEvent && this.activeState.onEvent(name))) {
        rt.stack.pop();
        return;
      }
      for (const t of this.globalTransitions) {
        if (t.event === name && this.doTransition(t, true)) {
          rt.stack.pop();
          return;
        }
      }
      const transitions = this.activeState.transitions;
      for (const t of transitions) {
        if (t.event === name && this.doTransition(t, false)) {
          rt.stack.pop();
          return;
        }
      }
      rt.stack.pop();
      if (this.onOutputEvent && this.outputEvents.includes(name)) this.onOutputEvent(name);
    }

    // Fsm.Event(FsmEvent): to the FSM's EventTarget (null = self).
    event(name) {
      if (name === null || name === undefined || name === '') return;
      this.eventTo(this.eventTarget, name);
    }

    // Fsm.Event(FsmEventTarget, FsmEvent) (Fsm.cs:2425). `target` is a resolved target (eventTargetOf) or null.
    eventTo(target, name) {
      if (name === null || name === undefined || name === '') return;
      const rt = this.rt;
      rt.setEventDataSentByInfo();
      const t = target || TARGET_SELF;
      switch (t.target) {
        case 'Self':
          this.processEvent(name);
          break;
        case 'GameObject':
          this.broadcastEventToGameObject(t.go, name, rt.eventData, t.sendToChildren, t.excludeSelf);
          break;
        case 'GameObjectFSM':
          this.sendEventToFsmOnGameObject(t.go, t.fsmName, name);
          break;
        case 'FSMComponent':
          if (t.fsm) t.fsm.processEvent(name);
          break;
        case 'BroadcastAll':
          this.broadcastEvent(name, t.excludeSelf);
          break;
        case 'HostFSM':
          if (this.host) this.host.processEvent(name);
          break;
        case 'SubFSMs':
          for (const f of this.subFsms.slice()) f.processEvent(name);
          break;
        default:
          break;
      }
      if (rt.executingFsm() !== this) {
        rt.stack.push(this);
        this.updateStateChanges();
        rt.stack.pop();
      }
    }

    delayedEvent(target, name, delay) {
      const d = new DelayedEvent(this, target && target.target !== 'Self' ? target : target || null, name, delay);
      this.delayedEvents.push(d);
      return d;
    }

    // Fsm.BroadcastEvent: every FSM in FsmList.
    broadcastEvent(name, excludeSelf = false) {
      const rt = this.rt;
      const saved = Object.assign({}, rt.eventData);
      rt.setEventDataSentByInfo();
      const source = Object.assign({}, rt.eventData);
      for (const c of rt.fsmList.slice()) {
        const f = c.fsm;
        if (f && (!excludeSelf || f !== this)) {
          rt.eventData = Object.assign({}, source);
          f.processEvent(name);
        }
      }
      rt.eventData = saved;
    }

    // Fsm.BroadcastEventToGameObject
    broadcastEventToGameObject(go, name, eventData, sendToChildren, excludeSelf) {
      if (!go) return;
      const rt = this.rt;
      const saved = Object.assign({}, rt.eventData);
      rt.setEventDataSentByInfo();
      const list = [];
      for (const c of rt.fsmList) {
        if (c.go === go) list.push(c.fsm);
        else if (sendToChildren) {
          for (let t = c.go.transform; t; t = t.parent) {
            if (t === go.transform) {
              list.push(c.fsm);
              break;
            }
          }
        }
      }
      if (excludeSelf) {
        const i = list.indexOf(this);
        if (i >= 0) list.splice(i, 1);
      }
      for (const f of list) {
        rt.eventData = Object.assign({}, eventData);
        f.processEvent(name);
      }
      rt.eventData = saved;
    }

    // Fsm.SendEventToFsmOnGameObject
    sendEventToFsmOnGameObject(go, fsmName, name) {
      if (!go) return;
      const rt = this.rt;
      rt.setEventDataSentByInfo();
      const list = rt.fsmList.slice();
      if (!fsmName) {
        for (const c of list) if (c.go === go) c.fsm.processEvent(name);
        return;
      }
      for (const c of list) {
        if (c.go === go && c.fsm.name === fsmName) {
          c.fsm.processEvent(name);
          break;
        }
      }
    }

    setState(name) {
      this.switchState(this.getState(name));
    }

    // Fsm.UpdateStateChanges
    updateStateChanges() {
      while (this.switchToState) this.switchState(this.switchToState);
      for (const s of this.stateList) s.loopCount = 0;
      this.eventTarget = null;
    }

    // Fsm.DoTransition: immediate when the event came from another FSM / from outside.
    doTransition(t, isGlobal) {
      if (!t.to) return false;
      this.lastTransition = t;
      this.switchToState = t.to;
      this._lastEvent = t.event;
      this._lastGlobal = isGlobal;
      if (this.rt.eventData.sentByFsm !== this) this.updateStateChanges();
      return true;
    }

    switchState(to) {
      if (!to) return;
      const from = this.activeStateEntered ? this.activeState : null;
      if (this.activeState !== null && this.activeStateEntered) this.exitState(this.activeState);
      this.activeState = to;
      this.enterState(to, from);
    }

    gotoPreviousState() {
      if (this.previousActiveState) this.switchState(this.previousActiveState);
    }

    // Fsm.EnterState (Fsm.cs:2724)
    enterState(state, from) {
      this.eventTarget = null;
      this.switchedState = true;
      this.activeStateEntered = true;
      this.switchToState = null;
      const ev = this._lastEvent;
      this._lastEvent = null;
      if (this.rt.log) this.rt.log(this, from ? from.name : null, state.name, ev || null);
      if (state.loopCount >= this.maxLoopCount) {
        this.rt._error(`Loop count exceeded limit: ${this.maxLoopCount} in ${this} state ${state.name}`);
        this.component.setEnabled(false);
        return;
      }
      state.onEnter();
    }

    // Fsm.ExitState
    exitState(state) {
      this.previousActiveState = state;
      this.activeState = null;
      state.onExit();
      if (!this.keepDelayedEventsOnStateExit) this.killDelayedEvents();
    }

    // Fsm.OnTriggerEnter2D … OnCollisionExit2D (Fsm.cs:3143) for the PlayMaker*2D proxies (FSMs of the collider's
    // object): kind = 'triggerEnter2D' | 'triggerStay2D' | 'triggerExit2D' | 'collisionEnter2D' | …; `info` is
    // the other Collider2D (trigger) or the Collision2D record (UnityComponents). Action hooks of the same names.
    physicsEvent(kind, info) {
      const flag = 'handle' + kind[0].toUpperCase() + kind.slice(1);
      if (!this.active || !this[flag]) return;
      const rt = this.rt;
      rt.stack.push(this);
      if (kind.startsWith('trigger')) {
        this.triggerCollider2D = info;
        this.trigger2dName = info && info.go ? info.go.name : '';
      } else {
        this.collision2DInfo = info;
        this.collision2dName = info && info.gameObject ? info.gameObject.name : info && info.go ? info.go.name : '';
      }
      // FsmState.OnTriggerEnter2D etc.: every active action, finished ones removed, "handled" = switching.
      const state = this.activeState;
      for (let i = 0; i < state.activeActions.length; i++) {
        const a = state.activeActions[i];
        const fn = a.def && a.def[kind];
        if (fn) fn(a, info);
      }
      state.removeFinishedActions();
      if (!this.switchToState) this.event(PHYSICS_EVENTS[kind]);
      this.updateStateChanges();
      rt.stack.pop();
    }

    onDestroy() {
      this.delayedEvents.length = 0;
    }

    toString() {
      return `${this.go.path}:${this.name}`;
    }
  }

  // ---------------------------------------------------------------- PlayMakerFSM component (PlayMakerFSM.cs)
  component('PlayMakerFSM', {
    extends: ['MonoBehaviour', 'Behaviour'],
    order: 0,
    create(c) {
      c.fsm = new Fsm(c.rt, c, c.fields.fsm || c.fields);
    },
    awake(c) {
      c.fsm.init();
    },
    onEnable(c) {
      c.rt.fsmList.push(c);
      c.fsm.onEnable();
    },
    start(c) {
      if (!c.fsm.started) c.fsm.start();
    },
    update(c) {
      if (!c.fsm.finished && !c.fsm.manualUpdate) c.fsm.update();
    },
    // PlayMakerFixedUpdate / PlayMakerLateUpdate proxies: only for FSMs whose actions asked for them.
    fixedUpdate(c) {
      if (c.fsm.active && c.fsm.handleFixedUpdate) c.fsm.fixedUpdate();
    },
    lateUpdate(c) {
      if (c.fsm.active && c.fsm.handleLateUpdate) c.fsm.lateUpdate();
    },
    onDisable(c) {
      if (c.fsm.started) c.fsm.event('DISABLE');
      const i = c.rt.fsmList.indexOf(c);
      if (i >= 0) c.rt.fsmList.splice(i, 1);
      if (!c.fsm.finished) c.fsm.onDisable();
    },
    onDestroy(c) {
      const i = c.rt.fsmList.indexOf(c);
      if (i >= 0) c.rt.fsmList.splice(i, 1);
      c.fsm.onDestroy();
    },
    methods: {
      SendEvent(c, name) {
        c.fsm.event(name);
      },
      SetState(c, name) {
        c.fsm.setState(name);
      }
    }
  });

  // ---------------------------------------------------------------- RunFSM (sub-FSMs from FsmTemplates)
  // RunFSM.cs / RunFSMAction.cs / FsmTemplateControl.cs / FsmVarOverride.cs / Fsm.CreateSubFsm.
  // FsmEvent.AddSystemEvents (FsmEvent.cs:486): the system events RunFSMAction.Event forwards.
  const SYSTEM_EVENTS = new Set(['FINISHED', 'DISABLE', 'BECAME INVISIBLE', 'BECAME VISIBLE', 'LEVEL LOADED',
    'MOUSE DOWN', 'MOUSE DRAG', 'MOUSE ENTER', 'MOUSE EXIT', 'MOUSE OVER', 'MOUSE UP', 'MOUSE UP AS BUTTON',
    'COLLISION ENTER', 'COLLISION EXIT', 'COLLISION STAY', 'CONTROLLER COLLIDER HIT', 'TRIGGER ENTER', 'TRIGGER EXIT',
    'TRIGGER STAY', 'COLLISION ENTER 2D', 'COLLISION EXIT 2D', 'COLLISION STAY 2D', 'TRIGGER ENTER 2D',
    'TRIGGER EXIT 2D', 'TRIGGER STAY 2D', 'APPLICATION FOCUS', 'APPLICATION PAUSE', 'APPLICATION QUIT',
    'PARTICLE COLLISION', 'JOINT BREAK', 'JOINT BREAK 2D']);

  // FsmVar.ApplyValueTo: the target gets the FsmVar's value of the TARGET's type (another type: its default).
  function fsmVarApply(rt, fsmVarType, value, target) {
    if (!target) return;
    target.value = fsmVarType === target.type ? copyValue(value) : copyValue(VAR_DEFAULT[target.type]);
  }

  // FsmVar.GetValueFrom(variable): typed read with ToFloat / ToInt / ToString casts.
  function fsmVarRead(variable, type) {
    if (!variable) return undefined;
    return variable.type === type ? variable.value : castValue(variable, type);
  }

  action('RunFSM', {
    owner: 'FsmCore',
    // Awake: HandlesOnEvent; CreateSubFsm when the control targets a template.
    awake(a) {
      const ctl = a.p.fsmTemplateControl || {};
      const tpl = ctl.target ? a.rt.ref(ctl.target, a.go) : null;
      a.runFsm = null;
      a.restart = false;
      if (tpl && tpl.type === 'FsmTemplate' && tpl.fsm) {
        const f = new Fsm(a.rt, a.fsm.component, tpl.fsm);
        f.host = a.fsm;
        f.init();
        a.fsm.subFsms.push(f);
        a.runFsm = f;
        // FsmTemplateControl.InstantiateFsm applies the overrides once at creation.
        runFsmApplyOverrides(a, false);
      }
    },
    enter(a) {
      const f = a.runFsm;
      if (!f) {
        a.finish();
        return;
      }
      runFsmApplyOverrides(a, true);
      f.onEnable();
      f.onOutputEvent = name => {
        runFsmUpdateOutput(a);
        const map = (a.p.fsmTemplateControl.outputEvents || []).find(m => m && (m.fromEvent === name || (m.fromEvent && m.fromEvent.name === name)));
        const to = map ? (typeof map.toEvent === 'string' ? map.toEvent : map.toEvent && map.toEvent.name) : null;
        if (to) a.event(to);
      };
      if (!f.started) f.start();
      runFsmUpdateOutput(a);
      runFsmCheckFinished(a);
    },
    update(a) {
      if (a.restart) {
        a.def.enter(a);
        a.restart = false;
      } else if (a.runFsm) {
        a.runFsm.update();
        runFsmUpdateOutput(a);
        runFsmCheckFinished(a);
      } else a.finish();
    },
    fixedUpdate(a) {
      if (a.runFsm) {
        a.runFsm.fixedUpdate();
        runFsmCheckFinished(a);
      } else a.finish();
    },
    lateUpdate(a) {
      if (a.runFsm) {
        a.runFsm.lateUpdate();
        runFsmUpdateOutput(a);
        runFsmCheckFinished(a);
      } else a.finish();
    },
    // RunFSM.OnExit only unhooks the output events (RunFSMAction.OnExit's Stop() is overridden away).
    exit(a) {
      if (a.runFsm) a.runFsm.onOutputEvent = null;
    },
    // RunFSMAction.Event: global and system events are forwarded to the sub-FSM.
    event(a, name) {
      if (a.runFsm && (a.rt.globalEvents.has(name) || SYSTEM_EVENTS.has(name))) a.runFsm.event(name);
      return false;
    },
    triggerEnter2D(a, o) { if (a.runFsm) a.runFsm.physicsEvent('triggerEnter2D', o); },
    triggerStay2D(a, o) { if (a.runFsm) a.runFsm.physicsEvent('triggerStay2D', o); },
    triggerExit2D(a, o) { if (a.runFsm) a.runFsm.physicsEvent('triggerExit2D', o); },
    collisionEnter2D(a, o) { if (a.runFsm) a.runFsm.physicsEvent('collisionEnter2D', o); },
    collisionStay2D(a, o) { if (a.runFsm) a.runFsm.physicsEvent('collisionStay2D', o); },
    collisionExit2D(a, o) { if (a.runFsm) a.runFsm.physicsEvent('collisionExit2D', o); }
  });

  // FsmTemplateControl.UpdateValues (inputs read from the host's variables) + ApplyOverrides (into the sub-FSM).
  function runFsmApplyOverrides(a, update) {
    const ctl = a.p.fsmTemplateControl || {};
    if (!a._inputs) a._inputs = (ctl.inputVariables || []).map(o => ({ name: o.variable && o.variable.name, fsmVar: o.fsmVar || {}, value: undefined }));
    for (const o of a._inputs) {
      const fv = o.fsmVar;
      if (o.value === undefined || update) {
        if (typeof fv.var === 'string' && fv.var !== '') {
          const got = fsmVarRead(a.fsm.getVariable(fv.var), fv.type);
          if (got !== undefined) o.value = got;
        }
        if (o.value === undefined) o.value = 'v' in fv ? a.rt._literal(fv.v, a.go) : copyValue(VAR_DEFAULT[fv.type]);
      }
      fsmVarApply(a.rt, fv.type, o.value, a.runFsm.getVariable(o.name));
    }
  }

  // FsmTemplateControl.UpdateOutput: sub-FSM variable -> host variable (FsmVarOverride.Update).
  function runFsmUpdateOutput(a) {
    for (const o of a.p.fsmTemplateControl.outputVariables || []) {
      const fv = o.fsmVar || {};
      const from = a.runFsm.getVariable(o.variable && o.variable.name);
      const to = typeof fv.var === 'string' ? a.fsm.getVariable(fv.var) : null;
      const v = fsmVarRead(from, fv.type);
      if (v !== undefined) fsmVarApply(a.rt, fv.type, v, to);
    }
  }

  // RunFSM.CheckIfFinished
  function runFsmCheckFinished(a) {
    const f = a.runFsm;
    if (!f) a.finish();
    else if (f.finished) {
      if (!a.p.everyFrame) {
        a.finish();
        a.event(a.get('finishEvent'));
      } else a.restart = true;
    }
  }

  // ---------------------------------------------------------------- platform FSMs
  // Stand-ins for FSMs of objects the export does not run (the hero, camera, managers): registered as PlayMakerFSM
  // components so every event path, GetFsm* / SetFsm* and go.fsm(name) reach them; events go to `onEvent`.
  class PlatformFsm {
    constructor(rt, comp, name, opts) {
      this.rt = rt;
      this.component = comp;
      this.go = comp.go;
      this.name = name;
      this.platform = true;
      this.onEvent = opts.onEvent || null;
      this.variables = new Map();
      for (const v of opts.variables || []) this.variables.set(v.name, new Variable(v.name, v.type, rt._variableValue(v, comp.go)));
      this.activeState = null;
      this.activeStateName = '';
      this.started = true;
      this.finished = false;
      this.states = new Map();
      this.stateList = [];
      this.globalTransitions = [];
      this.eventTarget = null;
      this.handleFixedUpdate = false;
      this.handleLateUpdate = false;
    }

    get active() {
      return !this.go.destroyed && this.component._live;
    }

    processEvent(name) {
      if (this.active && name && this.onEvent) this.onEvent(name, this.rt.eventData);
    }

    event(name) {
      this.processEvent(name);
    }

    eventTo(target, name) {
      Fsm.prototype.eventTo.call(this, target, name);
    }

    updateStateChanges() {}
    physicsEvent() {}

    toString() {
      return `${this.go.path}:${this.name}`;
    }
  }
  for (const m of ['getVariable', 'getValue', 'setVariable', 'getCast', 'setTyped', 'broadcastEvent',
    'broadcastEventToGameObject', 'sendEventToFsmOnGameObject']) PlatformFsm.prototype[m] = Fsm.prototype[m];

  component('PlatformFSM', {
    extends: ['PlayMakerFSM', 'MonoBehaviour', 'Behaviour'],
    onEnable(c) {
      c.rt.fsmList.push(c);
    },
    onDisable(c) {
      const i = c.rt.fsmList.indexOf(c);
      if (i >= 0) c.rt.fsmList.splice(i, 1);
    },
    onDestroy(c) {
      const i = c.rt.fsmList.indexOf(c);
      if (i >= 0) c.rt.fsmList.splice(i, 1);
    }
  });

  // ---------------------------------------------------------------- Runtime
  class Runtime {
    constructor(data, opts = {}) {
      this.data = data || {};
      this.api = opts.api || null;
      this.hooks = Object.assign({}, opts.hooks);
      this.log = opts.log || null;
      this.warn = opts.warn || ((...a) => (typeof console !== 'undefined' ? console.warn(...a) : null));
      this.strict = !!opts.strict;
      // Application.isEditor (CheckIsInEditor): false as in the shipped game unless the boss config asks otherwise.
      this.isEditor = !!opts.isEditor;
      // PlayerData seen by the FSMs (PlayerDataBoolTest, GetPlayerDataBool, SetPlayerDataVariable…): the boss
      // config's values; writes stay in this run. Absent fields read C#'s default (false / 0 / '').
      this.playerData = Object.assign({}, opts.playerData);
      // GameSettings the FSMs read (CheckBackerCreditsSetting: backerCredits); absent = the game's default.
      this.gameSettings = Object.assign({}, opts.gameSettings);
      // CameraRenderHooks (ObjectJitterOnRender etc.): the renderer calls preCull fns before drawing a frame and
      // postRender fns after it, with the camera name ('MainCamera').
      this.cameraRenderHooks = { preCull: [], postRender: [] };
      this.random = mulberry32(opts.seed === undefined ? 1 : opts.seed);
      this.time = {
        time: 0, deltaTime: 0, fixedDeltaTime: 0.02, fixedTime: 0, frameCount: 0, timeScale: 1,
        unscaledDeltaTime: 0, inFixedStep: false, realtimeSinceStartup: 0
      };
      this._fixedAcc = 0;
      this.objects = new Map();
      this.scene = [];
      this.prefabs = new Map();
      this.globals = new Map();
      this.fsmList = [];
      this.stack = [];
      this.eventData = {};
      this.missing = new Map();
      this.missingMethods = new Map();
      this.errors = [];
      this.pool = new ObjectPool(this);
      this.eventRegister = new Map(); // EventRegister: event name -> [EventRegister components]
      this._nextId = 1;
      this._comps = [];
      this._compsAdded = [];
      this._startQueue = [];
      this._destroyQueue = [];
      this._compSeq = 0;
      this._loaded = false;
      this._sceneObjs = []; // scene objects by export id (schema §2)
      this._prefabObjs = new Map(); // prefab key -> template objects by export id
      this.globalEvents = new Set(this.data.globals && this.data.globals.events || []);
      for (const key of Object.keys(this.data.fsmBodies || {})) {
        for (const e of this.data.fsmBodies[key].events || []) if (e.global) this.globalEvents.add(e.name);
      }
      this._buildGlobals();
      this._build();
    }

    // --- RNG: UnityEngine.Random
    range(min, max) {
      return min + (max - min) * this.random();
    }

    rangeInt(min, max) {
      if (max <= min) return min;
      return min + Math.floor(this.random() * (max - min));
    }

    // --- execution stack (FsmExecutionStack)
    executingFsm() {
      return this.stack.length ? this.stack[this.stack.length - 1] : null;
    }

    executingState() {
      const f = this.executingFsm();
      return f ? f.activeState : null;
    }

    executingAction() {
      const s = this.executingState();
      return s ? s.activeAction : null;
    }

    setEventDataSentByInfo() {
      this.eventData.sentByFsm = this.executingFsm();
      this.eventData.sentByState = this.executingState();
      this.eventData.sentByAction = this.executingAction();
    }

    // --- action dispatch
    _actionDef(type) {
      const def = ACTIONS.get(type);
      if (def) return def;
      this.missing.set(type, (this.missing.get(type) || 0) + 1);
      return null;
    }

    _enter(a) {
      if (a.def) {
        if (a.def.enter) a.def.enter(a);
        return;
      }
      // No implementation: logged once per type, a no-op that finishes at once.
      if (!loggedMissing.has(a.type)) {
        loggedMissing.add(a.type);
        this.warn(`[3a/fsm-2d] no implementation for action ${a.type} (first: ${a})`);
      }
      a.finish();
    }

    _call(a, hook) {
      const fn = a.def && a.def[hook];
      if (fn) fn(a);
    }

    _error(msg) {
      this.errors.push(msg);
      this.warn(`[3a/fsm-2d] ${msg}`);
    }

    _missingMethod(go, method, requireReceiver) {
      const key = method;
      if (!this.missingMethods.has(key)) {
        this.missingMethods.set(key, go.path);
        this.warn(`[3a/fsm-2d] no component method ${method} on ${go.path}${requireReceiver ? ' (required)' : ''}`);
      }
    }

    // --- data decoding (encoding: local://unity-fight-schema.md)
    _newId() {
      return `#${this._nextId++}`;
    }

    _buildGlobals() {
      const g = this.data.globals;
      if (!g) return;
      for (const v of g.variables || []) this.globals.set(v.name, new Variable(v.name, v.type, this._variableValue(v, null)));
    }

    // FSM variables (schema §6): [{ name, type, value, objectType, elementType, enumType }].
    _fsmVariables(fsmData) {
      return fsmData.variables || [];
    }

    _variableValue(v, go) {
      switch (v.type) {
        case 'GameObject':
        case 'Object':
        case 'Material':
        case 'Texture':
          return this.ref(v.value, go);
        case 'Array':
          return this._arrayValue({ v: v.value || [], elementType: v.elementType, objectType: v.objectType }, go);
        default:
          return v.value === undefined || v.value === null ? copyValue(VAR_DEFAULT[v.type]) : copyValue(v.value);
      }
    }

    // A literal param value: object references resolve in the context of `go` (prefab instance remap).
    _literal(v, go) {
      return isRef(v) ? this.ref(v, go) : v;
    }

    // FsmArray value: { elementType, objectType, values } (a fresh, mutable copy).
    _arrayValue(raw, go) {
      if (!raw) return null;
      const values = raw.v || raw.values || [];
      const objects = raw.elementType === 'GameObject' || raw.elementType === 'Object' || raw.elementType === 'Material' || raw.elementType === 'Texture';
      return {
        elementType: raw.elementType, objectType: raw.objectType,
        values: objects ? values.map(x => this.ref(x, go)) : values.map(copyValue)
      };
    }

    asset(key) {
      const a = this.data.assets && this.data.assets[key];
      if (!a) return null;
      if (a.key === undefined) Object.defineProperty(a, 'key', { value: key, enumerable: false });
      return a;
    }

    // Object reference (schema §4) -> GameObject | Component | Transform | asset | null, in the scope of `go`.
    ref(value, go) {
      if (value === null || value === undefined) return null;
      if (value instanceof GameObject || value instanceof Component || value instanceof Transform) return value;
      if (!isObj(value)) return null;
      if (!isRef(value)) return null;
      if ('asset' in value) return this.asset(value.asset);
      if ('missing' in value || 'excluded' in value) return null;
      if ('builtin' in value) return value; // engine resource handle ({builtin: 'Mesh:Plane'})
      let target = null;
      if ('prefab' in value) {
        target = value.obj !== undefined ? (this._prefabObjs.get(value.prefab) || [])[value.obj] || null : this.prefabs.get(value.prefab) || null;
      } else if ('scene' in value) {
        target = this._sceneObjs[value.scene] || null;
      } else if ('obj' in value) {
        const scope = go ? go._scope : null;
        const list = scope === null ? this._sceneObjs : this._prefabObjs.get(scope) || [];
        target = list[value.obj] || null;
        if (target && go && go._inst) target = go._inst.get(target) || target;
      } else return null;
      if (!target || value.comp === undefined) return target;
      const c = target.components[value.comp];
      if (!c || c._destroyed) return null;
      return c.type === 'Transform' ? target.transform : c;
    }

    _fsmComponentRef(raw, go) {
      const c = this.ref(raw, go);
      return c && c.fsm ? c.fsm : null;
    }

    // --- object construction (schema §2–3): every scope's GameObjects first, then all components (refs resolve).
    _build() {
      const d = this.data;
      const pending = [];
      this._sceneObjs = this._buildNodes(d.objects || [], null, pending);
      const prefabs = d.prefabs || {};
      for (const key of Object.keys(prefabs)) {
        const p = prefabs[key];
        const gos = this._buildNodes(p.objects || [], key, pending);
        this._prefabObjs.set(key, gos);
        const rootGo = gos[p.root || 0];
        if (rootGo) this.prefabs.set(key, rootGo);
      }
      const roots = Array.isArray(d.roots) ? d.roots.map(i => this._sceneObjs[i]).filter(Boolean) : [];
      for (const go of this._sceneObjs) if (!go.transform.parent && !roots.includes(go)) roots.push(go);
      this.scene.push(...roots);
      this._createComponents(pending);
    }

    _buildNodes(nodes, scope, pending) {
      const isPrefab = scope !== null;
      const gos = nodes.map((n, i) => {
        const go = new GameObject(this, n.name, {
          id: isPrefab ? `${scope}:${i}` : i, tag: n.tag, layer: n.layer, active: n.active !== false,
          position: n.position, rotation: n.rotation, scale: n.scale, isPrefabAsset: isPrefab, prefab: scope, src: n
        });
        go._scope = scope;
        if (!isPrefab) this.objects.set(go.id, go);
        return go;
      });
      gos.forEach((go, i) => {
        const kids = nodes[i].children || [];
        for (const k of kids) {
          const child = gos[k];
          if (!child) continue;
          child.transform.parent = go.transform;
          go.transform.children.push(child.transform);
        }
      });
      for (const go of gos) for (const cd of go._src.components || []) pending.push(this._addComponent(go, cd.type, cd, false, true));
      return gos;
    }

    _createComponents(list) {
      for (const c of list) if (c.def && c.def.create) c.def.create(c);
    }

    _addComponent(go, type, fields, live, deferCreate = false) {
      const def = COMPONENTS.get(type) || null;
      const c = new Component(go, type, fields, def);
      go.components.push(c);
      if (!deferCreate && def && def.create) def.create(c);
      if (!go.isPrefabAsset) {
        c._seq = this._compSeq++;
        this._compsAdded.push(c);
        if (live && go.activeInHierarchy) this._awakeEnable(c);
      }
      return c;
    }

    // Object.Instantiate: deep copy built from the template's data (+ the source's current transform / active /
    // layer / tag); refs inside the copied tree map to the copy.
    instantiate(template, opts = {}) {
      if (!template) return null;
      const src = template instanceof GameObject ? template : this.prefabs.get(template) || null;
      if (!src || src.destroyed) return null;
      const inst = new Map();
      const pending = [];
      const copy = this._cloneTree(src, inst, null, pending);
      const t = copy.transform;
      const parent = opts.parent ? (opts.parent instanceof GameObject ? opts.parent.transform : opts.parent) : null;
      if (parent) {
        t.parent = parent;
        parent.children.push(t);
      } else this.scene.push(copy);
      t._world = null;
      t._rot = null;
      if (opts.position) {
        // Instantiate(original, position, rotation[, parent]): world pose.
        t.setPosition(opts.position);
        t.setRotation(opts.rotation || Q_ID);
      } else if (parent && opts.worldPositionStays !== false) {
        // Instantiate(original, parent, worldPositionStays: true): the original's world pose.
        t.setPosition(src.transform.getPosition());
        t.setRotation(src.transform.getRotation());
      }
      this._createComponents(pending);
      if (copy.activeInHierarchy) this._activateTree(copy);
      return copy;
    }

    _cloneTree(src, inst, parentCopy, pending) {
      const s = src.transform;
      const copy = new GameObject(this, src.name, {
        tag: src.tag, layer: src.layer, active: src.activeSelf, position: s.localPosition, rotation: s.localRotation,
        scale: s.localScale, prefab: src.prefab, inst, src: src._src
      });
      copy._scope = src._scope;
      copy._template = src._template || src;
      inst.set(copy._template, copy);
      this.objects.set(copy.id, copy);
      if (parentCopy) {
        copy.transform.parent = parentCopy.transform;
        parentCopy.transform.children.push(copy.transform);
      }
      for (const c of src.components) if (!c._destroyed) pending.push(this._addComponent(copy, c.type, c.fields, false, true));
      for (const t of s.children) this._cloneTree(t.go, inst, copy, pending);
      return copy;
    }

    // EventRegister.SendEvent(eventName, excludeGameObject) (static; the component lives in actions-core.js).
    sendEventRegister(name, excludeGameObject = null) {
      const ER = Fsm2D.EventRegister;
      if (ER) ER.sendEvent(this, name, excludeGameObject);
      else this._error(`EventRegister not loaded (SendEvent ${name})`);
    }

    // A platform FSM (see PlatformFsm) on `go`: { variables: [{ name, type, value }], onEvent(name, eventData) }.
    addPlatformFsm(go, name, opts = {}) {
      const c = this._addComponent(go, 'PlatformFSM', { name }, false, true);
      c.fsm = new PlatformFsm(this, c, name, opts);
      if (go.activeInHierarchy) this._awakeEnable(c);
      return c.fsm;
    }

    // GameObject constructor (CreateEmptyObject, factories' proxies).
    createObject(name, opts = {}) {
      const go = new GameObject(this, name || 'New Game Object', opts);
      this.objects.set(go.id, go);
      const parent = opts.parent ? (opts.parent instanceof GameObject ? opts.parent.transform : opts.parent) : null;
      if (parent) {
        go.transform.parent = parent;
        parent.children.push(go.transform);
      } else this.scene.push(go);
      return go;
    }

    _addRoot(go) {
      if (!go.isPrefabAsset && !this.scene.includes(go)) this.scene.push(go);
    }

    _removeRoot(go) {
      const i = this.scene.indexOf(go);
      if (i >= 0) this.scene.splice(i, 1);
    }

    // Object.Destroy: deferred to the end of the frame (delay in seconds supported).
    destroy(target, delay = 0) {
      if (!target) return;
      if (delay > 0) {
        this._destroyQueue.push({ target, at: this.time.time + delay });
        return;
      }
      this._destroyQueue.push({ target, at: -Infinity });
    }

    destroyImmediate(target) {
      if (target instanceof Component) {
        if (target._live) this._disableComponent(target);
        if (target.def && target.def.onDestroy && target._awoken) target.def.onDestroy(target);
        const i = target.go.components.indexOf(target);
        if (i >= 0) target.go.components.splice(i, 1);
        target._destroyed = true;
        return;
      }
      const go = target;
      if (!(go instanceof GameObject) || go.destroyed) return;
      if (go.activeInHierarchy) this._deactivateTree(go);
      const kill = g => {
        for (const c of g.components) {
          if (c.def && c.def.onDestroy && c._awoken) c.def.onDestroy(c);
          c._destroyed = true;
        }
        for (const t of g.transform.children) kill(t.go);
        g.destroyed = true;
        this.objects.delete(g.id);
        this.pool._forget(g);
      };
      kill(go);
      if (go.transform.parent) {
        const sib = go.transform.parent.children;
        const i = sib.indexOf(go.transform);
        if (i >= 0) sib.splice(i, 1);
      } else this._removeRoot(go);
    }

    _flushDestroys() {
      if (!this._destroyQueue.length) return;
      const now = this.time.time;
      const keep = [];
      const due = [];
      for (const d of this._destroyQueue) (d.at <= now ? due : keep).push(d);
      this._destroyQueue = keep;
      for (const d of due) this.destroyImmediate(d.target);
      if (due.length) this._comps = this._comps.filter(c => !c._destroyed);
    }

    // --- lifecycle
    _awakeEnable(c) {
      if (!c._awoken) {
        c._awoken = true;
        if (c.def && c.def.awake) this._invoke(c, c.def.awake);
      }
      if (c.enabled && c.behaviour && !c._live && c.go.activeInHierarchy && !c._destroyed) this._enableComponent(c);
    }

    _enableComponent(c) {
      if (c._live) return;
      c._live = true;
      if (c.def && c.def.onEnable) this._invoke(c, c.def.onEnable);
      if (!c._started && !c._startQueued) {
        c._startQueued = true;
        this._startQueue.push(c);
      }
    }

    _disableComponent(c) {
      if (!c._live) return;
      c._live = false;
      if (c.def && c.def.onDisable) this._invoke(c, c.def.onDisable);
    }

    // Activation: preorder; per component Awake (first time) then OnEnable.
    _activateTree(go) {
      if (!go.activeSelf || go.destroyed) return;
      for (const c of go.components.slice()) {
        if (!go.activeInHierarchy) return;
        this._awakeEnable(c);
      }
      for (const t of go.transform.children.slice()) if (go.activeInHierarchy) this._activateTree(t.go);
    }

    _deactivateTree(go) {
      for (const c of go.components.slice()) this._disableComponent(c);
      for (const t of go.transform.children.slice()) if (t.go.activeSelf) this._deactivateTree(t.go);
    }

    // Scene load: every active scene root (and its subtree), Awake + OnEnable; Start before the first update.
    load() {
      if (this._loaded) return this;
      this._loaded = true;
      for (const go of this.scene.slice()) if (go.activeInHierarchy) this._activateTree(go);
      return this;
    }

    _mergeComps() {
      if (!this._compsAdded.length) return;
      for (const c of this._compsAdded) this._comps.push(c);
      this._compsAdded.length = 0;
      this._comps.sort((a, b) => ((a.def && a.def.order) || 0) - ((b.def && b.def.order) || 0) || a._seq - b._seq);
    }

    _runStarts() {
      while (this._startQueue.length) {
        const c = this._startQueue.shift();
        c._startQueued = false;
        if (c._started || c._destroyed) continue;
        if (!c._live) continue; // Start waits for the next enable
        c._started = true;
        if (c.def && c.def.start) this._invoke(c, c.def.start);
      }
    }

    _phase(hook, dt) {
      this._mergeComps();
      const list = this._comps;
      const n = list.length;
      for (let i = 0; i < n; i++) {
        const c = list[i];
        if (!c._live || !c._started || c._destroyed) continue;
        const fn = c.def && c.def[hook];
        if (fn) this._invoke(c, fn, dt);
      }
    }

    // An engine message (Awake, OnEnable, Update, …) to one component. Like Unity, an exception aborts only that
    // message: it is logged, the FSM execution stack is restored, and the frame goes on (`opts.strict` rethrows).
    _invoke(c, fn, arg) {
      const depth = this.stack.length;
      try {
        fn(c, arg);
      } catch (e) {
        this.stack.length = depth;
        const exec = c.fsm ? ` ${c.fsm}:${c.fsm.activeStateName}` : '';
        this._error(`exception in ${c.type}.${fn.name || 'hook'} on ${c.go.path}${exec}: ${e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : e}`);
        if (this.strict) throw e;
      }
    }

    // One platform frame (unity-runtime-api.md §5.1).
    // `dt` is the platform's simulated frame time; Time.timeScale (ScaleTime) scales it further, and fixed steps
    // run on scaled time like Unity's (fixedDeltaTime may be changed by ScaleTime's adjustFixedDeltaTime).
    update(dt) {
      if (!this._loaded) this.load();
      const time = this.time;
      time.frameCount++;
      time.unscaledDeltaTime = dt;
      time.realtimeSinceStartup += dt;
      if (this.hooks.beforeFrame) this.hooks.beforeFrame(dt);
      const sdt = dt * time.timeScale;
      this._fixedAcc += sdt;
      // Fixed steps (Unity: while fixedTime + fixedDeltaTime <= time).
      while (this._fixedAcc >= time.fixedDeltaTime - 1e-9 && time.fixedDeltaTime > 0) {
        const fdt = time.fixedDeltaTime;
        this._fixedAcc -= fdt;
        time.inFixedStep = true;
        time.deltaTime = fdt;
        this._runStarts();
        this._phase('fixedUpdate', fdt);
        if (this.hooks.physics) this.hooks.physics(fdt);
        time.fixedTime += fdt;
        time.inFixedStep = false;
      }
      dt = sdt;
      time.deltaTime = dt;
      time.time += dt;
      this._runStarts();
      this._phase('update', dt);
      if (this.hooks.afterUpdate) this.hooks.afterUpdate(dt);
      this._runStarts();
      this._phase('lateUpdate', dt);
      if (this.hooks.afterLateUpdate) this.hooks.afterLateUpdate(dt);
      this._flushDestroys();
    }

    // --- lookups
    // GameObject.Find: active objects by name, or a/b/c path ('/a/b' anchors at a root).
    find(nameOrPath) {
      if (!nameOrPath) return null;
      const s = String(nameOrPath);
      if (s.includes('/')) {
        const go = this.byPath(s.replace(/^\//, ''), { includeInactive: true });
        return go && go.activeInHierarchy ? go : null;
      }
      for (const go of this.objects.values()) if (go.name === s && go.activeInHierarchy) return go;
      return null;
    }

    byPath(path, { includeInactive = true } = {}) {
      const parts = String(path).split('/');
      for (const r of this.scene) {
        if (r.name !== parts[0]) continue;
        const t = parts.length > 1 ? r.transform.find(parts.slice(1).join('/')) : r.transform;
        if (t && (includeInactive || t.go.activeInHierarchy)) return t.go;
      }
      return null;
    }

    findWithTag(tag) {
      for (const go of this.objects.values()) if (go.tag === tag && go.activeInHierarchy) return go;
      return null;
    }

    findGameObjectsWithTag(tag) {
      const out = [];
      for (const go of this.objects.values()) if (go.tag === tag && go.activeInHierarchy) out.push(go);
      return out;
    }

    allFsms() {
      const out = [];
      for (const go of this.objects.values()) for (const c of go.components) if (c.fsm) out.push(c.fsm);
      return out;
    }

    snapshot() {
      return {
        frame: this.time.frameCount,
        fsms: this.allFsms().map(f => ({
          go: f.go.path, name: f.name, state: f.activeStateName, active: f.active,
          vars: Object.fromEntries([...f.variables].map(([k, v]) => [k, v.value instanceof GameObject ? v.value.path : v.value]))
        }))
      };
    }

    // Module release: OnDisable + OnDestroy of everything.
    destroyAll() {
      for (const go of this.scene.slice()) this.destroyImmediate(go);
      for (const go of [...this.pool.root.transform.children].map(t => t.go)) this.destroyImmediate(go);
      this._comps.length = 0;
      this._compsAdded.length = 0;
      this._startQueue.length = 0;
      this._destroyQueue.length = 0;
      this.fsmList.length = 0;
    }
  }

  // ---------------------------------------------------------------- ObjectPool (TeamCherry ObjectPool.cs)
  class ObjectPool {
    constructor(rt) {
      this.rt = rt;
      this.pooled = new Map(); // prefab template -> [instances]
      this.spawned = new Map(); // instance -> prefab template
      this._root = null;
    }

    get root() {
      if (!this._root) {
        this._root = new GameObject(this.rt, 'ObjectPool', {});
        this.rt.objects.set(this._root.id, this._root);
      }
      return this._root;
    }

    _template(prefab) {
      if (!prefab) return null;
      if (prefab instanceof GameObject) return prefab._template || prefab;
      return this.rt.prefabs.get(prefab) || null;
    }

    // ObjectPool.CreatePool / CreatePooledObjects: instantiated under the pool, then deactivated.
    createPool(prefab, size, position = null, rotation = null) {
      const tpl = this._template(prefab);
      if (!tpl) return;
      let list = this.pooled.get(tpl);
      if (!list) this.pooled.set(tpl, (list = []));
      while (list.length < size) {
        const go = position
          ? this.rt.instantiate(tpl, { position, rotation: rotation || Q_ID, parent: this.root })
          : this.rt.instantiate(tpl, { parent: this.root, worldPositionStays: true });
        if (!position) go.setActive(false);
        list.push(go);
      }
    }

    // ObjectPool.Spawn(prefab, parent, position, rotation, stealActiveSpawned) (ObjectPool.cs:393; ActiveRecycler /
    // currency not used). stealActiveSpawned (ObjectPool.cs:418): with at most one pooled instance left, the spawned
    // instance of the prefab farthest from the hero is taken over (none pooled: RecycleProcess, reused at once) or
    // told to DropRecycle.StartDrop.
    spawn(prefab, parent = null, position = V3_ZERO, rotation = Q_ID, stealActiveSpawned = false) {
      const tpl = this._template(prefab);
      if (!tpl) return null;
      const list = this.pooled.get(tpl);
      if (list) {
        let go = null;
        let ok = false;
        let stolen = false;
        while (list.length > 0 && !ok) {
          go = list.pop();
          ok = !!go && !go.destroyed;
        }
        if (stealActiveSpawned && (list.length <= 1 || !ok)) {
          const hero = this.rt.globals && this.rt.globals.get('Hero');
          const hp = hero && hero.value && !hero.value.destroyed ? hero.value.transform.getPosition() : [0, 0, 0];
          let far = null;
          let farSq = 0;
          for (const [inst, t] of this.spawned) {
            if (t !== tpl || inst.destroyed) continue;
            const p = inst.transform.getPosition();
            const sq = (hp[0] - p[0]) ** 2 + (hp[1] - p[1]) ** 2;
            if (sq > farSq || !far) {
              far = inst;
              farSq = sq;
            }
          }
          if (far) {
            if (!ok) {
              this._recycleProcess(far);
              go = far;
              ok = stolen = true;
            } else {
              const drop = far.getComponent('DropRecycle');
              if (drop && drop.def && drop.def.methods.StartDrop) drop.def.methods.StartDrop(drop);
            }
          }
        }
        if (ok) {
          go.transform.setParent(parent, true);
          go.transform.setLocalPosition(position);
          go.transform.setLocalRotation(rotation);
          go.setActive(true);
          if (!stolen) this.spawned.set(go, tpl);
          return go;
        }
        const inst = this.rt.instantiate(tpl, { position, rotation, parent });
        inst.transform.setLocalPosition(position);
        inst.transform.setLocalRotation(rotation);
        inst.setActive(true);
        this.spawned.set(inst, tpl);
        // ObjectPool.cs:481 PersonalObjectPool.RegisterNewSpawned(prefab, 1) (actions-object.js publishes it).
        if (Fsm2D.PersonalObjectPool) Fsm2D.PersonalObjectPool.registerNewSpawned(this.rt, tpl, 1);
        return inst;
      }
      this.createPool(tpl, 1, position, rotation);
      const go = this.spawn(tpl, parent, position, rotation);
      go.setActive(true);
      return go;
    }

    // ObjectPool.Recycle (ObjectPool.cs:552): back to its pool, or Destroy when it was not spawned.
    recycle(go) {
      if (!go || go.destroyed) return;
      const tpl = this.spawned.get(go);
      if (tpl) {
        this.spawned.delete(go);
        const list = this.pooled.get(tpl);
        if (list) {
          list.push(go);
          this._recycleProcess(go);
          if (!go.transform.parent || go.transform.parent !== this.root.transform) go.transform.setParent(this.root, true);
        } else this.rt.destroy(go);
      } else this.rt.destroy(go);
    }

    // ObjectPool.RecycleProcess (ObjectPool.cs:597): ResetDynamicHierarchy.DoReset(), under the pool, deactivated.
    _recycleProcess(go) {
      const reset = go.getComponent('ResetDynamicHierarchy');
      if (reset && reset.def && reset.def.methods.DoReset) reset.def.methods.DoReset(reset);
      if (go.activeInHierarchy) go.transform.setParent(this.root, true);
      go.setActive(false);
    }

    isSpawned(go) {
      return this.spawned.has(go);
    }

    _forget(go) {
      this.spawned.delete(go);
    }
  }

  // ---------------------------------------------------------------- coverage
  // Action instances per type over every PlayMakerFSM component (scene + prefabs; shared bodies count per use).
  function actionTypesOf(data) {
    const counts = new Map();
    const bodies = data.fsmBodies || {};
    const used = new Set();
    const add = body => {
      for (const s of body.states || []) for (const a of s.actions || []) counts.set(a.type, (counts.get(a.type) || 0) + 1);
    };
    const visitNodes = nodes => {
      for (const n of nodes || []) {
        for (const c of n.components || []) {
          if (c.type !== 'PlayMakerFSM' || !c.fsm) continue;
          used.add(c.fsm.body);
          add(bodies[c.fsm.body] || c.fsm);
        }
      }
    };
    visitNodes(data.objects);
    for (const key of Object.keys(data.prefabs || {})) visitNodes(data.prefabs[key].objects);
    // Bodies no component uses directly (FsmTemplates run by RunFSM): once each.
    for (const key of Object.keys(bodies)) if (!used.has(key)) add(bodies[key]);
    return counts;
  }

  function coverage(data) {
    const counts = actionTypesOf(data);
    const implemented = [];
    const missing = [];
    for (const [type, n] of [...counts].sort()) (ACTIONS.has(type) ? implemented : missing).push({ type, n, owner: ACTIONS.get(type)?.owner });
    return { implemented, missing };
  }

  const Fsm2D = {
    defaultHeroPlatformFsms: [],
    action, component, actions: ACTIONS, components: COMPONENTS, math, mulberry32,
    GameObject, Transform, Component, Fsm, FsmState, Action, Variable, Runtime, ObjectPool,
    create(data, opts) {
      return new Runtime(data, opts);
    },
    paramVarName, paramIsNone, actionTypesOf, coverage,
    V3_ZERO, V3_ONE, Q_ID
  };

  root.ThreeA = root.ThreeA || {};
  root.ThreeA.Fsm2D = Fsm2D;
  if (typeof module !== 'undefined' && module.exports) module.exports = Fsm2D;
})(typeof window !== 'undefined' ? window : globalThis);
