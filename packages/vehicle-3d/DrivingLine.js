// Off-road suggested driving line:
// - Precomputes an Outside-Apex-Outside racing line and 2-pass backwards braking speed profile
// - Smoothly blends from the player's current lateral offset over the first 16m ahead so the ribbon
//   never pokes awkwardly out from under neighboring grid cars at the start
// - Soft edge-feathered chevron ribbon with natural HDR colors (calm cyan-blue -> amber lift -> red brake)
import * as THREE from "three";

const GRAVITY = 9.81;
const LATERAL_GRIP = 1.04;
const BRAKE_DECEL = 8.2;
const SLICE_TARGET = 1.2;
const CHEVRON_TARGET = 2.4;
const HALF_WIDTH = 0.76;
const LIFT = 0.09;
const LOOK_BEHIND = 0.0;
const FADE_IN_START = 3.2;
const FADE_IN_END = 10.5;
const LOOK_AHEAD = 125.0;
const CURVE_SPAN = 8;
const MAX_TARGET = 62.0;

// Balanced linear HDR colors that read crisply over desert dirt without looking like neon plastic tape
const COLOR_GO = new THREE.Color(0.06, 0.56, 0.96).multiplyScalar(1.65);
const COLOR_LIFT = new THREE.Color(1.0, 0.68, 0.05).multiplyScalar(1.95);
const COLOR_BRAKE = new THREE.Color(1.0, 0.09, 0.07).multiplyScalar(2.15);

export const DRIVING_LINE_MODES = ["full", "braking", "off"];

