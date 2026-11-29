# 游戏特效论文落地 TODO（3a.js）

上一轮整理的 60 篇论文，按依赖顺序排成可勾选的任务。每篇附引用（作者、出处、DOI 或 arXiv）、代码仓库、在 3a 里的落点、实现要点和验收标准。

## 实现状态（2026-11-28）

`[直接]` 5 篇、`[缩小]` 16 篇和它们的前置项已经实现进 3a.js（`3a/3d`；Mob-SS 超分因为是 CC BY-NC 4.0，单独放在 `3a/t1`）。下面各节里打勾的就是这些。`[离线]` 20 篇、`[原生]` 19 篇本轮没有做。越级物理内核和底层 WebGL2 图形学两篇教程里的模块（如 `FireXCombustion2D`、`FreeSurfaceLbm2D`、`MpmSandMud3D`、`GaussianSplatWebGL`、`WebglLightmapBaker`）不在本表范围内；其中的水箱和布料改用这里的 `FlipFluid`（ST-FLIP + 刚体双向耦合、浪花白沫）和 `VbdAccelerator`（`VbdOgcCloth` 的 `acceleration` 选项）。

- 测试：`bun run test:papers`（`tests/papers/`，headless Chrome + SwiftShader）。每个测试都和基线在同等预算下比较，并带一个必须失败的对照组。三轮独立代码审查后修过测试和实现，下表是修正后的数字。
- 文档：教程「2025–2026 图形学算法实战」（文档站 `#/tutorials/paper-graphics`，归在「渲染与特效」类），按 11 个领域讲原理、引用、3a 用法和下表的实测数字，并内嵌按需加载的实验页。
- SwiftShader 是 CPU 模拟的 GPU，表里的耗时只说明相对关系，不代表真实显卡上的速度。
- 第 0 节还没做的：0.3 没有给每个特效统一跑全套审计（各测试只用了相关的几个）；0.4 没有用 Mitsuba 做真值（测试用的是自建参考：CPU 蒙特卡洛、高采样数或小时间步）；0.5 只做了 3D 纹理序列回放（`VolumeRaymarcher.setDensitySequence`）；0.6 没做。

| 编号 | 3a 模块 | 实验页 | 结果（对基线） |
|---|---|---|---|
| B1 | `GpuSceneBVH` | — | 96×96 全像素 GPU 与 CPU BVH 命中 9216/9216 一致，阴影光线 5655/5655 一致；蒙皮网格 `update()` 后能命中新位置 |
| B2 R2 R3 B3 | `ReSTIRDirectLighting`、`ReSTIRGI`、`FlashLights.attachManyLights` | `restir-lab-3d` | 128 光源 SMAPE：ReSTIR 9.6、RIS 77.8、top-8 PointLights 92.3。R2 整体 −11%，难像素在开时域复用时基本不变（只在纯空间复用时 70.6 → 61.2）。R3 色噪 ×0.44（静止）/ ×0.53（移动），白光下略差（×1.18）。GI relMSE 9.47 → 0.97 |
| BG1 G4 G3 | `DdgiProbeVolume`、`RadianceCacheSH` | `gi-lab-3d` | DDGI 64 帧收敛到 relRMSE 0.070。Mobile-DDGI 光线少 8 倍，误差 0.182，全量 DDGI 0.155，round-robin 0.493：全量在每个窗口都更好。MobileRC 等时误差 0.028，纯路径追踪 0.056 |
| A2 | `TetCageRaycaster` | `accel-lab-3d` | 与精确蒙皮网格命中一致 99.1%；32 个角色每帧更新 13.4 ms，`SkinnedMeshBVH` refit 559 ms（CPU） |
| A4 | `AlphaMaskDag`，编码器在 `3a/optimize` | `accel-lab-3d` | 无损；4096² 叶片 0.046 bit/texel（原始 1-bit 的 1/21.9）；顺序 RLE 和无损 WebP 更小，但不能随机访问；各级覆盖率与盒滤波一致 |
| A1 | `MergedNodeBVH` | `accel-lab-3d` | 结果与 `sceneTrace` 一致；每条光线读取字节约为二叉 BVH 的 1/3；显存 closest-hit 912 KiB（二叉 951 KiB），仅遮挡 624 KiB；SwiftShader 下反而更慢 |
| BV1 V5 V4 | `VolumeRaymarcher`、`GaborFieldVolume` | `volume-lab-3d` | Jackknife 透射率偏差比 exp(−τ̂) 低 4.5 倍（方差感知采样下 8.8 倍）；渲染累积 96 帧后偏差低 7–9 倍，但单帧误差高约 1.8 倍，所以默认估计器是 naive，累积输出时再切 jackknife。Gabor 与带符号高斯同预算拟合 47.6 vs 41.0 dB；远景 LOD 少算 2.8 倍 kernel，混叠闪烁降 1.9 倍。支持 3D 纹理序列回放 |
| BF2 F2 BF3 F3 | `ParticleFluid`、`TubeMapBoundary` | `particle-fluid-lab-3d` | Tube Maps 比 3072 点求积快 343 倍，碗形网格溃坝 0 穿透。IPBF 迭代 8 次以上收敛优于 PBF，1–2 次更差；没有扩大稳定时间步（PBF、IPBF 都是 1/60），4/8 次迭代的优势来自阻尼 |
| BF4 F1 BF1 | `FlipFluid`、`GpuSmoke2D` | `grid-fluid-lab-3d`、`nextgen-physics-lab-3d`（水箱） | CFL 8 误差 ST-FLIP 0.362、FLIP 0.610、PF-FLIP 0.482；体积漂移 0.218、0.571、0.371。GPU 压力投影与 CPU 参考相差 1e-6。与 `AvbdRigidWorld` 双向耦合（真实形状、浮心浮力、阻力力矩、附加质量）：20 Hz 大步长 90 步，38 kg 木箱浮在水面、1600 kg 铁球沉底，关掉浮力时木箱留在底部；倾斜 35° 的浮板 3.5–5 s 平均倾角 6.2°（浮力作用在质心时 36.2°）；旋转凸包排水体积误差 0.6%（按包围盒 +200%） |
| BF9 F7 F12 | `DivFreeNoiseField`、`attachDivFreeFlow`、`MixwellMarbling` | `flow-noise-lab-3d` | 散度约 1e-8；5 个种子里 F7 粒子进入障碍物 0 次，Bridson 4 次（球）/ 14 次（圆角盒）；求值速度 1.48 倍。Mixwell 398 笔后梯度能量 1.67，半拉格朗日 0.36 |
| BD1 BD2 BD3 D1 D2 D3 | `DivideAndTruncate`、`BoneChainPhysics({ collision })`、`VertexBlockDescent` / `VbdAccelerator`、`BreakableShapeBody` | `softbody-lab-3d`、`nextgen-physics-lab-3d`（披风） | 披风关节穿透 43.3% → 0（关闭时与原实现逐位一致）。PAA 能量比调到最优 ρ 的 Chebyshev 低 6.5–76.8%。切割后 1 → 4 块，能量漂移 0.10%。布料（8–9 次迭代）用 period 6 + 能量保护：离收敛能量的距离中位数为普通 VBD 的 17%，关掉混合时 33% |
| M3 F13 | `patchGlintMaterial`、`patchDeformableWaveTexture` | `surface-fx-lab-3d` | GPU 与 JS 一致；视野拉远收敛到 GGX；10 倍拉伸时细节尺度 ×0.72 / ×0.97，UV 平流 ×10.9 |
| BM2 M2 | `HairStrands`、`HairRenderer` | `hair-lab-3d` | 4 个未参与调参的视角平均误差：单次散射 0.601、dual 0.363、M2 0.334（1 帧）/ 0.233（32 帧）。逆光视角 M2 亮度偏高 1.26–1.29 倍，单帧时有一个逆光视角不如 dual |
| BT1 T1 | `VelocityBuffer`；`TemporalSupersampler`（`3a/t1`） | `temporal-sr-lab-3d` | ¼ 像素 PSNR：T1 27.36、双线性 26.83，但调好的 TAA 28.34 更高；T1 不需要抖动、闪烁更低。插帧 29.73，帧混合 28.44 |

## 3a 现状（决定哪些能直接做）

- 渲染：three 0.186.1 的 `WebGLRenderer`（WebGL2）。后处理走 `EffectComposer`（`PostProcessStack`：GTAO → HDR Bloom → Vignette → 输出 → 3D LUT），材质改动靠 `onBeforeCompile`（`MaterialFx` 等）。仓库里没有 WebGPU，也没有 compute shader。
- 特效：JS 端更新的 `VfxSystem`（`SpriteLayer` / `Ribbon` / `ScreenGrab`）、`FlipbookPool`（单 draw call 的 InstancedMesh flipbook 粒子）、`BladeRibbon`；`FlashLights` 是固定数量的 `PointLight` 池，每帧只挑最亮的几个闪光；`ShallowBloodPool` 是 CPU `Float32Array` 浅水和血液扩散。
- 光线查询：three-mesh-bvh 0.9.x。`CollisionWorld` / `Stage` 用它做 CPU 碰撞和拾取；库里还有着色器内遍历用的 `MeshBVHUniformStruct` / `BVHShaderGLSL`，以及 `SkinnedMeshBVH`。
- 缺的基础件：运动矢量（velocity）缓冲、raymarch 体积（`fx-lab-3d.html` 的体积光是锥体网格）、光照贴图烘焙器（`Stage.js` 只在贴图槽列表里列了 `lightMap`）。
- 验收工具：`3a/qa` 的 `auditVfxSuite`（含 `auditGpuFrameTimeDelta`、`auditTemporalConsistency`、`auditFluidConservationAndDynamics`、`auditCollisionPenetration`、`auditOverdraw`、`auditShaderComplexity`、`auditTextureMemoryAndUvWaste`、`auditActiveParticleCount`），以及 `bun run test:vfx`、`bun run test:e2e`。

## 标记

