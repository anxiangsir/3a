/**
 * NiagaraRenderAssets.js — lazy loader for the extracted VFX assets (wukong-all extract/artifacts/vfx2):
 *   materials/recipes/<key>.json, materials/textures.json + tex/*.webp, meshes/index.json + glb/*.glb,
 *   vat/vat.json + baked point clouds (*.bin, RGBA16F) + raw VAT textures (vat/tex/*.bin).
 *
 * Every request is cached by key; textures resolve to a THREE.Texture immediately (a 1×1 placeholder whose
 * image is swapped in when the WebP arrives), so materials can be built before the pixels exist.
 *
 * Two layouts: `baseUrl` = the unpacked artifact directory (paths above), or `source` = a pack source
 * (NiagaraPack.js contract): recipes through `source.recipe(key)`, shared files through `source.url(rel)` with
 * rel = "tex/textures.json", "tex/<file>.webp", "meshes/index.json", "meshes/glb/<file>", "vat/vat.json", "vat/<file>".
 * `await assets.whenIdle()` resolves once every texture requested so far has arrived (preloading).
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/** UE package key "/Game/A/B" → recipe file name "Game__A__B.json". */
export function recipeFileName(key) {
  return key.replace(/^\/+/, "").split("/").join("__") + ".json";
}

const WHITE = new Uint8Array([255, 255, 255, 255]);
const FLAT_NORMAL = new Uint8Array([128, 128, 255, 255]);
const BLACK = new Uint8Array([0, 0, 0, 255]);

