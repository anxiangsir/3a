// GPU-instanced flipbook/streak/decal particle pool and Catmull-Rom dual-edge weapon slash ribbon.
import * as THREE from "three";

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

const FLIPBOOK_VERT = /* glsl */ `
attribute vec4 aPosSize;   // xyz = world pos, w = base size
attribute vec4 aDirMode;   // xyz = velocity/dir (mode 1) or rot/aspect (mode 0/2), w = mode (0=billboard, 1=streak, 2=flat-ground)
attribute vec4 aColor;     // linear HDR rgba
attribute vec4 aMeta;      // x = frameFloat, y = spinAngle, z = stretchY, w = alive

varying vec2 vUv0;
varying vec2 vUv1;
varying float vBlend;
varying vec4 vColor;
varying float vViewZ;

uniform vec2 uGrid;
uniform float uTotalFrames;

vec2 frameUv(float idx, vec2 uv) {
  float c = mod(idx, uGrid.x);
  float r = floor(idx / uGrid.x);
  return vec2((c + uv.x) / uGrid.x, 1.0 - (r + 1.0 - uv.y) / uGrid.y);
}

void main() {
  if (aMeta.w < 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec4(0.0);
    vUv0 = vec2(0.0);
    vUv1 = vec2(0.0);
    vBlend = 0.0;
    vViewZ = 0.0;
    return;
  }

  float mode = aDirMode.w;
  float size = aPosSize.w;
  float stretch = max(0.1, aMeta.z);
  vec3 center = aPosSize.xyz;
  vec3 worldPos;

  if (mode > 1.5) {
    float cs = cos(aMeta.y), sn = sin(aMeta.y);
    vec2 p = vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs) * size;
    worldPos = center + vec3(p.x, 0.0, p.y);
  } else if (mode > 0.5) {
    vec3 vel = aDirMode.xyz;
    float vlen = length(vel);
    vec3 fwd = vlen > 1e-4 ? vel / vlen : vec3(0.0, 1.0, 0.0);
    vec3 toCam = normalize(cameraPosition - center);
    vec3 side = cross(fwd, toCam);
    float slen = length(side);
    side = slen > 1e-4 ? side / slen : vec3(1.0, 0.0, 0.0);
    worldPos = center + side * (position.x * size) + fwd * (position.y * size * stretch);
  } else {
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    float cs = cos(aMeta.y), sn = sin(aMeta.y);
    vec2 p = vec2(position.x * cs - position.y * sn, position.x * sn + position.y * cs);
    worldPos = center + right * (p.x * size) + up * (p.y * size * stretch);
  }

  float fMax = max(0.0, uTotalFrames - 1.0);
  float ff = clamp(aMeta.x, 0.0, fMax);
  float f0 = floor(ff);
  float f1 = min(f0 + 1.0, fMax);
  vBlend = ff - f0;
  vUv0 = frameUv(f0, uv);
  vUv1 = frameUv(f1, uv);
  vColor = aColor;

  vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
  vViewZ = -mvPos.z;
  gl_Position = projectionMatrix * mvPos;
}
`;

const FLIPBOOK_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform float uLumaAlpha;
uniform float uAdditive;
#ifdef SOFT_DEPTH_FADE
uniform sampler2D uSceneDepth;
uniform vec2 uDepthRes;
uniform vec2 uCamNearFar;
uniform float uSoftRange;
float linearizeFlipDepth(float d, float nearZ, float farZ) {
  float zNdc = d * 2.0 - 1.0;
  return (2.0 * nearZ * farZ) / max(1e-5, farZ + nearZ - zNdc * (farZ - nearZ));
}
#endif

varying vec2 vUv0;
varying vec2 vUv1;
varying float vBlend;
varying vec4 vColor;
varying float vViewZ;

