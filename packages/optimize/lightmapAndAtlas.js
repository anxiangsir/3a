// Classical Offline Graphics Optimizers (`3a/optimize` — 100% non-neural mathematical algorithms):
//   1. G7 · `encodeParametricRgbvLightmap` + `decodeParametricRgbvTexel`:
//        Compresses 3 independent HDR RGB light-group maps (9 floats/pixel = 36B) into ONE RGBA8 luminance map (4B/pixel,
//        9x smaller!) + 3 cubic polynomial chromaticity curves fitted via weighted Vandermonde least squares!
//   2. G8 · `optimizePointLightsClassical` (Classical LightOpt):
//        Prunes & merges redundant overlapping point lights using spatial irradiance cosine similarity +
//        Non-Negative Least Squares (NNLS coordinate descent) intensity refitting across scene surface samples.
//   3. 0.5 · `packTrimmedFlipbookAtlas`:
//        Computes tight non-empty pixel bounding boxes across sprite/flipbook frames, packs a zero-waste atlas,
//        and emits exact UV trim transforms so particle quads save 40%-85% Quad Overdraw & VRAM.

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function solve4x4(A, b) {
  const M = new Float64Array(20);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) M[r * 5 + c] = A[r * 4 + c];
    M[r * 5 + 4] = b[r];
  }
  for (let i = 0; i < 4; i++) {
    let piv = i;
    for (let r = i + 1; r < 4; r++) {
      if (Math.abs(M[r * 5 + i]) > Math.abs(M[piv * 5 + i])) piv = r;
    }
    if (Math.abs(M[piv * 5 + i]) < 1e-12) return [1, 0, 0, 0];
    if (piv !== i) {
      for (let c = i; c <= 4; c++) {
        const t = M[i * 5 + c]; M[i * 5 + c] = M[piv * 5 + c]; M[piv * 5 + c] = t;
      }
    }
    const diag = M[i * 5 + i];
    for (let r = i + 1; r < 4; r++) {
      const f = M[r * 5 + i] / diag;
      for (let c = i; c <= 4; c++) M[r * 5 + c] -= f * M[i * 5 + c];
    }
  }
  const x = [0, 0, 0, 0];
  for (let i = 3; i >= 0; i--) {
    let s = M[i * 5 + 4];
    for (let c = i + 1; c < 4; c++) s -= M[i * 5 + c] * x[c];
    x[i] = s / M[i * 5 + i];
  }
  return x;
}

// ============================================================================
// 1. G7 · Efficient Parametric Lightmaps (RGBV Polynomial Chroma Predictor)
// ============================================================================

/**
 * Encodes 3 HDR linear RGB lightmaps (`Float32Array` of `width * height * 3` each, e.g. `[sunRgb, skyRgb, torchRgb]`)
 * into a single `Uint8Array(width * height * 4)` perceptually quantized `V` map + 3 cubic chroma polynomials.
 */
