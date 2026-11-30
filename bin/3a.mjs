#!/usr/bin/env bun
// 3a.js unified CLI for serving, bundling, and running automated QA on standalone 3a.js web games.
// Usage:
//   3a serve [dir] [--port 27100] [--host 0.0.0.0] [--engine <3aRoot>]
//   3a build-pages [dir] [--out _site] [--engine <3aRoot>]
//   3a qa [dir|url] [--profile auto|open-world|vfx|mobile|smoke] [--entry /] [--wait 3500] [--snapshot <file>] [--update] [--script <json>] [--burst <n>] [--burst-ms <ms>] [--burst-frames <n>] [--contact-sheet <png>] [--artifacts <dir>] [--mobile] [--static-kinematics] [--qa-mode] [--seed <uint32>] [--all-examples] [--json]
//   3a optimize [filesOrDirs...] [--force] [--rebuild] [--arena-texture-budget 15] [--no-gltfpack]
import { startDevServer, buildStaticPages } from "../scripts/cli-tools.mjs";
import { runGameQa, runAllExamplesQa } from "../scripts/qa-runner.mjs";
import { runAssetOptimizer } from "../packages/optimize/index.js";

const args = process.argv.slice(2);
const cmd = args[0];

function parseFlags(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        flags[k] = true;
      } else {
        flags[k] = next;
        i++;
      }
    } else {
      pos.push(a);
    }
  }
  return { flags, pos };
}

function printHelp() {
  console.log(`3a.js CLI

Commands:
  3a serve [dir] [--port 27100] [--host 0.0.0.0] [--engine <3aRoot>]
      Start static dev server with automatic /vendor/3a, /vendor/three, /vendor/three-mesh-bvh, and /engine mounts.

  3a build-pages [dir] [--out _site] [--engine <3aRoot>] [--no-three] [--no-bvh]
      Build a self-contained static GitHub Pages bundle with .nojekyll and vendored 3a/Three builds.

  3a qa [dir|url] [--profile auto|open-world|vfx|mobile|smoke] [--entry <path>] [--wait 3500] [--snapshot <png>] [--update]
        [--script <actions.json>] [--burst <count>] [--burst-ms 100] [--burst-frames <n>] [--contact-sheet <png>]
        [--artifacts <dir>] [--mobile] [--static-kinematics] [--qa-mode] [--seed <uint32>] [--all-examples] [--json]
      Run real-browser QA (0 JS/HTTP errors, canvas render health, project runSelfTests(), kinematics telemetry,
      scripted/deterministic burst contact sheet, 390x844 mobile horizontal overflow check, static 3D kinematics audit,
      templatized physics health checks, or --profile vfx 8-metric VFX audit).
  3a optimize [filesOrDirs...] [--force] [--rebuild] [--arena-texture-budget 15] [--no-gltfpack]
      Run offline 3D/2D asset compression: screen-texel-density WebP resizing + gltfpack meshopt/quantization
      on .glb, lossless WKC1 meshopt encoding on collision.bin, and precision minification on *.anims.json.
`);
}

