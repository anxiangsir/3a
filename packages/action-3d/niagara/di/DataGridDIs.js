// DataGridDIs.js — Niagara grid / render-target data interfaces (UE 5.0): Grid2DCollection, Grid2DCollectionReader,
// Grid3DCollection, RenderTarget2D, RenderTargetVolume, RasterizationGrid3D. Resources are DxbcToJs textures
// (`{kind:'texture', dim, width, height, depth|layers, format, components, mips:[TypedArray]}`), written by the
// simulation-stage kernels through UAVs and read through SRVs.
//
// Core hooks (agreed with NiagaraCore, in addition to the DI contract in DataDIs.js):
//   inst.iterationSize() -> [x, y, z]     cells of a stage whose IterationSource is this DI (DispatchThreadIdBounds,
//                                         SimulationStageIterationInfo.y = x*y*z)
//   inst.preStage(stage, frame)           stage = {name, iterationSource, isIterationSource, isOutput}
//   inst.postStage(stage, frame)
//   inst.texture                          the current (readable) resource, e.g. for materials bound to
//                                         `inst.userParameterName` (RenderTargetUserParameter)
// Ping-pong (Grid2D/3D): an output stage writes a destination buffer (the other one of the pair) which becomes the
// current buffer after the stage (UE FGrid2DCollectionRWInstanceData_RenderThread::BeginSimulate/EndSimulate); when the
// grid is an output of a stage that does not iterate over it and ClearBeforeNonIterationStage (default true) is set,
// the destination is cleared first. Render targets and the rasterization grid are single buffers.

const num = (v) => (typeof v === "number" ? v : Number(v) || 0);

/** ENiagaraGpuBufferFormat / ETextureRenderTargetFormat -> DxbcToJs texture format + channels. */
function gridFormat(p) {
  // UNiagaraSettings::DefaultGridFormat = HalfFloat [INFERENCE: UE5.0 default]
  const f = p?.bOverrideFormat ? String(p.OverrideBufferFormat ?? "") : "HalfFloat";
  if (f.endsWith("::Float") || f === "Float") return "float";
  if (f.endsWith("UnsignedNormalizedByte")) return "unorm8";
  return "half";
}
function rtFormat(p) {
  // UNiagaraSettings::DefaultRenderTargetFormat = RTF_RGBA16f [INFERENCE: UE5.0 default]
  const f = p?.bOverrideFormat ? String(p.OverrideRenderTargetFormat ?? "") : "RTF_RGBA16f";
  const m = /RTF_(R|RG|RGBA)(8|16f|32f)/.exec(f) || [null, "RGBA", "16f"];
  const components = m[1].length;
  const format = m[2] === "8" ? "unorm8" : m[2] === "16f" ? "half" : "float";
  return { format, components };
}
const ARR = { half: Uint16Array, float: Float32Array, unorm8: Uint8Array, sint: Int32Array };

function makeTexture(dim, w, h, d, format, components) {
  const n = Math.max(1, w * h * d * components);
  const t = { kind: "texture", dim, width: Math.max(1, w), height: Math.max(1, h), format, components, mips: [new ARR[format](n)] };
  if (dim === "2darray") t.layers = Math.max(1, d);
  else if (dim === "3d") t.depth = Math.max(1, d);
  return t;
}

function eachBound(abiDI, handlers, bind, fallback) {
  for (const f of abiDI.fields || []) {
    if (!f.bound) continue;
    const h = handlers[f.name];
    if (h) h(f);
    else if (fallback) fallback(f);
    else bind.unhandled?.(f);
  }
}
const okOut = (call, j, i, v) => (call.outI[j][i] = v ? -1 : 0);