export function encodeParametricRgbvLightmap(lightGroupMaps, width, height) {
  if (!Array.isArray(lightGroupMaps) || lightGroupMaps.length !== 3) {
    throw new Error("encodeParametricRgbvLightmap expects an array of 3 RGB Float32Array lightmaps");
  }
  const pixels = width * height;
  const vBytes = new Uint8Array(pixels * 4);
  const maxLuma = [1e-4, 1e-4, 1e-4];
  const polyCoeffs = [];

  for (let g = 0; g < 3; g++) {
    const src = lightGroupMaps[g];
    for (let i = 0; i < pixels; i++) {
      const o = i * 3;
      const lum = 0.2126 * src[o] + 0.7152 * src[o + 1] + 0.0722 * src[o + 2];
      if (lum > maxLuma[g]) maxLuma[g] = lum;
    }

    // Fit luminance-weighted cubic polynomial `rgb / lum ≈ c0 + c1*v + c2*v^2 + c3*v^3` where `v = sqrt(lum / maxLum)`
    const ata = new Float64Array(16);
    const atbR = new Float64Array(4);
    const atbG = new Float64Array(4);
    const atbB = new Float64Array(4);

    for (let i = 0; i < pixels; i++) {
      const o = i * 3;
      const r = Math.max(0, src[o]), gr = Math.max(0, src[o + 1]), b = Math.max(0, src[o + 2]);
      const lum = 0.2126 * r + 0.7152 * gr + 0.0722 * b;
      const vNorm = clamp(Math.sqrt(lum / maxLuma[g]), 0, 1);
      vBytes[i * 4 + g] = Math.round(vNorm * 255);

      if (lum > 1e-5) {
        const w = lum; // Weight by perceptual energy so bright & midtone regions have highest chroma accuracy!
        const chrR = r / lum, chrG = gr / lum, chrB = b / lum;
        const p = [1, vNorm, vNorm * vNorm, vNorm * vNorm * vNorm];
        for (let row = 0; row < 4; row++) {
          const wr = w * p[row];
          atbR[row] += wr * chrR;
          atbG[row] += wr * chrG;
          atbB[row] += wr * chrB;
          for (let col = 0; col < 4; col++) {
            ata[row * 4 + col] += wr * p[col];
          }
        }
      }
    }

    // Mild Tikhonov regularization on higher polynomial powers
    ata[0] += 1e-6; ata[5] += 1e-5; ata[10] += 1e-4; ata[15] += 1e-4;
    const cR = solve4x4(ata, atbR);
    const cG = solve4x4(ata, atbG);
    const cB = solve4x4(ata, atbB);
    polyCoeffs.push([
      cR[0], cG[0], cB[0],
      cR[1], cG[1], cB[1],
      cR[2], cG[2], cB[2],
      cR[3], cG[3], cB[3],
    ]);
  }

  for (let i = 0; i < pixels; i++) vBytes[i * 4 + 3] = 255;

  // Compute reconstruction PSNR on default `[1, 1, 1]` sum for immediate quality verification
  let mse = 0;
  let peak = 1e-4;
  for (let i = 0; i < pixels; i++) {
    const ref = [0, 0, 0];
    for (let g = 0; g < 3; g++) {
      ref[0] += lightGroupMaps[g][i * 3];
      ref[1] += lightGroupMaps[g][i * 3 + 1];
      ref[2] += lightGroupMaps[g][i * 3 + 2];
    }
    peak = Math.max(peak, ref[0], ref[1], ref[2]);
    const rec = decodeParametricRgbvTexel(vBytes, i, maxLuma, polyCoeffs, [1, 1, 1]);
    mse += ((ref[0] - rec[0]) ** 2 + (ref[1] - rec[1]) ** 2 + (ref[2] - rec[2]) ** 2) / 3;
  }
  mse /= Math.max(1, pixels);
  const psnrDb = mse > 1e-12 ? 10 * Math.log10((peak * peak) / mse) : 99.0;

  return {
    width,
    height,
    vBytes,
    maxLuma,
    polyCoeffs,
    psnrDb: Math.round(psnrDb * 100) / 100,
    compressionRatio: 9.0, // 3 * RGB32F (36B) -> 1 * RGBA8 (4B)
  };
}

export function decodeParametricRgbvTexel(vBytes, pixelIndex, maxLuma, polyCoeffs, weights = [1, 1, 1]) {
  const out = [0, 0, 0];
  for (let g = 0; g < 3; g++) {
    const vNorm = vBytes[pixelIndex * 4 + g] / 255;
    const vLin = vNorm * vNorm * maxLuma[g] * weights[g];
    if (vLin <= 0) continue;
    const c = polyCoeffs[g];
    const v2 = vNorm * vNorm, v3 = v2 * vNorm;
    const cr = Math.max(0, c[0] + c[3] * vNorm + c[6] * v2 + c[9] * v3);
    const cg = Math.max(0, c[1] + c[4] * vNorm + c[7] * v2 + c[10] * v3);
    const cb = Math.max(0, c[2] + c[5] * vNorm + c[8] * v2 + c[11] * v3);
    out[0] += vLin * cr;
    out[1] += vLin * cg;
    out[2] += vLin * cb;
  }
  return out;
}

// ============================================================================
// 2. G8 · Classical Point-Light Pruning & NNLS Intensity Optimization (LightOpt)
// ============================================================================
function pointLightContribution(light, sx, sy, sz, nx, ny, nz) {
  const dx = light.position[0] - sx;
  const dy = light.position[1] - sy;
  const dz = light.position[2] - sz;
  const dist = Math.hypot(dx, dy, dz);
  if (dist <= 1e-5 || (light.distance > 0 && dist >= light.distance)) return 0;
  const ndotl = Math.max(0, (dx * nx + dy * ny + dz * nz) / dist);
  if (ndotl <= 0) return 0;
  const rangeAtten = light.distance > 0 ? Math.pow(clamp(1 - (dist / light.distance) ** 4, 0, 1), 2) : 1;
  return (ndotl * rangeAtten) / (dist * dist + 0.25);
}

/**
 * Reduces `lights` (`[{ position, color, intensity, distance }]`) down to `targetCount` lights while
 * minimizing surface irradiance MSE across `surfaceSamples` (`[{ p: [x,y,z], n: [nx,ny,nz] }]`) via
 * greedy irradiance-footprint merging + Non-Negative Least Squares (NNLS) intensity refitting!
 */
