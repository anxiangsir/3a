// Builds the self-contained static documentation & interactive examples site into _site/ for GitHub Pages.
import { cp, mkdir, rm, writeFile } from "node:fs/promises";

await rm("_site", { recursive: true, force: true });
await mkdir("_site/vendor/three/examples", { recursive: true });
await mkdir("_site/vendor/three-mesh-bvh", { recursive: true });

await cp("index.html", "_site/index.html");
await cp("docs", "_site/docs", { recursive: true });
await cp("examples", "_site/examples", { recursive: true });
// Source maps only help behind a dev server that sends the `SourceMap` header; GitHub Pages never would.
await cp("build", "_site/build", { recursive: true, filter: (src) => !src.endsWith(".map") });
await cp("node_modules/three/build", "_site/vendor/three/build", { recursive: true });
await cp("node_modules/three/examples/jsm", "_site/vendor/three/examples/jsm", { recursive: true });
await cp("node_modules/three-mesh-bvh/src", "_site/vendor/three-mesh-bvh/src", { recursive: true });
await writeFile("_site/.nojekyll", "");
console.log("Built _site/ (3a.js documentation + live examples)");
