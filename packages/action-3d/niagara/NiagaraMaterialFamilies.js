/**
 * NiagaraMaterialFamilies.js — fragment templates for the 20 most used root material families
 * (extract/artifacts/vfx2/materials/families.md, ranks 1–20 = 12,474 of 18,369 renderer-material uses).
 *
 * Cooked UE materials keep only their parameters, switch values, connected inputs, material-function list
 * and DynamicParameter channel names — the expression graphs are stripped. Each template therefore
 * re-creates the algorithm the evidence points at, reading every parameter by its UE name from the recipe
 * (so all 4–178 members of a family render with their own values). Everything below the data level is
 * [INFERENCE]; the evidence per family is listed in its header comment. Register more families by calling
 * `registerMaterialTemplate(familyName, {name, build})` from their own module.
 */
import { registerMaterialTemplate, genericMaterialBody } from "./NiagaraMaterial.js";

// ---------------------------------------------------------------------------------------------
// helpers

const wrap = (lines) => `void niagaraMaterial(in NIn i, inout NMat m) {\n  ${lines.filter(Boolean).join("\n  ")}\n}`;
const sub = (p, ctx, name, kind = "color") => (ctx.subUV ? `nSubUV(${p.tex(name, kind)}, i)` : `texture2D(${p.tex(name, kind)}, i.uv)`);
const tex = (p, name, uv, kind = "color") => `texture2D(${p.tex(name, kind)}, ${uv})`;
const sc = (p, name, def) => p.scalar(name, def);
const vc = (p, name, def) => p.vector(name, def);
/** Soft-particle depth fade when the recipe has the parameter (translucent only, as UE's DepthFade). */
const depthFade = (p, ctx, name, def) => (ctx.translucent && p.has(name) ? `op *= nDepthFade(i, ${sc(p, name, def)});` : null);
/** CameraDepthFade (engine function) gated by the family's UseCameraDepthFade switch. */
const camFade = (p, sw = "UseCameraDepthFade") => (p.usesFunction("CameraDepthFade") && p.sw(sw, false)
  ? `op *= nCameraDepthFade(i, ${sc(p, "Fade Length", 512)}, ${sc(p, "Fade Offset", 24)});` : null);
/** Chromatic separation [INFERENCE]: adds ColorSeparationColor * value^Multiphy * Intensity * dyn. */
const colorSep = (p, val, dyn, colorName = "ColorSeparationColor") => {
  const c = p.has(colorName) ? `${vc(p, colorName, [1, 1, 1, 0])}.rgb` : "i.color.rgb";
  return `col += ${c} * nPow(${val}, ${sc(p, "ColorSeparationMultiphy", 1)}) * ${sc(p, "ColorSeparationIntensity", 1)} * ${dyn};`;
};

// ---------------------------------------------------------------------------------------------
// 1. M_Rock_NG_01 — mesh debris rocks, Masked/Opaque DefaultLit (1387 uses)
// Evidence: AlbedoMap/NormalMap/Mask/T_Dissolve slots; Albedo_Tint, UTiling/VTiling, Roughness/Metallic/
// Specular, normalIntensity; UseEmissive + EmissiveColor/EmissiveBrightness; DynamicParameter channels
// Temp, EmissiveBrightness, OpacityMask, Dissolve; MF_Directional/Spherical_Dissolve; Mask U/V Tiling,
// Mask U Offset speed, MaskExp. Algorithm: tiled PBR rock; emissive glow scaled by the EmissiveBrightness
// channel and tinted by a blackbody of Temp×channel when Temp > 1; opacity mask = mask^MaskExp ×
// OpacityMask channel, dissolved against T_Dissolve by (1 - Dissolve channel) when UseDissolve.
registerMaterialTemplate("M_Rock_NG_01", {
  name: "M_Rock_NG_01",
  build(p, ctx) {
    const cTemp = p.dynChannel("Temp"), cEB = p.dynChannel("EmissiveBrightness"), cOM = p.dynChannel("OpacityMask"), cD = p.dynChannel("Dissolve");
    const L = [
      `vec2 uv = i.quad * vec2(${sc(p, "UTiling", 1)}, ${sc(p, "VTiling", 1)});`,
      `vec4 alb = ${tex(p, "AlbedoMap", "uv")};`,
      `vec3 base = alb.rgb * ${vc(p, "Albedo_Tint")}.rgb * i.color.rgb;`,
      "m.baseColor = base;",
      `m.normal = nNormalTS(${tex(p, "NormalMap", "uv", "normal")}, ${sc(p, "normalIntensity", 1)});`,
      `m.roughness = ${sc(p, "Roughness", 0.5)}; m.metallic = ${sc(p, "Metallic", 0)}; m.specular = ${sc(p, "Specular", 0.3)};`,
    ];
    if (p.sw("UseEmissive", false)) {
      L.push(`float temp = ${sc(p, "Temp", 1)} * ${p.dyn(cTemp)};`);
      L.push(`vec3 glow = ${vc(p, "EmissiveColor")}.rgb * ${sc(p, "EmissiveBrightness", 1)} * ${p.dyn(cEB)};`);
      L.push("m.emissive = glow * (temp > 100.0 ? nBlackBody(temp) : vec3(1.0)) * base;");
    }
    L.push(`vec2 muv = i.quad * vec2(${sc(p, "Mask U Tiling", 1)}, ${sc(p, "Mask V Tiling", 1)}) + vec2(${sc(p, "Mask U Offset speed", 0)}, ${sc(p, "Mask V Offset speed", 0)}) * uTime;`);
    L.push(`float op = nPow(${tex(p, "Mask", "muv")}.r, ${sc(p, "MaskExp", 1)}) * ${p.dyn(cOM)} * i.color.a;`);
    if (p.sw("UseDissolve", false)) {
      L.push(`float dn = ${tex(p, "T_Dissolve", `i.quad * ${vc(p, "Dissolve UVS", [1, 1, 0, 0])}.xy`)}.r;`);
      L.push(`op *= nSat((dn - (1.0 - ${p.dyn(cD)})) / max(${sc(p, "Dissolve_Contrast", 0.2)}, 1e-3) + 0.5);`);
    }
    L.push(ctx.masked ? "m.opacityMask = op;" : "m.opacity = 1.0;");
    return wrap(L);
  },
});

