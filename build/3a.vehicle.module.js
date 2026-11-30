// 3a.js — Vehicle-3D ESM Bundle
// packages/vehicle-3d/OpenWorldStage.js
import * as THREE4 from "three";
import { EffectComposer as EffectComposer2 } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass as RenderPass2 } from "three/addons/postprocessing/RenderPass.js";
import { GTAOPass as GTAOPass2 } from "three/addons/postprocessing/GTAOPass.js";
import { UnrealBloomPass as UnrealBloomPass2 } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass as ShaderPass2 } from "three/addons/postprocessing/ShaderPass.js";

// packages/vehicle-3d/VolumetricDustPass.js
import * as THREE2 from "three";
import { Pass, FullScreenQuad } from "three/addons/postprocessing/Pass.js";

// packages/vehicle-3d/OffroadVfx.js
import * as THREE from "three";
var MAX_VOL_PLUMES = 128;
var MAX_SPRAY_SHEETS = 240;
var MAX_DEBRIS = 340;
var MAX_SKIDS = 2000;
var MAX_FLAMES = 64;
var MAX_SPARKS = 140;
var MAX_WEATHER_STREAKS = 320;
var _mat4 = new THREE.Matrix4;
var _pos = new THREE.Vector3;
var _quat = new THREE.Quaternion;
var _qAlign = new THREE.Quaternion;
var _qYaw = new THREE.Quaternion;
var _euler = new THREE.Euler;
var _scale = new THREE.Vector3;
var _color = new THREE.Color;
var _up = new THREE.Vector3(0, 1, 0);
var _fwdUnit = new THREE.Vector3(0, 0, 1);
var _nrm = new THREE.Vector3;
var _sharedNoise3D = null;
function hash3Periodic(ix, iy, iz, period, seed) {
  const wx = (ix % period + period) % period;
  const wy = (iy % period + period) % period;
  const wz = (iz % period + period) % period;
  let n = wx * 73856093 ^ wy * 19349663 ^ wz * 83492791 ^ seed * 1442695041 | 0;
  n = (n ^ n >> 13) * 1274126177;
  return ((n ^ n >> 16) >>> 0) / 4294967295;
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
  let minD2 = 9;
  for (let dz = -1;dz <= 1; dz++) {
    for (let dy = -1;dy <= 1; dy++) {
      for (let dx = -1;dx <= 1; dx++) {
        const px = dx + hash3Periodic(ix + dx, iy + dy, iz + dz, cells, seed);
        const py = dy + hash3Periodic(ix + dx, iy + dy, iz + dz, cells, seed + 37);
        const pz = dz + hash3Periodic(ix + dx, iy + dy, iz + dz, cells, seed + 89);
        const ddx = px - fx;
        const ddy = py - fy;
        const ddz = pz - fz;
        const d2 = ddx * ddx + ddy * ddy + ddz * ddz;
        if (d2 < minD2)
          minD2 = d2;
      }
    }
  }
  return Math.max(0, 1 - Math.sqrt(minD2) * 0.92);
}
function getVolumetricNoise3DTexture() {
  if (_sharedNoise3D)
    return _sharedNoise3D;
  const N = 32;
  const bytes = new Uint8Array(N * N * N * 4);
  let ptr = 0;
  for (let z = 0;z < N; z++) {
    const nz = z / N;
    for (let y = 0;y < N; y++) {
      const ny = y / N;
      for (let x = 0;x < N; x++) {
        const nx = x / N;
        const wLow = worley3Periodic(nx, ny, nz, 3, 101);
        const wMid = worley3Periodic(nx, ny, nz, 6, 211);
        const wHigh = worley3Periodic(nx, ny, nz, 10, 307);
        const f1 = vnoise3Periodic(nx * 4, ny * 4, nz * 4, 4, 401);
        const f2 = vnoise3Periodic(nx * 8, ny * 8, nz * 8, 8, 503);
        const f3 = vnoise3Periodic(nx * 16, ny * 16, nz * 16, 16, 607);
        const fbmVal = f1 * 0.55 + f2 * 0.3 + f3 * 0.15;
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
  if (typeof document === "undefined")
    return null;
  const size = 128;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, size, size);
  let s = 918273;
  const rand = () => {
    s = s * 1664525 + 1013904223 >>> 0;
    return s / 4294967296;
  };
  for (let i = 0;i < 110; i++) {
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
  if (typeof document === "undefined")
    return null;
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
  for (let y = 14;y < 114; y += 16) {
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
  return Math.sin(z * 0.33 + t * 1.1) * Math.cos(x * 0.37 + t * 1) + 0.4 * Math.cos(x * 0.72 - y * 0.43 + t * 1.8);
}
function sampleCurlZ(x, y, z, t) {
  return Math.sin(x * 0.34 - t * 1.3) * Math.cos(y * 0.39 + t * 1.1) + 0.45 * Math.sin(y * 0.75 + z * 0.44 - t * 2);
}

class OffroadVfx {
  constructor(scene) {
    this.scene = scene;
    this.sunTint = new THREE.Color(16771268);
    this.shadowTint = new THREE.Color(8147768);
    this.sunDir = new THREE.Vector3(0.46, 0.72, 0.52).normalize();
    this._simClock = 0;
    this.plumes = [];
    for (let i = 0;i < MAX_VOL_PLUMES; i++) {
      this.plumes.push({
        active: false,
        life: 0,
        maxLife: 2,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        groundY: 0,
        r0: 0.7,
        r1: 5.5,
        density: 0.65,
        drag: 1.5,
        buoyancy: 0.85,
        turb: 2.4,
        isFlare: false,
        seed: i * 0.371 % 10,
        cr: 0.78,
        cg: 0.56,
        cb: 0.38
      });
    }
    this.plumeCursor = 0;
    this.activePlumeCount = 0;
    this.activeBoundsMin = new THREE.Vector3(-99999, -99999, -99999);
    this.activeBoundsMax = new THREE.Vector3(-99998, -99998, -99998);
    this._plumeTexData = new Float32Array(MAX_VOL_PLUMES * 3 * 4);
    this.plumeDataTex = new THREE.DataTexture(this._plumeTexData, MAX_VOL_PLUMES, 3, THREE.RGBAFormat, THREE.FloatType);
    this.plumeDataTex.minFilter = THREE.NearestFilter;
    this.plumeDataTex.magFilter = THREE.NearestFilter;
    this.plumeDataTex.wrapS = THREE.ClampToEdgeWrapping;
    this.plumeDataTex.wrapT = THREE.ClampToEdgeWrapping;
    this.plumeDataTex.generateMipmaps = false;
    this.plumeDataTex.needsUpdate = true;
    this.noise3DTex = getVolumetricNoise3DTexture();
    const baseQuad = new THREE.PlaneGeometry(1, 1);
    const sprayGeo = new THREE.InstancedBufferGeometry;
    sprayGeo.index = baseQuad.index;
    sprayGeo.attributes.position = baseQuad.attributes.position;
    sprayGeo.attributes.uv = baseQuad.attributes.uv;
    sprayGeo.instanceCount = MAX_SPRAY_SHEETS;
    this._sprayCenter = new Float32Array(MAX_SPRAY_SHEETS * 3);
    this._sprayParams = new Float32Array(MAX_SPRAY_SHEETS * 3);
    this._attrSprayCenter = new THREE.InstancedBufferAttribute(this._sprayCenter, 3);
    this._attrSprayParams = new THREE.InstancedBufferAttribute(this._sprayParams, 3);
    this._attrSprayCenter.setUsage(THREE.DynamicDrawUsage);
    this._attrSprayParams.setUsage(THREE.DynamicDrawUsage);
    sprayGeo.setAttribute("aCenter", this._attrSprayCenter);
    sprayGeo.setAttribute("aParams", this._attrSprayParams);
    this._sprayTex = makeWaterSprayTexture();
    const sprayMat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: this._sprayTex } },
      vertexShader: `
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
      fragmentShader: `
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
      side: THREE.DoubleSide
    });
    this.sprayMesh = new THREE.Mesh(sprayGeo, sprayMat);
    this.sprayMesh.frustumCulled = false;
    this.sprayMesh.renderOrder = 3;
    this.sprayMesh.userData.noGtao = true;
    this.scene.add(this.sprayMesh);
    baseQuad.dispose();
    this.sprays = [];
    for (let i = 0;i < MAX_SPRAY_SHEETS; i++) {
      this.sprays.push({ active: false, life: 0, maxLife: 0.7, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, s0: 0.6, s1: 3.4, ang: 0, spin: 0, alpha: 0.6 });
    }
    this.sprayCursor = 0;
    this.particles = this.plumes;
    const debGeo = new THREE.OctahedronGeometry(0.058, 0);
    const debMat = new THREE.MeshLambertMaterial({ color: 16777215 });
    this.debrisMesh = new THREE.InstancedMesh(debGeo, debMat, MAX_DEBRIS);
    this.debrisMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.debrisMesh.frustumCulled = false;
    this.debris = [];
    for (let i = 0;i < MAX_DEBRIS; i++) {
      this.debris.push({ active: false, life: 0, maxLife: 0.6, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, rx: 0, ry: 0, scale: 1 });
      _mat4.makeScale(0, 0, 0);
      this.debrisMesh.setMatrixAt(i, _mat4);
      this.debrisMesh.setColorAt(i, _color.setHex(7029286));
    }
    this.debrisMesh.instanceMatrix.needsUpdate = true;
    if (this.debrisMesh.instanceColor)
      this.debrisMesh.instanceColor.needsUpdate = true;
    this.debrisCursor = 0;
    this.scene.add(this.debrisMesh);
    const flGeo = new THREE.SphereGeometry(0.22, 8, 6);
    const flMat = new THREE.MeshBasicMaterial({
      color: 16777215,
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    this.flameMesh = new THREE.InstancedMesh(flGeo, flMat, MAX_FLAMES);
    this.flameMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.flameMesh.frustumCulled = false;
    this.flameMesh.userData.noGtao = true;
    this.flames = [];
    for (let i = 0;i < MAX_FLAMES; i++) {
      this.flames.push({ active: false, life: 0, maxLife: 0.14, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, s: 1 });
      _mat4.makeScale(0, 0, 0);
      this.flameMesh.setMatrixAt(i, _mat4);
      this.flameMesh.setColorAt(i, _color.setHex(3725567));
    }
    this.flameMesh.instanceMatrix.needsUpdate = true;
    if (this.flameMesh.instanceColor)
      this.flameMesh.instanceColor.needsUpdate = true;
    this.flameCursor = 0;
    this.scene.add(this.flameMesh);
    const sGeo = new THREE.PlaneGeometry(0.54, 1.18);
    sGeo.rotateX(-Math.PI / 2);
    const skidTex = makeTireRutTexture();
    this._skidTex = skidTex;
    const sMat = new THREE.MeshBasicMaterial({
      color: 16777215,
      map: skidTex,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2
    });
    this.skidMesh = new THREE.InstancedMesh(sGeo, sMat, MAX_SKIDS);
    this.skidMesh.frustumCulled = false;
    this.skidMesh.userData.noGtao = true;
    for (let i = 0;i < MAX_SKIDS; i++) {
      _mat4.makeScale(0, 0, 0);
      this.skidMesh.setMatrixAt(i, _mat4);
      this.skidMesh.setColorAt(i, _color.setHex(3875089));
    }
    this.skidMesh.instanceMatrix.needsUpdate = true;
    if (this.skidMesh.instanceColor)
      this.skidMesh.instanceColor.needsUpdate = true;
    this.skidCursor = 0;
    this.skidAccum = 0;
    this.scene.add(this.skidMesh);
    const spGeo = new THREE.BoxGeometry(0.035, 0.035, 0.42);
    const spMat = new THREE.MeshBasicMaterial({
      color: 16777215,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    this.sparkMesh = new THREE.InstancedMesh(spGeo, spMat, MAX_SPARKS);
    this.sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.sparkMesh.frustumCulled = false;
    this.sparkMesh.userData.noGtao = true;
    this.sparks = [];
    for (let i = 0;i < MAX_SPARKS; i++) {
      this.sparks.push({ active: false, life: 0, maxLife: 0.35, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0 });
      _mat4.makeScale(0, 0, 0);
      this.sparkMesh.setMatrixAt(i, _mat4);
      this.sparkMesh.setColorAt(i, _color.setHex(16758832));
    }
    this.sparkMesh.instanceMatrix.needsUpdate = true;
    if (this.sparkMesh.instanceColor)
      this.sparkMesh.instanceColor.needsUpdate = true;
    this.sparkCursor = 0;
    this.scene.add(this.sparkMesh);
    this.weatherMode = "clear";
    const wxGeo = new THREE.BoxGeometry(0.025, 0.85, 0.025);
    const wxMat = new THREE.MeshBasicMaterial({
      color: 14216447,
      transparent: true,
      opacity: 0.42,
      depthWrite: false
    });
    this.weatherMesh = new THREE.InstancedMesh(wxGeo, wxMat, MAX_WEATHER_STREAKS);
    this.weatherMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.weatherMesh.frustumCulled = false;
    this.weatherMesh.visible = false;
    this.weatherMesh.userData.noGtao = true;
    this._weatherOffsets = new Float32Array(MAX_WEATHER_STREAKS * 4);
    for (let i = 0;i < MAX_WEATHER_STREAKS; i++) {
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
  bindDepthBuffer() {}
  clearSkids() {
    _mat4.makeScale(0, 0, 0);
    for (let i = 0;i < MAX_SKIDS; i++) {
      this.skidMesh.setMatrixAt(i, _mat4);
    }
    this.skidMesh.instanceMatrix.needsUpdate = true;
    this.skidCursor = 0;
  }
  setLightingTint(sunHex = 16771268, shadowHex = 8147768, sunDirectionToWorld = null) {
    this.sunTint.set(sunHex);
    this.shadowTint.set(shadowHex);
    if (sunDirectionToWorld) {
      this.sunDir.set(-sunDirectionToWorld.x, -sunDirectionToWorld.y, -sunDirectionToWorld.z).normalize();
    }
  }
  spawnPuff(x, y, z, vx, vy, vz, colorHex, size0 = 0.9, size1 = 5.6, maxLife = 2.1, peakAlpha = 0.62, kind = 0.1, groundY = -999, turbAmp = 2.4) {
    if (kind > 0.4 && kind < 0.65) {
      const sIdx = this.sprayCursor;
      this.sprayCursor = (this.sprayCursor + 1) % MAX_SPRAY_SHEETS;
      const sp = this.sprays[sIdx];
      sp.active = true;
      sp.life = 0;
      sp.maxLife = maxLife;
      sp.x = x;
      sp.y = y;
      sp.z = z;
      sp.vx = vx;
      sp.vy = vy;
      sp.vz = vz;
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
    p.x = x;
    p.y = y;
    p.z = z;
    p.vx = vx;
    p.vy = vy;
    p.vz = vz;
    p.groundY = groundY > -900 ? groundY : y - 0.4;
    p.r0 = size0;
    p.r1 = size1;
    p.density = peakAlpha;
    p.drag = 1.45;
    p.buoyancy = kind > 0.7 ? 2.4 : 0.24;
    p.turb = turbAmp;
    p.isFlare = kind > 0.7;
    p.seed = Math.random() * 15;
    _color.setHex(colorHex);
    const jitter = 0.94 + Math.random() * 0.12;
    p.cr = Math.min(1, _color.r * jitter);
    p.cg = Math.min(1, _color.g * jitter);
    p.cb = Math.min(1, _color.b * jitter);
  }
  spawnDebris(x, y, z, vx, vy, vz, colorHex, scale = 1, maxLife = 0.55) {
    const idx = this.debrisCursor;
    this.debrisCursor = (this.debrisCursor + 1) % MAX_DEBRIS;
    const d = this.debris[idx];
    d.active = true;
    d.life = 0;
    d.maxLife = maxLife;
    d.x = x;
    d.y = y;
    d.z = z;
    d.vx = vx;
    d.vy = vy;
    d.vz = vz;
    d.rx = Math.random() * Math.PI;
    d.ry = Math.random() * Math.PI;
    d.scale = scale;
    _color.setHex(colorHex);
    this.debrisMesh.setColorAt(idx, _color);
    if (this.debrisMesh.instanceColor)
      this.debrisMesh.instanceColor.needsUpdate = true;
  }
  spawnFlame(x, y, z, vx, vy, vz, isHotCore = false) {
    const idx = this.flameCursor;
    this.flameCursor = (this.flameCursor + 1) % MAX_FLAMES;
    const f = this.flames[idx];
    f.active = true;
    f.life = 0;
    f.maxLife = 0.09 + Math.random() * 0.07;
    f.x = x;
    f.y = y;
    f.z = z;
    f.vx = vx;
    f.vy = vy;
    f.vz = vz;
    f.s = isHotCore ? 0.65 : 1.05;
    _color.setHex(isHotCore ? 10089471 : 16743202);
    this.flameMesh.setColorAt(idx, _color);
    if (this.flameMesh.instanceColor)
      this.flameMesh.instanceColor.needsUpdate = true;
  }
  stampSkid(x, y, z, yaw, normal = null, lengthScale = 1, widthScale = 1, colorHex = 3875089) {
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
    if (this.skidMesh.instanceColor)
      this.skidMesh.instanceColor.needsUpdate = true;
  }
  setWeatherMode(mode = "clear") {
    this.weatherMode = mode === "sandstorm" || mode === "rain" ? mode : "clear";
    this.weatherMesh.visible = this.weatherMode !== "clear";
    if (this.weatherMode === "rain") {
      this.weatherMesh.material.color.setHex(13954303);
      this.weatherMesh.material.opacity = 0.44;
    } else if (this.weatherMode === "sandstorm") {
      this.weatherMesh.material.color.setHex(15051628);
      this.weatherMesh.material.opacity = 0.52;
    }
  }
  spawnCollisionSparks(x, y, z, nx, nz, severity = 0.5) {
    const count = Math.min(28, Math.max(6, Math.round(8 + severity * 22)));
    for (let i = 0;i < count; i++) {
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
      const spd = 6.5 + Math.random() * 14 * (0.5 + severity);
      s.vx = (-nz * tangSign * 0.65 + (Math.random() - 0.5) * 0.9) * spd;
      s.vy = 2.8 + Math.random() * 7.5;
      s.vz = (nx * tangSign * 0.65 + (Math.random() - 0.5) * 0.9) * spd;
      _color.setHex(i % 3 === 0 ? 16774866 : i % 2 === 0 ? 16754724 : 16734740);
      this.sparkMesh.setColorAt(idx, _color);
    }
    if (this.sparkMesh.instanceColor)
      this.sparkMesh.instanceColor.needsUpdate = true;
  }
  spawnSmashBurst(x, y, z, vx, vz, debrisColor = 8099920, dustColor = 13801570) {
    for (let i = 0;i < 16; i++) {
      const ang = i / 16 * Math.PI * 2 + Math.random() * 0.4;
      const out = 3.8 + Math.random() * 7.2;
      this.spawnDebris(x + (Math.random() - 0.5) * 0.7, y + 0.4 + Math.random() * 1.4, z + (Math.random() - 0.5) * 0.7, vx * 0.45 + Math.cos(ang) * out, 4.5 + Math.random() * 7, vz * 0.45 + Math.sin(ang) * out, debrisColor, 1.25 + Math.random() * 1.4, 0.82);
    }
    for (let i = 0;i < 3; i++) {
      this.spawnPuff(x + (Math.random() - 0.5) * 1.1, y + 0.8 + i * 0.4, z + (Math.random() - 0.5) * 1.1, vx * 0.25 + (Math.random() - 0.5) * 3.5, 1.8 + Math.random() * 2.2, vz * 0.25 + (Math.random() - 0.5) * 3.5, dustColor, 1.4, 5.4, 1.65, 0.72, 0.1, y, 3);
    }
  }
  emitForVehicle(vehicle, dt, isPlayer = false) {
    const absSpd = Math.abs(vehicle.speed);
    if (vehicle.lastLandingImpact > 0.18) {
      const col = vehicle.surface?.dustColor ?? 13208150;
      const isWet = vehicle.surface?.id === "water";
      const burstCount = isWet ? 14 : 6;
      for (let k = 0;k < burstCount; k++) {
        const ang = k / burstCount * Math.PI * 2 + (Math.random() - 0.5) * 0.3;
        const spd = (4.8 + Math.random() * 5.5) * (0.6 + vehicle.lastLandingImpact * 0.6);
        this.spawnPuff(vehicle.position.x + Math.cos(ang) * 1.8, vehicle.position.y + 0.55, vehicle.position.z + Math.sin(ang) * 1.8, vehicle.velocity.x * 0.25 + Math.cos(ang) * spd, isWet ? 5 + Math.random() * 4 : 1 + Math.random() * 1.4, vehicle.velocity.z * 0.25 + Math.sin(ang) * spd, isWet ? 15924223 : col, isWet ? 0.9 : 1.5, isWet ? 4.8 : 6.4, isWet ? 0.85 : 1.95, isWet ? 0.68 : 0.78, isWet ? 0.5 : 0.1, vehicle.position.y, 2.8);
      }
    }
    if ((vehicle.justShifted || vehicle.justBackfired) && vehicle.rpm > 3800 && absSpd > 6) {
      const sy2 = Math.sin(vehicle.yaw);
      const cy2 = Math.cos(vehicle.yaw);
      const rx2 = cy2;
      const rz2 = -sy2;
      const locs = vehicle.fh5?.locators;
      const ex1 = locs?.carLocator_Exhaust_001;
      const ex2 = locs?.carLocator_Exhaust_002;
      const yShift = vehicle.wheelRadius || 0.46;
      const emitPipe = (lx, ly, lz) => {
        const isSideExit = Math.abs(lx) > 0.85 && lz > -1.2;
        const dirX = isSideExit ? rx2 * Math.sign(lx) * 0.65 - sy2 * 0.75 : -sy2;
        const dirZ = isSideExit ? rz2 * Math.sign(lx) * 0.65 - cy2 * 0.75 : -cy2;
        const wx = vehicle.position.x + rx2 * lx + sy2 * lz;
        const wy = vehicle.position.y + ly;
        const wz = vehicle.position.z + rz2 * lx + cy2 * lz;
        for (let f = 0;f < 4; f++) {
          this.spawnFlame(wx, wy, wz, vehicle.velocity.x * 0.55 + dirX * (7.5 + f * 2.1) + (Math.random() - 0.5) * 0.5, vehicle.velocity.y * 0.25 + (Math.random() - 0.5) * 0.4, vehicle.velocity.z * 0.55 + dirZ * (7.5 + f * 2.1) + (Math.random() - 0.5) * 0.5, f <= 1);
        }
      };
      if (ex1) {
        emitPipe(ex1[0], ex1[1] + yShift, ex1[2]);
        if (ex2)
          emitPipe(ex2[0], ex2[1] + yShift, ex2[2]);
      } else {
        emitPipe(-0.46, 0.56, -2.25);
        emitPipe(0.46, 0.56, -2.25);
      }
    }
    if (vehicle.groundedCount === 0 || absSpd < 4)
      return;
    const sy = Math.sin(vehicle.yaw);
    const cy = Math.cos(vehicle.yaw);
    const rx = cy;
    const rz = -sy;
    const slipBoost = 1 + vehicle.slipRatio * 2.4;
    const spdNorm = Math.min(1, absSpd / 54);
    if (vehicle.surface?.id === "water" && absSpd > 7.5 && Math.random() < Math.min(1, dt * 52 * spdNorm)) {
      for (const sideSign of [-1, 1]) {
        const bx = vehicle.position.x + sy * 1.65 + rx * sideSign * 1.18;
        const by = vehicle.position.y + 0.42;
        const bz = vehicle.position.z + cy * 1.65 + rz * sideSign * 1.18;
        const outSpd = (7.4 + spdNorm * 9.2) * sideSign;
        const upSpd = 6.2 + spdNorm * 6.8 + Math.random() * 2.2;
        this.spawnPuff(bx, by, bz, vehicle.velocity.x * 0.35 + rx * outSpd + (Math.random() - 0.5) * 1.5, upSpd, vehicle.velocity.z * 0.35 + rz * outSpd + (Math.random() - 0.5) * 1.5, 16055551, 0.85 + spdNorm * 0.45, 4.4 + spdNorm * 2.6, 0.76 + Math.random() * 0.22, 0.74, 0.5, vehicle.position.y, 1.4);
        if (isPlayer || Math.random() < 0.5) {
          this.spawnDebris(bx, by + 0.2, bz, vehicle.velocity.x * 0.35 + rx * outSpd * 1.25, upSpd * 1.15, vehicle.velocity.z * 0.35 + rz * outSpd * 1.25, 15268351, 0.9 + Math.random() * 0.7, 0.55);
        }
      }
    }
    vehicle._volDustAccum = (vehicle._volDustAccum || 0) + absSpd * dt * (0.65 + vehicle.slipRatio * 0.75);
    const spacingMeters = isPlayer ? 3.2 : 4.6;
    if (vehicle._volDustAccum >= spacingMeters && vehicle.surface?.id !== "water") {
      vehicle._volDustAccum = 0;
      const baseCol = vehicle.surface?.dustColor ?? 13932126;
      _color.setHex(baseCol);
      _color.r = Math.min(1, _color.r * 1.06 + 0.03);
      _color.g = Math.min(1, _color.g * 1.04 + 0.02);
      _color.b = Math.min(1, _color.b * 1.01 + 0.02);
      const siltHex = _color.getHex();
      for (let i = 2;i < 4; i++) {
        const w = vehicle.wheels[i];
        if (!w || !w.grounded || w.surface?.id === "water")
          continue;
        const sideSign = w.local.x >= 0 ? 1 : -1;
        const outwardRoost = sideSign * (0.9 + spdNorm * 1.4);
        const latSlide = -Math.sign(vehicle.lateralSpeed || 0) * Math.min(3.8, Math.abs(vehicle.lateralSpeed || 0) * 0.35);
        this.spawnPuff(w.worldPos.x - sy * 1.45 + rx * sideSign * 0.25 + (Math.random() - 0.5) * 0.35, w.worldPos.y + 0.36, w.worldPos.z - cy * 1.45 + rz * sideSign * 0.25 + (Math.random() - 0.5) * 0.35, vehicle.velocity.x * 0.16 + rx * (outwardRoost + latSlide) - sy * (3.5 + spdNorm * 4.5), 0.55 + spdNorm * 0.95 + Math.random() * 0.6, vehicle.velocity.z * 0.16 + rz * (outwardRoost + latSlide) - cy * (3.5 + spdNorm * 4.5), siltHex, 0.75 + spdNorm * 0.28, (isPlayer ? 3.1 : 4.2) + spdNorm * 1.8 + vehicle.slipRatio * 1.6, (isPlayer ? 1.45 : 1.85) + Math.random() * 0.4, (isPlayer ? 0.28 : 0.36) + Math.min(0.24, vehicle.slipRatio * 0.28), 0.1, w.worldPos.y, 2.2);
      }
      if (vehicle.slipRatio > 0.38 && isPlayer) {
        const outsideWheel = (vehicle.lateralSpeed || 0) >= 0 ? vehicle.wheels[0] : vehicle.wheels[1];
        if (outsideWheel?.grounded && outsideWheel.surface?.id !== "water") {
          this.spawnPuff(outsideWheel.worldPos.x - sy * 0.6, outsideWheel.worldPos.y + 0.3, outsideWheel.worldPos.z - cy * 0.6, vehicle.velocity.x * 0.14 + (Math.random() - 0.5) * 1.6, 0.65 + Math.random() * 0.5, vehicle.velocity.z * 0.14 + (Math.random() - 0.5) * 1.6, siltHex, 0.65, 2.4 + vehicle.slipRatio * 1.1, 0.95, 0.26, 0.1, outsideWheel.worldPos.y, 1.8);
        }
      }
    }
    for (const w of vehicle.wheels) {
      if (!w.grounded)
        continue;
      if (!w.steer && w.surface?.id !== "water" && Math.random() < Math.min(0.92, absSpd * dt * (isPlayer ? 0.92 : 0.45) * slipBoost)) {
        this.spawnDebris(w.worldPos.x + (Math.random() - 0.5) * 0.45, w.worldPos.y + 0.2, w.worldPos.z + (Math.random() - 0.5) * 0.45, -sy * (5.5 + Math.random() * 6.2) + (Math.random() - 0.5) * 3.8, 2.8 + Math.random() * 3.6, -cy * (5.5 + Math.random() * 6.2) + (Math.random() - 0.5) * 3.8, w.surface?.id === "gravel" ? 8154460 : 6043165, 0.7 + Math.random() * 0.88, 0.5);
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
      const widScale = 1 + Math.min(0.45, vehicle.slipRatio * 0.55);
      for (const w of vehicle.wheels) {
        if (!w.grounded)
          continue;
        if (w.steer && (!isDriftingOrBraking || !isPlayer))
          continue;
        const surfId = w.surface?.id;
        if (surfId === "water")
          continue;
        const rutHex = surfId === "sand" ? isDriftingOrBraking ? 7030564 : 8542512 : surfId === "gravel" ? isDriftingOrBraking ? 4536621 : 6049086 : isDriftingOrBraking ? 2495498 : 3875089;
        vehicle.terrain?.normalAt(w.worldPos.x, w.worldPos.z, _nrm);
        this.stampSkid(w.worldPos.x, w.worldPos.y, w.worldPos.z, travelYaw, vehicle.terrain ? _nrm : null, lenScale, widScale, rutHex);
      }
    }
  }
  update(dt, cameraPos = null) {
    this._simClock += dt;
    const simT = this._simClock;
    let count = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const texArr = this._plumeTexData;
    const row1Offset = MAX_VOL_PLUMES * 4;
    const row2Offset = MAX_VOL_PLUMES * 8;
    for (let i = 0;i < MAX_VOL_PLUMES; i++) {
      const p = this.plumes[i];
      if (!p.active)
        continue;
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
        if (p.vy < 0)
          p.vy = 0;
      }
      if (cameraPos) {
        const cdx = p.x - cameraPos.x;
        const cdz = p.z - cameraPos.z;
        if (cdx * cdx + cdz * cdz > 230 * 230)
          continue;
      }
      const fadeIn = Math.min(1, t / 0.08);
      const fadeOut = Math.pow(1 - t, 1.25);
      const effDensity = p.density * fadeIn * fadeOut;
      if (effDensity < 0.008)
        continue;
      const c4 = count * 4;
      texArr[c4 + 0] = p.x;
      texArr[c4 + 1] = p.y;
      texArr[c4 + 2] = p.z;
      texArr[c4 + 3] = radius;
      texArr[row1Offset + c4 + 0] = p.cr;
      texArr[row1Offset + c4 + 1] = p.cg;
      texArr[row1Offset + c4 + 2] = p.cb;
      texArr[row1Offset + c4 + 3] = p.isFlare ? -effDensity : effDensity;
      texArr[row2Offset + c4 + 0] = p.vx;
      texArr[row2Offset + c4 + 1] = p.vy;
      texArr[row2Offset + c4 + 2] = p.vz;
      texArr[row2Offset + c4 + 3] = Math.floor(p.seed) * 2 + t * 0.99;
      if (p.x - radius < minX)
        minX = p.x - radius;
      if (p.y - radius < minY)
        minY = p.y - radius;
      if (p.z - radius < minZ)
        minZ = p.z - radius;
      if (p.x + radius > maxX)
        maxX = p.x + radius;
      if (p.y + radius > maxY)
        maxY = p.y + radius;
      if (p.z + radius > maxZ)
        maxZ = p.z + radius;
      count++;
    }
    this.activePlumeCount = count;
    if (count > 0) {
      this.activeBoundsMin.set(minX, minY, minZ);
      this.activeBoundsMax.set(maxX, maxY, maxZ);
      this.plumeDataTex.needsUpdate = true;
    }
    let sprayDirty = false;
    for (let i = 0;i < MAX_SPRAY_SHEETS; i++) {
      const sp = this.sprays[i];
      if (!sp.active)
        continue;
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
    let debDirty = false;
    for (let i = 0;i < MAX_DEBRIS; i++) {
      const d = this.debris[i];
      if (!d.active)
        continue;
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
      d.vy -= 18 * dt;
      d.rx += 9 * dt;
      d.ry += 11 * dt;
      const s = d.scale * (1 - d.life / d.maxLife * 0.45);
      _pos.set(d.x, d.y, d.z);
      _quat.setFromEuler(_euler.set(d.rx, d.ry, 0));
      _scale.set(s, s, s);
      _mat4.compose(_pos, _quat, _scale);
      this.debrisMesh.setMatrixAt(i, _mat4);
    }
    if (debDirty)
      this.debrisMesh.instanceMatrix.needsUpdate = true;
    let flDirty = false;
    for (let i = 0;i < MAX_FLAMES; i++) {
      const f = this.flames[i];
      if (!f.active)
        continue;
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
    if (flDirty)
      this.flameMesh.instanceMatrix.needsUpdate = true;
    let spkDirty = false;
    for (let i = 0;i < MAX_SPARKS; i++) {
      const s = this.sparks[i];
      if (!s.active)
        continue;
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
    if (spkDirty)
      this.sparkMesh.instanceMatrix.needsUpdate = true;
    if (this.weatherMode !== "clear" && cameraPos) {
      this._weatherClock += dt;
      const isRain = this.weatherMode === "rain";
      const tiltZ = isRain ? 0.16 : 1.18;
      _quat.setFromEuler(_euler.set(0.08, 0.35, tiltZ));
      for (let i = 0;i < MAX_WEATHER_STREAKS; i++) {
        const o = i * 4;
        const spdMul = this._weatherOffsets[o + 3];
        let ox = this._weatherOffsets[o + 0];
        let oy = this._weatherOffsets[o + 1];
        let oz = this._weatherOffsets[o + 2];
        if (isRain) {
          oy -= 26 * spdMul * dt;
          ox -= 4.2 * dt;
          if (oy < -4)
            oy += 22;
          if (ox < -22)
            ox += 44;
          _scale.set(0.75, 1.15 * spdMul, 0.75);
        } else {
          ox -= 28 * spdMul * dt;
          oz -= 9.5 * spdMul * dt;
          oy += Math.sin(this._weatherClock * 3 + i) * 1.4 * dt;
          if (ox < -22)
            ox += 44;
          if (oz < -22)
            oz += 44;
          if (oy < -2)
            oy += 18;
          if (oy > 16)
            oy -= 18;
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
          this.spawnPuff(cameraPos.x + 28 + Math.random() * 24, cameraPos.y + (Math.random() - 0.3) * 3.5, cameraPos.z + (Math.random() - 0.5) * 42, -22 - Math.random() * 10, 0.2 + (Math.random() - 0.5) * 0.6, -6.5 + (Math.random() - 0.5) * 4, 14393445, 3.8, 10.5, 1.45, 0.16, 0.1, cameraPos.y - 6, 3.2);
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

// packages/vehicle-3d/VolumetricDustPass.js
var RAYMARCH_VERTEX = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;
var RAYMARCH_FRAGMENT = `
  precision highp float;
  precision highp sampler3D;

  uniform sampler2D uPlumeTex;
  uniform int uPlumeCount;
  uniform vec3 uBoundsMin;
  uniform vec3 uBoundsMax;

  uniform sampler3D uNoise3D;
  uniform sampler2D uDepthTex;
  uniform float uHasDepth;

  uniform vec3 uCamPos;
  uniform mat4 uInvProj;
  uniform mat4 uCamWorld;
  uniform float uCamNear;
  uniform float uCamFar;

  uniform vec3 uSunDir;      // Points TOWARD the sun
  uniform vec3 uSunTint;
  uniform vec3 uShadowTint;
  uniform float uTime;
  uniform vec2 uResolution;

  varying vec2 vUv;

  float perspectiveDepthToViewZ(const in float invClipZ, const in float near, const in float far) {
    return (near * far) / ((far - near) * invClipZ - far);
  }

  vec2 intersectAABB(vec3 ro, vec3 invDir, vec3 bmin, vec3 bmax) {
    vec3 t0 = (bmin - ro) * invDir;
    vec3 t1 = (bmax - ro) * invDir;
    vec3 tsmaller = min(t0, t1);
    vec3 tbigger = max(t0, t1);
    float tmin = max(max(tsmaller.x, tsmaller.y), tsmaller.z);
    float tmax = min(min(tbigger.x, tbigger.y), tbigger.z);
    return vec2(tmin, tmax);
  }

  // Dual-lobe Henyey-Greenstein phase function (Frostbite / Horizon Nubis volumetric cloud standard!)
  float hgPhase(float cosTheta, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (4.0 * 3.14159265 * pow(max(0.06, 1.0 + g2 - 2.0 * g * cosTheta), 1.5));
  }

  float dualLobePhase(float cosTheta) {
    // 72% strong forward silver-lining lobe (g=0.64) + 28% soft back-scatter lobe (g=-0.24)
    return mix(hgPhase(cosTheta, -0.24), hgPhase(cosTheta, 0.64), 0.72);
  }

  // Evaluates continuous 3D metaball + 3D Perlin-Worley eroded dust density at world point P!
  float sampleDustField(vec3 P, out vec3 outAlbedo, out float outFlareMix) {
    // Sample 3D Perlin-Worley cauliflower volume once per world point (advected upward & downwind!)
    vec3 windAdvect = vec3(-uTime * 0.085, -uTime * 0.14, -uTime * 0.045);
    vec4 n3 = texture(uNoise3D, P * 0.095 + windAdvect);
    vec4 nFine = texture(uNoise3D, P * 0.24 - windAdvect * 1.7);

    // Combine multi-frequency 3D Worley cauliflower lobes + FBM wisps
    float billowShape = n3.r * 0.56 + n3.g * 0.28 + nFine.b * 0.16;
    float wispDetail = nFine.r * 0.60 + n3.b * 0.40;

    float totalDensity = 0.0;
    vec3 weightedCol = vec3(0.0);
    float flareWeight = 0.0;

    for (int i = 0; i < ${MAX_VOL_PLUMES}; i++) {
      if (i >= uPlumeCount) break;
      vec4 row0 = texelFetch(uPlumeTex, ivec2(i, 0), 0);
      vec3 d = P - row0.xyz;
      float r = row0.w;
      float dist2 = dot(d, d);
      if (dist2 >= r * r) continue;

      vec4 row1 = texelFetch(uPlumeTex, ivec2(i, 1), 0);
      vec4 row2 = texelFetch(uPlumeTex, ivec2(i, 2), 0);

      float life = fract(row2.w);
      float rawFalloff = 1.0 - sqrt(dist2) / r;

      // Sculpt billowing cauliflower silhouette & erode thin outer wisps as the plume ages!
      float shaped = clamp(rawFalloff * 1.42 - (1.0 - billowShape) * (0.36 + life * 0.44), 0.0, 1.0);
      float localDens = smoothstep(0.04, 0.62, shaped) * (0.55 + wispDetail * 0.75);

      float rawStrength = row1.w;
      float isFlare = rawStrength < 0.0 ? 1.0 : 0.0;
      float contrib = localDens * abs(rawStrength);

      if (contrib > 0.001) {
        totalDensity += contrib;
        weightedCol += row1.rgb * contrib;
        flareWeight += isFlare * contrib;
      }
    }

    if (totalDensity > 0.0001) {
      outAlbedo = weightedCol / totalDensity;
      outFlareMix = flareWeight / totalDensity;
    } else {
      outAlbedo = vec3(0.8);
      outFlareMix = 0.0;
    }
    return totalDensity;
  }

  // Fast coarse shadow density lookup toward the Sun (self-shadowing inside thick Baja dust walls!)
  float sampleSunOpticalDepth(vec3 P) {
    vec3 sp = P + uSunDir * 2.1;
    vec4 n3 = texture(uNoise3D, sp * 0.095);
    float occ = 0.0;
    for (int i = 0; i < ${MAX_VOL_PLUMES}; i++) {
      if (i >= uPlumeCount) break;
      vec4 row0 = texelFetch(uPlumeTex, ivec2(i, 0), 0);
      vec3 d = sp - row0.xyz;
      float r = row0.w;
      float dist2 = dot(d, d);
      if (dist2 < r * r) {
        vec4 row1 = texelFetch(uPlumeTex, ivec2(i, 1), 0);
        float falloff = 1.0 - sqrt(dist2) / r;
        occ += falloff * abs(row1.w) * (0.45 + n3.r * 0.65);
      }
    }
    return occ;
  }

  void main() {
    // 1. No active dust plumes -> 100% transparent passthrough (T = 1.0)
    if (uPlumeCount <= 0) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }

    // 2. Reconstruct 3D world ray from half-res UV
    vec2 ndc = vUv * 2.0 - 1.0;
    vec4 viewNear = uInvProj * vec4(ndc, -1.0, 1.0);
    viewNear /= viewNear.w;
    vec3 rayViewDir = normalize(viewNear.xyz);
    vec3 rd = normalize((uCamWorld * vec4(rayViewDir, 0.0)).xyz);
    vec3 ro = uCamPos;

    // 3. Convert hardware scene DepthTexture to exact world ray distance maxSceneDist!
    float maxSceneDist = 240.0;
    if (uHasDepth > 0.5) {
      float rawZ = texture2D(uDepthTex, vUv).x;
      if (rawZ < 0.99995) {
        float viewZ = perspectiveDepthToViewZ(rawZ, uCamNear, uCamFar); // negative in RH view space
        float rayCos = max(0.0001, -rayViewDir.z);
        maxSceneDist = min(maxSceneDist, (-viewZ) / rayCos);
      }
    }

    // 4. Fast Global AABB Rejection (skips 70-85% of sky/mountain pixels in 4 instructions!)
    vec3 invDir = 1.0 / (rd + vec3(1e-6));
    vec2 boxHit = intersectAABB(ro, invDir, uBoundsMin, uBoundsMax);
    if (boxHit.y <= 0.0 || boxHit.x >= boxHit.y || boxHit.x >= maxSceneDist) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }

    // 5. Tight Per-Ray Sphere Interval Union [tStart, tEnd] across active plumes!
    //    Enforce a generous 9.5m AAA driver-sightline clear zone in front of the camera lens so chase/cockpit views
    //    NEVER get blinded by your own rear-tire dust or a rival's bumper-to-bumper roost!
    float tStart = 99999.0;
    float tEnd = -1.0;
    for (int i = 0; i < ${MAX_VOL_PLUMES}; i++) {
      if (i >= uPlumeCount) break;
      vec4 s = texelFetch(uPlumeTex, ivec2(i, 0), 0);
      vec3 oc = s.xyz - ro;
      float b = dot(oc, rd);
      float r = s.w;
      if (b + r <= 5.5) continue;
      float c = dot(oc, oc) - r * r;
      float disc = b * b - c;
      if (disc <= 0.0) continue;
      float h = sqrt(disc);
      float t0 = max(5.5, b - h);
      float t1 = min(maxSceneDist, b + h);
      if (t1 > t0) {
        tStart = min(tStart, t0);
        tEnd = max(tEnd, t1);
      }
    }

    if (tEnd <= tStart) {
      gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
      return;
    }

    // Clamp total marching span so camera looking down a long dust corridor stays airy & never stacks into an opaque wall!
    tEnd = min(tEnd, tStart + 38.0);
    const int STEPS = 12;
    float dt = (tEnd - tStart) / float(STEPS);

    // Interleaved Gradient Noise (Jimenez 2014) eliminates ray-marching slice banding completely!
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy + fract(uTime * 7.13) * 64.0, vec2(0.06711056, 0.00583715))));
    float t = tStart + dt * ign;

    float cosTheta = dot(rd, uSunDir);
    float phase = dualLobePhase(cosTheta);

    float transmittance = 1.0;
    vec3 scatteredLight = vec3(0.0);

    // 6. Physically-Based Volumetric Ray-Marching Loop (tuned for translucent, readable Horizon Baja dust)!
    for (int stepIdx = 0; stepIdx < STEPS; stepIdx++) {
      if (transmittance < 0.42) break;
      vec3 P = ro + rd * t;

      // Progressive near-camera fade (5.5m -> 14.5m) + central road-ahead sightline tunnel so apex & checkpoints ALWAYS read crisply!
      float camDistFade = smoothstep(5.5, 14.5, t);
      if (camDistFade <= 0.01) {
        t += dt;
        continue;
      }

      vec3 albedo;
      float flareMix;
      float rho = sampleDustField(P, albedo, flareMix) * camDistFade;

      if (rho > 0.004) {
        float sigmaE = rho * 0.145; // Translucent desert silt extinction (never blocks track visibility!)
        float stepTrans = exp(-sigmaE * dt);

        float sunTau = sampleSunOpticalDepth(P) * 0.85;
        float directSunVis = exp(-sunTau);
        float multiScatterVis = exp(-sunTau * 0.25) * 0.55;
        float powder = 1.0 - 0.35 * exp(-rho * 2.8);

        vec3 sunIrradiance = uSunTint * (2.15 * (directSunVis * phase * 2.1 + multiScatterVis * 0.45) * powder);
        vec3 skyAndBounce = mix(uShadowTint * 0.82, uSunTint * 0.46, clamp((P.y - uCamPos.y + 3.0) * 0.12, 0.0, 1.0));

        vec3 lum;
        if (flareMix > 0.25) {
          vec3 flareGlow = albedo * (1.75 + directSunVis * 0.85);
          vec3 dustLum = albedo * (sunIrradiance + skyAndBounce);
          lum = mix(dustLum, flareGlow, flareMix);
        } else {
          lum = albedo * (sunIrradiance + skyAndBounce);
        }

        scatteredLight += transmittance * lum * (1.0 - stepTrans);
        transmittance *= stepTrans;
      }

      t += dt;
    }

    // Hard visibility floor: even 4 Trophy Trucks drifting side-by-side leave >= 52% crisp scene visibility!
    vec2 centerDelta = (vUv - vec2(0.5, 0.52)) * vec2(1.35, 1.0);
    float centerSightTunnel = 1.0 - 0.36 * (1.0 - smoothstep(0.08, 0.48, length(centerDelta)));
    float finalOpacity = min(0.48, (1.0 - transmittance) * centerSightTunnel);
    float origOpacity = max(0.0001, 1.0 - transmittance);
    scatteredLight *= (finalOpacity / origOpacity);
    transmittance = 1.0 - finalOpacity;

    gl_FragColor = vec4(scatteredLight, transmittance);
  }
`;
var COMPOSITE_SHADER = {
  uniforms: {
    tScene: { value: null },
    tVolumetric: { value: null }
  },
  vertexShader: RAYMARCH_VERTEX,
  fragmentShader: `
    uniform sampler2D tScene;
    uniform sampler2D tVolumetric;
    varying vec2 vUv;
    void main() {
      vec4 sceneHdr = texture2D(tScene, vUv);
      vec4 vol = texture2D(tVolumetric, vUv);
      // Hardware bilinear upsampled: out = scene * transmittance + inScatteredHDR!
      gl_FragColor = vec4(sceneHdr.rgb * vol.a + vol.rgb, sceneHdr.a);
    }
  `
};

class VolumetricDustPass extends Pass {
  constructor(camera, { width = 1280, height = 720, scale = 0.5 } = {}) {
    super();
    this.camera = camera;
    this.scale = scale;
    this.vfx = null;
    this.depthTexture = null;
    const rw = Math.max(240, Math.round(width * scale));
    const rh = Math.max(135, Math.round(height * scale));
    this.volTarget = new THREE2.WebGLRenderTarget(rw, rh, {
      type: THREE2.HalfFloatType,
      minFilter: THREE2.LinearFilter,
      magFilter: THREE2.LinearFilter,
      depthBuffer: false
    });
    this.rayMaterial = new THREE2.ShaderMaterial({
      glslVersion: THREE2.GLSL3,
      uniforms: {
        uPlumeTex: { value: null },
        uPlumeCount: { value: 0 },
        uBoundsMin: { value: new THREE2.Vector3 },
        uBoundsMax: { value: new THREE2.Vector3 },
        uNoise3D: { value: null },
        uDepthTex: { value: null },
        uHasDepth: { value: 0 },
        uCamPos: { value: new THREE2.Vector3 },
        uInvProj: { value: new THREE2.Matrix4 },
        uCamWorld: { value: new THREE2.Matrix4 },
        uCamNear: { value: camera.near },
        uCamFar: { value: camera.far },
        uSunDir: { value: new THREE2.Vector3(0.46, 0.72, 0.52).normalize() },
        uSunTint: { value: new THREE2.Color(16771268) },
        uShadowTint: { value: new THREE2.Color(8147768) },
        uTime: { value: 0 },
        uResolution: { value: new THREE2.Vector2(rw, rh) }
      },
      vertexShader: `
        out vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: RAYMARCH_FRAGMENT.replace("varying vec2 vUv;", `in vec2 vUv;
out vec4 pc_fragColor;`).replaceAll("texture2D(", "texture(").replaceAll("gl_FragColor", "pc_fragColor"),
      depthTest: false,
      depthWrite: false
    });
    this.compositeMaterial = new THREE2.ShaderMaterial({
      uniforms: THREE2.UniformsUtils.clone(COMPOSITE_SHADER.uniforms),
      vertexShader: COMPOSITE_SHADER.vertexShader,
      fragmentShader: COMPOSITE_SHADER.fragmentShader,
      depthTest: false,
      depthWrite: false
    });
    this._rayQuad = new FullScreenQuad(this.rayMaterial);
    this._compQuad = new FullScreenQuad(this.compositeMaterial);
  }
  setVfx(vfx) {
    this.vfx = vfx;
  }
  setDepthTexture(depthTex) {
    this.depthTexture = depthTex;
  }
  setSize(width, height) {
    const rw = Math.max(240, Math.round(width * this.scale));
    const rh = Math.max(135, Math.round(height * this.scale));
    this.volTarget.setSize(rw, rh);
    this.rayMaterial.uniforms.uResolution.value.set(rw, rh);
  }
  render(renderer, writeBuffer, readBuffer) {
    const vfx = this.vfx;
    if (!vfx || vfx.activePlumeCount <= 0) {
      this.compositeMaterial.uniforms.tScene.value = readBuffer.texture;
      if (!this._emptyTex) {
        const onePx = new Uint8Array([0, 0, 0, 255]);
        this._emptyTex = new THREE2.DataTexture(onePx, 1, 1, THREE2.RGBAFormat);
        this._emptyTex.needsUpdate = true;
      }
      this.compositeMaterial.uniforms.tVolumetric.value = this._emptyTex;
      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
      this._compQuad.render(renderer);
      return;
    }
    const u = this.rayMaterial.uniforms;
    u.uPlumeTex.value = vfx.plumeDataTex;
    u.uPlumeCount.value = vfx.activePlumeCount;
    u.uBoundsMin.value.copy(vfx.activeBoundsMin);
    u.uBoundsMax.value.copy(vfx.activeBoundsMax);
    u.uNoise3D.value = vfx.noise3DTex;
    u.uDepthTex.value = this.depthTexture;
    u.uHasDepth.value = this.depthTexture ? 1 : 0;
    this.camera.updateMatrixWorld();
    u.uCamPos.value.setFromMatrixPosition(this.camera.matrixWorld);
    u.uInvProj.value.copy(this.camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(this.camera.matrixWorld);
    u.uCamNear.value = this.camera.near;
    u.uCamFar.value = this.camera.far;
    u.uSunDir.value.copy(vfx.sunDir);
    u.uSunTint.value.copy(vfx.sunTint);
    u.uShadowTint.value.copy(vfx.shadowTint);
    u.uTime.value = vfx._simClock;
    renderer.setRenderTarget(this.volTarget);
    this._rayQuad.render(renderer);
    this.compositeMaterial.uniforms.tScene.value = readBuffer.texture;
    this.compositeMaterial.uniforms.tVolumetric.value = this.volTarget.texture;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this._compQuad.render(renderer);
  }
  dispose() {
    this.volTarget.dispose();
    this.rayMaterial.dispose();
    this.compositeMaterial.dispose();
    this._emptyTex?.dispose();
    this._rayQuad.dispose();
    this._compQuad.dispose();
  }
}

// packages/action-3d/PostProcessStack.js
import * as THREE3 from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { GTAOPass } from "three/addons/postprocessing/GTAOPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { LUTPass } from "three/addons/postprocessing/LUTPass.js";
var sat = (x) => Math.min(1, Math.max(0, x));
var lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
var scale3 = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
function toLinearTriplet(c, fallbackHex = 8952234) {
  const col = new THREE3.Color(c ?? fallbackHex);
  return [col.r, col.g, col.b];
}
function hash3(x, y, z) {
  let h = (Math.imul(x | 0, 2376512323) ^ Math.imul(y | 0, 3625334849) ^ Math.imul(z | 0, 3407524639)) >>> 0;
  h = (h ^ h >>> 13) >>> 0;
  h = Math.imul(h, 1540483477) >>> 0;
  h = (h ^ h >>> 15) >>> 0;
  return (h & 16777215) / 16777216;
}
function valueNoise3D(px, py, pz) {
  const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
  const fx = px - ix, fy = py - iy, fz = pz - iz;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  let acc = 0;
  for (let k = 0;k < 8; k++) {
    const dx = k & 1, dy = k >> 1 & 1, dz = k >> 2 & 1;
    const w = (dx ? ux : 1 - ux) * (dy ? uy : 1 - uy) * (dz ? uz : 1 - uz);
    acc += w * hash3(ix + dx, iy + dy, iz + dz);
  }
  return acc;
}
function bakeGradientSkyTexture(desc = {}, { width = 512, height = 256 } = {}) {
  const I = desc.intensity ?? 1;
  const zenith = scale3(Array.isArray(desc.zenith) ? desc.zenith : toLinearTriplet(desc.zenith, 7769238), I);
  const horizon = scale3(Array.isArray(desc.horizon) ? desc.horizon : toLinearTriplet(desc.horizon, 13287588), I);
  const ground = scale3(Array.isArray(desc.ground) ? desc.ground : toLinearTriplet(desc.ground, 7038036), I);
  const glow = desc.glow ? {
    c: scale3(Array.isArray(desc.glow.color) ? desc.glow.color : toLinearTriplet(desc.glow.color, 14926733), (desc.glow.intensity ?? 0.5) * I),
    h: Math.max(desc.glow.height ?? 0.15, 0.001)
  } : null;
  const clouds = desc.clouds ? {
    coverage: desc.clouds.coverage ?? 0.65,
    base: scale3(Array.isArray(desc.clouds.color) ? desc.clouds.color : toLinearTriplet(desc.clouds.color, 7502199), I),
    scale: Math.max(desc.clouds.scale ?? 1, 0.05),
    seed: desc.clouds.seed ?? 0
  } : null;
  const px = new Uint16Array(width * height * 4);
  const toHalf = THREE3.DataUtils.toHalfFloat;
  for (let y = 0;y < height; y++) {
    const lat = ((y + 0.5) / height - 0.5) * Math.PI;
    const dy = Math.sin(lat);
    const cosLat = Math.cos(lat);
    for (let x = 0;x < width; x++) {
      const phi = ((x + 0.5) / width - 0.5) * 2 * Math.PI;
      const dx = Math.cos(phi) * cosLat;
      const dz = Math.sin(phi) * cosLat;
      let rgb;
      if (dy < 0) {
        rgb = lerp3(horizon, ground, Math.min(-dy / 0.08, 1));
      } else {
        const e = Math.asin(Math.min(1, dy));
        rgb = lerp3(horizon, zenith, Math.pow(e / (0.5 * Math.PI), 0.45));
        if (glow) {
          const k = Math.exp(-e / glow.h);
          rgb = [rgb[0] + glow.c[0] * k, rgb[1] + glow.c[1] * k, rgb[2] + glow.c[2] * k];
        }
        if (clouds) {
          const k = 1.6 / clouds.scale;
          const cy = Math.max(dy, 0.04);
          const qx = dx / cy * k;
          const qy = clouds.seed * 7.31 * k;
          const qz = dz / cy * k;
          let n = 0, amp = 0.5, f = 1;
          for (let o2 = 0;o2 < 5; o2++) {
            n += amp * valueNoise3D(qx * f + o2 * 17, qy * f + o2 * 17, qz * f + o2 * 17);
            amp *= 0.5;
            f *= 2.03;
          }
          const dens = sat((n - (1 - clouds.coverage)) / 0.18);
          const fade = Math.min(dy / 0.06, 1);
          const under = 1 + 0.8 * Math.exp(-e / 0.35);
          rgb = lerp3(rgb, scale3(clouds.base, under), dens * fade * 0.9);
        }
      }
      const o = (y * width + x) * 4;
      px[o] = toHalf(rgb[0]);
      px[o + 1] = toHalf(rgb[1]);
      px[o + 2] = toHalf(rgb[2]);
      px[o + 3] = toHalf(1);
    }
  }
  const tex = new THREE3.DataTexture(px, width, height, THREE3.RGBAFormat, THREE3.HalfFloatType);
  tex.mapping = THREE3.EquirectangularReflectionMapping;
  tex.magFilter = THREE3.LinearFilter;
  tex.minFilter = THREE3.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
var VIGNETTE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    intensity: { value: 0.35 },
    aspect: { value: 9 / 16 }
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float intensity;
    uniform float aspect;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      vec2 d = (vUv - 0.5) * vec2(1.0, aspect) * 2.0;
      float v = 1.0 / (1.0 + dot(d, d) * intensity);
      gl_FragColor = vec4(c.rgb * v * v, c.a);
    }
  `
};

// packages/vehicle-3d/OpenWorldStage.js
function makeSunHaloTexture() {
  if (typeof document === "undefined")
    return null;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(128, 128, 4, 128, 128, 124);
  g.addColorStop(0, "rgba(255, 255, 245, 1.0)");
  g.addColorStop(0.12, "rgba(255, 244, 210, 0.85)");
  g.addColorStop(0.32, "rgba(255, 198, 130, 0.34)");
  g.addColorStop(0.65, "rgba(255, 150, 75, 0.08)");
  g.addColorStop(1, "rgba(255, 120, 40, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE4.CanvasTexture(c);
  tex.colorSpace = THREE4.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}
var Fh5CinematicShader = {
  uniforms: {
    tDiffuse: { value: null },
    uLutTex: { value: null },
    uHasLut: { value: 0 },
    uLutStrength: { value: 0.32 },
    uExposure: { value: 1.04 },
    uMotionBlur: { value: 0 },
    uChromatic: { value: 0 },
    uSpeedLines: { value: 0 },
    uRewind: { value: 0 },
    uRainLens: { value: 0 },
    uSandHaze: { value: 0 },
    uTime: { value: 0 },
    uVignettePower: { value: 0.18 },
    uSunScreenPos: { value: new THREE4.Vector2(0.5, 0.85) },
    uSunVisibility: { value: 0 },
    uSunColor: { value: new THREE4.Color(16763274) },
    uShoulder: { value: 0.9 },
    uLinearStr: { value: 0.038 },
    uLinearAng: { value: 0.634 },
    uToeStr: { value: 0.22 },
    uToeNum: { value: 0.003 },
    uToeDen: { value: 0.107 },
    uWhitePt: { value: 1 },
    uFilmicExposure: { value: 0.31 }
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform sampler2D uLutTex;
    uniform float uHasLut;
    uniform float uLutStrength;
    uniform float uExposure;
    uniform float uMotionBlur;
    uniform float uChromatic;
    uniform float uSpeedLines;
    uniform float uRewind;
    uniform float uRainLens;
    uniform float uSandHaze;
    uniform float uTime;
    uniform float uVignettePower;
    uniform vec2 uSunScreenPos;
    uniform float uSunVisibility;
    uniform vec3 uSunColor;
    uniform float uShoulder;
    uniform float uLinearStr;
    uniform float uLinearAng;
    uniform float uToeStr;
    uniform float uToeNum;
    uniform float uToeDen;
    uniform float uWhitePt;
    uniform float uFilmicExposure;
    varying vec2 vUv;

    vec3 fh5FilmicCurve(vec3 x) {
      float A = uShoulder;
      float B = uLinearStr;
      float C = uLinearAng;
      float D = uToeStr;
      float E = uToeNum;
      float F = uToeDen;
      return ((x * (A * x + C * B) + D * E) / (x * (A * x + B) + D * F)) - E / F;
    }

    vec3 fh5FilmicTonemap(vec3 hdr) {
      vec3 num = fh5FilmicCurve(hdr);
      vec3 den = fh5FilmicCurve(vec3(uWhitePt));
      return clamp(num / max(den, vec3(0.001)), 0.0, 1.0);
    }

    vec3 linearToSRGB(vec3 c) {
      vec3 lo = c * 12.92;
      vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
      return mix(lo, hi, step(vec3(0.0031308), c));
    }

    vec3 sampleLut3D(sampler2D lut, vec3 rgb) {
      const float N = 32.0;
      vec3 c = clamp(rgb, 0.0, 1.0) * (N - 1.0);
      float z0 = floor(c.b);
      float z1 = min(N - 1.0, z0 + 1.0);
      float zf = c.b - z0;
      float u0 = (z0 * N + c.r + 0.5) / (N * N);
      float u1 = (z1 * N + c.r + 0.5) / (N * N);
      float v = 1.0 - (c.g + 0.5) / N;
      vec3 s0 = texture2D(lut, vec2(u0, v)).rgb;
      vec3 s1 = texture2D(lut, vec2(u1, v)).rgb;
      return mix(s0, s1, zf);
    }

    void main() {
      vec2 sampleUv = vUv;
      vec2 center = vec2(0.5, 0.46);

      // 1. Windshield / Camera Lens Rain Droplet Refraction & Rolling Streaks!
      float rainDropSpec = 0.0;
      if (uRainLens > 0.01) {
        vec2 aspectUv = vec2(sampleUv.x * 1.77, sampleUv.y);
        for (int k = 0; k < 2; k++) {
          float scale = k == 0 ? 11.0 : 21.0;
          vec2 st = aspectUv * scale;
          st.y += uTime * (k == 0 ? 0.55 : 0.85);
          vec2 id = floor(st);
          float h = fract(sin(dot(id, vec2(127.1, 311.7))) * 43758.5453);
          if (h > 0.42) {
            vec2 gv = fract(st) - 0.5;
            float slide = sin(uTime * (1.8 + h * 2.2) + h * 6.28) * 0.18;
            vec2 dropPos = vec2((h - 0.5) * 0.45, slide);
            vec2 dv = (gv - dropPos) * vec2(1.0, 0.72);
            float d = length(dv);
            float mask = smoothstep(0.22, 0.04, d);
            sampleUv += dv * mask * 0.055 * uRainLens;
            rainDropSpec += smoothstep(0.09, 0.01, d) * uRainLens * 0.35;
          }
        }
      }

      // 2. Horizon Rewind Tape-Scrubbed Wave Distortion!
      if (uRewind > 0.01) {
        float tearBand = smoothstep(0.92, 0.995, sin(sampleUv.y * 14.0 - uTime * 16.0));
        float jitter = sin(sampleUv.y * 180.0 + uTime * 48.0) * 0.0028 + tearBand * 0.014 * sin(uTime * 37.0);
        sampleUv.x = clamp(sampleUv.x + jitter * uRewind, 0.002, 0.998);
      }

      vec2 dir = sampleUv - center;
      float edgeDist = length(dir * vec2(1.15, 1.0));

      vec3 hdr;
      if (uMotionBlur > 0.001) {
        float edgeMask = smoothstep(0.16, 0.85, edgeDist);
        vec2 stepUv = dir * (uMotionBlur * 0.022 * edgeMask);
        hdr = texture2D(tDiffuse, sampleUv).rgb * 0.34;
        hdr += texture2D(tDiffuse, sampleUv - stepUv * 0.45).rgb * 0.26;
        hdr += texture2D(tDiffuse, sampleUv - stepUv * 0.95).rgb * 0.22;
        hdr += texture2D(tDiffuse, sampleUv - stepUv * 1.55).rgb * 0.18;
      } else {
        hdr = texture2D(tDiffuse, sampleUv).rgb;
      }

      float totalChroma = uChromatic + uRewind * 0.0085;
      if (totalChroma > 0.0002) {
        vec2 caOff = dir * (totalChroma * edgeDist);
        hdr.r = mix(hdr.r, texture2D(tDiffuse, sampleUv + caOff).r, 0.62);
        hdr.b = mix(hdr.b, texture2D(tDiffuse, sampleUv - caOff).b, 0.62);
      }

      if (uSunVisibility > 0.01) {
        vec2 sunDiff = (sampleUv - uSunScreenPos) * vec2(1.777, 1.0);
        float sd = length(sunDiff);
        float glare = exp(-sd * 2.7) * 0.24 + exp(-sd * 9.0) * 0.18;
        hdr += uSunColor * (glare * uSunVisibility);
      }

      vec3 mapped = fh5FilmicTonemap(hdr * (uExposure * uFilmicExposure));
      vec3 srgb = linearToSRGB(mapped);

      if (uHasLut > 0.5) {
        vec3 graded = sampleLut3D(uLutTex, srgb);
        srgb = mix(srgb, graded, uLutStrength);
      }

      // 3. Desert Sandstorm swirling ochre horizon veil!
      if (uSandHaze > 0.01) {
        float swirl = 0.5 + 0.5 * sin(sampleUv.x * 5.0 - uTime * 2.8 + sin(sampleUv.y * 4.0 + uTime * 1.6));
        float lowMask = smoothstep(0.92, 0.12, sampleUv.y) * (0.45 + 0.55 * swirl);
        srgb = mix(srgb, vec3(0.84, 0.58, 0.34), clamp(lowMask * uSandHaze * 0.34, 0.0, 0.45));
      }

      // 4. Peripheral Radial Speed Lines at High Speed (>130 km/h)!
      if (uSpeedLines > 0.01) {
        float ang = atan(dir.y, dir.x);
        float rayA = sin(ang * 58.0 + floor(uTime * 24.0) * 2.1);
        float rayB = sin(ang * 97.0 - floor(uTime * 28.0) * 3.7);
        float streak = smoothstep(0.88, 0.995, rayA * 0.55 + rayB * 0.45);
        float periphMask = smoothstep(0.46, 0.92, edgeDist);
        srgb += vec3(0.95, 0.97, 1.0) * streak * periphMask * uSpeedLines * 0.26;
      }

      // 5. Specular highlight on screen raindrops
      if (rainDropSpec > 0.001) {
        srgb += vec3(0.75, 0.86, 0.98) * rainDropSpec;
      }

      // 6. Iconic Rewind Cool-Cyan Desaturated Filter + Scanlines!
      if (uRewind > 0.01) {
        float luma = dot(srgb, vec3(0.299, 0.587, 0.114));
        vec3 rwTint = mix(vec3(luma), vec3(luma * 0.78, luma * 0.95, min(1.0, luma * 1.18 + 0.06)), 0.78);
        float scan = 0.94 + 0.06 * sin(vUv.y * 540.0 + uTime * 32.0);
        srgb = mix(srgb, rwTint * scan, uRewind * 0.78);
      }

      srgb = clamp((srgb - 0.5) * 1.06 + 0.5, 0.0, 1.0);
      float vig = 1.0 - smoothstep(0.45, 1.08, edgeDist) * (uVignettePower + uRewind * 0.18);
      srgb *= vig;

      gl_FragColor = vec4(srgb, 1.0);
    }
  `
};
var _sunNdc = new THREE4.Vector3;
var _camFwd = new THREE4.Vector3;

class OpenWorldStage {
  constructor(container, {
    mobile = false,
    fov = 48.5,
    near = 0.2,
    far = 3800,
    shadowRadius = 72,
    fh5TimeOfDay = null
  } = {}) {
    const renderer = new THREE4.WebGLRenderer({
      antialias: !mobile,
      powerPreference: "high-performance"
    });
    const gl = renderer.getContext();
    const dbg = gl?.getExtension("WEBGL_debug_renderer_info");
    const gpuName = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") : "";
    const isSoftware = /swiftshader|llvmpipe|software/i.test(gpuName);
    this.isSoftware = isSoftware;
    const w = globalThis.innerWidth || 1280;
    const h = globalThis.innerHeight || 720;
    renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, mobile || isSoftware ? 1 : 1.75));
    renderer.setSize(w, h);
    renderer.toneMapping = THREE4.NoToneMapping;
    renderer.outputColorSpace = THREE4.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = isSoftware ? THREE4.PCFShadowMap : THREE4.PCFSoftShadowMap;
    if (container)
      container.appendChild(renderer.domElement);
    this.renderer = renderer;
    this.scene = new THREE4.Scene;
    this.camera = new THREE4.PerspectiveCamera(fov, w / h, near, far);
    this.shadowSize = isSoftware ? 512 : mobile ? 1024 : 2048;
    this.shadowRadius = Math.min(58, shadowRadius);
    this.sunDir = new THREE4.Vector3(-0.46, -0.72, -0.52).normalize();
    this.sun = null;
    this.hemi = null;
    this.fill = null;
    this.sunHalo = null;
    this._pmrem = new THREE4.PMREMGenerator(renderer);
    this._pmrem.compileEquirectangularShader();
    this._envTarget = null;
    this._skyTex = null;
    this._proceduralSkyTex = null;
    this.mobile = !!mobile;
    this.atmosphereUniforms = {
      uAtmSunDir: { value: new THREE4.Vector3(0.46, 0.72, 0.52).normalize() },
      uAtmRayleighColor: { value: new THREE4.Color(10467540) },
      uAtmMieColor: { value: new THREE4.Color(16768936) },
      uAtmDustColor: { value: new THREE4.Color(13805694) },
      uAtmDensity: { value: 0.00052 },
      uAtmHeightFalloff: { value: 0.0095 },
      uAtmBaseHeight: { value: 68 },
      uAtmMieStrength: { value: 0.42 }
    };
    this._initLights();
    this._initPostProcessing(w, h, fh5TimeOfDay, mobile);
    this._onResize = () => {
      const nw = globalThis.innerWidth || 1280;
      const nh = globalThis.innerHeight || 720;
      this.camera.aspect = nw / nh;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(nw, nh);
      this.composer?.setSize(nw, nh);
      if (this.gtaoPass) {
        const gScale = this.isSoftware ? 0.5 : 0.75;
        this.gtaoPass.setSize(Math.max(320, Math.round(nw * gScale)), Math.max(180, Math.round(nh * gScale)));
      }
      this.volumetricDustPass?.setSize(nw, nh);
      this.bloomPass?.setSize(nw, nh);
    };
    if (typeof addEventListener === "function") {
      addEventListener("resize", this._onResize);
    }
  }
  get dom() {
    return this.renderer.domElement;
  }
  _initPostProcessing(w, h, tod, mobile) {
    const rt = new THREE4.WebGLRenderTarget(w, h, {
      type: THREE4.HalfFloatType,
      samples: this.isSoftware ? 0 : 4
    });
    this.composer = new EffectComposer2(this.renderer, rt);
    this.renderPass = new RenderPass2(this.scene, this.camera);
    this.composer.addPass(this.renderPass);
    const gScale = this.isSoftware || mobile ? 0.5 : 0.75;
    const gw = Math.max(320, Math.round(w * gScale));
    const gh = Math.max(180, Math.round(h * gScale));
    this.gtaoPass = new GTAOPass2(this.scene, this.camera, gw, gh);
    this.gtaoPass.output = GTAOPass2.OUTPUT.Default;
    this.gtaoPass.blendIntensity = 0.78;
    this.gtaoPass.updateGtaoMaterial({
      radius: 1.35,
      distanceExponent: 1.75,
      thickness: 1.3,
      scale: 1.15,
      samples: this.isSoftware ? 8 : 12,
      distanceFallOff: 0.85,
      screenSpaceRadius: false
    });
    this.gtaoPass.updatePdMaterial({
      lumaPhi: 10,
      depthPhi: 2.2,
      normalPhi: 3,
      radius: 4,
      radiusExponent: 1,
      rings: 2,
      samples: this.isSoftware ? 8 : 12
    });
    this.gtaoPass.enabled = !mobile;
    const origGtaoRender = this.gtaoPass.render.bind(this.gtaoPass);
    this.gtaoPass.render = (renderer, writeBuffer, readBuffer, deltaTime, maskActive) => {
      const hidden = [];
      this.scene.traverse((obj) => {
        if (!obj.visible)
          return;
        let skip = !!obj.userData?.noGtao || obj.isSprite;
        if (!skip && obj.isMesh) {
          const m = obj.material;
          if (Array.isArray(m)) {
            if (m.length > 0 && m.every((mm) => mm && mm.transparent))
              skip = true;
          } else if (m && m.transparent && !m.alphaTest) {
            skip = true;
          }
        }
        if (skip) {
          obj.visible = false;
          hidden.push(obj);
        }
      });
      try {
        origGtaoRender(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
      } finally {
        for (let i = 0;i < hidden.length; i++)
          hidden[i].visible = true;
      }
    };
    this.sceneDepthTexture = this.gtaoPass.depthTexture || null;
    this.composer.addPass(this.gtaoPass);
    this.volumetricDustPass = new VolumetricDustPass(this.camera, {
      width: w,
      height: h,
      scale: this.isSoftware || mobile ? 0.4 : 0.5
    });
    this.volumetricDustPass.setDepthTexture(this.sceneDepthTexture);
    this.composer.addPass(this.volumetricDustPass);
    const bloomCutoff = tod?.bloomCutoff ?? 1;
    this.bloomPass = new UnrealBloomPass2(new THREE4.Vector2(w, h), 0.16, 0.45, Math.max(1.15, bloomCutoff));
    this.composer.addPass(this.bloomPass);
    this.cinematicPass = new ShaderPass2(Fh5CinematicShader);
    if (tod?.filmic) {
      const f = tod.filmic;
      this.cinematicPass.uniforms.uShoulder.value = f.shoulderStrength ?? 0.9;
      this.cinematicPass.uniforms.uLinearStr.value = f.linearStrength ?? 0.038;
      this.cinematicPass.uniforms.uLinearAng.value = f.linearAngle ?? 0.634;
      this.cinematicPass.uniforms.uToeStr.value = f.toeStrength ?? 0.22;
      this.cinematicPass.uniforms.uToeNum.value = f.toeNumerator ?? 0.003;
      this.cinematicPass.uniforms.uToeDen.value = f.toeDenominator ?? 0.107;
      this.cinematicPass.uniforms.uWhitePt.value = f.white ?? 1;
      this.cinematicPass.uniforms.uFilmicExposure.value = f.exposure ?? 0.31;
    }
    this.composer.addPass(this.cinematicPass);
  }
  get gtaoEnabled() {
    return !!(this.gtaoPass && this.gtaoPass.enabled);
  }
  setGtaoEnabled(enabled) {
    if (this.gtaoPass)
      this.gtaoPass.enabled = !!enabled;
    this.volumetricDustPass?.setDepthTexture(this.gtaoEnabled ? this.sceneDepthTexture : null);
    return this.gtaoEnabled;
  }
  attachVolumetricVfx(vfx) {
    if (this.volumetricDustPass) {
      this.volumetricDustPass.setVfx(vfx);
      this.volumetricDustPass.setDepthTexture(this.gtaoEnabled ? this.sceneDepthTexture : null);
    }
  }
  _initLights() {
    this.hemi = new THREE4.HemisphereLight(8173823, 10049584, 0.56);
    this.scene.add(this.hemi);
    this.sun = new THREE4.DirectionalLight(16773332, 3.85);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(this.shadowSize, this.shadowSize);
    const r = this.shadowRadius;
    this.sun.shadow.camera.left = -r;
    this.sun.shadow.camera.right = r;
    this.sun.shadow.camera.top = r;
    this.sun.shadow.camera.bottom = -r;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = 480;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);
    this.fill = new THREE4.DirectionalLight(7315416, 0.34);
    this.fill.position.set(80, 50, 90);
    this.scene.add(this.fill);
    const haloTex = makeSunHaloTexture();
    if (haloTex) {
      const hMat = new THREE4.SpriteMaterial({
        map: haloTex,
        color: 16770232,
        transparent: true,
        opacity: 0.52,
        blending: THREE4.AdditiveBlending,
        depthWrite: false,
        fog: false
      });
      this.sunHalo = new THREE4.Sprite(hMat);
      this.sunHalo.scale.set(380, 380, 1);
      this.sunHalo.frustumCulled = false;
      this.scene.add(this.sunHalo);
    }
  }
  setLutTexture(tex, strength = 0.3) {
    if (!this.cinematicPass)
      return;
    if (tex) {
      tex.minFilter = THREE4.LinearFilter;
      tex.magFilter = THREE4.LinearFilter;
      tex.wrapS = THREE4.ClampToEdgeWrapping;
      tex.wrapT = THREE4.ClampToEdgeWrapping;
      tex.generateMipmaps = false;
      tex.colorSpace = THREE4.NoColorSpace;
      tex.needsUpdate = true;
      this.cinematicPass.uniforms.uLutTex.value = tex;
      this.cinematicPass.uniforms.uHasLut.value = 1;
      this.cinematicPass.uniforms.uLutStrength.value = strength;
    } else {
      this.cinematicPass.uniforms.uHasLut.value = 0;
    }
  }
  setMotionTelemetry({ speedFactor = 0, rewindFactor = 0, dt = 0.016 } = {}) {
    if (!this.cinematicPass)
      return;
    const u = this.cinematicPass.uniforms;
    u.uMotionBlur.value = Math.max(0, Math.min(1, speedFactor * 0.72));
    u.uChromatic.value = speedFactor * 0.0022;
    u.uSpeedLines.value = Math.max(0, Math.min(1, (speedFactor - 0.18) / 0.82));
    u.uRewind.value = Math.max(0, Math.min(1, rewindFactor));
    u.uTime.value = (u.uTime.value + dt) % 1000;
  }
  setWeatherEffects({ rainLens = 0, sandHaze = 0 } = {}) {
    if (!this.cinematicPass)
      return;
    this.cinematicPass.uniforms.uRainLens.value = Math.max(0, Math.min(1, rainLens));
    this.cinematicPass.uniforms.uSandHaze.value = Math.max(0, Math.min(1, sandHaze));
  }
  applyLightingPreset(preset = {}) {
    const sunDir = preset.sunDirection || [-0.46, -0.72, -0.52];
    this.sunDir.set(sunDir[0], sunDir[1], sunDir[2]).normalize();
    if (this.sunDir.y > -0.1)
      this.sunDir.y = -0.22;
    this.sunDir.normalize();
    this.sun.color.set(preset.sunColor ?? 16773332);
    this.sun.intensity = preset.sunIntensity ?? 3.85;
    this.hemi.color.set(preset.hemiSky ?? 8173823);
    this.hemi.groundColor.set(preset.hemiGround ?? 10049584);
    this.hemi.intensity = preset.hemiIntensity ?? 0.56;
    this.fill.color.set(preset.fillColor ?? 7315416);
    this.fill.intensity = preset.fillIntensity ?? 0.34;
    const au = this.atmosphereUniforms;
    const a = preset.atmosphere || {};
    au.uAtmSunDir.value.copy(this.sunDir).negate().normalize();
    au.uAtmRayleighColor.value.set(a.rayleighColor ?? preset.atmRayleighColor ?? 10139862);
    au.uAtmMieColor.value.set(a.mieColor ?? preset.atmMieColor ?? 16768422);
    au.uAtmDustColor.value.set(a.dustColor ?? preset.atmDustColor ?? preset.fogColor ?? 13677202);
    au.uAtmDensity.value = a.density ?? preset.atmDensity ?? preset.fogDensity ?? 0.00054;
    au.uAtmHeightFalloff.value = a.heightFalloff ?? preset.atmHeightFalloff ?? 0.0095;
    au.uAtmBaseHeight.value = a.baseHeight ?? preset.atmBaseHeight ?? 82;
    au.uAtmMieStrength.value = a.mieStrength ?? preset.atmMieStrength ?? 0.44;
    if (this.cinematicPass) {
      this.cinematicPass.uniforms.uExposure.value = preset.exposure ?? 1.04;
      this.cinematicPass.uniforms.uVignettePower.value = preset.vignettePower ?? 0.18;
      this.cinematicPass.uniforms.uSunColor.value.set(preset.sunHaloColor ?? preset.sunColor ?? 16765590);
      if (preset.lutStrength !== undefined) {
        this.cinematicPass.uniforms.uLutStrength.value = preset.lutStrength;
      }
    }
    if (this.bloomPass) {
      this.bloomPass.strength = preset.bloomStrength ?? 0.16;
      this.bloomPass.threshold = preset.bloomThreshold ?? 1.24;
      this.bloomPass.radius = preset.bloomRadius ?? 0.45;
    }
    if (this.sunHalo) {
      this.sunHalo.material.color.set(preset.sunHaloColor ?? preset.sunColor ?? 16770232);
      this.sunHalo.material.opacity = preset.sunHaloOpacity ?? 0.52;
      const hs = preset.sunHaloSize ?? 380;
      this.sunHalo.scale.set(hs, hs, 1);
    }
    const fogColor = new THREE4.Color(preset.fogColor ?? 13678748);
    this.scene.fog = new THREE4.FogExp2(fogColor, (preset.fogDensity ?? 0.00052) * 0.85);
    if (!this._skyTex)
      this.applyProceduralSky(preset, fogColor);
  }
  applyProceduralSky(preset = {}, fogColor = new THREE4.Color(preset.fogColor ?? 13678748)) {
    const a = preset.atmosphere || {};
    const lin = (c) => [c.r, c.g, c.b];
    const rayleigh = new THREE4.Color(a.rayleighColor ?? preset.atmRayleighColor ?? 10139862);
    const mie = new THREE4.Color(a.mieColor ?? preset.atmMieColor ?? 16768422);
    const sunLow = 1 - Math.min(1, Math.abs(this.sunDir.y) / 0.72);
    const mode = preset.weatherMode || "clear";
    const clouds = mode === "rain" ? { coverage: 0.88, color: lin(fogColor.clone().multiplyScalar(0.55)), scale: 1, seed: 5.3 } : mode === "sandstorm" ? { coverage: 0.8, color: lin(fogColor.clone().lerp(mie, 0.25).multiplyScalar(0.9)), scale: 0.9, seed: 2.6 } : { coverage: 0.48, color: lin(fogColor.clone().lerp(new THREE4.Color(1, 1, 1), 0.35)), scale: 1.3, seed: 1.9 };
    const sky = {
      zenith: lin(rayleigh.clone().multiplyScalar(mode === "clear" ? 0.5 : 0.7)),
      horizon: lin(fogColor),
      ground: lin(fogColor.clone().multiplyScalar(0.32)),
      glow: { color: lin(mie), intensity: 0.22 + 0.7 * sunLow, height: 0.14 + 0.08 * sunLow },
      clouds,
      ...preset.sky || {}
    };
    const tex = bakeGradientSkyTexture(sky, { width: this.mobile ? 128 : 256, height: this.mobile ? 64 : 128 });
    this._envTarget?.dispose();
    this._proceduralSkyTex?.dispose();
    this._proceduralSkyTex = tex;
    this._envTarget = this._pmrem.fromEquirectangular(tex);
    this.scene.background = tex;
    this.scene.environment = this._envTarget.texture;
    if ("environmentIntensity" in this.scene)
      this.scene.environmentIntensity = preset.envIntensity ?? 0.86;
    if ("backgroundIntensity" in this.scene)
      this.scene.backgroundIntensity = preset.backgroundIntensity ?? 1;
    return tex;
  }
  loadEquirectSkybox(url, opts = {}) {
    return this.loadEquirectangularSky(url, opts);
  }
  loadEquirectangularSky(url, { envIntensity = 0.92, backgroundIntensity = 1 } = {}) {
    return new Promise((resolve, reject) => {
      const loader = new THREE4.TextureLoader;
      loader.load(url, (tex) => {
        tex.mapping = THREE4.EquirectangularReflectionMapping;
        tex.colorSpace = THREE4.SRGBColorSpace;
        tex.needsUpdate = true;
        this._envTarget?.dispose();
        this._skyTex?.dispose();
        this._proceduralSkyTex?.dispose();
        this._proceduralSkyTex = null;
        this._skyTex = tex;
        this._envTarget = this._pmrem.fromEquirectangular(tex);
        this.scene.background = tex;
        this.scene.environment = this._envTarget.texture;
        if ("environmentIntensity" in this.scene)
          this.scene.environmentIntensity = envIntensity;
        if ("backgroundIntensity" in this.scene)
          this.scene.backgroundIntensity = backgroundIntensity;
        resolve(tex);
      }, undefined, reject);
    });
  }
  followSun(focus) {
    if (!this.sun || !focus)
      return;
    const snap = this.shadowRadius * 2 / this.shadowSize;
    const fx = Math.round(focus.x / snap) * snap;
    const fy = Math.round(focus.y / snap) * snap;
    const fz = Math.round(focus.z / snap) * snap;
    this.sun.target.position.set(fx, fy, fz);
    this.sun.position.set(fx, fy, fz).addScaledVector(this.sunDir, -180);
    if (this.sunHalo) {
      this.sunHalo.position.copy(this.camera.position).addScaledVector(this.sunDir, -1800);
    }
    if (this.cinematicPass) {
      this.camera.getWorldDirection(_camFwd);
      const toSunX = -this.sunDir.x;
      const toSunY = -this.sunDir.y;
      const toSunZ = -this.sunDir.z;
      const facing = Math.max(0, _camFwd.x * toSunX + _camFwd.y * toSunY + _camFwd.z * toSunZ);
      _sunNdc.copy(this.camera.position).addScaledVector(this.sunDir, -1800).project(this.camera);
      this.cinematicPass.uniforms.uSunScreenPos.value.set(_sunNdc.x * 0.5 + 0.5, _sunNdc.y * 0.5 + 0.5);
      this.cinematicPass.uniforms.uSunVisibility.value = Math.pow(facing, 2.4);
    }
  }
  render() {
    if (this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }
  getDrawingBufferSize(target) {
    return this.renderer.getDrawingBufferSize(target);
  }
  dispose() {
    if (typeof removeEventListener === "function")
      removeEventListener("resize", this._onResize);
    this.volumetricDustPass?.dispose?.();
    this.gtaoPass?.dispose?.();
    this.composer?.dispose();
    this._envTarget?.dispose();
    this._skyTex?.dispose();
    this._proceduralSkyTex?.dispose();
    this._pmrem?.dispose();
    this.renderer.dispose();
  }
}
// packages/vehicle-3d/TerrainSurface.js
import * as THREE5 from "three";
var SURFACE_PROFILES = {
  dirt: {
    id: "dirt",
    fh5Name: "Dirt_General",
    label: "Packed Dirt",
    frictionScale: 0.95,
    rearGripMultiplier: 0.93,
    handbrakeGripMultiplier: 0.5,
    chaseCamSpringMultiplier: 0.8,
    offroadDryPeakSA: 12,
    tcStabilitySpeedMul: 0.667,
    linearDrag: 0.03,
    bumpAmp: 0.03,
    bumpFreq: 1,
    rumble: 0.006,
    dustColor: 13208150,
    dustRate: 1,
    dustBuildTimeSec: 60,
    mudBuildTimeSec: 45
  },
  gravel: {
    id: "gravel",
    fh5Name: "Dirt_Gravel",
    label: "Loose Gravel",
    frictionScale: 0.95,
    rearGripMultiplier: 0.95,
    handbrakeGripMultiplier: 0.5,
    chaseCamSpringMultiplier: 0.8,
    offroadDryPeakSA: 12,
    tcStabilitySpeedMul: 0.667,
    linearDrag: 0.03,
    bumpAmp: 0.03,
    bumpFreq: 1,
    rumble: 0.006,
    dustColor: 12297351,
    dustRate: 1.15,
    dustBuildTimeSec: 60,
    mudBuildTimeSec: 60
  },
  sand: {
    id: "sand",
    fh5Name: "Sand_Compact",
    label: "Baja Sand",
    frictionScale: 0.85,
    rearGripMultiplier: 0.97,
    handbrakeGripMultiplier: 0.5,
    chaseCamSpringMultiplier: 0.8,
    offroadDryPeakSA: 12,
    tcStabilitySpeedMul: 0.667,
    linearDrag: 0.03,
    bumpAmp: 0.04,
    bumpFreq: 0.12,
    rumble: 0.006,
    dustColor: 14267260,
    dustRate: 1.35,
    dustBuildTimeSec: 60,
    mudBuildTimeSec: 15
  },
  water: {
    id: "water",
    fh5Name: "UnderWater",
    label: "Canyon Creek",
    frictionScale: 0.9,
    rearGripMultiplier: 0.95,
    handbrakeGripMultiplier: 0.5,
    chaseCamSpringMultiplier: 0.8,
    offroadDryPeakSA: 12,
    tcStabilitySpeedMul: 0.667,
    linearDrag: 0.055,
    bumpAmp: 0.05,
    bumpFreq: 0.6,
    rumble: 0.006,
    dustColor: 15661567,
    dustRate: 1.85,
    dustBuildTimeSec: -30,
    mudBuildTimeSec: 60
  },
  offtrack: {
    id: "offtrack",
    fh5Name: "Sand_Dry",
    label: "Desert Scrub",
    frictionScale: 0.83,
    rearGripMultiplier: 0.97,
    handbrakeGripMultiplier: 0.5,
    chaseCamSpringMultiplier: 0.8,
    offroadDryPeakSA: 19,
    tcStabilitySpeedMul: 0.667,
    linearDrag: 0.042,
    bumpAmp: 0.04,
    bumpFreq: 0.4,
    rumble: 0.006,
    dustColor: 12753000,
    dustRate: 1.25,
    dustBuildTimeSec: 120,
    mudBuildTimeSec: 15
  }
};
function applyFh5SurfaceTable(fh5Surfaces) {
  if (!fh5Surfaces)
    return;
  for (const [key, src] of Object.entries(fh5Surfaces)) {
    if (!SURFACE_PROFILES[key])
      continue;
    const dst = SURFACE_PROFILES[key];
    dst.fh5Name = src.fh5Name ?? dst.fh5Name;
    dst.frictionScale = src.frictionScale ?? dst.frictionScale;
    dst.rearGripMultiplier = src.rearGripMultiplier ?? dst.rearGripMultiplier;
    dst.handbrakeGripMultiplier = src.handbrakeGripMultiplier ?? dst.handbrakeGripMultiplier;
    dst.chaseCamSpringMultiplier = src.chaseCamSpringMultiplier ?? dst.chaseCamSpringMultiplier;
    dst.offroadDryPeakSA = src.offroadDryPeakSA ?? dst.offroadDryPeakSA;
    dst.tcStabilitySpeedMul = src.tcStabilitySpeedMul ?? dst.tcStabilitySpeedMul;
    dst.linearDrag = src.linearDrag ?? dst.linearDrag;
    dst.bumpAmp = src.bumpScale ?? dst.bumpAmp;
    dst.bumpFreq = src.bumpFrequency ?? dst.bumpFreq;
    dst.rumble = src.rumble ?? dst.rumble;
    dst.dustBuildTimeSec = src.dustBuildTimeSec ?? dst.dustBuildTimeSec;
    dst.mudBuildTimeSec = src.mudBuildTimeSec ?? dst.mudBuildTimeSec;
  }
}
function hash2(ix, iz) {
  let n = ix * 374761393 + iz * 668265263 | 0;
  n = (n ^ n >> 13) * 1274126177;
  return ((n ^ n >> 16) >>> 0) / 4294967295;
}
function valueNoise2D(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a + (a - b - c + d) * ux) * uz;
}
function fbm2D(x, z, octaves = 3) {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0;i < octaves; i++) {
    sum += (valueNoise2D(x * freq, z * freq) * 2 - 1) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return sum / norm;
}
function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

class TerrainSurface {
  constructor(trackData, { heightmapFloat32 = null, fh5Surfaces = null } = {}) {
    if (fh5Surfaces)
      applyFh5SurfaceTable(fh5Surfaces);
    this.trackData = trackData;
    this.roadWidth = trackData.roadWidth ?? 18;
    this.halfWidth = this.roadWidth * 0.5;
    this.obstacles = [];
    this.hmData = heightmapFloat32 || null;
    this.hmMeta = trackData.heightmap || null;
    const wps = trackData.waypoints || [];
    const nWps = wps.length;
    const splinePts = wps.map((p) => new THREE5.Vector3(p.x, p.y, p.z));
    this.curve = new THREE5.CatmullRomCurve3(splinePts, true, "centripetal", 0.5);
    this.totalLength = this.curve.getLength();
    const sampleCount = Math.max(480, Math.min(1200, Math.round(this.totalLength / 4.2)));
    this.sampleCount = sampleCount;
    this.samples = [];
    const pts = this.curve.getSpacedPoints(sampleCount);
    for (let i = 0;i < sampleCount; i++) {
      const u = i / sampleCount;
      const p = pts[i];
      const pPrev = pts[(i - 1 + sampleCount) % sampleCount];
      const pNext = pts[(i + 1) % sampleCount];
      let tx = pNext.x - pPrev.x;
      let tz = pNext.z - pPrev.z;
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
      const wpIdx = Math.floor(u * nWps) % nWps;
      const wp = wps[wpIdx] || {};
      const surf = wp.surface || "dirt";
      this.samples.push({
        i,
        u,
        s: u * this.totalLength,
        x: p.x,
        y: p.y,
        z: p.z,
        tx,
        tz,
        rx: -tz,
        rz: tx,
        surface: surf,
        widthMul: wp.widthMul ?? 1,
        bank: 0
      });
    }
    for (let i = 0;i < sampleCount; i++) {
      const a = this.samples[(i - 4 + sampleCount) % sampleCount];
      const b = this.samples[i];
      const c = this.samples[(i + 4) % sampleCount];
      const cross = a.tx * c.tz - a.tz * c.tx;
      b.curvature = cross;
    }
    if (this.hmMeta) {
      this.bounds = {
        minX: this.hmMeta.minX,
        maxX: this.hmMeta.maxX,
        minZ: this.hmMeta.minZ,
        maxZ: this.hmMeta.maxZ
      };
    } else {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const s of this.samples) {
        if (s.x < minX)
          minX = s.x;
        if (s.x > maxX)
          maxX = s.x;
        if (s.z < minZ)
          minZ = s.z;
        if (s.z > maxZ)
          maxZ = s.z;
      }
      this.bounds = { minX: minX - 240, maxX: maxX + 240, minZ: minZ - 240, maxZ: maxZ + 240 };
    }
    this.cellSize = 28;
    this.grid = new Map;
    for (let i = 0;i < sampleCount; i++) {
      const s = this.samples[i];
      const cx = Math.floor(s.x / this.cellSize);
      const cz = Math.floor(s.z / this.cellSize);
      const key = `${cx},${cz}`;
      let list = this.grid.get(key);
      if (!list) {
        list = [];
        this.grid.set(key, list);
      }
      list.push(i);
    }
    this.waterZones = [];
    let curWater = null;
    for (const s of this.samples) {
      if (s.surface === "water") {
        if (!curWater) {
          curWater = [];
          this.waterZones.push(curWater);
        }
        curWater.push(s);
      } else {
        curWater = null;
      }
    }
  }
  sampleRealHeightmap(x, z) {
    if (!this.hmData || !this.hmMeta)
      return null;
    const { gridSize, minX, maxX, minZ, maxZ } = this.hmMeta;
    const nx = Math.max(0, Math.min(gridSize - 1.0001, (x - minX) / (maxX - minX) * (gridSize - 1)));
    const nz = Math.max(0, Math.min(gridSize - 1.0001, (z - minZ) / (maxZ - minZ) * (gridSize - 1)));
    const i0 = Math.floor(nx);
    const j0 = Math.floor(nz);
    const fx = nx - i0;
    const fz = nz - j0;
    const row0 = j0 * gridSize;
    const row1 = (j0 + 1) * gridSize;
    const h00 = this.hmData[row0 + i0];
    const h10 = this.hmData[row0 + i0 + 1];
    const h01 = this.hmData[row1 + i0];
    const h11 = this.hmData[row1 + i0 + 1];
    return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
  }
  clearObstacles() {
    this.obstacles.length = 0;
  }
  addObstacle(x, z, radius) {
    this.obstacles.push({ x, z, radius });
  }
  closestTrackPoint(x, z, searchRadiusCells = 2) {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    let bestIdx = -1;
    let bestDistSq = Infinity;
    for (let dz2 = -searchRadiusCells;dz2 <= searchRadiusCells; dz2++) {
      for (let dx2 = -searchRadiusCells;dx2 <= searchRadiusCells; dx2++) {
        const list = this.grid.get(`${cx + dx2},${cz + dz2}`);
        if (!list)
          continue;
        for (let k = 0;k < list.length; k++) {
          const idx = list[k];
          const sp2 = this.samples[idx];
          const ddx = x - sp2.x;
          const ddz = z - sp2.z;
          const d2 = ddx * ddx + ddz * ddz;
          if (d2 < bestDistSq) {
            bestDistSq = d2;
            bestIdx = idx;
          }
        }
      }
    }
    if (bestIdx < 0) {
      for (let i = 0;i < this.sampleCount; i += 3) {
        const sp2 = this.samples[i];
        const ddx = x - sp2.x;
        const ddz = z - sp2.z;
        const d2 = ddx * ddx + ddz * ddz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = i;
        }
      }
      const center = bestIdx;
      for (let off = -3;off <= 3; off++) {
        const idx = (center + off + this.sampleCount) % this.sampleCount;
        const sp2 = this.samples[idx];
        const d2 = (x - sp2.x) ** 2 + (z - sp2.z) ** 2;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = idx;
        }
      }
    }
    const sp = this.samples[bestIdx];
    const spNext = this.samples[(bestIdx + 1) % this.sampleCount];
    const vx = spNext.x - sp.x;
    const vz = spNext.z - sp.z;
    const segLenSq = vx * vx + vz * vz || 1;
    const proj = Math.max(0, Math.min(1, ((x - sp.x) * vx + (z - sp.z) * vz) / segLenSq));
    const px = sp.x + vx * proj;
    const py = sp.y + (spNext.y - sp.y) * proj;
    const pz = sp.z + vz * proj;
    const tx = sp.tx + (spNext.tx - sp.tx) * proj;
    const tz = sp.tz + (spNext.tz - sp.tz) * proj;
    const tl = Math.hypot(tx, tz) || 1;
    const rx = -tz / tl;
    const rz = tx / tl;
    const dx = x - px;
    const dz = z - pz;
    const lateral = dx * rx + dz * rz;
    const dist = Math.hypot(dx, dz);
    return {
      index: bestIdx,
      sample: sp,
      s: sp.s + proj * (this.totalLength / this.sampleCount),
      u: (sp.i + proj) / this.sampleCount,
      x: px,
      y: py,
      z: pz,
      tx: tx / tl,
      tz: tz / tl,
      rx,
      rz,
      lateral,
      dist,
      surface: sp.surface,
      widthMul: sp.widthMul + (spNext.widthMul - sp.widthMul) * proj
    };
  }
  sampleAt(x, z) {
    const c = this.closestTrackPoint(x, z, 2);
    const hw = this.halfWidth * c.widthMul;
    const d = c.dist;
    const realY = this.sampleRealHeightmap(x, z);
    let y;
    if (realY !== null) {
      const offBlend = smoothstep(hw * 0.85, hw + 18, d);
      y = c.y * (1 - offBlend) + realY * offBlend;
    } else {
      y = c.y;
    }
    const onRoad = d <= hw * 1.15;
    const surfKey = onRoad ? c.surface : "offtrack";
    const profile = SURFACE_PROFILES[surfKey] || SURFACE_PROFILES.dirt;
    if (onRoad) {
      if (c.surface === "water") {
        y -= 0.28 * (1 - smoothstep(hw * 0.65, hw + 6, d));
      }
      const freq = profile.bumpFreq * 0.35;
      y += (valueNoise2D(x * freq, z * freq) * 2 - 1) * profile.bumpAmp;
    }
    return {
      y,
      surface: profile,
      trackDist: d,
      roadHalfWidth: hw,
      trackPoint: c,
      onRoad
    };
  }
  normalAt(x, z, out = new THREE5.Vector3) {
    const eps = 0.85;
    const hL = this.sampleAt(x - eps, z).y;
    const hR = this.sampleAt(x + eps, z).y;
    const hD = this.sampleAt(x, z - eps).y;
    const hU = this.sampleAt(x, z + eps).y;
    return out.set(hL - hR, 2 * eps, hD - hU).normalize();
  }
  pointAtDistance(dist) {
    const len = this.totalLength;
    const wrapped = (dist % len + len) % len;
    const u = wrapped / len;
    const fIdx = u * this.sampleCount;
    const i0 = Math.floor(fIdx) % this.sampleCount;
    const i1 = (i0 + 1) % this.sampleCount;
    const t = fIdx - Math.floor(fIdx);
    const a = this.samples[i0];
    const b = this.samples[i1];
    const x = a.x + (b.x - a.x) * t;
    const z = a.z + (b.z - a.z) * t;
    const info = this.sampleAt(x, z);
    const tx = a.tx + (b.tx - a.tx) * t;
    const tz = a.tz + (b.tz - a.tz) * t;
    const tl = Math.hypot(tx, tz) || 1;
    return {
      x,
      y: info.y,
      z,
      tx: tx / tl,
      tz: tz / tl,
      rx: -tz / tl,
      rz: tx / tl,
      yaw: Math.atan2(tx / tl, tz / tl),
      surface: info.surface
    };
  }
  _createSplatMaterial(terrainPbr, {
    polygonOffset = false,
    polygonOffsetFactor = 0,
    isRoadRibbon = false,
    atmosphereUniforms = null
  } = {}) {
    const prepTex = (t, isColor) => {
      if (!t)
        return null;
      t.wrapS = THREE5.RepeatWrapping;
      t.wrapT = THREE5.RepeatWrapping;
      t.colorSpace = isColor ? THREE5.SRGBColorSpace : THREE5.NoColorSpace;
      t.anisotropy = 8;
      return t;
    };
    const dirtDiff = prepTex(terrainPbr.dirtDiff, true);
    const dirtNrml = prepTex(terrainPbr.dirtNrml, false);
    const sandDiff = prepTex(terrainPbr.sandDiff, true);
    const sandNrml = prepTex(terrainPbr.sandNrml, false);
    const desertDiff = prepTex(terrainPbr.desertDiff, true);
    const desertNrml = prepTex(terrainPbr.desertNrml, false);
    const rockDiff = prepTex(terrainPbr.rockDiff, true);
    const rockNrml = prepTex(terrainPbr.rockNrml, false);
    const bajaRoadNrml = isRoadRibbon ? prepTex(terrainPbr.bajaRoadNrml, false) : null;
    const mat = new THREE5.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.03,
      polygonOffset,
      polygonOffsetFactor,
      polygonOffsetUnits: polygonOffset ? -1 : 0
    });
    mat.customProgramCacheKey = () => `fh5_splat_${isRoadRibbon ? "road" : "terr"}_${bajaRoadNrml ? 1 : 0}`;
    const atm = atmosphereUniforms || {
      uAtmSunDir: { value: new THREE5.Vector3(0.46, 0.72, 0.52).normalize() },
      uAtmRayleighColor: { value: new THREE5.Color(10139862) },
      uAtmMieColor: { value: new THREE5.Color(16768422) },
      uAtmDustColor: { value: new THREE5.Color(13677202) },
      uAtmDensity: { value: 0.00054 },
      uAtmHeightFalloff: { value: 0.0095 },
      uAtmBaseHeight: { value: 68 },
      uAtmMieStrength: { value: 0.44 }
    };
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uDirtDiff = { value: dirtDiff };
      shader.uniforms.uDirtNrml = { value: dirtNrml };
      shader.uniforms.uSandDiff = { value: sandDiff };
      shader.uniforms.uSandNrml = { value: sandNrml };
      shader.uniforms.uDesertDiff = { value: desertDiff };
      shader.uniforms.uDesertNrml = { value: desertNrml };
      shader.uniforms.uRockDiff = { value: rockDiff };
      shader.uniforms.uRockNrml = { value: rockNrml };
      shader.uniforms.uBajaRoadNrml = { value: bajaRoadNrml || dirtNrml };
      shader.uniforms.uHasRoadNrml = { value: bajaRoadNrml ? 1 : 0 };
      Object.assign(shader.uniforms, atm);
      shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
          attribute vec4 aSplat;
          ${isRoadRibbon ? `attribute vec2 aRoadUv;
attribute vec2 aRoadTan;
varying vec2 vRoadUv;
varying vec2 vRoadTan;` : ""}
          varying vec4 vSplat;
          varying vec3 vWorldPos;
          varying vec3 vWorldNormal;`).replace("#include <begin_vertex>", `#include <begin_vertex>
          vSplat = aSplat;
          ${isRoadRibbon ? `vRoadUv = aRoadUv;
vRoadTan = aRoadTan;` : ""}
          vec4 wp4 = modelMatrix * vec4(transformed, 1.0);
          vWorldPos = wp4.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`);
      shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>
          uniform sampler2D uDirtDiff;
          uniform sampler2D uDirtNrml;
          uniform sampler2D uSandDiff;
          uniform sampler2D uSandNrml;
          uniform sampler2D uDesertDiff;
          uniform sampler2D uDesertNrml;
          uniform sampler2D uRockDiff;
          uniform sampler2D uRockNrml;
          uniform sampler2D uBajaRoadNrml;
          uniform float uHasRoadNrml;
          uniform vec3 uAtmSunDir;
          uniform vec3 uAtmRayleighColor;
          uniform vec3 uAtmMieColor;
          uniform vec3 uAtmDustColor;
          uniform float uAtmDensity;
          uniform float uAtmHeightFalloff;
          uniform float uAtmBaseHeight;
          uniform float uAtmMieStrength;
          ${isRoadRibbon ? `varying vec2 vRoadUv;
varying vec2 vRoadTan;` : ""}
          varying vec4 vSplat;
          varying vec3 vWorldPos;
          varying vec3 vWorldNormal;

          vec3 sampleAntiTileColor(sampler2D tex, vec2 uv, float farMix) {
            vec3 cNear = texture2D(tex, uv).rgb;
            vec2 uvFar = mat2(0.866, -0.5, 0.5, 0.866) * (uv * 0.24) + vec2(0.37, 0.71);
            vec3 cFar = texture2D(tex, uvFar).rgb;
            return mix(cNear, cFar, farMix);
          }

          vec3 sampleAntiTileNormal(sampler2D tex, vec2 uv, float farMix) {
            vec3 n1 = texture2D(tex, uv).xyz * 2.0 - 1.0;
            vec2 uvFar = mat2(0.866, -0.5, 0.5, 0.866) * (uv * 0.24) + vec2(0.37, 0.71);
            vec3 n2 = texture2D(tex, uvFar).xyz * 2.0 - 1.0;
            return normalize(mix(n1, n2, farMix * 0.65));
          }`).replace("#include <map_fragment>", `#include <map_fragment>
          {
            float camDist = length(vWorldPos - cameraPosition);
            float farMix = smoothstep(26.0, 150.0, camDist) * 0.58;
            vec2 uvRoad = vWorldPos.xz * 0.145;
            vec2 uvSand = vWorldPos.xz * 0.105;
            vec2 uvDesert = vWorldPos.xz * 0.088;
            vec2 uvRock = vWorldPos.xz * 0.055;

            vec3 cDirt = sampleAntiTileColor(uDirtDiff, uvRoad, farMix);
            vec3 cSand = sampleAntiTileColor(uSandDiff, uvSand, farMix);
            vec3 cDesert = sampleAntiTileColor(uDesertDiff, uvDesert, farMix);
            vec3 cRock = sampleAntiTileColor(uRockDiff, uvRock, farMix);

            float slopeMask = smoothstep(0.955, 0.82, vWorldNormal.y);
            float w0 = vSplat.x * (1.0 - slopeMask * 0.72);
            float w1 = vSplat.y * (1.0 - slopeMask * 0.72);
            float w2 = vSplat.z * (1.0 - slopeMask * 0.78);
            float w3 = slopeMask * 1.35 + 0.02;

            float h0 = dot(cDirt, vec3(0.35, 0.45, 0.20)) + w0;
            float h1 = dot(cSand, vec3(0.35, 0.45, 0.20)) + w1;
            float h2 = dot(cDesert, vec3(0.35, 0.45, 0.20)) + w2;
            float h3 = dot(cRock, vec3(0.35, 0.45, 0.20)) + w3;
            float hMax = max(max(h0, h1), max(h2, h3)) - 0.16;

            float b0 = max(h0 - hMax, 0.0) * step(0.001, w0);
            float b1 = max(h1 - hMax, 0.0) * step(0.001, w1);
            float b2 = max(h2 - hMax, 0.0) * step(0.001, w2);
            float b3 = max(h3 - hMax, 0.0);
            float bSum = max(b0 + b1 + b2 + b3, 0.0001);
            b0 /= bSum; b1 /= bSum; b2 /= bSum; b3 /= bSum;

            vec3 splatAlbedo = cDirt * b0 + cSand * b1 + cDesert * b2 + cRock * b3;
            vec3 tinted = splatAlbedo * mix(vec3(1.0), diffuseColor.rgb * 1.12, 0.70);
            ${isRoadRibbon ? `
            // Darken compacted dual wheel-rut corridors & subtle rut crevice AO using real baja_road_nrml!
            if (uHasRoadNrml > 0.5) {
              float edgeMask = 1.0 - smoothstep(0.76, 1.0, abs(vRoadUv.x * 2.0 - 1.0));
              vec3 rN = texture2D(uBajaRoadNrml, vec2(vRoadUv.x * 2.2, vRoadUv.y)).xyz * 2.0 - 1.0;
              float rutCrevice = clamp(1.0 - abs(rN.x) * 0.42 - abs(rN.y) * 0.22, 0.76, 1.05);
              tinted *= mix(1.0, rutCrevice, edgeMask * 0.85);
            }` : ""}
            tinted *= mix(1.0, 0.46, vSplat.w);
            diffuseColor.rgb = tinted;
          }`).replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
          roughnessFactor = mix(0.92, 0.20, vSplat.w);`).replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
          {
            float camDist = length(vWorldPos - cameraPosition);
            float farMix = smoothstep(26.0, 150.0, camDist) * 0.58;
            float nStrength = (1.0 - smoothstep(105.0, 290.0, camDist)) * 0.78;
            if (nStrength > 0.01) {
              vec3 nDirt = sampleAntiTileNormal(uDirtNrml, vWorldPos.xz * 0.145, farMix);
              vec3 nSand = sampleAntiTileNormal(uSandNrml, vWorldPos.xz * 0.105, farMix);
              vec3 nDesert = sampleAntiTileNormal(uDesertNrml, vWorldPos.xz * 0.088, farMix);
              vec3 nRock = sampleAntiTileNormal(uRockNrml, vWorldPos.xz * 0.055, farMix);
              float slopeMask = smoothstep(0.955, 0.82, vWorldNormal.y);
              vec3 nBlend = normalize(
                nDirt * (vSplat.x + 0.01) +
                nSand * vSplat.y +
                nDesert * vSplat.z +
                nRock * (slopeMask * 1.5 + 0.05)
              );
              vec2 perturbXZ = vec2(nBlend.x, nBlend.y) * nStrength;
              ${isRoadRibbon ? `
              // Real FH5 road_sde_bajacircuit_modulate_xsummerx_nrml aligned strictly to road tangent & cross-axis!
              if (uHasRoadNrml > 0.5) {
                float edgeMask = 1.0 - smoothstep(0.75, 1.0, abs(vRoadUv.x * 2.0 - 1.0));
                float rutDistFade = (1.0 - smoothstep(75.0, 220.0, camDist)) * edgeMask;
                vec3 rN = texture2D(uBajaRoadNrml, vec2(vRoadUv.x * 2.2, vRoadUv.y)).xyz * 2.0 - 1.0;
                vec2 rTan = normalize(vRoadTan + vec2(1e-5, 0.0));
                vec2 rRight = vec2(-rTan.y, rTan.x);
                perturbXZ += (rRight * rN.x * 1.35 + rTan * rN.y * 0.95) * (rutDistFade * 0.92);
              }` : ""}
              vec3 worldPerturb = normalize(vec3(
                vWorldNormal.x + perturbXZ.x,
                vWorldNormal.y,
                vWorldNormal.z + perturbXZ.y
              ));
              normal = normalize((viewMatrix * vec4(worldPerturb, 0.0)).xyz);
            }
          }`).replace("#include <fog_fragment>", `{
            vec3 viewVec = vWorldPos - cameraPosition;
            float viewDist = length(viewVec);
            vec3 viewDir = viewVec / max(viewDist, 0.001);
            float hFactor = exp(-max(0.0, vWorldPos.y - uAtmBaseHeight) * uAtmHeightFalloff);
            float optDepth = viewDist * uAtmDensity * (0.54 + 0.68 * hFactor);
            float fogAmt = clamp(1.0 - exp(-optDepth * optDepth * 0.42 - optDepth * 0.72), 0.0, 0.94);
            float sunCos = max(0.0, dot(viewDir, uAtmSunDir));
            float mie = pow(sunCos, 5.0) * uAtmMieStrength + pow(sunCos, 24.0) * (uAtmMieStrength * 0.65);
            vec3 baseAtm = mix(uAtmRayleighColor, uAtmDustColor, 0.32 + 0.58 * hFactor);
            vec3 scatterCol = baseAtm + uAtmMieColor * mie;
            gl_FragColor.rgb = mix(gl_FragColor.rgb, scatterCol, fogAmt);
          }`);
    };
    return mat;
  }
  _colorAndSplatAt(x, z, info, tmpColor) {
    const cRoadDirt = new THREE5.Color(12942160);
    const cRoadTrack = new THREE5.Color(9195824);
    const cRoadSand = new THREE5.Color(15057032);
    const cRoadGravel = new THREE5.Color(12100748);
    const cWaterBed = new THREE5.Color(5391672);
    const cDesert = new THREE5.Color(14464130);
    const cMesaRock = new THREE5.Color(10116414);
    const cScrub = new THREE5.Color(8948562);
    const d = info.trackDist;
    const hw = info.roadHalfWidth;
    const n1 = fbm2D(x * 0.018, z * 0.018, 3) * 0.5 + 0.5;
    const n2 = valueNoise2D(x * 0.09, z * 0.09);
    let sDirt = 0, sSand = 0, sDesert = 0, sWet = 0;
    if (d < hw + 10) {
      const roadBlend = 1 - smoothstep(hw * 0.85, hw + 10, d);
      const surfId = info.trackPoint.surface;
      if (surfId === "sand") {
        tmpColor.copy(cRoadSand).lerp(cRoadDirt, 0.16 * n2);
        sSand = roadBlend;
        sDirt = 0.18 * roadBlend;
        sDesert = 1 - roadBlend;
      } else if (surfId === "gravel") {
        tmpColor.copy(cRoadGravel).lerp(cRoadDirt, 0.3 * n2);
        sDirt = 0.72 * roadBlend;
        sDesert = 1 - roadBlend + 0.28 * roadBlend;
      } else if (surfId === "water") {
        tmpColor.copy(cWaterBed).lerp(cRoadDirt, 0.22 * n2);
        sDirt = 0.65;
        sDesert = 0.35;
        sWet = 1 - smoothstep(hw * 0.72, hw + 11, d);
      } else {
        const rut = Math.exp(-((Math.abs(Math.abs(info.trackPoint.lateral) - 2.3) / 1.8) ** 2));
        tmpColor.copy(cRoadDirt).lerp(cRoadTrack, 0.38 * rut + 0.16 * n2);
        sDirt = roadBlend;
        sDesert = 1 - roadBlend;
      }
      const edge = smoothstep(hw * 0.82, hw + 10, d);
      tmpColor.lerp(cDesert, edge * 0.85);
    } else {
      tmpColor.copy(cDesert);
      tmpColor.lerp(cMesaRock, smoothstep(0.45, 0.88, n1) * 0.62);
      tmpColor.lerp(cScrub, smoothstep(0.55, 0.9, n2) * 0.3);
      sDesert = 0.82;
      sSand = 0.18 * smoothstep(0.35, 0.78, n1);
    }
    return [sDirt, sSand, sDesert, sWet];
  }
  buildTerrainMesh({ segments = 240, groundTexture = null, terrainPbr = null, waterTextures = null, atmosphereUniforms = null } = {}) {
    const group = new THREE5.Group;
    group.name = "offroad_terrain_group";
    const { minX, maxX, minZ, maxZ } = this.bounds;
    const spanX = maxX - minX;
    const spanZ = maxZ - minZ;
    const geo = new THREE5.PlaneGeometry(spanX, spanZ, segments, segments);
    geo.rotateX(-Math.PI / 2);
    geo.translate((minX + maxX) * 0.5, 0, (minZ + maxZ) * 0.5);
    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const splats = new Float32Array(pos.count * 4);
    const tmp = new THREE5.Color;
    for (let i = 0;i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const info = this.sampleAt(x, z);
      const sinkUnderRibbon = info.trackDist < info.roadHalfWidth + 6 ? -0.14 : 0;
      pos.setY(i, info.y + sinkUnderRibbon);
      const [s0, s1, s2, s3] = this._colorAndSplatAt(x, z, info, tmp);
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
      splats[i * 4] = s0;
      splats[i * 4 + 1] = s1;
      splats[i * 4 + 2] = s2;
      splats[i * 4 + 3] = s3;
    }
    geo.setAttribute("color", new THREE5.BufferAttribute(colors, 3));
    geo.setAttribute("aSplat", new THREE5.BufferAttribute(splats, 4));
    geo.computeVertexNormals();
    const mat = terrainPbr && terrainPbr.dirtDiff && terrainPbr.sandDiff && terrainPbr.desertDiff && terrainPbr.rockDiff ? this._createSplatMaterial(terrainPbr, { polygonOffset: false, isRoadRibbon: false, atmosphereUniforms }) : new THREE5.MeshStandardMaterial({ vertexColors: true, map: groundTexture || null, roughness: 0.9, metalness: 0.03 });
    const terrainMesh = new THREE5.Mesh(geo, mat);
    terrainMesh.receiveShadow = true;
    group.add(terrainMesh);
    const roadSlices = Math.min(1800, Math.max(700, Math.round(this.totalLength / 2.2)));
    const crossOffsets = [-1.42, -1.16, -0.96, -0.74, -0.52, -0.34, 0, 0.34, 0.52, 0.74, 0.96, 1.16, 1.42];
    const nCross = crossOffsets.length;
    const rPos = [];
    const rCol = [];
    const rSpl = [];
    const rRoadUv = [];
    const rRoadTan = [];
    const rIdx = [];
    for (let i = 0;i <= roadSlices; i++) {
      const sDist = i / roadSlices * this.totalLength;
      const pt = this.pointAtDistance(sDist);
      const sp = this.samples[Math.floor(i / roadSlices * this.sampleCount) % this.sampleCount];
      const hw = this.halfWidth * (sp.widthMul || 1);
      const vAlong = sDist / 13.5;
      for (let j = 0;j < nCross; j++) {
        const cOff = crossOffsets[j];
        const lat = cOff * hw;
        const wx = pt.x + pt.rx * lat;
        const wz = pt.z + pt.rz * lat;
        const info = this.sampleAt(wx, wz);
        const absC = Math.abs(cOff);
        const wheelRut = -0.055 * Math.exp(-(((absC - 0.36) / 0.19) ** 2));
        const shoulderBerm = sp.surface === "water" ? 0 : 0.13 * Math.exp(-(((absC - 0.98) / 0.18) ** 2));
        const edgeFade = j === 0 || j === nCross - 1 ? -0.22 : 0.025 + wheelRut + shoulderBerm;
        rPos.push(wx, info.y + edgeFade, wz);
        const [s0, s1, s2, s3] = this._colorAndSplatAt(wx, wz, info, tmp);
        if (absC < 0.72 && sp.surface !== "water") {
          const rutShade = 1 - 0.14 * Math.exp(-(((absC - 0.36) / 0.22) ** 2));
          tmp.multiplyScalar(rutShade);
        }
        rCol.push(tmp.r, tmp.g, tmp.b);
        rSpl.push(s0, s1, s2, s3);
        rRoadUv.push(cOff / 1.42 * 0.5 + 0.5, vAlong);
        rRoadTan.push(pt.tx, pt.tz);
      }
      if (i < roadSlices) {
        for (let j = 0;j < nCross - 1; j++) {
          const a = i * nCross + j;
          const b = a + 1;
          const c = (i + 1) * nCross + j;
          const d = c + 1;
          rIdx.push(a, b, c, b, d, c);
        }
      }
    }
    const rGeo = new THREE5.BufferGeometry;
    rGeo.setAttribute("position", new THREE5.Float32BufferAttribute(rPos, 3));
    rGeo.setAttribute("color", new THREE5.Float32BufferAttribute(rCol, 3));
    rGeo.setAttribute("aSplat", new THREE5.Float32BufferAttribute(rSpl, 4));
    rGeo.setAttribute("aRoadUv", new THREE5.Float32BufferAttribute(rRoadUv, 2));
    rGeo.setAttribute("aRoadTan", new THREE5.Float32BufferAttribute(rRoadTan, 2));
    rGeo.setIndex(rIdx);
    rGeo.computeVertexNormals();
    const rMat = terrainPbr && terrainPbr.dirtDiff ? this._createSplatMaterial(terrainPbr, { polygonOffset: true, polygonOffsetFactor: -1, isRoadRibbon: true, atmosphereUniforms }) : mat;
    const roadMesh = new THREE5.Mesh(rGeo, rMat);
    roadMesh.receiveShadow = true;
    group.add(roadMesh);
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const innerR = Math.hypot(spanX * 0.46, spanZ * 0.46);
    const outerR = innerR + 1500;
    const segAng = 128;
    const segRad = 14;
    const mPos = [];
    const mUv = [];
    const mCol = [];
    const mIdx = [];
    const cFoot = new THREE5.Color(12751720);
    const cSlope = new THREE5.Color(10381898);
    const cPeak = new THREE5.Color(9071970);
    const cHaze = new THREE5.Color(13285028);
    for (let r = 0;r <= segRad; r++) {
      const rf = r / segRad;
      const rad = innerR + (outerR - innerR) * Math.pow(rf, 1.12);
      for (let a = 0;a <= segAng; a++) {
        const ang = a / segAng * Math.PI * 2;
        const x = cx + Math.cos(ang) * rad;
        const z = cz + Math.sin(ang) * rad;
        const edgeRealY = this.sampleRealHeightmap(Math.max(minX, Math.min(maxX, x)), Math.max(minZ, Math.min(maxZ, z))) ?? 40;
        const baseRidge = 1 - Math.abs(fbm2D(x * 0.0011 + 3.1, z * 0.0011 - 4.7, 4));
        const crag = (1 - Math.abs(fbm2D(x * 0.0038 - 7.4, z * 0.0038 + 5.1, 3))) * 68;
        const micro = fbm2D(x * 0.009, z * 0.009, 2) * 18;
        const ridgeNoise = Math.pow(Math.max(0, baseRidge), 1.45) * 210 + crag + micro;
        const rise = smoothstep(0, 0.52, rf) * (1 - smoothstep(0.84, 1, rf) * 0.25);
        const y = r === 0 ? edgeRealY - 12 : edgeRealY + (12 + ridgeNoise) * rise;
        mPos.push(x, y, z);
        mUv.push(a / segAng * 44, rf * 14);
        const colMix = smoothstep(edgeRealY + 12, edgeRealY + 195, y);
        const strata = 0.88 + 0.14 * Math.sin(y * 0.16);
        tmp.copy(cFoot).lerp(cSlope, smoothstep(0, 0.55, colMix)).lerp(cPeak, smoothstep(0.5, 1, colMix)).multiplyScalar(strata).lerp(cHaze, smoothstep(0.35, 1, rf) * 0.42);
        mCol.push(tmp.r, tmp.g, tmp.b);
      }
    }
    const stride = segAng + 1;
    for (let r = 0;r < segRad; r++) {
      for (let a = 0;a < segAng; a++) {
        const i0 = r * stride + a;
        const i1 = i0 + 1;
        const i2 = i0 + stride;
        const i3 = i2 + 1;
        mIdx.push(i0, i1, i2, i1, i3, i2);
      }
    }
    const mGeo = new THREE5.BufferGeometry;
    mGeo.setAttribute("position", new THREE5.Float32BufferAttribute(mPos, 3));
    mGeo.setAttribute("uv", new THREE5.Float32BufferAttribute(mUv, 2));
    mGeo.setAttribute("color", new THREE5.Float32BufferAttribute(mCol, 3));
    mGeo.setIndex(mIdx);
    mGeo.computeVertexNormals();
    const mRockDiff = terrainPbr?.rockDiff ? terrainPbr.rockDiff.clone() : null;
    if (mRockDiff) {
      mRockDiff.wrapS = THREE5.RepeatWrapping;
      mRockDiff.wrapT = THREE5.RepeatWrapping;
      mRockDiff.needsUpdate = true;
    }
    const mRockNrml = terrainPbr?.rockNrml ? terrainPbr.rockNrml.clone() : null;
    if (mRockNrml) {
      mRockNrml.wrapS = THREE5.RepeatWrapping;
      mRockNrml.wrapT = THREE5.RepeatWrapping;
      mRockNrml.needsUpdate = true;
    }
    const mMat = new THREE5.MeshStandardMaterial({
      vertexColors: true,
      map: mRockDiff,
      normalMap: mRockNrml,
      normalScale: new THREE5.Vector2(1.1, 1.1),
      roughness: 0.94,
      metalness: 0.02
    });
    if (atmosphereUniforms) {
      mMat.customProgramCacheKey = () => "fh5_mountain_atm";
      mMat.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, atmosphereUniforms);
        shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
varying vec3 vWorldPos;`).replace("#include <begin_vertex>", `#include <begin_vertex>
vWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
        shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>
            uniform vec3 uAtmSunDir;
            uniform vec3 uAtmRayleighColor;
            uniform vec3 uAtmMieColor;
            uniform vec3 uAtmDustColor;
            uniform float uAtmDensity;
            uniform float uAtmHeightFalloff;
            uniform float uAtmBaseHeight;
            uniform float uAtmMieStrength;
            varying vec3 vWorldPos;`).replace("#include <fog_fragment>", `{
              vec3 viewVec = vWorldPos - cameraPosition;
              float viewDist = length(viewVec);
              vec3 viewDir = viewVec / max(viewDist, 0.001);
              float hFactor = exp(-max(0.0, vWorldPos.y - uAtmBaseHeight) * (uAtmHeightFalloff * 0.85));
              float optDepth = viewDist * uAtmDensity * (0.50 + 0.62 * hFactor);
              float fogAmt = clamp(1.0 - exp(-optDepth * optDepth * 0.36 - optDepth * 0.68), 0.0, 0.92);
              float sunCos = max(0.0, dot(viewDir, uAtmSunDir));
              float mie = pow(sunCos, 5.0) * uAtmMieStrength + pow(sunCos, 24.0) * (uAtmMieStrength * 0.70);
              vec3 baseAtm = mix(uAtmRayleighColor, uAtmDustColor, 0.28 + 0.54 * hFactor);
              vec3 scatterCol = baseAtm + uAtmMieColor * mie;
              gl_FragColor.rgb = mix(gl_FragColor.rgb, scatterCol, fogAmt);
            }`);
      };
    }
    const mountainRing = new THREE5.Mesh(mGeo, mMat);
    mountainRing.receiveShadow = false;
    group.add(mountainRing);
    this._waterFoamTex = waterTextures?.foam || null;
    this._waterCaustNrml = waterTextures?.caustNormal || null;
    if (this._waterFoamTex) {
      this._waterFoamTex.wrapS = THREE5.RepeatWrapping;
      this._waterFoamTex.wrapT = THREE5.RepeatWrapping;
      this._waterFoamTex.colorSpace = THREE5.SRGBColorSpace;
    }
    if (this._waterCaustNrml) {
      this._waterCaustNrml.wrapS = THREE5.RepeatWrapping;
      this._waterCaustNrml.wrapT = THREE5.RepeatWrapping;
      this._waterCaustNrml.colorSpace = THREE5.NoColorSpace;
    }
    const creekOffsets = [-1.25, -0.92, -0.58, -0.22, 0.22, 0.58, 0.92, 1.25];
    const nc = creekOffsets.length;
    for (const seg of this.waterZones) {
      if (seg.length < 3)
        continue;
      const sStart = seg[0].s;
      const sEnd = seg[seg.length - 1].s;
      const segLen = Math.max(10, sEnd - sStart);
      const nSteps = Math.max(20, Math.round(segLen / 2.4));
      const positions = [];
      const uvs = [];
      const colors2 = [];
      const indices = [];
      const wHalf = this.halfWidth + 4.8;
      for (let i = 0;i <= nSteps; i++) {
        const u = i / nSteps;
        const pt = this.pointAtDistance(sStart + u * segLen);
        const endFade = Math.min(1, u / 0.14, (1 - u) / 0.14);
        const vCoord = u * segLen * 0.085;
        for (let j = 0;j < nc; j++) {
          const latFrac = creekOffsets[j];
          const wx = pt.x + pt.rx * (latFrac * wHalf);
          const wz = pt.z + pt.rz * (latFrac * wHalf);
          const groundY = this.sampleAt(wx, wz).y;
          const bankFade = 1 - smoothstep(0.68, 1.22, Math.abs(latFrac));
          const depthMask = bankFade * endFade;
          const wy = groundY + (depthMask > 0.01 ? 0.05 + 0.14 * depthMask : -0.09);
          positions.push(wx, wy, wz);
          uvs.push(latFrac * 2.2 + 2.2, vCoord);
          const shallow = 1 - depthMask;
          const r = 0.2 + shallow * 0.28;
          const g = 0.44 + shallow * 0.18;
          const b = 0.48 + shallow * 0.04;
          const a = Math.max(0, Math.min(0.84, depthMask * 0.84));
          colors2.push(r, g, b, a);
        }
        if (i < nSteps) {
          for (let j = 0;j < nc - 1; j++) {
            const a = i * nc + j;
            const b = a + 1;
            const c = (i + 1) * nc + j;
            const d = c + 1;
            indices.push(a, b, c, b, d, c);
          }
        }
      }
      const wGeo = new THREE5.BufferGeometry;
      wGeo.setAttribute("position", new THREE5.Float32BufferAttribute(positions, 3));
      wGeo.setAttribute("uv", new THREE5.Float32BufferAttribute(uvs, 2));
      wGeo.setAttribute("color", new THREE5.Float32BufferAttribute(colors2, 4));
      wGeo.setIndex(indices);
      wGeo.computeVertexNormals();
      const wMat = new THREE5.MeshStandardMaterial({
        vertexColors: true,
        normalMap: this._waterCaustNrml,
        normalScale: new THREE5.Vector2(0.65, 0.65),
        roughness: 0.09,
        metalness: 0.36,
        envMapIntensity: 1.9,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3
      });
      const wMesh = new THREE5.Mesh(wGeo, wMat);
      wMesh.receiveShadow = true;
      wMesh.userData.noGtao = true;
      group.add(wMesh);
    }
    return group;
  }
  update(dt) {
    if (this._waterFoamTex) {
      this._waterFoamTex.offset.y = (this._waterFoamTex.offset.y - dt * 0.25) % 1;
      this._waterFoamTex.offset.x = (this._waterFoamTex.offset.x + dt * 0.04) % 1;
    }
    if (this._waterCaustNrml) {
      this._waterCaustNrml.offset.y = (this._waterCaustNrml.offset.y - dt * 0.38) % 1;
    }
  }
}
// packages/vehicle-3d/VehiclePhysics.js
import * as THREE6 from "three";
var UP = new THREE6.Vector3(0, 1, 0);
var AXIS_X = new THREE6.Vector3(1, 0, 0);
var AXIS_Z = new THREE6.Vector3(0, 0, 1);
var GRAVITY = 9.80665;
var _fwd = new THREE6.Vector3;
var _right = new THREE6.Vector3;
var _nrm2 = new THREE6.Vector3;
var _qYaw2 = new THREE6.Quaternion;
var _qPitch = new THREE6.Quaternion;
var _qRoll = new THREE6.Quaternion;
var _qAlign2 = new THREE6.Quaternion;
var _sharedShadowTex = null;
var _sharedBrakeTex = null;
var _sharedHeadBeamTex = null;
function getContactShadowTexture() {
  if (_sharedShadowTex || typeof document === "undefined")
    return _sharedShadowTex;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 128, 256);
  ctx.save();
  ctx.translate(64, 128);
  ctx.scale(1, 1.95);
  const g = ctx.createRadialGradient(0, 0, 12, 0, 0, 56);
  g.addColorStop(0, "rgba(12, 7, 4, 0.82)");
  g.addColorStop(0.52, "rgba(16, 10, 6, 0.62)");
  g.addColorStop(0.78, "rgba(22, 14, 9, 0.24)");
  g.addColorStop(1, "rgba(22, 14, 9, 0.0)");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, 56, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  _sharedShadowTex = new THREE6.CanvasTexture(c);
  _sharedShadowTex.needsUpdate = true;
  return _sharedShadowTex;
}
function getBrakeGlowTexture() {
  if (_sharedBrakeTex || typeof document === "undefined")
    return _sharedBrakeTex;
  const c = document.createElement("canvas");
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, "rgba(255, 190, 175, 1.0)");
  g.addColorStop(0.28, "rgba(255, 36, 28, 0.85)");
  g.addColorStop(0.65, "rgba(220, 12, 18, 0.25)");
  g.addColorStop(1, "rgba(180, 0, 10, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  _sharedBrakeTex = new THREE6.CanvasTexture(c);
  _sharedBrakeTex.needsUpdate = true;
  return _sharedBrakeTex;
}
function getHeadlightBeamTexture() {
  if (_sharedHeadBeamTex || typeof document === "undefined")
    return _sharedHeadBeamTex;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 256;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 128, 256);
  const vGrad = ctx.createLinearGradient(0, 256, 0, 0);
  vGrad.addColorStop(0, "rgba(255, 248, 224, 0.92)");
  vGrad.addColorStop(0.28, "rgba(255, 244, 210, 0.58)");
  vGrad.addColorStop(0.68, "rgba(255, 238, 195, 0.18)");
  vGrad.addColorStop(1, "rgba(255, 238, 195, 0.0)");
  ctx.fillStyle = vGrad;
  ctx.beginPath();
  ctx.moveTo(46, 256);
  ctx.lineTo(82, 256);
  ctx.lineTo(124, 0);
  ctx.lineTo(4, 0);
  ctx.closePath();
  ctx.fill();
  ctx.globalCompositeOperation = "destination-in";
  const hMask = ctx.createLinearGradient(0, 0, 128, 0);
  hMask.addColorStop(0, "rgba(255,255,255,0)");
  hMask.addColorStop(0.22, "rgba(255,255,255,1)");
  hMask.addColorStop(0.78, "rgba(255,255,255,1)");
  hMask.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = hMask;
  ctx.fillRect(0, 0, 128, 256);
  _sharedHeadBeamTex = new THREE6.CanvasTexture(c);
  _sharedHeadBeamTex.needsUpdate = true;
  return _sharedHeadBeamTex;
}
function sampleCurve(arr, t01) {
  if (!arr || arr.length === 0)
    return 1;
  const clamped = Math.max(0, Math.min(1, t01));
  const f = clamped * (arr.length - 1);
  const i0 = Math.floor(f);
  const i1 = Math.min(arr.length - 1, i0 + 1);
  return arr[i0] + (arr[i1] - arr[i0]) * (f - i0);
}

class VehiclePhysics {
  constructor(terrain, spec = {}) {
    this.terrain = terrain;
    this.id = spec.id || "vehicle";
    this.name = spec.name || "Offroad Racer";
    this.fh5 = spec.fh5 || null;
    this.physicsSettings = spec.physicsSettings || {
      StabilityManageSpeed: 30,
      TCSTargetNormSlipRatio: 0.8,
      SkidGraphicsFricCircleMin: 0.95
    };
    this.mass = this.fh5?.massKg ?? spec.massKg ?? 2400;
    this.weightDist = this.fh5?.weightDistribution ?? 0.5;
    this.dimensions = spec.dimensions || { width: 2.2, height: 2.3, length: 5.3 };
    const L = this.dimensions.length || 5.2;
    const W = this.dimensions.width || 2.1;
    this.yawInertia = this.mass * (L * L + W * W) / 12 * 0.68;
    const eng = this.fh5?.engine || {};
    this.idleRpm = Math.max(850, (eng.stallRpm ?? 800) * 1.18);
    this.redlineRpm = eng.redlineRpm ?? 6500;
    this.maxRpm = Math.max(this.redlineRpm + 350, eng.maxRpm ?? this.redlineRpm + 500);
    this.peakTorqueNm = (eng.graphMaxTorqueNm ?? 1000) * (eng.gameTorqueScale ?? 0.9);
    this.rawTorqueCurve = eng.torqueCurve && eng.torqueCurve.length > 4 ? eng.torqueCurve : [0.65, 0.85, 0.96, 1, 0.94, 0.84];
    const maxCurveVal = Math.max(0.001, ...this.rawTorqueCurve);
    this.normTorqueCurve = this.rawTorqueCurve.map((v) => v / maxCurveVal);
    this.engineBrakeTorque = Math.min(240, (eng.zeroThrottleTorqueScale ?? 100) * 1.6);
    const tr = this.fh5?.transmission || {};
    this.gearRatios = tr.gearRatios && tr.gearRatios.length >= 3 ? tr.gearRatios.slice() : [4.2, 2.8, 2, 1.5, 1.15, 0.88, 0.72];
    this.reverseGearRatio = tr.reverseGearRatio ?? -3.8;
    this.finalDriveRatio = tr.finalDriveRatio ?? 4.1;
    this.numGears = this.gearRatios.length;
    this.gearShiftTime = Math.max(0.04, tr.gearShiftTime ?? 0.08);
    this.shiftTimer = 0;
    const diff = this.fh5?.differential || {};
    const driveTypeId = this.fh5?.driveTypeId ?? 3;
    this.isAwd = driveTypeId === 3;
    this.rearTorqueSplit = this.isAwd ? THREE6.MathUtils.clamp(diff.rearTorqueSplit ?? 0.55, 0.35, 0.85) : 1;
    const aero = this.fh5?.aero || {};
    this.aeroDragCoeff = (aero.longitudinalDrag ?? 620) * (aero.gameDragScale ?? 1) * 0.00072;
    this.aeroDownforceCoeff = Math.abs((aero.downforceFront ?? -30) + (aero.downforceRear ?? -20)) * 0.005;
    const suspF = this.fh5?.suspension?.front || {};
    const suspR = this.fh5?.suspension?.rear || {};
    this.wheelRadius = this.fh5?.tireRadiusM ?? spec.wheelRadius ?? 0.468;
    this.suspensionRestF = suspF.rideHeight ?? 0.45;
    this.suspensionRestR = suspR.rideHeight ?? 0.45;
    this.suspensionTravel = Math.max(0.45, ((suspF.maxCompress ?? 0.26) + (suspF.rideHeight ?? 0.45)) * 0.92);
    this.springFreqHz = THREE6.MathUtils.clamp(Math.sqrt((suspF.springRate ?? 16) * 0.22), 1.45, 2.35);
    this.bumpDampRatio = THREE6.MathUtils.clamp((suspF.bumpDamper ?? 2) / Math.max(1, suspF.reboundDamper ?? 6), 0.28, 0.62);
    const st = this.fh5?.steering || {};
    this.steerMaxRad = THREE6.MathUtils.degToRad(st.maxAngleDeg ?? 42);
    this.steerFilteredMaxRad = THREE6.MathUtils.degToRad(st.maxAngleFilteredDeg ?? 31);
    this.steerMinHighSpeedRad = THREE6.MathUtils.degToRad(Math.max(7.5, st.speedSensitiveMinMaxAngle ?? 7.5));
    this.steerMaxGees = st.speedSensitiveMaxGees ?? 1.15;
    this.steerTurnRateRad = THREE6.MathUtils.degToRad(Math.max(175, st.maxAngVelTurning ?? 175));
    this.steerStraightenRateRad = THREE6.MathUtils.degToRad(Math.max(255, st.maxAngVelStraighten ?? 255));
    this.steerCountersteerRateRad = THREE6.MathUtils.degToRad(Math.max(320, st.angVelCountersteer ?? 320));
    const tire = this.fh5?.tire || {};
    const rawLatOffroad = tire.latScaleOffroad !== undefined ? THREE6.MathUtils.clamp(tire.latScaleOffroad * 0.84, 1.15, 1.52) : tire.latFrictionScaleOffroad ?? 1.18;
    this.tireLatScaleOffroad = rawLatOffroad;
    this.tireLongAccelOffroad = tire.longAccelScaleOffroad !== undefined ? THREE6.MathUtils.clamp(tire.longAccelScaleOffroad * 0.78, 1.05, 1.36) : 1.12;
    this.tireLongBrakeOffroad = tire.longBrakeScaleOffroad !== undefined ? THREE6.MathUtils.clamp(tire.longBrakeScaleOffroad * 0.76, 1.02, 1.3) : 1.06;
    const realOffroadCurve = tire.lateralCurveOffroad?.curve0?.values;
    this.tireLatCurve = realOffroadCurve && realOffroadCurve.length >= 8 ? realOffroadCurve : tire.latCurve && tire.latCurve.length >= 4 ? tire.latCurve : [0, 0.62, 0.94, 1, 0.99, 0.96, 0.93, 0.91, 0.9];
    this.hasFullOffroadCurve = !!(realOffroadCurve && realOffroadCurve.length >= 8);
    this.tireMaxSlipRad = tire.lateralCurveOffroad?.maxSlip ? THREE6.MathUtils.degToRad(tire.lateralCurveOffroad.maxSlip) : Math.max(0.24, tire.latMaxSlip ?? 0.34);
    const brake60m = this.fh5?.brakeDistance60MphM ?? 39;
    const v60 = 26.8224;
    this.maxBrakeDecel = THREE6.MathUtils.clamp(v60 * v60 / (2 * Math.max(24, brake60m)) * 1.22, 9.6, 14.2);
    const topGear = this.gearRatios[this.numGears - 1];
    this.maxSpeed = Math.min(72, this.redlineRpm * 2 * Math.PI / 60 / (topGear * this.finalDriveRatio) * this.wheelRadius);
    this.collisionRadius = spec.collisionRadius ?? 1.55;
    const wp = spec.wheelPositions || {
      FL: [1, 0.468, 1.47],
      FR: [-1, 0.468, 1.47],
      RL: [1, 0.468, -1.47],
      RR: [-1, 0.468, -1.47]
    };
    this.wheels = [
      { key: "FL", local: new THREE6.Vector3(...wp.FL), steer: true, driven: this.isAwd, front: true, compression: 0, spin: 0, grounded: true, worldPos: new THREE6.Vector3, surface: null, slipRatio: 0, slipAngle: 0 },
      { key: "FR", local: new THREE6.Vector3(...wp.FR), steer: true, driven: this.isAwd, front: true, compression: 0, spin: 0, grounded: true, worldPos: new THREE6.Vector3, surface: null, slipRatio: 0, slipAngle: 0 },
      { key: "RL", local: new THREE6.Vector3(...wp.RL), steer: false, driven: true, front: false, compression: 0, spin: 0, grounded: true, worldPos: new THREE6.Vector3, surface: null, slipRatio: 0, slipAngle: 0 },
      { key: "RR", local: new THREE6.Vector3(...wp.RR), steer: false, driven: true, front: false, compression: 0, spin: 0, grounded: true, worldPos: new THREE6.Vector3, surface: null, slipRatio: 0, slipAngle: 0 }
    ];
    this.wheelbase = Math.max(2.2, Math.abs(wp.FL[2] - wp.RL[2]));
    this.position = new THREE6.Vector3;
    this.velocity = new THREE6.Vector3;
    this.prevVelocity = new THREE6.Vector3;
    this.longG = 0;
    this.latG = 0;
    this.yaw = 0;
    this.pitch = 0;
    this.roll = 0;
    this.yawRate = 0;
    this.pitchRate = 0;
    this.rollRate = 0;
    this.steerAngle = 0;
    this.steerInput = 0;
    this._digitalSteerFiltered = 0;
    this._steerHoldTime = 0;
    this.throttleInput = 0;
    this.brakeInput = 0;
    this.driftAngle = 0;
    this.speed = 0;
    this.speedKmh = 0;
    this.lateralSpeed = 0;
    this.slipRatio = 0;
    this.rpm = this.idleRpm;
    this.gear = 1;
    this.justShifted = false;
    this.braking = false;
    this.handbraking = false;
    this.boosting = false;
    this.groundedCount = 4;
    this.airTime = 0;
    this.lastLandingImpact = 0;
    this.surface = null;
    this.root = null;
    this.bodyNode = null;
    this.wheelNodes = {};
    this.caliperNodes = {};
    this.taillightMats = [];
    this.headlightMats = [];
    this.rotorMats = [];
    this.brakeSprites = [];
    this.paintMats = [];
    this.shadowMesh = null;
    this.driverMesh = null;
    this.dirtiness = 0.14;
    this.dirtUniform = { value: 0.14 };
    this.bodyDamage = 0;
    this.damageUniform = { value: 0 };
    this.brakeDiscTemp = 0;
    this.headlightsOn = false;
    this.headlightSprites = [];
    this.beamMesh = null;
    this.weatherGripScale = 1;
    this.lastWallHitSpeed = 0;
    this.reversing = false;
    this.justBackfired = false;
    this._prevThrottleForBackfire = 0;
    this._backfireCooldown = 0;
    this.quat = new THREE6.Quaternion;
  }
  attachModel(root, { groundAoTexture = null, tireNormalMap = null, splatterMaskTexture = null, driverTemplate = null } = {}) {
    this.disposeVisuals();
    this.root = root;
    this.wheelNodes = {};
    this.caliperNodes = {};
    this.taillightMats = [];
    this.headlightMats = [];
    this.rotorMats = [];
    this.brakeSprites = [];
    this.headlightSprites = [];
    this.paintMats = [];
    this.suspensionLinks = [];
    this.revRockRoll = 0;
    this.dirtiness = 0.08;
    this.dirtUniform.value = 0.08;
    this.bodyDamage = 0;
    this.damageUniform.value = 0;
    this.brakeDiscTemp = 0;
    if (tireNormalMap) {
      tireNormalMap.wrapS = THREE6.RepeatWrapping;
      tireNormalMap.wrapT = THREE6.RepeatWrapping;
      tireNormalMap.colorSpace = THREE6.NoColorSpace;
    }
    if (splatterMaskTexture) {
      splatterMaskTexture.wrapS = THREE6.RepeatWrapping;
      splatterMaskTexture.wrapT = THREE6.RepeatWrapping;
      splatterMaskTexture.colorSpace = THREE6.NoColorSpace;
    }
    const dirtUniform = this.dirtUniform;
    const damageUniform = this.damageUniform;
    const applyMudSplatterShader = (mat, mudStrength = 1) => {
      mat.customProgramCacheKey = () => `fh5_car_mud_${mat.name || "m"}_${mudStrength}_${splatterMaskTexture ? 1 : 0}`;
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uSplatterMap = { value: splatterMaskTexture };
        shader.uniforms.uHasSplatter = { value: splatterMaskTexture ? 1 : 0 };
        shader.uniforms.uDirtiness = dirtUniform;
        shader.uniforms.uMudStrength = { value: mudStrength };
        shader.uniforms.uBodyDamage = damageUniform;
        shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
uniform float uBodyDamage;
varying vec3 vCarLocalPos;
varying vec3 vCarLocalNrm;`).replace("#include <begin_vertex>", `#include <begin_vertex>
            if (uBodyDamage > 0.005) {
              float fenderZone = smoothstep(0.62, 1.02, abs(transformed.x)) * (1.0 - smoothstep(0.45, 1.25, transformed.y));
              float dentWave = sin(transformed.z * 5.8 + transformed.y * 7.2) * 0.052 * uBodyDamage * fenderZone;
              transformed.x -= sign(transformed.x) * (0.042 * uBodyDamage * fenderZone + abs(dentWave));
            }
            vCarLocalPos = transformed;
            vCarLocalNrm = normalize(objectNormal);`);
        shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>
            uniform sampler2D uSplatterMap;
            uniform float uHasSplatter;
            uniform float uDirtiness;
            uniform float uMudStrength;
            uniform float uBodyDamage;
            varying vec3 vCarLocalPos;
            varying vec3 vCarLocalNrm;`).replace("#include <map_fragment>", `#include <map_fragment>
            {
              vec2 splatUvSide = vec2(vCarLocalPos.z * 0.48 + 0.5, vCarLocalPos.y * 0.85);
              vec2 splatUvRear = vec2(vCarLocalPos.x * 0.55 + 0.5, vCarLocalPos.y * 0.85);
              float sideW = abs(vCarLocalNrm.x);
              vec2 splatUv = mix(splatUvRear, splatUvSide, smoothstep(0.25, 0.72, sideW));
              float procSpeck = fract(sin(dot(floor(splatUv * 38.0), vec2(12.9898, 78.233))) * 43758.5453);
              vec4 splat = uHasSplatter > 0.5 ? texture2D(uSplatterMap, splatUv) : vec4(0.35 + procSpeck * 0.65, procSpeck * 0.5, 0.0, 1.0);
              float lowZone = 1.0 - smoothstep(0.32, 1.38, vCarLocalPos.y);
              float rearSpray = smoothstep(-0.3, -2.1, vCarLocalPos.z) * 0.42;
              float mudMask = clamp((splat.r * 1.15 + splat.g * 0.45) * (lowZone + rearSpray) * uDirtiness * uMudStrength, 0.0, 0.86);
              float fineDust = clamp((0.35 + splat.r * 0.65) * (0.28 + lowZone * 0.65) * uDirtiness * 0.42 * uMudStrength, 0.0, 0.45);
              vec3 terracottaMud = vec3(0.29, 0.145, 0.078);
              vec3 dryBajaDust = vec3(0.56, 0.37, 0.23);
              diffuseColor.rgb = mix(diffuseColor.rgb, dryBajaDust, fineDust);
              diffuseColor.rgb = mix(diffuseColor.rgb, terracottaMud, mudMask);
              if (uBodyDamage > 0.02) {
                float scrapeBand = sideW * (1.0 - smoothstep(0.45, 1.25, vCarLocalPos.y));
                float scratchStreak = smoothstep(0.76, 0.96, sin(vCarLocalPos.y * 92.0 + vCarLocalPos.z * 6.5));
                float metalExpose = clamp(scrapeBand * scratchStreak * uBodyDamage * 1.4, 0.0, 0.75);
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.76, 0.78, 0.82), metalExpose);
              }
            }`).replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
            {
              float lowZoneR = 1.0 - smoothstep(0.35, 1.35, vCarLocalPos.y);
              roughnessFactor = clamp(roughnessFactor + lowZoneR * uDirtiness * 0.55 * uMudStrength + uBodyDamage * 0.18, 0.05, 0.96);
            }`);
      };
      return mat;
    };
    const upgradeMat = (m, vc) => {
      if (!m)
        return m;
      const n = (m.name || "").toLowerCase();
      if (n === "taillight") {
        const cloned = m.clone();
        cloned.color = new THREE6.Color(9046281);
        cloned.emissive = new THREE6.Color(11143176);
        cloned.emissiveIntensity = 0.5;
        cloned.roughness = 0.14;
        cloned.metalness = 0.16;
        cloned.vertexColors = vc;
        this.taillightMats.push(cloned);
        return cloned;
      }
      if (n === "tail_glass") {
        const cloned = m.clone();
        cloned.color = new THREE6.Color(4850949);
        cloned.emissive = new THREE6.Color(4195332);
        cloned.emissiveIntensity = 0.22;
        cloned.roughness = 0.1;
        this.taillightMats.push(cloned);
        return cloned;
      }
      if (n === "headlight") {
        const cloned = m.clone();
        cloned.emissive = new THREE6.Color(16773584);
        cloned.emissiveIntensity = 0.35;
        this.headlightMats.push(cloned);
        return cloned;
      }
      if (n === "head_glass" || n === "lightbar_lens") {
        const cloned = m.clone();
        cloned.color = new THREE6.Color(13160150);
        cloned.emissive = new THREE6.Color(16773848);
        cloned.emissiveIntensity = 0;
        cloned.roughness = 0.14;
        cloned.metalness = 0.8;
        this.headlightMats.push(cloned);
        return cloned;
      }
      if (n === "body_livery" || n === "car_paint" || n === "accent_stripe") {
        const baseRough = n === "body_livery" ? 0.26 : 0.22;
        const phys = new THREE6.MeshPhysicalMaterial({
          name: m.name,
          color: m.color ? m.color.clone() : new THREE6.Color(16777215),
          map: m.map || null,
          vertexColors: vc,
          roughness: baseRough,
          metalness: n === "body_livery" ? 0.22 : 0.38,
          clearcoat: 0.92,
          clearcoatRoughness: 0.09,
          reflectivity: 0.92,
          envMapIntensity: 1.45,
          side: m.side
        });
        phys.userData.baseRoughness = baseRough;
        applyMudSplatterShader(phys, 1);
        this.paintMats.push(phys);
        return phys;
      }
      if (n === "fox_red_anodized" || n === "shock_red") {
        const cloned = m.clone();
        cloned.color = new THREE6.Color(12719122);
        cloned.metalness = 0.84;
        cloned.roughness = 0.22;
        cloned.envMapIntensity = 1.45;
        cloned.vertexColors = vc;
        return cloned;
      }
      if (n === "caliper_red") {
        const cloned = m.clone();
        cloned.color = new THREE6.Color(13702932);
        cloned.metalness = 0.62;
        cloned.roughness = 0.24;
        cloned.envMapIntensity = 1.35;
        cloned.vertexColors = vc;
        return cloned;
      }
      if (n === "brake_rotor") {
        const cloned = m.clone();
        cloned.color = new THREE6.Color(11712188);
        cloned.emissive = new THREE6.Color(16725000);
        cloned.emissiveIntensity = 0;
        cloned.metalness = 0.92;
        cloned.roughness = 0.28;
        cloned.envMapIntensity = 1.65;
        cloned.vertexColors = vc;
        this.rotorMats.push(cloned);
        return cloned;
      }
      if (n === "coil_spring") {
        const cloned = m.clone();
        cloned.color = new THREE6.Color(2060244);
        cloned.metalness = 0.68;
        cloned.roughness = 0.28;
        cloned.vertexColors = vc;
        return cloned;
      }
      if (n === "carbon_fiber") {
        const cloned = m.clone();
        cloned.color = new THREE6.Color(1250584);
        cloned.metalness = 0.28;
        cloned.roughness = 0.26;
        cloned.envMapIntensity = 1.25;
        cloned.vertexColors = vc;
        applyMudSplatterShader(cloned, 0.75);
        return cloned;
      }
      if (n === "cage_metal" || n === "cage_satin_steel") {
        const cloned = m.clone();
        cloned.color = new THREE6.Color(n === "cage_satin_steel" ? 3685702 : 1711394);
        cloned.metalness = 0.58;
        cloned.roughness = 0.4;
        cloned.envMapIntensity = 1.15;
        cloned.vertexColors = vc;
        applyMudSplatterShader(cloned, 0.65);
        return cloned;
      }
      if (n === "chrome" || n === "offroad_rim" || n === "exhaust_metal") {
        const cloned = m.clone();
        cloned.roughness = n === "chrome" ? 0.14 : 0.26;
        cloned.metalness = 0.94;
        cloned.envMapIntensity = 1.65;
        cloned.vertexColors = vc;
        applyMudSplatterShader(cloned, 0.5);
        return cloned;
      }
      if (n === "offroad_tire") {
        const cloned = m.clone();
        cloned.color.setHex(1776928);
        cloned.roughness = 0.78;
        cloned.metalness = 0.06;
        cloned.vertexColors = vc;
        if (tireNormalMap) {
          cloned.normalMap = tireNormalMap;
          cloned.normalScale = new THREE6.Vector2(1.85, 1.85);
        }
        cloned.customProgramCacheKey = () => `rally_knobby_tire_${tireNormalMap ? 1 : 0}`;
        cloned.onBeforeCompile = (shader) => {
          shader.uniforms.uDirtiness = dirtUniform;
          shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>
varying vec3 vTirePos;
varying vec3 vTireNrm;`).replace("#include <begin_vertex>", `#include <begin_vertex>
vTirePos = position;
vTireNrm = normalize(objectNormal);`);
          shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>
              uniform float uDirtiness;
              varying vec3 vTirePos;
              varying vec3 vTireNrm;`).replace("#include <map_fragment>", `#include <map_fragment>
              {
                float ang = atan(vTirePos.y, vTirePos.z);
                float lugsAround = 28.0;
                float rowShift = step(0.0, sin(vTirePos.x * 26.0)) * 1.57;
                float treadWave = sin(ang * lugsAround + rowShift);
                float acrossMask = 1.0 - smoothstep(0.11, 0.20, abs(vTirePos.x));
                float lugTop = smoothstep(-0.15, 0.45, treadWave) * acrossMask;
                float groove = (1.0 - lugTop) * acrossMask;
                // Sidewall radial shoulder ribs
                float sideMask = smoothstep(0.60, 0.92, abs(vTireNrm.x));
                float rRad = length(vTirePos.yz);
                float shoulderLug = smoothstep(0.2, 0.7, sin(ang * 28.0)) * smoothstep(0.30, 0.44, rRad) * sideMask;

                vec3 rubberLug = vec3(0.09, 0.095, 0.105);
                vec3 grooveMud = mix(vec3(0.16, 0.12, 0.09), vec3(0.46, 0.28, 0.16), clamp(uDirtiness * 1.35, 0.15, 0.92));
                diffuseColor.rgb = mix(rubberLug * 0.75, rubberLug * 1.32, lugTop + shoulderLug * 0.65);
                diffuseColor.rgb = mix(diffuseColor.rgb, grooveMud, groove * 0.78);
              }`);
        };
        return cloned;
      }
      if (n === "dark_trim" || n === "plate_dark" || n === "chassis_metal") {
        const cloned = m.clone();
        cloned.color = new THREE6.Color(n === "chassis_metal" ? 1974566 : 1184791);
        cloned.roughness = n === "chassis_metal" ? 0.46 : 0.78;
        cloned.metalness = n === "chassis_metal" ? 0.56 : 0.12;
        cloned.vertexColors = vc;
        applyMudSplatterShader(cloned, 0.9);
        return cloned;
      }
      if (n === "window_glass") {
        return new THREE6.MeshPhysicalMaterial({
          name: m.name,
          color: new THREE6.Color(659736),
          roughness: 0.05,
          metalness: 0.1,
          clearcoat: 1,
          clearcoatRoughness: 0.04,
          transparent: true,
          opacity: 0.46,
          envMapIntensity: 1.85
        });
      }
      return m;
    };
    root.traverse((obj) => {
      if (obj.name === "body")
        this.bodyNode = obj;
      if (obj.name === "wheel_FL")
        this.wheelNodes.FL = obj;
      if (obj.name === "wheel_FR")
        this.wheelNodes.FR = obj;
      if (obj.name === "wheel_RL")
        this.wheelNodes.RL = obj;
      if (obj.name === "wheel_RR")
        this.wheelNodes.RR = obj;
      if (obj.name === "caliper_FL")
        this.caliperNodes.FL = obj;
      if (obj.name === "caliper_FR")
        this.caliperNodes.FR = obj;
      if (obj.name === "caliper_RL")
        this.caliperNodes.RL = obj;
      if (obj.name === "caliper_RR")
        this.caliperNodes.RR = obj;
      if (obj.isMesh) {
        const nAttr = obj.geometry?.attributes?.normal;
        if (nAttr) {
          let fixed = false;
          for (let i = 0;i < nAttr.count; i++) {
            const nx = nAttr.getX(i), ny = nAttr.getY(i), nz = nAttr.getZ(i);
            const lenSq = nx * nx + ny * ny + nz * nz;
            if (!Number.isFinite(lenSq) || lenSq < 0.000001) {
              nAttr.setXYZ(i, 0, 1, 0);
              fixed = true;
            }
          }
          if (fixed)
            nAttr.needsUpdate = true;
        }
        obj.castShadow = true;
        obj.receiveShadow = true;
        const vc = !!obj.geometry?.attributes?.color;
        obj.material = Array.isArray(obj.material) ? obj.material.map((mat) => upgradeMat(mat, vc)) : upgradeMat(obj.material, vc);
      }
    });
    for (const w of this.wheels) {
      const node = this.wheelNodes[w.key];
      if (node)
        w.restNodeY = node.position.y;
      const cal = this.caliperNodes[w.key];
      if (cal)
        w.restCaliperY = cal.position.y;
    }
    const armGeo = new THREE6.BoxGeometry(0.44, 0.045, 0.14);
    const strutGeo = new THREE6.CylinderGeometry(0.032, 0.032, 0.34, 8);
    const armMat = new THREE6.MeshStandardMaterial({ color: 2237996, metalness: 0.72, roughness: 0.36 });
    const strutMat = new THREE6.MeshStandardMaterial({ color: 13113622, metalness: 0.78, roughness: 0.24 });
    this._suspSharedDisposables = [armGeo, strutGeo, armMat, strutMat];
    for (const w of this.wheels) {
      const node = this.wheelNodes[w.key];
      if (!node)
        continue;
      const nodeX = node.position.x;
      const sideSign = nodeX >= 0 ? 1 : -1;
      const pivotX = nodeX - sideSign * 0.42;
      const pivotY = (w.restNodeY ?? this.wheelRadius) - 0.04;
      const pivotZ = node.position.z;
      const armPivot = new THREE6.Group;
      armPivot.position.set(pivotX, pivotY, pivotZ);
      const armMesh = new THREE6.Mesh(armGeo, armMat);
      armMesh.position.set(sideSign * 0.2, 0, 0);
      armPivot.add(armMesh);
      const strutMesh = new THREE6.Mesh(strutGeo, strutMat);
      strutMesh.position.set(nodeX - sideSign * 0.26, pivotY + 0.14, pivotZ - 0.05);
      strutMesh.rotation.z = sideSign * 0.22;
      root.add(armPivot, strutMesh);
      this.suspensionLinks.push({ wheel: w, sideSign, armPivot, strutMesh, baseStrutY: pivotY + 0.14 });
    }
    if (this.rotorMats.length === 0) {
      const fbRotorGeo = new THREE6.CylinderGeometry(this.wheelRadius * 0.56, this.wheelRadius * 0.56, 0.045, 16);
      fbRotorGeo.rotateZ(Math.PI / 2);
      const fbRotorMat = new THREE6.MeshStandardMaterial({
        color: 11449532,
        emissive: 16725000,
        emissiveIntensity: 0,
        metalness: 0.9,
        roughness: 0.3
      });
      this.rotorMats.push(fbRotorMat);
      this._suspSharedDisposables.push(fbRotorGeo, fbRotorMat);
      for (const w of this.wheels) {
        const node = this.wheelNodes[w.key];
        if (!node)
          continue;
        const sideSign = w.local.x >= 0 ? 1 : -1;
        const rMesh = new THREE6.Mesh(fbRotorGeo, fbRotorMat);
        rMesh.position.set(-sideSign * 0.08, 0, 0);
        node.add(rMesh);
        if (!this._fallbackRotorMeshes)
          this._fallbackRotorMeshes = [];
        this._fallbackRotorMeshes.push(rMesh);
      }
    }
    if (this.taillightMats.length === 0) {
      const fbTailGeo = new THREE6.BoxGeometry(0.28, 0.14, 0.06);
      const fbTailMat = new THREE6.MeshStandardMaterial({
        color: 9046281,
        emissive: 16716812,
        emissiveIntensity: 0.45,
        roughness: 0.16,
        metalness: 0.2
      });
      this.taillightMats.push(fbTailMat);
      this._suspSharedDisposables.push(fbTailGeo, fbTailMat);
      const rearZ = (this.wheels[2]?.local.z ?? -1.5) - 0.76;
      const tailY = Math.min(1.12, (this.dimensions.height || 2.2) * 0.44);
      const halfX = Math.max(0.62, (this.dimensions.width || 2.1) * 0.34);
      this._fallbackTailMeshes = [];
      for (const sx of [-1, 1]) {
        const tm = new THREE6.Mesh(fbTailGeo, fbTailMat);
        tm.position.set(sx * halfX, tailY, rearZ);
        root.add(tm);
        this._fallbackTailMeshes.push(tm);
      }
    }
    const locs = this.fh5?.locators || {};
    if (driverTemplate) {
      const seatLoc = locs.carLocator_seatCamLF;
      const drv = driverTemplate.clone(true);
      const yShift = this.wheelRadius;
      if (seatLoc) {
        drv.position.set(seatLoc[0], seatLoc[1] + yShift - 0.16, seatLoc[2] - 0.05);
      } else {
        drv.position.set(0.38, 1.35, -0.05);
      }
      drv.scale.setScalar(1.06);
      drv.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = true;
          o.receiveShadow = true;
        }
      });
      root.add(drv);
      this.driverMesh = drv;
    }
    const brakeTex = getBrakeGlowTexture();
    if (brakeTex) {
      const yShift = this.wheelRadius;
      const tailL = locs.carLocator_taillightL;
      const tailR = locs.carLocator_taillightR;
      const positions = tailL && tailR ? [
        [tailL[0], tailL[1] + yShift, tailL[2] - 0.06],
        [tailR[0], tailR[1] + yShift, tailR[2] - 0.06]
      ] : [
        [Math.max(0.62, this.dimensions.width * 0.34), Math.min(1.18, this.dimensions.height * 0.45), (this.wheels[2]?.local.z ?? -1.5) - 0.78],
        [-Math.max(0.62, this.dimensions.width * 0.34), Math.min(1.18, this.dimensions.height * 0.45), (this.wheels[2]?.local.z ?? -1.5) - 0.78]
      ];
      for (const [tx, ty, tz] of positions) {
        const spMat = new THREE6.SpriteMaterial({
          map: brakeTex,
          color: 16717328,
          transparent: true,
          opacity: 0.14,
          blending: THREE6.AdditiveBlending,
          depthWrite: false
        });
        const sp = new THREE6.Sprite(spMat);
        sp.position.set(tx, ty, tz);
        sp.scale.set(0.24, 0.24, 1);
        root.add(sp);
        this.brakeSprites.push(sp);
      }
    }
    const shadowTex = groundAoTexture || getContactShadowTexture();
    if (shadowTex && root.parent) {
      const sw = (this.dimensions.width || 2.2) * (groundAoTexture ? 1.7 : 1.48);
      const sl = (this.dimensions.length || 5.3) * (groundAoTexture ? 1.32 : 1.18);
      const sGeo = new THREE6.PlaneGeometry(sw, sl);
      sGeo.rotateX(-Math.PI / 2);
      const sMat = new THREE6.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3
      });
      this.shadowMesh = new THREE6.Mesh(sGeo, sMat);
      this.shadowMesh.frustumCulled = false;
      this.shadowMesh.userData.noGtao = true;
      root.parent.add(this.shadowMesh);
    }
    const beamTex = getHeadlightBeamTexture();
    if (beamTex && root.parent) {
      const bGeo = new THREE6.PlaneGeometry(9.5, 22);
      bGeo.rotateX(-Math.PI / 2);
      const bMat = new THREE6.MeshBasicMaterial({
        map: beamTex,
        color: 16774102,
        transparent: true,
        opacity: 0,
        blending: THREE6.AdditiveBlending,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4
      });
      this.beamMesh = new THREE6.Mesh(bGeo, bMat);
      this.beamMesh.visible = false;
      this.beamMesh.frustumCulled = false;
      this.beamMesh.userData.noGtao = true;
      root.parent.add(this.beamMesh);
      const hlTex = getBrakeGlowTexture();
      if (hlTex) {
        const yShift = this.wheelRadius;
        const headL = locs.carLocator_headlightL;
        const headR = locs.carLocator_headlightR;
        const hlCoords = headL && headR ? [
          [headL[0], headL[1] + yShift, headL[2] + 0.08],
          [headR[0], headR[1] + yShift, headR[2] + 0.08]
        ] : [
          [Math.max(0.58, this.dimensions.width * 0.32), 0.94, (this.wheels[0]?.local.z ?? 1.5) + 0.78],
          [-Math.max(0.58, this.dimensions.width * 0.32), 0.94, (this.wheels[0]?.local.z ?? 1.5) + 0.78]
        ];
        for (const [hx, hy, hz] of hlCoords) {
          const hsMat = new THREE6.SpriteMaterial({
            map: hlTex,
            color: 16774360,
            transparent: true,
            opacity: 0,
            blending: THREE6.AdditiveBlending,
            depthWrite: false
          });
          const hs = new THREE6.Sprite(hsMat);
          hs.position.set(hx, hy, hz);
          hs.scale.set(0.45, 0.45, 1);
          root.add(hs);
          this.headlightSprites.push(hs);
        }
      }
    }
    this.syncVisuals();
  }
  disposeVisuals() {
    if (this.shadowMesh) {
      this.shadowMesh.parent?.remove(this.shadowMesh);
      this.shadowMesh.geometry.dispose();
      this.shadowMesh.material.dispose();
      this.shadowMesh = null;
    }
    if (this.driverMesh) {
      this.driverMesh.parent?.remove(this.driverMesh);
      this.driverMesh = null;
    }
    for (const sp of this.brakeSprites) {
      sp.parent?.remove(sp);
      sp.material.dispose();
    }
    this.brakeSprites = [];
    for (const hs of this.headlightSprites) {
      hs.parent?.remove(hs);
      hs.material.dispose();
    }
    this.headlightSprites = [];
    if (this.beamMesh) {
      this.beamMesh.parent?.remove(this.beamMesh);
      this.beamMesh.geometry.dispose();
      this.beamMesh.material.dispose();
      this.beamMesh = null;
    }
    if (this.suspensionLinks) {
      for (const link of this.suspensionLinks) {
        link.armPivot.parent?.remove(link.armPivot);
        link.strutMesh.parent?.remove(link.strutMesh);
      }
      this.suspensionLinks = [];
    }
    if (this._fallbackRotorMeshes) {
      for (const rm of this._fallbackRotorMeshes)
        rm.parent?.remove(rm);
      this._fallbackRotorMeshes = null;
    }
    if (this._fallbackTailMeshes) {
      for (const tm of this._fallbackTailMeshes)
        tm.parent?.remove(tm);
      this._fallbackTailMeshes = null;
    }
    if (this._suspSharedDisposables) {
      for (const d of this._suspSharedDisposables)
        d.dispose();
      this._suspSharedDisposables = null;
    }
  }
  reset(x, z, yaw = 0) {
    const info = this.terrain.sampleAt(x, z);
    this.position.set(x, info.y + 0.02, z);
    this.velocity.set(0, 0, 0);
    this.prevVelocity.set(0, 0, 0);
    this.longG = 0;
    this.latG = 0;
    this.yaw = yaw;
    const sy = Math.sin(yaw);
    const cy = Math.cos(yaw);
    const hFwd = this.terrain.sampleAt(x + sy * 1.5, z + cy * 1.5).y;
    const hRear = this.terrain.sampleAt(x - sy * 1.5, z - cy * 1.5).y;
    const hLeft = this.terrain.sampleAt(x + cy * 1, z - sy * 1).y;
    const hRight = this.terrain.sampleAt(x - cy * 1, z + sy * 1).y;
    this.pitch = THREE6.MathUtils.clamp(-Math.atan2(hFwd - hRear, 3), -0.45, 0.45);
    this.roll = THREE6.MathUtils.clamp(Math.atan2(hLeft - hRight, 2), -0.45, 0.45);
    this.yawRate = 0;
    this.pitchRate = 0;
    this.rollRate = 0;
    this.steerAngle = 0;
    this.steerInput = 0;
    this._digitalSteerFiltered = 0;
    this._steerHoldTime = 0;
    this.throttleInput = 0;
    this.brakeInput = 0;
    this.driftAngle = 0;
    this.speed = 0;
    this.speedKmh = 0;
    this.lateralSpeed = 0;
    this.slipRatio = 0;
    this.rpm = this.idleRpm;
    this.gear = 1;
    this.shiftTimer = 0;
    this.justShifted = false;
    this.justBackfired = false;
    this._prevThrottleForBackfire = 0;
    this._backfireCooldown = 0;
    this.brakeDiscTemp = 0;
    this.airTime = 0;
    this.lastLandingImpact = 0;
    this.groundedCount = 4;
    this.surface = info.surface;
    this.syncVisuals();
  }
  step(ctrl, dt) {
    const h = Math.min(dt, 0.033);
    const throttle = Math.max(0, Math.min(1, ctrl.throttle || 0));
    const brake = Math.max(0, Math.min(1, ctrl.brake || 0));
    const steerRaw = Math.max(-1, Math.min(1, ctrl.steer || 0));
    const handbrake = !!ctrl.handbrake;
    this.throttleInput = throttle;
    this.brakeInput = brake;
    this.braking = brake > 0.1 || handbrake;
    this.handbraking = handbrake;
    this.boosting = false;
    this.justShifted = false;
    this.prevVelocity.copy(this.velocity);
    const sy = Math.sin(this.yaw);
    const cy = Math.cos(this.yaw);
    _fwd.set(sy, 0, cy);
    _right.set(cy, 0, -sy);
    let grounded = 0;
    let avgGroundY = 0;
    let avgFricScale = 0;
    let avgRearGripMul = 0;
    let avgHbGripMul = 0;
    let avgPeakSaDeg = 0;
    let avgLinearDrag = 0;
    const hWheel = [];
    for (let i = 0;i < 4; i++) {
      const w = this.wheels[i];
      const wx = this.position.x + _right.x * w.local.x + _fwd.x * w.local.z;
      const wz = this.position.z + _right.z * w.local.x + _fwd.z * w.local.z;
      const info = this.terrain.sampleAt(wx, wz);
      hWheel[i] = info.y;
      w.worldPos.set(wx, info.y, wz);
      w.surface = info.surface;
      const wheelBaseY = this.position.y + w.local.z * -Math.sin(this.pitch) + w.local.x * Math.sin(this.roll);
      const clearance = wheelBaseY - info.y;
      const restLen = w.front ? this.suspensionRestF : this.suspensionRestR;
      const maxDroop = this.suspensionTravel * 0.92;
      if (clearance <= maxDroop) {
        w.grounded = true;
        grounded++;
        const targetComp = THREE6.MathUtils.clamp(-clearance * 0.72, -maxDroop * 0.45, restLen * 0.62);
        const dampRate = targetComp > w.compression ? 18 : 11;
        w.compression += (targetComp - w.compression) * Math.min(1, dampRate * h);
        avgGroundY += info.y;
        avgFricScale += info.surface.frictionScale ?? 0.95;
        avgRearGripMul += info.surface.rearGripMultiplier ?? 0.93;
        avgHbGripMul += info.surface.handbrakeGripMultiplier ?? 0.5;
        avgPeakSaDeg += info.surface.offroadDryPeakSA ?? 12;
        avgLinearDrag += info.surface.linearDrag ?? 0.03;
      } else {
        w.grounded = false;
        w.compression += (-maxDroop * 0.45 - w.compression) * Math.min(1, 7 * h);
      }
    }
    const prevGrounded = this.groundedCount;
    this.groundedCount = grounded;
    const centerSample = this.terrain.sampleAt(this.position.x, this.position.z);
    this.surface = centerSample.surface;
    this.lastLandingImpact = 0;
    if (grounded > 0) {
      avgGroundY /= grounded;
      avgFricScale = avgFricScale / grounded * (this.weatherGripScale || 1);
      avgRearGripMul /= grounded;
      avgHbGripMul /= grounded;
      avgPeakSaDeg /= grounded;
      avgLinearDrag /= grounded;
      if (prevGrounded === 0 && this.airTime > 0.25) {
        this.lastLandingImpact = Math.min(1, Math.abs(this.velocity.y) / 14);
      }
      this.airTime = 0;
      const dy = avgGroundY - this.position.y;
      const omega0 = this.springFreqHz * Math.PI * 2;
      const springK = omega0 * omega0;
      const zeta = this.velocity.y > 0 ? 1.05 : 0.62 + this.bumpDampRatio * 0.45;
      const dampC = 2 * zeta * omega0;
      const springAcc = dy * springK - this.velocity.y * dampC;
      this.velocity.y += (springAcc - GRAVITY * (1 - grounded / 4)) * h;
      if (this.position.y < avgGroundY - 0.14) {
        this.position.y = avgGroundY - 0.14;
        if (this.velocity.y < 0)
          this.velocity.y *= 0.12;
      }
    } else {
      this.airTime += h;
      this.velocity.y -= GRAVITY * 1.08 * h;
    }
    let vFwd = this.velocity.x * _fwd.x + this.velocity.z * _fwd.z;
    let vLat = this.velocity.x * _right.x + this.velocity.z * _right.z;
    const absFwd = Math.abs(vFwd);
    const totalSpd = Math.hypot(vFwd, vLat);
    const bodySlipRad = totalSpd > 2 ? Math.atan2(vLat, Math.max(1, absFwd)) : 0;
    this.driftAngle = bodySlipRad;
    let effSteerCmd = steerRaw;
    if (ctrl.isDigitalSteer) {
      if (steerRaw !== 0) {
        const reversedDir = this._digitalSteerFiltered !== 0 && Math.sign(steerRaw) !== Math.sign(this._digitalSteerFiltered);
        this._steerHoldTime = reversedDir ? 0 : Math.min(0.25, this._steerHoldTime + h);
        const holdGain = 0.44 + 0.56 * THREE6.MathUtils.smoothstep(this._steerHoldTime, 0, 0.11);
        const targetCmd = steerRaw * holdGain;
        const rampRate = reversedDir ? 18 : 12.5;
        this._digitalSteerFiltered += (targetCmd - this._digitalSteerFiltered) * Math.min(1, rampRate * h);
      } else {
        this._steerHoldTime = 0;
        this._digitalSteerFiltered *= Math.exp(-18 * h);
        if (Math.abs(this._digitalSteerFiltered) < 0.008)
          this._digitalSteerFiltered = 0;
      }
      effSteerCmd = this._digitalSteerFiltered;
    }
    this.steerInput = effSteerCmd;
    const latGMax = this.steerMaxGees * 1.75 * GRAVITY * (avgFricScale || 0.92);
    const peakSlipRad = THREE6.MathUtils.degToRad(avgPeakSaDeg || 11.5);
    const gLimitedAngle = absFwd > 4 ? Math.atan(this.wheelbase * latGMax / (absFwd * absFwd)) + peakSlipRad * 0.92 : this.steerFilteredMaxRad;
    let maxSteerNow = THREE6.MathUtils.clamp(gLimitedAngle, THREE6.MathUtils.degToRad(12.5), this.steerFilteredMaxRad);
    const isCountersteering = effSteerCmd !== 0 && Math.sign(effSteerCmd) === Math.sign(bodySlipRad) && Math.abs(bodySlipRad) > 0.08;
    if (isCountersteering) {
      maxSteerNow = Math.min(this.steerMaxRad, maxSteerNow + Math.abs(bodySlipRad) * 0.95);
    }
    let castorAlignAngle = 0;
    if (ctrl.isDigitalSteer && grounded > 0 && vFwd > 4.5 && Math.abs(bodySlipRad) > 0.05) {
      const releaseBlend = 1 - Math.min(0.65, Math.abs(steerRaw) * 0.65);
      castorAlignAngle = THREE6.MathUtils.clamp(bodySlipRad * 0.84 * releaseBlend, -this.steerMaxRad * 0.88, this.steerMaxRad * 0.88);
    }
    const targetSteer = THREE6.MathUtils.clamp(effSteerCmd * maxSteerNow + castorAlignAngle, -this.steerMaxRad, this.steerMaxRad);
    const rate = isCountersteering ? this.steerCountersteerRateRad : Math.abs(targetSteer) > Math.abs(this.steerAngle) ? this.steerTurnRateRad : this.steerStraightenRateRad;
    const maxStep = rate * h;
    const deltaSteer = THREE6.MathUtils.clamp(targetSteer - this.steerAngle, -maxStep, maxStep);
    this.steerAngle += deltaSteer;
    if (grounded > 0) {
      const groundFactor = 0.48 + 0.52 * (grounded / 4);
      const hFront = (hWheel[0] + hWheel[1]) * 0.5;
      const hRear = (hWheel[2] + hWheel[3]) * 0.5;
      const hLeft = (hWheel[0] + hWheel[2]) * 0.5;
      const hRight = (hWheel[1] + hWheel[3]) * 0.5;
      const trackW = Math.max(1.6, Math.abs(this.wheels[0].local.x - this.wheels[1].local.x));
      const slopePitch = Math.atan2(hFront - hRear, this.wheelbase);
      const slopeRoll = Math.atan2(hLeft - hRight, trackW);
      const squatPitch = THREE6.MathUtils.clamp(-this.longG * 0.092, -0.15, 0.15);
      const leanRoll = THREE6.MathUtils.clamp(this.latG * 0.115, -0.21, 0.21);
      const targetPitch = -slopePitch + squatPitch;
      const targetRoll = slopeRoll + leanRoll;
      this.pitch += (targetPitch - this.pitch) * Math.min(1, 10.5 * h);
      this.roll += (targetRoll - this.roll) * Math.min(1, 9.2 * h);
      if (this.shiftTimer > 0)
        this.shiftTimer = Math.max(0, this.shiftTimer - h);
      const gearRatio = vFwd < -0.6 && brake > 0.1 && throttle < 0.1 ? Math.abs(this.reverseGearRatio) : this.gearRatios[Math.max(0, Math.min(this.numGears - 1, this.gear - 1))];
      const totalRatio = gearRatio * this.finalDriveRatio;
      const wheelOmega = absFwd / this.wheelRadius;
      const coupledRpm = wheelOmega * totalRatio * 60 / (2 * Math.PI);
      const slideRevBoost = Math.abs(bodySlipRad) > 0.16 && throttle > 0.4 ? this.redlineRpm * 0.22 * Math.min(1, Math.abs(bodySlipRad)) : 0;
      const clutchSlipRpm = this.idleRpm + throttle * (this.redlineRpm * 0.5) + slideRevBoost;
      const targetRpm = Math.min(this.maxRpm, Math.max(coupledRpm, clutchSlipRpm * (this.gear <= 2 ? 1 : 0.48)));
      this.rpm += (targetRpm - this.rpm) * Math.min(1, 18 * h);
      const holdingDrift = Math.abs(bodySlipRad) > 0.24 && throttle > 0.35;
      if (vFwd >= -0.3 && this.shiftTimer <= 0) {
        if (!holdingDrift && this.rpm > this.redlineRpm * 0.955 && this.gear < this.numGears && throttle > 0.25) {
          this.gear += 1;
          this.shiftTimer = this.gearShiftTime * 0.75;
          this.justShifted = true;
          const nextRatio = this.gearRatios[this.gear - 1] * this.finalDriveRatio;
          this.rpm = Math.max(this.idleRpm, this.rpm * (nextRatio / totalRatio));
        } else if (this.gear > 1) {
          const prevRatio = this.gearRatios[this.gear - 2] * this.finalDriveRatio;
          const rpmInLower = wheelOmega * prevRatio * 60 / (2 * Math.PI);
          const downshiftThresh = brake > 0.25 ? 0.85 : throttle > 0.6 ? 0.8 : 0.58;
          if (rpmInLower < this.redlineRpm * downshiftThresh) {
            this.gear -= 1;
            this.shiftTimer = this.gearShiftTime * 0.65;
            this.rpm = Math.max(this.idleRpm, rpmInLower);
          }
        }
      }
      const rpmNorm = THREE6.MathUtils.clamp((this.rpm - this.idleRpm) / Math.max(1000, this.redlineRpm - this.idleRpm), 0, 1);
      const curveFactor = sampleCurve(this.normTorqueCurve, rpmNorm);
      const revLimiterCut = this.rpm >= this.maxRpm * 0.988 ? 0.24 : 1;
      const shiftCut = this.shiftTimer > 0 ? 0.85 : 1;
      const pwrToWeight = this.peakTorqueNm / Math.max(1200, this.mass);
      const torqueScale = pwrToWeight > 0.42 ? 1.08 : 1.28;
      const engineTorqueNm = throttle > 0.02 ? this.peakTorqueNm * torqueScale * (0.36 + 0.64 * curveFactor) * throttle * revLimiterCut * shiftCut : -this.engineBrakeTorque * Math.min(1, absFwd / 8);
      const drivetrainEff = 0.91;
      const totalDriveForceN = engineTorqueNm * totalRatio * drivetrainEff / this.wheelRadius;
      const downforceN = this.aeroDownforceCoeff * vFwd * vFwd;
      const totalLoadN = (this.mass * GRAVITY + downforceN) * groundFactor;
      const cgHeight = 0.84;
      const instantInputG = throttle * 0.42 - brake * 0.95 - (throttle < 0.08 && absFwd > 12 ? 0.18 : 0);
      const effectiveLongG = this.longG * 0.55 + instantInputG * 0.45;
      const weightTransferN = THREE6.MathUtils.clamp(this.mass * effectiveLongG * GRAVITY * cgHeight / this.wheelbase, -totalLoadN * 0.3, totalLoadN * 0.3);
      const loadFrontN = Math.max(totalLoadN * 0.22, totalLoadN * this.weightDist - weightTransferN);
      const loadRearN = Math.max(totalLoadN * 0.22, totalLoadN * (1 - this.weightDist) + weightTransferN);
      const muBase = avgFricScale * this.tireLatScaleOffroad * 1.16;
      const trailBrakeFrontBoost = brake > 0.05 && vFwd > 6 ? 1 + brake * 0.14 : 1;
      const liftOffRearRelease = throttle < 0.12 && absFwd > 14 && Math.abs(this.steerAngle) > 0.05 ? brake > 0.1 ? 0.84 : 0.91 : 1;
      const muFront = muBase * 1.18 * trailBrakeFrontBoost;
      const muRear = muBase * avgRearGripMul * (handbrake ? avgHbGripMul * 0.42 : 0.92 * liftOffRearRelease);
      const slipDenomF = this.hasFullOffroadCurve ? this.tireMaxSlipRad : Math.max(0.14, peakSlipRad * 1.15);
      const slipDenomR = this.hasFullOffroadCurve ? this.tireMaxSlipRad * 1.08 : Math.max(0.16, peakSlipRad * 1.35);
      const lf = this.wheelbase * (1 - this.weightDist);
      const lr = this.wheelbase * this.weightDist;
      const vLatF = vLat + this.yawRate * lf;
      const alphaF = this.steerAngle - Math.atan2(vLatF, absFwd + 1.3);
      const normSaF = Math.min(1, Math.abs(alphaF) / slipDenomF);
      const curveLatF = sampleCurve(this.tireLatCurve, normSaF);
      const fLatWheelF = Math.sign(alphaF) * loadFrontN * muFront * curveLatF;
      const vLatR = vLat - this.yawRate * lr;
      const alphaR = -Math.atan2(vLatR, absFwd + 1.3);
      const normSaR = Math.min(1, Math.abs(alphaR) / slipDenomR);
      const curveLatR = sampleCurve(this.tireLatCurve, normSaR);
      const turnLoad = Math.min(1, Math.abs(this.steerAngle) / 0.15);
      const initiatingTurn = Math.sign(this.steerAngle) !== Math.sign(bodySlipRad) || Math.abs(bodySlipRad) < 0.18;
      const powerSlideRelief = initiatingTurn && throttle > 0.55 && absFwd > 13 ? 1 - turnLoad * (this.isAwd ? 0.22 : 0.26) : 1;
      const fLatRear = Math.sign(alphaR) * loadRearN * muRear * curveLatR * powerSlideRelief;
      let fDriveFront = 0;
      let fDriveRear = 0;
      let fLongBrake = 0;
      if (throttle > 0.01) {
        if (vFwd < -0.5) {
          fLongBrake += this.mass * this.maxBrakeDecel * throttle;
        } else {
          const tcsCap = 0.98 + (1 - (this.physicsSettings.TCSTargetNormSlipRatio ?? 0.8)) * 0.45;
          const maxLongF = this.isAwd ? loadFrontN * avgFricScale * this.tireLongAccelOffroad * 1.36 : 0;
          const maxLongR = loadRearN * avgFricScale * this.tireLongAccelOffroad * 1.36;
          const dynamicRearSplit = this.isAwd ? Math.max(0.5, this.rearTorqueSplit - Math.min(0.18, Math.abs(bodySlipRad) * 0.35)) : 1;
          fDriveFront = Math.min(totalDriveForceN * (1 - dynamicRearSplit), maxLongF * tcsCap);
          fDriveRear = Math.min(totalDriveForceN * dynamicRearSplit, maxLongR * tcsCap);
        }
      } else {
        fDriveRear = totalDriveForceN;
      }
      if (brake > 0.01) {
        if (vFwd > 0.8) {
          fLongBrake -= this.mass * this.maxBrakeDecel * 1.2 * brake * avgFricScale * this.tireLongBrakeOffroad;
        } else if (vFwd > -16) {
          fLongBrake -= this.mass * 8.8 * brake * avgFricScale;
        }
      }
      if (handbrake && absFwd > 0.4) {
        fLongBrake -= Math.sign(vFwd) * loadRearN * avgFricScale * avgHbGripMul * 0.26;
      }
      const cosSteer = Math.cos(this.steerAngle);
      const sinSteer = Math.sin(this.steerAngle);
      const frontAxleLong = fDriveFront * cosSteer - fLatWheelF * sinSteer * 0.45;
      const frontAxleLat = fLatWheelF * cosSteer + fDriveFront * sinSteer;
      const fSlopeLong = -this.mass * GRAVITY * Math.sin(slopePitch);
      const fSlopeLat = this.mass * GRAVITY * Math.sin(slopeRoll) * 0.45;
      const fAeroDrag = -Math.sign(vFwd) * this.aeroDragCoeff * vFwd * vFwd;
      const fRolling = -Math.tanh(vFwd / 2.5) * this.mass * GRAVITY * (avgLinearDrag * 0.62);
      const totalFLong = frontAxleLong + fDriveRear + fLongBrake + fSlopeLong + fAeroDrag + fRolling;
      const totalFLat = frontAxleLat + fLatRear + fSlopeLat;
      let yawTorque = lf * frontAxleLat - lr * fLatRear;
      if (handbrake && absFwd > 8.5 && effSteerCmd !== 0) {
        yawTorque += Math.sign(effSteerCmd) * this.yawInertia * 2.25 * Math.max(0.25, 1 - Math.abs(bodySlipRad) * 1.25);
      } else if (brake > 0.12 && absFwd > 14 && Math.abs(effSteerCmd) > 0.15 && Math.abs(bodySlipRad) < 0.3) {
        yawTorque += effSteerCmd * brake * this.yawInertia * 0.85;
      }
      const stabSpeed = (this.physicsSettings.StabilityManageSpeed ?? 30) * (this.surface?.tcStabilitySpeedMul ?? 0.667);
      const stmBlend = THREE6.MathUtils.clamp(absFwd / Math.max(8, stabSpeed), 0, 1);
      const yawDamp = effSteerCmd === 0 && Math.abs(bodySlipRad) < 0.14 ? 0.92 : 0.54;
      yawTorque -= this.yawRate * this.yawInertia * (yawDamp + 0.38 * stmBlend);
      const stmSlipLimit = this.isAwd ? 0.44 : 0.38;
      if (Math.abs(bodySlipRad) > stmSlipLimit && Math.sign(this.yawRate) === -Math.sign(bodySlipRad)) {
        yawTorque += Math.sign(bodySlipRad) * (Math.abs(bodySlipRad) - stmSlipLimit) * this.yawInertia * 11.2;
      }
      const aLong = totalFLong / this.mass;
      const aLat = totalFLat / this.mass;
      const prevLongG = this.longG;
      const prevLatG = this.latG;
      this.longG = prevLongG + (THREE6.MathUtils.clamp(aLong / GRAVITY, -1.8, 1.8) - prevLongG) * Math.min(1, 13 * h);
      this.latG = prevLatG + (THREE6.MathUtils.clamp(aLat / GRAVITY, -1.8, 1.8) - prevLatG) * Math.min(1, 13 * h);
      const axWorld = _fwd.x * aLong + _right.x * aLat;
      const azWorld = _fwd.z * aLong + _right.z * aLat;
      this.velocity.x += axWorld * h;
      this.velocity.z += azWorld * h;
      if (throttle < 0.02 && brake < 0.02 && Math.hypot(this.velocity.x, this.velocity.z) < 0.35) {
        const stopDamp = Math.exp(-9 * h);
        this.velocity.x *= stopDamp;
        this.velocity.z *= stopDamp;
      }
      const yawAcc = yawTorque / this.yawInertia;
      this.yawRate = THREE6.MathUtils.clamp(this.yawRate + yawAcc * h, -2.6, 2.6);
      if (absFwd < 1.2)
        this.yawRate *= Math.exp(-8 * h);
      this.yaw += this.yawRate * h;
      const crestVy = Math.sin(slopePitch) * vFwd;
      if (crestVy > this.velocity.y + 1.2 && vFwd > 18) {
        this.velocity.y = THREE6.MathUtils.lerp(this.velocity.y, crestVy * 0.78, Math.min(1, 8 * h));
      }
      const newFwd = this.velocity.x * Math.sin(this.yaw) + this.velocity.z * Math.cos(this.yaw);
      const newLat = this.velocity.x * Math.cos(this.yaw) - this.velocity.z * Math.sin(this.yaw);
      const speedMag = Math.hypot(newFwd, newLat);
      const latSlip = speedMag > 3.5 ? Math.min(1, Math.abs(newLat) / Math.max(4.5, speedMag)) : 0;
      const accelSlip = throttle > 0.75 && Math.abs(newFwd) < 12 ? 0.35 : 0;
      this.slipRatio = Math.min(1, latSlip * 1.45 + (handbrake && speedMag > 5 ? 0.55 : 0) + accelSlip);
    } else {
      this.velocity.x *= Math.exp(-0.04 * h);
      this.velocity.z *= Math.exp(-0.04 * h);
      this.yaw += (this.yawRate * 0.35 + effSteerCmd * 0.22) * h;
      this.yawRate *= Math.exp(-2.2 * h);
      this.longG *= Math.exp(-6 * h);
      this.latG *= Math.exp(-6 * h);
      const gyroTrim = (throttle - brake) * 0.08;
      const airPitchTarget = THREE6.MathUtils.clamp(-this.velocity.y * 0.018 - gyroTrim, -0.28, 0.28);
      this.pitch += (airPitchTarget - this.pitch) * Math.min(1, 2.8 * h);
      this.roll *= Math.exp(-2.2 * h);
      this.slipRatio = 0;
    }
    this.position.addScaledVector(this.velocity, h);
    this.lastWallHitSpeed = 0;
    for (let i = 0;i < this.terrain.obstacles.length; i++) {
      const ob = this.terrain.obstacles[i];
      const dx = this.position.x - ob.x;
      const dz = this.position.z - ob.z;
      const minD = this.collisionRadius + ob.radius;
      const d2 = dx * dx + dz * dz;
      if (d2 < minD * minD && d2 > 0.000001) {
        const d = Math.sqrt(d2);
        const nx = dx / d;
        const nz = dz / d;
        this.position.x = ob.x + nx * minD;
        this.position.z = ob.z + nz * minD;
        const vn = this.velocity.x * nx + this.velocity.z * nz;
        if (vn < 0) {
          this.lastWallHitSpeed = Math.max(this.lastWallHitSpeed, -vn);
          this.velocity.x -= 1.28 * vn * nx;
          this.velocity.z -= 1.28 * vn * nz;
          this.velocity.x *= 0.8;
          this.velocity.z *= 0.8;
        }
      }
    }
    const b = this.terrain.bounds;
    const margin = 16;
    this.position.x = THREE6.MathUtils.clamp(this.position.x, b.minX + margin, b.maxX - margin);
    this.position.z = THREE6.MathUtils.clamp(this.position.z, b.minZ + margin, b.maxZ - margin);
    const fsy = Math.sin(this.yaw);
    const fcy = Math.cos(this.yaw);
    this.speed = this.velocity.x * fsy + this.velocity.z * fcy;
    this.lateralSpeed = this.velocity.x * fcy - this.velocity.z * fsy;
    this.speedKmh = Math.abs(this.speed) * 3.6;
    this.reversing = this.speed < -0.6 && brake > 0.1 && throttle < 0.1;
    const omega = this.speed / this.wheelRadius * (handbrake ? 0.15 : 1);
    for (const w of this.wheels) {
      const spinVel = w.driven && throttle > 0.5 && !w.grounded ? omega * 1.4 + 28 : omega;
      w.spin = (w.spin + spinVel * h) % (Math.PI * 2);
    }
    if (this.groundedCount > 0 && this.speedKmh > 15) {
      if (this.surface?.id === "water") {
        this.dirtiness = Math.max(0.03, this.dirtiness - h * 0.45);
      } else {
        const tDust = Math.max(18, Math.abs(this.surface?.dustBuildTimeSec ?? 60) * 0.42);
        this.dirtiness = Math.min(1, this.dirtiness + h / tDust * (this.speedKmh / 115) * (1 + this.slipRatio * 2.2));
      }
    }
    this.dirtUniform.value = this.dirtiness;
    const coolingRate = this.surface?.id === "water" ? 3.2 : 0.55 + this.speedKmh * 0.008;
    if (brake > 0.15 && this.speedKmh > 38 && this.groundedCount > 0) {
      this.brakeDiscTemp = Math.min(1, this.brakeDiscTemp + h * brake * (this.speedKmh / 95) * 1.85);
    } else {
      this.brakeDiscTemp = Math.max(0, this.brakeDiscTemp - h * coolingRate);
    }
    this.justBackfired = false;
    if (this._backfireCooldown > 0)
      this._backfireCooldown = Math.max(0, this._backfireCooldown - h);
    const hardLiftOff = this._prevThrottleForBackfire > 0.65 && throttle < 0.15 && this.rpm > this.redlineRpm * 0.66 && this.speedKmh > 45;
    const revLimiterPop = throttle > 0.85 && this.rpm >= this.maxRpm * 0.975;
    if ((this.justShifted || hardLiftOff || revLimiterPop) && this._backfireCooldown <= 0) {
      this.justBackfired = true;
      this._backfireCooldown = revLimiterPop ? 0.14 : 0.28;
    }
    this._prevThrottleForBackfire = throttle;
    this.syncVisuals();
  }
  static resolveCarCollision(a, b, outImpact = null) {
    const dx = b.position.x - a.position.x;
    const dz = b.position.z - a.position.z;
    const dy = Math.abs(b.position.y - a.position.y);
    if (dy > 2.3)
      return false;
    const minD = a.collisionRadius + b.collisionRadius;
    const d2 = dx * dx + dz * dz;
    if (d2 >= minD * minD || d2 < 0.000001)
      return false;
    const d = Math.sqrt(d2);
    const nx = dx / d;
    const nz = dz / d;
    const totalMass = a.mass + b.mass;
    const shareA = b.mass / totalMass;
    const shareB = a.mass / totalMass;
    const overlap = (minD - d) * 1.04;
    a.position.x -= nx * overlap * shareA;
    a.position.z -= nz * overlap * shareA;
    b.position.x += nx * overlap * shareB;
    b.position.z += nz * overlap * shareB;
    const rvx = b.velocity.x - a.velocity.x;
    const rvz = b.velocity.z - a.velocity.z;
    const relNormal = rvx * nx + rvz * nz;
    const tx = -nz;
    const tz = nx;
    const relTangent = rvx * tx + rvz * tz;
    let normalImpulse = 0;
    if (relNormal < 0) {
      const restitution = 0.56;
      const j = -(1 + restitution) * relNormal / (1 / a.mass + 1 / b.mass);
      normalImpulse = j / (totalMass * 0.5);
      a.velocity.x -= j / a.mass * nx;
      a.velocity.z -= j / a.mass * nz;
      b.velocity.x += j / b.mass * nx;
      b.velocity.z += j / b.mass * nz;
      const jTan = THREE6.MathUtils.clamp(-relTangent * 0.22 * (totalMass * 0.5), -j * 0.42, j * 0.42);
      a.velocity.x -= jTan / a.mass * tx;
      a.velocity.z -= jTan / a.mass * tz;
      b.velocity.x += jTan / b.mass * tx;
      b.velocity.z += jTan / b.mass * tz;
      const cpX = (a.position.x + b.position.x) * 0.5;
      const cpZ = (a.position.z + b.position.z) * 0.5;
      const armAx = cpX - a.position.x, armAz = cpZ - a.position.z;
      const armBx = cpX - b.position.x, armBz = cpZ - b.position.z;
      const torqueA = (armAz * (-j * nx) - armAx * (-j * nz)) * 0.35;
      const torqueB = (armBz * (j * nx) - armBx * (j * nz)) * 0.35;
      a.yawRate = THREE6.MathUtils.clamp(a.yawRate + torqueA / a.yawInertia, -2.6, 2.6);
      b.yawRate = THREE6.MathUtils.clamp(b.yawRate + torqueB / b.yawInertia, -2.6, 2.6);
      const severity = THREE6.MathUtils.clamp((-relNormal + Math.abs(relTangent) * 0.35) / 18, 0.05, 1);
      const rollKick = severity * 0.16;
      a.roll = THREE6.MathUtils.clamp(a.roll - (nx * Math.cos(a.yaw) - nz * Math.sin(a.yaw)) * rollKick, -0.35, 0.35);
      b.roll = THREE6.MathUtils.clamp(b.roll + (nx * Math.cos(b.yaw) - nz * Math.sin(b.yaw)) * rollKick, -0.35, 0.35);
      a.bodyDamage = Math.min(1, (a.bodyDamage || 0) + severity * 0.24);
      b.bodyDamage = Math.min(1, (b.bodyDamage || 0) + severity * 0.24);
      if (a.damageUniform)
        a.damageUniform.value = a.bodyDamage;
      if (b.damageUniform)
        b.damageUniform.value = b.bodyDamage;
    } else if (Math.abs(relTangent) > 3.5) {
      const rub = Math.min(0.45, Math.abs(relTangent) / 28);
      a.bodyDamage = Math.min(1, (a.bodyDamage || 0) + rub * 0.04);
      b.bodyDamage = Math.min(1, (b.bodyDamage || 0) + rub * 0.04);
      if (a.damageUniform)
        a.damageUniform.value = a.bodyDamage;
      if (b.damageUniform)
        b.damageUniform.value = b.bodyDamage;
    }
    if (outImpact) {
      outImpact.x = (a.position.x + b.position.x) * 0.5;
      outImpact.y = Math.max(a.position.y, b.position.y) + 0.72;
      outImpact.z = (a.position.z + b.position.z) * 0.5;
      outImpact.nx = nx;
      outImpact.nz = nz;
      outImpact.normalSpeed = Math.max(0, -relNormal);
      outImpact.scrapeSpeed = Math.abs(relTangent);
      outImpact.severity = THREE6.MathUtils.clamp((Math.max(0, -relNormal) + Math.abs(relTangent) * 0.45) / 16, 0, 1);
      outImpact.normalImpulse = normalImpulse;
    }
    return true;
  }
  syncVisuals() {
    if (!this.root)
      return;
    this.root.position.copy(this.position);
    _qYaw2.setFromAxisAngle(UP, this.yaw);
    _qPitch.setFromAxisAngle(AXIS_X, this.pitch);
    _qRoll.setFromAxisAngle(AXIS_Z, this.roll + (this.revRockRoll || 0));
    this.quat.copy(_qYaw2).multiply(_qPitch).multiply(_qRoll);
    this.root.quaternion.copy(this.quat);
    for (const w of this.wheels) {
      const node = this.wheelNodes[w.key];
      if (node) {
        if (w.restNodeY !== undefined)
          node.position.y = w.restNodeY + w.compression;
        node.rotation.order = "YXZ";
        node.rotation.y = w.steer ? this.steerAngle : 0;
        node.rotation.x = w.spin;
      }
      const cal = this.caliperNodes[w.key];
      if (cal) {
        if (w.restCaliperY !== undefined)
          cal.position.y = w.restCaliperY + w.compression;
        cal.rotation.order = "YXZ";
        cal.rotation.y = w.steer ? this.steerAngle : 0;
        cal.rotation.x = 0;
      }
    }
    if (this.suspensionLinks) {
      for (let i = 0;i < this.suspensionLinks.length; i++) {
        const lk = this.suspensionLinks[i];
        const comp = lk.wheel.compression || 0;
        lk.armPivot.rotation.z = lk.sideSign * Math.atan2(comp, 0.44);
        lk.strutMesh.position.y = lk.baseStrutY + comp * 0.55;
        lk.strutMesh.scale.y = Math.max(0.55, 1 - comp * 0.65);
      }
    }
    const isRev = !!this.reversing;
    const brakeGlow = isRev ? 1.85 : this.braking ? 2.65 : 0.35;
    for (const m of this.taillightMats) {
      if (m.emissiveIntensity !== undefined)
        m.emissiveIntensity = brakeGlow;
    }
    const spOpacity = isRev ? 0.55 : this.braking ? 0.68 : 0.14;
    const spScale = isRev ? 0.36 : this.braking ? 0.44 : 0.2;
    const spHex = isRev ? 16774632 : 16717328;
    for (const sp of this.brakeSprites) {
      sp.material.color.setHex(spHex);
      sp.material.opacity = spOpacity;
      sp.scale.set(spScale, spScale, 1);
    }
    if (this.rotorMats.length > 0) {
      const heat = Math.max(0, this.brakeDiscTemp || 0);
      const rotorGlow = heat > 0.12 ? Math.pow((heat - 0.12) / 0.88, 1.35) * 2.85 : 0;
      for (const rm of this.rotorMats) {
        if (rm.emissiveIntensity !== undefined)
          rm.emissiveIntensity = rotorGlow;
      }
    }
    if (this.headlightMats.length > 0) {
      const hlGlow = this.headlightsOn ? 2.65 : 0.28;
      for (const hm of this.headlightMats) {
        if (hm.emissiveIntensity !== undefined)
          hm.emissiveIntensity = hlGlow;
      }
    }
    if (this.headlightSprites.length > 0) {
      const hsOp = this.headlightsOn ? 0.62 : 0;
      for (const hs of this.headlightSprites) {
        hs.material.opacity = hsOp;
      }
    }
    if (this.beamMesh && this.terrain) {
      if (this.headlightsOn && this.groundedCount > 0) {
        const sy = Math.sin(this.yaw);
        const cy = Math.cos(this.yaw);
        const bx = this.position.x + sy * 12.8;
        const bz = this.position.z + cy * 12.8;
        const bGround = this.terrain.sampleAt(bx, bz);
        this.terrain.normalAt(bx, bz, _nrm2);
        this.beamMesh.visible = true;
        this.beamMesh.position.set(bx, bGround.y + 0.11, bz);
        _qAlign2.setFromUnitVectors(UP, _nrm2);
        this.beamMesh.quaternion.copy(_qAlign2).multiply(_qYaw2);
        this.beamMesh.material.opacity = 0.34;
      } else {
        this.beamMesh.visible = false;
      }
    }
    if (this.paintMats.length > 0) {
      const d = this.dirtiness * 0.28;
      for (const pm of this.paintMats) {
        if (pm.clearcoat !== undefined) {
          pm.clearcoat = 1 - d * 1.4;
          pm.clearcoatRoughness = 0.08 + d * 0.7;
          pm.roughness = (pm.userData.baseRoughness ?? 0.25) + d * 0.65;
        }
      }
    }
    if (this.shadowMesh && this.terrain) {
      const groundInfo = this.terrain.sampleAt(this.position.x, this.position.z);
      const heightAbove = Math.max(0, this.position.y - groundInfo.y);
      this.terrain.normalAt(this.position.x, this.position.z, _nrm2);
      this.shadowMesh.position.set(this.position.x, groundInfo.y + 0.07, this.position.z);
      _qAlign2.setFromUnitVectors(UP, _nrm2);
      this.shadowMesh.quaternion.copy(_qAlign2).multiply(_qYaw2);
      const airScale = 1 + Math.min(0.65, heightAbove * 0.14);
      this.shadowMesh.scale.set(airScale, 1, airScale);
      this.shadowMesh.material.opacity = THREE6.MathUtils.clamp(0.76 - heightAbove * 0.14, 0.12, 0.76);
    }
  }
}
// packages/vehicle-3d/ChaseCamera.js
import * as THREE7 from "three";
var CAMERA_MODES = ["chaseNear", "chaseFar", "cockpit", "hood", "orbit"];
var _desiredPos = new THREE7.Vector3;
var _desiredLook = new THREE7.Vector3;
var _upVec = new THREE7.Vector3(0, 1, 0);

class ChaseCamera {
  constructor(camera, terrain, fh5CamConfig = null) {
    this.camera = camera;
    this.terrain = terrain;
    this.modeIndex = 0;
    this.followLow = fh5CamConfig?.followLow || {
      FOV: 48.5,
      MinFOV: 43.5,
      MaxFOV: 65,
      HeightMinAboveGround: 1.8,
      YRotSpringK: 4.5,
      YRotSpringD: 4.4,
      YRotCarDampScale: 0.67,
      HeightSpringK: 70,
      HeightSpringD: 1,
      HeightSpringKInAir: 20,
      HeightSlowBumpDamper: 1.5,
      HeightFastBumpDamper: 2.5,
      HeightFastBumpVelTreshold: 1,
      HeightSlowRebDamper: 1.5,
      HeightFastRebDamper: 1,
      HeightFastRebVelTreshold: 0.5
    };
    this.followHigh = fh5CamConfig?.followHigh || {
      ...this.followLow,
      FOV: 58,
      HeightMinAboveGround: 2.08
    };
    this.gLayers = fh5CamConfig?.physicsLayers || [];
    this.pos = new THREE7.Vector3;
    this.lookAt = new THREE7.Vector3;
    this.camYaw = 0;
    this.camYawVel = 0;
    this.camHeightOffset = 0;
    this.camHeightVel = 0;
    this.longGOffset = 0;
    this.longGVel = 0;
    this.orbitAngle = 0.55;
    this.shake = 0;
    this.dirShakeX = 0;
    this.dirShakeY = 0;
    this.dirShakeZ = 0;
    this.rumbleClock = 0;
    this.rainActive = false;
    this._wiperClock = 0;
    this.initialized = false;
    this.cockpitRig = null;
    this._cockpitDisposables = [];
    this._buildCockpitRig();
  }
  _buildCockpitRig() {
    const rig = new THREE7.Group;
    rig.name = "3a_cockpit_rig";
    rig.visible = false;
    const dashMat = new THREE7.MeshStandardMaterial({ color: 1447965, roughness: 0.72, metalness: 0.22 });
    const cageMat = new THREE7.MeshStandardMaterial({ color: 2369584, roughness: 0.42, metalness: 0.65 });
    const leatherMat = new THREE7.MeshStandardMaterial({ color: 1908774, roughness: 0.62, metalness: 0.12 });
    const spokeMat = new THREE7.MeshStandardMaterial({ color: 9278624, roughness: 0.28, metalness: 0.85 });
    const markerMat = new THREE7.MeshBasicMaterial({ color: 16726804 });
    let dashCanvas = null;
    let dashCtx = null;
    let dashTex = null;
    if (typeof document !== "undefined") {
      dashCanvas = document.createElement("canvas");
      dashCanvas.width = 256;
      dashCanvas.height = 96;
      dashCtx = dashCanvas.getContext("2d");
      dashTex = new THREE7.CanvasTexture(dashCanvas);
      dashTex.colorSpace = THREE7.SRGBColorSpace;
      this._cockpitDisposables.push(dashTex);
    }
    const screenBgMat = new THREE7.MeshBasicMaterial({
      color: dashTex ? 16777215 : 593172,
      map: dashTex || null
    });
    const dashGeo = new THREE7.BoxGeometry(1.55, 0.24, 0.48);
    const dash = new THREE7.Mesh(dashGeo, dashMat);
    dash.position.set(0.18, -0.34, -0.62);
    const binnacleGeo = new THREE7.BoxGeometry(0.36, 0.14, 0.16);
    const binnacle = new THREE7.Mesh(binnacleGeo, dashMat);
    binnacle.position.set(0, -0.19, -0.54);
    const scrGeo = new THREE7.PlaneGeometry(0.28, 0.095);
    const scr = new THREE7.Mesh(scrGeo, screenBgMat);
    scr.position.set(0, -0.185, -0.458);
    const rpmLeds = [];
    const ledGeo = new THREE7.PlaneGeometry(0.021, 0.018);
    for (let i = 0;i < 10; i++) {
      const colHex = i < 4 ? 2286952 : i < 7 ? 16760344 : 16719416;
      const lm = new THREE7.MeshBasicMaterial({ color: colHex, transparent: true, opacity: 0.15 });
      const led = new THREE7.Mesh(ledGeo, lm);
      led.position.set(-0.112 + i * 0.025, -0.152, -0.456);
      rig.add(led);
      rpmLeds.push(lm);
      this._cockpitDisposables.push(lm);
    }
    const rpmBarMat = new THREE7.MeshBasicMaterial({ color: 3597055 });
    const rpmBarGeo = new THREE7.PlaneGeometry(0.24, 0.024);
    const rpmBar = new THREE7.Mesh(rpmBarGeo, rpmBarMat);
    rpmBar.position.set(0, -0.195, -0.456);
    const pillarGeo = new THREE7.CylinderGeometry(0.026, 0.026, 0.92, 8);
    const leftPillar = new THREE7.Mesh(pillarGeo, cageMat);
    leftPillar.position.set(-0.56, 0.12, -0.58);
    leftPillar.rotation.set(0.42, 0, -0.22);
    const rightPillar = new THREE7.Mesh(pillarGeo, cageMat);
    rightPillar.position.set(0.92, 0.12, -0.58);
    rightPillar.rotation.set(0.42, 0, 0.22);
    const topBarGeo = new THREE7.CylinderGeometry(0.024, 0.024, 1.65, 8);
    topBarGeo.rotateZ(Math.PI / 2);
    const topBar = new THREE7.Mesh(topBarGeo, cageMat);
    topBar.position.set(0.18, 0.44, -0.48);
    const wheelPivot = new THREE7.Group;
    wheelPivot.position.set(0, -0.205, -0.37);
    wheelPivot.rotation.x = 0.24;
    const rimGeo = new THREE7.TorusGeometry(0.155, 0.021, 10, 28);
    const rim = new THREE7.Mesh(rimGeo, leatherMat);
    const stripeGeo = new THREE7.CylinderGeometry(0.023, 0.023, 0.032, 10);
    stripeGeo.rotateZ(Math.PI / 2);
    const stripe = new THREE7.Mesh(stripeGeo, markerMat);
    stripe.position.set(0, 0.155, 0);
    const hubGeo = new THREE7.CylinderGeometry(0.045, 0.048, 0.035, 12);
    hubGeo.rotateX(Math.PI / 2);
    const hub = new THREE7.Mesh(hubGeo, spokeMat);
    const hSpokeGeo = new THREE7.BoxGeometry(0.28, 0.028, 0.012);
    const hSpoke = new THREE7.Mesh(hSpokeGeo, spokeMat);
    const vSpokeGeo = new THREE7.BoxGeometry(0.03, 0.14, 0.012);
    const vSpoke = new THREE7.Mesh(vSpokeGeo, spokeMat);
    vSpoke.position.set(0, -0.07, 0);
    wheelPivot.add(rim, stripe, hub, hSpoke, vSpoke);
    const wiperPivot = new THREE7.Group;
    wiperPivot.position.set(0.16, -0.24, -0.6);
    const wiperArmGeo = new THREE7.BoxGeometry(0.012, 0.44, 0.012);
    wiperArmGeo.translate(0, 0.22, 0);
    const wiperBlade = new THREE7.Mesh(wiperArmGeo, cageMat);
    wiperPivot.add(wiperBlade);
    wiperPivot.rotation.z = 1.15;
    rig.add(dash, binnacle, scr, rpmBar, leftPillar, rightPillar, topBar, wheelPivot, wiperPivot);
    rig.traverse((o) => {
      if (o.isMesh) {
        o.castShadow = false;
        o.receiveShadow = false;
        o.userData.noGtao = true;
      }
    });
    this._cockpitDisposables.push(dashMat, cageMat, leatherMat, spokeMat, markerMat, screenBgMat, rpmBarMat, dashGeo, binnacleGeo, scrGeo, ledGeo, rpmBarGeo, pillarGeo, topBarGeo, rimGeo, stripeGeo, hubGeo, hSpokeGeo, vSpokeGeo, wiperArmGeo);
    this.cockpitRig = {
      root: rig,
      wheelPivot,
      wiperPivot,
      rpmLeds,
      rpmBar,
      rpmBarMat,
      dashCanvas,
      dashCtx,
      dashTex,
      lastDashKey: ""
    };
    this.camera.add(rig);
  }
  get mode() {
    return CAMERA_MODES[this.modeIndex];
  }
  cycleMode() {
    this.modeIndex = (this.modeIndex + 1) % CAMERA_MODES.length;
    this._syncCockpitVisibility();
    return this.mode;
  }
  setMode(modeName) {
    const idx = CAMERA_MODES.indexOf(modeName);
    if (idx >= 0) {
      this.modeIndex = idx;
      this._syncCockpitVisibility();
    }
  }
  _syncCockpitVisibility() {
    if (this.cockpitRig) {
      this.cockpitRig.root.visible = this.mode === "cockpit";
    }
  }
  addShake(amount) {
    this.shake = Math.min(1, this.shake + amount);
  }
  addDirectionalShake(latX = 0, vertY = 0, longZ = 0) {
    this.dirShakeX = THREE7.MathUtils.clamp(this.dirShakeX + latX, -0.65, 0.65);
    this.dirShakeY = THREE7.MathUtils.clamp(this.dirShakeY + vertY, -0.65, 0.65);
    this.dirShakeZ = THREE7.MathUtils.clamp(this.dirShakeZ + longZ, -0.65, 0.65);
    this.addShake(Math.min(0.65, Math.hypot(latX, vertY, longZ) * 0.85));
  }
  snap(vehicle) {
    this.camYaw = vehicle.yaw;
    this.camYawVel = 0;
    this.camHeightOffset = 0;
    this.camHeightVel = 0;
    this.longGOffset = 0;
    this.longGVel = 0;
    this.dirShakeX = 0;
    this.dirShakeY = 0;
    this.dirShakeZ = 0;
    const sy = Math.sin(vehicle.yaw);
    const cy = Math.cos(vehicle.yaw);
    this.pos.set(vehicle.position.x - sy * 6.8, vehicle.position.y + 2.35, vehicle.position.z - cy * 6.8);
    this.lookAt.set(vehicle.position.x + sy * 10, vehicle.position.y + 1.35, vehicle.position.z + cy * 10);
    this.camera.up.set(0, 1, 0);
    this.camera.position.copy(this.pos);
    this.camera.lookAt(this.lookAt);
    this.camera.fov = this.followLow.FOV ?? 48.5;
    this.camera.updateProjectionMatrix();
    this._syncCockpitVisibility();
    this.initialized = true;
  }
  update(vehicle, dt, mouseDelta = null, countdownRemaining = 0, lookBack = false) {
    if (!vehicle)
      return;
    if (!this.initialized) {
      this.snap(vehicle);
      return;
    }
    const h = Math.min(dt, 0.033);
    if (vehicle.lastLandingImpact > 0.12) {
      this.addDirectionalShake(0, -vehicle.lastLandingImpact * 0.42, 0);
    }
    this.shake = Math.max(0, this.shake - h * 2.5);
    const springDecay = Math.exp(-9.5 * h);
    this.dirShakeX *= springDecay;
    this.dirShakeY *= springDecay;
    this.dirShakeZ *= springDecay;
    const surfId = vehicle.surface?.id || "dirt";
    const roughMul = surfId === "gravel" ? 1.85 : surfId === "offtrack" ? 2.25 : surfId === "sand" ? 1.25 : 1;
    this.rumbleClock += h * (6 + vehicle.speedKmh * 0.12 * roughMul);
    const mode = this.mode;
    this._syncCockpitVisibility();
    if (vehicle.driverMesh) {
      vehicle.driverMesh.visible = mode !== "cockpit";
    }
    if (countdownRemaining > 0.55 && mode === "chaseNear") {
      const u = THREE7.MathUtils.clamp((countdownRemaining - 0.55) / 2.45, 0, 1);
      const ease = u * u * (3 - 2 * u);
      const sweepAng = vehicle.yaw + Math.PI * 0.72 * ease;
      const dist = 6.3 + ease * 3.2;
      const height = 2.38 + ease * 0.85;
      _desiredPos.set(vehicle.position.x - Math.sin(sweepAng) * dist, vehicle.position.y + height, vehicle.position.z - Math.cos(sweepAng) * dist);
      _desiredLook.set(vehicle.position.x + Math.sin(vehicle.yaw) * (12 - ease * 8.5), vehicle.position.y + 1.32, vehicle.position.z + Math.cos(vehicle.yaw) * (12 - ease * 8.5));
      if (this.terrain) {
        const gy = this.terrain.sampleAt(_desiredPos.x, _desiredPos.z).y;
        if (_desiredPos.y < gy + 1.35)
          _desiredPos.y = gy + 1.35;
      }
      this.pos.lerp(_desiredPos, Math.min(1, 9 * h));
      this.lookAt.lerp(_desiredLook, Math.min(1, 11 * h));
      this.camera.up.set(0, 1, 0);
      this.camera.position.copy(this.pos);
      this.camera.lookAt(this.lookAt);
      return;
    }
    const cfg = mode === "chaseFar" ? this.followHigh : this.followLow;
    const speedFrac = Math.min(1, vehicle.speedKmh / 215);
    const surfSpringMul = vehicle.surface?.chaseCamSpringMultiplier ?? 0.8;
    const hSpd = Math.hypot(vehicle.velocity.x, vehicle.velocity.z);
    let targetYaw = vehicle.yaw;
    if (hSpd > 5 && vehicle.speed > 1.5) {
      const velYaw = Math.atan2(vehicle.velocity.x, vehicle.velocity.z);
      let slipDiff = velYaw - vehicle.yaw;
      while (slipDiff > Math.PI)
        slipDiff -= Math.PI * 2;
      while (slipDiff < -Math.PI)
        slipDiff += Math.PI * 2;
      targetYaw = vehicle.yaw + slipDiff * 0.62;
    }
    let yawErr = targetYaw - this.camYaw;
    while (yawErr > Math.PI)
      yawErr -= Math.PI * 2;
    while (yawErr < -Math.PI)
      yawErr += Math.PI * 2;
    const kYaw = (cfg.YRotSpringK ?? 4.5) * 4.8 * surfSpringMul;
    const dYaw = (cfg.YRotSpringD ?? 4.4) * (cfg.YRotCarDampScale ?? 0.67) * 2.55;
    const yawAcc = yawErr * kYaw - this.camYawVel * dYaw;
    this.camYawVel = THREE7.MathUtils.clamp(this.camYawVel + yawAcc * h, -(cfg.YRotMaxSpeed ?? 2) * 2.5, (cfg.YRotMaxSpeed ?? 2) * 2.5);
    this.camYaw += this.camYawVel * h;
    const gTarget = THREE7.MathUtils.clamp(vehicle.longG ?? 0, -1, 1) * 0.88;
    const gAcc = (gTarget - this.longGOffset) * 14 - this.longGVel * 5.2;
    this.longGVel += gAcc * h;
    this.longGOffset = THREE7.MathUtils.clamp(this.longGOffset + this.longGVel * h, -0.75, 1.15);
    const inAir = vehicle.groundedCount === 0;
    const hK = inAir ? cfg.HeightSpringKInAir ?? 20 : cfg.HeightSpringK ?? 70;
    const velY = vehicle.velocity.y;
    const bumpDamp = Math.abs(velY) > (cfg.HeightFastBumpVelTreshold ?? 1) ? cfg.HeightFastBumpDamper ?? 2.5 : cfg.HeightSlowBumpDamper ?? 1.5;
    const rebDamp = Math.abs(velY) > (cfg.HeightFastRebVelTreshold ?? 0.5) ? cfg.HeightFastRebDamper ?? 1 : cfg.HeightSlowRebDamper ?? 1.5;
    const hD = (this.camHeightVel < 0 ? bumpDamp : rebDamp) * 5.5;
    const targetHeightLag = THREE7.MathUtils.clamp(-velY * 0.045, -0.65, 0.65);
    const hAcc = (targetHeightLag - this.camHeightOffset) * (hK * 0.45) - this.camHeightVel * hD;
    this.camHeightVel += hAcc * h;
    this.camHeightOffset = THREE7.MathUtils.clamp(this.camHeightOffset + this.camHeightVel * h, -0.85, 0.85);
    const sy = Math.sin(this.camYaw);
    const cy = Math.cos(this.camYaw);
    const vsy = Math.sin(vehicle.yaw);
    const vcy = Math.cos(vehicle.yaw);
    const vrx = vcy;
    const vrz = -vsy;
    const desiredPos = _desiredPos;
    const desiredLook = _desiredLook;
    const baseFov = cfg.FOV ?? 48.5;
    const maxFov = cfg.MaxFOV ?? 65;
    let targetFov = baseFov + (maxFov - baseFov) * Math.pow(speedFrac, 1.15) * 0.72;
    const camRx = cy;
    const camRz = -sy;
    const driftShift = THREE7.MathUtils.clamp(-(vehicle.driftAngle || 0) * 0.85, -0.55, 0.55);
    const chaseBank = THREE7.MathUtils.clamp((vehicle.latG || 0) * 0.022, -0.032, 0.032);
    if (lookBack && mode !== "orbit") {
      this.camera.up.set(0, 1, 0);
      const distFwd = mode === "cockpit" || mode === "hood" ? -0.4 : 6.4;
      const hLook = mode === "cockpit" ? 1.62 : 2.32;
      desiredPos.set(vehicle.position.x + vsy * distFwd, vehicle.position.y + hLook, vehicle.position.z + vcy * distFwd);
      desiredLook.set(vehicle.position.x - vsy * 20, vehicle.position.y + 1.25, vehicle.position.z - vcy * 20);
      if (this.cockpitRig)
        this.cockpitRig.root.visible = false;
      this.camera.position.copy(desiredPos);
      this.camera.lookAt(desiredLook);
      return;
    }
    if (mode === "chaseNear") {
      this.camera.up.set(camRx * chaseBank, 1, camRz * chaseBank).normalize();
      const dist = 6.25 + this.longGOffset + speedFrac * 0.72;
      const height = (cfg.HeightMinAboveGround ?? 1.8) + 0.56 + this.camHeightOffset;
      desiredPos.set(vehicle.position.x - sy * dist + camRx * driftShift, vehicle.position.y + height, vehicle.position.z - cy * dist + camRz * driftShift);
      desiredLook.set(vehicle.position.x + sy * 12.5 + camRx * (vehicle.steerAngle * 2.8 - driftShift * 0.6), vehicle.position.y + 1.32, vehicle.position.z + cy * 12.5 + camRz * (vehicle.steerAngle * 2.8 - driftShift * 0.6));
    } else if (mode === "chaseFar") {
      this.camera.up.set(camRx * chaseBank * 0.8, 1, camRz * chaseBank * 0.8).normalize();
      const dist = 8.35 + this.longGOffset * 1.15 + speedFrac * 0.92;
      const height = (cfg.HeightMinAboveGround ?? 2.08) + 0.92 + this.camHeightOffset;
      desiredPos.set(vehicle.position.x - sy * dist + camRx * driftShift * 1.2, vehicle.position.y + height, vehicle.position.z - cy * dist + camRz * driftShift * 1.2);
      desiredLook.set(vehicle.position.x + sy * 15.5 + camRx * (vehicle.steerAngle * 3.2 - driftShift * 0.7), vehicle.position.y + 1.48, vehicle.position.z + cy * 15.5 + camRz * (vehicle.steerAngle * 3.2 - driftShift * 0.7));
    } else if (mode === "cockpit") {
      const seatLoc = vehicle.fh5?.locators?.carLocator_seatCamLF;
      const wheelLoc = vehicle.fh5?.locators?.carLocator_steeringWheel;
      const sxLocal = seatLoc ? seatLoc[0] : 0.38;
      const syLocal = seatLoc ? seatLoc[1] + vehicle.wheelRadius + 0.04 : 1.56;
      const szLocal = seatLoc ? seatLoc[2] + 0.04 : 0.02;
      if (this.cockpitRig && wheelLoc && seatLoc) {
        const relWx = THREE7.MathUtils.clamp(-(wheelLoc[0] - seatLoc[0]), -0.14, 0.14);
        const relWy = THREE7.MathUtils.clamp(wheelLoc[1] - seatLoc[1] - 0.02, -0.3, -0.14);
        const relWz = -THREE7.MathUtils.clamp(wheelLoc[2] - seatLoc[2], 0.32, 0.52);
        this.cockpitRig.wheelPivot.position.set(relWx, relWy, relWz);
      }
      const headGShiftZ = THREE7.MathUtils.clamp(-vehicle.longG * 0.06, -0.08, 0.08);
      const headGShiftX = THREE7.MathUtils.clamp(-vehicle.latG * 0.05, -0.07, 0.07);
      desiredPos.set(vehicle.position.x + vrx * (sxLocal + headGShiftX) + vsy * (szLocal + headGShiftZ), vehicle.position.y + syLocal + this.camHeightOffset * 0.18, vehicle.position.z + vrz * (sxLocal + headGShiftX) + vcy * (szLocal + headGShiftZ));
      const apexLookYaw = vehicle.yaw + vehicle.steerAngle * 0.32;
      desiredLook.set(desiredPos.x + Math.sin(apexLookYaw) * 26, desiredPos.y - 0.35 - Math.sin(vehicle.pitch) * 24, desiredPos.z + Math.cos(apexLookYaw) * 26);
      const rollBank = vehicle.roll * 0.65;
      _upVec.set(vrx * Math.sin(rollBank), Math.cos(rollBank), vrz * Math.sin(rollBank)).normalize();
      this.camera.up.copy(_upVec);
      targetFov = 61 + speedFrac * 9;
      this._updateCockpitInstruments(vehicle, h);
    } else if (mode === "hood") {
      this.camera.up.set(0, 1, 0);
      const hoodLoc = vehicle.fh5?.locators?.carLocator_hood;
      const hz = hoodLoc ? hoodLoc[2] - 0.55 : 0.72;
      const hy = hoodLoc ? hoodLoc[1] + vehicle.wheelRadius + 0.38 : 1.72;
      desiredPos.set(vehicle.position.x + vsy * hz, vehicle.position.y + hy, vehicle.position.z + vcy * hz);
      desiredLook.set(vehicle.position.x + vsy * 28, vehicle.position.y + hy - 0.15 - Math.sin(vehicle.pitch) * 14, vehicle.position.z + vcy * 28);
      targetFov = 58 + speedFrac * 10;
    } else {
      this.camera.up.set(0, 1, 0);
      this.orbitAngle += mouseDelta && (mouseDelta.dx || 0) !== 0 ? -mouseDelta.dx * 0.005 : h * 0.42;
      const r = 7.4;
      desiredPos.set(vehicle.position.x + Math.sin(this.orbitAngle) * r, vehicle.position.y + 2.4, vehicle.position.z + Math.cos(this.orbitAngle) * r);
      desiredLook.set(vehicle.position.x, vehicle.position.y + 1.1, vehicle.position.z);
      targetFov = 48.5;
    }
    if (this.terrain && mode !== "hood" && mode !== "cockpit") {
      const groundAtCam = this.terrain.sampleAt(desiredPos.x, desiredPos.z).y;
      const minCamY = groundAtCam + 1.35;
      if (desiredPos.y < minCamY)
        desiredPos.y = minCamY;
    }
    const lockRigid = mode === "hood" || mode === "cockpit";
    const posLerp = lockRigid ? 1 : Math.min(1, 14 * h);
    const lookLerp = lockRigid ? 1 : Math.min(1, 16 * h);
    this.pos.lerp(desiredPos, posLerp);
    this.lookAt.lerp(desiredLook, lookLerp);
    const rumbleAmp = vehicle.groundedCount > 0 ? (vehicle.surface?.rumble ?? 0.006) * 11.5 * roughMul * speedFrac : 0;
    const impactAmp = this.shake * 0.2;
    const vibLat = Math.sin(this.rumbleClock * 17.3) * (rumbleAmp * 0.65 + impactAmp * 0.35) + this.dirShakeX;
    const vibVert = Math.sin(this.rumbleClock * 23.7) * (rumbleAmp + impactAmp) + this.dirShakeY;
    const vibLong = this.dirShakeZ;
    const worldShakeX = vrx * vibLat + vsy * vibLong;
    const worldShakeZ = vrz * vibLat + vcy * vibLong;
    const cockpitScale = mode === "cockpit" ? 0.38 : 1;
    this.camera.position.set(this.pos.x + worldShakeX * cockpitScale, this.pos.y + vibVert * cockpitScale, this.pos.z + worldShakeZ * cockpitScale);
    this.camera.lookAt(this.lookAt);
    if (Math.abs(this.camera.fov - targetFov) > 0.04) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, 7 * h);
      this.camera.updateProjectionMatrix();
    }
  }
  _updateCockpitInstruments(vehicle, dt) {
    if (!this.cockpitRig)
      return;
    const rig = this.cockpitRig;
    const wheelChatter = vehicle.groundedCount > 0 ? Math.sin(this.rumbleClock * 29) * 0.025 * Math.min(1, vehicle.speedKmh / 140) : 0;
    rig.wheelPivot.rotation.z = -vehicle.steerAngle * 2.65 + wheelChatter;
    const rpmFrac = THREE7.MathUtils.clamp((vehicle.rpm - vehicle.idleRpm) / Math.max(1000, (vehicle.redlineRpm || 6500) - vehicle.idleRpm), 0, 1);
    const blinkRedline = rpmFrac > 0.96 && Math.sin(this.rumbleClock * 18) > 0;
    for (let i = 0;i < rig.rpmLeds.length; i++) {
      const thresh = (i + 1) / rig.rpmLeds.length;
      rig.rpmLeds[i].opacity = blinkRedline ? 1 : rpmFrac >= thresh ? 0.95 : 0.14;
    }
    rig.rpmBar.scale.x = Math.max(0.04, rpmFrac);
    rig.rpmBar.position.x = -0.12 * (1 - rig.rpmBar.scale.x);
    rig.rpmBarMat.color.setHex(rpmFrac > 0.88 ? 16721476 : rpmFrac > 0.65 ? 16760344 : 3597055);
    if (rig.dashCtx && rig.dashTex) {
      const kmhInt = Math.round(vehicle.speedKmh || 0);
      const gearTxt = vehicle.reversing ? "R" : String(vehicle.gear || 1);
      const rpmHundreds = Math.round((vehicle.rpm || 1000) / 100) * 100;
      const key = `${kmhInt}|${gearTxt}|${rpmHundreds}`;
      if (rig.lastDashKey !== key) {
        rig.lastDashKey = key;
        const ctx = rig.dashCtx;
        ctx.fillStyle = "#080c13";
        ctx.fillRect(0, 0, 256, 96);
        ctx.strokeStyle = "rgba(70,220,255,0.28)";
        ctx.lineWidth = 2;
        ctx.strokeRect(3, 3, 250, 90);
        ctx.fillStyle = rpmFrac > 0.92 ? "#ff2a4b" : "#ffde39";
        ctx.font = "900 56px 'Bahnschrift', 'Segoe UI', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(gearTxt, 52, 52);
        ctx.fillStyle = "#f4f8ff";
        ctx.font = "800 44px 'Bahnschrift', 'Segoe UI', sans-serif";
        ctx.textAlign = "right";
        ctx.fillText(String(kmhInt).padStart(3, " "), 212, 46);
        ctx.fillStyle = "#6ad8ff";
        ctx.font = "700 13px sans-serif";
        ctx.fillText("KM/H", 246, 36);
        ctx.fillStyle = "rgba(255,255,255,0.55)";
        ctx.fillText(`${rpmHundreds}`, 246, 62);
        rig.dashTex.needsUpdate = true;
      }
    }
    if (this.rainActive || vehicle.surface?.id === "water") {
      this._wiperClock += dt * 4.4;
      const sweep = Math.sin(this._wiperClock) * 0.5 + 0.5;
      rig.wiperPivot.rotation.z = 1.12 - sweep * 1.95;
    } else {
      rig.wiperPivot.rotation.z += (1.18 - rig.wiperPivot.rotation.z) * Math.min(1, 6 * dt);
    }
  }
  dispose() {
    if (this.cockpitRig) {
      this.camera.remove(this.cockpitRig.root);
      this.cockpitRig = null;
    }
    for (const d of this._cockpitDisposables) {
      d?.dispose?.();
    }
    this._cockpitDisposables.length = 0;
  }
}
// packages/vehicle-3d/RaceDirector.js
import * as THREE8 from "three";
var SKILL_CHAIN_WINDOW = 4.5;
var MAX_CHAIN_MULTIPLIER = 10;
function makeChalkStartLineTexture() {
  if (typeof document === "undefined")
    return null;
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 64;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 512, 64);
  const g = ctx.createLinearGradient(0, 0, 0, 64);
  g.addColorStop(0, "rgba(245, 236, 220, 0.0)");
  g.addColorStop(0.24, "rgba(245, 236, 220, 0.58)");
  g.addColorStop(0.5, "rgba(255, 248, 235, 0.72)");
  g.addColorStop(0.76, "rgba(245, 236, 220, 0.58)");
  g.addColorStop(1, "rgba(245, 236, 220, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(16, 8, 480, 48);
  ctx.globalCompositeOperation = "destination-out";
  for (let i = 0;i < 90; i++) {
    const x = i * 73 % 490 + 10;
    const y = i * 29 % 56;
    ctx.fillStyle = `rgba(0,0,0,${0.12 + i % 5 * 0.07})`;
    ctx.fillRect(x, y, 8 + i % 14, 6 + i % 8);
  }
  const tex = new THREE8.CanvasTexture(c);
  tex.colorSpace = THREE8.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}
function makeFlagPennantTexture() {
  if (typeof document === "undefined")
    return null;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 128, 128);
  grad.addColorStop(0, "#ff007a");
  grad.addColorStop(0.55, "#ff5518");
  grad.addColorStop(1, "#ffc41f");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = "rgba(255,255,255,0.88)";
  ctx.beginPath();
  ctx.moveTo(0, 18);
  ctx.lineTo(128, 44);
  ctx.lineTo(128, 62);
  ctx.lineTo(0, 36);
  ctx.closePath();
  ctx.fill();
  const tex = new THREE8.CanvasTexture(c);
  tex.colorSpace = THREE8.SRGBColorSpace;
  return tex;
}

class RaceDirector {
  constructor(terrain, trackData, events = null) {
    this.terrain = terrain;
    this.trackData = trackData;
    this.events = events;
    this.totalLaps = trackData.laps ?? 2;
    this.checkpoints = (trackData.checkpoints || []).map((cp, idx) => {
      const info = terrain.sampleAt(cp.x, cp.z);
      return {
        index: idx,
        x: cp.x,
        y: info.y,
        z: cp.z,
        dirX: cp.dirX,
        dirZ: cp.dirZ,
        rx: -cp.dirZ,
        rz: cp.dirX,
        width: cp.width ?? terrain.roadWidth * 1.45,
        isStart: !!cp.isStart
      };
    });
    this.state = "idle";
    this.countdown = 3.2;
    this.lastBeep = 4;
    this.raceTime = 0;
    this.racers = [];
    this.standings = [];
    this._standingsCmp = (a, b) => {
      if (a.finished && b.finished)
        return a.finishTime - b.finishTime;
      if (a.finished)
        return -1;
      if (b.finished)
        return 1;
      return b.totalProgress - a.totalProgress;
    };
    this._playerState = {
      state: "idle",
      countdown: 0,
      raceTime: 0,
      lapTime: 0,
      rank: 1,
      totalRacers: 0,
      lap: 1,
      totalLaps: this.totalLaps,
      checkpoint: 0,
      checkpointPos: null,
      isFinishNext: false,
      totalCheckpoints: this.checkpoints.length,
      distToCp: 0,
      progressPct: 0,
      wrongWay: false,
      bestLap: Infinity,
      maxAirTime: 0,
      skillScore: 0,
      chainPoints: 0,
      chainMultiplier: 1,
      chainTimeFrac: 0
    };
    this._resetSkillState();
    this.gateGroup = new THREE8.Group;
    this.gateGroup.name = "race_checkpoint_gates";
    this.flagPosts = [];
    this._flareTimer = 0;
    this._windClock = 0;
    this._buildCheckpointGates();
  }
  _buildCheckpointGates() {
    const startCp = this.checkpoints.find((c) => c.isStart);
    if (startCp) {
      const lineGeo = new THREE8.PlaneGeometry(startCp.width * 0.92, 2.2);
      lineGeo.rotateX(-Math.PI / 2);
      const lineMat = new THREE8.MeshBasicMaterial({
        map: makeChalkStartLineTexture(),
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2
      });
      const line = new THREE8.Mesh(lineGeo, lineMat);
      line.position.set(startCp.x, startCp.y + 0.08, startCp.z);
      line.rotation.y = Math.atan2(startCp.dirX, startCp.dirZ);
      this.gateGroup.add(line);
    }
    const poleGeo = new THREE8.CylinderGeometry(0.055, 0.085, 4.6, 8);
    poleGeo.translate(0, 2.3, 0);
    const basePotGeo = new THREE8.CylinderGeometry(0.28, 0.36, 0.32, 10);
    basePotGeo.translate(0, 0.16, 0);
    const flagGeo = new THREE8.PlaneGeometry(1.35, 2.35, 3, 2);
    flagGeo.translate(0.68, 3.35, 0);
    const poleMat = new THREE8.MeshStandardMaterial({
      color: 16729344,
      emissive: 5574656,
      emissiveIntensity: 0.45,
      roughness: 0.35,
      metalness: 0.15
    });
    const basePotMat = new THREE8.MeshStandardMaterial({
      color: 2499624,
      emissive: 16720469,
      emissiveIntensity: 0.55,
      roughness: 0.52,
      metalness: 0.65
    });
    const flagMat = new THREE8.MeshStandardMaterial({
      map: makeFlagPennantTexture(),
      emissive: 16719976,
      emissiveIntensity: 0.28,
      roughness: 0.52,
      side: THREE8.DoubleSide
    });
    for (let i = 0;i < this.checkpoints.length; i++) {
      const cp = this.checkpoints[i];
      if (cp.isStart)
        continue;
      const halfSpan = cp.width * 0.5;
      const gateYaw = Math.atan2(cp.dirX, cp.dirZ);
      for (const side of [-1, 1]) {
        const gx = cp.x + cp.rx * side * halfSpan;
        const gz = cp.z + cp.rz * side * halfSpan;
        const gy = this.terrain.sampleAt(gx, gz).y - 0.05;
        const pot = new THREE8.Mesh(basePotGeo, basePotMat);
        pot.position.set(gx, gy, gz);
        pot.castShadow = true;
        this.gateGroup.add(pot);
        const pivot = new THREE8.Group;
        pivot.position.set(gx, gy + 0.12, gz);
        pivot.rotation.y = gateYaw + (side > 0 ? Math.PI : 0);
        const pole = new THREE8.Mesh(poleGeo, poleMat);
        pole.castShadow = true;
        const flag = new THREE8.Mesh(flagGeo, flagMat);
        flag.castShadow = true;
        pivot.add(pole, flag);
        this.gateGroup.add(pivot);
        this.flagPosts.push({
          cpIndex: i,
          side,
          x: gx,
          y: gy,
          z: gz,
          pivot,
          flag,
          tiltX: 0,
          tiltZ: 0,
          velX: 0,
          velZ: 0
        });
      }
    }
  }
  _resetSkillState() {
    this.skillScore = 0;
    this.chainPoints = 0;
    this.chainMultiplier = 1;
    this.chainSkills = 0;
    this.chainTimer = 0;
    this._driftTimer = 0;
    this._speedTimer = 0;
    this._draftTimer = 0;
    this._nearMissCooldown = 0;
    this._waterCooldown = 0;
    this._justSmashedCount = 0;
    this._smashAirComboWindow = 0;
  }
  awardExternalSkill(label, points, { isSmash = false } = {}) {
    if (this.state !== "racing")
      return;
    if (isSmash) {
      this._justSmashedCount++;
      this._smashAirComboWindow = 1.6;
    }
    this._awardSkill(label, points);
  }
  breakSkillChain() {
    if (this.chainSkills === 0 || this.chainPoints <= 0)
      return;
    const lost = this.chainPoints * this.chainMultiplier;
    this.chainPoints = 0;
    this.chainMultiplier = 1;
    this.chainSkills = 0;
    this.chainTimer = 0;
    this.events?.emit("race:skillBreak", { lost });
  }
  setupGrid(entries) {
    this.racers = [];
    const totalLen = this.terrain.totalLength;
    for (let i = 0;i < entries.length; i++) {
      const e = entries[i];
      const row = Math.floor(i / 2);
      const col = i % 2 === 0 ? -1 : 1;
      const gridS = totalLen - (9.2 + row * 7.6);
      const pt = this.terrain.pointAtDistance(gridS);
      const lat = col * 2.45;
      const sx = pt.x + pt.rx * lat;
      const sz = pt.z + pt.rz * lat;
      e.vehicle.reset(sx, sz, pt.yaw);
      this.racers.push({
        id: e.id || e.vehicle.id,
        name: e.name || e.vehicle.name,
        carName: e.carName || e.vehicle.name,
        vehicle: e.vehicle,
        isPlayer: !!e.isPlayer,
        lap: 1,
        nextCp: 1 % this.checkpoints.length,
        passedCps: 0,
        totalProgress: -9.2 - row * 7.6,
        finished: false,
        finishTime: 0,
        lapStart: 0,
        bestLap: Infinity,
        maxAirTime: 0,
        currentAirPeak: 0,
        wrongWay: false,
        lastValidCp: 0,
        missedTimer: 0
      });
    }
    for (let i = 0;i < this.flagPosts.length; i++) {
      const fp = this.flagPosts[i];
      fp.tiltX = 0;
      fp.tiltZ = 0;
      fp.velX = 0;
      fp.velZ = 0;
      fp.pivot.rotation.x = 0;
      fp.pivot.rotation.z = 0;
    }
    this.state = "countdown";
    this.countdown = 3;
    this.lastBeep = 4;
    this.raceTime = 0;
    this._resetSkillState();
    this._prevPlayerRank = entries.length;
    this._sortStandings();
  }
  _awardSkill(label, points) {
    this.chainPoints += points;
    this.chainMultiplier = this.chainSkills === 0 ? 1 : Math.min(MAX_CHAIN_MULTIPLIER, this.chainMultiplier + 1);
    this.chainSkills++;
    this.chainTimer = SKILL_CHAIN_WINDOW;
    this.events?.emit("race:skill", {
      label,
      points,
      chainPoints: this.chainPoints,
      multiplier: this.chainMultiplier
    });
  }
  _bankSkillChain() {
    if (this.chainSkills === 0)
      return;
    const banked = this.chainPoints * this.chainMultiplier;
    this.skillScore += banked;
    this.events?.emit("race:skillBank", { banked, total: this.skillScore });
    this.chainPoints = 0;
    this.chainMultiplier = 1;
    this.chainSkills = 0;
    this.chainTimer = 0;
  }
  respawnRacer(racer) {
    const cp = this.checkpoints[racer.lastValidCp] || this.checkpoints[0];
    const yaw = Math.atan2(cp.dirX, cp.dirZ);
    racer.vehicle.reset(cp.x, cp.z, yaw);
  }
  emitCheckpointFlares(vfx, dt) {
    if (!vfx || this.flagPosts.length === 0)
      return;
    this._flareTimer += dt;
    if (this._flareTimer < 0.22)
      return;
    this._flareTimer = 0;
    let player = null;
    for (let i = 0;i < this.racers.length; i++) {
      if (this.racers[i].isPlayer) {
        player = this.racers[i];
        break;
      }
    }
    if (!player)
      return;
    const activeIdx = player.nextCp;
    const lookIdx = (activeIdx + 1) % Math.max(1, this.checkpoints.length);
    for (let i = 0;i < this.flagPosts.length; i++) {
      const fp = this.flagPosts[i];
      const isPrimary = fp.cpIndex === activeIdx;
      if (!isPrimary && fp.cpIndex !== lookIdx)
        continue;
      if (!isPrimary && Math.random() > 0.45)
        continue;
      const flareColor = isPrimary ? fp.side < 0 ? 16719736 : 16734740 : 16743208;
      vfx.spawnPuff(fp.x + (Math.random() - 0.5) * 0.35, fp.y + 0.55, fp.z + (Math.random() - 0.5) * 0.35, (Math.random() - 0.5) * 1.1 + 0.45, isPrimary ? 5.2 + Math.random() * 2.4 : 3.6 + Math.random() * 1.6, (Math.random() - 0.5) * 1.1, flareColor, isPrimary ? 0.65 : 0.55, isPrimary ? 4.8 : 3.4, isPrimary ? 1.75 : 1.25, isPrimary ? 0.66 : 0.4, 0.8, fp.y, 2.9);
    }
  }
  update(dt) {
    if (this.state === "idle")
      return;
    this._windClock += dt;
    const hPole = Math.min(dt, 0.033);
    for (let i = 0;i < this.flagPosts.length; i++) {
      const fp = this.flagPosts[i];
      for (let r = 0;r < this.racers.length; r++) {
        const v = this.racers[r].vehicle;
        const dx = fp.x - v.position.x;
        const dz = fp.z - v.position.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 5.8 && v.speedKmh > 8) {
          if (Math.abs(fp.tiltX) < 0.35 && Math.abs(fp.tiltZ) < 0.35 && this.racers[r].isPlayer && this.state === "racing") {
            this._awardSkill("擦旗过弯", 200);
          }
          fp.velX += v.velocity.z * 0.22;
          fp.velZ -= v.velocity.x * 0.22;
        }
      }
      fp.velX += (-fp.tiltX * 26 - fp.velX * 5.2) * hPole;
      fp.velZ += (-fp.tiltZ * 26 - fp.velZ * 5.2) * hPole;
      fp.tiltX = Math.max(-1.25, Math.min(1.25, fp.tiltX + fp.velX * hPole));
      fp.tiltZ = Math.max(-1.25, Math.min(1.25, fp.tiltZ + fp.velZ * hPole));
      fp.pivot.rotation.x = fp.tiltX;
      fp.pivot.rotation.z = fp.tiltZ;
      fp.flag.rotation.y = Math.sin(this._windClock * 7.5 + i * 1.3) * 0.16;
    }
    if (this.state === "countdown") {
      this.countdown -= dt;
      const whole = Math.ceil(this.countdown);
      if (whole < this.lastBeep && whole >= 1) {
        this.lastBeep = whole;
        this.events?.emit("race:countdown", { count: whole });
      }
      if (this.countdown <= 0) {
        this.state = "racing";
        this.raceTime = 0;
        for (const r of this.racers)
          r.lapStart = 0;
        this.events?.emit("race:go", {});
      }
      return;
    }
    if (this.state === "racing") {
      this.raceTime += dt;
    }
    const nCp = this.checkpoints.length;
    for (const r of this.racers) {
      if (r.finished)
        continue;
      const v = r.vehicle;
      if (v.airTime > r.currentAirPeak) {
        r.currentAirPeak = v.airTime;
        if (v.airTime > r.maxAirTime)
          r.maxAirTime = v.airTime;
      } else if (v.groundedCount > 0 && r.currentAirPeak > 0.42) {
        if (r.isPlayer && this.state === "racing") {
          if (this._smashAirComboWindow > 0) {
            this._awardSkill("袋鼠跳连击", 1000);
            this._smashAirComboWindow = 0;
          } else if (r.currentAirPeak > 1.2) {
            this._awardSkill("终极腾空技术", 1500);
          } else if (r.currentAirPeak > 0.78) {
            this._awardSkill("超级腾空技术", 900);
          } else {
            this._awardSkill("腾空技术", 500);
          }
        }
        r.currentAirPeak = 0;
      }
      if (r.isPlayer && this.state === "racing") {
        if ((v.lastWallHitSpeed || 0) > 10.5 && this.chainSkills > 0) {
          this.breakSkillChain();
        }
        if (this.chainTimer > 0) {
          this.chainTimer -= dt;
          if (this.chainTimer <= 0)
            this._bankSkillChain();
        }
        if (this._waterCooldown > 0)
          this._waterCooldown -= dt;
        if (this._nearMissCooldown > 0)
          this._nearMissCooldown -= dt;
        if (this._smashAirComboWindow > 0)
          this._smashAirComboWindow -= dt;
        if (v.groundedCount > 0 && v.slipRatio > 0.28 && v.speedKmh > 48) {
          this._driftTimer += dt;
          if (this._driftTimer > 0.68) {
            this._driftTimer = 0;
            if (v.handbraking)
              this._awardSkill("手刹漂移技术", 450);
            else if (v.speedKmh > 125)
              this._awardSkill("极速漂移技术", 600);
            else
              this._awardSkill("侧滑漂移技术", 350);
          }
        } else {
          this._driftTimer = Math.max(0, this._driftTimer - dt * 1.5);
        }
        if (v.groundedCount > 0 && v.surface?.id === "water" && v.speedKmh > 60 && this._waterCooldown <= 0) {
          this._waterCooldown = 4;
          this._awardSkill("破浪涉水技术", 450);
        }
        if (v.speedKmh > 175 && !r.wrongWay) {
          this._speedTimer += dt;
          if (this._speedTimer > 2) {
            this._speedTimer = 0;
            this._awardSkill(v.speedKmh > 205 ? "终极极速技术" : "极速技术", v.speedKmh > 205 ? 600 : 300);
          }
        } else {
          this._speedTimer = Math.max(0, this._speedTimer - dt);
        }
        const vsy = Math.sin(v.yaw);
        const vcy = Math.cos(v.yaw);
        let draftingNow = false;
        for (let k = 0;k < this.racers.length; k++) {
          const other = this.racers[k];
          if (other === r)
            continue;
          const ov = other.vehicle;
          const dx = ov.position.x - v.position.x;
          const dz = ov.position.z - v.position.z;
          const d = Math.hypot(dx, dz);
          if (d < 3.1 || d > 24)
            continue;
          const fwd = dx * vsy + dz * vcy;
          const lat = Math.abs(dx * vcy - dz * vsy);
          if (fwd > 4 && fwd < 22 && lat < 2.4 && v.speedKmh > 95 && ov.speedKmh > 80) {
            draftingNow = true;
          }
          if (this._nearMissCooldown <= 0 && Math.abs(fwd) < 2.8 && lat >= 3.15 && lat <= 4.65 && (v.speedKmh - ov.speedKmh > 24 || v.speedKmh > 145)) {
            this._nearMissCooldown = 3.5;
            this._awardSkill("惊险擦肩", 400);
          }
        }
        if (draftingNow) {
          this._draftTimer += dt;
          if (this._draftTimer > 1.25) {
            this._draftTimer = 0;
            this._awardSkill("尾流技术", 300);
          }
        } else {
          this._draftTimer = Math.max(0, this._draftTimer - dt * 1.5);
        }
      }
      const cp = this.checkpoints[r.nextCp];
      if (cp) {
        const dx = v.position.x - cp.x;
        const dz = v.position.z - cp.z;
        const along = dx * cp.dirX + dz * cp.dirZ;
        const across = Math.abs(dx * cp.rx + dz * cp.rz);
        const hitRadius = cp.width * 0.54 + 2.6;
        if (Math.abs(along) < 14.5 && across < hitRadius) {
          r.missedTimer = 0;
          r.lastValidCp = r.nextCp;
          r.passedCps++;
          const crossedStart = r.nextCp === 0;
          r.nextCp = (r.nextCp + 1) % nCp;
          if (crossedStart && r.passedCps >= nCp) {
            const lapDuration = this.raceTime - r.lapStart;
            if (lapDuration < r.bestLap)
              r.bestLap = lapDuration;
            r.lapStart = this.raceTime;
            if (r.lap >= this.totalLaps) {
              r.finished = true;
              r.finishTime = this.raceTime;
              if (r.isPlayer) {
                this._bankSkillChain();
                this.state = "finished";
                this._sortStandings();
                const rank = this.standings.findIndex((s) => s === r) + 1;
                this.events?.emit("race:finish", {
                  rank,
                  time: r.finishTime,
                  bestLap: r.bestLap,
                  maxAirTime: r.maxAirTime,
                  skillScore: this.skillScore,
                  standings: this.standings
                });
              }
            } else {
              r.lap++;
              if (r.isPlayer) {
                this.events?.emit("race:lap", { lap: r.lap, totalLaps: this.totalLaps, lapDuration });
              }
            }
          } else if (r.isPlayer) {
            this.events?.emit("race:checkpoint", {
              index: r.lastValidCp,
              next: r.nextCp,
              total: nCp
            });
          }
        } else if (along > 22 && along < 140 && across >= hitRadius) {
          if (r.missedTimer === 0 && r.isPlayer) {
            this.events?.emit("race:missedCheckpoint", { index: r.nextCp });
          }
          r.missedTimer += dt;
          if (r.missedTimer > (r.isPlayer ? 2.8 : 1.2)) {
            r.missedTimer = 0;
            const yaw = Math.atan2(cp.dirX, cp.dirZ);
            r.vehicle.reset(cp.x - cp.dirX * 6, cp.z - cp.dirZ * 6, yaw);
          }
        } else if (along < 10) {
          r.missedTimer = 0;
        }
      }
      const nextCp = this.checkpoints[r.nextCp];
      const distToNext = nextCp ? Math.hypot(v.position.x - nextCp.x, v.position.z - nextCp.z) : 0;
      r.totalProgress = r.passedCps * 1000 - distToNext;
      if (r.isPlayer) {
        const nearest = this.terrain.closestTrackPoint(v.position.x, v.position.z, 2);
        const hDot = Math.sin(v.yaw) * nearest.sample.tx + Math.cos(v.yaw) * nearest.sample.tz;
        r.wrongWay = v.speed > 4 && hDot < -0.45;
      }
    }
    this._sortStandings();
    if (this.state === "racing") {
      const pIdx = this.standings.findIndex((r) => r.isPlayer);
      if (pIdx >= 0) {
        const curRank = pIdx + 1;
        if (this.raceTime > 1.8 && curRank < this._prevPlayerRank) {
          this._awardSkill("超车", 500);
        }
        this._prevPlayerRank = curRank;
      }
    }
  }
  _sortStandings() {
    if (this.standings.length !== this.racers.length) {
      this.standings.length = this.racers.length;
    }
    for (let i = 0;i < this.racers.length; i++) {
      this.standings[i] = this.racers[i];
    }
    this.standings.sort(this._standingsCmp);
  }
  getPlayerState() {
    let player = null;
    for (let i = 0;i < this.racers.length; i++) {
      if (this.racers[i].isPlayer) {
        player = this.racers[i];
        break;
      }
    }
    if (!player)
      return null;
    let rank = 1;
    for (let i = 0;i < this.standings.length; i++) {
      if (this.standings[i] === player) {
        rank = i + 1;
        break;
      }
    }
    const cp = this.checkpoints[player.nextCp];
    const distToCp = cp ? Math.hypot(player.vehicle.position.x - cp.x, player.vehicle.position.z - cp.z) : 0;
    const totalCps = this.checkpoints.length * this.totalLaps;
    const progressPct = Math.min(100, Math.round(player.passedCps / Math.max(1, totalCps) * 100));
    const out = this._playerState;
    out.state = this.state;
    out.countdown = Math.max(0, this.countdown);
    out.raceTime = this.raceTime;
    out.lapTime = this.state === "racing" ? this.raceTime - player.lapStart : 0;
    out.rank = rank;
    out.totalRacers = this.racers.length;
    out.lap = player.lap;
    out.totalLaps = this.totalLaps;
    out.checkpoint = player.nextCp;
    out.checkpointPos = cp || null;
    out.isFinishNext = player.nextCp === 0 && player.lap >= this.totalLaps && player.passedCps > 0;
    out.totalCheckpoints = this.checkpoints.length;
    out.distToCp = distToCp;
    out.progressPct = progressPct;
    out.wrongWay = player.wrongWay;
    out.bestLap = player.bestLap;
    out.maxAirTime = player.maxAirTime;
    out.skillScore = this.skillScore;
    out.chainPoints = this.chainPoints;
    out.chainMultiplier = this.chainMultiplier;
    out.chainTimeFrac = this.chainSkills > 0 ? Math.max(0, this.chainTimer / SKILL_CHAIN_WINDOW) : 0;
    return out;
  }
}
// packages/vehicle-3d/DrivingLine.js
import * as THREE9 from "three";
var GRAVITY2 = 9.81;
var LATERAL_GRIP = 1.04;
var BRAKE_DECEL = 8.2;
var SLICE_TARGET = 1.2;
var CHEVRON_TARGET = 2.4;
var HALF_WIDTH = 0.76;
var LIFT = 0.09;
var LOOK_BEHIND = 0;
var FADE_IN_START = 3.2;
var FADE_IN_END = 10.5;
var LOOK_AHEAD = 125;
var CURVE_SPAN = 8;
var MAX_TARGET = 62;
var COLOR_GO = new THREE9.Color(0.06, 0.56, 0.96).multiplyScalar(1.65);
var COLOR_LIFT = new THREE9.Color(1, 0.68, 0.05).multiplyScalar(1.95);
var COLOR_BRAKE = new THREE9.Color(1, 0.09, 0.07).multiplyScalar(2.15);
var DRIVING_LINE_MODES = ["full", "braking", "off"];
function makeChevronTexture() {
  if (typeof document === "undefined")
    return null;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 192;
  const ctx = c.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 128, 0);
  grad.addColorStop(0, "rgba(255,255,255,0.0)");
  grad.addColorStop(0.14, "rgba(255,255,255,0.92)");
  grad.addColorStop(0.5, "rgba(255,255,255,1.0)");
  grad.addColorStop(0.86, "rgba(255,255,255,0.92)");
  grad.addColorStop(1, "rgba(255,255,255,0.0)");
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
  const tex = new THREE9.CanvasTexture(c);
  tex.colorSpace = THREE9.SRGBColorSpace;
  tex.wrapS = THREE9.ClampToEdgeWrapping;
  tex.wrapT = THREE9.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

class DrivingLine {
  constructor(scene) {
    this.scene = scene;
    this.mode = "full";
    this.terrain = null;
    this.maxSlices = Math.ceil((LOOK_AHEAD + LOOK_BEHIND) / SLICE_TARGET) + 3;
    const nv = this.maxSlices * 2;
    this._pos = new THREE9.BufferAttribute(new Float32Array(nv * 3), 3).setUsage(THREE9.DynamicDrawUsage);
    this._uv = new THREE9.BufferAttribute(new Float32Array(nv * 2), 2).setUsage(THREE9.DynamicDrawUsage);
    this._col = new THREE9.BufferAttribute(new Float32Array(nv * 4), 4).setUsage(THREE9.DynamicDrawUsage);
    const index = [];
    for (let k = 0;k < this.maxSlices - 1; k++) {
      const a = 2 * k;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const geo = new THREE9.BufferGeometry;
    geo.setAttribute("position", this._pos);
    geo.setAttribute("uv", this._uv);
    geo.setAttribute("color", this._col);
    geo.setIndex(index);
    geo.setDrawRange(0, 0);
    const mat = new THREE9.MeshBasicMaterial({
      map: makeChevronTexture(),
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE9.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      fog: false
    });
    this.mesh = new THREE9.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
    this._tmp = new THREE9.Color;
  }
  setMode(mode) {
    this.mode = DRIVING_LINE_MODES.includes(mode) ? mode : "full";
    if (this.mode === "off")
      this.mesh.geometry.setDrawRange(0, 0);
  }
  cycleMode() {
    const i = DRIVING_LINE_MODES.indexOf(this.mode);
    this.setMode(DRIVING_LINE_MODES[(i + 1) % DRIVING_LINE_MODES.length]);
    return this.mode;
  }
  setTerrain(terrain) {
    this.terrain = terrain;
    const total = terrain.totalLength;
    const n = terrain.sampleCount;
    const ds = total / n;
    const vSample = new Float32Array(n);
    const rawApex = new Float32Array(n);
    for (let i = 0;i < n; i++) {
      const a = terrain.samples[(i - CURVE_SPAN + n) % n];
      const b = terrain.samples[i];
      const c = terrain.samples[(i + CURVE_SPAN) % n];
      const turn = Math.acos(Math.max(-1, Math.min(1, a.tx * b.tx + a.tz * b.tz)));
      const radius = turn > 0.0001 ? 2 * CURVE_SPAN * ds / turn * 1.22 : Infinity;
      vSample[i] = Math.min(MAX_TARGET, Math.sqrt(LATERAL_GRIP * GRAVITY2 * radius));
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
    for (let i = 0;i < n; i++) {
      let acc = 0;
      for (let w = -win;w <= win; w++)
        acc += rawApex[(i + w + n) % n];
      smoothApex[i] = acc / (win * 2 + 1);
    }
    for (let pass = 0;pass < 2; pass++) {
      for (let k = n - 1;k >= 0; k--) {
        const next = vSample[(k + 1) % n];
        const reach = Math.sqrt(next * next + 2 * BRAKE_DECEL * ds);
        if (reach < vSample[k])
          vSample[k] = reach;
      }
    }
    this.vSample = vSample;
    const slices = Math.max(8, Math.round(total / SLICE_TARGET));
    this.slices = slices;
    this.sliceLen = total / slices;
    this.chevronLen = total / Math.max(1, Math.round(total / CHEVRON_TARGET));
    this.sliceCenter = new Float32Array(slices * 5);
    this.edges = new Float32Array(slices * 6);
    this.vSlice = new Float32Array(slices);
    for (let k = 0;k < slices; k++) {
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
    const kStart = (k0 % this.slices + this.slices) % this.slices;
    const startApex = this.sliceCenter[kStart * 5 + 4];
    const maxTrackLat = terrain.halfWidth * 0.78;
    const clampedCarLat = Math.max(-maxTrackLat, Math.min(maxTrackLat, closest.lateral));
    const leadDelta = clampedCarLat - startApex;
    const needLeadBlend = Math.abs(leadDelta) > 0.25;
    const pos = this._pos.array;
    const uv = this._uv.array;
    const col = this._col.array;
    for (let j = 0;j < count; j++) {
      const kAbs = k0 + j;
      const k = (kAbs % this.slices + this.slices) % this.slices;
      const s = kAbs * this.sliceLen;
      const ahead = s - closest.s;
      const p = j * 6;
      if (needLeadBlend && ahead < 22) {
        const u = Math.max(0, Math.min(1, ahead / 22));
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
      if (over <= 0)
        this._tmp.copy(COLOR_GO);
      else if (over < 4.5)
        this._tmp.copy(COLOR_GO).lerp(COLOR_LIFT, over / 4.5);
      else if (over < 12)
        this._tmp.copy(COLOR_LIFT).lerp(COLOR_BRAKE, (over - 4.5) / 7.5);
      else
        this._tmp.copy(COLOR_BRAKE);
      const fadeIn = THREE9.MathUtils.smoothstep(ahead, FADE_IN_START, FADE_IN_END);
      const fadeOut = 1 - THREE9.MathUtils.smoothstep(ahead, LOOK_AHEAD * 0.55, LOOK_AHEAD);
      let alpha = 0.72 * fadeIn * fadeOut;
      if (over > 0)
        alpha = Math.min(0.92, alpha + 0.16);
      if (braking)
        alpha *= THREE9.MathUtils.smoothstep(over, 0.5, 4);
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
// packages/vehicle-3d/AiRacer.js
var GRAVITY3 = 9.81;
var AI_DIFFICULTIES = {
  novice: { label: "新手", skill: 0.84, rubberCatchup: 0.02, rubberWait: 0.14 },
  skilled: { label: "老手", skill: 0.93, rubberCatchup: 0.05, rubberWait: 0.1 },
  expert: { label: "专家", skill: 1, rubberCatchup: 0.08, rubberWait: 0.07 },
  unbeatable: { label: "不可战胜", skill: 1.06, rubberCatchup: 0.11, rubberWait: 0.03 }
};

class AiRacer {
  constructor(vehicle, terrain, opts = {}) {
    this.vehicle = vehicle;
    this.terrain = terrain;
    this.baseSkill = opts.skill ?? 0.98;
    this.skill = this.baseSkill;
    this.preferredLane = opts.laneOffset ?? 0;
    this.laneBias = Math.max(-2.2, Math.min(2.2, this.preferredLane * 0.35));
    this.passingCfg = opts.passingCfg || {};
    this.dynLineInterval = parseFloat(this.passingCfg.TimeBetweenDynamicLineUpdates || "0.14");
    this.reverseAfterStoppedSec = parseFloat(this.passingCfg.ReverseAfterBeingStoppedAvoidingForThisLong || "0.85");
    this.stoppedSpeedThreshold = parseFloat(this.passingCfg.SpeedConsideredStoppedWhenAvoiding || "1.2");
    this.reset();
    this._bakeTrackProfile();
  }
  reset() {
    this.dynLineTimer = 0;
    this.passOffset = 0;
    this.targetPassOffset = 0;
    this.committedPassSide = 0;
    this.passLockTimer = 0;
    this.obstacleOffset = 0;
    this.stuckTimer = 0;
    this.reverseTimer = 0;
    this.reverseSteer = 0;
    this.handbrakePulse = 0;
    this.raceS = 0;
    this.rubberMul = 1;
  }
  setDifficulty(presetKeyOrSkill) {
    if (typeof presetKeyOrSkill === "number") {
      this.skill = Math.max(0.75, Math.min(1.12, presetKeyOrSkill));
      return;
    }
    const p = AI_DIFFICULTIES[presetKeyOrSkill];
    if (p) {
      const spread = (this.baseSkill - 0.96) * 0.35;
      this.skill = Math.max(0.78, Math.min(1.1, p.skill + spread));
    }
  }
  _bakeTrackProfile() {
    const t = this.terrain;
    const n = t.sampleCount;
    const total = t.totalLength;
    const ds = total / Math.max(1, n);
    const span = Math.max(4, Math.min(10, Math.round(24 / Math.max(1, ds))));
    const signedCurv = new Float32Array(n);
    const rawApex = new Float32Array(n);
    const vProfile = new Float32Array(n);
    const maxCarSpd = Math.max(54, (this.vehicle?.maxSpeed || 60) * 1.04);
    const absShortSpan = Math.max(2, Math.round(9 / Math.max(1, ds)));
    for (let i = 0;i < n; i++) {
      const a = t.samples[(i - span + n) % n];
      const b = t.samples[i];
      const c = t.samples[(i + span) % n];
      const dtx = c.tx - a.tx;
      const dtz = c.tz - a.tz;
      const turnRight = dtx * b.rx + dtz * b.rz;
      const chord = Math.max(1, 2 * span * ds);
      signedCurv[i] = turnRight / chord;
      const sa = t.samples[(i - absShortSpan + n) % n];
      const sc = t.samples[(i + absShortSpan) % n];
      const localTurn = Math.hypot(sc.tx - sa.tx, sc.tz - sa.tz) / Math.max(1, 2 * absShortSpan * ds);
      const hw = t.halfWidth * (b.widthMul || 1);
      const usableHalf = Math.max(2, hw * 0.56);
      const aheadC = t.samples[(i + span * 2) % n];
      const upcomingTurn = (aheadC.tx - b.tx) * b.rx + (aheadC.tz - b.tz) * b.rz;
      const apexPull = Math.max(-1, Math.min(1, turnRight * 2.8)) * usableHalf;
      const entryWide = Math.abs(turnRight) < 0.06 ? -Math.max(-1, Math.min(1, upcomingTurn * 1.9)) * (usableHalf * 0.42) : 0;
      rawApex[i] = Math.max(-usableHalf, Math.min(usableHalf, apexPull + entryWide));
      const absCurv = Math.max(Math.abs(signedCurv[i]), localTurn * 0.92);
      const effRadius = absCurv > 0.0001 ? 1 / absCurv * 1.06 : 9999;
      const surfInfo = t.sampleAt(b.x, b.z);
      const surfMu = (surfInfo.surface?.frictionScale ?? 0.92) * 0.68;
      vProfile[i] = Math.min(maxCarSpd, Math.sqrt(surfMu * GRAVITY3 * effRadius));
    }
    const smoothApex = new Float32Array(n);
    const win = 5;
    for (let i = 0;i < n; i++) {
      let acc = 0;
      for (let k = -win;k <= win; k++) {
        acc += rawApex[(i + k + n) % n];
      }
      smoothApex[i] = acc / (win * 2 + 1);
    }
    const brakeDecel = 6.4;
    for (let pass = 0;pass < 2; pass++) {
      for (let i = n - 1;i >= 0; i--) {
        const nextV = vProfile[(i + 1) % n];
        const maxEntry = Math.sqrt(nextV * nextV + 2 * brakeDecel * ds);
        if (maxEntry < vProfile[i])
          vProfile[i] = maxEntry;
      }
    }
    this._ds = ds;
    this._signedCurv = signedCurv;
    this._apexOffset = smoothApex;
    this._vProfile = vProfile;
  }
  _sampleProfileAt(s, arr) {
    const n = this.terrain.sampleCount;
    const total = this.terrain.totalLength;
    const wrapped = (s % total + total) % total;
    const f = wrapped / this._ds;
    const i0 = Math.floor(f) % n;
    const t = f - Math.floor(f);
    return arr[i0] * (1 - t) + arr[(i0 + 1) % n] * t;
  }
  computeControls(dt, allVehicles = [], allowDrive = true, nextCheckpoint = null, progressDeltaToPlayer = 0) {
    if (!allowDrive) {
      return { throttle: 0, brake: 1, steer: 0, handbrake: true };
    }
    const v = this.vehicle;
    const t = this.terrain;
    const closest = t.closestTrackPoint(v.position.x, v.position.z, 3);
    this.raceS = closest.s;
    const sy = Math.sin(v.yaw);
    const cy = Math.cos(v.yaw);
    if (Math.abs(v.speed) < this.stoppedSpeedThreshold) {
      this.stuckTimer += dt;
      if (this.stuckTimer > this.reverseAfterStoppedSec) {
        this.reverseTimer = 0.95;
        this.stuckTimer = 0;
        this.reverseSteer = closest.lateral >= 0 ? 0.85 : -0.85;
      }
    } else {
      this.stuckTimer = Math.max(0, this.stuckTimer - dt * 2.5);
    }
    if (this.reverseTimer > 0) {
      this.reverseTimer -= dt;
      return { throttle: 0, brake: 1, steer: this.reverseSteer, handbrake: false };
    }
    let targetRubber = 1;
    if (progressDeltaToPlayer < -18) {
      targetRubber = 1 + Math.min(0.09, -progressDeltaToPlayer / 180 * 0.09);
    } else if (progressDeltaToPlayer > 95) {
      targetRubber = 1 - Math.min(0.08, (progressDeltaToPlayer - 95) / 220 * 0.08);
    }
    this.rubberMul += (targetRubber - this.rubberMul) * Math.min(1, dt * 2);
    if (this.passLockTimer > 0)
      this.passLockTimer = Math.max(0, this.passLockTimer - dt);
    this.dynLineTimer -= dt;
    let slipstreamBoost = 0;
    if (this.dynLineTimer <= 0) {
      this.dynLineTimer = this.dynLineInterval;
      let blockedAhead = false;
      let blockerLat = 0;
      let nearestAheadDist = 999;
      let challengerBehind = false;
      let challengerLat = 0;
      let sideRubPush = 0;
      for (let i = 0;i < allVehicles.length; i++) {
        const other = allVehicles[i];
        if (other === v)
          continue;
        const dx = other.position.x - v.position.x;
        const dz = other.position.z - v.position.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.1 || d > 28)
          continue;
        const fwdDot = dx * sy + dz * cy;
        const sideDot = dx * cy - dz * sy;
        if (fwdDot > 1.8 && fwdDot < 25 && Math.abs(sideDot) < 3.6) {
          if (fwdDot < nearestAheadDist) {
            nearestAheadDist = fwdDot;
            blockedAhead = true;
            blockerLat = closest.lateral - sideDot;
          }
        } else if (Math.abs(fwdDot) <= 3.6 && Math.abs(sideDot) < 3.5) {
          const awayR = sideDot >= 0 ? 1 : -1;
          sideRubPush += awayR * (3.5 - Math.abs(sideDot)) * 0.52;
        } else if (fwdDot < -1.8 && fwdDot > -17 && Math.abs(sideDot) < 5.2 && other.speed > v.speed - 2.5) {
          challengerBehind = true;
          challengerLat = closest.lateral - sideDot;
        }
      }
      const hw = t.halfWidth * (closest.sample.widthMul || 1);
      const safeEdge = Math.max(2.5, hw * 0.68);
      const upcomingCurv = this._sampleProfileAt(closest.s + 26, this._signedCurv);
      if (blockedAhead) {
        if (this.passLockTimer <= 0 || this.committedPassSide === 0) {
          const insideDir = upcomingCurv > 0.008 ? 1 : upcomingCurv < -0.008 ? -1 : 0;
          const roomRight = safeEdge - blockerLat;
          const roomLeft = safeEdge + blockerLat;
          if (insideDir === 1 && roomRight > 2.8)
            this.committedPassSide = 1;
          else if (insideDir === -1 && roomLeft > 2.8)
            this.committedPassSide = -1;
          else
            this.committedPassSide = roomRight >= roomLeft ? 1 : -1;
          this.passLockTimer = 1.65;
        }
        this.targetPassOffset = blockerLat + this.committedPassSide * 3.8 - this._sampleProfileAt(closest.s + 18, this._apexOffset);
      } else if (challengerBehind && Math.abs(upcomingCurv) > 0.007) {
        const insideSign = upcomingCurv > 0 ? 1 : -1;
        const defendLat = insideSign * Math.min(safeEdge * 0.65, 3.6);
        const blendedDef = challengerLat * 0.35 + defendLat * 0.65;
        this.targetPassOffset = blendedDef - this._sampleProfileAt(closest.s + 18, this._apexOffset) + sideRubPush;
      } else if (this.passLockTimer <= 0) {
        this.committedPassSide = 0;
        this.targetPassOffset = this.laneBias * 0.45 + sideRubPush;
      }
      let obsPush = 0;
      const obsList = t.obstacles;
      for (let i = 0;i < obsList.length; i++) {
        const ob = obsList[i];
        const dx = ob.x - v.position.x;
        const dz = ob.z - v.position.z;
        const fwd = dx * sy + dz * cy;
        if (fwd < 1 || fwd > 34)
          continue;
        const lat = dx * cy - dz * sy;
        const clearNeed = ob.radius + v.collisionRadius + 1.85;
        if (Math.abs(lat) < clearNeed) {
          const pushDir = lat >= 0 ? 1 : -1;
          const urgency = (1 - fwd / 34) * (clearNeed - Math.abs(lat) + 1.4);
          obsPush += pushDir * urgency * 1.6;
        }
      }
      this.obstacleOffset = Math.max(-safeEdge * 0.85, Math.min(safeEdge * 0.85, obsPush));
    }
    if (this.committedPassSide !== 0)
      slipstreamBoost = 1.8;
    this.passOffset += (this.targetPassOffset - this.passOffset) * Math.min(1, dt * 5.5);
    const spd = Math.max(0, v.speed);
    const lookDist = Math.max(12.5, Math.min(31, 10.5 + spd * 0.42));
    const targetS = closest.s + lookDist;
    const ahead = t.pointAtDistance(targetS);
    const maxLat = t.halfWidth * (ahead.widthMul || 1) * 0.65;
    let desiredLat = this._sampleProfileAt(targetS, this._apexOffset) * 0.78 + this.passOffset + this.obstacleOffset;
    desiredLat = Math.max(-maxLat, Math.min(maxLat, desiredLat));
    let tx = ahead.x + ahead.rx * desiredLat;
    let tz = ahead.z + ahead.rz * desiredLat;
    if (nextCheckpoint) {
      const cdx = nextCheckpoint.x - v.position.x;
      const cdz = nextCheckpoint.z - v.position.z;
      const cpDist = Math.hypot(cdx, cdz);
      if (cpDist < 72) {
        const blend = 1 - Math.max(0, (cpDist - 14) / 58);
        const safeGateHalf = Math.max(2.2, (nextCheckpoint.width || 22) * 0.36);
        const clampedGateLat = Math.max(-safeGateHalf, Math.min(safeGateHalf, desiredLat));
        const gx = nextCheckpoint.x + nextCheckpoint.rx * clampedGateLat;
        const gz = nextCheckpoint.z + nextCheckpoint.rz * clampedGateLat;
        tx += (gx - tx) * blend * 0.85;
        tz += (gz - tz) * blend * 0.85;
      }
    }
    const desiredYaw = Math.atan2(tx - v.position.x, tz - v.position.z);
    let headingErr = desiredYaw - v.yaw;
    while (headingErr > Math.PI)
      headingErr -= Math.PI * 2;
    while (headingErr < -Math.PI)
      headingErr += Math.PI * 2;
    const hSpd = Math.hypot(v.velocity.x, v.velocity.z);
    let velSlip = 0;
    if (hSpd > 6) {
      const velYaw = Math.atan2(v.velocity.x, v.velocity.z);
      velSlip = velYaw - v.yaw;
      while (velSlip > Math.PI)
        velSlip -= Math.PI * 2;
      while (velSlip < -Math.PI)
        velSlip += Math.PI * 2;
    }
    const counterSteer = Math.abs(velSlip) > 0.28 ? velSlip * 0.38 : 0;
    const steerCmd = headingErr * 2.45 + counterSteer - v.yawRate * 0.14;
    const steer = Math.max(-1, Math.min(1, steerCmd));
    const brakeProbeDist = Math.min(34, 6 + spd * 0.52);
    const profNow = this._sampleProfileAt(closest.s + 4, this._vProfile);
    const profMid = this._sampleProfileAt(closest.s + brakeProbeDist * 0.55, this._vProfile);
    const profAhead = this._sampleProfileAt(closest.s + brakeProbeDist, this._vProfile);
    const offTrackPenalty = Math.abs(closest.lateral) > t.halfWidth ? 0.82 : 1;
    const skillScale = (0.9 + (this.skill - 0.85) * 0.65) * this.rubberMul * offTrackPenalty;
    const targetSpeed = Math.min((v.maxSpeed || 62) * Math.min(1.04, skillScale), Math.min(profNow, profMid, profAhead) * skillScale + slipstreamBoost);
    let throttle = 0;
    let brake = 0;
    let handbrake = false;
    const speedDiff = targetSpeed - spd;
    if (speedDiff >= -0.8) {
      const slidePenalty = Math.abs(velSlip) > 0.62 ? 0.35 : 0;
      throttle = Math.max(0.35, Math.min(1, 1 - slidePenalty));
    } else {
      const overSpeed = -speedDiff;
      if (overSpeed > 2.2) {
        brake = Math.min(1, overSpeed * 0.14);
        throttle = 0;
      } else {
        throttle = 0.22;
      }
    }
    if (this.handbrakePulse > 0) {
      this.handbrakePulse -= dt;
      handbrake = true;
    } else if (Math.abs(headingErr) > 0.78 && spd > 24 && spd > targetSpeed + 3.5 && Math.abs(velSlip) < 0.32) {
      this.handbrakePulse = 0.14;
      handbrake = true;
    }
    return { throttle, brake, steer, handbrake };
  }
}
// packages/vehicle-3d/EngineAudio.js
class EngineAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.ready = false;
    this.audioDb = null;
    this.activeBankKey = "v6tt";
    this.decodedBanks = new Map;
    this.activeNodes = null;
    this.noiseBuf = null;
    this.gravelGain = null;
    this.gravelFilter = null;
    this.waterGain = null;
    this.waterFilter = null;
    this.fiBuffers = new Map;
    this.fiNode = null;
    this.boostPressure = 0;
    this.prevThrottle = 0;
    this.bovCooldown = 0;
    this.revSmooth = 1000;
  }
  setAudioDb(audioDb) {
    this.audioDb = audioDb;
  }
  setBank(bankKey) {
    if (!bankKey || bankKey === this.activeBankKey)
      return;
    this.activeBankKey = bankKey;
    if (this.ready) {
      this._ensureBankLoadedAndStarted(bankKey);
    }
  }
  unlock() {
    if (this.ready) {
      if (this.ctx && this.ctx.state === "suspended")
        this.ctx.resume().catch(() => {});
      return;
    }
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx)
      return;
    const ctx = new AudioCtx;
    this.ctx = ctx;
    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.34;
    master.connect(ctx.destination);
    this.master = master;
    const bufSize = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
    const ch = noiseBuf.getChannelData(0);
    for (let i = 0;i < bufSize; i++)
      ch[i] = Math.random() * 2 - 1;
    this.noiseBuf = noiseBuf;
    const gNoise = ctx.createBufferSource();
    gNoise.buffer = noiseBuf;
    gNoise.loop = true;
    const gFilt = ctx.createBiquadFilter();
    gFilt.type = "bandpass";
    gFilt.frequency.value = 680;
    gFilt.Q.value = 1.1;
    const gGain = ctx.createGain();
    gGain.gain.value = 0;
    gNoise.connect(gFilt).connect(gGain).connect(master);
    gNoise.start();
    this.gravelFilter = gFilt;
    this.gravelGain = gGain;
    const wNoise = ctx.createBufferSource();
    wNoise.buffer = noiseBuf;
    wNoise.loop = true;
    const wFilt = ctx.createBiquadFilter();
    wFilt.type = "lowpass";
    wFilt.frequency.value = 1100;
    const wGain = ctx.createGain();
    wGain.gain.value = 0;
    wNoise.connect(wFilt).connect(wGain).connect(master);
    wNoise.start();
    this.waterFilter = wFilt;
    this.waterGain = wGain;
    this.ready = true;
    this._ensureBankLoadedAndStarted(this.activeBankKey);
  }
  async _ensureBankLoadedAndStarted(bankKey) {
    if (!this.ctx || !this.audioDb || !this.audioDb[bankKey])
      return;
    let bank = this.decodedBanks.get(bankKey);
    if (!bank) {
      const spec = this.audioDb[bankKey];
      const decodeLayer = async (list) => {
        const out = [];
        for (const item of list || []) {
          try {
            const resp = await fetch(item.url);
            if (!resp.ok)
              continue;
            const arr = await resp.arrayBuffer();
            const buf = await this.ctx.decodeAudioData(arr);
            out.push({ rpm: item.rpm, buf });
          } catch (_) {}
        }
        out.sort((a, b) => a.rpm - b.rpm);
        return out;
      };
      const [acc, dec] = await Promise.all([decodeLayer(spec.acc), decodeLayer(spec.dec)]);
      bank = { acc, dec, params: spec.params || {} };
      this.decodedBanks.set(bankKey, bank);
    }
    const fiMap = this.audioDb.forcedInduction || {};
    const fiSpec = fiMap[bankKey] || (bankKey === "v6tt" ? fiMap.turbo_v6 : fiMap.supercharger_v8);
    const fiUrl = fiSpec?.url || fiSpec?.file;
    if (fiUrl && !this.fiBuffers.has(bankKey)) {
      try {
        const resp = await fetch(fiUrl);
        if (resp.ok) {
          const buf = await this.ctx.decodeAudioData(await resp.arrayBuffer());
          this.fiBuffers.set(bankKey, { buf, baseRpm: fiSpec.baseRpm || 8735 });
        }
      } catch (_) {}
    }
    if (bankKey !== this.activeBankKey)
      return;
    this._mountBankNodes(bank);
  }
  _stopActiveNodes() {
    if (this.fiNode) {
      try {
        this.fiNode.src.stop();
        this.fiNode.src.disconnect();
        this.fiNode.gain.disconnect();
      } catch (_) {}
      this.fiNode = null;
    }
    if (!this.activeNodes)
      return;
    for (const item of [...this.activeNodes.acc, ...this.activeNodes.dec]) {
      try {
        item.src.stop();
        item.src.disconnect();
        item.gain.disconnect();
      } catch (_) {}
    }
    this.activeNodes.bus?.disconnect();
    this.activeNodes = null;
  }
  _mountBankNodes(bank) {
    this._stopActiveNodes();
    if (!this.ctx || !this.master)
      return;
    const bus = this.ctx.createGain();
    bus.gain.value = 0.85;
    bus.connect(this.master);
    const spawnLayer = (samples) => samples.map((s) => {
      const src = this.ctx.createBufferSource();
      src.buffer = s.buf;
      src.loop = true;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      src.connect(gain).connect(bus);
      src.start(0, Math.random() * Math.max(0.05, s.buf.duration * 0.5));
      return { rpm: s.rpm, src, gain };
    });
    this.activeNodes = {
      bus,
      params: bank.params,
      acc: spawnLayer(bank.acc),
      dec: spawnLayer(bank.dec)
    };
    const fi = this.fiBuffers.get(this.activeBankKey);
    if (fi?.buf) {
      const src = this.ctx.createBufferSource();
      src.buffer = fi.buf;
      src.loop = true;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      src.connect(gain).connect(bus);
      src.start(0);
      this.fiNode = { src, gain, baseRpm: fi.baseRpm, isTurbo: this.activeBankKey === "v6tt" };
    }
  }
  setMuted(muted) {
    this.muted = !!muted;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.muted ? 0 : 0.34, this.ctx.currentTime, 0.04);
    }
  }
  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }
  _evalVolumeCurve(points, x) {
    if (!points || points.length === 0)
      return 1;
    if (x <= points[0][0])
      return points[0][1];
    for (let i = 1;i < points.length; i++) {
      if (x <= points[i][0]) {
        const [x0, y0] = points[i - 1];
        const [x1, y1] = points[i];
        const t = (x - x0) / Math.max(0.00001, x1 - x0);
        return y0 + (y1 - y0) * t;
      }
    }
    return points[points.length - 1][1];
  }
  update(vehicle, dt = 0.016) {
    if (!this.ready || !this.ctx || !vehicle)
      return;
    const now = this.ctx.currentTime;
    const targetRpm = Math.max(850, vehicle.rpm || 1000);
    this.revSmooth += (targetRpm - this.revSmooth) * Math.min(1, 14 * dt);
    const rpm = this.revSmooth;
    const throttle = vehicle.throttleInput ?? 0;
    const normRpm = Math.max(0, Math.min(1, (rpm - 900) / Math.max(2000, (vehicle.redlineRpm || 6500) - 900)));
    if (this.activeNodes) {
      const { acc, dec, params } = this.activeNodes;
      const thrVol = this._evalVolumeCurve(params.throttleCurve, throttle);
      const rpmVol = this._evalVolumeCurve(params.rpmCurve, normRpm);
      const baseVol = Math.min(1.15, thrVol * rpmVol * 0.72);
      const accMix = Math.max(0.12, Math.min(1, 0.15 + throttle * 0.85));
      const decMix = 1 - accMix * 0.82;
      const driveLayer = (nodes, layerGain) => {
        const n = nodes.length;
        if (n === 0)
          return;
        for (let i = 0;i < n; i++) {
          const cur = nodes[i];
          const prevRpm = i > 0 ? nodes[i - 1].rpm : cur.rpm - 1200;
          const nextRpm = i < n - 1 ? nodes[i + 1].rpm : cur.rpm + 1800;
          let w = 0;
          if (rpm <= cur.rpm && i === 0) {
            w = 1;
          } else if (rpm >= cur.rpm && i === n - 1) {
            w = 1;
          } else if (rpm >= prevRpm && rpm <= cur.rpm) {
            w = (rpm - prevRpm) / Math.max(100, cur.rpm - prevRpm);
          } else if (rpm > cur.rpm && rpm <= nextRpm) {
            w = 1 - (rpm - cur.rpm) / Math.max(100, nextRpm - cur.rpm);
          }
          const eqGain = Math.sqrt(Math.max(0, Math.min(1, w))) * layerGain;
          const pitchRate = Math.max(0.45, Math.min(2.1, rpm / cur.rpm));
          cur.src.playbackRate.setTargetAtTime(pitchRate, now, 0.025);
          cur.gain.gain.setTargetAtTime(eqGain, now, 0.03);
        }
      };
      driveLayer(acc, baseVol * accMix);
      driveLayer(dec, baseVol * decMix * 0.85);
    }
    const targetBoost = throttle > 0.35 ? Math.min(1, normRpm * throttle * 1.35) : 0;
    const prevBoost = this.boostPressure;
    this.boostPressure += (targetBoost - this.boostPressure) * Math.min(1, (targetBoost > this.boostPressure ? 4.5 : 8) * dt);
    if (this.bovCooldown > 0)
      this.bovCooldown -= dt;
    if (this.fiNode) {
      const fiVol = this.fiNode.isTurbo ? this.boostPressure * this.boostPressure * 0.24 : Math.max(0, normRpm - 0.15) * (0.08 + throttle * 0.18);
      const fiPitch = this.fiNode.isTurbo ? 0.62 + this.boostPressure * 0.68 + normRpm * 0.22 : 0.48 + normRpm * 0.78;
      this.fiNode.gain.gain.setTargetAtTime(fiVol, now, 0.04);
      this.fiNode.src.playbackRate.setTargetAtTime(Math.max(0.4, Math.min(2, fiPitch)), now, 0.03);
    }
    const liftedOff = this.prevThrottle > 0.55 && throttle < 0.25;
    if (this.activeBankKey === "v6tt" && prevBoost > 0.52 && (liftedOff || vehicle.justShifted) && this.bovCooldown <= 0) {
      this.playTurboBov(prevBoost);
      this.bovCooldown = 0.45;
    }
    this.prevThrottle = throttle;
    if ((vehicle.justShifted || vehicle.justBackfired) && rpm > 3800) {
      this.playGearCrack();
    }
    if (vehicle.lastLandingImpact > 0.14) {
      this.playLandingThud(vehicle.lastLandingImpact);
    }
    const absSpd = Math.abs(vehicle.speed || 0);
    const isWater = vehicle.surface?.id === "water";
    const grounded = vehicle.groundedCount > 0;
    const gravelLevel = grounded && !isWater ? Math.min(0.32, absSpd / 52 * (0.1 + (vehicle.slipRatio || 0) * 0.34)) : 0;
    const waterLevel = grounded && isWater ? Math.min(0.44, absSpd / 32 * 0.38) : 0;
    this.gravelGain.gain.setTargetAtTime(gravelLevel, now, 0.05);
    this.gravelFilter.frequency.setTargetAtTime(480 + absSpd * 18 + (vehicle.slipRatio || 0) * 560, now, 0.05);
    this.waterGain.gain.setTargetAtTime(waterLevel, now, 0.04);
    this.waterFilter.frequency.setTargetAtTime(750 + absSpd * 30, now, 0.04);
  }
  playTurboBov(strength = 0.8) {
    if (!this.ready || !this.ctx || this.muted || !this.noiseBuf)
      return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = "bandpass";
    filt.Q.value = 3.2;
    filt.frequency.setValueAtTime(3400, now);
    filt.frequency.exponentialRampToValueAtTime(1450, now + 0.24);
    const g = this.ctx.createGain();
    const peak = Math.min(0.26, 0.16 * strength);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(peak, now + 0.015);
    g.gain.linearRampToValueAtTime(peak * 0.28, now + 0.065);
    g.gain.linearRampToValueAtTime(peak * 0.72, now + 0.105);
    g.gain.linearRampToValueAtTime(peak * 0.18, now + 0.155);
    g.gain.linearRampToValueAtTime(peak * 0.42, now + 0.195);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    src.connect(filt).connect(g).connect(this.master);
    src.start(now, Math.random() * 0.8);
    src.stop(now + 0.3);
  }
  playLandingThud(impact = 0.5) {
    if (!this.ready || !this.ctx || this.muted)
      return;
    const now = this.ctx.currentTime;
    const amp = Math.min(0.45, 0.18 + impact * 0.28);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(78 + impact * 24, now);
    osc.frequency.exponentialRampToValueAtTime(26, now + 0.16);
    g.gain.setValueAtTime(amp, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.2);
    if (this.noiseBuf) {
      const nsrc = this.ctx.createBufferSource();
      nsrc.buffer = this.noiseBuf;
      const nf = this.ctx.createBiquadFilter();
      nf.type = "lowpass";
      nf.frequency.setValueAtTime(520 + impact * 420, now);
      nf.frequency.exponentialRampToValueAtTime(160, now + 0.18);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(amp * 0.75, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
      nsrc.connect(nf).connect(ng).connect(this.master);
      nsrc.start(now, Math.random());
      nsrc.stop(now + 0.21);
    }
  }
  playGearCrack() {
    if (!this.ready || !this.ctx || this.muted)
      return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.085);
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.1);
  }
  playBeep(freq = 660, duration = 0.12) {
    if (!this.ready || !this.ctx || this.muted)
      return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }
  playCheckpoint() {
    this.playBeep(784, 0.08);
    setTimeout(() => this.playBeep(1046, 0.13), 65);
  }
  playMetalClash(severity = 0.5) {
    if (!this.ready || !this.ctx || this.muted)
      return;
    const now = this.ctx.currentTime;
    if (this._clashCooldown && now < this._clashCooldown)
      return;
    this._clashCooldown = now + 0.14;
    const amp = Math.min(0.46, 0.14 + severity * 0.34);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(135 + severity * 65, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.14);
    g.gain.setValueAtTime(amp, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.17);
    if (this.noiseBuf) {
      const nsrc = this.ctx.createBufferSource();
      nsrc.buffer = this.noiseBuf;
      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.Q.value = 4.5;
      bp.frequency.setValueAtTime(2400 + Math.random() * 900, now);
      bp.frequency.exponentialRampToValueAtTime(1100, now + 0.22);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(amp * 0.65, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      nsrc.connect(bp).connect(ng).connect(this.master);
      nsrc.start(now, Math.random() * 0.7);
      nsrc.stop(now + 0.25);
    }
  }
  playPropSmash(kind = "wood_fence", strength = 0.6) {
    if (!this.ready || !this.ctx || this.muted || !this.noiseBuf)
      return;
    const now = this.ctx.currentTime;
    if (this._smashAudioCooldown && now < this._smashAudioCooldown)
      return;
    this._smashAudioCooldown = now + 0.07;
    const amp = Math.min(0.36, 0.15 + strength * 0.22);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = "bandpass";
    filt.Q.value = kind === "cactus" || kind === "scrub" ? 1.4 : 2.6;
    filt.frequency.setValueAtTime(kind === "wood_fence" ? 1350 : 920, now);
    filt.frequency.exponentialRampToValueAtTime(320, now + 0.16);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(amp, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    src.connect(filt).connect(g).connect(this.master);
    src.start(now, Math.random() * 0.8);
    src.stop(now + 0.19);
  }
  playSkillTick(multiplier = 1) {
    if (!this.ready || !this.ctx || this.muted)
      return;
    const now = this.ctx.currentTime;
    if (this._skillAudioCooldown && now < this._skillAudioCooldown)
      return;
    this._skillAudioCooldown = now + 0.08;
    const semitones = Math.min(14, (multiplier - 1) * 1.5);
    const freq = 660 * Math.pow(2, semitones / 12);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.18, now + 0.075);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.095);
  }
  playSkillBank() {
    if (!this.ready || !this.ctx || this.muted)
      return;
    this.playBeep(587.33, 0.09);
    setTimeout(() => this.playBeep(880, 0.12), 55);
    setTimeout(() => this.playBeep(1174.66, 0.18), 115);
  }
  playSkillBreak() {
    if (!this.ready || !this.ctx || this.muted)
      return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(310, now);
    osc.frequency.exponentialRampToValueAtTime(92, now + 0.22);
    g.gain.setValueAtTime(0.2, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.25);
  }
  playRewindPulse() {
    if (!this.ready || !this.ctx || this.muted)
      return;
    const now = this.ctx.currentTime;
    if (this._rwAudioCooldown && now < this._rwAudioCooldown)
      return;
    this._rwAudioCooldown = now + 0.11;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(260, now + 0.09);
    g.gain.setValueAtTime(0.065, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.1);
  }
  dispose() {
    this._stopActiveNodes();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.ready = false;
  }
}
// packages/vehicle-3d/VehicleRewindBuffer.js
function lerpAngle(a, b, t) {
  let diff = b - a;
  while (diff > Math.PI)
    diff -= Math.PI * 2;
  while (diff < -Math.PI)
    diff += Math.PI * 2;
  return a + diff * t;
}
var VEH_STRIDE = 20;
var HDR_STRIDE = 10;

class VehicleRewindBuffer {
  constructor({ maxSeconds = 5, hz = 60, maxVehicles = 8, rewindSpeed = 1.85 } = {}) {
    this.maxSeconds = maxSeconds;
    this.hz = hz;
    this.sampleInterval = 1 / hz;
    this.capacity = Math.max(30, Math.round(maxSeconds * hz));
    this.maxVehicles = maxVehicles;
    this.rewindSpeed = rewindSpeed;
    this.frameStride = HDR_STRIDE + this.maxVehicles * VEH_STRIDE;
    this.data = new Float32Array(this.capacity * this.frameStride);
    this.racerIntStride = 6;
    this.racerInts = new Int32Array(this.capacity * this.maxVehicles * this.racerIntStride);
    this.head = 0;
    this.count = 0;
    this.accum = 0;
    this.rewinding = false;
    this.cursor = 0;
    this.rewindVisualBlend = 0;
    this._smashEvents = [];
  }
  clear() {
    this.head = 0;
    this.count = 0;
    this.accum = 0;
    this.rewinding = false;
    this.cursor = 0;
    this.rewindVisualBlend = 0;
    this._smashEvents.length = 0;
  }
  get availableSeconds() {
    if (this.count <= 1)
      return 0;
    const remainFrames = Math.max(0, this.count - 1 - (this.rewinding ? this.cursor : 0));
    return remainFrames * this.sampleInterval;
  }
  get availableFraction() {
    return Math.max(0, Math.min(1, this.availableSeconds / this.maxSeconds));
  }
  recordPropSmash(raceTime, restoreCallback) {
    if (typeof restoreCallback !== "function")
      return;
    this._smashEvents.push({ raceTime, restoreCallback });
    if (this._smashEvents.length > 256) {
      this._smashEvents.shift();
    }
  }
  _slotIndex(offsetFromNewest) {
    const idx = (this.head - 1 - offsetFromNewest + this.capacity * 4) % this.capacity;
    return idx;
  }
  record(dt, vehicles, director = null) {
    if (this.rewinding || !vehicles || vehicles.length === 0)
      return;
    this.rewindVisualBlend = Math.max(0, this.rewindVisualBlend - dt * 6);
    this.accum += dt;
    if (this.count > 0 && this.accum < this.sampleInterval)
      return;
    this.accum = 0;
    const slot = this.head;
    const base = slot * this.frameStride;
    const d = this.data;
    const raceTime = director ? director.raceTime : 0;
    d[base + 0] = raceTime;
    d[base + 1] = director ? director.skillScore : 0;
    d[base + 2] = director ? director.chainPoints : 0;
    d[base + 3] = director ? director.chainMultiplier : 1;
    d[base + 4] = director ? director.chainSkills : 0;
    d[base + 5] = director ? director.chainTimer : 0;
    d[base + 6] = vehicles.length;
    d[base + 7] = director && director.state === "finished" ? 2 : director && director.state === "racing" ? 1 : 0;
    const nVeh = Math.min(this.maxVehicles, vehicles.length);
    for (let i = 0;i < nVeh; i++) {
      const v = vehicles[i];
      const o = base + HDR_STRIDE + i * VEH_STRIDE;
      d[o + 0] = v.position.x;
      d[o + 1] = v.position.y;
      d[o + 2] = v.position.z;
      d[o + 3] = v.velocity.x;
      d[o + 4] = v.velocity.y;
      d[o + 5] = v.velocity.z;
      d[o + 6] = v.yaw;
      d[o + 7] = v.pitch;
      d[o + 8] = v.roll;
      d[o + 9] = v.yawRate;
      d[o + 10] = v.steerAngle;
      d[o + 11] = v.rpm;
      d[o + 12] = v.gear;
      d[o + 13] = v.dirtiness ?? 0.08;
      d[o + 14] = v.wheels[0]?.spin ?? 0;
      d[o + 15] = v.wheels[0]?.compression ?? 0;
      d[o + 16] = v.wheels[1]?.compression ?? 0;
      d[o + 17] = v.wheels[2]?.compression ?? 0;
      d[o + 18] = v.wheels[3]?.compression ?? 0;
      d[o + 19] = v.bodyDamage ?? 0;
      const r = director?.racers?.[i];
      const ri = (slot * this.maxVehicles + i) * this.racerIntStride;
      if (r) {
        this.racerInts[ri + 0] = r.lap;
        this.racerInts[ri + 1] = r.nextCp;
        this.racerInts[ri + 2] = r.passedCps;
        this.racerInts[ri + 3] = r.lastValidCp;
        this.racerInts[ri + 4] = r.finished ? 1 : 0;
        this.racerInts[ri + 5] = Math.round((r.lapStart || 0) * 1000);
      }
    }
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity)
      this.count++;
    if (this._smashEvents.length > 0 && this.count > 2) {
      const oldestSlot = this._slotIndex(this.count - 1);
      const oldestTime = d[oldestSlot * this.frameStride];
      while (this._smashEvents.length > 0 && this._smashEvents[0].raceTime < oldestTime - 0.5) {
        this._smashEvents.shift();
      }
    }
  }
  startRewind() {
    if (this.rewinding)
      return true;
    if (this.count < 12)
      return false;
    this.rewinding = true;
    this.cursor = 0;
    return true;
  }
  stepRewind(dt, vehicles, director = null) {
    if (!this.rewinding || this.count < 2) {
      this.rewinding = false;
      return false;
    }
    this.rewindVisualBlend = Math.min(1, this.rewindVisualBlend + dt * 9);
    const maxOffset = this.count - 1;
    this.cursor = Math.min(maxOffset, this.cursor + dt * this.rewindSpeed / this.sampleInterval);
    const idxA = Math.min(maxOffset, Math.floor(this.cursor));
    const idxB = Math.min(maxOffset, idxA + 1);
    const alpha = this.cursor - idxA;
    const slotA = this._slotIndex(idxA);
    const slotB = this._slotIndex(idxB);
    const baseA = slotA * this.frameStride;
    const baseB = slotB * this.frameStride;
    const d = this.data;
    const rewoundRaceTime = d[baseA] + (d[baseB] - d[baseA]) * alpha;
    if (director) {
      director.raceTime = rewoundRaceTime;
      director.skillScore = Math.round(d[baseB + 1]);
      director.chainPoints = Math.round(d[baseB + 2]);
      director.chainMultiplier = Math.max(1, Math.round(d[baseB + 3]));
      director.chainSkills = Math.round(d[baseB + 4]);
      director.chainTimer = d[baseB + 5];
      if (director.state === "finished" && d[baseB + 7] === 1) {
        director.state = "racing";
      }
    }
    const nVeh = Math.min(this.maxVehicles, vehicles.length, d[baseA + 6] | 0);
    for (let i = 0;i < nVeh; i++) {
      const v = vehicles[i];
      const oA = baseA + HDR_STRIDE + i * VEH_STRIDE;
      const oB = baseB + HDR_STRIDE + i * VEH_STRIDE;
      v.position.set(d[oA + 0] + (d[oB + 0] - d[oA + 0]) * alpha, d[oA + 1] + (d[oB + 1] - d[oA + 1]) * alpha, d[oA + 2] + (d[oB + 2] - d[oA + 2]) * alpha);
      v.velocity.set(d[oA + 3] + (d[oB + 3] - d[oA + 3]) * alpha, d[oA + 4] + (d[oB + 4] - d[oA + 4]) * alpha, d[oA + 5] + (d[oB + 5] - d[oA + 5]) * alpha);
      v.prevVelocity.copy(v.velocity);
      v.yaw = lerpAngle(d[oA + 6], d[oB + 6], alpha);
      v.pitch = d[oA + 7] + (d[oB + 7] - d[oA + 7]) * alpha;
      v.roll = d[oA + 8] + (d[oB + 8] - d[oA + 8]) * alpha;
      v.yawRate = d[oA + 9] + (d[oB + 9] - d[oA + 9]) * alpha;
      v.steerAngle = d[oA + 10] + (d[oB + 10] - d[oA + 10]) * alpha;
      v.rpm = d[oA + 11] + (d[oB + 11] - d[oA + 11]) * alpha;
      v.gear = Math.max(1, Math.round(d[oB + 12]));
      v.dirtiness = d[oA + 13] + (d[oB + 13] - d[oA + 13]) * alpha;
      if (v.dirtUniform)
        v.dirtUniform.value = v.dirtiness;
      v.bodyDamage = d[oA + 19] + (d[oB + 19] - d[oA + 19]) * alpha;
      if (v.damageUniform)
        v.damageUniform.value = v.bodyDamage;
      const spin = d[oA + 14] + (d[oB + 14] - d[oA + 14]) * alpha;
      for (let wIdx = 0;wIdx < 4; wIdx++) {
        const w = v.wheels[wIdx];
        if (!w)
          continue;
        w.spin = spin;
        w.compression = d[oA + 15 + wIdx] + (d[oB + 15 + wIdx] - d[oA + 15 + wIdx]) * alpha;
        w.grounded = true;
      }
      const fsy = Math.sin(v.yaw);
      const fcy = Math.cos(v.yaw);
      v.speed = v.velocity.x * fsy + v.velocity.z * fcy;
      v.lateralSpeed = v.velocity.x * fcy - v.velocity.z * fsy;
      v.speedKmh = Math.abs(v.speed) * 3.6;
      v.braking = false;
      v.handbraking = false;
      v.shiftTimer = 0;
      if (v.terrain) {
        v.surface = v.terrain.sampleAt(v.position.x, v.position.z).surface;
      }
      v.syncVisuals();
      const r = director?.racers?.[i];
      if (r) {
        const ri = (slotB * this.maxVehicles + i) * this.racerIntStride;
        r.lap = Math.max(1, this.racerInts[ri + 0]);
        r.nextCp = this.racerInts[ri + 1];
        r.passedCps = this.racerInts[ri + 2];
        r.lastValidCp = this.racerInts[ri + 3];
        r.finished = this.racerInts[ri + 4] === 1;
        r.lapStart = this.racerInts[ri + 5] / 1000;
        const nextCp = director.checkpoints[r.nextCp];
        const distToNext = nextCp ? Math.hypot(v.position.x - nextCp.x, v.position.z - nextCp.z) : 0;
        r.totalProgress = r.passedCps * 1000 - distToNext;
        r.wrongWay = false;
        r.missedTimer = 0;
      }
    }
    director?._sortStandings?.();
    for (let i = this._smashEvents.length - 1;i >= 0; i--) {
      if (this._smashEvents[i].raceTime >= rewoundRaceTime) {
        try {
          this._smashEvents[i].restoreCallback();
        } catch (_) {}
        this._smashEvents.splice(i, 1);
      }
    }
    return this.cursor < maxOffset;
  }
  stopRewind() {
    if (!this.rewinding)
      return;
    const dropFrames = Math.min(this.count - 1, Math.floor(this.cursor));
    if (dropFrames > 0) {
      this.head = (this.head - dropFrames + this.capacity * 4) % this.capacity;
      this.count = Math.max(1, this.count - dropFrames);
    }
    this.rewinding = false;
    this.cursor = 0;
    this.accum = 0;
  }
}
// packages/vehicle-3d/OffroadDestructibles.js
import * as THREE10 from "three";
var _dummy = new THREE10.Object3D;
var _zeroMat = new THREE10.Matrix4().makeScale(0, 0, 0);
var _col = new THREE10.Color;
var DESTRUCTIBLE_PROFILES = {
  wood_fence: {
    label: "破坏技术",
    points: 200,
    radius: 1.55,
    speedLoss: 0.018,
    debrisColor: 12092492,
    dustColor: 13935475,
    flyPieces: 4,
    pieceScale: [0.16, 0.12, 1.15]
  },
  cactus: {
    label: "仙人掌粉碎",
    points: 250,
    radius: 1.15,
    speedLoss: 0.022,
    debrisColor: 6064702,
    dustColor: 10729596,
    flyPieces: 4,
    pieceScale: [0.28, 0.75, 0.28]
  },
  scrub: {
    label: "灌木横扫",
    points: 100,
    radius: 1.25,
    speedLoss: 0.006,
    debrisColor: 8029252,
    dustColor: 13214320,
    flyPieces: 3,
    pieceScale: [0.32, 0.28, 0.32]
  },
  stake: {
    label: "擦杆技术",
    points: 120,
    radius: 0.85,
    speedLoss: 0.004,
    debrisColor: 15227428,
    dustColor: 13801570,
    flyPieces: 2,
    pieceScale: [0.1, 0.85, 0.1]
  },
  sign: {
    label: "撞牌技术",
    points: 200,
    radius: 1.45,
    speedLoss: 0.012,
    debrisColor: 16036890,
    dustColor: 13801570,
    flyPieces: 3,
    pieceScale: [0.55, 0.42, 0.08]
  },
  tyre_stack: {
    label: "轮胎墙冲撞",
    points: 220,
    radius: 1.35,
    speedLoss: 0.045,
    debrisColor: 2368552,
    dustColor: 12094306,
    flyPieces: 4,
    pieceScale: [0.46, 0.24, 0.46]
  }
};

class OffroadDestructibles {
  constructor(scene, { maxFlyingPieces = 160, cellSize = 18 } = {}) {
    this.scene = scene;
    this.cellSize = cellSize;
    this.group = new THREE10.Group;
    this.group.name = "offroad_destructibles";
    this.scene?.add?.(this.group);
    this.items = [];
    this.grid = new Map;
    this._proceduralMeshes = [];
    this.maxFlyingPieces = maxFlyingPieces;
    const chunkGeo = new THREE10.BoxGeometry(1, 1, 1);
    const chunkMat = new THREE10.MeshStandardMaterial({
      color: 16777215,
      roughness: 0.72,
      metalness: 0.1
    });
    this.flyingMesh = new THREE10.InstancedMesh(chunkGeo, chunkMat, maxFlyingPieces);
    this.flyingMesh.instanceMatrix.setUsage(THREE10.DynamicDrawUsage);
    this.flyingMesh.castShadow = true;
    this.flyingMesh.receiveShadow = true;
    this.flyingMesh.frustumCulled = false;
    this.flyingPool = [];
    for (let i = 0;i < maxFlyingPieces; i++) {
      this.flyingPool.push({
        active: false,
        life: 0,
        maxLife: 1.4,
        x: 0,
        y: -999,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        vrz: 0,
        sx: 0.2,
        sy: 0.2,
        sz: 0.8,
        floorY: 0
      });
      this.flyingMesh.setMatrixAt(i, _zeroMat);
      this.flyingMesh.setColorAt(i, _col.setHex(12092492));
    }
    this.flyingMesh.instanceMatrix.needsUpdate = true;
    if (this.flyingMesh.instanceColor)
      this.flyingMesh.instanceColor.needsUpdate = true;
    this.flyingCursor = 0;
    this.group.add(this.flyingMesh);
    this._comboCount = 0;
    this._comboTimer = 0;
  }
  clear() {
    this.items.length = 0;
    this.grid.clear();
    for (const m of this._proceduralMeshes) {
      this.group.remove(m);
      m.geometry?.dispose?.();
      if (Array.isArray(m.material))
        m.material.forEach((mt) => mt?.dispose?.());
      else
        m.material?.dispose?.();
    }
    this._proceduralMeshes.length = 0;
    for (let i = 0;i < this.maxFlyingPieces; i++) {
      this.flyingPool[i].active = false;
      this.flyingMesh.setMatrixAt(i, _zeroMat);
    }
    this.flyingMesh.instanceMatrix.needsUpdate = true;
    this._comboCount = 0;
    this._comboTimer = 0;
  }
  _insertGrid(itemIndex, x, z) {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    const key = `${cx},${cz}`;
    let bucket = this.grid.get(key);
    if (!bucket) {
      bucket = [];
      this.grid.set(key, bucket);
    }
    bucket.push(itemIndex);
  }
  registerInstancedProp({
    kind = "cactus",
    x,
    y,
    z,
    yaw = 0,
    scale = 1,
    meshes,
    instanceIndex,
    radius = null
  }) {
    const profile = DESTRUCTIBLE_PROFILES[kind] || DESTRUCTIBLE_PROFILES.wood_fence;
    const meshList = Array.isArray(meshes) ? meshes : [meshes];
    _dummy.position.set(x, y, z);
    _dummy.rotation.set(0, yaw, 0);
    _dummy.scale.setScalar(scale);
    _dummy.updateMatrix();
    const restMatrix = _dummy.matrix.clone();
    const idx = this.items.length;
    this.items.push({
      id: idx,
      kind,
      profile,
      x,
      y,
      z,
      yaw,
      scale,
      radius: (radius ?? profile.radius) * Math.max(0.75, Math.min(1.35, scale)),
      broken: false,
      respawnTimer: 0,
      meshes: meshList,
      instanceIndex,
      restMatrix
    });
    this._insertGrid(idx, x, z);
    return idx;
  }
  populateTrackSideProps(terrain, {
    seed = 20261127,
    includeFences = true,
    includeCacti = false,
    includeSigns = true
  } = {}) {
    if (!terrain || !terrain.samples?.length)
      return;
    let s = seed >>> 0;
    const rand = () => {
      s = s * 1664525 + 1013904223 >>> 0;
      return s / 4294967296;
    };
    const fenceTransforms = [];
    const cactusTransforms = [];
    const signTransforms = [];
    const n = terrain.samples.length;
    for (let i = 8;i < n - 8; i += 3) {
      const sp = terrain.samples[i];
      if (sp.surface === "water")
        continue;
      const hw = terrain.halfWidth * (sp.widthMul || 1);
      const trackYaw = Math.atan2(sp.tx, sp.tz);
      const absCurv = Math.abs(sp.curvature || 0);
      if (includeFences && (absCurv > 0.012 || i % 15 === 0 && rand() < 0.65)) {
        const side = sp.curvature > 0.008 ? -1 : sp.curvature < -0.008 ? 1 : rand() < 0.5 ? -1 : 1;
        const lat = side * (hw + 1.85);
        const fx = sp.x + sp.rx * lat;
        const fz = sp.z + sp.rz * lat;
        if (terrain.closestTrackPoint(fx, fz, 2).dist >= hw + 1.1) {
          const fy = terrain.sampleAt(fx, fz).y - 0.06;
          fenceTransforms.push({ x: fx, y: fy, z: fz, yaw: trackYaw, scale: 1 });
        }
      }
      if (includeSigns && i % 9 === 0 && absCurv > 0.022) {
        const outerSide = sp.curvature >= 0 ? -1 : 1;
        const lat = outerSide * (hw + 2.35);
        const sx = sp.x + sp.rx * lat;
        const sz = sp.z + sp.rz * lat;
        if (terrain.closestTrackPoint(sx, sz, 2).dist >= hw + 1.4) {
          const sy = terrain.sampleAt(sx, sz).y - 0.04;
          signTransforms.push({ x: sx, y: sy, z: sz, yaw: trackYaw + Math.PI, scale: 1 });
        }
      }
      if (includeCacti && i % 4 === 0) {
        for (const side of [-1, 1]) {
          if (rand() > 0.55)
            continue;
          const dist = hw + 2.8 + rand() * 14;
          const cx = sp.x + sp.rx * side * dist;
          const cz = sp.z + sp.rz * side * dist;
          if (terrain.closestTrackPoint(cx, cz, 2).dist >= hw + 2) {
            const cy = terrain.sampleAt(cx, cz).y - 0.08;
            cactusTransforms.push({ x: cx, y: cy, z: cz, yaw: rand() * Math.PI * 2, scale: 0.85 + rand() * 0.55 });
          }
        }
      }
    }
    if (fenceTransforms.length > 0) {
      this._buildProceduralBatch("wood_fence", fenceTransforms, this._createFenceGeometry(), new THREE10.MeshStandardMaterial({
        color: 10908738,
        roughness: 0.86,
        metalness: 0.04
      }));
    }
    if (signTransforms.length > 0) {
      this._buildProceduralBatch("sign", signTransforms, this._createChevronSignGeometry(), new THREE10.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.42,
        metalness: 0.25
      }));
    }
    if (cactusTransforms.length > 0) {
      this._buildProceduralBatch("cactus", cactusTransforms, this._createCactusGeometry(), new THREE10.MeshStandardMaterial({
        color: 5209398,
        roughness: 0.82,
        metalness: 0.03
      }));
    }
  }
  _buildProceduralBatch(kind, list, geo, mat) {
    const im = new THREE10.InstancedMesh(geo, mat, list.length);
    im.castShadow = true;
    im.receiveShadow = true;
    for (let i = 0;i < list.length; i++) {
      const it = list[i];
      _dummy.position.set(it.x, it.y, it.z);
      _dummy.rotation.set(0, it.yaw, 0);
      _dummy.scale.setScalar(it.scale);
      _dummy.updateMatrix();
      im.setMatrixAt(i, _dummy.matrix);
      this.registerInstancedProp({
        kind,
        x: it.x,
        y: it.y,
        z: it.z,
        yaw: it.yaw,
        scale: it.scale,
        meshes: im,
        instanceIndex: i
      });
    }
    im.instanceMatrix.needsUpdate = true;
    this.group.add(im);
    this._proceduralMeshes.push(im);
  }
  _createFenceGeometry() {
    const parts = [
      { s: [0.16, 1.25, 0.16], p: [0, 0.62, -1.25] },
      { s: [0.16, 1.25, 0.16], p: [0, 0.62, 1.25] },
      { s: [0.09, 0.16, 2.95], p: [0.06, 0.96, 0] },
      { s: [0.09, 0.16, 2.95], p: [0.06, 0.52, 0] }
    ];
    return this._mergeBoxParts(parts);
  }
  _createCactusGeometry() {
    const parts = [
      { s: [0.44, 3.1, 0.44], p: [0, 1.55, 0] },
      { s: [0.55, 0.3, 0.3], p: [0.42, 1.45, 0] },
      { s: [0.3, 1.15, 0.3], p: [0.62, 1.95, 0] },
      { s: [0.52, 0.28, 0.28], p: [-0.4, 1.8, 0] },
      { s: [0.28, 0.95, 0.28], p: [-0.58, 2.22, 0] }
    ];
    return this._mergeBoxParts(parts);
  }
  _createChevronSignGeometry() {
    const parts = [
      { s: [0.1, 1.65, 0.1], p: [-0.48, 0.82, 0], c: [0.22, 0.24, 0.28] },
      { s: [0.1, 1.65, 0.1], p: [0.48, 0.82, 0], c: [0.22, 0.24, 0.28] },
      { s: [1.45, 0.72, 0.08], p: [0, 1.48, 0.05], c: [0.98, 0.72, 0.08] },
      { s: [0.36, 0.54, 0.1], p: [0, 1.48, 0.07], c: [0.1, 0.1, 0.12] }
    ];
    return this._mergeBoxParts(parts, true);
  }
  _mergeBoxParts(parts, withColors = false) {
    const pos = [];
    const nrm = [];
    const cols = [];
    const idx = [];
    let vOff = 0;
    for (const pt of parts) {
      const g = new THREE10.BoxGeometry(pt.s[0], pt.s[1], pt.s[2]);
      g.translate(pt.p[0], pt.p[1], pt.p[2]);
      const pAttr = g.attributes.position;
      const nAttr = g.attributes.normal;
      for (let i = 0;i < pAttr.count; i++) {
        pos.push(pAttr.getX(i), pAttr.getY(i), pAttr.getZ(i));
        nrm.push(nAttr.getX(i), nAttr.getY(i), nAttr.getZ(i));
        if (withColors) {
          const c = pt.c || [1, 1, 1];
          cols.push(c[0], c[1], c[2]);
        }
      }
      const gIdx = g.index;
      for (let i = 0;i < gIdx.count; i++)
        idx.push(gIdx.getX(i) + vOff);
      vOff += pAttr.count;
      g.dispose();
    }
    const merged = new THREE10.BufferGeometry;
    merged.setAttribute("position", new THREE10.Float32BufferAttribute(pos, 3));
    merged.setAttribute("normal", new THREE10.Float32BufferAttribute(nrm, 3));
    if (withColors)
      merged.setAttribute("color", new THREE10.Float32BufferAttribute(cols, 3));
    merged.setIndex(idx);
    return merged;
  }
  _spawnFlyingPiece(x, y, z, vx, vy, vz, sx, sy, sz, colorHex, floorY) {
    const slot = this.flyingCursor;
    this.flyingCursor = (this.flyingCursor + 1) % this.maxFlyingPieces;
    const f = this.flyingPool[slot];
    f.active = true;
    f.life = 0;
    f.maxLife = 1.35 + Math.random() * 0.55;
    f.x = x;
    f.y = y;
    f.z = z;
    f.vx = vx;
    f.vy = vy;
    f.vz = vz;
    f.rx = Math.random() * Math.PI;
    f.ry = Math.random() * Math.PI;
    f.rz = Math.random() * Math.PI;
    f.vrx = (Math.random() - 0.5) * 14;
    f.vry = (Math.random() - 0.5) * 14;
    f.vrz = (Math.random() - 0.5) * 12;
    f.sx = sx;
    f.sy = sy;
    f.sz = sz;
    f.floorY = floorY;
    _col.setHex(colorHex);
    this.flyingMesh.setColorAt(slot, _col);
    if (this.flyingMesh.instanceColor)
      this.flyingMesh.instanceColor.needsUpdate = true;
  }
  restoreProp(item) {
    if (!item || !item.broken)
      return;
    item.broken = false;
    item.respawnTimer = 0;
    for (let m = 0;m < item.meshes.length; m++) {
      const im = item.meshes[m];
      if (!im)
        continue;
      im.setMatrixAt(item.instanceIndex, item.restMatrix);
      im.instanceMatrix.needsUpdate = true;
    }
  }
  _smashItem(item, vehicle, isPlayer, { vfx, director, audio, cameraRig, rewindBuffer }) {
    item.broken = true;
    item.respawnTimer = 28;
    for (let m = 0;m < item.meshes.length; m++) {
      const im = item.meshes[m];
      if (!im)
        continue;
      im.setMatrixAt(item.instanceIndex, _zeroMat);
      im.instanceMatrix.needsUpdate = true;
    }
    const prof = item.profile;
    const vx = vehicle.velocity.x;
    const vz = vehicle.velocity.z;
    const carSpd = Math.max(8, Math.hypot(vx, vz));
    const keep = 1 - (prof.speedLoss || 0.015);
    vehicle.velocity.x *= keep;
    vehicle.velocity.z *= keep;
    const [psx, psy, psz] = prof.pieceScale;
    const count = prof.flyPieces || 3;
    for (let k = 0;k < count; k++) {
      const spreadAng = k / count * Math.PI * 2 + Math.random() * 0.6;
      const outSpd = 3.2 + Math.random() * 5.2;
      this._spawnFlyingPiece(item.x + (Math.random() - 0.5) * 0.6, item.y + 0.55 + k * 0.32, item.z + (Math.random() - 0.5) * 0.6, vx * 0.72 + Math.cos(spreadAng) * outSpd, 4.2 + Math.min(9.5, carSpd * 0.22) + Math.random() * 3.8, vz * 0.72 + Math.sin(spreadAng) * outSpd, psx * item.scale, psy * item.scale, psz * item.scale, prof.debrisColor, item.y + 0.1);
    }
    vfx?.spawnSmashBurst?.(item.x, item.y, item.z, vx, vz, prof.debrisColor, prof.dustColor);
    if (isPlayer) {
      this._comboCount++;
      this._comboTimer = 3.2;
      const isCombo = this._comboCount >= 3 && this._comboCount % 3 === 0;
      const skillLabel = isCombo ? `连环破坏 ×${this._comboCount}` : prof.label;
      const pts = isCombo ? prof.points + 250 : prof.points;
      director?.awardExternalSkill?.(skillLabel, pts, { isSmash: true });
      audio?.playPropSmash?.(item.kind, Math.min(1, carSpd / 38));
      cameraRig?.addDirectionalShake?.(0, -0.22, Math.min(0.32, 0.12 + (prof.speedLoss || 0.01) * 4.5));
    }
    if (rewindBuffer && director) {
      rewindBuffer.recordPropSmash(director.raceTime, () => this.restoreProp(item));
    }
  }
  update(dt, vehicles, { playerVehicle = null, vfx = null, director = null, audio = null, cameraRig = null, rewindBuffer = null } = {}) {
    if (this._comboTimer > 0) {
      this._comboTimer = Math.max(0, this._comboTimer - dt);
      if (this._comboTimer <= 0)
        this._comboCount = 0;
    }
    if (vehicles && this.items.length > 0) {
      for (let vIdx = 0;vIdx < vehicles.length; vIdx++) {
        const v = vehicles[vIdx];
        if (!v || v.speedKmh < 6)
          continue;
        const isPlayer = v === playerVehicle;
        const cx = Math.floor(v.position.x / this.cellSize);
        const cz = Math.floor(v.position.z / this.cellSize);
        for (let dz = -1;dz <= 1; dz++) {
          for (let dx = -1;dx <= 1; dx++) {
            const bucket = this.grid.get(`${cx + dx},${cz + dz}`);
            if (!bucket)
              continue;
            for (let b = 0;b < bucket.length; b++) {
              const item = this.items[bucket[b]];
              if (item.broken)
                continue;
              const rx = item.x - v.position.x;
              const rz = item.z - v.position.z;
              const hitR = v.collisionRadius + item.radius;
              if (rx * rx + rz * rz <= hitR * hitR && Math.abs(item.y - v.position.y) < 3.6) {
                this._smashItem(item, v, isPlayer, { vfx, director, audio, cameraRig, rewindBuffer });
              }
            }
          }
        }
      }
    }
    for (let i = 0;i < this.items.length; i++) {
      const it = this.items[i];
      if (!it.broken)
        continue;
      it.respawnTimer -= dt;
      if (it.respawnTimer <= 0) {
        const distPlayer = playerVehicle ? Math.hypot(it.x - playerVehicle.position.x, it.z - playerVehicle.position.z) : 999;
        if (distPlayer > 85) {
          this.restoreProp(it);
        } else {
          it.respawnTimer = 5;
        }
      }
    }
    let dirty = false;
    for (let i = 0;i < this.maxFlyingPieces; i++) {
      const f = this.flyingPool[i];
      if (!f.active)
        continue;
      dirty = true;
      f.life += dt;
      if (f.life >= f.maxLife) {
        f.active = false;
        this.flyingMesh.setMatrixAt(i, _zeroMat);
        continue;
      }
      f.vy -= 19.6 * dt;
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.z += f.vz * dt;
      if (f.y < f.floorY) {
        f.y = f.floorY;
        f.vy = Math.abs(f.vy) > 1.8 ? -f.vy * 0.36 : 0;
        f.vx *= 0.72;
        f.vz *= 0.72;
        f.vrx *= 0.7;
        f.vry *= 0.7;
      }
      f.rx += f.vrx * dt;
      f.ry += f.vry * dt;
      f.rz += f.vrz * dt;
      const fade = 1 - Math.max(0, (f.life / f.maxLife - 0.72) / 0.28);
      _dummy.position.set(f.x, f.y, f.z);
      _dummy.rotation.set(f.rx, f.ry, f.rz);
      _dummy.scale.set(f.sx * fade, f.sy * fade, f.sz * fade);
      _dummy.updateMatrix();
      this.flyingMesh.setMatrixAt(i, _dummy.matrix);
    }
    if (dirty) {
      this.flyingMesh.instanceMatrix.needsUpdate = true;
    }
  }
  dispose() {
    this.clear();
    this.scene?.remove?.(this.group);
    this.flyingMesh.geometry.dispose();
    this.flyingMesh.material.dispose();
  }
}
// packages/vehicle-3d/VehicleWorld.js
import * as THREE11 from "three";

// packages/core/EventBus.js
class EventBus {
  constructor() {
    this._map = new Map;
    this._snaps = new Map;
  }
  on(event, fn) {
    let set = this._map.get(event);
    if (!set)
      this._map.set(event, set = new Set);
    if (!set.has(fn)) {
      set.add(fn);
      this._snaps.delete(event);
    }
    return () => this.off(event, fn);
  }
  once(event, fn) {
    const wrap = (payload) => {
      this.off(event, wrap);
      fn(payload);
    };
    return this.on(event, wrap);
  }
  off(event, fn) {
    const set = this._map.get(event);
    if (!set)
      return;
    if (set.delete(fn)) {
      this._snaps.delete(event);
      if (!set.size)
        this._map.delete(event);
    }
  }
  _snapshot(event) {
    const set = this._map.get(event);
    if (!set)
      return null;
    let snap = this._snaps.get(event);
    if (!snap) {
      snap = Array.from(set);
      this._snaps.set(event, snap);
    }
    return snap;
  }
  emit(event, payload) {
    const snap = this._snapshot(event);
    if (snap) {
      for (let i = 0;i < snap.length; i++)
        snap[i](payload);
    }
    const any = this._snapshot("*");
    if (any) {
      const wrapped = { event, payload };
      for (let i = 0;i < any.length; i++)
        any[i](wrapped);
    }
  }
  clear(event) {
    if (event) {
      this._map.delete(event);
      this._snaps.delete(event);
    } else {
      this._map.clear();
      this._snaps.clear();
    }
  }
}
// packages/core/TimeScaleStack.js
function sampleCurve2(keys, t) {
  if (!keys?.length)
    return 1;
  if (t <= keys[0][0])
    return keys[0][1];
  for (let i = 1;i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const [t0, v0] = keys[i - 1];
      const [t1, v1] = keys[i];
      return v0 + (v1 - v0) * (t - t0) / Math.max(0.000001, t1 - t0);
    }
  }
  return keys[keys.length - 1][1];
}

class TimeScaleStack {
  constructor() {
    this.base = 1;
    this.channels = new Map;
    this.effects = new Map;
    this.providers = new Map;
  }
  setChannel(name, scale) {
    if (scale === 1 || scale == null)
      this.channels.delete(name);
    else
      this.channels.set(name, scale);
  }
  channel(name) {
    return this.channels.get(name) ?? 1;
  }
  setProvider(id, fn) {
    if (!fn)
      this.providers.delete(id);
    else
      this.providers.set(id, fn);
  }
  playEffect(id, spec) {
    if (!spec)
      return;
    this.effects.set(id, { id, spec, age: 0 });
  }
  cancelEffect(id) {
    this.effects.delete(id);
  }
  evaluateGlobal(rawDt) {
    let mul = this.base;
    for (const [id, fx] of this.effects) {
      fx.age += rawDt;
      const s = fx.spec;
      let k = 1;
      if (Array.isArray(s.keys)) {
        const total = s.total ?? s.keys[s.keys.length - 1][0];
        if (fx.age >= total) {
          this.effects.delete(id);
          continue;
        }
        k = sampleCurve2(s.keys, fx.age);
      } else {
        const blendIn = s.blendIn ?? 0;
        const total = s.total ?? 0;
        const blendOut = s.blendOut ?? 0;
        const target = s.scale ?? 1;
        if (fx.age < blendIn && blendIn > 0) {
          k = 1 + (target - 1) * fx.age / blendIn;
        } else if (fx.age < total) {
          k = target;
        } else if (fx.age < total + blendOut && blendOut > 0) {
          k = target + (1 - target) * (fx.age - total) / blendOut;
        } else {
          this.effects.delete(id);
          continue;
        }
      }
      mul *= k;
    }
    for (const fn of this.providers.values()) {
      const v = fn(rawDt);
      if (typeof v === "number" && Number.isFinite(v))
        mul *= v;
    }
    return Math.max(0, mul);
  }
  reset() {
    this.channels.clear();
    this.effects.clear();
  }
}
// packages/core/Input.js
class Input {
  constructor(dom, {
    pointerLock = true,
    dragLook = false,
    wheelZoom = false,
    ignoreTyping = true,
    preventKeys = ["Space", "Tab"]
  } = {}) {
    this.dom = dom;
    this.keys = new Set;
    this.pressed = new Set;
    this.released = new Set;
    this.mouse = { dx: 0, dy: 0 };
    this.wheelDelta = 0;
    this.stick = { x: 0, y: 0 };
    this.locked = false;
    this.dragging = false;
    this._dragLastX = 0;
    this._dragLastY = 0;
    this.enabled = true;
    this.pointerLock = pointerLock;
    this.dragLook = dragLook;
    this.wheelZoom = wheelZoom;
    this.ignoreTyping = ignoreTyping;
    this.listeners = new Set;
    this.resetId = 0;
    const preventSet = new Set(preventKeys);
    const isTypingTarget = () => {
      if (!this.ignoreTyping || typeof document === "undefined")
        return false;
      const tag = document.activeElement?.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !!document.activeElement?.isContentEditable;
    };
    this._onKeyDown = (e) => {
      if (isTypingTarget())
        return;
      if (e.repeat)
        return;
      if (preventSet.has(e.code))
        e.preventDefault();
      this.down(e.code);
    };
    this._onKeyUp = (e) => this.up(e.code);
    this._onBlur = () => {
      this.dragging = false;
      for (const k of [...this.keys])
        this.up(k);
    };
    this._onMouseDown = (e) => {
      if (this.ignoreTyping && typeof document !== "undefined" && document.activeElement?.blur && isTypingTarget()) {
        document.activeElement.blur();
      }
      if (this.pointerLock && !this.locked && this.enabled && dom?.requestPointerLock) {
        this.lockPointer();
      } else if (this.dragLook && e.button === 0 && this.enabled) {
        this.dragging = true;
        this._dragLastX = e.clientX;
        this._dragLastY = e.clientY;
      }
      this.down(["Mouse0", "Mouse1", "Mouse2"][e.button] || `Mouse${e.button}`);
      if (e.button === 1)
        e.preventDefault();
    };
    this._onMouseUp = (e) => {
      if (e.button === 0)
        this.dragging = false;
      this.up(["Mouse0", "Mouse1", "Mouse2"][e.button] || `Mouse${e.button}`);
    };
    this._onContextMenu = (e) => e.preventDefault();
    this._onMouseMove = (e) => {
      if (this.locked) {
        this.mouse.dx += e.movementX;
        this.mouse.dy += e.movementY;
      } else if (this.dragLook && this.dragging) {
        const dx = e.clientX - this._dragLastX;
        const dy = e.clientY - this._dragLastY;
        this._dragLastX = e.clientX;
        this._dragLastY = e.clientY;
        this.mouse.dx += dx;
        this.mouse.dy += dy;
      }
    };
    this._onWheel = (e) => {
      if (!this.wheelZoom || !this.enabled)
        return;
      e.preventDefault();
      this.wheelDelta += e.deltaY;
    };
    this._onPointerLockChange = () => {
      this.locked = document.pointerLockElement === dom;
      if (this.locked)
        this.dragging = false;
    };
    if (typeof window !== "undefined") {
      addEventListener("keydown", this._onKeyDown);
      addEventListener("keyup", this._onKeyUp);
      addEventListener("blur", this._onBlur);
      addEventListener("mouseup", this._onMouseUp);
      addEventListener("mousemove", this._onMouseMove);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("pointerlockchange", this._onPointerLockChange);
    }
    if (dom?.addEventListener) {
      dom.addEventListener("mousedown", this._onMouseDown);
      dom.addEventListener("contextmenu", this._onContextMenu);
      if (this.wheelZoom)
        dom.addEventListener("wheel", this._onWheel, { passive: false });
    }
  }
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  down(code) {
    if (!this.keys.has(code)) {
      this.keys.add(code);
      this.pressed.add(code);
      for (const fn of this.listeners)
        fn(code, true);
    }
  }
  up(code) {
    if (this.keys.has(code)) {
      this.keys.delete(code);
      this.released.add(code);
      for (const fn of this.listeners)
        fn(code, false);
    }
  }
  look(dx, dy) {
    this.mouse.dx += dx;
    this.mouse.dy += dy;
  }
  setStick(x, y) {
    this.stick.x = x;
    this.stick.y = y;
  }
  held(code) {
    return this.keys.has(code);
  }
  wasPressed(code) {
    return this.pressed.has(code);
  }
  wasReleased(code) {
    return this.released.has(code);
  }
  takeMouse(out = null) {
    const dx = this.mouse.dx;
    const dy = this.mouse.dy;
    this.mouse.dx = 0;
    this.mouse.dy = 0;
    if (out) {
      out.dx = dx;
      out.dy = dy;
      return out;
    }
    return { dx, dy };
  }
  takeWheel() {
    const d = this.wheelDelta;
    this.wheelDelta = 0;
    return d;
  }
  lockPointer() {
    if (this.locked || !this.enabled || !this.dom?.requestPointerLock)
      return;
    try {
      const p = this.dom.requestPointerLock();
      if (p && typeof p.catch === "function")
        p.catch(() => {});
    } catch {}
  }
  reset() {
    for (const k of [...this.keys])
      this.up(k);
    this.pressed.clear();
    this.released.clear();
    this.mouse.dx = 0;
    this.mouse.dy = 0;
    this.wheelDelta = 0;
    this.stick.x = 0;
    this.stick.y = 0;
    this.dragging = false;
    this.resetId++;
  }
  endFrame() {
    this.pressed.clear();
    this.released.clear();
  }
  dispose() {
    if (typeof window !== "undefined") {
      removeEventListener("keydown", this._onKeyDown);
      removeEventListener("keyup", this._onKeyUp);
      removeEventListener("blur", this._onBlur);
      removeEventListener("mouseup", this._onMouseUp);
      removeEventListener("mousemove", this._onMouseMove);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("pointerlockchange", this._onPointerLockChange);
    }
    if (this.dom?.removeEventListener) {
      this.dom.removeEventListener("mousedown", this._onMouseDown);
      this.dom.removeEventListener("contextmenu", this._onContextMenu);
      this.dom.removeEventListener("wheel", this._onWheel);
    }
  }
}
// packages/core/GamepadBridge.js
var DEFAULT_GAMEPAD_MAP = {
  0: "Space",
  1: "KeyC",
  2: "KeyJ",
  3: "KeyF",
  4: "KeyE",
  5: "KeyG",
  6: "KeyS",
  7: "ShiftLeft",
  8: "Tab",
  9: "KeyM",
  12: "ArrowUp",
  13: "ArrowDown",
  14: "ArrowLeft",
  15: "ArrowRight"
};
var RUMBLE_PRESETS = Object.freeze({
  impact: Object.freeze({ strong: 1, weak: 0.45, duration: 0.18 }),
  hit: Object.freeze({ strong: 0.5, weak: 0.3, duration: 0.1 }),
  land: Object.freeze({ strong: 0.7, weak: 0.2, duration: 0.14 }),
  shot: Object.freeze({ strong: 0.3, weak: 0.75, duration: 0.06 }),
  explosion: Object.freeze({ strong: 1, weak: 1, duration: 0.45 }),
  kerb: Object.freeze({ strong: 0, weak: 0.6, duration: 0.07 }),
  gravel: Object.freeze({ strong: 0.2, weak: 0.45, duration: 0.09 })
});
var RUMBLE_SLOTS = 8;
var RUMBLE_EPS = 0.01;

class GamepadBridge {
  constructor(input, opts = {}) {
    this.input = input;
    this.deadzone = opts.deadzone ?? 0.16;
    this.lookSensitivity = opts.lookSensitivity ?? 14;
    this.buttonMap = { ...DEFAULT_GAMEPAD_MAP, ...opts.buttonMap || {} };
    this.connected = false;
    this.activePadIndex = -1;
    this._prevButtons = new Map;
    this._stickActive = false;
    this.rumbleScale = opts.rumbleScale ?? 1;
    this.rumbleRefresh = opts.rumbleRefresh ?? 0.08;
    this.rumbleStrong = 0;
    this.rumbleWeak = 0;
    this._shotStrong = new Float32Array(RUMBLE_SLOTS);
    this._shotWeak = new Float32Array(RUMBLE_SLOTS);
    this._shotLeft = new Float32Array(RUMBLE_SLOTS);
    this._shotDur = new Float32Array(RUMBLE_SLOTS);
    this._channels = new Map;
    this._sentStrong = 0;
    this._sentWeak = 0;
    this._sinceSend = Infinity;
    this._effect = { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 };
  }
  rumble(kind, intensity = 1) {
    const spec = typeof kind === "string" ? RUMBLE_PRESETS[kind] : kind;
    if (!spec || !(spec.duration > 0))
      return false;
    let slot = 0;
    for (let i = 0;i < RUMBLE_SLOTS; i++) {
      if (this._shotLeft[i] <= 0) {
        slot = i;
        break;
      }
      if (this._shotLeft[i] < this._shotLeft[slot])
        slot = i;
    }
    this._shotStrong[slot] = clamp01(spec.strong * intensity);
    this._shotWeak[slot] = clamp01(spec.weak * intensity);
    this._shotLeft[slot] = spec.duration;
    this._shotDur[slot] = spec.duration;
    return true;
  }
  setRumbleChannel(name, strong, weak) {
    let ch = this._channels.get(name);
    if (!ch) {
      ch = { strong: 0, weak: 0 };
      this._channels.set(name, ch);
    }
    ch.strong = clamp01(strong);
    ch.weak = clamp01(weak);
  }
  clearRumble() {
    this._shotLeft.fill(0);
    for (const ch of this._channels.values())
      ch.strong = ch.weak = 0;
  }
  _updateRumble(pad, dt) {
    let strong = 0;
    let weak = 0;
    for (let i = 0;i < RUMBLE_SLOTS; i++) {
      const left = this._shotLeft[i];
      if (left <= 0)
        continue;
      const k = left / this._shotDur[i];
      strong = Math.max(strong, this._shotStrong[i] * k);
      weak = Math.max(weak, this._shotWeak[i] * k);
      this._shotLeft[i] = left - dt;
    }
    for (const ch of this._channels.values()) {
      if (ch.strong > strong)
        strong = ch.strong;
      if (ch.weak > weak)
        weak = ch.weak;
    }
    const scale = clamp01(this.rumbleScale);
    strong *= scale;
    weak *= scale;
    if (strong < RUMBLE_EPS)
      strong = 0;
    if (weak < RUMBLE_EPS)
      weak = 0;
    this.rumbleStrong = strong;
    this.rumbleWeak = weak;
    const actuator = pad && pad.vibrationActuator;
    if (!actuator || typeof actuator.playEffect !== "function")
      return;
    this._sinceSend += dt;
    const silent = strong === 0 && weak === 0;
    const wasSilent = this._sentStrong === 0 && this._sentWeak === 0;
    if (silent) {
      if (!wasSilent)
        this._stopActuator(actuator);
      return;
    }
    const changed = Math.abs(strong - this._sentStrong) > 0.04 || Math.abs(weak - this._sentWeak) > 0.04;
    if (!changed && !wasSilent && this._sinceSend < this.rumbleRefresh)
      return;
    const fx = this._effect;
    fx.duration = Math.ceil(this.rumbleRefresh * 1000) + 40;
    fx.strongMagnitude = strong;
    fx.weakMagnitude = weak;
    swallow(actuator.playEffect("dual-rumble", fx));
    this._sentStrong = strong;
    this._sentWeak = weak;
    this._sinceSend = 0;
  }
  _stopActuator(actuator) {
    if (typeof actuator.reset === "function")
      swallow(actuator.reset());
    else {
      const fx = this._effect;
      fx.duration = 1;
      fx.strongMagnitude = 0;
      fx.weakMagnitude = 0;
      swallow(actuator.playEffect("dual-rumble", fx));
    }
    this._sentStrong = 0;
    this._sentWeak = 0;
    this._sinceSend = Infinity;
  }
  _applyDeadzone(v) {
    const a = Math.abs(v);
    if (a < this.deadzone)
      return 0;
    return Math.sign(v) * ((a - this.deadzone) / (1 - this.deadzone));
  }
  poll(dt = 1 / 60, mockPads = null) {
    const pads = mockPads ?? (typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : null);
    let pad = null;
    if (pads) {
      for (let i = 0;i < pads.length; i++) {
        if (pads[i] && pads[i].connected !== false) {
          pad = pads[i];
          this.activePadIndex = i;
          break;
        }
      }
    }
    if (!pad) {
      if (this.connected)
        this.releaseAll();
      this.connected = false;
      this.activePadIndex = -1;
      this.clearRumble();
      this.rumbleStrong = this.rumbleWeak = 0;
      this._sentStrong = this._sentWeak = 0;
      this._sinceSend = Infinity;
      return false;
    }
    this.connected = true;
    const axes = pad.axes || [];
    const lx = this._applyDeadzone(axes[0] || 0);
    const ly = this._applyDeadzone(axes[1] || 0);
    if (lx !== 0 || ly !== 0) {
      this.input.setStick(lx, ly);
      this._stickActive = true;
    } else if (this._stickActive) {
      this.input.setStick(0, 0);
      this._stickActive = false;
    }
    const rx = this._applyDeadzone(axes[2] || 0);
    const ry = this._applyDeadzone(axes[3] || 0);
    if (rx !== 0 || ry !== 0) {
      const scale = this.lookSensitivity * Math.min(0.05, Math.max(0.005, dt)) * 60;
      this.input.look(rx * scale, ry * scale);
    }
    const btns = pad.buttons || [];
    for (const [idxStr, code] of Object.entries(this.buttonMap)) {
      const idx = Number(idxStr);
      const b = btns[idx];
      const pressed = !!(b && (typeof b === "object" ? b.pressed || b.value > 0.5 : b > 0.5));
      const was = this._prevButtons.get(code) || false;
      if (pressed !== was) {
        this._prevButtons.set(code, pressed);
        if (pressed)
          this.input.down(code);
        else
          this.input.up(code);
      }
    }
    this._updateRumble(pad, dt);
    return true;
  }
  releaseAll() {
    for (const [code, was] of this._prevButtons.entries()) {
      if (was)
        this.input.up(code);
    }
    this._prevButtons.clear();
    if (this._stickActive) {
      this.input.setStick(0, 0);
      this._stickActive = false;
    }
  }
}
function clamp01(v) {
  return v > 0 ? v < 1 ? v : 1 : 0;
}
function noop() {}
function swallow(p) {
  if (p && typeof p.catch === "function")
    p.catch(noop);
}
// packages/core/DeterministicRng.js
function createDeterministicRng(seed = 2026) {
  let s = seed >>> 0;
  return () => {
    s = s + 1831565813 >>> 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// packages/core/DebugBridge.js
var GLOBAL_NAME = "__3A_DEBUG__";
var DEFAULT_QA_SEED = 20260417;
var MAX_SEED = 4294967295;
var MAX_STEP_SECONDS = 1;
var MAX_STEP_FRAMES = 36000;
var HOOK_NAMES = ["isReady", "state", "step", "render", "setKey", "clearInput", "reset", "startLoop", "stopLoop", "stats", "sendAction", "runSelfTests"];
var isSeed = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_SEED;
function assertSeed(seed) {
  if (!isSeed(seed))
    throw new RangeError(`[3a debug] seed must be an integer within [0, ${MAX_SEED}], got ${String(seed)}`);
}
function readDebugQuery(search = globalThis.location?.search ?? "") {
  const params = new URLSearchParams(search);
  const qa = params.get("qa") === "1";
  const raw = params.get("seed");
  const seed = raw === null || raw.trim() === "" ? NaN : Number(raw);
  if (raw !== null && !isSeed(seed))
    console.warn(`[3a debug] ignoring ?seed=${raw}: expected an integer within [0, ${MAX_SEED}]`);
  return { qa, seed: isSeed(seed) ? seed : qa ? DEFAULT_QA_SEED : null };
}

class DebugBridge {
  constructor({ maxLog = 500, aliases = [], qa, seed } = {}) {
    if (!(maxLog >= 1))
      throw new RangeError(`DebugBridge maxLog must be >= 1, got ${maxLog}`);
    if (!Array.isArray(aliases) || aliases.some((name) => typeof name !== "string" || !name)) {
      throw new TypeError("DebugBridge aliases must be an array of non-empty global names");
    }
    const flags = readDebugQuery();
    const initialSeed = seed !== undefined ? seed : flags.seed;
    if (initialSeed !== null)
      assertSeed(initialSeed);
    this.log = [];
    this.maxLog = maxLog;
    this.aliases = aliases;
    this.qa = !!(qa ?? flags.qa);
    this.paused = this.qa;
    this.seed = null;
    this.timeFn = () => 0;
    this.hooks = null;
    this._frameKeys = null;
    this._seededRandom = null;
    this._nativeRandom = null;
    this.api = {
      log: this.log,
      extend: (nameOrMembers, value) => this.extend(nameOrMembers, value)
    };
    if (initialSeed !== null)
      this._restartRandom(initialSeed);
  }
  setClock(fn) {
    if (typeof fn !== "function")
      throw new TypeError("DebugBridge.setClock expects a function returning seconds");
    this.timeFn = fn;
  }
  record(entry) {
    const t = Number(this.timeFn());
    this.log.push({ t: Number.isFinite(t) ? +t.toFixed(3) : 0, ...entry });
    if (this.log.length > this.maxLog)
      this.log.shift();
  }
  extend(nameOrMembers, value) {
    if (nameOrMembers !== null && typeof nameOrMembers === "object") {
      Object.defineProperties(this.api, Object.getOwnPropertyDescriptors(nameOrMembers));
    } else if (typeof nameOrMembers === "string" && nameOrMembers) {
      Object.defineProperty(this.api, nameOrMembers, { value, writable: true, enumerable: true, configurable: true });
    } else {
      throw new TypeError("DebugBridge.extend expects an object of members or a (name, value) pair");
    }
    return this;
  }
  attach(hooks) {
    if (hooks === null || typeof hooks !== "object")
      throw new TypeError("DebugBridge.attach expects an object of hooks");
    for (const [name, fn] of Object.entries(hooks)) {
      if (!HOOK_NAMES.includes(name)) {
        throw new TypeError(`DebugBridge.attach: unknown hook "${name}" (expected one of ${HOOK_NAMES.join(", ")})`);
      }
      if (typeof fn !== "function")
        throw new TypeError(`DebugBridge.attach: hook "${name}" must be a function`);
    }
    const first = !this.hooks;
    this.hooks = { ...this.hooks, ...hooks };
    if (first) {
      const bridge = this;
      this.extend({
        get ready() {
          return bridge.ready;
        },
        get qa() {
          return bridge.qa;
        },
        get paused() {
          return bridge.paused;
        },
        get seed() {
          return bridge.seed;
        },
        state: () => this.state(),
        step: (dt, frames) => this.step(dt, frames),
        setKey: (code, isDown) => this.setKey(code, isDown),
        reset: (seed) => this.reset(seed),
        pause: () => this.pause(),
        resume: () => this.resume(),
        hasHook: (name) => this.hasHook(name)
      });
    }
    if ("stats" in hooks)
      this.extend("stats", () => this.stats());
    if ("sendAction" in hooks)
      this.extend("sendAction", (action) => this.sendAction(action));
    if ("runSelfTests" in hooks)
      this.extend("runSelfTests", () => this.runSelfTests());
    return this;
  }
  get ready() {
    return !!this.hooks && (this.hooks.isReady ? !!this.hooks.isReady() : true);
  }
  state() {
    return this._hook("state")();
  }
  step(dt = 1 / 60, frames = 1) {
    const step = this._hook("step");
    if (typeof dt !== "number" || !(dt > 0 && dt <= MAX_STEP_SECONDS)) {
      throw new RangeError(`[3a debug] step(dt, frames): dt must be within (0, ${MAX_STEP_SECONDS}] seconds, got ${String(dt)}`);
    }
    if (!Number.isInteger(frames) || frames < 1 || frames > MAX_STEP_FRAMES) {
      throw new RangeError(`[3a debug] step(dt, frames): frames must be an integer within [1, ${MAX_STEP_FRAMES}], got ${String(frames)}`);
    }
    if (!this.ready)
      throw new Error("[3a debug] step() called before the runtime is ready; wait for ready === true");
    this.pause();
    for (let i = 0;i < frames; i++) {
      if (this._frameKeys)
        this._rekeyRandom();
      step(dt);
    }
    return this.api.state();
  }
  setKey(code, isDown) {
    const setKey = this._hook("setKey");
    if (typeof code !== "string" || !code) {
      throw new TypeError(`[3a debug] setKey(code, isDown): code must be a KeyboardEvent.code string, got ${String(code)}`);
    }
    setKey(code, !!isDown);
  }
  reset(seed = this.seed) {
    const reset = this._hook("reset");
    if (seed !== null)
      assertSeed(seed);
    this.hooks.clearInput?.();
    this.log.length = 0;
    if (seed !== null)
      this._restartRandom(seed);
    reset();
    this.hooks.render?.();
    return this.api.state();
  }
  pause() {
    this.paused = true;
    this.hooks?.stopLoop?.();
  }
  resume() {
    this.paused = false;
    this.hooks?.startLoop?.();
  }
  hasHook(name) {
    return typeof this.hooks?.[name] === "function";
  }
  stats() {
    return this._hook("stats")();
  }
  sendAction(action) {
    const sendAction = this._hook("sendAction");
    if (action === null || typeof action !== "object" || Array.isArray(action)) {
      throw new TypeError("[3a debug] sendAction(action): action must be a non-null plain object");
    }
    return sendAction(action);
  }
  runSelfTests() {
    return this._hook("runSelfTests")();
  }
  install() {
    if (typeof window === "undefined")
      return this;
    window[GLOBAL_NAME] = this.api;
    for (const alias of this.aliases)
      window[alias] = this.api;
    if (this.qa) {
      console.info(`[3a debug] ?qa=1 holds the realtime loop: drive it with ${GLOBAL_NAME}.step(dt, frames) and .reset(seed), or call .resume().`);
    }
    return this;
  }
  uninstall() {
    if (typeof window !== "undefined") {
      for (const name of [GLOBAL_NAME, ...this.aliases]) {
        if (window[name] === this.api)
          delete window[name];
      }
    }
    if (this._seededRandom && Math.random === this._seededRandom)
      Math.random = this._nativeRandom;
    this._frameKeys = null;
    this._seededRandom = null;
    this._nativeRandom = null;
    this.seed = null;
    return this;
  }
  _restartRandom(seed) {
    if (!this._seededRandom)
      this._nativeRandom = Math.random;
    this.seed = seed;
    this._frameKeys = createDeterministicRng(seed);
    this._rekeyRandom();
  }
  _rekeyRandom() {
    this._seededRandom = createDeterministicRng(this._frameKeys() * 4294967296);
    Math.random = this._seededRandom;
  }
  _hook(name) {
    const fn = this.hooks?.[name];
    if (!fn)
      throw new Error(`[3a debug] ${name}() is unavailable: no "${name}" hook is attached (DebugBridge.attach({ ${name} }))`);
    return fn;
  }
}
// packages/core/SynthAudio.js
var TAU = Math.PI * 2;
var LN_1000 = Math.log(1000);
function createRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = s + 1831565813 >>> 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
var MODAL_PRESETS = Object.freeze({
  bell: Object.freeze([
    [0.5, 0.4, 7.5],
    [1, 0.52, 5.2],
    [1.183, 0.4, 4.3],
    [1.497, 0.2, 3.2],
    [2.013, 0.46, 3],
    [2.53, 0.18, 2.1],
    [2.66, 0.15, 1.8],
    [3.24, 0.1, 1.3],
    [4.17, 0.06, 0.9],
    [5.43, 0.035, 0.55]
  ].map(([ratio, amp, dec]) => Object.freeze({ ratio, amp, t60: dec * 1.2, beatHz: 0.45 + ratio * 0.42 }))),
  bar: Object.freeze([
    [1, 1, 1.6],
    [2.756, 0.45, 0.8],
    [5.404, 0.22, 0.45],
    [8.933, 0.1, 0.25]
  ].map(([ratio, amp, t60]) => Object.freeze({ ratio, amp, t60 })))
});
var SVF_MODE = Object.freeze({ LOWPASS: 0, BANDPASS: 1, HIGHPASS: 2, NOTCH: 3 });

class SvfFilter {
  constructor(sampleRate = 48000, cutoff = 1000, q = Math.SQRT1_2) {
    this.sampleRate = sampleRate;
    this._s = new Float64Array(11);
    this.setCutoff(cutoff, q);
  }
  get cutoff() {
    return this._s[9];
  }
  get q() {
    return this._s[10];
  }
  get k() {
    return this._s[0];
  }
  get lp() {
    return this._s[6];
  }
  get bp() {
    return this._s[7];
  }
  get hp() {
    return this._s[8];
  }
  setCutoff(cutoff, q) {
    const s = this._s;
    if (q !== undefined)
      s[10] = q;
    const fc = Math.min(this.sampleRate * 0.49, Math.max(1, cutoff));
    const g = Math.tan(Math.PI * fc / this.sampleRate);
    const k = 1 / s[10];
    const a1 = 1 / (1 + g * (g + k));
    s[0] = k;
    s[1] = a1;
    s[2] = g * a1;
    s[3] = g * g * a1;
    s[9] = fc;
    return this;
  }
  reset() {
    this._s.fill(0, 4, 9);
    return this;
  }
  process(x) {
    const s = this._s;
    const ic1 = s[4], ic2 = s[5];
    const v3 = x - ic2;
    const v1 = s[1] * ic1 + s[2] * v3;
    const v2 = ic2 + s[2] * ic1 + s[3] * v3;
    s[4] = 2 * v1 - ic1;
    s[5] = 2 * v2 - ic2;
    s[6] = v2;
    s[7] = v1;
    s[8] = x - s[0] * v1 - v2;
    return v2;
  }
  processBlock(input, output = input, mode = 0, start = 0, end = input.length) {
    const s = this._s;
    const k = s[0], a1 = s[1], a2 = s[2], a3 = s[3];
    let ic1 = s[4], ic2 = s[5], v1 = s[7], v2 = s[6], hp = s[8];
    for (let i = start;i < end; i++) {
      const x = input[i];
      const v3 = x - ic2;
      v1 = a1 * ic1 + a2 * v3;
      v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1;
      ic2 = 2 * v2 - ic2;
      hp = x - k * v1 - v2;
      output[i] = mode === 0 ? v2 : mode === 1 ? k * v1 : mode === 2 ? hp : x - k * v1;
    }
    s[4] = ic1;
    s[5] = ic2;
    s[6] = v2;
    s[7] = v1;
    s[8] = hp;
    return output;
  }
}
var _noiseBuffers = new WeakMap;
var _voiceRng = createRng(3825389);
// packages/core/SynthWorklet.js
var SYNTH_ENGINE_PROCESSOR_NAME = "3a-synth-engine";
var SYNTH_ENGINE_PARAMETERS = Object.freeze([
  Object.freeze({ name: "rpm", defaultValue: 800, minValue: 0, maxValue: 20000, automationRate: "k-rate" }),
  Object.freeze({ name: "load", defaultValue: 0.3, minValue: 0, maxValue: 1, automationRate: "k-rate" }),
  Object.freeze({ name: "throttle", defaultValue: 0, minValue: 0, maxValue: 1, automationRate: "k-rate" }),
  Object.freeze({ name: "cylinders", defaultValue: 4, minValue: 1, maxValue: 16, automationRate: "k-rate" }),
  Object.freeze({ name: "airspeed", defaultValue: 0, minValue: 0, maxValue: 400, automationRate: "k-rate" })
]);

class SynthEngineDsp {
  constructor(sampleRate = 48000, options = {}, FilterClass = SvfFilter) {
    const o = options || {};
    this.sampleRate = sampleRate;
    this.targets = new Float64Array(5);
    this.targets[0] = 800;
    this.targets[1] = 0.3;
    this.targets[3] = 4;
    this._st = new Float64Array(9);
    this._rng = new Uint32Array(1);
    this._cylRand = new Float64Array(16);
    const B = 128;
    this._noise = new Float64Array(3 * B);
    this._exc = new Float64Array(B);
    this._prop = new Float64Array(B);
    this._w1 = new Float64Array(B);
    this._w2 = new Float64Array(B);
    this._ws = new Float64Array(B);
    this._r1 = new Float64Array(B);
    this._r2 = new Float64Array(B);
    this._r3 = new Float64Array(B);
    this._m = new Float64Array(B);
    this._wl = new Float64Array(B);
    this._wr = new Float64Array(B);
    this._rb = new Float64Array(B);
    this.blades = 0;
    this.cylinderImbalance = 0.2;
    this.jitter = 0.1;
    this.smoothing = 0.03;
    this.gain = 1;
    this.exhaustTuning = 1;
    this.gustiness = 1;
    this.seed = 1;
    this.setParams(o);
    this._ex1 = new FilterClass(sampleRate, 92, 1 / 0.35);
    this._ex2 = new FilterClass(sampleRate, 215, 1 / 0.28);
    this._ex3 = new FilterClass(sampleRate, 470, 1 / 0.4);
    this._mech = new FilterClass(sampleRate, 1400, 1 / 0.9);
    this._windL = new FilterClass(sampleRate, 260, 1 / 1.3);
    this._windR = new FilterClass(sampleRate, 260, 1 / 1.3);
    this._rumble = new FilterClass(sampleRate, 110, 1 / 1.2);
    this.reset();
  }
  get rpm() {
    return this.targets[0];
  }
  set rpm(v) {
    this.targets[0] = v;
  }
  get load() {
    return this.targets[1];
  }
  set load(v) {
    this.targets[1] = v;
  }
  get throttle() {
    return this.targets[2];
  }
  set throttle(v) {
    this.targets[2] = v;
  }
  get cylinders() {
    return this.targets[3];
  }
  set cylinders(v) {
    this.targets[3] = v;
  }
  get airspeed() {
    return this.targets[4];
  }
  set airspeed(v) {
    this.targets[4] = v;
  }
  setParams(p) {
    if (p.rpm !== undefined)
      this.rpm = p.rpm;
    if (p.load !== undefined)
      this.load = p.load;
    if (p.throttle !== undefined)
      this.throttle = p.throttle;
    if (p.cylinders !== undefined)
      this.cylinders = p.cylinders;
    if (p.airspeed !== undefined)
      this.airspeed = p.airspeed;
    if (p.blades !== undefined)
      this.blades = p.blades;
    if (p.cylinderImbalance !== undefined)
      this.cylinderImbalance = p.cylinderImbalance;
    if (p.jitter !== undefined)
      this.jitter = p.jitter;
    if (p.smoothing !== undefined)
      this.smoothing = p.smoothing;
    if (p.gain !== undefined)
      this.gain = p.gain;
    if (p.exhaustTuning !== undefined)
      this.exhaustTuning = p.exhaustTuning;
    if (p.gustiness !== undefined)
      this.gustiness = p.gustiness;
    if (p.seed !== undefined)
      this.seed = p.seed;
    return this;
  }
  reset() {
    this._rng[0] = this.seed >>> 0;
    for (let c = 0;c < 16; c++)
      this._cylRand[c] = this._rand();
    const st = this._st, p = this.targets;
    st.fill(0);
    st[0] = Math.max(0, p[0]);
    st[1] = p[1];
    st[2] = p[2];
    st[3] = Math.max(0, p[4]);
    this._ex1.reset();
    this._ex2.reset();
    this._ex3.reset();
    this._mech.reset();
    this._windL.reset();
    this._windR.reset();
    this._rumble.reset();
    return this;
  }
  _rand() {
    const s = this._rng[0] + 1831565813 >>> 0;
    this._rng[0] = s;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  }
  process(left, right = null, start = 0, end = left.length) {
    for (let s = start;s < end; s += 128)
      this._render(left, right, s, Math.min(end, s + 128));
  }
  _render(left, right, start, end) {
    const n = end - start;
    const sr = this.sampleRate, st = this._st, p = this.targets;
    const TWO_PI = Math.PI * 2;
    const a = 1 - Math.exp(-n / (Math.max(0.0001, this.smoothing) * sr));
    const rpm0 = st[0];
    st[0] += (Math.max(0, p[0]) - st[0]) * a;
    st[1] += (p[1] - st[1]) * a;
    st[2] += (p[2] - st[2]) * a;
    st[3] += (Math.max(0, p[4]) - st[3]) * a;
    const rpm1 = st[0];
    const load = Math.min(1, Math.max(0, st[1]));
    const thr = Math.min(1, Math.max(0, st[2]));
    const V = st[3];
    const cyl = Math.max(1, Math.min(16, Math.round(p[3])));
    const firesPerRev = cyl * 0.5;
    const blades = Math.max(0, this.blades);
    const rpmMid = 0.5 * (rpm0 + rpm1);
    const rpmN = Math.min(1.2, rpmMid / 2700);
    const pulseDecay = Math.exp(-1 / (sr * 0.0035));
    const pulse = 0.35 + 0.65 * load;
    const engGain = (0.55 + 0.45 * load) * (0.5 + 0.5 * Math.min(1, rpmMid / 800));
    const propAmp = blades > 0 ? Math.pow(rpmN, 2.3) * 0.2 : 0;
    const beta = 0.3 + 1.9 * rpmN * rpmN;
    const mechGain = (0.02 + 0.05 * thr) * rpmN;
    const tune = this.exhaustTuning;
    const e1 = this._ex1, e2 = this._ex2, e3 = this._ex3, mech = this._mech, wl = this._windL, wr = this._windR;
    e1.setCutoff(92 * tune);
    e2.setCutoff(215 * tune);
    e3.setCutoff(470 * tune);
    wl.setCutoff(260 + 13 * V);
    wr.setCutoff(260 + 13 * V);
    const v62 = V / 62, v55 = V / 55;
    const windGain = Math.min(1.3, v62 * v62) * 0.2 * Math.sqrt(260 / wl.cutoff);
    const rumbleGain = 0.012 * Math.min(1.5, v55 * v55);
    const gustK = 1 - Math.exp(-1 / (0.026 * sr));
    const gustDepth = 22 * this.gustiness;
    const drive = 1.5 + thr;
    const outGain = 0.6 * this.gain;
    const imb = this.cylinderImbalance, jit = this.jitter;
    const revScale = 1 / (60 * sr);
    const noise = this._noise;
    let rs = this._rng[0];
    for (let j = 0, m = 3 * n;j < m; j++) {
      rs = rs + 1831565813 >>> 0;
      let t = Math.imul(rs ^ rs >>> 15, 1 | rs);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      noise[j] = ((t ^ t >>> 14) >>> 0) / 4294967296;
    }
    this._rng[0] = rs;
    const exc = this._exc, prop = this._prop, w1a = this._w1, w2a = this._w2, ws = this._ws, cylRand = this._cylRand;
    let firePhase = st[4], bladePhase = st[5], e = st[6], cylIdx = st[8];
    for (let j = 0;j < n; j++) {
      const w1 = noise[3 * j] * 2 - 1, w2 = noise[3 * j + 1] * 2 - 1, wj = noise[3 * j + 2];
      w1a[j] = w1;
      w2a[j] = w2;
      ws[j] = w1 + w2;
      const rev = (rpm0 + (rpm1 - rpm0) * (j / n)) * revScale;
      firePhase += rev * firesPerRev;
      if (firePhase >= 1) {
        firePhase -= Math.floor(firePhase);
        cylIdx = cylIdx + 1 >= cyl ? 0 : cylIdx + 1;
        e += (1 - imb * cylRand[cylIdx]) * pulse * (1 - jit + 2 * jit * wj);
      }
      e *= pulseDecay;
      exc[j] = e;
      bladePhase += rev * blades;
      if (bladePhase >= 1)
        bladePhase -= Math.floor(bladePhase);
      const ph = bladePhase * TWO_PI;
      prop[j] = propAmp > 0 ? Math.sin(ph + beta * Math.sin(ph)) * propAmp : 0;
    }
    st[4] = firePhase;
    st[5] = bladePhase;
    st[6] = e;
    st[8] = cylIdx;
    const r1 = e1.processBlock(exc, this._r1, 1, 0, n);
    const r2 = e2.processBlock(exc, this._r2, 1, 0, n);
    const r3 = e3.processBlock(exc, this._r3, 1, 0, n);
    const mo = mech.processBlock(w1a, this._m, 1, 0, n);
    const wlo = wl.processBlock(w1a, this._wl, 1, 0, n);
    const wro = wr.processBlock(w2a, this._wr, 1, 0, n);
    const rb = this._rumble.processBlock(ws, this._rb, 0, 0, n);
    const g1 = 0.95 * e1.q * engGain * 0.42, g2 = 0.55 * e2.q * engGain * 0.42, g3 = 0.28 * e3.q * engGain * 0.42;
    const gm = mechGain * mech.q, gw = windGain * wl.q;
    let slow = st[7];
    for (let j = 0;j < n; j++) {
      const core = r1[j] * g1 + r2[j] * g2 + r3[j] * g3 + prop[j] + mo[j] * gm;
      slow += (w2a[j] - slow) * gustK;
      const gust = Math.max(0, 1 + gustDepth * slow) * gw;
      const low = rb[j] * rumbleGain;
      const l = Math.tanh((core + wlo[j] * gust + low) * drive) * outGain;
      const r = Math.tanh((core + wro[j] * gust + low) * drive) * outGain;
      const i = start + j;
      if (right) {
        left[i] = l;
        right[i] = r;
      } else
        left[i] = 0.5 * (l + r);
    }
    st[7] = slow;
  }
}
function buildProcessorSource(name) {
  const reads = SYNTH_ENGINE_PARAMETERS.map((p, i) => `    t[${i}] = parameters.${p.name}[0];`).join(`
`);
  return `// 3a SynthWorklet processor (generated from packages/core/SynthWorklet.js)
const SvfFilter3a = (${SvfFilter.toString()});
const SynthEngineDsp3a = (${SynthEngineDsp.toString()});
const PARAMS3a = ${JSON.stringify(SYNTH_ENGINE_PARAMETERS)};
class SynthEngineProcessor3a extends AudioWorkletProcessor {
  static get parameterDescriptors() { return PARAMS3a; }
  constructor(options) {
    super();
    this.dsp = new SynthEngineDsp3a(sampleRate, (options && options.processorOptions) || {}, SvfFilter3a);
    this.alive = true;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (!m) return;
      if (m.type === "dispose") this.alive = false;
      else if (m.type === "reset") this.dsp.reset();
      else if (m.type === "options" && m.options) this.dsp.setParams(m.options);
    };
  }
  process(inputs, outputs, parameters) {
    const out = outputs[0];
    if (!out || out.length === 0) return this.alive;
    const d = this.dsp, t = d.targets;
${reads}
    d.process(out[0], out.length > 1 ? out[1] : null);
    for (let c = 2; c < out.length; c++) out[c].set(out[0]);
    return this.alive;
  }
}
registerProcessor(${JSON.stringify(name)}, SynthEngineProcessor3a);
`;
}
var SYNTH_WORKLET_SOURCE = buildProcessorSource(SYNTH_ENGINE_PROCESSOR_NAME);
var _modules = new WeakMap;
// packages/vehicle-3d/VehicleWorld.js
var WEATHER_PRESETS = {
  midday: {
    label: "荒野正午",
    weatherMode: "clear",
    headlights: false,
    gripMul: 1,
    rainLens: 0,
    sandHaze: 0,
    sunDirection: [-0.46, -0.72, -0.52],
    sunColor: 16773332,
    sunIntensity: 3.85,
    hemiSky: 8173823,
    hemiGround: 10049584,
    hemiIntensity: 0.56,
    fillColor: 7315416,
    fillIntensity: 0.34,
    fogColor: 13678748,
    fogDensity: 0.00054,
    exposure: 1.04,
    envIntensity: 0.86,
    backgroundIntensity: 0.96,
    sunHaloColor: 16772034,
    sunHaloOpacity: 0.48,
    sunHaloSize: 360,
    bloomStrength: 0.16,
    bloomThreshold: 1.24,
    bloomRadius: 0.45,
    lutStrength: 0.32,
    vignettePower: 0.18,
    dustSunTint: 16770236,
    dustShadowTint: 9068350,
    atmosphere: {
      rayleighColor: 10074332,
      mieColor: 16768941,
      dustColor: 14270110,
      density: 0.00056,
      heightFalloff: 0.011,
      baseHeight: 82,
      mieStrength: 0.42
    }
  },
  sunset: {
    label: "黄金日落",
    weatherMode: "clear",
    headlights: true,
    gripMul: 1,
    rainLens: 0,
    sandHaze: 0,
    sunDirection: [-0.82, -0.22, -0.53],
    sunColor: 16742438,
    sunIntensity: 4.5,
    hemiSky: 16748108,
    hemiGround: 4332047,
    hemiIntensity: 0.44,
    fillColor: 4546214,
    fillIntensity: 0.42,
    fogColor: 12412224,
    fogDensity: 0.00084,
    exposure: 1.04,
    envIntensity: 0.6,
    backgroundIntensity: 0.88,
    sunHaloColor: 16746546,
    sunHaloOpacity: 0.82,
    sunHaloSize: 520,
    bloomStrength: 0.24,
    bloomThreshold: 1.12,
    bloomRadius: 0.54,
    lutStrength: 0.44,
    vignettePower: 0.24,
    dustSunTint: 16753746,
    dustShadowTint: 6501672,
    atmosphere: {
      rayleighColor: 7040148,
      mieColor: 16747325,
      dustColor: 12742213,
      density: 0.00086,
      heightFalloff: 0.014,
      baseHeight: 82,
      mieStrength: 0.78
    }
  },
  sandstorm: {
    label: "狂沙风暴",
    weatherMode: "sandstorm",
    headlights: true,
    gripMul: 0.94,
    rainLens: 0,
    sandHaze: 0.42,
    sunDirection: [-0.62, -0.34, -0.68],
    sunColor: 16751426,
    sunIntensity: 2.65,
    hemiSky: 14259803,
    hemiGround: 7224094,
    hemiIntensity: 0.64,
    fillColor: 12877384,
    fillIntensity: 0.4,
    fogColor: 13206860,
    fogDensity: 0.0017,
    exposure: 1.02,
    envIntensity: 0.58,
    backgroundIntensity: 0.65,
    sunHaloColor: 16752712,
    sunHaloOpacity: 0.65,
    sunHaloSize: 640,
    bloomStrength: 0.2,
    bloomThreshold: 1.18,
    bloomRadius: 0.52,
    lutStrength: 0.38,
    vignettePower: 0.24,
    dustSunTint: 16100196,
    dustShadowTint: 8868140,
    atmosphere: {
      rayleighColor: 13208405,
      mieColor: 16755288,
      dustColor: 13929808,
      density: 0.0016,
      heightFalloff: 0.008,
      baseHeight: 92,
      mieStrength: 0.72
    }
  },
  rain: {
    label: "峡谷阵雨",
    weatherMode: "rain",
    headlights: true,
    gripMul: 0.88,
    rainLens: 0.85,
    sandHaze: 0,
    sunDirection: [-0.38, -0.64, -0.66],
    sunColor: 10404070,
    sunIntensity: 1.75,
    hemiSky: 6060185,
    hemiGround: 2893862,
    hemiIntensity: 0.68,
    fillColor: 5930152,
    fillIntensity: 0.45,
    fogColor: 6057602,
    fogDensity: 0.0019,
    exposure: 1.02,
    envIntensity: 0.64,
    backgroundIntensity: 0.62,
    sunHaloColor: 11061483,
    sunHaloOpacity: 0.18,
    sunHaloSize: 320,
    bloomStrength: 0.22,
    bloomThreshold: 1.08,
    bloomRadius: 0.5,
    lutStrength: 0.22,
    vignettePower: 0.24,
    dustSunTint: 13162728,
    dustShadowTint: 5003366,
    atmosphere: {
      rayleighColor: 5795205,
      mieColor: 10205396,
      dustColor: 6452101,
      density: 0.0018,
      heightFalloff: 0.008,
      baseHeight: 88,
      mieStrength: 0.28
    }
  }
};
var WEATHER_KEYS = ["midday", "sunset", "sandstorm", "rain"];

class VehicleWorld {
  constructor(container, opts = {}) {
    this.events = opts.events || new EventBus;
    this.timeScale = opts.timeScale || new TimeScaleStack;
    this._ownsDebug = !opts.debug;
    this.debug = opts.debug || new DebugBridge;
    this.fh5Db = opts.fh5Db || null;
    this.stage = new OpenWorldStage(container, {
      mobile: opts.mobile,
      fov: this.fh5Db?.camera?.followLow?.FOV ?? opts.fov ?? 48.5,
      shadowRadius: opts.shadowRadius ?? 78,
      fh5TimeOfDay: this.fh5Db?.timeOfDay || null
    });
    this.scene = this.stage.scene;
    this.stage.scene.add(this.stage.camera);
    this.input = new Input(this.stage.dom, {
      pointerLock: false,
      preventKeys: ["Space", "Backspace", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]
    });
    this.gamepad = new GamepadBridge(this.input, {
      buttonMap: {
        0: "Space",
        1: "KeyB",
        2: "KeyV",
        3: "KeyY",
        4: "KeyR",
        5: "KeyC",
        6: "KeyS",
        7: "KeyW"
      }
    });
    this.audio = new EngineAudio;
    if (opts.audioDb)
      this.audio.setAudioDb(opts.audioDb);
    this.vfx = new OffroadVfx(this.stage.scene);
    this.stage.attachVolumetricVfx?.(this.vfx);
    this._drawBufSize = new THREE11.Vector2(1280, 720);
    this._syncVfxDepthBinding();
    this.drivingLine = new DrivingLine(this.stage.scene);
    this.destructibles = new OffroadDestructibles(this.stage.scene);
    this.rewindBuffer = new VehicleRewindBuffer({ maxSeconds: 5, hz: 60, maxVehicles: 8 });
    this.terrain = null;
    this.terrainMesh = null;
    this.director = null;
    this.cameraRig = null;
    this.playerVehicle = null;
    this.aiRacers = [];
    this.allVehicles = [];
    this.aiDifficulty = opts.aiDifficulty || "expert";
    this.weatherKey = "midday";
    this.autoPopulateDestructibles = opts.autoPopulateDestructibles ?? true;
    this.paused = false;
    this._raf = 0;
    this._lastTime = 0;
    this._onHudUpdate = opts.onHudUpdate || null;
    this._onFrameUpdate = opts.onFrameUpdate || null;
    this._worldPropsGroup = null;
    this._impactScratch = { x: 0, y: 0, z: 0, nx: 0, nz: 0, normalSpeed: 0, scrapeSpeed: 0, severity: 0, normalImpulse: 0 };
    this._autoRewindRemaining = 0;
    this._rubSkillCooldown = 0;
    this._initialTrackData = null;
    this._initialTrackOpts = null;
    this._initialEntriesFactory = null;
    this._unlock = () => this.audio.unlock();
    if (typeof window !== "undefined") {
      window.addEventListener("keydown", this._unlock, { once: true });
      window.addEventListener("pointerdown", this._unlock, { once: true });
    }
    this.events.on("race:countdown", () => this.audio.playBeep(587, 0.12));
    this.events.on("race:go", () => this.audio.playBeep(988, 0.24));
    this.events.on("race:checkpoint", () => this.audio.playCheckpoint());
    this.events.on("race:lap", () => this.audio.playCheckpoint());
    this.events.on("race:skill", ({ multiplier }) => this.audio.playSkillTick(multiplier));
    this.events.on("race:skillBank", () => this.audio.playSkillBank());
    this.events.on("race:skillBreak", () => this.audio.playSkillBreak());
    this._installDebugBridge();
  }
  _syncVfxDepthBinding() {
    if (!this.vfx || !this.stage)
      return;
    const sz = this.stage.getDrawingBufferSize?.(this._drawBufSize) || this._drawBufSize;
    const depthTex = this.stage.gtaoEnabled ? this.stage.sceneDepthTexture : null;
    this.vfx.bindDepthBuffer(depthTex, this.stage.camera, sz.x, sz.y);
  }
  _installDebugBridge() {
    const snapshotState = () => ({
      ready: !!(this.terrain && this.playerVehicle),
      rewinding: this.rewindBuffer.rewinding,
      rewindAvailableSec: Number(this.rewindBuffer.availableSeconds.toFixed(2)),
      weather: this.weatherKey,
      cameraMode: this.cameraRig?.mode || "chaseNear",
      player: this.playerVehicle ? {
        x: Number(this.playerVehicle.position.x.toFixed(3)),
        y: Number(this.playerVehicle.position.y.toFixed(3)),
        z: Number(this.playerVehicle.position.z.toFixed(3)),
        speedKmh: Number(this.playerVehicle.speedKmh.toFixed(2)),
        gear: this.playerVehicle.gear,
        rpm: Math.round(this.playerVehicle.rpm),
        driftAngle: Number(this.playerVehicle.driftAngle.toFixed(3)),
        brakeDiscTemp: Number((this.playerVehicle.brakeDiscTemp || 0).toFixed(2)),
        bodyDamage: Number((this.playerVehicle.bodyDamage || 0).toFixed(2))
      } : null,
      race: this.director?.getPlayerState() || null
    });
    this.debug.attach({
      isReady: () => !!(this.terrain && this.playerVehicle),
      state: snapshotState,
      step: (dt) => this.step(dt),
      render: () => this._presentFrame(),
      setKey: (code, isDown) => isDown ? this.input.down(code) : this.input.up(code),
      clearInput: () => this.input.reset(),
      reset: () => {
        this._latchImmediateRace();
        this.rewindBuffer.clear();
        this._autoRewindRemaining = 0;
        this._rubSkillCooldown = 0;
        this.vfx.clearSkids();
        for (const it of this.destructibles.items) {
          if (it.broken)
            this.destructibles.restoreProp(it);
        }
        for (const v of this.allVehicles) {
          v.bodyDamage = 0;
          if (v.damageUniform)
            v.damageUniform.value = 0;
        }
        for (const ai of this.aiRacers)
          ai.reset();
        if (this.director && this._gridBackup) {
          this.director.setupGrid(this._gridBackup);
          if (this._forceImmediateRace)
            this.director.state = "racing";
        }
        if (this.playerVehicle && this.cameraRig) {
          this.cameraRig.snap(this.playerVehicle);
        }
      },
      startLoop: () => this.start(),
      stopLoop: () => this.stop()
    }).extend({
      world: this,
      engine: {
        stopLoop: () => this.stop(),
        startLoop: () => this.start(),
        step: (dt) => this.step(dt)
      },
      setCamera: (mode) => this.cameraRig?.setMode(mode),
      setWeather: (key) => this.setWeatherPreset(key),
      rewind: (sec = 3) => this.rewind(sec),
      respawn: () => {
        const pr = this.director?.racers.find((r) => r.isPlayer);
        if (pr)
          this.director.respawnRacer(pr);
      },
      telemetry: () => ({
        speedKmh: Math.round(this.playerVehicle?.speedKmh ?? 0),
        gear: this.playerVehicle?.gear ?? 1,
        rpm: Math.round(this.playerVehicle?.rpm ?? 0),
        longG: Number((this.playerVehicle?.longG ?? 0).toFixed(2)),
        latG: Number((this.playerVehicle?.latG ?? 0).toFixed(2)),
        surface: this.playerVehicle?.surface?.fh5Name ?? "unknown",
        weather: this.weatherKey,
        rewindSec: Number(this.rewindBuffer.availableSeconds.toFixed(1)),
        race: this.director?.getPlayerState()
      })
    }).install();
  }
  loadTrack(trackData, {
    heightmapFloat32 = null,
    groundTexture = null,
    terrainPbr = null,
    waterTextures = null,
    terrainSegments = 240,
    populateDestructibles = this.autoPopulateDestructibles
  } = {}) {
    if (this.terrainMesh) {
      this.stage.scene.remove(this.terrainMesh);
      this.terrainMesh.traverse?.((o) => {
        if (o.isMesh) {
          o.geometry?.dispose?.();
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats)
            m?.dispose?.();
        }
      });
    }
    if (this.director) {
      this.stage.scene.remove(this.director.gateGroup);
      this.director.gateGroup.traverse?.((o) => {
        if (o.isMesh) {
          o.geometry?.dispose?.();
          o.material?.map?.dispose?.();
          o.material?.dispose?.();
        }
      });
    }
    if (this.cameraRig) {
      this.cameraRig.dispose?.();
    }
    this.destructibles.clear();
    this.rewindBuffer.clear();
    this.terrain = new TerrainSurface(trackData, {
      heightmapFloat32,
      fh5Surfaces: this.fh5Db?.surfaces || null
    });
    this.terrainMesh = this.terrain.buildTerrainMesh({
      segments: terrainSegments,
      groundTexture,
      terrainPbr,
      waterTextures,
      atmosphereUniforms: this.stage.atmosphereUniforms
    });
    this.stage.scene.add(this.terrainMesh);
    this.director = new RaceDirector(this.terrain, trackData, this.events);
    this.stage.scene.add(this.director.gateGroup);
    this.cameraRig = new ChaseCamera(this.stage.camera, this.terrain, this.fh5Db?.camera || null);
    this.cameraRig.rainActive = WEATHER_PRESETS[this.weatherKey]?.weatherMode === "rain";
    this.drivingLine.setTerrain(this.terrain);
    this.vfx.clearSkids();
    if (populateDestructibles) {
      this.destructibles.populateTrackSideProps(this.terrain, {
        includeFences: true,
        includeCacti: !heightmapFloat32,
        includeSigns: true
      });
    }
  }
  setPropsGroup(group) {
    if (this._worldPropsGroup)
      this.stage.scene.remove(this._worldPropsGroup);
    this._worldPropsGroup = group;
    if (group)
      this.stage.scene.add(group);
  }
  setWeatherPreset(keyOrPreset) {
    const preset = typeof keyOrPreset === "string" ? WEATHER_PRESETS[keyOrPreset] || WEATHER_PRESETS.midday : keyOrPreset;
    if (typeof keyOrPreset === "string")
      this.weatherKey = keyOrPreset;
    this.stage.applyLightingPreset(preset);
    this.stage.setWeatherEffects({
      rainLens: preset.rainLens ?? 0,
      sandHaze: preset.sandHaze ?? 0
    });
    this.vfx.setLightingTint(preset.dustSunTint ?? 16770236, preset.dustShadowTint ?? 9068350, this.stage.sunDir);
    this.vfx.setWeatherMode(preset.weatherMode || "clear");
    if (this.cameraRig) {
      this.cameraRig.rainActive = preset.weatherMode === "rain";
    }
    const hlOn = !!preset.headlights;
    const gripMul = preset.gripMul ?? 1;
    for (let i = 0;i < this.allVehicles.length; i++) {
      this.allVehicles[i].headlightsOn = hlOn;
      this.allVehicles[i].weatherGripScale = gripMul;
      this.allVehicles[i].syncVisuals();
    }
    this.events.emit("weather:changed", { weather: this.weatherKey, label: preset.label || this.weatherKey });
    if (this.paused)
      this.stage.render();
    return preset;
  }
  cycleWeatherPreset() {
    const idx = WEATHER_KEYS.indexOf(this.weatherKey);
    const nextKey = WEATHER_KEYS[(idx + 1) % WEATHER_KEYS.length];
    this.setWeatherPreset(nextKey);
    return nextKey;
  }
  spawnRacers(entries) {
    for (const v of this.allVehicles) {
      v.disposeVisuals?.();
      if (v.root)
        this.stage.scene.remove(v.root);
    }
    this.allVehicles = [];
    this.aiRacers = [];
    this.playerVehicle = null;
    const gridEntries = [];
    const laneOffsets = [-3, 3, -1.6, 1.8];
    const passingCfg = this.fh5Db?.ai?.passing || {};
    const hlOn = !!WEATHER_PRESETS[this.weatherKey]?.headlights;
    const gripMul = WEATHER_PRESETS[this.weatherKey]?.gripMul ?? 1;
    entries.forEach((e, idx) => {
      const fh5Car = this.fh5Db?.cars?.[e.id] || null;
      const v = new VehiclePhysics(this.terrain, {
        ...e.spec || {},
        fh5: fh5Car,
        physicsSettings: this.fh5Db?.physicsSettings || null
      });
      v.headlightsOn = hlOn;
      v.weatherGripScale = gripMul;
      if (e.model) {
        this.stage.scene.add(e.model);
        v.attachModel(e.model, {
          groundAoTexture: e.groundAoTexture || null,
          tireNormalMap: e.tireNormalMap || null,
          splatterMaskTexture: e.splatterMaskTexture || null,
          driverTemplate: e.driverTemplate || null
        });
      }
      this.allVehicles.push(v);
      if (e.isPlayer) {
        this.playerVehicle = v;
        if (fh5Car?.audioBank) {
          this.audio.setBank(fh5Car.audioBank);
        }
      } else {
        const ai = new AiRacer(v, this.terrain, {
          skill: e.skill ?? 0.95 + idx * 0.03,
          laneOffset: laneOffsets[idx % laneOffsets.length],
          lanePhase: e.lanePhase,
          passingCfg
        });
        ai.setDifficulty(this.aiDifficulty);
        this.aiRacers.push(ai);
      }
      gridEntries.push({ id: e.id, name: e.name, carName: e.spec?.name, vehicle: v, isPlayer: !!e.isPlayer });
    });
    this._gridBackup = gridEntries;
    this.director.setupGrid(gridEntries);
    this.rewindBuffer.clear();
    this._autoRewindRemaining = 0;
    if (this.playerVehicle && this.cameraRig) {
      this.cameraRig.snap(this.playerVehicle);
    }
  }
  setAiDifficulty(level) {
    this.aiDifficulty = level;
    for (let i = 0;i < this.aiRacers.length; i++) {
      this.aiRacers[i].setDifficulty(level);
    }
  }
  rewind(secondsBack = 3) {
    if (!this.rewindBuffer.startRewind())
      return false;
    this._autoRewindRemaining = Math.max(0.4, secondsBack / this.rewindBuffer.rewindSpeed);
    this.events.emit("race:rewindStart", { availableSec: this.rewindBuffer.availableSeconds });
    return true;
  }
  _readPlayerControls() {
    const inp = this.input;
    const throttle = inp.held("KeyW") || inp.held("ArrowUp") ? 1 : 0;
    const brake = inp.held("KeyS") || inp.held("ArrowDown") ? 1 : 0;
    const left = inp.held("KeyA") || inp.held("ArrowLeft") ? 1 : 0;
    const right = inp.held("KeyD") || inp.held("ArrowRight") ? 1 : 0;
    const handbrake = inp.held("Space");
    const stickSteer = inp.stick?.x ? -inp.stick.x : 0;
    const digitalSteer = left - right;
    const useDigital = digitalSteer !== 0 || Math.abs(stickSteer) < 0.04;
    const steer = Math.max(-1, Math.min(1, digitalSteer || stickSteer));
    return { throttle, brake, steer, handbrake, isDigitalSteer: useDigital };
  }
  _latchImmediateRace() {
    if (this.director?.state === "racing" && this._gridBackup && !this._forceImmediateRace && this.director.raceTime === 0) {
      this._forceImmediateRace = true;
    }
  }
  _emitHud(rawDt, rewinding) {
    if (!this._onHudUpdate || !this.playerVehicle)
      return;
    this._onHudUpdate({
      dt: rawDt,
      vehicle: this.playerVehicle,
      race: this.director.getPlayerState(),
      racers: this.director.racers,
      cameraMode: this.cameraRig?.mode,
      weather: this.weatherKey,
      rewinding,
      rewindAvailableSec: this.rewindBuffer.availableSeconds,
      rewindFraction: this.rewindBuffer.availableFraction
    });
  }
  _presentFrame() {
    const pv = this.playerVehicle;
    if (pv) {
      this.drivingLine.update(pv);
      this.stage.followSun(pv.position);
      this.stage.setMotionTelemetry?.({
        speedFactor: Math.max(0, Math.min(1, (pv.speedKmh - 92) / 135)),
        rewindFactor: this.rewindBuffer.rewindVisualBlend,
        dt: 0
      });
    }
    this._syncVfxDepthBinding();
    this.stage.render();
    this._emitHud(0, this.rewindBuffer.rewinding);
  }
  step(rawDt) {
    if (!this.terrain || !this.director)
      return;
    if (this.paused) {
      this.input.endFrame();
      return;
    }
    this._latchImmediateRace();
    const clampedRaw = Math.min(0.05, Math.max(0.001, rawDt));
    const dt = clampedRaw * (this.timeScale.evaluateGlobal ? this.timeScale.evaluateGlobal(clampedRaw) : 1);
    this.gamepad?.poll?.(clampedRaw);
    if (this._rubSkillCooldown > 0)
      this._rubSkillCooldown = Math.max(0, this._rubSkillCooldown - dt);
    if (this.input.wasPressed("KeyC")) {
      const m = this.cameraRig?.cycleMode();
      this.events.emit("camera:changed", { mode: m });
    }
    if (this.input.wasPressed("KeyV")) {
      this.cycleWeatherPreset();
    }
    if (this.input.wasPressed("KeyR")) {
      this.rewindBuffer.stopRewind();
      this._autoRewindRemaining = 0;
      const pr = this.director.racers.find((r) => r.isPlayer);
      if (pr) {
        this.director.respawnRacer(pr);
        this.cameraRig?.snap(this.playerVehicle);
      }
    }
    if (this.input.wasPressed("KeyM")) {
      this.audio.toggleMute();
    }
    const holdRewind = this.input.held("Backspace") || this.input.held("KeyY");
    if (holdRewind && !this.rewindBuffer.rewinding && (this.director.state === "racing" || this.director.state === "finished")) {
      if (this.rewindBuffer.startRewind()) {
        this.events.emit("race:rewindStart", { availableSec: this.rewindBuffer.availableSeconds });
      }
    }
    if (this.rewindBuffer.rewinding) {
      if (this._autoRewindRemaining > 0) {
        this._autoRewindRemaining = Math.max(0, this._autoRewindRemaining - clampedRaw);
      }
      const keepRewinding = holdRewind || this._autoRewindRemaining > 0;
      if (keepRewinding) {
        const stillHasHistory = this.rewindBuffer.stepRewind(clampedRaw, this.allVehicles, this.director);
        this.audio.playRewindPulse();
        if (!stillHasHistory) {
          this._autoRewindRemaining = 0;
          if (!holdRewind) {
            this.rewindBuffer.stopRewind();
            this.events.emit("race:rewindEnd", { raceTime: this.director.raceTime });
          }
        }
      } else {
        this.rewindBuffer.stopRewind();
        this.events.emit("race:rewindEnd", { raceTime: this.director.raceTime });
      }
      this.drivingLine.update(this.playerVehicle);
      if (this.playerVehicle && this.cameraRig) {
        this._mouse ??= { dx: 0, dy: 0 };
        this.cameraRig.update(this.playerVehicle, clampedRaw, this.input.takeMouse(this._mouse), 0);
        this.stage.followSun(this.playerVehicle.position);
        this.stage.setMotionTelemetry?.({
          speedFactor: 0.15,
          rewindFactor: this.rewindBuffer.rewindVisualBlend,
          dt: clampedRaw
        });
      }
      this._syncVfxDepthBinding();
      this.stage.render();
      this._emitHud(rawDt, true);
      this.input.endFrame();
      return;
    }
    const allowDrive = this.director.state === "racing";
    const countdownLeft = this.director.state === "countdown" ? this.director.countdown : 0;
    let playerProgress = 0;
    for (let i = 0;i < this.director.racers.length; i++) {
      if (this.director.racers[i].isPlayer) {
        playerProgress = this.director.racers[i].totalProgress;
        break;
      }
    }
    if (this.playerVehicle) {
      if (!allowDrive) {
        this.playerVehicle.velocity.set(0, 0, 0);
        this.playerVehicle.speed = 0;
        this.playerVehicle.speedKmh = 0;
        this.playerVehicle.braking = true;
        this.playerVehicle.throttleInput = this.input.held("KeyW") || this.input.held("ArrowUp") ? 1 : 0;
        const targetRev = this.playerVehicle.throttleInput > 0 ? this.playerVehicle.redlineRpm * 0.78 : this.playerVehicle.idleRpm;
        this.playerVehicle.rpm += (targetRev - this.playerVehicle.rpm) * Math.min(1, 10 * dt);
        const revFrac = Math.max(0, (this.playerVehicle.rpm - this.playerVehicle.idleRpm) / Math.max(1000, this.playerVehicle.redlineRpm));
        this.playerVehicle.revRockRoll = Math.sin(countdownLeft * 26) * 0.022 * revFrac;
        this.playerVehicle.syncVisuals();
      } else {
        this.playerVehicle.revRockRoll = 0;
        const ctrl = this._readPlayerControls();
        this.playerVehicle.step(ctrl, dt);
        if (this.playerVehicle.lastWallHitSpeed > 5.5) {
          const wallSev = Math.min(1, this.playerVehicle.lastWallHitSpeed / 22);
          this.audio.playMetalClash(wallSev);
          this.cameraRig?.addDirectionalShake(0, -wallSev * 0.22, wallSev * 0.48);
        }
      }
      this.vfx.emitForVehicle(this.playerVehicle, dt, true);
      this.audio.update(this.playerVehicle, dt);
    }
    for (let idx = 0;idx < this.aiRacers.length; idx++) {
      const ai = this.aiRacers[idx];
      if (!allowDrive) {
        ai.vehicle.velocity.set(0, 0, 0);
        ai.vehicle.speed = 0;
        ai.vehicle.speedKmh = 0;
        ai.vehicle.braking = true;
        const blip = Math.sin(countdownLeft * (5.2 + idx * 1.4) + idx * 2.1) > -0.15 ? 1 : 0;
        const aiTargetRpm = blip ? ai.vehicle.redlineRpm * (0.68 + idx % 2 * 0.1) : ai.vehicle.idleRpm;
        ai.vehicle.rpm += (aiTargetRpm - ai.vehicle.rpm) * Math.min(1, 9 * dt);
        const aiRevFrac = Math.max(0, (ai.vehicle.rpm - ai.vehicle.idleRpm) / Math.max(1000, ai.vehicle.redlineRpm));
        ai.vehicle.revRockRoll = Math.sin(countdownLeft * (24 + idx * 3) + idx) * 0.024 * aiRevFrac;
        ai.vehicle.justShifted = blip === 0 && aiRevFrac > 0.52 && Math.random() < dt * 2.5;
        ai.vehicle.syncVisuals();
      } else {
        ai.vehicle.revRockRoll = 0;
        let aiRacerRec = null;
        for (let r = 0;r < this.director.racers.length; r++) {
          if (this.director.racers[r].vehicle === ai.vehicle) {
            aiRacerRec = this.director.racers[r];
            break;
          }
        }
        const nextCp = aiRacerRec ? this.director.checkpoints[aiRacerRec.nextCp] : null;
        const progDelta = aiRacerRec ? aiRacerRec.totalProgress - playerProgress : 0;
        const aiCtrl = ai.computeControls(dt, this.allVehicles, true, nextCp, progDelta);
        ai.vehicle.step(aiCtrl, dt);
      }
      this.vfx.emitForVehicle(ai.vehicle, dt, false);
    }
    const imp = this._impactScratch;
    for (let i = 0;i < this.allVehicles.length; i++) {
      for (let j = i + 1;j < this.allVehicles.length; j++) {
        const va = this.allVehicles[i];
        const vb = this.allVehicles[j];
        if (VehiclePhysics.resolveCarCollision(va, vb, imp)) {
          if (imp.severity > 0.06) {
            this.vfx.spawnCollisionSparks(imp.x, imp.y, imp.z, imp.nx, imp.nz, imp.severity);
          }
          const involvesPlayer = va === this.playerVehicle || vb === this.playerVehicle;
          if (involvesPlayer && imp.severity > 0.08) {
            this.audio.playMetalClash(imp.severity);
            const signP = va === this.playerVehicle ? -1 : 1;
            const pYaw = this.playerVehicle.yaw;
            const worldKx = imp.nx * signP * imp.severity * 0.42;
            const worldKz = imp.nz * signP * imp.severity * 0.42;
            const localLat = worldKx * Math.cos(pYaw) - worldKz * Math.sin(pYaw);
            const localLong = worldKx * Math.sin(pYaw) + worldKz * Math.cos(pYaw);
            this.cameraRig?.addDirectionalShake(localLat, -imp.severity * 0.14, localLong);
            if (allowDrive && this._rubSkillCooldown <= 0 && this.playerVehicle.speedKmh > 45 && imp.severity < 0.72) {
              this._rubSkillCooldown = 3.5;
              this.director.awardExternalSkill("贴身肉搏", 300);
            }
          }
        }
      }
    }
    this.destructibles.update(dt, this.allVehicles, {
      playerVehicle: this.playerVehicle,
      vfx: this.vfx,
      director: this.director,
      audio: this.audio,
      cameraRig: this.cameraRig,
      rewindBuffer: this.rewindBuffer
    });
    this.director.update(dt);
    this.director.emitCheckpointFlares(this.vfx, dt);
    if (allowDrive) {
      this.rewindBuffer.record(dt, this.allVehicles, this.director);
    }
    this.drivingLine.update(this.playerVehicle);
    this.vfx.update(dt, this.stage.camera.position);
    this.terrain.update?.(dt);
    if (this._onFrameUpdate)
      this._onFrameUpdate(dt);
    if (this.playerVehicle && this.cameraRig) {
      this._mouse ??= { dx: 0, dy: 0 };
      const lookBack = this.input.held("KeyB");
      this.cameraRig.update(this.playerVehicle, dt, this.input.takeMouse(this._mouse), countdownLeft, lookBack);
      this.stage.followSun(this.playerVehicle.position);
      const speedFactor = Math.max(0, Math.min(1, (this.playerVehicle.speedKmh - 92) / 135));
      this.stage.setMotionTelemetry?.({
        speedFactor,
        rewindFactor: this.rewindBuffer.rewindVisualBlend,
        dt
      });
    }
    this._syncVfxDepthBinding();
    this.stage.render();
    this._emitHud(rawDt, false);
    this.input.endFrame();
  }
  setPaused(paused) {
    this.paused = !!paused;
    const ctx = this.audio.ctx;
    if (ctx)
      (this.paused ? ctx.suspend() : ctx.resume()).catch(() => {});
  }
  start() {
    if (this._raf || this.debug.paused)
      return;
    this._lastTime = performance.now();
    const loop = (now) => {
      this._raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, Math.max(0.001, (now - this._lastTime) / 1000));
      this._lastTime = now;
      this.step(dt);
    };
    this._raf = requestAnimationFrame(loop);
  }
  stop() {
    if (this._raf) {
      cancelAnimationFrame(this._raf);
      this._raf = 0;
    }
  }
  dispose() {
    this.stop();
    if (this._ownsDebug)
      this.debug.uninstall();
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", this._unlock);
      window.removeEventListener("pointerdown", this._unlock);
    }
    for (const v of this.allVehicles) {
      v.disposeVisuals?.();
      if (v.root)
        this.stage.scene.remove(v.root);
    }
    this.allVehicles.length = 0;
    this.aiRacers.length = 0;
    this.playerVehicle = null;
    if (this.terrainMesh) {
      this.stage.scene.remove(this.terrainMesh);
      this.terrainMesh.traverse?.((o) => {
        if (o.isMesh) {
          o.geometry?.dispose?.();
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats)
            m?.dispose?.();
        }
      });
      this.terrainMesh = null;
    }
    if (this.director?.gateGroup) {
      this.stage.scene.remove(this.director.gateGroup);
      this.director.gateGroup.traverse?.((o) => {
        if (o.isMesh) {
          o.geometry?.dispose?.();
          o.material?.map?.dispose?.();
          o.material?.dispose?.();
        }
      });
    }
    this.cameraRig?.dispose?.();
    this.destructibles.dispose();
    this.drivingLine.dispose();
    this.input.dispose();
    this.vfx.dispose();
    this.audio.dispose();
    this.stage.dispose();
  }
}
// packages/action-3d/MountVehicleController.js
import * as THREE12 from "three";
var _axisX = new THREE12.Vector3(1, 0, 0);
var _axisY = new THREE12.Vector3(0, 1, 0);
var _axisZ = new THREE12.Vector3(0, 0, 1);
var _deltaQ = new THREE12.Quaternion;
function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}
function lerp(a, b, t) {
  return a + (b - a) * t;
}
function setBoneAxisDelta(bones, restQuats, name, axis, angle) {
  const b = bones?.[name];
  const rq = restQuats?.[name];
  if (!b || !rq)
    return false;
  _deltaQ.setFromAxisAngle(axis, angle);
  b.quaternion.copy(rq).multiply(_deltaQ);
  return true;
}

class ArcadeVehicleController {
  constructor(opts = {}) {
    this.worldLimit = opts.worldLimit ?? 600;
    this.maxAltitude = opts.maxAltitude ?? 260;
    this.gravity = opts.gravity ?? 22;
  }
  createVehicleState({
    id,
    label = id,
    role = "car",
    position = new THREE12.Vector3,
    yaw = 0,
    wheelRadius = 0.48,
    group = null,
    visual = null,
    bones = null,
    restQuats = null,
    jetGlowMeshes = []
  }) {
    const isAircraft = role === "aircraft_jet" || role === "aircraft_heli";
    return {
      id,
      label,
      role,
      isAircraft,
      position: position instanceof THREE12.Vector3 ? position.clone() : new THREE12.Vector3(...position),
      yaw,
      speed: 0,
      vertSpeed: 0,
      steerAngle: 0,
      rollVisual: 0,
      pitchVisual: 0,
      wheelRadius,
      wheelSpin: 0,
      rotorSpin: 0,
      pistonPhase: 0,
      group,
      visual,
      bones,
      restQuats,
      jetGlowMeshes
    };
  }
  step(v, dt, input = {}, collision = {}) {
    const safeDt = Math.min(0.05, Math.max(0, dt));
    const sampleGround = collision.sampleGround || (() => 0);
    const resolveCapsule = collision.resolveCapsule || (() => false);
    const throttle = input.throttle ?? 0;
    const steerIn = input.steer ?? 0;
    const boost = !!input.boost;
    const cur = v.group ? v.group.position : v.position;
    if (v.isAircraft) {
      const ascendIn = input.ascend ?? 0;
      const isJet = v.role === "aircraft_jet";
      const maxAirFwd = boost ? isJet ? 72 : 48 : isJet ? 44 : 30;
      const maxAirRev = isJet ? 0 : -14;
      if (throttle > 0)
        v.speed = Math.min(maxAirFwd, v.speed + (boost ? 42 : 24) * safeDt);
      else if (throttle < 0)
        v.speed = Math.max(maxAirRev, v.speed - (isJet ? 30 : 22) * safeDt);
      else {
        v.speed = lerp(v.speed, 0, Math.min(1, 2.8 * safeDt));
        if (Math.abs(v.speed) < 0.08)
          v.speed = 0;
      }
      const climbTarget = ascendIn !== 0 ? ascendIn * (boost ? 26 : 16.5) : 0;
      v.vertSpeed = lerp(v.vertSpeed, climbTarget, Math.min(1, 7.5 * safeDt));
      if (ascendIn === 0 && Math.abs(v.vertSpeed) < 0.05)
        v.vertSpeed = 0;
      v.steerAngle = lerp(v.steerAngle, steerIn * 0.62, Math.min(1, 6.5 * safeDt));
      v.yaw += v.steerAngle * (isJet ? 1.85 : 2.15) * safeDt;
      cur.x = clamp(cur.x + Math.sin(v.yaw) * v.speed * safeDt, -this.worldLimit, this.worldLimit);
      cur.z = clamp(cur.z + Math.cos(v.yaw) * v.speed * safeDt, -this.worldLimit, this.worldLimit);
      cur.y = Math.min(this.maxAltitude, cur.y + v.vertSpeed * safeDt);
      if (resolveCapsule(cur, 0.8, 3.6, 2.4, 2))
        v.speed *= 0.6;
      const gy2 = sampleGround(cur.x, cur.y + 1.8, cur.z, 1.5);
      const floorY = Math.max(0.05, gy2) + 0.12;
      if (cur.y < floorY) {
        cur.y = floorY;
        if (v.vertSpeed < 0)
          v.vertSpeed = 0;
      }
      const speedBank = clamp(Math.abs(v.speed) / 14, 0.08, 1);
      const targetRoll = -steerIn * (isJet ? 0.54 : 0.3) * speedBank;
      const targetPitch = isJet ? clamp(-v.vertSpeed * 0.018, -0.38, 0.38) : clamp(throttle * 0.16 - v.vertSpeed * 0.008, -0.22, 0.24);
      v.rollVisual = lerp(v.rollVisual, targetRoll, Math.min(1, 7 * safeDt));
      v.pitchVisual = lerp(v.pitchVisual, targetPitch, Math.min(1, 6.5 * safeDt));
      v.rotorSpin += safeDt * (22 + Math.abs(v.speed) * 0.4 + (boost ? 12 : 0));
      if (v.group) {
        v.group.rotation.y = v.yaw;
        v.position.copy(cur);
      }
      if (v.visual) {
        v.visual.rotation.order = "YXZ";
        v.visual.rotation.set(v.pitchVisual, 0, v.rollVisual);
      }
      if (v.bones && v.restQuats) {
        setBoneAxisDelta(v.bones, v.restQuats, "Rotor_F", _axisY, v.rotorSpin);
        setBoneAxisDelta(v.bones, v.restQuats, "Rotor_B", _axisY, -v.rotorSpin);
        setBoneAxisDelta(v.bones, v.restQuats, "MainRotor", _axisZ, v.rotorSpin);
        setBoneAxisDelta(v.bones, v.restQuats, "TailRotor", _axisX, v.rotorSpin * 1.6);
      }
      for (const jm of v.jetGlowMeshes || []) {
        jm.visible = Math.abs(v.speed) > 2 || Math.abs(v.vertSpeed) > 1.5 || boost;
        jm.scale?.set(1, boost ? 1.65 : 1, 1);
      }
      return v;
    }
    const handbrake = !!input.handbrake;
    const isBike = v.role === "bike";
    const isTank = v.role === "tank";
    const maxFwd = boost ? isBike ? 31 : isTank ? 28.5 : 27 : isBike ? 19.5 : isTank ? 17 : 16;
    const maxRev = -9;
    if (handbrake && !isTank) {
      v.speed = lerp(v.speed, 0, Math.min(1, 7.5 * safeDt));
    } else if (throttle > 0) {
      v.speed = Math.min(maxFwd, v.speed + (boost ? 28 : 16) * safeDt);
    } else if (throttle < 0) {
      v.speed = Math.max(maxRev, v.speed - 18 * safeDt);
    } else {
      v.speed = lerp(v.speed, 0, Math.min(1, 3.2 * safeDt));
      if (Math.abs(v.speed) < 0.05)
        v.speed = 0;
    }
    if (isTank && handbrake && v.vertSpeed === 0) {
      const gyNow = sampleGround(cur.x, cur.y + 0.8, cur.z);
      if (cur.y <= gyNow + 0.35) {
        v.vertSpeed = 10.5;
        v.speed = Math.max(v.speed, 18);
      }
    }
    v.steerAngle = lerp(v.steerAngle, steerIn * (isBike ? 0.56 : 0.48), Math.min(1, 10 * safeDt));
    const turnRate = Math.min(1, Math.abs(v.speed) / (isBike ? 3.2 : 4.2)) * (v.speed >= 0 ? 1 : -1);
    v.yaw += v.steerAngle * (isBike ? 3.6 : 3) * turnRate * safeDt;
    const targetLean = isBike ? -v.steerAngle * Math.min(1, Math.abs(v.speed) / 8) * 0.72 : 0;
    v.rollVisual = lerp(v.rollVisual, targetLean, Math.min(1, 9 * safeDt));
    const fx = Math.sin(v.yaw) * v.speed * safeDt;
    const fz = Math.cos(v.yaw) * v.speed * safeDt;
    if (Math.hypot(fx, fz) > 0.0001) {
      cur.x += fx;
      cur.z += fz;
      const colR = isBike ? 0.68 : isTank ? 1.55 : 1.42;
      if (resolveCapsule(cur, 0.55, 1.75, colR, 2))
        v.speed *= 0.65;
    }
    cur.x = clamp(cur.x, -this.worldLimit, this.worldLimit);
    cur.z = clamp(cur.z, -this.worldLimit, this.worldLimit);
    const gy = sampleGround(cur.x, cur.y + 0.85, cur.z, isTank ? 1.05 : 0.75);
    if (v.vertSpeed !== 0 || cur.y > gy + 0.25) {
      v.vertSpeed -= this.gravity * safeDt;
      cur.y += v.vertSpeed * safeDt;
      if (cur.y <= Math.max(0, gy) + 0.02) {
        cur.y = Math.max(0, gy) + 0.02;
        v.vertSpeed = 0;
      }
    } else {
      cur.y = lerp(cur.y, Math.max(0, gy) + 0.02, Math.min(1, 14 * safeDt));
    }
    v.wheelSpin += v.speed * safeDt / Math.max(0.1, v.wheelRadius);
    v.pistonPhase += safeDt * (12 + Math.abs(v.speed) * 2.2);
    if (v.group) {
      v.group.rotation.y = v.yaw;
      v.position.copy(cur);
    }
    if (v.visual)
      v.visual.rotation.set(0, 0, v.rollVisual);
    if (v.bones && v.restQuats) {
      for (const wn of ["Wheel_FL", "Wheel_FR", "Wheel_BL", "Wheel_BR", "Wheel_F", "Wheel_B"]) {
        setBoneAxisDelta(v.bones, v.restQuats, wn, _axisY, v.wheelSpin);
      }
      for (const kn of ["ChassisAttach_FL", "ChassisAttach_FR", "ChassisAttach_F", "Handlebar", "FrontFork"]) {
        setBoneAxisDelta(v.bones, v.restQuats, kn, _axisX, -v.steerAngle);
      }
      setBoneAxisDelta(v.bones, v.restQuats, "SteeringWheel", _axisX, -v.steerAngle * 2);
    }
    for (const jm of v.jetGlowMeshes || []) {
      jm.visible = boost || v.vertSpeed > 1;
    }
    return v;
  }
}

class MountController {
  constructor({ maxInteractDist = 10.5, events = null } = {}) {
    this.maxInteractDist = maxInteractDist;
    this.events = events;
    this.vehicles = [];
    this.activeVehicle = null;
  }
  registerVehicle(vehicle) {
    if (!this.vehicles.includes(vehicle))
      this.vehicles.push(vehicle);
    return vehicle;
  }
  unregisterVehicle(vehicle) {
    if (this.activeVehicle === vehicle)
      this.exit();
    const idx = this.vehicles.indexOf(vehicle);
    if (idx >= 0)
      this.vehicles.splice(idx, 1);
  }
  get isMounted() {
    return this.activeVehicle !== null;
  }
  findNearest(pos, maxDist = this.maxInteractDist) {
    let best = null;
    let bestD2 = maxDist * maxDist;
    for (const v of this.vehicles) {
      const vp = v.group ? v.group.position : v.position;
      const dx = vp.x - pos.x;
      const dy = vp.y - pos.y;
      const dz = vp.z - pos.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = v;
      }
    }
    return best;
  }
  enter(vehicle, { riderObject = null } = {}) {
    if (!vehicle)
      return false;
    this.activeVehicle = vehicle;
    if (riderObject)
      riderObject.visible = false;
    this.events?.emit("mount:enter", { vehicle });
    return true;
  }
  exit({ riderObject = null, sampleGround = null, ejectAltitudeThreshold = 4 } = {}) {
    const v = this.activeVehicle;
    if (!v)
      return null;
    const vp = v.group ? v.group.position : v.position;
    const gy = sampleGround ? sampleGround(vp.x, vp.y + 1, vp.z) : 0;
    const airborneEject = v.isAircraft && vp.y - gy > ejectAltitudeThreshold;
    const sideX = Math.cos(v.yaw) * 2.6;
    const sideZ = -Math.sin(v.yaw) * 2.6;
    const exitPos = new THREE12.Vector3(vp.x + (airborneEject ? 0 : sideX), airborneEject ? vp.y - 1.2 : Math.max(gy, vp.y), vp.z + (airborneEject ? 0 : sideZ));
    const exitVel = airborneEject ? new THREE12.Vector3(Math.sin(v.yaw) * Math.max(12, v.speed), Math.max(0, v.vertSpeed * 0.3), Math.cos(v.yaw) * Math.max(12, v.speed)) : new THREE12.Vector3;
    this.activeVehicle = null;
    if (riderObject) {
      riderObject.position?.copy(exitPos);
      riderObject.visible = true;
    }
    const result = { vehicle: v, exitPos, exitVel, airborneEject, yaw: v.yaw };
    this.events?.emit("mount:exit", result);
    return result;
  }
  toggle(riderPos, opts = {}) {
    if (this.activeVehicle)
      return { action: "exit", ...this.exit(opts) };
    const near = this.findNearest(riderPos, opts.maxDist ?? this.maxInteractDist);
    if (!near)
      return null;
    this.enter(near, opts);
    return { action: "enter", vehicle: near };
  }
}
// packages/action-3d/InstancedScatter.js
import * as THREE13 from "three";
var _dummy2 = new THREE13.Object3D;
var _up2 = new THREE13.Vector3(0, 1, 0);
var _normal = new THREE13.Vector3;
var _qTilt = new THREE13.Quaternion;
var _qYaw3 = new THREE13.Quaternion;
function createSeededRng(seed = 123456) {
  let s = seed >>> 0;
  return () => {
    s = s + 1831565813 >>> 0;
    let t = Math.imul(s ^ s >>> 15, 1 | s);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// packages/vehicle-3d/TrafficSystem.js
var SIGNAL_STATE = Object.freeze({ NONE: -1, GREEN: 0, YELLOW: 1, RED: 2 });
var GREEN = 0;
var YELLOW = 1;
var RED = 2;
var NONE = -1;
var KIND_LANE = 0;
var KIND_CONNECTOR = 1;
var TRAFFIC_FLAGS = Object.freeze({ COMMITTED: 1, CREEP: 2, BRAKING: 4, BLOCKED: 8 });
var F_COMMITTED = 1;
var F_CREEP = 2;
var F_BRAKING = 4;
var F_BLOCKED = 8;
var TRAFFIC_OBSTACLE_STRIDE = 5;

class SignalController {
  constructor({ phases, yellow = 3, allRed = 1 } = {}) {
    if (!Array.isArray(phases) || phases.length === 0)
      throw new Error("SignalController: phases[] required");
    const n = phases.length;
    this.yellow = Math.max(0, yellow);
    this.allRed = Math.max(0, allRed);
    this.phaseCount = n;
    this._green = new Float64Array(n);
    this._mask = new Uint32Array(n);
    this._start = new Float64Array(n + 1);
    let t = 0;
    for (let k = 0;k < n; k++) {
      const ph = phases[k];
      let mask = 0;
      for (const g of ph.groups || []) {
        if (!(g >= 0 && g < 32))
          throw new Error(`SignalController: group ${g} out of range [0, 31]`);
        mask |= 1 << g;
      }
      this._mask[k] = mask >>> 0;
      this._green[k] = Math.max(0, ph.duration);
      this._start[k] = t;
      t += this._green[k] + this.yellow + this.allRed;
    }
    this._start[n] = t;
    this.cycle = t;
    if (!(t > 0))
      throw new Error("SignalController: cycle length must be > 0");
  }
  static twoPhase({ green = 12, yellow = 3, allRed = 1 } = {}) {
    return new SignalController({ phases: [{ groups: [0], duration: green }, { groups: [1], duration: green }], yellow, allRed });
  }
  state(group, time) {
    const c = this.cycle;
    let t = time % c;
    if (t < 0)
      t += c;
    const n = this.phaseCount;
    let k = n - 1;
    for (let q = 0;q < n; q++) {
      if (t < this._start[q + 1]) {
        k = q;
        break;
      }
    }
    const bit = 1 << group >>> 0;
    const local = t - this._start[k];
    const inK = (this._mask[k] & bit) !== 0;
    if (local < this._green[k])
      return inK ? GREEN : RED;
    if (!inK)
      return RED;
    if ((this._mask[(k + 1) % n] & bit) !== 0)
      return GREEN;
    return local < this._green[k] + this.yellow ? YELLOW : RED;
  }
}
function readPoint(p, out) {
  if (Array.isArray(p) || ArrayBuffer.isView(p)) {
    out[0] = +p[0];
    out[1] = +p[1];
  } else {
    out[0] = +p.x;
    out[1] = +p.z;
  }
}
function segSegDist(ax, az, bx, bz, cx, cz, dx, dz) {
  const o1 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const o2 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax);
  const o3 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx);
  const o4 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx);
  if ((o1 > 0 && o2 < 0 || o1 < 0 && o2 > 0) && (o3 > 0 && o4 < 0 || o3 < 0 && o4 > 0))
    return 0;
  return Math.min(pointSegDist(ax, az, cx, cz, dx, dz), pointSegDist(bx, bz, cx, cz, dx, dz), pointSegDist(cx, cz, ax, az, bx, bz), pointSegDist(dx, dz, ax, az, bx, bz));
}
var STANDSTILL_BIAS = 0.25;
function stoppingSpeed(dist, vLead, decel, h) {
  return decel * (Math.sqrt(h * h + (2 * dist + vLead * vLead / decel) / decel) - h);
}
function pointSegDist(px, pz, ax, az, bx, bz) {
  const ex = bx - ax, ez = bz - az;
  const l2 = ex * ex + ez * ez;
  let t = l2 > 0 ? ((px - ax) * ex + (pz - az) * ez) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(px - ax - ex * t, pz - az - ez * t);
}

class LaneGraph {
  constructor() {
    this.junctions = [];
    this._paths = [];
    this.finalized = false;
    this.gridLayout = null;
  }
  addJunction({ x = 0, z = 0, signal = null, offset = 0 } = {}) {
    this._assertOpen();
    this.junctions.push({ x, z, signal, offset });
    return this.junctions.length - 1;
  }
  addLane(points, { from = -1, to = -1, signalGroup = 0, y = 0, speedLimit = Infinity } = {}) {
    this._assertOpen();
    const xs = [];
    const zs = [];
    const tmp = [0, 0];
    for (const p of points) {
      readPoint(p, tmp);
      const n = xs.length;
      if (n > 0 && Math.hypot(tmp[0] - xs[n - 1], tmp[1] - zs[n - 1]) < 0.000001)
        continue;
      xs.push(tmp[0]);
      zs.push(tmp[1]);
    }
    if (xs.length < 2)
      throw new Error("LaneGraph.addLane: need at least 2 distinct points");
    this._paths.push({
      kind: KIND_LANE,
      xs,
      zs,
      tx: null,
      tz: null,
      y0: y,
      y1: y,
      from,
      to,
      signalGroup,
      speedLimit,
      fromLane: -1,
      toLane: -1,
      weight: 0,
      junction: to,
      curvature: 0
    });
    return this._paths.length - 1;
  }
  connect(fromLane, toLane, { weight = 1, samples = 24 } = {}) {
    this._assertOpen();
    const A = this._paths[fromLane];
    const B = this._paths[toLane];
    if (!A || !B || A.kind !== KIND_LANE || B.kind !== KIND_LANE)
      throw new Error("LaneGraph.connect: both ids must be lanes");
    const na = A.xs.length;
    const p0x = A.xs[na - 1], p0z = A.zs[na - 1];
    let d0x = p0x - A.xs[na - 2], d0z = p0z - A.zs[na - 2];
    let l = Math.hypot(d0x, d0z);
    d0x /= l;
    d0z /= l;
    const p2x = B.xs[0], p2z = B.zs[0];
    let d2x = B.xs[1] - p2x, d2z = B.zs[1] - p2z;
    l = Math.hypot(d2x, d2z);
    d2x /= l;
    d2z /= l;
    const wx = p2x - p0x, wz = p2z - p0z;
    const chord = Math.hypot(wx, wz);
    const det = d0x * d2z - d2x * d0z;
    let c1x, c1z, c2x, c2z;
    let quadratic = false;
    if (Math.abs(det) > 0.000001) {
      const a = (wx * d2z - d2x * wz) / det;
      const b = (d0x * wz - wx * d0z) / det;
      if (a > 0.000001 && b > 0.000001 && a < 4 * chord && b < 4 * chord) {
        c1x = p0x + d0x * (2 * a / 3);
        c1z = p0z + d0z * (2 * a / 3);
        c2x = p2x - d2x * (2 * b / 3);
        c2z = p2z - d2z * (2 * b / 3);
        quadratic = true;
      }
    }
    if (!quadratic) {
      const hlen = chord / 3;
      c1x = p0x + d0x * hlen;
      c1z = p0z + d0z * hlen;
      c2x = p2x - d2x * hlen;
      c2z = p2z - d2z * hlen;
    }
    const N = Math.max(2, samples | 0);
    const xs = new Array(N + 1), zs = new Array(N + 1), txs = new Array(N + 1), tzs = new Array(N + 1);
    for (let k = 0;k <= N; k++) {
      const t = k / N, u = 1 - t;
      xs[k] = u * u * u * p0x + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * p2x;
      zs[k] = u * u * u * p0z + 3 * u * u * t * c1z + 3 * u * t * t * c2z + t * t * t * p2z;
      let tx = 3 * u * u * (c1x - p0x) + 6 * u * t * (c2x - c1x) + 3 * t * t * (p2x - c2x);
      let tz = 3 * u * u * (c1z - p0z) + 6 * u * t * (c2z - c1z) + 3 * t * t * (p2z - c2z);
      let tl = Math.hypot(tx, tz);
      if (tl < 0.000000001) {
        tx = d0x * u + d2x * t;
        tz = d0z * u + d2z * t;
        tl = Math.hypot(tx, tz) || 1;
      }
      txs[k] = tx / tl;
      tzs[k] = tz / tl;
    }
    xs[0] = p0x;
    zs[0] = p0z;
    xs[N] = p2x;
    zs[N] = p2z;
    txs[0] = d0x;
    tzs[0] = d0z;
    txs[N] = d2x;
    tzs[N] = d2z;
    let curvature = 0;
    for (let k = 0;k < N; k++) {
      const seg = Math.hypot(xs[k + 1] - xs[k], zs[k + 1] - zs[k]);
      const dot = Math.max(-1, Math.min(1, txs[k] * txs[k + 1] + tzs[k] * tzs[k + 1]));
      if (seg > 0.000000001)
        curvature = Math.max(curvature, Math.acos(dot) / seg);
    }
    const junction = A.to >= 0 ? A.to : B.from;
    this._paths.push({
      kind: KIND_CONNECTOR,
      xs,
      zs,
      tx: txs,
      tz: tzs,
      y0: A.y1,
      y1: B.y0,
      from: junction,
      to: junction,
      signalGroup: 0,
      speedLimit: Infinity,
      fromLane,
      toLane,
      weight: Math.max(0, weight),
      junction,
      curvature
    });
    return this._paths.length - 1;
  }
  autoConnect(junction, { straightWeight = 3, turnWeight = 1.2, uTurns = false, samples = 24 } = {}) {
    let added = 0;
    const P = this._paths;
    for (let a = 0;a < P.length; a++) {
      const A = P[a];
      if (A.kind !== KIND_LANE || A.to !== junction)
        continue;
      const na = A.xs.length;
      let ax = A.xs[na - 1] - A.xs[na - 2], az = A.zs[na - 1] - A.zs[na - 2];
      const al = Math.hypot(ax, az);
      ax /= al;
      az /= al;
      for (let b = 0;b < P.length; b++) {
        const B = P[b];
        if (B.kind !== KIND_LANE || B.from !== junction || b === a)
          continue;
        let bx = B.xs[1] - B.xs[0], bz = B.zs[1] - B.zs[0];
        const bl = Math.hypot(bx, bz);
        bx /= bl;
        bz /= bl;
        const dot = ax * bx + az * bz;
        if (dot < -0.7 && !uTurns)
          continue;
        this.connect(a, b, { weight: dot > 0.7 ? straightWeight : turnWeight, samples });
        added++;
      }
    }
    return added;
  }
  finalize({ conflictDistance = 3 } = {}) {
    if (this.finalized)
      return this;
    const P = this._paths.length;
    let nPts = 0;
    for (const p of this._paths)
      nPts += p.xs.length;
    this.pathCount = P;
    this._kind = new Uint8Array(P);
    this._len = new Float64Array(P);
    this._ptStart = new Int32Array(P + 1);
    this._px = new Float64Array(nPts);
    this._pz = new Float64Array(nPts);
    this._cum = new Float64Array(nPts);
    this._tx = new Float64Array(nPts);
    this._tz = new Float64Array(nPts);
    this._y0 = new Float32Array(P);
    this._y1 = new Float32Array(P);
    this._junction = new Int32Array(P);
    this._group = new Int32Array(P);
    this._speedLimit = new Float32Array(P);
    this._connFrom = new Int32Array(P).fill(-1);
    this._connTo = new Int32Array(P).fill(-1);
    this._curvature = new Float32Array(P);
    this._outStart = new Int32Array(P + 1);
    let laneCount = 0;
    let ptr = 0;
    for (let id = 0;id < P; id++) {
      const p = this._paths[id];
      this._kind[id] = p.kind;
      this._ptStart[id] = ptr;
      const n = p.xs.length;
      let cum = 0;
      for (let k = 0;k < n; k++) {
        if (k > 0)
          cum += Math.hypot(p.xs[k] - p.xs[k - 1], p.zs[k] - p.zs[k - 1]);
        this._px[ptr + k] = p.xs[k];
        this._pz[ptr + k] = p.zs[k];
        this._cum[ptr + k] = cum;
        if (p.kind === KIND_CONNECTOR) {
          this._tx[ptr + k] = p.tx[k];
          this._tz[ptr + k] = p.tz[k];
        }
      }
      ptr += n;
      this._len[id] = cum;
      this._y0[id] = p.y0;
      this._y1[id] = p.y1;
      this._junction[id] = p.kind === KIND_LANE ? p.to : p.junction;
      this._group[id] = p.signalGroup;
      this._speedLimit[id] = p.speedLimit;
      this._curvature[id] = p.curvature;
      if (p.kind === KIND_CONNECTOR) {
        this._connFrom[id] = p.fromLane;
        this._connTo[id] = p.toLane;
      } else
        laneCount++;
    }
    this._ptStart[P] = ptr;
    this.laneIds = new Int32Array(laneCount);
    for (let id = 0, k = 0;id < P; id++)
      if (this._kind[id] === KIND_LANE)
        this.laneIds[k++] = id;
    const outCount = new Int32Array(P);
    for (let id = 0;id < P; id++)
      if (this._kind[id] === KIND_CONNECTOR)
        outCount[this._connFrom[id]]++;
    for (let id = 0;id < P; id++)
      this._outStart[id + 1] = this._outStart[id] + outCount[id];
    this._outList = new Int32Array(this._outStart[P]);
    this._outWeight = new Float32Array(this._outStart[P]);
    const fill = this._outStart.slice(0, P);
    for (let id = 0;id < P; id++) {
      if (this._kind[id] !== KIND_CONNECTOR)
        continue;
      const k = fill[this._connFrom[id]]++;
      this._outList[k] = id;
      this._outWeight[k] = this._paths[id].weight;
    }
    const lists = [];
    for (let id = 0;id < P; id++)
      lists.push([]);
    for (let a = 0;a < P; a++) {
      if (this._kind[a] !== KIND_CONNECTOR)
        continue;
      for (let b = a + 1;b < P; b++) {
        if (this._kind[b] !== KIND_CONNECTOR || this._junction[a] !== this._junction[b])
          continue;
        let conflict = this._connTo[a] === this._connTo[b];
        if (!conflict && this._connFrom[a] !== this._connFrom[b])
          conflict = this._minPathDist(a, b) < conflictDistance;
        if (conflict) {
          lists[a].push(b);
          lists[b].push(a);
        }
      }
    }
    this._conflictStart = new Int32Array(P + 1);
    for (let id = 0;id < P; id++)
      this._conflictStart[id + 1] = this._conflictStart[id] + lists[id].length;
    this._conflictList = new Int32Array(this._conflictStart[P]);
    for (let id = 0;id < P; id++)
      this._conflictList.set(lists[id], this._conflictStart[id]);
    this._jSignal = this.junctions.map((j) => j.signal || null);
    this._jOffset = new Float64Array(this.junctions.length);
    for (let j = 0;j < this.junctions.length; j++)
      this._jOffset[j] = this.junctions[j].offset || 0;
    this.finalized = true;
    return this;
  }
  _assertOpen() {
    if (this.finalized)
      throw new Error("LaneGraph: graph is finalized");
  }
  _minPathDist(a, b) {
    let best = Infinity;
    for (let i = this._ptStart[a];i < this._ptStart[a + 1] - 1; i++) {
      for (let k = this._ptStart[b];k < this._ptStart[b + 1] - 1; k++) {
        const d = segSegDist(this._px[i], this._pz[i], this._px[i + 1], this._pz[i + 1], this._px[k], this._pz[k], this._px[k + 1], this._pz[k + 1]);
        if (d < best)
          best = d;
      }
    }
    return best;
  }
  isConnector(id) {
    return this._kind[id] === KIND_CONNECTOR;
  }
  pathLength(id) {
    return this._len[id];
  }
  connectorFrom(id) {
    return this._connFrom[id];
  }
  connectorTo(id) {
    return this._connTo[id];
  }
  outgoing(lane, out) {
    const a = this._outStart[lane], b = this._outStart[lane + 1];
    for (let k = a;k < b; k++)
      out[k - a] = this._outList[k];
    return b - a;
  }
  conflicts(connector, out) {
    const a = this._conflictStart[connector], b = this._conflictStart[connector + 1];
    for (let k = a;k < b; k++)
      out[k - a] = this._conflictList[k];
    return b - a;
  }
  samplePath(id, s, out) {
    const a = this._ptStart[id], b = this._ptStart[id + 1] - 1;
    const len = this._len[id];
    if (s < 0)
      s = 0;
    else if (s > len)
      s = len;
    let lo = a, hi = b;
    while (hi - lo > 1) {
      const mid = lo + hi >> 1;
      if (this._cum[mid] <= s)
        lo = mid;
      else
        hi = mid;
    }
    const seg = this._cum[hi] - this._cum[lo];
    const f = seg > 0 ? (s - this._cum[lo]) / seg : 0;
    out[0] = this._px[lo] + (this._px[hi] - this._px[lo]) * f;
    out[2] = this._pz[lo] + (this._pz[hi] - this._pz[lo]) * f;
    out[1] = len > 0 ? this._y0[id] + (this._y1[id] - this._y0[id]) * (s / len) : this._y0[id];
    let tx, tz;
    if (this._kind[id] === KIND_CONNECTOR) {
      tx = this._tx[lo] + (this._tx[hi] - this._tx[lo]) * f;
      tz = this._tz[lo] + (this._tz[hi] - this._tz[lo]) * f;
    } else {
      tx = this._px[hi] - this._px[lo];
      tz = this._pz[hi] - this._pz[lo];
    }
    const tl = Math.hypot(tx, tz) || 1;
    out[3] = tx / tl;
    out[4] = tz / tl;
    return out;
  }
  signalState(lane, time) {
    const j = this._junction[lane];
    if (j < 0 || this._kind[lane] !== KIND_LANE)
      return NONE;
    const sig = this._jSignal[j];
    if (!sig)
      return NONE;
    return sig.state(this._group[lane], time + this._jOffset[j]);
  }
  static grid({
    cols = 4,
    rows = 4,
    spacing = 40,
    laneOffset = 1.75,
    junctionHalf = 8,
    origin = [0, 0],
    leftHand = false,
    phasing = "axis",
    green = 10,
    yellow = 3,
    allRed = 1,
    offsetStep = [5, 7],
    straightWeight = 3,
    turnWeight = 1.2,
    samples = 24,
    conflictDistance = 3,
    speedLimit = Infinity,
    y = 0
  } = {}) {
    if (cols < 2 && rows < 2)
      throw new Error("LaneGraph.grid: need at least 2 junctions");
    const g = new LaneGraph;
    const signal = phasing === "approach" ? new SignalController({ phases: [0, 1, 2, 3].map((d) => ({ groups: [d], duration: green })), yellow, allRed }) : SignalController.twoPhase({ green, yellow, allRed });
    const DX = [1, 0, -1, 0];
    const DZ = [0, 1, 0, -1];
    for (let j = 0;j < rows; j++) {
      for (let i = 0;i < cols; i++) {
        g.addJunction({ x: origin[0] + i * spacing, z: origin[1] + j * spacing, signal, offset: i * offsetStep[0] + j * offsetStep[1] });
      }
    }
    const lanes = new Int32Array(cols * rows * 4).fill(-1);
    const side = leftHand ? -1 : 1;
    for (let j = 0;j < rows; j++) {
      for (let i = 0;i < cols; i++) {
        for (let d = 0;d < 4; d++) {
          const ni = i + DX[d], nj = j + DZ[d];
          if (ni < 0 || nj < 0 || ni >= cols || nj >= rows)
            continue;
          const dx = DX[d], dz = DZ[d];
          const rx = -dz * side * laneOffset, rz = dx * side * laneOffset;
          const ax = origin[0] + i * spacing, az = origin[1] + j * spacing;
          const bx = origin[0] + ni * spacing, bz = origin[1] + nj * spacing;
          lanes[(j * cols + i) * 4 + d] = g.addLane([[ax + dx * junctionHalf + rx, az + dz * junctionHalf + rz], [bx - dx * junctionHalf + rx, bz - dz * junctionHalf + rz]], { from: j * cols + i, to: nj * cols + ni, signalGroup: phasing === "approach" ? d : dx !== 0 ? 0 : 1, y, speedLimit });
        }
      }
    }
    for (let k = 0;k < g.junctions.length; k++)
      g.autoConnect(k, { straightWeight, turnWeight, samples });
    g.gridLayout = { cols, rows, spacing, lanes };
    return g.finalize({ conflictDistance });
  }
}

class TrafficSystem {
  constructor({
    graph,
    seed = 1,
    maxCars = 64,
    carLength = 4.4,
    carWidth = 1.9,
    cruiseSpeed = 12,
    speedSpread = 0.15,
    accel = 4.2,
    comfortDecel = 4.5,
    stopDecel = 5,
    maxDecel = 9,
    yellowDecel = 7,
    minGap = 2,
    headway = 0.8,
    turnLatAccel = 4,
    stopMargin = 0.5,
    commitBuffer = 2,
    lookahead = 60,
    maxSubstep = 1 / 60,
    creepDelay = 5,
    creepSpeed = 1.5,
    maxLateralOffset = 1,
    lateralGrip = 6,
    lateralSpeed = 1.5,
    lateralGain = 2,
    obstacleMargin = 0.25,
    maxObstacles = 8,
    rerouteDelay = 2,
    obstacles = null
  } = {}) {
    if (!(graph instanceof LaneGraph))
      throw new Error("TrafficSystem: graph (LaneGraph) required");
    graph.finalize();
    if (graph.laneIds.length === 0)
      throw new Error("TrafficSystem: graph has no lanes");
    this.graph = graph;
    this.maxCars = Math.max(1, maxCars | 0);
    Object.assign(this, {
      carLength,
      carWidth,
      cruiseSpeed,
      speedSpread,
      accel,
      comfortDecel,
      stopDecel,
      maxDecel,
      yellowDecel,
      minGap,
      headway,
      turnLatAccel,
      stopMargin,
      commitBuffer,
      lookahead,
      maxSubstep,
      creepDelay,
      creepSpeed,
      maxLateralOffset,
      lateralGrip,
      lateralSpeed,
      lateralGain,
      obstacleMargin,
      rerouteDelay
    });
    this.maxObstacles = Math.max(0, maxObstacles | 0);
    this.obstacles = obstacles;
    this.time = 0;
    this.despawnedCount = 0;
    this._rng = createSeededRng(seed >>> 0);
    const n = this.maxCars;
    const P = graph.pathCount;
    this.active = new Uint8Array(n);
    this.path = new Int32Array(n).fill(-1);
    this.nextPath = new Int32Array(n).fill(-1);
    this.prevPath = new Int32Array(n).fill(-1);
    this.s = new Float64Array(n);
    this.speed = new Float32Array(n);
    this.cruise = new Float32Array(n);
    this.halfLen = new Float32Array(n);
    this.halfWid = new Float32Array(n);
    this.lat = new Float32Array(n);
    this.latV = new Float32Array(n);
    this.latTarget = new Float32Array(n);
    this.blockedTime = new Float32Array(n);
    this.flags = new Uint8Array(n);
    this.kind = new Uint8Array(n);
    this.yaw = new Float32Array(n);
    this.position = new Float32Array(n * 3);
    this.dirX = new Float32Array(n);
    this.dirZ = new Float32Array(n);
    this._creepObs = new Int32Array(n).fill(-1);
    this._wait = new Float32Array(n);
    this._adv = new Float64Array(n);
    this._vNew = new Float32Array(n);
    this._order = new Int32Array(n);
    this._orderPos = new Int32Array(n);
    this._pathStart = new Int32Array(P + 1);
    this._fill = new Int32Array(P);
    this._occ = new Int32Array(P);
    this._demand = new Float64Array(P);
    this._obs = new Float32Array(Math.max(1, this.maxObstacles) * TRAFFIC_OBSTACLE_STRIDE);
    this._obsCount = 0;
    this._obsT0 = 0;
    this._sample = new Float64Array(5);
    this._bestGap = Infinity;
    this._bestV = 0;
    this._pathSpeed = new Float32Array(P);
    for (let p = 0;p < P; p++) {
      let v = graph._speedLimit[p];
      if (graph._kind[p] === KIND_CONNECTOR) {
        const k = graph._curvature[p];
        if (k > 0.000001)
          v = Math.min(v, Math.sqrt(turnLatAccel / k));
      }
      this._pathSpeed[p] = v;
    }
  }
  get activeCount() {
    let c = 0;
    for (let i = 0;i < this.maxCars; i++)
      c += this.active[i];
    return c;
  }
  spawn(lane, s, { speed = 0, cruise, length, width, kind = 0 } = {}) {
    const g = this.graph;
    if (!(lane >= 0 && lane < g.pathCount) || g._kind[lane] !== KIND_LANE)
      return -1;
    const hl = (length ?? this.carLength) * 0.5;
    const hw = (width ?? this.carWidth) * 0.5;
    const len = g._len[lane];
    const hasExit = g._outStart[lane + 1] > g._outStart[lane];
    if (s - hl < 0 || s + hl > len - (hasExit ? this.stopMargin : 0))
      return -1;
    let slot = -1;
    for (let i2 = 0;i2 < this.maxCars; i2++) {
      if (this.active[i2]) {
        const p = this.path[i2];
        if (p === lane && Math.abs(this.s[i2] - s) < this.halfLen[i2] + hl + this.minGap)
          return -1;
        if (g._kind[p] === KIND_CONNECTOR && g._connTo[p] === lane && this.s[i2] + this.halfLen[i2] - g._len[p] + this.minGap > s - hl)
          return -1;
      } else if (slot < 0)
        slot = i2;
    }
    if (slot < 0)
      return -1;
    const i = slot;
    this.active[i] = 1;
    this.path[i] = lane;
    this.prevPath[i] = -1;
    this.s[i] = s;
    this.halfLen[i] = hl;
    this.halfWid[i] = hw;
    this.cruise[i] = cruise ?? this.cruiseSpeed * (1 + this.speedSpread * (2 * this._rng() - 1));
    this.speed[i] = Math.max(0, speed);
    this.lat[i] = 0;
    this.latV[i] = 0;
    this.latTarget[i] = 0;
    this.blockedTime[i] = 0;
    this.flags[i] = 0;
    this.kind[i] = kind;
    this._creepObs[i] = -1;
    this.nextPath[i] = this._chooseNext(lane);
    this._writePose(i);
    return i;
  }
  spawnRandom(count, { maxAttempts = count * 30, length, width, kind = 0 } = {}) {
    const lanes = this.graph.laneIds;
    const hl = (length ?? this.carLength) * 0.5;
    let made = 0;
    for (let a = 0;a < maxAttempts && made < count; a++) {
      const lane = lanes[Math.floor(this._rng() * lanes.length) % lanes.length];
      const span = this.graph._len[lane] - 2 * hl - this.stopMargin;
      if (span <= 0)
        continue;
      if (this.spawn(lane, hl + this._rng() * span, { length, width, kind }) >= 0)
        made++;
    }
    return made;
  }
  despawn(i) {
    if (!this.active[i])
      return;
    this.active[i] = 0;
    this.flags[i] = 0;
    this.path[i] = -1;
    this.nextPath[i] = -1;
  }
  nudge(i, vx, vz) {
    if (!this.active[i])
      return;
    const dx = this.dirX[i], dz = this.dirZ[i];
    this.speed[i] = Math.max(0, this.speed[i] + vx * dx + vz * dz);
    this.latV[i] += vx * -dz + vz * dx;
  }
  signalState(lane) {
    return this.graph.signalState(lane, this.time);
  }
  step(dt) {
    if (!(dt > 0))
      return;
    const n = Math.max(1, Math.ceil(dt / this.maxSubstep - 0.000000001));
    const h = dt / n;
    this._obsT0 = this.time;
    this._obsCount = 0;
    if (this.obstacles && this.maxObstacles > 0) {
      const c = this.obstacles(this._obs, this.time) | 0;
      this._obsCount = c < 0 ? 0 : c > this.maxObstacles ? this.maxObstacles : c;
    }
    for (let k = 0;k < n; k++)
      this._substep(h);
  }
  writeInstanceMatrices(array, offset = 0) {
    for (let i = 0;i < this.maxCars; i++) {
      const o = offset + i * 16;
      if (!this.active[i]) {
        for (let k = 0;k < 16; k++)
          array[o + k] = 0;
        array[o + 15] = 1;
        continue;
      }
      const c = Math.cos(this.yaw[i]), sn = Math.sin(this.yaw[i]);
      array[o] = c;
      array[o + 1] = 0;
      array[o + 2] = -sn;
      array[o + 3] = 0;
      array[o + 4] = 0;
      array[o + 5] = 1;
      array[o + 6] = 0;
      array[o + 7] = 0;
      array[o + 8] = sn;
      array[o + 9] = 0;
      array[o + 10] = c;
      array[o + 11] = 0;
      array[o + 12] = this.position[i * 3];
      array[o + 13] = this.position[i * 3 + 1];
      array[o + 14] = this.position[i * 3 + 2];
      array[o + 15] = 1;
    }
    return this.maxCars;
  }
  _chooseNext(lane) {
    const g = this.graph;
    const a = g._outStart[lane], b = g._outStart[lane + 1];
    if (b === a)
      return -1;
    if (b - a === 1)
      return g._outList[a];
    let total = 0;
    for (let k = a;k < b; k++)
      total += g._outWeight[k];
    let pick = this._rng() * total;
    for (let k = a;k < b; k++) {
      pick -= g._outWeight[k];
      if (pick < 0)
        return g._outList[k];
    }
    return g._outList[b - 1];
  }
  _writePose(i) {
    const g = this.graph;
    const out = this._sample;
    g.samplePath(this.path[i], this.s[i], out);
    const tx = out[3], tz = out[4], l = this.lat[i];
    this.position[i * 3] = out[0] - tz * l;
    this.position[i * 3 + 1] = out[1];
    this.position[i * 3 + 2] = out[2] + tx * l;
    this.dirX[i] = tx;
    this.dirZ[i] = tz;
    const v = this.speed[i];
    this.yaw[i] = Math.atan2(tx, tz) - Math.atan2(this.latV[i], v > 3 ? v : 3);
  }
  _buildBuckets() {
    const g = this.graph;
    const P = g.pathCount;
    const ps = this._pathStart;
    const order = this._order;
    ps.fill(0);
    for (let i = 0;i < this.maxCars; i++)
      if (this.active[i])
        ps[this.path[i] + 1]++;
    for (let p = 0;p < P; p++) {
      ps[p + 1] += ps[p];
      this._fill[p] = ps[p];
    }
    for (let i = 0;i < this.maxCars; i++)
      if (this.active[i])
        order[this._fill[this.path[i]]++] = i;
    const s = this.s;
    for (let p = 0;p < P; p++) {
      const a = ps[p], b = ps[p + 1];
      for (let k = a + 1;k < b; k++) {
        const c = order[k];
        const sc = s[c];
        let m = k - 1;
        while (m >= a && s[order[m]] > sc) {
          order[m + 1] = order[m];
          m--;
        }
        order[m + 1] = c;
      }
    }
    const total = ps[P];
    for (let k = 0;k < total; k++)
      this._orderPos[order[k]] = k;
    const occ = this._occ, demand = this._demand;
    occ.fill(0);
    demand.fill(0);
    for (let i = 0;i < this.maxCars; i++) {
      if (!this.active[i])
        continue;
      const p = this.path[i];
      const need = 2 * this.halfLen[i] + this.minGap;
      if (g._kind[p] === KIND_CONNECTOR) {
        occ[p]++;
        demand[g._connTo[p]] += need;
      } else {
        if (this.flags[i] & F_COMMITTED) {
          const q = this.nextPath[i];
          occ[q]++;
          demand[g._connTo[q]] += need;
        }
        const pp = this.prevPath[i];
        if (pp >= 0 && this.s[i] - this.halfLen[i] < 0)
          occ[pp]++;
      }
    }
  }
  _chooseWithRoom(lane, exclude, need) {
    const g = this.graph;
    const a = g._outStart[lane], b = g._outStart[lane + 1];
    let total = 0;
    for (let k = a;k < b; k++) {
      const c = g._outList[k];
      if (c !== exclude && this._mutexFree(c) && this._exitRoom(c) >= need)
        total += g._outWeight[k];
    }
    if (!(total > 0))
      return -1;
    let pick = this._rng() * total;
    let last = -1;
    for (let k = a;k < b; k++) {
      const c = g._outList[k];
      if (c === exclude || !this._mutexFree(c) || this._exitRoom(c) < need)
        continue;
      last = c;
      pick -= g._outWeight[k];
      if (pick < 0)
        return c;
    }
    return last;
  }
  _mutexFree(q) {
    const g = this.graph;
    for (let k = g._conflictStart[q], e = g._conflictStart[q + 1];k < e; k++) {
      if (this._occ[g._conflictList[k]] > 0)
        return false;
    }
    return true;
  }
  _exitRoom(q) {
    const g = this.graph;
    const exit = g._connTo[q];
    const a = this._pathStart[exit];
    let base = g._len[exit];
    if (a < this._pathStart[exit + 1]) {
      const j = this._order[a];
      const v = this.speed[j];
      base = this.s[j] - this.halfLen[j] + v * v / (2 * this.maxDecel);
    }
    return base - this._demand[exit];
  }
  _considerSiblings(q, base, sCenter, front) {
    const g = this.graph;
    const from = g._connFrom[q];
    const zone = 8 + this.minGap;
    for (let k = g._outStart[from], e = g._outStart[from + 1];k < e; k++) {
      const c = g._outList[k];
      if (c === q)
        continue;
      for (let m = this._pathStart[c], me = this._pathStart[c + 1];m < me; m++) {
        const j = this._order[m];
        if (this.s[j] - this.halfLen[j] > zone)
          break;
        if (base + this.s[j] <= sCenter)
          continue;
        const gap = base + this.s[j] - this.halfLen[j] - front;
        if (gap < this._bestGap) {
          this._bestGap = gap;
          this._bestV = this.speed[j];
        }
      }
    }
  }
  _leaderGap(i) {
    const g = this.graph;
    const p = this.path[i];
    const si = this.s[i];
    const front = si + this.halfLen[i];
    this._bestGap = Infinity;
    this._bestV = 0;
    const pos = this._orderPos[i];
    if (pos + 1 < this._pathStart[p + 1]) {
      const j = this._order[pos + 1];
      this._bestGap = this.s[j] - this.halfLen[j] - front;
      this._bestV = this.speed[j];
    }
    if (g._kind[p] === KIND_CONNECTOR)
      this._considerSiblings(p, 0, si, front);
    let base = g._len[p];
    let q = this.nextPath[i];
    for (let depth = 0;q >= 0 && depth < 2; depth++) {
      if (base - front >= this.lookahead || base - front >= this._bestGap)
        break;
      const a = this._pathStart[q];
      if (a < this._pathStart[q + 1]) {
        const j = this._order[a];
        const gap = base + this.s[j] - this.halfLen[j] - front;
        if (gap < this._bestGap) {
          this._bestGap = gap;
          this._bestV = this.speed[j];
        }
      }
      if (g._kind[q] === KIND_CONNECTOR)
        this._considerSiblings(q, base, si, front);
      base += g._len[q];
      q = g._kind[q] === KIND_CONNECTOR ? g._connTo[q] : -1;
    }
    return this._bestGap;
  }
  _substep(h) {
    const g = this.graph;
    const n = this.maxCars;
    const minGap = this.minGap;
    const time = this.time;
    const obs = this._obs;
    const obsCount = this._obsCount;
    const obsDt = time - this._obsT0;
    this._buildBuckets();
    for (let i = 0;i < n; i++) {
      if (!this.active[i])
        continue;
      const p = this.path[i];
      const v = this.speed[i];
      const si = this.s[i];
      const hl = this.halfLen[i];
      const hw = this.halfWid[i];
      const front = si + hl;
      let q = this.nextPath[i];
      let waiting = false;
      let f = this.flags[i];
      let vt = this.cruise[i];
      let hard = Infinity;
      if (this._pathSpeed[p] < vt)
        vt = this._pathSpeed[p];
      if (g._kind[p] === KIND_LANE && q >= 0) {
        const len = g._len[p];
        const vq = this._pathSpeed[q];
        if (vq < vt) {
          const d = len - si;
          const vc = Math.sqrt(vq * vq + 2 * this.comfortDecel * (d > 0 ? d : 0));
          if (vc < vt)
            vt = vc;
        }
        if (front < len) {
          const rem = len - front;
          const st = g.signalState(p, time);
          if (f & F_COMMITTED) {
            if (st === RED) {
              f &= ~F_COMMITTED;
              this._occ[q]--;
              this._demand[g._connTo[q]] -= 2 * hl + minGap;
            }
          } else {
            const sigOk = st === NONE || st === GREEN || st === YELLOW && rem < v * v / (2 * this.yellowDecel);
            if (sigOk && rem <= v * v / (2 * this.comfortDecel) + this.commitBuffer) {
              const pos = this._orderPos[i];
              const headOfQueue = pos + 1 >= this._pathStart[p + 1] || (this.flags[this._order[pos + 1]] & F_COMMITTED) !== 0;
              const need = 2 * hl + minGap;
              if (headOfQueue && this._mutexFree(q)) {
                if (this._exitRoom(q) >= need) {
                  f |= F_COMMITTED;
                  this._occ[q]++;
                  this._demand[g._connTo[q]] += need;
                } else if (v < 0.1) {
                  waiting = true;
                  this._wait[i] += h;
                  if (this._wait[i] >= this.rerouteDelay) {
                    this._wait[i] = 0;
                    const alt = this._chooseWithRoom(p, q, need);
                    if (alt >= 0) {
                      q = alt;
                      this.nextPath[i] = alt;
                    }
                  }
                }
              }
            }
          }
          if (!(f & F_COMMITTED)) {
            const d = rem - this.stopMargin;
            const vs = d > 0 ? stoppingSpeed(d, 0, this.stopDecel, h) : 0;
            if (vs < vt)
              vt = vs;
            const lim = d > 0 ? d : 0;
            if (lim < hard)
              hard = lim;
          }
        }
      }
      if (!waiting)
        this._wait[i] = 0;
      const gap = this._leaderGap(i);
      if (gap < Infinity) {
        const free = gap - minGap;
        const fr = free > 0 ? free : 0;
        const vl = this._bestV;
        const v1 = stoppingSpeed(fr, vl, this.stopDecel, h);
        const v2 = (fr + STANDSTILL_BIAS) / this.headway;
        if (v1 < vt)
          vt = v1;
        if (v2 < vt)
          vt = v2;
        if (fr < hard)
          hard = fr;
      }
      let blockObs = -1, blockFree = Infinity, blockLat = 0;
      if (obsCount > 0) {
        const cx = this.position[i * 3], cz = this.position[i * 3 + 2];
        const dx = this.dirX[i], dz = this.dirZ[i];
        for (let k = 0;k < obsCount; k++) {
          const o = k * TRAFFIC_OBSTACLE_STRIDE;
          const r = obs[o + 2];
          const rx = obs[o] + obs[o + 3] * obsDt - cx;
          const rz = obs[o + 1] + obs[o + 4] * obsDt - cz;
          const ahead = rx * dx + rz * dz;
          if (ahead <= 0 || ahead - hl - r > this.lookahead)
            continue;
          const latO = -rx * dz + rz * dx;
          if (Math.abs(latO) >= hw + r + this.obstacleMargin)
            continue;
          const free = ahead - hl - r - minGap;
          const fr = free > 0 ? free : 0;
          let vo = obs[o + 3] * dx + obs[o + 4] * dz;
          if (vo < 0)
            vo = 0;
          const v1 = stoppingSpeed(fr, vo, this.stopDecel, h);
          const v2 = vo + (fr + STANDSTILL_BIAS) / this.headway;
          if (v1 < vt)
            vt = v1;
          if (v2 < vt)
            vt = v2;
          if (fr < hard)
            hard = fr;
          if (free < blockFree) {
            blockFree = free;
            blockObs = k;
            blockLat = latO;
          }
        }
      }
      if (f & F_CREEP) {
        const k = this._creepObs[i];
        let done = k < 0 || k >= obsCount;
        if (!done) {
          const o = k * TRAFFIC_OBSTACLE_STRIDE;
          const rx = obs[o] + obs[o + 3] * obsDt - this.position[i * 3];
          const rz = obs[o + 1] + obs[o + 4] * obsDt - this.position[i * 3 + 2];
          done = rx * this.dirX[i] + rz * this.dirZ[i] < -(hl + obs[o + 2] + 0.5);
        }
        if (done) {
          f &= ~F_CREEP;
          this.latTarget[i] = 0;
          this.blockedTime[i] = 0;
          this._creepObs[i] = -1;
        } else if (this.creepSpeed < vt)
          vt = this.creepSpeed;
      } else if (blockObs >= 0 && blockFree < 1 && v < 0.6) {
        f |= F_BLOCKED;
        this.blockedTime[i] += h;
        if (this.blockedTime[i] >= this.creepDelay) {
          const r = obs[blockObs * TRAFFIC_OBSTACLE_STRIDE + 2];
          const need = hw + r + this.obstacleMargin + 0.15;
          const oLat = this.lat[i] + blockLat;
          const maxL = this.maxLateralOffset;
          let target = oLat >= 0 ? oLat - need : oLat + need;
          if (Math.abs(target) > maxL)
            target = oLat >= 0 ? oLat + need : oLat - need;
          if (Math.abs(target) <= maxL) {
            f = (f | F_CREEP) & ~F_BLOCKED;
            this.latTarget[i] = target;
            this._creepObs[i] = blockObs;
          }
        }
      } else {
        f &= ~F_BLOCKED;
        this.blockedTime[i] = 0;
      }
      let vn = v + Math.max(-this.maxDecel * h, Math.min(this.accel * h, vt - v));
      if (vn < 0)
        vn = 0;
      let adv = vn * h;
      if (adv > hard) {
        adv = hard;
        if (vn > hard / h)
          vn = hard / h;
      }
      if (v - vn > 0.5 * h || vt < 0.05 && vn < 0.05)
        f |= F_BRAKING;
      else
        f &= ~F_BRAKING;
      this.flags[i] = f;
      this._adv[i] = adv;
      this._vNew[i] = vn;
    }
    const grip = this.lateralGrip * h;
    for (let i = 0;i < n; i++) {
      if (!this.active[i])
        continue;
      this.speed[i] = this._vNew[i];
      let p = this.path[i];
      let s = this.s[i] + this._adv[i];
      let gone = false;
      while (s > g._len[p]) {
        const q = this.nextPath[i];
        if (q < 0) {
          gone = true;
          break;
        }
        s -= g._len[p];
        this.prevPath[i] = p;
        p = q;
        if (g._kind[p] === KIND_CONNECTOR) {
          this.nextPath[i] = g._connTo[p];
          this.flags[i] &= ~F_COMMITTED;
        } else {
          this.nextPath[i] = this._chooseNext(p);
        }
      }
      if (gone) {
        this.despawn(i);
        this.despawnedCount++;
        continue;
      }
      this.path[i] = p;
      this.s[i] = s;
      let want = (this.latTarget[i] - this.lat[i]) * this.lateralGain;
      if (want > this.lateralSpeed)
        want = this.lateralSpeed;
      else if (want < -this.lateralSpeed)
        want = -this.lateralSpeed;
      let dv = want - this.latV[i];
      if (dv > grip)
        dv = grip;
      else if (dv < -grip)
        dv = -grip;
      this.latV[i] += dv;
      this.lat[i] += this.latV[i] * h;
      this._writePose(i);
    }
    this.time = time + h;
  }
}
var PURSUIT_ROLE = Object.freeze({ NONE: 0, TAIL: 1, SIDE_LEFT: 2, SIDE_RIGHT: 3, FRONT: 4 });
var R_NONE = 0;
var R_TAIL = 1;
var R_SIDE_L = 2;
var R_SIDE_R = 3;
var R_FRONT = 4;
var CALM_ORDER = [R_TAIL, R_SIDE_L, R_SIDE_R, R_FRONT];
var HOT_ORDER = [R_SIDE_L, R_SIDE_R, R_FRONT, R_TAIL];

class PursuitRoles {
  constructor({
    maxPursuers = 4,
    seed = 7,
    sideOffset = 3.05,
    leanOffset = 1.6,
    tailGap = 6,
    frontLead = 10,
    overtakeOffset = 3.1,
    maxSpeed = 60,
    brakeCheck = true,
    aggressiveHeat = 4
  } = {}) {
    const n = Math.max(1, maxPursuers | 0);
    this.maxPursuers = n;
    Object.assign(this, { sideOffset, leanOffset, tailGap, frontLead, overtakeOffset, maxSpeed, brakeCheck, aggressiveHeat });
    this.heat = 0;
    this._rng = createSeededRng(seed >>> 0);
    this.active = new Uint8Array(n);
    this.role = new Uint8Array(n);
    this.phase = new Uint8Array(n);
    this.phaseTime = new Float32Array(n);
    this.side = new Int8Array(n);
    this.braking = new Uint8Array(n);
    this.x = new Float32Array(n);
    this.z = new Float32Array(n);
    this.vx = new Float32Array(n);
    this.vz = new Float32Array(n);
    this.goalX = new Float32Array(n);
    this.goalZ = new Float32Array(n);
    this.goalSpeed = new Float32Array(n);
  }
  _rand(a, b) {
    return a + (b - a) * this._rng();
  }
  _taken(role, except) {
    for (let k = 0;k < this.maxPursuers; k++)
      if (k !== except && this.active[k] && this.role[k] === role)
        return true;
    return false;
  }
  add(i) {
    this.active[i] = 1;
    const order = this.heat >= this.aggressiveHeat ? HOT_ORDER : CALM_ORDER;
    let r = R_TAIL;
    for (let k = 0;k < order.length; k++) {
      if (!this._taken(order[k], i)) {
        r = order[k];
        break;
      }
    }
    if (r === R_FRONT && !this.brakeCheck)
      r = R_TAIL;
    this.role[i] = r;
    this.side[i] = r === R_SIDE_R ? -1 : r === R_FRONT ? this._rng() < 0.5 ? 1 : -1 : 1;
    this.phase[i] = 0;
    this.phaseTime[i] = 0;
    this.braking[i] = 0;
    return r;
  }
  remove(i) {
    this.active[i] = 0;
    this.role[i] = R_NONE;
    this.braking[i] = 0;
  }
  setPursuer(i, x, z, vx, vz) {
    this.x[i] = x;
    this.z[i] = z;
    this.vx[i] = vx;
    this.vz[i] = vz;
  }
  update(dt, tx, tz, tvx, tvz, yaw) {
    const ps = Math.hypot(tvx, tvz);
    const hx = ps > 5 ? tvx / ps : Math.sin(yaw);
    const hz = ps > 5 ? tvz / ps : Math.cos(yaw);
    const lx = hz, lz = -hx;
    for (let i = 0;i < this.maxPursuers; i++) {
      if (!this.active[i])
        continue;
      const px = this.x[i] - tx, pz = this.z[i] - tz;
      const along = px * hx + pz * hz;
      const latL = px * lx + pz * lz;
      const cv = Math.hypot(this.vx[i], this.vz[i]);
      const fx = cv > 1 ? this.vx[i] / cv : hx, fz = cv > 1 ? this.vz[i] / cv : hz;
      const pvf = tvx * fx + tvz * fz;
      let look = 7 + cv * 0.2;
      let aT, lT;
      this.phaseTime[i] -= dt;
      const r = this.role[i], sd = this.side[i];
      this.braking[i] = 0;
      if (r === R_SIDE_L || r === R_SIDE_R) {
        const ph = this.phase[i];
        if (ph === 0) {
          aT = 0.4;
          lT = sd * this.sideOffset;
          if (Math.abs(along - aT) < 1.8 && Math.abs(latL - lT) < 0.85) {
            this.phase[i] = 1;
            this.phaseTime[i] = this._rand(0.7, 1.25);
          }
        } else if (ph === 1) {
          aT = 0.5;
          lT = sd * this.leanOffset;
          look = 10 + cv * 0.22;
          if (this.phaseTime[i] <= 0) {
            this.phase[i] = 2;
            this.phaseTime[i] = this._rand(1.3, 2.6);
          }
        } else {
          aT = 0.2;
          lT = sd * (this.sideOffset + 0.35);
          if (this.phaseTime[i] <= 0)
            this.phase[i] = 0;
        }
      } else if (r === R_FRONT) {
        if (along < 6.5) {
          const s2 = Math.abs(latL) > 1.6 ? Math.sign(latL) : sd;
          this.side[i] = s2;
          aT = this.frontLead + 2;
          lT = s2 * this.overtakeOffset;
          this.phase[i] = 0;
          this.phaseTime[i] = this._rand(1, 2);
        } else {
          aT = this.frontLead;
          lT = 0;
          if (this.phaseTime[i] <= 0) {
            this.phase[i] = this.phase[i] ? 0 : 1;
            this.phaseTime[i] = this.phase[i] ? this._rand(0.9, 1.5) : this._rand(2.5, 4.5);
          }
        }
      } else {
        aT = -this.tailGap;
        lT = 0;
      }
      if (Math.abs(lT) > 2 && along < -3.9 && Math.abs(latL) < 2.25)
        aT = Math.min(aT, -7.5);
      const fwd = along + look;
      this.goalX[i] = tx + hx * fwd + lx * lT;
      this.goalZ[i] = tz + hz * fwd + lz * lT;
      let vt = pvf + Math.max(-9, Math.min(8, (aT - along) * 1.6));
      if (r === R_FRONT && this.phase[i] === 1 && along > 6.5) {
        vt = Math.max(6, pvf - 8);
        this.braking[i] = 1;
      }
      this.goalSpeed[i] = Math.max(0, Math.min(this.maxSpeed, vt));
    }
  }
}
// packages/vehicle-3d/AircraftPhysics.js
import * as THREE15 from "three";

// packages/vehicle-3d/WindField.js
import * as THREE14 from "three";
var G = 9.80665;
var R_AIR = 287.053;
var ISA_T0 = 288.15;
var ISA_P0 = 101325;
var ISA_LAPSE = 0.0065;
var TROPOPAUSE = 11000;
var T_TROPOPAUSE = ISA_T0 - ISA_LAPSE * TROPOPAUSE;
var P_TROPOPAUSE = ISA_P0 * Math.pow(T_TROPOPAUSE / ISA_T0, G / (R_AIR * ISA_LAPSE));
var smoothstep2 = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
function isaAtmosphere(altitude, out = { T: 0, p: 0, rho: 0 }) {
  let T, p;
  if (altitude <= TROPOPAUSE) {
    T = ISA_T0 - ISA_LAPSE * altitude;
    p = ISA_P0 * Math.pow(T / ISA_T0, G / (R_AIR * ISA_LAPSE));
  } else {
    T = T_TROPOPAUSE;
    p = P_TROPOPAUSE * Math.exp(-G * (altitude - TROPOPAUSE) / (R_AIR * T));
  }
  out.T = T;
  out.p = p;
  out.rho = p / (R_AIR * T);
  return out;
}
function createWindSample() {
  return {
    velocity: new THREE14.Vector3,
    rotation: new THREE14.Vector3,
    updraft: 0,
    thermal: 0,
    ridge: 0,
    sink: 0,
    sigma: 0
  };
}

class WindField {
  constructor(opts = {}) {
    this.seed = opts.seed ?? 1;
    this.heightAt = opts.heightAt ?? (() => 0);
    const sh = opts.shear ?? {};
    this.shear = {
      x: sh.x ?? 0,
      z: sh.z ?? 0,
      refHeight: sh.refHeight ?? 10,
      roughness: Math.max(0.0001, sh.roughness ?? 0.03),
      topHeight: sh.topHeight ?? 600
    };
    this._shearNorm = 1 / Math.log((this.shear.refHeight + this.shear.roughness) / this.shear.roughness);
    const tu = opts.turbulence ?? {};
    const sigma = tu.sigma ?? 0;
    const rs = tu.rotationSigma ?? [0.1 * sigma, 0.035 * sigma, 0.03 * sigma];
    this.channelSigma = new Float64Array([sigma, sigma, tu.verticalSigma ?? sigma, rs[0], rs[1], rs[2]]);
    const ts = tu.timeScale ?? 3;
    const rts = tu.rotationTimeScale ?? 0.6;
    this.channelTau = new Float64Array([ts, ts, tu.verticalTimeScale ?? ts * 0.6, rts, rts * 1.2, rts * 1.4]);
    this._ou = new Float64Array(6);
    this._n = new Float64Array(6);
    this.thermals = (opts.thermals ?? []).map((t) => ({
      x: t.x,
      z: t.z,
      radius: t.radius ?? 60,
      strength: t.strength ?? 3,
      base: t.base ?? this.heightAt(t.x, t.z),
      ceiling: t.ceiling ?? 1500,
      compensation: t.compensation ?? 0.6,
      rampHeight: t.rampHeight ?? 40,
      fadeDepth: t.fadeDepth ?? 80
    }));
    const rl = opts.ridgeLift === true ? {} : opts.ridgeLift;
    this.ridgeLift = rl ? {
      scale: rl.scale ?? 1,
      probe: rl.probe ?? 30,
      decayHeight: rl.decayHeight ?? 450,
      onsetHeight: rl.onsetHeight ?? 15,
      maxRate: rl.maxRate ?? 6
    } : null;
    this.surfaceSink = opts.surfaceSink ?? null;
    this.surfaceSinkHeight = opts.surfaceSinkHeight ?? 60;
    this.reset();
  }
  reset(seed = this.seed) {
    this.seed = seed;
    this._rng = createSeededRng(seed);
    this._fillNormals();
    this._ou.set(this._n);
    this.time = 0;
  }
  _fillNormals() {
    const n = this._n, rng = this._rng;
    for (let k = 0;k < 6; k += 2) {
      const u1 = 1 - rng();
      const u2 = rng();
      const r = Math.sqrt(-2 * Math.log(u1));
      n[k] = r * Math.cos(2 * Math.PI * u2);
      n[k + 1] = r * Math.sin(2 * Math.PI * u2);
    }
  }
  advanceTo(t) {
    const dt = t - this.time;
    if (!(dt > 0))
      return;
    this._fillNormals();
    const ou = this._ou, tau = this.channelTau, n = this._n;
    for (let k = 0;k < 6; k++) {
      const a = Math.exp(-dt / tau[k]);
      ou[k] = a * ou[k] + Math.sqrt(Math.max(0, 1 - a * a)) * n[k];
    }
    this.time = t;
  }
  shearFactor(agl) {
    const s = this.shear;
    const h = Math.min(Math.max(agl, 0), s.topHeight);
    return Math.log((h + s.roughness) / s.roughness) * this._shearNorm;
  }
  sample(pos, t, out = createWindSample()) {
    this.advanceTo(t);
    const { x: px, y: py, z: pz } = pos;
    const ground = this.heightAt(px, pz);
    const agl = Math.max(0, py - ground);
    const sh = this.shear;
    const hs = Math.min(agl, sh.topHeight);
    const f = Math.log((hs + sh.roughness) / sh.roughness) * this._shearNorm;
    const wx = sh.x * f, wz = sh.z * f;
    let thermal = 0;
    for (let i = 0;i < this.thermals.length; i++) {
      const th = this.thermals[i];
      const rise = py - th.base;
      if (rise <= 0 || py >= th.ceiling)
        continue;
      const lean = rise / Math.max(th.strength, 0.5);
      const dx = px - (th.x + wx * lean);
      const dz = pz - (th.z + wz * lean);
      const r2 = (dx * dx + dz * dz) / (th.radius * th.radius);
      if (r2 > 16)
        continue;
      const profile = Math.exp(-r2) - 0.25 * th.compensation * r2 * Math.exp(-0.5 * r2);
      const envelope = smoothstep2(0, th.rampHeight, rise) * (1 - smoothstep2(th.ceiling - th.fadeDepth, th.ceiling, py));
      thermal += th.strength * profile * envelope;
    }
    let ridge = 0;
    const rl = this.ridgeLift;
    if (rl && (sh.x !== 0 || sh.z !== 0)) {
      const e = rl.probe;
      const dhdx = (this.heightAt(px + e, pz) - this.heightAt(px - e, pz)) / (2 * e);
      const dhdz = (this.heightAt(px, pz + e) - this.heightAt(px, pz - e)) / (2 * e);
      const up = Math.max(-rl.maxRate, Math.min(rl.maxRate, (sh.x * dhdx + sh.z * dhdz) * rl.scale));
      ridge = up * Math.exp(-agl / rl.decayHeight) * Math.min(1, agl / rl.onsetHeight);
    }
    let sink = 0;
    if (this.surfaceSink)
      sink = -this.surfaceSink(px, pz) * Math.exp(-agl / this.surfaceSinkHeight);
    const sp = Math.sqrt(sh.x * sh.x + sh.z * sh.z);
    const ax = sp > 0.000000001 ? sh.x / sp : 1, az = sp > 0.000000001 ? sh.z / sp : 0;
    const ou = this._ou, sg = this.channelSigma;
    const gu = ou[0] * sg[0], gv = ou[1] * sg[1], gw = ou[2] * sg[2];
    const gp = ou[3] * sg[3], gq = ou[4] * sg[4], gr = ou[5] * sg[5];
    const updraft = thermal + ridge + sink;
    const { velocity: vel, rotation: rot } = out;
    vel.x = wx + gu * ax - gv * az;
    vel.y = updraft + gw;
    vel.z = wz + gu * az + gv * ax;
    rot.x = gp * ax - gq * az;
    rot.y = gr;
    rot.z = gp * az + gq * ax;
    out.updraft = updraft;
    out.thermal = thermal;
    out.ridge = ridge;
    out.sink = sink;
    out.sigma = sg[0];
    return out;
  }
}
function createFlightEnvironment(opts = {}) {
  const wind = opts.wind ?? null;
  const g = opts.ground;
  const groundHeight = typeof g === "function" ? g : g && typeof g.sampleHeight === "function" ? (x, z) => g.sampleHeight(x, z) : () => 0;
  const seaLevelY = opts.seaLevelY ?? 0;
  const dT = opts.temperatureOffset ?? 0;
  return {
    groundHeight,
    atmosphere(y, out) {
      isaAtmosphere(y - seaLevelY, out);
      if (dT !== 0) {
        out.T += dT;
        out.rho = out.p / (R_AIR * out.T);
      }
      return out;
    },
    wind(pos, t, out) {
      if (wind)
        return wind.sample(pos, t, out);
      out.velocity.set(0, 0, 0);
      out.rotation.set(0, 0, 0);
      out.updraft = out.thermal = out.ridge = out.sink = out.sigma = 0;
      return out;
    }
  };
}

// packages/vehicle-3d/AircraftPhysics.js
var G2 = 9.80665;
var D2R = Math.PI / 180;
var clamp2 = (x, a, b) => x < a ? a : x > b ? b : x;
var sq = (x) => x * x;
var sat2 = (x) => x < -1 ? -1 : x > 1 ? 1 : x;
var smooth = (a, b, x) => {
  const t = clamp2((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
function lerpTable(tab, x) {
  if (x <= tab[0][0])
    return tab[0][1];
  for (let i = 1;i < tab.length; i++) {
    if (x <= tab[i][0])
      return tab[i - 1][1] + (tab[i][1] - tab[i - 1][1]) * (x - tab[i - 1][0]) / (tab[i][0] - tab[i - 1][0]);
  }
  return tab[tab.length - 1][1];
}
var _kappa = new Map;
function kappa(sepW) {
  let k = _kappa.get(sepW);
  if (k === undefined) {
    k = 0;
    for (let t = 0.2;t < 1.6; t += 0.0005) {
      const f = 0.5 * (1 - Math.tanh((t - 1) / sepW));
      k = Math.max(k, t * sq((1 + Math.sqrt(f)) / 2));
    }
    _kappa.set(sepW, k);
  }
  return k;
}
var _sec = { cl: 0, f: 1, t: 0 };
function section(aeff, a, clmaxP, clmaxN, sepW, kap) {
  const aStall = (aeff >= 0 ? clmaxP : clmaxN) / (a * kap);
  const t = Math.abs(aeff) / aStall;
  const f = 0.5 * (1 - Math.tanh((t - 1) / sepW));
  let cl = a * aeff * sq((1 + Math.sqrt(f)) / 2);
  const aa = Math.abs(aeff);
  if (aa > 0.42) {
    const m = smooth(0.42, 0.78, aa);
    cl = cl * (1 - m) + 1.05 * Math.sin(2 * aeff) * m;
  }
  _sec.cl = cl;
  _sec.f = f;
  _sec.t = t;
}
var _v = new Float64Array(3);
function legVel(ax, ay, az, dx, dy, dz, px, py, pz, core2) {
  const rx = px - ax, ry = py - ay, rz = pz - az;
  const rm = Math.sqrt(rx * rx + ry * ry + rz * rz);
  const k = 1 / (rm * (rm - (dx * rx + dy * ry + dz * rz)) + 0.5 * core2 + 0.000000001);
  _v[0] = (dy * rz - dz * ry) * k;
  _v[1] = (dz * rx - dx * rz) * k;
  _v[2] = (dx * ry - dy * rx) * k;
}
function segVel(ax, ay, az, bx, by, bz, px, py, pz, core2) {
  const r1x = px - ax, r1y = py - ay, r1z = pz - az, r2x = px - bx, r2y = py - by, r2z = pz - bz;
  const m1 = Math.sqrt(r1x * r1x + r1y * r1y + r1z * r1z), m2 = Math.sqrt(r2x * r2x + r2y * r2y + r2z * r2z);
  const k = (m1 + m2) / (m1 * m2 * (m1 * m2 + r1x * r2x + r1y * r2y + r1z * r2z) + core2 * (m1 + m2) + 0.000000001);
  _v[0] = (r1y * r2z - r1z * r2y) * k;
  _v[1] = (r1z * r2x - r1x * r2z) * k;
  _v[2] = (r1x * r2y - r1y * r2x) * k;
}
function buildWing(d) {
  const N = d.strips ?? 40, half = d.span / 2, dy = d.span / N, sec = d.section;
  const a2d = 2 * Math.PI * (sec.slope ?? 1);
  let area = 0;
  for (let i = 0;i < N; i++)
    area += lerpTable(d.chord, Math.abs(-half + (i + 0.5) * dy)) * dy;
  const cs = d.area / area;
  const F = () => new Float64Array(N);
  const W = {
    n: N,
    dy,
    a2d,
    sep: sec.sep,
    kap: kappa(sec.sep),
    S: F(),
    x: F(),
    y: F(),
    z: F(),
    chord: F(),
    cx: F(),
    cz: F(),
    nx: F(),
    ny: F(),
    nz: F(),
    alpha0: F(),
    clmax: F(),
    ail: F(),
    spoil: F(),
    ex: new Float64Array(N + 1),
    ey: new Float64Array(N + 1),
    ez: new Float64Array(N + 1),
    A: new Float64Array(N * N),
    Aimg: new Float64Array(N * N),
    hasImage: false,
    gamma: F(),
    wi: F(),
    lu: F(),
    lv: F(),
    lw: F(),
    a0: F(),
    cmx: F(),
    f: F(),
    cl: F(),
    tmp: F(),
    edge: new Float64Array(N + 1),
    shed: new Float64Array(N + 1),
    relax: 0.1
  };
  const dihedral = d.dihedral ?? 0;
  const dihAt = (y, v) => typeof v === "number" ? v : lerpTable(v, Math.abs(y));
  const zAt = (y) => {
    let z = d.z;
    const n = 24, ay = Math.abs(y);
    for (let k = 0;k < n; k++)
      z -= Math.tan(dihAt((k + 0.5) * ay / n, dihedral) * D2R) * ay / n;
    return z;
  };
  const overlap = (y0, y1, part) => part ? Math.max(0, Math.min(y1, part.y1) - Math.max(y0, part.y0)) / (y1 - y0) : 0;
  for (let e = 0;e <= N; e++) {
    const y = -half + e * dy;
    W.ex[e] = d.x;
    W.ey[e] = y;
    W.ez[e] = zAt(y);
  }
  for (let i = 0;i < N; i++) {
    const y = -half + (i + 0.5) * dy, ay = Math.abs(y), side = Math.sign(y);
    const inc = (d.twist ? lerpTable(d.twist, ay) : 0) * D2R;
    const dih = dihAt(ay, d.dihedralEff ?? dihedral) * D2R;
    const nx = -Math.sin(inc), ny = -side * Math.sin(dih), nz = -Math.cos(inc) * Math.cos(dih);
    const nl = Math.hypot(nx, ny, nz);
    W.x[i] = d.x;
    W.y[i] = y;
    W.z[i] = zAt(y);
    W.chord[i] = lerpTable(d.chord, ay) * cs;
    W.S[i] = W.chord[i] * dy;
    W.cx[i] = Math.cos(inc);
    W.cz[i] = -Math.sin(inc);
    W.nx[i] = nx / nl;
    W.ny[i] = ny / nl;
    W.nz[i] = nz / nl;
    W.alpha0[i] = (sec.alpha0 ?? 0) * D2R;
    W.clmax[i] = sec.clmax[0] + (sec.clmax[1] - sec.clmax[0]) * (ay / half);
    W.ail[i] = side * overlap(ay - dy / 2, ay + dy / 2, d.aileron);
    W.spoil[i] = overlap(ay - dy / 2, ay + dy / 2, d.spoiler);
  }
  let rowMax = 0;
  for (let i = 0;i < N; i++) {
    let row = 0;
    for (let j = 0;j < N; j++) {
      legVel(W.ex[j + 1], W.ey[j + 1], W.ez[j + 1], -1, 0, 0, W.x[i], W.y[i], W.z[i], 0);
      const right = _v[2];
      legVel(W.ex[j], W.ey[j], W.ez[j], -1, 0, 0, W.x[i], W.y[i], W.z[i], 0);
      W.A[i * N + j] = (right - _v[2]) / (4 * Math.PI);
      row += Math.abs(0.5 * W.chord[i] * a2d * W.A[i * N + j]);
    }
    rowMax = Math.max(rowMax, row);
  }
  W.relax = 1.5 / (1 + rowMax);
  return W;
}
function buildTail(def) {
  const els = [], h = def.htail, v = def.fin;
  const mk = (r, S, ch, c, n, a, clmax, kInd, elev, rud) => ({
    rx: r[0],
    ry: r[1],
    rz: r[2],
    S,
    chord: ch,
    cx: c[0],
    cy: c[1],
    cz: c[2],
    nx: n[0],
    ny: n[1],
    nz: n[2],
    a,
    clmax,
    cd0: 0.0085,
    kInd,
    kap: kappa(0.14),
    elev,
    rud,
    wake: new Float64Array(3),
    f: 1,
    cl: 0
  });
  if (h) {
    const ARh = sq(2 * h.halfSpan) / h.area, a0h = 2 * Math.PI * (h.slope ?? 1);
    const aH = a0h / (1 + a0h / (Math.PI * h.e * ARh));
    const hChord = (y) => h.chord[0] + (h.chord[1] - h.chord[0]) * (y / h.halfSpan), dyh = h.halfSpan / 4;
    let hs = 0;
    for (let k = 0;k < 4; k++)
      hs += 2 * hChord((k + 0.5) * dyh) * dyh;
    const inc = (h.incidence ?? 0) * D2R;
    for (const side of [-1, 1]) {
      for (let k = 0;k < 4; k++) {
        const y = (k + 0.5) * dyh, ch = hChord(y);
        els.push(mk([h.xLE - y / h.halfSpan * (h.sweep ?? 0) - 0.25 * ch, side * y, h.z], ch * dyh * h.area / hs, ch, [Math.cos(inc), 0, -Math.sin(inc)], [-Math.sin(inc), 0, -Math.cos(inc)], aH, h.clmax, 1 / (Math.PI * h.e * ARh), h.tau, 0));
      }
    }
  }
  if (v) {
    const vChord = (t) => v.chord[0] + (v.chord[1] - v.chord[0]) * t, dh = (v.h1 - v.h0) / 4;
    let vs = 0;
    for (let k = 0;k < 4; k++)
      vs += vChord((k + 0.5) / 4) * dh;
    for (let k = 0;k < 4; k++) {
      const t = (k + 0.5) / 4, hh = v.h0 + t * (v.h1 - v.h0), ch = vChord(t);
      els.push(mk([v.xLE - t * (v.sweep ?? 0) - 0.25 * ch, 0, -hh], ch * dh * v.area / vs, ch, [1, 0, 0], [0, 1, 0], v.a, v.clmax, 1 / (Math.PI * 0.8 * 2.3), 0, v.tau));
    }
  }
  return els;
}
var AIRCRAFT_PRESETS = {
  lightSingle: {
    name: "Light single (172-class)",
    mass: 1037,
    inertia: { Ixx: 1285, Iyy: 1825, Izz: 2667 },
    wing: {
      span: 11,
      area: 16.17,
      x: 0.045,
      z: -0.85,
      strips: 40,
      chord: [[0, 1.63], [2.6, 1.63], [5.5, 1.13]],
      twist: [[0, 1.5], [5.5, -1.5]],
      dihedral: 1.73,
      dihedralEff: 4.2,
      section: { slope: 0.97, alpha0: -2.6, clmax: [1.46, 1.52], clmin: 1, sep: 0.26, cd0: 0.0078, k: 0.019, clmd: 0.3, cm0: -0.045 },
      aileron: { y0: 2.62, y1: 5, tau: 0.36, up: 20, down: 15 }
    },
    htail: { xLE: -4.08, sweep: 0.32, z: -0.12, halfSpan: 1.72, chord: [1.25, 0.75], area: 3.35, incidence: -2.2, e: 0.85, slope: 0.95, clmax: 1.15, tau: 0.6 },
    fin: { xLE: -3.62, sweep: 1.05, h0: 0.28, h1: 1.78, chord: [1.55, 0.7], area: 1.73, a: 2.15, clmax: 1.2, tau: 0.66 },
    controls: { elevUp: 28, elevDown: 23, trim: 11, rudder: 17, steer: 18 },
    body: {
      stations: [[1.7, 0.6, 0.6, 0.85], [1.1, 0.6, 0.8, 1.05], [0.45, 0.7, 1.25, 1.17], [-0.3, 0.8, 1.36, 1.18], [-1.1, 0.8, 1.25, 1.12], [-2, 1, 0.8, 0.8], [-3.1, 1.2, 0.58, 0.5], [-4.4, 1.4, 0.4, 0.25]],
      munkYaw: 1.9,
      munkPitch: 1.5,
      cda: 0.275
    },
    parts: [
      { r: [1.27, 0, 0.95], cda: 0.03 },
      { r: [-0.4, -1.27, 0.95], cda: 0.035 },
      { r: [-0.4, 1.27, 0.95], cda: 0.035 },
      { r: [0, -1.6, -0.25], cda: 0.02 },
      { r: [0, 1.6, -0.25], cda: 0.02 }
    ],
    engine: { power: 134000, staticThrust: 2600, efficiency: 0.8, hub: [2, -0.05], idleDragArea: 0.35 },
    contacts: [
      { name: "nose", r: [1.27, 0, 1.2], k: 32000, c: 3000, wheel: true, steer: 1 },
      { name: "left", r: [-0.4, -1.27, 1.21], k: 46000, c: 4200, wheel: true, brake: true },
      { name: "right", r: [-0.4, 1.27, 1.21], k: 46000, c: 4200, wheel: true, brake: true },
      { name: "belly", r: [0.3, 0, 0.55], k: 60000, c: 6000 },
      { name: "tail", r: [-5, 0, 0.12], k: 60000, c: 6000 },
      { name: "tipL", r: [0.1, -5.5, -1], k: 60000, c: 6000 },
      { name: "tipR", r: [0.1, 5.5, -1], k: 60000, c: 6000 },
      { name: "fin", r: [-5.2, 0, -1.65], k: 60000, c: 6000 }
    ],
    reference: { glideRatio: 9, bestGlideSpeed: 35, stallSpeed: 27 }
  },
  sailplane: {
    name: "Sailplane (ASK 21-class)",
    mass: 600,
    inertia: { Ixx: 2098, Iyy: 1510, Izz: 3665 },
    wing: {
      span: 17,
      area: 17.95,
      x: 0.06,
      z: -0.15,
      strips: 40,
      chord: [[0, 1.5], [5.2, 1], [8.5, 0.5]],
      twist: [[0, 2], [8.5, 0]],
      dihedral: 4,
      dihedralEff: 4,
      section: { slope: 1, alpha0: -3.5, clmax: [1.4, 1.36], clmin: 0.8, sep: 0.26, cd0: 0.0065, k: 0.005, clmd: 0.6, cm0: -0.1 },
      aileron: { y0: 5.2, y1: 8, tau: 0.42, up: 26.5, down: 10.8 },
      spoiler: { y0: 2.78, y1: 4.13, dAlpha0: 5.3, dCd: 0.46, dClmax: 0.6 }
    },
    htail: { xLE: -4.63, sweep: 0.12, z: -1.4, halfSpan: 1.55, chord: [0.72, 0.52], area: 1.92, incidence: 0, e: 0.85, slope: 0.95, clmax: 1.15, tau: 0.53 },
    fin: { xLE: -4.23, sweep: 0.3, h0: 0.03, h1: 1.4, chord: [1.17, 0.8], area: 1.357, a: 2.66, clmax: 1.2, tau: 0.55 },
    controls: { elevUp: 22.5, elevDown: 16.3, trim: 10, rudder: 28, steer: 0 },
    body: {
      stations: [[2.55, 0.8, 0.55, 0.5], [1.75, 0.8, 0.95, 0.72], [0.95, 0.8, 1.1, 0.76], [0.15, 0.8, 1.05, 0.72], [-0.65, 0.8, 0.75, 0.55], [-1.75, 1.4, 0.4, 0.32], [-3.15, 1.4, 0.3, 0.24], [-4.55, 1.4, 0.28, 0.18]],
      munkYaw: 0.65,
      munkPitch: 0.55,
      cda: 0.035
    },
    parts: [{ r: [-0.27, 0, 0.5], cda: 0.008 }, { r: [2, 0, 0.45], cda: 0.004 }],
    engine: null,
    contacts: [
      { name: "nose", r: [2, 0, 0.57], k: 60000, c: 2500, wheel: true },
      { name: "main", r: [-0.27, 0, 0.67], k: 90000, c: 6300, wheel: true, brake: true },
      { name: "tailwheel", r: [-4.9, 0, 0.35], k: 40000, c: 2000, wheel: true },
      { name: "tipL", r: [0, -8.5, -0.64], k: 30000, c: 3000 },
      { name: "tipR", r: [0, 8.5, -0.64], k: 30000, c: 3000 },
      { name: "belly", r: [1, 0, 0.47], k: 60000, c: 6000 },
      { name: "fin", r: [-5.3, 0, -1.45], k: 60000, c: 6000 }
    ],
    reference: { glideRatio: 34, bestGlideSpeed: 25.2, stallSpeed: 20.6 }
  }
};
var _euler2 = new THREE15.Euler;

class AircraftPhysics {
  constructor(def, env = {}, opts = {}) {
    this.def = def;
    this.env = {
      groundHeight: env.groundHeight ?? (() => 0),
      atmosphere: env.atmosphere ?? ((y, out) => isaAtmosphere(y, out)),
      wind: env.wind ?? ((_p, _t, out) => out)
    };
    this.wing = buildWing(def.wing);
    this.tail = buildTail(def);
    this.stations = (def.body?.stations ?? []).map(([x, len, depth, width]) => ({ x, side: len * depth, plan: len * width }));
    this.parts = def.parts ?? [];
    this.contacts = def.contacts ?? [];
    this.mass = def.mass;
    this.S = def.wing.area;
    this.span = def.wing.span;
    this.aspectRatio = sq(def.wing.span) / def.wing.area;
    this.substep = opts.substep ?? 1 / 120;
    this.maxSubsteps = opts.maxSubsteps ?? 16;
    this.position = new THREE15.Vector3;
    this.velocity = new THREE15.Vector3;
    this.quaternion = new THREE15.Quaternion;
    this.angularVelocity = new THREE15.Vector3;
    this.time = 0;
    this._acc = 0;
    this._tick = 0;
    this._wasAir = true;
    this._noControls = { pitch: 0, roll: 0, yaw: 0, trim: 0, throttle: 0, airbrake: 0, brake: 0 };
    this._atm = { T: 288.15, p: 101325, rho: 1.225 };
    this._wind = createWindSample();
    this._gSave = new Float64Array(this.wing.n);
    this._F = new Float64Array(6);
    this._k = new Float64Array(14);
    this.contactLoads = new Float64Array(this.contacts.length);
    this.out = {
      alpha: 0,
      beta: 0,
      airspeed: 0,
      indicatedAirspeed: 0,
      lift: 0,
      drag: 0,
      liftCoefficient: 0,
      dragCoefficient: 0,
      thrust: 0,
      stallFraction: 0,
      stalled: false,
      onGround: false,
      touchdown: false,
      touchdownSpeed: 0,
      groundLoad: 0,
      agl: 0,
      verticalSpeed: 0,
      gLoad: 1,
      pitch: 0,
      roll: 0,
      heading: 0,
      rho: 1.225
    };
  }
  reset(o = {}) {
    if (o.position)
      this.position.set(o.position.x, o.position.y, o.position.z);
    _euler2.set(-(o.pitch ?? 0), o.heading ?? 0, o.roll ?? 0, "YXZ");
    this.quaternion.setFromEuler(_euler2);
    if (o.velocity)
      this.velocity.set(o.velocity.x, o.velocity.y, o.velocity.z);
    else
      this.velocity.set(0, 0, o.speed ?? 0).applyQuaternion(this.quaternion);
    this.angularVelocity.set(0, 0, 0);
    this.wing.gamma.fill(0);
    this.wing.Aimg.fill(0);
    this.wing.hasImage = false;
    for (const el of this.tail)
      el.wake.fill(0);
    this._acc = 0;
    this._tick = 0;
    this.time = 0;
    this._wasAir = true;
    this.out.touchdown = false;
    return this;
  }
  step(dt, controls) {
    const c = controls ?? this._noControls;
    const h = this.substep;
    this.out.touchdown = false;
    this._acc += dt > 0 ? dt : 0;
    let n = 0;
    while (this._acc >= h - 0.000000001) {
      if (n >= this.maxSubsteps) {
        this._acc = 0;
        break;
      }
      this._substep(c);
      this._acc -= h;
      n++;
    }
    return this.out;
  }
  _buildImage() {
    const W = this.wing, N = W.n, Aimg = W.Aimg, K = this._k;
    const gx = K[0], gy = K[1], gz = K[2], dx = K[3], dy = K[4], dz = K[5], agl = K[6];
    const ddg = dx * gx + dy * gy + dz * gz;
    const dix = dx - 2 * ddg * gx, diy = dy - 2 * ddg * gy, diz = dz - 2 * ddg * gz;
    for (let i = 0;i < N; i++) {
      for (let e = 0;e <= N; e++) {
        const hh = Math.max(agl - (W.ex[e] * gx + W.ey[e] * gy + W.ez[e] * gz), 0.2);
        legVel(W.ex[e] + 2 * hh * gx, W.ey[e] + 2 * hh * gy, W.ez[e] + 2 * hh * gz, dix, diy, diz, W.x[i], W.y[i], W.z[i], 0);
        W.edge[e] = _v[2];
      }
      for (let j = 0;j < N; j++)
        Aimg[i * N + j] = -(W.edge[j + 1] - W.edge[j]) / (4 * Math.PI);
    }
    W.hasImage = true;
  }
  _tailWake() {
    const W = this.wing, N = W.n, Gm = W.gamma, els = this.tail, K = this._k;
    const gx = K[0], gy = K[1], gz = K[2], dx = K[3], dy = K[4], dz = K[5], agl = K[6], V = K[7], dtw = K[8];
    const mirror = K[11] > 0, xw = this.def.wing.x;
    const ddg = dx * gx + dy * gy + dz * gz;
    const dix = dx - 2 * ddg * gx, diy = dy - 2 * ddg * gy, diz = dz - 2 * ddg * gz;
    const shed = W.shed;
    for (let e = 0;e <= N; e++)
      shed[e] = (e > 0 ? Gm[e - 1] : 0) - (e < N ? Gm[e] : 0);
    const CORE2 = 0.12, k4 = 1 / (4 * Math.PI);
    for (let k = 0;k < els.length; k++) {
      const el = els[k], px = el.rx, py = el.ry, pz = el.rz;
      let sx = 0, sy = 0, sz = 0;
      for (let e = 0;e <= N; e++) {
        const g = shed[e];
        legVel(W.ex[e], W.ey[e], W.ez[e], dx, dy, dz, px, py, pz, CORE2);
        sx += g * _v[0];
        sy += g * _v[1];
        sz += g * _v[2];
        if (e < N) {
          segVel(W.ex[e], W.ey[e], W.ez[e], W.ex[e + 1], W.ey[e + 1], W.ez[e + 1], px, py, pz, CORE2);
          sx += Gm[e] * _v[0];
          sy += Gm[e] * _v[1];
          sz += Gm[e] * _v[2];
        }
        if (mirror) {
          const hh = Math.max(agl - (W.ex[e] * gx + W.ey[e] * gy + W.ez[e] * gz), 0.2);
          legVel(W.ex[e] + 2 * hh * gx, W.ey[e] + 2 * hh * gy, W.ez[e] + 2 * hh * gz, dix, diy, diz, px, py, pz, CORE2);
          sx -= g * _v[0];
          sy -= g * _v[1];
          sz -= g * _v[2];
        }
      }
      const lag = Math.min(1, dtw * Math.max(V, 6) / Math.max(1, xw - px));
      el.wake[0] += (sx * k4 - el.wake[0]) * lag;
      el.wake[1] += (sy * k4 - el.wake[1]) * lag;
      el.wake[2] += (sz * k4 - el.wake[2]) * lag;
    }
  }
  _relax(passes, tol = 0) {
    const W = this.wing, N = W.n, Gm = W.gamma, A = W.A, Aimg = W.Aimg, hasImg = W.hasImage, relax = W.relax;
    const clmin = this.def.wing.section.clmin;
    let maxD = Infinity;
    for (let it = 0;; it++) {
      for (let i = 0;i < N; i++) {
        let acc = 0;
        const row = i * N;
        if (hasImg)
          for (let j = 0;j < N; j++)
            acc += (A[row + j] + Aimg[row + j]) * Gm[j];
        else
          for (let j = 0;j < N; j++)
            acc += A[row + j] * Gm[j];
        W.wi[i] = acc;
      }
      if (it === passes || maxD < tol)
        break;
      maxD = 0;
      for (let i = 0;i < N; i++) {
        const vz = W.lw[i] - W.wi[i];
        const vc = W.lu[i] * W.cx[i] + vz * W.cz[i];
        const vn = W.lu[i] * W.nx[i] + W.lv[i] * W.ny[i] + vz * W.nz[i];
        section(Math.atan2(-vn, vc) - W.a0[i], W.a2d, W.cmx[i], clmin, W.sep, W.kap);
        const d = relax * (0.5 * Math.sqrt(vc * vc + vn * vn) * W.chord[i] * _sec.cl - Gm[i]);
        Gm[i] += d;
        if (Math.abs(d) > maxD)
          maxD = Math.abs(d);
        W.f[i] = _sec.f;
      }
      for (let i = 0;i < N; i++) {
        const sep = 1 - W.f[i];
        W.tmp[i] = sep > 0.02 ? Gm[i] + 0.22 * sep * (Gm[i > 0 ? i - 1 : 0] - 2 * Gm[i] + Gm[i < N - 1 ? i + 1 : N - 1]) : Gm[i];
      }
      Gm.set(W.tmp);
    }
  }
  _wingForces() {
    const W = this.wing, N = W.n, WD = this.def.wing, SEC = WD.section, F = this._F;
    const rho = this._k[9], spoil = this._k[10];
    const spCd = WD.spoiler ? WD.spoiler.dCd : 0;
    let sepS = 0, stallS = 0;
    for (let i = 0;i < N; i++) {
      const rx = W.x[i], ry = W.y[i], rz = W.z[i];
      const cx = W.cx[i], cz = W.cz[i], nx = W.nx[i], ny = W.ny[i], nz = W.nz[i];
      const vz = W.lw[i] - W.wi[i];
      const vc = W.lu[i] * cx + vz * cz;
      const vn = W.lu[i] * nx + W.lv[i] * ny + vz * nz;
      const q2 = vc * vc + vn * vn;
      if (q2 < 0.001) {
        W.f[i] = 1;
        W.cl[i] = 0;
        continue;
      }
      const al = Math.atan2(-vn, vc);
      const aeff = al - W.a0[i];
      section(aeff, W.a2d, W.cmx[i], SEC.clmin, W.sep, W.kap);
      const { cl, f } = _sec;
      const cd = SEC.cd0 + SEC.k * f * sq(cl - SEC.clmd) + W.spoil[i] * spoil * spCd + (1 - f) * 1.8 * sq(Math.sin(aeff));
      const cm = SEC.cm0 - (1 - f) * 0.1 * Math.sign(aeff);
      const qS = 0.5 * rho * q2 * W.S[i];
      const sa = Math.sin(al), ca = Math.cos(al);
      const L = qS * cl, Dg = qS * cd;
      const fx = L * (sa * cx + ca * nx) - Dg * (ca * cx - sa * nx);
      const fy = L * (ca * ny) - Dg * (-sa * ny);
      const fz = L * (sa * cz + ca * nz) - Dg * (ca * cz - sa * nz);
      F[0] += fx;
      F[1] += fy;
      F[2] += fz;
      F[3] += ry * fz - rz * fy;
      F[4] += rz * fx - rx * fz + qS * W.chord[i] * cm;
      F[5] += rx * fy - ry * fx;
      sepS += (1 - f) * W.S[i];
      if (f < 0.5)
        stallS += W.S[i];
      W.f[i] = f;
      W.cl[i] = cl;
    }
    this._k[12] = sepS;
    this._k[13] = stallS;
  }
  sampleWing(alpha, out = { CL: 0, CD: 0, CDi: 0, stallFraction: 0, stalled: false }, opts = {}) {
    const W = this.wing, N = W.n, WD = this.def.wing, F = this._F;
    const V = opts.airspeed ?? 30, beta = opts.beta ?? 0, rho = opts.rho ?? 1.225;
    const hg = opts.heightAboveGround ?? Infinity;
    const ca = Math.cos(alpha), sa = Math.sin(alpha), cb = Math.cos(beta);
    const u = V * ca * cb, v = V * Math.sin(beta), w = V * sa * cb;
    this._gSave.set(W.gamma);
    const hadImage = W.hasImage;
    if (hadImage)
      (this._imgSave ??= new Float64Array(N * N)).set(W.Aimg);
    for (let i = 0;i < N; i++) {
      W.lu[i] = u;
      W.lv[i] = v;
      W.lw[i] = w;
      W.a0[i] = W.alpha0[i];
      W.cmx[i] = W.clmax[i];
    }
    W.hasImage = false;
    const K = this._k;
    if (Number.isFinite(hg)) {
      const gx = -sa, gz = ca;
      K[0] = gx;
      K[1] = 0;
      K[2] = gz;
      K[3] = -u / V;
      K[4] = -v / V;
      K[5] = -w / V;
      K[6] = hg + (WD.x * gx + WD.z * gz);
      this._buildImage();
    }
    W.gamma.fill(0);
    this._relax(20000, 0.0000000001 * V);
    F.fill(0);
    K[9] = rho;
    K[10] = 0;
    this._wingForces();
    const sepS = K[12];
    let di = 0;
    for (let i = 0;i < N; i++)
      di += W.gamma[i] * W.wi[i] * W.dy;
    const vx = u / V, vy = v / V, vz = w / V;
    const ln = Math.sqrt(vx * vx + vz * vz) || 1;
    const qS = 0.5 * rho * V * V * this.S;
    out.CL = (F[0] * vz - F[2] * vx) / ln / qS;
    out.CD = -(F[0] * vx + F[1] * vy + F[2] * vz) / qS;
    out.CDi = 2 * di / (V * V * this.S);
    out.stallFraction = sepS / this.S;
    out.stalled = K[13] >= 0.25 * this.S;
    W.gamma.set(this._gSave);
    if (hadImage)
      W.Aimg.set(this._imgSave);
    else if (W.hasImage)
      W.Aimg.fill(0);
    W.hasImage = hadImage;
    return out;
  }
  _substep(c) {
    const h = this.substep;
    const def = this.def, WD = def.wing, SEC = WD.section, CTL = def.controls, env = this.env, o = this.out;
    const pos = this.position, vel = this.velocity, qt = this.quaternion, wL = this.angularVelocity;
    const { x: qx, y: qy, z: qz, w: qw } = qt;
    const exX = 2 * (qx * qz + qw * qy), exY = 2 * (qy * qz - qw * qx), exZ = 1 - 2 * (qx * qx + qy * qy);
    const eyX = -(1 - 2 * (qy * qy + qz * qz)), eyY = -2 * (qx * qy + qw * qz), eyZ = -2 * (qx * qz - qw * qy);
    const ezX = -2 * (qx * qy - qw * qz), ezY = -(1 - 2 * (qx * qx + qz * qz)), ezZ = -2 * (qy * qz + qw * qx);
    let P = wL.z, Q = -wL.x, R = -wL.y;
    const atm = env.atmosphere(pos.y, this._atm);
    const rho = atm.rho;
    const wind = env.wind(pos, this.time, this._wind);
    const gh = env.groundHeight(pos.x, pos.z);
    const agl = pos.y - gh;
    const mass = this.mass;
    const rX = vel.x - wind.velocity.x, rY = vel.y - wind.velocity.y, rZ = vel.z - wind.velocity.z;
    const u = exX * rX + exY * rY + exZ * rZ;
    const v = eyX * rX + eyY * rY + eyZ * rZ;
    const w = ezX * rX + ezY * rY + ezZ * rZ;
    const wr = wind.rotation;
    const p = P - (exX * wr.x + exY * wr.y + exZ * wr.z);
    const q = Q - (eyX * wr.x + eyY * wr.y + eyZ * wr.z);
    const r = R - (ezX * wr.x + ezY * wr.y + ezZ * wr.z);
    const V = Math.sqrt(u * u + v * v + w * w);
    const F = this._F;
    F.fill(0);
    const throttle = clamp2(c.throttle ?? 0, 0, 1);
    let thrust = 0;
    const ENG = def.engine;
    if (ENG) {
      const sigma = rho / 1.225;
      const ua = Math.max(u, 0);
      if (throttle > 0) {
        const ts = throttle * ENG.staticThrust * sigma;
        const pe = throttle * ENG.power * (ENG.efficiency ?? 0.8) * sigma;
        const x = ua / pe, y = 1 / ts;
        thrust = 1 / Math.sqrt(Math.sqrt(x * x * x * x + y * y * y * y));
      }
      thrust -= 0.5 * rho * ua * ua * (ENG.idleDragArea ?? 0) * (1 - throttle);
      F[0] += thrust;
      F[4] += ENG.hub[1] * thrust;
    }
    const pitchIn = clamp2(c.pitch ?? 0, -1, 1);
    const de = clamp2(-pitchIn * (pitchIn > 0 ? CTL.elevUp : CTL.elevDown) - clamp2(c.trim ?? 0, -1, 1) * CTL.trim, -CTL.elevUp, CTL.elevDown) * D2R;
    const yawIn = clamp2(c.yaw ?? 0, -1, 1);
    const dr = yawIn * CTL.rudder * D2R;
    const rollIn = clamp2(c.roll ?? 0, -1, 1);
    const spoil = WD.spoiler ? clamp2(c.airbrake ?? 0, 0, 1) : 0;
    const { aileron: AIL, spoiler: SPL } = WD;
    const W = this.wing, N = W.n;
    const tick = this._tick++;
    const gx = -exY, gy = -eyY, gz = -ezY;
    const hWing = agl - (WD.x * gx + WD.z * gz);
    const mirror = hWing < 1.2 * this.span && gz > 0.3;
    const K = this._k;
    K[0] = gx;
    K[1] = gy;
    K[2] = gz;
    K[6] = agl;
    K[7] = V;
    K[8] = 2 * h;
    K[11] = mirror ? 1 : 0;
    if (V > 4) {
      K[3] = -u / V;
      K[4] = -v / V;
      K[5] = -w / V;
    } else {
      K[3] = -1;
      K[4] = 0;
      K[5] = 0;
    }
    if (mirror) {
      if ((tick & 3) === 0 || !W.hasImage)
        this._buildImage();
    } else if (W.hasImage) {
      W.Aimg.fill(0);
      W.hasImage = false;
    }
    for (let i = 0;i < N; i++) {
      const rx = W.x[i], ry = W.y[i], rz = W.z[i];
      W.lu[i] = u + q * rz - r * ry;
      W.lv[i] = v + r * rx - p * rz;
      W.lw[i] = w + p * ry - q * rx;
      const s = W.ail[i] * rollIn;
      W.a0[i] = W.alpha0[i] + (AIL ? AIL.tau * (s > 0 ? s * AIL.up : s * AIL.down) * D2R : 0) + (SPL ? W.spoil[i] * spoil * SPL.dAlpha0 * D2R : 0);
      W.cmx[i] = W.clmax[i] - (SPL ? W.spoil[i] * spoil * (SPL.dClmax ?? 0) : 0);
    }
    this._relax(3);
    K[9] = rho;
    K[10] = spoil;
    this._wingForces();
    const sepS = K[12];
    const els = this.tail;
    if ((tick & 1) === 0 && els.length)
      this._tailWake();
    for (let i = 0;i < els.length; i++) {
      const el = els[i];
      const { rx, ry, rz } = el;
      const lu = u + q * rz - r * ry - el.wake[0];
      const lv = v + r * rx - p * rz - el.wake[1];
      const lw = w + p * ry - q * rx - el.wake[2];
      const a0 = -el.elev * de + el.rud * dr;
      const { cx, cy, cz, nx: nx2, ny: ny2, nz: nz2 } = el;
      const vc = lu * cx + lv * cy + lw * cz;
      const vn = lu * nx2 + lv * ny2 + lw * nz2;
      const q2 = vc * vc + vn * vn;
      if (q2 < 0.001) {
        el.f = 1;
        el.cl = 0;
        continue;
      }
      const al = Math.atan2(-vn, vc);
      const aeff = al - a0;
      section(aeff, el.a, el.clmax, el.clmax, 0.14, el.kap);
      const { cl, f } = _sec;
      const cd = el.cd0 + el.kInd * cl * cl + (1 - f) * 1.8 * sq(Math.sin(aeff));
      const qS = 0.5 * rho * q2 * el.S;
      const sa = Math.sin(al), ca = Math.cos(al);
      const L = qS * cl, Dg = qS * cd;
      const fx = L * (sa * cx + ca * nx2) - Dg * (ca * cx - sa * nx2);
      const fy = L * (sa * cy + ca * ny2) - Dg * (ca * cy - sa * ny2);
      const fz = L * (sa * cz + ca * nz2) - Dg * (ca * cz - sa * nz2);
      F[0] += fx;
      F[1] += fy;
      F[2] += fz;
      F[3] += ry * fz - rz * fy;
      F[4] += rz * fx - rx * fz;
      F[5] += rx * fy - ry * fx;
      el.f = f;
      el.cl = cl;
    }
    const BODY = def.body, ST = this.stations;
    for (let k = 0;k < ST.length; k++) {
      const st = ST[k];
      const sv = v + r * st.x, sw = w - q * st.x;
      const fy = -0.5 * rho * sv * (0.27 * V + 0.8 * Math.abs(sv)) * st.side;
      const fz = -0.5 * rho * sw * (0.4 * V + 1 * Math.abs(sw)) * st.plan;
      F[1] += fy;
      F[2] += fz;
      F[4] -= st.x * fz;
      F[5] += st.x * fy;
    }
    if (BODY) {
      F[5] -= rho * (BODY.munkYaw ?? 0) * u * v;
      F[4] += rho * (BODY.munkPitch ?? 0) * u * w;
      F[0] -= 0.5 * rho * V * u * (BODY.cda ?? 0);
    }
    const PARTS = this.parts;
    for (let k = 0;k < PARTS.length; k++) {
      const part = PARTS[k], rx = part.r[0], ry = part.r[1], rz = part.r[2];
      const lu = u + q * rz - r * ry, lv = v + r * rx - p * rz, lw = w + p * ry - q * rx;
      const kd = -0.5 * rho * Math.sqrt(lu * lu + lv * lv + lw * lw) * part.cda;
      const fx = kd * lu, fy = kd * lv, fz = kd * lw;
      F[0] += fx;
      F[1] += fy;
      F[2] += fz;
      F[3] += ry * fz - rz * fy;
      F[4] += rz * fx - rx * fz;
      F[5] += rx * fy - ry * fx;
    }
    const aFx = F[0] - thrust, aFy = F[1], aFz = F[2];
    let cwx = 0, cwy = 0, cwz = 0, onGround = false, groundLoad = 0;
    const CONTACTS = this.contacts;
    if (agl < this.span + 5) {
      let hx = exX, hz = exZ;
      const hl = Math.sqrt(hx * hx + hz * hz) || 1;
      hx /= hl;
      hz /= hl;
      if (hl < 0.000001) {
        hx = 0;
        hz = 1;
      }
      const brake = clamp2(c.brake ?? 0, 0, 1);
      const gs = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
      const steerMax = (CTL.steer ?? 0) * (1 - 0.7 * clamp2(gs / 22, 0, 1)) * D2R;
      const wwx = exX * P + eyX * Q + ezX * R, wwy = exY * P + eyY * Q + ezY * R, wwz = exZ * P + eyZ * Q + ezZ * R;
      for (let i = 0;i < CONTACTS.length; i++) {
        const cp = CONTACTS[i];
        const rx = cp.r[0], ry = cp.r[1], rz = cp.r[2];
        const ox = exX * rx + eyX * ry + ezX * rz, oy = exY * rx + eyY * ry + ezY * rz, oz = exZ * rx + eyZ * ry + ezZ * rz;
        const px = pos.x + ox, pz = pos.z + oz;
        const pen = env.groundHeight(px, pz) - (pos.y + oy);
        this.contactLoads[i] = 0;
        if (pen <= 0)
          continue;
        const pvx = vel.x + wwy * oz - wwz * oy, pvy = vel.y + wwz * ox - wwx * oz, pvz = vel.z + wwx * oy - wwy * ox;
        let Nf = cp.k * pen - cp.c * pvy;
        if (Nf <= 0)
          continue;
        Nf = Math.min(Nf, mass * G2 * 9);
        onGround = true;
        groundLoad += Nf;
        this.contactLoads[i] = Nf;
        let fxw, fzw;
        if (cp.wheel) {
          let ux = hx, uz = hz;
          if (cp.steer) {
            const s = yawIn * steerMax * cp.steer, cs = Math.cos(s), sn = Math.sin(s);
            ux = hx * cs - hz * sn;
            uz = hx * sn + hz * cs;
          }
          const lx = -uz, lz = ux;
          const vlong = pvx * ux + pvz * uz, vlat = pvx * lx + pvz * lz;
          const bk = cp.brake ? brake : 0;
          const grip = 0.4 + 0.35 * clamp2(1 - Math.abs(vlong) / 1.5, 0, 1);
          let flong = -Nf * (0.025 + grip * bk) * sat2(vlong / 0.06);
          let flat = -Nf * 0.85 * sat2(vlat / (0.25 + 0.05 * Math.abs(vlong)));
          const fm = Math.sqrt(flong * flong + flat * flat), fmax = 0.9 * Nf;
          if (fm > fmax) {
            flong *= fmax / fm;
            flat *= fmax / fm;
          }
          fxw = ux * flong + lx * flat;
          fzw = uz * flong + lz * flat;
        } else {
          const sp = Math.sqrt(pvx * pvx + pvz * pvz);
          const mu = 0.55 * sat2(sp / 0.3);
          fxw = sp > 0.000001 ? -Nf * mu * pvx / sp : 0;
          fzw = sp > 0.000001 ? -Nf * mu * pvz / sp : 0;
        }
        cwx += fxw;
        cwy += Nf;
        cwz += fzw;
        const tx = oy * fzw - oz * Nf, ty = oz * fxw - ox * fzw, tz = ox * Nf - oy * fxw;
        F[3] += exX * tx + exY * ty + exZ * tz;
        F[4] += eyX * tx + eyY * ty + eyZ * tz;
        F[5] += ezX * tx + ezY * ty + ezZ * tz;
      }
    }
    if (onGround && this._wasAir) {
      o.touchdown = true;
      o.touchdownSpeed = -vel.y;
    }
    this._wasAir = !onGround;
    const ax = F[0] / mass, ay = F[1] / mass, az = F[2] / mass;
    vel.x += (exX * ax + eyX * ay + ezX * az + cwx / mass) * h;
    vel.y += (exY * ax + eyY * ay + ezY * az + cwy / mass - G2) * h;
    vel.z += (exZ * ax + eyZ * ay + ezZ * az + cwz / mass) * h;
    const I = def.inertia, Ixx = I.Ixx, Iyy = I.Iyy, Izz = I.Izz;
    const pd = (F[3] - (Izz - Iyy) * Q * R) / Ixx;
    const qd = (F[4] - (Ixx - Izz) * R * P) / Iyy;
    const rd = (F[5] - (Iyy - Ixx) * P * Q) / Izz;
    P += pd * h;
    Q += qd * h;
    R += rd * h;
    pos.x += vel.x * h;
    pos.y += vel.y * h;
    pos.z += vel.z * h;
    const wx = -Q, wy = -R, wz = P, hp = 0.5 * h;
    const nw = qw - hp * (qx * wx + qy * wy + qz * wz);
    const nx = qx + hp * (qw * wx + qy * wz - qz * wy);
    const ny = qy + hp * (qw * wy + qz * wx - qx * wz);
    const nz = qz + hp * (qw * wz + qx * wy - qy * wx);
    const nl = Math.sqrt(nw * nw + nx * nx + ny * ny + nz * nz);
    qt.set(nx / nl, ny / nl, nz / nl, nw / nl);
    wL.set(wx, wy, wz);
    this.time += h;
    const qdyn = 0.5 * rho * V * V;
    o.alpha = Math.atan2(w, u);
    o.beta = V > 0.5 ? Math.asin(clamp2(v / V, -1, 1)) : 0;
    o.airspeed = V;
    o.indicatedAirspeed = Math.sqrt(rho / 1.225) * Math.max(u, 0);
    if (V > 0.1) {
      const vx = u / V, vy = v / V, vz = w / V, ln = Math.sqrt(vx * vx + vz * vz) || 1;
      o.lift = (aFx * vz - aFz * vx) / ln;
      o.drag = -(aFx * vx + aFy * vy + aFz * vz);
    } else {
      o.lift = 0;
      o.drag = 0;
    }
    o.liftCoefficient = qdyn > 0.000001 ? o.lift / (qdyn * this.S) : 0;
    o.dragCoefficient = qdyn > 0.000001 ? o.drag / (qdyn * this.S) : 0;
    o.thrust = thrust;
    o.stallFraction = sepS / this.S;
    o.stalled = K[13] >= 0.25 * this.S;
    o.onGround = onGround;
    o.groundLoad = groundLoad;
    o.agl = agl;
    o.verticalSpeed = vel.y;
    o.gLoad = -az / G2;
    o.pitch = Math.asin(clamp2(exY, -1, 1));
    o.roll = Math.atan2(-eyY, -ezY);
    o.heading = Math.atan2(exX, exZ);
    o.rho = rho;
  }
}
export {
  setBoneAxisDelta,
  isaAtmosphere,
  getVolumetricNoise3DTexture,
  createWindSample,
  createFlightEnvironment,
  WindField,
  WEATHER_PRESETS,
  WEATHER_KEYS,
  VolumetricDustPass,
  VehicleWorld,
  VehicleRewindBuffer,
  VehiclePhysics,
  TrafficSystem,
  TerrainSurface,
  TRAFFIC_OBSTACLE_STRIDE,
  TRAFFIC_FLAGS,
  SignalController,
  SURFACE_PROFILES,
  SKILL_CHAIN_WINDOW,
  SIGNAL_STATE,
  RaceDirector,
  PursuitRoles,
  PURSUIT_ROLE,
  OpenWorldStage,
  OffroadVfx,
  OffroadDestructibles,
  MountController,
  LaneGraph,
  EngineAudio,
  DrivingLine,
  DRIVING_LINE_MODES,
  DESTRUCTIBLE_PROFILES,
  ChaseCamera,
  CAMERA_MODES,
  ArcadeVehicleController,
  AircraftPhysics,
  AiRacer,
  AI_DIFFICULTIES,
  AIRCRAFT_PRESETS
};
