// Perceptual texture resolution & WebP optimizer based on screen-space texel density × gameplay camera distance.
//
// For each triangle of every primitive using a texture:
//   g = sqrt(uvArea / worldArea)   (UV edge per world meter)
// and for each instance placement at closest camera distance d:
//   P(d) = H / (2 * d * tan(fov / 2))   (screen pixels per world meter at 1080p, 55° FOV)
// Required texture resolution N = P(d) / g_low (10th area-weighted percentile of g).
// Normal & ORM maps carry 0.5× perceptual weight; alpha-masked/blended textures preserve native resolution so
// cutout coverage (fur shells, foliage cards) never shifts. Under a byte budget, the most oversampled distant
// texture is halved iteratively with Lanczos3 + WebP encoding.

const DEFAULT_SCREEN_H = 1080;
const DEFAULT_FOV = (55 * Math.PI) / 180;
const PX_PER_M_AT_1M = DEFAULT_SCREEN_H / (2 * Math.tan(DEFAULT_FOV / 2));
const MIN_SIZE = 64;
const ROLE_NEED = { base: 1, normal: 0.5, attrib: 0.5 };
const KEEP_RATIO = 2 ** -0.2;
const NEAR_PRIORITY = 4;
const DEFAULT_QUALITY = { base: 88, normal: 90, attrib: 85 };
const SIZE_EXP = 1.3;

function roleOf(tex, doc) {
  let r = null;
  for (const m of doc.getRoot().listMaterials()) {
    if (m.getNormalTexture() === tex) return "normal";
    if (m.getBaseColorTexture() === tex || m.getEmissiveTexture() === tex) r = "base";
    if (!r && (m.getMetallicRoughnessTexture() === tex || m.getOcclusionTexture() === tex)) r = "attrib";
  }
  return r || "base";
}

function hasAlphaUse(tex, doc) {
  for (const m of doc.getRoot().listMaterials()) {
    if (m.getBaseColorTexture() === tex && m.getAlphaMode() !== "OPAQUE") return true;
  }
  return false;
}

function denorm(v, ct) {
  switch (ct) {
    case 5120: return Math.max(v / 127, -1);
    case 5121: return v / 255;
    case 5122: return Math.max(v / 32767, -1);
    case 5123: return v / 65535;
    default: return v;
  }
}

function primStats(prim, texCoord, cache) {
  let byTc = cache.get(prim);
  if (!byTc) cache.set(prim, (byTc = new Map()));
  if (byTc.has(texCoord)) return byTc.get(texCoord);
  const pos = prim.getAttribute("POSITION");
  const uv = prim.getAttribute(`TEXCOORD_${texCoord}`);
  if (!pos || !uv) {
    byTc.set(texCoord, null);
    return null;
  }
  const idx = prim.getIndices();
  const triCount = idx ? idx.getCount() / 3 : pos.getCount() / 3;
  const P = [new Array(3), new Array(3), new Array(3)];
  const U = [new Array(2), new Array(2), new Array(2)];
  const samples = [];
  let totalA = 0;
  for (let f = 0; f < triCount; f++) {
    for (let k = 0; k < 3; k++) {
      const vi = idx ? idx.getScalar(f * 3 + k) : f * 3 + k;
      pos.getElement(vi, P[k]);
      uv.getElement(vi, U[k]);
    }
    const ax = P[1][0] - P[0][0], ay = P[1][1] - P[0][1], az = P[1][2] - P[0][2];
    const bx = P[2][0] - P[0][0], by = P[2][1] - P[0][1], bz = P[2][2] - P[0][2];
    const wa = 0.5 * Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx);
    const ua = 0.5 * Math.abs((U[1][0] - U[0][0]) * (U[2][1] - U[0][1]) - (U[2][0] - U[0][0]) * (U[1][1] - U[0][1]));
    if (wa < 1e-10 || ua < 1e-12) continue;
    samples.push([Math.sqrt(ua / wa), wa]);
    totalA += wa;
  }
  if (!samples.length) {
    byTc.set(texCoord, null);
    return null;
  }
  samples.sort((a, b) => a[0] - b[0]);
  let acc = 0;
  let gLow = samples[samples.length - 1][0];
  for (const [g, a] of samples) {
    acc += a;
    if (acc >= totalA * 0.1) {
      gLow = g;
      break;
    }
  }
  const min = pos.getMin([]);
  const max = pos.getMax([]);
  if (pos.getNormalized()) {
    for (const v of [min, max]) {
      for (let k = 0; k < 3; k++) v[k] = denorm(v[k], pos.getComponentType());
    }
  }
  const center = [0, 1, 2].map((k) => (min[k] + max[k]) / 2);
  const radius = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2;
  const r = { gLow, center, radius };
  byTc.set(texCoord, r);
  return r;
}

