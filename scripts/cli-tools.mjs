// Reusable static dev server and static GitHub Pages bundler for 3a.js game projects.
// Eliminates per-game boilerplate server.js / server.py / build-pages.mjs scripts.
import { cp, mkdir, rm, stat, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import zlib from "node:zlib";

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

export const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".bin": "application/octet-stream",
  ".gpack": "application/octet-stream",
  ".gz": "application/gzip",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ktx2": "image/ktx2",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const COMPRESSIBLE = new Set([".json", ".bin", ".glb", ".gltf", ".js", ".mjs", ".css", ".html", ".svg", ".txt", ".wasm", ".map"]);
const DEFAULT_BLOCKED = new Set(["server.js", "server.py", "package.json", "bun.lock", "bun.lockb", "build-pages.mjs"]);

function pickDir(...candidates) {
  return candidates.find((p) => p && existsSync(p)) || candidates.find(Boolean) || null;
}

/** Resolves 3a engine root + Three.js + three-mesh-bvh directories relative to a game root. */
export function resolveEnginePaths(gameRoot, engineRoot = null) {
  const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const root = resolve(gameRoot);
  const threeADir = pickDir(
    engineRoot && resolve(engineRoot),
    join(root, "node_modules", "3a"),
    join(root, "..", ".."),
    pkgRoot,
  );
  const threeDir = pickDir(
    join(root, "node_modules", "three"),
    threeADir && join(threeADir, "node_modules", "three"),
    join(pkgRoot, "node_modules", "three"),
  );
  const bvhDir = pickDir(
    join(root, "node_modules", "three-mesh-bvh"),
    threeADir && join(threeADir, "node_modules", "three-mesh-bvh"),
    join(pkgRoot, "node_modules", "three-mesh-bvh"),
  );
  return { root, threeADir, threeDir, bvhDir };
}

/**
 * Starts a zero-boilerplate static dev server for any 3a.js game directory with automatic
 * `/vendor/3a/`, `/vendor/three/`, `/vendor/three-mesh-bvh/`, `/engine/` mounts & Brotli/Gzip caching.
 */
export function startDevServer({
  root = process.cwd(),
  port = 27100,
  host = "0.0.0.0",
  engineRoot = null,
  extraMounts = [],
  blocked = DEFAULT_BLOCKED,
  compress = true,
  silent = false,
} = {}) {
  const paths = resolveEnginePaths(root, engineRoot);
  const mounts = [
    ...extraMounts,
    ...(paths.threeDir ? [["/vendor/three/", paths.threeDir]] : []),
    ...(paths.bvhDir ? [["/vendor/three-mesh-bvh/", paths.bvhDir]] : []),
    ...(paths.threeADir ? [["/vendor/3a/", paths.threeADir], ["/vendor/3a/", join(paths.threeADir, "build")], ["/engine/", paths.threeADir]] : []),
    ["/", paths.root],
  ];

  const headers = {
    "Cache-Control": "no-cache, no-store, must-revalidate",
    "Access-Control-Allow-Origin": "*",
  };
  const encoded = new Map();

  function encodedBody(filePath, st, enc) {
    const id = `${enc}:${filePath}`;
    const key = `${st.mtimeMs}:${st.size}`;
    const hit = encoded.get(id);
    if (hit?.key === key) return hit.body;
    const body = readFile(filePath).then((raw) =>
      enc === "br"
        ? brotli(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: st.size > 1 << 20 ? 5 : 9 } })
        : gzip(raw, { level: 6 }),
    );
    encoded.set(id, { key, body });
    body.catch(() => encoded.delete(id));
    return body;
  }

  function pickEncoding(req, filePath, st) {
    if (!compress || st.size < 1024 || !COMPRESSIBLE.has(extname(filePath).toLowerCase())) return null;
    const accept = req.headers.get("accept-encoding") || "";
    return /\bbr\b/.test(accept) ? "br" : /\bgzip\b/.test(accept) ? "gzip" : null;
  }

  async function resolveFile(pathname) {
    for (const [prefix, dir] of mounts) {
      if (!pathname.startsWith(prefix)) continue;
      let rel;
      try {
        rel = decodeURIComponent(pathname.slice(prefix.length));
      } catch {
        return null;
      }
      if (prefix === "/" && (rel.startsWith("node_modules") || rel.startsWith(".git") || blocked.has(rel))) {
        return null;
      }
      if (rel === "" || rel.endsWith("/")) rel += "index.html";
      const baseDir = normalize(dir);
      const full = normalize(join(baseDir, rel));
      if (!full.startsWith(baseDir + sep) && full !== baseDir) continue;
      try {
        const s = await stat(full);
        if (s.isFile()) return { path: full, stat: s };
      } catch {
        // fall through so local /vendor/* inside game root can also be checked if mount didn't have it
      }
    }
    return null;
  }

  const server = Bun.serve({
    port,
    hostname: host,
    async fetch(req) {
      if (req.method !== "GET" && req.method !== "HEAD") {
        return new Response("Method Not Allowed", { status: 405, headers });
      }
      const url = new URL(req.url);
      const hit = await resolveFile(url.pathname);
      if (!hit) return new Response("Not Found", { status: 404, headers });
      const { path: file, stat: st } = hit;
      const fileHeaders = { ...headers, "Content-Type": MIME_TYPES[extname(file).toLowerCase()] || "application/octet-stream" };
      // Bundles carry no sourceMappingURL comment (see scripts/build.mjs): advertise the sibling map so DevTools shows packages/*.
      if (file.endsWith(".js") && existsSync(`${file}.map`)) fileHeaders.SourceMap = `${basename(file)}.map`;
      if (req.method === "HEAD") {
        return new Response(null, { headers: { ...fileHeaders, "Content-Length": String(st.size) } });
      }
      const enc = pickEncoding(req, file, st);
      if (!enc) {
        return new Response(Bun.file(file), { headers: fileHeaders });
      }
      const body = await encodedBody(file, st, enc);
      return new Response(body, {
        headers: {
          ...fileHeaders,
          "Content-Encoding": enc,
          Vary: "Accept-Encoding",
          "X-Raw-Length": String(st.size),
        },
      });
    },
  });

  const url = `http://${host}:${server.port}/`;
  if (!silent) console.log(`[3a serve] ${paths.root} -> ${url}`);
  return { server, port: server.port, url, paths, stop: () => server.stop(true) };
}

