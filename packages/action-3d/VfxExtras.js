// Auxiliary visual effects: Niagara unitless FlashLights pool, skinned-mesh snapshot afterimages (Ghosts),
// directional screen blur/glitch pass (ScreenPass), and 3D socket-oriented crescent slash arcs (Arcs).
import * as THREE from "three";
import { curveAt } from "./math.js";

const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _fwd = new THREE.Vector3();

/** Samples a packed LUT `{ lut, stride, n }` at normalised age `k` (`0..1`), component `c`. */
export function lutAt(cv, k, c = 0) {
  const n = cv.n;
  const x = Math.min(1, Math.max(0, k)) * (n - 1);
  const j = x | 0;
  const f = x - j;
  const s = cv.stride;
  const L = cv.lut;
  return j >= n - 1 ? L[(n - 1) * s + c] : L[j * s + c] + (L[(j + 1) * s + c] - L[j * s + c]) * f;
}

const ATTENUATION = "float getDistanceAttenuation( const in float lightDistance, const in float cutoffDistance, const in float decayExponent ) {";

/** Patches Three.js `lights_pars_begin` so negative `decay` evaluates UE unitless `RadialAttenuation`. */
export function installUnitlessFalloff() {
  const chunk = THREE.ShaderChunk.lights_pars_begin;
  if (chunk.includes("UE unitless")) return;
  if (!chunk.includes(ATTENUATION)) throw new Error("three lights_pars_begin changed: getDistanceAttenuation not found");
  THREE.ShaderChunk.lights_pars_begin = chunk.replace(ATTENUATION, `${ATTENUATION}
\tif ( decayExponent < 0.0 ) return pow( 1.0 - saturate( pow2( lightDistance / cutoffDistance ) ), -decayExponent ); // UE unitless`);
}

/**
 * Fixed pool of point lights driven by Niagara light curves (selecting the brightest active flashes).
 * Opt-in: `attachManyLights(buffer)` feeds every active flash into a `ManyLightBuffer` (ReSTIR direct lighting)
 * instead of the top-N PointLights.
 */
export class FlashLights {
  constructor(scene, count, curves) {
    installUnitlessFalloff();
    this.curves = curves;
    this.lights = Array.from({ length: count }, () => {
      const l = new THREE.PointLight(0xffffff, 0, 1, -1);
      scene.add(l);
      return l;
    });
    this.list = [];
    this.manyLights = null;
    /** Flashes that found no free `ManyLightBuffer` slot this update (lit by the PointLight pool instead). */
    this.overflow = 0;
    this._overflow = [];
  }

  /**
   * Routes all active flashes to `buffer` (a `ManyLightBuffer`): each flash holds a stable slot for its lifetime
   * (so temporal reservoir reuse can follow it). The PointLight pool only lights flashes that did not get a slot
   * (buffer full; counted in `overflow`). Pass `null` to return to the top-N PointLights.
   */
  attachManyLights(buffer) {
    if (this.manyLights) for (const x of this.list) this.manyLights.release(x.slot);
    this.manyLights = buffer;
    for (const x of this.list) x.slot = buffer ? buffer.allocate() : -1;
  }

  add(p, color, radius, exponent, life, curve = -1) {
    const slot = this.manyLights ? this.manyLights.allocate() : -1;
    this.list.push({ p: p.clone(), color, radius, exponent, life, curve, t: 0, now: 0, slot });
  }

