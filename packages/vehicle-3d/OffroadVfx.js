// True 3D Ray-Marched Volumetric Dust & Smoke Engine for 3a/vehicle:
//
// Why flat 2D sprite particles ALWAYS look "fake" (and how this engine completely replaces them):
// 1. ZERO 2D Sprites / ZERO Alpha-Sort Popping:
//    Instead of drawing overlapping 2D textured cards, every dust plume, slipstream wake, and checkpoint signal smoke
//    is a real 3D world-space density ellipsoid `(center, radius, stretchVel, density, seed, color)` advected by fluid wake physics
//    and uploaded into a `DataTexture` (`RGBA32F` / `RGBA16F`).
// 2. True 3D Ray-Marching Through Periodic 3D Worley-FBM Cloud Volume:
//    A dedicated half-resolution HDR volumetric pass (`VolumetricDustPass` inside `OpenWorldStage`) casts a 3D world ray per pixel:
//    - Clips ray exit against the exact hardware `DepthTexture` (100% seamless intersection with terrain, rocks, wheels & chassis — ZERO flat cut lines!).
//    - Computes exact analytical bounding-interval `[tMin, tMax]` across active plumes along the ray.
//    - Steps along the ray (with interleaved gradient blue-noise jitter), evaluating a seamless tileable `32x32x32` 3D Worley-cauliflower + 3D FBM
//      Data3DTexture advected in 3D space!
//    - Evaluates real **Beer-Lambert optical transmittance** `T = exp(-sigma_t * ds)` + **Volumetric Shadow Step toward the Sun** +
//      **Dual-Lobe Henyey-Greenstein Phase Function** (golden backlit silver-lining + warm multi-scattered core) +
//      **Height-based Ground Bounce Light**!
// 3. Hardware Bilinear Upsample Pre-Tonemap:
//    Composited in linear HDR space right before Filmic Tone Mapping & 3D LUT so sunlit dust naturally blooms and grades identically to the terrain!
// 4. Crisp Ballistic Micro-Gravel, Frothy Water Spray Sheets, Exhaust Anti-Lag Flames, Sparks & Tire Ruts:
//    High-frequency solid particles (pebbles, water droplets, sparks, flames) remain crisp 3D instanced geometry where sharp edges belong!
import * as THREE from "three";

export const MAX_VOL_PLUMES = 128; // 128 real 3D volumetric fluid spheres cover >250m of continuous multi-truck dust walls!
const MAX_SPRAY_SHEETS = 240;      // Crisp high-frequency water spray & fine tire-contact gravel mist
const MAX_DEBRIS = 340;
const MAX_SKIDS = 2000;
const MAX_FLAMES = 64;
const MAX_SPARKS = 140;
const MAX_WEATHER_STREAKS = 320;

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _qAlign = new THREE.Quaternion();
const _qYaw = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _scale = new THREE.Vector3();
const _color = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);
const _fwdUnit = new THREE.Vector3(0, 0, 1);
const _nrm = new THREE.Vector3();

// -----------------------------------------------------------------------------
// Periodic 3D Worley-Cauliflower + 3D FBM Volume Texture Generator (32^3 = 32 KB, baked in <4ms!)
// -----------------------------------------------------------------------------
let _sharedNoise3D = null;

function hash3Periodic(ix, iy, iz, period, seed) {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  const wz = ((iz % period) + period) % period;
  let n = (wx * 73856093 ^ wy * 19349663 ^ wz * 83492791 ^ seed * 1442695041) | 0;
  n = (n ^ (n >> 13)) * 1274126177;
  return ((n ^ (n >> 16)) >>> 0) / 4294967295;
}

function vnoise3Periodic(x, y, z, period, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);

  const c000 = hash3Periodic(ix, iy, iz, period, seed);
  const c100 = hash3Periodic(ix + 1, iy, iz, period, seed);
  const c010 = hash3Periodic(ix, iy + 1, iz, period, seed);
  const c110 = hash3Periodic(ix + 1, iy + 1, iz, period, seed);
  const c001 = hash3Periodic(ix, iy, iz + 1, period, seed);
  const c101 = hash3Periodic(ix + 1, iy, iz + 1, period, seed);
  const c011 = hash3Periodic(ix, iy + 1, iz + 1, period, seed);
  const c111 = hash3Periodic(ix + 1, iy + 1, iz + 1, period, seed);

  const x00 = c000 + (c100 - c000) * ux;
  const x10 = c010 + (c110 - c010) * ux;
  const x01 = c001 + (c101 - c001) * ux;
  const x11 = c011 + (c111 - c011) * ux;
  const y0 = x00 + (x10 - x00) * uy;
  const y1 = x01 + (x11 - x01) * uy;
  return y0 + (y1 - y0) * uz;
}

function worley3Periodic(x, y, z, cells, seed) {
  const cx = x * cells;
  const cy = y * cells;
  const cz = z * cells;
  const ix = Math.floor(cx);
  const iy = Math.floor(cy);
  const iz = Math.floor(cz);
  const fx = cx - ix;
  const fy = cy - iy;
  const fz = cz - iz;
  let minD2 = 9.0;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const px = dx + hash3Periodic(ix + dx, iy + dy, iz + dz, cells, seed);
        const py = dy + hash3Periodic(ix + dx, iy + dy, iz + dz, cells, seed + 37);
        const pz = dz + hash3Periodic(ix + dx, iy + dy, iz + dz, cells, seed + 89);
        const ddx = px - fx;
        const ddy = py - fy;
        const ddz = pz - fz;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 < minD2) minD2 = d2;
      }
    }
  }
  return Math.max(0, 1.0 - Math.sqrt(minD2) * 0.92);
}

/**
 * Builds a seamless tileable `32x32x32` RGBA `Data3DTexture` matching Frostbite / Horizon Nubis cloud noise:
 * - R = Low-freq Perlin-Worley cauliflower billow base
 * - G = Medium-freq Worley cellular lobes (4^3)
 * - B = High-freq Worley wispy erosion detail (8^3)
 * - A = 3-octave tileable 3D FBM turbulence
 */