| 标记 | 含义 | 篇数 |
|---|---|---|
| `[直接]` | 在 3a 里直接实现：WebGL2 shader 或 CPU JS 就够 | 5 |
| `[缩小]` | 在 3a 里做缩小版：需要 GPGPU ping-pong、three-mesh-bvh 软件光追或小规模 CPU 模拟 | 16 |
| `[离线]` | 离线生成，3a 运行时只用产物（烘焙数据、网络权重、flipbook 图集、3D 纹理序列） | 20 |
| `[原生]` | 浏览器里不现实（硬件光追、CUDA / warp 原语、64 位原子、每帧神经网络推理），只做原生原型 | 19 |

- 编号：`B*` 是前置（基线论文或 3a 基础件），`R/A/G/V/F/D/M/T/S` 是 60 篇论文。
- 代码：（官方）= 论文页或项目页链接的仓库，或仓库自述为该论文代码；（待核实）= 仓库名或账号与作者对得上，但未核实；— = 没找到。检索于 2026-11-27。
- 验收里的数字来自论文摘要，是作者硬件上的结果，复现时看相对基线的提升。标 [推断] 的是我的判断，论文里没写。

## 建议顺序

1. 第 0 节：技术路线和基础设施。
2. `[直接]`：F7 → M3 → F13 → F12；做完 BV1 后接 V5。
3. 有现成落点的 `[缩小]`：A2（对比 `SkinnedMeshBVH`）、D1（`BoneChainPhysics`）、T1（先做 BT1）。
4. 软件光追线：B1 → B2（接 `FlashLights`）→ R2 → R3 → BG1 → G4 → G3。
5. 流体线：BF2 → F2；BF3 → F3；BF4 → F1。
6. 离线产物线：先打通 0.5，再接 S9 → F4 → S5 / S6 / S7 / S8 → V2。
7. `[原生]`：在原生原型里跑官方代码（R5、R6、R7、R9、G5、S1、S2、S4 都有代码）。

```mermaid
flowchart LR
  P0["0 技术路线 / 基础设施"] --> B1["B1 软件光追"]
  B1 --> B2["B2 ReSTIR DI"]
  B2 --> R2 & R3
  B2 --> B3["B3 ReSTIR GI"]
  B1 --> G4 & G3
  B3 --> B4["B4 ReSTIR PT（原生）"]
  B4 --> R1 & R6 & R8 & R9
  B4 --> B5["B5 Reservoir Splatting"]
  B5 --> R4 & R5
  P0 --> BV1["BV1 体积 raymarch"]
  BV1 --> V5 & V4
  P0 --> BF["BF1–BF4 流体基线"]
  BF --> F1 & F2 & F3
  P0 --> OFF["0.5 离线产物通道"]
  OFF --> S9 & F4 & S5 & V2
```

## 0. 技术路线与基础设施

