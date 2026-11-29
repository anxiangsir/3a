// Smoke test for the paper-technique lab pages (examples/*-lab-3d.html built from TODO.md slices):
// each page must load through the dev server with zero console errors / failed requests, expose
// `window.__EXAMPLE__.renderer`, and draw a non-blank canvas. Screenshots land in /tmp/3a-paper-labs/.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PNG } from "pngjs";
import { withHarnessPage } from "./browser.mjs";

export const PAPER_LABS = [
  "flow-noise-lab-3d.html",
  "surface-fx-lab-3d.html",
  "volume-lab-3d.html",
  "particle-fluid-lab-3d.html",
  "grid-fluid-lab-3d.html",
  "softbody-lab-3d.html",
  "accel-lab-3d.html",
  "temporal-sr-lab-3d.html",
  "hair-lab-3d.html",
  "restir-lab-3d.html",
  "gi-lab-3d.html",
  "stylize-lab-3d.html",
];

const OUT_DIR = "/tmp/3a-paper-labs";
const only = process.argv[2] || "";

function canvasStats(png) {
  const { data, width, height } = png;
  const buckets = new Set();
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < data.length; i += 4) {
    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    sum += lum;
    sumSq += lum * lum;
    buckets.add(((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4));
  }
  const n = width * height;
  const mean = sum / n;
  return { mean, std: Math.sqrt(Math.max(0, sumSq / n - mean * mean)), colors: buckets.size };
}

await mkdir(OUT_DIR, { recursive: true });
const results = await withHarnessPage(
  async (page, ctx) => {
    const out = [];
    for (const lab of PAPER_LABS.filter((l) => l.includes(only))) {
      ctx.errors.length = 0;
      await page.goto(`${ctx.baseUrl}/examples/${lab}?qa=1`, { waitUntil: "load" });
      await page.waitForFunction(() => !!window.__EXAMPLE__?.renderer, null, { timeout: 60000 });
      await page.waitForTimeout(1500);
      const shot = await page.screenshot({ type: "png" });
      await writeFile(join(OUT_DIR, lab.replace(".html", ".png")), shot);
      const stats = canvasStats(PNG.sync.read(shot));
      out.push({ lab, errors: [...ctx.errors], ...stats });
    }
    return out;
  },
  { width: 960, height: 540, timeoutMs: 180000 },
);

let failed = 0;
for (const r of results) {
  const ok = r.errors.length === 0 && r.std > 4 && r.colors > 24;
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} ${r.lab}: lum mean ${r.mean.toFixed(1)} std ${r.std.toFixed(1)}, ${r.colors} color buckets${r.errors.length ? `\n  ${r.errors.join("\n  ")}` : ""}`);
}
assert.ok(results.length > 0, `no lab pages matched "${only}"`);
assert.equal(failed, 0, `${failed} lab page(s) failed the smoke test (screenshots in ${OUT_DIR})`);
console.log(`PASS paper lab smoke test: ${results.length} page(s), screenshots in ${OUT_DIR}`);
