// CPU multiple-scattering reference for strand hair: progressive path tracing through the explicit fibers
// (finite cylinders of the strand radius in a uniform grid) with the same HairFiberBCSDF used by HairRenderer,
// next-event estimation to a directional light, Lambertian core sphere, Russian roulette and up to `maxDepth`
// bounces. It starts from the renderer's G-buffer first hits so a pixel of the reference and of the
// single / dual (Zinke et al., ACM TOG 2008, DOI 10.1145/1360612.1360631) / M2 (Hu et al., ACM TOG 2026,
// DOI 10.1145/3811343) approximations share the same visible fiber, offset h and tangent; only the light transport
// differs. Mirrors the "path" reference method of the M2 paper's release (brute-force hair path tracing).
import { HairFiberBCSDF } from "./HairStrands.js";

const PI = Math.PI;
const HALF_PI = PI * 0.5;
const TWO_PI = 2 * PI;

/**
 * Path-traced reference renderer over explicit hair fibers.
 */
export class HairPathReference {
  /**
   * @param {import("./HairStrands.js").HairStrands} strands
   * @param {{ fiber?: HairFiberBCSDF, lightDir?: { x: number, y: number, z: number },
   *   lightIrradiance?: { r: number, g: number, b: number }, environment?: { r: number, g: number, b: number },
   *   maxDepth?: number, rrDepth?: number, rng?: () => number }} [options]
   */
  constructor(strands, options = {}) {
    const {
      fiber = new HairFiberBCSDF(), lightDir = { x: 0.5, y: 0.8, z: 0.35 }, lightIrradiance = { r: 3, g: 3, b: 3 },
      environment = { r: 0, g: 0, b: 0 }, maxDepth = 64, rrDepth = 4, rng = Math.random,
    } = options;
    this.strands = strands;
    this.fiber = fiber;
    const l = Math.hypot(lightDir.x, lightDir.y, lightDir.z);
    this.light = new Float64Array([lightDir.x / l, lightDir.y / l, lightDir.z / l]);
    this.lightE = new Float64Array([lightIrradiance.r, lightIrradiance.g, lightIrradiance.b]);
    this.env = new Float64Array([environment.r, environment.g, environment.b]);
    this.maxDepth = maxDepth;
    this.rrDepth = rrDepth;
    this.rng = rng;
    this.hitT = 0;
    this.hitS = 0;
    this._sample = new Float64Array(7);
    this._S = new Float64Array(3);
    this._build();
  }