  update(dt) {
    const many = this.manyLights;
    let w = 0;
    for (const x of this.list) {
      x.t += dt;
      if (x.t >= x.life) {
        if (many) many.release(x.slot);
        continue;
      }
      const k = x.t / x.life;
      x.now = x.curve >= 0 ? lutAt(this.curves[x.curve], k) : 1 - k;
      this.list[w++] = x;
    }
    this.list.length = w;
    if (!many) {
      this._light(this.list);
      return;
    }
    const over = this._overflow;
    over.length = 0;
    for (let i = 0; i < w; i++) {
      const x = this.list[i];
      if (x.slot < 0) x.slot = many.allocate(); // slots freed by expired flashes
      if (x.slot < 0) { over.push(x); continue; }
      const s = Math.max(0, x.now);
      many.set(x.slot, x.p.x, x.p.y, x.p.z, x.radius, x.color[0] * s, x.color[1] * s, x.color[2] * s, x.exponent);
    }
    this.overflow = over.length;
    this._light(over);
  }

  // Assigns the brightest flashes of `list` to the PointLight pool (sorts `list` in place when it overflows).
  _light(list) {
    if (list.length > this.lights.length) {
      list.sort((a, b) => b.now * Math.max(...b.color) - a.now * Math.max(...a.color));
    }
    this.lights.forEach((l, i) => {
      const x = list[i];
      if (!x) { l.intensity = 0; return; }
      const top = Math.max(...x.color);
      l.position.copy(x.p);
      l.distance = x.radius;
      l.decay = -x.exponent;
      l.color.setRGB(x.color[0] / top, x.color[1] / top, x.color[2] / top);
      l.intensity = top * Math.max(0, x.now);
    });
  }

  clear() {
    if (this.manyLights) for (const x of this.list) this.manyLights.release(x.slot);
    this.list.length = 0;
    this.overflow = 0;
    for (const l of this.lights) l.intensity = 0;
  }
}

export class Ghosts {
  constructor(sceneOrHost, cfg = {}) {
    this.scene = sceneOrHost?.isScene ? sceneOrHost : sceneOrHost.r.scene;
    this.cfg = cfg;
    this.list = [];
    this.mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color().setRGB(...(cfg.color || [0.55, 0.62, 0.7])),
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
      blending: THREE.NormalBlending,
    });
  }

  spawn(animator, setting) {
    const S = this.cfg.settings?.[setting] || this.cfg.settings?.default;
    if (!S) return;
    const root = new THREE.Group();
    root.matrixAutoUpdate = false;
    const mat = this.mat.clone();
    animator.model.updateMatrixWorld(true);
    animator.model.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      let g;
      if (o.isSkinnedMesh) {
        const sk = o.skeleton;
        const frozen = new THREE.Skeleton(sk.bones, sk.boneInverses);
        frozen.boneMatrices.set(sk.boneMatrices.subarray(0, frozen.boneMatrices.length));
        frozen.update = () => {};
        g = new THREE.SkinnedMesh(o.geometry, mat);
        g.bindMode = o.bindMode;
        g.bind(frozen, o.bindMatrix);
        g.skeleton.update = frozen.update;
      } else {
        g = new THREE.Mesh(o.geometry, mat);
      }
      g.matrixAutoUpdate = false;
      g.matrix.copy(o.matrixWorld);
      g.frustumCulled = false;
      g.renderOrder = 9;
      root.add(g);
    });
    this.scene.add(root);
    this.list.push({ root, mat, t: 0, S });
  }

  update(dt) {
    let w = 0;
    for (const gh of this.list) {
      gh.t += dt;
      const a = curveAt(gh.S.opacity, gh.t, 0);
      if (gh.t >= gh.S.opacity[gh.S.opacity.length - 1][0] || a <= 0.002) {
        this.dispose(gh);
        continue;
      }
      gh.mat.opacity = a;
      this.list[w++] = gh;
    }
    this.list.length = w;
  }

  dispose(gh) {
    this.scene.remove(gh.root);
    gh.root.traverse((o) => { if (o.isSkinnedMesh) o.skeleton.boneTexture?.dispose(); });
    gh.mat.dispose();
  }

  clear() {
    for (const gh of this.list) this.dispose(gh);
    this.list.length = 0;
  }
}

