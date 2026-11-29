// Cause-typed gamepad rumble mixed by GamepadBridge.poll (3a/core).
import assert from "node:assert/strict";

import { Input, GamepadBridge, RUMBLE_PRESETS } from "../packages/core/index.js";

function makePad() {
  const calls = [];
  const pad = {
    connected: true,
    axes: [0, 0, 0, 0],
    buttons: [],
    vibrationActuator: {
      playEffect(type, params) {
        calls.push({ type, strong: params.strongMagnitude, weak: params.weakMagnitude, duration: params.duration });
        return Promise.resolve("complete");
      },
      reset() {
        calls.push({ type: "reset" });
        return Promise.resolve("complete");
      },
    },
  };
  return { pad, calls };
}

const dt = 1 / 60;

// 1. A preset impulse starts at full strength and fades linearly to silence within its duration.
{
  const { pad, calls } = makePad();
  const gp = new GamepadBridge(new Input(null));
  assert.equal(gp.rumble("impact"), true);
  gp.poll(dt, [pad]);
  assert.equal(gp.rumbleStrong, RUMBLE_PRESETS.impact.strong);
  assert.ok(Math.abs(gp.rumbleWeak - RUMBLE_PRESETS.impact.weak) < 1e-6);
  assert.equal(calls[0].type, "dual-rumble");
  assert.equal(calls[0].strong, RUMBLE_PRESETS.impact.strong);
  const first = gp.rumbleStrong;
  gp.poll(dt, [pad]);
  assert.ok(gp.rumbleStrong < first, "impulse must fade");
  const expected = RUMBLE_PRESETS.impact.strong * (1 - dt / RUMBLE_PRESETS.impact.duration);
  assert.ok(Math.abs(gp.rumbleStrong - expected) < 1e-5, `linear fade: ${gp.rumbleStrong} vs ${expected}`);
  for (let i = 0; i < 20; i++) gp.poll(dt, [pad]);
  assert.equal(gp.rumbleStrong, 0);
  assert.equal(gp.rumbleWeak, 0);
  assert.equal(calls.at(-1).type, "reset", "motors are stopped once the impulse ends");
  const n = calls.length;
  gp.poll(dt, [pad]);
  assert.equal(calls.length, n, "silent pad is not re-reset every frame");
}

// 2. Impulses and continuous channels mix by per-motor maximum; channels persist until silenced.
{
  const { pad } = makePad();
  const gp = new GamepadBridge(new Input(null));
  gp.setRumbleChannel("slip", 0.2, 0.5);
  gp.rumble("hit");
  gp.poll(dt, [pad]);
  assert.equal(gp.rumbleStrong, RUMBLE_PRESETS.hit.strong);
  assert.equal(gp.rumbleWeak, 0.5);
  for (let i = 0; i < 30; i++) gp.poll(dt, [pad]);
  assert.ok(Math.abs(gp.rumbleStrong - 0.2) < 1e-6 && gp.rumbleWeak === 0.5, "channel remains after impulse ends");
  gp.setRumbleChannel("slip", 0, 0);
  gp.poll(dt, [pad]);
  assert.equal(gp.rumbleStrong, 0);
}

// 3. While steady, playEffect is only re-issued at the keep-alive interval; changes are sent immediately.
{
  const { pad, calls } = makePad();
  const gp = new GamepadBridge(new Input(null), { rumbleRefresh: 0.1 });
  gp.setRumbleChannel("engine", 0.3, 0.3);
  for (let i = 0; i < 60; i++) gp.poll(dt, [pad]);
  const sends = calls.filter((c) => c.type === "dual-rumble").length;
  assert.ok(sends >= 9 && sends <= 11, `about one keep-alive per 0.1 s over 1 s, got ${sends}`);
  assert.ok(calls.every((c) => c.type !== "dual-rumble" || c.duration > 100), "effects overlap the refresh interval");
  const before = calls.length;
  gp.setRumbleChannel("engine", 0.9, 0.3);
  gp.poll(dt, [pad]);
  assert.equal(calls.length, before + 1);
  assert.equal(calls.at(-1).strong, 0.9);
}

// 4. rumbleScale scales output and 0 disables haptics; unknown presets are rejected.
{
  const { pad, calls } = makePad();
  const gp = new GamepadBridge(new Input(null), { rumbleScale: 0.5 });
  gp.rumble("explosion");
  gp.poll(dt, [pad]);
  assert.equal(gp.rumbleStrong, 0.5);
  gp.rumbleScale = 0;
  gp.rumble("explosion");
  gp.poll(dt, [pad]);
  assert.equal(gp.rumbleStrong, 0);
  assert.equal(calls.at(-1).type, "reset");
  assert.equal(gp.rumble("nope"), false);
  assert.equal(gp.rumble({ strong: 1, weak: 1, duration: 0 }), false);
}

// 5. Pads without haptics and disconnects are safe; a disconnect drops queued rumble.
{
  const gp = new GamepadBridge(new Input(null));
  gp.rumble("impact");
  assert.equal(gp.poll(dt, [{ connected: true, axes: [], buttons: [] }]), true);
  assert.equal(gp.rumbleStrong, 1);
  gp.poll(dt, []);
  assert.equal(gp.rumbleStrong, 0);
  const { pad, calls } = makePad();
  gp.poll(dt, [pad]);
  assert.equal(calls.length, 0, "impulses queued before a disconnect do not resume");
}

// 6. More impulses than slots: the one closest to finishing is replaced, the strongest new one plays.
{
  const { pad } = makePad();
  const gp = new GamepadBridge(new Input(null));
  for (let i = 0; i < 12; i++) gp.rumble({ strong: 0.1, weak: 0.1, duration: 1 });
  gp.rumble({ strong: 0.8, weak: 0.1, duration: 1 });
  gp.poll(dt, [pad]);
  assert.equal(gp.rumbleStrong, 0.800000011920929);
}

console.log("PASS gamepad rumble: preset fade, channel mixing, keep-alive throttling, scale/disable, disconnect, slot reuse");
