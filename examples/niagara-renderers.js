// Niagara renderer showcase: real renderer entries (raw systems), recipes, textures, meshes and VAT data
// from wukong-all extract/artifacts/vfx2, driven by synthetic particle data written into the emulator's
// data contract ({count, floatComponents, intComponents, halfComponents} + particleDataSet layout).
import * as THREE from "three";
import { NiagaraRenderers, NiagaraSceneCapture } from "../packages/action-3d/niagara/NiagaraRenderers.js";

const Q = new URLSearchParams(location.search);
const VFX2 = Q.get("vfx2") ?? "/vfx2/";
const VIEW = Q.get("view") ?? "overview";
const FIXED_T = Q.has("t") ? +Q.get("t") : null;
const statsEl = document.getElementById("stats");

// ---------------------------------------------------------------------------------------------
// Synthetic emitter (emulator contract)

const hash = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const BIND_ROLES = {
  PositionBinding: "position", VelocityBinding: "velocity", ColorBinding: "color", DecalColorBinding: "color",
  SpriteSizeBinding: "size", SpriteRotationBinding: "rotation", SubImageIndexBinding: "subimage", NormalizedAgeBinding: "age",
  MaterialRandomBinding: "random", DynamicMaterialBinding: "dyn0", DynamicMaterial1Binding: "dyn1", DynamicMaterial2Binding: "dyn2",
  DynamicMaterial3Binding: "dyn3", ScaleBinding: "scale", DecalSizeBinding: "scale", MeshOrientationBinding: "orient",
  DecalOrientationBinding: "orient", SpriteFacingBinding: "facing", RibbonFacingBinding: "facing", SpriteAlignmentBinding: "align",
  RibbonIdBinding: "ribbonId", RibbonLinkOrderBinding: "link", RibbonWidthBinding: "width", RibbonTwistBinding: "twist",
  RadiusBinding: "radius", LightExponentBinding: "exponent", LightRenderingEnabledBinding: "enabled", DecalVisibleBinding: "enabled",
  EnabledBinding: "enabled", DecalFadeBinding: "fade", CameraOffsetBinding: "camOffset", MeshIndexBinding: "meshIndex",
};
const PROPERTY_ROLES = { RelativeLocation: "position", LightColor: "color", Intensity: "intensity", AttenuationRadius: "radius", Temperature: "temperature" };
const DEFAULTS = {
  color: [1, 1, 1, 1], size: [50, 50], dyn0: [1, 1, 1, 1], dyn1: [1, 1, 1, 1], dyn2: [1, 1, 1, 1], dyn3: [1, 1, 1, 1], scale: [1, 1, 1],
  orient: [0, 0, 0, 1], enabled: [1], fade: [1], width: [50], radius: [300], exponent: [2], intensity: [8], temperature: [6500],
};

