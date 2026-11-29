// 2D skeletal track keyframe player (PopCap .reanim.compiled / 2D affine matrix track format) for HTML5 Canvas 2D.
const DEG2RAD = Math.PI / 180;

export class ReanimPlayer {
  /**
   * @param {{ getReanimDef?: (name: string) => any, reanims?: Record<string, any>, images: Map<string, any> }} bank
   * @param {string | object} reanimNameOrDef
   * @param {object} [opts]
   */
  constructor(bank, reanimNameOrDef, opts = {}) {
    this.store = bank;
    if (typeof reanimNameOrDef === "string") {
      this.reanimName = reanimNameOrDef;
      this.def = bank.getReanimDef ? bank.getReanimDef(reanimNameOrDef) : bank.reanims?.[reanimNameOrDef];
    } else {
      this.reanimName = reanimNameOrDef?.name || "__inline__";
      this.def = reanimNameOrDef;
    }
    if (!this.def) {
      throw new Error(`Unknown reanim: ${this.reanimName}`);
    }
    this.fps = opts.fps || this.def.fps || 12;
    this.rate = opts.rate || 1.0;
    this.loop = opts.loop !== false;
    this.hiddenTracks = new Set(opts.hideTracks || []);
    this.onlyTracks = opts.onlyTracks ? new Set(opts.onlyTracks) : null;
    this.imageOverrides = new Map();
    this.tint = null;
    this.finished = false;

    this.animName = null;
    this.startFrame = 0;
    this.endFrame = Math.max(0, this.def.numFrames - 1);
    this.frameFloat = opts.randomPhase
      ? this.startFrame + Math.random() * Math.max(1, this.endFrame - this.startFrame)
      : this.startFrame;

    if (opts.anim) {
      this.play(opts.anim, { loop: this.loop, rate: this.rate, randomPhase: opts.randomPhase });
    }
  }

  setHidden(trackName, hidden = true) {
    if (hidden) this.hiddenTracks.add(trackName);
    else this.hiddenTracks.delete(trackName);
  }

  overrideImage(trackName, imageId) {
    if (!imageId) this.imageOverrides.delete(trackName);
    else this.imageOverrides.set(trackName, imageId);
  }

  hasAnim(animName) {
    return Boolean(this.def.anims && this.def.anims[animName]);
  }

  play(animName, { loop = true, rate = 1.0, randomPhase = false, forceRestart = false } = {}) {
    if (this.animName === animName && !forceRestart && !this.finished) {
      this.loop = loop;
      this.rate = rate;
      return;
    }
    this.animName = animName;
    this.loop = loop;
    this.rate = rate;
    this.finished = false;

    const range = this.def.anims?.[animName];
    if (range) {
      this.startFrame = range[0];
      this.endFrame = range[1];
    } else {
      this.startFrame = 0;
      this.endFrame = Math.max(0, this.def.numFrames - 1);
    }
    const span = Math.max(1, this.endFrame - this.startFrame);
    this.frameFloat = randomPhase ? this.startFrame + Math.random() * span : this.startFrame;
  }

  setFrameRange(startFrame, endFrame, { loop = true, rate = 1.0, randomPhase = false } = {}) {
    this.animName = "__custom__";
    this.startFrame = startFrame;
    this.endFrame = endFrame;
    this.loop = loop;
    this.rate = rate;
    this.finished = false;
    const span = Math.max(1, endFrame - startFrame);
    this.frameFloat = randomPhase ? startFrame + Math.random() * span : startFrame;
  }

  update(dt) {
    if (this.finished) return;
    const span = this.endFrame - this.startFrame;
    if (span <= 0) {
      this.frameFloat = this.startFrame;
      if (!this.loop) this.finished = true;
      return;
    }
    this.frameFloat += dt * this.fps * this.rate;
    if (this.frameFloat > this.endFrame) {
      if (this.loop) {
        const len = span + 0.999;
        this.frameFloat = this.startFrame + ((this.frameFloat - this.startFrame) % len);
      } else {
        this.frameFloat = this.endFrame;
        this.finished = true;
      }
    }
  }

  draw(ctx, worldX, worldY, { scaleX = 1, scaleY = 1, alpha = 1 } = {}) {
    const f0 = Math.max(0, Math.min(this.def.numFrames - 1, Math.floor(this.frameFloat)));
    const f1 = Math.min(this.endFrame, f0 + 1);
    const frac = this.frameFloat - f0;

    ctx.save();
    ctx.translate(worldX, worldY);
    if (scaleX !== 1 || scaleY !== 1) {
      ctx.scale(scaleX, scaleY);
    }

    for (const tr of this.def.tracks) {
      if (!tr.hasImage) continue;
      if (this.hiddenTracks.has(tr.name)) continue;
      if (this.onlyTracks && !this.onlyTracks.has(tr.name)) continue;

      const k0 = tr.frames[f0];
      if (!k0) continue;

      let x = k0[0];
      let y = k0[1];
      let kx = k0[2];
      let ky = k0[3];
      let sx = k0[4];
      let sy = k0[5];
      let ka = k0[6];
      const imgId = this.imageOverrides.get(tr.name) || k0[7];
      if (!imgId || imgId === "__HIDE__") continue;

      const k1 = tr.frames[f1];
      if (k1 && f1 !== f0 && frac > 0) {
        x += (k1[0] - x) * frac;
        y += (k1[1] - y) * frac;
        let dkx = k1[2] - kx;
        if (dkx > 180) dkx -= 360;
        else if (dkx < -180) dkx += 360;
        let dky = k1[3] - ky;
        if (dky > 180) dky -= 360;
        else if (dky < -180) dky += 360;
        kx += dkx * frac;
        ky += dky * frac;
        sx += (k1[4] - sx) * frac;
        sy += (k1[5] - sy) * frac;
        ka += (k1[6] - ka) * frac;
      }

      const img = this.store.images?.get ? this.store.images.get(imgId) : this.store.images?.[imgId];
      if (!img) continue;

      const rkx = kx * DEG2RAD;
      const rky = ky * DEG2RAD;
      const a = sx * Math.cos(rkx);
      const b = sx * Math.sin(rkx);
      const c = -sy * Math.sin(rky);
      const d = sy * Math.cos(rky);

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha * ka));
      ctx.transform(a, b, c, d, x, y);
      ctx.drawImage(img, 0, 0);
      ctx.restore();
    }

    ctx.restore();
  }
}

/**
 * Renders a static thumbnail of a Reanim-rigged unit onto an offscreen 2D canvas.
 */
export function renderReanimThumbnail(bank, config, width = 50, height = 56, createCanvas = null) {
  const c = createCanvas ? createCanvas(width, height) : document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d");
  const player = new ReanimPlayer(bank, config.reanim, {
    anim: config.thumbAnim || "anim_idle",
    hideTracks: config.hideTracks || [],
  });
  if (config.thumbFrame !== undefined) {
    player.frameFloat = config.thumbFrame;
  }
  if (config.overrides) {
    for (const [tr, im] of Object.entries(config.overrides)) {
      player.overrideImage(tr, im);
    }
  }
  player.draw(ctx, config.thumbX ?? 8, config.thumbY ?? 8, {
    scaleX: config.thumbScale ?? 0.44,
    scaleY: config.thumbScale ?? 0.44,
  });
  return c;
}