// ============================================================================================================
//  Grid2DCollection
// ============================================================================================================
export class Grid2DCollectionDI {
  static create(def, scope) {
    return new Grid2DCollectionDI(def, scope);
  }
  constructor(def) {
    const p = def?.props || {};
    // UE5.0 constructor defaults [INFERENCE]: NumCellsX/Y 3, NumCellsMaxAxis 3, NumAttributes 1, WorldBBoxSize 100x100,
    // SetResolutionMethod Independent, ClearBeforeNonIterationStage true.
    this.numAttributes = num(p.NumAttributes ?? 1);
    this.bbox = [num(p.WorldBBoxSize?.X ?? 100), num(p.WorldBBoxSize?.Y ?? 100)];
    this.clearBeforeNonIterationStage = p.ClearBeforeNonIterationStage ?? true;
    this.format = gridFormat(p);
    this.userParameterName = p.RenderTargetUserParameter?.Parameter?.Name ?? null;
    let nx = num(p.NumCellsX ?? 3);
    let ny = num(p.NumCellsY ?? 3);
    const method = String(p.SetResolutionMethod ?? "Independent");
    if (method.endsWith("MaxAxis")) {
      const maxAxis = num(p.NumCellsMaxAxis ?? 3);
      const cs = Math.max(this.bbox[0], this.bbox[1]) / maxAxis;
      nx = Math.max(1, Math.floor(this.bbox[0] / cs));
      ny = Math.max(1, Math.floor(this.bbox[1] / cs));
    } else if (method.endsWith("CellSize")) {
      const cs = num(p.CellSize ?? 1);
      nx = Math.max(1, Math.floor(this.bbox[0] / cs));
      ny = Math.max(1, Math.floor(this.bbox[1] / cs));
    }
    this.named = new Map(); // attribute name -> {offset, channels}
    this.namedChannels = 0;
    this.buffers = [null, null];
    this.cur = 0;
    this.dest = -1;
    this._setCells(nx, ny);
  }
  _setCells(nx, ny) {
    const changed = nx !== this.nx || ny !== this.ny;
    this.nx = nx;
    this.ny = ny;
    if (changed && nx > 0 && ny > 0) {
      // UE: CellSize from the X axis, bounding box re-derived so cells stay square.
      const cs = this.bbox[0] / nx;
      this.cellSize = [cs, cs];
      this.bbox = [nx * cs, ny * cs];
    }
    if (changed) this.buffers = [null, null];
  }
  get slices() {
    return this.numAttributes + this.namedChannels;
  }
  _buffer(i) {
    let b = this.buffers[i];
    if (!b || b.layers !== Math.max(1, this.slices) || b.width !== Math.max(1, this.nx) || b.height !== Math.max(1, this.ny)) {
      const nb = makeTexture("2darray", this.nx, this.ny, this.slices, this.format, 1);
      if (b && b.width === nb.width && b.height === nb.height) nb.mips[0].set(b.mips[0].subarray(0, Math.min(b.mips[0].length, nb.mips[0].length)));
      this.buffers[i] = b = nb;
    }
    return b;
  }
  get texture() {
    return this._buffer(this.cur);
  }
  iterationSize() {
    return [this.nx, this.ny, 1];
  }
  preStage(stage) {
    if (!stage?.isOutput) return;
    this.dest = 1 - this.cur;
    const d = this._buffer(this.dest);
    if (this.clearBeforeNonIterationStage && !stage.isIterationSource) d.mips[0].fill(0);
  }
  postStage(stage) {
    if (!stage?.isOutput || this.dest < 0) return;
    this.cur = this.dest;
    this.dest = -1;
  }
  /** Named attributes (function specifiers "Attribute"): slices after the NumAttributes indexed ones [INFERENCE: order of first use]. */
  _attributeOffsets(abiDI) {
    const names = abiDI.arrays?.AttributeNames ?? [];
    const chans = abiDI.arrays?.AttributeIndices ?? [];
    return names.map((nm, i) => {
      if (!nm || nm === "None") return -1;
      let e = this.named.get(nm);
      if (!e) {
        const c = chans[i] >= 1 && chans[i] <= 4 ? chans[i] : 1;
        e = { offset: this.numAttributes + this.namedChannels, channels: c };
        this.named.set(nm, e);
        this.namedChannels += c;
      }
      return e.offset;
    });
  }
  cpu(fnInfo) {
    if (fnInfo.name === "SetNumCells") {
      return (call) => {
        for (let i = 0; i < call.n; i++) {
          const x = call.inI[1][i];
          const y = call.inI[2][i];
          const ok = x >= 0 && y >= 0;
          okOut(call, 0, i, ok);
          if (ok) this._setCells(x, y);
        }
      };
    }
    if (fnInfo.name === "GetNumCells") {
      return (call) => {
        for (let i = 0; i < call.n; i++) {
          call.outI[0][i] = this.nx;
          call.outI[1][i] = this.ny;
        }
      };
    }
    if (fnInfo.name === "GetCellSize") {
      return (call) => {
        for (let i = 0; i < call.n; i++) {
          call.outF[0][i] = this.cellSize?.[0] ?? 0;
          call.outF[1][i] = this.cellSize?.[1] ?? 0;
        }
      };
    }
    return null;
  }
  gpu(abiDI, bind) {
    const offsets = this._attributeOffsets(abiDI);
    eachBound(abiDI, {
      NumAttributes: (f) => bind.setConst(f, new Int32Array([this.slices])),
      NumCells: (f) => bind.setConst(f, new Int32Array([this.nx, this.ny])),
      UnitToUV: (f) => bind.setConst(f, new Float32Array([1 / this.nx, 1 / this.ny])),
      CellSize: (f) => bind.setConst(f, new Float32Array(this.cellSize ?? [0, 0])),
      WorldBBoxSize: (f) => bind.setConst(f, new Float32Array(this.bbox)),
      Grid: (f) => bind.setResource(f, this._buffer(this.cur)),
      GridSampler: (f) => bind.setResource(f, { filter: "linear", mipFilter: "point", address: "clamp" }),
      OutputGrid: (f) => bind.setResource(f, this.dest >= 0 ? this._buffer(this.dest) : (this._dummy ??= makeTexture("2darray", 1, 1, 1, this.format, 1))),
      // P8 = int4[4] AttributeIndices: the shaders add it to the slice index of every named-attribute access.
      P8: (f) => {
        const a = new Int32Array(f.size / 4).fill(-1);
        offsets.forEach((o, i) => i < a.length && (a[i] = o));
        bind.setConst(f, a);
      },
    }, bind);
  }
}

