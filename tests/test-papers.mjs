// Runs every paper-technique test in tests/papers/ (TODO.md implementations) as an isolated subprocess.
// Usage: bun tests/test-papers.mjs [name-filter]
import { readdir } from "node:fs/promises";
import { join } from "node:path";

const DIR = join(import.meta.dir, "papers");
const filter = process.argv[2] || "";
const files = (await readdir(DIR)).filter((f) => /^test-.*\.mjs$/.test(f) && f.includes(filter)).sort();
if (!files.length) throw new Error(`no tests/papers/test-*.mjs matching "${filter}"`);

const failed = [];
const t0 = performance.now();
for (const f of files) {
  const t = performance.now();
  const proc = Bun.spawn(["bun", join(DIR, f)], { stdout: "inherit", stderr: "inherit" });
  const code = await proc.exited;
  const s = ((performance.now() - t) / 1000).toFixed(1);
  console.log(`${code === 0 ? "ok  " : "FAIL"} ${f} (${s}s)`);
  if (code !== 0) failed.push(f);
}
console.log(`\n${files.length - failed.length}/${files.length} paper test files passed in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
if (failed.length) {
  console.error(`failed: ${failed.join(", ")}`);
  process.exit(1);
}
