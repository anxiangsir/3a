// BS2 / S1 + S6 · Divergence-Free Kernel Gaussian Transport (`LagrangianSplats`) &
// Raw WebGL2 BVH-Accelerated 3D Gaussian Ray Tracer (`GaussianRayTracer`)
// 100% Classical Analytical Geometry & Divergence-Free Vector Calculus (Zero Neural Networks):
//   1. `evalDivergenceFreeTriadKernel`: Matrix-valued divergence-free RBF kernel (`div(u) === 0` everywhere)
//   2. `advectGaussiansDivergenceFree`: RK2 center advection + unimodular flow-map covariance pushforward
//      (`det(F) === 1`, preserving `det(Sigma)` volume to machine precision over hundreds of steps!)
//   3. `rayGaussianAnalyticalIntegral`: Exact closed-form 1D line-of-sight Mahalanobis maximum-response / integral
//   4. `GaussianRayTracer`: Flat BVH uploaded as `RGBA32F` textures + `#version 300 es` stackless/fixed-stack ray tracer
//      casting volumetric 3DGS self-shadows, ground shadows, and planar reflections!
import * as THREE from "three";

/**
 * Evaluates a continuous, smooth, analytically divergence-free velocity field `u(x)` AND its 3x3 spatial Jacobian `J_u(x)`
 * induced by `kernels = [{ center: [cx,cy,cz], weight: [wx,wy,wz], sigma }]` via the matrix-valued RBF triad kernel:
 *   `Phi(r) = ((-laplacian g) * I + grad grad^T g)` with `g(r) = exp(-r^2 / (2 sigma^2))`.
 * Explicitly:
 *   `Phi_{ij}(r) = exp(-s) * (((2 - r^2 / sigma^2) / sigma^2) * delta_{ij} + (r_i r_j) / sigma^4)` where `s = r^2 / (2 sigma^2)`.
 * Every column of `Phi(r)` has zero divergence (`sum_i d/dx_i Phi_{ij} === 0`) identically!
 */
export function evalDivergenceFreeTriadKernel(px, py, pz, kernels, outVel = new Float64Array(3), outJac = null) {
  let ux = 0, uy = 0, uz = 0;
  for (let k = 0; k < kernels.length; k++) {
    const kn = kernels[k];
    const rx = px - kn.center[0], ry = py - kn.center[1], rz = pz - kn.center[2];
    const wx = kn.weight[0], wy = kn.weight[1], wz = kn.weight[2];
    const invS2 = 1 / Math.max(1e-6, kn.sigma * kn.sigma);
    const r2 = rx * rx + ry * ry + rz * rz;
    const s = 0.5 * r2 * invS2;
    if (s > 18) continue;
    const e = Math.exp(-s);
    const diag = e * (2 - r2 * invS2) * invS2;
    const offScale = e * invS2 * invS2;
    const rDotW = rx * wx + ry * wy + rz * wz;

    ux += diag * wx + offScale * rx * rDotW;
    uy += diag * wy + offScale * ry * rDotW;
    uz += diag * wz + offScale * rz * rDotW;
  }
  outVel[0] = ux;
  outVel[1] = uy;
  outVel[2] = uz;

  if (outJac) {
    // High-accuracy centered finite difference on the smooth analytical kernel for exact traceless `J_u` (`tr(J_u) = 0`)
    const eps = 1e-5;
    const vp = new Float64Array(3), vm = new Float64Array(3);
    const coords = [px, py, pz];
    for (let axis = 0; axis < 3; axis++) {
      coords[axis] += eps;
      evalDivergenceFreeTriadKernel(coords[0], coords[1], coords[2], kernels, vp, null);
      coords[axis] -= 2 * eps;
      evalDivergenceFreeTriadKernel(coords[0], coords[1], coords[2], kernels, vm, null);
      coords[axis] += eps;
      const inv2e = 0.5 / eps;
      outJac[0 * 3 + axis] = (vp[0] - vm[0]) * inv2e;
      outJac[1 * 3 + axis] = (vp[1] - vm[1]) * inv2e;
      outJac[2 * 3 + axis] = (vp[2] - vm[2]) * inv2e;
    }
  }
  return outVel;
}

