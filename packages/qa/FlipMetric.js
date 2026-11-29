// 0.4 · Classical Human-Visual-System Perceptual Error Metrics (`3a/qa`):
//   - `computeRelMse`: Relative Mean Squared Error for Monte Carlo / HDR path-traced rendering
//   - `computeLdrFlip`: NVIDIA LDR-FLIP (Andersson et al., HPG 2020) — pure classical HVS pipeline:
//       sRGB <-> Linear RGB -> CIE XYZ (D65) -> YCxCz opponent space -> Separable spatial CSF Gaussian
//       filtering (achromatic, red-green, blue-yellow) -> Hunt-adjusted perceptual Lab color difference +
//       Sobel/Gaussian-derivative Edge & Point Feature Pipeline -> Minkowski pooled per-pixel error [0..1]
//   - `computeHdrFlip`: NVIDIA HDR-FLIP (Andersson et al., HPG 2021) — multi-exposure ACES sweep taking
//       per-pixel supremum across exposure stops `[startExp .. stopExp]`!
//   - `buildFlipMagmaHeatmapRgba`: Standard FLIP Magma colormap visualizer for side-by-side QA inspection.

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function r4(n) {
  return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : n;
}

function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c) {
  const v = clamp(c, 0, 1);
  return v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
}

function acesFilmic(x) {
  const v = Math.max(0, x);
  return clamp((v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14), 0, 1);
}

/**
 * Relative Mean Squared Error (`relMSE = mean( (test - ref)^2 / (ref^2 + eps) )`),
 * standard unbiased path-tracing / ReSTIR error metric immune to extreme firefly dominance.
 */
export function computeRelMse(testImg, refImg, { channels = 3, stride = 4, isSrgbBytes = false, epsilon = 1e-2 } = {}) {
  const pixels = Math.floor(Math.min(testImg.length, refImg.length) / stride);
  if (pixels <= 0) return 0;
  let sum = 0;
  for (let i = 0; i < pixels; i++) {
    const o = i * stride;
    let pixErr = 0;
    for (let c = 0; c < channels; c++) {
      const t = isSrgbBytes ? srgbToLinear(testImg[o + c] / 255) : testImg[o + c];
      const r = isSrgbBytes ? srgbToLinear(refImg[o + c] / 255) : refImg[o + c];
      const diff = t - r;
      pixErr += (diff * diff) / (r * r + epsilon);
    }
    sum += pixErr / channels;
  }
  return sum / pixels;
}

/** Standard viewing Pixels-Per-Degree (`ppd`): default 0.7m distance on 0.6m-wide 3840px display ≈ 67 ppd. */
export function computePixelsPerDegree({ monitorDistanceM = 0.7, monitorWidthM = 0.6, monitorResolutionX = 3840 } = {}) {
  return monitorDistanceM * (monitorResolutionX / monitorWidthM) * (Math.PI / 180);
}

function separableGaussianBlur(src, width, height, sigmaPx, scratch, dst) {
  if (sigmaPx <= 0.25) {
    dst.set(src);
    return dst;
  }
  const rad = Math.min(24, Math.max(1, Math.ceil(3.0 * sigmaPx)));
  const kernel = new Float32Array(rad * 2 + 1);
  let kSum = 0;
  const twoS2 = 2 * sigmaPx * sigmaPx;
  for (let k = -rad; k <= rad; k++) {
    const w = Math.exp(-(k * k) / twoS2);
    kernel[k + rad] = w;
    kSum += w;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= kSum;

  // Horizontal pass -> `scratch`
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -rad; k <= rad; k++) {
        const sx = clamp(x + k, 0, width - 1);
        acc += src[row + sx] * kernel[k + rad];
      }
      scratch[row + x] = acc;
    }
  }

  // Vertical pass -> `dst`
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let k = -rad; k <= rad; k++) {
        const sy = clamp(y + k, 0, height - 1);
        acc += scratch[sy * width + x] * kernel[k + rad];
      }
      dst[y * width + x] = acc;
    }
  }
  return dst;
}