// 2. M_hardSpark_Alpha_GPU_Random — additive/translucent unlit sparks (1281 uses)
// Evidence: functions RadialGradientExponential + ExponentialDensity + CameraDepthFade; params Detail
// Texture (T_Swirly_Noise), Detail Scale, Textureiness, Clampiness, Multiply by ParticleRandom, Camera
// Depth Fade Distance / Min, Min Cam Depth Scale; EmissiveColor/Opacity connected. Algorithm: radial
// exponential core × detail noise (offset by the particle random) blended by Textureiness, sharpened by
// Clampiness; camera fade lerps from Min Cam Depth Scale to 1 over the fade distance.
registerMaterialTemplate("M_hardSpark_Alpha_GPU_Random", {
  name: "M_hardSpark_Alpha_GPU_Random",
  build(p, ctx) {
    return wrap([
      "float g = nRadialGradientExp(i.uv, vec2(0.5), 0.5, 2.33);",
      `vec2 duv = i.uv * ${sc(p, "Detail Scale", 0.2)} + i.random * ${sc(p, "Multiply by ParticleRandom", 1)};`,
      `float det = ${tex(p, "Detail Texture", "duv")}.r;`,
      `float mask = g * mix(1.0, det * 2.0, ${sc(p, "Textureiness", 1)});`,
      `mask = nSat(mask / max(${sc(p, "Clampiness", 0.5)}, 1e-3));`,
      `float cf = mix(${sc(p, "Min Cam Depth Scale", 0.5)}, 1.0, nSat((i.pixelDepth - ${sc(p, "Camera Depth Fade Min", 10)}) / max(${sc(p, "Camera Depth Fade Distance", 200)}, 1e-3)));`,
      "m.emissive = i.color.rgb * mask;",
      "m.opacity = nSat(i.color.a * mask * cf);",
    ]);
  },
});

// 3. M_BaseColor_Smoke_01_DOF — lit translucent smoke flipbooks (1095 uses)
// Evidence: BaseTex (8x8 flipbooks, alpha), BaseNormal (normal), BaseIntensity, EmissiveColor,
// EmissiveBrightness (+ DynamicParameter channel 0 'EmissiveBrightness'), normalIntensity, Alpha,
// DepthFaeDistance, UseCameraDepthFade; connected BaseColor/Normal/Emissive/Opacity; function ParticleColor.
registerMaterialTemplate("M_BaseColor_Smoke_01_DOF", {
  name: "M_BaseColor_Smoke_01_DOF",
  build(p, ctx) {
    return wrap([
      `vec4 t = ${sub(p, ctx, "BaseTex")};`,
      "vec3 base = t.rgb * i.color.rgb;",
      `m.baseColor = base * ${sc(p, "BaseIntensity", 1)};`,
      `m.emissive = base * ${vc(p, "EmissiveColor")}.rgb * ${sc(p, "EmissiveBrightness", 1)} * ${p.dyn(p.dynChannel("EmissiveBrightness"))};`,
      `m.normal = nNormalTS(${sub(p, ctx, "BaseNormal", "normal")}, ${sc(p, "normalIntensity", 1)});`,
      `float op = t.a * i.color.a * ${sc(p, "Alpha", 1)};`,
      depthFade(p, ctx, "DepthFaeDistance", 100),
      camFade(p),
      "m.opacity = op;",
    ]);
  },
});

// 4. M_Radial_Blur_Refraction — additive unlit, bUsesDistortion (1036 uses)
// Evidence: Normal + Refraction connected, bUsesDistortion, MF_DitheredRefraction, ReverseRefraction;
// Base (T_Flare_Spikeball) slot; fixed T_Radial_Refraction_Blur_N / T_Radial_Burst. Algorithm: pure screen
// distortion along the radial-blur normal map, strength = Base alpha × particle alpha; emits nothing.
registerMaterialTemplate("M_Radial_Blur_Refraction", {
  name: "M_Radial_Blur_Refraction",
  build(p, ctx) {
    const n = p.constTex("T_Radial_Refraction_Blur_N", "normal");
    return wrap([
      `vec4 b = ${tex(p, "Base", "i.uv")};`,
      `float mask = ${p.texInfo("Base")?.alphaSource === "none" ? "nLum(b.rgb)" : p.alphaOf("Base", "b")} * i.color.a;`,
      `vec3 nrm = nNormalTS(texture2D(${n}, i.quad), 1.0);`,
      p.sw("ReverseRefraction", false) ? "nrm.xy = -nrm.xy;" : null,
      "m.normal = nrm;",
      "m.refraction = 1.0 + 1.0 * mask; // [INFERENCE] MF_DitheredRefraction strength is not in the cooked data",
      "m.emissive = vec3(0.0); m.opacity = 0.0;",
    ]);
  },
});

// 5. M_Shockwave_FresnelBaseOnSphere — translucent two-sided unlit sphere meshes, distortion (652 uses)
// Evidence: Refraction connected, bUsesDistortion, MF_DitheredRefraction, EnableRefraction,
// RefractionIntensity 1–1.3, Min_FadeDist/Max_FadeDist, fixed T_soft_noise_even_distribution; family name
// "Fresnel base on sphere". Algorithm: fresnel rim of the sphere × noise, faded out with camera distance
// between Min/Max_FadeDist; drives the refraction IOR; a faint rim colour only when refraction is off.
registerMaterialTemplate("M_Shockwave_FresnelBaseOnSphere", {
  name: "M_Shockwave_FresnelBaseOnSphere",
  build(p, ctx) {
    const nz = p.constTex("T_soft_noise_even_distribution");
    const refr = p.sw("EnableRefraction", true);
    return wrap([
      "float f = nFresnel(i, i.normal, 3.0, 0.0);",
      `float nn = texture2D(${nz}, i.quad * 2.0 + vec2(uTime * 0.05)).r;`,
      `float cd = length(cameraPosition - i.particlePos) * 100.0;`,
      `float df = 1.0 - nSat((cd - ${sc(p, "Min_FadeDist", 300)}) / max(${sc(p, "Max_FadeDist", 500)} - ${sc(p, "Min_FadeDist", 300)}, 1.0));`,
      "float mask = f * mix(0.6, 1.0, nn) * i.color.a * df;",
      refr ? `m.refraction = mix(1.0, ${sc(p, "RefractionIntensity", 1.3)}, mask);` : null,
      refr ? "m.emissive = vec3(0.0); m.opacity = 0.0;" : "m.emissive = i.color.rgb * mask; m.opacity = mask;",
    ]);
  },
});