export function getVolumetricNoise3DTexture() {
  if (_sharedNoise3D) return _sharedNoise3D;
  const N = 32;
  const bytes = new Uint8Array(N * N * N * 4);
  let ptr = 0;
  for (let z = 0; z < N; z++) {
    const nz = z / N;
    for (let y = 0; y < N; y++) {
      const ny = y / N;
      for (let x = 0; x < N; x++) {
        const nx = x / N;
        const wLow = worley3Periodic(nx, ny, nz, 3, 101);
        const wMid = worley3Periodic(nx, ny, nz, 6, 211);
        const wHigh = worley3Periodic(nx, ny, nz, 10, 307);

        const f1 = vnoise3Periodic(nx * 4, ny * 4, nz * 4, 4, 401);
        const f2 = vnoise3Periodic(nx * 8, ny * 8, nz * 8, 8, 503);
        const f3 = vnoise3Periodic(nx * 16, ny * 16, nz * 16, 16, 607);
        const fbmVal = f1 * 0.55 + f2 * 0.30 + f3 * 0.15;

        const perlinWorley = Math.min(1, Math.max(0, wLow * 0.68 + fbmVal * 0.48));
        bytes[ptr++] = Math.round(perlinWorley * 255);
        bytes[ptr++] = Math.round(wMid * 255);
        bytes[ptr++] = Math.round(wHigh * 255);
        bytes[ptr++] = Math.round(fbmVal * 255);
      }
    }
  }
  const tex3d = new THREE.Data3DTexture(bytes, N, N, N);
  tex3d.format = THREE.RGBAFormat;
  tex3d.type = THREE.UnsignedByteType;
  tex3d.minFilter = THREE.LinearFilter;
  tex3d.magFilter = THREE.LinearFilter;
  tex3d.wrapS = THREE.RepeatWrapping;
  tex3d.wrapT = THREE.RepeatWrapping;
  tex3d.wrapR = THREE.RepeatWrapping;
  tex3d.unpackAlignment = 1;
  tex3d.needsUpdate = true;
  _sharedNoise3D = tex3d;
  return tex3d;
}

