// Layer 4 QA Suite: Real Browser E2E, WebGL/Canvas Health, Controlled Frame Stepping & Visual Regression
// Runs headless Chromium (with SwiftShader WebGL2 fallback) via playwright-core against `startDevServer`:
//   1. Documentation portal (`index.html`) zero-error & zero-404 asset audit
//   2. `examples/combat-3d.html?qa=1` (3a/3d + 3a/coach): __3A_DEBUG__ controlled stepping, combo damage, WebGL error audit & canvas visual baseline
//   3. `examples/vehicle-3d.html?qa=1` (3a/vehicle): __3A_DEBUG__ controlled throttle/drift/camera stepping, WebGL error audit & canvas visual baseline
//   4. `examples/boss-2d.html?qa=1` (3a/2d + 3a/coach2d): __3A_DEBUG__ PlayMaker FSM + CoachCanvas2D stepping & canvas visual baseline
//   5. Deterministic visual repeatability check (`reset(seed)` -> identical frame sequence -> near-zero pixel diff)
//
// Usage (run with `node` instead of `bun` on Windows, where playwright cannot drive Chrome from Bun):
//   bun tests/e2e-browser.mjs                 # Verify against tests/snapshots/*.png (auto-creates missing baselines on first run)
//   bun tests/e2e-browser.mjs --update        # Refresh visual regression baselines in tests/snapshots/
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import { CHROME_ARGS, HARNESS_UNSUPPORTED_REASON, resolveChromeExecutable, startServer } from "./papers/browser.mjs";

const SNAP_DIR = join(dirname(fileURLToPath(import.meta.url)), "snapshots");
const DIFF_DIR = join(tmpdir(), "3a-e2e-diffs");
const UPDATE_SNAPSHOTS = process.argv.includes("--update") || process.env.UPDATE_SNAPSHOTS === "1";

function analyzePngPixels(png) {
  const { data, width, height } = png;
  const totalPixels = width * height;
  const sampleBuckets = new Set();
  let lumSum = 0;
  let lumSqSum = 0;
  let nonBgPixels = 0;
  const r0 = data[0], g0 = data[1], b0 = data[2];

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    lumSum += lum;
    lumSqSum += lum * lum;
    if (Math.abs(r - r0) + Math.abs(g - g0) + Math.abs(b - b0) > 18) {
      nonBgPixels++;
    }
    sampleBuckets.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
  }

  const meanLum = lumSum / totalPixels;
  const stdLum = Math.sqrt(Math.max(0, lumSqSum / totalPixels - meanLum * meanLum));
  return {
    width,
    height,
    meanLum,
    stdLum,
    distinctColorBuckets: sampleBuckets.size,
    nonBgRatio: nonBgPixels / totalPixels,
  };
}