// ---------------------------------------------------------------------------------------------
// 6/7/8/20 "pulse" trail family (M_pulse_01/02/03, M_HFM_hu_wind_wind)
// Evidence (shared): MF_TextureUV + CustomRotator (UVS vectors = tiling U, tiling V, rotation, pan speed),
// MF_TextureRefine (Refine vectors), Disturb A/B noise textures + DisturbIntensity (UV distortion),
// MF_MeshEdgeFeather + MeshFadeIntensity, U/V Mask_Power edge masks, MF_Refraction + Normal Tex /
// NormalUVS / RefractionIntensity, MF_ParticleColor, ColorSeparation params, FadeDistance, Opacity scale,
// DynamicParameter channels (Disturb/Refraction/ColorSeparation intensities, Dissolve / Wpo).

function pulseCommon(p, ctx, L) {
  const cDist = p.dynChannel("Disturblntensity", "DisturbIntensity");
  L.push("vec2 uv = i.uv;");
  L.push(`float dA = ${tex(p, "Disturb A Tex", `nTexUV(uv, ${vc(p, "Disturbt A UVS", [1, 1, 0, 0])})`)}.r;`);
  L.push(`float dB = ${tex(p, "Disturb B Tex", `nTexUV(uv, ${vc(p, "Disturbt B UVS", [1, 1, 0, 0])})`)}.r;`);
  L.push(`vec2 dist = (vec2(dA, dB) - 0.5) * ${sc(p, "DisturbIntensity", 0)} * ${p.dyn(cDist)};`);
}

function pulseMask(p, ctx, L, uMaskSwitch = "Use U Mask") {
  L.push(`float vm = nPow(sin(PI * nSat(i.uv.y)), ${sc(p, "V Mask_Power", 2)} * 0.5);`);
  if (p.sw(uMaskSwitch, false)) L.push(`vm *= nPow(sin(PI * nSat(i.uv.x)), ${sc(p, "U Mask_Power", 2)} * 0.5);`);
  if (ctx.kind === "mesh" && p.has("MeshFadeIntensity")) L.push(`vm *= nPow(abs(dot(i.normal, i.view)), ${sc(p, "MeshFadeIntensity", 0)});`);
}

function pulseFinish(p, ctx, L, cRefr) {
  L.push(`vec3 col = val * i.color.rgb * ${p.has("Opacity") ? sc(p, "Opacity", 1) : "1.0"};`);
  const cCS = p.dynChannel("ColorSeparationlntensity", "ColorSeparationIntensity");
  const csOn = p.has("Use ColorSeparation") ? p.sw("Use ColorSeparation", false) : (p.has("Off ColorSeparation") ? !p.sw("Off ColorSeparation", false) : false);
  if (csOn) L.push(colorSep(p, "val", p.dyn(cCS)));
  L.push("m.emissive = col;");
  L.push(ctx.translucent && !ctx.blendAdditive ? "float op = nSat(val * i.color.a);" : "float op = i.color.a;");
  L.push(depthFade(p, ctx, "FadeDistance", 100));
  L.push(camFade(p));
  if (ctx.distortion) {
    L.push(`m.normal = nNormalTS(${tex(p, "Normal Tex", `nTexUV(uv, ${vc(p, "NormalUVS", [1, 1, 0, 0])}) + dist`, "normal")}, ${sc(p, "normalIntensity", 1)});`);
    L.push(`m.refraction = mix(1.0, ${sc(p, "RefractionIntensity", 1)} * ${p.dyn(cRefr)}, nSat(val * i.color.a));`);
  }
  L.push(ctx.masked ? "m.opacityMask = op;" : "m.opacity = op;");
}

function tileTex(p, name, uvs, alphaSwitch) {
  const s = tex(p, name, `nTexUV(uv, ${vc(p, uvs, [1, 1, 0, 0])}) + dist`);
  return alphaSwitch && p.sw(alphaSwitch, false) ? `${s}.a` : `${s}.r`;
}

// 6. M_pulse_03 (645 uses): TileTex A/B combined (multiply, or add when UseTileADD) then TileControl
// (x = offset, y = gain), optional MaskTex (Use U MaskTex) refined by MaskTexRefine, Dissolve channel 3.
function pulse03(p, ctx) {
  const L = [];
  pulseCommon(p, ctx, L);
  L.push(`float tA = ${tileTex(p, "TileTex A", "Tile A UVS", "Use TileTex Alpha")};`);
  L.push(`float tB = ${tileTex(p, "TileTex B", "Tile B UVS", "Use TileTex Alpha")};`);
  L.push(p.sw("UseTileADD", false) ? "float tile = (tA + tB) * 0.5;" : "float tile = tA * tB;");
  L.push(`vec4 tc = ${vc(p, "TileControl", [0, 1, 0, 0])};`);
  L.push("tile = nSat(tile * tc.y - tc.x);");
  pulseMask(p, ctx, L);
  if (p.sw("Use U MaskTex", false)) {
    L.push(`vec4 mt = ${tex(p, "MaskTex", `nTexUV(i.uv, ${vc(p, "MaskTex UVS", [1, 1, 0, 0])})`)};`);
    L.push(`vm *= nSat(nRefine(${p.alphaOf("MaskTex", "mt")}, ${vc(p, "MaskTexRefine", [1, 1, 1, 0.5])}));`);
  }
  const cD = p.dynChannel("Dissolve");
  if (cD >= 0) L.push(`tile = nSat((tile - (1.0 - ${p.dyn(cD)})) * 4.0 + tile * ${p.dyn(cD)});`);
  L.push("float val = tile * vm;");
  pulseFinish(p, ctx, L, p.dynChannel("Refractionlntensity", "RefractionIntensity"));
  return wrap(L);
}
registerMaterialTemplate("M_pulse_03", { name: "M_pulse_03", build: pulse03 });