export class ScreenPass {
  constructor(sceneOrHost, cameraOrScreen, screenOrCfg, maybeCfg) {
    let scene, camera, screen, cfg;
    if (cameraOrScreen?.isCamera || arguments.length >= 4) {
      scene = sceneOrHost;
      camera = cameraOrScreen;
      screen = screenOrCfg;
      cfg = maybeCfg || {};
    } else {
      scene = sceneOrHost.r.scene;
      camera = sceneOrHost.r.camera;
      screen = cameraOrScreen;
      cfg = screenOrCfg || {};
    }
    this.scene = scene;
    this.camera = camera;
    this.screen = screen;
    this.cfg = cfg;
    this.t = -1;
    this.S = null;
    this.ch = null;
    this.uniforms = {
      uScreen: { value: null },
      uRes: { value: screen.res },
      uBlur: { value: 0 },
      uGlitch: { value: 0 },
      uDir: { value: new THREE.Vector2(1, 0) },
      uCenter: { value: new THREE.Vector2(0.5, 0.5) },
      uRadius: { value: 0.2 },
      uTime: { value: 0 },
      uTiling: { value: cfg.glitchTiling ?? 10 },
      uShape: { value: cfg.shapeGlitch ?? 0.55 },
    };
    screen.users.push(this.uniforms.uScreen);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      vertexShader: "void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: /* glsl */ `
        uniform sampler2D uScreen; uniform vec2 uRes, uDir, uCenter; uniform float uBlur, uGlitch, uTime, uTiling, uShape, uRadius;
        float h1(float x) { return fract(sin(x * 91.17) * 43758.5453); }
        void main() {
          vec2 uv = gl_FragCoord.xy / uRes;
          vec2 d = (uv - uCenter) * vec2(uRes.x / uRes.y, 1.0);
          float mask = 1.0 - smoothstep(uRadius * 0.6, uRadius * 1.6, length(d));
          if (mask < 0.002) discard;
          float slice = floor(uv.y * uTiling * 4.0), tick = floor(uTime * 24.0);
          float g = (h1(slice + tick * 7.0) - 0.5) * step(1.0 - uShape * 0.6, h1(slice * 3.1 + tick));
          vec2 o = vec2(g * uGlitch * 0.03, 0.0) * mask;
          vec3 c = vec3(0.0);
          for (int i = 0; i < 8; i++) c += texture2D(uScreen, uv + o + uDir * uBlur * mask * (float(i) / 7.0 - 0.5) * 2.0).rgb;
          gl_FragColor = vec4(c / 8.0, mask);
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1000;
    this.mesh.visible = false;
    this.mesh.onBeforeRender = (r) => screen.grab(r, true);
    scene.add(this.mesh);
  }

  trigger(setting, ch) {
    const S = this.cfg.settings?.[setting];
    if (!S) return;
    this.S = S;
    this.ch = ch;
    this.t = 0;
  }

  update(dt) {
    if (!this.S || this.t < 0) { this.mesh.visible = false; return; }
    this.t += dt;
    const blur = curveAt(this.S.blur, this.t, 0);
    const glitch = curveAt(this.S.glitch, this.t, 0);
    const end = Math.max(this.S.blur.at(-1)[0], this.S.glitch.at(-1)[0]);
    if (this.t > end || this.screen.failed) { this.t = -1; this.mesh.visible = false; return; }
    const cam = this.camera, ch = this.ch;
    _v.copy(ch.position); _v.y += 1.0; _v.project(cam);
    _w.copy(ch.position); _w.y += 2.0; _w.project(cam);
    this.uniforms.uCenter.value.set(_v.x * 0.5 + 0.5, _v.y * 0.5 + 0.5);
    this.uniforms.uRadius.value = Math.min(0.6, Math.max(0.08, Math.abs(_w.y - _v.y) * 0.5 * 1.4));
    const f = ch.forward ? ch.forward(_fwd) : _fwd.set(0, 0, 1);
    const dx = this.S.dir?.[0] ?? -1;
    _w.copy(ch.position).addScaledVector(f, dx).setY(ch.position.y + 1.0).project(cam);
    const sx = (_w.x - _v.x) * cam.aspect, sy = _w.y - _v.y, l = Math.hypot(sx, sy) || 1;
    this.uniforms.uDir.value.set(sx / l, sy / l);
    this.uniforms.uBlur.value = blur;
    this.uniforms.uGlitch.value = glitch;
    this.uniforms.uTime.value += dt;
    this.mesh.visible = blur > 1e-4 || glitch > 1e-3;
  }

  clear() {
    this.t = -1;
    this.S = null;
    this.mesh.visible = false;
  }
}

export class Arcs {
  constructor(sceneOrHost, tex) {
    this.scene = sceneOrHost?.isScene ? sceneOrHost : sceneOrHost.r.scene;
    this.list = [];
    const seg = 40, inner = 0.55, t0 = -Math.PI * 0.62, t1 = Math.PI * 0.62;
    const pos = [], uv = [], idx = [];
    for (let i = 0; i <= seg; i++) {
      const u = i / seg, a = t0 + (t1 - t0) * u, c = Math.cos(a), s = Math.sin(a);
      const w = Math.sin(Math.PI * Math.min(1, u * 1.25)) * (1 - inner);
      pos.push(s * (1 - w), 0, c * (1 - w), s, 0, c);
      uv.push(u, 0, u, 1);
      if (i < seg) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    this.geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    this.geo.setIndex(idx);
    this.mat = new THREE.ShaderMaterial({
      uniforms: { map: { value: tex }, uColor: { value: new THREE.Color() }, uAlpha: { value: 1 }, uWipe: { value: 0 } },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: `uniform sampler2D map; uniform vec3 uColor; uniform float uAlpha, uWipe; varying vec2 vUv;
        void main(){
          float m = texture2D(map, vec2(clamp(vUv.x - uWipe + 0.5, 0.0, 1.0), vUv.y)).r * smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.75, vUv.y);
          gl_FragColor = vec4(uColor * m * uAlpha, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      forceSinglePass: true,
      blending: THREE.AdditiveBlending,
    });
  }

  spawn(p, fwd, em, s, arcQuat = null) {
    const mesh = new THREE.Mesh(this.geo, this.mat.clone());
    mesh.material.uniforms.map.value = this.mat.uniforms.map.value;
    mesh.material.uniforms.uColor.value.setRGB(...(em.color || [1, 1, 1]));
    mesh.renderOrder = 13;
    mesh.frustumCulled = false;
    mesh.position.copy(p);
    if (arcQuat) mesh.quaternion.copy(arcQuat);
    else mesh.rotation.y = fwd ? Math.atan2(fwd.x, fwd.z) : 0;
    this.scene.add(mesh);
    const life = Array.isArray(em.life) ? em.life[0] : em.life ?? 0.35;
    this.list.push({ mesh, t: 0, life, s0: em.size[0] * s, s1: em.size[1] * s, a0: em.alpha ?? 1 });
  }

  update(dt) {
    let w = 0;
    for (const a of this.list) {
      a.t += dt;
      const k = a.t / a.life;
      if (k >= 1) { this.scene.remove(a.mesh); a.mesh.material.dispose(); continue; }
      const sc = a.s0 + (a.s1 - a.s0) * Math.sqrt(k);
      a.mesh.scale.set(sc, 1, sc);
      const u = a.mesh.material.uniforms;
      u.uAlpha.value = a.a0 * (k < 0.15 ? k / 0.15 : 1 - (k - 0.15) / 0.85);
      u.uWipe.value = k * 0.6;
      this.list[w++] = a;
    }
    this.list.length = w;
  }

  clear() {
    for (const a of this.list) { this.scene.remove(a.mesh); a.mesh.material.dispose(); }
    this.list.length = 0;
  }
}
