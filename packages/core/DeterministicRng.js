// Seeded Mulberry32 PRNG shared by the debug bridge (`?seed=`, `__3A_DEBUG__.reset(seed)`) and the `3a/qa` replay harness.

/** Fast deterministic Mulberry32 PRNG returning floats in [0, 1). */
export function createDeterministicRng(seed = 2026) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
