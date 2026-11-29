// Reusable browser QA runner for any 3a.js game directory or live URL.
// Powers `3a qa <dir|url> [--profile auto|open-world|vehicle|action-3d|2d|smoke] [--all-examples]`.
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import { startDevServer } from "./cli-tools.mjs";

const PKG_ROOT = resolve(import.meta.dir, "..");
const DEFAULT_DIFF_DIR = "/tmp/opencode/3a-qa-diffs";

export function findChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/opt/google/chrome/chrome",
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return undefined;
}

export function analyzePngBuffer(pngBuffer) {
  const png = PNG.sync.read(pngBuffer);
  const { width, height, data } = png;
  const totalPixels = width * height;
  let sumLum = 0;
  let sumLumSq = 0;
  let nonBlack = 0;
  const buckets = new Set();
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sumLum += lum;
    sumLumSq += lum * lum;
    if (r > 6 || g > 6 || b > 6) nonBlack++;
    buckets.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
  }
  const meanLum = sumLum / totalPixels;
  const stdLum = Math.sqrt(Math.max(0, sumLumSq / totalPixels - meanLum * meanLum));
  return {
    width,
    height,
    meanLum: Math.round(meanLum * 100) / 100,
    stdLum: Math.round(stdLum * 100) / 100,
    nonBlackRatio: Math.round((nonBlack / totalPixels) * 10000) / 10000,
    distinctColorBuckets: buckets.size,
  };
}

export async function compareSnapshot(pngBytes, snapshotPath, { update = false, maxDiffRatio = 0.015, diffDir = DEFAULT_DIFF_DIR } = {}) {
  const stats = analyzePngBuffer(pngBytes);
  const name = basename(snapshotPath, ".png");
  if (update || !existsSync(snapshotPath)) {
    await mkdir(resolve(snapshotPath, ".."), { recursive: true });
    await writeFile(snapshotPath, pngBytes);
    return { status: update ? "updated" : "created", diffRatio: 0, stats, snapshotPath };
  }
  const expected = PNG.sync.read(await readFile(snapshotPath));
  const actual = PNG.sync.read(pngBytes);
  if (expected.width !== actual.width || expected.height !== actual.height) {
    return {
      status: "mismatch",
      diffRatio: 1,
      stats,
      snapshotPath,
      error: `Size mismatch ${actual.width}x${actual.height} vs ${expected.width}x${expected.height}`,
    };
  }
  const diff = new PNG({ width: actual.width, height: actual.height });
  const diffPixels = pixelmatch(actual.data, expected.data, diff.data, actual.width, actual.height, { threshold: 0.12 });
  const diffRatio = diffPixels / (actual.width * actual.height);
  if (diffRatio > maxDiffRatio) {
    await mkdir(diffDir, { recursive: true });
    const diffPath = join(diffDir, `${name}.diff.png`);
    const actualPath = join(diffDir, `${name}.actual.png`);
    await writeFile(diffPath, PNG.sync.write(diff));
    await writeFile(actualPath, pngBytes);
    return {
      status: "mismatch",
      diffRatio,
      stats,
      snapshotPath,
      diffPath,
      error: `Visual diff ${(diffRatio * 100).toFixed(2)}% > ${(maxDiffRatio * 100).toFixed(2)}%`,
    };
  }
  return { status: "matched", diffRatio, stats, snapshotPath };
}

/**
 * Resolves the default HTML entry path for a local 3a game directory.
 */
export function detectEntryPath(dirPath) {
  if (existsSync(join(dirPath, "index.html"))) return "/";
  if (existsSync(join(dirPath, "web_demo", "index.html"))) return "/web_demo/";
  return "/";
}

/**
 * Runs templatized Open-World Physics & Sandbox Health Checks inside a live page exposing
 * `window.__GOTHAM_DEBUG__` (or any compatible open-world DebugBridge).
 */
