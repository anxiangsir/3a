// Standard W3C Gamepad API poller feeding directly into 3a/core `Input` (`stick`, `look`, `down`/`up`), plus
// cause-typed dual-motor rumble mixed every poll (one-shot impulses + continuous channels such as tire slip).
// Zero per-frame allocations; safe in headless environments without `navigator.getGamepads` or haptics.
// Rumble-by-cause technique inspired by satyam-fp/race (idea only; independent implementation).

export const DEFAULT_GAMEPAD_MAP = {
  0: "Space",       // A / Cross -> Jump / Glide / Climb
  1: "KeyC",        // B / Circle -> Crouch / Descend / Dive
  2: "KeyJ",        // X / Square -> Attack / Smash
  3: "KeyF",        // Y / Triangle -> Enter/Exit Vehicle
  4: "KeyE",        // LB / L1 -> Grapple / Interact
  5: "KeyG",        // RB / R1 -> Gadget / Batarang
  6: "KeyS",        // LT / L2 -> Brake / Reverse
  7: "ShiftLeft",   // RT / R2 -> Sprint / Boost
  8: "Tab",         // Back / Share -> Switch Character
  9: "KeyM",        // Start / Options -> Map / Overview
  12: "ArrowUp",
  13: "ArrowDown",
  14: "ArrowLeft",
  15: "ArrowRight",
};

/**
 * One-shot rumble presets by cause: `strong` drives the low-frequency (heavy) motor, `weak` the high-frequency
 * (buzz) motor, both in [0, 1]; the impulse fades linearly to zero over `duration` seconds.
 */
export const RUMBLE_PRESETS = Object.freeze({
  impact: Object.freeze({ strong: 1.0, weak: 0.45, duration: 0.18 }),
  hit: Object.freeze({ strong: 0.5, weak: 0.3, duration: 0.1 }),
  land: Object.freeze({ strong: 0.7, weak: 0.2, duration: 0.14 }),
  shot: Object.freeze({ strong: 0.3, weak: 0.75, duration: 0.06 }),
  explosion: Object.freeze({ strong: 1.0, weak: 1.0, duration: 0.45 }),
  kerb: Object.freeze({ strong: 0.0, weak: 0.6, duration: 0.07 }),
  gravel: Object.freeze({ strong: 0.2, weak: 0.45, duration: 0.09 }),
});

const RUMBLE_SLOTS = 8;
const RUMBLE_EPS = 0.01;

export class GamepadBridge {
  /**
   * @param {import('./Input.js').Input} input
   * @param {object} [opts]
   * @param {number} [opts.deadzone=0.16]
   * @param {number} [opts.lookSensitivity=14]
   * @param {Record<number, string>} [opts.buttonMap]
   * @param {number} [opts.rumbleScale=1] Global rumble multiplier (0 disables haptics, e.g. an accessibility toggle).
   * @param {number} [opts.rumbleRefresh=0.08] Seconds between keep-alive `playEffect` calls while rumble is active.
   */
  constructor(input, opts = {}) {
    this.input = input;
    this.deadzone = opts.deadzone ?? 0.16;
    this.lookSensitivity = opts.lookSensitivity ?? 14.0;
    this.buttonMap = { ...DEFAULT_GAMEPAD_MAP, ...(opts.buttonMap || {}) };
    this.connected = false;
    this.activePadIndex = -1;
    this._prevButtons = new Map();
    this._stickActive = false;

    this.rumbleScale = opts.rumbleScale ?? 1;
    this.rumbleRefresh = opts.rumbleRefresh ?? 0.08;
    /** Motor magnitudes mixed by the last `poll` (after `rumbleScale`). */
    this.rumbleStrong = 0;
    this.rumbleWeak = 0;
    this._shotStrong = new Float32Array(RUMBLE_SLOTS);
    this._shotWeak = new Float32Array(RUMBLE_SLOTS);
    this._shotLeft = new Float32Array(RUMBLE_SLOTS);
    this._shotDur = new Float32Array(RUMBLE_SLOTS);
    this._channels = new Map();
    this._sentStrong = 0;
    this._sentWeak = 0;
    this._sinceSend = Infinity;
    this._effect = { startDelay: 0, duration: 0, strongMagnitude: 0, weakMagnitude: 0 };
  }

  /**
   * Queues a one-shot rumble impulse. Mixed with other impulses and channels by taking the maximum per motor.
   * @param {keyof typeof RUMBLE_PRESETS | { strong: number, weak: number, duration: number }} kind Preset name or spec.
   * @param {number} [intensity=1] Scales both motors.
   * @returns {boolean} `false` for an unknown preset or a non-positive duration.
   */
  rumble(kind, intensity = 1) {
    const spec = typeof kind === "string" ? RUMBLE_PRESETS[kind] : kind;
    if (!spec || !(spec.duration > 0)) return false;
    let slot = 0;
    for (let i = 0; i < RUMBLE_SLOTS; i++) {
      if (this._shotLeft[i] <= 0) { slot = i; break; }
      // Every slot busy: replace the impulse closest to finishing.
      if (this._shotLeft[i] < this._shotLeft[slot]) slot = i;
    }
    this._shotStrong[slot] = clamp01(spec.strong * intensity);
    this._shotWeak[slot] = clamp01(spec.weak * intensity);
    this._shotLeft[slot] = spec.duration;
    this._shotDur[slot] = spec.duration;
    return true;
  }

  /**
   * Sets a continuous rumble channel (e.g. `"slip"` from tire slip, `"engine"` from rpm) that persists until changed.
   * Setting both magnitudes to 0 silences the channel.
   */
  setRumbleChannel(name, strong, weak) {
    let ch = this._channels.get(name);
    if (!ch) {
      ch = { strong: 0, weak: 0 };
      this._channels.set(name, ch);
    }
    ch.strong = clamp01(strong);
    ch.weak = clamp01(weak);
  }