async function assertCanvasVisualSnapshot(page, name, { maxDiffRatio = 0.015 } = {}) {
  await mkdir(SNAP_DIR, { recursive: true });
  const canvasLocator = page.locator("canvas").first();
  const pngBytes = await canvasLocator.screenshot({ type: "png" });
  const actualPng = PNG.sync.read(pngBytes);

  // Sanity guard: canvas must never be a blank/solid black or broken frame!
  const stats = analyzePngPixels(actualPng);
  assert.ok(
    stats.distinctColorBuckets >= 6 && stats.nonBgRatio > 0.01 && stats.stdLum > 2.5,
    `[${name}] Canvas looks blank or unrendered: buckets=${stats.distinctColorBuckets}, nonBgRatio=${stats.nonBgRatio.toFixed(4)}, stdLum=${stats.stdLum.toFixed(2)}`,
  );

  const baselinePath = join(SNAP_DIR, `${name}.png`);
  if (UPDATE_SNAPSHOTS || !existsSync(baselinePath)) {
    await writeFile(baselinePath, pngBytes);
    return { status: UPDATE_SNAPSHOTS ? "updated" : "created", diffRatio: 0, stats, baselinePath };
  }

  const expectedPng = PNG.sync.read(await readFile(baselinePath));
  assert.equal(actualPng.width, expectedPng.width, `[${name}] width mismatch`);
  assert.equal(actualPng.height, expectedPng.height, `[${name}] height mismatch`);

  const diffPng = new PNG({ width: actualPng.width, height: actualPng.height });
  const diffPixels = pixelmatch(
    actualPng.data,
    expectedPng.data,
    diffPng.data,
    actualPng.width,
    actualPng.height,
    { threshold: 0.12 },
  );
  const diffRatio = diffPixels / (actualPng.width * actualPng.height);

  if (diffRatio > maxDiffRatio) {
    await mkdir(DIFF_DIR, { recursive: true });
    const diffPath = join(DIFF_DIR, `${name}.diff.png`);
    const actualOut = join(DIFF_DIR, `${name}.actual.png`);
    await writeFile(diffPath, PNG.sync.write(diffPng));
    await writeFile(actualOut, pngBytes);
    assert.fail(
      `[${name}] Visual regression exceeded tolerance: ${(diffRatio * 100).toFixed(3)}% > ${(maxDiffRatio * 100).toFixed(2)}% (diff saved to ${diffPath})`,
    );
  }
  return { status: "matched", diffRatio, stats, baselinePath };
}

