// Random-access runtime for common-subtree-merged binary alpha masks (TODO A4): JS sampling, GPU upload,
// GLSL decode chunk and an alpha-test material patch with LOD coverage from the aggregate opacity.
// Implements the decoder of T. Chernaik, J. Modisett, M. Billeter, "Common Subtree Merging Compressed Opacity
// Micromaps", HPG 2026 / Proc. ACM Comput. Graph. Interact. Tech. 9(4), doi:10.1145/3820017 (reference sampler:
// github.com/thomas-chernaik/CSMCOMM `GetValue2State`, re-implemented here). WebGL2 has no opacity micromaps, so
// the DAG compresses ordinary 1-bit alpha-mask textures instead; the encoder lives in `3a/optimize`
// (`encodeAlphaMaskDag`). Layout: Morton-ordered texels, 4x4 leaf masks packed two per word under level-1
// nodes, 16-ary nodes `[header(childMask | opacity << 16), child...]` whose children may be shared.
import * as THREE from "three";
import { encodeAlphaMaskDag } from "../optimize/alphaMaskDag.js";

const TEX_WIDTH = 1024;

function bitCount32(v) {
  v = v - ((v >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24) & 0xff;
}

function part1By1(x) {
  x &= 0xffff;
  x = (x | (x << 8)) & 0x00ff00ff;
  x = (x | (x << 4)) & 0x0f0f0f0f;
  x = (x | (x << 2)) & 0x33333333;
  return (x | (x << 1)) & 0x55555555;
}

/**
 * GLSL ES 3.0 decode chunk. Uniforms (from `AlphaMaskDag.uniforms`): `alphaMaskDagWords` (R32UI words),
 * `alphaMaskDagInfo` = uvec4(root, levels, width, height), `alphaMaskDagFlipY` (1 when row 0 of the mask is the top
 * of the image, i.e. v = 1). Functions:
 *   float alphaMaskDagSample(ivec2 texel)               exact 0/1 texel
 *   float alphaMaskDagCoverage(ivec2 texel, int level)  box-filtered coverage of the aligned 2^level block
 *   float alphaMaskDagAlpha(vec2 uv, float lodBias)     screen-footprint LOD coverage (trilinear between levels)
 * Cost: at most 1 header + 1 child fetch per DAG level for a sample (<= 2 * levels texelFetch).
 */
export const ALPHA_MASK_DAG_GLSL = /* glsl */ `
uniform highp usampler2D alphaMaskDagWords;
uniform uvec4 alphaMaskDagInfo;
uniform float alphaMaskDagFlipY;

uint amdWord(uint i) {
  uint w = uint(textureSize(alphaMaskDagWords, 0).x);
  return texelFetch(alphaMaskDagWords, ivec2(int(i % w), int(i / w)), 0).r;
}
uint amdBitCount(uint v) {
  v = v - ((v >> 1u) & 0x55555555u);
  v = (v & 0x33333333u) + ((v >> 2u) & 0x33333333u);
  return (((v + (v >> 4u)) & 0x0F0F0F0Fu) * 0x01010101u) >> 24u;
}
uint amdPart1By1(uint x) {
  x &= 0xffffu;
  x = (x | (x << 8u)) & 0x00ff00ffu;
  x = (x | (x << 4u)) & 0x0f0f0f0fu;
  x = (x | (x << 2u)) & 0x33333333u;
  return (x | (x << 1u)) & 0x55555555u;
}
int amdMaxLevel() {
  uint m = min(alphaMaskDagInfo.z, alphaMaskDagInfo.w);
  int l = 0;
  for (int i = 0; i < 17; i++) { if ((2u << uint(l)) <= m) l++; }
  return l;
}
// Rank of a present child = number of set mask bits below it.
uint amdRank(uint header, uint bit) { return amdBitCount(header & (bit - 1u) & 0xffffu); }
uint amdLeaf(uint node, uint rank) {
  return (amdWord(node + 1u + (rank >> 1u)) >> ((rank & 1u) * 16u)) & 0xffffu;
}

float alphaMaskDagSample(ivec2 texel) {
  if (texel.x < 0 || texel.y < 0 || texel.x >= int(alphaMaskDagInfo.z) || texel.y >= int(alphaMaskDagInfo.w)) return 0.0;
  uint m = amdPart1By1(uint(texel.x)) | (amdPart1By1(uint(texel.y)) << 1u);
  uint node = alphaMaskDagInfo.x;
  int levels = int(alphaMaskDagInfo.y);
  for (int lvl = 7; lvl >= 1; lvl--) {
    if (lvl > levels) continue;
    uint header = amdWord(node);
    uint bit = 1u << ((m >> uint(4 * lvl)) & 15u);
    if ((header & bit) == 0u) return 0.0;
    uint rank = amdRank(header, bit);
    if (lvl == 1) return float((amdLeaf(node, rank) >> (m & 15u)) & 1u);
    node = amdWord(node + 1u + rank);
  }
  return 0.0;
}

float alphaMaskDagCoverage(ivec2 texel, int level) {
  if (level <= 0) return alphaMaskDagSample(texel);
  level = min(level, amdMaxLevel());
  texel = clamp(texel, ivec2(0), ivec2(alphaMaskDagInfo.zw) - 1);
  uint m = amdPart1By1(uint(texel.x)) | (amdPart1By1(uint(texel.y)) << 1u);
  uint node = alphaMaskDagInfo.x;
  int levels = int(alphaMaskDagInfo.y);
  for (int lvl = 7; lvl >= 1; lvl--) {
    if (lvl > levels) continue;
    uint header = amdWord(node);
    int q = 2 * lvl + 2;
    if (level >= q) return float(header >> 16u) / 65535.0;
    uint nib = (m >> uint(4 * lvl)) & 15u;
    if (level == q - 1) {
      float s = 0.0;
      for (uint j = 0u; j < 4u; j++) {
        uint bitj = 1u << ((nib & 12u) + j);
        if ((header & bitj) == 0u) continue;
        uint r = amdRank(header, bitj);
        s += lvl == 1 ? float(amdBitCount(amdLeaf(node, r))) / 16.0 : float(amdWord(amdWord(node + 1u + r)) >> 16u) / 65535.0;
      }
      return s * 0.25;
    }
    uint bit = 1u << nib;
    if ((header & bit) == 0u) return 0.0;
    uint rank = amdRank(header, bit);
    if (lvl == 1) {
      uint leaf = amdLeaf(node, rank);
      if (level >= 2) return float(amdBitCount(leaf)) / 16.0;
      return float(amdBitCount((leaf >> (m & 12u)) & 15u)) / 4.0;
    }
    node = amdWord(node + 1u + rank);
  }
  return 0.0;
}

float alphaMaskDagAlpha(vec2 uv, float lodBias) {
  vec2 size = vec2(alphaMaskDagInfo.zw);
  vec2 st = uv * size;
  vec2 dx = dFdx(st), dy = dFdy(st);
  float lod = max(0.5 * log2(max(max(dot(dx, dx), dot(dy, dy)), 1e-12)) + lodBias, 0.0);
  vec2 f = fract(uv);
  if (alphaMaskDagFlipY > 0.5) f.y = 1.0 - f.y;
  ivec2 texel = ivec2(min(floor(f * size), size - 1.0));
  if (lod <= 0.0) return alphaMaskDagSample(texel);
  int l0 = int(floor(lod));
  float a0 = alphaMaskDagCoverage(texel, l0);
  float a1 = alphaMaskDagCoverage(texel, l0 + 1);
  return mix(a0, a1, lod - float(l0));
}
`;

/**
 * A common-subtree-merged alpha-mask DAG (output of `encodeAlphaMaskDag` / `deserializeAlphaMaskDag`), sampled in
 * place on the CPU (`sample`, `coverage`) and on the GPU (`uniforms` + `ALPHA_MASK_DAG_GLSL`).
 * Texel `(x, y)` is row `y` of the source mask (row 0 = first row passed to the encoder).
 */
export class AlphaMaskDag {
  /** @param {{ words: Uint32Array, root: number, levels: number, width: number, height: number, side?: number }} encoded */
  constructor(encoded) {
    this.words = encoded.words instanceof Uint32Array ? encoded.words : Uint32Array.from(encoded.words);
    this.root = encoded.root >>> 0;
    this.levels = encoded.levels | 0;
    this.width = encoded.width | 0;
    this.height = encoded.height | 0;
    this.side = encoded.side || 4 ** (this.levels + 1);
    let maxLevel = 0;
    while (2 << maxLevel <= Math.min(this.width, this.height)) maxLevel++;
    /** Coarsest meaningful coverage level: blocks of 2^maxLevel texels still lie inside the mask. */
    this.maxLevel = maxLevel;
    this.texture = null;
    this.uniforms = {
      alphaMaskDagWords: { value: null },
      alphaMaskDagInfo: { value: new THREE.Vector4(this.root, this.levels, this.width, this.height) },
      alphaMaskDagFlipY: { value: 1 },
    };
  }

  /**
   * Encodes a mask at runtime (procedural foliage); same arguments as `encodeAlphaMaskDag` from `3a/optimize`.
   * @param {ArrayLike<number>} alpha
   * @param {number} width
   * @param {number} height
   * @param {{ threshold?: number, stride?: number, offset?: number }} [opts]
   */
  static fromAlpha(alpha, width, height, opts) {
    return new AlphaMaskDag(encodeAlphaMaskDag(alpha, width, height, opts));
  }

  /** Bytes of the compressed words (what the GPU texture stores, excluding row padding). */
  get byteLength() {
    return this.words.byteLength;
  }

  /** Compressed bits per source texel. */
  get bitsPerTexel() {
    return (this.words.length * 32) / (this.width * this.height);
  }

  /** Exact binary texel (0 or 1); out-of-range texels are transparent. */
  sample(x, y) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
    const w = this.words;
    const m = (part1By1(x) | (part1By1(y) << 1)) >>> 0;
    let node = this.root;
    for (let lvl = this.levels; lvl >= 1; lvl--) {
      const header = w[node];
      const bit = 1 << ((m >>> (4 * lvl)) & 15);
      if (!(header & bit)) return 0;
      const rank = bitCount32(header & (bit - 1) & 0xffff);
      if (lvl === 1) return (((w[node + 1 + (rank >> 1)] >>> ((rank & 1) * 16)) & 0xffff) >>> (m & 15)) & 1;
      node = w[node + 1 + rank];
    }
    return 0;
  }

  /**
   * Box-filtered coverage of the aligned `2^level x 2^level` block containing texel `(x, y)`, read from the
   * aggregate hierarchical opacity (level 0 = `sample`). Levels are clamped to `maxLevel`.
   */
  coverage(x, y, level) {
    if (level <= 0) return this.sample(x, y);
    level = Math.min(level, this.maxLevel);
    x = Math.min(Math.max(x | 0, 0), this.width - 1);
    y = Math.min(Math.max(y | 0, 0), this.height - 1);
    const w = this.words;
    const m = (part1By1(x) | (part1By1(y) << 1)) >>> 0;
    let node = this.root;
    for (let lvl = this.levels; lvl >= 1; lvl--) {
      const header = w[node];
      const q = 2 * lvl + 2;
      if (level >= q) return (header >>> 16) / 65535;
      const nib = (m >>> (4 * lvl)) & 15;
      if (level === q - 1) {
        let s = 0;
        for (let j = 0; j < 4; j++) {
          const bitj = 1 << ((nib & 12) + j);
          if (!(header & bitj)) continue;
          const r = bitCount32(header & (bitj - 1) & 0xffff);
          if (lvl === 1) s += bitCount32((w[node + 1 + (r >> 1)] >>> ((r & 1) * 16)) & 0xffff) / 16;
          else s += (w[w[node + 1 + r]] >>> 16) / 65535;
        }
        return s * 0.25;
      }
      const bit = 1 << nib;
      if (!(header & bit)) return 0;
      const rank = bitCount32(header & (bit - 1) & 0xffff);
      if (lvl === 1) {
        const leaf = (w[node + 1 + (rank >> 1)] >>> ((rank & 1) * 16)) & 0xffff;
        if (level >= 2) return bitCount32(leaf) / 16;
        return bitCount32((leaf >>> (m & 12)) & 15) / 4;
      }
      node = w[node + 1 + rank];
    }
    return 0;
  }

  /** Uploads the words as an R32UI texture (1024 texels wide) and fills `uniforms.alphaMaskDagWords`. */
  getTexture() {
    if (this.texture) return this.texture;
    const width = Math.min(TEX_WIDTH, Math.max(1, this.words.length));
    const height = Math.ceil(this.words.length / width);
    const data = new Uint32Array(width * height);
    data.set(this.words);
    const tex = new THREE.DataTexture(data, width, height, THREE.RedIntegerFormat, THREE.UnsignedIntType);
    tex.internalFormat = "R32UI";
    tex.minFilter = THREE.NearestFilter;
    tex.magFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this.texture = tex;
    this.uniforms.alphaMaskDagWords.value = tex;
    return tex;
  }

  dispose() {
    this.texture?.dispose();
    this.texture = null;
    this.uniforms.alphaMaskDagWords.value = null;
  }
}

