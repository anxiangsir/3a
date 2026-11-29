// Niagara material system: every recipe of the top-60 families (wukong-all vfx2 artifacts) builds a
// ShaderMaterial for its renderer kinds; templates resolve by family; blend / lit / distortion flags follow
// the recipe; parameters are addressable by UE name. GLSL compilation is exercised by the browser example
// (examples/niagara-renderers.html?check=1 compiles every built material with WebGL2).
//
//   bun tests/test-niagara-render-materials.mjs        (NIAGARA_VFX2_DIR overrides the artifact path)
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NiagaraMaterials, describeRecipe, materialTemplateFor } from "../packages/action-3d/niagara/NiagaraMaterial.js";
import { TOP_FAMILIES } from "../packages/action-3d/niagara/NiagaraMaterialFamilies.js";
import { recipeFileName } from "../packages/action-3d/niagara/NiagaraRenderAssets.js";

const DIR = process.env.NIAGARA_VFX2_DIR ?? "C:/Users/11111/project/3a_games/wukong-all/extract/artifacts/vfx2";

// synthetic recipe: always available
{
  const mats = new NiagaraMaterials({ texture: () => null, recipe: async () => null, textureInfos: async () => ({}) });
  const recipe = { key: "/Game/T", name: "T", familyName: "M_Unknown", blendMode: "BLEND_Additive", shadingModel: "MSM_Unlit", scalars: { Intensity: { value: 3 } }, vectors: { Color: { value: [1, 0.5, 0.25, 1] } } };
  const { material, desc, template } = mats.createFromRecipe(recipe, { kind: "sprite" });
  assert.equal(template.name, "generic");
  assert.equal(desc.blend, "ADDITIVE");
  assert.ok(material.fragmentShader.includes("void niagaraMaterial"));
  assert.equal(NiagaraMaterials.setParameter(material, "Intensity", 7), true);
  assert.equal(material.uniforms[material.userData.niagara.params.get("Intensity").id].value, 7);
  assert.equal(NiagaraMaterials.setParameter(material, "Color", [0, 1, 0, 1]), true);
  assert.equal(describeRecipe({ blendMode: "BLEND_Masked", opacityMaskClipValue: 0.5 }).clip, 0.5);
  assert.equal(describeRecipe({ root: { connectedInputs: { Refraction: {} } } }).distortion, true);
}

if (!existsSync(join(DIR, "materials/families.json"))) {
  console.log("niagara render materials: artifacts not found, synthetic checks only");
  process.exit(0);
}

const fam = JSON.parse(readFileSync(join(DIR, "materials/families.json"), "utf8"));
const textures = JSON.parse(readFileSync(join(DIR, "materials/textures.json"), "utf8")).textures;
const index = JSON.parse(readFileSync(join(DIR, "materials/index.json"), "utf8")).materials;
const assets = {
  texture: (entry, info, kind) => ({ isTexture: true, file: entry?.file ?? null, kind }),
  recipe: async (key) => JSON.parse(readFileSync(join(DIR, "materials/recipes", recipeFileName(key)), "utf8")),
  textureInfos: async () => textures,
};
const mats = new NiagaraMaterials(assets);
const top = new Set(fam.familiesTop.map((f) => f.family));
let built = 0;
const byTemplate = {};
for (const [key, m] of Object.entries(index)) {
  if (!top.has(m.family) || !m.roles?.includes("renderer")) continue;
  const recipe = JSON.parse(readFileSync(join(DIR, "materials", m.file), "utf8"));
  const kinds = Object.keys(recipe.uses ?? {}).filter((k) => ["sprite", "mesh", "ribbon", "decal"].includes(k));
  for (const kind of kinds.length ? kinds : ["sprite"]) {
    const subUV = kind === "sprite" && Object.keys(recipe.subUV?.renderers ?? {}).some((s) => s !== "1x1");
    const { material, desc, template } = mats.createFromRecipe(recipe, { kind, subUV, subImageSize: [8, 8], subImageBlend: true }, textures);
    assert.ok(material.fragmentShader.includes("void niagaraMaterial(in NIn i, inout NMat m)"), key);
    assert.equal(desc.translucent, !["OPAQUE", "MASKED"].includes(desc.blend), key);
    // every declared parameter uniform is bound
    for (const line of material.fragmentShader.split("\n")) {
      const mm = /^uniform \w+ (p[SVTC]\d+_\w+);/.exec(line);
      if (mm) assert.ok(mm[1] in material.uniforms, `${key}: ${mm[1]}`);
    }
    byTemplate[template.name] = (byTemplate[template.name] ?? 0) + 1;
    built++;
  }
}
for (const f of TOP_FAMILIES) {
  assert.ok(byTemplate[f] > 0, `family template ${f} used`);
  assert.equal(materialTemplateFor({ familyName: f }).name, f);
}
console.log(`niagara render materials: ${built} materials built (${Object.keys(byTemplate).length} templates):`, byTemplate);