function makeChevronTexture() {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 192;
  const ctx = c.getContext("2d");

  // Soft horizontal alpha falloff at ribbon edges so chevrons sit naturally on dirt
  const grad = ctx.createLinearGradient(0, 0, 128, 0);
  grad.addColorStop(0.0, "rgba(255,255,255,0.0)");
  grad.addColorStop(0.14, "rgba(255,255,255,0.92)");
  grad.addColorStop(0.5, "rgba(255,255,255,1.0)");
  grad.addColorStop(0.86, "rgba(255,255,255,0.92)");
  grad.addColorStop(1.0, "rgba(255,255,255,0.0)");
  ctx.fillStyle = grad;

  ctx.beginPath();
  ctx.moveTo(64, 24);
  ctx.lineTo(120, 96);
  ctx.lineTo(120, 144);
  ctx.lineTo(64, 80);
  ctx.lineTo(8, 144);
  ctx.lineTo(8, 96);
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

export class DrivingLine {
  constructor(scene) {
    this.scene = scene;
    this.mode = "full";
    this.terrain = null;
    this.maxSlices = Math.ceil((LOOK_AHEAD + LOOK_BEHIND) / SLICE_TARGET) + 3;

    const nv = this.maxSlices * 2;
    this._pos = new THREE.BufferAttribute(new Float32Array(nv * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this._uv = new THREE.BufferAttribute(new Float32Array(nv * 2), 2).setUsage(THREE.DynamicDrawUsage);
    this._col = new THREE.BufferAttribute(new Float32Array(nv * 4), 4).setUsage(THREE.DynamicDrawUsage);
    const index = [];
    for (let k = 0; k < this.maxSlices - 1; k++) {
      const a = 2 * k;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", this._pos);
    geo.setAttribute("uv", this._uv);
    geo.setAttribute("color", this._col);
    geo.setIndex(index);
    geo.setDrawRange(0, 0);

    const mat = new THREE.MeshBasicMaterial({
      map: makeChevronTexture(),
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      fog: false,
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
    this._tmp = new THREE.Color();
  }

  setMode(mode) {
    this.mode = DRIVING_LINE_MODES.includes(mode) ? mode : "full";
    if (this.mode === "off") this.mesh.geometry.setDrawRange(0, 0);
  }

  cycleMode() {
    const i = DRIVING_LINE_MODES.indexOf(this.mode);
    this.setMode(DRIVING_LINE_MODES[(i + 1) % DRIVING_LINE_MODES.length]);
    return this.mode;
  }

  /** Precomputes the Outside-Apex-Outside racing line and target speeds for a newly loaded track. */
  setTerrain(terrain) {
    this.terrain = terrain;
    const total = terrain.totalLength;
    const n = terrain.sampleCount;
    const ds = total / n;
    const vSample = new Float32Array(n);
    const rawApex = new Float32Array(n);

    for (let i = 0; i < n; i++) {
      const a = terrain.samples[(i - CURVE_SPAN + n) % n];
      const b = terrain.samples[i];
      const c = terrain.samples[(i + CURVE_SPAN) % n];
      const turn = Math.acos(Math.max(-1, Math.min(1, a.tx * b.tx + a.tz * b.tz)));
      const radius = turn > 1e-4 ? ((2 * CURVE_SPAN * ds) / turn) * 1.22 : Infinity;
      vSample[i] = Math.min(MAX_TARGET, Math.sqrt(LATERAL_GRIP * GRAVITY * radius));

      const hw = terrain.halfWidth * (b.widthMul || 1);
      const maxApex = Math.max(1.8, hw * 0.48);
      const turnRight = (c.tx - a.tx) * b.rx + (c.tz - a.tz) * b.rz;
      const aheadC = terrain.samples[(i + CURVE_SPAN * 2) % n];
      const upcoming = (aheadC.tx - b.tx) * b.rx + (aheadC.tz - b.tz) * b.rz;
      const apex = Math.max(-1, Math.min(1, turnRight * 2.4)) * maxApex;
      const wideEntry = Math.abs(turnRight) < 0.05 ? -Math.max(-1, Math.min(1, upcoming * 1.6)) * (maxApex * 0.38) : 0;
      rawApex[i] = Math.max(-maxApex, Math.min(maxApex, apex + wideEntry));
    }

    const smoothApex = new Float32Array(n);
    const win = 6;
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let w = -win; w <= win; w++) acc += rawApex[(i + w + n) % n];
      smoothApex[i] = acc / (win * 2 + 1);
    }

    for (let pass = 0; pass < 2; pass++) {
      for (let k = n - 1; k >= 0; k--) {
        const next = vSample[(k + 1) % n];
        const reach = Math.sqrt(next * next + 2 * BRAKE_DECEL * ds);
        if (reach < vSample[k]) vSample[k] = reach;
      }
    }
    this.vSample = vSample;

    const slices = Math.max(8, Math.round(total / SLICE_TARGET));
    this.slices = slices;
    this.sliceLen = total / slices;
    this.chevronLen = total / Math.max(1, Math.round(total / CHEVRON_TARGET));
    // Store track center + right normal + apex offset per slice so live vehicle lateral blend stays fast
    this.sliceCenter = new Float32Array(slices * 5); // cx, cz, rx, rz, apexLat
    this.edges = new Float32Array(slices * 6);       // prebaked default edges when car is already on line
    this.vSlice = new Float32Array(slices);

    for (let k = 0; k < slices; k++) {
      const s = k * this.sliceLen;
      const p = terrain.pointAtDistance(s);
      const f = s / ds;
      const i0 = Math.floor(f) % n;
      const t = f - Math.floor(f);
      const apexLat = smoothApex[i0] * (1 - t) + smoothApex[(i0 + 1) % n] * t;
      this.vSlice[k] = vSample[i0] * (1 - t) + vSample[(i0 + 1) % n] * t;

      const sc = k * 5;
      this.sliceCenter[sc] = p.x;
      this.sliceCenter[sc + 1] = p.z;
      this.sliceCenter[sc + 2] = p.rx;
      this.sliceCenter[sc + 3] = p.rz;
      this.sliceCenter[sc + 4] = apexLat;

      const lx = p.x + p.rx * (apexLat - HALF_WIDTH);
      const lz = p.z + p.rz * (apexLat - HALF_WIDTH);
      const rx = p.x + p.rx * (apexLat + HALF_WIDTH);
      const rz = p.z + p.rz * (apexLat + HALF_WIDTH);
      const o = k * 6;
      this.edges[o] = lx;
      this.edges[o + 1] = terrain.sampleAt(lx, lz).y + LIFT;
      this.edges[o + 2] = lz;
      this.edges[o + 3] = rx;
      this.edges[o + 4] = terrain.sampleAt(rx, rz).y + LIFT;
      this.edges[o + 5] = rz;
    }
    this.mesh.geometry.setDrawRange(0, 0);
  }

  update(vehicle) {
    const terrain = this.terrain;
    const geo = this.mesh.geometry;
    if (!terrain || !vehicle || this.mode === "off") {
      geo.setDrawRange(0, 0);
      return;
    }
    const closest = terrain.closestTrackPoint(vehicle.position.x, vehicle.position.z, 2);
    const gripScale = Math.sqrt(Math.max(0.6, Math.min(1.1, vehicle.surface?.frictionScale ?? 0.92)));
    const speed = Math.max(0, vehicle.speed);
    const braking = this.mode === "braking";
    const k0 = Math.ceil((closest.s - LOOK_BEHIND) / this.sliceLen);
    const count = Math.min(this.maxSlices, Math.floor((LOOK_AHEAD + LOOK_BEHIND) / this.sliceLen));

    const kStart = ((k0 % this.slices) + this.slices) % this.slices;
    const startApex = this.sliceCenter[kStart * 5 + 4];
    const maxTrackLat = terrain.halfWidth * 0.78;
    const clampedCarLat = Math.max(-maxTrackLat, Math.min(maxTrackLat, closest.lateral));
    const leadDelta = clampedCarLat - startApex;
    const needLeadBlend = Math.abs(leadDelta) > 0.25;

    const pos = this._pos.array;
    const uv = this._uv.array;
    const col = this._col.array;
    for (let j = 0; j < count; j++) {
      const kAbs = k0 + j;
      const k = ((kAbs % this.slices) + this.slices) % this.slices;
      const s = kAbs * this.sliceLen;
      const ahead = s - closest.s;
      const p = j * 6;

      // Smoothly merge from the car's current lateral lane into the optimal apex line over the first 22m
      if (needLeadBlend && ahead < 22.0) {
        const u = Math.max(0, Math.min(1, ahead / 22.0));
        const ease = 1 - u * u * (3 - 2 * u);
        const sc = k * 5;
        const cx = this.sliceCenter[sc];
        const cz = this.sliceCenter[sc + 1];
        const nrx = this.sliceCenter[sc + 2];
        const nrz = this.sliceCenter[sc + 3];
        const lat = this.sliceCenter[sc + 4] + leadDelta * ease;
        const lx = cx + nrx * (lat - HALF_WIDTH);
        const lz = cz + nrz * (lat - HALF_WIDTH);
        const rx = cx + nrx * (lat + HALF_WIDTH);
        const rz = cz + nrz * (lat + HALF_WIDTH);
        pos[p] = lx;
        pos[p + 1] = terrain.sampleAt(lx, lz).y + LIFT;
        pos[p + 2] = lz;
        pos[p + 3] = rx;
        pos[p + 4] = terrain.sampleAt(rx, rz).y + LIFT;
        pos[p + 5] = rz;
      } else {
        const o = k * 6;
        pos[p] = this.edges[o];
        pos[p + 1] = this.edges[o + 1];
        pos[p + 2] = this.edges[o + 2];
        pos[p + 3] = this.edges[o + 3];
        pos[p + 4] = this.edges[o + 4];
        pos[p + 5] = this.edges[o + 5];
      }

      const v = s / this.chevronLen;
      uv[j * 4] = 0;
      uv[j * 4 + 1] = v;
      uv[j * 4 + 2] = 1;
      uv[j * 4 + 3] = v;

      const over = speed - this.vSlice[k] * gripScale;
      if (over <= 0) this._tmp.copy(COLOR_GO);
      else if (over < 4.5) this._tmp.copy(COLOR_GO).lerp(COLOR_LIFT, over / 4.5);
      else if (over < 12.0) this._tmp.copy(COLOR_LIFT).lerp(COLOR_BRAKE, (over - 4.5) / 7.5);
      else this._tmp.copy(COLOR_BRAKE);

      const fadeIn = THREE.MathUtils.smoothstep(ahead, FADE_IN_START, FADE_IN_END);
      const fadeOut = 1 - THREE.MathUtils.smoothstep(ahead, LOOK_AHEAD * 0.55, LOOK_AHEAD);
      let alpha = 0.72 * fadeIn * fadeOut;
      if (over > 0) alpha = Math.min(0.92, alpha + 0.16);
      if (braking) alpha *= THREE.MathUtils.smoothstep(over, 0.5, 4.0);

      const c = j * 8;
      col[c] = col[c + 4] = this._tmp.r;
      col[c + 1] = col[c + 5] = this._tmp.g;
      col[c + 2] = col[c + 6] = this._tmp.b;
      col[c + 3] = col[c + 7] = alpha;
    }

    this._pos.needsUpdate = true;
    this._uv.needsUpdate = true;
    this._col.needsUpdate = true;
    geo.setDrawRange(0, (count - 1) * 6);
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.map?.dispose();
    this.mesh.material.dispose();
  }
}
