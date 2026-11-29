// Authentic Forza Horizon 5 EngineSynth Multi-RPM Sample Audio Engine:
// Loads REAL decoded PCM WAV recordings from media/Audio/EngineSynth/
// (G_V6TTM_American_Truck_1 for Bronco R & Honda Trophy, V8NM_SVTRaptor for F-150 Raptor R & Ultra4 Bronco),
// crossfading adjacent RPM samples on both Acc (on-throttle) and Dec (off-throttle overrun) layers
// according to real EngineSynthParameters XML volume curves + GearCrack shift transients + offroad gravel/water foley!
export class EngineAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.ready = false;

    this.audioDb = null;
    this.activeBankKey = "v6tt";
    this.decodedBanks = new Map(); // bankKey -> { acc: [{rpm, buf}], dec: [{rpm, buf}], params }
    this.activeNodes = null;       // Running looping BufferSource nodes for active bank

    // Offroad tire gravel/dirt/water foley nodes + forced induction (turbo / supercharger)
    this.noiseBuf = null;
    this.gravelGain = null;
    this.gravelFilter = null;
    this.waterGain = null;
    this.waterFilter = null;
    this.fiBuffers = new Map(); // "v6tt" | "v8" -> AudioBuffer (real FH5 turbo_v6_spool / supercharger_v8_whine)
    this.fiNode = null;
    this.boostPressure = 0;
    this.prevThrottle = 0;
    this.bovCooldown = 0;
    this.revSmooth = 1000;
  }

  /**
   * Registers assets/fh5_audio_db.json metadata (decoding happens seamlessly on first user gesture).
   */
  setAudioDb(audioDb) {
    this.audioDb = audioDb;
  }

  setBank(bankKey) {
    if (!bankKey || bankKey === this.activeBankKey) return;
    this.activeBankKey = bankKey;
    if (this.ready) {
      this._ensureBankLoadedAndStarted(bankKey);
    }
  }

  unlock() {
    if (this.ready) {
      if (this.ctx && this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return;
    }
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : 0.34;
    master.connect(ctx.destination);
    this.master = master;

    // Offroad dirt/gravel/water surface noise generator (filtered white noise driven by surfaceTypes + speed/slip)
    const bufSize = ctx.sampleRate * 2;
    const noiseBuf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
    const ch = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) ch[i] = Math.random() * 2 - 1;
    this.noiseBuf = noiseBuf;

    const gNoise = ctx.createBufferSource();
    gNoise.buffer = noiseBuf;
    gNoise.loop = true;
    const gFilt = ctx.createBiquadFilter();
    gFilt.type = "bandpass";
    gFilt.frequency.value = 680;
    gFilt.Q.value = 1.1;
    const gGain = ctx.createGain();
    gGain.gain.value = 0.0;
    gNoise.connect(gFilt).connect(gGain).connect(master);
    gNoise.start();
    this.gravelFilter = gFilt;
    this.gravelGain = gGain;

    const wNoise = ctx.createBufferSource();
    wNoise.buffer = noiseBuf;
    wNoise.loop = true;
    const wFilt = ctx.createBiquadFilter();
    wFilt.type = "lowpass";
    wFilt.frequency.value = 1100;
    const wGain = ctx.createGain();
    wGain.gain.value = 0.0;
    wNoise.connect(wFilt).connect(wGain).connect(master);
    wNoise.start();
    this.waterFilter = wFilt;
    this.waterGain = wGain;

    this.ready = true;
    this._ensureBankLoadedAndStarted(this.activeBankKey);
  }

  async _ensureBankLoadedAndStarted(bankKey) {
    if (!this.ctx || !this.audioDb || !this.audioDb[bankKey]) return;
    let bank = this.decodedBanks.get(bankKey);
    if (!bank) {
      const spec = this.audioDb[bankKey];
      const decodeLayer = async (list) => {
        const out = [];
        for (const item of list || []) {
          try {
            const resp = await fetch(item.url);
            if (!resp.ok) continue;
            const arr = await resp.arrayBuffer();
            const buf = await this.ctx.decodeAudioData(arr);
            out.push({ rpm: item.rpm, buf });
          } catch (_) {
            // Skip failed sample gracefully
          }
        }
        out.sort((a, b) => a.rpm - b.rpm);
        return out;
      };
      const [acc, dec] = await Promise.all([decodeLayer(spec.acc), decodeLayer(spec.dec)]);
      bank = { acc, dec, params: spec.params || {} };
      this.decodedBanks.set(bankKey, bank);
    }

    // Also load REAL FH5 Forced Induction sample (Turbo_V6TTM or Supercharger_V8SCM) for this bank!
    const fiMap = this.audioDb.forcedInduction || {};
    const fiSpec = fiMap[bankKey] || (bankKey === "v6tt" ? fiMap.turbo_v6 : fiMap.supercharger_v8);
    const fiUrl = fiSpec?.url || fiSpec?.file;
    if (fiUrl && !this.fiBuffers.has(bankKey)) {
      try {
        const resp = await fetch(fiUrl);
        if (resp.ok) {
          const buf = await this.ctx.decodeAudioData(await resp.arrayBuffer());
          this.fiBuffers.set(bankKey, { buf, baseRpm: fiSpec.baseRpm || 8735 });
        }
      } catch (_) {}
    }

    if (bankKey !== this.activeBankKey) return;
    this._mountBankNodes(bank);
  }

  _stopActiveNodes() {
    if (this.fiNode) {
      try {
        this.fiNode.src.stop();
        this.fiNode.src.disconnect();
        this.fiNode.gain.disconnect();
      } catch (_) {}
      this.fiNode = null;
    }
    if (!this.activeNodes) return;
    for (const item of [...this.activeNodes.acc, ...this.activeNodes.dec]) {
      try {
        item.src.stop();
        item.src.disconnect();
        item.gain.disconnect();
      } catch (_) {}
    }
    this.activeNodes.bus?.disconnect();
    this.activeNodes = null;
  }

  _mountBankNodes(bank) {
    this._stopActiveNodes();
    if (!this.ctx || !this.master) return;

    const bus = this.ctx.createGain();
    bus.gain.value = 0.85;
    bus.connect(this.master);

    const spawnLayer = (samples) =>
      samples.map((s) => {
        const src = this.ctx.createBufferSource();
        src.buffer = s.buf;
        src.loop = true;
        const gain = this.ctx.createGain();
        gain.gain.value = 0.0;
        src.connect(gain).connect(bus);
        src.start(0, Math.random() * Math.max(0.05, s.buf.duration * 0.5));
        return { rpm: s.rpm, src, gain };
      });

    this.activeNodes = {
      bus,
      params: bank.params,
      acc: spawnLayer(bank.acc),
      dec: spawnLayer(bank.dec),
    };

    const fi = this.fiBuffers.get(this.activeBankKey);
    if (fi?.buf) {
      const src = this.ctx.createBufferSource();
      src.buffer = fi.buf;
      src.loop = true;
      const gain = this.ctx.createGain();
      gain.gain.value = 0.0;
      src.connect(gain).connect(bus);
      src.start(0);
      this.fiNode = { src, gain, baseRpm: fi.baseRpm, isTurbo: this.activeBankKey === "v6tt" };
    }
  }

  setMuted(muted) {
    this.muted = !!muted;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.muted ? 0 : 0.34, this.ctx.currentTime, 0.04);
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  _evalVolumeCurve(points, x) {
    if (!points || points.length === 0) return 1.0;
    if (x <= points[0][0]) return points[0][1];
    for (let i = 1; i < points.length; i++) {
      if (x <= points[i][0]) {
        const [x0, y0] = points[i - 1];
        const [x1, y1] = points[i];
        const t = (x - x0) / Math.max(1e-5, x1 - x0);
        return y0 + (y1 - y0) * t;
      }
    }
    return points[points.length - 1][1];
  }

  /**
   * Drives authentic ForzaTech EngineSynth multi-RPM crossfading & pitch-tracking every frame.
   */
  update(vehicle, dt = 0.016) {
    if (!this.ready || !this.ctx || !vehicle) return;
    const now = this.ctx.currentTime;

    const targetRpm = Math.max(850, vehicle.rpm || 1000);
    // Authentic EngineSynthParameters RPMSmoothing
    this.revSmooth += (targetRpm - this.revSmooth) * Math.min(1, 14 * dt);
    const rpm = this.revSmooth;
    const throttle = vehicle.throttleInput ?? 0;
    const normRpm = Math.max(0, Math.min(1, (rpm - 900) / Math.max(2000, (vehicle.redlineRpm || 6500) - 900)));

    if (this.activeNodes) {
      const { acc, dec, params } = this.activeNodes;
      const thrVol = this._evalVolumeCurve(params.throttleCurve, throttle);
      const rpmVol = this._evalVolumeCurve(params.rpmCurve, normRpm);
      const baseVol = Math.min(1.15, thrVol * rpmVol * 0.72);

      // Authentic Acc (load) vs Dec (overrun) crossfade!
      const accMix = Math.max(0.12, Math.min(1.0, 0.15 + throttle * 0.85));
      const decMix = 1.0 - accMix * 0.82;

      const driveLayer = (nodes, layerGain) => {
        const n = nodes.length;
        if (n === 0) return;
        for (let i = 0; i < n; i++) {
          const cur = nodes[i];
          const prevRpm = i > 0 ? nodes[i - 1].rpm : cur.rpm - 1200;
          const nextRpm = i < n - 1 ? nodes[i + 1].rpm : cur.rpm + 1800;
          let w = 0;
          if (rpm <= cur.rpm && i === 0) {
            w = 1.0;
          } else if (rpm >= cur.rpm && i === n - 1) {
            w = 1.0;
          } else if (rpm >= prevRpm && rpm <= cur.rpm) {
            w = (rpm - prevRpm) / Math.max(100, cur.rpm - prevRpm);
          } else if (rpm > cur.rpm && rpm <= nextRpm) {
            w = 1.0 - (rpm - cur.rpm) / Math.max(100, nextRpm - cur.rpm);
          }
          // Equal-power crossfade curve so RPM transitions have zero volume dip!
          const eqGain = Math.sqrt(Math.max(0, Math.min(1, w))) * layerGain;
          const pitchRate = Math.max(0.45, Math.min(2.1, rpm / cur.rpm));
          cur.src.playbackRate.setTargetAtTime(pitchRate, now, 0.025);
          cur.gain.gain.setTargetAtTime(eqGain, now, 0.03);
        }
      };

      driveLayer(acc, baseVol * accMix);
      driveLayer(dec, baseVol * decMix * 0.85);
    }

    // Real FH5 Turbo Spool / Supercharger Whine + Blow-Off Valve (BOV) Flutter on lift-off/upshift!
    const targetBoost = throttle > 0.35 ? Math.min(1, normRpm * throttle * 1.35) : 0;
    const prevBoost = this.boostPressure;
    this.boostPressure += (targetBoost - this.boostPressure) * Math.min(1, (targetBoost > this.boostPressure ? 4.5 : 8.0) * dt);
    if (this.bovCooldown > 0) this.bovCooldown -= dt;

    if (this.fiNode) {
      const fiVol = this.fiNode.isTurbo
        ? this.boostPressure * this.boostPressure * 0.24
        : Math.max(0, normRpm - 0.15) * (0.08 + throttle * 0.18);
      const fiPitch = this.fiNode.isTurbo
        ? 0.62 + this.boostPressure * 0.68 + normRpm * 0.22
        : 0.48 + normRpm * 0.78;
      this.fiNode.gain.gain.setTargetAtTime(fiVol, now, 0.04);
      this.fiNode.src.playbackRate.setTargetAtTime(Math.max(0.4, Math.min(2.0, fiPitch)), now, 0.03);
    }

    // Trigger crisp Turbo BOV flutter when lifting off throttle or shifting under high boost!
    const liftedOff = this.prevThrottle > 0.55 && throttle < 0.25;
    if (this.activeBankKey === "v6tt" && prevBoost > 0.52 && (liftedOff || vehicle.justShifted) && this.bovCooldown <= 0) {
      this.playTurboBov(prevBoost);
      this.bovCooldown = 0.45;
    }
    this.prevThrottle = throttle;

    // Authentic EngineSynthParameters GearCrack exhaust pop on high-RPM upshift or overrun anti-lag backfire!
    if ((vehicle.justShifted || vehicle.justBackfired) && rpm > 3800) {
      this.playGearCrack();
    }

    // Authentic Baja Suspension Bottom-Out / Jump Landing Thud!
    if (vehicle.lastLandingImpact > 0.14) {
      this.playLandingThud(vehicle.lastLandingImpact);
    }

    // Offroad gravel / creek splash foley
    const absSpd = Math.abs(vehicle.speed || 0);
    const isWater = vehicle.surface?.id === "water";
    const grounded = vehicle.groundedCount > 0;
    const gravelLevel = grounded && !isWater ? Math.min(0.32, (absSpd / 52) * (0.10 + (vehicle.slipRatio || 0) * 0.34)) : 0;
    const waterLevel = grounded && isWater ? Math.min(0.44, (absSpd / 32) * 0.38) : 0;

    this.gravelGain.gain.setTargetAtTime(gravelLevel, now, 0.05);
    this.gravelFilter.frequency.setTargetAtTime(480 + absSpd * 18 + (vehicle.slipRatio || 0) * 560, now, 0.05);
    this.waterGain.gain.setTargetAtTime(waterLevel, now, 0.04);
    this.waterFilter.frequency.setTargetAtTime(750 + absSpd * 30, now, 0.04);
  }

  playTurboBov(strength = 0.8) {
    if (!this.ready || !this.ctx || this.muted || !this.noiseBuf) return;
    const now = this.ctx.currentTime;
    // 3-pulse rally compressor surge ("stu-tu-tu" / pneumatic hiss)
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = "bandpass";
    filt.Q.value = 3.2;
    filt.frequency.setValueAtTime(3400, now);
    filt.frequency.exponentialRampToValueAtTime(1450, now + 0.24);

    const g = this.ctx.createGain();
    const peak = Math.min(0.26, 0.16 * strength);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(peak, now + 0.015);
    g.gain.linearRampToValueAtTime(peak * 0.28, now + 0.065);
    g.gain.linearRampToValueAtTime(peak * 0.72, now + 0.105);
    g.gain.linearRampToValueAtTime(peak * 0.18, now + 0.155);
    g.gain.linearRampToValueAtTime(peak * 0.42, now + 0.195);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);

    src.connect(filt).connect(g).connect(this.master);
    src.start(now, Math.random() * 0.8);
    src.stop(now + 0.30);
  }

  playLandingThud(impact = 0.5) {
    if (!this.ready || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const amp = Math.min(0.45, 0.18 + impact * 0.28);

    // 1. Deep chassis/tire compression thump (78Hz -> 26Hz)
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(78 + impact * 24, now);
    osc.frequency.exponentialRampToValueAtTime(26, now + 0.16);
    g.gain.setValueAtTime(amp, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.20);

    // 2. Crisp dirt & coil-spring suspension slap
    if (this.noiseBuf) {
      const nsrc = this.ctx.createBufferSource();
      nsrc.buffer = this.noiseBuf;
      const nf = this.ctx.createBiquadFilter();
      nf.type = "lowpass";
      nf.frequency.setValueAtTime(520 + impact * 420, now);
      nf.frequency.exponentialRampToValueAtTime(160, now + 0.18);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(amp * 0.75, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.20);
      nsrc.connect(nf).connect(ng).connect(this.master);
      nsrc.start(now, Math.random());
      nsrc.stop(now + 0.21);
    }
  }

  playGearCrack() {
    if (!this.ready || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.085);
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  playBeep(freq = 660, duration = 0.12) {
    if (!this.ready || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playCheckpoint() {
    this.playBeep(784, 0.08);
    setTimeout(() => this.playBeep(1046, 0.13), 65);
  }

  /** Plays heavy metal chassis impact + high-pitched scraping screech on car-to-car contact! */
  playMetalClash(severity = 0.5) {
    if (!this.ready || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    if (this._clashCooldown && now < this._clashCooldown) return;
    this._clashCooldown = now + 0.14;

    const amp = Math.min(0.46, 0.14 + severity * 0.34);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(135 + severity * 65, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.14);
    g.gain.setValueAtTime(amp, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.17);

    if (this.noiseBuf) {
      const nsrc = this.ctx.createBufferSource();
      nsrc.buffer = this.noiseBuf;
      const bp = this.ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.Q.value = 4.5;
      bp.frequency.setValueAtTime(2400 + Math.random() * 900, now);
      bp.frequency.exponentialRampToValueAtTime(1100, now + 0.22);
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(amp * 0.65, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      nsrc.connect(bp).connect(ng).connect(this.master);
      nsrc.start(now, Math.random() * 0.7);
      nsrc.stop(now + 0.25);
    }
  }

  /** Plays crisp wood splinter / cactus crunch when smashing roadside destructibles! */
  playPropSmash(kind = "wood_fence", strength = 0.6) {
    if (!this.ready || !this.ctx || this.muted || !this.noiseBuf) return;
    const now = this.ctx.currentTime;
    if (this._smashAudioCooldown && now < this._smashAudioCooldown) return;
    this._smashAudioCooldown = now + 0.07;

    const amp = Math.min(0.36, 0.15 + strength * 0.22);
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = "bandpass";
    filt.Q.value = kind === "cactus" || kind === "scrub" ? 1.4 : 2.6;
    filt.frequency.setValueAtTime(kind === "wood_fence" ? 1350 : 920, now);
    filt.frequency.exponentialRampToValueAtTime(320, now + 0.16);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(amp, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    src.connect(filt).connect(g).connect(this.master);
    src.start(now, Math.random() * 0.8);
    src.stop(now + 0.19);
  }

  /** Plays ascending Horizon skill-chain chime (pitch rises with chain multiplier!) */
  playSkillTick(multiplier = 1) {
    if (!this.ready || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    if (this._skillAudioCooldown && now < this._skillAudioCooldown) return;
    this._skillAudioCooldown = now + 0.08;

    const semitones = Math.min(14, (multiplier - 1) * 1.5);
    const freq = 660 * Math.pow(2, semitones / 12);
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.18, now + 0.075);
    g.gain.setValueAtTime(0.11, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.095);
  }

  /** Plays satisfying Horizon skill-chain bank chord when points cash in! */
  playSkillBank() {
    if (!this.ready || !this.ctx || this.muted) return;
    this.playBeep(587.33, 0.09);
    setTimeout(() => this.playBeep(880.0, 0.12), 55);
    setTimeout(() => this.playBeep(1174.66, 0.18), 115);
  }

  /** Plays sharp glass/plastic crack when a skill chain shatters on hard rock/wall impact! */
  playSkillBreak() {
    if (!this.ready || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(310, now);
    osc.frequency.exponentialRampToValueAtTime(92, now + 0.22);
    g.gain.setValueAtTime(0.20, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  /** Subtle tape-rewind sweep tick when scrubbing backward in time! */
  playRewindPulse() {
    if (!this.ready || !this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    if (this._rwAudioCooldown && now < this._rwAudioCooldown) return;
    this._rwAudioCooldown = now + 0.11;

    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(260, now + 0.09);
    g.gain.setValueAtTime(0.065, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + 0.10);
  }

  dispose() {
    this._stopActiveNodes();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.ready = false;
  }
}
