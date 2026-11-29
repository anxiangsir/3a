// Unified input layer: keyboard, pointer-lock or drag-orbit mouse, mouse wheel, virtual touch joystick/buttons,
// and scripted injection all write into a single code/stick model so gameplay code stays input-device agnostic.
export class Input {
  constructor(dom, {
    pointerLock = true,
    dragLook = false,
    wheelZoom = false,
    ignoreTyping = true,
    preventKeys = ["Space", "Tab"],
  } = {}) {
    this.dom = dom;
    this.keys = new Set();
    this.pressed = new Set();
    this.released = new Set();
    this.mouse = { dx: 0, dy: 0 };
    this.wheelDelta = 0;
    this.stick = { x: 0, y: 0 };
    this.locked = false;
    this.dragging = false;
    this._dragLastX = 0;
    this._dragLastY = 0;
    this.enabled = true;
    this.pointerLock = pointerLock;
    this.dragLook = dragLook;
    this.wheelZoom = wheelZoom;
    this.ignoreTyping = ignoreTyping;
    this.listeners = new Set();
    this.resetId = 0;

    const preventSet = new Set(preventKeys);
    const isTypingTarget = () => {
      if (!this.ignoreTyping || typeof document === "undefined") return false;
      const tag = document.activeElement?.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || !!document.activeElement?.isContentEditable;
    };

    this._onKeyDown = (e) => {
      if (isTypingTarget()) return;
      if (e.repeat) return;
      if (preventSet.has(e.code)) e.preventDefault();
      this.down(e.code);
    };
    this._onKeyUp = (e) => this.up(e.code);
    this._onBlur = () => {
      this.dragging = false;
      for (const k of [...this.keys]) this.up(k);
    };
    this._onMouseDown = (e) => {
      if (this.ignoreTyping && typeof document !== "undefined" && document.activeElement?.blur && isTypingTarget()) {
        document.activeElement.blur();
      }
      if (this.pointerLock && !this.locked && this.enabled && dom?.requestPointerLock) {
        this.lockPointer();
      } else if (this.dragLook && e.button === 0 && this.enabled) {
        this.dragging = true;
        this._dragLastX = e.clientX;
        this._dragLastY = e.clientY;
      }
      this.down(["Mouse0", "Mouse1", "Mouse2"][e.button] || `Mouse${e.button}`);
      if (e.button === 1) e.preventDefault();
    };
    this._onMouseUp = (e) => {
      if (e.button === 0) this.dragging = false;
      this.up(["Mouse0", "Mouse1", "Mouse2"][e.button] || `Mouse${e.button}`);
    };
    this._onContextMenu = (e) => e.preventDefault();
    this._onMouseMove = (e) => {
      if (this.locked) {
        this.mouse.dx += e.movementX;
        this.mouse.dy += e.movementY;
      } else if (this.dragLook && this.dragging) {
        const dx = e.clientX - this._dragLastX;
        const dy = e.clientY - this._dragLastY;
        this._dragLastX = e.clientX;
        this._dragLastY = e.clientY;
        this.mouse.dx += dx;
        this.mouse.dy += dy;
      }
    };
    this._onWheel = (e) => {
      if (!this.wheelZoom || !this.enabled) return;
      e.preventDefault();
      this.wheelDelta += e.deltaY;
    };
    this._onPointerLockChange = () => {
      this.locked = document.pointerLockElement === dom;
      if (this.locked) this.dragging = false;
    };

    if (typeof window !== "undefined") {
      addEventListener("keydown", this._onKeyDown);
      addEventListener("keyup", this._onKeyUp);
      addEventListener("blur", this._onBlur);
      addEventListener("mouseup", this._onMouseUp);
      addEventListener("mousemove", this._onMouseMove);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("pointerlockchange", this._onPointerLockChange);
    }
    if (dom?.addEventListener) {
      dom.addEventListener("mousedown", this._onMouseDown);
      dom.addEventListener("contextmenu", this._onContextMenu);
      if (this.wheelZoom) dom.addEventListener("wheel", this._onWheel, { passive: false });
    }
  }

  /** Subscribes a real-time observer callback `(code, isDown) => void`. */
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  down(code) {
    if (!this.keys.has(code)) {
      this.keys.add(code);
      this.pressed.add(code);
      for (const fn of this.listeners) fn(code, true);
    }
  }

  up(code) {
    if (this.keys.has(code)) {
      this.keys.delete(code);
      this.released.add(code);
      for (const fn of this.listeners) fn(code, false);
    }
  }

  look(dx, dy) {
    this.mouse.dx += dx;
    this.mouse.dy += dy;
  }

  setStick(x, y) {
    this.stick.x = x;
    this.stick.y = y;
  }

  held(code) { return this.keys.has(code); }
  wasPressed(code) { return this.pressed.has(code); }
  wasReleased(code) { return this.released.has(code); }

  takeMouse(out = null) {
    const dx = this.mouse.dx;
    const dy = this.mouse.dy;
    this.mouse.dx = 0;
    this.mouse.dy = 0;
    if (out) {
      out.dx = dx;
      out.dy = dy;
      return out;
    }
    return { dx, dy };
  }

  takeWheel() {
    const d = this.wheelDelta;
    this.wheelDelta = 0;
    return d;
  }

  /** Safely requests pointer lock, swallowing sync/async SecurityError rejections on rapid clicks or exits. */
  lockPointer() {
    if (this.locked || !this.enabled || !this.dom?.requestPointerLock) return;
    try {
      const p = this.dom.requestPointerLock();
      if (p && typeof p.catch === "function") p.catch(() => {});
    } catch { /* ignore SecurityError */ }
  }

  /** Clears held/transient inputs and bumps `resetId` so frame controllers drop stale input buffers. */
  reset() {
    for (const k of [...this.keys]) this.up(k);
    this.pressed.clear();
    this.released.clear();
    this.mouse.dx = 0;
    this.mouse.dy = 0;
    this.wheelDelta = 0;
    this.stick.x = 0;
    this.stick.y = 0;
    this.dragging = false;
    this.resetId++;
  }

  endFrame() {
    this.pressed.clear();
    this.released.clear();
  }

  dispose() {
    if (typeof window !== "undefined") {
      removeEventListener("keydown", this._onKeyDown);
      removeEventListener("keyup", this._onKeyUp);
      removeEventListener("blur", this._onBlur);
      removeEventListener("mouseup", this._onMouseUp);
      removeEventListener("mousemove", this._onMouseMove);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("pointerlockchange", this._onPointerLockChange);
    }
    if (this.dom?.removeEventListener) {
      this.dom.removeEventListener("mousedown", this._onMouseDown);
      this.dom.removeEventListener("contextmenu", this._onContextMenu);
      this.dom.removeEventListener("wheel", this._onWheel);
    }
  }
}
