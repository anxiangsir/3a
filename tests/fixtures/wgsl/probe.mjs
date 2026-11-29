import { openWebGpuPage } from "./harness.mjs";
const H = await openWebGpuPage({ port: 8801 });
if (H.skip) { console.log("SKIP", H.skip); process.exit(0); }
console.log(JSON.stringify(H.adapter.info), H.adapter.ua);
const L = H.adapter.limits;
for (const k of ["maxStorageBuffersPerShaderStage","maxSampledTexturesPerShaderStage","maxSamplersPerShaderStage","maxStorageTexturesPerShaderStage","maxUniformBuffersPerShaderStage","maxComputeWorkgroupStorageSize","maxBindGroups","maxBindingsPerBindGroup","maxStorageBufferBindingSize","maxBufferSize","maxComputeWorkgroupsPerDimension","maxComputeInvocationsPerWorkgroup","maxUniformBufferBindingSize","maxDynamicStorageBuffersPerPipelineLayout"]) console.log(k, L[k]);
console.log("features", H.adapter.features.join(" "));
console.log("wgsl", H.adapter.wgsl.join(" "));
const r = await H.page.evaluate(`(async () => {
  const a = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  const d = await a.requestDevice();
  const code = \`
@group(0) @binding(0) var<storage, read> a: array<u32>;
@group(0) @binding(1) var<storage, read_write> o: array<u32>;
@compute @workgroup_size(1) fn main() {
  let x = bitcast<f32>(a[0]); let y = bitcast<f32>(a[1]); let z = bitcast<f32>(a[2]);
  o[0] = bitcast<u32>(x * y);            // denormal * 1.0
  o[1] = bitcast<u32>(x + x);            // denormal + denormal
  o[2] = bitcast<u32>(bitcast<f32>(a[3]) * bitcast<f32>(a[4]));   // tiny*tiny -> denormal result
  o[3] = bitcast<u32>(fma(bitcast<f32>(a[5]), bitcast<f32>(a[6]), bitcast<f32>(a[7])));
  o[4] = bitcast<u32>(bitcast<f32>(a[5]) * bitcast<f32>(a[6]) + bitcast<f32>(a[7]));
  let n = bitcast<f32>(a[8]);
  o[5] = select(0u, 1u, n != n);
  o[6] = select(0u, 1u, n < 1.0);
  o[7] = bitcast<u32>(min(n, 2.0));
  o[8] = bitcast<u32>(max(2.0, n));
  o[9] = bitcast<u32>(saturate(n));
  o[10] = bitcast<u32>(n);               // payload preserved through f32 var
  var f = n; f = -f; o[11] = bitcast<u32>(f);
  o[12] = bitcast<u32>(i32(n));
  o[13] = select(0u, 1u, x == 0.0);      // denormal == 0 ?
  o[14] = bitcast<u32>(max(x, 0.0));
  o[15] = bitcast<u32>(dot(vec3<f32>(bitcast<f32>(a[5]), 1.0, 1.0), vec3<f32>(bitcast<f32>(a[6]), bitcast<f32>(a[7]), 0.0)));
  o[16] = bitcast<u32>(sqrt(x));
  o[17] = bitcast<u32>(floor(x));
  o[18] = bitcast<u32>(abs(-x));
}\`;
  d.pushErrorScope("validation");
  const m = d.createShaderModule({ code });
  const ci = await m.getCompilationInfo();
  const p = await d.createComputePipelineAsync({ layout: "auto", compute: { module: m, entryPoint: "main" } });
  const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
  const bits = (v) => { f32[0] = v; return u32[0]; };
  const A = new Uint32Array(16);
  A[0] = 0x00000123; A[1] = bits(1); A[2] = 0; A[3] = bits(1e-20); A[4] = bits(1e-20);
  A[5] = bits(1.0000001); A[6] = bits(1.0000001); A[7] = bits(-1.0000002); A[8] = 0x7fc12345;
  const ab = d.createBuffer({ size: 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  d.queue.writeBuffer(ab, 0, A);
  const ob = d.createBuffer({ size: 128, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const rb = d.createBuffer({ size: 128, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const bg = d.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: ab } }, { binding: 1, resource: { buffer: ob } }] });
  const e = d.createCommandEncoder(); const ps = e.beginComputePass(); ps.setPipeline(p); ps.setBindGroup(0, bg); ps.dispatchWorkgroups(1); ps.end();
  e.copyBufferToBuffer(ob, 0, rb, 0, 128); d.queue.submit([e.finish()]);
  await rb.mapAsync(GPUMapMode.READ);
  const out = Array.from(new Uint32Array(rb.getMappedRange()));
  const err = await d.popErrorScope();
  const jf = Math.fround(Math.fround(1.0000001) * Math.fround(1.0000001) + Math.fround(-1.0000002));
  const js = Math.fround(Math.fround(Math.fround(1.0000001) * Math.fround(1.0000001)) + Math.fround(-1.0000002));
  return { out: out.slice(0, 19).map((v) => v.toString(16)), msgs: ci.messages.map((m) => m.message), err: err?.message, fused: bits(jf).toString(16), sep: bits(js).toString(16) };
})()`);
console.log(JSON.stringify(r, null, 1));
H.close();