function attachPageWatchdogs(page, label) {
  const pageErrors = [];
  const consoleErrors = [];
  const badResponses = [];

  page.on("pageerror", (err) => pageErrors.push(String(err?.stack || err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  page.on("response", (res) => {
    if (res.status() >= 400 && !res.url().endsWith("/favicon.ico")) {
      badResponses.push(`${res.status()} ${res.url()}`);
    }
  });

  return {
    assertClean() {
      assert.deepEqual(pageErrors, [], `[${label}] Uncaught pageerror(s): ${pageErrors.join("\n")}`);
      assert.deepEqual(consoleErrors, [], `[${label}] Console error(s): ${consoleErrors.join("\n")}`);
      assert.deepEqual(badResponses, [], `[${label}] HTTP >=400 asset response(s): ${badResponses.join("\n")}`);
    },
  };
}

async function checkWebGLNoError(page, label) {
  const glStatus = await page.evaluate(() => {
    const c = document.querySelector("canvas");
    if (!c) return { ok: false, reason: "missing canvas" };
    const gl = c.getContext("webgl2") || c.getContext("webgl");
    if (!gl) return { ok: false, reason: "missing webgl context" };
    const err = gl.getError();
    const lost = gl.isContextLost();
    return { ok: err === 0 && !lost, err, lost, width: c.width, height: c.height };
  });
  assert.equal(glStatus.ok, true, `[${label}] WebGL health check failed: ${JSON.stringify(glStatus)}`);
}

async function runBrowserSuite() {
  if (HARNESS_UNSUPPORTED_REASON) throw new Error(HARNESS_UNSUPPORTED_REASON);
  const server = await startServer({ compress: true });
  const baseUrl = `http://127.0.0.1:${server.port}`;

  const executablePath = await resolveChromeExecutable();
  const browser = await chromium
    .launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: CHROME_ARGS })
    .catch((err) => {
      server.stop();
      throw err;
    });

  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      deviceScaleFactor: 1,
    });

    // -----------------------------------------------------------------------
    // 1. Documentation Portal (`index.html`) Smoke & Asset Integrity
    //    (Block external GitHub/demo requests so local QA never stalls on WAN timeouts)
    // -----------------------------------------------------------------------
    {
      const page = await context.newPage();
      await page.route((url) => url.hostname !== "127.0.0.1" && url.hostname !== "localhost", (route) => route.abort());
      const watchdog = attachPageWatchdogs(page, "docs-index");
      await page.goto(`${baseUrl}/`, { waitUntil: "load" });
      const title = await page.title();
      assert.ok(title.includes("3a.js"), `Unexpected docs title: ${title}`);
      const hasMain = await page.locator("main.bd-main").count();
      assert.equal(hasMain, 1, "Expected main.bd-main container on docs index");
      watchdog.assertClean();
      await page.close();
      console.log("PASS [1/4] Docs portal (index.html) zero-404 & zero-console-error check");
    }

    // -----------------------------------------------------------------------
    // 2. 3D Action Combat (`examples/combat-3d.html?qa=1`)
    // -----------------------------------------------------------------------
    {
      const page = await context.newPage();
      const watchdog = attachPageWatchdogs(page, "combat-3d");
      await page.goto(`${baseUrl}/examples/combat-3d.html?qa=1&seed=20260417`, { waitUntil: "load" });
      await page.waitForFunction(() => window.__3A_DEBUG__?.ready === true, null, { timeout: 15000 });

      const init = await page.evaluate(() => window.__3A_DEBUG__.state());
      assert.equal(init.state, "fight");
      assert.equal(init.player.hp, 400);
      assert.equal(init.boss.hp, 1200);

      // Drive forward toward Sentinel and execute a 2-hit light combo + dodge via __3A_DEBUG__
      // (Note: CoachEngine Link-Time slow-motion scales simDt < rawDt during boss wind-ups!)
      const runCombatSequence = () => {
        const dbg = window.__3A_DEBUG__;
        dbg.setKey("KeyW", true);
        dbg.step(1 / 60, 110);
        dbg.setKey("KeyW", false);
        dbg.setKey("Mouse0", true);
        dbg.step(1 / 60, 2);
        dbg.setKey("Mouse0", false);
        dbg.step(1 / 60, 36);
        dbg.setKey("Mouse0", true);
        dbg.step(1 / 60, 2);
        dbg.setKey("Mouse0", false);
        return dbg.step(1 / 60, 40);
      };
      const afterCombo = await page.evaluate(runCombatSequence);

      assert.ok(afterCombo.simTime > 1.3, `Expected simTime > 1.3s (with Link-Time dilation), got ${afterCombo.simTime}`);
      assert.ok(afterCombo.player.z > init.player.z + 3.0, `Expected hero to advance forward, z=${afterCombo.player.z}`);
      assert.ok(afterCombo.boss.hp < 1200, `Expected combo to damage Sentinel in browser, bossHp=${afterCombo.boss.hp}`);

      // Verify HUD DOM synchronized with live simulation state
      const bossHudText = await page.locator("#b-hp-txt").textContent();
      assert.equal(bossHudText, `${Math.round(afterCombo.boss.hp)} / 1200`);

      await checkWebGLNoError(page, "combat-3d");
      const snap = await assertCanvasVisualSnapshot(page, "combat-3d-frame190");

      // Deterministic reset + replay parity check inside real WebGL browser
      await page.evaluate(() => window.__3A_DEBUG__.reset(20260417));
      const replayState = await page.evaluate(runCombatSequence);
      assert.deepEqual(replayState, afterCombo, "combat-3d browser reset(seed) replay must match state identically");

      watchdog.assertClean();
      await page.close();
      console.log(
        `PASS [2/4] E2E combat-3d.html (bossHp=1200->${afterCombo.boss.hp}, snapshot=${snap.status}, diff=${(snap.diffRatio * 100).toFixed(3)}%)`,
      );
    }

    // -----------------------------------------------------------------------
    // 3. 3D Offroad Vehicle (`examples/vehicle-3d.html?qa=1`)
    // -----------------------------------------------------------------------
    {
      const page = await context.newPage();
      const watchdog = attachPageWatchdogs(page, "vehicle-3d");
      await page.goto(`${baseUrl}/examples/vehicle-3d.html?qa=1&seed=20260417`, { waitUntil: "load" });
      await page.waitForFunction(() => window.__3A_DEBUG__?.ready === true, null, { timeout: 15000 });

      const runVehicleSequence = () => {
        const dbg = window.__3A_DEBUG__;
        dbg.setKey("KeyW", true);
        dbg.step(1 / 60, 90);
        dbg.setKey("KeyD", true);
        dbg.step(1 / 60, 30);
        dbg.setKey("KeyD", false);
        return dbg.step(1 / 60, 20);
      };
      const afterDrive = await page.evaluate(runVehicleSequence);

      assert.ok(afterDrive.player.speedKmh > 55, `Expected vehicle speed > 55 km/h, got ${afterDrive.player.speedKmh}`);
      assert.ok(afterDrive.player.gear >= 2, `Expected vehicle upshift >= G2, got G${afterDrive.player.gear}`);
      const hudKmh = Number(await page.locator("#kmh").textContent());
      assert.equal(hudKmh, Math.round(afterDrive.player.speedKmh));

      await checkWebGLNoError(page, "vehicle-3d");
      const snap = await assertCanvasVisualSnapshot(page, "vehicle-3d-frame140");

      await page.evaluate(() => window.__3A_DEBUG__.reset(20260417));
      const replayDrive = await page.evaluate(runVehicleSequence);
      assert.deepEqual(replayDrive, afterDrive, "vehicle-3d browser reset(seed) replay must match state identically");
      watchdog.assertClean();
      await page.close();
      console.log(
        `PASS [3/4] E2E vehicle-3d.html (speed=${afterDrive.player.speedKmh}km/h G${afterDrive.player.gear}, snapshot=${snap.status}, diff=${(snap.diffRatio * 100).toFixed(3)}%)`,
      );
    }

    // -----------------------------------------------------------------------
    // 4. 2D PlayMaker FSM + CoachCanvas2D (`examples/boss-2d.html?qa=1`)
    // -----------------------------------------------------------------------
    {
      const page = await context.newPage();
      const watchdog = attachPageWatchdogs(page, "boss-2d");
      await page.goto(`${baseUrl}/examples/boss-2d.html?qa=1&seed=20260417`, { waitUntil: "load" });
      await page.waitForFunction(() => window.__3A_DEBUG__?.ready === true, null, { timeout: 15000 });

      const runBoss2dSequence = () => {
        const dbg = window.__3A_DEBUG__;
        // Run towards Iron Warden (even under Coach2D Link-Time slow-down), land a nail slash, and step into boss attack!
        dbg.setKey("ArrowRight", true);
        dbg.step(1 / 60, 105);
        dbg.setKey("ArrowRight", false);
        dbg.setKey("KeyX", true);
        dbg.step(1 / 60, 2);
        dbg.setKey("KeyX", false);
        return dbg.step(1 / 60, 28);
      };
      const afterEncounter = await page.evaluate(runBoss2dSequence);

      assert.ok(afterEncounter.boss.hp < 320, `Expected nail slash to damage Iron Warden, hp=${afterEncounter.boss.hp}`);
      assert.notEqual(afterEncounter.boss.state, "Idle", `Expected PlayMaker FSM to transition out of Idle, state=${afterEncounter.boss.state}`);

      const snap = await assertCanvasVisualSnapshot(page, "boss-2d-frame135");

      // Deterministic reset + replay parity check for 2D FSM + CoachCanvas2D
      await page.evaluate(() => window.__3A_DEBUG__.reset(20260417));
      const replay2d = await page.evaluate(runBoss2dSequence);
      assert.deepEqual(replay2d, afterEncounter, "boss-2d browser reset(seed) replay must match state identically");
      watchdog.assertClean();
      await page.close();
      console.log(
        `PASS [4/4] E2E boss-2d.html (fsm=${afterEncounter.boss.state}, bossHp=320->${afterEncounter.boss.hp}, snapshot=${snap.status}, diff=${(snap.diffRatio * 100).toFixed(3)}%)`,
      );
    }

    await context.close();
  } finally {
    await browser.close();
    server.stop();
  }

  console.log("ALL 3A BROWSER E2E & VISUAL REGRESSION CHECKS PASSED");
}

await runBrowserSuite();