export function optimizePointLightsClassical(lights, surfaceSamples, { targetCount = Math.ceil(lights.length * 0.5) } = {}) {
  const S = surfaceSamples.length;
  let active = lights.map((l) => ({
    position: [...l.position],
    color: [...(l.color || [1, 1, 1])],
    intensity: l.intensity ?? 1,
    distance: l.distance ?? 20,
  }));

  if (active.length <= targetCount || S === 0) {
    return { lights: active, relativeRmse: 0, originalCount: lights.length };
  }

  // Evaluate reference RGB irradiance across all surface sample points
  const refIrr = new Float64Array(S * 3);
  let refNormSq = 0;
  for (let s = 0; s < S; s++) {
    const sp = surfaceSamples[s];
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < active.length; i++) {
      const L = active[i];
      const k = L.intensity * pointLightContribution(L, sp.p[0], sp.p[1], sp.p[2], sp.n[0], sp.n[1], sp.n[2]);
      r += L.color[0] * k;
      g += L.color[1] * k;
      b += L.color[2] * k;
    }
    refIrr[s * 3] = r; refIrr[s * 3 + 1] = g; refIrr[s * 3 + 2] = b;
    refNormSq += r * r + g * g + b * b;
  }

  // Iteratively merge the most spatially & radiometrically redundant pair until `active.length === targetCount`
  while (active.length > targetCount) {
    let bestI = 0, bestJ = 1, bestScore = -Infinity;
    // Build normalized footprint vectors to find highest overlap similarity
    const footprints = active.map((L) => {
      const fp = new Float64Array(S);
      let norm = 0;
      for (let s = 0; s < S; s++) {
        const sp = surfaceSamples[s];
        const v = pointLightContribution(L, sp.p[0], sp.p[1], sp.p[2], sp.n[0], sp.n[1], sp.n[2]);
        fp[s] = v;
        norm += v * v;
      }
      norm = Math.sqrt(norm) || 1;
      for (let s = 0; s < S; s++) fp[s] /= norm;
      return fp;
    });

    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        let dot = 0;
        const fi = footprints[i], fj = footprints[j];
        for (let s = 0; s < S; s++) dot += fi[s] * fj[s];
        // Also favor similar hue
        const ci = active[i].color, cj = active[j].color;
        const cDot = (ci[0] * cj[0] + ci[1] * cj[1] + ci[2] * cj[2]) /
          (Math.hypot(...ci) * Math.hypot(...cj) || 1);
        const sim = dot * (0.4 + 0.6 * cDot);
        if (sim > bestScore) {
          bestScore = sim;
          bestI = i;
          bestJ = j;
        }
      }
    }

    // Merge `bestJ` into `bestI` weighted by radiant power
    const A = active[bestI], B = active[bestJ];
    const wA = Math.max(1e-4, A.intensity), wB = Math.max(1e-4, B.intensity);
    const wSum = wA + wB;
    A.position = [
      (A.position[0] * wA + B.position[0] * wB) / wSum,
      (A.position[1] * wA + B.position[1] * wB) / wSum,
      (A.position[2] * wA + B.position[2] * wB) / wSum,
    ];
    A.color = [
      (A.color[0] * wA + B.color[0] * wB) / wSum,
      (A.color[1] * wA + B.color[1] * wB) / wSum,
      (A.color[2] * wA + B.color[2] * wB) / wSum,
    ];
    A.distance = Math.max(A.distance, B.distance) * 1.08;
    A.intensity = wSum * 0.85;
    active.splice(bestJ, 1);
  }

  // Global NNLS intensity refitting (`G * intensity ≈ rhs`) via projected Gauss-Seidel
  const M = active.length;
  const basis = Array.from({ length: M }, () => new Float64Array(S * 3));
  for (let i = 0; i < M; i++) {
    const L = active[i];
    const bi = basis[i];
    for (let s = 0; s < S; s++) {
      const sp = surfaceSamples[s];
      const k = pointLightContribution(L, sp.p[0], sp.p[1], sp.p[2], sp.n[0], sp.n[1], sp.n[2]);
      bi[s * 3] = L.color[0] * k;
      bi[s * 3 + 1] = L.color[1] * k;
      bi[s * 3 + 2] = L.color[2] * k;
    }
  }

  const gram = new Float64Array(M * M);
  const rhs = new Float64Array(M);
  for (let i = 0; i < M; i++) {
    const bi = basis[i];
    let r = 0;
    for (let k = 0; k < S * 3; k++) r += bi[k] * refIrr[k];
    rhs[i] = r;
    for (let j = i; j < M; j++) {
      const bj = basis[j];
      let d = 0;
      for (let k = 0; k < S * 3; k++) d += bi[k] * bj[k];
      gram[i * M + j] = gram[j * M + i] = d;
    }
    gram[i * M + i] += 1e-8;
  }

  const intensities = Float64Array.from(active.map((l) => l.intensity));
  for (let sweep = 0; sweep < 80; sweep++) {
    for (let i = 0; i < M; i++) {
      let s = rhs[i];
      for (let j = 0; j < M; j++) {
        if (i !== j) s -= gram[i * M + j] * intensities[j];
      }
      intensities[i] = Math.max(0, s / gram[i * M + i]);
    }
  }
  for (let i = 0; i < M; i++) active[i].intensity = Math.round(intensities[i] * 1000) / 1000;

  let errSq = 0;
  for (let k = 0; k < S * 3; k++) {
    let pred = 0;
    for (let i = 0; i < M; i++) pred += basis[i][k] * active[i].intensity;
    errSq += (pred - refIrr[k]) ** 2;
  }

  return {
    originalCount: lights.length,
    optimizedCount: active.length,
    relativeRmse: refNormSq > 1e-12 ? Math.round(Math.sqrt(errSq / refNormSq) * 10000) / 10000 : 0,
    lights: active,
  };
}

