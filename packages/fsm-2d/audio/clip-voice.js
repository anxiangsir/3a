// Web Audio clip playback voice with HTMLMediaElement-like controls plus linear/quadratic volume fades.
export class ClipVoice {
  constructor(source, gain) {
    this.source = source;
    this.gain = gain;
    this.paused = false;
    this.ended = false;
    this.onended = null;
    source.onended = () => {
      this.ended = true;
      if (this.onended) this.onended();
    };
  }

  set loop(value) {
    this.source.loop = value;
  }

  pause() {
    if (this.paused || this.ended) return;
    this.paused = true;
    this.source.stop();
  }

  /** Linearly ramps voice gain to `volume` over `duration` seconds. */
  fade(volume, duration) {
    if (this.paused || this.ended) return;
    const param = this.gain.gain;
    const now = this.gain.context.currentTime;
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
    param.linearRampToValueAtTime(Math.max(0, Math.min(1, volume)), now + duration);
  }

  /** Sets immediate voice gain (e.g. driven by an animation curve). */
  setVolume(volume) {
    if (this.paused || this.ended) return;
    const param = this.gain.gain;
    param.cancelScheduledValues(this.gain.context.currentTime);
    param.value = Math.max(0, Math.min(1, volume));
  }

  /** Quadratic fade-out over `duration` seconds followed by stopping the source node. */
  stopFade(duration) {
    if (this.paused || this.ended) return;
    const param = this.gain.gain;
    const now = this.gain.context.currentTime;
    const from = param.value;
    const curve = new Float32Array(33);
    for (let i = 0; i < curve.length; i++) {
      const k = 1 - i / (curve.length - 1);
      curve[i] = from * k * k;
    }
    param.cancelScheduledValues(now);
    param.setValueCurveAtTime(curve, now, duration);
    this.source.stop(now + duration);
  }
}