/**
 * Replaces a material's `alphaMap` + `alphaTest` with a DAG lookup. Up close (texel footprint <= 1) the value is
 * the exact stored bit; farther away it is the aggregate opacity (box-filtered coverage) of the footprint-sized
 * block. `mode` decides how that coverage is used:
 *   "dither"    (default) discard against an interleaved-gradient-noise threshold (stochastic, like `alphaHash`)
 *   "threshold" discard below 0.5 (like `alphaTest: 0.5`)
 *   "alpha"     multiply `diffuseColor.a` by the coverage, no discard (blending / `alphaToCoverage`)
 * The alphaMap's UV transform and `flipY` are inherited when present.
 * @param {THREE.Material} material
 * @param {AlphaMaskDag} dag
 * @param {{ mode?: "dither" | "threshold" | "alpha", lodBias?: number, flipY?: boolean }} [opts]
 */
export function patchAlphaMaskDagMaterial(material, dag, { mode = "dither", lodBias = 0, flipY } = {}) {
  if (material.userData.alphaMaskDag) throw new Error("patchAlphaMaskDagMaterial: material already patched");
  const apply = {
    dither: "if (amdA < (amdA >= 1.0 || amdA <= 0.0 ? 0.5 : fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))))) discard;",
    threshold: "if (amdA < 0.5) discard;",
    alpha: "diffuseColor.a *= amdA;",
  }[mode];
  if (!apply) throw new Error(`patchAlphaMaskDagMaterial: unknown mode "${mode}"`);
  dag.getTexture();
  const uvTransform = new THREE.Matrix3();
  const alphaMap = material.alphaMap;
  if (alphaMap) {
    alphaMap.updateMatrix();
    uvTransform.copy(alphaMap.matrix);
  }
  const uniforms = {
    alphaMaskDagWords: dag.uniforms.alphaMaskDagWords,
    alphaMaskDagInfo: dag.uniforms.alphaMaskDagInfo,
    alphaMaskDagFlipY: { value: (flipY ?? alphaMap?.flipY ?? true) ? 1 : 0 },
    alphaMaskDagUvTransform: { value: uvTransform },
    alphaMaskDagLodBias: { value: lodBias },
  };
  material.alphaMap = null;
  material.alphaTest = 0;
  material.alphaHash = false;
  material.userData.alphaMaskDag = { dag, uniforms };
  const prev = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey?.bind(material);
  material.onBeforeCompile = (sh, r) => {
    prev?.call(material, sh, r);
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", "#include <common>\nuniform mat3 alphaMaskDagUvTransform;\nout vec2 vAlphaMaskDagUv;")
      .replace("#include <uv_vertex>", "#include <uv_vertex>\nvAlphaMaskDagUv = (alphaMaskDagUvTransform * vec3(uv, 1.0)).xy;");
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>\nin vec2 vAlphaMaskDagUv;\nuniform float alphaMaskDagLodBias;\n${ALPHA_MASK_DAG_GLSL}`)
      .replace(
        "#include <alphamap_fragment>",
        `{
          float amdA = alphaMaskDagAlpha(vAlphaMaskDagUv, alphaMaskDagLodBias);
          ${apply}
        }`,
      );
  };
  material.customProgramCacheKey = () => (prevKey ? prevKey() : "") + "+amdag-" + mode;
  material.needsUpdate = true;
  return material;
}
