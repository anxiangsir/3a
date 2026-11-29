// Classical Precomputed Global Illumination & Parametric Lightmaps for 3a.js:
//   - G6 · Spherical Gaussians (SG, Wang et al. SIGGRAPH 2009) & Anisotropic Spherical Gaussians
//          (ASG, Xu et al. SIGGRAPH Asia 2013): closed-form spherical inner products, fitted clamped-cosine
//          diffuse irradiance, GGX NDF -> SG specular warp, and WebGL2 `onBeforeCompile` shader evaluation.
//   - G7 · Efficient Parametric RGBV Lightmap runtime shader decoder: reconstructs 3 dynamically re-weightable
//          directional/time-of-day light channels (e.g. Sun, Sky, Torch) from a single RGBA8 luminance texture
//          plus cubic polynomial chromaticity curves (`TimeOfDayController`-compatible, zero neural networks!).
import * as THREE from "three";

// ============================================================================
// 1. Classical Spherical Gaussians (SG) & Anisotropic Spherical Gaussians (ASG)
//    G(v; axis, sharpness, amplitude) = amplitude * exp(sharpness * (dot(v, axis) - 1))
// ============================================================================

/** Evaluates a Spherical Gaussian lobe `G(v)` in direction unit vector `v = [vx, vy, vz]`. */
export function evalSphericalGaussian(lobe, vx, vy, vz) {
  const d = vx * lobe.axis[0] + vy * lobe.axis[1] + vz * lobe.axis[2];
  const e = Math.exp(lobe.sharpness * (d - 1));
  return [lobe.amplitude[0] * e, lobe.amplitude[1] * e, lobe.amplitude[2] * e];
}

/** Exact closed-form product of two Spherical Gaussians `G1 * G2` (itself an exact Spherical Gaussian!). */
export function sgProduct(g1, g2) {
  const l1 = g1.sharpness, l2 = g2.sharpness;
  const umX = l1 * g1.axis[0] + l2 * g2.axis[0];
  const umY = l1 * g1.axis[1] + l2 * g2.axis[1];
  const umZ = l1 * g1.axis[2] + l2 * g2.axis[2];
  const umLen = Math.hypot(umX, umY, umZ);
  const lm = l1 + l2;
  const scale = Math.exp(umLen - lm);
  const axis = umLen > 1e-8 ? [umX / umLen, umY / umLen, umZ / umLen] : [0, 1, 0];
  return {
    axis,
    sharpness: umLen,
    amplitude: [
      g1.amplitude[0] * g2.amplitude[0] * scale,
      g1.amplitude[1] * g2.amplitude[1] * scale,
      g1.amplitude[2] * g2.amplitude[2] * scale,
    ],
  };
}

/** Exact closed-form integral over the entire unit sphere `S^2` of the inner product `<G1, G2>`. */
export function sgInnerProduct(g1, g2) {
  const l1 = g1.sharpness, l2 = g2.sharpness;
  const umX = l1 * g1.axis[0] + l2 * g2.axis[0];
  const umY = l1 * g1.axis[1] + l2 * g2.axis[1];
  const umZ = l1 * g1.axis[2] + l2 * g2.axis[2];
  const dm = Math.hypot(umX, umY, umZ);
  const expo = Math.exp(dm - l1 - l2);
  const other = 1.0 - Math.exp(-2.0 * dm);
  const factor = dm > 1e-6 ? (2.0 * Math.PI * expo * other) / dm : 4.0 * Math.PI * Math.exp(-l1 - l2);
  return [
    g1.amplitude[0] * g2.amplitude[0] * factor,
    g1.amplitude[1] * g2.amplitude[1] * factor,
    g1.amplitude[2] * g2.amplitude[2] * factor,
  ];
}

/**
 * Hill (2016) / Neubelt-Pettineo analytical fitted diffuse clamped-cosine irradiance `int_{S^2} L_SG(w) max(n.w, 0) dw`
 * in constant O(1) operations without Monte Carlo noise!
 */