class SyntheticEmitter {
  constructor(raw, emitterName, rendererIndex, capacity) {
    const em = raw.emitters.find((e) => e.found && e.name === emitterName);
    if (!em) throw new Error(`${raw.name}: emitter ${emitterName} not found`);
    this.name = `${raw.name}/${emitterName}`;
    const ds = em.particleDataSet;
    this.layout = ds.variables;
    this.renderers = rendererIndex === "all" ? em.renderers.filter(Boolean) : [em.renderers[rendererIndex]];
    this.otherExports = raw.otherExports;
    this.localSpace = false;
    this.capacity = capacity;
    this.data = {
      count: 0,
      floatComponents: Array.from({ length: ds.totalFloatComponents }, () => new Float32Array(capacity)),
      intComponents: Array.from({ length: ds.totalInt32Components }, () => new Int32Array(capacity)),
      halfComponents: Array.from({ length: ds.totalHalfComponents }, () => new Float32Array(capacity)),
    };
    const vars = new Map(ds.variables.map((v) => [v.name, v]));
    this.roles = new Map();
    const addRole = (role, varName) => {
      if (!varName || !varName.startsWith("Particles.")) return;
      const v = vars.get(varName.slice(10));
      if (!v) return;
      if (!this.roles.has(role)) this.roles.set(role, []);
      if (!this.roles.get(role).includes(v)) this.roles.get(role).push(v);
    };
    for (const r of this.renderers) {
      for (const [b, role] of Object.entries(BIND_ROLES)) addRole(role, r.bindings?.[b]?.var);
      for (const pb of r.props?.PropertyBindings ?? []) addRole(PROPERTY_ROLES[pb.PropertyName], pb.AttributeBinding?.ParamMapVariable?.Name);
    }
    this.ageVar = vars.get("Age") ?? null;
    this.params = new Map();
    for (const p of raw.system?.userParameters?.parameters ?? []) if (p.value !== undefined) this.params.set(p.name, p.value);
  }
  getParameter(name) { return this.params.get(name); }
  /** Writes `values` for `role` of particle i into every bound attribute. */
  set(role, i, values) {
    const list = this.roles.get(role);
    if (!list) return;
    const d = this.data;
    for (const v of list) {
      if (v.numFloat) for (let k = 0; k < v.numFloat; k++) d.floatComponents[v.floatStart + k][i] = values[k] ?? 0;
      else if (v.numHalf) for (let k = 0; k < v.numHalf; k++) d.halfComponents[v.halfStart + k][i] = values[k] ?? 0;
      else if (v.numInt) for (let k = 0; k < v.numInt; k++) d.intComponents[v.intStart + k][i] = Math.round(values[k] ?? 0);
    }
  }
  step(t, pattern, at) {
    const n = Math.min(pattern.count, this.capacity);
    this.data.count = n;
    const p = {};
    for (let i = 0; i < n; i++) {
      for (const k of Object.keys(p)) delete p[k];
      p.random = [hash(i + 1)];
      pattern.fn(i, n, t, p);
      for (const [role, def] of Object.entries(DEFAULTS)) if (!(role in p)) p[role] = def;
      if (p.position) p.position = [p.position[0] + at[0], p.position[1] + at[1], p.position[2] + at[2]];
      else p.position = at;
      for (const role of this.roles.keys()) if (p[role] !== undefined) this.set(role, i, p[role]);
      if (this.ageVar && p.ageSeconds !== undefined) this.data.floatComponents[this.ageVar.floatStart][i] = p.ageSeconds;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Patterns (UE cm, Z up; `at` added by the emitter)

const life = (i, n, t, L) => ((i / n) + t / L) % 1;
const dir = (i, up = 0.5) => { const a = hash(i * 3.1) * 6.283, z = up + (1 - up) * (hash(i * 7.7) * 2 - 1); const r = Math.sqrt(Math.max(0, 1 - z * z)); return [Math.cos(a) * r, Math.sin(a) * r, z]; };
const axisQuat = (ax, ay, az, ang) => { const l = Math.hypot(ax, ay, az) || 1, s = Math.sin(ang / 2); return [ax / l * s, ay / l * s, az / l * s, Math.cos(ang / 2)]; };
const frames = (desc) => (desc.settings?.SubImageSize?.X ?? 1) * (desc.settings?.SubImageSize?.Y ?? 1);

const P = {
  sparks: { count: 160, fn(i, n, t, p) { const a = life(i, n, t, 1.2), d = dir(i, 0.3), s = 700 * (1 - 0.6 * a); p.position = [d[0] * 500 * a, d[1] * 500 * a, 120 + d[2] * 500 * a - 300 * a * a]; p.velocity = [d[0] * s, d[1] * s, d[2] * s - 600 * a]; p.size = [4, 30]; p.color = [6, 2.5, 0.6, 1 - a]; p.age = [a]; } },
  smoke: { count: 48, fn(i, n, t, p, f = 64) { const a = life(i, n, t, 3.5); p.position = [(hash(i) - 0.5) * 120, (hash(i + 9) - 0.5) * 120, 40 + a * 380]; p.size = [90 + 260 * a, 90 + 260 * a]; p.rotation = [hash(i) * 360 + a * 60]; p.subimage = [a * (f - 1)]; p.color = [0.55, 0.52, 0.5, Math.min(1, a * 5) * (1 - a)]; p.age = [a]; } },
  refraction: { count: 3, fn(i, n, t, p) { const a = life(i, n, t, 2); p.position = [0, (i - 1) * 120, 200]; p.size = [200 + 200 * a, 200 + 200 * a]; p.color = [1, 1, 1, 1 - a]; p.age = [a]; } },
  flipbook: { count: 6, fn(i, n, t, p, f = 16) { p.position = [0, (i - 2.5) * 45, 120 + 60 * Math.sin(i)]; p.size = [140, 140]; p.rotation = [i * 60]; p.subimage = [Math.floor(t * 18 + i * 5) % f]; p.color = [1.5, 1.6, 3, 1]; p.age = [(t * 0.5 + i / 6) % 1]; } },
  rings: { count: 4, fn(i, n, t, p) { const a = life(i, n, t, 1.6); p.position = [0, 0, 150]; p.size = [80 + 420 * a, 80 + 420 * a]; p.align = [0, 0, 1]; p.facing = [-1, 0, 0]; p.color = [1.4, 1.1, 0.6, 1 - a]; p.age = [a]; } },
  flare: { count: 4, fn(i, n, t, p) { p.position = [0, (i - 1.5) * 90, 160]; p.size = [220, 220]; p.color = [1.5, 0.9, 0.4, 0.7 + 0.3 * Math.sin(t * 3 + i)]; p.dyn0 = [hash(i), 1, 1, 1]; } },
  fire: { count: 36, fn(i, n, t, p, f = 64) { const a = life(i, n, t, 1.4); p.position = [(hash(i) - 0.5) * 60, (hash(i + 4) - 0.5) * 60, 30 + a * 220]; p.size = [70 + 120 * a, 70 + 120 * a]; p.rotation = [hash(i * 2) * 360]; p.subimage = [a * (f - 1)]; p.color = [4 * (1 - a) + 0.4, 1.5 * (1 - a) + 0.35, 0.3, (1 - a)]; p.dyn0 = [1 - a * 0.7, 1, 1, 1]; p.age = [a]; } },
  stones: { count: 40, fn(i, n, t, p) { const a = life(i, n, t, 1.6), d = dir(i, 0.6); p.position = [d[0] * 300 * a, d[1] * 300 * a, 60 + d[2] * 450 * a - 500 * a * a]; p.size = [18 + 20 * hash(i), 18 + 20 * hash(i)]; p.facing = dir(i * 5 + Math.floor(t * 4), 0); p.subimage = [i % 16]; p.rotation = [t * 200 + i * 30]; p.velocity = [d[0], d[1], d[2] - a]; p.age = [a]; } },
  snow: { count: 90, fn(i, n, t, p) { const a = life(i, n, t, 1.3), d = dir(i, 0.5); p.position = [d[0] * 400 * a, d[1] * 400 * a, 80 + d[2] * 300 * a - 200 * a * a]; p.velocity = [d[0] * 400, d[1] * 400, d[2] * 300 - 400 * a]; p.size = [10, 22]; p.subimage = [i % 8]; p.color = [1, 1, 1, 1 - a]; p.age = [a]; } },
  dust: { count: 30, fn(i, n, t, p, f = 64) { const a = life(i, n, t, 2.5), d = dir(i, 0); p.position = [d[0] * 250 * a, d[1] * 250 * a, 40 + 80 * a]; p.size = [150 + 250 * a, 150 + 250 * a]; p.rotation = [hash(i) * 360]; p.subimage = [a * (f - 1)]; p.color = [0.8, 0.72, 0.6, (1 - a) * Math.min(1, a * 6)]; p.age = [a]; } },
  rocks: { count: 24, fn(i, n, t, p) { const a = life(i, n, t, 1.8), d = dir(i, 0.6); p.position = [d[0] * 350 * a, d[1] * 350 * a, 40 + d[2] * 500 * a - 550 * a * a]; p.orient = axisQuat(hash(i), hash(i + 1), hash(i + 2), t * 4 + i); const s = 0.25 + 0.4 * hash(i * 9); p.scale = [s, s, s]; p.velocity = [d[0], d[1], d[2]]; p.age = [a]; p.dyn0 = [1, 0, 1, 1]; /* Temp, EmissiveBrightness = 0 (cold rock), OpacityMask, Dissolve */ } },
  shockwave: { count: 2, fn(i, n, t, p) { const a = life(i, n, t, 1.6); const s = 0.6 + 3.2 * a; p.position = [0, 0, 120]; p.scale = [s, s, s]; p.color = [1, 1, 1, 1 - a]; p.dyn0 = [1, 1, 1, 1]; p.age = [a]; } },
  disc: { count: 2, fn(i, n, t, p) { const a = life(i, n, t, 1.2); const s = 1 + 3 * a; p.position = [0, (i - 0.5) * 220, 160]; p.scale = [s, s, s]; p.orient = axisQuat(0, 1, 0, Math.PI / 2); p.color = [2.2, 1.4, 0.7, 1 - a]; p.age = [a]; p.dyn0 = [0.2, 1, 1, 1]; } },
  arcs: { count: 5, fn(i, n, t, p) { p.position = [0, 0, 160]; p.orient = axisQuat(hash(i + Math.floor(t * 10)), hash(i * 3 + 1), hash(i * 5 + 2), hash(i * 7 + Math.floor(t * 10)) * 6.28); p.scale = [1.2, 1.2, 1.2]; p.color = [1.5, 1.8, 4, 1]; p.age = [(t * 2 + i / 5) % 1]; } },
  wind: { count: 2, fn(i, n, t, p) { const a = life(i, n, t, 1.0); p.position = [0, 0, 120 + i * 60]; p.orient = axisQuat(0, 0, 1, t * 3 + i * 2); p.scale = [1, 1, 1]; p.color = [1.2, 1.4, 1.8, 1 - a]; p.age = [a]; } },
  vat: { count: 1, fn(i, n, t, p) { const a = (t / 2.5) % 1; p.position = [0, 0, 0]; p.scale = [0.35, 0.35, 0.35]; p.color = [0.6, 0.05, 0.04, 1]; p.age = [a]; p.ageSeconds = a * 2.5; p.dyn0 = [a * 32, 1, 1, 1]; } },
  trail: { count: 48, fn(i, n, t, p) { const k = i / (n - 1), ang = t * 2.4 - k * 2.6; p.position = [Math.cos(ang) * 180, Math.sin(ang) * 180, 150 + 60 * Math.sin(t * 1.3 - k * 3)]; p.link = [i]; p.ribbonId = [0, 0]; p.width = [70 * (1 - k * 0.8)]; p.facing = [0, 0, 1]; p.color = [0.5, 0.35, 0.2, 1 - k]; p.age = [k]; } },
  bolts: { count: 60, fn(i, n, t, p) { const r = Math.floor(i / 20), k = (i % 20) / 19, seed = Math.floor(t * 12) * 13 + r * 7 + (i % 20); p.position = [(hash(seed) - 0.5) * 40, -200 + 400 * k, 60 + r * 90 + (hash(seed + 5) - 0.5) * 60 * Math.sin(k * 3.14)]; p.ribbonId = [r, 0]; p.link = [i % 20]; p.width = [24]; p.color = [1.4, 1.6, 4, 1]; p.age = [k]; } },
  tube: { count: 40, fn(i, n, t, p) { const k = i / (n - 1), ang = k * 9 + t; p.position = [Math.cos(ang) * 90, Math.sin(ang) * 90, 40 + k * 300]; p.link = [i]; p.width = [36]; p.color = [0.5, 1.2, 0.4, 1]; p.age = [k]; p.twist = [k * 4]; } },
  branch: { count: 30, fn(i, n, t, p) { const k = i / (n - 1), s = Math.floor(t * 8); p.position = [(hash(s + i) - 0.5) * 50, (k - 0.5) * 500, 160 + (hash(s * 3 + i) - 0.5) * 70]; p.link = [i]; p.width = [40]; p.color = [2, 1.2, 3, 1]; p.dyn0 = [1, 1, 1, 1]; p.age = [k]; } },
  lights: { count: 3, fn(i, n, t, p) { const a = t * 1.2 + i * 2.09; p.position = [Math.cos(a) * 260, Math.sin(a) * 260, 90]; p.color = [[4, 1.2, 0.3, 1], [0.4, 1.5, 5, 1], [0.6, 4, 0.8, 1]][i]; p.radius = [700]; p.exponent = [2]; p.enabled = [1]; } },
  components: { count: 2, fn(i, n, t, p) { p.position = [0, (i - 0.5) * 420, 80 + 40 * Math.sin(t * 2 + i)]; p.color = [1, 0.6, 0.3, 1]; p.intensity = [6000]; p.radius = [600]; p.temperature = [2500 + i * 4000]; p.enabled = [1]; } },
  decals: { count: 3, fn(i, n, t, p) { p.position = [0, (i - 1) * 380, 0]; p.scale = [400, 360, 360]; p.fade = [0.5 + 0.5 * Math.sin(t * 1.5 + i * 2)]; p.color = [1, 1, 1, 1]; p.orient = [0, Math.SQRT1_2, 0, Math.SQRT1_2]; p.enabled = [1]; } },
};

// UE placement: sprites row X=0, meshes X=900, ribbons X=1800, lights/decals/VAT X=-900 (Y spread)
const SHOW = [
  { id: "sparks", view: "sprites", file: "00Main.VFX.Characters.MGD.MGD_JSDS.Niagara.NG_MGD_JSDS_Anshenfa_hit", emitter: "huoxing", r: 0, pat: "sparks", at: [0, -1300, 0], label: "sprite · hardSpark · VelocityAligned" },
  { id: "smoke", view: "sprites", file: "00Main.VFX.Characters.PSD.PSD_foshouchong_02a.Niagara.NG_psd_foshouchong_02a_weaponsmokesmall", emitter: "Smoke002", r: 0, pat: "smoke", at: [0, -1000, 0], label: "sprite · BaseColor_Smoke 8x8 blend · ViewDepth sort" },
  { id: "refraction", view: "sprites", file: "00Main.VFX.Characters.PSD.PSD_WuLong.Niagara.NG_PSD_WuLong_Smoke", emitter: "Refraction", r: 0, pat: "refraction", at: [0, -700, 0], label: "sprite · Radial_Blur_Refraction (distortion)" },
  { id: "flipbook", view: "sprites", file: "00Main.VFX.Characters.LYS.LYS_Mo1.Niagara.NG_lys_mo1_zhuatou_hand_loop", emitter: "P_Body_Lightning001", r: 0, pat: "flipbook", at: [0, -420, 0], label: "sprite · Lightning_01 4x4 sub-UV" },
  { id: "rings", view: "sprites", file: "00Main.VFX.Characters.HFM.HFM_Hu_Stone.Niagara.NG_HFM_HuStone_Atk03_GX01", emitter: "P_Glow001", r: 0, pat: "rings", at: [0, -130, 0], label: "sprite · kuosan · CustomAlignment" },
  { id: "flare", view: "sprites", file: "00Main.VFX.Characters.LYS.LYS_Mo4.Niagara.NG_lys_mo4_atk20_drop", emitter: "Glow007", r: 0, pat: "flare", at: [0, 170, 0], label: "sprite · FlareMesh" },
  { id: "fire", view: "sprites", file: "00Main.VFX.Characters.HYS.HYS_ShiXianFeng_01B.Niagara.NG_HYS_ShiXianFeng_01B_ZaDi_Hand01", emitter: "smoke", r: 0, pat: "fire", at: [0, 450, 0], label: "sprite · Fire_Smoke 8x8" },
  { id: "stones", view: "sprites", file: "00Main.VFX.Characters.LYS.LYS_Mo1.Niagara.NG_LYS_Mo1_voice01_xlsmoke", emitter: "B1_Base_SpriteRenderer", r: 0, pat: "stones", at: [0, 720, 0], label: "sprite · stone_01 masked lit · CustomFacing" },
  { id: "snow", view: "sprites", file: "00Main.VFX.Characters.PSD.PSD_daoshi_02.Niagara.NG_psd_daoshi_02_daobo_cast", emitter: "Snow", r: 0, pat: "snow", at: [0, 1000, 0], label: "sprite · DebrisMaster 4x2 · VelocityAligned" },
  { id: "dust", view: "sprites", file: "00Main.VFX.Characters.PSD.PSD_foshouchong_02a.Niagara.NG_PSD_foshouchong_02a_BacktoWall_smoke", emitter: "Smoke001", r: 0, pat: "dust", at: [0, 1330, 0], label: "sprite · Howitzer_Smoke lit" },
  { id: "rocks", view: "meshes", file: "00Main.VFX.Characters.LYS.LYS_FSYS.Niagara.NG_LYS_FSYS_Bullet_05_xueqiu", emitter: "NE_B1_PhysicalCollisionEmitter", r: 0, pat: "rocks", at: [900, -1000, 0], label: "mesh · Rock_NG_01 · SM_rock_09" },
  { id: "shockwave", view: "meshes", file: "00Main.VFX.Characters.MGD.MGD_SGD.Niagara.NG_HGS_shigandang_houjiao1", emitter: "ShockwaveRing001", r: 0, pat: "shockwave", at: [900, -500, 0], label: "mesh · Shockwave_Fresnel (distortion)" },
  { id: "disc", view: "meshes", file: "00Main.VFX.Characters.HFM.HFM_Hou_01a.Niagara.NG_HFM_Hou_01a_Ling01", emitter: "NE_B1_BaseEmitter002", r: 0, pat: "disc", at: [900, 0, 0], label: "mesh · pulse_03 · CameraPlane facing" },
  { id: "arcs", view: "meshes", file: "00Main.VFX.Characters.LYS.LYS_ShenLong_01A.Niagara.NG_LYS_ShenLong01_Elecball_Small", emitter: "NE_B1_BaseEmitter003", r: 0, pat: "arcs", at: [900, 450, 0], label: "mesh · LightningArc_01 · 2 meshes" },
  { id: "wind", view: "meshes", file: "00Main.VFX.Characters.PSD.PSD_jiachongzongbing.Niagara.NG_psd_jczb_daoguang01_Follow", emitter: "P_DAOGUANG001", r: 0, pat: "wind", at: [900, 950, 0], label: "mesh · HFM_hu_wind_wind" },
  { id: "trail", view: "ribbons", file: "00Main.VFX.Characters.HFS.GYCY_BaiYi_01.Niagara.NG_GYCY_BaiYi_01_WeaponTrail", emitter: "liang", r: 0, pat: "trail", at: [1800, -800, 0], label: "ribbon · pulse_01 · CustomSideVector" },
  { id: "bolts", view: "ribbons", file: "00Main.VFX.Characters.LYS.LYS_WuDuLong.Niagara.NG_LYS_WDL_ZhuaJiLightning", emitter: "NE_B1_RibbonEmitter002", r: 0, pat: "bolts", at: [1800, -250, 0], label: "ribbon · Lightning_01 · 3 RibbonIDs, tiled UV" },
  { id: "tube", view: "ribbons", file: "00Main.VFX.Characters.PSD.PSD_wa_01.Niagara.NG_psd_wa_01_du_Bullet", emitter: "NE_B1_RibbonEmitter", r: 0, pat: "tube", at: [1800, 250, 0], label: "ribbon · Tube shape · twist" },
  { id: "branch", view: "ribbons", file: "00Main.VFX.Characters.HFM.HFM_Hu_Stone.Niagara.NG_HFM_HuStone_Atk03_GX01", emitter: "NE_B1_Branch_Lightning", r: 0, pat: "branch", at: [1800, 800, 0], label: "ribbon · Branch_Lightning" },
  { id: "lights", view: "lights", file: "00Main.VFX.Characters.LYS.LYS_Mo1.Niagara.NG_lys_mo1_zhuatou_hand_loop", emitter: "P_Light01", r: 0, pat: "lights", at: [-900, -700, 0], label: "light renderer · 3 particle lights" },
  { id: "components", view: "lights", file: "00Main.VFX.Characters.LYS.LYS_Dage.Niagara.NG_LYS_Dage_Weapon_Trail", emitter: "NE_B1_HighLightEmitter", r: 0, pat: "components", at: [-900, 0, 0], label: "component renderer · PointLight (temperature)" },
  { id: "decals", view: "decals", file: "00Main.VFX.Characters.HFM.HFM_bashanhu_01.Niagara.RockVision.NG_HFM_bashanhu_01_groundPrepare_rock", emitter: "NE_B1_DecalEmitter", r: 0, pat: "decals", at: [-900, 700, 0], label: "decal · POMDecal_Particle_01" },
  { id: "vat", view: "vat", file: "00Main.VFX.Characters.PSD.PSD_BaIYanMoJun.Niagara.NG_psd_bymj_jgz_break_body_hit_end", emitter: "NE_B1_BaseEmitter", r: 0, pat: "vat", at: [-2100, 0, 0], label: "mesh · baked VAT point cloud (Splash09_Hit)" },
];
// meshes on the camera side of the backdrop (X = -900), lights / decals / VAT further out
const RELOCATE = { meshes: [-1800, 0], lights: [-1500, 0], decals: [-1500, 0], vat: [-1500, 0] };
for (const s of SHOW) { const d = RELOCATE[s.view]; if (d) s.at = [s.at[0] + d[0], s.at[1] + d[1], s.at[2]]; }

// three.js camera presets (position, target) per view
const ue = (x, y, z) => new THREE.Vector3(x / 100, z / 100, y / 100);
const VIEWS = {
  overview: [ue(-5200, 0, 2600), ue(-900, 0, 0)],
  sprites: [ue(-1500, 0, 450), ue(0, 0, 230)],
  meshes: [ue(-2200, 0, 550), ue(-900, 0, 150)],
  ribbons: [ue(700, 0, 500), ue(1800, 0, 150)],
  lights: [ue(-3400, -350, 650), ue(-2400, -350, 50)],
  decals: [ue(-3000, 700, 900), ue(-2400, 700, 0)],
  vat: [ue(-4900, -1700, 1200), ue(-3600, 0, 150)],
};

// ---------------------------------------------------------------------------------------------
// Scene

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(1);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
document.getElementById("app").appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a2230);
const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 200);
const ONLY = Q.get("only");
const onlyShow = ONLY ? SHOW.find((s) => s.id === ONLY) : null;
const [cp, ct] = onlyShow
  ? [ue(onlyShow.at[0] - 650, onlyShow.at[1] - 250, onlyShow.at[2] + 330), ue(onlyShow.at[0], onlyShow.at[1], onlyShow.at[2] + 150)]
  : VIEWS[VIEW] ?? VIEWS.overview;
camera.position.copy(cp); camera.lookAt(ct);

scene.add(new THREE.HemisphereLight(0x9fb3cc, 0x2a241c, 0.8));
const sun = new THREE.DirectionalLight(0xfff1dd, 1.6);
sun.position.set(-6, 10, 4);
scene.add(sun);
// ground with a checker so decals / soft particles / distortion have something to act on
const cv = document.createElement("canvas"); cv.width = cv.height = 256;
const g2 = cv.getContext("2d");
for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) { g2.fillStyle = (x + y) % 2 ? "#5b5f66" : "#7c8089"; g2.fillRect(x * 32, y * 32, 32, 32); }
const checker = new THREE.CanvasTexture(cv); checker.wrapS = checker.wrapT = THREE.RepeatWrapping; checker.repeat.set(24, 24); checker.colorSpace = THREE.SRGBColorSpace;
const ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ map: checker, roughness: 0.9 }));
ground.rotation.x = -Math.PI / 2;
scene.add(ground);
// striped backdrop behind the sprite row (distortion reads it) and a few blocks (soft-particle intersections)
const sv = document.createElement("canvas"); sv.width = 512; sv.height = 64;
const s2 = sv.getContext("2d");
for (let x = 0; x < 32; x++) { s2.fillStyle = `hsl(${x * 23 % 360},60%,${x % 2 ? 35 : 55}%)`; s2.fillRect(x * 16, 0, 16, 64); }
const stripes = new THREE.CanvasTexture(sv); stripes.colorSpace = THREE.SRGBColorSpace;
const wall = new THREE.Mesh(new THREE.PlaneGeometry(32, 6), new THREE.MeshStandardMaterial({ map: stripes, roughness: 1 }));
wall.position.copy(ue(450, 0, 300)); wall.rotation.y = -Math.PI / 2;
scene.add(wall);
for (const [x, y, s] of [[0, -1000, 1.2], [0, 450, 0.8], [0, 1330, 1.4], [-900, -1000, 0.8], [-2400, 700, 1.2], [-2400, -700, 1.4], [-2400, 0, 1.0]]) {
  const b = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), new THREE.MeshStandardMaterial({ color: 0x8a8f98, roughness: 0.7 }));
  b.position.copy(ue(x + 60, y + 80, s * 50)); b.rotation.y = 0.5;
  scene.add(b);
}

