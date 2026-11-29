// Procedural PMREM PBR environment map baker, atmospheric sky dome, and day/dusk/night controller.
// Extracted from LEGO Batman Gotham & Forza Horizon 5 sky/lighting rigs (zero external HDRI files).
import * as THREE from "three";

export const SKY_PRESETS = {
  day: {
    topColor: 0x3b78c8,
    midColor: 0xcbe1f6,
    bottomColor: 0x52565e,
    background: 0x9bc1e6,
    fogColor: 0xb8d3ea,
    fogDensity: 0.00095,
    sunColor: 0xfff5e4,
    sunIntensity: 2.35,
    sunPosition: [140, 210, 95],
    hemiSky: 0xd8ecff,
    hemiGround: 0x4b4e57,
    hemiIntensity: 1.05,
    exposure: 1.12,
    softboxColor: 0xfff6e5,
    softboxIntensity: 4.5,
    nightEmissive: 0.08,
  },
  dusk: {
    topColor: 0x1e2c54,
    midColor: 0xd97d54,
    bottomColor: 0x2d2430,
    background: 0x7b4c57,
    fogColor: 0x9c6258,
    fogDensity: 0.0013,
    sunColor: 0xff9a52,
    sunIntensity: 1.75,
    sunPosition: [-180, 68, 120],
    hemiSky: 0xffb38a,
    hemiGround: 0x2d2533,
    hemiIntensity: 0.72,
    exposure: 1.06,
    softboxColor: 0xffaa66,
    softboxIntensity: 3.4,
    nightEmissive: 0.65,
  },
  night: {
    topColor: 0x0a132a,
    midColor: 0x192845,
    bottomColor: 0x090c13,
    background: 0x0e182d,
    fogColor: 0x132038,
    fogDensity: 0.00165,
    sunColor: 0x8fb4ff,
    sunIntensity: 0.95,
    sunPosition: [-110, 165, -80],
    hemiSky: 0x3a5280,
    hemiGround: 0x111520,
    hemiIntensity: 0.55,
    exposure: 1.0,
    softboxColor: 0x7ca4e8,
    softboxIntensity: 2.2,
    nightEmissive: 1.35,
  },
};

function resolvePreset(presetOrName) {
  if (typeof presetOrName === "string") {
    return SKY_PRESETS[presetOrName] || SKY_PRESETS.day;
  }
  return { ...SKY_PRESETS.day, ...(presetOrName || {}) };
}

/**
 * Creates a lightweight shader sky dome mesh (`BackSide` sphere) with live uniform updates.
 */
export function createSkyDome(presetOrName = "day", { radius = 900 } = {}) {
  const p = resolvePreset(presetOrName);
  const geo = new THREE.SphereGeometry(radius, 24, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      topCol: { value: new THREE.Color(p.topColor) },
      midCol: { value: new THREE.Color(p.midColor) },
      botCol: { value: new THREE.Color(p.bottomColor) },
    },
    vertexShader: `
      varying vec3 vPos;
      void main() {
        vPos = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 topCol, midCol, botCol;
      varying vec3 vPos;
      void main() {
        float h = vPos.y;
        vec3 col = h >= 0.0
          ? mix(midCol, topCol, pow(h, 0.6))
          : mix(midCol, botCol, pow(-h, 0.5));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "procedural_sky_dome";
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * Generates a procedural PMREM environment texture (gradient sky + specular studio/sun softbox panels)
 * so glossy PBR plastic, car paint, and metal materials reflect crisp highlights without external HDRIs.
 */
export function buildProceduralEnvMap(renderer, presetOrName = "day") {
  const p = resolvePreset(presetOrName);
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.add(createSkyDome(p, { radius: 50 }));

  const softboxMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(p.softboxColor).multiplyScalar(p.softboxIntensity),
  });
  const mainPanel = new THREE.Mesh(new THREE.PlaneGeometry(24, 14), softboxMat);
  mainPanel.position.set(22, 26, 16);
  mainPanel.lookAt(0, 0, 0);
  envScene.add(mainPanel);

  const rimMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(p.hemiSky).multiplyScalar(p.softboxIntensity * 0.45),
  });
  const rimPanel = new THREE.Mesh(new THREE.PlaneGeometry(32, 10), rimMat);
  rimPanel.position.set(-26, 14, -20);
  rimPanel.lookAt(0, 0, 0);
  envScene.add(rimPanel);

  const rt = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();
  return rt;
}

/**
 * Orchestrates sky dome, fog, directional sun, hemisphere fill, PMREM IBL cache,
 * and emissive window/street-lamp materials across day / dusk / night presets.
 */
export class TimeOfDayController {
  constructor({
    scene,
    renderer = null,
    skyDome = null,
    sunLight = null,
    hemiLight = null,
    emissiveMaterials = [],
    nightLights = [],
    presets = SKY_PRESETS,
  }) {
    this.scene = scene;
    this.renderer = renderer;
    this.skyDome = skyDome;
    this.sunLight = sunLight;
    this.hemiLight = hemiLight;
    this.emissiveMaterials = emissiveMaterials;
    this.nightLights = nightLights;
    this.presets = { ...SKY_PRESETS, ...presets };
    this.currentPreset = "day";
    this._envCache = new Map();
  }

  applyPreset(name) {
    const p = this.presets[name] || this.presets.day;
    this.currentPreset = name;

    if (this.scene) {
      this.scene.background = new THREE.Color(p.background);
      if (this.scene.fog && this.scene.fog.isFogExp2) {
        this.scene.fog.color.setHex(p.fogColor);
        this.scene.fog.density = p.fogDensity;
      } else {
        this.scene.fog = new THREE.FogExp2(p.fogColor, p.fogDensity);
      }
    }

    if (this.skyDome?.material?.uniforms) {
      const u = this.skyDome.material.uniforms;
      u.topCol?.value.setHex(p.topColor);
      u.midCol?.value.setHex(p.midColor);
      u.botCol?.value.setHex(p.bottomColor);
    }

    if (this.sunLight) {
      this.sunLight.color.setHex(p.sunColor);
      this.sunLight.intensity = p.sunIntensity;
      if (p.sunPosition) this.sunLight.position.set(p.sunPosition[0], p.sunPosition[1], p.sunPosition[2]);
    }

    if (this.hemiLight) {
      this.hemiLight.color.setHex(p.hemiSky);
      this.hemiLight.groundColor.setHex(p.hemiGround);
      this.hemiLight.intensity = p.hemiIntensity;
    }

    if (this.renderer) {
      this.renderer.toneMappingExposure = p.exposure;
      if (this.scene && typeof this.renderer.getContext === "function") {
        let rt = this._envCache.get(name);
        if (!rt) {
          rt = buildProceduralEnvMap(this.renderer, p);
          this._envCache.set(name, rt);
        }
        this.scene.environment = rt.texture;
      }
    }

    const emissiveOn = p.nightEmissive ?? 0;
    for (const m of this.emissiveMaterials) {
      if (m && "emissiveIntensity" in m) m.emissiveIntensity = emissiveOn;
    }
    const showNightLights = emissiveOn >= 0.5;
    for (const l of this.nightLights) {
      if (l) l.visible = showNightLights;
    }

    return p;
  }

  dispose() {
    for (const rt of this._envCache.values()) rt?.dispose?.();
    this._envCache.clear();
  }
}
