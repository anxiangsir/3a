// Browser check of the Niagara renderers: loads examples/niagara-renderers.html in headless Chrome (CDP),
// compiles every top-60-family material with WebGL2 (?check), and captures one screenshot per view.
//
//   NIAGARA_EXAMPLE_URL=http://localhost:8791/examples/niagara-renderers.html bun tests/test-niagara-render-browser.mjs
//
// The page needs the 3a root served at / and wukong-all extract/artifacts/vfx2 at /vfx2/ (any static
// server). Screenshots go to $NIAGARA_SHOT_DIR (default ./niagara-shots). Skips when the URL is unset.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const URL_BASE = process.env.NIAGARA_EXAMPLE_URL;
if (!URL_BASE) { console.log("niagara render browser: NIAGARA_EXAMPLE_URL not set, skipped"); process.exit(0); }
const CDP = process.env.NIAGARA_CDP ?? "C:/Users/11111/project/3a_games/wukong-all/test/cdp-browser.mjs";
const OUT = process.env.NIAGARA_SHOT_DIR ?? "niagara-shots";
const VIEWS = (process.env.NIAGARA_VIEWS ?? "overview,sprites,meshes,ribbons,lights,decals,vat").split(",");
const T = process.env.NIAGARA_T ?? "1.3";
mkdirSync(OUT, { recursive: true });

const { launch } = await import(CDP);
const log = [];
const browser = await launch((l) => log.push(l));
try {
  if (process.env.NIAGARA_CHECK !== "0") {
    const page = await browser.open(`${URL_BASE}?view=none&check=1`);
    const r = await page.evaluate("window.__niagaraCheck()");
    console.log("material compile check:", JSON.stringify(r));
    assert.equal(r.programErrors, 0, `shader errors: ${JSON.stringify(r.first)}`);
    await page.close();
  }
  for (const view of VIEWS) {
    const q = view.startsWith("only:") ? `only=${view.slice(5)}` : `view=${view}`;
    const page = await browser.open(`${URL_BASE}?${q}&t=${T}`);
    const r = await page.evaluate("window.__niagaraReady()");
    await new Promise((ok) => setTimeout(ok, 800));
    const file = join(OUT, `niagara-${view.replace(":", "-")}.png`);
    await page.screenshot(file);
    console.log(view, file, JSON.stringify({ errors: r.errors.length, drawn: r.stats.drawn, lights: r.stats.lights, renderers: r.renderers }));
    if (r.errors.length) console.log("  first error:", r.errors[0]);
    await page.close();
  }
} finally {
  browser.close();
  const bad = log.filter((l) => /exception|error/i.test(l));
  if (bad.length) console.log(`page log (${bad.length} error lines):\n  ` + bad.slice(0, 12).join("\n  "));
}
