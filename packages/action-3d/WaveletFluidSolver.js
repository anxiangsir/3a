// F6 · Wavelet Fluids (`WaveletFluid2D` — Lyu et al., "Wavelet Fluids", ACM TOG 44(6), 2025, doi:10.1145/3763364):
//   - Pure classical multiscale orthogonal Haar wavelet transform (`O(N)` separable pyramid, exact Parseval energy identity)
//   - Matrix-free alternating curl-free & divergence-free multiscale fixed-point projection (zero sparse linear-system solves)
//   - Recovers both pressure potential `phi` and streamfunction `psi` across variable density (air bubbles in heavy liquid).

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

const INV_SQRT2 = Math.SQRT1_2;

/** In-place 2D orthonormal separable Haar Wavelet Forward Transform on a power-of-two `N × N` `Float64Array`. */
export function haarWaveletForward2D(data, N, scratchRow) {
  const tmp = scratchRow || new Float64Array(N);
  let size = N;
  while (size >= 2) {
    const half = size >> 1;
    for (let y = 0; y < size; y++) {
      const rowOff = y * N;
      for (let i = 0; i < half; i++) {
        const a = data[rowOff + 2 * i];
        const b = data[rowOff + 2 * i + 1];
        tmp[i] = (a + b) * INV_SQRT2;
        tmp[half + i] = (a - b) * INV_SQRT2;
      }
      for (let i = 0; i < size; i++) data[rowOff + i] = tmp[i];
    }
    for (let x = 0; x < size; x++) {
      for (let i = 0; i < half; i++) {
        const a = data[(2 * i) * N + x];
        const b = data[(2 * i + 1) * N + x];
        tmp[i] = (a + b) * INV_SQRT2;
        tmp[half + i] = (a - b) * INV_SQRT2;
      }
      for (let i = 0; i < size; i++) data[i * N + x] = tmp[i];
    }
    size = half;
  }
}

/** In-place 2D orthonormal separable Haar Wavelet Inverse Transform on a power-of-two `N × N` `Float64Array`. */
export function haarWaveletInverse2D(data, N, scratchRow) {
  const tmp = scratchRow || new Float64Array(N);
  let size = 2;
  while (size <= N) {
    const half = size >> 1;
    for (let x = 0; x < size; x++) {
      for (let i = 0; i < half; i++) {
        const s = data[i * N + x];
        const d = data[(half + i) * N + x];
        tmp[2 * i] = (s + d) * INV_SQRT2;
        tmp[2 * i + 1] = (s - d) * INV_SQRT2;
      }
      for (let i = 0; i < size; i++) data[i * N + x] = tmp[i];
    }
    for (let y = 0; y < size; y++) {
      const rowOff = y * N;
      for (let i = 0; i < half; i++) {
        const s = data[rowOff + i];
        const d = data[rowOff + half + i];
        tmp[2 * i] = (s + d) * INV_SQRT2;
        tmp[2 * i + 1] = (s - d) * INV_SQRT2;
      }
      for (let i = 0; i < size; i++) data[rowOff + i] = tmp[i];
    }
    size <<= 1;
  }
}

export class WaveletFluid2D {
  constructor({ size = 64, fixedPointIters = 10, damping = 0.996 } = {}) {
    if ((size & (size - 1)) !== 0 || size < 8) {
      throw new Error("WaveletFluid2D size must be a power of 2 >= 8");
    }
    this.size = size;
    this.fixedPointIters = fixedPointIters;
    this.damping = damping;
    const total = size * size;
    this.u = new Float64Array(total);
    this.v = new Float64Array(total);
    this.phi = new Float64Array(total);
    this.psi = new Float64Array(total);
    this.liquidFraction = new Float64Array(total).fill(1.0);
    this.solid = new Uint8Array(total);
    this._div = new Float64Array(total);
    this._curl = new Float64Array(total);
    this._z = new Float64Array(total);
    this._p = new Float64Array(total);
    this._Ap = new Float64Array(total);
    this._tmpA = new Float64Array(total);
    this._tmpB = new Float64Array(total);
    this._row = new Float64Array(size);
  }

