/**
 * NiagaraMaterial.js — UE material recipes (extract/artifacts/vfx2/materials/recipes/*.json) → three.js
 * ShaderMaterials for the Niagara renderers.
 *
 * A material = renderer-kind vertex part (sprite | mesh | ribbon | decal | vat) + shared fragment frame
 * (inputs, blend modes, lighting, depth fade, distortion) + a *template* fragment body chosen by the
 * recipe's root material family:
 *
 *   void niagaraMaterial(in NIn i, inout NMat m)   // fills UE material outputs
 *
 * NIn  (what UE's FMaterialPixelParameters offers): uv / uvB / subLerp (sub-UV frames A,B and the blend
 *      weight), uv1, quad (raw 0..1 quad / mesh UV0), color (particle colour), dyn0..dyn3 (dynamic
 *      parameters), world (three.js m), pixelDepth (UE cm), normal / tanX / tanY (world), relTime
 *      (normalised age), random (material random), particlePos, particleSize (UE cm), screenUV, view
 *      (unit vector to the camera, world), vertexColor, front (gl_FrontFacing).
 * NMat (UE material attributes): baseColor, emissive (HDR, never clamped), opacity, opacityMask,
 *      normal (tangent space), metallic, roughness, specular, refraction (IOR; 1 = none), subsurface, ao.
 *
 * Templates live in a registry keyed by root family name (`registerMaterialTemplate`). The generic
 * template below reads the recipe's parameters by UE name; NiagaraMaterialFamilies.js registers the top
 * families. Parameter uniforms are addressable by their UE names (`setMaterialParameter`) so renderer
 * MaterialParameters bindings drive them at run time.
 *
 * Scene hooks are shared uniforms (`NiagaraMaterials.globals`): scene depth (`uSceneDepth`) for depth
 * fade / decals, scene colour copy (`uSceneColor`) for distortion, ambient + main directional light and
 * the Niagara light pool for lit materials. Blending follows UE: Opaque, Masked (clip at
 * OpacityMaskClipValue), Translucent (SrcAlpha, 1-SrcAlpha), Additive (One, One, colour × opacity),
 * Modulate (Dst × Src), AlphaComposite (One, 1-SrcAlpha, premultiplied).
 */
import * as THREE from "three";

// ---------------------------------------------------------------------------------------------
// GLSL

const COMMON = /* glsl */ `
varying vec4 vUV0;      // xy sub-UV frame A, zw frame B
varying vec4 vUV1;      // xy raw quad / mesh UV0, zw ribbon UV1 / mesh UV1
varying vec4 vColor;
varying vec4 vDyn0;
varying vec4 vDyn1;
varying vec4 vDyn2;
varying vec4 vDyn3;
varying vec4 vWorld;    // xyz three.js world (m), w = view depth (m)
varying vec4 vNormal;   // xyz world normal, w = sub-image lerp
varying vec4 vTanX;     // xyz world tangent (texture U), w = normalized age
varying vec4 vTanY;     // xyz world bitangent (texture V), w = material random
varying vec4 vParticle; // xyz particle centre (three.js m), w = particle size (UE cm)
varying vec4 vVertexColor;
uniform float uTime;
vec3 ueToThree(vec3 p) { return vec3(p.x, p.z, p.y) * 0.01; }
vec3 ueDirToThree(vec3 d) { return vec3(d.x, d.z, d.y); }
`;

const VERTEX_TAIL = /* glsl */ `
  vec4 mv = viewMatrix * vec4(wp, 1.0);
  vWorld = vec4(wp, -mv.z);
  gl_Position = projectionMatrix * mv;
`;

