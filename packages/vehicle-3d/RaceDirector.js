// Offroad race director:
// - Staggered 2x2 starting grid with painted chalk-lime dirt start line (no fake asphalt checkerboards!)
// - Physical 3D flexible off-road checkpoint flag gates + twin ground flare canisters with spring-back pole deflection
// - Continuous billowing magenta/orange signal smoke plumes on active checkpoints
// - Real-time standings, lap timing, wrong-way detection, and skill chains (including destructible prop wreckage)
import * as THREE from "three";

export const SKILL_CHAIN_WINDOW = 4.5;
const MAX_CHAIN_MULTIPLIER = 10;

function makeChalkStartLineTexture() {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 64;
  const ctx = c.getContext("2d");
  ctx.clearRect(0, 0, 512, 64);

  // Weathered rally chalk/lime spray across packed dirt with tire-worn streaks
  const g = ctx.createLinearGradient(0, 0, 0, 64);
  g.addColorStop(0.0, "rgba(245, 236, 220, 0.0)");
  g.addColorStop(0.24, "rgba(245, 236, 220, 0.58)");
  g.addColorStop(0.50, "rgba(255, 248, 235, 0.72)");
  g.addColorStop(0.76, "rgba(245, 236, 220, 0.58)");
  g.addColorStop(1.0, "rgba(245, 236, 220, 0.0)");
  ctx.fillStyle = g;
  ctx.fillRect(16, 8, 480, 48);

  ctx.globalCompositeOperation = "destination-out";
  for (let i = 0; i < 90; i++) {
    const x = ((i * 73) % 490) + 10;
    const y = (i * 29) % 56;
    ctx.fillStyle = `rgba(0,0,0,${0.12 + (i % 5) * 0.07})`;
    ctx.fillRect(x, y, 8 + (i % 14), 6 + (i % 8));
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeFlagPennantTexture() {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  const grad = ctx.createLinearGradient(0, 0, 128, 128);
  grad.addColorStop(0.0, "#ff007a");
  grad.addColorStop(0.55, "#ff5518");
  grad.addColorStop(1.0, "#ffc41f");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  // Diagonal rally chevron stripes
  ctx.fillStyle = "rgba(255,255,255,0.88)";
  ctx.beginPath();
  ctx.moveTo(0, 18);
  ctx.lineTo(128, 44);
  ctx.lineTo(128, 62);
  ctx.lineTo(0, 36);
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class RaceDirector {
  constructor(terrain, trackData, events = null) {
    this.terrain = terrain;
    this.trackData = trackData;
    this.events = events;
    this.totalLaps = trackData.laps ?? 2;
    this.checkpoints = (trackData.checkpoints || []).map((cp, idx) => {
      const info = terrain.sampleAt(cp.x, cp.z);
      return {
        index: idx,
        x: cp.x,
        y: info.y,
        z: cp.z,
        dirX: cp.dirX,
        dirZ: cp.dirZ,
        rx: -cp.dirZ,
        rz: cp.dirX,
        width: cp.width ?? terrain.roadWidth * 1.45,
        isStart: !!cp.isStart,
      };
    });

    this.state = "idle";
    this.countdown = 3.2;
    this.lastBeep = 4;
    this.raceTime = 0;
    this.racers = [];
    this.standings = [];
    this._standingsCmp = (a, b) => {
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.totalProgress - a.totalProgress;
    };
    this._playerState = {
      state: "idle",
      countdown: 0,
      raceTime: 0,
      lapTime: 0,
      rank: 1,
      totalRacers: 0,
      lap: 1,
      totalLaps: this.totalLaps,
      checkpoint: 0,
      checkpointPos: null,
      isFinishNext: false,
      totalCheckpoints: this.checkpoints.length,
      distToCp: 0,
      progressPct: 0,
      wrongWay: false,
      bestLap: Infinity,
      maxAirTime: 0,
      skillScore: 0,
      chainPoints: 0,
      chainMultiplier: 1,
      chainTimeFrac: 0,
    };
    this._resetSkillState();

    this.gateGroup = new THREE.Group();
    this.gateGroup.name = "race_checkpoint_gates";
    this.flagPosts = [];
    this._flareTimer = 0;
    this._windClock = 0;
    this._buildCheckpointGates();
  }

  _buildCheckpointGates() {
    const startCp = this.checkpoints.find((c) => c.isStart);
    if (startCp) {
      const lineGeo = new THREE.PlaneGeometry(startCp.width * 0.92, 2.2);
      lineGeo.rotateX(-Math.PI / 2);
      const lineMat = new THREE.MeshBasicMaterial({
        map: makeChalkStartLineTexture(),
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      });
      const line = new THREE.Mesh(lineGeo, lineMat);
      line.position.set(startCp.x, startCp.y + 0.08, startCp.z);
      line.rotation.y = Math.atan2(startCp.dirX, startCp.dirZ);
      this.gateGroup.add(line);
    }

    // Shared geometries & materials for physical flexible checkpoint poles + flare pots
    const poleGeo = new THREE.CylinderGeometry(0.055, 0.085, 4.6, 8);
    poleGeo.translate(0, 2.3, 0);
    const basePotGeo = new THREE.CylinderGeometry(0.28, 0.36, 0.32, 10);
    basePotGeo.translate(0, 0.16, 0);
    const flagGeo = new THREE.PlaneGeometry(1.35, 2.35, 3, 2);
    flagGeo.translate(0.68, 3.35, 0);

    const poleMat = new THREE.MeshStandardMaterial({
      color: 0xff4500,
      emissive: 0x551000,
      emissiveIntensity: 0.45,
      roughness: 0.35,
      metalness: 0.15,
    });
    const basePotMat = new THREE.MeshStandardMaterial({
      color: 0x262428,
      emissive: 0xff2255,
      emissiveIntensity: 0.55,
      roughness: 0.52,
      metalness: 0.65,
    });
    const flagMat = new THREE.MeshStandardMaterial({
      map: makeFlagPennantTexture(),
      emissive: 0xff2068,
      emissiveIntensity: 0.28,
      roughness: 0.52,
      side: THREE.DoubleSide,
    });

    for (let i = 0; i < this.checkpoints.length; i++) {
      const cp = this.checkpoints[i];
      if (cp.isStart) continue;
      const halfSpan = cp.width * 0.5;
      const gateYaw = Math.atan2(cp.dirX, cp.dirZ);

      for (const side of [-1, 1]) {
        const gx = cp.x + cp.rx * side * halfSpan;
        const gz = cp.z + cp.rz * side * halfSpan;
        const gy = this.terrain.sampleAt(gx, gz).y - 0.05;

        const pot = new THREE.Mesh(basePotGeo, basePotMat);
        pot.position.set(gx, gy, gz);
        pot.castShadow = true;
        this.gateGroup.add(pot);

        const pivot = new THREE.Group();
        pivot.position.set(gx, gy + 0.12, gz);
        pivot.rotation.y = gateYaw + (side > 0 ? Math.PI : 0);

        const pole = new THREE.Mesh(poleGeo, poleMat);
        pole.castShadow = true;
        const flag = new THREE.Mesh(flagGeo, flagMat);
        flag.castShadow = true;
        pivot.add(pole, flag);
        this.gateGroup.add(pivot);

        this.flagPosts.push({
          cpIndex: i,
          side,
          x: gx,
          y: gy,
          z: gz,
          pivot,
          flag,
          tiltX: 0,
          tiltZ: 0,
          velX: 0,
          velZ: 0,
        });
      }
    }
  }

  _resetSkillState() {
    this.skillScore = 0;
    this.chainPoints = 0;
    this.chainMultiplier = 1;
    this.chainSkills = 0;
    this.chainTimer = 0;
    this._driftTimer = 0;
    this._speedTimer = 0;
    this._draftTimer = 0;
    this._nearMissCooldown = 0;
    this._waterCooldown = 0;
    this._justSmashedCount = 0;
    this._smashAirComboWindow = 0;
  }

  awardExternalSkill(label, points, { isSmash = false } = {}) {
    if (this.state !== "racing") return;
    if (isSmash) {
      this._justSmashedCount++;
      this._smashAirComboWindow = 1.6;
    }
    this._awardSkill(label, points);
  }

  breakSkillChain() {
    if (this.chainSkills === 0 || this.chainPoints <= 0) return;
    const lost = this.chainPoints * this.chainMultiplier;
    this.chainPoints = 0;
    this.chainMultiplier = 1;
    this.chainSkills = 0;
    this.chainTimer = 0;
    this.events?.emit("race:skillBreak", { lost });
  }

  setupGrid(entries) {
    this.racers = [];
    const totalLen = this.terrain.totalLength;

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const row = Math.floor(i / 2);
      const col = i % 2 === 0 ? -1 : 1;
      const gridS = totalLen - (9.2 + row * 7.6);
      const pt = this.terrain.pointAtDistance(gridS);
      const lat = col * 2.45;
      const sx = pt.x + pt.rx * lat;
      const sz = pt.z + pt.rz * lat;
      e.vehicle.reset(sx, sz, pt.yaw);

      this.racers.push({
        id: e.id || e.vehicle.id,
        name: e.name || e.vehicle.name,
        carName: e.carName || e.vehicle.name,
        vehicle: e.vehicle,
        isPlayer: !!e.isPlayer,
        lap: 1,
        nextCp: 1 % this.checkpoints.length,
        passedCps: 0,
        totalProgress: -9.2 - row * 7.6,
        finished: false,
        finishTime: 0,
        lapStart: 0,
        bestLap: Infinity,
        maxAirTime: 0,
        currentAirPeak: 0,
        wrongWay: false,
        lastValidCp: 0,
        missedTimer: 0,
      });
    }

    for (let i = 0; i < this.flagPosts.length; i++) {
      const fp = this.flagPosts[i];
      fp.tiltX = 0; fp.tiltZ = 0; fp.velX = 0; fp.velZ = 0;
      fp.pivot.rotation.x = 0; fp.pivot.rotation.z = 0;
    }

    this.state = "countdown";
    this.countdown = 3.0;
    this.lastBeep = 4;
    this.raceTime = 0;
    this._resetSkillState();
    this._prevPlayerRank = entries.length;
    this._sortStandings();
  }

  _awardSkill(label, points) {
    this.chainPoints += points;
    this.chainMultiplier = this.chainSkills === 0 ? 1 : Math.min(MAX_CHAIN_MULTIPLIER, this.chainMultiplier + 1);
    this.chainSkills++;
    this.chainTimer = SKILL_CHAIN_WINDOW;
    this.events?.emit("race:skill", {
      label,
      points,
      chainPoints: this.chainPoints,
      multiplier: this.chainMultiplier,
    });
  }

  _bankSkillChain() {
    if (this.chainSkills === 0) return;
    const banked = this.chainPoints * this.chainMultiplier;
    this.skillScore += banked;
    this.events?.emit("race:skillBank", { banked, total: this.skillScore });
    this.chainPoints = 0;
    this.chainMultiplier = 1;
    this.chainSkills = 0;
    this.chainTimer = 0;
  }

  respawnRacer(racer) {
    const cp = this.checkpoints[racer.lastValidCp] || this.checkpoints[0];
    const yaw = Math.atan2(cp.dirX, cp.dirZ);
    racer.vehicle.reset(cp.x, cp.z, yaw);
  }

  /**
   * Emits towering magenta & vivid orange flare smoke plumes from the active & upcoming checkpoint canisters.
   */
  emitCheckpointFlares(vfx, dt) {
    if (!vfx || this.flagPosts.length === 0) return;
    this._flareTimer += dt;
    if (this._flareTimer < 0.22) return;
    this._flareTimer = 0;

    let player = null;
    for (let i = 0; i < this.racers.length; i++) {
      if (this.racers[i].isPlayer) {
        player = this.racers[i];
        break;
      }
    }
    if (!player) return;

    const activeIdx = player.nextCp;
    const lookIdx = (activeIdx + 1) % Math.max(1, this.checkpoints.length);

    for (let i = 0; i < this.flagPosts.length; i++) {
      const fp = this.flagPosts[i];
      const isPrimary = fp.cpIndex === activeIdx;
      if (!isPrimary && fp.cpIndex !== lookIdx) continue;
      if (!isPrimary && Math.random() > 0.45) continue;

      const flareColor = isPrimary
        ? (fp.side < 0 ? 0xff1f78 : 0xff5a14)
        : 0xff7b28;
      vfx.spawnPuff(
        fp.x + (Math.random() - 0.5) * 0.35,
        fp.y + 0.55,
        fp.z + (Math.random() - 0.5) * 0.35,
        (Math.random() - 0.5) * 1.1 + 0.45,
        isPrimary ? 5.2 + Math.random() * 2.4 : 3.6 + Math.random() * 1.6,
        (Math.random() - 0.5) * 1.1,
        flareColor,
        isPrimary ? 0.65 : 0.55,
        isPrimary ? 4.8 : 3.4,
        isPrimary ? 1.75 : 1.25,
        isPrimary ? 0.66 : 0.40,
        0.80,
        fp.y,
        2.9,
      );
    }
  }

  update(dt) {
    if (this.state === "idle") return;
    this._windClock += dt;

    // Spring-back flexible checkpoint flag poles & wind flutter (zero allocations)
    const hPole = Math.min(dt, 0.033);
    for (let i = 0; i < this.flagPosts.length; i++) {
      const fp = this.flagPosts[i];
      for (let r = 0; r < this.racers.length; r++) {
        const v = this.racers[r].vehicle;
        const dx = fp.x - v.position.x;
        const dz = fp.z - v.position.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 5.8 && v.speedKmh > 8) {
          if (Math.abs(fp.tiltX) < 0.35 && Math.abs(fp.tiltZ) < 0.35 && this.racers[r].isPlayer && this.state === "racing") {
            this._awardSkill("擦旗过弯", 200);
          }
          fp.velX += (v.velocity.z * 0.22);
          fp.velZ -= (v.velocity.x * 0.22);
        }
      }
      fp.velX += (-fp.tiltX * 26.0 - fp.velX * 5.2) * hPole;
      fp.velZ += (-fp.tiltZ * 26.0 - fp.velZ * 5.2) * hPole;
      fp.tiltX = Math.max(-1.25, Math.min(1.25, fp.tiltX + fp.velX * hPole));
      fp.tiltZ = Math.max(-1.25, Math.min(1.25, fp.tiltZ + fp.velZ * hPole));
      fp.pivot.rotation.x = fp.tiltX;
      fp.pivot.rotation.z = fp.tiltZ;
      fp.flag.rotation.y = Math.sin(this._windClock * 7.5 + i * 1.3) * 0.16;
    }

    if (this.state === "countdown") {
      this.countdown -= dt;
      const whole = Math.ceil(this.countdown);
      if (whole < this.lastBeep && whole >= 1) {
        this.lastBeep = whole;
        this.events?.emit("race:countdown", { count: whole });
      }
      if (this.countdown <= 0) {
        this.state = "racing";
        this.raceTime = 0;
        for (const r of this.racers) r.lapStart = 0;
        this.events?.emit("race:go", {});
      }
      return;
    }

    if (this.state === "racing") {
      this.raceTime += dt;
    }

    const nCp = this.checkpoints.length;
    for (const r of this.racers) {
      if (r.finished) continue;

      const v = r.vehicle;
      if (v.airTime > r.currentAirPeak) {
        r.currentAirPeak = v.airTime;
        if (v.airTime > r.maxAirTime) r.maxAirTime = v.airTime;
      } else if (v.groundedCount > 0 && r.currentAirPeak > 0.42) {
        if (r.isPlayer && this.state === "racing") {
          if (this._smashAirComboWindow > 0) {
            this._awardSkill("袋鼠跳连击", 1000);
            this._smashAirComboWindow = 0;
          } else if (r.currentAirPeak > 1.2) {
            this._awardSkill("终极腾空技术", 1500);
          } else if (r.currentAirPeak > 0.78) {
            this._awardSkill("超级腾空技术", 900);
          } else {
            this._awardSkill("腾空技术", 500);
          }
        }
        r.currentAirPeak = 0;
      }

      if (r.isPlayer && this.state === "racing") {
        // Hard crash into solid boulder / steel tower shatters unbanked skill chain (just like FH5! Rewind recovers it!)
        if ((v.lastWallHitSpeed || 0) > 10.5 && this.chainSkills > 0) {
          this.breakSkillChain();
        }

        if (this.chainTimer > 0) {
          this.chainTimer -= dt;
          if (this.chainTimer <= 0) this._bankSkillChain();
        }
        if (this._waterCooldown > 0) this._waterCooldown -= dt;
        if (this._nearMissCooldown > 0) this._nearMissCooldown -= dt;
        if (this._smashAirComboWindow > 0) this._smashAirComboWindow -= dt;

        if (v.groundedCount > 0 && v.slipRatio > 0.28 && v.speedKmh > 48) {
          this._driftTimer += dt;
          if (this._driftTimer > 0.68) {
            this._driftTimer = 0;
            if (v.handbraking) this._awardSkill("手刹漂移技术", 450);
            else if (v.speedKmh > 125) this._awardSkill("极速漂移技术", 600);
            else this._awardSkill("侧滑漂移技术", 350);
          }
        } else {
          this._driftTimer = Math.max(0, this._driftTimer - dt * 1.5);
        }

        if (v.groundedCount > 0 && v.surface?.id === "water" && v.speedKmh > 60 && this._waterCooldown <= 0) {
          this._waterCooldown = 4.0;
          this._awardSkill("破浪涉水技术", 450);
        }

        if (v.speedKmh > 175 && !r.wrongWay) {
          this._speedTimer += dt;
          if (this._speedTimer > 2.0) {
            this._speedTimer = 0;
            this._awardSkill(v.speedKmh > 205 ? "终极极速技术" : "极速技术", v.speedKmh > 205 ? 600 : 300);
          }
        } else {
          this._speedTimer = Math.max(0, this._speedTimer - dt);
        }

        // Authentic FH5-style drafting (slipstream) and near-miss detection against rival trucks.
        const vsy = Math.sin(v.yaw);
        const vcy = Math.cos(v.yaw);
        let draftingNow = false;
        for (let k = 0; k < this.racers.length; k++) {
          const other = this.racers[k];
          if (other === r) continue;
          const ov = other.vehicle;
          const dx = ov.position.x - v.position.x;
          const dz = ov.position.z - v.position.z;
          const d = Math.hypot(dx, dz);
          if (d < 3.1 || d > 24.0) continue;
          const fwd = dx * vsy + dz * vcy;
          const lat = Math.abs(dx * vcy - dz * vsy);
          if (fwd > 4.0 && fwd < 22.0 && lat < 2.4 && v.speedKmh > 95 && ov.speedKmh > 80) {
            draftingNow = true;
          }
          if (this._nearMissCooldown <= 0 && Math.abs(fwd) < 2.8 && lat >= 3.15 && lat <= 4.65 && (v.speedKmh - ov.speedKmh > 24 || v.speedKmh > 145)) {
            this._nearMissCooldown = 3.5;
            this._awardSkill("惊险擦肩", 400);
          }
        }
        if (draftingNow) {
          this._draftTimer += dt;
          if (this._draftTimer > 1.25) {
            this._draftTimer = 0;
            this._awardSkill("尾流技术", 300);
          }
        } else {
          this._draftTimer = Math.max(0, this._draftTimer - dt * 1.5);
        }
      }

      // Check active checkpoint crossing (aligned with physical flag poles + wheel-clip tolerance).
      const cp = this.checkpoints[r.nextCp];
      if (cp) {
        const dx = v.position.x - cp.x;
        const dz = v.position.z - cp.z;
        const along = dx * cp.dirX + dz * cp.dirZ;
        const across = Math.abs(dx * cp.rx + dz * cp.rz);
        const hitRadius = cp.width * 0.54 + 2.6;

        if (Math.abs(along) < 14.5 && across < hitRadius) {
          r.missedTimer = 0;
          r.lastValidCp = r.nextCp;
          r.passedCps++;
          const crossedStart = r.nextCp === 0;
          r.nextCp = (r.nextCp + 1) % nCp;

          if (crossedStart && r.passedCps >= nCp) {
            const lapDuration = this.raceTime - r.lapStart;
            if (lapDuration < r.bestLap) r.bestLap = lapDuration;
            r.lapStart = this.raceTime;

            if (r.lap >= this.totalLaps) {
              r.finished = true;
              r.finishTime = this.raceTime;
              if (r.isPlayer) {
                this._bankSkillChain();
                this.state = "finished";
                this._sortStandings();
                const rank = this.standings.findIndex((s) => s === r) + 1;
                this.events?.emit("race:finish", {
                  rank,
                  time: r.finishTime,
                  bestLap: r.bestLap,
                  maxAirTime: r.maxAirTime,
                  skillScore: this.skillScore,
                  standings: this.standings,
                });
              }
            } else {
              r.lap++;
              if (r.isPlayer) {
                this.events?.emit("race:lap", { lap: r.lap, totalLaps: this.totalLaps, lapDuration });
              }
            }
          } else if (r.isPlayer) {
            this.events?.emit("race:checkpoint", {
              index: r.lastValidCp,
              next: r.nextCp,
              total: nCp,
            });
          }
        } else if (along > 22.0 && along < 140.0 && across >= hitRadius) {
          // Missed-checkpoint warning & automatic 2.8s respawn (just like original off-road races!)
          if (r.missedTimer === 0 && r.isPlayer) {
            this.events?.emit("race:missedCheckpoint", { index: r.nextCp });
          }
          r.missedTimer += dt;
          if (r.missedTimer > (r.isPlayer ? 2.8 : 1.2)) {
            r.missedTimer = 0;
            const yaw = Math.atan2(cp.dirX, cp.dirZ);
            r.vehicle.reset(cp.x - cp.dirX * 6.0, cp.z - cp.dirZ * 6.0, yaw);
          }
        } else if (along < 10.0) {
          r.missedTimer = 0;
        }
      }

      const nextCp = this.checkpoints[r.nextCp];
      const distToNext = nextCp ? Math.hypot(v.position.x - nextCp.x, v.position.z - nextCp.z) : 0;
      r.totalProgress = r.passedCps * 1000 - distToNext;

      if (r.isPlayer) {
        const nearest = this.terrain.closestTrackPoint(v.position.x, v.position.z, 2);
        const hDot = Math.sin(v.yaw) * nearest.sample.tx + Math.cos(v.yaw) * nearest.sample.tz;
        r.wrongWay = v.speed > 4 && hDot < -0.45;
      }
    }

    this._sortStandings();
    if (this.state === "racing") {
      const pIdx = this.standings.findIndex((r) => r.isPlayer);
      if (pIdx >= 0) {
        const curRank = pIdx + 1;
        if (this.raceTime > 1.8 && curRank < this._prevPlayerRank) {
          this._awardSkill("超车", 500);
        }
        this._prevPlayerRank = curRank;
      }
    }
  }

  _sortStandings() {
    if (this.standings.length !== this.racers.length) {
      this.standings.length = this.racers.length;
    }
    for (let i = 0; i < this.racers.length; i++) {
      this.standings[i] = this.racers[i];
    }
    this.standings.sort(this._standingsCmp);
  }

  getPlayerState() {
    let player = null;
    for (let i = 0; i < this.racers.length; i++) {
      if (this.racers[i].isPlayer) {
        player = this.racers[i];
        break;
      }
    }
    if (!player) return null;
    let rank = 1;
    for (let i = 0; i < this.standings.length; i++) {
      if (this.standings[i] === player) {
        rank = i + 1;
        break;
      }
    }
    const cp = this.checkpoints[player.nextCp];
    const distToCp = cp ? Math.hypot(player.vehicle.position.x - cp.x, player.vehicle.position.z - cp.z) : 0;
    const totalCps = this.checkpoints.length * this.totalLaps;
    const progressPct = Math.min(100, Math.round((player.passedCps / Math.max(1, totalCps)) * 100));
    const out = this._playerState;
    out.state = this.state;
    out.countdown = Math.max(0, this.countdown);
    out.raceTime = this.raceTime;
    out.lapTime = this.state === "racing" ? this.raceTime - player.lapStart : 0;
    out.rank = rank;
    out.totalRacers = this.racers.length;
    out.lap = player.lap;
    out.totalLaps = this.totalLaps;
    out.checkpoint = player.nextCp;
    out.checkpointPos = cp || null;
    out.isFinishNext = player.nextCp === 0 && player.lap >= this.totalLaps && player.passedCps > 0;
    out.totalCheckpoints = this.checkpoints.length;
    out.distToCp = distToCp;
    out.progressPct = progressPct;
    out.wrongWay = player.wrongWay;
    out.bestLap = player.bestLap;
    out.maxAirTime = player.maxAirTime;
    out.skillScore = this.skillScore;
    out.chainPoints = this.chainPoints;
    out.chainMultiplier = this.chainMultiplier;
    out.chainTimeFrac = this.chainSkills > 0 ? Math.max(0, this.chainTimer / SKILL_CHAIN_WINDOW) : 0;
    return out;
  }
}