  _build() {
    const { positions, strandCount, vertsPerStrand: V, radius } = this.strands;
    const n = strandCount * (V - 1);
    this.segCount = n;
    this.segVerts = V - 1;
    const A = (this.segA = new Float64Array(n * 3));
    const D = (this.segD = new Float64Array(n * 3));
    const Ls = (this.segLen = new Float64Array(n));
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let s = 0, k = 0; s < strandCount; s++) {
      for (let j = 0; j < V - 1; j++, k++) {
        const o = (s * V + j) * 3;
        const ax = positions[o], ay = positions[o + 1], az = positions[o + 2];
        const dx = positions[o + 3] - ax, dy = positions[o + 4] - ay, dz = positions[o + 5] - az;
        const len = Math.hypot(dx, dy, dz) || 1e-9;
        A[k * 3] = ax; A[k * 3 + 1] = ay; A[k * 3 + 2] = az;
        D[k * 3] = dx / len; D[k * 3 + 1] = dy / len; D[k * 3 + 2] = dz / len;
        Ls[k] = len;
        minX = Math.min(minX, ax, ax + dx); minY = Math.min(minY, ay, ay + dy); minZ = Math.min(minZ, az, az + dz);
        maxX = Math.max(maxX, ax, ax + dx); maxY = Math.max(maxY, ay, ay + dy); maxZ = Math.max(maxZ, az, az + dz);
      }
    }
    const pad = radius * 2;
    minX -= pad; minY -= pad; minZ -= pad; maxX += pad; maxY += pad; maxZ += pad;
    const ext = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
    const res = Math.max(8, Math.min(160, Math.round(Math.cbrt(n) * 1.6)));
    const cell = ext / res;
    const nx = Math.max(1, Math.ceil((maxX - minX) / cell));
    const ny = Math.max(1, Math.ceil((maxY - minY) / cell));
    const nz = Math.max(1, Math.ceil((maxZ - minZ) / cell));
    this.grid = { minX, minY, minZ, cell, nx, ny, nz };
    const counts = new Uint32Array(nx * ny * nz + 1);
    const forCells = (k, fn) => {
      const ax = A[k * 3], ay = A[k * 3 + 1], az = A[k * 3 + 2];
      const bx = ax + D[k * 3] * Ls[k], by = ay + D[k * 3 + 1] * Ls[k], bz = az + D[k * 3 + 2] * Ls[k];
      const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - radius - minX) / cell));
      const j0 = Math.max(0, Math.floor((Math.min(ay, by) - radius - minY) / cell));
      const k0 = Math.max(0, Math.floor((Math.min(az, bz) - radius - minZ) / cell));
      const i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx) + radius - minX) / cell));
      const j1 = Math.min(ny - 1, Math.floor((Math.max(ay, by) + radius - minY) / cell));
      const k1 = Math.min(nz - 1, Math.floor((Math.max(az, bz) + radius - minZ) / cell));
      for (let z = k0; z <= k1; z++) for (let y = j0; y <= j1; y++) for (let x = i0; x <= i1; x++) fn((z * ny + y) * nx + x);
    };
    for (let k = 0; k < n; k++) forCells(k, (c) => counts[c + 1]++);
    for (let c = 0; c < nx * ny * nz; c++) counts[c + 1] += counts[c];
    const items = new Uint32Array(counts[nx * ny * nz]);
    const fill = counts.slice(0, nx * ny * nz);
    for (let k = 0; k < n; k++) forCells(k, (c) => { items[fill[c]++] = k; });
    this.cellStart = counts;
    this.cellItems = items;
    this.stamp = new Uint32Array(n);
    this.rayId = 0;
  }

  /**
   * Nearest fiber (entering) or core hit along o + t d (d unit) for t in (tMin, tMax). Segments `excl - 1 ..
   * excl + 1` of the same strand are ignored. Returns the segment index, -2 for the core sphere, -1 for no hit;
   * `hitT` / `hitS` (axial parameter) are set. With `anyHit` the first hit found is returned.
   */
  trace(ox, oy, oz, dx, dy, dz, tMin, tMax, excl, anyHit) {
    const { minX, minY, minZ, cell, nx, ny, nz } = this.grid;
    const r = this.strands.radius;
    const r2 = r * r;
    const A = this.segA, D = this.segD, Ls = this.segLen;
    const per = this.segVerts;
    const exclStrand = excl >= 0 ? Math.floor(excl / per) : -1;
    let best = -1;
    let bestT = tMax;
    let bestS = 0;
    const core = this.strands.core;
    if (core) {
      const cx = ox - core.center.x, cy = oy - core.center.y, cz = oz - core.center.z;
      const b = cx * dx + cy * dy + cz * dz;
      const c = cx * cx + cy * cy + cz * cz - core.radius * core.radius;
      const disc = b * b - c;
      if (disc > 0) {
        const sq = Math.sqrt(disc);
        let t = -b - sq;
        if (t <= tMin) t = -b + sq;
        if (t > tMin && t < bestT) {
          best = -2;
          bestT = t;
          if (anyHit) { this.hitT = t; return -2; }
        }
      }
    }
    // Clip the ray to the grid box.
    const maxX = minX + nx * cell, maxY = minY + ny * cell, maxZ = minZ + nz * cell;
    let t0 = tMin, t1 = bestT;
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
    let ta = (minX - ox) * ix, tb = (maxX - ox) * ix;
    t0 = Math.max(t0, Math.min(ta, tb)); t1 = Math.min(t1, Math.max(ta, tb));
    ta = (minY - oy) * iy; tb = (maxY - oy) * iy;
    t0 = Math.max(t0, Math.min(ta, tb)); t1 = Math.min(t1, Math.max(ta, tb));
    ta = (minZ - oz) * iz; tb = (maxZ - oz) * iz;
    t0 = Math.max(t0, Math.min(ta, tb)); t1 = Math.min(t1, Math.max(ta, tb));
    if (!(t0 <= t1)) { this.hitT = bestT; return best; }
    const id = ++this.rayId;
    const px = ox + dx * t0, py = oy + dy * t0, pz = oz + dz * t0;
    let cxi = Math.min(nx - 1, Math.max(0, Math.floor((px - minX) / cell)));
    let cyi = Math.min(ny - 1, Math.max(0, Math.floor((py - minY) / cell)));
    let czi = Math.min(nz - 1, Math.max(0, Math.floor((pz - minZ) / cell)));
    const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1;
    const dtx = Math.abs(cell * ix), dty = Math.abs(cell * iy), dtz = Math.abs(cell * iz);
    let tnx = dx !== 0 ? (minX + (cxi + (dx > 0 ? 1 : 0)) * cell - ox) * ix : Infinity;
    let tny = dy !== 0 ? (minY + (cyi + (dy > 0 ? 1 : 0)) * cell - oy) * iy : Infinity;
    let tnz = dz !== 0 ? (minZ + (czi + (dz > 0 ? 1 : 0)) * cell - oz) * iz : Infinity;
    const stamp = this.stamp, items = this.cellItems, start = this.cellStart;
    for (;;) {
      const c = (czi * ny + cyi) * nx + cxi;
      for (let q = start[c], qe = start[c + 1]; q < qe; q++) {
        const k = items[q];
        if (stamp[k] === id) continue;
        stamp[k] = id;
        if (exclStrand >= 0 && k >= excl - 1 && k <= excl + 1 && Math.floor(k / per) === exclStrand) continue;
        const ax = A[k * 3], ay = A[k * 3 + 1], az = A[k * 3 + 2];
        const ux = D[k * 3], uy = D[k * 3 + 1], uz = D[k * 3 + 2];
        const qx = ox - ax, qy = oy - ay, qz = oz - az;
        const dd = dx * ux + dy * uy + dz * uz;
        const qd = qx * ux + qy * uy + qz * uz;
        const wx = dx - dd * ux, wy = dy - dd * uy, wz = dz - dd * uz;
        const vx = qx - qd * ux, vy = qy - qd * uy, vz = qz - qd * uz;
        const a = wx * wx + wy * wy + wz * wz;
        if (a < 1e-14) continue;
        const b = wx * vx + wy * vy + wz * vz;
        const cc = vx * vx + vy * vy + vz * vz - r2;
        if (cc <= 0) continue; // origin inside this fiber: only entering hits count
        const disc = b * b - a * cc;
        if (disc <= 0) continue;
        const t = (-b - Math.sqrt(disc)) / a;
        if (t <= tMin || t >= bestT) continue;
        const s = qd + t * dd;
        if (s < 0 || s > Ls[k]) continue;
        best = k;
        bestT = t;
        bestS = s;
        if (anyHit) { this.hitT = t; this.hitS = s; return k; }
      }
      // Advance to the next cell unless the best hit lies inside the current one.
      if (tnx < tny && tnx < tnz) {
        if (bestT <= tnx || tnx > t1) break;
        cxi += sx; tnx += dtx;
        if (cxi < 0 || cxi >= nx) break;
      } else if (tny < tnz) {
        if (bestT <= tny || tny > t1) break;
        cyi += sy; tny += dty;
        if (cyi < 0 || cyi >= ny) break;
      } else {
        if (bestT <= tnz || tnz > t1) break;
        czi += sz; tnz += dtz;
        if (czi < 0 || czi >= nz) break;
      }
    }
    this.hitT = bestT;
    this.hitS = bestS;
    return best;
  }

  /**
   * Path-traces `spp` samples per pixel starting at the HairRenderer G-buffer (`g0` = xyz + h, `g1` = tangent / normal
   * + id: > 0 hair segment + 1, < 0 core, 0 background). Returns linear RGB (Float32Array, 3 per pixel).
   * `maxDepth` 1 gives direct lighting only (single scattering reference).
   */
  renderGBuffer(g0, g1, width, height, cameraPos, spp, { maxDepth = this.maxDepth, out = new Float32Array(width * height * 3) } = {}) {
    const rng = this.rng;
    const f = this.fiber;
    const S = this._S;
    const smp = this._sample;
    const [lx, ly, lz] = this.light;
    const E = this.lightE;
    const env = this.env;
    const core = this.strands.core;
    const radius = this.strands.radius;
    const eps = radius * 1e-3;
    for (let pix = 0; pix < width * height; pix++) {
      const id = g1[pix * 4 + 3];
      out[pix * 3] = out[pix * 3 + 1] = out[pix * 3 + 2] = 0;
      if (id === 0) continue;
      let accR = 0, accG = 0, accB = 0;
      for (let sIdx = 0; sIdx < spp; sIdx++) {
        let x = g0[pix * 4], y = g0[pix * 4 + 1], z = g0[pix * 4 + 2];
        let onHair = id > 0;
        let seg = onHair ? Math.round(id) - 1 : -1;
        let tx = g1[pix * 4], ty = g1[pix * 4 + 1], tz = g1[pix * 4 + 2];
        let tl = Math.hypot(tx, ty, tz) || 1;
        tx /= tl; ty /= tl; tz /= tl;
        let h = Math.max(-1, Math.min(1, g0[pix * 4 + 3]));
        let wox = cameraPos.x - x, woy = cameraPos.y - y, woz = cameraPos.z - z;
        tl = Math.hypot(wox, woy, woz);
        wox /= tl; woy /= tl; woz /= tl;
        let br = 1, bg = 1, bb = 1;
        for (let depth = 0; ; depth++) {
          let wix, wiy, wiz;
          if (onHair) {
            const sinO = Math.max(-0.9999, Math.min(0.9999, wox * tx + woy * ty + woz * tz));
            const cosO = Math.sqrt(1 - sinO * sinO);
            let zx = wox - sinO * tx, zy = woy - sinO * ty, zz = woz - sinO * tz;
            const zl = Math.hypot(zx, zy, zz) || 1;
            zx /= zl; zy /= zl; zz /= zl;
            const yx = zy * tz - zz * ty, yy = zz * tx - zx * tz, yz = zx * ty - zy * tx;
            if (this.trace(x, y, z, lx, ly, lz, eps, Infinity, seg, true) === -1) {
              const sinI = Math.max(-0.9999, Math.min(0.9999, lx * tx + ly * ty + lz * tz));
              const phi = Math.atan2(lx * zx + ly * zy + lz * zz, lx * yx + ly * yy + lz * yz) - HALF_PI;
              f.evalLocal(sinO, cosO, sinI, Math.sqrt(1 - sinI * sinI), phi, h, 0, S);
              accR += br * S[0] * E[0]; accG += bg * S[1] * E[1]; accB += bb * S[2] * E[2];
            }
            if (depth + 1 >= maxDepth) break;
            const pdf = f.sampleLocal(sinO, cosO, h, rng(), rng(), rng(), rng(), smp);
            if (!(pdf > 0)) break;
            br *= smp[4] / pdf; bg *= smp[5] / pdf; bb *= smp[6] / pdf;
            const sinI = smp[0], cosI = smp[1], phiI = HALF_PI + smp[2];
            const cp = Math.cos(phiI) * cosI, sp = Math.sin(phiI) * cosI;
            wix = sinI * tx + cp * yx + sp * zx;
            wiy = sinI * ty + cp * yy + sp * zy;
            wiz = sinI * tz + cp * yz + sp * zz;
          } else {
            // Lambertian core (normal in t*).
            const nx = tx, ny = ty, nz = tz;
            const ndl = nx * lx + ny * ly + nz * lz;
            const alb = core.albedo;
            if (ndl > 0 && this.trace(x, y, z, lx, ly, lz, eps, Infinity, -1, true) === -1) {
              accR += (br * alb.r * ndl * E[0]) / PI; accG += (bg * alb.g * ndl * E[1]) / PI; accB += (bb * alb.b * ndl * E[2]) / PI;
            }
            if (depth + 1 >= maxDepth) break;
            br *= alb.r; bg *= alb.g; bb *= alb.b;
            const u1 = rng(), u2 = rng();
            const rr = Math.sqrt(u1), ph = TWO_PI * u2, cz = Math.sqrt(1 - u1);
            const ax = Math.abs(nx) < 0.9 ? 1 : 0, ay = ax ? 0 : 1;
            let bx = ny * 0 - nz * ay, by = nz * ax - nx * 0, bz = nx * ay - ny * ax;
            const bl = Math.hypot(bx, by, bz);
            bx /= bl; by /= bl; bz /= bl;
            const cx2 = ny * bz - nz * by, cy2 = nz * bx - nx * bz, cz2 = nx * by - ny * bx;
            const c1 = rr * Math.cos(ph), c2 = rr * Math.sin(ph);
            wix = c1 * bx + c2 * cx2 + cz * nx;
            wiy = c1 * by + c2 * cy2 + cz * ny;
            wiz = c1 * bz + c2 * cz2 + cz * nz;
          }
          if (depth >= this.rrDepth) {
            const q = Math.min(0.95, Math.max(br, bg, bb));
            if (rng() >= q) break;
            br /= q; bg /= q; bb /= q;
          }
          const hit = this.trace(x, y, z, wix, wiy, wiz, eps, Infinity, seg, false);
          if (hit === -1) {
            accR += br * env[0]; accG += bg * env[1]; accB += bb * env[2];
            break;
          }
          const t = this.hitT;
          x += wix * t; y += wiy * t; z += wiz * t;
          wox = -wix; woy = -wiy; woz = -wiz;
          if (hit === -2) {
            onHair = false;
            seg = -1;
            tx = x - core.center.x; ty = y - core.center.y; tz = z - core.center.z;
            tl = Math.hypot(tx, ty, tz);
            tx /= tl; ty /= tl; tz /= tl;
            x += tx * eps * 10; y += ty * eps * 10; z += tz * eps * 10;
          } else {
            onHair = true;
            seg = hit;
            tx = this.segD[hit * 3]; ty = this.segD[hit * 3 + 1]; tz = this.segD[hit * 3 + 2];
            // Offset across the fiber in the frame y = cross(w_perp, t) used by the BCSDF.
            const s = this.hitS;
            const ox = x - (this.segA[hit * 3] + tx * s), oy = y - (this.segA[hit * 3 + 1] + ty * s), oz = z - (this.segA[hit * 3 + 2] + tz * s);
            const sinO = wox * tx + woy * ty + woz * tz;
            let zx = wox - sinO * tx, zy = woy - sinO * ty, zz = woz - sinO * tz;
            const zl = Math.hypot(zx, zy, zz) || 1;
            zx /= zl; zy /= zl; zz /= zl;
            const yx = zy * tz - zz * ty, yy = zz * tx - zx * tz, yz = zx * ty - zy * tx;
            h = Math.max(-1, Math.min(1, (ox * yx + oy * yy + oz * yz) / radius));
          }
        }
      }
      out[pix * 3] = accR / spp;
      out[pix * 3 + 1] = accG / spp;
      out[pix * 3 + 2] = accB / spp;
    }
    return out;
  }
}