/** Grid2DCollectionReader: the census has 1 GPU script using it with every field unbound; binds empty resources. */
export class Grid2DCollectionReaderDI extends Grid2DCollectionDI {
  static create(def, scope) {
    return new Grid2DCollectionReaderDI(def, scope);
  }
}

// ============================================================================================================
//  Grid3DCollection
// ============================================================================================================
export class Grid3DCollectionDI {
  static create(def, scope) {
    return new Grid3DCollectionDI(def, scope);
  }
  constructor(def) {
    const p = def?.props || {};
    // UE5.0 defaults [INFERENCE]: NumCells 3x3x3, NumAttributes 1, WorldBBoxSize 100^3.
    this.numAttributes = num(p.NumAttributes ?? 1);
    this.bbox = [num(p.WorldBBoxSize?.X ?? 100), num(p.WorldBBoxSize?.Y ?? 100), num(p.WorldBBoxSize?.Z ?? 100)];
    this.clearBeforeNonIterationStage = p.ClearBeforeNonIterationStage ?? true;
    this.format = gridFormat(p);
    this.cells = [num(p.NumCellsX ?? 3), num(p.NumCellsY ?? 3), num(p.NumCellsZ ?? 3)];
    this.buffers = [null, null];
    this.cur = 0;
    this.dest = -1;
  }
  _buffer(i) {
    const [x, y, z] = this.cells;
    // attributes tiled along X [INFERENCE: one attribute in the census]
    const w = Math.max(1, x * this.numAttributes);
    let b = this.buffers[i];
    if (!b || b.width !== w || b.height !== Math.max(1, y) || b.depth !== Math.max(1, z)) b = this.buffers[i] = makeTexture("3d", w, y, z, this.format, 1);
    return b;
  }
  get texture() {
    return this._buffer(this.cur);
  }
  iterationSize() {
    return [...this.cells];
  }
  preStage(stage) {
    if (!stage?.isOutput) return;
    this.dest = 1 - this.cur;
    const d = this._buffer(this.dest);
    if (this.clearBeforeNonIterationStage && !stage.isIterationSource) d.mips[0].fill(0);
  }
  postStage(stage) {
    if (!stage?.isOutput || this.dest < 0) return;
    this.cur = this.dest;
    this.dest = -1;
  }
  cpu(fnInfo) {
    if (fnInfo.name === "SetNumCells") {
      return (call) => {
        for (let i = 0; i < call.n; i++) {
          const c = [call.inI[1][i], call.inI[2][i], call.inI[3][i]];
          const ok = c[0] >= 0 && c[1] >= 0 && c[2] >= 0;
          okOut(call, 0, i, ok);
          if (ok && (c[0] !== this.cells[0] || c[1] !== this.cells[1] || c[2] !== this.cells[2])) {
            this.cells = c;
            this.buffers = [null, null];
          }
        }
      };
    }
    if (fnInfo.name === "GetNumCells") {
      return (call) => {
        for (let i = 0; i < call.n; i++) for (let c = 0; c < 3; c++) call.outI[c][i] = this.cells[c];
      };
    }
    return null;
  }
  gpu(abiDI, bind) {
    // Every Grid3DCollection field is positional in the ABI (R0..R21); the only bound one in the census (R17) is the
    // RWTexture3D<float> output grid. Classify by register class: u = destination, t = current, s = sampler.
    eachBound(abiDI, {}, bind, (f) => {
      const rc = f.regClass ?? f.reg;
      if (rc === "u") bind.setResource(f, this.dest >= 0 ? this._buffer(this.dest) : this._buffer(this.cur));
      else if (rc === "t") bind.setResource(f, this._buffer(this.cur));
      else if (rc === "s") bind.setResource(f, { filter: "linear", mipFilter: "point", address: "clamp" });
      else bind.unhandled?.(f);
    });
  }
}