const VERTEX = {
  sprite: /* glsl */ `
attribute vec2 corner;
attribute vec4 iCenter;  // UE cm (camera offset applied), w = normalized age
attribute vec4 iRight;   // Right * |Size.x| (UE cm), w = material random
attribute vec4 iUp;      // Up * |Size.y| (UE cm), w = sub-image index
attribute vec4 iColor;
attribute vec4 iDyn0;
attribute vec4 iDyn1;
attribute vec4 iDyn2;
attribute vec4 iDyn3;
attribute vec4 iUV;      // xy = UVScale * sign(Size) (flip), zw = PivotOffset
uniform vec4 uSubImageSize;
uniform float uSubImageBlend;
void main() {
  vec3 ue = iCenter.xyz + iRight.xyz * (corner.x - iUV.z) + iUp.xyz * (corner.y - iUV.w);
  vec3 wp = ueToThree(ue);
  vec2 uvTex = 0.5 + (corner - 0.5) * iUV.xy;
  float idx = iUp.w;
  float lerpv = fract(idx);
  float a = idx - lerpv + 0.5;
  float b = a + 1.0;
  vec2 cellA = vec2(floor(mod(a, uSubImageSize.x)), floor(a * uSubImageSize.z));
  vec2 cellB = vec2(floor(mod(b, uSubImageSize.x)), floor(b * uSubImageSize.z));
  vUV0 = vec4((cellA + uvTex) * uSubImageSize.zw, (cellB + uvTex) * uSubImageSize.zw);
  vUV1 = vec4(corner, uvTex);
  vec2 sgn = vec2(iUV.x < 0.0 ? -1.0 : 1.0, iUV.y < 0.0 ? -1.0 : 1.0);
  vec3 R = normalize(iRight.xyz + 1e-9) * sgn.x;
  vec3 U = normalize(iUp.xyz + 1e-9) * sgn.y;
  vec3 N = normalize(cross(R, U)) * (sgn.x != sgn.y ? -1.0 : 1.0);
  vNormal = vec4(ueDirToThree(N), uSubImageBlend * lerpv);
  vTanX = vec4(ueDirToThree(R), iCenter.w);
  vTanY = vec4(ueDirToThree(U), iRight.w);
  vParticle = vec4(ueToThree(iCenter.xyz), min(length(iRight.xyz), length(iUp.xyz)));
  vColor = iColor; vDyn0 = iDyn0; vDyn1 = iDyn1; vDyn2 = iDyn2; vDyn3 = iDyn3;
  vVertexColor = vec4(1.0);
${VERTEX_TAIL}
}
`,
  mesh: /* glsl */ `
attribute vec4 iM0;      // rows of the three.js-space 3x4 instance transform
attribute vec4 iM1;
attribute vec4 iM2;
attribute vec4 iColor;
attribute vec4 iDyn0;
attribute vec4 iDyn1;
attribute vec4 iDyn2;
attribute vec4 iDyn3;
attribute vec4 iMisc;    // x normalized age, y material random, z sub-image index, w particle size (UE cm)
#ifdef NIAGARA_HAS_UV1
attribute vec2 uv1;
#endif
#ifdef NIAGARA_HAS_TANGENT
attribute vec4 tangent;
#endif
#ifdef NIAGARA_HAS_VCOLOR
attribute vec4 color;
#endif
uniform vec4 uSubImageSize;
uniform float uSubImageBlend;
#ifdef NIAGARA_VAT_SOFT
uniform sampler2D uVatPos;
uniform vec4 uVatInfo;   // x frames, y fps, z display frame, w mode (0 display frame, 1 age, 2 dynamic param .x)
#endif
void main() {
  vec3 p = position;
  vec3 nrm = normal;
#ifdef NIAGARA_VAT_SOFT
  {
    // [INFERENCE] SideFX soft-body VAT: column/row of the vertex from UV1, one row block per frame,
    // RGB = offset from rest pose in Houdini/UE cm (Z up).
    float frames = max(uVatInfo.x, 1.0);
    float f = uVatInfo.w < 0.5 ? uVatInfo.z : (uVatInfo.w < 1.5 ? iMisc.x * (frames - 1.0) : iDyn0.x);
    f = clamp(floor(f), 0.0, frames - 1.0);
    vec2 vuv = vec2(uv1.x, uv1.y + f / frames);
    vec3 off = texture2D(uVatPos, vuv).xyz;
    p += ueToThree(off);
  }
#endif
  vec3 wp = vec3(dot(iM0.xyz, p) + iM0.w, dot(iM1.xyz, p) + iM1.w, dot(iM2.xyz, p) + iM2.w);
  vec3 c0 = vec3(iM0.x, iM1.x, iM2.x), c1 = vec3(iM0.y, iM1.y, iM2.y), c2 = vec3(iM0.z, iM1.z, iM2.z);
  mat3 cof = mat3(cross(c1, c2), cross(c2, c0), cross(c0, c1));
  vec3 N = normalize(cof * nrm);
#ifdef NIAGARA_HAS_TANGENT
  vec3 T = normalize(mat3(c0, c1, c2) * tangent.xyz);
  vec3 B = cross(N, T) * tangent.w;
#else
  vec3 T = normalize(cross(abs(N.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), N));
  vec3 B = cross(N, T);
#endif
  // mesh VF sub-UV (no +0.5 bias, no floor on the column)
  float idx = iMisc.z;
  float lerpv = fract(idx);
  float a = idx - lerpv;
  float b = a + 1.0;
  vec2 cellA = vec2(mod(a, uSubImageSize.x), floor(a * uSubImageSize.z));
  vec2 cellB = vec2(mod(b, uSubImageSize.x), floor(b * uSubImageSize.z));
  vUV0 = vec4((cellA + uv) * uSubImageSize.zw, (cellB + uv) * uSubImageSize.zw);
#ifdef NIAGARA_HAS_UV1
  vUV1 = vec4(uv, uv1);
#else
  vUV1 = vec4(uv, uv);
#endif
  vNormal = vec4(N, uSubImageBlend * lerpv);
  vTanX = vec4(T, iMisc.x);
  vTanY = vec4(B, iMisc.y);
  vParticle = vec4(iM0.w, iM1.w, iM2.w, iMisc.w);
  vColor = iColor; vDyn0 = iDyn0; vDyn1 = iDyn1; vDyn2 = iDyn2; vDyn3 = iDyn3;
#ifdef NIAGARA_HAS_VCOLOR
  vVertexColor = color;
#else
  vVertexColor = vec4(1.0);
#endif
${VERTEX_TAIL}
}
`,
  ribbon: /* glsl */ `
attribute vec3 rNormal;  // UE world
attribute vec3 rTanX;    // UE world, along the ribbon (texture U)
attribute vec4 rUV;      // xy UV0, zw UV1
attribute vec4 rColor;
attribute vec4 rDyn0;
attribute vec4 rDyn1;
attribute vec4 rDyn2;
attribute vec4 rDyn3;
attribute vec4 rMisc;    // x normalized age, y material random, z ribbon width (UE cm), w unused
void main() {
  vec3 wp = ueToThree(position);
  vec3 N = normalize(rNormal + 1e-9);
  vec3 T = normalize(rTanX + 1e-9);
  vec3 B = cross(N, T);
  vUV0 = vec4(rUV.xy, rUV.xy);
  vUV1 = vec4(rUV.xy, rUV.zw);
  vNormal = vec4(ueDirToThree(N), 0.0);
  vTanX = vec4(ueDirToThree(T), rMisc.x);
  vTanY = vec4(ueDirToThree(B), rMisc.y);
  vParticle = vec4(wp, rMisc.z);
  vColor = rColor; vDyn0 = rDyn0; vDyn1 = rDyn1; vDyn2 = rDyn2; vDyn3 = rDyn3;
  vVertexColor = vec4(1.0);
${VERTEX_TAIL}
}
`,
  decal: /* glsl */ `
attribute vec4 iPos;     // UE cm, w = fade
attribute vec4 iQuat;    // UE rotation
attribute vec4 iHalf;    // half size (UE cm), w = sort order
attribute vec4 iColor;
vec3 quatRotate(vec4 q, vec3 v) { vec3 t = 2.0 * cross(q.xyz, v); return v + q.w * t + cross(q.xyz, t); }
void main() {
  vec3 ue = iPos.xyz + quatRotate(iQuat, position * iHalf.xyz);
  vec3 wp = ueToThree(ue);
  vUV0 = vec4(0.0); vUV1 = vec4(0.0);
  vNormal = vec4(0.0, 1.0, 0.0, 0.0);
  vTanX = vec4(iPos.xyz, iPos.w);
  vTanY = iQuat;
  vParticle = vec4(iHalf.xyz, iHalf.w);
  vColor = iColor; vDyn0 = vec4(1.0); vDyn1 = vec4(1.0); vDyn2 = vec4(1.0); vDyn3 = vec4(1.0);
  vVertexColor = vec4(1.0);
${VERTEX_TAIL}
}
`,
  vat: /* glsl */ `
attribute vec2 corner;   // -0.5..0.5 quad
uniform sampler2D uVatPoints;   // RGBA16F, width uVatTex.x
uniform sampler2D uVatInst;     // per particle rows: 0..2 = 3x4 transform rows, 3 = colour, 4 = (frameStart, frameCount, quadSize m, normAge), 5 = dyn0
uniform vec4 uVatTex;           // x points texture width, y peak points per instance
void main() {
  float id = float(gl_InstanceID);
  float slot = floor(id / uVatTex.y);
  float pi = id - slot * uVatTex.y;
  int s = int(slot);
  vec4 misc = texelFetch(uVatInst, ivec2(s, 4), 0);
  if (pi >= misc.y) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vColor = vec4(0.0); return; }
  vec4 m0 = texelFetch(uVatInst, ivec2(s, 0), 0);
  vec4 m1 = texelFetch(uVatInst, ivec2(s, 1), 0);
  vec4 m2 = texelFetch(uVatInst, ivec2(s, 2), 0);
  int idx = int(misc.x + pi);
  int w = int(uVatTex.x);
  vec4 pt = texelFetch(uVatPoints, ivec2(idx - (idx / w) * w, idx / w), 0);
  vec3 lp = ueToThree(pt.xyz);
  vec3 center = vec3(dot(m0.xyz, lp) + m0.w, dot(m1.xyz, lp) + m1.w, dot(m2.xyz, lp) + m2.w);
  float scale = length(vec3(m0.x, m1.x, m2.x));
  vec4 mvc = viewMatrix * vec4(center, 1.0);
  mvc.xy += corner * misc.z * scale;
  // 5-bit spheremap normal in A (SideFX dynamic remeshing); soft family stores no normal
  vec3 nrm;
  if (pt.w > 0.0 && pt.w < 1.0) {
    float sa = pt.w * 1024.0;
    float xi = floor(sa / 32.0);
    vec2 xy = vec2(xi / 31.5, (sa - xi * 32.0) / 31.5) * 4.0 - 2.0;
    float d = dot(xy, xy);
    float k = sqrt(clamp(1.0 - d * 0.25, 0.0, 1.0));
    nrm = normalize(ueDirToThree(vec3(k * xy.x, k * xy.y, 1.0 - d * 0.5)));
  } else nrm = normalize((inverse(viewMatrix) * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
  vec3 wp = (inverse(viewMatrix) * mvc).xyz;
  vUV0 = vec4(corner + 0.5, corner + 0.5);
  vUV1 = vec4(corner + 0.5, corner + 0.5);
  vNormal = vec4(nrm, 0.0);
  vTanX = vec4(normalize((inverse(viewMatrix) * vec4(1.0, 0.0, 0.0, 0.0)).xyz), misc.w);
  vTanY = vec4(normalize((inverse(viewMatrix) * vec4(0.0, -1.0, 0.0, 0.0)).xyz), 0.0);
  vParticle = vec4(center, misc.z * 100.0);
  vColor = texelFetch(uVatInst, ivec2(s, 3), 0);
  vDyn0 = texelFetch(uVatInst, ivec2(s, 5), 0); vDyn1 = vec4(1.0); vDyn2 = vec4(1.0); vDyn3 = vec4(1.0);
  vVertexColor = vec4(1.0);
  vWorld = vec4(wp, -mvc.z);
  gl_Position = projectionMatrix * mvc;
}
`,
};