- [x] **0.1 定技术路线**：默认 3a 运行时继续用 WebGL2，`[原生]` 项放到独立的原生原型目录，不进 3a 包。给 3a 加 `three/webgpu` + TSL compute 单独评估：粒子散射、LBM、软件光追都会受益，但 `PostProcessStack` 的 `EffectComposer` 和各处 `onBeforeCompile` 补丁都要迁移。
- [x] **0.2 新模块流程**：`packages/action-3d/<Name>.js` → `packages/action-3d/index.js` 导出 → `types/action-3d.d.ts` 声明 → `bun run build` → `examples/fx-lab-3d.html` 加演示面板 → `tests/test-vfx-metrics.mjs` 加用例。
- [ ] **0.3 验收模板**：每个 3a 内特效至少跑 `auditGpuFrameTimeDelta` 和 `auditShaderComplexity`；时域方法加 `auditTemporalConsistency`；流体加 `auditFluidConservationAndDynamics`；粒子和碰撞加 `auditActiveParticleCount` / `auditCollisionPenetration`；全屏效果加 `auditOverdraw` / `auditTextureMemoryAndUvWaste`。
- [ ] **0.4 离线真值**：用 [Mitsuba 3](https://github.com/mitsuba-renderer/mitsuba3) 渲参考图，误差用 [ꟻLIP](https://github.com/NVlabs/flip) 和 relMSE。渲染类论文都对它比。
- [ ] **0.5 离线产物进 3a 的通道**：离线模拟、重建、生成的结果统一导成 flipbook 图集（给 `FlipbookPool`）、3D 纹理序列（给 BV1）或网络权重（uniform / `DataTexture`）。所有 `[离线]` 都依赖这一条。
- [ ] **0.6 原生原型环境**：[Falcor](https://github.com/NVIDIAGameWorks/Falcor)（R5 的代码基于 Falcor 8.0；G2 的同名仓库也基于 Falcor）、[RTXDI](https://github.com/NVIDIA-RTX/RTXDI)（ReSTIR DI/GI 参考实现）。

## 1. 实时光追与 ReSTIR

### 前置

- [x] **B1 · 软件光追基线** `[缩小]`
  - 落点：WebGL2 片元着色器里用 three-mesh-bvh 的 `MeshBVHUniformStruct` + `BVHShaderGLSL` 发 primary / shadow ray。参考 [three-gpu-pathtracer](https://github.com/gkjohnson/three-gpu-pathtracer)（基于 three-mesh-bvh 的 three.js 路径追踪器）。
  - 验收：命中结果与 CPU `raycast` 一致；用 `auditGpuFrameTimeDelta` 记下 1 spp 的开销，作为后面所有 `[缩小]` 光追项的基线。
- [x] **B2 · ReSTIR DI** `[缩小]` — Benedikt Bitterli 等，*ACM TOG 2020*，[10.1145/3386569.3392481](https://doi.org/10.1145/3386569.3392481)
  - 落点：`FlashLights` 现在只把最亮的 N 个闪光放进固定的 `PointLight` 池。改成对全部闪光做重采样，阴影光线走 B1，让上百个火花、爆炸光源都参与照明。
  - 验收：闪光数从 N 增到几百时，同等每帧开销下误差（对 0.4 的真值）低于 top-N 方案；`auditTemporalConsistency` 闪烁不超标。
- [x] **B3 · ReSTIR GI** `[缩小]`（小场景）— Yaobin Ouyang 等，*CGF 2021（HPG）*，[10.1111/cgf.14378](https://doi.org/10.1111/cgf.14378)
- [ ] **B4 · GRIS / ReSTIR PT** `[原生]` — Daqi Lin 等，*ACM TOG 2022*，[10.1145/3528223.3530158](https://doi.org/10.1145/3528223.3530158)
- [ ] **B5 · Reservoir Splatting** `[原生]` — Jeffrey Liu 等，*SIGGRAPH 2025*，[10.1145/3721238.3730646](https://doi.org/10.1145/3721238.3730646)
- [ ] **B6 · 双向路径追踪（BDPT）** `[原生]` — Eric Veach，博士论文第 10 章，Stanford 1997，[链接](https://graphics.stanford.edu/papers/veach_thesis/)
- [ ] **B7 · ReSTIR FG** `[原生]` — René Kern, Felix Brüll, Thorsten Grosch，*EGSR 2024*，[Eurographics 数字图书馆](https://diglib.eg.org/items/df98f89d-a0ca-4800-9bc4-74528feaf872) · 代码（官方）[TU-Clausthal-Rendering/ReSTIR-FG](https://github.com/TU-Clausthal-Rendering/ReSTIR-FG)

### 论文

- [x] **R2 · Compatibility-Guided Neighbor Selection for ReSTIR** `[缩小]`
  - 引用：Orion Junkins 等，*HPG 2026 最佳论文第 1 名*，[10.1145/3820024](https://doi.org/10.1145/3820024) · 代码（待核实）[orion-junkins/restir-eval](https://github.com/orion-junkins/restir-eval)（第一作者同名账号下的 ReSTIR 评测库）
  - 前置：B2
  - 实现：替换空间复用的邻居选择，按像素间路径兼容性挑邻居。论文称适用于任何像素空间 ReSTIR，且方差与相关性的权衡可调。
  - 验收：论文数字是 SMAPE 降 6–29%、时间协方差降 22–49%、额外开销 2–5%；3a 里看 `auditTemporalConsistency` 的闪烁率下降。
- [x] **R3 · Spatio-Temporal Control Variates with ReSTIR（ReSTCV）** `[缩小]`
  - 引用：Zhong Shi 等，*SIGGRAPH 2026*，[10.1145/3799902.3811113](https://doi.org/10.1145/3799902.3811113) · 代码（官方）[Hercier/ReSTCV](https://github.com/Hercier/ReSTCV)
  - 前置：B2（间接光版本需 B3）
  - 实现：把原本离线用的图像空间控制变量改成时空复用版本并接进 ReSTIR，解决用单一亮度做目标函数带来的彩色噪声。论文称只需小改现有管线。
  - 验收：彩色光源混合的场景（火焰橙 + 法术蓝）色噪明显下降，额外开销小。
- [ ] **R1 · ReSTIR PT Enhanced** `[原生]`
  - 引用：Daqi Lin, Markus Kettunen, Chris Wyman，*I3D 2026*，[10.1145/3804494](https://doi.org/10.1145/3804494) · 代码 —
  - 前置：B4
  - 实现：互惠邻居选择，空间复用开销减半；基于 footprint 的重连判据；用 duplication map 降低时空相关；直接光和 GI 共用 reservoir。
  - 验收：比基线 ReSTIR PT 快 2–3 倍，视觉和数值误差都更低。
  - 备注：互惠邻居选择和 duplication map 看起来不依赖 PT，可以先在 B2 / B3 上试 [推断]。
- [ ] **R4 · Multi-Layer Reservoir Splatting for Temporal Reuse under Disocclusion** `[原生]`
  - 引用：Pengpei Hong 等，*SIGGRAPH 2026*，[10.1145/3799902.3811232](https://doi.org/10.1145/3799902.3811232) · 代码 —
  - 前置：B5
  - 实现：多层屏幕空间 reservoir，用 reservoir splatting 在层间搬运样本，复用先被遮挡、后又露出的样本；用深度范围和重新定义的积分域省掉多数光线查询；只追踪从上一帧传下来的活跃域。
  - 验收：disocclusion 区域噪声大幅下降，额外开销小。
- [ ] **R5 · Real-Time Level-of-Detail Rendering with ReSTIR** `[原生]`
  - 引用：Yu-Chen Wang 等，*SIGGRAPH 2026*，[10.1145/3799902.3811100](https://doi.org/10.1145/3799902.3811100) · 代码（官方）[elite-sheep/ReSTIR-LoD](https://github.com/elite-sheep/ReSTIR-LoD)（README 写明是该论文的实现，基于 Falcor 8.0 和 Reservoir Splatting 代码）
  - 前置：B5
  - 实现：表面点映射，让拓扑不同的网格之间也能跨帧复用样本，LoD 切换时时空复用不中断。
  - 验收：LoD 场景里复用效率恢复，画质明显好于原 ReSTIR。
- [ ] **R6 · ReSTIR BDPT: Bidirectional ReSTIR Path Tracing with Caustics** `[原生]`
  - 引用：Trevor Hedstrom 等，*ACM TOG 2025（SIGGRAPH 2026 宣讲）*，[10.1145/3744898](https://doi.org/10.1145/3744898) · 代码（官方）[Shmaug/ReSTIR-BDPT](https://github.com/Shmaug/ReSTIR-BDPT)（第一作者账号）
  - 前置：B4、B6
  - 实现：在区分采样技术的扩展路径空间里做 GRIS；双向混合 shift mapping；能跨帧累积焦散的 caustics reservoir。
  - 验收：作者测试场景每帧约 50 ms，等时误差明显低于单向 ReSTIR。
- [ ] **R7 · Guided ReSTIR FG+** `[原生]`
  - 引用：René Kern 等，*EGSR 2026*，[10.2312/sr20261001](https://doi.org/10.2312/sr20261001) · 代码（官方）[TU-Clausthal-Rendering/Guided-ReSTIR-FG-Plus](https://github.com/TU-Clausthal-Rendering/Guided-ReSTIR-FG-Plus)
  - 前置：B7
  - 实现：GPU 上基于直方图的光子引导，把光路引向和当前视口相关的区域；ReSTIR FG+ 用反投影提升直视焦散的锐度和时域一致性，用 random replay 重追镜面路径。
  - 验收：大场景、多光源下实时渲染 GI 和焦散。
- [ ] **R8 · ReSTIR PG: Path Guiding with Spatiotemporally Resampled Paths** `[原生]`
  - 引用：Zheng Zeng 等，*SIGGRAPH Asia 2025*，[10.1145/3757377.3763813](https://doi.org/10.1145/3757377.3763813) · 代码 —
  - 前置：B4
  - 实现：用 ReSTIR 每帧接受的路径做密度估计，拟合轻量的引导分布，为下一帧生成更好的初始候选。
  - 验收：方差更低、对场景变化响应更快、相关性伪影更少，仍保持实时。
- [ ] **R9 · Forget Superresolution, Sample Adaptively (when Path Tracing)** `[原生]`
  - 引用：Martin Bálint 等，*ACM TOG 2026*，[10.1145/3811377](https://doi.org/10.1145/3811377) · 代码（官方）[balintio/fssa](https://github.com/balintio/fssa)（仓库描述即论文标题）
  - 前置：任意路径追踪器 + PyTorch 训练环境
  - 实现：面向每像素不到 1 个样本的端到端自适应采样 + 降噪；随机化采样位置，以便对神经采样器求梯度；色调映射感知的训练（可微 filmic 算子 + 感知损失）；gather 式金字塔降噪；可学习的 albedo demodulation。
  - 验收：比均匀稀疏采样（超分）更好地重建高光和阴影边界。

## 2. 光追加速结构

- [x] **A2 · Ray Tracing Massive Amounts of Animated Geometry** `[缩小]`
  - 引用：Holger Gruen 等，*HPG 2026 最佳论文第 3 名（并列）*，[10.1145/3820014](https://doi.org/10.1145/3820014) · 代码 —（第三方 DXR 演示：[Luckymanww/OpenCageRT](https://github.com/Luckymanww/OpenCageRT)）
  - 落点：对大量蒙皮角色做 CPU 射线查询（three-mesh-bvh）。
  - 实现：用四面体笼把静止网格切成互不相交的三角形集合，每个四面体在静止姿态下建一次 BVH；每帧只变换笼并重建四面体层的 BVH，射线进入四面体后变换回静止空间求交。适用于保持三角形连接关系的动画，顶点运动用笼诱导的分段线性变形近似。
  - 验收：角色数量上来后，每帧更新耗时和内存都低于 three-mesh-bvh 自带的 `SkinnedMeshBVH`；命中点偏差在可接受范围。
- [x] **A4 · Common Subtree Merging Compressed Opacity Micromaps** `[缩小]`
  - 引用：Thomas Chernaik, Jaina Modisett, Markus Billeter，*HPG 2026*，[10.1145/3820017](https://doi.org/10.1145/3820017) · 代码（待核实）[thomas-chernaik/CSMCOMM](https://github.com/thomas-chernaik/CSMCOMM)
  - 落点：WebGL 没有 OMM，但论文的压缩也能直接用在二值 alpha mask 纹理上（最低约 0.05 bit/texel），支持随机访问、不用解压。可以给 `packages/optimize` 加编码器，在植被和镂空材质的 shader 里解码。
  - 实现：公共子树合并的无损压缩；层级聚合不透明度，在中间 LOD 估计不透明度，减少细节走样。
  - 验收：shader 解码结果与原 mask 逐 texel 一致；体积对比现有 WebP 流程；`auditShaderComplexity` 的采样数在预算内。
- [x] **A1 · Memory-Efficient Bounding Volume Hierarchies with Merged Nodes for Hardware Ray Tracing** `[缩小]`
  - 引用：Jacob Haydel 等，*HPG 2026 最佳论文第 2 名*，[10.1145/3820018](https://doi.org/10.1145/3820018) · 代码 —
  - 落点：原文针对硬件光追的 BVH 格式。3a 能借的是思路，用来改 B1 软件遍历的 BVH 布局，减少纹理读取 [推断]。
  - 实现：块式宽 BVH，内部节点和叶节点都能合并成复合包围体；按数据搬运量（而不是计算量）重写 SAH；最优构建和贪心构建两种。
  - 验收：B1 同场景下每帧耗时和 BVH 纹理体积都下降。
- [ ] **A3 · Real-time Path Tracing of Massive Dynamic Foliage** `[原生]`
  - 引用：Dietger van Antwerpen 等，*HPG 2026 最佳论文第 3 名（并列）*，[10.1145/3820021](https://doi.org/10.1145/3820021) · 代码 —
  - 前置：支持分区顶层加速结构和聚簇 LOD 的硬件光追 API，以及 OMM
  - 实现：分区顶层加速结构 + 自动聚簇 LOD 生成 + OMM（用不透明度遮罩替代细枝、针叶、叶簇等无法再简化的细节）。
  - 验收：千万级植株、每株独立动画，LOD 切换的几何与动画误差在屏幕空间内有界。

## 3. 降噪、辐射缓存、GI

### 前置

- [x] **BG1 · DDGI** `[缩小]` — Zander Majercik 等，*JCGT 2019*，[链接](https://jcgt.org/published/0008/02/01/)：probe 网格 + 八面体辐照度和可见性图，probe 光线走 B1。
- [ ] **BG2 · Neural Radiance Caching** `[原生]` — Thomas Müller 等，*ACM TOG 2021*，[10.1145/3450626.3459812](https://doi.org/10.1145/3450626.3459812)
- [ ] **BG3 · 渐进光子映射** `[原生]` — Toshiya Hachisuka, Shinji Ogaki, Henrik Wann Jensen，*ACM TOG 2008*，[10.1145/1409060.1409083](https://doi.org/10.1145/1409060.1409083)

### 论文

- [x] **G4 · Mobile-DDGI** `[缩小]`
  - 引用：Taekgeun You 等，*I3D 2026 Companion*，[10.1145/3807895.3807920](https://doi.org/10.1145/3807895.3807920) · 代码（待核实）[ttaekgeun/PIKA](https://github.com/ttaekgeun/PIKA)（描述为 “Mobile DDGI Renderer”）
  - 前置：BG1、B1
  - 实现：优先更新视锥内的 probe；用 probe 重要性指标把很紧的光线预算分给感知上最重要的 probe。
  - 验收：光照和几何快速变化时画质不降，总光线数明显少于全量 DDGI。
- [x] **G3 · Locality-aware Training for Online Radiance Caching on Mobile（MobileRC）** `[缩小]`
  - 引用：Hyeonseung Yu 等，*CGF 2026 / EGSR 2026*，[10.1111/cgf.70537](https://doi.org/10.1111/cgf.70537) · 代码 —
  - 前置：B1（在线训练要路径追踪样本）；参考 Plenoxels（Sara Fridovich-Keil 等，*CVPR 2022*，[10.1109/CVPR52688.2022.00542](https://doi.org/10.1109/CVPR52688.2022.00542)）的体素 SH 表示
  - 落点：论文就是为没有矩阵加速单元的移动 GPU 设计的，体素里存 SH 系数，可以放进 WebGL2 的 3D 纹理 [推断]。
  - 实现：plenoxel 体素存球谐系数，表示方向分布；利用可学习的体素权重和训练样本之间的局部性，做移动端友好的训练。
  - 验收：论文在移动端、房间尺度场景、全高清下达到交互帧率；3a 里对比无缓存路径追踪的等时 ꟻLIP 误差。
- [ ] **G7 · Efficient Parametric Lightmaps（EPL）** `[离线]`
  - 引用：Tao Zhuang，*EGSR 2026*，[10.2312/sr20261016](https://doi.org/10.2312/sr20261016) · 代码 —
  - 前置：一份烘焙好的光照贴图（3a 没有烘焙器）
  - 落点：编码器放 `packages/optimize`，解码放材质 shader；三个可在运行时重新加权的分量可以接 `TimeOfDayController` [推断]。
  - 实现：把烘焙辐照度拆成三个强度可重新加权的分量；RGBV 编码，用感知校准的亮度通道 V 预测色度，大多数光照贴图不用单独存色度；两种预测器：全局 hue 梯度（三次多项式），以及空间变化的 hue 梯度（两张端点图双线性插值，多一次纹理采样）。
  - 验收：同码率下 PSNR 明显高于显式存 RGBV 的基线（论文用 Sponza）。
- [ ] **G8 · LightOpt: Lights Optimization for Real-time Rendering** `[离线]`
  - 引用：Tuo Chen 等，*SIGGRAPH 2026*，[10.1145/3799902.3811072](https://doi.org/10.1145/3799902.3811072) · 代码（待核实）[Mirage-c/LightOpt](https://github.com/Mirage-c/LightOpt)（与项目页同账号，暂无 README）；第三方复现 [Bathui/LightOpt_reproduce](https://github.com/Bathui/LightOpt_reproduce)
  - 落点：`packages/optimize` 加一个离线 pass，输入场景灯光，输出精简后的灯光。
  - 实现：可微光照优化，联合优化灯光参数，并在优化过程中删除、合并、插入灯光；两个损失分别减少灯光冗余重叠、防止欠照明；支持昼夜（Time-of-Day）光照。
  - 验收：论文在量产游戏场景里光照开销降 18–52%，画面优于美术手工精简；3a 里看灯光数量和 `auditGpuFrameTimeDelta`。
- [ ] **G6 · Frequency-Aware Spatial-Angular Gaussians for Efficient GI Precomputation and Real-Time Rendering** `[离线]`
  - 引用：Ishaan Shah, Simon Lucas, George Drettakis，*CGF 2026 / EGSR 2026*，[10.1111/cgf.70542](https://doi.org/10.1111/cgf.70542) · 代码 —
  - 落点：离线预计算；3a 运行时在 shader 里求各向异性球面高斯。
  - 实现：空间用 3D 高斯、方向用球面高斯来预计算并存储入射辐射；频率感知采样同时决定真值样本和高斯的摆放；渲染时利用各向异性球面高斯快速求值。
  - 验收：作者测试场景预计算不到 6 分钟；同帧率下画质好于其他方法。
- [ ] **G1 · Optimizing Vulkan Dispatch Schedules for Real-Time U-Net Denoising** `[原生]`
  - 引用：Karl Sassie 等，*HPG 2026*，[10.1145/3820016](https://doi.org/10.1145/3820016) · 代码（待核实）[kistenklaus/denox](https://github.com/kistenklaus/denox)（描述为渲染器内 U-Net 推理）
  - 说明：方法绑定 Vulkan，3a（WebGL2）用不上。
  - 实现：轻量的 ONNX → Vulkan 转换框架，网络全程驻留 GPU；基于图和性能剖析搜索 dispatch 调度（block 大小、数据布局、kernel 融合），并剪枝搜索空间。
  - 验收：在 Open Image Denoise 网络上比 TensorRT 等推理框架快。
- [ ] **G2 · Photon-Driven Neural Radiance Caching** `[原生]`
  - 引用：Julian Stamm, Tom Kneiphof, Reinhard Klein，*I3D 2026 Companion*，[10.1145/3807895.3807923](https://doi.org/10.1145/3807895.3807923) · 代码（待核实）[julcst/photon-nrc](https://github.com/julcst/photon-nrc)（描述为基于 Falcor 的 NRC / SPPM / Photon-NRC 实现）
  - 前置：BG2、BG3
  - 实现：稀疏渐进光子收集（SPPC），把渐进光子映射改成在线版本，给 NRC 提供稳定、低方差的训练目标。
  - 验收：焦散场景 ꟻLIP 误差最多降 2/3，每帧多约 2 ms。
- [ ] **G5 · A Generalizable Light Transport 3D Embedding for Global Illumination** `[原生]`
  - 引用：Bing Xu 等，*SIGGRAPH 2026*，[10.1145/3799902.3811095](https://doi.org/10.1145/3799902.3811095) · 代码（官方）[bing-xu-graphics/light_transformer](https://github.com/bing-xu-graphics/light_transformer)
  - 实现：用点表示把嵌入与场景拓扑解耦；线性复杂度的 transformer 编码长程光传输；渲染查询局部、彼此独立，每像素开销与场景规模无关。
  - 验收：不用逐场景重训，能泛化到百万三角形级的室内场景，视角一致、与分辨率无关。

## 4. 体积：烟、云、爆炸

### 前置

- [x] **BV1 · 体积 ray marching 基线** `[直接]`
  - 3a 里没有 raymarch 体积。做一个可复用的雾 / 云 / 烟 raymarcher：3D 噪声或 3D 纹理密度、单次散射、抖动步进。
  - 验收：`auditGpuFrameTimeDelta` 在预算内；`auditTemporalConsistency` 闪烁不超标。
- [ ] **BV2 · Volumetric ReSTIR** `[原生]` — Daqi Lin, Chris Wyman, Cem Yuksel，*ACM TOG 2021*，[10.1145/3478513.3480499](https://doi.org/10.1145/3478513.3480499)
- [ ] **BV3 · Null-scattering 路径积分** `[原生]` — Bailey Miller, Iliyan Georgiev, Wojciech Jarosz，*ACM TOG 2019*，[10.1145/3306346.3323025](https://doi.org/10.1145/3306346.3323025)
- [ ] **BV4 · RNA: Relightable Neural Assets** `[离线]` — Krishna Mullia 等，*ACM TOG 2024*，[10.1145/3695866](https://doi.org/10.1145/3695866)
- [ ] **BV5 · Don't Splat your Gaussians** `[原生]` — Jorge Condor 等，*ACM TOG 2025*，[10.1145/3711853](https://doi.org/10.1145/3711853)

### 论文

- [x] **V5 · Jackknife Transmittance and MIS Weight Estimation** `[直接]`
  - 引用：Christoph Peters，*ACM TOG 2025（SIGGRAPH Asia 2025）*，[10.1145/3763273](https://doi.org/10.1145/3763273) · 代码（官方）[MomentsInGraphics/path_tracer（jackknife 分支）](https://github.com/MomentsInGraphics/path_tracer/tree/jackknife)
  - 前置：BV1
  - 实现：用两组不同的随机数做分层抖动 ray marching，得到两个近似正态分布的光学深度估计，再用 exp(−τ) 的唯一最小方差无偏（UMVU）估计合成透射率；方差感知的重要性采样进一步降低偏差和方差；同一理论也能估计 MIS 权重。
  - 验收：同步数下，透射率偏差（对大量样本的参考值）明显低于直接取 exp(−τ̂)；开销固定，没有随机分支。
- [x] **V4 · Gabor Fields: Orientation-Selective Level-of-Detail for Volume Rendering** `[缩小]`
  - 引用：Jorge Condor 等，*ACM TOG 2026*，[10.1145/3811369](https://doi.org/10.1145/3811369) · 代码（官方）[Arcanous98/gabor_fields](https://github.com/Arcanous98/gabor_fields)
  - 前置：BV1、BV5
  - 落点：论文里的程序化云（用 Gabor 噪声调制的高斯）可以做 `ProceduralSkyEnv` 天空的云层 [推断]。
  - 实现：用 Gabor 核混合表示体积，零开销做方向选择性的频率滤波；剪枝图元来降频，不重新拟合、不加存储；每次光线递归随机选频率和方向，屏蔽大部分体积来加速遍历。
  - 验收：不同 LOD 间平滑过渡；远景帧时间下降；没有额外显存。
- [ ] **V2 · Environmental Volumetric Neural Shading of Clouds for Real-Time Rendering** `[离线]`
  - 引用：Rikard Olajos, Michael Doggett, Prashant Goswami，*HPG 2026*，[10.1145/3820020](https://doi.org/10.1145/3820020) · 代码（官方）[LUGGPublic/evns-clouds-rtr](https://github.com/LUGGPublic/evns-clouds-rtr)
  - 前置：BV4、0.5
  - 落点：运行时是网格 + triplane 特征 + 小 MLP 的纯光栅化，不需要 ray marching，适合 WebGL2；训练用路径追踪监督，放在离线做。
  - 实现：每像素厚度参数表达视角相关的不透明度；用天空光照模型替代单一光源；包含把体积云资产转换成神经表示的完整管线。
  - 验收：论文消融里 PSNR 从 18.13 dB 提到 22.32 dB，每帧最低 3.7 ms；3a 里跑 `auditGpuFrameTimeDelta` 和 `auditShaderComplexity`。
- [ ] **V3 · Multi-feature Radiance Baking Neural Networks（MRBNN）** `[离线]`
  - 引用：Jiaming Liang 等，*SIGGRAPH 2026*，[10.1145/3799902.3811179](https://doi.org/10.1145/3799902.3811179) · 代码（官方）[xiaomi-research/mrbnn](https://github.com/xiaomi-research/mrbnn)
  - 前置：BV1、0.5
  - 实现：把体积辐射传输方程里的内散射积分改写成球谐频谱上的对角缩放；潜空间低秩分解的紧凑表示；双模式特征采样 + 轻量神经解码器。
  - 验收：比现有最优方法快 4–5 倍，几毫秒出图；支持空间变化的反照率和非均匀相函数参数。解码器能否在 WebGL2 片元里跑得动需要实测 [推断]。
- [ ] **V1 · Ghost ReSTIR: Volumetric Resampling with Ghost Vertices in Null-Scattering Space** `[原生]`
  - 引用：Song Zhang 等，*SIGGRAPH 2026 海报*，[10.1145/3799825.3818719](https://doi.org/10.1145/3799825.3818719) · 代码 —
  - 前置：BV2、BV3
  - 实现：在 null-scattering 主样本空间里构建体积 ReSTIR，目标函数不含中间透射率，各重采样阶段保持一致；ghost 顶点（附在每段路径上的无限尾段）让重连 shift 在 null 顶点数或密度变化时仍有明确的双射，动态场景不用保存历史体积数据；支持 NEE 与相函数 / BSDF 采样之间的 MIS。
  - 验收：密集体积（论文用爆炸场景演示）里重采样质量更好，比之前的体积 ReSTIR 快最多 30%，不用调 mipmap。

## 5. 流体、火焰、水、沙

### 前置

- [x] **BF1 · 网格烟雾** `[缩小]` — Jos Stam，*SIGGRAPH 1999*，[10.1145/311535.311548](https://doi.org/10.1145/311535.311548)；Ronald Fedkiw, Jos Stam, Henrik Wann Jensen，*SIGGRAPH 2001*，[10.1145/383259.383260](https://doi.org/10.1145/383259.383260)。3a 里用浮点 render target 做 ping-pong，先做 2D 或低分辨率 3D。
- [x] **BF2 · Position Based Fluids** `[缩小]` — Miles Macklin, Matthias Müller，*ACM TOG 2013*，[10.1145/2461912.2461984](https://doi.org/10.1145/2461912.2461984)
- [x] **BF3 · SPH（DFSPH + Volume Maps 边界）** `[缩小]` — Jan Bender, Dan Koschier，*SCA 2015*，[10.1145/2786784.2786796](https://doi.org/10.1145/2786784.2786796)；Jan Bender 等，*MIG 2019*，[10.1145/3359566.3360077](https://doi.org/10.1145/3359566.3360077)
- [x] **BF4 · FLIP** `[缩小]` — Yongning Zhu, Robert Bridson，*ACM TOG 2005*，[10.1145/1073204.1073298](https://doi.org/10.1145/1073204.1073298)
- [ ] **BF5 · 火焰模拟** `[离线]` — Duc Nguyen, Ronald Fedkiw, Henrik Wann Jensen，*ACM TOG 2002*，[10.1145/566654.566643](https://doi.org/10.1145/566654.566643)
- [ ] **BF6 · HOME-LBM** `[离线]` — Wei Li 等，*ACM TOG 2023*，[10.1145/3618341](https://doi.org/10.1145/3618341)
- [ ] **BF7 · MLS-MPM** `[离线]` — Yuanming Hu 等，*ACM TOG 2018*，[10.1145/3197517.3201293](https://doi.org/10.1145/3197517.3201293)
- [ ] **BF8 · Stream function solver** `[离线]` — Ryoichi Ando, Nils Thuerey, Chris Wojtan，*ACM TOG 2015*，[10.1145/2766935](https://doi.org/10.1145/2766935)
- [x] **BF9 · Curl-noise** `[直接]` — Robert Bridson, Jim Houriham, Marcus Nordenstam，*ACM TOG 2007*，[10.1145/1276377.1276435](https://doi.org/10.1145/1276377.1276435)（`fx-lab-3d.html` 的 Curl-Noise Ember Vortex 已经有雏形）

### 论文

- [x] **F7 · Improving Curl Noise** `[直接]`
  - 引用：J. Andreas Bærentzen 等，*SIGGRAPH Asia 2025*，[10.1145/3757377.3763980](https://doi.org/10.1145/3757377.3763980) · 代码（官方）[janba/DivFree-VectorNoise](https://github.com/janba/DivFree-VectorNoise)（shader + Python）
  - 前置：BF9
  - 落点：把 `fx-lab-3d.html` 里的 curl noise 抽成 `VfxSystem.addUpdater` 的通用力场。
  - 实现：用 n−1 个噪声函数梯度的 n 维叉积，构造任意维度都无散的向量噪声；噪声可以换成隐式曲面，让粒子绕障碍、贴表面流动；也支持各向异性 curl noise。
  - 验收：有限差分测得散度约为 0；长时间推进后粒子密度不聚团（在 `auditVfxSuite` 的 `customChecks` 里统计密度方差）；`auditGpuFrameTimeDelta`。
- [x] **F13 · Physics-Inspired Procedural Texturing of Extremely Deformable Surfaces** `[直接]`
  - 引用：Aleksei Kalinov 等，*ACM TOG 2026*，[10.1145/3811353](https://doi.org/10.1145/3811353) · 代码（官方）[ISTA GitLab](https://git.ista.ac.at/wojtan-group/aleksei-kalinov/stdf_wavetextures)
  - 落点：`MaterialFx`（岩浆、被拉扯的血肉）或 `ShallowBloodPool` 的血流表面 [推断]。
  - 实现：两种基于波的程序化纹理算法，按表面形变程度复现平流和自相似；除输入 UV 外不存任何形变历史，可在 GPU 上并行、实时运行。
  - 验收：极端拉伸下纹理细节尺度保持稳定，没有拖影和重影（e2e 截图对比 + `auditTemporalConsistency`）。
- [x] **F12 · Mixwell: Sharp 2D Fluid Brushes for Progressive Physics-Based Mixing** `[直接]`
  - 引用：Doug James, Ethan James，*ACM TOG 2026*，[10.1145/3811312](https://doi.org/10.1145/3811312) · 代码（官方）[dougjam/mixwell-2026](https://github.com/dougjam/mixwell-2026)
  - 落点：`ShallowBloodPool` 里鲜血在水中被拖拽、搅动的拉丝纹样，或 2D 法术纹样 [推断]。
  - 实现：从圆柱绕流的势流推出 Kelvinlet 式正则化速度笔刷；GPU 友好的粒子漂移求值；Reverse-Drift Function（RDF）位移场可以在 shader 里串联组合，不产生中间纹理模糊；每个样本独立求值，没有全局求解和网格。论文有 GLSL / HLSL 实时实现。
  - 验收：连续多笔后纹样仍然锐利（对比半拉格朗日平流纹理的模糊）；单样本开销在 `auditShaderComplexity` 预算内。
- [x] **F2 · Implicit Position-Based Fluids** `[缩小]`
  - 引用：Elie Diaz 等，*SIGGRAPH Asia 2025*，[10.1145/3757377.3764005](https://doi.org/10.1145/3757377.3764005) · 代码 —（第三方：[emandrow/ipbf-demo](https://github.com/emandrow/ipbf-demo)）
  - 前置：BF2
  - 落点：战斗里的血、水飞溅，几千粒子量级，用 CPU JS [推断]。
  - 实现：新的不可压缩 SPH 方案，用二阶隐式下降法优化一个专为逼近不可压缩设计的变分能量。
  - 验收：同开销下密度误差低于 PBF；极大时间步仍然稳定；`auditFluidConservationAndDynamics`（体积漂移、能量增益）。
- [x] **F3 · Tube Maps: Fast SPH Boundary Handling with Tubular Coordinates** `[缩小]`
  - 引用：Daria Nogina, Silvia Sellán，*SIGGRAPH 2026*，[10.1145/3799902.3811118](https://doi.org/10.1145/3799902.3811118) · 代码 —
  - 前置：BF3
  - 落点：SPH 粒子对 `CollisionWorld` 网格的边界处理，最近点用 three-mesh-bvh 的 `closestPointToPoint`。
  - 实现：边界密度积分只取决于粒子最近点附近的局部几何；改用管状坐标表达后，三维积分化为可常数时间求值的一维闭式表达，不再需要数值积分；支持随时间变化的曲面固体。
  - 验收：精度接近隐式方法（Volume Maps），边界处理开销降 1–3 个数量级；`auditCollisionPenetration`。
- [x] **F1 · Spatiotemporal FLIP（ST-FLIP）** `[缩小]`
  - 引用：Bernhard Braun 等，*ACM TOG 2026*，[10.1145/3811289](https://doi.org/10.1145/3811289) · 代码 —（第三方 Blender 插件：[eric-rolph/st-flip-blender](https://github.com/eric-rolph/st-flip-blender)）
  - 前置：BF4
  - 实现：粒子在空间和时间轴上同时随机抖动，用可分离的 4D 核做粒子到网格的沉积，得到时间片积分量；把 P2G 权重累加器当作时空相场，给投影提供变系数权重，省掉每步的表面重建；作为插件接进现有 FLIP / PIC / APIC，每步额外开销可以忽略。
  - 验收：时间步放大到约 10 倍时没有自由表面的混叠伪影；体积守恒（`auditFluidConservationAndDynamics`）。论文规模是单工作站数十亿粒子，3a 只做小规模验证。
- [ ] **F8 · Neural Kinematic Bases for Fluids** `[离线]`
  - 引用：Yibo Liu 等，*SIGGRAPH Asia 2025*，[10.1145/3757377.3763925](https://doi.org/10.1145/3757377.3763925) · 代码（官方）[yib0liu/Neural-Kinematic-Bases-for-Fluids](https://github.com/yib0liu/Neural-Kinematic-Bases-for-Fluids)
  - 落点：美术画流线草图 → 拟合成无散流场 → 驱动 `VfxSystem` 粒子或烟雾；基在离线训练，运行时求系数或烘焙成 3D 速度纹理 [推断]。
  - 实现：用 MLP 表示的速度场基，损失保证正交、无散、边界对齐、光滑；用这些基拟合输入草图；用标准时间积分器实时推进；支持不同的域、移动边界和 3D。
  - 验收：拟合出的场散度约为 0、贴合草图，并能实时推进。
- [ ] **F4 · Fire-X: Extinguishing Fire with Stoichiometric Heat Release** `[离线]`
  - 引用：Helge Wrede 等，*ACM TOG 2025（SIGGRAPH Asia 2025）*，[10.1145/3763338](https://doi.org/10.1145/3763338) · 代码 —
  - 前置：BF1、BF5、0.5
  - 落点：离线模拟 → 烘焙成 flipbook（`FlipbookPool`）或 3D 纹理序列（BV1）。
  - 实现：在流体求解器里加入多组分热力学和反应输运（燃料、氧、氮、CO₂、水蒸气、残余物）；按化学计量的放热驱动燃烧，覆盖预混和扩散火焰；燃料蒸发；喷雾和喷淋灭火用 SPH-网格混合表示；火焰渲染包括层流到湍流的过渡和蓝到橙的颜色变化。
  - 验收：复现喷射火、喷水灭火、缺氧熄灭等场景。
- [ ] **F5 · Kinetic Free-Surface Flows and Foams with Sharp Interfaces（HOME-FREE LBM）** `[离线]`
  - 引用：Haoxiang Wang 等，*ACM TOG 2025*，[10.1145/3763288](https://doi.org/10.1145/3763288) · 代码（官方）[qingxu-thu/Home-FSLBM](https://github.com/qingxu-thu/Home-FSLBM)
  - 前置：BF6、0.5
  - 实现：基于锐利界面的自由表面动理学（LBM）求解器，只模拟液相，能处理湍流、glugging、冒泡，以及靠表面张力粘连的泡沫。
  - 验收：气泡生长、破裂、合并快速且稳定，耗时远低于现有 CG 流体求解器。
- [ ] **F6 · Wavelet Fluids** `[离线]`
  - 引用：Luan Lyu 等，*ACM TOG 2025*，[10.1145/3763364](https://doi.org/10.1145/3763364) · 代码 —
  - 前置：BF8、0.5
  - 实现：提出一种在零密度和无穷密度处都有定义的分解；改写成不动点迭代，交替做基于小波的非正交无旋投影和无散投影，不解线性方程组；同时得到压力和流函数；统一处理自由表面和固体边界。
  - 验收：烟雾和带气泡的水（倒水时的 glugging）稳定，固体边界附近收敛良好。
- [ ] **F9 · MPM Lite: Linear Kernels and Integration without Particles** `[离线]`
  - 引用：Xiang Feng 等，*ACM TOG 2026*，[10.1145/3811294](https://doi.org/10.1145/3811294) · 代码（官方）[f1shel/mpm-lite](https://github.com/f1shel/mpm-lite)
  - 前置：BF7、0.5
  - 实现：粒子只承载运动状态和材料历史；用紧凑的线性核把粒子状态重采样到固定位置的积分点；力组装和时间积分全程不访问粒子，求解复杂度与粒子数无关；应力传递 + 拉伸重建，避免非物理的形变梯度平均；可以直接用现成的非线性求解器和预条件子。
  - 验收：保持传统 MPM 的鲁棒性和材料多样性，隐式求解开销不再随每格粒子数增长。
- [ ] **F10 · Volume-Preserving LBM-MPM Coupling for Air-Water-Sand Mixtures** `[离线]`
  - 引用：Xiaoyu Xiao 等，*ACM TOG 2026*，[10.1145/3811302](https://doi.org/10.1145/3811302) · 代码（待核实）[DacianShaw/LBM-MPM-Air-Water-Sand](https://github.com/DacianShaw/LBM-MPM-Air-Water-Sand)
  - 前置：BF6、BF7、0.5
  - 落点：越野车（`vehicle-3d`）的泥沙飞溅可以用它离线烘焙 [推断]。
  - 实现：LBM 模拟弱可压缩的气水两相，MPM 模拟沙；统一的连续介质表述；含水模型描述沙从干燥摩擦态到浸湿粘性态的转变；强制流体体积守恒。
  - 验收：沙墙溃决、含沙水流、沙结构被冲刷坍塌等场景稳定。
- [ ] **F11 · Fast VEM Fluid Simulation** `[离线]`
  - 引用：Runze Zhang, Bo Ren，*ACM TOG 2026*，[10.1145/3811315](https://doi.org/10.1145/3811315) · 代码（官方）[oliver-zrz-cyber/FastVEM-Code](https://github.com/oliver-zrz-cyber/FastVEM-Code)（仓库描述为该论文代码）
  - 前置：0.5
  - 实现：虚拟单元法（VEM）在贴体网格上施加不可压缩和边界条件；VEM 多项式空间的 PIC 平流；保凸的 cut-cell 网格构建；Galerkin 几何多重网格（无扩散的延拓算子、嵌套的边界感知网格层级）。
  - 验收：压力投影比已有 cut-cell 模拟器快最多 100 倍。

## 6. 破坏与多物理

### 前置

- [x] **BD1 · Position Based Dynamics** `[缩小]` — Matthias Müller 等，*JVCIR 2007*，[10.1016/j.jvcir.2007.01.005](https://doi.org/10.1016/j.jvcir.2007.01.005)
- [x] **BD2 · Vertex Block Descent** `[缩小]` — Anka He Chen 等，*ACM TOG 2024*，[10.1145/3658179](https://doi.org/10.1145/3658179)
- [x] **BD3 · Chebyshev 加速** `[缩小]` — Huamin Wang，*ACM TOG 2015*，[10.1145/2816795.2818063](https://doi.org/10.1145/2816795.2818063)

### 论文

- [x] **D1 · Divide and Truncate** `[缩小]`
  - 引用：Anka He Chen 等，*SIGGRAPH 2026*，[10.1145/3799902.3811143](https://doi.org/10.1145/3799902.3811143) · 代码 —
  - 落点：`BoneChainPhysics`（`SkeletonRigTools.js`，披风、滑翔翼、发束、围巾的二级运动）每步求解后加 DAT 截断。
  - 实现：把周围空间划分成互斥区域，把位移截断在区域内，保证不穿透；Planar-DAT 只限制朝向附近表面的运动，切向不受限，避免人为阻尼和卡死；与材料和求解器都无关，可以作为任意迭代优化器的后处理步。
  - 验收：`auditCollisionPenetration` 穿透率降到 0；贴身滑动时没有明显阻尼或卡死。
- [x] **D3 · Real-Time Dissectible Deformable Models Using High-Performance Breakable Shape Constraints** `[缩小]`
  - 引用：Jack Myers, Tim McGraw，*HPG 2026*，[10.1145/3820013](https://doi.org/10.1145/3820013) · 代码 —
  - 前置：BD1
  - 落点：可切割、撕裂的软体，比如受击部位、可破坏的软质道具 [推断]。原文用于解剖教学（Visible Human 冷冻切片数据）。
  - 实现：PBD 约束粒子网格 + 可断裂的形状约束，渲染为带纹理的体积 splat；支持切割、撕裂、切除。
  - 验收：原文的 compute shader 实现比 MPM 和 FEM 快。WebGL2 没有 compute shader，3a 里先做 CPU 小规模版 [推断]，看 `auditGpuFrameTimeDelta`。
- [x] **D2 · Periodic Anderson Acceleration for GPU-based Elastic Body Simulation** `[缩小]`
  - 引用：Youyi Yang, Nikhil V. Navkar, Zhigang Deng，*HPG 2026*，[10.1145/3819834](https://doi.org/10.1145/3819834) · 代码 —
  - 前置：BD2、BD3
  - 实现：在 Chebyshev 加速的 VBD 扫描之间，每 K 次迭代做一次小规模最小二乘混合（窗口 m=2），修正跨网格的全局低频误差；用一个融合 kernel 单次算出 Gram 系统；配合逐四面体的刚度渐增。
  - 验收：比只用 Chebyshev 的 VBD 最终弹性能量低 6–49%，墙钟开销不到 5%；不需要全局矩阵组装和网格层级，只多一个整数参数。

## 7. 毛发与材质

### 前置

- [ ] **BM1 · Hair Meshes** `[原生]` — Cem Yuksel, Scott Schaefer, John Keyser，*ACM TOG 2009*，[10.1145/1618452.1618512](https://doi.org/10.1145/1618452.1618512)；Real-Time Hair Rendering with Hair Meshes — Gaurav Bhokare 等，*SIGGRAPH 2024*，[10.1145/3641519.3657521](https://doi.org/10.1145/3641519.3657521)
- [x] **BM2 · Dual Scattering** `[缩小]` — Arno Zinke 等，*ACM TOG 2008*，[10.1145/1360612.1360631](https://doi.org/10.1145/1360612.1360631)
- [ ] **BM3 · Real-time Neural Appearance Models** `[离线]` — Tizian Zeltner 等，*ACM TOG 2024*，[10.1145/3659577](https://doi.org/10.1145/3659577)
- [ ] **BM4 · Random-Access Neural Compression of Material Textures** `[离线]` — Karthik Vaidyanathan 等，*ACM TOG 2023*，[10.1145/3592407](https://doi.org/10.1145/3592407)

### 论文

- [x] **M3 · Evaluating and Sampling Glinty NDFs in Constant Time** `[直接]`
  - 引用：Pauli Kemppinen 等，*ACM TOG 2025（SIGGRAPH Asia 2025）*，[10.1145/3763282](https://doi.org/10.1145/3763282) · 代码（官方）[Shadertoy（GLSL）](https://www.shadertoy.com/view/tcdGDl)
  - 落点：给 `MaterialFx` 的 `patchFxMaterial`（`onBeforeCompile`）加闪点通道，用于雪地、车漆（`vehicle-3d`）、法器宝石 [推断]。
  - 实现：把小面几何表示为隐式多尺度网格上的 4D 点过程，快速找出最可能产生高光的小面；小面法线按 GGX 或 Beckmann 分布生成，面积增大时收敛到对应的 NDF；不需要预计算和额外内存；支持重要性采样、各向异性和逐颗粒着色。
  - 验收：拉远时高光收敛到标准 GGX；`auditShaderComplexity` 的 ALU 在预算内；静止镜头下闪点稳定不闪烁（`auditTemporalConsistency`）。
- [x] **M2 · Efficient Fur and Hair Multiple Scattering Using Volumetric Approximation** `[缩小]`
  - 引用：Ruike Hu 等，*ACM TOG 2026*，[10.1145/3811343](https://doi.org/10.1145/3811343) · 代码（官方）[NJUCG/efficient-fur-hair-ms-vol-approx](https://github.com/NJUCG/efficient-fur-hair-ms-vol-approx)
  - 前置：BM2；3a 里先要有毛发几何渲染（`MaterialFx` 目前只有按材质名识别 hair / fur 的通道，没有发丝渲染）
  - 落点：黑神话示例里虎类角色的毛发 [推断]。
  - 实现：把稠密毛发当作高度各向异性的参与介质来近似多次散射，直接光照仍用显式纤维保留细节；在屏幕空间累积纤维覆盖度，随机采一次单次散射事件来近似高阶散射。
  - 验收：浅色毛发接近路径追踪的效果，比路径追踪快 7–10 倍。
- [ ] **M4 · A Hybrid Neural-Microfacet BRDF Model for Real-Time Rendering** `[离线]`
  - 引用：Louis de Oliveira 等，*CGF 2026 / EGSR 2026*，[10.1111/cgf.70540](https://doi.org/10.1111/cgf.70540) · 代码 —
  - 前置：BM3、0.5
  - 落点：`MaterialFx` 片元里 GGX + 小 MLP，权重放 uniform 或 `DataTexture`，训练放离线。
  - 实现：GGX 类微表面模型负责主体外观，神经网络只做修正，所以网络比纯神经模型小得多；保留美术可编辑性和重要性采样。
  - 验收：同等内存下拟合测量数据优于现有神经模型；相对纯微表面模型的额外开销低（`auditShaderComplexity`）。
- [ ] **M5 · Taming Optimization Variance in Compact Neural Shading Networks** `[离线]`
  - 引用：Benedikt Bitterli 等，*SIGGRAPH 2026*，[10.1145/3799902.3811231](https://doi.org/10.1145/3799902.3811231) · 代码（官方）[NVlabs/neuralappearance](https://github.com/NVlabs/neuralappearance)（README 配图指向该论文）
  - 用途：离线训练 M4、M6、V2 这类小网络时用。
  - 实现：训练时用一组网络实例，淘汰表现差的实例并动态调整 batch 大小，墙钟时间不超过单实例训练；重新选择损失函数、激活函数和输入参数化。
  - 验收：同样的训练预算下，得到好模型的概率明显高于单实例训练。
- [ ] **M6 · Neural Texture Compression using Hypernetworks** `[离线]`
  - 引用：Laurent Belcour，*EGSR 2026*，[arXiv:2606.26913](https://arxiv.org/abs/2606.26913) · 代码（待核实）[belcour/egsr2026_hypernetwork](https://github.com/belcour/egsr2026_hypernetwork)
  - 前置：BM4
  - 落点：`packages/optimize` 现在的贴图压缩输出 WebP，神经压缩可以作为可选格式，在 shader 里解码 [推断]。
  - 实现：训练一个超网络，直接输出潜在纹理特征和 MLP 的权重与偏置，不再逐材质做梯度下降；还能一次推出多个解码器，或学出带超分的解码器。
  - 验收：质量与逐材质优化的参考神经压缩器相当；和 WebP 比较体积与质量。
- [ ] **M1 · High-Performance Real-Time Implicit Strand-Based Hair Rendering via Software Rasterization** `[原生]`
  - 引用：Lukas Lipp 等，*HPG 2026*，[10.1145/3820015](https://doi.org/10.1145/3820015) · 代码 —
  - 前置：BM1
  - 说明：需要 compute shader 和原子操作，WebGL2 没有。
  - 实现：基于 hair mesh 的延迟软件光栅化；发丝过滤与重建，1 spp 也能画远景发丝；按距离和屏幕覆盖调整发丝表示和着色复杂度的 LOD。
  - 验收：比 mesh shader 方案更快、硬件兼容性更好。

## 8. 超分与插帧

### 前置

- [x] **BT1 · 运动矢量（velocity）pass** `[直接]`：仓库里没有 velocity 缓冲，T1 依赖它。
- [ ] **BT2 · ExtraNet** `[原生]` — Jie Guo 等，*ACM TOG 2021*，[10.1145/3478513.3480531](https://doi.org/10.1145/3478513.3480531)

### 论文

- [x] **T1 · Lightweight, Edge-Aware, and Temporally Consistent Supersampling for Mobile Real-Time Rendering** `[缩小]`
  - 引用：Sipeng Yang 等，*ACM TOG 2025*，[10.1145/3763348](https://doi.org/10.1145/3763348) · 代码（官方）[Mob-FGSR/mob-ss](https://github.com/Mob-FGSR/mob-ss)
  - 前置：BT1
  - 落点：在 `PostProcessStack` 里，低分辨率渲染之后、Bloom / LUT 之前加超分 pass [推断]。
  - 实现：超分部分用像素内物体覆盖估计重建边缘抗锯齿，非边缘区用梯度引导，再做时域样本累积；插帧部分用轻量运动估计，融合光流和渲染运动矢量。
  - 验收：论文结论是感知画质和时域平滑度都优于现有基线；3a 里对比原生分辨率，跑 `auditTemporalConsistency`（闪烁、warp 误差）和 `auditGpuFrameTimeDelta`。
- [ ] **T2 · Consecutive Frame Extrapolation with Predictive Sparse Shading（EFXNet）** `[原生]`
  - 引用：Zhizhen Wu 等，*ACM TOG 2025*，[10.1145/3763363](https://doi.org/10.1145/3763363) · 代码 —
  - 前置：BT2
  - 说明：每帧都要跑神经网络，WebGL2 里不现实。
  - 实现：预测外推误差来指导动态区域的稀疏着色；目标网格相关模块从像素相关性估计光流；几何和光照分别用专门的运动表示来外推。
  - 验收：低渲染预算下画质和时域稳定性优于现有外推方法。
- [ ] **T3 · PatchEX: High-Quality Real-Time Temporal Supersampling through Patch-based Parallel Extrapolation** `[原生]`
  - 引用：Akanksha Dixit, Smruti R. Sarangi，*ACM TOG 2025*，[10.1145/3759247](https://doi.org/10.1145/3759247) · 代码 —
  - 前置：BT2
  - 实现：把每帧分成前景和背景区域，用神经网络并行外推；基于小波变换的滤波器剪枝压缩网络。
  - 验收：PSNR 比 ExtraNet、ExtraSS 分别高 61.32% 和 49.21%，速度分别快 3 倍和 2.6 倍。

## 9. Gaussian Splatting 与 AI 特效

### 前置

- [ ] **BS1 · 3D Gaussian Splatting** `[离线]` — Bernhard Kerbl 等，*ACM TOG 2023*，[10.1145/3592433](https://doi.org/10.1145/3592433)（离线训练；3a 目前没有 splat 渲染）
- [ ] **BS2 · 3D Gaussian Ray Tracing** `[原生]` — Nicolas Moënne-Loccoz 等，*ACM TOG 2024*，[10.1145/3687934](https://doi.org/10.1145/3687934)
- [ ] **BS3 · ScalarFlow 数据集** `[离线]` — Marie-Lena Eckert, Kiwon Um, Nils Thuerey，*ACM TOG 2019*，[10.1145/3355089.3356545](https://doi.org/10.1145/3355089.3356545)（真实烟雾数据集，可以拿来评测 S5、S6 [推断]）

### 论文

- [ ] **S9 · EasyVFX: Frequency-Driven Decoupling for Resource-Efficient VFX Generation** `[离线]`
  - 引用：Yue Ma 等，*SIGGRAPH 2026*，[10.1145/3799902.3811109](https://doi.org/10.1145/3799902.3811109) · 代码（官方）[mayuelala/EasyVFX](https://github.com/mayuelala/EasyVFX)
  - 前置：0.5
  - 落点：生成特效视频 → 切成 flipbook 图集 → `FlipbookPool` 播放；用 `auditTextureMemoryAndUvWaste` 检查图集浪费。
  - 实现：频域解耦，高频管外观、低频管运动；频率感知的 MoE，用软路由把不同频段交给不同专家；测试时训练 + 频率约束损失，单 GPU 约 100 步就能适配新特效。
  - 验收：结构一致、观感逼真；和现有 flipbook 素材比显存与观感。
- [ ] **S7 · Gaussians on Fire: High-Frequency Reconstruction of Flames** `[离线]`
  - 引用：Jakob Nazarenus 等，*ECCV 2026*，[arXiv:2511.22459](https://arxiv.org/abs/2511.22459) · 代码（官方）[jna-358/gaussians_on_fire](https://github.com/jna-358/gaussians_on_fire)
  - 前置：BS1、0.5
  - 实现：只用三个视角重建动态火焰；多视角立体 + 单目深度先验分离静态背景；融合各视角的稠密光流得到 3D 流场作为初始化；每个高斯带寿命和线速度来匹配光流；自制的硬件同步方案保证跨相机亚帧对齐。
  - 验收：真实和模拟火焰都能稳定重建；导出 flipbook 或体积后在 3a 播放。
- [ ] **S8 · FieryGS: In-the-Wild Fire Synthesis with Physics-Integrated Gaussian Splatting** `[离线]`
  - 引用：Qianfan Shen 等，*ICLR 2026*，[arXiv:2605.00177](https://arxiv.org/abs/2605.00177) · 代码（官方）[PKU-VCL-Geometry/FieryGS](https://github.com/PKU-VCL-Geometry/FieryGS)
  - 前置：BS1、0.5
  - 实现：三个模块：用多模态大模型推理场景材质的物理属性；高效体积燃烧模拟；火焰与 3DGS 的统一渲染。支持火焰蔓延、烟雾扩散、表面碳化，可以控制火势、气流和起火点。
  - 验收：真实场景里火焰与场景几何、材质一致，参数可控。
- [ ] **S5 · GauSmoke: Hybrid Physics-Optical Gaussian Splatting for Sparse Smoke Reconstruction** `[离线]`
  - 引用：Wenran Zhang 等，*SIGGRAPH 2026*，[10.1145/3799902.3811148](https://doi.org/10.1145/3799902.3811148) · 代码 —
  - 前置：BS1、BS3、0.5
  - 落点：重建出的密度场和速度场导成 3D 纹理序列，用 BV1 回放 [推断]。
  - 实现：Beer–Lambert 体积模型把高斯映射成连续密度场；在全局保体积速度场下按物理引导演化图元，避免逐粒子任意变形；流体动力学和可微渲染耦合，联合预测速度和密度。
  - 验收：稀疏视角下重建稳定，视觉保真度和物理一致性优于现有方法。
- [ ] **S6 · LagrangianSplats: Divergence-Free Transport of Gaussian Primitives for Fluid Reconstruction** `[离线]`
  - 引用：Ningxiao Tao, Baoquan Chen, Mengyu Chu，*SIGGRAPH 2026*，[10.1145/3799902.3811188](https://doi.org/10.1145/3799902.3811188) · 代码（官方）[taoningxiao/LagrangianSplats](https://github.com/taoningxiao/LagrangianSplats)
  - 前置：BS1、BS3、0.5
  - 实现：用连续的无散核表示速度场，驱动拉格朗日 3DGS 的平流，结构上保证不可压缩和长程输运一致；滑动窗口方案在可控的训练成本下传播长时间范围的梯度。
  - 验收：输运一致性和物理精度优于基线；能做重模拟。
- [ ] **S1 · GRay: Ray Tracing 3D Gaussians Near the Speed of Splats** `[原生]`
  - 引用：Yohan Poirier-Ginter, Jean-François Lalonde, George Drettakis，*I3D 2026*，[10.1145/3804496](https://doi.org/10.1145/3804496) · 代码（官方）[graphdeco-inria/gray](https://github.com/graphdeco-inria/gray)
  - 前置：BS1、BS2
  - 实现：光追只计算真正被光线击中的高斯，可以接近对数级扩展；稠密初始化产生大量小高斯，会拖慢光栅化却能加速光追，方法据此设计。
  - 验收：渲染比 3DGRT 快约 4 倍、优化快约 10 倍，质量相近。
- [ ] **S2 · Gaussian Point Splatting** `[原生]`
  - 引用：Joris Rijsdijk 等，*ACM TOG 2026*，[10.1145/3811272](https://doi.org/10.1145/3811272) · 代码（官方）[JorisAR/gaussian-point-splatting](https://github.com/JorisAR/gaussian-point-splatting)
  - 前置：BS1
  - 说明：依赖 64 位原子。WebGL2 没有原子操作；WebGPU 核心规范只有 32 位原子 [推断]。
  - 实现：从高斯里随机采样像素大小的不透明点，用 64 位原子写入帧缓冲；推导每个高斯该撒多少点、怎么分布才能还原原本的不透明度；层级视锥剔除和遮挡剔除。
  - 验收：实时渲染数亿个高斯，与原版 3DGS 只差轻微噪点和走样。
- [ ] **S3 · Warp-Level Culling for Efficient Blending in 3D Gaussian Splatting** `[原生]`
  - 引用：Kenneth Yang, George Drettakis, Gilbert Bernstein，*HPG 2026*，[10.1145/3820019](https://doi.org/10.1145/3820019) · 代码 —
  - 前置：BS1
  - 实现：针对 CUDA 版 3DGS 管线 alpha 混合阶段的三处优化：warp 协作细分 tile，剔除与像素没有几何重叠的 splat；调整 batch 大小平衡计算与内存负载；重排 splat 数据，方便走共享内存。
  - 验收：渲染结果不变，速度提升。
- [ ] **S4 · Dynamic Global Illumination for Interactive Gaussian Splatting Scenes in Real Time** `[原生]`
  - 引用：Chenxiao Hu 等，*IEEE TVCG 2026*，[10.1109/TVCG.2026.3689199](https://doi.org/10.1109/TVCG.2026.3689199) · 代码（官方）[Hineven/3DGS_GI](https://github.com/Hineven/3DGS_GI)
  - 前置：BS1
  - 实现：高斯的表面光传输模型；复合随机光追 + 硬件 3DGS 光栅化；多次漫反射和一次光泽反射；面光、平行光和环境光；网格与高斯的混合场景。
  - 验收：网格与高斯混合的可交互场景里实时 GI。

## 10. Fable 5.2 作品借鉴（2026-11-29）

来源是 [awesome-fable-5.2](https://github.com/fengyiqicoder/awesome-fable-5.2) 收录的 415 个作品里有公开源码的 88 个仓库（本地克隆在 `awesome-fable-5.2/`，已 gitignore）。许可约定：

- MIT/ISC/Apache：可以移植代码，署名写进文件头和 `THIRD_PARTY_NOTICES.md`。
- 无许可、GPL/AGPL、非商用（PolyForm NC、CC BY-NC-SA）：只借思路，独立实现。

测试用 `bun run test:fable`。Windows 上 playwright 不能从 Bun 驱动 Chrome，GPU 段会打 SKIP，要用 `node tests/<file>` 跑。

### 已实现

| 模块 | 包 | 技术 | 来源（许可） | 测试 |
|---|---|---|---|---|
| `LimbIK`（`solveTwoBoneIK`、`TwoBoneIK`、`FootPlanter`、`LegIKRig`）、`ProceduralGait` | 3a/3d | 两骨 IK、脚钉地迈步、无状态多足步态 | unsung-vale、walking-block（MIT） | test-limb-ik-gait |
| `SpineDeform` | 3a/3d | 定间距拖尾、旋转最小标架脊柱、顶点着色器弯曲（含阴影） | worm-rider、thousand-peaks（MIT） | test-spine-deform |
| `FlowFieldNav` | 3a/3d | 8 邻接 Dijkstra 流场导航，可分帧 | valle-morta（MIT） | test-flow-field-nav |
| `WfcChunkGen`、`ChunkRevealScheduler`、`FloatingOrigin` | 3a/3d | 区块确定性 WFC、出场调度、浮动原点 | papertrails（MIT） | test-wfc-chunk-gen |
| `WeaponFeel`、`ViewModelRig`、`AimAssist`、`AttackMagnet` | 3a/3d | 武器手感、视角 rig、辅助瞄准、攻击吸附 | fable52-fps-repro（MIT）；guizang-game-skill、CRATEFALL（仅思路） | test-first-person-rig |
| `CutsceneDirector`、`CinematicGradePass` | 3a/3d | 镜头表、CUES、相机组合子、与玩法相机交接；冲击帧调色 | blackout、one-sweep、kagami、ryu（MIT）；crimson-loong（仅思路） | test-cutscene-director |
| `StylizePasses`、`PostProcessStack.insertPass` | 3a/3d | 墨线排线、Kuwahara、像素化、移轴、NaN 守卫 | cinderwatch、procedural-rpg、littlecity.io、davinci-mechanics（MIT）；Kuwahara 与像素化仅思路 | test-stylize-passes、`stylize-lab-3d` |
| `ResolutionGovernor`、`ShaderCompileMonitor`、`GpuTimerQuery`、`Stage({ governor })`、`warmUp({ settleFrames })` | 3a/core、3a/3d | 动态分辨率、编译监视、预热到零编译 | unsung-vale、valle-morta、procedural-rpg、open-games（MIT）；ai-portals（仅思路） | test-perf-governor |
| `SynthAudio`、`SynthWorklet` | 3a/core | 噪声、模态、Karplus-Strong、混响 IR、LUFS、SVF、窗口调度、AudioWorklet 引擎声 | the-last-good-pelican、procedural-rpg、thousand-peaks、cayley（MIT）；pelican-riding-a-bicycle、ai-portals（仅思路） | test-synth-audio |
| `GamepadBridge.rumble` / `setRumbleChannel` | 3a/core | 按原因分型的双马达震动 | race（仅思路） | test-gamepad-rumble |
| `TrafficSystem`、`LaneGraph`、`SignalController`、`PursuitRoles` | 3a/vehicle | 车道图交通、信号灯、路口预约、追逐角色槽 | midnight-grid、red-clay-chase（MIT） | test-traffic-system |
| `AircraftPhysics`、`WindField` | 3a/vehicle | 升力线 6-DOF 飞行；风切变、湍流、热气流、坡升力 | cayley-flight-simulator（MIT）；hang-glider（仅思路） | test-aircraft-physics |
| `SakugaFx2D` | 3a/2d | 矢量作画特效 | sakuga-vfx、rubber-hose-ui、godzilla-nights（MIT） | test-sakuga-fx-2d |

### 待做（按价值排序）

- [ ] **植被风动和 LOD**：落点 `InstancedScatter`、`MaterialFx`。
  - 风场纹理驱动草和树摇摆：solstice-garden `shaders/wind/field.wgsl`、`shaders/common/sway_vertex.wgsl`（MIT）。
  - 树三级 LOD + 抖动交接：unsung-vale `src/world/flora/forest.js`（MIT）。
  - 回绕草环：firefly-jar（仅思路）。
- [ ] **物理天空**：落点 `ProceduralSkyEnv`。
  - Hillaire LUT 大气、日月位置：solstice-garden `shaders/sky/luts.wgsl`、`src/time_of_day.rs`（MIT）。
  - 单次散射统一天空和雾：cayley `js/atmo.js`（MIT）。
  - 云海步进：sky-islands（仅思路）。
- [ ] **多灯**：
  - WebGL2 下的 CPU 分簇光照：LanternTown `web/engine/ClusteredLightsNode.js`（MIT）。
  - 地面光格：LanternTown `web/master/materials/lightgrid.js`（MIT）；feed-backrooms（仅思路）。
- [ ] **缓存级联阴影、直方图自动曝光**：solstice-garden `src/shadow.rs`、`shaders/post/exposure.wgsl`（MIT），落点 `Stage`、`PostProcessStack`。
- [ ] **地形**：
  - CDLOD：unsung-vale `src/world/terrain.js:L606-L648`（MIT）。
  - 噪声群系地形：procedural-rpg `src/world/worldgen.js`（MIT）。
- [ ] **反射**：
  - 分帧立方体反射探针：red-clay-chase `js/main.js:L339-L357`（MIT）。
  - 盒投影反射：room-at-dawn `src/core/gi.js`（MIT）。
  - interior mapping：walking-block `src/mods/building.js`（MIT）。
- [ ] **海洋**：ai-portals `src/kit/water.js`（仅思路）。
- [ ] **镜头导演**：按故事探测器的预告时间提前运镜，接 `ReplayHarness`、`VehicleRewindBuffer`；pine-hollow（仅思路）。
- [ ] **长体生物**：在 `SpineDeform` 上加蛇形波、沿身体传播的冲量和限滚转；ryu `src/dragon-path.js`（MIT），crimson-loong（仅思路）。
- [ ] **模态撞击音**：由 `AvbdRigidWorld` 碰撞驱动的模态谐振器组。参考 physical-modeling-piano-f1，它的 README 声明 MIT 但没有 LICENSE 文件，移植前先核实。
- [ ] **QA**：
  - 世界审计和滑步度量：valle-morta `tools/audit.mjs`、`tools/zslip.mjs`（MIT）。
  - 闪烁度量：littlecity `src/render/testing/flicker.ts`（MIT）。
  - 卡顿归因：ai-portals（仅思路）。
- [ ] **车辆仿真档**：隐式传动系、联合滑移、ABS/TC/ESC；solstice-racing `crates/solstice-vehicle`（MIT，Rust 转 JS）。
- [ ] **2D 路线塔防和阵型**：xiyou-td-play（仅思路）。
- [ ] **WebGPU 计算岛**（接 0.1）：steel-webgpu 的计算专用 device 加池化回读（Apache-2.0，需带 NOTICE）。

## 检索说明

代码来源：论文项目页、Ke-Sen Huang 论文列表里的代码链接、GitHub 搜索（2026-11-27）。标（待核实）的仓库只是名字或账号对得上，用之前先看 README 和提交记录。
