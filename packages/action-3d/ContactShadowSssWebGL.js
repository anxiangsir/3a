// Raw WebGL2 Screen-Space Contact Shadows & Separable Subsurface Scattering (`#version 300 es`):
//   1. `ScreenSpaceContactShadows`: Screen-space depth-buffer ray marching along light vector with Interleaved
//      Gradient Noise jitter and thickness window `[0, maxThickness]`.
//   2. `SeparableSubsurfaceScattering` (Jimenez et al., CGF 2015): 2-pass separable perspective-scaled bilateral
//      Gaussian diffusion profile with independent RGB mean-free-path weights (skin, jade, wax, blood).
import * as THREE from "three";

const FS_TRI_VERT = /* glsl */ `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = 0.5 * p + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const CONTACT_SHADOW_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uSceneColor;
uniform sampler2D uSceneDepth;
uniform mat4 uProjMatrix;
uniform mat4 uInvProjMatrix;
uniform vec3 uLightDirView;
uniform float uRayLength;
uniform float uMaxThickness;
uniform float uShadowOpacity;
uniform int uStepCount;
uniform float uFrame;

out vec4 fragColor;

float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p + uFrame * 5.588238, vec2(0.06711056, 0.00583715))));
}

vec3 viewPosFromDepth(vec2 uv, float rawDepth) {
  vec4 ndc = vec4(uv * 2.0 - 1.0, rawDepth * 2.0 - 1.0, 1.0);
  vec4 vp = uInvProjMatrix * ndc;
  return vp.xyz / max(1e-6, vp.w);
}

void main() {
  vec4 baseCol = texture(uSceneColor, vUv);
  float rawD = texture(uSceneDepth, vUv).r;
  if (rawD >= 0.99999) {
    fragColor = baseCol;
    return;
  }

  vec3 originView = viewPosFromDepth(vUv, rawD);
  vec3 rayStep = normalize(uLightDirView) * (uRayLength / float(max(4, uStepCount)));
  float jitter = ign(gl_FragCoord.xy);
  vec3 samplePos = originView + rayStep * (0.35 + 0.65 * jitter);

  float occlusion = 0.0;
  for (int i = 0; i < 24; i++) {
    if (i >= uStepCount) break;
    vec4 clip = uProjMatrix * vec4(samplePos, 1.0);
    vec2 suv = (clip.xy / max(1e-6, clip.w)) * 0.5 + 0.5;
    if (suv.x < 0.0 || suv.x > 1.0 || suv.y < 0.0 || suv.y > 1.0) break;

    float sceneRawD = texture(uSceneDepth, suv).r;
    if (sceneRawD < 0.99999) {
      vec3 surfView = viewPosFromDepth(suv, sceneRawD);
      float deltaZ = surfView.z - samplePos.z;
      if (deltaZ > 0.0025 && deltaZ < uMaxThickness) {
        float edgeFade = smoothstep(0.0, 0.04, min(min(suv.x, 1.0 - suv.x), min(suv.y, 1.0 - suv.y)));
        float distFade = 1.0 - float(i) / float(max(1, uStepCount));
        occlusion = max(occlusion, edgeFade * (0.45 + 0.55 * distFade));
        if (occlusion > 0.92) break;
      }
    }
    samplePos += rayStep;
  }

  float shadowMul = 1.0 - occlusion * uShadowOpacity;
  fragColor = vec4(baseCol.rgb * shadowMul, baseCol.a);
}
`;

const SEPARABLE_SSS_FRAG = /* glsl */ `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uColorTex;
uniform sampler2D uDepthTex;
uniform vec2 uDirection;
uniform vec2 uInvRes;
uniform vec2 uNearFar;
uniform float uSssWidth;
uniform float uDepthFalloff;
uniform vec3 uKernelWeights[7];
uniform float uKernelOffsets[7];

out vec4 fragColor;

float linearDepth(float rawD) {
  float zNdc = rawD * 2.0 - 1.0;
  return (2.0 * uNearFar.x * uNearFar.y) / max(1e-5, uNearFar.y + uNearFar.x - zNdc * (uNearFar.y - uNearFar.x));
}

void main() {
  vec4 centerCol = texture(uColorTex, vUv);
  float rawCenterD = texture(uDepthTex, vUv).r;
  if (rawCenterD >= 0.99999) {
    fragColor = centerCol;
    return;
  }

  float zCenter = linearDepth(rawCenterD);
  vec2 stepUv = uDirection * uInvRes * (uSssWidth / max(0.35, zCenter));

  vec3 accum = centerCol.rgb * uKernelWeights[3];
  for (int i = 0; i < 7; i++) {
    if (i == 3) continue;
    vec2 suv = vUv + stepUv * uKernelOffsets[i];
    vec3 sCol = texture(uColorTex, suv).rgb;
    float zSample = linearDepth(texture(uDepthTex, suv).r);
    float dz = abs(zSample - zCenter);
    float bilateral = clamp(exp(-dz * uDepthFalloff), 0.0, 1.0);
    accum += mix(centerCol.rgb, sCol, bilateral) * uKernelWeights[i];
  }

  fragColor = vec4(accum, centerCol.a);
}
`;