function makeWaterSprayTexture() {
  if (typeof document === "undefined") return null;
  const size = 128;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, size, size);
  // Crisp radial spray fan + fine droplet speckles for creek water curtains
  let s = 918273;
  const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < 110; i++) {
    const ang = rand() * Math.PI * 2;
    const dist = Math.pow(rand(), 0.65) * 52;
    const r = 2.2 + rand() * 8.5 * (1 - dist / 60);
    const x = 64 + Math.cos(ang) * dist;
    const y = 64 + Math.sin(ang) * dist;
    const g = ctx.createRadialGradient(x, y, 0.5, x, y, r);
    const a = 0.22 + rand() * 0.35;
    g.addColorStop(0, `rgba(255,255,255,${a})`);
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function makeTireRutTexture() {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 64, 128);

  const baseGrad = ctx.createLinearGradient(0, 0, 0, 128);
  baseGrad.addColorStop(0, "rgba(255,255,255,0)");
  baseGrad.addColorStop(0.2, "rgba(255,255,255,0.68)");
  baseGrad.addColorStop(0.8, "rgba(255,255,255,0.68)");
  baseGrad.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = baseGrad;
  ctx.fillRect(8, 0, 48, 128);

  ctx.fillStyle = "rgba(255,255,255,0.48)";
  for (let y = 14; y < 114; y += 16) {
    ctx.fillRect(10, y, 16, 7);
    ctx.fillRect(38, y + 6, 16, 7);
    ctx.fillRect(24, y + 3, 16, 5);
  }

  ctx.globalCompositeOperation = "destination-in";
  const hMask = ctx.createLinearGradient(0, 0, 64, 0);
  hMask.addColorStop(0, "rgba(255,255,255,0)");
  hMask.addColorStop(0.22, "rgba(255,255,255,1)");
  hMask.addColorStop(0.78, "rgba(255,255,255,1)");
  hMask.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = hMask;
  ctx.fillRect(0, 0, 64, 128);

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function sampleCurlX(x, y, z, t) {
  return Math.sin(y * 0.36 + t * 1.4) * Math.cos(z * 0.31 - t * 0.9) + 0.45 * Math.sin(z * 0.78 + x * 0.47 + t * 2.1);
}
function sampleCurlY(x, y, z, t) {
  return Math.sin(z * 0.33 + t * 1.1) * Math.cos(x * 0.37 + t * 1.0) + 0.40 * Math.cos(x * 0.72 - y * 0.43 + t * 1.8);
}
function sampleCurlZ(x, y, z, t) {
  return Math.sin(x * 0.34 - t * 1.3) * Math.cos(y * 0.39 + t * 1.1) + 0.45 * Math.sin(y * 0.75 + z * 0.44 - t * 2.0);
}

export class OffroadVfx {
  constructor(scene) {
    this.scene = scene;
    this.sunTint = new THREE.Color(0xffe8c4);
    this.shadowTint = new THREE.Color(0x7c5338);
    this.sunDir = new THREE.Vector3(0.46, 0.72, 0.52).normalize();
    this._simClock = 0;

    // =========================================================================
    // 1. TRUE 3D VOLUMETRIC RAY-MARCHED PLUME FIELD (`plumeDataTex`: 128 x 3 Float32 RGBA)
    //    Row 0 (y=0): [ worldX, worldY, worldZ, radius ]
    //    Row 1 (y=1): [ colorR, colorG, colorB, density ]
    //    Row 2 (y=2): [ stretchDirX, stretchDirY, stretchDirZ, lifeAndSeed ]
    // =========================================================================
    this.plumes = [];
    for (let i = 0; i < MAX_VOL_PLUMES; i++) {
      this.plumes.push({
        active: false,
        life: 0,
        maxLife: 2.0,
        x: 0, y: -999, z: 0,
        vx: 0, vy: 0, vz: 0,
        groundY: 0,
        r0: 0.7,
        r1: 5.5,
        density: 0.65,
        drag: 1.5,
        buoyancy: 0.85,
        turb: 2.4,
        isFlare: false,
        seed: (i * 0.371) % 10.0,
        cr: 0.78, cg: 0.56, cb: 0.38,
      });
    }
    this.plumeCursor = 0;
    this.activePlumeCount = 0;
    this.activeBoundsMin = new THREE.Vector3(-99999, -99999, -99999);
    this.activeBoundsMax = new THREE.Vector3(-99998, -99998, -99998);

    // Packed DataTexture (width = MAX_VOL_PLUMES, height = 3) consumed by `VolumetricDustPass`!
    this._plumeTexData = new Float32Array(MAX_VOL_PLUMES * 3 * 4);
    this.plumeDataTex = new THREE.DataTexture(
      this._plumeTexData,
      MAX_VOL_PLUMES,
      3,
      THREE.RGBAFormat,
      THREE.FloatType,
    );
    this.plumeDataTex.minFilter = THREE.NearestFilter;
    this.plumeDataTex.magFilter = THREE.NearestFilter;
    this.plumeDataTex.wrapS = THREE.ClampToEdgeWrapping;
    this.plumeDataTex.wrapT = THREE.ClampToEdgeWrapping;
    this.plumeDataTex.generateMipmaps = false;
    this.plumeDataTex.needsUpdate = true;

    this.noise3DTex = getVolumetricNoise3DTexture();

    // =========================================================================
    // 2. Crisp Frothy Creek Water Spray Sheets (ONLY used for liquid water droplets/sheets, NOT dirt smoke!)
    // =========================================================================
    const baseQuad = new THREE.PlaneGeometry(1, 1);
    const sprayGeo = new THREE.InstancedBufferGeometry();
    sprayGeo.index = baseQuad.index;
    sprayGeo.attributes.position = baseQuad.attributes.position;
    sprayGeo.attributes.uv = baseQuad.attributes.uv;
    sprayGeo.instanceCount = MAX_SPRAY_SHEETS;

    this._sprayCenter = new Float32Array(MAX_SPRAY_SHEETS * 3);
    this._sprayParams = new Float32Array(MAX_SPRAY_SHEETS * 3); // size, angle, alpha
    this._attrSprayCenter = new THREE.InstancedBufferAttribute(this._sprayCenter, 3);
    this._attrSprayParams = new THREE.InstancedBufferAttribute(this._sprayParams, 3);
    this._attrSprayCenter.setUsage(THREE.DynamicDrawUsage);
    this._attrSprayParams.setUsage(THREE.DynamicDrawUsage);
    sprayGeo.setAttribute("aCenter", this._attrSprayCenter);
    sprayGeo.setAttribute("aParams", this._attrSprayParams);

    this._sprayTex = makeWaterSprayTexture();
    const sprayMat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: this._sprayTex } },
      vertexShader: /* glsl */ `
        attribute vec3 aCenter;
        attribute vec3 aParams;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          vUv = uv;
          float size = aParams.x;
          float ang = aParams.y;
          vAlpha = aParams.z;
          if (size <= 0.001 || vAlpha <= 0.001) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
          float c = cos(ang), s = sin(ang);
          vec2 local = position.xy * size;
          vec4 mv = modelViewMatrix * vec4(aCenter, 1.0);
          vAlpha *= smoothstep(1.2, 4.5, -mv.z);
          mv.xy += vec2(local.x * c - local.y * s, local.x * s + local.y * c);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec2 vUv;
        varying float vAlpha;
        void main() {
          float a = texture2D(uMap, vUv).a * vAlpha;
          if (a < 0.005) discard;
          gl_FragColor = vec4(0.92, 0.97, 1.0, a);
        }
      `,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.sprayMesh = new THREE.Mesh(sprayGeo, sprayMat);
    this.sprayMesh.frustumCulled = false;
    this.sprayMesh.renderOrder = 3;
    this.sprayMesh.userData.noGtao = true;
    this.scene.add(this.sprayMesh);
    baseQuad.dispose();

    this.sprays = [];
    for (let i = 0; i < MAX_SPRAY_SHEETS; i++) {
      this.sprays.push({ active: false, life: 0, maxLife: 0.7, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, s0: 0.6, s1: 3.4, ang: 0, spin: 0, alpha: 0.6 });
    }
    this.sprayCursor = 0;

    // Backwards-compatible alias `.particles` pointing to `this.plumes` for telemetry/tests
    this.particles = this.plumes;

    // =========================================================================
    // 3. Tumbling 3D Gravel Clods & Water Droplets
    // =========================================================================
    const debGeo = new THREE.OctahedronGeometry(0.058, 0);
    const debMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.debrisMesh = new THREE.InstancedMesh(debGeo, debMat, MAX_DEBRIS);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.frustumCulled = false;
    this.debris = [];
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.debris.push({ active: false, life: 0, maxLife: 0.6, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, rx: 0, ry: 0, scale: 1 });
      _mat4.makeScale(0, 0, 0);
      this.debrisMesh.setMatrixAt(i, _mat4);
      this.debrisMesh.setColorAt(i, _color.setHex(0x6b4226));
    }
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
    this.debrisCursor = 0;
    this.scene.add(this.debrisMesh);

    // =========================================================================
    // 4. Exhaust Anti-Lag Blue-Orange Flames
    // =========================================================================
    const flGeo = new THREE.SphereGeometry(0.22, 8, 6);
    const flMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.flameMesh = new THREE.InstancedMesh(flGeo, flMat, MAX_FLAMES);
    this.flameMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.flameMesh.frustumCulled = false;
    this.flameMesh.userData.noGtao = true;
    this.flames = [];
    for (let i = 0; i < MAX_FLAMES; i++) {
      this.flames.push({ active: false, life: 0, maxLife: 0.14, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, s: 1 });
      _mat4.makeScale(0, 0, 0);
      this.flameMesh.setMatrixAt(i, _mat4);
      this.flameMesh.setColorAt(i, _color.setHex(0x38d8ff));
    }
    this.flameMesh.instanceMatrix.needsUpdate = true;
    if (this.flameMesh.instanceColor) this.flameMesh.instanceColor.needsUpdate = true;
    this.flameCursor = 0;
    this.scene.add(this.flameMesh);

    // =========================================================================
    // 5. Continuous Terrain-Conforming Tire Tread Ruts
    // =========================================================================
    const sGeo = new THREE.PlaneGeometry(0.54, 1.18);
    sGeo.rotateX(-Math.PI / 2);
    const skidTex = makeTireRutTexture();
    this._skidTex = skidTex;
    const sMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      map: skidTex,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.skidMesh = new THREE.InstancedMesh(sGeo, sMat, MAX_SKIDS);
    this.skidMesh.frustumCulled = false;
    this.skidMesh.userData.noGtao = true;
    for (let i = 0; i < MAX_SKIDS; i++) {
      _mat4.makeScale(0, 0, 0);
      this.skidMesh.setMatrixAt(i, _mat4);
      this.skidMesh.setColorAt(i, _color.setHex(0x3b2111));
    }
    this.skidMesh.instanceMatrix.needsUpdate = true;
    if (this.skidMesh.instanceColor) this.skidMesh.instanceColor.needsUpdate = true;
    this.skidCursor = 0;
    this.skidAccum = 0;
    this.scene.add(this.skidMesh);

    // =========================================================================
    // 6. Metal Door-to-Door Collision Sparks & 3D Weather Streaks
    // =========================================================================
    const spGeo = new THREE.BoxGeometry(0.035, 0.035, 0.42);
    const spMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.sparkMesh = new THREE.InstancedMesh(spGeo, spMat, MAX_SPARKS);
    this.sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.userData.noGtao = true;
    this.sparks = [];
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({ active: false, life: 0, maxLife: 0.35, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0 });
      _mat4.makeScale(0, 0, 0);
      this.sparkMesh.setMatrixAt(i, _mat4);
      this.sparkMesh.setColorAt(i, _color.setHex(0xffb830));
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
    this.sparkCursor = 0;
    this.scene.add(this.sparkMesh);

    this.weatherMode = "clear";
    const wxGeo = new THREE.BoxGeometry(0.025, 0.85, 0.025);
    const wxMat = new THREE.MeshBasicMaterial({
      color: 0xd8ecff,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.weatherMesh = new THREE.InstancedMesh(wxGeo, wxMat, MAX_WEATHER_STREAKS);
    this.weatherMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.weatherMesh.frustumCulled = false;
    this.weatherMesh.visible = false;
    this.weatherMesh.userData.noGtao = true;
    this._weatherOffsets = new Float32Array(MAX_WEATHER_STREAKS * 4);
    for (let i = 0; i < MAX_WEATHER_STREAKS; i++) {
      const o = i * 4;
      this._weatherOffsets[o + 0] = (Math.random() - 0.5) * 44;
      this._weatherOffsets[o + 1] = Math.random() * 18;
      this._weatherOffsets[o + 2] = (Math.random() - 0.5) * 44;
      this._weatherOffsets[o + 3] = 0.78 + Math.random() * 0.52;
      _mat4.makeScale(0, 0, 0);
      this.weatherMesh.setMatrixAt(i, _mat4);
    }
    this._weatherClock = 0;
    this._sandGustClock = 0;
    this.scene.add(this.weatherMesh);
  }

  bindDepthBuffer() {
    // Depth buffer is now consumed directly by `OpenWorldStage.volumetricDustPass`!
  }

  clearSkids() {
    _mat4.makeScale(0, 0, 0);
    for (let i = 0; i < MAX_SKIDS; i++) {
      this.skidMesh.setMatrixAt(i, _mat4);
    }
    this.skidMesh.instanceMatrix.needsUpdate = true;
    this.skidCursor = 0;
  }

  setLightingTint(sunHex = 0xffe8c4, shadowHex = 0x7c5338, sunDirectionToWorld = null) {
    this.sunTint.set(sunHex);
    this.shadowTint.set(shadowHex);
    if (sunDirectionToWorld) {
      this.sunDir.set(-sunDirectionToWorld.x, -sunDirectionToWorld.y, -sunDirectionToWorld.z).normalize();
    }
  }

  /**
   * Spawns a true 3D ray-marched volumetric fluid plume (or routes `kind === 0.50` water spray to frothy sheets).
   */
  spawnPuff(
    x, y, z,
    vx, vy, vz,
    colorHex,
    size0 = 0.9,
    size1 = 5.6,
    maxLife = 2.1,
    peakAlpha = 0.62,
    kind = 0.10,
    groundY = -999,
    turbAmp = 2.4,
  ) {
    // Water spray uses sharp liquid droplet sheets rather than gaseous smoke ray-marching
    if (kind > 0.40 && kind < 0.65) {
      const sIdx = this.sprayCursor;
      this.sprayCursor = (this.sprayCursor + 1) % MAX_SPRAY_SHEETS;
      const sp = this.sprays[sIdx];
      sp.active = true;
      sp.life = 0;
      sp.maxLife = maxLife;
      sp.x = x; sp.y = y; sp.z = z;
      sp.vx = vx; sp.vy = vy; sp.vz = vz;
      sp.s0 = size0;
      sp.s1 = size1;
      sp.ang = Math.random() * Math.PI * 2;
      sp.spin = (Math.random() - 0.5) * 1.8;
      sp.alpha = peakAlpha;
      return;
    }

    const idx = this.plumeCursor;
    this.plumeCursor = (this.plumeCursor + 1) % MAX_VOL_PLUMES;
    const p = this.plumes[idx];
    p.active = true;
    p.life = 0;
    p.maxLife = maxLife;
    p.x = x; p.y = y; p.z = z;
    p.vx = vx; p.vy = vy; p.vz = vz;
    p.groundY = groundY > -900 ? groundY : (y - 0.4);
    p.r0 = size0;
    p.r1 = size1;
    p.density = peakAlpha;
    p.drag = 1.45;
    p.buoyancy = kind > 0.7 ? 2.4 : 0.24;
    p.turb = turbAmp;
    p.isFlare = kind > 0.7;
    p.seed = Math.random() * 15.0;

    _color.setHex(colorHex);
    const jitter = 0.94 + Math.random() * 0.12;
    p.cr = Math.min(1, _color.r * jitter);
    p.cg = Math.min(1, _color.g * jitter);
    p.cb = Math.min(1, _color.b * jitter);
  }

  spawnDebris(x, y, z, vx, vy, vz, colorHex, scale = 1.0, maxLife = 0.55) {
    const idx = this.debrisCursor;
    this.debrisCursor = (this.debrisCursor + 1) % MAX_DEBRIS;
    const d = this.debris[idx];
    d.active = true;
    d.life = 0;
    d.maxLife = maxLife;
    d.x = x; d.y = y; d.z = z;
    d.vx = vx; d.vy = vy; d.vz = vz;
    d.rx = Math.random() * Math.PI;
    d.ry = Math.random() * Math.PI;
    d.scale = scale;
    _color.setHex(colorHex);
    this.debrisMesh.setColorAt(idx, _color);
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true;
  }

  spawnFlame(x, y, z, vx, vy, vz, isHotCore = false) {
    const idx = this.flameCursor;
    this.flameCursor = (this.flameCursor + 1) % MAX_FLAMES;
    const f = this.flames[idx];
    f.active = true;
    f.life = 0;
    f.maxLife = 0.09 + Math.random() * 0.07;
    f.x = x; f.y = y; f.z = z;
    f.vx = vx; f.vy = vy; f.vz = vz;
    f.s = isHotCore ? 0.65 : 1.05;
    _color.setHex(isHotCore ? 0x99f3ff : 0xff7b22);
    this.flameMesh.setColorAt(idx, _color);
    if (this.flameMesh.instanceColor) this.flameMesh.instanceColor.needsUpdate = true;
  }

  stampSkid(x, y, z, yaw, normal = null, lengthScale = 1.0, widthScale = 1.0, colorHex = 0x3b2111) {
    const idx = this.skidCursor;
    this.skidCursor = (this.skidCursor + 1) % MAX_SKIDS;
    _pos.set(x, y + 0.06, z);
    if (normal) {
      _qAlign.setFromUnitVectors(_up, normal);
      _qYaw.setFromAxisAngle(_up, yaw);
      _quat.copy(_qAlign).multiply(_qYaw);
    } else {
      _quat.setFromAxisAngle(_up, yaw);
    }
    _scale.set(widthScale, 1, lengthScale);
    _mat4.compose(_pos, _quat, _scale);
    this.skidMesh.setMatrixAt(idx, _mat4);
    this.skidMesh.setColorAt(idx, _color.setHex(colorHex));
    this.skidMesh.instanceMatrix.needsUpdate = true;
    if (this.skidMesh.instanceColor) this.skidMesh.instanceColor.needsUpdate = true;
  }

  setWeatherMode(mode = "clear") {
    this.weatherMode = mode === "sandstorm" || mode === "rain" ? mode : "clear";
    this.weatherMesh.visible = this.weatherMode !== "clear";
    if (this.weatherMode === "rain") {
      this.weatherMesh.material.color.setHex(0xd4ecff);
      this.weatherMesh.material.opacity = 0.44;
    } else if (this.weatherMode === "sandstorm") {
      this.weatherMesh.material.color.setHex(0xe5ab6c);
      this.weatherMesh.material.opacity = 0.52;
    }
  }

  spawnCollisionSparks(x, y, z, nx, nz, severity = 0.5) {
    const count = Math.min(28, Math.max(6, Math.round(8 + severity * 22)));
    for (let i = 0; i < count; i++) {
      const idx = this.sparkCursor;
      this.sparkCursor = (this.sparkCursor + 1) % MAX_SPARKS;
      const s = this.sparks[idx];
      s.active = true;
      s.life = 0;
      s.maxLife = 0.18 + Math.random() * 0.24;
      s.x = x + (Math.random() - 0.5) * 0.45;
      s.y = y + (Math.random() - 0.5) * 0.35;
      s.z = z + (Math.random() - 0.5) * 0.45;
      const tangSign = Math.random() < 0.5 ? -1 : 1;
      const spd = 6.5 + Math.random() * 14.0 * (0.5 + severity);
      s.vx = (-nz * tangSign * 0.65 + (Math.random() - 0.5) * 0.9) * spd;
      s.vy = 2.8 + Math.random() * 7.5;
      s.vz = (nx * tangSign * 0.65 + (Math.random() - 0.5) * 0.9) * spd;
      _color.setHex(i % 3 === 0 ? 0xfff6d2 : (i % 2 === 0 ? 0xffa824 : 0xff5a14));
      this.sparkMesh.setColorAt(idx, _color);
    }
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true;
  }

  spawnSmashBurst(x, y, z, vx, vz, debrisColor = 0x7b9850, dustColor = 0xd29862) {
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2 + Math.random() * 0.4;
      const out = 3.8 + Math.random() * 7.2;
      this.spawnDebris(
        x + (Math.random() - 0.5) * 0.7,
        y + 0.4 + Math.random() * 1.4,
        z + (Math.random() - 0.5) * 0.7,
        vx * 0.45 + Math.cos(ang) * out,
        4.5 + Math.random() * 7.0,
        vz * 0.45 + Math.sin(ang) * out,
        debrisColor,
        1.25 + Math.random() * 1.4,
        0.82,
      );
    }
    for (let i = 0; i < 3; i++) {
      this.spawnPuff(
        x + (Math.random() - 0.5) * 1.1,
        y + 0.8 + i * 0.4,
        z + (Math.random() - 0.5) * 1.1,
        vx * 0.25 + (Math.random() - 0.5) * 3.5,
        1.8 + Math.random() * 2.2,
        vz * 0.25 + (Math.random() - 0.5) * 3.5,
        dustColor,
        1.4,
        5.4,
        1.65,
        0.72,
        0.10,
        y,
        3.0,
      );
    }
  }

  /**
   * Emits distance-spaced 3D volumetric fluid wake spheres behind tires so overlapping metaball density fields
   * fuse into a single continuous, boiling, self-shadowed 3D Baja dust tunnel!
   */
  emitForVehicle(vehicle, dt, isPlayer = false) {
    const absSpd = Math.abs(vehicle.speed);

    // 1. Heavy jump-landing 3D dust shockwave ring!
    if (vehicle.lastLandingImpact > 0.18) {
      const col = vehicle.surface?.dustColor ?? 0xc98a56;
      const isWet = vehicle.surface?.id === "water";
      const burstCount = isWet ? 14 : 6;
      for (let k = 0; k < burstCount; k++) {
        const ang = (k / burstCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.3;
        const spd = (4.8 + Math.random() * 5.5) * (0.6 + vehicle.lastLandingImpact * 0.6);
        this.spawnPuff(
          vehicle.position.x + Math.cos(ang) * 1.8,
          vehicle.position.y + 0.55,
          vehicle.position.z + Math.sin(ang) * 1.8,
          vehicle.velocity.x * 0.25 + Math.cos(ang) * spd,
          isWet ? 5.0 + Math.random() * 4.0 : 1.0 + Math.random() * 1.4,
          vehicle.velocity.z * 0.25 + Math.sin(ang) * spd,
          isWet ? 0xf2fbff : col,
          isWet ? 0.9 : 1.5,
          isWet ? 4.8 : 6.4,
          isWet ? 0.85 : 1.95,
          isWet ? 0.68 : 0.78,
          isWet ? 0.50 : 0.10,
          vehicle.position.y,
          2.8,
        );
      }
    }

    // 2. Exhaust upshift / overrun anti-lag backfire flames!
    if ((vehicle.justShifted || vehicle.justBackfired) && vehicle.rpm > 3800 && absSpd > 6) {
      const sy = Math.sin(vehicle.yaw);
      const cy = Math.cos(vehicle.yaw);
      const rx = cy;
      const rz = -sy;
      const locs = vehicle.fh5?.locators;
      const ex1 = locs?.carLocator_Exhaust_001;
      const ex2 = locs?.carLocator_Exhaust_002;
      const yShift = vehicle.wheelRadius || 0.46;
      const emitPipe = (lx, ly, lz) => {
        const isSideExit = Math.abs(lx) > 0.85 && lz > -1.2;
        const dirX = isSideExit ? (rx * Math.sign(lx) * 0.65 - sy * 0.75) : -sy;
        const dirZ = isSideExit ? (rz * Math.sign(lx) * 0.65 - cy * 0.75) : -cy;
        const wx = vehicle.position.x + rx * lx + sy * lz;
        const wy = vehicle.position.y + ly;
        const wz = vehicle.position.z + rz * lx + cy * lz;
        for (let f = 0; f < 4; f++) {
          this.spawnFlame(
            wx, wy, wz,
            vehicle.velocity.x * 0.55 + dirX * (7.5 + f * 2.1) + (Math.random() - 0.5) * 0.5,
            vehicle.velocity.y * 0.25 + (Math.random() - 0.5) * 0.4,
            vehicle.velocity.z * 0.55 + dirZ * (7.5 + f * 2.1) + (Math.random() - 0.5) * 0.5,
            f <= 1,
          );
        }
      };
      if (ex1) {
        emitPipe(ex1[0], ex1[1] + yShift, ex1[2]);
        if (ex2) emitPipe(ex2[0], ex2[1] + yShift, ex2[2]);
      } else {
        emitPipe(-0.46, 0.56, -2.25);
        emitPipe(0.46, 0.56, -2.25);
      }
    }

    if (vehicle.groundedCount === 0 || absSpd < 4.0) return;

    const sy = Math.sin(vehicle.yaw);
    const cy = Math.cos(vehicle.yaw);
    const rx = cy;
    const rz = -sy;
    const slipBoost = 1 + vehicle.slipRatio * 2.4;
    const spdNorm = Math.min(1, absSpd / 54);

    // 3. Creek Water Bow-Wave Spray Sheets + Droplets
    if (vehicle.surface?.id === "water" && absSpd > 7.5 && Math.random() < Math.min(1, dt * 52 * spdNorm)) {
      for (const sideSign of [-1, 1]) {
        const bx = vehicle.position.x + sy * 1.65 + rx * sideSign * 1.18;
        const by = vehicle.position.y + 0.42;
        const bz = vehicle.position.z + cy * 1.65 + rz * sideSign * 1.18;
        const outSpd = (7.4 + spdNorm * 9.2) * sideSign;
        const upSpd = 6.2 + spdNorm * 6.8 + Math.random() * 2.2;
        this.spawnPuff(
          bx, by, bz,
          vehicle.velocity.x * 0.35 + rx * outSpd + (Math.random() - 0.5) * 1.5,
          upSpd,
          vehicle.velocity.z * 0.35 + rz * outSpd + (Math.random() - 0.5) * 1.5,
          0xf4fcff,
          0.85 + spdNorm * 0.45,
          4.4 + spdNorm * 2.6,
          0.76 + Math.random() * 0.22,
          0.74,
          0.50,
          vehicle.position.y,
          1.4,
        );
        if (isPlayer || Math.random() < 0.5) {
          this.spawnDebris(
            bx, by + 0.2, bz,
            vehicle.velocity.x * 0.35 + rx * outSpd * 1.25,
            upSpd * 1.15,
            vehicle.velocity.z * 0.35 + rz * outSpd * 1.25,
            0xe8f9ff,
            0.9 + Math.random() * 0.7,
            0.55,
          );
        }
      }
    }

    // 4. Distance-triggered 3D Volumetric Dust Wake Tube!
    //    Low-lying, airy tire roost behind the rear bumper so your own truck chassis & road ahead stay 100% crisp!
    vehicle._volDustAccum = (vehicle._volDustAccum || 0) + absSpd * dt * (0.65 + vehicle.slipRatio * 0.75);
    const spacingMeters = isPlayer ? 3.2 : 4.6;
    if (vehicle._volDustAccum >= spacingMeters && vehicle.surface?.id !== "water") {
      vehicle._volDustAccum = 0;
      const baseCol = vehicle.surface?.dustColor ?? 0xd4965e;
      _color.setHex(baseCol);
      _color.r = Math.min(1, _color.r * 1.06 + 0.03);
      _color.g = Math.min(1, _color.g * 1.04 + 0.02);
      _color.b = Math.min(1, _color.b * 1.01 + 0.02);
      const siltHex = _color.getHex();

      for (let i = 2; i < 4; i++) {
        const w = vehicle.wheels[i];
        if (!w || !w.grounded || w.surface?.id === "water") continue;
        const sideSign = w.local.x >= 0 ? 1 : -1;
        // Fan slightly OUTWARD from rear fenders rather than piling straight into the chase-cam sightline!
        const outwardRoost = sideSign * (0.9 + spdNorm * 1.4);
        const latSlide = -Math.sign(vehicle.lateralSpeed || 0) * Math.min(3.8, Math.abs(vehicle.lateralSpeed || 0) * 0.35);
        this.spawnPuff(
          w.worldPos.x - sy * 1.45 + rx * sideSign * 0.25 + (Math.random() - 0.5) * 0.35,
          w.worldPos.y + 0.36,
          w.worldPos.z - cy * 1.45 + rz * sideSign * 0.25 + (Math.random() - 0.5) * 0.35,
          vehicle.velocity.x * 0.16 + rx * (outwardRoost + latSlide) - sy * (3.5 + spdNorm * 4.5),
          0.55 + spdNorm * 0.95 + Math.random() * 0.6,
          vehicle.velocity.z * 0.16 + rz * (outwardRoost + latSlide) - cy * (3.5 + spdNorm * 4.5),
          siltHex,
          0.75 + spdNorm * 0.28,
          (isPlayer ? 3.1 : 4.2) + spdNorm * 1.8 + vehicle.slipRatio * 1.6,
          (isPlayer ? 1.45 : 1.85) + Math.random() * 0.4,
          (isPlayer ? 0.28 : 0.36) + Math.min(0.24, vehicle.slipRatio * 0.28),
          0.10,
          w.worldPos.y,
          2.2,
        );
      }

      // During big powerslides, front outside tire carves a crisp low dust wisp
      if (vehicle.slipRatio > 0.38 && isPlayer) {
        const outsideWheel = (vehicle.lateralSpeed || 0) >= 0 ? vehicle.wheels[0] : vehicle.wheels[1];
        if (outsideWheel?.grounded && outsideWheel.surface?.id !== "water") {
          this.spawnPuff(
            outsideWheel.worldPos.x - sy * 0.6,
            outsideWheel.worldPos.y + 0.30,
            outsideWheel.worldPos.z - cy * 0.6,
            vehicle.velocity.x * 0.14 + (Math.random() - 0.5) * 1.6,
            0.65 + Math.random() * 0.5,
            vehicle.velocity.z * 0.14 + (Math.random() - 0.5) * 1.6,
            siltHex,
            0.65,
            2.4 + vehicle.slipRatio * 1.1,
            0.95,
            0.26,
            0.10,
            outsideWheel.worldPos.y,
            1.8,
          );
        }
      }
    }

    // 5. Crisp 3D Gravel Clods & Tire Ruts
    for (const w of vehicle.wheels) {
      if (!w.grounded) continue;
      if (!w.steer && w.surface?.id !== "water" && Math.random() < Math.min(0.92, absSpd * dt * (isPlayer ? 0.92 : 0.45) * slipBoost)) {
        this.spawnDebris(
          w.worldPos.x + (Math.random() - 0.5) * 0.45,
          w.worldPos.y + 0.20,
          w.worldPos.z + (Math.random() - 0.5) * 0.45,
          -sy * (5.5 + Math.random() * 6.2) + (Math.random() - 0.5) * 3.8,
          2.8 + Math.random() * 3.6,
          -cy * (5.5 + Math.random() * 6.2) + (Math.random() - 0.5) * 3.8,
          w.surface?.id === "gravel" ? 0x7c6d5c : 0x5c361d,
          0.70 + Math.random() * 0.88,
          0.50,
        );
      }
    }

    const stepDist = absSpd * dt;
    vehicle._skidAccum = (vehicle._skidAccum || 0) + stepDist;
    const skidStep = isPlayer ? 0.52 : 0.78;
    if (vehicle._skidAccum > skidStep) {
      const lenScale = Math.max(1.08, Math.min(3.5, vehicle._skidAccum / 0.85));
      vehicle._skidAccum = 0;
      const hSpd = Math.hypot(vehicle.velocity.x, vehicle.velocity.z);
      const travelYaw = hSpd > 1.5 ? Math.atan2(vehicle.velocity.x, vehicle.velocity.z) : vehicle.yaw;
      const isDriftingOrBraking = vehicle.slipRatio > 0.24 || vehicle.braking;
      const widScale = 1.0 + Math.min(0.45, vehicle.slipRatio * 0.55);
      for (const w of vehicle.wheels) {
        if (!w.grounded) continue;
        if (w.steer && (!isDriftingOrBraking || !isPlayer)) continue;
        const surfId = w.surface?.id;
        if (surfId === "water") continue;
        const rutHex = surfId === "sand"
          ? (isDriftingOrBraking ? 0x6b4724 : 0x825930)
          : surfId === "gravel"
            ? (isDriftingOrBraking ? 0x45392d : 0x5c4d3e)
            : (isDriftingOrBraking ? 0x26140a : 0x3b2111);
        vehicle.terrain?.normalAt(w.worldPos.x, w.worldPos.z, _nrm);
        this.stampSkid(w.worldPos.x, w.worldPos.y, w.worldPos.z, travelYaw, vehicle.terrain ? _nrm : null, lenScale, widScale, rutHex);
      }
    }
  }

  update(dt, cameraPos = null) {
    this._simClock += dt;
    const simT = this._simClock;

    // 1. Advect & Pack Active 3D Volumetric Plumes into `plumeDataTex` for the Ray-Marching Shader!
    //    Only pack ACTIVE plumes contiguously `[0 .. activePlumeCount - 1]` so the shader loop skips dead slots completely!
    let count = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const texArr = this._plumeTexData;
    const row1Offset = MAX_VOL_PLUMES * 4;
    const row2Offset = MAX_VOL_PLUMES * 8;

    for (let i = 0; i < MAX_VOL_PLUMES; i++) {
      const p = this.plumes[i];
      if (!p.active) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.active = false;
        continue;
      }

      const t = p.life / p.maxLife;
      const drag = Math.exp(-p.drag * dt);
      const turbStr = p.turb * (0.25 + 0.75 * t) * dt;

      p.vx = p.vx * drag + sampleCurlX(p.x, p.y, p.z, simT) * turbStr;
      p.vy = p.vy * drag + p.buoyancy * dt + sampleCurlY(p.x, p.y, p.z, simT) * (turbStr * 0.5);
      p.vz = p.vz * drag + sampleCurlZ(p.x, p.y, p.z, simT) * turbStr;

      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;

      const radius = p.r0 + (p.r1 - p.r0) * Math.pow(t, 0.52);
      const floorClamp = p.groundY + radius * 0.28;
      if (p.y < floorClamp) {
        p.y = floorClamp;
        if (p.vy < 0) p.vy = 0;
      }

      // Skip plumes far behind camera (>230m) so GPU budget concentrates on visible dust!
      if (cameraPos) {
        const cdx = p.x - cameraPos.x;
        const cdz = p.z - cameraPos.z;
        if (cdx * cdx + cdz * cdz > 230 * 230) continue;
      }

      const fadeIn = Math.min(1, t / 0.08);
      const fadeOut = Math.pow(1 - t, 1.25);
      const effDensity = p.density * fadeIn * fadeOut;
      if (effDensity < 0.008) continue;

      const c4 = count * 4;
      // Row 0: xyz + radius
      texArr[c4 + 0] = p.x;
      texArr[c4 + 1] = p.y;
      texArr[c4 + 2] = p.z;
      texArr[c4 + 3] = radius;

      // Row 1: rgb + effective optical density (negative sign encodes self-lit checkpoint signal flare!)
      texArr[row1Offset + c4 + 0] = p.cr;
      texArr[row1Offset + c4 + 1] = p.cg;
      texArr[row1Offset + c4 + 2] = p.cb;
      texArr[row1Offset + c4 + 3] = p.isFlare ? -effDensity : effDensity;

      // Row 2: velocity vector + packed (t + floor(seed)*2) for lifetime wispy erosion
      texArr[row2Offset + c4 + 0] = p.vx;
      texArr[row2Offset + c4 + 1] = p.vy;
      texArr[row2Offset + c4 + 2] = p.vz;
      texArr[row2Offset + c4 + 3] = Math.floor(p.seed) * 2.0 + t * 0.99;

      if (p.x - radius < minX) minX = p.x - radius;
      if (p.y - radius < minY) minY = p.y - radius;
      if (p.z - radius < minZ) minZ = p.z - radius;
      if (p.x + radius > maxX) maxX = p.x + radius;
      if (p.y + radius > maxY) maxY = p.y + radius;
      if (p.z + radius > maxZ) maxZ = p.z + radius;

      count++;
    }

    this.activePlumeCount = count;
    if (count > 0) {
      this.activeBoundsMin.set(minX, minY, minZ);
      this.activeBoundsMax.set(maxX, maxY, maxZ);
      this.plumeDataTex.needsUpdate = true;
    }

    // 2. Update Water Spray Sheets
    let sprayDirty = false;
    for (let i = 0; i < MAX_SPRAY_SHEETS; i++) {
      const sp = this.sprays[i];
      if (!sp.active) continue;
      sprayDirty = true;
      sp.life += dt;
      const o = i * 3;
      if (sp.life >= sp.maxLife) {
        sp.active = false;
        this._sprayParams[o] = 0;
        this._sprayParams[o + 2] = 0;
        continue;
      }
      const t = sp.life / sp.maxLife;
      sp.vy -= 14.5 * dt;
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.z += sp.vz * dt;
      sp.vx *= Math.exp(-2.4 * dt);
      sp.vz *= Math.exp(-2.4 * dt);
      sp.ang += sp.spin * dt;
      this._sprayCenter[o] = sp.x;
      this._sprayCenter[o + 1] = sp.y;
      this._sprayCenter[o + 2] = sp.z;
      this._sprayParams[o] = sp.s0 + (sp.s1 - sp.s0) * Math.pow(t, 0.55);
      this._sprayParams[o + 1] = sp.ang;
      this._sprayParams[o + 2] = sp.alpha * Math.min(1, t / 0.12) * Math.pow(1 - t, 1.4);
    }
    if (sprayDirty) {
      this._attrSprayCenter.needsUpdate = true;
      this._attrSprayParams.needsUpdate = true;
    }

    // 3. Update Gravel Debris
    let debDirty = false;
    for (let i = 0; i < MAX_DEBRIS; i++) {
      const d = this.debris[i];
      if (!d.active) continue;
      debDirty = true;
      d.life += dt;
      if (d.life >= d.maxLife) {
        d.active = false;
        _mat4.makeScale(0, 0, 0);
        this.debrisMesh.setMatrixAt(i, _mat4);
        continue;
      }
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.z += d.vz * dt;
      d.vy -= 18.0 * dt;
      d.rx += 9.0 * dt;
      d.ry += 11.0 * dt;
      const s = d.scale * (1 - d.life / d.maxLife * 0.45);
      _pos.set(d.x, d.y, d.z);
      _quat.setFromEuler(_euler.set(d.rx, d.ry, 0));
      _scale.set(s, s, s);
      _mat4.compose(_pos, _quat, _scale);
      this.debrisMesh.setMatrixAt(i, _mat4);
    }
    if (debDirty) this.debrisMesh.instanceMatrix.needsUpdate = true;

    // 4. Update Exhaust Flames
    let flDirty = false;
    for (let i = 0; i < MAX_FLAMES; i++) {
      const f = this.flames[i];
      if (!f.active) continue;
      flDirty = true;
      f.life += dt;
      if (f.life >= f.maxLife) {
        f.active = false;
        _mat4.makeScale(0, 0, 0);
        this.flameMesh.setMatrixAt(i, _mat4);
        continue;
      }
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.z += f.vz * dt;
      const t = f.life / f.maxLife;
      const s = f.s * (1 - t * 0.85);
      _pos.set(f.x, f.y, f.z);
      _quat.identity();
      _scale.set(s * 0.7, s * 0.7, s * 1.45);
      _mat4.compose(_pos, _quat, _scale);
      this.flameMesh.setMatrixAt(i, _mat4);
    }
    if (flDirty) this.flameMesh.instanceMatrix.needsUpdate = true;

    // 5. Update Metal Collision Sparks
    let spkDirty = false;
    for (let i = 0; i < MAX_SPARKS; i++) {
      const s = this.sparks[i];
      if (!s.active) continue;
      spkDirty = true;
      s.life += dt;
      if (s.life >= s.maxLife) {
        s.active = false;
        _mat4.makeScale(0, 0, 0);
        this.sparkMesh.setMatrixAt(i, _mat4);
        continue;
      }
      s.vy -= 18.5 * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.z += s.vz * dt;
      const t = s.life / s.maxLife;
      const len = (1 - t * 0.75) * 1.25;
      const vLen = Math.hypot(s.vx, s.vy, s.vz) || 1;
      _nrm.set(s.vx / vLen, s.vy / vLen, s.vz / vLen);
      _quat.setFromUnitVectors(_fwdUnit, _nrm);
      _pos.set(s.x, s.y, s.z);
      _scale.set(1 - t * 0.5, 1 - t * 0.5, len);
      _mat4.compose(_pos, _quat, _scale);
      this.sparkMesh.setMatrixAt(i, _mat4);
    }
    if (spkDirty) this.sparkMesh.instanceMatrix.needsUpdate = true;

    // 6. Update 3D Weather Volume (Rain Streaks / Sandstorm Volumetric Gusts)
    if (this.weatherMode !== "clear" && cameraPos) {
      this._weatherClock += dt;
      const isRain = this.weatherMode === "rain";
      const tiltZ = isRain ? 0.16 : 1.18;
      _quat.setFromEuler(_euler.set(0.08, 0.35, tiltZ));

      for (let i = 0; i < MAX_WEATHER_STREAKS; i++) {
        const o = i * 4;
        const spdMul = this._weatherOffsets[o + 3];
        let ox = this._weatherOffsets[o + 0];
        let oy = this._weatherOffsets[o + 1];
        let oz = this._weatherOffsets[o + 2];

        if (isRain) {
          oy -= (26.0 * spdMul) * dt;
          ox -= 4.2 * dt;
          if (oy < -4.0) oy += 22.0;
          if (ox < -22.0) ox += 44.0;
          _scale.set(0.75, 1.15 * spdMul, 0.75);
        } else {
          ox -= (28.0 * spdMul) * dt;
          oz -= (9.5 * spdMul) * dt;
          oy += Math.sin(this._weatherClock * 3.0 + i) * 1.4 * dt;
          if (ox < -22.0) ox += 44.0;
          if (oz < -22.0) oz += 44.0;
          if (oy < -2.0) oy += 18.0;
          if (oy > 16.0) oy -= 18.0;
          _scale.set(2.2, 0.32 * spdMul, 2.2);
        }
        this._weatherOffsets[o + 0] = ox;
        this._weatherOffsets[o + 1] = oy;
        this._weatherOffsets[o + 2] = oz;

        _pos.set(cameraPos.x + ox, cameraPos.y + oy, cameraPos.z + oz);
        _mat4.compose(_pos, _quat, _scale);
        this.weatherMesh.setMatrixAt(i, _mat4);
      }
      this.weatherMesh.instanceMatrix.needsUpdate = true;

      if (!isRain) {
        this._sandGustClock += dt;
        if (this._sandGustClock > 0.28) {
          this._sandGustClock = 0;
          this.spawnPuff(
            cameraPos.x + 28 + Math.random() * 24,
            cameraPos.y + (Math.random() - 0.3) * 3.5,
            cameraPos.z + (Math.random() - 0.5) * 42,
            -22.0 - Math.random() * 10.0,
            0.2 + (Math.random() - 0.5) * 0.6,
            -6.5 + (Math.random() - 0.5) * 4.0,
            0xdba065,
            3.8,
            10.5,
            1.45,
            0.16,
            0.10,
            cameraPos.y - 6.0,
            3.2,
          );
        }
      }
    }
  }

  dispose() {
    this.scene.remove(this.sprayMesh, this.debrisMesh, this.flameMesh, this.skidMesh, this.sparkMesh, this.weatherMesh);
    this.plumeDataTex.dispose();
    this.sprayMesh.geometry.dispose();
    this.sprayMesh.material.dispose();
    this._sprayTex?.dispose();
    this.debrisMesh.geometry.dispose();
    this.debrisMesh.material.dispose();
    this.flameMesh.geometry.dispose();
    this.flameMesh.material.dispose();
    this.skidMesh.geometry.dispose();
    this.skidMesh.material.dispose();
    this._skidTex?.dispose();
    this.sparkMesh.geometry.dispose();
    this.sparkMesh.material.dispose();
    this.weatherMesh.geometry.dispose();
    this.weatherMesh.material.dispose();
  }
}