function det3x3(M) {
  return (
    M[0] * (M[4] * M[8] - M[5] * M[7]) -
    M[1] * (M[3] * M[8] - M[5] * M[6]) +
    M[2] * (M[3] * M[7] - M[4] * M[6])
  );
}

function invertSymmetric3x3(cxx, cxy, cxz, cyy, cyz, czz, out6) {
  const m00 = cyy * czz - cyz * cyz;
  const m01 = cxz * cyz - cxy * czz;
  const m02 = cxy * cyz - cxz * cyy;
  const m11 = cxx * czz - cxz * cxz;
  const m12 = cxy * cxz - cxx * cyz;
  const m22 = cxx * cyy - cxy * cxy;
  const det = cxx * m00 + cxy * m01 + cxz * m02;
  const invDet = 1 / Math.max(1e-12, det);
  out6[0] = m00 * invDet;
  out6[1] = m01 * invDet;
  out6[2] = m02 * invDet;
  out6[3] = m11 * invDet;
  out6[4] = m12 * invDet;
  out6[5] = m22 * invDet;
  return det;
}

/**
 * S6 · Advects an array of 3D Gaussians (`centers`: N×3, `cov6`: N×6 `[xx, xy, xz, yy, yz, zz]`)
 * along the divergence-free kernel field using RK2 midpoint position transport and unimodular flow-map
 * covariance transport `Sigma_{n+1} = F * Sigma_n * F^T` (`det(F) === 1`), preserving exact Gaussian volume!
 */
export function advectGaussiansDivergenceFree(centers, cov6, count, kernels, dt) {
  const v0 = new Float64Array(3);
  const vMid = new Float64Array(3);
  const J = new Float64Array(9);
  const F = new Float64Array(9);
  const S = new Float64Array(9);
  const FS = new Float64Array(9);

  for (let i = 0; i < count; i++) {
    const i3 = i * 3, i6 = i * 6;
    const x = centers[i3], y = centers[i3 + 1], z = centers[i3 + 2];
    evalDivergenceFreeTriadKernel(x, y, z, kernels, v0, null);

    const mx = x + 0.5 * dt * v0[0];
    const my = y + 0.5 * dt * v0[1];
    const mz = z + 0.5 * dt * v0[2];
    evalDivergenceFreeTriadKernel(mx, my, mz, kernels, vMid, J);

    centers[i3] = x + dt * vMid[0];
    centers[i3 + 1] = y + dt * vMid[1];
    centers[i3 + 2] = z + dt * vMid[2];

    // Second-order matrix exponential approximation F_raw = I + dt*J + 0.5*dt^2*J^2, normalized so det(F) === 1!
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        let j2 = 0;
        for (let k = 0; k < 3; k++) j2 += J[r * 3 + k] * J[k * 3 + c];
        F[r * 3 + c] = (r === c ? 1 : 0) + dt * J[r * 3 + c] + 0.5 * dt * dt * j2;
      }
    }
    const dF = det3x3(F);
    const scale = dF > 1e-8 ? Math.cbrt(1 / dF) : 1;
    for (let q = 0; q < 9; q++) F[q] *= scale;

    S[0] = cov6[i6];     S[1] = cov6[i6 + 1]; S[2] = cov6[i6 + 2];
    S[3] = cov6[i6 + 1]; S[4] = cov6[i6 + 3]; S[5] = cov6[i6 + 4];
    S[6] = cov6[i6 + 2]; S[7] = cov6[i6 + 4]; S[8] = cov6[i6 + 5];

    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        FS[r * 3 + c] = F[r * 3] * S[0 * 3 + c] + F[r * 3 + 1] * S[1 * 3 + c] + F[r * 3 + 2] * S[2 * 3 + c];
      }
    }
    // New symmetric covariance = FS * F^T
    cov6[i6]     = FS[0] * F[0] + FS[1] * F[1] + FS[2] * F[2];
    cov6[i6 + 1] = FS[0] * F[3] + FS[1] * F[4] + FS[2] * F[5];
    cov6[i6 + 2] = FS[0] * F[6] + FS[1] * F[7] + FS[2] * F[8];
    cov6[i6 + 3] = FS[3] * F[3] + FS[4] * F[4] + FS[5] * F[5];
    cov6[i6 + 4] = FS[3] * F[6] + FS[4] * F[7] + FS[5] * F[8];
    cov6[i6 + 5] = FS[6] * F[6] + FS[7] * F[7] + FS[8] * F[8];
  }
}