// 7. M_pulse_01 (597 uses): FlowTex (FlowUVS, FlowRefine, Flow Twitch Strength jitter) × WipeTex (WipeUVS,
// WipeRefine, distorted by WipeDisturbTex × WipeDisturbIntensity; scrolled by the particle's normalized age
// when UsePartcleTime, + Particle Time Offset) × optional MaskTex^MaskExp (Use TextureMask).
registerMaterialTemplate("M_pulse_01", {
  name: "M_pulse_01",
  build(p, ctx) {
    const L = [];
    pulseCommon(p, ctx, L);
    L.push(`float tw = (nHash(floor(uTime * 30.0)) - 0.5) * ${sc(p, "Flow Twitch Strength", 0)};`);
    L.push(`float flow = nSat(nRefine(${tex(p, "FlowTex", `nTexUV(uv, ${vc(p, "FlowUVS", [1, 1, 0, 0])}) + dist + vec2(tw)`)}.r, ${vc(p, "FlowRefine", [1, 1, 1, 0.5])}));`);
    L.push(`float wd = (${tex(p, "WipeDisturbTex", `nTexUV(uv, ${vc(p, "WipeDisturbtUVS", [1, 1, 0, 0])})`)}.r - 0.5) * ${sc(p, "WipeDisturbIntensity", 0.5)};`);
    L.push(`vec2 wuv = nTexUV(uv, ${vc(p, "WipeUVS", [1, 1, 0, 0])}) + vec2(wd);`);
    if (p.sw("UsePartcleTime", false)) L.push(`wuv.x -= i.relTime + ${sc(p, "Particle Time Offset", 0)};`);
    L.push(`vec4 ws = texture2D(${p.tex("WipeTex")}, wuv);`);
    L.push(`float wipe = nSat(nRefine(${p.alphaOf("WipeTex", "ws")}, ${vc(p, "WipeRefine", [1, 1, 1, 0.5])}));`);
    pulseMask(p, ctx, L);
    if (p.sw("Use TextureMask", false)) {
      L.push(`vec4 mt = ${tex(p, "MaskTex", `nTexUV(i.uv, ${vc(p, "MaskUVS", [1, 1, 0, 0])})`)};`);
      L.push(`vm *= nPow(${p.alphaOf("MaskTex", "mt")}, ${sc(p, "MaskExp", 1)});`);
    }
    L.push("float val = flow * wipe * vm;");
    if (p.sw("Use Alpha", false)) L.push(`val *= ${sc(p, "Alpha", 1)};`);
    if (p.sw("useVertexColor", false)) L.push("val *= i.vertexColor.r;");
    pulseFinish(p, ctx, L, p.dynChannel("RefractionIntensity"));
    return wrap(L);
  },
});

// 8. M_pulse_02 (589 uses): TileTex (TileUVS, TileControl) distorted by TileDisturbTex × TileDisturbIntensity,
// × WaceTex wave (Wace UVS, WaceRefine, cropped to WaceUVClamp.xy by MF_UVCropping, offset by dynamic
// parameter .x when UseDynamicOffset), blink between bilnk_min and 1 when shin_exp > 0, tinted Base_Color.
registerMaterialTemplate("M_pulse_02", {
  name: "M_pulse_02",
  build(p, ctx) {
    const L = [];
    pulseCommon(p, ctx, L);
    L.push(`float td = (${tex(p, "TileDisturbTex", `nTexUV(uv, ${vc(p, "TileDisturbtUVS", [1, 1, 0, 0])})`)}.r - 0.5) * ${sc(p, "TileDisturbIntensity", 0.5)};`);
    L.push(`float tile = ${tex(p, "TileTex", `nTexUV(uv, ${vc(p, "TileUVS", [1, 1, 0, 0])}) + dist + vec2(td)`)}.r;`);
    L.push(`vec4 tc = ${vc(p, "TileControl", [0, 1, 0, 0])};`);
    L.push("tile = nSat(tile * tc.y - tc.x);");
    L.push(`vec2 wuv = nTexUV(uv, ${vc(p, "Wace UVS", [1, 1, 0, 0])});`);
    if (p.sw("UseDynamicOffset", false)) L.push("wuv.x += i.dyn0.x;");
    L.push(`vec4 crop = ${vc(p, "WaceUVClamp", [0, 1, 0, 0])};`);
    L.push(`float inCrop = step(crop.x, i.uv.x) * step(i.uv.x, max(crop.y, crop.x + 1e-3));`);
    L.push(`vec4 wv = texture2D(${p.tex("WaceTex")}, wuv);`);
    L.push(`float wace = nSat(nRefine(${p.alphaOf("WaceTex", "wv")}, ${vc(p, "WaceRefine", [1, 1, 1, 0.5])})) * inCrop;`);
    pulseMask(p, ctx, L);
    L.push(`float blink = ${sc(p, "shin_exp", 0)} > 0.0 ? mix(${sc(p, "bilnk_min", 0.3)}, 1.0, nHash(floor(uTime * 24.0))) : 1.0;`);
    L.push(`float val = tile * wace * vm * blink;`);
    L.push(`vec3 bc = ${vc(p, "Base_Color")}.rgb;`);
    pulseFinish(p, ctx, L, p.dynChannel("RefractionIntensity"));
    L.splice(L.findIndex((l) => l.startsWith("m.emissive")), 1, "m.emissive = col * bc;");
    return wrap(L);
  },
});

// 20. M_HFM_hu_wind_wind (221 uses): the pulse_03 graph plus Wace / WPO switches (vertex offset is not
// reproduced; channels Offset / Speed random / Wace Offset / Wpo Scale). Same algorithm as M_pulse_03 with
// the wind family's parameter names; Use U MaskTex defaults on for most members.
registerMaterialTemplate("M_HFM_hu_wind_wind", { name: "M_HFM_hu_wind_wind", build: pulse03 });

