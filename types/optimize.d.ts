export const WKC1_MAGIC: number;
export function isCompactCollision(bytes: Uint8Array): boolean;
export function readRawCollision(bytes: Uint8Array): { pos: Float32Array; idx: Uint32Array };
export function writeRawCollision(mesh: { pos: Float32Array; idx: Uint32Array }): Uint8Array;
export function encodeCollisionBinary(
  mesh: { pos: Float32Array; idx: Uint32Array },
  meshoptEncoder?: any
): Promise<Uint8Array>;
export function decodeCollisionBinary(
  bytes: Uint8Array,
  decoder: any
): { pos: Float32Array; idx: Uint32Array };

export function unmirrorNodes(doc: any): number;

export interface TextureRegion {
  a: [number, number, number];
  b: [number, number, number];
  radius: number;
}

export function neededSizes(
  doc: any,
  opts?: { region?: TextureRegion | null; nearDistance?: number }
): { need: Map<any, number>; near: Set<any> };

export function compressTextures(
  doc: any,
  opts?: {
    region?: TextureRegion | null;
    nearDistance?: number;
    budget?: number;
    quality?: { base?: number; normal?: number; attrib?: number };
  }
): Promise<{
  images: number;
  bytesIn: number;
  bytesOut: number;
  resized: number;
  sizes: Record<string, number>;
  byRole: Record<string, { n: number; in: number; out: number }>;
  near: { n: number; in: number; out: number };
}>;

export const SSPK_MAGIC_BE: number;
export function encodeAssetPack(entries: Array<{ path: string; data: Uint8Array }>): Uint8Array;
export function decodeAssetPack(bytes: Uint8Array): Map<string, Uint8Array>;
export function writeAssetPackFile(
  outFile: string,
  rootDir: string,
  relativePaths: string[]
): Promise<{ bytes: number; count: number; missing: string[]; sha1: string | null }>;

export { GEOPACK_MAGIC, encodeGeometryPack, parseGeometryPack } from "./action-3d.js";

export const OPTIMIZE_MARK: string;
export const OPTIMIZE_VERSION: number;
export const DEFAULT_ARENA_BUDGET_MB: number;

export function parseGlbJson(bytes: Uint8Array): { json: any; len: number };
export function replaceGlbJson(bytes: Uint8Array, json: any): Uint8Array;
export function decodeMeshoptGlb(bytes: Uint8Array, decoder?: any): Promise<Uint8Array>;
export function ensureGltfpackBinary(): Promise<string>;
export function optimizeGlbBytes(
  bytes: Uint8Array,
  opts?: {
    label?: string;
    textureOpts?: any;
    arenaBudgetBytes?: number;
    useGltfpack?: boolean;
    gltfpackArgs?: string[];
  }
): Promise<{
  out: Uint8Array;
  before: number;
  after: number;
  mirrored: number;
  alphaFixed: number;
  tex: any;
  pack: string | null;
}>;
export function optimizeGlbFile(
  file: string,
  opts?: {
    force?: boolean;
    rebuild?: boolean;
    rawRoot?: string | null;
    assetsRoot?: string | null;
    arenaBudgetBytes?: number;
    useGltfpack?: boolean;
  }
): Promise<any>;
export function compactCollisionFile(
  file: string,
  opts?: { force?: boolean }
): Promise<{ skipped?: boolean; before: number; after: number; vertices?: [number, number]; triangles?: number }>;
export function minifyAnimJsonFile(
  file: string
): Promise<{ skipped?: boolean; before: number; after: number }>;
export function discoverOptimizableFiles(targetPath: string): string[];
export function runAssetOptimizer(
  targets?: string[],
  opts?: {
    cwd?: string;
    force?: boolean;
    rebuild?: boolean;
    arenaBudgetMb?: number | "inf";
    useGltfpack?: boolean;
    silent?: boolean;
  }
): Promise<{ files: any[]; totalBefore: number; totalAfter: number }>;

// A4 Common Subtree Merging Compressed Opacity Micromaps (Chernaik et al., HPG 2026) for 1-bit alpha masks.
export interface AlphaMaskDagEncoding {
  words: Uint32Array;
  root: number;
  levels: number;
  width: number;
  height: number;
  side: number;
}
export function encodeAlphaMaskDag(
  alpha: ArrayLike<number>,
  width: number,
  height: number,
  opts?: { threshold?: number; stride?: number; offset?: number }
): AlphaMaskDagEncoding & {
  stats: { opaqueTexels: number; nodesLogical: number; nodesUnique: number; bytes: number; bitsPerTexel: number; rawBits: number; ratioVsRaw: number };
};
export function serializeAlphaMaskDag(dag: AlphaMaskDagEncoding): Uint8Array;
export function deserializeAlphaMaskDag(bytes: Uint8Array | ArrayBuffer): AlphaMaskDagEncoding;
export function runLengthEncodedBytes(
  alpha: ArrayLike<number>,
  width: number,
  height: number,
  opts?: { threshold?: number; stride?: number; offset?: number }
): number;
export function mortonEncode2D(x: number, y: number): number;

export function encodeParametricRgbvLightmap(
  lightGroupMaps: [Float32Array, Float32Array, Float32Array],
  width: number,
  height: number,
): {
  width: number;
  height: number;
  vBytes: Uint8Array;
  maxLuma: number[];
  polyCoeffs: number[][];
  psnrDb: number;
  compressionRatio: number;
};

export function decodeParametricRgbvTexel(
  vBytes: Uint8Array,
  pixelIndex: number,
  maxLuma: number[],
  polyCoeffs: number[][],
  weights?: [number, number, number],
): [number, number, number];

export function optimizePointLightsClassical(
  lights: Array<{ position: [number, number, number]; color?: [number, number, number]; intensity?: number; distance?: number }>,
  surfaceSamples: Array<{ p: [number, number, number]; n: [number, number, number] }>,
  opts?: { targetCount?: number },
): {
  originalCount: number;
  optimizedCount?: number;
  relativeRmse: number;
  lights: Array<{ position: [number, number, number]; color: [number, number, number]; intensity: number; distance: number }>;
};

export function packTrimmedFlipbookAtlas(
  rgba: Uint8Array | Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  opts?: { cols?: number; rows?: number; padding?: number; alphaThreshold?: number; lumaThreshold?: number },
): {
  width: number;
  height: number;
  cols: number;
  rows: number;
  cellSize: [number, number];
  data: Uint8Array;
  frames: Array<{
    cellX: number;
    cellY: number;
    minX: number;
    minY: number;
    w: number;
    h: number;
    quadOffset: [number, number];
    quadScale: [number, number];
  }>;
  vramSavingsRatio: number;
};
