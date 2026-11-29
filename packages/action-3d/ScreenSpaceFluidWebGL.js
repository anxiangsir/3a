// Raw WebGL2 Screen-Space Fluid Surface Renderer (SSFR — van der Laan, Green & Sainz, I3D 2009):
//   - Written directly on raw WebGL2 (`#version 300 es`, `gl_FragDepth`, `R32F`/`RGBA16F` FBOs, VAO instancing, `texelFetch`)
//   - Pass 1: Instanced analytical ray-sphere intersection writing exact view-space depth (`R32F`) + `gl_FragDepth`
//   - Pass 2: Half-resolution additive Beer-Lambert optical thickness & whitecap foam accumulation (`RGBA16F`)
//   - Pass 3A/3B: Separable perspective-scaled narrow-range bilateral depth smoothing (preserves sharp wave silhouettes)
//   - Pass 4: One-sided silhouette-safe normal reconstruction + Schlick Fresnel + Beer-Lambert absorption + hardware `gl_FragDepth`
//     occlusion against Three.js rigid bodies & arena geometry.
import * as THREE from "three";

const NO_RENDER_OPTS = Object.freeze({});

const QUAD_VERT_300 = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec4 aParticle; // xyz = world pos, w = foam [0..1]

uniform mat4 uViewMatrix;
uniform mat4 uProjMatrix;
uniform float uRadius;

out vec2 vQuadUv;
out vec3 vViewPos;
out float vFoam;

void main() {
  vQuadUv = aCorner;
  vFoam = aParticle.w;
  vec4 vp = uViewMatrix * vec4(aParticle.xyz, 1.0);
  vViewPos = vp.xyz;
  vec4 cornerView = vec4(vp.xy + aCorner * uRadius, vp.z, 1.0);
  gl_Position = uProjMatrix * cornerView;
}
`;

const DEPTH_FRAG_300 = /* glsl */ `#version 300 es
precision highp float;

in vec2 vQuadUv;
in vec3 vViewPos;

uniform mat4 uProjMatrix;
uniform float uRadius;

out float outLinearDepth;

void main() {
  float r2 = dot(vQuadUv, vQuadUv);
  if (r2 > 1.0) discard;
  float nz = sqrt(1.0 - r2);
  vec3 hitView = vViewPos + vec3(vQuadUv * uRadius, nz * uRadius);
  vec4 clip = uProjMatrix * vec4(hitView, 1.0);
  float ndcZ = clip.z / clip.w;
  gl_FragDepth = ndcZ * 0.5 + 0.5;
  outLinearDepth = -hitView.z;
}
`;

const THICK_FRAG_300 = /* glsl */ `#version 300 es
precision highp float;

in vec2 vQuadUv;
in float vFoam;

uniform float uRadius;

out vec4 outThickFoam;

void main() {
  float r2 = dot(vQuadUv, vQuadUv);
  if (r2 > 1.0) discard;
  float chord = 2.0 * uRadius * sqrt(1.0 - r2);
  float w = 1.0 - r2;
  outThickFoam = vec4(chord * 0.65, vFoam * w * 0.45, w, 1.0);
}
`;

const FULLSCREEN_VERT_300 = /* glsl */ `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const BILATERAL_FRAG_300 = /* glsl */ `#version 300 es
precision highp float;

uniform sampler2D uDepthTex;
uniform ivec2 uTexSize;
uniform ivec2 uAxis;
uniform float uFilterRadius;
uniform float uSigmaDepth;

out float outSmoothDepth;

void main() {
  ivec2 coord = ivec2(gl_FragCoord.xy);
  float centerZ = texelFetch(uDepthTex, coord, 0).r;
  if (centerZ <= 0.0 || centerZ > 1e4) {
    outSmoothDepth = 0.0;
    return;
  }

  int rad = clamp(int(uFilterRadius / max(0.6, centerZ * 0.22)), 2, 14);
  float sigmaS = max(1.5, float(rad) * 0.55);
  float twoSigmaS2 = 2.0 * sigmaS * sigmaS;
  float twoSigmaR2 = 2.0 * uSigmaDepth * uSigmaDepth;

  float sumZ = centerZ;
  float sumW = 1.0;

  for (int k = 1; k <= 14; k++) {
    if (k > rad) break;
    ivec2 cPos = clamp(coord + uAxis * k, ivec2(0), uTexSize - ivec2(1));
    ivec2 cNeg = clamp(coord - uAxis * k, ivec2(0), uTexSize - ivec2(1));
    float wSpatial = exp(-float(k * k) / twoSigmaS2);

    float zP = texelFetch(uDepthTex, cPos, 0).r;
    if (zP > 0.0 && zP < 1e4) {
      float dz = zP - centerZ;
      float w = wSpatial * exp(-(dz * dz) / twoSigmaR2);
      sumZ += zP * w;
      sumW += w;
    }

    float zN = texelFetch(uDepthTex, cNeg, 0).r;
    if (zN > 0.0 && zN < 1e4) {
      float dz = zN - centerZ;
      float w = wSpatial * exp(-(dz * dz) / twoSigmaR2);
      sumZ += zN * w;
      sumW += w;
    }
  }

  outSmoothDepth = sumZ / sumW;
}
`;