export function sgIrradianceFitted(lobe, nx, ny, nz) {
  const muDotN = lobe.axis[0] * nx + lobe.axis[1] * ny + lobe.axis[2] * nz;
  const lambda = Math.max(0.01, lobe.sharpness);
  const c0 = 0.36;
  const c1 = 1.0 / (4.0 * c0);

  const eml = Math.exp(-lambda);
  const em2l = eml * eml;
  const rl = 1.0 / lambda;

  const scale = 1.0 + 2.0 * em2l - rl;
  const bias = (eml - em2l) * rl - em2l;

  const x = Math.sqrt(1.0 - scale);
  const x0 = c0 * muDotN;
  const x1 = c1 * x;
  const n = x0 + x1;
  const y = Math.abs(x0) <= x1 ? (n * n) / Math.max(1e-6, x) : Math.max(0, muDotN);
  const result = scale * y + bias;

  // Multiply by integral of SG over sphere `(2 * PI / lambda) * (1 - exp(-2 * lambda))`
  const integral = (2.0 * Math.PI * (1.0 - em2l)) / lambda;
  const irr = Math.max(0, result * integral);
  return [lobe.amplitude[0] * irr, lobe.amplitude[1] * irr, lobe.amplitude[2] * irr];
}

/**
 * Xu et al. (SIGGRAPH Asia 2013) Anisotropic Spherical Gaussian (ASG):
 * `ASG(v; zAxis, xTangent, yBitangent, lambdaX, lambdaY, amp) = amp * max(v.zAxis, 0) * exp(-lambdaX*(v.x)^2 - lambdaY*(v.y)^2)`
 */
export function evalAnisotropicSG(asg, vx, vy, vz) {
  const vzLocal = vx * asg.zAxis[0] + vy * asg.zAxis[1] + vz * asg.zAxis[2];
  if (vzLocal <= 0) return [0, 0, 0];
  const vxLocal = vx * asg.xAxis[0] + vy * asg.xAxis[1] + vz * asg.xAxis[2];
  const vyLocal = vx * asg.yAxis[0] + vy * asg.yAxis[1] + vz * asg.yAxis[2];
  const e = vzLocal * Math.exp(-asg.lambdaX * vxLocal * vxLocal - asg.lambdaY * vyLocal * vyLocal);
  return [asg.amplitude[0] * e, asg.amplitude[1] * e, asg.amplitude[2] * e];
}

/**
 * Closed-form GGX NDF -> Spherical Gaussian specular reflection warp (Wang et al. 2009):
 * Approximates the reflected GGX microfacet lobe for surface normal `N`, view vector `V`, and roughness `alpha`
 * as a single SG lobe, then integrates analytically against incident SG environment lobes!
 */
export function sgSpecularGgx(lobe, nx, ny, nz, vx, vy, vz, roughness, f0 = 0.04) {
  const alpha = Math.max(0.03, roughness * roughness);
  const alpha2 = alpha * alpha;
  const ndotv = Math.max(0.001, nx * vx + ny * vy + nz * vz);

  // Reflected direction R = 2 * (N.V) * N - V
  const rx = 2 * ndotv * nx - vx;
  const ry = 2 * ndotv * ny - vy;
  const rz = 2 * ndotv * nz - vz;

  // Spherical Gaussian approximation of GGX NDF warped by reflection Jacobian `1 / (4 * |N.V|)`
  const ndfSharpness = 2.0 / Math.max(1e-4, alpha2);
  const warpedSharpness = ndfSharpness / (4.0 * ndotv);
  const specLobe = {
    axis: [rx, ry, rz],
    sharpness: warpedSharpness,
    amplitude: [1 / (Math.PI * alpha2), 1 / (Math.PI * alpha2), 1 / (Math.PI * alpha2)],
  };

  const inner = sgInnerProduct(specLobe, lobe);
  const fresnel = f0 + (1 - f0) * Math.pow(1 - ndotv, 5);
  // Smith-GGX single masking-shadowing × cosine weight
  const kG = alpha2;
  const g1V = (2 * ndotv) / (ndotv + Math.sqrt(kG + (1 - kG) * ndotv * ndotv));
  const weight = fresnel * g1V * 0.25;
  return [inner[0] * weight, inner[1] * weight, inner[2] * weight];
}