// 9. M_Lightning_01 — additive lightning flipbooks/ribbons (564 uses)
// Evidence: Base (lightning 1x16 / 4x4 flipbooks), Base U/V Tiling, Base U/V Offset speed, BaseUoffse /
// BaseVoffse, Rotator, MF_Distortion (Distortion A/B Tiling + offset speeds + Distortion Intensity, fixed
// Turbulence_179_c) under 'Open Distortion', UMask/VMask(+UseVmask), BaseRefine(+UserRefine), Color,
// Intensity, Alpha, ShanShuo flicker (channel 1, switch UserOffshanshuo), Dissolution (channel 0), colour
// separation (channel 2, UserColorSeparation).
registerMaterialTemplate("M_Lightning_01", {
  name: "M_Lightning_01",
  build(p, ctx) {
    const L = [];
    const turb = p.constTex("Turbulence_179_c");
    L.push("vec2 uvA = i.uv; vec2 uvB = i.uvB;");
    if (!ctx.subUV) {
      L.push(`vec2 buv = nRotate(i.uv, vec2(0.5), ${sc(p, "Rotator", 0)} / 360.0) * vec2(${sc(p, "Base U Tiling", 1)}, ${sc(p, "Base V Tiling", 1)});`);
      if (p.sw("Base Open Loop Offset speed", true)) L.push(`buv += vec2(${sc(p, "Base U Offset speed", 0)}, ${sc(p, "Base V Offset speed", 0)}) * uTime;`);
      L.push(`buv += vec2(${sc(p, "BaseUoffse", 0)}, ${sc(p, "BaseVoffse", 0)});`);
      L.push("uvA = buv; uvB = buv;");
    }
    if (p.sw("Open Distortion", false)) {
      L.push(`vec2 d = texture2D(${turb}, i.quad * ${sc(p, "Distortion A Tiling", 2)} + vec2(${sc(p, "Distortion A U Offset speed", 0.5)}, ${sc(p, "Distortion A V Offset speed", 0.3)}) * uTime).rg`);
      L.push(`  + texture2D(${turb}, i.quad * ${sc(p, "Distortion B Tiling", 1)} + vec2(${sc(p, "Distortion B U Offset speed", 0.3)}, ${sc(p, "Distortion B V Offset speed", 0.1)}) * uTime).rg - 1.0;`);
      L.push(`uvA += d * ${sc(p, "Distortion Intensity", 0.2)}; uvB += d * ${sc(p, "Distortion Intensity", 0.2)};`);
    }
    const t = p.tex("Base");
    L.push(`vec4 s = texture2D(${t}, uvA); if (i.subLerp > 0.0) s = mix(s, texture2D(${t}, uvB), i.subLerp);`);
    L.push(`float b = ${p.alphaOf("Base", "s")};`);
    if (p.sw("UserRefine", false)) L.push(`b = nRefine(b, ${vc(p, "BaseRefine", [1, 1, 1, 0.5])});`);
    L.push(`b = nSat(b - (1.0 - ${p.dyn(p.dynChannel("Dissolution"))}));`);
    L.push(`float um = ${sc(p, "UMask", 1)};`);
    L.push("if (um > 0.0) b *= nPow(sin(PI * nSat(i.quad.x)), um * 0.5);");
    if (p.sw("UseVmask", false)) L.push(`b *= nPow(sin(PI * nSat(i.quad.y)), ${sc(p, "VMask", 1)} * 0.5);`);
    L.push("float flick = 1.0;");
    if (p.sw("UserOffshanshuo", false)) L.push(`flick = mix(0.15, 1.0, nHash(floor(uTime * 10.0 * ${sc(p, "ShanShuo", 1)} * ${p.dyn(p.dynChannel("ShanShuo"))}) + i.random * 17.0));`);
    L.push(`vec3 col = ${vc(p, "Color")}.rgb * i.color.rgb * ${sc(p, "Intensity", 1)} * b * flick;`);
    if (p.sw("UserColorSeparation", false)) L.push(colorSep(p, "b", p.dyn(p.dynChannel("ColorSeparationIntensity"))));
    L.push("m.emissive = col;");
    L.push(`float op = i.color.a * ${sc(p, "Alpha", 1)}${ctx.translucent && !ctx.blendAdditive ? " * b" : ""};`);
    L.push(ctx.masked ? "m.opacityMask = op;" : "m.opacity = op;");
    return wrap(L);
  },
});

// 10. M_DebrisMaster — lit translucent debris flipbooks (532 uses)
// Evidence: Base Map (2x2 flipbooks, alpha), Normal Map, Desat, EmissiveSclae, Specular/Roughness/Metallic,
// Color; BaseColor/Normal/Emissive/Opacity/OpacityMask connected.
registerMaterialTemplate("M_DebrisMaster", {
  name: "M_DebrisMaster",
  build(p, ctx) {
    return wrap([
      `vec4 t = ${sub(p, ctx, "Base Map")};`,
      `vec3 base = nDesaturate(t.rgb, ${sc(p, "Desat", 0)}) * ${vc(p, "Color")}.rgb * i.color.rgb;`,
      ctx.lit ? "m.baseColor = base;" : null,
      `m.emissive = base * ${ctx.lit ? sc(p, "EmissiveSclae", 0.003) : "1.0"};`,
      `m.normal = nNormalTS(${sub(p, ctx, "Normal Map", "normal")}, ${sc(p, "normalIntensity", 1)});`,
      `m.roughness = ${sc(p, "Roughness", 0.6)}; m.specular = ${sc(p, "Specular", 0.3)}; m.metallic = ${sc(p, "Metallic", 0)};`,
      "float op = t.a * i.color.a;",
      ctx.masked ? "m.opacityMask = op;" : "m.opacity = op;",
    ]);
  },
});

// 11/15. M_Howitzer_Smoke_Cheaper(_DOF) — lit translucent smoke (515 + 418 uses)
// Evidence: HeightMaskParticle_SubUV_1 (flipbook, alpha), NormalParticle_SubUV, BaseColorScale,
// EmmisiveScale, EmissiveStrength, FlattenNormal, DepthFaeDistance, Power, GS_ForceColorToGray +
// GS_GrayColorScale (MF_GSBloodRGBColorToGray; bound at run time through MaterialParameters to
// System.GS_float_ForceGrayColor). Algorithm: flipbook colour × particle colour, normal map scaled by
// FlattenNormal, emissive = base × EmmisiveScale × EmissiveStrength, opacity = flipbook alpha × particle
// alpha × depth fade; desaturated by GS_ForceColorToGray.
function howitzer(p, ctx) {
  return wrap([
    `vec4 t = ${sub(p, ctx, "HeightMaskParticle_SubUV_1")};`,
    `vec3 base = t.rgb * i.color.rgb * ${sc(p, "BaseColorScale", 1)};`,
    p.has("GS_ForceColorToGray") ? `base = mix(base, vec3(nLum(base)) * ${sc(p, "GS_GrayColorScale", 1)}, nSat(${sc(p, "GS_ForceColorToGray", 0)}));` : null,
    ctx.lit ? "m.baseColor = base;" : null,
    `m.emissive = base * ${ctx.lit ? `${sc(p, "EmmisiveScale", 0)} * ${sc(p, "EmissiveStrength", 1)}` : "1.0"};`,
    `m.normal = nNormalTS(${sub(p, ctx, "NormalParticle_SubUV", "normal")}, ${sc(p, "FlattenNormal", 1)});`,
    `float op = nSat(nPow(t.a, ${sc(p, "Power", 1)}) * i.color.a);`,
    depthFade(p, ctx, "DepthFaeDistance", 200),
    "m.opacity = op;",
  ]);
}
registerMaterialTemplate("M_Howitzer_Smoke_Cheaper_DOF", { name: "M_Howitzer_Smoke_Cheaper_DOF", build: howitzer });
registerMaterialTemplate("M_Howitzer_Smoke_Cheaper", { name: "M_Howitzer_Smoke_Cheaper", build: howitzer });

