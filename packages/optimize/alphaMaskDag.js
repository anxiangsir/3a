// Build-time encoder for common-subtree-merged binary alpha masks (TODO A4).
// Implements the compression of T. Chernaik, J. Modisett, M. Billeter, "Common Subtree Merging Compressed
// Opacity Micromaps", HPG 2026 / Proc. ACM Comput. Graph. Interact. Tech. 9(4), doi:10.1145/3820017, applied to
// 1-bit alpha-mask textures (WebGL has no opacity micromaps). Re-implemented in JS from the paper and the
// layout of the authors' reference sampler (github.com/thomas-chernaik/CSMCOMM, `BuildMapQuadTree` /
// `GetValue2State`): texels are put in Morton (Z) order, grouped into 4x4 leaf masks (16 bits), and a
// 16-ary tree (two quadtree levels per node) is built bottom-up. Identical subtrees are emitted once (hash
// consing), so the tree becomes a DAG that is sampled in place without decompression:
//   node      = [header, child...]; header bits 0..15 = child-present mask, bits 16..31 = aggregate opacity
//   level 1   = children are the non-empty 16-bit leaf masks, packed two per 32-bit word
//   level > 1 = children are absolute word indices of the (shared) child nodes
// The aggregate hierarchical opacity (fraction of opaque texels below a node, 16-bit fixed point) gives the
// box-filtered coverage of every 4^k x 4^k block; the 2x2 levels in between come from averaging 4 children.
// Difference from the reference: opacity is computed from exact texel counts instead of re-averaging rounded
// child opacities, so every level is within 0.5/65535 of the exact box filter.

const MAGIC = 0x31444d41; // "AMD1"

function nextPow4Side(w, h) {
  let side = 16;
  while (side < w || side < h) side *= 4;
  return side;
}

function popcount16(v) {
  v = v - ((v >>> 1) & 0x5555);
  v = (v & 0x3333) + ((v >>> 2) & 0x3333);
  v = (v + (v >>> 4)) & 0x0f0f;
  return (v + (v >>> 8)) & 0x1f;
}

/** Morton (Z-order) index with x in the even bits and y in the odd bits (16-bit coordinates). */
export function mortonEncode2D(x, y) {
  x &= 0xffff;
  y &= 0xffff;
  x = (x | (x << 8)) & 0x00ff00ff;
  x = (x | (x << 4)) & 0x0f0f0f0f;
  x = (x | (x << 2)) & 0x33333333;
  x = (x | (x << 1)) & 0x55555555;
  y = (y | (y << 8)) & 0x00ff00ff;
  y = (y | (y << 4)) & 0x0f0f0f0f;
  y = (y | (y << 2)) & 0x33333333;
  y = (y | (y << 1)) & 0x55555555;
  return (x | (y << 1)) >>> 0;
}

/**
 * Encodes a binary alpha mask as a common-subtree-merged 16-ary DAG with aggregate opacity.
 * `alpha[(y * width + x) * stride + offset] >= threshold` marks an opaque texel (row 0 = first row of the image).
 * Returns a plain object `{ words, root, levels, width, height, side, stats }` that `AlphaMaskDag` (3a/3d) samples
 * directly; `serializeAlphaMaskDag()` turns it into a compact binary blob.
 * @param {ArrayLike<number>} alpha
 * @param {number} width
 * @param {number} height
 * @param {{ threshold?: number, stride?: number, offset?: number }} [opts]
 */