/**
 * Fits `lobeCount` Spherical Gaussians on a Fibonacci sphere to an arbitrary radiance function `sampleEnv(dx, dy, dz)`
 * via classical regularized linear least squares (projection onto fixed SG basis + non-negative refinement).
 */
export function fitSphericalGaussianProbe(sampleEnv, { lobeCount = 8, sharpness = 4.5, sampleCount = 128 } = {}) {
  const golden = Math.PI * (3 - Math.sqrt(5));
  const axes = [];
  for (let i = 0; i < lobeCount; i++) {
    const y = 1 - (2 * (i + 0.5)) / lobeCount;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = golden * i;
    axes.push([Math.cos(phi) * r, y, Math.sin(phi) * r]);
  }

  // Gram matrix `G_ij = sum_s b_i(w_s) b_j(w_s)` and RHS `B_i = sum_s b_i(w_s) L(w_s)`
  const G = new Float64Array(lobeCount * lobeCount);
  const rhsR = new Float64Array(lobeCount);
  const rhsG = new Float64Array(lobeCount);
  const rhsB = new Float64Array(lobeCount);
  const basisVals = new Float64Array(lobeCount);

  for (let s = 0; s < sampleCount; s++) {
    const y = 1 - (2 * (s + 0.5)) / sampleCount;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const phi = golden * s;
    const dx = Math.cos(phi) * r, dy = y, dz = Math.sin(phi) * r;
    const rgb = sampleEnv(dx, dy, dz);

    for (let i = 0; i < lobeCount; i++) {
      const dot = dx * axes[i][0] + dy * axes[i][1] + dz * axes[i][2];
      basisVals[i] = Math.exp(sharpness * (dot - 1));
    }
    for (let i = 0; i < lobeCount; i++) {
      const bi = basisVals[i];
      rhsR[i] += bi * rgb[0];
      rhsG[i] += bi * rgb[1];
      rhsB[i] += bi * rgb[2];
      for (let j = i; j < lobeCount; j++) {
        G[i * lobeCount + j] += bi * basisVals[j];
      }
    }
  }

  for (let i = 0; i < lobeCount; i++) {
    G[i * lobeCount + i] += sampleCount * 1e-3; // Tikhonov ridge
    for (let j = i + 1; j < lobeCount; j++) G[j * lobeCount + i] = G[i * lobeCount + j];
  }

  // Non-negative Gauss-Seidel coordinate projection (`50` sweeps, <0.05ms for 8 lobes)
  const ampR = new Float64Array(lobeCount);
  const ampG = new Float64Array(lobeCount);
  const ampB = new Float64Array(lobeCount);
  for (let sweep = 0; sweep < 50; sweep++) {
    for (let i = 0; i < lobeCount; i++) {
      let sr = rhsR[i], sg = rhsG[i], sb = rhsB[i];
      for (let j = 0; j < lobeCount; j++) {
        if (i === j) continue;
        const gij = G[i * lobeCount + j];
        sr -= gij * ampR[j];
        sg -= gij * ampG[j];
        sb -= gij * ampB[j];
      }
      const diag = G[i * lobeCount + i];
      ampR[i] = Math.max(0, sr / diag);
      ampG[i] = Math.max(0, sg / diag);
      ampB[i] = Math.max(0, sb / diag);
    }
  }

  return axes.map((axis, i) => ({
    axis,
    sharpness,
    amplitude: [ampR[i], ampG[i], ampB[i]],
  }));
}

export const SG_GI_GLSL = /* glsl */ `
uniform vec4 uSgAxisSharp[SG_COUNT]; // xyz = world unit axis, w = sharpness
uniform vec3 uSgAmplitude[SG_COUNT]; // linear HDR RGB amplitude

vec3 evalSgDiffuseIrradiance(vec3 N) {
  vec3 acc = vec3(0.0);
  for (int i = 0; i < SG_COUNT; i++) {
    vec3 axis = uSgAxisSharp[i].xyz;
    float lambda = max(0.05, uSgAxisSharp[i].w);
    float muDotN = dot(axis, N);
    float eml = exp(-lambda);
    float em2l = eml * eml;
    float rl = 1.0 / lambda;
    float scale = 1.0 + 2.0 * em2l - rl;
    float bias = (eml - em2l) * rl - em2l;
    float x = sqrt(max(1e-5, 1.0 - scale));
    float x0 = 0.36 * muDotN;
    float x1 = x / 1.44;
    float n = x0 + x1;
    float y = (abs(x0) <= x1) ? (n * n) / x : max(0.0, muDotN);
    float integral = 6.2831853 * (1.0 - em2l) * rl;
    acc += uSgAmplitude[i] * max(0.0, (scale * y + bias) * integral);
  }
  return acc;
}
`;