const COMPOSITE_FRAG_300 = /* glsl */ `#version 300 es
precision highp float;

in vec2 vUv;

uniform sampler2D uSmoothDepth;
uniform sampler2D uThickTex;
uniform sampler2D uSceneColor;
uniform int uHasSceneColor;
uniform ivec2 uTexSize;
uniform mat4 uProjMatrix;
uniform mat4 uInvViewMatrix;
uniform vec2 uInvProjScale; // (1 / P[0][0], 1 / P[1][1])
uniform vec3 uAbsorption;
uniform vec3 uDeepColor;
uniform vec3 uShallowColor;
uniform vec3 uFoamColor;
uniform vec3 uLightDirWorld;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform float uRefractionStrength;

out vec4 outFragColor;

vec3 reconstructViewPos(vec2 uv, float linZ) {
  vec2 ndc = uv * 2.0 - 1.0;
  return vec3(ndc * uInvProjScale * linZ, -linZ);
}

void main() {
  ivec2 coord = clamp(ivec2(vUv * vec2(uTexSize)), ivec2(0), uTexSize - ivec2(1));
  float zC = texelFetch(uSmoothDepth, coord, 0).r;
  if (zC <= 0.0 || zC > 1e4) discard;

  vec2 invSize = 1.0 / vec2(uTexSize);
  vec3 pC = reconstructViewPos(vUv, zC);

  // One-sided silhouette-preserving finite differences so depth edges never create dark ring artifacts!
  float zL = texelFetch(uSmoothDepth, max(coord - ivec2(1, 0), ivec2(0)), 0).r;
  float zR = texelFetch(uSmoothDepth, min(coord + ivec2(1, 0), uTexSize - ivec2(1)), 0).r;
  float zD = texelFetch(uSmoothDepth, max(coord - ivec2(0, 1), ivec2(0)), 0).r;
  float zU = texelFetch(uSmoothDepth, min(coord + ivec2(0, 1), uTexSize - ivec2(1)), 0).r;

  vec3 ddx = (zR > 0.0 && (zL <= 0.0 || abs(zR - zC) < abs(zC - zL)))
    ? reconstructViewPos(vUv + vec2(invSize.x, 0.0), zR) - pC
    : pC - reconstructViewPos(vUv - vec2(invSize.x, 0.0), zL > 0.0 ? zL : zC);

  vec3 ddy = (zU > 0.0 && (zD <= 0.0 || abs(zU - zC) < abs(zC - zD)))
    ? reconstructViewPos(vUv + vec2(0.0, invSize.y), zU) - pC
    : pC - reconstructViewPos(vUv - vec2(0.0, invSize.y), zD > 0.0 ? zD : zC);

  vec3 nView = normalize(cross(ddx, ddy));
  if (nView.z < 0.0) nView = -nView;
  vec3 nWorld = normalize(mat3(uInvViewMatrix) * nView);
  vec3 vDirView = normalize(-pC);
  vec3 vDirWorld = normalize(mat3(uInvViewMatrix) * vDirView);

  vec4 tf = texture(uThickTex, vUv);
  float thickness = max(0.04, tf.r);
  float foamFactor = clamp(tf.g / max(1.0, tf.b * 0.65), 0.0, 1.0);

  // Beer-Lambert wavelength absorption + in-scattering body color
  vec3 transmittance = exp(-uAbsorption * thickness);
  vec3 scatterBody = mix(uDeepColor, uShallowColor, exp(-thickness * 0.85));

  vec3 refractedBg;
  if (uHasSceneColor == 1) {
    vec2 refractUv = clamp(vUv - nView.xy * clamp(thickness * uRefractionStrength, 0.0, 0.055), vec2(0.002), vec2(0.998));
    refractedBg = texture(uSceneColor, refractUv).rgb;
  } else {
    refractedBg = uShallowColor * 0.55;
  }
  vec3 fluidBody = refractedBg * transmittance + scatterBody * (1.0 - transmittance);

  // Schlick Fresnel + Sky dome reflection + GGX/Blinn sun highlight
  float NdotV = clamp(dot(nView, vDirView), 0.0, 1.0);
  float fresnel = 0.028 + 0.972 * pow(1.0 - NdotV, 5.0);
  vec3 reflDir = reflect(-vDirWorld, nWorld);
  vec3 skyRefl = mix(uSkyHorizon, uSkyZenith, clamp(reflDir.y * 0.75 + 0.25, 0.0, 1.0));

  vec3 L = normalize(uLightDirWorld);
  vec3 H = normalize(L + vDirWorld);
  float spec = pow(max(dot(nWorld, H), 0.0), 140.0) * 2.2 + pow(max(dot(nWorld, H), 0.0), 22.0) * 0.22;
  float subWrap = clamp(dot(nWorld, L) * 0.5 + 0.5, 0.0, 1.0);

  vec3 color = mix(fluidBody * (0.68 + 0.38 * subWrap), skyRefl, fresnel * 0.86) + vec3(1.0, 0.97, 0.90) * spec;

  // Turbulent crest foam & aerated spray
  float foamCrest = smoothstep(0.18, 0.82, foamFactor + (1.0 - nWorld.y) * 0.22 * smoothstep(0.08, 0.35, foamFactor));
  color = mix(color, uFoamColor * (0.75 + 0.35 * subWrap), foamCrest * 0.88);

  // Write exact smoothed hardware depth so floating crates & tank walls occlude/intersect the liquid surface cleanly!
  vec4 clip = uProjMatrix * vec4(pC, 1.0);
  gl_FragDepth = (clip.z / clip.w) * 0.5 + 0.5;

  float alpha = uHasSceneColor == 1 ? 1.0 : clamp(1.0 - dot(transmittance, vec3(0.333)) * 0.55 + fresnel + foamCrest, 0.42, 0.97);
  outFragColor = vec4(color, alpha);
}
`;

