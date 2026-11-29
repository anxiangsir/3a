/**
 * NiagaraRenderLight.js — UNiagaraLightRendererProperties and component renderers (PointLightComponent
 * templates) feeding one budgeted light pool.
 *
 * Light renderer (FNiagaraRendererLights::GenerateDynamicData): per particle, enabled & visibility tag &
 * Radius × RadiusScale > 0 → colour = Color.rgb × (bAlphaScalesBrightness ? Color.a : 1) + ColorAdd,
 * exponent = bUseInverseSquaredFalloff ? 0 : LightExponent, position = SimToWorld(Position).
 * Component renderer: one PointLightComponent per particle with PropertyBindings (RelativeLocation,
 * LightColor, Intensity, AttenuationRadius, Temperature …) over the template component's properties.
 *
 * Pool: every frame all candidates are collected, the brightest N (peak colour × radius²) get the
 * THREE.PointLights (N configurable) and the shader light arrays used by lit Niagara materials.
 * Falloff mapping: exponent > 0 → UE unitless RadialAttenuation via 3a's installUnitlessFalloff
 * (decay = -exponent, intensity = colour); inverse squared → decay 2, distance = radius, intensity =
 * colour / 10⁴ (UE evaluates 1/(d²+1) with d in cm, three.js 1/d² with d in metres).
 */
import * as THREE from "three";
import { installUnitlessFalloff } from "../VfxExtras.js";
import { RendererBase, vec, bindAccessor } from "./NiagaraRenderCommon.js";
import { niagaraLightEntry, colorTemperature, lightImportance } from "./NiagaraRenderMath.js";

const STRIDE = 8; // x y z (three m), r g b (UE scale), radius (m), exponent

export class NiagaraLightPool {
  /**
   * @param {THREE.Object3D} root where the PointLights live
   * @param {object} uniforms NiagaraMaterials.globals (uLightPos / uLightColor / uLightCount)
   * @param {number} count number of THREE.PointLights (scene lights, brightest first)
   * @param {number} shaderCount lights exposed to lit Niagara materials (≤ uniform array size)
   */
  constructor(root, uniforms, count = 8, shaderCount = 8) {
    installUnitlessFalloff();
    this.lights = [];
    for (let i = 0; i < count; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 1, 2);
      l.visible = false;
      root.add(l);
      this.lights.push(l);
    }
    this.uniforms = uniforms;
    this.shaderCount = Math.min(shaderCount, uniforms?.uLightPos?.value.length ?? 0);
    this.data = new Float32Array(64 * STRIDE);
    this.score = new Float32Array(64);
    this.order = new Int32Array(64);
    this.n = 0;
    this.stats = { candidates: 0, lit: 0, dropped: 0 };
  }

  begin() { this.n = 0; }

  /** Adds a candidate; colour in UE units (unitless or inverse-squared simple-light scale). */
  add(x, y, z, r, g, b, radius, exponent) {
    if (this.n * STRIDE >= this.data.length) {
      const d = new Float32Array(this.data.length * 2); d.set(this.data); this.data = d;
      const s = new Float32Array(this.score.length * 2); s.set(this.score); this.score = s;
      this.order = new Int32Array(this.score.length);
    }
    const o = this.n * STRIDE;
    const D = this.data;
    D[o] = x; D[o + 1] = y; D[o + 2] = z; D[o + 3] = r; D[o + 4] = g; D[o + 5] = b; D[o + 6] = radius; D[o + 7] = exponent;
    this.score[this.n] = lightImportance(Math.max(0, r), Math.max(0, g), Math.max(0, b), radius) / (exponent === 0 ? 1e4 : 1);
    this.n++;
  }

  /** Picks the brightest lights and writes them to the PointLights and shader arrays. */
  end() {
    const n = this.n, ord = this.order, sc = this.score;
    for (let i = 0; i < n; i++) ord[i] = i;
    // partial selection sort of the top max(count, shaderCount): n is small (tens), no allocation
    const top = Math.min(n, Math.max(this.lights.length, this.shaderCount));
    for (let a = 0; a < top; a++) {
      let best = a;
      for (let b = a + 1; b < n; b++) if (sc[ord[b]] > sc[ord[best]] || (sc[ord[b]] === sc[ord[best]] && ord[b] < ord[best])) best = b;
      const t = ord[a]; ord[a] = ord[best]; ord[best] = t;
    }
    const D = this.data;
    for (let k = 0; k < this.lights.length; k++) {
      const l = this.lights[k];
      if (k >= n) { l.visible = false; l.intensity = 0; continue; }
      const o = ord[k] * STRIDE;
      const peak = Math.max(D[o + 3], D[o + 4], D[o + 5], 1e-6);
      const exp = D[o + 7];
      l.visible = true;
      l.position.set(D[o], D[o + 1], D[o + 2]);
      l.color.setRGB(D[o + 3] / peak, D[o + 4] / peak, D[o + 5] / peak);
      l.distance = D[o + 6];
      l.decay = exp > 0 ? -exp : 2;
      l.intensity = exp > 0 ? peak : peak * 1e-4;
      l.updateMatrixWorld();
    }
    if (this.uniforms) {
      const P = this.uniforms.uLightPos.value, C = this.uniforms.uLightColor.value;
      const m = Math.min(n, this.shaderCount);
      for (let k = 0; k < m; k++) {
        const o = ord[k] * STRIDE;
        P[k].set(D[o], D[o + 1], D[o + 2], D[o + 6]);
        C[k].set(D[o + 3], D[o + 4], D[o + 5], D[o + 7]);
      }
      this.uniforms.uLightCount.value = m;
    }
    this.stats.candidates = n;
    this.stats.lit = Math.min(n, this.lights.length);
    this.stats.dropped = Math.max(0, n - Math.max(this.lights.length, this.shaderCount));
  }

  setCount(count, root) {
    while (this.lights.length > count) this.lights.pop().removeFromParent();
    while (this.lights.length < count) { const l = new THREE.PointLight(0xffffff, 0, 1, 2); l.visible = false; root.add(l); this.lights.push(l); }
  }

  dispose() { for (const l of this.lights) { l.removeFromParent(); l.dispose?.(); } this.lights.length = 0; }
}

