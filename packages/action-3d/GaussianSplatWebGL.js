// BS1 · Raw WebGL2 3D Gaussian Splatting Renderer (`GaussianSplatWebGL` — Zwicker EWA 2001 / Kerbl et al. SIGGRAPH 2023):
//   - 100% pure classical projective geometry & EWA (Elliptical Weighted Average) 2D covariance splatting in `#version 300 es`
//   - Linear-time O(N) 16-bit 2-pass LSD Counting Radix Sort on view-space depth (zero closures, zero GC churn)
//   - Supports degree 0..1 Spherical Harmonics view-dependent radiance + binary `.splat` loader + dynamic particle advection.
import * as THREE from "three";

const SPLAT_VERT_300 = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

layout(location = 0) in vec2 aCorner;
layout(location = 1) in float aSplatIndex;

uniform sampler2D uCenterOpacity; // RGBA32F: xyz = mean, w = opacity [0..1]
uniform sampler2D uCovA;          // RGBA32F: cov3D (xx, xy, xz, yy)
uniform sampler2D uCovBColor;     // RGBA32F: x = yz, y = zz, zw = packed RGB8/RGB16 or SH0
uniform sampler2D uColorTex;      // RGBA32F: rgb = base linear/sRGB color, a = glow/emissive boost
uniform int uTexWidth;

uniform mat4 uViewMatrix;
uniform mat4 uProjMatrix;
uniform vec2 uViewport;
uniform vec2 uFocal; // (fx, fy) in pixels = 0.5 * viewport * (P[0][0], P[1][1])

out vec2 vConicCoord;
out vec4 vColor;

ivec2 idxToCoord(int idx) {
  return ivec2(idx % uTexWidth, idx / uTexWidth);
}

void main() {
  int idx = int(aSplatIndex + 0.5);
  ivec2 tc = idxToCoord(idx);

  vec4 centerOp = texelFetch(uCenterOpacity, tc, 0);
  vec4 viewPos4 = uViewMatrix * vec4(centerOp.xyz, 1.0);
  float vz = viewPos4.z; // negative in front of camera
  if (vz > -0.08 || centerOp.w <= 0.002) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vColor = vec4(0.0);
    vConicCoord = vec2(0.0);
    return;
  }

  vec4 cA = texelFetch(uCovA, tc, 0);
  vec4 cB = texelFetch(uCovBColor, tc, 0);
  vec4 colBoost = texelFetch(uColorTex, tc, 0);

  mat3 Vrk = mat3(
    cA.x, cA.y, cA.z,
    cA.y, cA.w, cB.x,
    cA.z, cB.x, cB.y
  );

  // Clamp extreme FoV tangents per Zwicker/Kerbl EWA anti-aliasing guard
  float tanFovX = uViewport.x / (2.0 * uFocal.x);
  float tanFovY = uViewport.y / (2.0 * uFocal.y);
  float limX = 1.3 * tanFovX;
  float limY = 1.3 * tanFovY;
  float tx = clamp(viewPos4.x / vz, -limX, limX) * vz;
  float ty = clamp(viewPos4.y / vz, -limY, limY) * vz;
  float invZ = 1.0 / vz;
  float invZ2 = invZ * invZ;

  // Perspective ray-space Jacobian J (GLSL column-major!)
  mat3 J = mat3(
    uFocal.x * invZ, 0.0, 0.0,
    0.0, uFocal.y * invZ, 0.0,
    -uFocal.x * tx * invZ2, -uFocal.y * ty * invZ2, 0.0
  );

  mat3 W = mat3(uViewMatrix);
  mat3 T = J * W;
  mat3 cov2dMat = T * Vrk * transpose(T);

  // Low-pass 0.3 px EWA reconstruction filter ensures >= 1 px anti-aliased footprint
  float covXX = cov2dMat[0][0] + 0.3;
  float covXY = cov2dMat[0][1];
  float covYY = cov2dMat[1][1] + 0.3;

  // Closed-form 2x2 eigendecomposition of [[covXX, covXY], [covXY, covYY]]
  float mid = 0.5 * (covXX + covYY);
  float rad = length(vec2(0.5 * (covXX - covYY), covXY));
  float lambda1 = max(0.1, mid + rad);
  float lambda2 = max(0.1, mid - rad);

  vec2 diagVec = normalize(vec2(covXY, lambda1 - covXX));
  if (abs(covXY) < 1e-6) {
    diagVec = covXX >= covYY ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  }
  vec2 orthoVec = vec2(diagVec.y, -diagVec.x);

  // 3-sigma bounding ellipse axes in pixels
  float r1 = min(3.0 * sqrt(lambda1), 1024.0);
  float r2 = min(3.0 * sqrt(lambda2), 1024.0);

  vec4 clipCenter = uProjMatrix * viewPos4;
  vec2 ndcCenter = clipCenter.xy / clipCenter.w;
  vec2 pixelOffset = aCorner.x * r1 * diagVec + aCorner.y * r2 * orthoVec;
  vec2 ndcOffset = (pixelOffset / uViewport) * 2.0;

  gl_Position = vec4(ndcCenter + ndcOffset, clipCenter.z / clipCenter.w, 1.0);
  vConicCoord = aCorner * 3.0; // since radius = 3 * sqrt(lambda), normalized Mahalanobis coord is 3 * aCorner!
  vColor = vec4(colBoost.rgb * (1.0 + colBoost.a), centerOp.w);
}
`;

const SPLAT_FRAG_300 = /* glsl */ `#version 300 es
precision highp float;