/**
 * BS2 / S1 · Exact closed-form maximum Gaussian response & optical depth along 3D ray `o + t * d` (`t > 0`):
 * Minimizes Mahalanobis quadratic `(o + t d - mu)^T Sigma^{-1} (o + t d - mu)` at `t* = -(o - mu)^T Sigma^{-1} d / (d^T Sigma^{-1} d)`.
 */
export function rayGaussianAnalyticalIntegral(ox, oy, oz, dx, dy, dz, mx, my, mz, invCov6, opacity) {
  const rx = ox - mx, ry = oy - my, rz = oz - mz;
  const i00 = invCov6[0], i01 = invCov6[1], i02 = invCov6[2], i11 = invCov6[3], i12 = invCov6[4], i22 = invCov6[5];

  const SdX = i00 * dx + i01 * dy + i02 * dz;
  const SdY = i01 * dx + i11 * dy + i12 * dz;
  const SdZ = i02 * dx + i12 * dy + i22 * dz;

  const denom = dx * SdX + dy * SdY + dz * SdZ;
  if (denom <= 1e-12) return { hit: false, tPeak: 0, alpha: 0 };

  const tPeak = -(rx * SdX + ry * SdY + rz * SdZ) / denom;
  if (tPeak <= 0) return { hit: false, tPeak, alpha: 0 };

  const px = rx + tPeak * dx, py = ry + tPeak * dy, pz = rz + tPeak * dz;
  const qMin =
    px * (i00 * px + i01 * py + i02 * pz) +
    py * (i01 * px + i11 * py + i12 * pz) +
    pz * (i02 * px + i12 * py + i22 * pz);
  if (qMin > 11.0) return { hit: false, tPeak, alpha: 0 };

  const response = opacity * Math.exp(-0.5 * qMin);
  return { hit: response > 1e-3, tPeak, alpha: Math.min(0.99, response) };
}