export class NiagaraLightRenderer extends RendererBase {
  constructor(emitter, desc, ctx) {
    super(emitter, desc, ctx);
    const s = desc.settings ?? {};
    this.props = {
      inverseSquared: s.bUseInverseSquaredFalloff !== false,
      alphaScalesBrightness: !!s.bAlphaScalesBrightness,
      radiusScale: s.RadiusScale ?? 1,
      colorAdd: vec(s.ColorAdd, [0, 0, 0]),
      affectsTranslucency: !!s.bAffectsTranslucency,
    };
    this.defaultExponent = s.DefaultExponent ?? 1;
    this.aPos = this.bind("PositionBinding", 3, [0, 0, 0]);
    this.aColor = this.bind("ColorBinding", 4, [1, 1, 1, 1]);
    this.aRadius = this.bind("RadiusBinding", 1, [100]); // [INFERENCE] binding default value
    this.aExp = this.bind("LightExponentBinding", 1, [this.defaultExponent]);
    this.aEnabled = this.bind("LightRenderingEnabledBinding", 1, [1]);
    this.aVisTag = this.bind("RendererVisibilityTagBinding", 1, [0]);
    this.visibility = desc.props?.RendererVisibility ?? 0;
    this.accessors = [this.aPos, this.aColor, this.aRadius, this.aExp, this.aEnabled, this.aVisTag];
    this.entry = { r: 0, g: 0, b: 0, radius: 0, exponent: 0 };
    this._w = new Float64Array(3);
  }

  update() {
    if (!this.enabledThisFrame()) { this.stats.drawn = 0; return; }
    const em = this.emitter, data = em.data, n = data.count;
    const frame = this.frame.update(em);
    for (const a of this.accessors) a.fetch(data, n);
    const P = this.aPos.c, C = this.aColor.c, R = this.aRadius.c[0], X = this.aExp.c[0], E = this.aEnabled.c[0], V = this.aVisTag.c[0];
    const pool = this.ctx.lightPool, e = this.entry, w = this._w;
    let drawn = 0;
    for (let i = 0; i < n; i++) {
      if (!E[i] || (this.aVisTag.perParticle && V[i] !== this.visibility)) continue;
      niagaraLightEntry(e, C[0][i], C[1][i], C[2][i], C[3][i], R[i], X[i], this.props);
      if (!(e.radius > 0)) continue;
      frame.point(w, 0, P[0][i], P[1][i], P[2][i]);
      pool.add(w[0] * 0.01, w[2] * 0.01, w[1] * 0.01, e.r, e.g, e.b, e.radius * 0.01, e.exponent);
      drawn++;
    }
    this.stats.drawn = drawn;
  }
}

