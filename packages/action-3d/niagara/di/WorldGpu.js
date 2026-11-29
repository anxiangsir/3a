// WorldGpu.js — small helpers shared by the world DIs for binding GPU (DxbcToJs env) resources.

/** Constant DI parameter: `value` is a typed array whose bytes are written at field.buffer/offset (size clipped). */
export function setConstField(bind, field, value) {
  bind.setConst(field, value);
}

/** Resource DI parameter (field.reg t|u|s + base). */
export function setResourceField(bind, field, res) {
  bind.setResource(field, res);
}

export function uintBuffer(data, components = 1) {
  return { kind: "buffer", format: "uint", components, data: data instanceof Uint32Array ? data : Uint32Array.from(data) };
}

export function floatBuffer(data, components = 1) {
  return { kind: "buffer", format: "float", components, data: data instanceof Float32Array ? data : Float32Array.from(data) };
}

const ARRAYS = { uint: Uint32Array, sint: Int32Array, float: Float32Array, uint8: Uint8Array, unorm8: Uint8Array };

/** A one-element zero buffer (UE binds dummy buffers for absent data). */
export function emptyBuffer(format, components = 1) {
  return { kind: "buffer", format, components, data: new ARRAYS[format](components) };
}

/** Bind a resource-table entry (View / SceneTexturesStruct members) through the same setResource path. */
export function setResourceTableEntry(bind, entry, res) {
  bind.setResource({ kind: "R", name: entry.name, reg: entry.reg, regClass: entry.reg, base: entry.slot, count: 1, bound: true }, res);
}
