// GpuSceneBVH (TODO B1): GPU `sceneTrace` / `sceneOccluded` must agree with the CPU BVH and with the
// rasterizer on a scene mixing indexed, multi-material, instanced and skinned meshes, before and after update().
import assert from "node:assert/strict";
import { withHarnessPage } from "./browser.mjs";

const SIZE = 96;

const result = await withHarnessPage(async (page, ctx) => {
  const out = await page.evaluate(async (SIZE) => {
    const THREE = await import("three");
    const { FullScreenQuad } = await import("three/addons/postprocessing/Pass.js");
    const { GpuSceneBVH, GPU_SCENE_BVH_GLSL } = await import("/packages/action-3d/GpuSceneBVH.js");

    const renderer = new THREE.WebGLRenderer({ canvas: document.getElementById("c") });
    renderer.setSize(SIZE, SIZE, false);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(55, 1, 0.1, 100);
    camera.position.set(3.2, 2.6, 4.1);
    camera.lookAt(0, 0.4, 0);
    camera.updateMatrixWorld();

    const floor = new THREE.Mesh(new THREE.PlaneGeometry(8, 8).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x808080, roughness: 0.9 }));
    scene.add(floor);
    // Multi-material box: +X/-X faces red, others green (groups 0..5 -> materials by face).
    const boxMats = [0xff0000, 0xff0000, 0x00ff00, 0x00ff00, 0x00ff00, 0x00ff00].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.3 }));
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), boxMats);
    box.position.set(-0.6, 0.5, 0.2);
    box.rotation.y = 0.5;
    scene.add(box);
    const inst = new THREE.InstancedMesh(new THREE.SphereGeometry(0.3, 16, 12), new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x112233, emissiveIntensity: 2 }), 3);
    const m = new THREE.Matrix4();
    for (let i = 0; i < 3; i++) {
      inst.setMatrixAt(i, m.makeTranslation(0.9, 0.3 + i * 0.62, -0.6 + i * 0.25));
      inst.setColorAt(i, new THREE.Color().setRGB(i === 0 ? 1 : 0.2, i === 1 ? 1 : 0.2, i === 2 ? 1 : 0.2));
    }
    scene.add(inst);
    // Skinned cylinder with two bones, bent at runtime.
    const cyl = new THREE.CylinderGeometry(0.18, 0.18, 1.6, 12, 8);
    cyl.translate(0, 0.8, 0);
    const skinIndex = [], skinWeight = [];
    const p = cyl.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const w = Math.min(1, Math.max(0, (p.getY(i) - 0.6) / 0.4));
      skinIndex.push(0, 1, 0, 0);
      skinWeight.push(1 - w, w, 0, 0);
    }
    cyl.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndex, 4));
    cyl.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeight, 4));
    const b0 = new THREE.Bone(), b1 = new THREE.Bone();
    b1.position.y = 0.8;
    b0.add(b1);
    const skinned = new THREE.SkinnedMesh(cyl, new THREE.MeshStandardMaterial({ color: 0x3366ff }));
    skinned.add(b0);
    skinned.bind(new THREE.Skeleton([b0, b1]));
    skinned.position.set(1.3, 0, 1.5); // clear of the box / sphere probe sightlines
    scene.add(skinned);

    const tracer = new GpuSceneBVH();
    tracer.build(scene);

    const traceMat = new THREE.ShaderMaterial({
      uniforms: {
        ...tracer.uniforms,
        uCamWorld: { value: camera.matrixWorld },
        uInvProj: { value: camera.projectionMatrixInverse },
        uMode: { value: 0 },
        uLight: { value: new THREE.Vector3(1.5, 3.5, 1.0) },
        uProbe: { value: 0 },
        uRo: { value: new THREE.Vector3() },
        uRd: { value: new THREE.Vector3(0, -1, 0) },
      },
      vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: `
        precision highp float; precision highp int; precision highp usampler2D; precision highp sampler2D;
        ${GPU_SCENE_BVH_GLSL}
        uniform mat4 uCamWorld; uniform mat4 uInvProj; uniform int uMode; uniform vec3 uLight;
        uniform int uProbe; uniform vec3 uRo; uniform vec3 uRd;
        varying vec2 vUv;
        void main() {
          vec3 ro, rd;
          ndcToCameraRay(vUv * 2.0 - 1.0, uCamWorld, uInvProj, ro, rd);
          rd = normalize(rd);
          if (uProbe == 1) { ro = uRo; rd = normalize(uRd); }
          SceneHit h;
          if (!sceneTrace(ro, rd, h)) { gl_FragColor = vec4(0.0, 0.0, 0.0, -1.0); return; }
          if (uMode == 0) gl_FragColor = vec4(h.position, 1.0);
          else if (uMode == 1) gl_FragColor = vec4(h.faceNormal, 1.0);
          else if (uMode == 2) gl_FragColor = vec4(h.albedo, h.roughness);
          else if (uMode == 3) gl_FragColor = vec4(h.emissive, 1.0);
          else gl_FragColor = vec4(sceneVisible(h.position, h.faceNormal, uLight) ? 1.0 : 0.0, 0.0, 0.0, 1.0);
        }`,
    });
    const quad = new FullScreenQuad(traceMat);
    const rt = new THREE.WebGLRenderTarget(SIZE, SIZE, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const read = (mode) => {
      traceMat.uniforms.uMode.value = mode;
      renderer.setRenderTarget(rt);
      quad.render(renderer);
      const buf = new Float32Array(SIZE * SIZE * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, SIZE, SIZE, buf);
      renderer.setRenderTarget(null);
      return buf;
    };

    // Rasterized world positions for the same camera (pixel centers) as an independent reference.
    const posMat = new THREE.ShaderMaterial({
      vertexShader: `varying vec3 vW;
        #include <common>
        #include <skinning_pars_vertex>
        void main() {
          #include <skinbase_vertex>
          #include <begin_vertex>
          #include <skinning_vertex>
          vec4 w = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
          w = instanceMatrix * w;
          #endif
          w = modelMatrix * w;
          vW = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: "varying vec3 vW; void main() { gl_FragColor = vec4(vW, 1.0); }",
    });
    const rasterPositions = () => {
      scene.overrideMaterial = posMat;
      renderer.setRenderTarget(rt);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      renderer.render(scene, camera);
      scene.overrideMaterial = null;
      const buf = new Float32Array(SIZE * SIZE * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, SIZE, SIZE, buf);
      renderer.setRenderTarget(null);
      return buf;
    };

    const compare = (label) => {
      const gpuPos = read(0), gpuN = read(1), gpuAlb = read(2), gpuEm = read(3), gpuVis = read(4);
      const raster = rasterPositions();
      const ndc = new THREE.Vector3(), origin = new THREE.Vector3(), dir = new THREE.Vector3();
      const cpu = { point: new THREE.Vector3(), normal: new THREE.Vector3() };
      const light = traceMat.uniforms.uLight.value;
      let hits = 0, cpuAgree = 0, rasterAgree = 0, normalAgree = 0, visAgree = 0, maxPosErr = 0;
      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const i = (y * SIZE + x) * 4;
          ndc.set(((x + 0.5) / SIZE) * 2 - 1, ((y + 0.5) / SIZE) * 2 - 1, 0.5).unproject(camera);
          origin.copy(camera.position);
          dir.copy(ndc).sub(origin).normalize();
          const hit = tracer.raycastFirst(origin, dir, cpu);
          const gpuHit = gpuPos[i + 3] > 0;
          if (!!hit !== gpuHit) continue;
          if (!hit) { cpuAgree++; continue; }
          hits++;
          const err = Math.hypot(gpuPos[i] - cpu.point.x, gpuPos[i + 1] - cpu.point.y, gpuPos[i + 2] - cpu.point.z);
          maxPosErr = Math.max(maxPosErr, err);
          if (err < 2e-3) cpuAgree++;
          if (gpuN[i] * cpu.normal.x + gpuN[i + 1] * cpu.normal.y + gpuN[i + 2] * cpu.normal.z > 0.999) normalAgree++;
          if (raster[i + 3] > 0 && Math.hypot(raster[i] - gpuPos[i], raster[i + 1] - gpuPos[i + 1], raster[i + 2] - gpuPos[i + 2]) < 1e-2) rasterAgree++;
          // CPU shadow ray from the hit toward the light.
          const toL = light.clone().sub(cpu.point);
          const dist = toL.length();
          toL.divideScalar(dist);
          const o = cpu.point.clone().addScaledVector(cpu.normal, toL.dot(cpu.normal) >= 0 ? 1e-3 : -1e-3);
          const sh = tracer.raycastFirst(o, toL, { point: new THREE.Vector3(), normal: new THREE.Vector3() });
          const cpuVis = !sh || sh.distance > light.distanceTo(o) - 1e-3;
          if ((gpuVis[i] > 0.5) === cpuVis) visAgree++;
        }
      }
      // Material probes along explicit rays aimed at known faces (independent of the camera view).
      const probeRay = (o, d) => {
        traceMat.uniforms.uProbe.value = 1;
        traceMat.uniforms.uRo.value.copy(o);
        traceMat.uniforms.uRd.value.copy(d);
        const p = read(0), a = read(2), e = read(3);
        traceMat.uniforms.uProbe.value = 0;
        return { hit: p[3] > 0, pos: [p[0], p[1], p[2]], albedo: [a[0], a[1], a[2]], roughness: a[3], emissive: [e[0], e[1], e[2]] };
      };
      const V = (x, y, z) => new THREE.Vector3(x, y, z);
      const nX = V(Math.cos(0.5), 0, -Math.sin(0.5));
      return {
        label,
        pixels: SIZE * SIZE,
        hits,
        cpuAgree,
        rasterAgree,
        normalAgree,
        visAgree,
        maxPosErr,
        spheres: [0, 1, 2].map((k) => probeRay(V(3, 0.3 + k * 0.62, -0.6 + k * 0.25), V(-1, 0, 0))),
        boxFront: probeRay(box.position.clone().addScaledVector(nX, 0.9), nX.clone().negate()),
        boxTop: probeRay(V(-0.6, 2.0, 0.2), V(0, -1, 0)),
        aboveOldTip: probeRay(V(1.3, 3, 1.5), V(0, -1, 0)),
        aboveNewTip: probeRay(V(1.3 - 0.8 * Math.sin(0.9), 3, 1.5), V(0, -1, 0)),
      };
    };

    const before = compare("static");
    // Animate: bend the skinned cylinder and re-bake.
    b1.rotation.z = 0.9;
    skinned.updateMatrixWorld(true);
    const t0 = performance.now();
    const changed = tracer.update();
    const updateMs = performance.now() - t0;
    const after = compare("after-update");
    return { before, after, changed, updateMs, triangles: tracer.triangleCount };
  }, SIZE);
  ctx.assertNoErrors("gpu-scene-bvh");
  return out;
});

for (const r of [result.before, result.after]) {
  const n = r.pixels;
  assert.ok(r.hits > n * 0.5, `${r.label}: expected most pixels to hit geometry, got ${r.hits}/${n}`);
  assert.ok(r.cpuAgree >= n * 0.995, `${r.label}: GPU vs CPU hit agreement ${r.cpuAgree}/${n} (maxPosErr=${r.maxPosErr})`);
  assert.ok(r.normalAgree >= r.hits * 0.995, `${r.label}: face normal agreement ${r.normalAgree}/${r.hits}`);
  assert.ok(r.rasterAgree >= r.hits * 0.97, `${r.label}: GPU trace vs rasterized position agreement ${r.rasterAgree}/${r.hits}`);
  assert.ok(r.visAgree >= r.hits * 0.995, `${r.label}: shadow-ray visibility agreement ${r.visAgree}/${r.hits}`);
  const [s0, s1, s2] = r.spheres;
  assert.ok(s0.albedo[0] > 0.95 && s0.albedo[1] < 0.25, `${r.label}: instance 0 color ${s0.albedo}`);
  assert.ok(s1.albedo[1] > 0.95 && s1.albedo[0] < 0.25, `${r.label}: instance 1 color ${s1.albedo}`);
  assert.ok(s2.albedo[2] > 0.95 && s2.albedo[0] < 0.25, `${r.label}: instance 2 color ${s2.albedo}`);
  // Emissive 0x112233 x intensity 2, converted to linear by THREE.Color.
  assert.ok(Math.abs(s0.emissive[2] - 2 * 0.0331) < 0.01 && Math.abs(s0.emissive[0] - 2 * 0.0056) < 0.01, `${r.label}: instanced emissive ${s0.emissive}`);
  assert.ok(r.boxFront.albedo[0] > 0.95 && r.boxFront.albedo[1] < 0.05, `${r.label}: multi-material +X face must be red, got ${r.boxFront.albedo}`);
  assert.ok(r.boxTop.albedo[1] > 0.95 && r.boxTop.albedo[0] < 0.05, `${r.label}: multi-material +Y face must be green, got ${r.boxTop.albedo}`);
  assert.ok(Math.abs(r.boxFront.roughness - 0.3) < 1e-3, `${r.label}: box roughness ${r.boxFront.roughness}`);
}
assert.equal(result.changed, true, "update() must re-bake the skinned mesh");
// Straight-down probes: the unbent cylinder's cap sits at y=1.6; bending the upper bone by 0.9 rad moves the tip
// over x = 1.3 - 0.8 sin(0.9) at y ~ 1.3, so the GPU BVH must follow the re-baked skin.
assert.ok(Math.abs(result.before.aboveOldTip.pos[1] - 1.6) < 0.02, `unbent cap height ${result.before.aboveOldTip.pos}`);
assert.ok(result.after.aboveOldTip.pos[1] < 1.3, `bent cylinder must leave the old cap column (y=${result.after.aboveOldTip.pos[1]})`);
assert.ok(Math.abs(result.before.aboveNewTip.pos[1]) < 0.02, `before bending the new-tip column hits the floor (y=${result.before.aboveNewTip.pos[1]})`);
assert.ok(result.after.aboveNewTip.pos[1] > 1.0 && result.after.aboveNewTip.albedo[2] > 0.95, `after update() the bent tip is hit (${JSON.stringify(result.after.aboveNewTip)})`);
console.log(
  `PASS GpuSceneBVH: ${result.triangles} tris, GPU/CPU agreement ${result.before.cpuAgree}/${result.before.pixels} -> ${result.after.cpuAgree}/${result.after.pixels}, ` +
    `raster agreement ${result.after.rasterAgree}/${result.after.hits}, shadow agreement ${result.after.visAgree}/${result.after.hits}, update ${result.updateMs.toFixed(1)} ms`,
);