/** PointLightComponent defaults (UE5.0 constructor values) [INFERENCE]. */
const POINT_LIGHT_DEFAULTS = {
  Intensity: 5000, LightColor: [1, 1, 1], AttenuationRadius: 1000, bUseInverseSquaredFalloff: true, LightFalloffExponent: 8,
  Temperature: 6500, bUseTemperature: false, IntensityUnits: "ELightUnits::Unitless", bVisible: true,
};

/**
 * Component renderer. The PointLightComponent template lives in the system's `otherExports`; pass it as
 * `renderer.template` (props object) or expose the raw system exports as `emitter.otherExports`.
 */
export class NiagaraComponentRenderer extends RendererBase {
  constructor(emitter, desc, ctx) {
    super(emitter, desc, ctx);
    const tref = desc.props?.TemplateComponent?.export;
    const tmpl = desc.template ?? (emitter.otherExports ?? emitter.system?.otherExports ?? emitter.system?.def?.otherExports ?? []).find((o) => o.export === tref)?.props ?? {};
    this.supported = /PointLightComponent/.test(desc.props?.ComponentType?.name ?? "PointLightComponent");
    const t = { ...POINT_LIGHT_DEFAULTS, ...tmpl };
    this.units = String(t.IntensityUnits).split("::").pop();
    this.template = t;
    this.limit = desc.props?.ComponentCountLimit ?? 15;
    const byProp = Object.create(null);
    for (const b of desc.props?.PropertyBindings ?? []) {
      const v = b.AttributeBinding?.ParamMapVariable?.Name;
      if (v) byProp[b.PropertyName] = v;
    }
    const acc = (prop, n, def) => bindAccessor(emitter, this.layout, byProp[prop] ?? null, n, def);
    const lc = vec(t.LightColor, [1, 1, 1]);
    this.aPos = acc("RelativeLocation", 3, [0, 0, 0]);
    this.aColor = acc("LightColor", 4, [lc[0] > 1 ? lc[0] / 255 : lc[0], lc[1] > 1 ? lc[1] / 255 : lc[1], lc[2] > 1 ? lc[2] / 255 : lc[2], 1]);
    this.aIntensity = acc("Intensity", 1, [t.Intensity]);
    this.aRadius = acc("AttenuationRadius", 1, [t.AttenuationRadius]);
    this.aTemp = acc("Temperature", 1, [t.Temperature]);
    this.aEnabled = bindAccessor(emitter, this.layout, desc.bindings?.EnabledBinding?.var ?? "Particles.ComponentsEnabled", 1, [1]);
    this.accessors = [this.aPos, this.aColor, this.aIntensity, this.aRadius, this.aTemp, this.aEnabled];
    this._w = new Float64Array(3);
    this._t = [1, 1, 1];
  }

  update() {
    if (!this.supported || !this.enabledThisFrame() || this.template.bVisible === false && !this.aIntensity.perParticle) { this.stats.drawn = 0; return; }
    const em = this.emitter, data = em.data, n = data.count;
    const frame = this.frame.update(em);
    for (const a of this.accessors) a.fetch(data, n);
    const P = this.aPos.c, C = this.aColor.c, I = this.aIntensity.c[0], R = this.aRadius.c[0], T = this.aTemp.c[0], E = this.aEnabled.c[0];
    const pool = this.ctx.lightPool, w = this._w, t = this._t;
    // Candelas → three.js candela (decay 2); Unitless → candela / 16 [INFERENCE]; Lumens → cd = lm / 4π
    const unit = this.units === "Candelas" ? 1 : this.units === "Lumens" ? 1 / (4 * Math.PI) : 1 / 16;
    const invSq = this.template.bUseInverseSquaredFalloff !== false;
    let drawn = 0;
    for (let i = 0; i < n && drawn < this.limit; i++) {
      if (!E[i]) continue;
      const rad = R[i];
      if (!(rad > 0)) continue;
      if (this.template.bUseTemperature) colorTemperature(T[i], t); else { t[0] = t[1] = t[2] = 1; }
      frame.point(w, 0, P[0][i], P[1][i], P[2][i]);
      const k = invSq ? I[i] * unit * 1e4 : I[i];
      pool.add(w[0] * 0.01, w[2] * 0.01, w[1] * 0.01, C[0][i] * t[0] * k, C[1][i] * t[1] * k, C[2][i] * t[2] * k, rad * 0.01, invSq ? 0 : (this.template.LightFalloffExponent ?? 8));
      drawn++;
    }
    this.stats.drawn = drawn;
  }
}