const DEFAULT_GAME_ENTRIES = [
  "index.html",
  "style.css",
  "app.js",
  "game.js",
  "audio.js",
  "src",
  "js",
  "hud",
  "assets",
  "data",
  "pak",
  "bosses",
  "web_demo",
];

/**
 * Bundles a self-contained static GitHub Pages site (`_site/`) for any 3a.js game directory.
 */
export async function buildStaticPages({
  root = process.cwd(),
  outDir = "_site",
  engineRoot = null,
  entries = null,
  includeThree = true,
  includeBvh = true,
  include3a = true,
} = {}) {
  const paths = resolveEnginePaths(root, engineRoot);
  const out = resolve(paths.root, outDir);
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });

  const copied = [];
  const list = entries || DEFAULT_GAME_ENTRIES;
  for (const rel of list) {
    const src = join(paths.root, rel);
    if (!existsSync(src)) continue;
    await cp(src, join(out, rel), { recursive: true });
    copied.push(rel);
  }

  if (includeThree && paths.threeDir && existsSync(join(paths.threeDir, "build"))) {
    await mkdir(join(out, "vendor", "three", "examples"), { recursive: true });
    await cp(join(paths.threeDir, "build"), join(out, "vendor", "three", "build"), { recursive: true });
    if (existsSync(join(paths.threeDir, "examples", "jsm"))) {
      await cp(join(paths.threeDir, "examples", "jsm"), join(out, "vendor", "three", "examples", "jsm"), { recursive: true });
    }
    copied.push("vendor/three");
  }

  if (includeBvh && paths.bvhDir) {
    const bvhTarget = join(out, "vendor", "three-mesh-bvh");
    await mkdir(bvhTarget, { recursive: true });
    if (existsSync(join(paths.bvhDir, "build"))) {
      await cp(join(paths.bvhDir, "build"), join(bvhTarget, "build"), { recursive: true });
    }
    if (existsSync(join(paths.bvhDir, "src"))) {
      await cp(join(paths.bvhDir, "src"), join(bvhTarget, "src"), { recursive: true });
    }
    copied.push("vendor/three-mesh-bvh");
  }

  if (include3a && paths.threeADir && existsSync(join(paths.threeADir, "build"))) {
    await mkdir(join(out, "vendor", "3a"), { recursive: true });
    // Source maps only help behind a dev server that sends the `SourceMap` header; static hosts never would.
    await cp(join(paths.threeADir, "build"), join(out, "vendor", "3a", "build"), { recursive: true, filter: (src) => !src.endsWith(".map") });
    copied.push("vendor/3a/build");
  }

  await writeFile(join(out, ".nojekyll"), "");
  return { outDir: out, copied };
}