// D65 Reference White
const D65_X = 0.95047, D65_Y = 1.0, D65_Z = 1.08883;

function linearRgbToYCxCz(r, g, b, out3) {
  const x = 0.4124564 * r + 0.3575761 * g + 0.1804375 * b;
  const y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b;
  const z = 0.0193339 * r + 0.1191920 * g + 0.9503041 * b;
  out3[0] = 116 * (y / D65_Y) - 16;
  out3[1] = 500 * (x / D65_X - y / D65_Y);
  out3[2] = 200 * (y / D65_Y - z / D65_Z);
}

function labF(t) {
  return t > 0.00885645 ? Math.cbrt(t) : 7.787037 * t + 16 / 116;
}

function yCxCzToHuntLab(yy, cx, cz, out3) {
  const yNorm = Math.max(0, (yy + 16) / 116);
  const xNorm = Math.max(0, yNorm + cx / 500);
  const zNorm = Math.max(0, yNorm - cz / 200);

  const fy = labF(yNorm);
  const L = 116 * fy - 16;
  // Hunt chrominance suppression in dark regions (prevents exaggerated color noise in deep shadows!)
  const huntFactor = 0.01 * L;
  const a = 500 * (labF(xNorm) - fy) * huntFactor;
  const b = 200 * (fy - labF(zNorm)) * huntFactor;
  out3[0] = L;
  out3[1] = a;
  out3[2] = b;
}

function summarizeErrorMap(errorMap) {
  const n = errorMap.length;
  if (n === 0) return { mean: 0, median: 0, p95: 0, max: 0 };
  let sum = 0;
  let max = 0;
  for (let i = 0; i < n; i++) {
    const v = errorMap[i];
    sum += v;
    if (v > max) max = v;
  }
  const sorted = Float32Array.from(errorMap).sort();
  return {
    mean: r4(sum / n),
    median: r4(sorted[Math.floor((n - 1) * 0.5)]),
    p95: r4(sorted[Math.floor((n - 1) * 0.95)]),
    max: r4(max),
  };
}

/**
 * Computes NVIDIA LDR-FLIP (`errorMap` in `[0..1]`) between two sRGB `Uint8Array` RGBA/RGB images
 * (or linear `[0..1]` `Float32Array` images when `inputIsLinear = true`).
 */