  /** Drops every queued impulse and channel; the motors stop on the next `poll`. */
  clearRumble() {
    this._shotLeft.fill(0);
    for (const ch of this._channels.values()) ch.strong = ch.weak = 0;
  }

  _updateRumble(pad, dt) {
    let strong = 0;
    let weak = 0;
    for (let i = 0; i < RUMBLE_SLOTS; i++) {
      const left = this._shotLeft[i];
      if (left <= 0) continue;
      const k = left / this._shotDur[i];
      strong = Math.max(strong, this._shotStrong[i] * k);
      weak = Math.max(weak, this._shotWeak[i] * k);
      this._shotLeft[i] = left - dt;
    }
    for (const ch of this._channels.values()) {
      if (ch.strong > strong) strong = ch.strong;
      if (ch.weak > weak) weak = ch.weak;
    }
    const scale = clamp01(this.rumbleScale);
    strong *= scale;
    weak *= scale;
    if (strong < RUMBLE_EPS) strong = 0;
    if (weak < RUMBLE_EPS) weak = 0;
    this.rumbleStrong = strong;
    this.rumbleWeak = weak;

    const actuator = pad && pad.vibrationActuator;
    if (!actuator || typeof actuator.playEffect !== "function") return;
    this._sinceSend += dt;
    const silent = strong === 0 && weak === 0;
    const wasSilent = this._sentStrong === 0 && this._sentWeak === 0;
    if (silent) {
      if (!wasSilent) this._stopActuator(actuator);
      return;
    }
    const changed = Math.abs(strong - this._sentStrong) > 0.04 || Math.abs(weak - this._sentWeak) > 0.04;
    if (!changed && !wasSilent && this._sinceSend < this.rumbleRefresh) return;
    const fx = this._effect;
    // Each effect outlives the refresh interval slightly so keep-alives overlap without gaps.
    fx.duration = Math.ceil(this.rumbleRefresh * 1000) + 40;
    fx.strongMagnitude = strong;
    fx.weakMagnitude = weak;
    swallow(actuator.playEffect("dual-rumble", fx));
    this._sentStrong = strong;
    this._sentWeak = weak;
    this._sinceSend = 0;
  }

  _stopActuator(actuator) {
    if (typeof actuator.reset === "function") swallow(actuator.reset());
    else {
      const fx = this._effect;
      fx.duration = 1;
      fx.strongMagnitude = 0;
      fx.weakMagnitude = 0;
      swallow(actuator.playEffect("dual-rumble", fx));
    }
    this._sentStrong = 0;
    this._sentWeak = 0;
    this._sinceSend = Infinity;
  }

  _applyDeadzone(v) {
    const a = Math.abs(v);
    if (a < this.deadzone) return 0;
    return Math.sign(v) * ((a - this.deadzone) / (1 - this.deadzone));
  }

  /** Polls the first connected standard gamepad (or `mockPads` for testing) and syncs into `this.input`. */
  poll(dt = 1 / 60, mockPads = null) {
    const pads = mockPads ?? (typeof navigator !== "undefined" && navigator.getGamepads ? navigator.getGamepads() : null);
    let pad = null;
    if (pads) {
      for (let i = 0; i < pads.length; i++) {
        if (pads[i] && pads[i].connected !== false) {
          pad = pads[i];
          this.activePadIndex = i;
          break;
        }
      }
    }

    if (!pad) {
      if (this.connected) this.releaseAll();
      this.connected = false;
      this.activePadIndex = -1;
      this.clearRumble();
      this.rumbleStrong = this.rumbleWeak = 0;
      this._sentStrong = this._sentWeak = 0;
      this._sinceSend = Infinity;
      return false;
    }

    this.connected = true;
    const axes = pad.axes || [];
    const lx = this._applyDeadzone(axes[0] || 0);
    const ly = this._applyDeadzone(axes[1] || 0);
    if (lx !== 0 || ly !== 0) {
      this.input.setStick(lx, ly);
      this._stickActive = true;
    } else if (this._stickActive) {
      this.input.setStick(0, 0);
      this._stickActive = false;
    }

    const rx = this._applyDeadzone(axes[2] || 0);
    const ry = this._applyDeadzone(axes[3] || 0);
    if (rx !== 0 || ry !== 0) {
      const scale = this.lookSensitivity * Math.min(0.05, Math.max(0.005, dt)) * 60;
      this.input.look(rx * scale, ry * scale);
    }

    const btns = pad.buttons || [];
    for (const [idxStr, code] of Object.entries(this.buttonMap)) {
      const idx = Number(idxStr);
      const b = btns[idx];
      const pressed = !!(b && (typeof b === "object" ? (b.pressed || b.value > 0.5) : b > 0.5));
      const was = this._prevButtons.get(code) || false;
      if (pressed !== was) {
        this._prevButtons.set(code, pressed);
        if (pressed) this.input.down(code);
        else this.input.up(code);
      }
    }
    this._updateRumble(pad, dt);
    return true;
  }

  releaseAll() {
    for (const [code, was] of this._prevButtons.entries()) {
      if (was) this.input.up(code);
    }
    this._prevButtons.clear();
    if (this._stickActive) {
      this.input.setStick(0, 0);
      this._stickActive = false;
    }
  }
}

function clamp01(v) {
  return v > 0 ? (v < 1 ? v : 1) : 0;
}

function noop() {}

// `playEffect` / `reset` return promises that reject when the pad disconnects mid-effect; never surface those.
function swallow(p) {
  if (p && typeof p.catch === "function") p.catch(noop);
}