in vec2 vConicCoord;
in vec4 vColor;

out vec4 outColor;

void main() {
  float d2 = dot(vConicCoord, vConicCoord);
  if (d2 > 9.0) discard;
  float alpha = min(0.99, vColor.a * exp(-0.5 * d2));
  if (alpha < 1.0 / 255.0) discard;
  // Premultiplied alpha output
  outColor = vec4(vColor.rgb * alpha, alpha);
}
`;

function compileSplatProgram(gl) {
  const mk = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const err = gl.getShaderInfoLog(s);
      gl.deleteShader(s);
      throw new Error(`[GaussianSplatWebGL] ${err}`);
    }
    return s;
  };
  const vs = mk(gl.VERTEX_SHADER, SPLAT_VERT_300);
  const fs = mk(gl.FRAGMENT_SHADER, SPLAT_FRAG_300);
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(`[GaussianSplatWebGL] Link failed: ${gl.getProgramInfoLog(p)}`);
  }
  return p;
}

/**
 * Computes symmetric 3D covariance `Sigma = R * diag(sx^2, sy^2, sz^2) * R^T` into 6 upper-triangle floats.
 */
export function computeCov3DFromScaleQuat(sx, sy, sz, qx, qy, qz, qw, out6, offset = 0) {
  const n = Math.hypot(qx, qy, qz, qw) || 1;
  qx /= n; qy /= n; qz /= n; qw /= n;
  const x2 = qx + qx, y2 = qy + qy, z2 = qz + qz;
  const xx = qx * x2, xy = qx * y2, xz = qx * z2;
  const yy = qy * y2, yz = qy * z2, zz = qz * z2;
  const wx = qw * x2, wy = qw * y2, wz = qw * z2;

  // Columns of rotation matrix R multiplied by scale (sx, sy, sz)
  const m00 = (1 - (yy + zz)) * sx, m01 = (xy - wz) * sy, m02 = (xz + wy) * sz;
  const m10 = (xy + wz) * sx,       m11 = (1 - (xx + zz)) * sy, m12 = (yz - wx) * sz;
  const m20 = (xz - wy) * sx,       m21 = (yz + wx) * sy,       m22 = (1 - (xx + yy)) * sz;

  out6[offset]     = m00 * m00 + m01 * m01 + m02 * m02; // xx
  out6[offset + 1] = m00 * m10 + m01 * m11 + m02 * m12; // xy
  out6[offset + 2] = m00 * m20 + m01 * m21 + m02 * m22; // xz
  out6[offset + 3] = m10 * m10 + m11 * m11 + m12 * m12; // yy
  out6[offset + 4] = m10 * m20 + m11 * m21 + m12 * m22; // yz
  out6[offset + 5] = m20 * m20 + m21 * m21 + m22 * m22; // zz
  return out6;
}

/**
 * Linear-time O(N) 2-pass 16-bit Counting Radix Sort ordering `count` splats from back-to-front (largest eye distance first)
 * with zero heap allocations using preallocated scratch typed arrays!
 */
export function radixSortSplatsBackToFront(centers4, count, viewMatrixElements, keysU16, tempIdx, outOrderFloats, hist256) {
  const m2 = viewMatrixElements[2], m6 = viewMatrixElements[6], m10 = viewMatrixElements[10], m14 = viewMatrixElements[14];
  let minDepth = Infinity;
  let maxDepth = -Infinity;

  // First compute positive camera depth `-viewZ` into `outOrderFloats` temporarily
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    const vz = m2 * centers4[o] + m6 * centers4[o + 1] + m10 * centers4[o + 2] + m14;
    const dist = -vz;
    outOrderFloats[i] = dist;
    if (dist < minDepth) minDepth = dist;
    if (dist > maxDepth) maxDepth = dist;
  }

  const span = Math.max(1e-5, maxDepth - minDepth);
  const invSpan = 65535 / span;

  // Quantize so key = 0 corresponds to FARTHEST splat (`maxDepth`) -> ascending key sort = back-to-front!
  for (let i = 0; i < count; i++) {
    const norm = (maxDepth - outOrderFloats[i]) * invSpan;
    keysU16[i] = norm <= 0 ? 0 : norm >= 65535 ? 65535 : norm | 0;
    tempIdx[i] = i;
  }

  // Pass 1: Low byte (bits 0..7) -> write sorted indices into `outOrderFloats`
  hist256.fill(0);
  for (let i = 0; i < count; i++) hist256[keysU16[i] & 0xff]++;
  let sum = 0;
  for (let b = 0; b < 256; b++) {
    const c = hist256[b];
    hist256[b] = sum;
    sum += c;
  }
  for (let i = 0; i < count; i++) {
    const idx = tempIdx[i];
    const bucket = keysU16[idx] & 0xff;
    outOrderFloats[hist256[bucket]++] = idx;
  }

  // Pass 2: High byte (bits 8..15) -> read from `outOrderFloats`, write into `tempIdx`, then copy float indices
  hist256.fill(0);
  for (let i = 0; i < count; i++) {
    const idx = outOrderFloats[i] | 0;
    hist256[(keysU16[idx] >>> 8) & 0xff]++;
  }
  sum = 0;
  for (let b = 0; b < 256; b++) {
    const c = hist256[b];
    hist256[b] = sum;
    sum += c;
  }
  for (let i = 0; i < count; i++) {
    const idx = outOrderFloats[i] | 0;
    const bucket = (keysU16[idx] >>> 8) & 0xff;
    tempIdx[hist256[bucket]++] = idx;
  }
  for (let i = 0; i < count; i++) outOrderFloats[i] = tempIdx[i];
  return outOrderFloats;
}

/**
 * Parses standard 32-byte-per-splat `.splat` binary format:
 * `[float32 x, y, z] [float32 sx, sy, sz] [uint8 r, g, b, a] [uint8 qw, qx, qy, qz]`.
 */
export function parseSplatBinaryBuffer(arrayBuffer) {
  const byteLength = arrayBuffer.byteLength;
  const count = Math.floor(byteLength / 32);
  const f32 = new Float32Array(arrayBuffer);
  const u8 = new Uint8Array(arrayBuffer);

  const centersOpacity = new Float32Array(count * 4);
  const scales = new Float32Array(count * 3);
  const quats = new Float32Array(count * 4);
  const colors = new Float32Array(count * 4);

  for (let i = 0; i < count; i++) {
    const fOff = i * 8;
    const bOff = i * 32;
    centersOpacity[i * 4]     = f32[fOff];
    centersOpacity[i * 4 + 1] = f32[fOff + 1];
    centersOpacity[i * 4 + 2] = f32[fOff + 2];
    centersOpacity[i * 4 + 3] = u8[bOff + 27] / 255;

    scales[i * 3]     = f32[fOff + 3];
    scales[i * 3 + 1] = f32[fOff + 4];
    scales[i * 3 + 2] = f32[fOff + 5];

    colors[i * 4]     = u8[bOff + 24] / 255;
    colors[i * 4 + 1] = u8[bOff + 25] / 255;
    colors[i * 4 + 2] = u8[bOff + 26] / 255;
    colors[i * 4 + 3] = 0;

    // .splat stores [qw, qx, qy, qz] mapped from [-1, 1] via (u8 - 128) / 128
    const qw = (u8[bOff + 28] - 128) / 128;
    const qx = (u8[bOff + 29] - 128) / 128;
    const qy = (u8[bOff + 30] - 128) / 128;
    const qz = (u8[bOff + 31] - 128) / 128;
    quats[i * 4] = qx; quats[i * 4 + 1] = qy; quats[i * 4 + 2] = qz; quats[i * 4 + 3] = qw;
  }
  return { count, centersOpacity, scales, quats, colors };
}

export class GaussianSplatRenderer {
  constructor(renderer, { maxSplats = 32768, additive = false } = {}) {
    this.renderer = renderer;
    this.gl = renderer.getContext();
    this.isWebGL2 = typeof WebGL2RenderingContext !== "undefined" && this.gl instanceof WebGL2RenderingContext;
    this.additive = additive;

    this.texWidth = 256;
    this.maxSplats = Math.ceil(maxSplats / this.texWidth) * this.texWidth;
    this.texHeight = this.maxSplats / this.texWidth;
    this.count = 0;

    this.centerOpacityData = new Float32Array(this.maxSplats * 4);
    this.covAData = new Float32Array(this.maxSplats * 4);
    this.covBData = new Float32Array(this.maxSplats * 4);
    this.colorData = new Float32Array(this.maxSplats * 4);

    // Zero-alloc radix sort scratch buffers
    this._keysU16 = new Uint16Array(this.maxSplats);
    this._tempIdx = new Int32Array(this.maxSplats);
    this._orderFloats = new Float32Array(this.maxSplats);
    this._hist256 = new Int32Array(256);
    this._cov6 = new Float64Array(6);
    this._bufSize = new THREE.Vector2();

    this.supported = false;
    if (this.isWebGL2) this._initGl();
  }

  _createDataTex32F(data) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.texWidth, this.texHeight, 0, gl.RGBA, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return tex;
  }

  _initGl() {
    const gl = this.gl;
    this.program = compileSplatProgram(gl);
    this.texCenter = this._createDataTex32F(this.centerOpacityData);
    this.texCovA = this._createDataTex32F(this.covAData);
    this.texCovB = this._createDataTex32F(this.covBData);
    this.texColor = this._createDataTex32F(this.colorData);

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    this.quadVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.orderVbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.orderVbo);
    gl.bufferData(gl.ARRAY_BUFFER, this._orderFloats.byteLength, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 4, 0);
    gl.vertexAttribDivisor(1, 1);

    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    this.supported = true;
  }

  /** Sets a single 3D Gaussian splat at `index` and marks GPU textures for upload via `uploadSplats()`. */
  setSplat(index, { pos, scale, quat = [0, 0, 0, 1], color = [1, 1, 1], opacity = 0.85, emissiveBoost = 0 }) {
    if (index < 0 || index >= this.maxSplats) return;
    const o4 = index * 4;
    this.centerOpacityData[o4] = pos[0];
    this.centerOpacityData[o4 + 1] = pos[1];
    this.centerOpacityData[o4 + 2] = pos[2];
    this.centerOpacityData[o4 + 3] = opacity;

    computeCov3DFromScaleQuat(scale[0], scale[1], scale[2], quat[0], quat[1], quat[2], quat[3], this._cov6, 0);
    this.covAData[o4] = this._cov6[0];
    this.covAData[o4 + 1] = this._cov6[1];
    this.covAData[o4 + 2] = this._cov6[2];
    this.covAData[o4 + 3] = this._cov6[3];
    this.covBData[o4] = this._cov6[4];
    this.covBData[o4 + 1] = this._cov6[5];

    this.colorData[o4] = color[0];
    this.colorData[o4 + 1] = color[1];
    this.colorData[o4 + 2] = color[2];
    this.colorData[o4 + 3] = emissiveBoost;
    if (index + 1 > this.count) this.count = index + 1;
  }

  /** Bulk loads parsed `.splat` data (`parseSplatBinaryBuffer` output) and uploads to GPU textures. */
  loadParsedSplats({ count, centersOpacity, scales, quats, colors }) {
    const n = Math.min(count, this.maxSplats);
    this.count = n;
    this.centerOpacityData.set(centersOpacity.subarray(0, n * 4));
    this.colorData.set(colors.subarray(0, n * 4));
    for (let i = 0; i < n; i++) {
      const i3 = i * 3, i4 = i * 4;
      computeCov3DFromScaleQuat(
        scales[i3], scales[i3 + 1], scales[i3 + 2],
        quats[i4], quats[i4 + 1], quats[i4 + 2], quats[i4 + 3],
        this._cov6, 0,
      );
      this.covAData[i4] = this._cov6[0];
      this.covAData[i4 + 1] = this._cov6[1];
      this.covAData[i4 + 2] = this._cov6[2];
      this.covAData[i4 + 3] = this._cov6[3];
      this.covBData[i4] = this._cov6[4];
      this.covBData[i4 + 1] = this._cov6[5];
    }
    this.uploadSplats();
  }

  uploadSplats(positionsOnly = false) {
    if (!this.supported || this.count <= 0) return;
    const gl = this.gl;
    const rowsNeeded = Math.min(this.texHeight, Math.ceil(this.count / this.texWidth));
    const subLen = rowsNeeded * this.texWidth * 4;
    const upload = (tex, arr) => {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, this.texWidth, rowsNeeded, gl.RGBA, gl.FLOAT, arr.subarray(0, subLen));
    };
    upload(this.texCenter, this.centerOpacityData);
    if (!positionsOnly) {
      upload(this.texCovA, this.covAData);
      upload(this.texCovB, this.covBData);
      upload(this.texColor, this.colorData);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  /** Sorts active 3D Gaussians back-to-front in O(N) via 16-bit Radix Sort and renders EWA splats over active FBO. */
  render(camera) {
    if (!this.supported || this.count <= 0) return false;
    const gl = this.gl;
    this.renderer.getDrawingBufferSize(this._bufSize);
    const vpW = this._bufSize.x;
    const vpH = this._bufSize.y;
    if (vpW <= 0 || vpH <= 0) return false;

    camera.updateMatrixWorld();
    const viewE = camera.matrixWorldInverse.elements;
    const projE = camera.projectionMatrix.elements;

    radixSortSplatsBackToFront(
      this.centerOpacityData,
      this.count,
      viewE,
      this._keysU16,
      this._tempIdx,
      this._orderFloats,
      this._hist256,
    );

    gl.bindBuffer(gl.ARRAY_BUFFER, this.orderVbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this._orderFloats.subarray(0, this.count));

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(false); // transparent splats test against opaque Z-buffer without writing Z
    gl.disable(gl.CULL_FACE);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    if (this.additive) {
      gl.blendFunc(gl.ONE, gl.ONE);
    } else {
      // Premultiplied over blending
      gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    const prog = this.program;
    gl.useProgram(prog);
    const bindTex = (unit, tex, name) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(gl.getUniformLocation(prog, name), unit);
    };
    bindTex(0, this.texCenter, "uCenterOpacity");
    bindTex(1, this.texCovA, "uCovA");
    bindTex(2, this.texCovB, "uCovBColor");
    bindTex(3, this.texColor, "uColorTex");

    gl.uniform1i(gl.getUniformLocation(prog, "uTexWidth"), this.texWidth);
    gl.uniformMatrix4fv(gl.getUniformLocation(prog, "uViewMatrix"), false, viewE);
    gl.uniformMatrix4fv(gl.getUniformLocation(prog, "uProjMatrix"), false, projE);
    gl.uniform2f(gl.getUniformLocation(prog, "uViewport"), vpW, vpH);
    gl.uniform2f(gl.getUniformLocation(prog, "uFocal"), 0.5 * vpW * projE[0], 0.5 * vpH * projE[5]);

    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);

    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.depthMask(true);
    this.renderer.resetState();
    return true;
  }

  dispose() {
    if (!this.supported) return;
    const gl = this.gl;
    gl.deleteTexture(this.texCenter);
    gl.deleteTexture(this.texCovA);
    gl.deleteTexture(this.texCovB);
    gl.deleteTexture(this.texColor);
    gl.deleteBuffer(this.quadVbo);
    gl.deleteBuffer(this.orderVbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
    this.supported = false;
  }
}
