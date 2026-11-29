// Heading-up circular terrain minimap with offline heightmap hillshade baking & dynamic speed zoom.
// Extracted from Forza Horizon 5 Baja HUD and generalized for any HeightfieldGrid / TerrainSurface open world.

const DEFAULT_SIZE = 300;

/**
 * Computes a hillshaded RGBA bitmap (and optional offscreen HTMLCanvasElement in browsers)
 * from any square heightmap grid.
 *
 * @param {Float32Array | number[]} data - Row-major height values (gridSize * gridSize)
 * @param {number} gridSize
 * @param {{ minX: number, maxX: number, minZ: number, maxZ: number }} bounds
 * @param {{ upsample?: number, sunDir?: [number, number, number], lowColor?: [number, number, number], highColor?: [number, number, number] }} [opts]
 */
export function bakeTerrainHillshade(data, gridSize, bounds, opts = {}) {
  if (!data || !gridSize || gridSize < 2 || !bounds) return null;
  const n = gridSize;
  const up = Math.max(1, opts.upsample ?? 2);
  const W = (n - 1) * up + 1;
  const cellX = (bounds.maxX - bounds.minX) / (n - 1);
  const cellZ = (bounds.maxZ - bounds.minZ) / (n - 1);

  const h = (i, j) => data[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
  let hMin = Infinity;
  let hMax = -Infinity;
  for (let k = 0; k < data.length; k++) {
    if (data[k] < hMin) hMin = data[k];
    if (data[k] > hMax) hMax = data[k];
  }

  const [lx, ly, lz] = opts.sunDir || [-0.55, 0.62, -0.55];
  const ll = Math.hypot(lx, ly, lz) || 1;
  const lowC = opts.lowColor || [120, 104, 86];
  const highC = opts.highColor || [190, 162, 130];

  const shadeGrid = new Float32Array(n * n);
  const heightGrid = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const dx = (h(i + 1, j) - h(i - 1, j)) / (2 * cellX || 1);
      const dz = (h(i, j + 1) - h(i, j - 1)) / (2 * cellZ || 1);
      const nl = Math.hypot(dx, 1, dz);
      const dot = (-dx * lx + ly - dz * lz) / (nl * ll);
      shadeGrid[j * n + i] = Math.max(0, dot);
      heightGrid[j * n + i] = (h(i, j) - hMin) / Math.max(1e-4, hMax - hMin);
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

  for (let y = 0; y < W; y++) {
    for (let x = 0; x < W; x++) {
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
    spanZ: bounds.maxZ - bounds.minZ,
  };
}

/**
 * Heading-up circular Canvas minimap supporting heightmap hillshade backdrops, GPS route splines,
 * speed-adaptive zoom, and arbitrary world markers (rivals, checkpoints, NPCs, objectives).
 */
export class TerrainMinimap {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas?.getContext?.("2d") || null;
    this.size = opts.size ?? DEFAULT_SIZE;
    this.radius = opts.radius ?? this.size * 0.486;
    this.anchorYRatio = opts.anchorYRatio ?? 0.65; // player sits below center so more ahead is visible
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
    if (!this.canvas) return;
    const px = Math.round(this.size * this.scale);
    if (this.canvas.width !== px || this.canvas.height !== px) {
      this.canvas.width = px;
      this.canvas.height = px;
    }
  }

  /** Accepts a 3a `TerrainSurface` or `{ hmData, hmMeta, samples }` or explicit `{ data, gridSize, bounds, route }`. */
  setTerrain(terrain, opts = {}) {
    if (!terrain) return;
    const data = terrain.hmData || terrain.data || terrain.heights;
    const meta = terrain.hmMeta || terrain.bounds || {
      gridSize: terrain.gridSize,
      minX: terrain.minX,
      maxX: terrain.maxX,
      minZ: terrain.minZ,
      maxZ: terrain.maxZ,
    };
    const gridSize = meta?.gridSize || terrain.gridSize;
    if (data && gridSize) {
      this.backdrop = bakeTerrainHillshade(data, gridSize, meta, { upsample: opts.upsample ?? 4, ...opts });
    }
    if (terrain.samples?.length) {
      const pts = [];
      for (let i = 0; i < terrain.samples.length; i += 2) pts.push(terrain.samples[i]);
      this.route = pts;
      this.closedRoute = opts.closedRoute ?? true;
    } else if (opts.route) {
      this.route = opts.route;
      this.closedRoute = opts.closedRoute ?? false;
    }
  }

  /** Converts a world `(x, z)` coordinate into logical minimap canvas pixels for a given player pose. */
  worldToMap(wx, wz, playerX, playerZ, playerYaw, zoom = this.zoom) {
    const C = this.size * 0.5;
    const anchorY = this.size * this.anchorYRatio;
    const cs = Math.cos(playerYaw);
    const sn = Math.sin(playerYaw);
    const dx = wx - playerX;
    const dz = wz - playerZ;
    return {
      x: C + (-zoom * cs * dx + zoom * sn * dz),
      y: anchorY + (-zoom * sn * dx - zoom * cs * dz),
    };
  }

  draw({ x, z, yaw = 0, speed = 0, markers = [], checkpoint = null, dt = 0.016 }) {
    const ctx = this.ctx;
    if (!ctx) return;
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

    ctx.setTransform(
      this.scale * a,
      this.scale * b,
      this.scale * c,
      this.scale * d,
      this.scale * (C - (a * x + c * z)),
      this.scale * (anchorY - (b * x + d * z)),
    );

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
      for (let i = 0; i <= end; i++) {
        const p = this.route[i % this.route.length];
        if (i === 0) ctx.moveTo(p.x, p.z);
        else ctx.lineTo(p.x, p.z);
      }
      ctx.strokeStyle = "rgba(0,0,0,0.55)";
      ctx.lineWidth = 10 / k;
      ctx.stroke();
      ctx.strokeStyle = this.routeColor;
      ctx.lineWidth = 5 / k;
      ctx.stroke();
    }

    // Screen-space markers & player arrow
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

    // Player heading triangle at anchor
    ctx.fillStyle = this.playerColor;
    ctx.beginPath();
    ctx.moveTo(C, anchorY - 10);
    ctx.lineTo(C + 7, anchorY + 7);
    ctx.lineTo(C, anchorY + 3);
    ctx.lineTo(C - 7, anchorY + 7);
    ctx.closePath();
    ctx.fill();

    ctx.restore();

    // Outer ring border
    ctx.strokeStyle = "rgba(255,255,255,0.28)";
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(C, C, R, 0, Math.PI * 2);
    ctx.stroke();
  }
}