function compileProgram(gl, vsSrc, fsSrc) {
  const compile = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`[ScreenSpaceFluidWebGL] Shader compile error: ${log}`);
    }
    return sh;
  };
  const vs = compile(gl.VERTEX_SHADER, vsSrc);
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`[ScreenSpaceFluidWebGL] Program link error: ${log}`);
  }
  return prog;
}

export class ScreenSpaceFluidRenderer {
  constructor(renderer, {
    maxParticles = 8192,
    particleRadius = 0.28,
    filterRadius = 9.0,
    sigmaDepth = 0.22,
    bilateralPasses = 2,
    resolutionScale = 1.0,
    preset = "water", // "water" | "blood"
    absorption = null,
    deepColor = null,
    shallowColor = null,
    foamColor = null,
    lightDir = [0.45, 0.82, 0.35],
    skyZenith = [0.08, 0.16, 0.32],
    skyHorizon = [0.36, 0.48, 0.65],
    refractionStrength = 0.028,
  } = {}) {
    this.renderer = renderer;
    const gl = renderer.getContext();
    this.gl = gl;
    this.isWebGL2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;
    this.hasFloatBuffer = !!gl.getExtension("EXT_color_buffer_float");

    this.maxParticles = maxParticles;
    this.particleRadius = particleRadius;
    this.filterRadius = filterRadius;
    this.sigmaDepth = sigmaDepth;
    this.bilateralPasses = Math.max(1, bilateralPasses | 0);
    this.resolutionScale = Math.min(1, Math.max(0.5, resolutionScale));
    this.refractionStrength = refractionStrength;

    const isBlood = preset === "blood";
    this.absorption = absorption || (isBlood ? [3.6, 13.5, 17.5] : [0.48, 0.13, 0.05]);
    this.deepColor = deepColor || (isBlood ? [0.09, 0.008, 0.006] : [0.025, 0.14, 0.28]);
    this.shallowColor = shallowColor || (isBlood ? [0.36, 0.022, 0.016] : [0.09, 0.46, 0.64]);
    this.foamColor = foamColor || (isBlood ? [0.68, 0.16, 0.12] : [0.94, 0.98, 1.0]);
    this.lightDir = [...lightDir];
    this.skyZenith = [...skyZenith];
    this.skyHorizon = [...skyHorizon];

    this._particleData = new Float32Array(maxParticles * 4);
    this._invView = new THREE.Matrix4();
    this._bufSize = new THREE.Vector2();
    this.width = 0;
    this.height = 0;
    this.supported = false;

    if (this.isWebGL2 && this.hasFloatBuffer) {
      this._initGlResources();
    }
  }

