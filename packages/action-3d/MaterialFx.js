// Shader-injected material parameter animator supporting detail overlay layers, dithered opacity,
// procedural noise dissolve with emissive edges, and emissive glow curves driven by timeline notifies.
import * as THREE from "three";
import { curveAt } from "./math.js";

const MAT_CLASSES = new Set([
  "BANS_DispLibTimedModifyMaterial",
  "BANS_GSSetCurveValueToMesh",
  "BANS_SetCurveValueToHair",
]);
const FX_CHANNELS = ["rock", "opacity", "hair", "dissolve", "glow"];
const FX_DEFAULTS = { rock: 0, opacity: 1, hair: 1, dissolve: 1, glow: 0 };

const curveName = (c) => (c?.ObjectName || "").split("'")[1] || "";

const FX_PARS = /* glsl */ `
uniform float uFxRock, uFxOpacity, uFxDissolve, uFxGlow, uFxRockTiling;
uniform vec3 uFxRockTint, uFxEmber;
uniform sampler2D uFxRockMap;
float fxHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float fxNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(fxHash(i), fxHash(i + vec2(1.0, 0.0)), f.x),
    mix(fxHash(i + vec2(0.0, 1.0)), fxHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
`;

export function patchFxMaterial(mat, uniforms, { rock = false } = {}) {
  if (mat.userData.threeAFx) return;
  mat.userData.threeAFx = true;
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey?.bind(mat);
  mat.onBeforeCompile = (sh, r) => {
    prev?.call(mat, sh, r);
    Object.assign(sh.uniforms, uniforms);
    let fs = sh.fragmentShader.replace("#include <common>", "#include <common>\n" + FX_PARS);
    if (rock) {
      fs = fs
        .replace("#include <map_fragment>", `#include <map_fragment>
#ifdef USE_MAP
        if (uFxRock > 0.001) { vec3 rk = texture2D(uFxRockMap, vMapUv * uFxRockTiling).rgb; diffuseColor.rgb = mix(diffuseColor.rgb, rk * uFxRockTint, uFxRock); }
#endif`)
        .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\n roughnessFactor = mix(roughnessFactor, 0.9, uFxRock);")
        .replace("#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\n metalnessFactor *= 1.0 - uFxRock;");
    }
    fs = fs.replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
      if (uFxOpacity < 0.999) { if (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) >= uFxOpacity) discard; }
#ifdef USE_MAP
      if (uFxDissolve < 0.999) { float dn = fxNoise(vMapUv * 48.0) * 0.6 + fxNoise(vMapUv * 9.0) * 0.4; if (dn > uFxDissolve) discard;
        totalEmissiveRadiance += uFxEmber * smoothstep(uFxDissolve - 0.06, uFxDissolve, dn); }
#endif
      totalEmissiveRadiance += diffuseColor.rgb * uFxGlow;`);
    sh.fragmentShader = fs;
  };
  mat.customProgramCacheKey = () => (prevKey ? prevKey() : "") + (rock ? "+3afx-rock" : "+3afx");
  mat.needsUpdate = true;
}

export function makeFxUniforms(rockMap, cfg = {}) {
  return {
    uFxRock: { value: 0 },
    uFxOpacity: { value: 1 },
    uFxDissolve: { value: 1 },
    uFxGlow: { value: 0 },
    uFxRockTiling: { value: cfg.tiling ?? 4 },
    uFxRockTint: { value: new THREE.Color().setRGB(...(cfg.albedo ?? [0.62, 0.56, 0.45])) },
    uFxEmber: { value: new THREE.Color().setRGB(...(cfg.ember ?? [3.0, 1.2, 0.35])) },
    uFxRockMap: { value: rockMap },
  };
}

export class MaterialFx {
  constructor({ curves = {}, rockCfg = {}, rockMap = null } = {}) {
    this.curves = curves;
    this.rockCfg = rockCfg;
    this.rockMap = rockMap;
    this.entries = new Map();
  }

  setConfig({ curves, rockCfg, rockMap }) {
    if (curves) this.curves = curves;
    if (rockCfg) this.rockCfg = rockCfg;
    if (rockMap) this.rockMap = rockMap;
  }

  registerActor(actor, opts = {}) {
    if (this.entries.has(actor)) return this.entries.get(actor);
    const U = makeFxUniforms(opts.rockMap ?? this.rockMap, { ...this.rockCfg, ...opts });
    const Uh = opts.separateHair ? makeFxUniforms(opts.rockMap ?? this.rockMap, { ...this.rockCfg, ...opts }) : null;
    if (opts.ember) U.uFxEmber.value.setRGB(...opts.ember);
    const entry = {
      actor,
      U,
      Uh,
      opts,
      vals: { rock: 0, opacity: 1, hair: 1, dissolve: 1, glow: 0 },
      notifyState: {
        stamp: null,
        active: { rock: null, opacity: null, hair: null, dissolve: null, glow: null },
        slots: {
          rock: { nf: null, e: null, v: 0, inWindow: false },
          opacity: { nf: null, e: null, v: 0, inWindow: false },
          hair: { nf: null, e: null, v: 0, inWindow: false },
          dissolve: { nf: null, e: null, v: 0, inWindow: false },
          glow: { nf: null, e: null, v: 0, inWindow: false },
        },
        tails: { rock: null, opacity: null, hair: null, dissolve: null, glow: null },
      },
      _target: { rock: undefined, opacity: undefined, hair: undefined, dissolve: undefined, glow: undefined },
      _starts: { rock: -1, opacity: -1, hair: -1, dissolve: -1, glow: -1 },
      patched: new WeakSet(),
      overrides: { rock: undefined, opacity: undefined, hair: undefined, dissolve: undefined, glow: undefined },
    };
    this.entries.set(actor, entry);
    this._patchModel(actor.ch.model, entry);
    return entry;
  }

  unregisterActor(actor) {
    this.entries.delete(actor);
  }

  setOverride(actor, channel, value) {
    const e = this.entries.get(actor);
    if (!e) return;
    e.overrides[channel] = value == null ? undefined : value;
  }

  _patchModel(model, entry) {
    if (!model || entry.patched.has(model)) return;
    entry.patched.add(model);
    const { U, Uh, opts } = entry;
    model.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
        if (!m?.isMeshStandardMaterial) continue;
        if (Uh) {
          const hair = /hair|fur/i.test(m.name);
          const body = opts.rockBodyPattern ? opts.rockBodyPattern.test(m.name) : /_Body$/i.test(m.name);
          patchFxMaterial(m, hair ? Uh : U, { rock: !!opts.rock && body });
        } else {
          patchFxMaterial(m, U, { rock: !!opts.rock });
        }
      }
    });
  }

  channelFor(name, hairOnly) {
    switch (name) {
      case "RockMaskIntensity": return "rock";
      case "Globle_Opacity":
      case "globle_opacity":
      case "Cha_Opacity":
      case "cha_opacity":
      case "GlobalOpacity":
        return hairOnly ? "hair" : "opacity";
      case "HairTransparency": return "hair";
      case "Dissolve_Intensity":
      case "dissolve_intensity":
        return "dissolve";
      case "Body_brightness_Glow":
      case "Fresnel_Brightness":
        return "glow";
      default: return null;
    }
  }

  notifyValue(nf, e, t) {
    const s = nf.start, end = nf.end ?? s, len = Math.max(1e-4, end - s);
    const delay = nf.props?.DelayTimeAfterStop ?? 0;
    const P = e.ProcessValue;
    const curve = this.curves?.[curveName(P ? P.Curve : e.CurveFloat)];
    const win = (tt) => {
      if (!P) return e.NotUseCurve ? e.TargetFloatValue : curveAt(curve, (tt - s) / len, 0);
      const mode = (P.Mode || "").split("::").pop();
      if (mode === "UCurve") return curve ? curveAt(curve, (tt - s) / len, 0) * (P.Scale || 1) : P.Value;
      return curve && P.Scale > 0 ? curveAt(curve, (tt - s) / len, 0) * P.Scale : P.Value;
    };
    if (t <= end) return win(t);
    if (!P) return undefined;
    const esd = P.EndStageDuration ?? 0, v1 = win(end);
    if (esd > 0 && t <= end + esd) return v1 + ((P.EndValue ?? v1) - v1) * ((t - end) / esd);
    if (t <= end + Math.max(delay, esd)) return esd > 0 ? P.EndValue : v1;
    return undefined;
  }

  evalNotifies(ch, st, dt, out = null, starts = null) {
    const c = ch.cur;
    const res = out || { rock: undefined, opacity: undefined, hair: undefined, dissolve: undefined, glow: undefined };
    const stStarts = starts || { rock: -1, opacity: -1, hair: -1, dissolve: -1, glow: -1 };
    if (c && st.stamp !== c.stamp) {
      for (let ci = 0; ci < FX_CHANNELS.length; ci++) {
        const k = FX_CHANNELS[ci];
        const a = st.active[k];
        if (a && a.inWindow) {
          const P = a.e.ProcessValue;
          if (P) {
            st.tails[k] = {
              v0: a.v,
              t: 0,
              esd: P.EndStageDuration ?? 0,
              end: P.EndValue ?? a.v,
              hold: Math.max(a.nf.props?.DelayTimeAfterStop ?? 0, P.EndStageDuration ?? 0),
            };
          }
        }
        st.active[k] = null;
      }
      st.stamp = c.stamp;
    }
    for (let ci = 0; ci < FX_CHANNELS.length; ci++) {
      const k = FX_CHANNELS[ci];
      res[k] = undefined;
      stStarts[k] = -1;
      const tl = st.tails[k];
      if (tl) {
        tl.t += dt;
        if (tl.t > tl.hold) {
          st.tails[k] = null;
        } else {
          res[k] = tl.esd > 0 ? tl.v0 + (tl.end - tl.v0) * Math.min(1, tl.t / tl.esd) : tl.v0;
        }
      }
    }
    const notifies = c?.meta?.notifies;
    if (!notifies?.length) return res;
    const t = c.time;
    for (let ci = 0; ci < FX_CHANNELS.length; ci++) st.active[FX_CHANNELS[ci]] = null;
    for (let ni = 0; ni < notifies.length; ni++) {
      const nf = notifies[ni];
      if (!MAT_CLASSES.has(nf.class) || t < nf.start) continue;
      const p = nf.props;
      const compTags = p?.FilterMode?.CompTags;
      const hairOnly = (compTags ? compTags.includes("Hair") : false) || nf.class === "BANS_SetCurveValueToHair";
      const entries = p?.SetScalarParam || p?.FloatCurveParamList;
      if (!entries) continue;
      for (let ei = 0; ei < entries.length; ei++) {
        const e = entries[ei];
        const chName = this.channelFor(e.ParamName, hairOnly);
        if (!chName || stStarts[chName] > nf.start) continue;
        const v = this.notifyValue(nf, e, t);
        if (v === undefined) continue;
        res[chName] = v;
        stStarts[chName] = nf.start;
        const slot = st.slots[chName];
        slot.nf = nf;
        slot.e = e;
        slot.v = v;
        slot.inWindow = t <= (nf.end ?? nf.start);
        st.active[chName] = slot;
        st.tails[chName] = null;
      }
    }
    return res;
  }

  update(dt) {
    const blend = Math.min(1, dt / 0.25);
    for (const entry of this.entries.values()) {
      const { actor, U, Uh, opts, vals, notifyState, overrides, _target, _starts } = entry;
      this._patchModel(actor.ch.model, entry);
      this.evalNotifies(actor.ch, notifyState, dt, _target, _starts);
      for (let ci = 0; ci < FX_CHANNELS.length; ci++) {
        const k = FX_CHANNELS[ci];
        const ov = overrides[k];
        const tgt = ov !== undefined ? ov : _target[k];
        const goal = tgt !== undefined ? tgt : FX_DEFAULTS[k];
        const v = vals[k];
        vals[k] = tgt !== undefined ? goal : v + (goal - v) * blend;
      }
      U.uFxRock.value = vals.rock;
      U.uFxOpacity.value = vals.opacity;
      U.uFxDissolve.value = vals.dissolve;
      U.uFxGlow.value = vals.glow;
      if (Uh) {
        Uh.uFxOpacity.value = vals.opacity * vals.hair;
        Uh.uFxDissolve.value = vals.dissolve;
      }
      if (opts.driveVisibility) {
        actor.ch.model.visible = vals.opacity > 0.01 && vals.dissolve > 0.002;
      }
    }
  }

  clear() {
    for (const entry of this.entries.values()) {
      const { vals, overrides, notifyState, U, Uh } = entry;
      notifyState.stamp = null;
      for (let ci = 0; ci < FX_CHANNELS.length; ci++) {
        const k = FX_CHANNELS[ci];
        vals[k] = FX_DEFAULTS[k];
        overrides[k] = undefined;
        notifyState.active[k] = null;
        notifyState.tails[k] = null;
      }
      U.uFxRock.value = 0;
      U.uFxOpacity.value = 1;
      U.uFxDissolve.value = 1;
      U.uFxGlow.value = 0;
      if (Uh) {
        Uh.uFxRock.value = 0;
        Uh.uFxOpacity.value = 1;
        Uh.uFxDissolve.value = 1;
        Uh.uFxGlow.value = 0;
      }
    }
  }
}
