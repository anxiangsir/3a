// WorldGdf.js — emulation of UE5.0's sparse global distance field (GDF) for GPU CollisionQuery data interfaces.
//
// What the cooked shaders do (shaders/asm/7282F839….asm, every CollisionQuery GDF shader shares the code):
//   for clipmap i < NumGlobalSDFClipmaps (centre c_i, extent e_i = GlobalVolumeCenterAndExtent[i]):
//     skip unless the point is more than GlobalVolumeTexelSize * e_i inside the clipmap box
//     influence = 8 * GlobalVolumeTexelSize * e_i                      (4 voxels * 2 * e * texel size)
//     uv   = frac(frac(p * WorldToUVAddAndMul[i].w + WorldToUVAddAndMul[i].xyz))
//     page = PageTable.Load(int3(uv * S + (0, 0, i * S)))              S = GlobalDistanceFieldClipmapSizeInPages
//     if page != 0xFFFFFFFF:
//       coord = (frac(uv * S) * 7 + 0.5 + 8 * (page & 127, (page >> 7) & 127, (page >> 14) & 1023)) * InvPageAtlasSize
//       v = PageAtlas.SampleLevel(View.Resource[41] (trilinear clamp), coord, 0).x
//       if v < 1: distance = (2 v - 1) * influence; stop
//   (no page anywhere: distance = influence of the last clipmap tried); the gradient path samples ±0.5 texel.
//   $Globals offset 0 (MaxGlobalDFAOConeDistance) > 0 is the "global distance field valid" flag.
// So a page is 8³ texels covering 7 voxel intervals (texel k of page p sits at the page origin + k/7 of the page),
// distances are stored unorm8 as saturate(d / influence * 0.5 + 0.5).
//
// The emulator builds clipmaps from any signed-distance source (UE cm): {signedDistance(x, y, z, maxDist)} — e.g. the
// arena collision BVH (WorldBvh.js) — either at load time or offline (extract/tools/b1vfx_gdf_bake.mjs writes the
// page data, loadGdf() reads it). Defaults follow UE5.0 Lumen: 4 clipmaps, 128³ voxels (16³ pages), first clipmap
// extent 2500 cm doubling per clipmap (r.LumenScene.GlobalSDF.ClipmapExtent) [INFERENCE for the defaults]. Pages are
// allocated where some sample is within the influence range (|d| < influence) [INFERENCE: UE allocates near-surface
// pages only]. Clipmaps are centred on a fixed point (the arena play area) instead of UE's camera-following scroll;
// recentre() rebuilds them around a new point when the SDF source is available.

export const GDF_PAGE_TEXELS = 8;
export const GDF_PAGE_INTERVALS = 7;
export const GDF_INVALID_PAGE = 0xffffffff;
const ATLAS_PAGES_XY = 128;

export class GlobalDistanceField {
  constructor({ numClipmaps = 4, resolution = 128, firstExtent = 2500, center = [0, 0, 0], clipmaps = null } = {}) {
    this.numClipmaps = clipmaps ? clipmaps.length : numClipmaps;
    this.resolution = resolution;
    this.S = resolution / GDF_PAGE_TEXELS;
    this.texelSize = 1 / resolution;
    this.clipmaps = clipmaps || Array.from({ length: numClipmaps }, (_, i) => ({ extent: firstExtent * 2 ** i, center: snapCenter(center, firstExtent * 2 ** i, this.S) }));
    this.pageTable = new Uint32Array(this.S * this.S * this.S * this.numClipmaps).fill(GDF_INVALID_PAGE);
    this.pages = []; // Uint8Array(512) per page
    this.version = 0;
  }

  influence(i) {
    return 8 * this.texelSize * this.clipmaps[i].extent;
  }

