// DIDataLibrary — loads the assets the Niagara data interfaces sample (vector fields, DI textures, mesh bounds)
// from the didata export (wukong-all/extract/artifacts/vfx2/didata, written by extract/B1VfxData `vfxdidata`
// and extract/tools/b1vfxdata_census.mjs; schema `b1vfx-didata/1`, see DiDataCommand.cs).
//
//   const lib = new DIDataLibrary({ baseUrl: "assets/vfx2/didata/" });         // browser: fetch
//   const lib = new DIDataLibrary({ readFile: (rel) => fs.promises.readFile(path.join(dir, rel)) });  // node
//   await lib.preloadForSystem(rawSystemJson);   // or lib.preload({ vectorFields: [...keys], textures: [...keys] })
//   lib.vectorField(key) / lib.texture(key) / lib.meshBounds(key)   (sync; null = unknown or not loaded)
//
// The integrator hands it to the DIs as `scope.library.diData` (or `scope.world.diData`).
// Keys are UE package paths ("/Game/X", "/Niagara/X"), i.e. raw DI `props.Field.path` / `props.Texture.path`.
//
// vectorField(key) -> { key, size: [x,y,z], boundsMin: [3], boundsMax: [3], allowCPUAccess, intensity,
//                       voxels: Float32Array (RGBA per voxel, x fastest; exact half -> float, = UE CPUData),
//                       texture: DxbcToJs 3d texture res (format 'half', 4 channels; the PF_FloatRGBA volume UE uploads) }
// texture(key)     -> { key, width, height, format (cooked PF_*), srgb, filter, addressX, addressY, lodGroup,
//                       res: DxbcToJs 2d texture res (RGBA16F -> 'half'; 8-bit -> 'float' after the sRGB->linear decode
//                       an sRGB SRV performs, or 'unorm8' when linear), sampler: DxbcToJs sampler from Filter/Address,
//                       mips: [{width, height, data}] (data in the res format) }
// meshBounds(key)  -> { min: [3], max: [3] } (UStaticMesh render bounds, cm, UE axes)

import { f16ToF32, f32ToF16 } from "../DxbcToJs.js";

export class DIDataLibrary {
  constructor({ baseUrl = null, readFile = null } = {}) {
    this.baseUrl = baseUrl;
    this.readFile = readFile;
    this.index = null;
    this._vf = new Map();
    this._tex = new Map();
    this._pending = new Map();
  }

  async _read(rel, kind) {
    if (this.readFile) {
      const b = await this.readFile(rel);
      if (kind === "json") return JSON.parse(typeof b === "string" ? b : new TextDecoder().decode(b));
      return b instanceof ArrayBuffer ? b : b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    }
    const r = await fetch((this.baseUrl || "") + rel);
    if (!r.ok) throw new Error(`DIDataLibrary: ${rel}: HTTP ${r.status}`);
    return kind === "json" ? r.json() : r.arrayBuffer();
  }

  async loadIndex() {
    if (!this.index) this.index = await this._read("index.json", "json");
    return this.index;
  }

  /** Asset keys a raw system (raw/<stem>.json) needs. */
  static requiredAssets(raw) {
    const vectorFields = new Set();
    const textures = new Set();
    for (const di of Object.values(raw?.dataInterfaces || {})) {
      const p = di.props || {};
      if (di.class === "NiagaraDataInterfaceVectorField" && p.Field?.path) vectorFields.add(p.Field.path);
      if (di.class === "NiagaraDataInterfaceTexture" && p.Texture?.path) textures.add(p.Texture.path);
    }
    return { vectorFields: [...vectorFields], textures: [...textures] };
  }

  async preloadForSystem(raw) {
    return this.preload(DIDataLibrary.requiredAssets(raw));
  }

  async preload({ vectorFields = [], textures = [] } = {}) {
    await this.loadIndex();
    const jobs = [];
    for (const k of vectorFields) jobs.push(this._load("vf", k));
    for (const k of textures) jobs.push(this._load("tex", k));
    await Promise.all(jobs);
  }

  _load(kind, key) {
    const map = kind === "vf" ? this._vf : this._tex;
    if (map.has(key)) return Promise.resolve(map.get(key));
    const pk = kind + ":" + key;
    if (this._pending.has(pk)) return this._pending.get(pk);
    const rec = kind === "vf" ? this.index.vectorFields?.[key] : this.index.textures?.[key];
    if (!rec) {
      map.set(key, null);
      return Promise.resolve(null);
    }
    const p = this._read(rec.file, "bin").then((buf) => {
      const v = kind === "vf" ? buildVectorField(key, rec, buf) : buildTexture(key, rec, buf);
      map.set(key, v);
      this._pending.delete(pk);
      return v;
    });
    this._pending.set(pk, p);
    return p;
  }

