// Opt-in cinematic grade pass for EffectComposer: impact frames (negative / duotone / ink silhouette), white flash,
// radial kick + chromatic aberration, shock-wave ring refraction, split toning and drawn speed lines. Driven by a
// `CinematicGrade` (from `CutsceneDirector`) and / or game events (`hit`, `impact`, `hitstop`, `flash`, `shockwave`).
// With every effect at zero the pass is an exact copy of its input.
// Portions ported from anstapnever/one-sweep src/colorscript.js — MIT, Copyright (c) 2026 One Sweep
// Portions ported from anstapnever/one-sweep src/engine.js — MIT, Copyright (c) 2026 One Sweep
// Portions ported from Florencvv/kagami src/anime/post.js — MIT, Copyright (c) 2026 the authors
// Technique inspired by ChetasLua/crimson-loong (idea only; independent implementation)
import * as THREE from "three";
import { Pass, FullScreenQuad } from "three/addons/postprocessing/Pass.js";
import { CinematicGrade } from "./CutsceneDirector.js";

const KIND_FIELD = { negative: "negative", duotone: "duotone", ink: "ink", flash: "flash" };

/** GLSL source of the grade pass (exported for shader-complexity audits). */
export const CINEMATIC_GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uExposure: { value: 1 },
    uKick: { value: 0 },
    uAberration: { value: 0 },
    uRing: { value: new THREE.Vector4(0.5, 0.5, 0, 0) },
    uRingWidth: { value: 0.08 },
    uSplit: { value: 0 },
    uShadowTint: { value: new THREE.Color() },
    uHighlightTint: { value: new THREE.Color() },
    uSpeed: { value: 0 },
    uSpeedMode: { value: 0 },
    uSpeedCenter: { value: new THREE.Vector2(0.5, 0.5) },
    uSpeedDir: { value: new THREE.Vector2(1, 0) },
    uSpeedColor: { value: new THREE.Color(1, 1, 1) },
    uSeed: { value: 0 },
    uNegative: { value: 0 },
    uNegDark: { value: new THREE.Color() },
    uNegLight: { value: new THREE.Color() },
    uDuotone: { value: 0 },
    uDuoDark: { value: new THREE.Color() },
    uDuoLight: { value: new THREE.Color() },
    uInk: { value: 0 },
    uInkThreshold: { value: 0.35 },
    uInkBurst: { value: 1 },
    uInkColor: { value: new THREE.Color() },
    uPaperColor: { value: new THREE.Color() },
    uImpactCenter: { value: new THREE.Vector2(0.5, 0.5) },
    uFlash: { value: 0 },
    uFlashColor: { value: new THREE.Color(1, 1, 1) },
    uFade: { value: 0 },
    uFadeColor: { value: new THREE.Color(0, 0, 0) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 uResolution;
    uniform float uExposure, uKick, uAberration, uRingWidth, uSplit;
    uniform vec4 uRing;
    uniform vec3 uShadowTint, uHighlightTint;
    uniform float uSpeed, uSpeedMode, uSeed;
    uniform vec2 uSpeedCenter, uSpeedDir;
    uniform vec3 uSpeedColor;
    uniform float uNegative, uDuotone, uInk, uInkThreshold, uInkBurst, uFlash, uFade;
    uniform vec3 uNegDark, uNegLight, uDuoDark, uDuoLight, uInkColor, uPaperColor, uFlashColor, uFadeColor;
    uniform vec2 uImpactCenter;
    varying vec2 vUv;

    const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      float aspect = uResolution.x / max(uResolution.y, 1.0);
      vec2 uv = vUv;
      vec2 q = vUv - 0.5;
      // radial kick: a lens punch that pinches the frame toward its centre, growing with the squared radius
      if (uKick != 0.0) {
        vec2 qa = q * vec2(aspect, 1.0);
        uv = 0.5 + q / (1.0 + uKick * 0.25 * dot(qa, qa));
      }
      // shock-wave ring: a compact odd bump around the front pushes texels outward ahead of it and inward behind it
      if (uRing.w != 0.0) {
        vec2 d = (vUv - uRing.xy) * vec2(aspect, 1.0);
        float r = length(d);
        float s = (r - uRing.z) / max(uRingWidth, 1e-4);
        if (abs(s) < 1.0) {
          float k = 1.0 - s * s;
          vec2 dir = d / max(r, 1e-5);
          uv -= vec2(dir.x / aspect, dir.y) * (s * k * k * uRing.w);
        }
      }
      vec4 src = texture2D(tDiffuse, uv);
      // chromatic split: red and blue sampled along the radius in opposite directions
      if (uAberration != 0.0) {
        vec2 off = (uv - 0.5) * (uAberration * 0.012);
        src.r = texture2D(tDiffuse, uv + off).r;
        src.b = texture2D(tDiffuse, uv - off).b;
      }
      vec3 c = src.rgb * uExposure;
      // split toning (shadows lean to one tint, highlights to the other; 0.5 grey = neutral)
      if (uSplit != 0.0) {
        float Y = dot(clamp(c, 0.0, 1.0), LUMA);
        vec3 tone = mix(uShadowTint, uHighlightTint, smoothstep(0.08, 0.72, Y));
        c = mix(c, c * tone * 2.0, uSplit);
      }
      // drawn speed lines: radial toward uSpeedCenter (mode 0) or parallel to uSpeedDir (mode 1), redrawn per uSeed
      if (uSpeed > 0.0) {
        float a, pos, N;
        if (uSpeedMode < 0.5) {
          vec2 pq = (vUv - uSpeedCenter) * vec2(aspect, 1.0);
          a = atan(pq.y, pq.x) / 6.2831853 + 0.5; pos = length(pq); N = 200.0;
        } else {
          vec2 dr = normalize(uSpeedDir + 1e-5);
          vec2 pp = (vUv - 0.5) * vec2(aspect, 1.0);
          a = dot(pp, vec2(-dr.y, dr.x)); pos = dot(pp, dr); N = 140.0;
        }
        float b = a * N, bi = floor(b), f = fract(b) - 0.5, sd = uSeed * 8.0;
        float h1 = hash12(vec2(bi, sd)), h2 = hash12(vec2(bi + 17.0, sd + 3.0)), h3 = hash12(vec2(bi + 41.0, sd + 7.0));
        float on = step(1.0 - 0.55 * min(uSpeed, 1.5), h1), line;
        if (uSpeedMode < 0.5) {
          float r0 = 0.22 + h2 * 0.35;
          float tp = smoothstep(r0, r0 + 0.25, pos);
          float w = 0.5 * tp * (0.4 + 0.6 * h3);
          line = on * tp * (1.0 - smoothstep(w * 0.7, w + 1e-4, abs(f)));
        } else {
          float s0 = h2 * 1.6 - 0.9, len = 0.3 + h3 * 0.7;
          float ins = smoothstep(s0, s0 + 0.08, pos) * (1.0 - smoothstep(s0 + len - 0.15, s0 + len, pos));
          float w = 0.35 * (0.4 + 0.6 * h3);
          line = on * ins * (1.0 - smoothstep(w * 0.7, w, abs(f)));
        }
        c = mix(c, uSpeedColor, clamp(line, 0.0, 1.0) * 0.9 * min(uSpeed, 1.0));
      }
      // impact frames: graded negative, two-ink duotone, ink silhouette on paper with burst lines
      if (uNegative > 0.0) {
        float Y = dot(clamp(c, 0.0, 1.0), LUMA);
        c = mix(c, mix(uNegDark, uNegLight, smoothstep(0.1, 0.85, 1.0 - Y)), clamp(uNegative, 0.0, 1.0));
      }
      if (uDuotone > 0.0) {
        float Y = dot(clamp(c, 0.0, 1.0), LUMA);
        c = mix(c, mix(uDuoDark, uDuoLight, smoothstep(0.12, 0.8, Y)), clamp(uDuotone, 0.0, 1.0));
      }
      if (uInk > 0.0) {
        float lum = dot(clamp(c, 0.0, 1.0), LUMA);
        float n = (hash12(floor(gl_FragCoord.xy / 3.0) + uSeed) - 0.5) * 0.06;
        float inkv = lum < uInkThreshold + n ? 1.0 : 0.0;
        if (uInkBurst > 0.0) {
          vec2 pq = (vUv - uImpactCenter) * vec2(aspect, 1.0);
          float r = length(pq);
          float a = atan(pq.y, pq.x) / 6.2831853 * 120.0;
          float bi = floor(a), f = abs(fract(a) - 0.5);
          float h = hash12(vec2(bi, uSeed * 0.37)), h2 = hash12(vec2(bi + 9.0, uSeed * 0.37));
          float r0 = 0.12 + 0.35 * h2;
          float line = step(0.42, h) * step(f, 0.5 * (h - 0.42) * smoothstep(r0, r0 + 0.3, r)) * smoothstep(r0, r0 + 0.05, r);
          inkv = max(inkv, line * clamp(uInkBurst, 0.0, 1.0));
        }
        c = mix(c, mix(uPaperColor, uInkColor, inkv), clamp(uInk, 0.0, 1.0));
      }
      if (uFlash > 0.0) c = mix(c, uFlashColor, clamp(uFlash, 0.0, 1.0));
      if (uFade > 0.0) c = mix(c, uFadeColor, clamp(uFade, 0.0, 1.0));
      gl_FragColor = vec4(c, src.a);
    }
  `,
};

/**
 * EffectComposer pass applying a `CinematicGrade` plus transient game-event effects. Insert it anywhere in a composer
 * (before `OutputPass` for HDR input, after it for display-referred input); it does not touch `PostProcessStack`.
 * Call `update(dt)` once per frame with real (unscaled) seconds so event effects decay during hitstop too.
 */
export class CinematicGradePass extends Pass {
  /** @param {{ width?: number, height?: number }} [opts] */
  constructor({ width = 1, height = 1 } = {}) {
    super();
    this.uniforms = THREE.UniformsUtils.clone(CINEMATIC_GRADE_SHADER.uniforms);
    this.material = new THREE.ShaderMaterial({
      name: "CinematicGradePass",
      uniforms: this.uniforms,
      vertexShader: CINEMATIC_GRADE_SHADER.vertexShader,
      fragmentShader: CINEMATIC_GRADE_SHADER.fragmentShader,
      depthTest: false,
      depthWrite: false,
    });
    this._fsQuad = new FullScreenQuad(this.material);
    /** Base grade (from `setGrade` or edited directly). Event effects are layered on top at render time. */
    this.grade = new CinematicGrade();
    this.clock = 0;
    /** Seed redraw rate for speed lines / ink bursts (drawn "on threes" at 24 fps by default). */
    this.redrawRate = 8;
    this._kick = 0;
    this._kickDecay = 9;
    this._aberration = 0;
    this._aberrationDecay = 7;
    this._flash = 0;
    this._flashDecay = 10;
    this._impactField = null;
    this._impactAmount = 0;
    this._impactLeft = 0;
    this._impactCenter = new THREE.Vector2(0.5, 0.5);
    this._ringAge = 0;
    this._ringDuration = 0;
    this._ringSpeed = 0;
    this._ringStrength = 0;
    this._ringWidth = 0.08;
    this._ringCenter = new THREE.Vector2(0.5, 0.5);
    this.setSize(width, height);
  }

  /** Copies a director / authored grade as the base look. */
  setGrade(grade) {
    this.grade.copy(grade);
    return this;
  }

  /**
   * Hit feedback: radial kick + chromatic split (decaying), optional shock-wave ring, white flash and impact frame.
   * @param {{ strength?: number, center?: THREE.Vector2 | number[] | null, ring?: boolean, flash?: number, impact?: "negative" | "duotone" | "ink" | "flash" | null, impactSeconds?: number }} [opts]
   */
  hit({ strength = 1, center = null, ring = true, flash = 0, impact = null, impactSeconds = 2 / 24 } = {}) {
    this._kick = Math.max(this._kick, strength);
    this._aberration = Math.max(this._aberration, strength);
    if (ring) this.shockwave(center, { strength: 0.03 * strength });
    if (flash > 0) this.flash(flash);
    if (impact) this.impact(impact, impactSeconds, 1, center);
    return this;
  }

  /**
   * Holds an impact frame (`negative`, `duotone`, `ink` or `flash`) for `seconds` of real time.
   * @param {"negative" | "duotone" | "ink" | "flash"} kind
   */
  impact(kind, seconds = 2 / 24, amount = 1, center = null) {
    const field = KIND_FIELD[kind];
    if (!field) throw new Error(`CinematicGradePass: unknown impact kind "${kind}"`);
    this._impactField = field;
    this._impactAmount = amount;
    this._impactLeft = seconds;
    if (center) this._setVec2(this._impactCenter, center);
    return this;
  }

  /** Impact frame held for the whole hitstop (pair with `TimeScaleStack.playEffect("hitstop", …)`). */
  hitstop(seconds, kind = "negative", amount = 1) {
    return this.impact(kind, seconds, amount);
  }

  /** White (or `grade.flashColor`) flash that decays exponentially at `decay` per second. */
  flash(amount = 1, decay = 10) {
    this._flash = Math.max(this._flash, amount);
    this._flashDecay = decay;
    return this;
  }

  /**
   * Starts a refracting shock-wave ring at `center` (uv); radius grows at `speed` screen heights per second.
   * @param {THREE.Vector2 | number[] | null} center
   * @param {{ speed?: number, duration?: number, strength?: number, width?: number }} [opts]
   */
  shockwave(center = null, { speed = 1.2, duration = 0.6, strength = 0.03, width = 0.08 } = {}) {
    if (center) this._setVec2(this._ringCenter, center);
    else this._ringCenter.set(0.5, 0.5);
    this._ringAge = 0;
    this._ringDuration = duration;
    this._ringSpeed = speed;
    this._ringStrength = strength;
    this._ringWidth = width;
    return this;
  }

  /** Clears every transient event effect. */
  clearEvents() {
    this._kick = 0;
    this._aberration = 0;
    this._flash = 0;
    this._impactLeft = 0;
    this._impactField = null;
    this._ringDuration = 0;
    return this;
  }

  /** Advances event effects by `dt` real seconds and refreshes the uniforms. Allocation-free. */
  update(dt = 0) {
    if (dt > 0) {
      this.clock += dt;
      this._kick *= Math.exp(-this._kickDecay * dt);
      this._aberration *= Math.exp(-this._aberrationDecay * dt);
      this._flash *= Math.exp(-this._flashDecay * dt);
      if (this._kick < 1e-4) this._kick = 0;
      if (this._aberration < 1e-4) this._aberration = 0;
      if (this._flash < 1e-4) this._flash = 0;
      if (this._impactLeft > 0) {
        this._impactLeft -= dt;
        if (this._impactLeft <= 0) this._impactField = null;
      }
      if (this._ringDuration > 0) {
        this._ringAge += dt;
        if (this._ringAge >= this._ringDuration) this._ringDuration = 0;
      }
    }
    this._sync();
    return this;
  }

  _setVec2(dst, v) {
    if (Array.isArray(v)) dst.set(v[0], v[1]);
    else dst.set(v.x, v.y);
  }

  _sync() {
    const g = this.grade, u = this.uniforms;
    u.uExposure.value = g.exposure;
    u.uKick.value = g.kick + this._kick;
    u.uAberration.value = g.aberration + this._aberration;
    if (this._ringDuration > 0) {
      const fade = 1 - this._ringAge / this._ringDuration;
      u.uRing.value.set(this._ringCenter.x, this._ringCenter.y, this._ringSpeed * this._ringAge, this._ringStrength * fade * fade);
      u.uRingWidth.value = this._ringWidth;
    } else {
      u.uRing.value.set(g.ringCenter.x, g.ringCenter.y, g.ringRadius, g.ringStrength);
      u.uRingWidth.value = g.ringWidth;
    }
    u.uSplit.value = g.split;
    u.uShadowTint.value.copy(g.shadowTint);
    u.uHighlightTint.value.copy(g.highlightTint);
    u.uSpeed.value = g.speed;
    u.uSpeedMode.value = g.speedMode;
    u.uSpeedCenter.value.copy(g.speedCenter);
    u.uSpeedDir.value.copy(g.speedDirection);
    u.uSpeedColor.value.copy(g.speedColor);
    u.uSeed.value = g.seed + Math.floor(this.clock * this.redrawRate);
    u.uNegative.value = g.negative;
    u.uNegDark.value.copy(g.negativeDark);
    u.uNegLight.value.copy(g.negativeLight);
    u.uDuotone.value = g.duotone;
    u.uDuoDark.value.copy(g.duotoneDark);
    u.uDuoLight.value.copy(g.duotoneLight);
    u.uInk.value = g.ink;
    u.uInkThreshold.value = g.inkThreshold;
    u.uInkBurst.value = g.inkBurst;
    u.uInkColor.value.copy(g.inkColor);
    u.uPaperColor.value.copy(g.paperColor);
    u.uImpactCenter.value.copy(g.impactCenter);
    u.uFlash.value = Math.max(g.flash, this._flash);
    u.uFlashColor.value.copy(g.flashColor);
    u.uFade.value = g.fade;
    u.uFadeColor.value.copy(g.fadeColor);
    if (this._impactField) {
      const f = this._impactField === "negative" ? u.uNegative : this._impactField === "duotone" ? u.uDuotone : this._impactField === "ink" ? u.uInk : u.uFlash;
      f.value = Math.max(f.value, this._impactAmount);
      if (this._impactField === "ink") u.uImpactCenter.value.copy(this._impactCenter);
    }
  }

  setSize(width, height) {
    this.uniforms.uResolution.value.set(Math.max(1, width), Math.max(1, height));
  }

  render(renderer, writeBuffer, readBuffer) {
    this._sync();
    this.uniforms.tDiffuse.value = readBuffer.texture;
    if (this.renderToScreen) {
      renderer.setRenderTarget(null);
      this._fsQuad.render(renderer);
    } else {
      renderer.setRenderTarget(writeBuffer);
      if (this.clear) renderer.clear(renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil);
      this._fsQuad.render(renderer);
    }
  }

  dispose() {
    this.material.dispose();
    this._fsQuad.dispose();
  }
}