export const SSS_KERNEL_PRESETS = {
  skin: [
    [0.028, 0.004, 0.001], [0.095, 0.038, 0.014], [0.210, 0.178, 0.125],
    [0.334, 0.560, 0.720],
    [0.210, 0.178, 0.125], [0.095, 0.038, 0.014], [0.028, 0.004, 0.001],
  ],
  jade: [
    [0.012, 0.048, 0.022], [0.065, 0.135, 0.085], [0.195, 0.212, 0.195],
    [0.456, 0.210, 0.396],
    [0.195, 0.212, 0.195], [0.065, 0.135, 0.085], [0.012, 0.048, 0.022],
  ],
  wax: [
    [0.042, 0.028, 0.008], [0.115, 0.092, 0.045], [0.215, 0.205, 0.172],
    [0.256, 0.350, 0.550],
    [0.215, 0.205, 0.172], [0.115, 0.092, 0.045], [0.042, 0.028, 0.008],
  ],
  blood: [
    [0.055, 0.002, 0.001], [0.125, 0.018, 0.010], [0.215, 0.145, 0.115],
    [0.210, 0.670, 0.748],
    [0.215, 0.145, 0.115], [0.125, 0.018, 0.010], [0.055, 0.002, 0.001],
  ],
};

function compileGlProgram(gl, vsSrc, fsSrc) {
  const mk = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      gl.deleteShader(sh);
      throw new Error(`ContactShadow/SSS shader error: ${log}`);
    }
    return sh;
  };
  const vs = mk(gl.VERTEX_SHADER, vsSrc);
  const fs = mk(gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`ContactShadow/SSS link error: ${log}`);
  }
  return prog;
}

export class ScreenSpaceContactShadows {
  constructor(renderer, {
    width = 640,
    height = 360,
    rayLength = 0.42,
    maxThickness = 0.28,
    shadowOpacity = 0.72,
    stepCount = 16,
  } = {}) {
    this.renderer = renderer;
    const gl = renderer?.getContext?.();
    this.gl = gl;
    this.supported = !!(gl && typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext);
    this.width = width;
    this.height = height;
    this.rayLength = rayLength;
    this.maxThickness = maxThickness;
    this.shadowOpacity = shadowOpacity;
    this.stepCount = stepCount;
    this.frame = 0;

    this.outputTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      depthBuffer: false,
    });
    if (!this.supported) return;

    this.program = compileGlProgram(gl, FS_TRI_VERT, CONTACT_SHADOW_FRAG);
    this.vao = gl.createVertexArray();
    if (renderer.initRenderTarget) renderer.initRenderTarget(this.outputTarget);
    else { renderer.setRenderTarget(this.outputTarget); renderer.setRenderTarget(null); }
    this.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, renderer.properties.get(this.outputTarget.texture).__webglTexture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this._invProj = new THREE.Matrix4();
    this._lightView = new THREE.Vector3();
  }

  render(sceneColorTex, sceneDepthTex, camera, { lightDirectionWorld = null, lightDirWorld = null } = {}) {
    if (!this.supported) return null;
    const gl = this.gl;
    const r = this.renderer;
    if (!r.properties.get(sceneColorTex).__webglTexture) r.initTexture(sceneColorTex);
    if (!r.properties.get(sceneDepthTex).__webglTexture) r.initTexture(sceneDepthTex);
    const glCol = r.properties.get(sceneColorTex).__webglTexture;
    const glDep = r.properties.get(sceneDepthTex).__webglTexture;
    if (!glCol || !glDep) return null;

    camera.updateMatrixWorld();
    this._invProj.copy(camera.projectionMatrix).invert();
    const ld = lightDirectionWorld || lightDirWorld;
    if (Array.isArray(ld)) this._lightView.set(ld[0], ld[1], ld[2]);
    else if (ld) this._lightView.copy(ld);
    else this._lightView.set(0.5, 0.8, 0.3);
    this._lightView.normalize().transformDirection(camera.matrixWorldInverse);
    this.frame++;

    r.resetState();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, glCol);
    gl.uniform1i(gl.getUniformLocation(this.program, "uSceneColor"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, glDep);
    gl.uniform1i(gl.getUniformLocation(this.program, "uSceneDepth"), 1);

    gl.uniformMatrix4fv(gl.getUniformLocation(this.program, "uProjMatrix"), false, camera.projectionMatrix.elements);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.program, "uInvProjMatrix"), false, this._invProj.elements);
    gl.uniform3f(gl.getUniformLocation(this.program, "uLightDirView"), this._lightView.x, this._lightView.y, this._lightView.z);
    gl.uniform1f(gl.getUniformLocation(this.program, "uRayLength"), this.rayLength);
    gl.uniform1f(gl.getUniformLocation(this.program, "uMaxThickness"), this.maxThickness);
    gl.uniform1f(gl.getUniformLocation(this.program, "uShadowOpacity"), this.shadowOpacity);
    gl.uniform1i(gl.getUniformLocation(this.program, "uStepCount"), this.stepCount);
    gl.uniform1f(gl.getUniformLocation(this.program, "uFrame"), this.frame);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    r.resetState();
    return this.outputTarget.texture;
  }

  dispose() {
    if (!this.supported) return;
    const gl = this.gl;
    gl.deleteFramebuffer(this.fbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
    this.outputTarget.dispose();
    this.supported = false;
  }
}

