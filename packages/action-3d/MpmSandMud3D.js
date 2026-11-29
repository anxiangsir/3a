// BF7 + F9 + F10 · MPM-Lite Linear-Kernel Fixed-Quadrature Granular Sand & Wet-Mud Continuum Solver (`MpmSandMud3D`)
// 100% Classical Continuum Mechanics (Drucker-Prager yield surface + capillary wet cohesion, zero neural networks, zero GC).
import * as THREE from "three";

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export class MpmSandMud3D {
  constructor({
    boundsMin = [-3.2, 0.0, -3.2],
    boundsMax = [3.2, 4.0, 3.2],
    cellSize = 0.25,
    maxParticles = 4096,
    gravity = [0, -9.81, 0],
    youngsModulus = 4.8e4,
    poissonRatio = 0.24,
    dryFrictionDeg = 32.0,
    wetCohesionPa = 1.2e4,
    density = 1600.0,
    wallFriction = 0.55,
  } = {}) {
    this.minX = boundsMin[0]; this.minY = boundsMin[1]; this.minZ = boundsMin[2];
    this.maxX = boundsMax[0]; this.maxY = boundsMax[1]; this.maxZ = boundsMax[2];
    this.h = cellSize;
    this.invH = 1 / cellSize;
    this.density = density;

    this.nx = Math.max(5, Math.ceil((this.maxX - this.minX) * this.invH) + 2);
    this.ny = Math.max(5, Math.ceil((this.maxY - this.minY) * this.invH) + 2);
    this.nz = Math.max(5, Math.ceil((this.maxZ - this.minZ) * this.invH) + 2);
    this.originX = this.minX - this.h;
    this.originY = this.minY - this.h;
    this.originZ = this.minZ - this.h;

    this.maxParticles = maxParticles;
    this.particleCount = 0;
    this.gravity = [...gravity];
    this.particleMass = density * (cellSize * cellSize * cellSize) * 0.14;
    this.wallFriction = wallFriction;

    this.mu0 = youngsModulus / (2 * (1 + poissonRatio));
    this.lambda0 = (youngsModulus * poissonRatio) / ((1 + poissonRatio) * (1 - 2 * poissonRatio));
    const sPhi = Math.sin((dryFrictionDeg * Math.PI) / 180);
    this.alphaDpDry = Math.sqrt(2 / 3) * ((2 * sPhi) / Math.max(1e-4, 3 - sPhi));
    this.wetCohesionPa = wetCohesionPa;

    this.px = new Float32Array(maxParticles);
    this.py = new Float32Array(maxParticles);
    this.pz = new Float32Array(maxParticles);
    this.vx = new Float32Array(maxParticles);
    this.vy = new Float32Array(maxParticles);
    this.vz = new Float32Array(maxParticles);
    this.C = new Float32Array(maxParticles * 9);
    this.E = new Float32Array(maxParticles * 6); // symmetric elastic strain [exx, eyy, ezz, exy, exz, eyz]
    this.logJp = new Float32Array(maxParticles);
    this.saturation = new Float32Array(maxParticles);

    const nNodes = this.nx * this.ny * this.nz;
    this.gridMass = new Float64Array(nNodes);
    this.gridVx = new Float64Array(nNodes);
    this.gridVy = new Float64Array(nNodes);
    this.gridVz = new Float64Array(nNodes);
    this.cellMass = new Float64Array(nNodes);
    this.cellSat = new Float64Array(nNodes);
    this.cellLogJp = new Float64Array(nNodes);
    this.cellStrain = new Float64Array(nNodes * 6);

    this._dummy = new THREE.Object3D();
    this._col = new THREE.Color();
  }

  spawnSandColumn({
    center = [0, 1.0, 0],
    radius = 0.65,
    height = 1.6,
    spacingFactor = 0.48,
    saturation = 0.0,
    rng = Math.random,
  } = {}) {
    const sp = this.h * spacingFactor;
    const baseY = center[1] - height * 0.5;
    let added = 0;
    for (let y = baseY; y <= baseY + height && this.particleCount < this.maxParticles; y += sp) {
      for (let z = center[2] - radius; z <= center[2] + radius && this.particleCount < this.maxParticles; z += sp) {
        for (let x = center[0] - radius; x <= center[0] + radius && this.particleCount < this.maxParticles; x += sp) {
          const dx = x - center[0], dz = z - center[2];
          if (dx * dx + dz * dz > radius * radius) continue;
          const p = this.particleCount++;
          this.px[p] = clamp(x + (rng() - 0.5) * sp * 0.2, this.minX + 0.04, this.maxX - 0.04);
          this.py[p] = clamp(y + (rng() - 0.5) * sp * 0.2, this.minY + 0.04, this.maxY - 0.04);
          this.pz[p] = clamp(z + (rng() - 0.5) * sp * 0.2, this.minZ + 0.04, this.maxZ - 0.04);
          this.vx[p] = this.vy[p] = this.vz[p] = 0;
          this.C.fill(0, p * 9, p * 9 + 9);
          this.E.fill(0, p * 6, p * 6 + 6);
          this.logJp[p] = 0;
          this.saturation[p] = clamp(saturation, 0, 1);
          added++;
        }
      }
    }
    return added;
  }

  spawnBlock(boxMin, boxMax, { spacingFactor = 0.52, saturation = 0.0, rng = Math.random } = {}) {
    const sp = this.h * spacingFactor;
    let added = 0;
    for (let y = boxMin[1]; y <= boxMax[1] && this.particleCount < this.maxParticles; y += sp) {
      for (let z = boxMin[2]; z <= boxMax[2] && this.particleCount < this.maxParticles; z += sp) {
        for (let x = boxMin[0]; x <= boxMax[0] && this.particleCount < this.maxParticles; x += sp) {
          const p = this.particleCount++;
          this.px[p] = clamp(x + (rng() - 0.5) * sp * 0.2, this.minX + 0.04, this.maxX - 0.04);
          this.py[p] = clamp(y + (rng() - 0.5) * sp * 0.2, this.minY + 0.04, this.maxY - 0.04);
          this.pz[p] = clamp(z + (rng() - 0.5) * sp * 0.2, this.minZ + 0.04, this.maxZ - 0.04);
          this.vx[p] = this.vy[p] = this.vz[p] = 0;
          this.C.fill(0, p * 9, p * 9 + 9);
          this.E.fill(0, p * 6, p * 6 + 6);
          this.logJp[p] = 0;
          this.saturation[p] = clamp(saturation, 0, 1);
          added++;
        }
      }
    }
    return added;
  }

  sprayWater(worldPoint, radius = 0.85, amount = 0.65) {
    const r2 = radius * radius;
    for (let p = 0; p < this.particleCount; p++) {
      const dx = this.px[p] - worldPoint[0];
      const dy = this.py[p] - worldPoint[1];
      const dz = this.pz[p] - worldPoint[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r2) {
        this.saturation[p] = clamp(this.saturation[p] + amount * (1 - d2 / r2), 0, 1);
      }
    }
  }

  applyWheelExcavation(center, wheelVel, radius = 0.45) {
    const r2 = radius * radius;
    for (let p = 0; p < this.particleCount; p++) {
      const dx = this.px[p] - center[0];
      const dy = this.py[p] - center[1];
      const dz = this.pz[p] - center[2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r2) {
        const w = 1 - Math.sqrt(d2) / radius;
        this.vx[p] += (wheelVel[0] - this.vx[p]) * 0.65 * w;
        this.vy[p] += Math.max(0.8, wheelVel[1]) * 0.55 * w;
        this.vz[p] += (wheelVel[2] - this.vz[p]) * 0.65 * w;
      }
    }
  }

  step(dt) {
    if (!(dt > 0) || this.particleCount === 0) return;
    const substeps = Math.max(2, Math.min(6, Math.ceil(dt / (1 / 180))));
    const hDt = Math.min(dt, 1 / 25) / substeps;
    for (let s = 0; s < substeps; s++) this._substep(hDt);
  }

  _substep(dt) {
    const h = this.h;
    const invH = this.invH;
    const nx = this.nx, ny = this.ny, nz = this.nz;
    const sY = nx, sZ = nx * ny;
    const pm = this.particleMass;
    const cellVol = h * h * h;

    this.gridMass.fill(0);
    this.gridVx.fill(0);
    this.gridVy.fill(0);
    this.gridVz.fill(0);
    this.cellMass.fill(0);
    this.cellSat.fill(0);
    this.cellLogJp.fill(0);
    this.cellStrain.fill(0);

    // 1. P2G: Linear trilinear nodal transfer + cell-centered fixed-quadrature accumulation
    for (let p = 0; p < this.particleCount; p++) {
      const gx = clamp((this.px[p] - this.originX) * invH, 0.5, nx - 1.501);
      const gy = clamp((this.py[p] - this.originY) * invH, 0.5, ny - 1.501);
      const gz = clamp((this.pz[p] - this.originZ) * invH, 0.5, nz - 1.501);
      const i0 = Math.floor(gx), j0 = Math.floor(gy), k0 = Math.floor(gz);
      const fx = gx - i0, fy = gy - j0, fz = gz - k0;

      const cIdx = k0 * sZ + j0 * sY + i0;
      this.cellMass[cIdx] += pm;
      this.cellSat[cIdx] += pm * this.saturation[p];
      this.cellLogJp[cIdx] += pm * this.logJp[p];
      const eo = p * 6, co = cIdx * 6;
      for (let q = 0; q < 6; q++) this.cellStrain[co + q] += pm * this.E[eo + q];

      const pvx = this.vx[p], pvy = this.vy[p], pvz = this.vz[p];
      const cOff = p * 9;
      for (let dk = 0; dk <= 1; dk++) {
        const wz = dk === 0 ? 1 - fz : fz;
        const dz = (dk - fz) * h;
        for (let dj = 0; dj <= 1; dj++) {
          const wyz = (dj === 0 ? 1 - fy : fy) * wz;
          const dy = (dj - fy) * h;
          for (let di = 0; di <= 1; di++) {
            const w = (di === 0 ? 1 - fx : fx) * wyz;
            const dx = (di - fx) * h;
            const nIdx = (k0 + dk) * sZ + (j0 + dj) * sY + (i0 + di);
            const mInc = w * pm;
            this.gridMass[nIdx] += mInc;
            this.gridVx[nIdx] += mInc * (pvx + this.C[cOff] * dx + this.C[cOff + 1] * dy + this.C[cOff + 2] * dz);
            this.gridVy[nIdx] += mInc * (pvy + this.C[cOff + 3] * dx + this.C[cOff + 4] * dy + this.C[cOff + 5] * dz);
            this.gridVz[nIdx] += mInc * (pvz + this.C[cOff + 6] * dx + this.C[cOff + 7] * dy + this.C[cOff + 8] * dz);
          }
        }
      }
    }

    for (let idx = 0; idx < this.gridMass.length; idx++) {
      const m = this.gridMass[idx];
      if (m > 1e-9) {
        const invM = 1 / m;
        this.gridVx[idx] = this.gridVx[idx] * invM + this.gravity[0] * dt;
        this.gridVy[idx] = this.gridVy[idx] * invM + this.gravity[1] * dt;
        this.gridVz[idx] = this.gridVz[idx] * invM + this.gravity[2] * dt;
      }
    }

    // 2. Fixed-Quadrature Cell Drucker-Prager Return Mapping + Nodal Stress Divergence!
    for (let k = 0; k < nz - 1; k++) {
      for (let j = 0; j < ny - 1; j++) {
        for (let i = 0; i < nx - 1; i++) {
          const cIdx = k * sZ + j * sY + i;
          const cm = this.cellMass[cIdx];
          if (cm < 1e-8) continue;

          const invCm = 1 / cm;
          const sat = clamp(this.cellSat[cIdx] * invCm, 0, 1);
          const logJp = this.cellLogJp[cIdx] * invCm;
          const co = cIdx * 6;
          let exx = this.cellStrain[co] * invCm;
          let eyy = this.cellStrain[co + 1] * invCm;
          let ezz = this.cellStrain[co + 2] * invCm;
          let exy = this.cellStrain[co + 3] * invCm;
          let exz = this.cellStrain[co + 4] * invCm;
          let eyz = this.cellStrain[co + 5] * invCm;

          const hardening = Math.exp(clamp(2.5 * logJp, -1.2, 1.8));
          const mu = this.mu0 * hardening;
          const lam = this.lambda0 * hardening;

          // Capillary matric suction gives wet sand/mud strong tensile cohesion (`c > 0`), whereas dry sand (`sat = 0`) is strictly cohesionless!
          const capCurve = Math.sin(Math.min(1, sat * 1.05) * Math.PI * 0.62);
          const cohesionStrain = (this.wetCohesionPa * capCurve) / Math.max(1, 3 * lam + 2 * mu);
          const alphaDp = this.alphaDpDry * (1 + 0.35 * capCurve);

          const traceE = exx + eyy + ezz;
          const meanE = traceE / 3;

          if (meanE > cohesionStrain) {
            // Tensile fracture / separation above capillary cohesion apex -> project onto cohesion apex!
            exx = eyy = ezz = cohesionStrain;
            exy = exz = eyz = 0;
          } else {
            const devXX = exx - meanE, devYY = eyy - meanE, devZZ = ezz - meanE;
            const devNorm = Math.sqrt(
              devXX * devXX + devYY * devYY + devZZ * devZZ + 2 * (exy * exy + exz * exz + eyz * eyz),
            );
            const yieldRadius = Math.max(0, -(meanE - cohesionStrain) * alphaDp * 3.0);
            if (devNorm > yieldRadius && devNorm > 1e-9) {
              const scale = yieldRadius / devNorm;
              exx = meanE + devXX * scale;
              eyy = meanE + devYY * scale;
              ezz = meanE + devZZ * scale;
              exy *= scale;
              exz *= scale;
              eyz *= scale;
            }
          }

          this.cellStrain[co] = exx; this.cellStrain[co + 1] = eyy; this.cellStrain[co + 2] = ezz;
          this.cellStrain[co + 3] = exy; this.cellStrain[co + 4] = exz; this.cellStrain[co + 5] = eyz;

          const tr = exx + eyy + ezz;
          const sxx = 2 * mu * exx + lam * tr;
          const syy = 2 * mu * eyy + lam * tr;
          const szz = 2 * mu * ezz + lam * tr;
          const sxy = 2 * mu * exy, sxz = 2 * mu * exz, syz = 2 * mu * eyz;

          const volWeight = Math.min(cellVol, cm / this.density) * dt * 0.25 * invH;
          for (let dk = 0; dk <= 1; dk++) {
            const sz = dk === 0 ? -1 : 1;
            for (let dj = 0; dj <= 1; dj++) {
              const sy = dj === 0 ? -1 : 1;
              for (let di = 0; di <= 1; di++) {
                const sx = di === 0 ? -1 : 1;
                const nIdx = (k + dk) * sZ + (j + dj) * sY + (i + di);
                const nm = this.gridMass[nIdx];
                if (nm < 1e-9) continue;
                const kF = -volWeight / nm;
                this.gridVx[nIdx] += kF * (sxx * sx + sxy * sy + sxz * sz);
                this.gridVy[nIdx] += kF * (sxy * sx + syy * sy + syz * sz);
                this.gridVz[nIdx] += kF * (sxz * sx + syz * sy + szz * sz);
              }
            }
          }
        }
      }
    }

    // 3. Domain Wall Coulomb Friction & Non-Penetration
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const idx = k * sZ + j * sY + i;
          if (this.gridMass[idx] < 1e-9) continue;
          if (i <= 1 && this.gridVx[idx] < 0) this.gridVx[idx] = 0;
          if (i >= nx - 2 && this.gridVx[idx] > 0) this.gridVx[idx] = 0;
          if (k <= 1 && this.gridVz[idx] < 0) this.gridVz[idx] = 0;
          if (k >= nz - 2 && this.gridVz[idx] > 0) this.gridVz[idx] = 0;
          if (j <= 1 && this.gridVy[idx] < 0) {
            this.gridVy[idx] = 0;
            this.gridVx[idx] *= 1 - this.wallFriction;
            this.gridVz[idx] *= 1 - this.wallFriction;
          }
          if (j >= ny - 2 && this.gridVy[idx] > 0) this.gridVy[idx] = 0;
        }
      }
    }

    // 4. G2P: Transfer velocity, APIC affine velocity gradient C, and update linearized strain
    for (let p = 0; p < this.particleCount; p++) {
      const gx = clamp((this.px[p] - this.originX) * invH, 0.5, nx - 1.501);
      const gy = clamp((this.py[p] - this.originY) * invH, 0.5, ny - 1.501);
      const gz = clamp((this.pz[p] - this.originZ) * invH, 0.5, nz - 1.501);
      const i0 = Math.floor(gx), j0 = Math.floor(gy), k0 = Math.floor(gz);
      const fx = gx - i0, fy = gy - j0, fz = gz - k0;

      let nvx = 0, nvy = 0, nvz = 0;
      let c00 = 0, c01 = 0, c02 = 0, c10 = 0, c11 = 0, c12 = 0, c20 = 0, c21 = 0, c22 = 0;
      const gradScale = 4 * invH;

      for (let dk = 0; dk <= 1; dk++) {
        const wz = dk === 0 ? 1 - fz : fz;
        const oz = dk - fz;
        for (let dj = 0; dj <= 1; dj++) {
          const wyz = (dj === 0 ? 1 - fy : fy) * wz;
          const oy = dj - fy;
          for (let di = 0; di <= 1; di++) {
            const w = (di === 0 ? 1 - fx : fx) * wyz;
            const ox = di - fx;
            const nIdx = (k0 + dk) * sZ + (j0 + dj) * sY + (i0 + di);
            const gvx = this.gridVx[nIdx], gvy = this.gridVy[nIdx], gvz = this.gridVz[nIdx];
            nvx += w * gvx; nvy += w * gvy; nvz += w * gvz;
            const wg = w * gradScale;
            c00 += wg * gvx * ox; c01 += wg * gvx * oy; c02 += wg * gvx * oz;
            c10 += wg * gvy * ox; c11 += wg * gvy * oy; c12 += wg * gvy * oz;
            c20 += wg * gvz * ox; c21 += wg * gvz * oy; c22 += wg * gvz * oz;
          }
        }
      }

      this.vx[p] = nvx; this.vy[p] = nvy; this.vz[p] = nvz;
      const cOff = p * 9;
      this.C[cOff] = c00; this.C[cOff + 1] = c01; this.C[cOff + 2] = c02;
      this.C[cOff + 3] = c10; this.C[cOff + 4] = c11; this.C[cOff + 5] = c12;
      this.C[cOff + 6] = c20; this.C[cOff + 7] = c21; this.C[cOff + 8] = c22;

      const cIdx = k0 * sZ + j0 * sY + i0;
      const co = cIdx * 6, eo = p * 6;
      this.E[eo]     = clamp(this.cellStrain[co]     + dt * c00, -0.35, 0.15);
      this.E[eo + 1] = clamp(this.cellStrain[co + 1] + dt * c11, -0.35, 0.15);
      this.E[eo + 2] = clamp(this.cellStrain[co + 2] + dt * c22, -0.35, 0.15);
      this.E[eo + 3] = clamp(this.cellStrain[co + 3] + 0.5 * dt * (c01 + c10), -0.35, 0.35);
      this.E[eo + 4] = clamp(this.cellStrain[co + 4] + 0.5 * dt * (c02 + c20), -0.35, 0.35);
      this.E[eo + 5] = clamp(this.cellStrain[co + 5] + 0.5 * dt * (c12 + c21), -0.35, 0.35);

      const divV = c00 + c11 + c22;
      if (divV < 0) this.logJp[p] = clamp(this.logJp[p] - dt * divV * 0.25, -0.5, 0.8);

      this.px[p] = clamp(this.px[p] + nvx * dt, this.minX + 0.02, this.maxX - 0.02);
      this.py[p] = clamp(this.py[p] + nvy * dt, this.minY + 0.02, this.maxY - 0.02);
      this.pz[p] = clamp(this.pz[p] + nvz * dt, this.minZ + 0.02, this.maxZ - 0.02);
    }
  }

  syncInstancedMesh(instancedMesh, { grainRadius = 0.085 } = {}) {
    const dummy = this._dummy;
    const col = this._col;
    const n = Math.min(this.particleCount, instancedMesh.count);
    for (let i = 0; i < n; i++) {
      dummy.position.set(this.px[i], this.py[i], this.pz[i]);
      dummy.scale.setScalar(grainRadius);
      dummy.updateMatrix();
      instancedMesh.setMatrixAt(i, dummy.matrix);
      const sat = this.saturation[i];
      // Dry golden desert sand -> dark cohesive wet mud
      col.setRGB(0.84 - 0.48 * sat, 0.68 - 0.42 * sat, 0.42 - 0.28 * sat);
      if (instancedMesh.instanceColor) instancedMesh.setColorAt(i, col);
    }
    instancedMesh.count = n;
    instancedMesh.instanceMatrix.needsUpdate = true;
    if (instancedMesh.instanceColor) instancedMesh.instanceColor.needsUpdate = true;
  }

  diagnostics() {
    let minX = Infinity, maxX = -Infinity, maxY = -Infinity, meanSat = 0;
    let hasNaN = false;
    for (let p = 0; p < this.particleCount; p++) {
      const x = this.px[p], y = this.py[p], z = this.pz[p];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        hasNaN = true;
        continue;
      }
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      meanSat += this.saturation[p];
    }
    return {
      particleCount: this.particleCount,
      spreadX: this.particleCount > 0 ? Math.round((maxX - minX) * 1000) / 1000 : 0,
      peakHeightY: this.particleCount > 0 ? Math.round(maxY * 1000) / 1000 : 0,
      meanSaturation: this.particleCount > 0 ? Math.round((meanSat / this.particleCount) * 1000) / 1000 : 0,
      hasNaN,
    };
  }
}
