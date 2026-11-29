// Shared headless-Chrome (SwiftShader WebGL2) harness for `tests/papers/*.mjs` and other GPU tests.
// Serves the repo with `startDevServer`, opens `tests/papers/harness.html` (importmap for `three`,
// `three/addons/`, `three-mesh-bvh`), and hands the page to the test. Source modules are imported
// inside the page as `await import("/packages/action-3d/<File>.js")`.
//
// Runtimes: under Bun the dev server runs in-process and playwright launches Chrome directly. Playwright cannot
// launch or connect to Chrome from Bun on Windows (both the pipe and the CDP websocket transports hang), so there
// GPU tests run under Node: the dev server (which needs `Bun.serve`) runs in a `bun` child process instead.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const IS_BUN = typeof Bun !== "undefined";

/** Why `withHarnessPage` cannot run in the current runtime (tests should SKIP with it), or `null` when it can. */
export const HARNESS_UNSUPPORTED_REASON =
  IS_BUN && process.platform === "win32"
    ? "playwright cannot drive Chrome from Bun on Windows; run this test file with node to execute the GPU checks"
    : null;

const WINDOWS_CHROME_CANDIDATES = [
  process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe"),
  process.env["PROGRAMFILES(X86)"] && join(process.env["PROGRAMFILES(X86)"], "Google", "Chrome", "Application", "chrome.exe"),
  process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
  process.env["PROGRAMFILES(X86)"] && join(process.env["PROGRAMFILES(X86)"], "Microsoft", "Edge", "Application", "msedge.exe"),
  process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, "Microsoft", "Edge", "Application", "msedge.exe"),
];

/** Chrome to launch: `CHROME_PATH`, a default Linux install (Bun), or a default Windows Chrome / Edge install. */
export async function resolveChromeExecutable() {
  if (IS_BUN) {
    // qa-runner.mjs uses Bun-only `import.meta.dir` at module scope, so it is only importable under Bun.
    const { findChromeExecutable } = await import("../../scripts/qa-runner.mjs");
    const found = findChromeExecutable();
    if (found) return found;
  } else if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  if (process.platform === "win32") return WINDOWS_CHROME_CANDIDATES.find((p) => p && existsSync(p));
  return undefined;
}

/** Serves the repo with `startDevServer` on a free port; `overrides` replace its default options. */
export async function startServer(overrides = {}) {
  const opts = { root: ROOT, port: 0, host: "127.0.0.1", engineRoot: ROOT, compress: false, silent: true, ...overrides };
  if (IS_BUN) {
    const { startDevServer } = await import("../../scripts/cli-tools.mjs");
    const server = startDevServer(opts);
    return { port: server.port, stop: () => server.stop() };
  }
  const cliTools = pathToFileURL(join(ROOT, "scripts", "cli-tools.mjs")).href;
  const script = `const { startDevServer } = await import(${JSON.stringify(cliTools)});` +
    `const s = startDevServer(${JSON.stringify(opts)}); console.log("PORT=" + s.port);`;
  const child = spawn("bun", ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  try {
    const port = await new Promise((resolve, reject) => {
      let out = "";
      child.stdout.on("data", (chunk) => {
        out += chunk;
        const m = out.match(/PORT=(\d+)/);
        if (m) resolve(Number(m[1]));
      });
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`bun dev server exited (code ${code}) before reporting its port`)));
    });
    return { port, stop: () => child.kill() };
  } catch (err) {
    child.kill();
    throw err;
  }
}

export const CHROME_ARGS = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-dev-shm-usage",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  "--enable-webgl",
  "--ignore-gpu-blocklist",
];

/**
 * Runs `fn(page, ctx)` against a freshly served `tests/papers/harness.html` and tears everything down.
 * `ctx.errors` collects page errors and `console.error` output; `ctx.assertNoErrors()` throws if any were seen.
 */
export async function withHarnessPage(fn, { width = 256, height = 256, timeoutMs = 120000 } = {}) {
  if (HARNESS_UNSUPPORTED_REASON) throw new Error(`withHarnessPage: ${HARNESS_UNSUPPORTED_REASON}`);
  const server = await startServer();
  const executablePath = await resolveChromeExecutable();
  let browser;
  try {
    browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true, args: CHROME_ARGS });
  } catch (err) {
    server.stop();
    throw err;
  }
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(timeoutMs);
    page.on("pageerror", (e) => errors.push(`pageerror: ${e?.stack || e}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`console.error: ${m.text()}`);
    });
    page.on("response", (r) => {
      if (r.status() >= 400) errors.push(`http ${r.status()}: ${r.url()}`);
    });
    const baseUrl = `http://127.0.0.1:${server.port}`;
    await page.goto(`${baseUrl}/tests/papers/harness.html`, { waitUntil: "load" });
    await page.waitForFunction(() => window.__HARNESS_READY__ === true);
    const ctx = {
      baseUrl,
      errors,
      assertNoErrors(label = "page") {
        if (errors.length) throw new Error(`${label}: ${errors.length} browser error(s)\n${errors.join("\n")}`);
      },
    };
    return await fn(page, ctx);
  } finally {
    await browser.close();
    server.stop();
  }
}