// ============================================================================================================
//  RenderTarget2D / RenderTargetVolume
// ============================================================================================================
export class RenderTarget2DDI {
  static create(def, scope) {
    return new RenderTarget2DDI(def, scope);
  }
  constructor(def) {
    const p = def?.props || {};
    // UE5.0 default Size 128x128 [INFERENCE]; GMaxNiagaraRenderTargetSize 8192 clamp.
    this.size = [num(p.Size?.X ?? 128), num(p.Size?.Y ?? 128)];
    this.fmt = rtFormat(p);
    this.userParameterName = p.RenderTargetUserParameter?.Parameter?.Name ?? null;
    this._tex = null;
  }
  get texture() {
    const [w, h] = this.size;
    if (!this._tex || this._tex.width !== w || this._tex.height !== h) this._tex = makeTexture("2d", w, h, 1, this.fmt.format, this.fmt.components);
    return this._tex;
  }
  iterationSize() {
    return [this.size[0], this.size[1], 1];
  }
  cpu(fnInfo) {
    if (fnInfo.name === "SetRenderTargetSize") {
      return (call) => {
        for (let i = 0; i < call.n; i++) {
          const w = call.inI[1][i];
          const h = call.inI[2][i];
          const ok = w > 0 && h > 0;
          okOut(call, 0, i, ok);
          if (ok) this.size = [Math.min(w, 8192), Math.min(h, 8192)];
        }
      };
    }
    if (fnInfo.name === "GetRenderTargetSize") {
      return (call) => {
        for (let i = 0; i < call.n; i++) {
          call.outI[0][i] = this.size[0];
          call.outI[1][i] = this.size[1];
        }
      };
    }
    return null;
  }
  gpu(abiDI, bind) {
    const t = this.texture;
    eachBound(abiDI, {
      TextureSize: (f) => bind.setConst(f, new Int32Array(this.size)),
      RWOutput: (f) => bind.setResource(f, t),
      Input: (f) => bind.setResource(f, t),
      InputSampler: (f) => bind.setResource(f, { filter: "linear", mipFilter: "point", address: "clamp" }),
    }, bind);
  }
}

export class RenderTargetVolumeDI {
  static create(def, scope) {
    return new RenderTargetVolumeDI(def, scope);
  }
  constructor(def) {
    const p = def?.props || {};
    // UE5.0 default Size 64^3 [INFERENCE]
    this.size = [num(p.Size?.X ?? 64), num(p.Size?.Y ?? 64), num(p.Size?.Z ?? 64)];
    this.fmt = rtFormat(p);
    this.userParameterName = p.RenderTargetUserParameter?.Parameter?.Name ?? null;
    this._tex = null;
  }
  get texture() {
    const [w, h, d] = this.size;
    if (!this._tex || this._tex.width !== w || this._tex.height !== h || this._tex.depth !== d) {
      this._tex = makeTexture("3d", w, h, d, this.fmt.format, this.fmt.components);
    }
    return this._tex;
  }
  iterationSize() {
    return [...this.size];
  }
  cpu(fnInfo) {
    if (fnInfo.name !== "SetRenderTargetSize") return null;
    return (call) => {
      for (let i = 0; i < call.n; i++) {
        const s = [call.inI[1][i], call.inI[2][i], call.inI[3][i]];
        const ok = s[0] > 0 && s[1] > 0 && s[2] > 0;
        okOut(call, 0, i, ok);
        if (ok) this.size = s.map((v) => Math.min(v, 2048));
      }
    };
  }
  gpu(abiDI, bind) {
    const t = this.texture;
    eachBound(abiDI, {
      TextureSize: (f) => bind.setConst(f, new Int32Array(this.size)),
      RWOutput: (f) => bind.setResource(f, t),
      Input: (f) => bind.setResource(f, t),
      InputSampler: (f) => bind.setResource(f, { filter: "linear", mipFilter: "point", address: "clamp" }),
    }, bind);
  }
}

