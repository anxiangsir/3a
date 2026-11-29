// Disambiguates short-tap actions (e.g. dodge/backstep on release) from hold-to-latch actions
// (e.g. sprint after holding >= holdThreshold seconds of real time) on a shared input code.
// Automatically cancels pending taps when Input.reset() increments `resetId` or pointer capture drops.
export class HoldTapTracker {
  constructor(code = "Space", { holdThreshold = 0.24 } = {}) {
    this.code = code;
    this.holdThreshold = holdThreshold;
    this.age = null;
    this._lastResetId = -1;
    this._wasCaptured = true;
    this._state = { tapped: false, held: false, age: null };
  }

  reset() {
    this.age = null;
    this._state.tapped = false;
    this._state.held = false;
    this._state.age = null;
  }

  /**
   * Advances hold timer using real (unscaled) `rawDt` so hitstop never turns a long press into a tap.
   * Supports both `3a/core` `Input` (`wasPressed` / `wasReleased` / `held`) and `pressed` / `released` / `down` adapters.
   */
  update(input, rawDt, { captured = true } = {}) {
    const resetId = typeof input?.resetId === "number" ? input.resetId : 0;
    const lostCapture = this._wasCaptured && !captured;
    this._wasCaptured = !!captured;

    if ((this._lastResetId >= 0 && resetId !== this._lastResetId) || lostCapture) {
      this.age = null;
    }
    this._lastResetId = resetId;

    const code = this.code;
    const isPressed = input.wasPressed ? input.wasPressed(code) : input.pressed?.(code);
    const isReleased = input.wasReleased ? input.wasReleased(code) : input.released?.(code);
    const isDown = input.held ? input.held(code) : input.down?.(code);

    if (!lostCapture) {
      if (isPressed) this.age = 0;
      else if (this.age !== null) this.age += rawDt;
    }

    const tapped = this.age !== null && this.age < this.holdThreshold && !!isReleased;
    if (!isDown) this.age = null;
    const held = this.age !== null && this.age >= this.holdThreshold;

    const out = this._state;
    out.tapped = tapped;
    out.held = held;
    out.age = this.age;
    return out;
  }
}