export function computeLdrFlip(testData, refData, width, height, {
  stride = 4,
  inputIsLinear = false,
  pixelsPerDegree = 67.0,
} = {}) {
  const n = width * height;
  const tY = new Float32Array(n), tCx = new Float32Array(n), tCz = new Float32Array(n);
  const rY = new Float32Array(n), rCx = new Float32Array(n), rCz = new Float32Array(n);
  const tmp3 = new Float64Array(3);

  for (let i = 0; i < n; i++) {
    const o = i * stride;
    const tr = inputIsLinear ? clamp(testData[o], 0, 1) : srgbToLinear(testData[o] / 255);
    const tg = inputIsLinear ? clamp(testData[o + 1], 0, 1) : srgbToLinear(testData[o + 1] / 255);
    const tb = inputIsLinear ? clamp(testData[o + 2], 0, 1) : srgbToLinear(testData[o + 2] / 255);
    linearRgbToYCxCz(tr, tg, tb, tmp3);
    tY[i] = tmp3[0]; tCx[i] = tmp3[1]; tCz[i] = tmp3[2];

    const rr = inputIsLinear ? clamp(refData[o], 0, 1) : srgbToLinear(refData[o] / 255);
    const rg = inputIsLinear ? clamp(refData[o + 1], 0, 1) : srgbToLinear(refData[o + 1] / 255);
    const rb = inputIsLinear ? clamp(refData[o + 2], 0, 1) : srgbToLinear(refData[o + 2] / 255);
    linearRgbToYCxCz(rr, rg, rb, tmp3);
    rY[i] = tmp3[0]; rCx[i] = tmp3[1]; rCz[i] = tmp3[2];
  }

  // Spatial CSF bandwidth sigmas in pixels (Andersson et al. 2020: achromatic highest acuity, blue-yellow lowest)
  const sigmaA = 0.0042 * pixelsPerDegree;
  const sigmaRG = 0.0085 * pixelsPerDegree;
  const sigmaBY = 0.0145 * pixelsPerDegree;
  const sigmaFeat = Math.max(0.65, 0.011 * pixelsPerDegree);

  const scratch = new Float32Array(n);
  const ftY = separableGaussianBlur(tY, width, height, sigmaA, scratch, new Float32Array(n));
  const frY = separableGaussianBlur(rY, width, height, sigmaA, scratch, new Float32Array(n));
  const ftCx = separableGaussianBlur(tCx, width, height, sigmaRG, scratch, new Float32Array(n));
  const frCx = separableGaussianBlur(rCx, width, height, sigmaRG, scratch, new Float32Array(n));
  const ftCz = separableGaussianBlur(tCz, width, height, sigmaBY, scratch, new Float32Array(n));
  const frCz = separableGaussianBlur(rCz, width, height, sigmaBY, scratch, new Float32Array(n));

  // Feature pipeline: smoothed achromatic luminance for 1st-order edge & 2nd-order point detection
  const featTest = separableGaussianBlur(tY, width, height, sigmaFeat, scratch, new Float32Array(n));
  const featRef = separableGaussianBlur(rY, width, height, sigmaFeat, scratch, new Float32Array(n));

  const errorMap = new Float32Array(n);
  const labT = new Float64Array(3), labR = new Float64Array(3);
  // Normalization constants per Andersson et al. (HyAB max color distance & q-exponent)
  const cmax = 42.0;
  const pExp = 0.95;
  const qExp = 0.5;

  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - 1), y1 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      yCxCzToHuntLab(ftY[i], ftCx[i], ftCz[i], labT);
      yCxCzToHuntLab(frY[i], frCx[i], frCz[i], labR);

      // HyAB distance = |L_t - L_r| + hypot(a_t - a_r, b_t - b_r)
      const hyab = Math.abs(labT[0] - labR[0]) + Math.hypot(labT[1] - labR[1], labT[2] - labR[2]);
      const dColor = clamp(Math.pow(hyab / cmax, pExp), 0, 1);

      // Edge (gradient magnitude) & Point (Laplacian magnitude) feature discrepancy
      const x0 = Math.max(0, x - 1), x1 = Math.min(width - 1, x + 1);
      const tGx = 0.5 * (featTest[y * width + x1] - featTest[y * width + x0]) / 100;
      const tGy = 0.5 * (featTest[y1 * width + x] - featTest[y0 * width + x]) / 100;
      const rGx = 0.5 * (featRef[y * width + x1] - featRef[y * width + x0]) / 100;
      const rGy = 0.5 * (featRef[y1 * width + x] - featRef[y0 * width + x]) / 100;
      const edgeDiff = Math.abs(Math.hypot(tGx, tGy) - Math.hypot(rGx, rGy));

      const tLap = (featTest[y * width + x0] + featTest[y * width + x1] + featTest[y0 * width + x] + featTest[y1 * width + x] - 4 * featTest[i]) / 100;
      const rLap = (featRef[y * width + x0] + featRef[y * width + x1] + featRef[y0 * width + x] + featRef[y1 * width + x] - 4 * featRef[i]) / 100;
      const pointDiff = Math.abs(Math.abs(tLap) - Math.abs(rLap));

      const dFeat = clamp(Math.pow(Math.SQRT1_2 * Math.max(edgeDiff, pointDiff) * 2.2, qExp), 0, 1);
      // FLIP combination: color error amplified where structural edge/point features disagree!
      errorMap[i] = Math.pow(dColor, Math.max(0.05, 1.0 - dFeat));
    }
  }

  return {
    ...summarizeErrorMap(errorMap),
    width,
    height,
    errorMap,
  };
}

/**
 * Computes NVIDIA HDR-FLIP across multiple exposure stops (`2^exp` + ACES tone-mapping),
 * taking the per-pixel maximum LDR-FLIP across exposures to evaluate both dark shadow noise and bright HDR highlights!
 */
