// Local HTTP server for 3a.js documentation & interactive examples (defaults to port 8090).
import { existsSync, statSync } from "node:fs";
import { basename, extname, normalize, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const PORT = Number(process.env.PORT) || 8090;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".wasm": "application/wasm",
};

function resolveFile(urlPath) {
  let rel = decodeURIComponent(urlPath);
  if (rel === "/") rel = "/index.html";
  if (rel.startsWith("/vendor/three/")) rel = "/node_modules/three/" + rel.slice("/vendor/three/".length);
  else if (rel.startsWith("/vendor/three-mesh-bvh/")) rel = "/node_modules/three-mesh-bvh/" + rel.slice("/vendor/three-mesh-bvh/".length);

  const full = resolve(ROOT, "." + normalize(rel));
  if (!full.startsWith(ROOT)) return null;
  if (existsSync(full) && statSync(full).isFile()) return full;
  return null;
}

const server = Bun.serve({
  hostname: "0.0.0.0",
  port: PORT,
  fetch(req) {
    if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method Not Allowed", { status: 405 });
    const { pathname } = new URL(req.url);
    const filePath = resolveFile(pathname);
    if (!filePath) return new Response("Not Found", { status: 404 });
    const file = Bun.file(filePath);
    const headers = {
      "Content-Type": MIME[extname(filePath).toLowerCase()] || "application/octet-stream",
      "Content-Length": String(file.size),
      "Cache-Control": "no-cache",
    };
    // Bundles carry no sourceMappingURL comment (see scripts/build.mjs): advertise the sibling map so DevTools shows packages/*.
    if (filePath.endsWith(".js") && existsSync(`${filePath}.map`)) headers.SourceMap = `${basename(filePath)}.map`;
    return new Response(req.method === "HEAD" ? null : file, { headers });
  },
});

console.log(`3a.js docs & examples server listening on http://127.0.0.1:${server.port}/`);