const nr = new NiagaraRenderers({ renderer, scene, assetsBaseUrl: VFX2, lights: 8 });
nr.setLighting({ ambient: [0.32, 0.36, 0.42], sunDirection: sun.position.clone().normalize(), sunColor: [1.6, 1.5, 1.35] });
const capture = new NiagaraSceneCapture(renderer);

// ---------------------------------------------------------------------------------------------
// Load showcases

const live = [];
const labels = document.getElementById("labels");
async function loadShowcase(s) {
  const raw = await fetch(`${VFX2}raw/${s.file}.json`).then((r) => r.json());
  const em = new SyntheticEmitter(raw, s.emitter, s.r, 512);
  const pat = P[s.pat];
  const f = frames(em.renderers[0]);
  const pattern = f > 1 ? { count: pat.count, fn: (i, n, t, p) => pat.fn(i, n, t, p, f) } : pat;
  const handle = nr.addEmitter(em);
  const label = document.createElement("div"); label.textContent = s.label; labels.appendChild(label);
  const item = { s, em, pattern, handle, label, desc: em.renderers[0] };
  live.push(item);
  await handle.ready;
  return item;
}

let ready = false;
const errors = [];
const origError = console.error;
console.error = (...a) => { errors.push(a.map(String).join(" ").slice(0, 400)); origError(...a); };
Promise.allSettled(SHOW.filter((s) => (onlyShow ? s === onlyShow : VIEW === "overview" || s.view === VIEW || VIEW === "all")).map(loadShowcase)).then((res) => {
  for (const r of res) if (r.status === "rejected") errors.push(String(r.reason));
  ready = true;
});

