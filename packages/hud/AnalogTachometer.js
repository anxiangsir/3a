// 270-degree analog tachometer + gear & digital speed readout Canvas widget.
// Extracted from Forza Horizon 5 Baja HUD.

export const HUD_FONT =
  '"Bahnschrift", "DIN Alternate", "Barlow Semi Condensed", "Roboto Condensed", "Arial Narrow", "Microsoft YaHei", "PingFang SC", sans-serif';

const SIZE = 288;
const CX = 144;
const CY = 140;
const R_ARC = 128;
const START = (135 / 180) * Math.PI;
const SWEEP = (270 / 180) * Math.PI;

export class AnalogTachometer {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.ctx = canvas?.getContext?.("2d") || null;
    this.scale = 1;
    this.needleRpm = 0;
    this.maxRpm = opts.maxRpm ?? 8000;
    this.redlineRpm = opts.redlineRpm ?? 6800;
    this.redlineColor = opts.redlineColor ?? "#ea1f54";
    this.accentColor = opts.accentColor ?? "#ffffff";
    this.unitLabel = opts.unitLabel ?? "KM/H";
    this.speedFactor = opts.speedFactor ?? 3.6; // m/s -> km/h
  }

  resize(cssScale = 1, dpr = globalThis.devicePixelRatio || 1) {
    this.scale = cssScale * dpr;
    if (!this.canvas) return;
    const px = Math.round(SIZE * this.scale);
    if (this.canvas.width !== px || this.canvas.height !== px) {
      this.canvas.width = px;
      this.canvas.height = px;
    }
  }

  /** Computes damped RPM needle angle in radians (usable in headless tests too). */
  stepNeedle(rpm, dt = 0.016) {
    const clamped = Math.max(0, Math.min(this.maxRpm, rpm));
    this.needleRpm += (clamped - this.needleRpm) * Math.min(1, dt * 16);
    const frac = this.needleRpm / Math.max(1, this.maxRpm);
    return START + frac * SWEEP;
  }

  draw({ rpm = 0, speedMs = 0, gear = 1, dt = 0.016 }) {
    const angle = this.stepNeedle(rpm, dt);
    const ctx = this.ctx;
    if (!ctx) return { angle, rpm: this.needleRpm };

    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);

    // Subtle dark disc backing
    ctx.fillStyle = "rgba(15,16,22,0.58)";
    ctx.beginPath();
    ctx.arc(CX, CY, R_ARC + 8, 0, Math.PI * 2);
    ctx.fill();

    // Base rev track
    ctx.lineCap = "butt";
    ctx.lineWidth = 10;
    ctx.strokeStyle = "rgba(255,255,255,0.18)";
    ctx.beginPath();
    ctx.arc(CX, CY, R_ARC, START, START + SWEEP);
    ctx.stroke();

    // Redline sector
    const redStart = START + (this.redlineRpm / this.maxRpm) * SWEEP;
    ctx.strokeStyle = this.redlineColor;
    ctx.beginPath();
    ctx.arc(CX, CY, R_ARC, redStart, START + SWEEP);
    ctx.stroke();

    // Active filled rev arc
    ctx.strokeStyle = this.needleRpm >= this.redlineRpm ? this.redlineColor : this.accentColor;
    ctx.beginPath();
    ctx.arc(CX, CY, R_ARC, START, angle);
    ctx.stroke();

    // Tick numerals
    const maxStep = Math.ceil(this.maxRpm / 1000);
    ctx.font = `700 18px ${HUD_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0; i <= maxStep; i++) {
      const a = START + (i / maxStep) * SWEEP;
      const rNum = R_ARC - 24;
      ctx.fillStyle = i * 1000 >= this.redlineRpm ? this.redlineColor : "rgba(255,255,255,0.85)";
      ctx.fillText(String(i), CX + Math.cos(a) * rNum, CY + Math.sin(a) * rNum);
    }

    // Needle
    ctx.strokeStyle = this.redlineColor;
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(CX - Math.cos(angle) * 18, CY - Math.sin(angle) * 18);
    ctx.lineTo(CX + Math.cos(angle) * (R_ARC - 10), CY + Math.sin(angle) * (R_ARC - 10));
    ctx.stroke();

    // Gear badge
    const gearText = gear < 0 ? "R" : gear === 0 ? "N" : String(gear);
    ctx.fillStyle = this.needleRpm >= this.redlineRpm ? this.redlineColor : "#ffde39";
    ctx.font = `800 44px ${HUD_FONT}`;
    ctx.fillText(gearText, CX, CY + 4);

    // Digital speed
    const speedVal = Math.round(Math.abs(speedMs) * this.speedFactor);
    ctx.fillStyle = "#ffffff";
    ctx.font = `800 38px ${HUD_FONT}`;
    ctx.fillText(String(speedVal).padStart(3, "0"), CX, CY + 68);
    ctx.fillStyle = "rgba(255,255,255,0.65)";
    ctx.font = `600 13px ${HUD_FONT}`;
    ctx.fillText(this.unitLabel, CX, CY + 96);

    return { angle, rpm: this.needleRpm, speedVal, gearText };
  }
}