// ============================================================================================================
//  RasterizationGrid3D
// ============================================================================================================
export class RasterizationGrid3DDI {
  static create(def, scope) {
    return new RasterizationGrid3DDI(def, scope);
  }
  constructor(def) {
    const p = def?.props || {};
    // UE5.0 defaults [INFERENCE]: Precision 1, ResetValue 0, NumAttributes 1, NumCells 1^3.
    this.precision = Math.fround(num(p.Precision ?? 1));
    this.resetValue = num(p.ResetValue ?? 0) | 0;
    this.numAttributes = num(p.NumAttributes ?? 1);
    this.cells = [num(p.NumCellsX ?? 1), num(p.NumCellsY ?? 1), num(p.NumCellsZ ?? 1)];
    this._tex = null;
  }
  get texture() {
    const [x, y, z] = this.cells;
    const w = Math.max(1, x * this.numAttributes);
    if (!this._tex || this._tex.width !== w || this._tex.height !== Math.max(1, y) || this._tex.depth !== Math.max(1, z)) {
      this._tex = makeTexture("3d", w, y, z, "sint", 1);
      this._tex.mips[0].fill(this.resetValue);
    }
    return this._tex;
  }
  iterationSize() {
    return [...this.cells];
  }
  preStage(stage) {
    if (stage?.isOutput) this.texture.mips[0].fill(this.resetValue);
  }
  cpu(fnInfo) {
    if (fnInfo.name === "SetNumCells") {
      return (call) => {
        for (let i = 0; i < call.n; i++) {
          const c = [call.inI[1][i], call.inI[2][i], call.inI[3][i]];
          const ok = c[0] > 0 && c[1] > 0 && c[2] > 0;
          okOut(call, 0, i, ok);
          if (ok) this.cells = c;
        }
      };
    }
    if (fnInfo.name === "SetFloatResetValue") {
      // stored as the integer the grid holds: value * Precision, truncated [INFERENCE]
      return (call) => {
        for (let i = 0; i < call.n; i++) {
          this.resetValue = Math.trunc(Math.fround(call.inF[1][i] * this.precision)) | 0;
          okOut(call, 0, i, true);
        }
      };
    }
    return null;
  }
  gpu(abiDI, bind) {
    const t = this.texture;
    const per = new Float32Array(Math.max(1, this.numAttributes) * 4);
    for (let a = 0; a < this.numAttributes; a++) per[a * 4] = a * this.cells[0]; // tile offset in cells (tiles along X)
    eachBound(abiDI, {
      NumAttributes: (f) => bind.setConst(f, new Int32Array([this.numAttributes])),
      NumCells: (f) => bind.setConst(f, new Int32Array(this.cells)),
      UnitToUV: (f) => bind.setConst(f, new Float32Array(this.cells.map((c) => 1 / c))),
      Precision: (f) => bind.setConst(f, new Float32Array([this.precision])),
      IntGrid: (f) => bind.setResource(f, t),
      OutputIntGrid: (f) => bind.setResource(f, t),
      PerGridBuffer: (f) => bind.setResource(f, { kind: "buffer", format: "float", components: 4, data: per }),
    }, bind);
  }
}

export const GridDataInterfaces = {
  NiagaraDataInterfaceGrid2DCollection: Grid2DCollectionDI,
  NiagaraDataInterfaceGrid2DCollectionReader: Grid2DCollectionReaderDI,
  NiagaraDataInterfaceGrid3DCollection: Grid3DCollectionDI,
  NiagaraDataInterfaceRenderTarget2D: RenderTarget2DDI,
  NiagaraDataInterfaceRenderTargetVolume: RenderTargetVolumeDI,
  NiagaraDataInterfaceRasterizationGrid3D: RasterizationGrid3DDI,
};