function solidTexture(px, srgb) {
  const t = new THREE.DataTexture(px, 1, 1, THREE.RGBAFormat);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

const ADDRESS = { TA_Wrap: THREE.RepeatWrapping, TA_Clamp: THREE.ClampToEdgeWrapping, TA_Mirror: THREE.MirroredRepeatWrapping };

export class NiagaraAssets {
  /**
   * @param {object} o
   * @param {string} o.baseUrl URL of the vfx2 artifact directory (holding materials/, meshes/, vat/)
   * @param {(url:string)=>Promise<Response>} [o.fetch]
   * @param {number} [o.anisotropy]
   */
  constructor({ baseUrl, source = null, fetch: fetchFn, anisotropy = 4 } = {}) {
    this.base = (baseUrl ?? "").replace(/\/?$/, "/");
    this.source = source;
    this._loading = new Set();
    this.fetchFn = fetchFn ?? ((u) => fetch(u));
    this.anisotropy = anisotropy;
    this._json = new Map();
    this._recipes = new Map();
    this._textures = new Map();
    this._meshes = new Map();
    this._vatBins = new Map();
    this._textureInfo = null;
    this.white = solidTexture(WHITE, false);
    this.black = solidTexture(BLACK, false);
    this.flatNormal = solidTexture(FLAT_NORMAL, false);
    this.gltf = new GLTFLoader();
    this.pending = 0;
    this.failed = [];
  }

  /** URL of an artifact-relative path ("materials/tex/x.webp", "meshes/index.json", "vat/vat.json", …). */
  url(rel) {
    if (!this.source) return this.base + rel;
    if (rel === "materials/textures.json") return this.source.url("tex/textures.json");
    return this.source.url(rel.startsWith("materials/") ? rel.slice(10) : rel);
  }

  /** Resolves when every texture requested so far has loaded (or failed). */
  async whenIdle() {
    while (this._loading.size) await Promise.all([...this._loading]);
  }

  json(rel) {
    let p = this._json.get(rel);
    if (!p) {
      p = this.fetchFn(this.url(rel)).then((r) => {
        if (!r.ok) throw new Error(`${rel}: HTTP ${r.status}`);
        return r.json();
      });
      this._json.set(rel, p);
    }
    return p;
  }

  /** Material recipe by UE key (null when the file does not exist). */
  recipe(key) {
    let p = this._recipes.get(key);
    if (!p) {
      p = this.source ? Promise.resolve(this.source.recipe(key)).catch(() => null) : this.json("materials/recipes/" + recipeFileName(key)).catch(() => null);
      this._recipes.set(key, p);
    }
    return p;
  }

  /** textures.json `textures` map (key → info). */
  async textureInfos() {
    if (!this._textureInfo) this._textureInfo = this.json("materials/textures.json").then((d) => d.textures ?? {});
    return this._textureInfo;
  }

  /**
   * Texture for a recipe texture entry ({texture, file}); `info` (textures.json) decides colour space and
   * address modes. Returns { texture, info } synchronously-usable (placeholder until loaded).
   */
  texture(entry, info, kind = "color") {
    const file = entry?.file;
    if (!file) return kind === "normal" ? this.flatNormal : this.white;
    const cacheKey = file;
    let t = this._textures.get(cacheKey);
    if (t) return t;
    t = new THREE.Texture();
    t.colorSpace = info ? (info.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace) : (kind === "normal" ? THREE.NoColorSpace : THREE.SRGBColorSpace);
    if (kind === "normal" || info?.normalMap?.detected) t.colorSpace = THREE.NoColorSpace;
    t.wrapS = ADDRESS[info?.addressX] ?? THREE.RepeatWrapping;
    t.wrapT = ADDRESS[info?.addressY] ?? THREE.RepeatWrapping;
    t.anisotropy = this.anisotropy;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.flipY = false; // UE UV origin is top-left, same as image row 0
    // version stays 0 until the image arrives: three binds no texture meanwhile (no upload, no warning)
    this._textures.set(cacheKey, t);
    this.pending++;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    const done = new Promise((ok) => {
      img.onload = () => { t.image = img; t.needsUpdate = true; this.pending--; ok(); };
      img.onerror = () => { this.pending--; this.failed.push(file); ok(); };
    });
    this._loading.add(done);
    done.then(() => this._loading.delete(done));
    img.src = this.url("materials/" + file);
    return t;
  }

  /** meshes/index.json `meshes` map. */
  async meshIndex() { return (await this.json("meshes/index.json")).meshes ?? {}; }

  /**
   * Static mesh by UE key → { info, sections: [{geometry, materialIndex, section}] } (glTF axes: three.js
   * metres; positions (ueX, ueZ, ueY)/100; COLOR_0 raw /255).
   */
  mesh(key) {
    let p = this._meshes.get(key);
    if (!p) {
      p = this.meshIndex().then(async (idx) => {
        const info = idx[key];
        if (!info || !info.file) return null;
        const gltf = await this.gltf.loadAsync(this.url("meshes/" + info.file));
        const sections = [];
        gltf.scene.traverse((o) => {
          if (!o.isMesh) return;
          const g = o.geometry;
          // GLTFLoader copies primitive extras {section, materialIndex} to geometry.userData
          const ex = g.userData ?? {};
          sections.push({ geometry: g, materialIndex: ex.materialIndex ?? sections.length, section: ex.section ?? sections.length });
        });
        return { info, sections };
      }).catch((e) => { console.warn("[niagara] mesh", key, e); return null; });
      this._meshes.set(key, p);
    }
    return p;
  }

  /** vat/vat.json. */
  async vatIndex() { return this.json("vat/vat.json"); }

  /** Raw little-endian file under vat/ as a Uint16Array (RGBA16F halves). */
  vatBin(rel) {
    let p = this._vatBins.get(rel);
    if (!p) {
      p = this.fetchFn(this.url("vat/" + rel)).then((r) => {
        if (!r.ok) throw new Error(`${rel}: HTTP ${r.status}`);
        return r.arrayBuffer();
      }).then((b) => new Uint16Array(b));
      this._vatBins.set(rel, p);
    }
    return p;
  }

  dispose() {
    for (const t of this._textures.values()) t.dispose();
    this._textures.clear();
    this.white.dispose(); this.black.dispose(); this.flatNormal.dispose();
  }
}