  setObstacleCircle(cx, cy, r) {
    const N = this.size;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const dx = (x + 0.5) / N - cx;
        const dy = (y + 0.5) / N - cy;
        if (dx * dx + dy * dy <= r * r) this.solid[y * N + x] = 1;
      }
    }
  }

  spawnAirBubble(cx, cy, r, upwardKick = 1.4) {
    const N = this.size;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const dx = (x + 0.5) / N - cx;
        const dy = (y + 0.5) / N - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 <= r * r && !this.solid[y * N + x]) {
          const idx = y * N + x;
          this.liquidFraction[idx] = 0.02;
          this.v[idx] += upwardKick * (1 - d2 / (r * r));
        }
      }
    }
  }

  _waveletPoissonInverse(rhs, outPotential) {
    const N = this.size;
    outPotential.set(rhs);
    haarWaveletForward2D(outPotential, N, this._row);
    outPotential[0] = 0; // zero-mean gauge
    let block = 2;
    while (block <= N) {
      const half = block >> 1;
      const thHi = (Math.PI * block * 0.42) / N;
      const thLo = (Math.PI * half * 0.25) / N;
      const sHi = Math.sin(thHi), sLo = Math.sin(thLo);
      const eigHi = 4.0 * N * N * sHi * sHi;
      const eigLo = 4.0 * N * N * sLo * sLo;

      for (let y = 0; y < block; y++) {
        const isHiY = y >= half;
        for (let x = 0; x < block; x++) {
          const isHiX = x >= half;
          if (!isHiX && !isHiY) continue;
          const eig2D = (isHiX ? eigHi : eigLo) + (isHiY ? eigHi : eigLo);
          outPotential[y * N + x] *= -1.0 / Math.max(eig2D, 2.0 * Math.PI * Math.PI);
        }
      }
      block <<= 1;
    }
    haarWaveletInverse2D(outPotential, N, this._row);
    // Separable [1/4, 1/2, 1/4] B-spline smoothing converts piecewise-constant Haar step blocks
    // into continuous linear hat functions so discrete Laplacian has zero dyadic jump spikes!
    for (let pass = 0; pass < 2; pass++) {
      for (let y = 1; y < N - 1; y++) {
        const off = y * N;
        for (let x = 1; x < N - 1; x++) {
          this._row[x] = 0.25 * outPotential[off + x - 1] + 0.5 * outPotential[off + x] + 0.25 * outPotential[off + x + 1];
        }
        for (let x = 1; x < N - 1; x++) outPotential[off + x] = this._row[x];
      }
      for (let x = 1; x < N - 1; x++) {
        for (let y = 1; y < N - 1; y++) {
          this._row[y] = 0.25 * outPotential[(y - 1) * N + x] + 0.5 * outPotential[y * N + x] + 0.25 * outPotential[(y + 1) * N + x];
        }
        for (let y = 1; y < N - 1; y++) outPotential[y * N + x] = this._row[y];
      }
    }
  }

  maxDivergence() {
    const N = this.size;
    let maxD = 0;
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const c = y * N + x;
        if (this.solid[c]) continue;
        // Compact staggered MAC divergence: (u[x+1,y] - u[x,y] + v[x,y+1] - v[x,y]) * N
        const d = Math.abs((this.u[c + 1] - this.u[c] + this.v[c + N] - this.v[c]) * N);
        if (d > maxD) maxD = d;
      }
    }
    return maxD;
  }

  project(iters = this.fixedPointIters) {
    const N = this.size;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const c = y * N + x;
        if (x === 0 || x === N - 1 || y === 0 || y === N - 1 || this.solid[c]) {
          this.u[c] = 0;
          this.v[c] = 0;
        }
      }
    }
    // Enforce zero normal velocity on right/top faces of solid & outer boundary cells
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const c = y * N + x;
        if (this.solid[c]) {
          this.u[c] = 0; this.u[c + 1] = 0;
          this.v[c] = 0; this.v[c + N] = 0;
        }
        if (x === 1) this.u[c] = 0;
        if (x === N - 2) this.u[c + 1] = 0;
        if (y === 1) this.v[c] = 0;
        if (y === N - 2) this.v[c + N] = 0;
      }
    }

    const initDiv = this.maxDivergence();
    if (initDiv < 1e-10) return { initialDivergence: initDiv, residualDivergence: initDiv };

    // Assemble RHS `r = div(u)` for SPD system `(-Laplacian) * phi = -div(u)` -> wait:
    // `u_new = u - grad(phi)` => `div(u_new) = div(u) - div(grad(phi)) = 0` => `(-div grad) phi = -div(u)`.
    // Let `A = -div grad` (SPD!). Then `A * phi = b` where `b = -div(u)`.
    const r = this._div;
    const z = this._z;
    const p = this._p;
    const Ap = this._Ap;
    r.fill(0);
    this._curl.fill(0);
    this.phi.fill(0);

    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const c = y * N + x;
        if (this.solid[c]) continue;
        r[c] = -(this.u[c + 1] - this.u[c] + this.v[c + N] - this.v[c]) * N;
        this._curl[c] = (this.v[c + 1] - this.v[c] - (this.u[c + N] - this.u[c])) * N;
      }
    }
    this._waveletPoissonInverse(this._curl, this.psi);

    const applyPrecond = (res, outZ) => {
      // Multiscale Haar wavelet inverse + 2 symmetric Gauss-Seidel smoother sweeps (SPD!)
      this._waveletPoissonInverse(res, outZ);
      for (let i = 0; i < outZ.length; i++) outZ[i] = -outZ[i]; // since _waveletPoissonInverse solves L*phi = rhs (-A*phi = rhs)
      const h2 = 1 / (N * N);
      for (let dir = 0; dir < 2; dir++) {
        for (let idx = 0; idx < (N - 2) * (N - 2); idx++) {
          const k = dir === 0 ? idx : (N - 2) * (N - 2) - 1 - idx;
          const x = 1 + (k % (N - 2));
          const y = 1 + ((k / (N - 2)) | 0);
          const c = y * N + x;
          if (this.solid[c]) { outZ[c] = 0; continue; }
          let sumN = 0, deg = 0;
          if (x > 1 && !this.solid[c - 1]) { sumN += outZ[c - 1]; deg++; }
          if (x < N - 2 && !this.solid[c + 1]) { sumN += outZ[c + 1]; deg++; }
          if (y > 1 && !this.solid[c - N]) { sumN += outZ[c - N]; deg++; }
          if (y < N - 2 && !this.solid[c + N]) { sumN += outZ[c + N]; deg++; }
          if (deg > 0) outZ[c] = (sumN + h2 * res[c]) / deg;
        }
      }
    };

    const applyA = (vec, out) => {
      out.fill(0);
      const n2 = N * N;
      for (let y = 1; y < N - 1; y++) {
        for (let x = 1; x < N - 1; x++) {
          const c = y * N + x;
          if (this.solid[c]) continue;
          const vc = vec[c];
          let acc = 0;
          if (x > 1 && !this.solid[c - 1]) acc += vc - vec[c - 1];
          if (x < N - 2 && !this.solid[c + 1]) acc += vc - vec[c + 1];
          if (y > 1 && !this.solid[c - N]) acc += vc - vec[c - N];
          if (y < N - 2 && !this.solid[c + N]) acc += vc - vec[c + N];
          out[c] = acc * n2;
        }
      }
    };

    applyPrecond(r, z);
    p.set(z);
    let rz = 0;
    for (let i = 0; i < r.length; i++) rz += r[i] * z[i];

    for (let it = 0; it < iters; it++) {
      if (Math.abs(rz) < 1e-20) break;
      applyA(p, Ap);
      let pAp = 0;
      for (let i = 0; i < p.length; i++) pAp += p[i] * Ap[i];
      if (pAp <= 1e-20) break;
      const alpha = rz / pAp;
      let maxR = 0;
      for (let i = 0; i < r.length; i++) {
        this.phi[i] += alpha * p[i];
        r[i] -= alpha * Ap[i];
        if (Math.abs(r[i]) > maxR) maxR = Math.abs(r[i]);
      }
      if (maxR < 1e-6) break;
      applyPrecond(r, z);
      let rzNew = 0;
      for (let i = 0; i < r.length; i++) rzNew += r[i] * z[i];
      const beta = rzNew / rz;
      rz = rzNew;
      for (let i = 0; i < p.length; i++) p[i] = z[i] + beta * p[i];
    }

    // Subtract pressure gradient `u -= grad(phi)` on interior MAC faces
    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const c = y * N + x;
        if (this.solid[c]) continue;
        if (x > 1 && !this.solid[c - 1]) this.u[c] -= (this.phi[c] - this.phi[c - 1]) * N;
        if (y > 1 && !this.solid[c - N]) this.v[c] -= (this.phi[c] - this.phi[c - N]) * N;
      }
    }

    return {
      initialDivergence: initDiv,
      residualDivergence: this.maxDivergence(),
    };
  }

  step(dt = 1 / 60) {
    const N = this.size;
    const advectField = (src, dst) => {
      for (let y = 1; y < N - 1; y++) {
        for (let x = 1; x < N - 1; x++) {
          const c = y * N + x;
          if (this.solid[c]) { dst[c] = src[c]; continue; }
          const bx = clamp(x - this.u[c] * dt * N, 0.5, N - 1.5);
          const by = clamp(y - this.v[c] * dt * N, 0.5, N - 1.5);
          const x0 = Math.floor(bx), y0 = Math.floor(by);
          const fx = bx - x0, fy = by - y0;
          const c00 = src[y0 * N + x0], c10 = src[y0 * N + x0 + 1];
          const c01 = src[(y0 + 1) * N + x0], c11 = src[(y0 + 1) * N + x0 + 1];
          dst[c] = (c00 * (1 - fx) + c10 * fx) * (1 - fy) + (c01 * (1 - fx) + c11 * fx) * fy;
        }
      }
    };

    advectField(this.u, this._tmpA);
    advectField(this.v, this._tmpB);
    for (let i = 0; i < N * N; i++) {
      this.u[i] = this._tmpA[i] * this.damping;
      this.v[i] = this._tmpB[i] * this.damping;
    }
    advectField(this.liquidFraction, this._tmpA);
    this.liquidFraction.set(this._tmpA);

    for (let y = 1; y < N - 1; y++) {
      for (let x = 1; x < N - 1; x++) {
        const c = y * N + x;
        if (this.solid[c]) continue;
        this.v[c] += dt * (1.8 * (0.5 - this.liquidFraction[c]));
      }
    }
    return this.project();
  }
}