function printGameReport(rep) {
  const status = rep.ok ? "PASS" : "FAIL";
  console.log(`\n[${status}] ${rep.target} (profile=${rep.profile}, ${rep.passed}/${rep.total} checks, ${rep.elapsedMs}ms)`);
  console.log(`       title: ${rep.title}`);
  for (const c of rep.checks) {
    const icon = c.ok ? "  ✓" : "  ✗";
    let detail = "";
    if (c.name === "canvas-render-health") {
      detail = ` (${c.width}x${c.height}, colors=${c.distinctColorBuckets}, nonBlack=${(c.nonBlackRatio * 100).toFixed(1)}%)`;
    } else if (c.name === "sloped-surface-aabbs") {
      detail = ` (total=${c.totalColliders}, road=${c.roadColliders}, phantom=${c.phantomCount})`;
    } else if (c.name === "cross-fps-jump-parity") {
      detail = ` (spread=${c.spreadM}m, shortTap=${c.shortTap?.rise ?? "-"}m)`;
    } else if (c.name === "high-speed-fall") {
      detail = ` (minVy=${c.minVy}m/s, landedStep=${c.landedStep}, finalY=${c.finalY}m)`;
    } else if (c.name === "glide-energy") {
      detail = ` (sink=${c.handsOff?.vy}m/s, dive=${c.dive?.spd}m/s, flare=+${c.flare?.swoopClimbM}m)`;
    } else if (c.name === "vehicle-takeoff-and-flight") {
      detail = ` (${c.craft}: levelY=${c.levelY}m, spd=${c.levelSpeed}m/s, climb=${c.climbedY}m, eject=${c.ejectedIntoGlide})`;
    } else if (c.name === "character-switch-and-cape-guard") {
      detail = ` (heroes=${(c.tested || []).join("->")})`;
    } else if (c.name === "fluid-conservation-and-dynamics") {
      detail = ` (volDrift=${((c.maxVolumeDriftRatio ?? 0) * 100).toFixed(3)}%, diffErr=${c.maxDiffusionMassErrorRatio != null ? (c.maxDiffusionMassErrorRatio * 100).toFixed(3) + "%" : "-"}, curlPeak=${c.vorticityPeak})`;
    } else if (c.name === "temporal-consistency") {
      detail = ` (warpErr=${c.meanWarpingError}, tOF=${c.meanTof}px, flicker=${((c.flickerRatio ?? 0) * 100).toFixed(2)}%)`;
    } else if (c.name === "collision-penetration") {
      detail = ` (penRate=${((c.penetrationRate ?? 0) * 100).toFixed(2)}%, volRatio=${((c.penetratingVolumeRatio ?? 0) * 100).toFixed(2)}%, maxDepth=${c.maxPenetrationDepthM}m)`;
    } else if (c.name === "vfx-overdraw") {
      detail = ` (mean=${c.meanViewportOverdraw}x, max=${c.maxOverdraw}x, red>=8=${((c.redZoneRatio ?? 0) * 100).toFixed(2)}%, white>=15=${((c.whiteZoneRatio ?? 0) * 100).toFixed(2)}%${c.quadCutoutWasteMultiplier ? `, quadWaste=${c.quadCutoutWasteMultiplier}x` : ""})`;
    } else if (c.name === "active-particle-count") {
      detail = ` (peak=${c.peakActive}/${c.totalCapacity}, util=${((c.poolUtilizationRatio ?? 0) * 100).toFixed(1)}%, final=${c.finalActive})`;
    } else if (c.name === "shader-complexity") {
      detail = ` (mats=${c.materialCount}, peakSamples=${c.peakFragmentTexSamples}, peakALU=${c.peakEstimatedAlu}, screenGrabs=${c.screenGrabMaterialCount})`;
    } else if (c.name === "texture-memory-and-uv-waste") {
      detail = ` (tex=${c.textureCount}, rts=${c.renderTargetCount}, vram=${c.totalVramMB}MB, worstUvWaste=${((c.worstUvWasteRatio ?? 0) * 100).toFixed(1)}%)`;
    } else if (c.name === "gpu-frame-time-delta") {
      const sign = (c.deltaMeanMs ?? 0) >= 0 ? "+" : "";
      detail = ` (base=${c.baselineMeanMs}ms -> active=${c.activeMeanMs}ms, delta=${sign}${c.deltaMeanMs}ms, drawCalls=+${c.drawCallsDelta}, tris=+${c.trianglesDelta})`;
    } else if (c.name === "vfx-timing-and-silhouette") {
      detail = ` (decay/attack=${c.decayToAttackRatio}x, peak/mean=${c.peakToMeanRatio}x, edgeClip=${((c.edgeClippingRatio ?? 0) * 100).toFixed(1)}%, halo=${((c.dirtyBlackHaloRatio ?? 0) * 100).toFixed(1)}%)`;
    } else if (c.name === "mobile-horizontal-overflow") {
      detail = ` (${c.width}x${c.height}, scrollWidth=${c.scrollWidth}px, overflow=${(c.overflowElements || []).length})`;
    } else if (c.name === "kinematics-static-audit") {
      detail = ` (scanned=${c.scannedFiles}, warnings=${c.warningCount})`;
    } else if (c.name.startsWith("kinematics:")) {
      const act = typeof c.actual === "object" && c.actual !== null ? JSON.stringify(c.actual) : c.actual;
      detail = ` (actual=${act}, expected=${c.expected})`;
    } else if (c.name.startsWith("self-test:")) {
      if (c.actual !== undefined && c.actual !== true) detail = ` (${c.actual})`;
    } else if (c.name === "scripted-actions") {
      detail = ` (executed=${c.executed}, shots=${c.shotsCaptured})`;
    }
    console.log(`${icon} ${c.name}${detail}`);
    for (const issue of c.issues || []) {
      console.log(`      - ${issue}`);
    }
  }
  if (rep.contactSheet) {
    const out = rep.contactSheet.path || "(in-memory)";
    console.log(`  [contact-sheet] ${out} (${rep.contactSheet.width}x${rep.contactSheet.height}, ${rep.contactSheet.legend})`);
  }
  if (rep.warnings?.length) {
    console.log(`  [warnings] ${rep.warnings.length}:`);
    for (const w of rep.warnings) console.log(`      ! ${w}`);
  }
}