  /** Fill every clipmap from a signed-distance source {signedDistance(x, y, z, maxDist)}. */
  build(sdf, { onProgress } = {}) {
    this.pageTable.fill(GDF_INVALID_PAGE);
    this.pages = [];
    const S = this.S;
    const samples = new Float32Array(512);
    for (let ci = 0; ci < this.numClipmaps; ci++) {
      const { center, extent } = this.clipmaps[ci];
      const range = this.influence(ci);
      const pageSize = (2 * extent) / S;
      const halfDiag = pageSize * Math.sqrt(3) * 0.5;
      for (let pz = 0; pz < S; pz++) {
        for (let py = 0; py < S; py++) {
          for (let px = 0; px < S; px++) {
            const ox = center[0] - extent + px * pageSize, oy = center[1] - extent + py * pageSize, oz = center[2] - extent + pz * pageSize;
            const dc = sdf.signedDistance(ox + pageSize / 2, oy + pageSize / 2, oz + pageSize / 2, range + halfDiag);
            if (Math.abs(dc) >= range + halfDiag) continue;
            let any = false;
            for (let k = 0, z = 0; z < 8; z++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++, k++) {
              const d = sdf.signedDistance(ox + (x / 7) * pageSize, oy + (y / 7) * pageSize, oz + (z / 7) * pageSize, range);
              samples[k] = d;
              if (Math.abs(d) < range) any = true;
            }
            if (!any) continue;
            const page = new Uint8Array(512);
            for (let k = 0; k < 512; k++) page[k] = encodeDistance(samples[k], range);
            this.pageTable[px + S * (py + S * (pz + ci * S))] = this.allocate(page);
          }
        }
        if (onProgress) onProgress(ci, pz);
      }
    }
    this.version++;
    this.textures = null;
    return this;
  }

  allocate(page) {
    const id = this.pages.length;
    this.pages.push(page);
    return (id & 127) | (((id >> 7) & 127) << 7) | ((id >> 14) << 14);
  }

  /** Rebuild around `center` (UE cm) from `sdf`. */
  recentre(center, sdf) {
    for (const c of this.clipmaps) c.center = snapCenter(center, c.extent, this.S);
    return this.build(sdf);
  }

  /** Page atlas / page table textures (DxbcToJs env format) + the trilinear clamp sampler of View.Resource[41]. */
  gpuResources() {
    if (this.textures) return this.textures;
    const n = Math.max(1, this.pages.length);
    const px = Math.min(n, ATLAS_PAGES_XY), py = Math.min(Math.ceil(n / ATLAS_PAGES_XY), ATLAS_PAGES_XY), pz = Math.ceil(n / (ATLAS_PAGES_XY * ATLAS_PAGES_XY));
    const W = px * 8, H = py * 8, D = pz * 8;
    const atlas = new Uint8Array(W * H * D).fill(255);
    this.pages.forEach((page, id) => {
      const ax = (id & 127) * 8, ay = ((id >> 7) & 127) * 8, az = (id >> 14) * 8;
      for (let z = 0, k = 0; z < 8; z++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++, k++) atlas[((az + z) * H + (ay + y)) * W + ax + x] = page[k];
    });
    this.textures = {
      atlasSize: [W, H, D],
      pageAtlas: { kind: "texture", dim: "3d", width: W, height: H, depth: D, format: "unorm8", components: 1, mips: [atlas] },
      pageTable: { kind: "texture", dim: "3d", width: this.S, height: this.S, depth: this.S * this.numClipmaps, format: "uint", components: 1, mips: [this.pageTable] },
      sampler: { filter: "linear", mipFilter: "point", address: "clamp" },
    };
    return this.textures;
  }

  /** Constant-buffer values of the GDF fields (typed arrays, field names as in the ABI). */
  shaderParameters() {
    const { atlasSize } = this.gpuResources();
    const cae = new Float32Array(24), uv = new Float32Array(24);
    this.clipmaps.forEach((c, i) => {
      cae.set([c.center[0], c.center[1], c.center[2], c.extent], i * 4);
      const mul = 1 / (2 * c.extent);
      uv.set([-(c.center[0] - c.extent) * mul, -(c.center[1] - c.extent) * mul, -(c.center[2] - c.extent) * mul, mul], i * 4);
    });
    return {
      GlobalVolumeCenterAndExtent: cae,
      GlobalVolumeWorldToUVAddAndMul: uv,
      GlobalDistanceFieldClipmapSizeInPages: Int32Array.of(this.S),
      GlobalDistanceFieldInvPageAtlasSize: Float32Array.of(1 / atlasSize[0], 1 / atlasSize[1], 1 / atlasSize[2]),
      GlobalVolumeTexelSize: Float32Array.of(this.texelSize),
      NumGlobalSDFClipmaps: Int32Array.of(this.numClipmaps),
      // only tested for > 0 by the shaders ("distance field valid") [INFERENCE: value = largest clipmap extent]
      MaxGlobalDFAOConeDistance: Float32Array.of(this.clipmaps[this.numClipmaps - 1].extent),
    };
  }