// ---------------------------------------------------------------------------------------------
// Frame

const clock = new THREE.Clock();
const tmp = new THREE.Vector3();
let frameNo = 0;
function frame() {
  const t = FIXED_T ?? clock.getElapsedTime();
  for (const it of live) it.em.step(t, it.pattern, it.s.at);
  capture.capture(scene, camera, nr.root);
  nr.setSceneDepth(capture.depthTexture, camera);
  nr.setScreenCopy(capture.colorTexture);
  nr.update(camera, { time: t });
  renderer.render(scene, camera);
  for (const it of live) {
    tmp.copy(ue(it.s.at[0], it.s.at[1], -60)).project(camera);
    const vis = tmp.z < 1 && Math.abs(tmp.x) < 1.1 && Math.abs(tmp.y) < 1.1;
    it.label.style.display = vis ? "block" : "none";
    it.label.style.left = `${(tmp.x * 0.5 + 0.5) * innerWidth}px`;
    it.label.style.top = `${(-tmp.y * 0.5 + 0.5) * innerHeight + (live.indexOf(it) % 3) * 14}px`;
  }
  if (frameNo++ % 15 === 0) {
    const st = nr.stats();
    statsEl.textContent = `view=${VIEW}  showcases=${live.length}  renderers=${st.renderers}  materials=${st.materials}  pending textures=${nr.assets.pending}\n` +
      `drawn ${JSON.stringify(st.drawn)}  dropped ${JSON.stringify(st.dropped)}\nlights ${JSON.stringify(st.lights)}\ntemplates ${JSON.stringify(st.templates)}` +
      (errors.length ? `\nERRORS ${errors.length}: ${errors[0]}` : "");
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
addEventListener("resize", () => { renderer.setSize(innerWidth, innerHeight); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });

// For headless capture: resolves when every showcase loaded and the textures arrived.
window.__niagaraReady = async () => {
  while (!ready || nr.assets.pending > 0) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 500));
  return { showcases: live.length, errors, stats: nr.stats(), renderers: live.map((it) => ({ id: it.s.id, kind: it.desc.kind, drawn: it.handle.renderers.map((r) => r.stats.drawn), templates: it.handle.renderers.flatMap((r) => r.materials.map((m) => m.userData.niagara?.template)) })) };
};

