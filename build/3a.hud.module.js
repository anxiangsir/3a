// 3a.js — HUD ESM Bundle
// packages/hud/TerrainMinimap.js
var DEFAULT_SIZE = 300;
function bakeTerrainHillshade(data, gridSize, bounds, opts = {}) {
  if (!data || !gridSize || gridSize < 2 || !bounds)
    return null;
  const n = gridSize;
  const up = Math.max(1, opts.upsample ?? 2);
  const W = (n - 1) * up + 1;
  const cellX = (bounds.maxX - bounds.minX) / (n - 1);
  const cellZ = (bounds.maxZ - bounds.minZ) / (n - 1);
  const h = (i, j) => data[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
  let hMin = Infinity;
  let hMax = -Infinity;
  for (let k = 0;k < data.length; k++) {
    if (data[k] < hMin)
      hMin = data[k];
    if (data[k] > hMax)
      hMax = data[k];
  }
  const [lx, ly, lz] = opts.sunDir || [-0.55, 0.62, -0.55];
  const ll = Math.hypot(lx, ly, lz) || 1;
  const lowC = opts.lowColor || [120, 104, 86];
  const highC = opts.highColor || [190, 162, 130];
  const shadeGrid = new Float32Array(n * n);
  const heightGrid = new Float32Array(n * n);
  for (let j = 0;j < n; j++) {
    for (let i = 0;i < n; i++) {
      const dx = (h(i + 1, j) - h(i - 1, j)) / (2 * cellX || 1);
      const dz = (h(i, j + 1) - h(i, j - 1)) / (2 * cellZ || 1);
      const nl = Math.hypot(dx, 1, dz);
      const dot = (-dx * lx + ly - dz * lz) / (nl * ll);
      shadeGrid[j * n + i] = Math.max(0, dot);
      heightGrid[j * n + i] = (h(i, j) - hMin) / Math.max(0.0001, hMax - hMin);
    }
  }
  const pixels = new Uint8ClampedArray(W * W * 4);
  const sample = (grid, fx, fz) => {
    const i0 = Math.min(n - 2, Math.floor(fx));
    const j0 = Math.min(n - 2, Math.floor(fz));
    const tx = fx - i0;
    const tz = fz - j0;
    const a = grid[j0 * n + i0] * (1 - tx) + grid[j0 * n + i0 + 1] * tx;
    const b = grid[(j0 + 1) * n + i0] * (1 - tx) + grid[(j0 + 1) * n + i0 + 1] * tx;
    return a * (1 - tz) + b * tz;
  };
  for (let y = 0;y < W; y++) {
    for (let x = 0;x < W; x++) {
      const fx = x / up;
      const fz = y / up;
      const s = sample(shadeGrid, fx, fz);
      const e = sample(heightGrid, fx, fz);
      const shade = 0.42 + 0.58 * s;
      const o = (y * W + x) * 4;
      pixels[o] = Math.min(255, (lowC[0] + (highC[0] - lowC[0]) * e) * shade);
      pixels[o + 1] = Math.min(255, (lowC[1] + (highC[1] - lowC[1]) * e) * shade);
      pixels[o + 2] = Math.min(255, (lowC[2] + (highC[2] - lowC[2]) * e) * shade);
      pixels[o + 3] = 255;
    }
  }
  let canvas = null;
  if (typeof document !== "undefined") {
    canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = W;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const img = ctx.createImageData(W, W);
      img.data.set(pixels);
      ctx.putImageData(img, 0, 0);
    }
  }
  return {
    canvas,
    pixels,
    width: W,
    height: W,
    minX: bounds.minX,
    minZ: bounds.minZ,
    spanX: bounds.maxX - bounds.minX,
    spanZ: bounds.maxZ - bounds.minZ
  };
}