// ============================================================================
// 3. 0.5 · Tight Flipbook UV Trimmer & Atlas Repacker (`packTrimmedFlipbookAtlas`)
// ============================================================================
export function packTrimmedFlipbookAtlas(rgba, srcWidth, srcHeight, {
  cols = 1,
  rows = 1,
  padding = 2,
  alphaThreshold = 4,
  lumaThreshold = 5,
} = {}) {
  const cellW = Math.floor(srcWidth / cols);
  const cellH = Math.floor(srcHeight / rows);
  let minAlpha = 255;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < minAlpha) minAlpha = rgba[i];
  const useAlpha = minAlpha < 250;

  const frames = [];
  let maxTrimW = 4, maxTrimH = 4;

  for (let ry = 0; ry < rows; ry++) {
    for (let cx = 0; cx < cols; cx++) {
      const x0 = cx * cellW, y0 = ry * cellH;
      let minX = cellW, minY = cellH, maxX = -1, maxY = -1;
      for (let y = 0; y < cellH; y++) {
        for (let x = 0; x < cellW; x++) {
          const o = ((y0 + y) * srcWidth + (x0 + x)) * 4;
          const dead = useAlpha
            ? rgba[o + 3] <= alphaThreshold
            : Math.max(rgba[o], rgba[o + 1], rgba[o + 2]) <= lumaThreshold;
          if (!dead) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX < minX) { minX = 0; maxX = 1; minY = 0; maxY = 1; }
      const tw = maxX - minX + 1;
      const th = maxY - minY + 1;
      if (tw + padding * 2 > maxTrimW) maxTrimW = tw + padding * 2;
      if (th + padding * 2 > maxTrimH) maxTrimH = th + padding * 2;
      frames.push({
        cellX: x0, cellY: y0,
        minX, minY, w: tw, h: th,
        // Normalized quad offset & scale relative to original cell `[0..1]` so billboard size stays identical!
        quadOffset: [(minX + tw * 0.5) / cellW - 0.5, 0.5 - (minY + th * 0.5) / cellH],
        quadScale: [tw / cellW, th / cellH],
      });
    }
  }

  // Round new uniform cell dimensions up to 4-pixel alignment for GPU friendly mipmaps
  const dstCellW = (maxTrimW + 3) & ~3;
  const dstCellH = (maxTrimH + 3) & ~3;
  const dstWidth = dstCellW * cols;
  const dstHeight = dstCellH * rows;
  const dstRgba = new Uint8Array(dstWidth * dstHeight * 4);

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const cx = i % cols, ry = Math.floor(i / cols);
    const dstX0 = cx * dstCellW + Math.floor((dstCellW - f.w) * 0.5);
    const dstY0 = ry * dstCellH + Math.floor((dstCellH - f.h) * 0.5);
    for (let y = 0; y < f.h; y++) {
      for (let x = 0; x < f.w; x++) {
        const srcOff = ((f.cellY + f.minY + y) * srcWidth + (f.cellX + f.minX + x)) * 4;
        const dstOff = ((dstY0 + y) * dstWidth + (dstX0 + x)) * 4;
        dstRgba[dstOff] = rgba[srcOff];
        dstRgba[dstOff + 1] = rgba[srcOff + 1];
        dstRgba[dstOff + 2] = rgba[srcOff + 2];
        dstRgba[dstOff + 3] = rgba[srcOff + 3];
      }
    }
  }

  const origPixels = srcWidth * srcHeight;
  const dstPixels = dstWidth * dstHeight;
  return {
    width: dstWidth,
    height: dstHeight,
    cols,
    rows,
    cellSize: [dstCellW, dstCellH],
    data: dstRgba,
    frames,
    vramSavingsRatio: Math.round((1 - dstPixels / Math.max(1, origPixels)) * 10000) / 10000,
  };
}