async function runOpenWorldPhysicsAudit(page, qaModuleSource) {
  // Wait for vehicles & core chunks to be ready (up to 25s on software WebGL)
  for (let i = 0; i < 50; i++) {
    const ready = await page.evaluate(() => {
      const d = window.__GOTHAM_DEBUG__ || window.__3A_DEBUG__;
      if (!d) return false;
      const vehs = d.vehicleInstances || [];
      return vehs.length >= 2 && (d.loadedChunks?.size ?? 1) >= 1;
    });
    if (ready) break;
    await page.waitForTimeout(500);
  }

  return await page.evaluate(async (qaSrc) => {
    const d = window.__GOTHAM_DEBUG__ || window.__3A_DEBUG__;
    if (!d) return { ok: false, total: 1, passed: 0, failed: 1, results: [{ name: "debug-bridge", ok: false, issues: ["No open-world DebugBridge found"] }] };

    // Dynamically import the bundled 3a/qa physics health checks module via Blob URL
    const blobUrl = URL.createObjectURL(new Blob([qaSrc], { type: "text/javascript" }));
    let qa;
    try {
      qa = await import(blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }

    const press = (code, down) => window.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", { code, bubbles: true }));
    const hs = d.heroState;
    const hg = d.heroGroup;

    const suite = await qa.auditOpenWorldSuite({
      // 1. Sloped road phantom AABB detection
      slopedAabbs: {
        grid: d.obbWorld || d.aabbGrid,
        opts: { roadCategory: "road", maxFlatThickness: 0.45, maxAllowed: 0 },
      },

      // 2. Cross-FPS jump parity (20 / 60 / 120 FPS + short-tap jump-cut)
      jump: {
        rates: [20, 60, 120],
        maxSpreadM: 0.06,
        checkShortTap: true,
        shortTapHoldSec: 0.08,
        reset: () => {
          d.exitVehicleIfDriving?.();
          press("Space", false);
          press("KeyW", false);
          press("KeyC", false);
          d.resetHero(0, 0.2, 0);
        },
        triggerJump: () => press("Space", true),
        releaseJump: () => press("Space", false),
        step: (dt) => d.updateHero(dt),
        getY: () => hg.position.y,
        isOnGround: () => !!hs.onGround,
      },

      // 3. High-speed freefall anti-tunneling & terminal velocity check
      fall: {
        dropHeight: 85,
        dt: 1 / 30,
        maxTerminalSpeed: 42,
        maxTunnelErrorM: 0.25,
        reset: (h) => {
          d.exitVehicleIfDriving?.();
          d.resetHero(0, h, 0);
          hs.gliding = false;
        },
        step: (dt) => d.updateHero(dt),
        getY: () => hg.position.y,
        getVy: () => hs.vel.y,
        isOnGround: () => !!hs.onGround,
        getGroundY: () => d.sampleGroundHeight(0, 1.0, 0),
      },

      // 4. Authentic UE 5.6.1 Aerodynamic Glide & Dive-Swoop energy conservation
      glide: {
        dt: 1 / 30,
        aerodynamicGlider: true,
        minForwardAirspeed: 5.0,
        allowZeroGravityHover: false,
        minDiveSpeedGain: 6.0,
        minFlareClimbM: 3.0,
        enterGlideAtHeight: (h) => {
          d.exitVehicleIfDriving?.();
          d.resetHero(0, h, 0);
          hs.gliding = true;
          hs.glideDiving = false;
          hs.glideSwooping = false;
          hs.glideHovering = false;
          hs.glideOpen = 1.0;
          hs.glideTimer = 0.5;
          hs.glideSpeed = 7.0;
          hs.vel.set(0, -2.0, 7.0);
          hs.yaw = 0;
          if (d.camState) { d.camState.yaw = Math.PI; d.camState.dragging = false; }
        },
        setControls: ({ forward, descend }) => {
          press("KeyW", !!forward);
          press("KeyC", !!descend);
        },
        step: (dt) => d.updateHero(dt),
        getY: () => hg.position.y,
        getVy: () => hs.vel.y,
        getHorizSpeed: () => Math.hypot(hs.vel.x, hs.vel.z),
      },

      // 5. Character switch + non-cape guard & aircraft takeoff / altitude hold
      customChecks: async () => {
        const extra = [];

        // 5a. Playable hero switching & non-cape glider guard
        if (typeof d.switchPlayableHero === "function") {
          const issues = [];
          const origId = d.getActiveHeroId?.() || "batman_2022";
          const tested = [];
          for (const targetId of ["nightwing", "batman_beyond", origId]) {
            try {
              await d.switchPlayableHero(targetId);
              const curId = d.getActiveHeroId?.();
              tested.push(curId);
              if (targetId === "nightwing") {
                d.resetHero(0, 60, 0);
                hs.gliding = true;
                hs.glideHovering = false;
                hs.glideOpen = 1;
                d.updateHero(0.03);
                if (hs.glideCapeRoot?.visible) {
                  issues.push("Non-cape hero 'nightwing' showed Bat-glider wing while flying");
                }
              }
            } catch (e) {
              issues.push(`Hero switch to '${targetId}' threw: ${e?.message || e}`);
            }
          }
          d.resetHero(0, 2.0, 0);
          extra.push({ name: "character-switch-and-cape-guard", ok: issues.length === 0, tested, issues });
        }

        // 5b. Aircraft helipad clearance, takeoff, altitude-hold level flight & mid-air eject
        const aircraft = (d.vehicleInstances || []).filter((v) => v.isAircraft && v.drivable);
        if (aircraft.length > 0) {
          const issues = [];
          const pads = {};
          for (const v of aircraft) {
            const p = v.group.position;
            const blocked = d.isBlockedHorizontally?.(p.x, p.y + 0.5, p.z, 1.5) ?? false;
            pads[v.id] = { pos: p.toArray().map((n) => Math.round(n * 100) / 100), blocked };
            if (blocked) issues.push(`Aircraft '${v.id}' spawned blocked inside geometry at [${pads[v.id].pos}]`);
          }

          // Flight test on first aircraft
          const craft = aircraft[0];
          const origPos = craft.group.position.clone();
          const origYaw = craft.yaw;
          hs.drivingVehicle = craft;
          hg.visible = false;
          craft.group.position.set(0, 95, 0);
          craft.yaw = 0;
          craft.speed = 0;
          craft.vertSpeed = 0;
          if (d.camState) { d.camState.dragging = false; d.camState.pitch = 0.34; }

          // Level flight (W only): altitude must remain steady
          press("KeyW", true);
          for (let i = 0; i < 45; i++) d.updateHero(1 / 30);
          const levelY = craft.group.position.y;
          const levelSpeed = craft.speed;
          press("KeyW", false);
          if (Math.abs(levelY - 95) > 0.35) {
            issues.push(`Aircraft '${craft.id}' drifted in altitude during level flight (y=${levelY.toFixed(2)} vs 95.0)`);
          }
          if (levelSpeed < 20) {
            issues.push(`Aircraft '${craft.id}' failed to accelerate forward (speed=${levelSpeed.toFixed(1)})`);
          }

          // Climb (Space)
          press("Space", true);
          for (let i = 0; i < 30; i++) d.updateHero(1 / 30);
          press("Space", false);
          const climbedY = craft.group.position.y;
          if (climbedY < levelY + 5.0) {
            issues.push(`Aircraft '${craft.id}' failed to climb on Space (${climbedY.toFixed(2)} vs ${levelY.toFixed(2)})`);
          }

          // Mid-air eject -> automatic Bat-Cape glide entry
          d.exitVehicleIfDriving?.();
          const ejectedIntoGlide = !!hs.gliding && hg.visible && !hs.drivingVehicle;
          if (!ejectedIntoGlide) {
            issues.push(`Mid-air eject from '${craft.id}' did not transition cleanly into glide`);
          }

          // Restore parked aircraft & reset hero
          craft.group.position.copy(origPos);
          craft.yaw = origYaw;
          craft.speed = 0;
          craft.vertSpeed = 0;
          d.resetHero(0, 2.0, 0);

          extra.push({
            name: "vehicle-takeoff-and-flight",
            ok: issues.length === 0,
            pads,
            craft: craft.id,
            levelY: Math.round(levelY * 100) / 100,
            levelSpeed: Math.round(levelSpeed * 100) / 100,
            climbedY: Math.round(climbedY * 100) / 100,
            ejectedIntoGlide,
            issues,
          });
        }

        // Check C: Cancel glide via Space toggle (UE5 GA_Gliding) -> 0.3s cooldown, upright freefall (head > feet), clean landing
        {
          const issues = [];
          d.resetHero(0, 55, 0);
          hs.onGround = false;
          hs.gliding = true;
          hs.glideOpen = 1.0;
          hs.glideTimer = 0.5;
          hs.glideSpeed = 10.0;
          hs.vel.set(0, -2.0, 10.0);
          for (let i = 0; i < 10; i++) d.updateHero(1 / 60);
          // Tap Space mid-glide -> should cleanly cancel glide (not boost upward!)
          press("Space", true);
          press("Space", false);
          if (hs.gliding || hs.glideSpeed !== 0) {
            issues.push(`Cancel glide (Space) left dirty glide state (gliding=${hs.gliding}, spd=${hs.glideSpeed})`);
          }
          if (!(hs.glideCooldown > 0.1)) {
            issues.push(`Cancel glide missing GE_GlideCooldown (cooldown=${hs.glideCooldown})`);
          }
          let minHeadMinusFoot = Infinity;
          let peakFallSpd = 0;
          for (let i = 0; i < 90; i++) {
            d.updateHero(1 / 60);
            if (!hs.onGround) {
              peakFallSpd = Math.max(peakFallSpd, -hs.vel.y);
              hg.updateMatrixWorld(true);
              const hb = hs.bones?.Head_Attach_01 || hs.bones?.Chest;
              const ab = hs.bones?.Ankle_L || hs.bones?.Pelvis;
              if (hb && ab) {
                const hp = hb.getWorldPosition(hg.position.clone());
                const ap = ab.getWorldPosition(hg.position.clone());
                minHeadMinusFoot = Math.min(minHeadMinusFoot, hp.y - ap.y);
              }
            }
          }
          if (minHeadMinusFoot < 0.45) {
            issues.push(`Posture inverted/horizontal during post-cancel freefall (min Head-Ankle dY=${minHeadMinusFoot.toFixed(2)}m)`);
          }
          if (peakFallSpd < 15) {
            issues.push(`Did not accelerate into freefall after cancelling hover (peakFallSpd=${peakFallSpd.toFixed(1)}m/s)`);
          }
          if (hs.glideCapeRoot?.visible) {
            issues.push("Glider wing stayed visible after cancelling hover");
          }
          d.resetHero(0, 2.0, 0);
          extra.push({
            name: "cancel-hover-and-fall",
            ok: issues.length === 0,
            minHeadMinusFoot: Number.isFinite(minHeadMinusFoot) ? Math.round(minHeadMinusFoot * 100) / 100 : null,
            peakFallSpd: Math.round(peakFallSpd * 10) / 10,
            issues,
          });
        }

        // Check D: UE5 BodySetup collision + Grapple rooftop vault (open sky!) + AI traffic street clearance
        {
          const issues = [];
          const colCount = d.meshCollisionMap ? Object.keys(d.meshCollisionMap).length : 0;
          if (colCount < 5000) issues.push(`Expected 7,007 UE5 BodySetup meshes, got ${colCount}`);

          // Verify AI traffic loops stay outside solid buildings
          const agents = d.livingWorld?.traffic?.agents || [];
          let blockedCars = 0;
          let realModelCars = 0;
          for (const a of agents) {
            if ((a.wheelBones?.length || 0) > 0) realModelCars++;
            const p = a.root.position;
            if (d.obbWorld.isBlocked(p.x, p.y + 0.7, p.z, 1.1, 0.5, 1.8)) blockedCars++;
          }
          if (blockedCars > 0) issues.push(`${blockedCars}/${agents.length} AI traffic cars overlapped a building wall`);

          // Verify grapple finds a real open-sky rooftop anchor and vaults cleanly onto it
          d.resetHero(0, 0.05, 0);
          let foundTarget = null;
          for (let deg = 0; deg < 360; deg += 30) {
            d.camState.yaw = (deg * Math.PI) / 180;
            d.camState.pitch = -0.18;
            d.updateCamera?.(0.5);
            d.camera?.updateMatrixWorld(true);
            d.updateHero(1 / 60);
            if (hs.grapple?.lockedTarget) {
              foundTarget = hs.grapple.lockedTarget;
              break;
            }
          }
          let landedY = 0;
          let openSky = false;
          if (!foundTarget) {
            issues.push("Grapple lock-on found no target in 360 deg sweep from spawn");
          } else {
            press("KeyE", true);
            press("KeyE", false);
            for (let i = 0; i < 160; i++) {
              d.updateHero(1 / 60);
              if (!hs.grapple.active && hs.onGround) break;
            }
            landedY = hg.position.y;
            const roofCeil = d.obbWorld.sampleCeilingHeight(hg.position.x, hg.position.y + 0.3, hg.position.z, 1.65, 50.0);
            openSky = roofCeil === Infinity;
            if (landedY < 5.0) issues.push(`Grapple did not lift hero onto rooftop (landedY=${landedY.toFixed(2)}m)`);
            if (!openSky) issues.push(`Grapple landed under an interior ceiling at ${roofCeil.toFixed(1)}m (hero y=${landedY.toFixed(1)}m)`);
          }
          d.resetHero(0, 2.0, 0);
          extra.push({
            name: "ue5-collision-grapple-and-traffic",
            ok: issues.length === 0,
            bodySetups: colCount,
            trafficCars: `${realModelCars}/${agents.length}`,
            grappleLandY: Math.round(landedY * 100) / 100,
            openSky,
            issues,
          });
        }

        return extra;
      },
    });

    return suite;
  }, qaModuleSource);
}

/**
 * Runs the 8-metric VFX Physics Realism & Engine TA Performance Suite inside a live browser page.
 */
async function runLiveVfxAudit(page, qaModuleSource) {
  return await page.evaluate(async (qaSrc) => {
    // Resolve THREE via the page's own importmap if not already exposed on window
    let THREE = window.__EXAMPLE__?.THREE || window.THREE || null;
    if (!THREE) {
      try {
        await new Promise((resolve) => {
          const s = document.createElement("script");
          s.type = "module";
          s.textContent = `import * as T from "three"; window.__3A_RESOLVED_THREE__ = T; window.dispatchEvent(new Event("3a:three"));`;
          window.addEventListener("3a:three", () => resolve(), { once: true });
          s.onerror = () => resolve();
          document.head.appendChild(s);
          setTimeout(resolve, 1500);
        });
        THREE = window.__3A_RESOLVED_THREE__ || null;
      } catch { /* 2D page without Three.js */ }
    }

    const blobUrl = URL.createObjectURL(new Blob([qaSrc], { type: "text/javascript" }));
    let qa;
    try {
      qa = await import(blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }

    const ex = window.__EXAMPLE__ || {};
    const dbg = window.__3A_DEBUG__ || window.__WK_DEBUG__ || window.__GOTHAM_DEBUG__ || {};
    const eng = ex.engine || dbg.engine || null;
    const world = ex.world || dbg.world || eng?.world || null;
    const renderer = ex.renderer || eng?.stage?.renderer || dbg.renderer || null;
    const scene = ex.scene || eng?.stage?.scene || world?.stage?.scene || dbg.scene || null;
    const camera = ex.camera || eng?.stage?.camera || world?.stage?.camera || dbg.camera || null;
    const vfxSystem = world?.vfx || ex.vfx || null;
    const flipbookPools = [ex.sparkPool, ...(ex.flipbookPools || [])].filter(Boolean);
    const bladeRibbons = [ex.flameRibbon, ...(ex.bladeRibbons || [])].filter(Boolean);
    const postProcess = ex.post || eng?.stage?.post || null;
    const bloodPool = ex.pool || world?.bloodPool || null;
    const particles2d = window.ThreeA?.Particles2D || null;

    if (!scene && !particles2d) {
      return {
        ok: false,
        passed: 0,
        failed: 1,
        total: 1,
        results: [{ name: "vfx-bridge", ok: false, issues: ["No Three.js scene or ThreeA.Particles2D found on page"] }],
      };
    }

    const triggerSkill = () => {
      if (typeof ex.castFlameSlash === "function") ex.castFlameSlash();
      else if (typeof ex.triggerSlam === "function") ex.triggerSlam();
      else if (vfxSystem) {
        const names = Object.keys(vfxSystem.d?.systems || {});
        if (names.length > 0 && THREE) vfxSystem.burst(names[0], new THREE.Vector3(0, 1, 0), 1);
      }
    };

    const stepScene = (dt) => {
      if (eng?.step) eng.step(dt);
      else {
        for (const fp of flipbookPools) fp.update?.(dt);
        bloodPool?.update?.(dt);
        ex.stains?.update?.(dt);
        ex.bodyBlood?.update?.(dt);
        vfxSystem?.update?.(dt);
      }
      particles2d?.update?.(dt);
    };

    const renderOnce = () => {
      if (postProcess?.render) postProcess.render();
      else if (ex.mainTarget && ex.postScene && ex.postCam && renderer && scene && camera) {
        if (ex.pool?.waterFrame?.ready) ex.pool.waterFrame.ready.value = 0;
        renderer.setRenderTarget(ex.mainTarget);
        renderer.render(scene, camera);
        renderer.setRenderTarget(null);
        renderer.render(ex.postScene, ex.postCam);
      } else if (renderer && scene && camera) {
        renderer.render(scene, camera);
      }
    };

    const adapter = {};

    if (bloodPool) {
      bloodPool.reset();
      bloodPool.addBlood(0.6, { x: 0, z: 0 }, 0.65);
      adapter.conservation = {
        bloodPool,
        dt: 1 / 60,
        steps: 60,
        maxVolumeDriftRatio: 0.03,
        maxDiffusionMassErrorRatio: 0.05,
      };
    }

    if (renderer && scene && camera) {
      const gl = renderer.getContext();
      const cw = Math.min(160, gl.drawingBufferWidth || 160);
      const ch = Math.min(90, gl.drawingBufferHeight || 90);
      const frames = [];
      for (let i = 0; i < 12; i++) {
        stepScene(1 / 60);
        renderOnce();
        const fullW = gl.drawingBufferWidth;
        const fullH = gl.drawingBufferHeight;
        const buf = new Uint8Array(fullW * fullH * 4);
        gl.readPixels(0, 0, fullW, fullH, gl.RGBA, gl.UNSIGNED_BYTE, buf);
        // Subsample to cw x ch
        const sub = new Uint8Array(cw * ch * 4);
        for (let y = 0; y < ch; y++) {
          const sy = Math.floor((y / ch) * fullH);
          for (let x = 0; x < cw; x++) {
            const sx = Math.floor((x / cw) * fullW);
            const si = (sy * fullW + sx) * 4;
            const di = (y * cw + x) * 4;
            sub[di] = buf[si]; sub[di + 1] = buf[si + 1]; sub[di + 2] = buf[si + 2]; sub[di + 3] = 255;
          }
        }
        frames.push(sub);
      }
      adapter.temporal = {
        frames,
        width: cw,
        height: ch,
        isRgba: true,
        maxWarpingError: 0.12,
        maxFlickerRatio: 0.25,
        maxTof: 2.5,
      };
    }

    if (flipbookPools.length > 0 || vfxSystem) {
      triggerSkill();
      adapter.penetration = {
        flipbookPools,
        vfxSystem,
        step: (dt) => stepScene(dt),
        sampleGround: ex.floorHeightAt || ((x, z) => world?.collision?.groundAt?.(x, z, 5, 20)?.point?.y ?? 0),
        steps: 45,
        maxPenetrationRate: 0.10,
        maxVolumePenetrationRatio: 0.08,
        maxAllowedDepthM: 0.35,
      };
    }

    if (scene && camera) {
      triggerSkill();
      stepScene(1 / 60);
      adapter.overdraw = {
        THREE,
        renderer,
        scene,
        camera,
        vfxSystem,
        flipbookPools,
        maxMeanOverdraw: 4.5,
        maxRedZoneRatio: 0.15,
        maxWhiteZoneRatio: 0.05,
      };
    }

    adapter.particles = {
      scene,
      vfxSystem,
      flipbookPools,
      bladeRibbons,
      particles2d,
      triggerBurst: triggerSkill,
      step: (dt) => stepScene(dt),
      burstSteps: 30,
      settleSteps: 120,
      maxPeakParticles: 2500,
      // Allow ambient emitters (e.g. shrine/brazier embers) to remain at their ambient cap
      checkLifecycleDrain: false,
    };

    if (scene) {
      adapter.shaders = {
        THREE,
        scene,
        vfxSystem,
        postProcess,
        onlyVfxMaterials: true,
        maxFragmentTexSamples: 16,
        maxEstimatedAlu: 320,
        maxScreenGrabMaterials: 4,
      };
      adapter.textures = {
        THREE,
        scene,
        vfxSystem,
        flipbookPools,
        postProcess,
        renderTargets: [ex.mainTarget, ex.snapTarget].filter(Boolean),
        maxTotalVramMB: 96,
        maxUvWasteRatio: 0.88,
      };
    }

    if (renderer && scene && camera) {
      adapter.frameTime = {
        renderer,
        resetToBaseline: () => {
          ex.setAutoShow?.(false);
          for (const fp of flipbookPools) fp.clear?.();
          for (const br of bladeRibbons) br.clear?.();
          vfxSystem?.clear?.();
          if (ex.shockSphere) ex.shockSphere.visible = false;
          if (ex.boltGroup) ex.boltGroup.visible = false;
        },
        stepBaseline: (dt) => stepScene(dt),
        triggerVfx: triggerSkill,
        stepActive: (dt) => stepScene(dt),
        renderFrame: renderOnce,
        warmupFrames: 4,
        baselineFrames: 10,
        activeFrames: 12,
        // Headless software SwiftShader runs on CPU (~15-40ms/frame), so use generous wall-clock cap on software GL
        maxDeltaMeanMs: 25.0,
        maxDeltaPeakMs: 45.0,
        maxDrawCallsDelta: 50,
      };
    }

    return await qa.auditVfxSuite(adapter);
  }, qaModuleSource);
}

/**
 * Runs QA against a single 3a.js game directory or live URL.
 */
export async function runGameQa({
  target,
  profile = "auto",
  entry = null,
  waitMs = 3500,
  viewport = { width: 1280, height: 720 },
  snapshotPath = null,
  updateSnapshot = false,
  engineRoot = PKG_ROOT,
  browser = null,
} = {}) {
  const isUrl = /^https?:\/\//i.test(target);
  let devServer = null;
  let ownBrowser = false;
  const label = isUrl ? target : basename(resolve(target));

  try {
    let url = target;
    if (!isUrl) {
      const absDir = resolve(target);
      if (!existsSync(absDir)) {
        throw new Error(`Target directory does not exist: ${absDir}`);
      }
      const entryPath = entry || detectEntryPath(absDir);
      devServer = startDevServer({
        root: absDir,
        port: 0,
        host: "127.0.0.1",
        engineRoot,
        compress: false,
        silent: true,
      });
      url = `http://127.0.0.1:${devServer.port}${entryPath.startsWith("/") ? entryPath : "/" + entryPath}`;
    }

    if (!browser) {
      ownBrowser = true;
      browser = await chromium.launch({
        headless: true,
        executablePath: findChromeExecutable(),
        args: [
          "--no-sandbox",
          "--disable-dev-shm-usage",
          "--use-gl=angle",
          "--use-angle=swiftshader",
          "--enable-unsafe-swiftshader",
          "--ignore-gpu-blocklist",
        ],
      });
    }

    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page).catch(() => null);
    const pageErrors = [];
    const consoleErrors = [];
    const httpFailures = [];
    const ignored404Patterns = [/\/favicon\.ico$/i, /\/packs\/index\.json$/i];

    page.on("pageerror", (err) => pageErrors.push(String(err)));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (!/Failed to load resource:.*404/i.test(text)) consoleErrors.push(text);
      }
    });
    page.on("response", (res) => {
      if (res.status() >= 400) {
        const u = res.url();
        if (!ignored404Patterns.some((re) => re.test(u))) {
          httpFailures.push({ status: res.status(), url: u });
        }
      }
    });

    const t0 = performance.now();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForTimeout(waitMs);

    // Wait for heavy 3D games (e.g. PBR shader warmup) to finish booting before taking the screenshot
    await page.waitForFunction(() => {
      const dbg = window.__3A_DEBUG__ || window.__WK_DEBUG__;
      if (!dbg) return true;
      if (typeof dbg.ready === "boolean") return dbg.ready; // DebugBridge runtime-control contract
      if (typeof dbg.state !== "function") return true;
      const st = dbg.state()?.state; // hand-rolled bridges without the contract
      return !st || st === "ready" || st === "playing" || st === "menu";
    }, null, { timeout: 60000 }).catch(() => {});

    const title = await page.title();
    const detected = await page.evaluate(() => {
      const hasGotham = !!window.__GOTHAM_DEBUG__;
      const hasWk = !!window.__WK_DEBUG__;
      const has3a = !!window.__3A_DEBUG__;
      const canvas = document.querySelector("canvas");
      const rect = canvas ? canvas.getBoundingClientRect() : null;
      return {
        hasGotham,
        hasWk,
        has3a,
        canvasSize: rect ? [Math.round(rect.width), Math.round(rect.height)] : null,
      };
    });

    const resolvedProfile =
      profile !== "auto"
        ? profile
        : detected.hasGotham
          ? "open-world"
          : detected.hasWk
            ? "action-3d"
            : detected.has3a
              ? "3a-generic"
              : "smoke";

    const checks = [];

    // Check 1: Runtime errors & HTTP assets
    const errIssues = [
      ...pageErrors.map((e) => `pageerror: ${e}`),
      ...consoleErrors.map((e) => `console.error: ${e}`),
      ...httpFailures.map((f) => `HTTP ${f.status}: ${f.url}`),
    ];
    checks.push({
      name: "runtime-and-assets",
      ok: errIssues.length === 0,
      pageErrors: pageErrors.length,
      consoleErrors: consoleErrors.length,
      httpFailures: httpFailures.length,
      issues: errIssues,
    });

    // Check 2: Canvas / viewport non-blank rendering
    // Pause active 3a RAF loop briefly if available so software WebGL (SwiftShader) never starves compositor capture
    const canvasLocator = page.locator("canvas").first();
    let canvasStats = null;
    let snapshotResult = null;
    if ((await canvasLocator.count()) > 0 && detected.canvasSize && detected.canvasSize[0] > 0 && detected.canvasSize[1] > 0) {
      const pausedEngine = await page.evaluate(() => {
        const dbg = window.__3A_DEBUG__ || window.__WK_DEBUG__;
        const eng = dbg?.engine;
        if (eng && typeof eng.stopLoop === "function") {
          eng.stopLoop();
          if (typeof eng.step === "function") eng.step(1 / 60);
          return "engine";
        }
        // Fallback for standalone RAF loops: hold next RAF callback during screenshot so SwiftShader yields compositor
        window.__3A_ORIG_RAF__ = window.requestAnimationFrame.bind(window);
        window.__3A_HELD_RAF__ = [];
        window.requestAnimationFrame = (cb) => { window.__3A_HELD_RAF__.push(cb); return 0; };
        return "raf";
      }).catch(() => false);

      let pngBytes = null;
      if (cdp) {
        try {
          const cap = await Promise.race([
            cdp.send("Page.captureScreenshot", { format: "png" }),
            new Promise((_, rej) => setTimeout(() => rej(new Error("CDP screenshot timeout")), 30000)),
          ]);
          if (cap?.data) pngBytes = Buffer.from(cap.data, "base64");
        } catch { /* fall back below */ }
      }
      if (!pngBytes) {
        try {
          pngBytes = await page.screenshot({ timeout: 25000 });
        } catch {
          const dataUrl = await page.evaluate(() => {
            const c = document.querySelector("canvas");
            try { return c?.toDataURL?.("image/png") || null; } catch { return null; }
          });
          if (dataUrl && dataUrl.startsWith("data:image/png;base64,")) {
            pngBytes = Buffer.from(dataUrl.slice("data:image/png;base64,".length), "base64");
          }
        }
      }
      if (pausedEngine) {
        await page.evaluate((kind) => {
          if (kind === "engine") {
            const dbg = window.__3A_DEBUG__ || window.__WK_DEBUG__;
            dbg?.engine?.startLoop?.();
          } else if (kind === "raf" && window.__3A_ORIG_RAF__) {
            const orig = window.__3A_ORIG_RAF__;
            const held = window.__3A_HELD_RAF__ || [];
            window.requestAnimationFrame = orig;
            delete window.__3A_ORIG_RAF__;
            delete window.__3A_HELD_RAF__;
            for (const cb of held) orig(cb);
          }
        }, pausedEngine).catch(() => {});
      }
      if (pngBytes) {
        canvasStats = analyzePngBuffer(pngBytes);
        const canvasIssues = [];
        if (canvasStats.nonBlackRatio < 0.02 || canvasStats.distinctColorBuckets < 3) {
          canvasIssues.push(`Canvas appears blank or flat (nonBlack=${canvasStats.nonBlackRatio}, colors=${canvasStats.distinctColorBuckets})`);
        }
        checks.push({
          name: "canvas-render-health",
          ok: canvasIssues.length === 0,
          ...canvasStats,
          issues: canvasIssues,
        });
        if (snapshotPath) {
          snapshotResult = await compareSnapshot(pngBytes, snapshotPath, { update: updateSnapshot });
          checks.push({
            name: "visual-snapshot",
            ok: snapshotResult.status !== "mismatch",
            ...snapshotResult,
            issues: snapshotResult.error ? [snapshotResult.error] : [],
          });
        }
      } else {
        checks.push({
          name: "canvas-render-health",
          ok: false,
          issues: ["Timed out capturing rendered viewport/canvas frame"],
        });
      }
    } else {
      checks.push({
        name: "canvas-render-health",
        ok: false,
        issues: ["No visible <canvas> element found on page"],
      });
    }

    // Check 3: Open-world templatized physics + hero switch + aircraft flight audit
    if (resolvedProfile === "open-world") {
      const qaBundlePath = join(PKG_ROOT, "build", "3a.qa.module.js");
      const qaSrc = await readFile(
        existsSync(qaBundlePath) ? qaBundlePath : join(PKG_ROOT, "packages", "qa", "PhysicsHealthChecks.js"),
        "utf8",
      );
      const physicsReport = await runOpenWorldPhysicsAudit(page, qaSrc);
      checks.push(...physicsReport.results);
    } else if (resolvedProfile === "vfx") {
      const qaBundlePath = join(PKG_ROOT, "build", "3a.qa.module.js");
      const qaSrc = await readFile(
        existsSync(qaBundlePath) ? qaBundlePath : join(PKG_ROOT, "packages", "qa", "VfxMetrics.js"),
        "utf8",
      );
      const vfxReport = await runLiveVfxAudit(page, qaSrc);
      checks.push(...vfxReport.results);
    }

    // Re-check for any pageerror triggered during interactive physics/switch/takeoff checks
    const lateErrIssues = [
      ...pageErrors.slice(checks[0].pageErrors).map((e) => `late pageerror: ${e}`),
      ...consoleErrors.slice(checks[0].consoleErrors).map((e) => `late console.error: ${e}`),
    ];
    if (lateErrIssues.length > 0) {
      checks.push({ name: "interactive-zero-errors", ok: false, issues: lateErrIssues });
    }

    await context.close();
    const elapsedMs = Math.round(performance.now() - t0);
    const passed = checks.filter((c) => c.ok).length;
    const failed = checks.filter((c) => !c.ok).length;

    return {
      target: label,
      url,
      title,
      profile: resolvedProfile,
      ok: failed === 0,
      passed,
      failed,
      total: checks.length,
      elapsedMs,
      checks,
    };
  } finally {
    if (ownBrowser && browser) await browser.close().catch(() => {});
    if (devServer) devServer.stop();
  }
}