const FRAGMENT_HEAD = /* glsl */ `
#include <packing>
uniform sampler2D uSceneDepth;
uniform sampler2D uSceneColor;
uniform vec4 uViewport;       // drawing buffer w, h, 1/w, 1/h
uniform vec4 uDepthParams;    // near, far, perspective (1/0), depth bound (1/0)
uniform float uHasSceneColor;
uniform vec3 uAmbient;
uniform vec3 uSunDir;         // world, towards the light
uniform vec3 uSunColor;
uniform vec4 uLightPos[NIAGARA_MAX_LIGHTS];   // xyz world (m), w radius (m)
uniform vec4 uLightColor[NIAGARA_MAX_LIGHTS]; // rgb, w exponent (0 = inverse squared)
uniform int uLightCount;
uniform vec4 uDistortion;     // x 1/tan(fovY/2), y 1/aspect, z strength scale, w unused
uniform float uOpacityMaskClip;
uniform mat4 projectionMatrix;
uniform mat4 uInvProj;
uniform mat4 uCamWorld;

struct NIn {
  vec2 uv; vec2 uvB; float subLerp; vec2 quad; vec2 uv1;
  vec4 color; vec4 dyn0; vec4 dyn1; vec4 dyn2; vec4 dyn3;
  vec3 world; float pixelDepth; vec3 normal; vec3 tanX; vec3 tanY;
  float relTime; float random; vec3 particlePos; float particleSize;
  vec2 screenUV; vec3 view; vec4 vertexColor; bool front;
};
struct NMat {
  vec3 baseColor; vec3 emissive; float opacity; float opacityMask; vec3 normal;
  float metallic; float roughness; float specular; float refraction; vec3 subsurface; float ao;
};

const float PI = 3.14159265359;
float nSat(float x) { return clamp(x, 0.0, 1.0); }
float nLum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); } // UE Desaturation / luminance weights
vec3 nDesaturate(vec3 c, float f) { return mix(c, vec3(nLum(c)), f); }
float nPow(float x, float e) { return pow(max(x, 1e-6), e); }
vec4 nSample(sampler2D t, vec2 uv) { return texture2D(t, uv); }
// ParticleSubUV: frame A, blended with frame B when bSubImageBlend
vec4 nSubUV(sampler2D t, NIn i) {
  vec4 a = texture2D(t, i.uv);
  return i.subLerp > 0.0 ? mix(a, texture2D(t, i.uvB), i.subLerp) : a;
}
// Tangent-space normal from a normal map (BC5 / DXT5n style: RG = XY, Z rebuilt)
vec3 nNormalTS(vec4 s, float intensity) {
  vec2 xy = s.rg * 2.0 - 1.0;
  vec3 n = vec3(xy, sqrt(nSat(1.0 - dot(xy, xy))));
  return normalize(vec3(n.xy * intensity, n.z)); // MF_normalIntensity [INFERENCE]
}
// CustomRotator: rotation angle 0..1 = one turn, about centre
vec2 nRotate(vec2 uv, vec2 c, float turns) {
  float a = turns * 6.28318530718; float s = sin(a), co = cos(a);
  vec2 d = uv - c; return vec2(d.x * co - d.y * s, d.x * s + d.y * co) + c;
}
// MF_TextureUV [INFERENCE]: UVS = (tiling U, tiling V, rotation (turns, CustomRotator), pan speed U)
vec2 nTexUV(vec2 uv, vec4 uvs) { return nRotate(uv, vec2(0.5), uvs.z) * uvs.xy + vec2(uvs.w * uTime, 0.0); }
// MF_TextureRefine [INFERENCE]: x = power, y = multiply, z/w unused
float nRefine(float v, vec4 r) { return nPow(max(v, 0.0), r.x) * r.y; }
// UE RadialGradientExponential (CenterPosition, Radius, Density): ExponentialDensity of (1 - d/r)
float nRadialGradientExp(vec2 uv, vec2 c, float r, float density) {
  float x = nSat(1.0 - length(uv - c) / max(r, 1e-5));
  return 1.0 - exp(-x * density);
}
float nLinearGradient(float u) { return nSat(u); }
// Fresnel (UE): base + (1 - base) * (1 - saturate(N.V))^exponent
float nFresnel(NIn i, vec3 N, float exponent, float base) {
  float x = 1.0 - nSat(abs(dot(N, i.view)));
  return base + (1.0 - base) * nPow(x, exponent);
}
float nLinearDepth(float d) {
  if (uDepthParams.z > 0.5) return -perspectiveDepthToViewZ(d, uDepthParams.x, uDepthParams.y);
  return -orthographicDepthToViewZ(d, uDepthParams.x, uDepthParams.y);
}
// SceneDepth in UE cm (huge when no depth is bound)
float nSceneDepth(vec2 suv) {
  if (uDepthParams.w < 0.5) return 1e9;
  return nLinearDepth(texture2D(uSceneDepth, suv).x) * 100.0;
}
// DepthFade (soft particles): saturate((SceneDepth - PixelDepth) / FadeDistance)
float nDepthFade(NIn i, float fadeDistanceCm) {
  if (uDepthParams.w < 0.5 || fadeDistanceCm <= 0.0) return 1.0;
  return nSat((nSceneDepth(i.screenUV) - i.pixelDepth) / fadeDistanceCm);
}
// CameraDepthFade(FadeLength, FadeOffset): saturate((PixelDepth - FadeOffset) / FadeLength)
float nCameraDepthFade(NIn i, float fadeLength, float fadeOffset) {
  return nSat((i.pixelDepth - fadeOffset) / max(fadeLength, 1e-3));
}
// Blackbody (UE BlackBody expression, Planckian locus fit) [INFERENCE: same fit as MakeFromColorTemperature]
vec3 nBlackBody(float t) {
  t = clamp(t, 1000.0, 15000.0);
  float u = (0.860117757 + 1.54118254e-4 * t + 1.28641212e-7 * t * t) / (1.0 + 8.42420235e-4 * t + 7.08145163e-7 * t * t);
  float v = (0.317398726 + 4.22806245e-5 * t + 4.20481691e-8 * t * t) / (1.0 - 2.89741816e-5 * t + 1.61456053e-7 * t * t);
  float x = 3.0 * u / (2.0 * u - 8.0 * v + 4.0); float y = 2.0 * v / (2.0 * u - 8.0 * v + 4.0); float z = 1.0 - x - y;
  vec3 XYZ = vec3(x / y, 1.0, z / y);
  vec3 rgb = mat3(3.2404542, -0.9692660, 0.0556434, -1.5371385, 1.8760108, -0.2040259, -0.4985314, 0.0415560, 1.0572252) * XYZ;
  return max(rgb, 0.0);
}
// Cheap hash noise for flicker terms
float nHash(float n) { return fract(sin(n) * 43758.5453123); }
`;