// 12. M_kuosan_01 — additive unlit expanding rings / glows (503 uses)
// Evidence: Tex slot (T_Ring_001, Glow_028 …), Color, liangdu (brightness), quse (desaturate),
// Alpha, TexRefine + UseRefine, FadeDistance, MF_Distortion constants (Open Distortion off in every member),
// colour separation (channel 2, UseColorSeparation), function ParticleColor.
registerMaterialTemplate("M_kuosan_01", {
  name: "M_kuosan_01",
  build(p, ctx) {
    const L = [
      `vec4 t = ${ctx.subUV ? `nSubUV(${p.tex("Tex")}, i)` : tex(p, "Tex", "i.uv")};`,
      `float v = ${p.alphaOf("Tex", "t")};`,
      p.sw("UseRefine", false) ? `v = nRefine(v, ${vc(p, "TexRefine", [1, 1, 1, 0.5])});` : null,
      `vec3 col = nDesaturate(t.rgb, ${sc(p, "quse", 0)}) * ${vc(p, "Color")}.rgb * i.color.rgb * ${sc(p, "liangdu", 1)} * v;`,
      p.sw("UseColorSeparation", false) ? colorSep(p, "v", p.dyn(p.dynChannel("ColorSeparationIntensity")), "__none") : null,
      "m.emissive = col;",
      `float op = i.color.a * ${sc(p, "Alpha", 1)};`,
      depthFade(p, ctx, "FadeDistance", 200),
      "m.opacity = op;",
    ];
    return wrap(L);
  },
});

// 13. M_SnowSmoke_01 — lit translucent sand/snow smoke (488 uses)
// Evidence: HeightMaskParticle_SubUV_1 (8x8), NormalParticle_SubUV, Mask (Mask UVS), Noise A/B (Noise A/B
// UVS, UseExNoise), SnowBrightness (25–5000: sparkle gain), BaseColorBrightness, EmissiveBrightness,
// AlphaExp, Alpha, DepthFaeDistance, CameraDepthFade (UseCameraDepthFade). Algorithm: lit flipbook smoke;
// the two noise layers multiplied and raised give sparse glints scaled by SnowBrightness inside the mask.
registerMaterialTemplate("M_SnowSmoke_01", {
  name: "M_SnowSmoke_01",
  build(p, ctx) {
    return wrap([
      `vec4 t = ${sub(p, ctx, "HeightMaskParticle_SubUV_1")};`,
      `vec3 base = t.rgb * i.color.rgb * ${sc(p, "BaseColorBrightness", 1)};`,
      "m.baseColor = base;",
      `m.normal = nNormalTS(${sub(p, ctx, "NormalParticle_SubUV", "normal")}, ${sc(p, "normalIntensity", 1)});`,
      `float mk = ${tex(p, "Mask", `nTexUV(i.quad, ${vc(p, "Mask UVS", [1, 1, 0, 1])})`)}.r;`,
      p.sw("UseExNoise", true)
        ? `float glint = nPow(${tex(p, "Noise A", `nTexUV(i.quad, ${vc(p, "Noise A UVS", [2, 2, 0.2, 0.5])})`)}.r * ${tex(p, "Noise B", `nTexUV(i.quad, ${vc(p, "Noise B UVS", [10, 10, -0.2, -0.5])})`)}.r, 8.0) * ${sc(p, "SnowBrightness", 1)} * mk;`
        : "float glint = 0.0;",
      `m.emissive = base * ${sc(p, "EmissiveBrightness", 1)} * 0.1 + vec3(glint) * i.color.rgb * 0.01;`,
      `float op = nPow(t.a, ${sc(p, "AlphaExp", 1)}) * i.color.a * ${sc(p, "Alpha", 1)};`,
      depthFade(p, ctx, "DepthFaeDistance", 100),
      camFade(p),
      "m.opacity = op;",
    ]);
  },
});

// 14. M_stone_01 — masked lit rock-chunk flipbooks (421 uses)
// Evidence: Base (T_Concrete_ChunkSubUV_D, alpha), Normal, AO, Metallic/Roughness/Specular,
// TextureNormal_Intensity, RandomNormal_Intensity + SpecularRandom (per-particle variation), BackfaceLit;
// OpacityMask/AmbientOcclusion connected, CameraDepthFade (UseCameraDepthFade).
registerMaterialTemplate("M_stone_01", {
  name: "M_stone_01",
  build(p, ctx) {
    return wrap([
      `vec4 t = ${sub(p, ctx, "Base")};`,
      "m.baseColor = t.rgb * i.color.rgb;",
      `vec3 n = nNormalTS(${sub(p, ctx, "Normal", "normal")}, ${sc(p, "TextureNormal_Intensity", 1)});`,
      `n.xy += (vec2(fract(i.random * 13.7), fract(i.random * 71.3)) - 0.5) * ${sc(p, "RandomNormal_Intensity", 0)};`,
      "m.normal = normalize(n);",
      `m.ao = ${sub(p, ctx, "AO")}.r;`,
      `m.roughness = ${sc(p, "Roughness", 0.12)}; m.metallic = ${sc(p, "Metallic", 0)};`,
      `m.specular = ${sc(p, "Specular", 0.2)} * mix(1.0, i.random, ${sc(p, "SpecularRandom", 0)});`,
      `m.emissive = m.baseColor * ${sc(p, "BackfaceLit", 0)} * uAmbient;`,
      "float op = t.a * i.color.a;",
      camFade(p),
      ctx.masked ? "m.opacityMask = op;" : "m.opacity = op;",
    ]);
  },
});