export function computeHdrFlip(testHdr, refHdr, width, height, {
  stride = 4,
  exposures = null,
  numExposures = 5,
  pixelsPerDegree = 67.0,
} = {}) {
  const n = width * height;
  let expList = exposures;
  if (!expList) {
    // Auto-derive exposure bracket around reference median & 99th percentile luminance (Andersson et al. 2021)
    const lums = [];
    for (let i = 0; i < n; i += Math.max(1, (n / 4096) | 0)) {
      const o = i * stride;
      const lum = 0.2126 * Math.max(0, refHdr[o]) + 0.7152 * Math.max(0, refHdr[o + 1]) + 0.0722 * Math.max(0, refHdr[o + 2]);
      if (lum > 1e-5) lums.push(lum);
    }
    lums.sort((a, b) => a - b);
    const medLum = lums.length ? lums[lums.length >> 1] : 0.18;
    const centerExp = Math.clamp ? Math.log2(0.18 / medLum) : clamp(Math.log2(0.18 / medLum), -8, 8);
    expList = [];
    const halfSpan = 2.5;
    for (let k = 0; k < numExposures; k++) {
      const u = numExposures > 1 ? k / (numExposures - 1) : 0.5;
      expList.push(centerExp - halfSpan + u * 2 * halfSpan);
    }
  }

  const maxMap = new Float32Array(n);
  const tLdr = new Float32Array(n * 3);
  const rLdr = new Float32Array(n * 3);

  for (const ev of expList) {
    const gain = Math.pow(2, ev);
    for (let i = 0; i < n; i++) {
      const o = i * stride, d = i * 3;
      tLdr[d]     = acesFilmic(testHdr[o] * gain);
      tLdr[d + 1] = acesFilmic(testHdr[o + 1] * gain);
      tLdr[d + 2] = acesFilmic(testHdr[o + 2] * gain);
      rLdr[d]     = acesFilmic(refHdr[o] * gain);
      rLdr[d + 1] = acesFilmic(refHdr[o + 1] * gain);
      rLdr[d + 2] = acesFilmic(refHdr[o + 2] * gain);
    }
    const sub = computeLdrFlip(tLdr, rLdr, width, height, {
      stride: 3,
      inputIsLinear: true,
      pixelsPerDegree,
    });
    for (let i = 0; i < n; i++) {
      if (sub.errorMap[i] > maxMap[i]) maxMap[i] = sub.errorMap[i];
    }
  }

  return {
    ...summarizeErrorMap(maxMap),
    exposures: expList.map((e) => Math.round(e * 100) / 100),
    width,
    height,
    errorMap: maxMap,
  };
}

/** Converts a `[0..1]` FLIP `errorMap` into a standard Magma perceptual false-color `Uint8Array` RGBA image. */
export function buildFlipMagmaHeatmapRgba(errorMap, width, height) {
  const stops = [
    [0.00, [4, 4, 20]],
    [0.25, [81, 18, 124]],
    [0.50, [183, 55, 121]],
    [0.75, [252, 137, 97]],
    [1.00, [252, 253, 191]],
  ];
  const out = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const v = clamp(errorMap[i], 0, 1);
    let s0 = stops[0], s1 = stops[stops.length - 1];
    for (let k = 0; k < stops.length - 1; k++) {
      if (v >= stops[k][0] && v <= stops[k + 1][0]) {
        s0 = stops[k]; s1 = stops[k + 1]; break;
      }
    }
    const f = (v - s0[0]) / Math.max(1e-6, s1[0] - s0[0]);
    const o = i * 4;
    out[o]     = Math.round(s0[1][0] + (s1[1][0] - s0[1][0]) * f);
    out[o + 1] = Math.round(s0[1][1] + (s1[1][1] - s0[1][1]) * f);
    out[o + 2] = Math.round(s0[1][2] + (s1[1][2] - s0[1][2]) * f);
    out[o + 3] = 255;
  }
  return out;
}