// ============================================================================
// 2. G7 · Parametric RGBV Lightmap Runtime Material Patch (`patchParametricRgbvLightmap`)
//    Reconstructs 3 dynamically weighted light groups from 1 RGBA8 luminance texture + cubic chroma polynomials!
// ============================================================================
export function patchParametricRgbvLightmap(material, {
  vMapTexture,
  polyCoeffs, // Array of 3 channels, each 12 floats: [r0,g0,b0, r1,g1,b1, r2,g2,b2, r3,g3,b3]
  maxLuma = [4.0, 4.0, 4.0],
  weights = new THREE.Vector3(1.0, 1.0, 1.0),
}) {
  const c0 = polyCoeffs[0], c1 = polyCoeffs[1], c2 = polyCoeffs[2];
  const uniforms = {
    uEplVMap: { value: vMapTexture },
    uEplWeights: { value: weights.isVector3 ? weights : new THREE.Vector3(...weights) },
    uEplMaxLuma: { value: new THREE.Vector3(...maxLuma) },
    uEplPoly0: { value: [new THREE.Vector3(c0[0], c0[1], c0[2]), new THREE.Vector3(c0[3], c0[4], c0[5]), new THREE.Vector3(c0[6], c0[7], c0[8]), new THREE.Vector3(c0[9], c0[10], c0[11])] },
    uEplPoly1: { value: [new THREE.Vector3(c1[0], c1[1], c1[2]), new THREE.Vector3(c1[3], c1[4], c1[5]), new THREE.Vector3(c1[6], c1[7], c1[8]), new THREE.Vector3(c1[9], c1[10], c1[11])] },
    uEplPoly2: { value: [new THREE.Vector3(c2[0], c2[1], c2[2]), new THREE.Vector3(c2[3], c2[4], c2[5]), new THREE.Vector3(c2[6], c2[7], c2[8]), new THREE.Vector3(c2[9], c2[10], c2[11])] },
  };

  const prev = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    prev?.call(material, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vEplUv;")
      .replace("#include <uv_vertex>", "#include <uv_vertex>\nvEplUv = uv;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec2 vEplUv;
        uniform sampler2D uEplVMap;
        uniform vec3 uEplWeights, uEplMaxLuma;
        uniform vec3 uEplPoly0[4], uEplPoly1[4], uEplPoly2[4];
        vec3 evalEplChroma(vec3 p[4], float vNorm) {
          float v2 = vNorm * vNorm;
          return max(vec3(0.0), p[0] + p[1] * vNorm + p[2] * v2 + p[3] * (v2 * vNorm));
        }`,
      )
      .replace(
        "#include <lights_fragment_end>",
        `#include <lights_fragment_end>
        vec3 vEnc = texture2D(uEplVMap, vEplUv).rgb;
        // Perceptually calibrated gamma-2.0 luminance decode + cubic chromaticity prediction
        vec3 vLin = vEnc * vEnc * uEplMaxLuma;
        vec3 eplIrr =
          uEplWeights.x * vLin.x * evalEplChroma(uEplPoly0, vEnc.x) +
          uEplWeights.y * vLin.y * evalEplChroma(uEplPoly1, vEnc.y) +
          uEplWeights.z * vLin.z * evalEplChroma(uEplPoly2, vEnc.z);
        reflectedLight.indirectDiffuse += eplIrr * diffuseColor.rgb * RECIPROCAL_PI;`,
      );
  };
  material.customProgramCacheKey = () => "3a-epl-rgbv-v1";
  material.needsUpdate = true;
  return uniforms;
}