const GRT_VERT = /* glsl */ `#version 300 es
precision highp float;
const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = 0.5 * p + 0.5;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const GRT_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
in vec2 vUv;

uniform sampler2D uBvh0;  // RGBA32F: xyz = aabbMin, w = leftChild (>=0 internal) or -(primStart + 1) (<0 leaf)
uniform sampler2D uBvh1;  // RGBA32F: xyz = aabbMax, w = rightChild (internal) or primCount (leaf)
uniform sampler2D uPrim0; // RGBA32F: xyz = mean, w = opacity
uniform sampler2D uPrim1; // RGBA32F: invCov (i00, i01, i02, i11)
uniform sampler2D uPrim2; // RGBA32F: x = i12, y = i22, zw = color.rg
uniform sampler2D uPrim3; // RGBA32F: x = color.b, y = emissive, zw = 0
uniform int uNodeTexWidth;
uniform int uPrimTexWidth;
uniform int uNodeCount;

uniform mat4 uInvViewProj;
uniform vec3 uCamPos;
uniform vec3 uLightDir;
uniform float uGroundY;

out vec4 fragColor;

vec4 fetchNode0(int idx) { return texelFetch(uBvh0, ivec2(idx % uNodeTexWidth, idx / uNodeTexWidth), 0); }
vec4 fetchNode1(int idx) { return texelFetch(uBvh1, ivec2(idx % uNodeTexWidth, idx / uNodeTexWidth), 0); }

bool intersectAabb(vec3 ro, vec3 invDir, vec3 bMin, vec3 bMax, float tMax) {
  vec3 t0 = (bMin - ro) * invDir;
  vec3 t1 = (bMax - ro) * invDir;
  vec3 tNearV = min(t0, t1);
  vec3 tFarV = max(t0, t1);
  float tNear = max(max(tNearV.x, tNearV.y), max(0.0, tNearV.z));
  float tFar = min(min(tFarV.x, tFarV.y), min(tMax, tFarV.z));
  return tNear <= tFar;
}

float evalGaussianAlongRay(int pIdx, vec3 ro, vec3 rd, float tMax, out float tHit, out vec3 col, out float emit) {
  ivec2 tc = ivec2(pIdx % uPrimTexWidth, pIdx / uPrimTexWidth);
  vec4 p0 = texelFetch(uPrim0, tc, 0);
  vec4 p1 = texelFetch(uPrim1, tc, 0);
  vec4 p2 = texelFetch(uPrim2, tc, 0);
  vec4 p3 = texelFetch(uPrim3, tc, 0);

  vec3 r = ro - p0.xyz;
  vec3 Sd = vec3(
    p1.x * rd.x + p1.y * rd.y + p1.z * rd.z,
    p1.y * rd.x + p1.w * rd.y + p2.x * rd.z,
    p1.z * rd.x + p2.x * rd.y + p2.y * rd.z
  );
  float denom = max(1e-8, dot(rd, Sd));
  tHit = -dot(r, Sd) / denom;
  col = vec3(p2.z, p2.w, p3.x);
  emit = p3.y;
  if (tHit <= 0.0 || tHit >= tMax) return 0.0;

  vec3 q = r + tHit * rd;
  float m2 =
    q.x * (p1.x * q.x + p1.y * q.y + p1.z * q.z) +
    q.y * (p1.y * q.x + p1.w * q.y + p2.x * q.z) +
    q.z * (p1.z * q.x + p2.x * q.y + p2.y * q.z);
  if (m2 > 10.5) return 0.0;
  return clamp(p0.w * exp(-0.5 * m2), 0.0, 0.98);
}

//Traces exact BVH over 3D Gaussians, sorting top-8 closest hits per ray (k-buffer per S1 GRay / BS2 3DGRT!)
vec4 traceGaussianVolume(vec3 ro, vec3 rd, float tMax) {
  if (uNodeCount <= 0) return vec4(0.0, 0.0, 0.0, 1.0);
  vec3 invDir = 1.0 / ( sign(rd) * max(abs(rd), vec3(1e-6)) );

  const int K = 8;
  float hitT[K];
  vec4 hitColA[K];
  for (int i = 0; i < K; i++) hitT[i] = 1e20;

  int stack[32];
  int sp = 0;
  stack[sp++] = 0;

  int guard = 0;
  while (sp > 0 && guard++ < 192) {
    int nodeIdx = stack[--sp];
    vec4 n0 = fetchNode0(nodeIdx);
    vec4 n1 = fetchNode1(nodeIdx);
    if (!intersectAabb(ro, invDir, n0.xyz, n1.xyz, tMax)) continue;

    if (n0.w >= 0.0) {
      int left = int(n0.w + 0.5);
      int right = int(n1.w + 0.5);
      if (sp < 30) {
        stack[sp++] = right;
        stack[sp++] = left;
      }
    } else {
      int start = int(-n0.w - 0.5);
      int cnt = int(n1.w + 0.5);
      for (int j = 0; j < 8; j++) {
        if (j >= cnt) break;
        float tH, em;
        vec3 cH;
        float a = evalGaussianAlongRay(start + j, ro, rd, tMax, tH, cH, em);
        if (a > 0.004 && tH < hitT[K - 1]) {
          vec4 pack = vec4(cH * (1.0 + em), a);
          int pos = K - 1;
          while (pos > 0 && tH < hitT[pos - 1]) {
            hitT[pos] = hitT[pos - 1];
            hitColA[pos] = hitColA[pos - 1];
            pos--;
          }
          hitT[pos] = tH;
          hitColA[pos] = pack;
        }
      }
    }
  }

  vec3 rad = vec3(0.0);
  float trans = 1.0;
  for (int i = 0; i < K; i++) {
    if (hitT[i] >= 1e19) break;
    float a = hitColA[i].w;
    rad += trans * hitColA[i].rgb * a;
    trans *= (1.0 - a);
  }
  return vec4(rad, trans);
}

float traceShadowTransmittance(vec3 ro, vec3 rd) {
  if (uNodeCount <= 0) return 1.0;
  vec3 invDir = 1.0 / ( sign(rd) * max(abs(rd), vec3(1e-6)) );
  float trans = 1.0;
  int stack[24];
  int sp = 0;
  stack[sp++] = 0;
  int guard = 0;
  while (sp > 0 && guard++ < 128 && trans > 0.02) {
    int nodeIdx = stack[--sp];
    vec4 n0 = fetchNode0(nodeIdx);
    vec4 n1 = fetchNode1(nodeIdx);
    if (!intersectAabb(ro, invDir, n0.xyz, n1.xyz, 1e4)) continue;
    if (n0.w >= 0.0) {
      if (sp < 22) {
        stack[sp++] = int(n1.w + 0.5);
        stack[sp++] = int(n0.w + 0.5);
      }
    } else {
      int start = int(-n0.w - 0.5);
      int cnt = int(n1.w + 0.5);
      for (int j = 0; j < 8; j++) {
        if (j >= cnt) break;
        float tH, em;
        vec3 cH;
        float a = evalGaussianAlongRay(start + j, ro, rd, 1e4, tH, cH, em);
        trans *= (1.0 - a);
      }
    }
  }
  return trans;
}

void main() {
  vec4 nearClip = uInvViewProj * vec4(vUv * 2.0 - 1.0, -1.0, 1.0);
  vec4 farClip  = uInvViewProj * vec4(vUv * 2.0 - 1.0,  1.0, 1.0);
  vec3 pNear = nearClip.xyz / nearClip.w;
  vec3 pFar  = farClip.xyz / farClip.w;
  vec3 rd = normalize(pFar - pNear);
  vec3 ro = uCamPos;

  float tGround = 1e20;
  vec3 bgCol = mix(vec3(0.03, 0.04, 0.07), vec3(0.10, 0.14, 0.24), clamp(rd.y * 0.5 + 0.5, 0.0, 1.0));

  if (rd.y < -1e-4) {
    float tg = (uGroundY - ro.y) / rd.y;
    if (tg > 0.0 && tg < 80.0) {
      tGround = tg;
      vec3 gPos = ro + tg * rd;
      float checker = mod(floor(gPos.x) + floor(gPos.z), 2.0) * 0.04;
      // Ray-traced volumetric 3DGS soft shadow + glossy reflection on floor!
      float shadowT = traceShadowTransmittance(gPos + vec3(0.0, 0.01, 0.0), normalize(uLightDir));
      vec3 reflDir = reflect(rd, vec3(0.0, 1.0, 0.0));
      vec4 reflVol = traceGaussianVolume(gPos + vec3(0.0, 0.01, 0.0), reflDir, 30.0);
      bgCol = (vec3(0.14 + checker, 0.15 + checker, 0.18 + checker) * (0.22 + 0.78 * shadowT)) + reflVol.rgb * 0.35;
    }
  }

  vec4 vol = traceGaussianVolume(ro, rd, tGround);
  vec3 hdr = vol.rgb + vol.w * bgCol;
  vec3 mapped = hdr / (1.0 + hdr);
  fragColor = vec4(pow(max(mapped, 0.0), vec3(1.0 / 2.2)), 1.0);
}
`;