if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
  printHelp();
  process.exit(0);
}

const { flags, pos } = parseFlags(args.slice(1));
const targetDir = pos[0] || process.cwd();

if (cmd === "serve") {
  startDevServer({
    root: targetDir,
    port: Number(flags.port || process.env.PORT || 27100),
    host: String(flags.host || process.env.HOST || "0.0.0.0"),
    engineRoot: flags.engine ? String(flags.engine) : null,
  });
} else if (cmd === "build-pages") {
  const res = await buildStaticPages({
    root: targetDir,
    outDir: flags.out ? String(flags.out) : "_site",
    engineRoot: flags.engine ? String(flags.engine) : null,
    includeThree: !flags["no-three"],
    includeBvh: !flags["no-bvh"],
  });
  console.log(`[3a build-pages] Built ${res.outDir} (${res.copied.join(", ")})`);
} else if (cmd === "qa") {
  if (flags["all-examples"]) {
    const res = await runAllExamplesQa({
      waitMs: Number(flags.wait || 3500),
      onReport: flags.json ? null : (rep) => printGameReport(rep),
    });
    if (flags.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`\nSUMMARY: ${res.passedGames}/${res.totalGames} games passed 3a QA.`);
    }
    process.exit(res.ok ? 0 : 1);
  } else {
    let actions = null;
    if (flags.script) {
      const { readFile } = await import("node:fs/promises");
      actions = JSON.parse(await readFile(String(flags.script), "utf8"));
    }
    const burst = flags.burst || flags["burst-frames"]
      ? {
          count: flags.burst ? Number(flags.burst) : 4,
          intervalMs: flags["burst-ms"] ? Number(flags["burst-ms"]) : 100,
          stepFrames: flags["burst-frames"] ? Number(flags["burst-frames"]) : null,
        }
      : null;
    const rep = await runGameQa({
      target: targetDir,
      profile: flags.profile ? String(flags.profile) : "auto",
      entry: flags.entry ? String(flags.entry) : null,
      waitMs: Number(flags.wait || 3500),
      snapshotPath: flags.snapshot ? String(flags.snapshot) : null,
      updateSnapshot: !!flags.update,
      engineRoot: flags.engine ? String(flags.engine) : undefined,
      qaMode: !!flags["qa-mode"],
      seed: flags.seed !== undefined ? Number(flags.seed) : null,
      actions,
      burst,
      contactSheetPath: flags["contact-sheet"] ? String(flags["contact-sheet"]) : null,
      artifactsDir: flags.artifacts ? String(flags.artifacts) : null,
      checkMobile: !!flags.mobile,
      checkStaticKinematics: flags["static-kinematics"] ? true : "warn",
    });
    if (flags.json) {
      console.log(JSON.stringify(rep, null, 2));
    } else {
      printGameReport(rep);
    }
    process.exit(rep.ok ? 0 : 1);
  }
} else if (cmd === "optimize") {
  await runAssetOptimizer(pos, {
    cwd: process.cwd(),
    force: !!flags.force,
    rebuild: !!flags.rebuild,
    arenaBudgetMb: flags["arena-texture-budget"] ?? undefined,
    useGltfpack: !flags["no-gltfpack"],
  });
} else {
  console.error(`Unknown 3a command: ${cmd}`);
  printHelp();
  process.exit(1);
}