export class SeparableSubsurfaceScattering {
  constructor(renderer, {
    width = 640,
    height = 360,
    preset = "skin",
    sssWidth = 14.0,
    depthFalloff = 22.0,
  } = {}) {
    this.renderer = renderer;
    const gl = renderer?.getContext?.();
    this.gl = gl;
    this.supported = !!(gl && typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext);
    this.width = width;
    this.height = height;
    this.sssWidth = sssWidth;
    this.depthFalloff = depthFalloff;
    this.kernelOffsets = new Float32Array([-3.0, -2.0, -1.0, 0.0, 1.0, 2.0, 3.0]);
    this.kernelWeights = new Float32Array(21);
    this.setPreset(preset);

    this.outputTarget = new THREE.WebGLRenderTarget(width, height, {
      type: THREE.HalfFloatType,
      depthBuffer: false,
    });
    if (!this.supported) return;

    this.hasFloat = !!(gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"));
    this.program = compileGlProgram(gl, FS_TRI_VERT, SEPARABLE_SSS_FRAG);
    this.vao = gl.createVertexArray();

    const texX = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texX);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, this.hasFloat ? gl.RGBA16F : gl.RGBA8, width, height, 0, gl.RGBA, this.hasFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
    const fboX = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fboX);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texX, 0);
    this.tempX = { tex: texX, fbo: fboX };

    if (renderer.initRenderTarget) renderer.initRenderTarget(this.outputTarget);
    else { renderer.setRenderTarget(this.outputTarget); renderer.setRenderTarget(null); }
    this.outFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.outFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, renderer.properties.get(this.outputTarget.texture).__webglTexture, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  setPreset(name) {
    const k = SSS_KERNEL_PRESETS[name] || SSS_KERNEL_PRESETS.skin;
    for (let i = 0; i < 7; i++) {
      this.kernelWeights[i * 3] = k[i][0];
      this.kernelWeights[i * 3 + 1] = k[i][1];
      this.kernelWeights[i * 3 + 2] = k[i][2];
    }
  }

  render(sceneColorTex, sceneDepthTex, camera) {
    if (!this.supported) return null;
    const gl = this.gl;
    const r = this.renderer;
    if (!r.properties.get(sceneColorTex).__webglTexture) r.initTexture(sceneColorTex);
    if (!r.properties.get(sceneDepthTex).__webglTexture) r.initTexture(sceneDepthTex);
    const glCol = r.properties.get(sceneColorTex).__webglTexture;
    const glDep = r.properties.get(sceneDepthTex).__webglTexture;
    if (!glCol || !glDep) return null;

    r.resetState();
    gl.viewport(0, 0, this.width, this.height);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(this.program);

    gl.uniform2f(gl.getUniformLocation(this.program, "uInvRes"), 1 / this.width, 1 / this.height);
    gl.uniform2f(gl.getUniformLocation(this.program, "uNearFar"), camera.near, camera.far);
    gl.uniform1f(gl.getUniformLocation(this.program, "uSssWidth"), this.sssWidth);
    gl.uniform1f(gl.getUniformLocation(this.program, "uDepthFalloff"), this.depthFalloff);
    gl.uniform3fv(gl.getUniformLocation(this.program, "uKernelWeights"), this.kernelWeights);
    gl.uniform1fv(gl.getUniformLocation(this.program, "uKernelOffsets"), this.kernelOffsets);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, glDep);
    gl.uniform1i(gl.getUniformLocation(this.program, "uDepthTex"), 1);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.tempX.fbo);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, glCol);
    gl.uniform1i(gl.getUniformLocation(this.program, "uColorTex"), 0);
    gl.uniform2f(gl.getUniformLocation(this.program, "uDirection"), 1.0, 0.0);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.outFbo);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tempX.tex);
    gl.uniform2f(gl.getUniformLocation(this.program, "uDirection"), 0.0, 1.0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    r.resetState();
    return this.outputTarget.texture;
  }

  dispose() {
    if (!this.supported) return;
    const gl = this.gl;
    gl.deleteFramebuffer(this.tempX.fbo);
    gl.deleteTexture(this.tempX.tex);
    gl.deleteFramebuffer(this.outFbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
    this.outputTarget.dispose();
    this.supported = false;
  }
}