const FRAGMENT_MAIN = /* glsl */ `
NIn nBuildInput() {
  NIn i;
  i.uv = vUV0.xy; i.uvB = vUV0.zw; i.subLerp = vNormal.w;
  i.quad = vUV1.xy; i.uv1 = vUV1.zw;
  i.color = vColor; i.dyn0 = vDyn0; i.dyn1 = vDyn1; i.dyn2 = vDyn2; i.dyn3 = vDyn3;
  i.world = vWorld.xyz; i.pixelDepth = vWorld.w * 100.0;
  i.normal = normalize(vNormal.xyz + 1e-9); i.tanX = normalize(vTanX.xyz + 1e-9); i.tanY = normalize(vTanY.xyz + 1e-9);
  i.relTime = vTanX.w; i.random = vTanY.w; i.particlePos = vParticle.xyz; i.particleSize = vParticle.w;
  i.screenUV = gl_FragCoord.xy * uViewport.zw;
  i.view = normalize(cameraPosition - vWorld.xyz);
  i.vertexColor = vVertexColor;
  i.front = gl_FrontFacing;
#ifdef NIAGARA_DECAL
  {
    // deferred decal: scene position from depth → decal box space (DeferredDecal.usf)
    if (uDepthParams.w < 0.5) discard;
    float d = texture2D(uSceneDepth, i.screenUV).x;
    if (d >= 1.0) discard;
    vec4 ndc = vec4(i.screenUV * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    vec4 vp = uInvProj * ndc; vp /= vp.w;
    vec3 wpos = (uCamWorld * vp).xyz;
    vec3 ue = vec3(wpos.x, wpos.z, wpos.y) * 100.0;
    vec4 q = vTanY;
    vec3 rel = ue - vTanX.xyz;
    vec3 t = 2.0 * cross(-q.xyz, rel);
    vec3 os = (rel + q.w * t + cross(-q.xyz, t)) / max(vParticle.xyz, vec3(1e-3));
    if (any(greaterThan(abs(os), vec3(1.0)))) discard;
    i.uv = os.zy * vec2(0.5, -0.5) + 0.5; i.uvB = i.uv; i.subLerp = 0.0; i.quad = i.uv; i.uv1 = i.uv;
    i.world = wpos; i.pixelDepth = -vp.z * 100.0;
    vec3 n = normalize(cross(dFdx(wpos), dFdy(wpos)));
    i.normal = dot(n, i.view) < 0.0 ? -n : n;
    i.view = normalize(cameraPosition - wpos);
    i.color.a *= nSat(vTanX.w); // DecalFade → decal lifetime opacity
  }
#endif
  return i;
}

vec3 nLight(NIn i, NMat m, vec3 N) {
  vec3 diffuse = m.baseColor * (1.0 - m.metallic);
  vec3 L = normalize(uSunDir);
  float ndl = dot(N, L);
#if defined(NIAGARA_TRANSLUCENT)
  // [INFERENCE] translucent lit particles: wrapped (half-Lambert) diffuse, like UE's volumetric translucency
  float wrapD = nSat(ndl * 0.5 + 0.5);
#else
  float wrapD = nSat(ndl);
#endif
  vec3 c = diffuse * (uAmbient * m.ao + uSunColor * wrapD);
#if defined(NIAGARA_SUBSURFACE)
  // [INFERENCE] Subsurface / TwoSidedFoliage: back-lit transmission through SubsurfaceColor
  c += m.subsurface * uSunColor * nSat(-ndl) * 0.5;
#endif
#if !defined(NIAGARA_TRANSLUCENT)
  vec3 H = normalize(L + i.view);
  float shin = 2.0 / max(m.roughness * m.roughness * m.roughness * m.roughness, 1e-3) - 2.0;
  c += uSunColor * mix(vec3(0.08 * m.specular), m.baseColor, m.metallic) * pow(nSat(dot(N, H)), shin) * nSat(ndl) * (shin + 2.0) / 8.0;
#endif
  for (int k = 0; k < NIAGARA_MAX_LIGHTS; k++) {
    if (k >= uLightCount) break;
    vec3 d = uLightPos[k].xyz - i.world;
    float dist = length(d);
    float r = uLightPos[k].w;
    float att;
    if (uLightColor[k].w > 0.0) att = pow(1.0 - nSat(dist * dist / (r * r)), uLightColor[k].w);
    else { float w = nSat(1.0 - pow(dist / r, 4.0)); att = w * w / max(dist * dist * 10000.0 + 1.0, 1.0); }
    float nl = dot(N, d / max(dist, 1e-4));
#if defined(NIAGARA_TRANSLUCENT)
    nl = nSat(nl * 0.5 + 0.5);
#else
    nl = nSat(nl);
#endif
    c += diffuse * uLightColor[k].rgb * att * nl;
  }
  return c;
}

void main() {
  NIn i = nBuildInput();
  NMat m;
  m.baseColor = vec3(0.0); m.emissive = vec3(0.0); m.opacity = 1.0; m.opacityMask = 1.0; m.normal = vec3(0.0, 0.0, 1.0);
  m.metallic = 0.0; m.roughness = 0.5; m.specular = 0.5; m.refraction = 1.0; m.subsurface = vec3(0.0); m.ao = 1.0;
  niagaraMaterial(i, m);
#ifdef NIAGARA_MASKED
  if (m.opacityMask <= uOpacityMaskClip) discard;
#endif
  vec3 nT = normalize(m.normal);
  vec3 Ng = i.normal;
#ifdef NIAGARA_TWO_SIDED
  if (!i.front) Ng = -Ng;
#endif
  vec3 N = normalize(i.tanX * nT.x + i.tanY * nT.y + Ng * nT.z);
  vec3 color = m.emissive;
#ifdef NIAGARA_LIT
  color += nLight(i, m, N);
#endif
  float a = nSat(m.opacity);
#ifdef NIAGARA_DISTORTION
  // UE distortion pass [INFERENCE: view-space normal xy * (IOR - 1), scaled by 1/tan(fov/2), aspect]:
  // the distorted scene colour replaces the background under the coverage of the refraction term.
  vec3 vn = normalize((viewMatrix * vec4(N, 0.0)).xyz);
  float ior = m.refraction;
  vec2 off = vn.xy * (ior - 1.0) * vec2(uDistortion.x * uDistortion.y, uDistortion.x) * uDistortion.z;
  float cover = nSat(abs(ior - 1.0) * 8.0);
  vec3 bg = uHasSceneColor > 0.5 ? texture2D(uSceneColor, i.screenUV + off).rgb : vec3(0.0);
  float da = uHasSceneColor > 0.5 ? cover : 0.0;
#if defined(NIAGARA_BLEND_ADDITIVE)
  gl_FragColor = vec4(bg * da + color * a, da);
#else
  gl_FragColor = vec4(bg * da + color * a * (1.0 - da), nSat(da + a * (1.0 - da)));
#endif
#elif defined(NIAGARA_BLEND_OPAQUE) || defined(NIAGARA_MASKED)
  gl_FragColor = vec4(color, 1.0);
#elif defined(NIAGARA_BLEND_ADDITIVE)
  gl_FragColor = vec4(color * a, 0.0);
#elif defined(NIAGARA_BLEND_MODULATE)
  gl_FragColor = vec4(color, 1.0);
#elif defined(NIAGARA_BLEND_ALPHACOMPOSITE)
  gl_FragColor = vec4(color, a);
#else
  gl_FragColor = vec4(color, a);
#endif
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

// ---------------------------------------------------------------------------------------------
// Parameters

function ident(prefix, name, n) {
  return `${prefix}${n}_${name.replace(/[^A-Za-z0-9]/g, "_").slice(0, 40)}`;
}

/**
 * Parameter collector handed to templates. Every scalar / vector / texture becomes a uniform addressable by
 * its UE name; static switches are compile-time booleans.
 */
export class MaterialParams {
  constructor(recipe, ctx) {
    this.recipe = recipe ?? {};
    this.ctx = ctx; // { assets, textureInfos, kind, renderer }
    this.uniforms = {};
    this.decl = [];
    this.byName = new Map(); // UE name → { id, type }
    this.n = 0;
    this.notes = [];
  }
  has(name) {
    const r = this.recipe;
    return !!(r.scalars?.[name] || r.vectors?.[name] || r.textures?.[name] || r.staticSwitches?.[name]);
  }
  scalarValue(name, def = 0) { const v = this.recipe.scalars?.[name]?.value; return typeof v === "number" ? v : def; }
  vectorValue(name, def = [1, 1, 1, 1]) {
    const v = this.recipe.vectors?.[name]?.value;
    if (!Array.isArray(v)) return def;
    return [v[0] ?? def[0], v[1] ?? def[1], v[2] ?? def[2], v[3] ?? def[3]];
  }
  /** Static switch (compile time). */
  sw(name, def = false) { const v = this.recipe.staticSwitches?.[name]?.value; return typeof v === "boolean" ? v : def; }
  /** Uniform float for scalar `name` → GLSL identifier. */
  scalar(name, def = 0) {
    const hit = this.byName.get(name);
    if (hit) return hit.id;
    const id = ident("pS", name, this.n++);
    this.uniforms[id] = { value: this.scalarValue(name, def) };
    this.decl.push(`uniform float ${id};`);
    this.byName.set(name, { id, type: "float" });
    return id;
  }
  /** Uniform vec4 for vector `name` (linear colour / UV transform). */
  vector(name, def = [1, 1, 1, 1]) {
    const hit = this.byName.get(name);
    if (hit) return hit.id;
    const id = ident("pV", name, this.n++);
    this.uniforms[id] = { value: new THREE.Vector4(...this.vectorValue(name, def)) };
    this.decl.push(`uniform vec4 ${id};`);
    this.byName.set(name, { id, type: "vec4" });
    return id;
  }
  /** Texture info (textures.json) for texture parameter `name`. */
  texInfo(name) {
    const t = this.recipe.textures?.[name];
    return t?.texture ? this.ctx.textureInfos?.[t.texture] ?? null : null;
  }
  /** True when the texture parameter resolves to an exported image. */
  hasTex(name) { return !!this.recipe.textures?.[name]?.file; }
  /** sampler2D uniform for texture parameter `name` (white / flat normal fallback). */
  tex(name, kind = "color") {
    const hit = this.byName.get(name);
    if (hit) return hit.id;
    const id = ident("pT", name, this.n++);
    const entry = this.recipe.textures?.[name];
    const info = this.texInfo(name);
    const k = kind === "auto" ? (info?.normalMap?.detected ? "normal" : "color") : kind;
    this.uniforms[id] = { value: this.ctx.assets ? this.ctx.assets.texture(entry, info, k) : null };
    this.decl.push(`uniform sampler2D ${id};`);
    this.byName.set(name, { id, type: "sampler2D" });
    if (!entry?.file) this.notes.push(`texture '${name}' missing (${entry?.missing ?? "no file"}): fallback`);
    return id;
  }
  /** Texture by asset-name match among constantTextures (fixed textures in the root graph). */
  constTex(match, kind = "color") {
    const list = this.recipe.constantTextures ?? [];
    const entry = list.find((t) => t.texture && t.texture.split("/").pop() === match) ?? null;
    const id = ident("pC", match, this.n++);
    const info = entry ? this.ctx.textureInfos?.[entry.texture] ?? null : null;
    this.uniforms[id] = { value: this.ctx.assets ? this.ctx.assets.texture(entry, info, kind) : null };
    this.decl.push(`uniform sampler2D ${id};`);
    return id;
  }
  /** GLSL expression turning a texture sample `s` into an alpha per textures.json alphaSource. */
  alphaOf(name, s) {
    const src = this.texInfo(name)?.alphaSource;
    if (src === "luminance") return `nLum(${s}.rgb)`;
    if (src === "none") return "1.0";
    return `${s}.a`;
  }
  /** Index of the DynamicParameter channel whose root name matches (case-insensitive), else -1. */
  dynChannel(...names) {
    const list = this.recipe.root?.dynamicParameterNames ?? [];
    for (let c = 0; c < list.length; c++) {
      const n = String(list[c]).toLowerCase();
      if (names.some((x) => n === x.toLowerCase())) return c;
    }
    return -1;
  }
  /** GLSL for DynamicParameter (set 0) channel `c` (1.0 when absent). */
  dyn(c) { return c < 0 ? "1.0" : `i.dyn0.${"xyzw"[c]}`; }
  usesFunction(name) { return (this.recipe.root?.functions ?? []).some((f) => f.endsWith("/" + name)); }
}

// ---------------------------------------------------------------------------------------------
// Template registry

const TEMPLATES = new Map();

/**
 * Registers a template for a root material family (familyName, e.g. "M_pulse_03"). A template is
 * `{ name, build(p: MaterialParams, ctx) → string }` returning GLSL that defines
 * `void niagaraMaterial(in NIn i, inout NMat m)`; optional `defines(p, ctx) → object`.
 */
export function registerMaterialTemplate(family, template) { TEMPLATES.set(family, template); }
export function materialTemplateFor(recipe) {
  return TEMPLATES.get(recipe?.familyName) ?? TEMPLATES.get("*generic");
}
export function materialTemplates() { return TEMPLATES; }

// ---------------------------------------------------------------------------------------------
// Generic template

const BASE_TEX_NAMES = ["Base", "BaseTex", "Base Map", "BaseColorTex", "Base Color Texture", "BaseColor", "Base Color", "Tex", "Texture", "MainTex", "Diffuse", "Albedo", "AlbedoMap", "Color Texture", "HeightMaskParticle_SubUV_1", "FireTex", "MaskTex", "Mask"];
const TINT_NAMES = ["Color", "BaseColor", "Base Color", "Base_Color", "EmissiveColor", "Emissive Color", "Tint", "ColorTint", "Albedo_Tint"];
const INTENSITY_NAMES = ["Intensity", "EmissiveBrightness", "Emissive Brightness", "BaseIntensity", "Brightness", "liangdu", "EmissiveStrength", "Glow", "Power"];
const ALPHA_NAMES = ["Alpha", "Opacity"];
const DEPTH_FADE_NAMES = ["FadeDistance", "Fade Distance", "DepthFaeDistance", "DepthFadeDistance", "Depth Fade Distance", "FadeDist", "SoftParticle"];
const NORMAL_TEX_NAMES = ["Normal", "NormalMap", "Normal Map", "Normal Tex", "BaseNormal", "NormalParticle_SubUV", "NormalTex"];

/** First existing name. */
export function firstName(p, kind, names) {
  const bag = kind === "tex" ? p.recipe.textures : kind === "vec" ? p.recipe.vectors : p.recipe.scalars;
  if (!bag) return null;
  for (const n of names) if (bag[n] && (kind !== "tex" || bag[n].file)) return n;
  return null;
}

/** Picks the base colour texture of a recipe (generic heuristics, documented in the report). */
export function pickBaseTexture(p) {
  const named = firstName(p, "tex", BASE_TEX_NAMES);
  if (named && !p.texInfo(named)?.normalMap?.detected) return named;
  for (const [name, t] of Object.entries(p.recipe.textures ?? {})) {
    if (!t.file) continue;
    const info = p.texInfo(name);
    if (info?.normalMap?.detected) continue;
    if (/position|lookup|rotation|cubemap|ibl|spare|debug/i.test(name)) continue;
    return name;
  }
  return null;
}

/** Shared generic body; also the fallback for families without a template. */
export function genericMaterialBody(p, ctx) {
  const lines = [];
  const base = pickBaseTexture(p);
  const sub = ctx.subUV;
  if (base) {
    const t = p.tex(base);
    lines.push(`vec4 tex = ${sub ? `nSubUV(${t}, i)` : `texture2D(${t}, i.uv)`};`);
    lines.push(`float texA = ${p.alphaOf(base, "tex")};`);
  } else {
    // no texture: soft round sprite (UE particles without a texture show the quad; ribbons/meshes stay solid)
    lines.push(ctx.kind === "sprite" ? "vec4 tex = vec4(1.0); float texA = nRadialGradientExp(i.quad, vec2(0.5), 0.5, 3.0);" : "vec4 tex = vec4(1.0); float texA = 1.0;");
  }
  const tint = firstName(p, "vec", TINT_NAMES);
  lines.push(`vec3 tint = ${tint ? `${p.vector(tint)}.rgb` : "vec3(1.0)"};`);
  const inten = firstName(p, "scalar", INTENSITY_NAMES);
  lines.push(`float inten = ${inten ? p.scalar(inten, 1) : "1.0"};`);
  const alpha = firstName(p, "scalar", ALPHA_NAMES);
  lines.push(`float alphaK = ${alpha ? p.scalar(alpha, 1) : "1.0"};`);
  lines.push("vec3 col = tex.rgb * tint * i.color.rgb * i.vertexColor.rgb;");
  if (ctx.lit) lines.push("m.baseColor = col;");
  else lines.push("m.emissive = col * inten;");
  lines.push("float op = texA * i.color.a * alphaK * i.vertexColor.a;");
  const nrm = firstName(p, "tex", NORMAL_TEX_NAMES);
  if (nrm && p.texInfo(nrm)?.normalMap?.detected) {
    const t = p.tex(nrm, "normal");
    lines.push(`m.normal = nNormalTS(${sub ? `nSubUV(${t}, i)` : `texture2D(${t}, i.uv)`}, ${p.has("normalIntensity") ? p.scalar("normalIntensity", 1) : "1.0"});`);
  }
  const fade = firstName(p, "scalar", DEPTH_FADE_NAMES);
  if (fade && ctx.translucent) lines.push(`op *= nDepthFade(i, ${p.scalar(fade, 100)});`);
  if (p.usesFunction("CameraDepthFade") && (p.sw("UseCameraDepthFade", false) || p.has("Fade Length"))) {
    if (p.sw("UseCameraDepthFade", true)) lines.push(`op *= nCameraDepthFade(i, ${p.scalar("Fade Length", 512)}, ${p.scalar("Fade Offset", 24)});`);
  }
  for (const s of ["Roughness", "Metallic", "Specular"]) if (p.has(s)) lines.push(`m.${s.toLowerCase()} = ${p.scalar(s)};`);
  if (ctx.distortion) {
    const r = firstName(p, "scalar", ["RefractionIntensity", "Refraction", "Refraction Intensity", "DistortionIntensity", "Distortion"]);
    lines.push(`m.refraction = mix(1.0, ${r ? p.scalar(r, 1.2) : "1.2"}, op);`);
    if (!nrm) lines.push("m.normal = nNormalTS(vec4(tex.rg, 0.0, 1.0), 1.0);");
  }
  lines.push(ctx.masked ? "m.opacityMask = op; m.opacity = 1.0;" : "m.opacity = op;");
  return `void niagaraMaterial(in NIn i, inout NMat m) {\n  ${lines.join("\n  ")}\n}`;
}

registerMaterialTemplate("*generic", {
  name: "generic",
  build: genericMaterialBody,
});

// ---------------------------------------------------------------------------------------------
// Material factory

const BLEND = {
  BLEND_Opaque: "OPAQUE", BLEND_Masked: "MASKED", BLEND_Translucent: "TRANSLUCENT", BLEND_Additive: "ADDITIVE",
  BLEND_Modulate: "MODULATE", BLEND_AlphaComposite: "ALPHACOMPOSITE", BLEND_AlphaHoldout: "TRANSLUCENT",
};

export const MAX_SHADER_LIGHTS = 8;

/** Shared uniforms (same objects in every material). */
export function createGlobalUniforms() {
  return {
    uTime: { value: 0 },
    uSceneDepth: { value: null },
    uSceneColor: { value: null },
    uViewport: { value: new THREE.Vector4(1, 1, 1, 1) },
    uDepthParams: { value: new THREE.Vector4(0.1, 1000, 1, 0) },
    uHasSceneColor: { value: 0 },
    uAmbient: { value: new THREE.Color(0.25, 0.27, 0.3) },
    uSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.4).normalize() },
    uSunColor: { value: new THREE.Color(1.6, 1.5, 1.35) },
    uLightPos: { value: Array.from({ length: MAX_SHADER_LIGHTS }, () => new THREE.Vector4()) },
    uLightColor: { value: Array.from({ length: MAX_SHADER_LIGHTS }, () => new THREE.Vector4()) },
    uLightCount: { value: 0 },
    // z = strength scale [INFERENCE: tuned so IOR 1.33 shifts ≈ 5 % of the screen at a 0.5 normal tilt]
    uDistortion: { value: new THREE.Vector4(1, 1, 0.15, 0) },
    uInvProj: { value: new THREE.Matrix4() },
    uCamWorld: { value: new THREE.Matrix4() },
  };
}

/** UE blend/shading description of a recipe (null recipe → engine DefaultMaterial-like opaque lit). */
export function describeRecipe(recipe) {
  const blend = BLEND[recipe?.blendMode] ?? "OPAQUE";
  const shading = recipe?.shadingModel ?? "MSM_DefaultLit";
  const lit = shading !== "MSM_Unlit";
  const distortion = !!(recipe?.root?.properties?.bUsesDistortion || recipe?.root?.connectedInputs?.Refraction || recipe?.root?.propertyConnected?.names?.includes("Refraction"));
  return {
    blend,
    lit,
    subsurface: /Subsurface|TwoSidedFoliage|Foliage/.test(shading),
    twoSided: !!recipe?.twoSided,
    clip: recipe?.opacityMaskClipValue ?? 0.3333,
    translucent: blend !== "OPAQUE" && blend !== "MASKED",
    masked: blend === "MASKED",
    distortion,
    domain: recipe?.materialDomain ?? "MD_Surface",
  };
}

/**
 * Builds and caches shader code per (recipe key, kind, variant); hands out one ShaderMaterial per renderer
 * (uniform objects are per material; globals are shared).
 */
export class NiagaraMaterials {
  constructor(assets, { maxLights = MAX_SHADER_LIGHTS } = {}) {
    this.assets = assets;
    this.globals = createGlobalUniforms();
    this.maxLights = maxLights;
    this.materials = new Set();
    this._code = new Map();
    this.stats = { built: 0, templates: Object.create(null) };
  }

  /**
   * Creates a material. `opts` = { kind: sprite|mesh|ribbon|decal|vat, subUV (bool), subImageSize [x,y],
   * subImageBlend (bool), hasUV1, hasTangent, hasVertexColor, vatSoft }. Resolves to
   * { material, desc, template, params: MaterialParams }.
   */
  async create(recipeKey, opts) {
    const recipe = recipeKey ? await this.assets.recipe(recipeKey) : null;
    const textureInfos = await this.assets.textureInfos().catch(() => ({}));
    return this.createFromRecipe(recipe, opts, textureInfos);
  }

  createFromRecipe(recipe, opts, textureInfos = {}) {
    const desc = describeRecipe(recipe);
    const kind = opts.kind;
    const ctx = {
      kind, assets: this.assets, textureInfos, recipe,
      subUV: !!opts.subUV, lit: desc.lit, masked: desc.masked, translucent: desc.translucent,
      distortion: desc.distortion, decal: kind === "decal", blendAdditive: desc.blend === "ADDITIVE",
    };
    const template = materialTemplateFor(recipe);
    const p = new MaterialParams(recipe, ctx);
    const body = template.build(p, ctx);
    const defines = {
      NIAGARA_MAX_LIGHTS: this.maxLights,
      [`NIAGARA_KIND_${kind.toUpperCase()}`]: "",
      [`NIAGARA_BLEND_${desc.blend}`]: "",
    };
    if (desc.lit) defines.NIAGARA_LIT = "";
    if (desc.translucent) defines.NIAGARA_TRANSLUCENT = "";
    if (desc.masked) defines.NIAGARA_MASKED = "";
    if (desc.subsurface) defines.NIAGARA_SUBSURFACE = "";
    if (desc.twoSided) defines.NIAGARA_TWO_SIDED = "";
    if (desc.distortion) defines.NIAGARA_DISTORTION = "";
    if (kind === "decal") defines.NIAGARA_DECAL = "";
    if (opts.hasUV1 || opts.vatSoft) defines.NIAGARA_HAS_UV1 = "";
    if (opts.hasTangent) defines.NIAGARA_HAS_TANGENT = "";
    if (opts.hasVertexColor) defines.NIAGARA_HAS_VCOLOR = "";
    if (opts.vatSoft) defines.NIAGARA_VAT_SOFT = "";
    Object.assign(defines, template.defines?.(p, ctx) ?? {});

    const vertexShader = COMMON + VERTEX[kind];
    const fragmentShader = COMMON + FRAGMENT_HEAD + p.decl.join("\n") + "\n" + body + "\n" + FRAGMENT_MAIN;

    const g = this.globals;
    const uniforms = {
      ...p.uniforms,
      uTime: g.uTime, uSceneDepth: g.uSceneDepth, uSceneColor: g.uSceneColor, uViewport: g.uViewport,
      uDepthParams: g.uDepthParams, uHasSceneColor: g.uHasSceneColor, uAmbient: g.uAmbient, uSunDir: g.uSunDir,
      uSunColor: g.uSunColor, uLightPos: g.uLightPos, uLightColor: g.uLightColor, uLightCount: g.uLightCount,
      uDistortion: g.uDistortion, uInvProj: g.uInvProj, uCamWorld: g.uCamWorld,
      uOpacityMaskClip: { value: desc.clip },
      uSubImageSize: { value: new THREE.Vector4(1, 1, 1, 1) },
      uSubImageBlend: { value: 0 },
    };
    const size = opts.subImageSize ?? [1, 1];
    uniforms.uSubImageSize.value.set(size[0], size[1], 1 / size[0], 1 / size[1]);
    uniforms.uSubImageBlend.value = opts.subImageBlend ? 1 : 0;

    const material = new THREE.ShaderMaterial({
      name: `${recipe?.name ?? "DefaultMaterial"}#${kind}`,
      vertexShader, fragmentShader, uniforms, defines,
      transparent: desc.translucent,
      depthWrite: !desc.translucent,
      depthTest: kind !== "decal",
      side: kind === "decal" ? THREE.BackSide : (desc.twoSided || kind !== "mesh" ? THREE.DoubleSide : THREE.FrontSide),
    });
    applyBlend(material, desc.blend, desc.distortion);
    material.extensions = material.extensions ?? {};
    material.userData.niagara = {
      recipeKey: recipe?.key ?? null, family: recipe?.familyName ?? null, template: template.name, desc, params: p.byName, notes: p.notes,
      // scene hooks this material samples (NiagaraRenderers.needs): opaque scene depth / scene colour copy
      usesSceneDepth: kind === "decal" || /\bn(DepthFade|SceneDepth)\s*\(/.test(body), usesSceneColor: desc.distortion,
    };
    this.materials.add(material);
    this.stats.built++;
    this.stats.templates[template.name] = (this.stats.templates[template.name] ?? 0) + 1;
    return { material, desc, template, params: p };
  }

  /** Sets a parameter on one material by UE name (MaterialParameters bindings / gameplay). */
  static setParameter(material, name, value) {
    const hit = material.userData.niagara?.params?.get(name);
    if (!hit) return false;
    const u = material.uniforms[hit.id];
    if (hit.type === "float") u.value = Array.isArray(value) ? value[0] : value;
    else if (hit.type === "vec4") {
      const a = Array.isArray(value) ? value : [value, value, value, 1];
      u.value.set(a[0] ?? 0, a[1] ?? 0, a[2] ?? 0, a[3] ?? 1);
    } else if (hit.type === "sampler2D" && value?.isTexture) u.value = value;
    return true;
  }

  release(material) {
    if (!material) return;
    this.materials.delete(material);
    material.dispose();
  }

  dispose() {
    for (const m of this.materials) m.dispose();
    this.materials.clear();
  }
}

