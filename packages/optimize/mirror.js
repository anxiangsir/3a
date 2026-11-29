// Bakes negative-determinant (mirrored) node scales into dedicated mesh copies with reversed triangle winding
// and positive scales. `gltfpack` folds nodes sharing a mesh into `EXT_mesh_gpu_instancing`, and Three.js picks
// `InstancedMesh` face winding from the object matrix rather than per instance — baking prevents inside-out faces.

/**
 * Normalizes all negative-determinant scaled mesh nodes in a `@gltf-transform/core` `Document`.
 * @returns {number} Number of mirrored nodes baked.
 */
export function unmirrorNodes(doc) {
  const copies = new Map(); // mesh -> Map<signKey, mirroredMesh>
  let changed = 0;
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    const s = node.getScale();
    if (!mesh || s[0] * s[1] * s[2] >= 0) continue;
    const inst = node.getExtension("EXT_mesh_gpu_instancing");
    const D = s.map((v) => (v < 0 ? -1 : 1));
    const key = D.join(",");
    if (inst) conjugateInstances(inst, D);
    let byKey = copies.get(mesh);
    if (!byKey) copies.set(mesh, (byKey = new Map()));
    if (!byKey.has(key)) byKey.set(key, mirrorMesh(doc, mesh, D));
    node.setMesh(byKey.get(key)).setScale(s.map(Math.abs));
    changed++;
  }
  for (const mesh of copies.keys()) {
    if (!mesh.listParents().some((p) => p.propertyType === "Node")) mesh.dispose();
  }
  return changed;
}

function conjugateInstances(inst, D) {
  const t = inst.getAttribute("TRANSLATION");
  const r = inst.getAttribute("ROTATION");
  if (t) {
    const c = t.clone().setArray(t.getArray().slice());
    const el = [];
    for (let i = 0; i < c.getCount(); i++) {
      c.getElement(i, el);
      for (let k = 0; k < 3; k++) el[k] *= D[k];
      c.setElement(i, el);
    }
    inst.setAttribute("TRANSLATION", c);
  }
  if (r) {
    const c = r.clone().setArray(r.getArray().slice());
    const el = [];
    for (let i = 0; i < c.getCount(); i++) {
      c.getElement(i, el);
      for (let k = 0; k < 3; k++) el[k] *= -D[k];
      c.setElement(i, el);
    }
    inst.setAttribute("ROTATION", c);
  }
}

function mirrorMesh(doc, mesh, D) {
  const out = doc.createMesh(mesh.getName());
  for (const p of mesh.listPrimitives()) {
    if (p.getMode() !== 4 || p.listTargets().length) {
      throw new Error(`mirror: unsupported primitive in mesh ${mesh.getName()}`);
    }
    const q = doc.createPrimitive().setMode(4).setMaterial(p.getMaterial());
    for (const sem of p.listSemantics()) {
      const a = p.getAttribute(sem);
      if (sem !== "POSITION" && sem !== "NORMAL" && sem !== "TANGENT") {
        q.setAttribute(sem, a);
        continue;
      }
      if (a.getComponentType() === 5121 || a.getComponentType() === 5123) {
        throw new Error(`mirror: unsigned ${sem} in mesh ${mesh.getName()}`);
      }
      const c = a.clone().setArray(a.getArray().slice());
      const el = [];
      for (let i = 0; i < c.getCount(); i++) {
        c.getElement(i, el);
        for (let k = 0; k < 3; k++) el[k] *= D[k];
        if (sem === "TANGENT") el[3] = -el[3];
        c.setElement(i, el);
      }
      q.setAttribute(sem, c);
    }
    const idx = p.getIndices();
    const vertices = p.getAttribute("POSITION").getCount();
    const count = idx ? idx.getCount() : vertices;
    const src = idx ? idx.getArray() : null;
    const tri = vertices > 65535 ? new Uint32Array(count) : new Uint16Array(count);
    for (let i = 0; i < count; i += 3) {
      const a = src ? src[i] : i;
      const b = src ? src[i + 1] : i + 1;
      const c = src ? src[i + 2] : i + 2;
      tri[i] = a;
      tri[i + 1] = c;
      tri[i + 2] = b;
    }
    q.setIndices(doc.createAccessor().setType("SCALAR").setArray(tri).setBuffer(doc.getRoot().listBuffers()[0]));
    out.addPrimitive(q);
  }
  return out;
}