class TerrainMinimap {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas?.getContext?.("2d") || null;
    this.size = opts.size ?? DEFAULT_SIZE;
    this.radius = opts.radius ?? this.size * 0.486;
    this.anchorYRatio = opts.anchorYRatio ?? 0.65;
    this.routeColor = opts.routeColor ?? "#3eedff";
    this.checkpointColor = opts.checkpointColor ?? "#ffde39";
    this.playerColor = opts.playerColor ?? "#ffffff";
    this.baseZoom = opts.baseZoom ?? 0.58;
    this.minZoom = opts.minZoom ?? 0.42;
    this.zoom = this.baseZoom;
    this.scale = 1;
    this.backdrop = null;
    this.route = null;
    this.closedRoute = true;
  }
  resize(cssScale = 1, dpr = globalThis.devicePixelRatio || 1) {
    this.scale = cssScale * dpr;
    if (!this.canvas)
      return;
    const px = Math.round(this.size * this.scale);
    if (this.canvas.width !== px || this.canvas.height !== px) {
      this.canvas.width = px;
      this.canvas.height = px;
    }
  }
  setTerrain(terrain, opts = {}) {
    if (!terrain)
      return;
    const data = terrain.hmData || terrain.data || terrain.heights;
    const meta = terrain.hmMeta || terrain.bounds || {
      gridSize: terrain.gridSize,
      minX: terrain.minX,
      maxX: terrain.maxX,
      minZ: terrain.minZ,
      maxZ: terrain.maxZ
    };
    const gridSize = meta?.gridSize || terrain.gridSize;
    if (data && gridSize) {
      this.backdrop = bakeTerrainHillshade(data, gridSize, meta, { upsample: opts.upsample ?? 4, ...opts });
    }
    if (terrain.samples?.length) {
      const pts = [];
      for (let i = 0;i < terrain.samples.length; i += 2)
        pts.push(terrain.samples[i]);
      this.route = pts;
      this.closedRoute = opts.closedRoute ?? true;
    } else if (opts.route) {
      this.route = opts.route;
      this.closedRoute = opts.closedRoute ?? false;
    }
  }
  worldToMap(wx, wz, playerX, playerZ, playerYaw, zoom = this.zoom) {
    const C = this.size * 0.5;
    const anchorY = this.size * this.anchorYRatio;
    const cs = Math.cos(playerYaw);
    const sn = Math.sin(playerYaw);
    const dx = wx - playerX;
    const dz = wz - playerZ;
    return {
      x: C + (-zoom * cs * dx + zoom * sn * dz),
      y: anchorY + (-zoom * sn * dx - zoom * cs * dz)
    };
  }
  draw({ x, z, yaw = 0, speed = 0, markers = [], checkpoint = null, dt = 0.016 }) {
    const ctx = this.ctx;
    if (!ctx)
      return;
    const S = this.size;
    const C = S * 0.5;
    const R = this.radius;
    const anchorY = S * this.anchorYRatio;
    const speedFrac = Math.max(0, Math.min(1, (Math.abs(speed) - 2) / 48));
    const targetZoom = this.baseZoom - (this.baseZoom - this.minZoom) * speedFrac;
    this.zoom += (targetZoom - this.zoom) * Math.min(1, dt * 1.5);
    const k = this.zoom;
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.clearRect(0, 0, S, S);
    ctx.save();
    ctx.beginPath();
    ctx.arc(C, C, R, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(18,16,20,0.62)";
    ctx.fill();
    ctx.clip();
    const cs = Math.cos(yaw);
    const sn = Math.sin(yaw);
    const a = -k * cs;
    const c = k * sn;
    const b = -k * sn;
    const d = -k * cs;
    ctx.setTransform(this.scale * a, this.scale * b, this.scale * c, this.scale * d, this.scale * (C - (a * x + c * z)), this.scale * (anchorY - (b * x + d * z)));
    if (this.backdrop?.canvas) {
      ctx.globalAlpha = 0.88;
      ctx.drawImage(this.backdrop.canvas, this.backdrop.minX, this.backdrop.minZ, this.backdrop.spanX, this.backdrop.spanZ);
      ctx.globalAlpha = 1;
    }
    if (this.route?.length >= 2) {
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      ctx.beginPath();
      const end = this.closedRoute ? this.route.length : this.route.length - 1;
      for (let i = 0;i <= end; i++) {
        const p = this.route[i % this.route.length];
        if (i === 0)
          ctx.moveTo(p.x, p.z);
        else
          ctx.lineTo(p.x, p.z);
      }
      ctx.strokeStyle = "rgba(0,0,0,0.55)";
      ctx.lineWidth = 10 / k;
      ctx.stroke();
      ctx.strokeStyle = this.routeColor;
      ctx.lineWidth = 5 / k;
      ctx.stroke();
    }
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    if (checkpoint) {
      const p = this.worldToMap(checkpoint.x, checkpoint.z, x, z, yaw, k);
      ctx.fillStyle = this.checkpointColor;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#111";
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    for (const m of markers) {
      const p = this.worldToMap(m.x, m.z, x, z, yaw, k);
      ctx.fillStyle = m.color || "#ff4d6d";
      ctx.beginPath();
      ctx.arc(p.x, p.y, m.radius ?? 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = this.playerColor;
    ctx.beginPath();
    ctx.moveTo(C, anchorY - 10);
    ctx.lineTo(C + 7, anchorY + 7);
    ctx.lineTo(C, anchorY + 3);
    ctx.lineTo(C - 7, anchorY + 7);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.strokeStyle = "rgba(255,255,255,0.28)";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(C, C, R, 0, Math.PI * 2);
    ctx.stroke();
  }
}
// packages/hud/ArWaypointProjector.js
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
function fmtRaceTime(sec) {
  if (!Number.isFinite(sec) || sec < 0)
    return "--:--.---";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.floor(sec % 1 * 1000);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
}
function projectWorldToScreen(worldPos, camera, width, height, {
  heightOffset = 0,
  minDist = 0,
  fadeSpan = 0,
  clampEdge = false,
  marginX = 48,
  marginTop = 56,
  marginBottom = 56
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
    const invW = Math.abs(cw) > 0.000001 ? 1 / cw : 1;
    ndcX = cx * invW;
    ndcY = cy * invW;
    ndcZ = cz * invW;
    if (cw < 0) {
      ndcZ = 2;
      ndcX = -ndcX;
      ndcY = -ndcY;
    }
  }
  const behind = ndcZ > 1;
  const rawX = (ndcX * 0.5 + 0.5) * width;
  const rawY = (-ndcY * 0.5 + 0.5) * height;
  const onScreen = !behind && rawX >= 0 && rawX <= width && rawY >= 0 && rawY <= height;
  let x = rawX;
  let y = rawY;
  let clamped = false;
  if (clampEdge) {
    if (behind) {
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
    if (dist <= minDist)
      opacity = 0;
    else if (fadeSpan > 0)
      opacity = clamp((dist - minDist) / fadeSpan, 0, 1);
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
    opacity
  };
}

class ArWaypointProjector {
  constructor(defaults = {}) {
    this.defaults = {
      heightOffset: defaults.heightOffset ?? 0,
      minDist: defaults.minDist ?? 0,
      fadeSpan: defaults.fadeSpan ?? 0,
      clampEdge: defaults.clampEdge ?? false,
      marginX: defaults.marginX ?? 48,
      marginTop: defaults.marginTop ?? 56,
      marginBottom: defaults.marginBottom ?? 56
    };
  }
  project(worldPos, camera, width, height, overrides = null) {
    const opts = overrides ? { ...this.defaults, ...overrides } : this.defaults;
    return projectWorldToScreen(worldPos, camera, width, height, opts);
  }
  projectBatch(items, camera, width, height) {
    return items.map((item) => ({
      ...item,
      projected: this.project(item.pos || item.position || item, camera, width, height, item.opts)
    }));
  }
}
// packages/hud/AnalogTachometer.js
var HUD_FONT = '"Bahnschrift", "DIN Alternate", "Barlow Semi Condensed", "Roboto Condensed", "Arial Narrow", "Microsoft YaHei", "PingFang SC", sans-serif';
var SIZE = 288;
var CX = 144;
var CY = 140;
var R_ARC = 128;
var START = 135 / 180 * Math.PI;
var SWEEP = 270 / 180 * Math.PI;

class AnalogTachometer {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas?.getContext?.("2d") || null;
    this.scale = 1;
    this.needleRpm = 0;
    this.maxRpm = opts.maxRpm ?? 8000;
    this.redlineRpm = opts.redlineRpm ?? 6800;
    this.redlineColor = opts.redlineColor ?? "#ea1f54";
    this.accentColor = opts.accentColor ?? "#ffffff";
    this.unitLabel = opts.unitLabel ?? "KM/H";
    this.speedFactor = opts.speedFactor ?? 3.6;
  }
  resize(cssScale = 1, dpr = globalThis.devicePixelRatio || 1) {
    this.scale = cssScale * dpr;
    if (!this.canvas)
      return;
    const px = Math.round(SIZE * this.scale);
    if (this.canvas.width !== px || this.canvas.height !== px) {
      this.canvas.width = px;
      this.canvas.height = px;
    }
  }
  stepNeedle(rpm, dt = 0.016) {
    const clamped = Math.max(0, Math.min(this.maxRpm, rpm));
    this.needleRpm += (clamped - this.needleRpm) * Math.min(1, dt * 16);
    const frac = this.needleRpm / Math.max(1, this.maxRpm);
    return START + frac * SWEEP;
  }
  draw({ rpm = 0, speedMs = 0, gear = 1, dt = 0.016 }) {
    const angle = this.stepNeedle(rpm, dt);
    const ctx = this.ctx;
    if (!ctx)
      return { angle, rpm: this.needleRpm };
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.fillStyle = "rgba(15,16,22,0.58)";
    ctx.beginPath();
    ctx.arc(CX, CY, R_ARC + 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineCap = "butt";
    ctx.lineWidth = 10;
    ctx.strokeStyle = "rgba(255,255,255,0.18)";
    ctx.beginPath();
    ctx.arc(CX, CY, R_ARC, START, START + SWEEP);
    ctx.stroke();
    const redStart = START + this.redlineRpm / this.maxRpm * SWEEP;
    ctx.strokeStyle = this.redlineColor;
    ctx.beginPath();
    ctx.arc(CX, CY, R_ARC, redStart, START + SWEEP);
    ctx.stroke();
    ctx.strokeStyle = this.needleRpm >= this.redlineRpm ? this.redlineColor : this.accentColor;
    ctx.beginPath();
    ctx.arc(CX, CY, R_ARC, START, angle);
    ctx.stroke();
    const maxStep = Math.ceil(this.maxRpm / 1000);
    ctx.font = `700 18px ${HUD_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0;i <= maxStep; i++) {
      const a = START + i / maxStep * SWEEP;
      const rNum = R_ARC - 24;
      ctx.fillStyle = i * 1000 >= this.redlineRpm ? this.redlineColor : "rgba(255,255,255,0.85)";
      ctx.fillText(String(i), CX + Math.cos(a) * rNum, CY + Math.sin(a) * rNum);
    }
    ctx.strokeStyle = this.redlineColor;
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(CX - Math.cos(angle) * 18, CY - Math.sin(angle) * 18);
    ctx.lineTo(CX + Math.cos(angle) * (R_ARC - 10), CY + Math.sin(angle) * (R_ARC - 10));
    ctx.stroke();
    const gearText = gear < 0 ? "R" : gear === 0 ? "N" : String(gear);
    ctx.fillStyle = this.needleRpm >= this.redlineRpm ? this.redlineColor : "#ffde39";
    ctx.font = `800 44px ${HUD_FONT}`;
    ctx.fillText(gearText, CX, CY + 4);
    const speedVal = Math.round(Math.abs(speedMs) * this.speedFactor);
    ctx.fillStyle = "#ffffff";
    ctx.font = `800 38px ${HUD_FONT}`;
    ctx.fillText(String(speedVal).padStart(3, "0"), CX, CY + 68);
    ctx.fillStyle = "rgba(255,255,255,0.65)";
    ctx.font = `600 13px ${HUD_FONT}`;
    ctx.fillText(this.unitLabel, CX, CY + 96);
    return { angle, rpm: this.needleRpm, speedVal, gearText };
  }
}
// packages/hud/KeyboardPauseMenu.js
class KeyboardPauseMenu {
  constructor({ root = null, list = null, items = [], onOpen = null, onClose = null, target = globalThis } = {}) {
    this.root = root;
    this.list = list;
    this.items = items;
    this.onOpen = onOpen;
    this.onClose = onClose;
    this.target = target;
    this.index = 0;
    this.isOpen = false;
    this._rows = [];
    this._pending = new Map;
    this._onKey = (e) => this.handleKey(e);
    if (this.target?.addEventListener) {
      this.target.addEventListener("keydown", this._onKey, true);
    }
    this._buildDom();
  }
  _buildDom() {
    if (!this.list || typeof document === "undefined")
      return;
    this.list.innerHTML = "";
    this._rows = this.items.map((item, idx) => {
      const li = document.createElement("li");
      li.className = "pm-row";
      li.innerHTML = `<span class="pm-label">${item.label}</span><span class="pm-val"></span>`;
      li.addEventListener("mouseenter", () => {
        this.index = idx;
        this.render();
      });
      li.addEventListener("click", () => {
        this.index = idx;
        this.activate();
      });
      this.list.appendChild(li);
      return li;
    });
    this.render();
  }
  open() {
    if (this.isOpen)
      return;
    this.isOpen = true;
    this.index = 0;
    this._pending.clear();
    this.root?.classList?.remove("hidden");
    this.render();
    this.onOpen?.();
  }
  close() {
    if (!this.isOpen)
      return;
    this.isOpen = false;
    this._pending.clear();
    this.root?.classList?.add("hidden");
    this.onClose?.();
  }
  toggle() {
    if (this.isOpen)
      this.close();
    else
      this.open();
  }
  move(delta) {
    if (!this.items.length)
      return;
    this.index = (this.index + delta + this.items.length) % this.items.length;
    this.render();
  }
  currentValue(item, idx = this.items.indexOf(item)) {
    if (this._pending.has(idx))
      return this._pending.get(idx);
    return item.get ? item.get() : null;
  }
  cycle(delta) {
    const item = this.items[this.index];
    if (!item?.values?.length)
      return false;
    const cur = this.currentValue(item, this.index);
    const curIdx = Math.max(0, item.values.findIndex((v) => v.value === cur));
    const next = item.values[(curIdx + delta + item.values.length) % item.values.length];
    if (item.deferred) {
      this._pending.set(this.index, next.value);
    } else {
      item.set?.(next.value);
    }
    this.render();
    return true;
  }
  activate() {
    const item = this.items[this.index];
    if (!item)
      return false;
    if (item.values?.length) {
      if (item.deferred && this._pending.has(this.index)) {
        const val = this._pending.get(this.index);
        this._pending.delete(this.index);
        item.set?.(val);
        this.render();
        return true;
      }
      return this.cycle(1);
    }
    item.run?.();
    return true;
  }
  handleKey(e) {
    if (!this.isOpen)
      return false;
    const code = e.code || e.key;
    if (code === "Escape") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.close();
      return true;
    }
    if (code === "ArrowUp" || code === "KeyW") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.move(-1);
      return true;
    }
    if (code === "ArrowDown" || code === "KeyS") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.move(1);
      return true;
    }
    if (code === "ArrowLeft" || code === "KeyA") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.cycle(-1);
      return true;
    }
    if (code === "ArrowRight" || code === "KeyD") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.cycle(1);
      return true;
    }
    if (code === "Enter" || code === "Space") {
      e.preventDefault?.();
      e.stopPropagation?.();
      this.activate();
      return true;
    }
    return false;
  }
  render() {
    for (let i = 0;i < this._rows.length; i++) {
      const row = this._rows[i];
      const item = this.items[i];
      row.classList.toggle("focused", i === this.index);
      const valEl = row.querySelector(".pm-val");
      if (!valEl)
        continue;
      if (item.values?.length) {
        const cur = this.currentValue(item, i);
        const found = item.values.find((v) => v.value === cur);
        const dirty = this._pending.has(i);
        valEl.textContent = found ? dirty ? `‹ ${found.label} › ⏎` : `‹ ${found.label} ›` : "";
      } else {
        valEl.textContent = "";
      }
    }
  }
  dispose() {
    if (this.target?.removeEventListener) {
      this.target.removeEventListener("keydown", this._onKey, true);
    }
  }
}
// packages/hud/ActionHudController.js
class ActionHudController {
  constructor({ events = null, elements = {} } = {}) {
    this.events = events;
    this.el = elements;
    this.slots = new Map;
    this.gauges = new Map;
    this.toast = { text: "", remaining: 0 };
    this.damageNumbers = [];
    this._unsubs = [];
    if (events)
      this._bindEvents(events);
  }
  _bindEvents(events) {
    this._unsubs.push(events.on("hud:slot:add", (spec) => this.addSlot(spec)), events.on("hud:slot:update", (patch) => this.updateSlot(patch)), events.on("hud:gauge", (g) => this.setGauge(g)), events.on("toast", (t) => this.showToast(t?.text ?? String(t ?? ""), t?.duration ?? 1.2)), events.on("combat:damage", (ev) => this.pushDamage(ev)));
  }
  addSlot({ id, key = "", label = id, order = 0, code = null }) {
    const slot = { id, key, label, order, code, cd: 0, cdMax: 1, active: false, disabled: false, charges: 1, maxCharges: 1 };
    this.slots.set(id, slot);
    this._syncSlotDom(slot);
    return slot;
  }
  updateSlot(patch) {
    if (!patch?.id)
      return null;
    const slot = this.slots.get(patch.id) || this.addSlot({ id: patch.id });
    Object.assign(slot, patch);
    this._syncSlotDom(slot);
    return slot;
  }
  setGauge({ id, value = 0, max = 100, label = "" }) {
    if (!id)
      return null;
    const rec = { id, value, max: Math.max(0.0001, max), ratio: Math.max(0, Math.min(1, value / Math.max(0.0001, max))), label };
    this.gauges.set(id, rec);
    return rec;
  }
  showToast(text, duration = 1.2) {
    this.toast.text = text;
    this.toast.remaining = duration;
    if (this.el.toast) {
      this.el.toast.textContent = text;
      this.el.toast.classList?.add("show");
    }
  }
  pushDamage({ damage = 0, crit = false, point = null, kind = "boss" } = {}) {
    const rec = { damage: Math.round(damage), crit: !!crit, point, kind, age: 0, duration: 0.75 };
    this.damageNumbers.push(rec);
    return rec;
  }
  update(dt, { player = null, boss = null, lockTarget = null, camera = null, width = 1280, height = 720 } = {}) {
    if (this.toast.remaining > 0) {
      this.toast.remaining = Math.max(0, this.toast.remaining - dt);
      if (this.toast.remaining === 0 && this.el.toast) {
        this.el.toast.classList?.remove("show");
      }
    }
    for (let i = this.damageNumbers.length - 1;i >= 0; i--) {
      this.damageNumbers[i].age += dt;
      if (this.damageNumbers[i].age >= this.damageNumbers[i].duration) {
        this.damageNumbers.splice(i, 1);
      }
    }
    const setBar = (dom, val, max) => {
      if (!dom?.style)
        return;
      const pct = Math.max(0, Math.min(100, val / Math.max(0.0001, max) * 100));
      dom.style.width = `${pct.toFixed(1)}%`;
    };
    if (player) {
      setBar(this.el.playerHp, player.hp ?? 0, player.maxHp ?? 100);
      setBar(this.el.playerMp, player.mp ?? 0, player.maxMp ?? 100);
      setBar(this.el.playerStamina, player.stamina ?? 0, player.maxStamina ?? 100);
    }
    if (boss) {
      setBar(this.el.bossHp, boss.hp ?? 0, boss.maxHp ?? 100);
      if (boss.poise != null)
        setBar(this.el.bossPoise, boss.poise, boss.maxPoise ?? 100);
    }
    let lockProjected = null;
    if (lockTarget && camera) {
      lockProjected = projectWorldToScreen(lockTarget, camera, width, height);
      if (this.el.lockMarker?.style) {
        this.el.lockMarker.style.display = lockProjected.visible ? "block" : "none";
        if (lockProjected.visible) {
          this.el.lockMarker.style.left = `${lockProjected.x.toFixed(1)}px`;
          this.el.lockMarker.style.top = `${lockProjected.y.toFixed(1)}px`;
        }
      }
    } else if (this.el.lockMarker?.style) {
      this.el.lockMarker.style.display = "none";
    }
    return { lockProjected, activeToast: this.toast.remaining > 0 ? this.toast.text : null };
  }
  _syncSlotDom(slot) {
    const container = this.el.skillsContainer;
    if (!container || typeof document === "undefined")
      return;
    let node = container.querySelector(`[data-slot-id="${slot.id}"]`);
    if (!node) {
      node = document.createElement("div");
      node.className = "slot";
      node.dataset.slotId = slot.id;
      node.style.order = String(slot.order);
      node.innerHTML = `<span class="k"></span><span class="l"></span><span class="cd"></span>`;
      container.appendChild(node);
    }
    const k = node.querySelector(".k");
    const l = node.querySelector(".l");
    const cd = node.querySelector(".cd");
    if (k)
      k.textContent = slot.key;
    if (l)
      l.textContent = slot.label;
    if (cd)
      cd.textContent = slot.cd > 0.05 ? slot.cd.toFixed(1) : "";
    node.classList.toggle("active", !!slot.active);
    node.classList.toggle("disabled", !!slot.disabled);
    node.classList.toggle("cooling", slot.cd > 0.05);
  }
  sortedSlots() {
    return [...this.slots.values()].sort((a, b) => a.order - b.order);
  }
  dispose() {
    for (const off of this._unsubs)
      off?.();
    this._unsubs.length = 0;
  }
}
// packages/hud/EncounterRosterOverlay.js
var DEFAULT_ROSTER_LABELS = {
  allChapters: (count) => `All Chapters (${count})`,
  summary: ({ total, ready, cleared }) => `${total} Encounters · ${ready} Playable · ${cleared} Cleared`,
  coachOn: "Coach: ON",
  coachOff: "Coach: OFF",
  gauntlet: "Start Gauntlet",
  close: (key) => `Resume [${key}]`,
  filterAll: "All",
  filterReady: "Ready",
  filterCleared: "Cleared",
  searchPlaceholder: "Search encounters…",
  majorRank: "Major Boss",
  minorRank: "Elite",
  bestTime: (sec) => `Best ${sec}s`,
  readyBadge: "Ready",
  pendingBadge: "Pending",
  clearedPrefix: "✓ Cleared · ",
  fightBtn: "Fight",
  pendingBtn: "Pending Assets",
  coachBtn: "Coach Mode"
};

class EncounterRosterOverlay {
  constructor({
    container = typeof document !== "undefined" ? document.body : null,
    chapters = [],
    encounters = [],
    progress = null,
    title = "Encounter Roster",
    subtitle = "Select an encounter by chapter or launch a sequential gauntlet",
    labels = {},
    toggleKey = "Tab",
    onSelectEncounter = null,
    onStartGauntlet = null
  } = {}) {
    this.container = container;
    this.chapters = chapters;
    this.encounters = encounters;
    this.progress = progress;
    this.title = title;
    this.subtitle = subtitle;
    this.labels = { ...DEFAULT_ROSTER_LABELS, ...labels };
    this.toggleKey = toggleKey;
    this.onSelectEncounter = onSelectEncounter;
    this.onStartGauntlet = onStartGauntlet;
    this.activeChapter = "all";
    this.filterStatus = "all";
    this.query = "";
    this.coachDefault = false;
    this.visible = false;
    this.root = null;
    if (typeof document !== "undefined" && this.container) {
      this._mountDom();
    }
  }
  setEncounters(encounters, chapters = this.chapters) {
    this.encounters = encounters;
    this.chapters = chapters;
    this.render();
  }
  _injectStyle() {
    if (document.getElementById("threea-roster-style"))
      return;
    const st = document.createElement("style");
    st.id = "threea-roster-style";
    st.textContent = `
      .ta-roster-backdrop{position:fixed;inset:0;z-index:90;background:radial-gradient(ellipse at 50% 25%,rgba(24,20,15,.92),rgba(8,7,6,.97));color:#ebe3d1;font-family:system-ui,-apple-system,"Segoe UI",Georgia,serif;display:flex;flex-direction:column;backdrop-filter:blur(8px)}
      .ta-roster-backdrop.hidden{display:none!important}
      .ta-roster-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:14px;padding:20px 32px 14px;border-bottom:1px solid rgba(198,164,98,.28)}
      .ta-roster-title{font-size:26px;letter-spacing:.12em;color:#f3dfb2;margin:0}
      .ta-roster-sub{font-size:13px;color:#a99f8c;margin-top:4px;letter-spacing:.04em}
      .ta-roster-stats{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
      .ta-roster-pill{padding:6px 13px;border:1px solid rgba(198,164,98,.38);background:rgba(28,23,16,.8);border-radius:3px;font-size:13px;color:#e6d4a7}
      .ta-roster-btn{cursor:pointer;padding:7px 15px;border:1px solid rgba(206,170,98,.55);background:rgba(46,36,20,.85);color:#f5e4b8;border-radius:3px;font-family:inherit;font-size:13px;letter-spacing:.06em;transition:all .15s}
      .ta-roster-btn:hover:not(:disabled){background:rgba(168,128,54,.45);border-color:#ffd98a}
      .ta-roster-btn:disabled{opacity:.45;cursor:not-allowed}
      .ta-roster-btn.active{background:rgba(188,142,56,.52);border-color:#ffe29c;color:#fff}
      .ta-roster-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 32px;background:rgba(14,12,9,.72);border-bottom:1px solid rgba(198,164,98,.16)}
      .ta-roster-tabs{display:flex;flex-wrap:wrap;gap:8px}
      .ta-roster-tab{cursor:pointer;padding:6px 13px;border:1px solid rgba(180,152,96,.25);background:rgba(22,19,14,.75);color:#bfb5a2;border-radius:3px;font-family:inherit;font-size:13px}
      .ta-roster-tab.active{border-color:#dfb76c;background:rgba(145,108,42,.38);color:#fff2d2}
      .ta-roster-search{display:flex;align-items:center;gap:8px}
      .ta-roster-input{padding:6px 12px;width:210px;border:1px solid rgba(196,164,102,.35);background:rgba(12,10,8,.9);color:#f0e8d6;border-radius:3px;font-family:inherit;font-size:13px}
      .ta-roster-grid{flex:1;overflow-y:auto;padding:20px 32px 32px;display:grid;grid-template-columns:repeat(auto-fill,minmax(275px,1fr));gap:14px;align-content:start}
      .ta-boss-card{display:flex;flex-direction:column;justify-content:space-between;padding:14px 16px;border:1px solid rgba(186,154,94,.26);background:linear-gradient(180deg,rgba(28,24,18,.88),rgba(16,14,11,.92));border-radius:4px;transition:transform .14s,border-color .14s}
      .ta-boss-card:hover{transform:translateY(-2px);border-color:rgba(228,188,108,.68)}
      .ta-boss-card.cleared{border-color:rgba(132,188,112,.52)}
      .ta-boss-card.pending{opacity:.68}
      .ta-boss-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
      .ta-boss-rank{font-size:11px;padding:2px 7px;border-radius:2px;letter-spacing:.08em;border:1px solid rgba(206,168,94,.4);color:#e5c785;background:rgba(60,44,20,.5)}
      .ta-boss-rank.major-rank{border-color:rgba(224,104,72,.58);color:#ffb399;background:rgba(88,28,18,.55)}
      .ta-boss-order{font-size:11px;color:#8e8575;font-family:ui-monospace,monospace}
      .ta-boss-name{font-size:18px;color:#f4ead5;margin:8px 0 4px;letter-spacing:.06em}
      .ta-boss-note{font-size:12px;color:#a59c8b;line-height:1.5;min-height:34px}
      .ta-boss-meta{display:flex;align-items:center;justify-content:space-between;margin-top:10px;padding-top:9px;border-top:1px solid rgba(255,255,255,.07);font-size:12px;color:#9d9483}
      .ta-boss-actions{display:flex;gap:8px;margin-top:10px}
      .ta-boss-actions button{flex:1;padding:6px 8px;font-size:12px}
    `;
    document.head.appendChild(st);
  }
  _mountDom() {
    this._injectStyle();
    const L = this.labels;
    const root = document.createElement("div");
    root.className = "ta-roster-backdrop hidden";
    root.innerHTML = `
      <div class="ta-roster-head">
        <div>
          <h1 class="ta-roster-title"></h1>
          <div class="ta-roster-sub"></div>
        </div>
        <div class="ta-roster-stats">
          <span class="ta-roster-pill" data-role="summary"></span>
          <button type="button" class="ta-roster-btn" data-role="coach-toggle"></button>
          <button type="button" class="ta-roster-btn" data-role="gauntlet"></button>
          <button type="button" class="ta-roster-btn" data-role="close"></button>
        </div>
      </div>
      <div class="ta-roster-toolbar">
        <div class="ta-roster-tabs" data-role="tabs"></div>
        <div class="ta-roster-search">
          <button type="button" class="ta-roster-tab active" data-status="all"></button>
          <button type="button" class="ta-roster-tab" data-status="ready"></button>
          <button type="button" class="ta-roster-tab" data-status="cleared"></button>
          <input class="ta-roster-input" type="search" data-role="search">
        </div>
      </div>
      <div class="ta-roster-grid" data-role="grid"></div>
    `;
    this.container.appendChild(root);
    this.root = root;
    root.querySelector(".ta-roster-title").textContent = this.title;
    root.querySelector(".ta-roster-sub").textContent = this.subtitle;
    root.querySelector("[data-role=gauntlet]").textContent = L.gauntlet;
    root.querySelector("[data-role=close]").textContent = typeof L.close === "function" ? L.close(this.toggleKey) : L.close;
    root.querySelector("[data-status=all]").textContent = L.filterAll;
    root.querySelector("[data-status=ready]").textContent = L.filterReady;
    root.querySelector("[data-status=cleared]").textContent = L.filterCleared;
    root.querySelector("[data-role=search]").placeholder = L.searchPlaceholder;
    root.querySelector("[data-role=coach-toggle]").addEventListener("click", () => {
      this.coachDefault = !this.coachDefault;
      this.render();
    });
    root.querySelector("[data-role=close]").addEventListener("click", () => this.hide());
    root.querySelector("[data-role=gauntlet]").addEventListener("click", () => {
      const readyList = this.filteredEncounters().filter((e) => e.ready !== false).map((e) => e.id);
      if (readyList.length && this.onStartGauntlet) {
        this.hide();
        this.onStartGauntlet(readyList, { coach: this.coachDefault });
      }
    });
    root.querySelector("[data-role=search]").addEventListener("input", (ev) => {
      this.query = ev.target.value.trim().toLowerCase();
      this.render();
    });
    for (const btn of root.querySelectorAll("[data-status]")) {
      btn.addEventListener("click", () => {
        this.filterStatus = btn.dataset.status;
        for (const b of root.querySelectorAll("[data-status]")) {
          b.classList.toggle("active", b === btn);
        }
        this.render();
      });
    }
    this._onKeyDown = (e) => {
      if (e.code === this.toggleKey) {
        const tag = document.activeElement?.tagName;
        if (tag === "INPUT" && e.code !== "Escape")
          return;
        e.preventDefault();
        this.toggle();
      } else if (e.code === "Escape" && this.visible) {
        this.hide();
      }
    };
    window.addEventListener("keydown", this._onKeyDown);
    this.render();
  }
  filteredEncounters() {
    return this.encounters.filter((e) => {
      if (this.activeChapter !== "all" && String(e.chapter) !== String(this.activeChapter))
        return false;
      const rec = this.progress?.get?.(e.id);
      if (this.filterStatus === "ready" && e.ready === false)
        return false;
      if (this.filterStatus === "cleared" && !rec?.cleared)
        return false;
      if (this.query) {
        const hay = `${e.name || ""} ${e.id || ""} ${e.routeNote || ""} ${e.arenaLabel || ""}`.toLowerCase();
        if (!hay.includes(this.query))
          return false;
      }
      return true;
    });
  }
  render() {
    if (!this.root)
      return;
    const L = this.labels;
    const coachBtn = this.root.querySelector("[data-role=coach-toggle]");
    coachBtn.textContent = this.coachDefault ? L.coachOn : L.coachOff;
    coachBtn.classList.toggle("active", this.coachDefault);
    const readyTotal = this.encounters.filter((e) => e.ready !== false).length;
    const clearedTotal = this.encounters.filter((e) => this.progress?.get?.(e.id)?.cleared).length;
    this.root.querySelector("[data-role=summary]").textContent = typeof L.summary === "function" ? L.summary({ total: this.encounters.length, ready: readyTotal, cleared: clearedTotal }) : String(L.summary);
    const tabsEl = this.root.querySelector("[data-role=tabs]");
    const allLabel = typeof L.allChapters === "function" ? L.allChapters(this.encounters.length) : L.allChapters;
    const allTabs = [{ id: "all", label: allLabel }, ...this.chapters];
    tabsEl.innerHTML = "";
    for (const ch of allTabs) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `ta-roster-tab${String(this.activeChapter) === String(ch.id) ? " active" : ""}`;
      b.textContent = ch.label;
      b.addEventListener("click", () => {
        this.activeChapter = ch.id;
        this.render();
      });
      tabsEl.appendChild(b);
    }
    const grid = this.root.querySelector("[data-role=grid]");
    grid.innerHTML = "";
    const list = this.filteredEncounters();
    list.forEach((e) => {
      const rec = this.progress?.get?.(e.id) || {};
      const isReady = e.ready !== false;
      const isMajor = !!(e.isMajor || e.quality === "FinalBoss" || e.quality === "NormalBoss");
      const card = document.createElement("div");
      card.className = `ta-boss-card${rec.cleared ? " cleared" : ""}${isReady ? "" : " pending"}`;
      const bestStr = rec.bestTimeSec != null ? typeof L.bestTime === "function" ? L.bestTime(rec.bestTimeSec) : L.bestTime : isReady ? L.readyBadge : L.pendingBadge;
      card.innerHTML = `
        <div>
          <div class="ta-boss-top">
            <span class="ta-boss-rank${isMajor ? " major-rank" : ""}">${e.rank || (isMajor ? L.majorRank : L.minorRank)}</span>
            <span class="ta-boss-order">#${String(e.order ?? 0).padStart(2, "0")}${e.chapterLabel ? ` · ${e.chapterLabel}` : ""}</span>
          </div>
          <div class="ta-boss-name">${e.name}</div>
          <div class="ta-boss-note">${e.routeNote || e.arenaLabel || ""}</div>
        </div>
        <div>
          <div class="ta-boss-meta">
            <span>${e.metaLeft || (e.hp ? `HP ${Math.round(e.hp)}` : "")}</span>
            <span>${rec.cleared ? `${L.clearedPrefix}${bestStr}` : bestStr}</span>
          </div>
          <div class="ta-boss-actions">
            <button type="button" class="ta-roster-btn" data-act="fight" ${isReady ? "" : "disabled"}>${isReady ? L.fightBtn : L.pendingBtn}</button>
            <button type="button" class="ta-roster-btn" data-act="coach" ${isReady ? "" : "disabled"}>${L.coachBtn}</button>
          </div>
        </div>
      `;
      if (isReady) {
        card.querySelector("[data-act=fight]").addEventListener("click", () => {
          this.hide();
          this.onSelectEncounter?.(e.id, { coach: this.coachDefault, mode: this.coachDefault ? "coach" : "normal" });
        });
        card.querySelector("[data-act=coach]").addEventListener("click", () => {
          this.hide();
          this.onSelectEncounter?.(e.id, { coach: true, mode: "coach" });
        });
      }
      grid.appendChild(card);
    });
  }
  show() {
    this.visible = true;
    this.render();
    this.root?.classList.remove("hidden");
    if (typeof document !== "undefined")
      document.exitPointerLock?.();
  }
  hide() {
    this.visible = false;
    this.root?.classList.add("hidden");
  }
  toggle() {
    if (this.visible)
      this.hide();
    else
      this.show();
    return this.visible;
  }
  dispose() {
    if (typeof window !== "undefined" && this._onKeyDown) {
      window.removeEventListener("keydown", this._onKeyDown);
    }
    this.root?.remove();
  }
}
export {
  projectWorldToScreen,
  fmtRaceTime,
  bakeTerrainHillshade,
  TerrainMinimap,
  KeyboardPauseMenu,
  HUD_FONT,
  EncounterRosterOverlay,
  ArWaypointProjector,
  AnalogTachometer,
  ActionHudController
};