const mul4 = (a, b) => {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  }
  return o;
};

function compose4(t, q, s) {
  const [x, y, z, w] = q;
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  return [
    (1 - 2 * (yy + zz)) * s[0], 2 * (xy + wz) * s[0], 2 * (xz - wy) * s[0], 0,
    2 * (xy - wz) * s[1], (1 - 2 * (xx + zz)) * s[1], 2 * (yz + wx) * s[1], 0,
    2 * (xz + wy) * s[2], 2 * (yz - wx) * s[2], (1 - 2 * (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

const xform3 = (m, p) => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
const scaleOf4 = (m) => Math.cbrt(Math.abs(
  m[0] * (m[5] * m[10] - m[9] * m[6]) -
  m[4] * (m[1] * m[10] - m[9] * m[2]) +
  m[8] * (m[1] * m[6] - m[5] * m[2]),
));

function placements(node) {
  const world = node.getWorldMatrix();
  const inst = node.getExtension("EXT_mesh_gpu_instancing");
  if (!inst) return [world];
  const T = inst.getAttribute("TRANSLATION");
  const R = inst.getAttribute("ROTATION");
  const S = inst.getAttribute("SCALE");
  const n = (T || R || S).getCount();
  const out = [];
  for (let i = 0; i < n; i++) {
    const t = T ? T.getElement(i, []) : [0, 0, 0];
    const q = R ? R.getElement(i, []) : [0, 0, 0, 1];
    const s = S ? S.getElement(i, []) : [1, 1, 1];
    out.push(mul4(world, compose4(t, q, s)));
  }
  return out;
}

/**
 * Computes the screen-resolved target pixel size `N` for every texture in `doc`.
 */
export function neededSizes(doc, { region = null, nearDistance = 2 } = {}) {
  const need = new Map();
  const near = new Set();
  const cache = new Map();
  const distToRegion = (p) => {
    if (!region) return 0;
    const { a, b } = region;
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const L2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2;
    const u = L2
      ? Math.min(1, Math.max(0, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / L2))
      : 0;
    return Math.max(0, Math.hypot(p[0] - a[0] - ab[0] * u, p[1] - a[1] - ab[1] * u, p[2] - a[2] - ab[2] * u) - region.radius);
  };

  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const mats = placements(node);
    for (const prim of mesh.listPrimitives()) {
      const mat = prim.getMaterial();
      if (!mat) continue;
      const uses = [
        [mat.getBaseColorTexture(), mat.getBaseColorTextureInfo()],
        [mat.getNormalTexture(), mat.getNormalTextureInfo()],
        [mat.getMetallicRoughnessTexture(), mat.getMetallicRoughnessTextureInfo()],
        [mat.getOcclusionTexture(), mat.getOcclusionTextureInfo()],
        [mat.getEmissiveTexture(), mat.getEmissiveTextureInfo()],
      ];
      for (const [tex, info] of uses) {
        if (!tex) continue;
        const st = primStats(prim, info?.getTexCoord() ?? 0, cache);
        if (!st) {
          need.set(tex, Infinity);
          continue;
        }
        const tt = info?.getExtension?.("KHR_texture_transform");
        const uvScale = tt ? Math.sqrt(Math.abs(tt.getScale()[0] * tt.getScale()[1])) : 1;
        let best = need.get(tex) || 0;
        for (const m of mats) {
          const s = scaleOf4(m) || 1;
          const c = xform3(m, st.center);
          const gap = distToRegion(c) - st.radius * s;
          if (gap <= 0) near.add(tex);
          const d = Math.max(nearDistance, gap);
          const S = ((PX_PER_M_AT_1M / d) * s) / (st.gLow * uvScale);
          if (S > best) best = S;
        }
        need.set(tex, best);
      }
    }
  }
  return { need, near };
}

/**
 * Resizes + WebP-encodes textures inside a `@gltf-transform/core` `Document` according to texel density & byte budget.
 */
export async function compressTextures(doc, { region = null, nearDistance = 2, budget = Infinity, quality = DEFAULT_QUALITY } = {}) {
  const sharp = (await import("sharp")).default;
  const { need, near } = neededSizes(doc, { region, nearDistance });
  const items = [];
  for (const tex of doc.getRoot().listTextures()) {
    const img = tex.getImage();
    if (!img) continue;
    const meta = await sharp(img).metadata();
    const r = roleOf(tex, doc);
    const alpha = hasAlphaUse(tex, doc);
    const side = Math.max(meta.width, meta.height);
    const N = alpha || !need.has(tex) ? Infinity : need.get(tex) * ROLE_NEED[r];
    items.push({
      tex,
      img,
      w: meta.width,
      h: meta.height,
      side,
      role: r,
      alpha,
      N,
      S: side,
      prio: near.has(tex) ? NEAR_PRIORITY : 1,
    });
  }
  for (const it of items) {
    while (it.S / 2 >= MIN_SIZE && it.S / 2 >= KEEP_RATIO * it.N) it.S /= 2;
  }

  const cache = new Map();
  const encode = (it, S) => {
    let m = cache.get(it);
    if (!m) cache.set(it, (m = new Map()));
    if (!m.has(S)) {
      let pipe = sharp(it.img);
      if (S < it.side) {
        pipe = pipe.resize(
          Math.max(1, Math.round((it.w * S) / it.side)),
          Math.max(1, Math.round((it.h * S) / it.side)),
          { kernel: "lanczos3" },
        );
      }
      if (!it.alpha) pipe = pipe.removeAlpha();
      m.set(
        S,
        pipe
          .webp({ quality: quality[it.role] ?? 88, alphaQuality: 100, effort: 6, smartSubsample: true })
          .toBuffer()
          .then((b) => {
            const keep = S === it.side && it.tex.getMimeType() === "image/webp" && it.img.byteLength <= b.length;
            return keep ? it.img : new Uint8Array(b);
          }),
      );
    }
    return m.get(S);
  };

  const encodeAll = async () => {
    const out = await Promise.all(items.map((it) => encode(it, it.S)));
    return out.reduce((a, b) => a + b.length, 0);
  };

  let total = await encodeAll();
  if (Number.isFinite(budget) && total > budget) {
    const s1 = items.map((it) => it.S);
    const b1 = await Promise.all(items.map((it) => encode(it, it.S).then((b) => b.length)));
    let target = budget;
    let best = null;
    for (let iter = 0; iter < 8; iter++) {
      items.forEach((it, i) => (it.S = s1[i]));
      let est = b1.reduce((a, b) => a + b, 0);
      while (est > target) {
        let pick = -1;
        let pickR = 0;
        items.forEach((it, i) => {
          if (it.S / 2 < MIN_SIZE) return;
          const r = it.S / it.N / it.prio;
          if (r > pickR || (r === pickR && pick >= 0 && b1[i] > b1[pick])) {
            pickR = r;
            pick = i;
          }
        });
        if (pick < 0) break;
        const it = items[pick];
        const was = b1[pick] * (it.S / s1[pick]) ** SIZE_EXP;
        it.S /= 2;
        est -= was - b1[pick] * (it.S / s1[pick]) ** SIZE_EXP;
      }
      total = await encodeAll();
      if (total <= budget && (!best || total > best.total)) {
        best = { total, sizes: items.map((it) => it.S) };
      }
      if (total <= budget && total >= budget * 0.97) break;
      target *= budget / total;
    }
    if (best) items.forEach((it, i) => (it.S = best.sizes[i]));
  }

  const st = { images: items.length, bytesIn: 0, bytesOut: 0, resized: 0, sizes: {}, byRole: {}, near: { n: 0, in: 0, out: 0 } };
  for (const it of items) {
    const bytes = await encode(it, it.S);
    if (bytes !== it.img) it.tex.setImage(bytes).setMimeType("image/webp");
    st.bytesIn += it.img.byteLength;
    st.bytesOut += bytes.length;
    if (it.S < it.side) st.resized++;
    const key = `${it.role} ${it.side}->${it.S}`;
    st.sizes[key] = (st.sizes[key] || 0) + 1;
    const br = (st.byRole[it.role] ??= { n: 0, in: 0, out: 0 });
    if (it.prio > 1) {
      st.near.n++;
      st.near.in += it.img.byteLength;
      st.near.out += bytes.length;
    }
    br.n++;
    br.in += it.img.byteLength;
    br.out += bytes.length;
  }
  return st;
}
