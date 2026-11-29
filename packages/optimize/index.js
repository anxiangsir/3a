// Offline asset compression & binary packing toolkit (`3a/optimize`).
// Node / Bun build-time toolkit pairing with 3a.js's zero-copy & streaming browser decoders:
// - WKC1 lossless meshopt collision encoder (`CollisionWorld` / `parseCollisionBinary`)
// - Perceptual camera-distance × screen-texel-density WebP texture compressor + `gltfpack` meshopt/quantization
// - 3AGP zero-copy multi-mesh geometry pack encoder (`GeometryPack`)
// - SSPK v1 streaming 2D asset pack encoder (`streamAssetPack` / `openAssetPack`)
// - Common-subtree-merged alpha-mask DAG encoder (`AlphaMaskDag` runtime decoder in 3a/3d)

export {
  WKC1_MAGIC,
  isCompactCollision,
  readRawCollision,
  writeRawCollision,
  encodeCollisionBinary,
  decodeCollisionBinary,
} from "./collision.js";

export { unmirrorNodes } from "./mirror.js";
export { neededSizes, compressTextures } from "./textures.js";

export {
  SSPK_MAGIC_BE,
  encodeAssetPack,
  decodeAssetPack,
  writeAssetPackFile,
} from "./sspk.js";

export {
  GEOPACK_MAGIC,
  encodeGeometryPack,
  parseGeometryPack,
} from "../action-3d/GeometryPack.js";

export {
  OPTIMIZE_MARK,
  OPTIMIZE_VERSION,
  DEFAULT_ARENA_BUDGET_MB,
  parseGlbJson,
  replaceGlbJson,
  decodeMeshoptGlb,
  ensureGltfpackBinary,
  optimizeGlbBytes,
  optimizeGlbFile,
  compactCollisionFile,
  minifyAnimJsonFile,
  discoverOptimizableFiles,
  runAssetOptimizer,
} from "./pipeline.js";

export {
  encodeAlphaMaskDag,
  serializeAlphaMaskDag,
  deserializeAlphaMaskDag,
  runLengthEncodedBytes,
  mortonEncode2D,
} from "./alphaMaskDag.js";

export {
  encodeParametricRgbvLightmap,
  decodeParametricRgbvTexel,
  optimizePointLightsClassical,
  packTrimmedFlipbookAtlas,
} from "./lightmapAndAtlas.js";