// 16. M_LightningArc_01 — additive two-sided arc meshes (267 uses)
// Evidence: Base (T_Lightning_09 …) with Base U/V Tiling + Offset speed + BaseUOffset/BaseVOffset +
// Rotator (CustomRotator), Mask (M U/V Tiling, M U/V Offset), BaseRefine / MaskRefine, Color × Intensity ×
// Alpha, FadeDist, ShanShuo flicker (channel 0, UserOffshanshuo), WorldPositionOffset (spline jitter: not
// reproduced, vertex part is shared).
registerMaterialTemplate("M_LightningArc_01", {
  name: "M_LightningArc_01",
  build(p, ctx) {
    const L = [
      `vec2 buv = nRotate(i.uv, vec2(0.5), ${sc(p, "Rotator", 0)} / 360.0) * vec2(${sc(p, "Base U Tiling", 1)}, ${sc(p, "Base V Tiling", 1)});`,
      p.sw("Base Open Loop Offset speed", true) ? `buv += vec2(${sc(p, "Base U Offset speed", 0)}, ${sc(p, "Base V Offset speed", 0)}) * uTime;` : null,
      `buv += vec2(${sc(p, "BaseUOffset", 0)}, ${sc(p, "BaseVOffset", 0)});`,
      `vec4 s = ${tex(p, "Base", "buv")};`,
      `float b = nSat(nRefine(${p.alphaOf("Base", "s")}, ${vc(p, "BaseRefine", [1, 1, 1, 0.5])}));`,
      `vec2 muv = i.uv * vec2(${sc(p, "M U Tiling", 1)}, ${sc(p, "M V Tiling", 1)}) + vec2(${sc(p, "M U Offset", 0)}, ${sc(p, "M V Offset", 0)});`,
      `float mk = nSat(nRefine(${tex(p, "Mask", "muv")}.r, ${vc(p, "MaskRefine", [1, 1, 1, 0.5])}));`,
      "float flick = 1.0;",
      p.sw("UserOffshanshuo", false) ? `flick = mix(0.2, 1.0, nHash(floor(uTime * 12.0 * ${sc(p, "ShanShuo", 1)} * ${p.dyn(p.dynChannel("ShanShuo"))}) + i.random * 31.0));` : null,
      `m.emissive = ${vc(p, "Color")}.rgb * i.color.rgb * ${sc(p, "Intensity", 1)} * b * mk * flick;`,
      `float op = i.color.a * ${sc(p, "Alpha", 1)};`,
      depthFade(p, ctx, "FadeDist", 10),
      ctx.masked ? "m.opacityMask = op;" : "m.opacity = op;",
    ];
    return wrap(L);
  },
});

// 17. M_FlareMesh — additive flare sprites (266 uses)
// Evidence: Radius, Hardness, Core Strength, Noise Tex (T_FireNoiseTile_03), Tile V, NoiseIntensity,
// Contrast, Particle Color Strength, GlowColor, Fade Distance, function LinearGradient, MF_ColorSeparation
// (UserColorSeparation), DynamicParameter channels 'Random Offset' and 'CorePower'.
registerMaterialTemplate("M_FlareMesh", {
  name: "M_FlareMesh",
  build(p, ctx) {
    const cRO = p.dynChannel("Random Offset"), cCP = p.dynChannel("CorePower");
    return wrap([
      `float core = nRadialGradientExp(i.uv, vec2(0.5), ${sc(p, "Radius", 0.5)}, 2.0 + 4.0 * ${sc(p, "Hardness", 0)});`,
      `float nz = ${tex(p, "Noise Tex", `vec2(i.uv.x + ${p.dyn(cRO)} + i.random, i.uv.y * ${sc(p, "Tile V", 0.02)} + uTime * 0.1)`)}.r;`,
      `nz = nSat((nz - 0.5) * (1.0 + ${sc(p, "Contrast", 0)} * 20.0) + 0.5) * ${sc(p, "NoiseIntensity", 1)};`,
      `float val = core * (nPow(core, ${p.dyn(cCP)}) * ${sc(p, "Core Strength", 1)} + nz);`,
      `vec3 col = mix(vec3(1.0), i.color.rgb, ${sc(p, "Particle Color Strength", 0.95)}) * val;`,
      p.sw("UserColorSeparation", false) ? colorSep(p, "val", "1.0", "__none") : null,
      "m.emissive = col;",
      "float op = i.color.a;",
      depthFade(p, ctx, "Fade Distance", 100),
      "m.opacity = op;",
    ]);
  },
});

// 18. M_Fire_Smoke — unlit translucent fire + smoke flipbooks (247 uses)
// Evidence: FireTex / SmokeTex (8x8: maxIndex_X/Y = 8), DynamicParameter channel 'Temp', MinTemp/MaxTemp +
// UseBlackBody, Smoke A, Desaturation, FadeDistance, MF_Fire_CameraFade (CamDistFade, CamDistFadePow,
// CameraFadeOFF), MF_FadeBasedOnViewAngle (CameraViewAngle), Open RGB / Open Aphla switches.
registerMaterialTemplate("M_Fire_Smoke", {
  name: "M_Fire_Smoke",
  build(p, ctx) {
    return wrap([
      `vec4 fire = ${sub(p, ctx, "FireTex")};`,
      `vec4 smoke = ${sub(p, ctx, "SmokeTex")};`,
      `float heat = fire.r * ${p.dyn(p.dynChannel("Temp"))};`,
      p.sw("UseBlackBody", false)
        ? `vec3 fc = nBlackBody(mix(${sc(p, "MinTemp", 1500)}, ${sc(p, "MaxTemp", 3000)}, nSat(heat))) * heat;`
        : "vec3 fc = fire.rgb * i.color.rgb;",
      `vec3 sm = nDesaturate(smoke.rgb, ${sc(p, "Desaturation", 0)}) * i.color.rgb;`,
      `float sa = ${p.alphaOf("SmokeTex", "smoke")} * ${sc(p, "Smoke A", 0.7)};`,
      "m.emissive = fc + sm * sa * 0.25;",
      "float op = nSat(max(fire.a, sa)) * i.color.a;",
      depthFade(p, ctx, "FadeDistance", 150),
      p.sw("CameraFadeOFF", false) ? null : `op *= nPow(nSat(i.pixelDepth / max(${sc(p, "CamDistFade", 200)}, 1.0)), ${sc(p, "CamDistFadePow", 2)});`,
      `op *= mix(1.0, nPow(abs(dot(i.normal, i.view)), 0.5), nSat(${sc(p, "CameraViewAngle", 2)} - 1.0));`,
      "m.opacity = op;",
    ]);
  },
});