  vectorField(key) {
    return key ? this._vf.get(key) ?? null : null;
  }
  texture(key) {
    return key ? this._tex.get(key) ?? null : null;
  }
  meshBounds(key) {
    const b = this.index?.meshBounds?.[key];
    return b && !b.missing ? { min: b.min, max: b.max } : null;
  }

  /** Test doubles / procedural assets. voxels: Float32Array RGBA (4 per voxel). */
  addVectorField(key, { size, boundsMin, boundsMax, voxels, allowCPUAccess = true, intensity = 1 }) {
    const half = new Uint16Array(voxels.length);
    for (let i = 0; i < voxels.length; i++) half[i] = f32ToF16(voxels[i]);
    const rec = { size, boundsMin, boundsMax, allowCPUAccess, intensity };
    const vf = buildVectorField(key, rec, half.buffer);
    this._vf.set(key, vf);
    return vf;
  }
  addTexture(key, tex) {
    this._tex.set(key, tex);
    return tex;
  }
}

function buildVectorField(key, rec, buf) {
  const half = new Uint16Array(buf);
  const [sx, sy, sz] = rec.size;
  const voxels = new Float32Array(half.length);
  for (let i = 0; i < half.length; i++) voxels[i] = f16ToF32(half[i]);
  return {
    key,
    size: [sx, sy, sz],
    boundsMin: rec.boundsMin,
    boundsMax: rec.boundsMax,
    allowCPUAccess: rec.allowCPUAccess !== false,
    intensity: rec.intensity ?? 1,
    voxels,
    texture: { kind: "texture", dim: "3d", width: sx, height: sy, depth: sz, format: "half", components: 4, mips: [half] },
  };
}

// sRGB -> linear (D3D11 sRGB SRV conversion, exact formula).
const SRGB_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_LUT[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
const SRGB_CAPABLE = new Set(["PF_DXT1", "PF_DXT3", "PF_DXT5", "PF_BC7", "PF_B8G8R8A8", "PF_R8G8B8A8"]);

/** UE TEXTUREGROUP default filters (BaseDeviceProfiles) [INFERENCE: recalled; aniso treated as linear]. */
function samplerFor(rec, mipCount) {
  let filter = "linear";
  let mipFilter = "point";
  if (rec.filter === "TF_Nearest") filter = "point";
  else if (rec.filter === "TF_Trilinear") mipFilter = "linear";
  else if (rec.lodGroup === "TEXTUREGROUP_Pixels2D") filter = "point";
  const addr = (a) => (a === "TA_Clamp" ? "clamp" : a === "TA_Mirror" ? "mirror" : "wrap");
  return { filter, mipFilter, address: [addr(rec.addressX), addr(rec.addressY), "wrap"], maxLod: Math.max(0, mipCount - 1) };
}

function buildTexture(key, rec, buf) {
  const stored = rec.stored || "RGBA16F";
  const srgb = !!rec.srgb && SRGB_CAPABLE.has(rec.format);
  const mips = [];
  let format;
  for (const m of rec.mips) {
    if (m.missing) break;
    let data;
    if (stored === "RGBA16F") {
      format = "half";
      data = new Uint16Array(buf, m.offset, m.bytes / 2);
    } else if (stored === "RGBA8" || stored === "BGRA8") {
      const src = new Uint8Array(buf, m.offset, m.bytes);
      const swap = stored === "BGRA8";
      if (srgb) {
        format = "float";
        data = new Float32Array(src.length);
        for (let i = 0; i < src.length; i += 4) {
          data[i] = SRGB_LUT[src[swap ? i + 2 : i]];
          data[i + 1] = SRGB_LUT[src[i + 1]];
          data[i + 2] = SRGB_LUT[src[swap ? i : i + 2]];
          data[i + 3] = src[i + 3] / 255;
        }
      } else {
        format = "unorm8";
        data = new Uint8Array(src);
        if (swap) for (let i = 0; i < data.length; i += 4) [data[i], data[i + 2]] = [data[i + 2], data[i]];
      }
    } else if (stored === "RGBA32F") {
      format = "float";
      data = new Float32Array(buf, m.offset, m.bytes / 4);
    } else throw new Error(`DIDataLibrary: texture ${key}: stored layout ${stored} not handled`);
    mips.push({ width: m.width, height: m.height, data });
  }
  return {
    key,
    width: rec.width,
    height: rec.height,
    format: rec.format,
    srgb,
    filter: rec.filter,
    addressX: rec.addressX,
    addressY: rec.addressY,
    lodGroup: rec.lodGroup,
    mips,
    res: { kind: "texture", dim: "2d", width: mips[0].width, height: mips[0].height, format, components: 4, mips: mips.map((m) => m.data) },
    sampler: samplerFor(rec, mips.length),
  };
}