// ?check=1: build and compile every renderer material of the top-60 families with WebGL2.
window.__niagaraCheck = async () => {
  const fam = await fetch(`${VFX2}materials/families.json`).then((r) => r.json());
  const index = await fetch(`${VFX2}materials/index.json`).then((r) => r.json());
  const top = new Set(fam.familiesTop.map((f) => f.family));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(9), 3));
  const checkScene = new THREE.Scene();
  const seen = new Set();
  let built = 0, compiled = 0;
  const before = errors.length;
  for (const [key, m] of Object.entries(index.materials)) {
    if (!top.has(m.family) || !m.roles?.includes("renderer")) continue;
    const recipe = await nr.assets.recipe(key);
    for (const kind of Object.keys(recipe?.uses ?? { sprite: 1 }).filter((k) => ["sprite", "mesh", "ribbon", "decal"].includes(k))) {
      const { material } = await nr.materials.create(key, { kind, subUV: kind === "sprite", subImageSize: [4, 4] });
      built++;
      const sig = material.fragmentShader + JSON.stringify(material.defines) + kind;
      if (seen.has(sig)) { nr.materials.release(material); continue; }
      seen.add(sig);
      checkScene.add(new THREE.Mesh(geo, material));
      compiled++;
    }
  }
  for (const o of checkScene.children) o.frustumCulled = false;
  await renderer.compileAsync(checkScene, camera);
  const progErrors = errors.slice(before).filter((e) => /Shader Error|WebGLProgram/.test(e));
  return { built, compiled, programErrors: progErrors.length, first: progErrors.slice(0, 3) };
};