  _initGlResources() {
    const gl = this.gl;
    this.progDepth = compileProgram(gl, QUAD_VERT_300, DEPTH_FRAG_300);
    this.progThick = compileProgram(gl, QUAD_VERT_300, THICK_FRAG_300);
    this.progBilateral = compileProgram(gl, FULLSCREEN_VERT_300, BILATERAL_FRAG_300);
    this.progComposite = compileProgram(gl, FULLSCREEN_VERT_300, COMPOSITE_FRAG_300);

    // Quad VAO + instanced particle VBO
    this.quadVao = gl.createVertexArray();
    gl.bindVertexArray(this.quadVao);

    this.quadVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.instanceVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this._particleData.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(1, 1);

    // Empty VAO for `gl_VertexID` fullscreen triangle passes
    this.fsVao = gl.createVertexArray();
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);

    this.depthFboA = null;
    this.depthFboB = null;
    this.thickFbo = null;
    this.sceneCopyTex = null;
    this.supported = true;
  }

  _createFbo(w, h, internalFormat, format, type, withDepthRbo, filter) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);

    let depthRbo = null;
    if (withDepthRbo) {
      depthRbo = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, depthRbo);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRbo);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    }

    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    if (!ok) {
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(tex);
      if (depthRbo) gl.deleteRenderbuffer(depthRbo);
      return null;
    }
    return { fbo, tex, depthRbo, width: w, height: h };
  }

  _deleteFbo(obj) {
    if (!obj) return;
    const gl = this.gl;
    gl.deleteFramebuffer(obj.fbo);
    gl.deleteTexture(obj.tex);
    if (obj.depthRbo) gl.deleteRenderbuffer(obj.depthRbo);
  }

  _ensureTargets(fullW, fullH) {
    const w = Math.max(16, Math.round(fullW * this.resolutionScale));
    const h = Math.max(16, Math.round(fullH * this.resolutionScale));
    if (w === this.width && h === this.height && this.depthFboA) return true;

    const gl = this.gl;
    this._deleteFbo(this.depthFboA);
    this._deleteFbo(this.depthFboB);
    this._deleteFbo(this.thickFbo);
    if (this.sceneCopyTex) gl.deleteTexture(this.sceneCopyTex);

    this.depthFboA = this._createFbo(w, h, gl.R32F, gl.RED, gl.FLOAT, true, gl.NEAREST);
    this.depthFboB = this._createFbo(w, h, gl.R32F, gl.RED, gl.FLOAT, false, gl.NEAREST);
    const hw = Math.max(8, w >> 1), hh = Math.max(8, h >> 1);
    const hasLinearHalf = !!gl.getExtension("OES_texture_float_linear");
    this.thickFbo = this._createFbo(hw, hh, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, false, hasLinearHalf ? gl.LINEAR : gl.NEAREST);

    // Full-resolution scene color copy texture for realistic underwater normal refraction!
    this.sceneCopyTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.sceneCopyTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, fullW, fullH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);

    this.width = w;
    this.height = h;
    this.fullWidth = fullW;
    this.fullHeight = fullH;

    if (!this.depthFboA || !this.depthFboB || !this.thickFbo) {
      this.supported = false;
      return false;
    }
    return true;
  }

  /**
   * Uploads fluid particles and renders the smooth screen-space liquid surface directly over the current Three.js
   * framebuffer. Accepts a `FlipFluid` (interleaved `positions`, time-synchronised via `getRenderPositions()` for
   * ST-FLIP, per-particle `foam`) or a plain `{ count | particleCount, px, py, pz, foam? }` structure-of-arrays.
   */
  render(fluid, camera, { captureRefraction = true } = NO_RENDER_OPTS) {
    if (!this.supported || !fluid) return false;
    const count = Math.min(fluid.count ?? fluid.particleCount ?? 0, this.maxParticles);
    if (count <= 0) return false;

    const gl = this.gl;
    this.renderer.getDrawingBufferSize(this._bufSize);
    const fullW = this._bufSize.x | 0;
    const fullH = this._bufSize.y | 0;
    if (fullW <= 0 || fullH <= 0 || !this._ensureTargets(fullW, fullH)) return false;

    // Save currently bound destination FBO (null = default canvas, or Three.js RenderTarget)
    const dstFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const msaaSamples = dstFbo === null ? (gl.getParameter(gl.SAMPLES) || 0) : 0;

    // Optional underwater refraction background grab (works whenever destination FBO is non-MSAA)
    let hasSceneCopy = 0;
    if (captureRefraction && msaaSamples === 0) {
      gl.bindTexture(gl.TEXTURE_2D, this.sceneCopyTex);
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, fullW, fullH);
      gl.bindTexture(gl.TEXTURE_2D, null);
      hasSceneCopy = 1;
    }

    // Pack `[px, py, pz, foam]` into the contiguous upload buffer.
    const buf = this._particleData;
    const fm = fluid.foam;
    if (fluid.positions) {
      const pos = typeof fluid.getRenderPositions === "function" ? fluid.getRenderPositions() : fluid.positions;
      for (let i = 0; i < count; i++) {
        const o = i * 4, s = i * 3;
        buf[o] = pos[s];
        buf[o + 1] = pos[s + 1];
        buf[o + 2] = pos[s + 2];
        buf[o + 3] = fm ? fm[i] : 0;
      }
    } else {
      const px = fluid.px, py = fluid.py, pz = fluid.pz;
      for (let i = 0; i < count; i++) {
        const o = i * 4;
        buf[o] = px[i];
        buf[o + 1] = py[i];
        buf[o + 2] = pz[i];
        buf[o + 3] = fm ? fm[i] : 0;
      }
    }

    camera.updateMatrixWorld();
    const viewElements = camera.matrixWorldInverse.elements;
    const projElements = camera.projectionMatrix.elements;
    this._invView.copy(camera.matrixWorld);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, buf, 0, count * 4);

    // ---- PASS 1: Sphere Eye-Space Depth (`R32F` + hardware `gl_FragDepth`) ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.depthFboA.fbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.clearColor(0, 0, 0, 0);
    gl.clearDepth(1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.useProgram(this.progDepth);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.progDepth, "uViewMatrix"), false, viewElements);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.progDepth, "uProjMatrix"), false, projElements);
    gl.uniform1f(gl.getUniformLocation(this.progDepth, "uRadius"), this.particleRadius);

    gl.bindVertexArray(this.quadVao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);

    // ---- PASS 2: Half-Resolution Additive Optical Thickness + Foam ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.thickFbo.fbo);
    gl.viewport(0, 0, this.thickFbo.width, this.thickFbo.height);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.progThick);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.progThick, "uViewMatrix"), false, viewElements);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.progThick, "uProjMatrix"), false, projElements);
    gl.uniform1f(gl.getUniformLocation(this.progThick, "uRadius"), this.particleRadius * 1.2);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, count);

    // ---- PASS 3A & 3B: Separable Narrow-Range Bilateral Depth Smoothing ----
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.progBilateral);
    gl.bindVertexArray(this.fsVao);

    const locDepthTex = gl.getUniformLocation(this.progBilateral, "uDepthTex");
    const locTexSize = gl.getUniformLocation(this.progBilateral, "uTexSize");
    const locAxis = gl.getUniformLocation(this.progBilateral, "uAxis");
    gl.uniform1i(locDepthTex, 0);
    gl.uniform2i(locTexSize, this.width, this.height);
    gl.uniform1f(gl.getUniformLocation(this.progBilateral, "uFilterRadius"), this.filterRadius);
    gl.uniform1f(gl.getUniformLocation(this.progBilateral, "uSigmaDepth"), this.sigmaDepth);

    gl.activeTexture(gl.TEXTURE0);
    for (let pass = 0; pass < this.bilateralPasses; pass++) {
      // Horizontal: A -> B
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.depthFboB.fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.depthFboA.tex);
      gl.uniform2i(locAxis, 1, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Vertical: B -> A
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.depthFboA.fbo);
      gl.bindTexture(gl.TEXTURE_2D, this.depthFboB.tex);
      gl.uniform2i(locAxis, 0, 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // ---- PASS 4: Normal Reconstruction + Beer-Lambert Refraction + Fresnel Composite ----
    gl.bindFramebuffer(gl.FRAMEBUFFER, dstFbo);
    gl.viewport(0, 0, fullW, fullH);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    const pComp = this.progComposite;
    gl.useProgram(pComp);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.depthFboA.tex);
    gl.uniform1i(gl.getUniformLocation(pComp, "uSmoothDepth"), 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.thickFbo.tex);
    gl.uniform1i(gl.getUniformLocation(pComp, "uThickTex"), 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneCopyTex);
    gl.uniform1i(gl.getUniformLocation(pComp, "uSceneColor"), 2);

    gl.uniform1i(gl.getUniformLocation(pComp, "uHasSceneColor"), hasSceneCopy);
    gl.uniform2i(gl.getUniformLocation(pComp, "uTexSize"), this.width, this.height);
    gl.uniformMatrix4fv(gl.getUniformLocation(pComp, "uProjMatrix"), false, projElements);
    gl.uniformMatrix4fv(gl.getUniformLocation(pComp, "uInvViewMatrix"), false, this._invView.elements);
    gl.uniform2f(
      gl.getUniformLocation(pComp, "uInvProjScale"),
      1 / Math.max(1e-6, projElements[0]),
      1 / Math.max(1e-6, projElements[5]),
    );
    gl.uniform3fv(gl.getUniformLocation(pComp, "uAbsorption"), this.absorption);
    gl.uniform3fv(gl.getUniformLocation(pComp, "uDeepColor"), this.deepColor);
    gl.uniform3fv(gl.getUniformLocation(pComp, "uShallowColor"), this.shallowColor);
    gl.uniform3fv(gl.getUniformLocation(pComp, "uFoamColor"), this.foamColor);
    gl.uniform3fv(gl.getUniformLocation(pComp, "uLightDirWorld"), this.lightDir);
    gl.uniform3fv(gl.getUniformLocation(pComp, "uSkyZenith"), this.skyZenith);
    gl.uniform3fv(gl.getUniformLocation(pComp, "uSkyHorizon"), this.skyHorizon);
    gl.uniform1f(gl.getUniformLocation(pComp, "uRefractionStrength"), this.refractionStrength);

    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Cleanly resync Three.js cached GL state so subsequent Three.js draws never see stale bindings!
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.renderer.resetState();
    return true;
  }

  dispose() {
    if (!this.supported) return;
    const gl = this.gl;
    this._deleteFbo(this.depthFboA);
    this._deleteFbo(this.depthFboB);
    this._deleteFbo(this.thickFbo);
    if (this.sceneCopyTex) gl.deleteTexture(this.sceneCopyTex);
    gl.deleteBuffer(this.quadVbo);
    gl.deleteBuffer(this.instanceVbo);
    gl.deleteVertexArray(this.quadVao);
    gl.deleteVertexArray(this.fsVao);
    gl.deleteProgram(this.progDepth);
    gl.deleteProgram(this.progThick);
    gl.deleteProgram(this.progBilateral);
    gl.deleteProgram(this.progComposite);
    this.supported = false;
  }
}