/**
 * Runs QA across all 6 standalone showcase games under `example/`.
 */
export async function runAllExamplesQa({ exampleDir = join(PKG_ROOT, "example"), waitMs = 3500, onReport = null } = {}) {
  const candidates = [
    { dirs: ["lego-open-world", "lego-batman-gotham"], profile: "open-world", waitMs: 4500 },
    { dirs: ["wilderness-rally", "forza-horizon-5-baja"], profile: "auto", waitMs },
    { dirs: ["wukong-tiger-engine"], profile: "auto", waitMs },
    { dirs: ["wukong-yanhu"], profile: "auto", waitMs },
    { dirs: ["silksong-beastfly-rebuild"], profile: "auto", waitMs },
    { dirs: ["pvz-izombie-endless"], profile: "auto", waitMs },
  ];

  const reports = [];
  for (const g of candidates) {
    const dirName = g.dirs.find((d) => existsSync(join(exampleDir, d)));
    if (!dirName) continue;
    const rep = await runGameQa({
      target: join(exampleDir, dirName),
      profile: g.profile,
      waitMs: g.waitMs,
    });
    reports.push(rep);
    onReport?.(rep);
  }

  return {
    ok: reports.every((r) => r.ok),
    passedGames: reports.filter((r) => r.ok).length,
    totalGames: reports.length,
    reports,
  };
}