  /**
   * JS port of the shader's distance lookup (same arithmetic, trilinear filter of the unorm8 atlas), for tests and CPU
   * consumers. Returns {distance, clipmap} (clipmap -1: no page found; distance = influence of the last clipmap tried).
   */
  sample(x, y, z) {
    const t = this.gpuResources();
    const [W, H, D] = t.atlasSize;
    const atlas = t.pageAtlas.mips[0];
    const S = this.S;
    let distance = 0;
    for (let i = 0; i < this.numClipmaps; i++) {
      const { center: c, extent: e } = this.clipmaps[i];
      const border = Math.min(x - c[0] + e, c[0] + e - x, y - c[1] + e, c[1] + e - y, z - c[2] + e, c[2] + e - z);
      const range = 8 * this.texelSize * e;
      if (border > this.texelSize * e) {
        const mul = 1 / (2 * e);
        const u = frac(frac(x * mul - (c[0] - e) * mul)), v = frac(frac(y * mul - (c[1] - e) * mul)), w = frac(frac(z * mul - (c[2] - e) * mul));
        const page = this.pageTable[Math.trunc(u * S) + S * (Math.trunc(v * S) + S * (Math.trunc(w * S) + i * S))];
        if (page !== GDF_INVALID_PAGE) {
          const ax = (frac(u * S) * 7 + 0.5 + (page & 127) * 8) / W;
          const ay = (frac(v * S) * 7 + 0.5 + ((page >> 7) & 127) * 8) / H;
          const az = (frac(w * S) * 7 + 0.5 + ((page >>> 14) & 1023) * 8) / D;
          const s = trilinear(atlas, W, H, D, ax, ay, az);
          if (s < 1) return { distance: (s * 2 - 1) * range, clipmap: i };
        }
      }
      distance = range;
    }
    return { distance, clipmap: -1 };
  }

  /** Serialise (format below) / see loadGdf(). */
  serialize() {
    const head = { magic: "B1GDF1", resolution: this.resolution, clipmaps: this.clipmaps, pages: this.pages.length };
    const json = new TextEncoder().encode(JSON.stringify(head));
    const tableAt = (4 + json.length + 3) & ~3;
    const tbl = new Uint8Array(this.pageTable.buffer, this.pageTable.byteOffset, this.pageTable.byteLength);
    const res = new Uint8Array(tableAt + tbl.length + this.pages.length * 512);
    new DataView(res.buffer).setUint32(0, json.length, true);
    res.set(json, 4);
    res.set(tbl, tableAt);
    let o = tableAt + tbl.length;
    for (const p of this.pages) { res.set(p, o); o += 512; }
    return res;
  }
}

/**
 * Load serialize() output: u32 jsonLength | JSON {magic, resolution, clipmaps[{center, extent}], pages} | pad to 4 |
 * pageTable u32[S³ · clipmaps] | pages × 512 B (unorm8 distances, x fastest).
 */
export function loadGdf(buffer) {
  // plain Uint8Array view: Node Buffer#slice would not copy
  const bytes = buffer instanceof Uint8Array ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength) : new Uint8Array(buffer);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = dv.getUint32(0, true);
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + n)));
  if (head.magic !== "B1GDF1") throw new Error("not a B1GDF1 file");
  const gdf = new GlobalDistanceField({ resolution: head.resolution, clipmaps: head.clipmaps });
  let o = (4 + n + 3) & ~3;
  const tl = gdf.pageTable.length * 4;
  gdf.pageTable.set(new Uint32Array(bytes.slice(o, o + tl).buffer));
  o += tl;
  for (let i = 0; i < head.pages; i++, o += 512) gdf.pages.push(bytes.slice(o, o + 512));
  return gdf;
}

export function encodeDistance(d, range) {
  const v = Math.min(Math.max(d / range * 0.5 + 0.5, 0), 1);
  return Math.round(v * 255);
}

function snapCenter(c, extent, S) {
  const page = (2 * extent) / S;
  return c.map((v) => Math.round(v / page) * page);
}

function frac(x) {
  return x - Math.floor(x);
}

function trilinear(data, W, H, D, u, v, w) {
  const x = u * W - 0.5, y = v * H - 0.5, z = w * D - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
  const fx = x - x0, fy = y - y0, fz = z - z0;
  const at = (i, j, k) => {
    i = Math.min(Math.max(i, 0), W - 1); j = Math.min(Math.max(j, 0), H - 1); k = Math.min(Math.max(k, 0), D - 1);
    return data[(k * H + j) * W + i] / 255;
  };
  let r = 0;
  for (let k = 0; k < 2; k++) for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++)
    r += at(x0 + i, y0 + j, z0 + k) * (i ? fx : 1 - fx) * (j ? fy : 1 - fy) * (k ? fz : 1 - fz);
  return r;
}
