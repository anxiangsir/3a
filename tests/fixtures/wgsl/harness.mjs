// Test harness for the WGSL kernel tests: headless Chrome over CDP + a static/dynamic HTTP server (Bun).
// navigator.gpu needs a secure context: pages are served from http://127.0.0.1:<port>.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const NIAGARA_DIR = resolve(HERE, "../../../packages/action-3d/niagara");
export const FIXTURE_DIR = HERE;
export const DXBC_FIXTURES = resolve(HERE, "../dxbc");
export const VFX2_DIR = process.env.NIAGARA_VFX2_DIR ?? "C:/Users/11111/project/3a_games/wukong-all/extract/artifacts/vfx2";

export function chromePath() {
  if (process.env.CHROME) return process.env.CHROME;
  const c = process.platform === "win32"
    ? ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe"]
    : process.platform === "darwin"
      ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
      : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  return c.find((p) => existsSync(p)) ?? null;
}

class Cdp {
  id = 0;
  calls = new Map();
  listeners = [];
  constructor(ws) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id !== undefined) {
        const c = this.calls.get(m.id);
        this.calls.delete(m.id);
        if (m.error) c?.fail(new Error(`${m.error.message} ${m.error.data ?? ""}`));
        else c?.ok(m.result);
      } else for (const l of this.listeners) l(m.method, m.params, m.sessionId);
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((ok, fail) => {
      this.calls.set(id, { ok, fail });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
}

// Launch headless Chrome with WebGPU. Returns { open(url) -> page, close() }.
export async function launchChrome(log = () => {}) {
  const exe = chromePath();
  if (!exe) throw new Error("Chrome not found (set CHROME)");
  const profile = mkdtempSync(join(tmpdir(), "3a-wgsl-cdp-"));
  const proc = spawn(exe, [
    "--headless=new", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu",
    ...(process.platform === "win32" ? ["--use-angle=d3d11"] : []),
    "--no-first-run", "--no-default-browser-check", "--disable-background-timer-throttling",
    "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-gpu-watchdog",
    "--disable-breakpad", "--disable-crash-reporter", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const wsUrl = await new Promise((ok, fail) => {
    let buf = "";
    const t = setTimeout(() => fail(new Error("Chrome did not start")), 30000);
    proc.stderr.on("data", (d) => {
      buf += String(d);
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) {
        clearTimeout(t);
        ok(m[1]);
      }
    });
    proc.on("exit", (c) => fail(new Error(`Chrome exited (${c}): ${buf.slice(-2000)}`)));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((ok, fail) => {
    ws.addEventListener("open", ok, { once: true });
    ws.addEventListener("error", fail, { once: true });
  });
  const cdp = new Cdp(ws);
  cdp.listeners.push((method, p) => {
    if (method === "Runtime.consoleAPICalled") log(`[page ${p.type}] ${p.args.map((a) => a.value ?? a.description ?? "").join(" ")}`);
    else if (method === "Runtime.exceptionThrown") log(`[page exception] ${p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text}`);
    else if (method === "Log.entryAdded" && p.entry.level === "error") log(`[page log] ${p.entry.text} ${p.entry.url ?? ""}`);
  });
  return {
    async open(url) {
      const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
      const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
      await cdp.send("Runtime.enable", {}, sessionId);
      await cdp.send("Log.enable", {}, sessionId);
      await cdp.send("Page.enable", {}, sessionId);
      const loaded = new Promise((ok) => {
        const l = (method, _p, session) => {
          if (method === "Page.loadEventFired" && session === sessionId) {
            cdp.listeners.splice(cdp.listeners.indexOf(l), 1);
            ok();
          }
        };
        cdp.listeners.push(l);
      });
      await cdp.send("Page.navigate", { url }, sessionId);
      await loaded;
      return {
        async evaluate(expression, timeoutMs = 3_600_000) {
          const r = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, timeout: timeoutMs }, sessionId);
          if (r.exceptionDetails) throw new Error(`page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
          return r.result.value;
        },
        async close() {
          await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
        },
      };
    },
    close() {
      try {
        ws.close();
      } catch {}
      proc.kill();
      proc.stderr?.destroy();
      const target = resolve(profile), parent = resolve(tmpdir());
      if (target.startsWith(parent)) setTimeout(() => {
        try {
          rmSync(target, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
        } catch {}
      }, 1500).unref?.();
    },
  };
}

const MIME = { ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".html": "text/html" };

// Static roots: /niagara/* (engine modules), /fx/* (tests/fixtures/wgsl), /dxbc/* (tests/fixtures/dxbc),
// /vfx2/* (extracted corpus). `routes`: { "/prefix/": async (req, url) => Response | null } for dynamic data.
export function startServer({ port = 8801, routes = {} } = {}) {
  const roots = { "/niagara/": NIAGARA_DIR, "/fx/": FIXTURE_DIR, "/dxbc/": DXBC_FIXTURES, "/vfx2/": VFX2_DIR };
  let server = null;
  for (let p = port; p < port + 9 && !server; p++) {
    try {
      server = Bun.serve({
        port: p,
        hostname: "127.0.0.1",
        idleTimeout: 255,
        async fetch(req) {
          const url = new URL(req.url);
          const path = decodeURIComponent(url.pathname);
          if (path === "/" || path === "/blank.html") return new Response("<!doctype html><meta charset=utf-8><title>wgsl</title>", { headers: { "content-type": "text/html" } });
          for (const [prefix, fn] of Object.entries(routes)) {
            if (path.startsWith(prefix)) {
              const r = await fn(req, url, path.slice(prefix.length));
              if (r) return r;
            }
          }
          for (const [prefix, root] of Object.entries(roots)) {
            if (!path.startsWith(prefix)) continue;
            const file = normalize(join(root, path.slice(prefix.length)));
            if (!file.startsWith(normalize(root)) || !existsSync(file)) break;
            const ext = file.slice(file.lastIndexOf("."));
            return new Response(Bun.file(file), { headers: { "content-type": MIME[ext] ?? "application/octet-stream", "cache-control": "no-store" } });
          }
          return new Response("not found", { status: 404 });
        },
      });
    } catch (e) {
      if (p === port + 8) throw e;
    }
  }
  return { url: `http://127.0.0.1:${server.port}`, port: server.port, stop: () => server.stop(true) };
}

// Launch Chrome + server and open the blank page; resolves null (with a reason logged) when WebGPU is unavailable.
export async function openWebGpuPage({ port, routes, log = console.log } = {}) {
  if (!chromePath()) return { skip: "Chrome not found (set CHROME=<path>)" };
  const server = startServer({ port, routes });
  let chrome;
  try {
    chrome = await launchChrome(log);
  } catch (e) {
    server.stop();
    return { skip: `Chrome failed to start: ${e.message}` };
  }
  const page = await chrome.open(server.url + "/");
  const info = await page.evaluate(`(async () => {
    if (!navigator.gpu) return { error: "navigator.gpu missing" };
    const a = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!a) return { error: "no WebGPU adapter" };
    const limits = {};
    for (const k in a.limits) limits[k] = a.limits[k];
    return { info: { vendor: a.info?.vendor, architecture: a.info?.architecture, device: a.info?.device, description: a.info?.description }, limits, features: [...a.features], wgsl: [...(navigator.gpu.wgslLanguageFeatures ?? [])], ua: navigator.userAgent };
  })()`);
  const close = () => {
    chrome.close();
    server.stop();
  };
  if (info.error) {
    close();
    return { skip: `WebGPU unavailable: ${info.error}` };
  }
  return { page, chrome, server, adapter: info, close };
}