export function encodeAlphaMaskDag(alpha, width, height, { threshold = 128, stride = 1, offset = 0 } = {}) {
  if (!(width > 0 && height > 0)) throw new Error("encodeAlphaMaskDag: width and height must be positive");
  if (width > 65536 || height > 65536) throw new Error("encodeAlphaMaskDag: masks are limited to 65536 texels per side");
  const side = nextPow4Side(width, height);
  const texels = side * side;
  const leafCount = texels / 16;
  const leaves = new Uint16Array(leafCount);
  let opaque = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alpha[(y * width + x) * stride + offset] >= threshold) {
        const m = mortonEncode2D(x, y);
        leaves[m >>> 4] |= 1 << (m & 15);
        opaque++;
      }
    }
  }

  let levels = 0;
  for (let n = leafCount; n > 1; n /= 16) levels++;
  levels = Math.max(levels, 1);

  const out = [];
  const dedupe = new Map();
  const counts = new Float64Array(leafCount / 16); // opaque texels per level-1 node
  const key = [];
  let nodesLogical = 0;
  let nodesUnique = 0;
  const emit = (header, children, words) => {
    key.length = 0;
    key.push(header >>> 0); // full header: identical words may be shared even across levels
    for (let i = 0; i < words; i++) key.push(children[i]);
    const k = key.join(",");
    nodesLogical++;
    let idx = dedupe.get(k);
    if (idx !== undefined) return idx;
    idx = out.length;
    out.push(header >>> 0);
    for (let i = 0; i < words; i++) out.push(children[i] >>> 0);
    dedupe.set(k, idx);
    nodesUnique++;
    return idx;
  };

  // Level 1: parents of 4x4 leaf masks; children are the non-empty masks, two per word.
  const childWords = new Uint32Array(16);
  let prev = new Int32Array(leafCount / 16);
  for (let n = 0; n < prev.length; n++) {
    let mask = 0;
    let c = 0;
    let cnt = 0;
    childWords.fill(0);
    for (let i = 0; i < 16; i++) {
      const leaf = leaves[n * 16 + i];
      if (!leaf) continue;
      mask |= 1 << i;
      childWords[c >> 1] |= leaf << ((c & 1) * 16);
      c++;
      cnt += popcount16(leaf);
    }
    counts[n] = cnt;
    if (!mask) {
      prev[n] = -1;
      continue;
    }
    const opacity = Math.round((cnt / 256) * 65535);
    prev[n] = emit(mask | (opacity << 16), childWords, (c + 1) >> 1);
  }

  // Levels >= 2: children are word indices of the merged child nodes.
  let prevCounts = counts;
  let span = 256;
  for (let lvl = 2; lvl <= levels; lvl++) {
    span *= 16;
    const cur = new Int32Array(prev.length / 16);
    const curCounts = new Float64Array(cur.length);
    for (let n = 0; n < cur.length; n++) {
      let mask = 0;
      let c = 0;
      let cnt = 0;
      for (let i = 0; i < 16; i++) {
        const child = prev[n * 16 + i];
        if (child < 0) continue;
        mask |= 1 << i;
        childWords[c++] = child;
        cnt += prevCounts[n * 16 + i];
      }
      curCounts[n] = cnt;
      if (!mask) {
        cur[n] = -1;
        continue;
      }
      const opacity = Math.round((cnt / span) * 65535);
      cur[n] = emit(mask | (opacity << 16), childWords, c);
    }
    prev = cur;
    prevCounts = curCounts;
  }

  let root = prev[0];
  if (root < 0) {
    root = out.length;
    out.push(0); // fully transparent mask: empty root
  }
  const words = Uint32Array.from(out);
  return {
    words,
    root,
    levels,
    width,
    height,
    side,
    stats: {
      opaqueTexels: opaque,
      nodesLogical,
      nodesUnique,
      bytes: words.byteLength,
      bitsPerTexel: (words.length * 32) / (width * height),
      rawBits: width * height,
      ratioVsRaw: (width * height) / (words.length * 32),
    },
  };
}

/** Binary container: 6 x u32 header (`AMD1`, width, height, side, levels, root) followed by the DAG words. */
export function serializeAlphaMaskDag(dag) {
  const buf = new Uint32Array(6 + dag.words.length);
  buf.set([MAGIC, dag.width, dag.height, dag.side, dag.levels, dag.root]);
  buf.set(dag.words, 6);
  return new Uint8Array(buf.buffer);
}

/** Inverse of `serializeAlphaMaskDag`; the returned `words` view aliases `bytes` when it is 4-byte aligned. */
export function deserializeAlphaMaskDag(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const aligned = u8.byteOffset % 4 === 0 ? u8 : u8.slice();
  const u32 = new Uint32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength >>> 2);
  if (u32[0] !== MAGIC) throw new Error("deserializeAlphaMaskDag: bad magic");
  return { width: u32[1], height: u32[2], side: u32[3], levels: u32[4], root: u32[5], words: u32.subarray(6) };
}

/**
 * Baseline for comparisons: byte-oriented run-length coding of the same binary mask (row-major runs alternating
 * transparent/opaque, starting with transparent, each run length as an unsigned LEB128 varint). Returns bytes.
 */
export function runLengthEncodedBytes(alpha, width, height, { threshold = 128, stride = 1, offset = 0 } = {}) {
  let bytes = 0;
  let state = 0;
  let run = 0;
  const flush = () => {
    let v = run;
    do {
      bytes++;
      v >>>= 7;
    } while (v);
  };
  for (let i = 0, n = width * height; i < n; i++) {
    const s = alpha[i * stride + offset] >= threshold ? 1 : 0;
    if (s === state) {
      run++;
      continue;
    }
    flush();
    state = s;
    run = 1;
  }
  flush();
  return bytes;
}