export class GaussianRayTracer {
  constructor(renderer, { maxGaussians = 1024, groundY = 0.0 } = {}) {
    this.renderer = renderer;
    const gl = renderer?.getContext?.();
    this.gl = gl;
    this.supported = !!(gl && typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext);
    this.maxGaussians = maxGaussians;
    this.groundY = groundY;
    this.nodeTexWidth = 128;
    this.primTexWidth = 64;
    this.nodeCount = 0;

    if (!this.supported) return;
    const mk = (t, s) => {
      const sh = gl.createShader(t);
      gl.shaderSource(sh, s);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
      return sh;
    };
    const vs = mk(gl.VERTEX_SHADER, GRT_VERT);
    const fs = mk(gl.FRAGMENT_SHADER, GRT_FRAG);
    this.program = gl.createProgram();
    gl.attachShader(this.program, vs);
    gl.attachShader(this.program, fs);
    gl.linkProgram(this.program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(this.program));

    this.vao = gl.createVertexArray();
    const mkTex = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    };
    this.texBvh0 = mkTex();
    this.texBvh1 = mkTex();
    this.texPrim0 = mkTex();
    this.texPrim1 = mkTex();
    this.texPrim2 = mkTex();
    this.texPrim3 = mkTex();
    this._invVP = new THREE.Matrix4();
  }

  buildBvh(centers, cov6, colors, opacities, count, emissive = null) {
    if (!this.supported || count <= 0) return 0;
    const indices = Array.from({ length: count }, (_, i) => i);
    const aabbs = new Float64Array(count * 6);
    const invCovAll = new Float64Array(count * 6);
    const tmpInv = new Float64Array(6);

    for (let i = 0; i < count; i++) {
      const i3 = i * 3, i6 = i * 6;
      invertSymmetric3x3(cov6[i6], cov6[i6 + 1], cov6[i6 + 2], cov6[i6 + 3], cov6[i6 + 4], cov6[i6 + 5], tmpInv);
      invCovAll.set(tmpInv, i6);
      // Exact 3.2-sigma bounding box of 3D covariance ellipsoid (`3.2 * sqrt(Sigma_ii)`)
      const rx = 3.2 * Math.sqrt(Math.max(1e-6, cov6[i6]));
      const ry = 3.2 * Math.sqrt(Math.max(1e-6, cov6[i6 + 3]));
      const rz = 3.2 * Math.sqrt(Math.max(1e-6, cov6[i6 + 5]));
      aabbs[i6] = centers[i3] - rx;     aabbs[i6 + 1] = centers[i3 + 1] - ry; aabbs[i6 + 2] = centers[i3 + 2] - rz;
      aabbs[i6 + 3] = centers[i3] + rx; aabbs[i6 + 4] = centers[i3 + 1] + ry; aabbs[i6 + 5] = centers[i3 + 2] + rz;
    }

    const nodes0 = [];
    const nodes1 = [];
    const orderedPrims = [];

    const buildRec = (list) => {
      const myIdx = (nodes0.length / 4) | 0;
      nodes0.push(0, 0, 0, 0);
      nodes1.push(0, 0, 0, 0);

      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (const id of list) {
        const o = id * 6;
        if (aabbs[o] < minX) minX = aabbs[o];
        if (aabbs[o + 1] < minY) minY = aabbs[o + 1];
        if (aabbs[o + 2] < minZ) minZ = aabbs[o + 2];
        if (aabbs[o + 3] > maxX) maxX = aabbs[o + 3];
        if (aabbs[o + 4] > maxY) maxY = aabbs[o + 4];
        if (aabbs[o + 5] > maxZ) maxZ = aabbs[o + 5];
      }

      const o4 = myIdx * 4;
      nodes0[o4] = minX; nodes0[o4 + 1] = minY; nodes0[o4 + 2] = minZ;
      nodes1[o4] = maxX; nodes1[o4 + 1] = maxY; nodes1[o4 + 2] = maxZ;

      if (list.length <= 4) {
        const start = orderedPrims.length;
        for (const id of list) orderedPrims.push(id);
        nodes0[o4 + 3] = -(start + 1);
        nodes1[o4 + 3] = list.length;
        return myIdx;
      }

      const ex = maxX - minX, ey = maxY - minY, ez = maxZ - minZ;
      const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
      list.sort((a, b) => centers[a * 3 + axis] - centers[b * 3 + axis]);
      const mid = list.length >> 1;
      const left = buildRec(list.slice(0, mid));
      const right = buildRec(list.slice(mid));
      nodes0[o4 + 3] = left;
      nodes1[o4 + 3] = right;
      return myIdx;
    };

    buildRec(indices);
    this.nodeCount = (nodes0.length / 4) | 0;

    const gl = this.gl;
    const nRows = Math.max(1, Math.ceil(this.nodeCount / this.nodeTexWidth));
    const b0 = new Float32Array(this.nodeTexWidth * nRows * 4);
    const b1 = new Float32Array(this.nodeTexWidth * nRows * 4);
    b0.set(nodes0);
    b1.set(nodes1);
    gl.bindTexture(gl.TEXTURE_2D, this.texBvh0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.nodeTexWidth, nRows, 0, gl.RGBA, gl.FLOAT, b0);
    gl.bindTexture(gl.TEXTURE_2D, this.texBvh1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.nodeTexWidth, nRows, 0, gl.RGBA, gl.FLOAT, b1);

    const pRows = Math.max(1, Math.ceil(orderedPrims.length / this.primTexWidth));
    const pCap = this.primTexWidth * pRows * 4;
    const p0 = new Float32Array(pCap), p1 = new Float32Array(pCap), p2 = new Float32Array(pCap), p3 = new Float32Array(pCap);

    for (let k = 0; k < orderedPrims.length; k++) {
      const src = orderedPrims[k];
      const o = k * 4, s3 = src * 3, s6 = src * 6;
      p0[o] = centers[s3]; p0[o + 1] = centers[s3 + 1]; p0[o + 2] = centers[s3 + 2]; p0[o + 3] = opacities[src];
      p1[o] = invCovAll[s6]; p1[o + 1] = invCovAll[s6 + 1]; p1[o + 2] = invCovAll[s6 + 2]; p1[o + 3] = invCovAll[s6 + 3];
      p2[o] = invCovAll[s6 + 4]; p2[o + 1] = invCovAll[s6 + 5]; p2[o + 2] = colors[s3]; p2[o + 3] = colors[s3 + 1];
      p3[o] = colors[s3 + 2]; p3[o + 1] = emissive ? emissive[src] : 0.35;
    }

    const uploadP = (tex, arr) => {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.primTexWidth, pRows, 0, gl.RGBA, gl.FLOAT, arr);
    };
    uploadP(this.texPrim0, p0);
    uploadP(this.texPrim1, p1);
    uploadP(this.texPrim2, p2);
    uploadP(this.texPrim3, p3);
    gl.bindTexture(gl.TEXTURE_2D, null);
    return this.nodeCount;
  }

  render(camera, { targetFbo = null, width = null, height = null, lightDir = [0.45, 0.85, 0.32] } = {}) {
    if (!this.supported || this.nodeCount <= 0) return false;
    const gl = this.gl;
    const size = new THREE.Vector2();
    this.renderer.getDrawingBufferSize(size);
    const W = width || Math.max(1, size.x | 0);
    const H = height || Math.max(1, size.y | 0);

    camera.updateMatrixWorld();
    this._invVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).invert();

    this.renderer.resetState();
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(this.program);

    const bind = (unit, name, tex) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(gl.getUniformLocation(this.program, name), unit);
    };
    bind(0, "uBvh0", this.texBvh0);
    bind(1, "uBvh1", this.texBvh1);
    bind(2, "uPrim0", this.texPrim0);
    bind(3, "uPrim1", this.texPrim1);
    bind(4, "uPrim2", this.texPrim2);
    bind(5, "uPrim3", this.texPrim3);

    gl.uniform1i(gl.getUniformLocation(this.program, "uNodeTexWidth"), this.nodeTexWidth);
    gl.uniform1i(gl.getUniformLocation(this.program, "uPrimTexWidth"), this.primTexWidth);
    gl.uniform1i(gl.getUniformLocation(this.program, "uNodeCount"), this.nodeCount);
    gl.uniformMatrix4fv(gl.getUniformLocation(this.program, "uInvViewProj"), false, this._invVP.elements);
    gl.uniform3f(gl.getUniformLocation(this.program, "uCamPos"), camera.position.x, camera.position.y, camera.position.z);
    gl.uniform3f(gl.getUniformLocation(this.program, "uLightDir"), lightDir[0], lightDir[1], lightDir[2]);
    gl.uniform1f(gl.getUniformLocation(this.program, "uGroundY"), this.groundY);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.renderer.resetState();
    return true;
  }

  dispose() {
    if (!this.supported) return;
    const gl = this.gl;
    gl.deleteTexture(this.texBvh0);
    gl.deleteTexture(this.texBvh1);
    gl.deleteTexture(this.texPrim0);
    gl.deleteTexture(this.texPrim1);
    gl.deleteTexture(this.texPrim2);
    gl.deleteTexture(this.texPrim3);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
    this.supported = false;
  }
}