// 19. M_Branch_Lightning — additive branch-lightning meshes / ribbons (241 uses)
// Evidence: Base (T_Crack1) + UserBaseTex, Base U/V Tiling + offset speeds, ThinRampExp, U/V Tiling,
// MF_Dissolve (SM_Dissolve_Dissolve/EdgeSharp/Offset, fixed T_Tile_A_007), DynamicParameter channels
// Erode_Edge / Spline_SpikeShapeScale / Erode / SplineWidth, ColorTint, NoiseBlend, colour separation.
// Algorithm: thin ramp across the strip (V) optionally × Base texture, eroded by noise with the Erode
// channel (edge glow from Erode_Edge), tinted ColorTint × particle colour.
registerMaterialTemplate("M_Branch_Lightning", {
  name: "M_Branch_Lightning",
  build(p, ctx) {
    const nz = p.constTex("T_Tile_A_007");
    const cE = p.dynChannel("Erode"), cEE = p.dynChannel("Erode_Edge");
    return wrap([
      `float thin = nPow(1.0 - abs(i.uv.y * 2.0 - 1.0), ${sc(p, "ThinRampExp", 3)});`,
      p.sw("UserBaseTex", false)
        ? `thin *= ${p.alphaOf("Base", `${tex(p, "Base", `i.uv * vec2(${sc(p, "Base U Tiling", 1)}, ${sc(p, "Base V Tiling", 1)}) + vec2(${sc(p, "Base U Offset speed", 0)}, ${sc(p, "Base V Offset speed", 0)}) * uTime`)}`)};`
        : null,
      `float n = mix(1.0, texture2D(${nz}, i.uv * vec2(${sc(p, "U Tiling", 1)}, ${sc(p, "V Tiling", 1)})).r, ${sc(p, "NoiseBlend", 0.25)} * 4.0);`,
      `float er = 1.0 - ${p.dyn(cE)} * ${sc(p, "SM_Dissolve_Dissolve", 0.5)} * 2.0;`,
      `float mask = nSat((n - er) * ${sc(p, "SM_Dissolve_EdgeSharp", 3)} + ${sc(p, "SM_Dissolve_Offset", 0.2)} + 0.5);`,
      `float edge = (1.0 - mask) * mask * 4.0 * ${p.dyn(cEE)};`,
      "float val = thin * mask;",
      `vec3 col = ${vc(p, "ColorTint")}.rgb * i.color.rgb * (val + edge * thin);`,
      p.sw("UserColorSeparation", true) ? colorSep(p, "val", "1.0", "__none") : null,
      "m.emissive = col;",
      "float op = i.color.a;",
      ctx.masked ? "m.opacityMask = op;" : "m.opacity = op;",
    ]);
  },
});

// 30. M_POMDecal_Particle_01 (beyond the top 20; decal domain, used by 122 decal renderers)
// Evidence: MD_DeferredDecal, Translucent DefaultLit; HM Texture (channel-packed: R/B ≈ 240 mean, G sparse —
// textures.json stats), Normal, Channel vector (selects/inverts a channel: [0,0,-1,0]), Base Color, Alpha,
// Dissolution, threshold, Normal_Intensity, POM_Intensity (parallax occlusion: not reproduced).
// Algorithm: mask = channel selected by Channel (negative = 1 - channel), opacity = mask × Alpha × decal fade
// above `threshold + Dissolution`, base colour = Base Color, lit with the normal map.
registerMaterialTemplate("M_POMDecal_Particle_01", {
  name: "M_POMDecal_Particle_01",
  build(p, ctx) {
    return wrap([
      `vec4 hm = ${tex(p, "HM Texture", "i.uv")};`,
      `vec4 ch = ${vc(p, "Channel", [0, 0, -1, 0])};`,
      "float mask = dot(hm, max(ch, 0.0)) + dot(1.0 - hm, max(-ch, 0.0));",
      `mask = nSat((mask - ${sc(p, "threshold", 0.2)} - ${sc(p, "Dissolution", 0)}) / max(1.0 - ${sc(p, "threshold", 0.2)}, 1e-3));`,
      `m.baseColor = ${vc(p, "Base Color", [0.07, 0.07, 0.07, 0])}.rgb * i.color.rgb;`,
      `m.emissive = m.baseColor * ${sc(p, "Dissolution_Emissive", 0)} * ${vc(p, "EmissiveColor")}.rgb;`,
      `m.normal = nNormalTS(${tex(p, "Normal", "i.uv", "normal")}, ${sc(p, "Normal_Intensity", 1)});`,
      `m.roughness = ${sc(p, "Roughness", 0.6)}; m.specular = ${sc(p, "Specular", 0.3)};`,
      `float op = mask * ${sc(p, "Alpha", 1)} * i.color.a;`,
      "m.opacity = op;",
    ]);
  },
});

/** Families with a dedicated template (rank order of families.md). */
export const TOP_FAMILIES = [
  "M_Rock_NG_01", "M_hardSpark_Alpha_GPU_Random", "M_BaseColor_Smoke_01_DOF", "M_Radial_Blur_Refraction",
  "M_Shockwave_FresnelBaseOnSphere", "M_pulse_03", "M_pulse_01", "M_pulse_02", "M_Lightning_01", "M_DebrisMaster",
  "M_Howitzer_Smoke_Cheaper_DOF", "M_kuosan_01", "M_SnowSmoke_01", "M_stone_01", "M_Howitzer_Smoke_Cheaper",
  "M_LightningArc_01", "M_FlareMesh", "M_Fire_Smoke", "M_Branch_Lightning", "M_HFM_hu_wind_wind",
];

export { genericMaterialBody };