void main() {
  if (vColor.a <= 0.002) discard;
  float softFade = 1.0;
#ifdef SOFT_DEPTH_FADE
  float rawSceneD = texture2D(uSceneDepth, gl_FragCoord.xy / max(vec2(1.0), uDepthRes)).r;
  if (rawSceneD < 0.99999) {
    float zScene = linearizeFlipDepth(rawSceneD, uCamNearFar.x, uCamNearFar.y);
    softFade = smoothstep(0.0, max(1e-3, uSoftRange), zScene - vViewZ);
    if (softFade <= 0.002) discard;
  }
#endif
  vec4 t0 = texture2D(uMap, vUv0);
  vec4 t1 = texture2D(uMap, vUv1);
  vec4 tex = mix(t0, t1, vBlend);
  if (uAdditive > 0.5) {
    if (uLumaAlpha > 0.5) {
      vec3 rgb = tex.rgb * vColor.rgb * softFade;
      float a = clamp(vColor.a * softFade, 0.0, 1.0);
      if (max(rgb.r, max(rgb.g, rgb.b)) * a < 0.004) discard;
      gl_FragColor = vec4(rgb, a);
    } else {
      float a = clamp(tex.a * vColor.a * softFade, 0.0, 1.0);
      if (a < 0.004) discard;
      vec3 baseRgb = tex.a > 0.02 ? min(tex.rgb / max(tex.a, 0.3), vec3(1.0)) : tex.rgb;
      gl_FragColor = vec4(baseRgb * vColor.rgb * softFade, a);
    }
  } else {
    float alpha = clamp(tex.a * vColor.a * softFade, 0.0, 1.0);
    if (alpha < 0.005) discard;
    vec3 baseRgb = tex.a > 0.02 ? min(tex.rgb / max(tex.a, 0.25), vec3(1.0)) : tex.rgb;
    gl_FragColor = vec4(baseRgb * vColor.rgb, alpha);
  }
}
`;

/**
 * Single-draw-call GPU `InstancedMesh` particle pool supporting sub-frame flipbook UV blending (`cols × rows`),
 * camera billboards (`mode = 0`), velocity-aligned spark streaks (`mode = 1`), and flat ground decals (`mode = 2`).
 */
export class FlipbookPool {
  constructor(scene, texture, {
    cols = 1,
    rows = 1,
    maxCount = 64,
    additive = true,
    lumaAlpha = false,
    renderOrder = 10,
    groundHeight = null,
    rng = Math.random,
  } = {}) {
    this.cols = cols;
    this.rows = rows;
    this.maxCount = maxCount;
    this.groundHeight = groundHeight;
    this.rng = rng;
    this.cursor = 0;
    this.particles = [];

    const geo = new THREE.PlaneGeometry(1, 1);
    this.posSize = new Float32Array(maxCount * 4);
    this.dirMode = new Float32Array(maxCount * 4);
    this.colorArr = new Float32Array(maxCount * 4);
    this.meta = new Float32Array(maxCount * 4);
    this.posSizeAttr = new THREE.InstancedBufferAttribute(this.posSize, 4).setUsage(THREE.DynamicDrawUsage);
    this.dirModeAttr = new THREE.InstancedBufferAttribute(this.dirMode, 4).setUsage(THREE.DynamicDrawUsage);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.colorArr, 4).setUsage(THREE.DynamicDrawUsage);
    this.metaAttr = new THREE.InstancedBufferAttribute(this.meta, 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("aPosSize", this.posSizeAttr);
    geo.setAttribute("aDirMode", this.dirModeAttr);
    geo.setAttribute("aColor", this.colorAttr);
    geo.setAttribute("aMeta", this.metaAttr);

    const mat = new THREE.ShaderMaterial({
      vertexShader: FLIPBOOK_VERT,
      fragmentShader: FLIPBOOK_FRAG,
      uniforms: {
        uMap: { value: texture },
        uGrid: { value: new THREE.Vector2(cols, rows) },
        uTotalFrames: { value: cols * rows },
        uLumaAlpha: { value: lumaAlpha ? 1 : 0 },
        uAdditive: { value: additive ? 1 : 0 },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });

    this.mesh = new THREE.InstancedMesh(geo, mat, maxCount);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    const id = new THREE.Matrix4();
    for (let i = 0; i < maxCount; i++) {
      this.mesh.setMatrixAt(i, id);
      this.particles.push({
        alive: false, age: 0, life: 1,
        px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0,
        gravity: 0, drag: 0, bounce: false,
        size0: 1, size1: 1, stretch: 1, rot: 0, spin: 0, mode: 0,
        r0: 1, g0: 1, b0: 1, r1: 1, g1: 1, b1: 1,
        hdr: 1, alpha: 1, fadeIn: 0.1, fadeOut: 0.35,
        frameStart: 0, frameEnd: cols * rows - 1,
      });
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.visible = false;
    if (scene) scene.add(this.mesh);
  }

  spawn(o) {
    let idx = -1;
    for (let k = 0; k < this.maxCount; k++) {
      const i = (this.cursor + k) % this.maxCount;
      if (!this.particles[i].alive) { idx = i; break; }
    }
    if (idx < 0) idx = this.cursor;
    this.cursor = (idx + 1) % this.maxCount;
    const p = this.particles[idx];
    p.alive = true;
    p.age = 0;
    p.life = Math.max(0.02, o.life);
    p.px = o.pos[0]; p.py = o.pos[1]; p.pz = o.pos[2];
    p.vx = o.vel?.[0] ?? 0; p.vy = o.vel?.[1] ?? 0; p.vz = o.vel?.[2] ?? 0;
    p.gravity = o.gravity ?? 0;
    p.drag = o.drag ?? 0;
    p.bounce = !!o.bounce;
    p.size0 = o.size0;
    p.size1 = o.size1 ?? o.size0;
    p.stretch = o.stretch ?? 1;
    p.rot = o.rot ?? this.rng() * Math.PI * 2;
    p.spin = o.spin ?? 0;
    p.mode = o.mode ?? 0;
    [p.r0, p.g0, p.b0] = o.color0;
    const c1 = o.color1 ?? o.color0;
    [p.r1, p.g1, p.b1] = c1;
    p.hdr = o.hdr ?? 1;
    p.alpha = o.alpha ?? 1;
    p.fadeIn = o.fadeIn ?? 0.08;
    p.fadeOut = o.fadeOut ?? 0.4;
    p.frameStart = o.frameStart ?? 0;
    p.frameEnd = o.frameEnd ?? (this.cols * this.rows - 1);
    return p;
  }

  clear() {
    for (let i = 0; i < this.maxCount; i++) {
      this.particles[i].alive = false;
      this.meta[i * 4 + 3] = 0;
    }
    this.mesh.visible = false;
    this.metaAttr.needsUpdate = true;
  }

  update(dt) {
    let anyAlive = false;
    const gh = this.groundHeight;
    for (let i = 0; i < this.maxCount; i++) {
      const p = this.particles[i];
      const o = i * 4;
      if (!p.alive) {
        this.meta[o + 3] = 0;
        continue;
      }
      p.age += dt;
      if (p.age >= p.life) {
        p.alive = false;
        this.meta[o + 3] = 0;
        continue;
      }
      anyAlive = true;
      const u = p.age / p.life;
      if (p.drag > 0) {
        const damp = Math.exp(-p.drag * dt);
        p.vx *= damp; p.vy *= damp; p.vz *= damp;
      }
      p.vy -= p.gravity * dt;
      p.px += p.vx * dt;
      p.py += p.vy * dt;
      p.pz += p.vz * dt;
      if (p.bounce && gh && p.vy < 0) {
        const gy = gh(p.px, p.pz) + 0.03;
        if (p.py < gy) {
          p.py = gy;
          p.vy = -p.vy * 0.36;
          p.vx *= 0.62;
          p.vz *= 0.62;
          p.spin *= 0.5;
        }
      }
      p.rot += p.spin * dt;

      const size = p.size0 + (p.size1 - p.size0) * (1 - (1 - u) * (1 - u));
      const inA = p.fadeIn > 0 ? clamp(u / p.fadeIn, 0, 1) : 1;
      const outA = p.fadeOut > 0 ? clamp((1 - u) / p.fadeOut, 0, 1) : 1;
      const alpha = p.alpha * inA * outA;

      this.posSize[o] = p.px;
      this.posSize[o + 1] = p.py;
      this.posSize[o + 2] = p.pz;
      this.posSize[o + 3] = size;

      this.dirMode[o] = p.vx;
      this.dirMode[o + 1] = p.vy;
      this.dirMode[o + 2] = p.vz;
      this.dirMode[o + 3] = p.mode;

      this.colorArr[o] = (p.r0 + (p.r1 - p.r0) * u) * p.hdr;
      this.colorArr[o + 1] = (p.g0 + (p.g1 - p.g0) * u) * p.hdr;
      this.colorArr[o + 2] = (p.b0 + (p.b1 - p.b0) * u) * p.hdr;
      this.colorArr[o + 3] = alpha;

      this.meta[o] = p.frameStart + (p.frameEnd - p.frameStart) * u;
      this.meta[o + 1] = p.rot;
      this.meta[o + 2] = p.stretch;
      this.meta[o + 3] = 1;
    }
    this.mesh.visible = anyAlive;
    if (anyAlive) {
      this.posSizeAttr.needsUpdate = true;
      this.dirModeAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
      this.metaAttr.needsUpdate = true;
    }
    return anyAlive;
  }

  /** Enables or updates hardware DepthTexture soft-particle intersection fading. */
  setDepthFade(depthTexture, camera, { width = 1280, height = 720, fadeRange = 0.35 } = {}) {
    const mat = this.mesh.material;
    mat.defines = mat.defines || {};
    if (!depthTexture || !camera) {
      if (mat.defines.SOFT_DEPTH_FADE) {
        delete mat.defines.SOFT_DEPTH_FADE;
        mat.needsUpdate = true;
      }
      return this;
    }
    const u = mat.uniforms;
    if (!u.uSceneDepth) {
      u.uSceneDepth = { value: depthTexture };
      u.uDepthRes = { value: new THREE.Vector2(width, height) };
      u.uCamNearFar = { value: new THREE.Vector2(camera.near, camera.far) };
      u.uSoftRange = { value: fadeRange };
    } else {
      u.uSceneDepth.value = depthTexture;
      u.uDepthRes.value.set(width, height);
      u.uCamNearFar.value.set(camera.near, camera.far);
      u.uSoftRange.value = fadeRange;
    }
    if (!mat.defines.SOFT_DEPTH_FADE) {
      mat.defines.SOFT_DEPTH_FADE = 1;
      mat.needsUpdate = true;
    }
    return this;
  }
}

const RIBBON_VERT = /* glsl */ `
attribute float aAge;
varying vec2 vUv;
varying float vAge;
void main() {
  vUv = uv;
  vAge = aAge;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const RIBBON_FRAG = /* glsl */ `
uniform sampler2D uGradMap;
uniform sampler2D uWispMap;
uniform vec3 uColorCore;
uniform vec3 uColorEdge;
uniform float uOpacity;
uniform float uTime;
uniform float uWispWeight;

varying vec2 vUv;
varying float vAge;

void main() {
  float lifeFade = pow(clamp(1.0 - vAge, 0.0, 1.0), 1.45);
  float headSoft = smoothstep(0.0, 0.08, vUv.x);
  float tailSoft = smoothstep(1.0, 0.25, vUv.x);
  float edgeMask = smoothstep(0.0, 0.24, vUv.y) * smoothstep(1.0, 0.86, vUv.y);

  vec4 grad = texture2D(uGradMap, vec2(vUv.x, vUv.y));
  vec4 wisp = texture2D(uWispMap, vec2(vUv.x * 1.6 - uTime * 2.2, vUv.y));
  float mask = mix(grad.a, grad.a * (0.45 + 0.95 * wisp.a), uWispWeight);

  float tipBoost = smoothstep(0.35, 0.96, vUv.y);
  vec3 col = mix(uColorEdge, uColorCore, tipBoost * (1.0 - vUv.x * 0.65));
  float a = clamp(mask * edgeMask * headSoft * tailSoft * lifeFade * uOpacity, 0.0, 1.0);
  if (a < 0.004) discard;
  gl_FragColor = vec4(col, a);
}
`;

/**
 * Dynamic Catmull-Rom subdivided `[base, tip]` weapon slash ribbon with dual gradient + scrolling wisp textures.
 */
export class BladeRibbon {
  constructor(scene, gradTex, wispTex, {
    maxSamples = 18,
    lifetime = 0.28,
    coreColor = new THREE.Color(2.4, 2.55, 2.9),
    edgeColor = new THREE.Color(0.85, 0.92, 1.05),
    wispWeight = 0.72,
    renderOrder = 12,
    subdiv = 3,
  } = {}) {
    this.maxSamples = maxSamples;
    this.lifetime = lifetime;
    this.subdiv = subdiv;
    this.samples = [];
    this.maxSub = (maxSamples - 1) * subdiv + 1;
    this._tmpB = new THREE.Vector3();
    this._tmpT = new THREE.Vector3();

    const vertCount = this.maxSub * 2;
    this.positions = new Float32Array(vertCount * 3);
    this.uvs = new Float32Array(vertCount * 2);
    this.ages = new Float32Array(vertCount);
    const indices = [];
    for (let i = 0; i < this.maxSub - 1; i++) {
      const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
      indices.push(a, b, c, b, d, c);
    }

    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage);
    this.uvAttr = new THREE.BufferAttribute(this.uvs, 2).setUsage(THREE.DynamicDrawUsage);
    this.ageAttr = new THREE.BufferAttribute(this.ages, 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute("position", this.posAttr);
    geo.setAttribute("uv", this.uvAttr);
    geo.setAttribute("aAge", this.ageAttr);
    geo.setIndex(indices);
    geo.setDrawRange(0, 0);

    this.mat = new THREE.ShaderMaterial({
      vertexShader: RIBBON_VERT,
      fragmentShader: RIBBON_FRAG,
      uniforms: {
        uGradMap: { value: gradTex },
        uWispMap: { value: wispTex || gradTex },
        uColorCore: { value: coreColor.clone ? coreColor.clone() : new THREE.Color(...coreColor) },
        uColorEdge: { value: edgeColor.clone ? edgeColor.clone() : new THREE.Color(...edgeColor) },
        uOpacity: { value: 1.0 },
        uTime: { value: 0 },
        uWispWeight: { value: wispWeight },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    if (scene) scene.add(this.mesh);
  }

  clear() {
    this.samples.length = 0;
    this.mesh.geometry.setDrawRange(0, 0);
  }

  _catmull(p0, p1, p2, p3, t, out) {
    const t2 = t * t, t3 = t2 * t;
    out.set(
      0.5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
      0.5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
      0.5 * (2 * p1.z + (-p0.z + p2.z) * t + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3),
    );
    return out;
  }

  update(dt, time, emit, base = null, tip = null, opacity = 1, lifetimeOverride = null) {
    const life = lifetimeOverride ?? this.lifetime;
    this.mat.uniforms.uTime.value = time;
    this.mat.uniforms.uOpacity.value = opacity;

    for (let i = this.samples.length - 1; i >= 0; i--) {
      this.samples[i].age += dt;
      if (this.samples[i].age >= life) this.samples.splice(i, 1);
    }

    if (emit && base && tip) {
      const bx = Array.isArray(base) ? base[0] : base.x;
      const by = Array.isArray(base) ? base[1] : base.y;
      const bz = Array.isArray(base) ? base[2] : base.z;
      const tx = Array.isArray(tip) ? tip[0] : tip.x;
      const ty = Array.isArray(tip) ? tip[1] : tip.y;
      const tz = Array.isArray(tip) ? tip[2] : tip.z;
      const head = this.samples[0];
      const moved = !head
        || (head.tip.x - tx) ** 2 + (head.tip.y - ty) ** 2 + (head.tip.z - tz) ** 2 > 0.0025
        || (head.base.x - bx) ** 2 + (head.base.y - by) ** 2 + (head.base.z - bz) ** 2 > 0.0025;
      if (moved) {
        this.samples.unshift({
          base: new THREE.Vector3(bx, by, bz),
          tip: new THREE.Vector3(tx, ty, tz),
          age: 0,
        });
        if (this.samples.length > this.maxSamples) this.samples.pop();
      }
    }

    const n = this.samples.length;
    if (n < 2) {
      this.mesh.geometry.setDrawRange(0, 0);
      this.mesh.visible = false;
      return;
    }
    this.mesh.visible = true;

    const subdiv = this.subdiv;
    const totalPts = Math.min(this.maxSub, (n - 1) * subdiv + 1);
    const tmpB = this._tmpB;
    const tmpT = this._tmpT;
    let idx = 0;

    for (let seg = 0; seg < n - 1 && idx < totalPts; seg++) {
      const s0 = this.samples[Math.max(0, seg - 1)];
      const s1 = this.samples[seg];
      const s2 = this.samples[seg + 1];
      const s3 = this.samples[Math.min(n - 1, seg + 2)];
      const steps = seg === n - 2 ? subdiv : subdiv - 1;
      for (let k = 0; k <= steps && idx < totalPts; k++) {
        const u = k / subdiv;
        this._catmull(s0.base, s1.base, s2.base, s3.base, u, tmpB);
        this._catmull(s0.tip, s1.tip, s2.tip, s3.tip, u, tmpT);
        const ageNorm = clamp((s1.age + (s2.age - s1.age) * u) / life, 0, 1);
        const uCoord = idx / Math.max(1, totalPts - 1);

        const v0 = idx * 2, v1 = v0 + 1;
        this.positions[v0 * 3] = tmpB.x; this.positions[v0 * 3 + 1] = tmpB.y; this.positions[v0 * 3 + 2] = tmpB.z;
        this.positions[v1 * 3] = tmpT.x; this.positions[v1 * 3 + 1] = tmpT.y; this.positions[v1 * 3 + 2] = tmpT.z;
        this.uvs[v0 * 2] = uCoord; this.uvs[v0 * 2 + 1] = 0;
        this.uvs[v1 * 2] = uCoord; this.uvs[v1 * 2 + 1] = 1;
        this.ages[v0] = ageNorm;
        this.ages[v1] = ageNorm;
        idx++;
      }
    }

    this.posAttr.needsUpdate = true;
    this.uvAttr.needsUpdate = true;
    this.ageAttr.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, Math.max(0, (idx - 1) * 6));
  }
}