export function applyBlend(material, blend, distortion) {
  if (distortion) {
    material.blending = THREE.CustomBlending;
    material.blendSrc = THREE.OneFactor;
    material.blendDst = THREE.OneMinusSrcAlphaFactor;
    material.blendSrcAlpha = THREE.ZeroFactor;
    material.blendDstAlpha = THREE.OneFactor;
    return;
  }
  switch (blend) {
    case "ADDITIVE":
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.OneFactor; material.blendDst = THREE.OneFactor;
      material.blendSrcAlpha = THREE.ZeroFactor; material.blendDstAlpha = THREE.OneFactor;
      break;
    case "MODULATE":
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.DstColorFactor; material.blendDst = THREE.ZeroFactor;
      material.blendSrcAlpha = THREE.ZeroFactor; material.blendDstAlpha = THREE.OneFactor;
      break;
    case "ALPHACOMPOSITE":
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.OneFactor; material.blendDst = THREE.OneMinusSrcAlphaFactor;
      break;
    case "TRANSLUCENT":
      material.blending = THREE.CustomBlending;
      material.blendSrc = THREE.SrcAlphaFactor; material.blendDst = THREE.OneMinusSrcAlphaFactor;
      material.blendSrcAlpha = THREE.OneFactor; material.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
      break;
    default:
      material.blending = THREE.NoBlending;
  }
}

export { VERTEX as NIAGARA_VERTEX_PARTS };
