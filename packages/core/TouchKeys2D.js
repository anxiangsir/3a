// Generic 2D mobile touch-to-keyboard overlay: floating left 8-way joystick + right [data-key] buttons
// dispatching standard KeyboardEvent keydown/keyup events so gameplay keeps a single keyboard code path.
export function installTouchKeys2D(opts = {}) {
  if (typeof window === "undefined") return null;
  if (!opts.force && !window.matchMedia("(hover: none) and (pointer: coarse)").matches) return null;
  document.documentElement.classList.add("touch");

  const press = (code) => window.dispatchEvent(new KeyboardEvent("keydown", { code }));
  const release = (code) => window.dispatchEvent(new KeyboardEvent("keyup", { code }));

  document.addEventListener("gesturestart", (e) => e.preventDefault());
  document.addEventListener("contextmenu", (e) => e.preventDefault());

  const buttonSelector = opts.buttonSelector || "#touch-controls [data-key]";
  for (const button of document.querySelectorAll(buttonSelector)) {
    const code = button.dataset.key;
    let pointer = null;
    button.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      if (pointer !== null) return;
      pointer = e.pointerId;
      button.setPointerCapture(e.pointerId);
      button.classList.add("pressed");
      press(code);
    });
    const up = (e) => {
      if (e.pointerId !== pointer) return;
      pointer = null;
      button.classList.remove("pressed");
      release(code);
    };
    button.addEventListener("pointerup", up);
    button.addEventListener("pointercancel", up);
  }

  // Floating directional joystick mapping angle sectors onto arrow keys.
  const zone = document.getElementById(opts.zoneId || "touch-stick-zone");
  const stick = document.getElementById(opts.stickId || "touch-stick");
  const knob = document.getElementById(opts.knobId || "touch-stick-knob");
  const held = new Set();
  let stickPointer = null;
  let originX = 0;
  let originY = 0;

  function holdArrows(next) {
    for (const code of held) {
      if (!next.has(code)) { held.delete(code); release(code); }
    }
    for (const code of next) {
      if (!held.has(code)) { held.add(code); press(code); }
    }
  }

  function moveStick(e) {
    const dx = e.clientX - originX;
    const dy = e.clientY - originY;
    const radius = stick.offsetWidth / 2;
    const distance = Math.hypot(dx, dy);
    const clamp = distance > radius ? radius / distance : 1;
    knob.style.transform = `translate(${dx * clamp}px, ${dy * clamp}px)`;
    const next = new Set();
    if (distance > radius * 0.25) {
      const angle = (Math.atan2(-dy, dx) * 180) / Math.PI;
      if (Math.abs(angle) < 70) next.add("ArrowRight");
      if (Math.abs(angle) > 110) next.add("ArrowLeft");
      if (angle > 30 && angle < 150) next.add("ArrowUp");
      if (angle < -30 && angle > -150) next.add("ArrowDown");
    }
    holdArrows(next);
  }

  if (zone && stick && knob) {
    zone.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      if (stickPointer !== null) return;
      stickPointer = e.pointerId;
      zone.setPointerCapture(e.pointerId);
      const rect = zone.getBoundingClientRect();
      originX = e.clientX;
      originY = e.clientY;
      stick.style.left = `${e.clientX - rect.left}px`;
      stick.style.top = `${e.clientY - rect.top}px`;
      stick.classList.add("active");
      moveStick(e);
    });
    zone.addEventListener("pointermove", (e) => {
      if (e.pointerId === stickPointer) moveStick(e);
    });
    const endStick = (e) => {
      if (e.pointerId !== stickPointer) return;
      stickPointer = null;
      holdArrows(new Set());
      stick.classList.remove("active");
      stick.style.left = "";
      stick.style.top = "";
      knob.style.transform = "";
    };
    zone.addEventListener("pointerup", endStick);
    zone.addEventListener("pointercancel", endStick);
  }

  const pauseOverlay = opts.pauseOverlayId ? document.getElementById(opts.pauseOverlayId) : null;
  if (pauseOverlay) {
    if (opts.pauseResumeText) {
      const span = pauseOverlay.querySelector("span");
      if (span) span.textContent = opts.pauseResumeText;
    }
    const pauseKey = opts.pauseKey || "KeyP";
    pauseOverlay.addEventListener("pointerdown", () => {
      press(pauseKey);
      release(pauseKey);
    });
  }

  const root = document.documentElement;
  const requestFullscreen = root.requestFullscreen || root.webkitRequestFullscreen;
  const fullscreenButton = opts.fullscreenButtonId ? document.getElementById(opts.fullscreenButtonId) : null;
  const isFullscreen = () => document.fullscreenElement || document.webkitFullscreenElement;

  function enterFullscreen() {
    if (!requestFullscreen || isFullscreen()) return;
    Promise.resolve(requestFullscreen.call(root, { navigationUI: "hide" }))
      .then(() => screen.orientation?.lock?.("landscape"))
      .catch(() => {});
  }

  if (fullscreenButton) {
    if (!requestFullscreen) {
      fullscreenButton.hidden = true;
    } else {
      fullscreenButton.addEventListener("click", () => {
        if (!isFullscreen()) enterFullscreen();
        else (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      });
    }
  }

  return { press, release, enterFullscreen, isFullscreen };
}
