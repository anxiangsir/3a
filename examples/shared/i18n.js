// English/Chinese switcher for the standalone example pages.
// The demos default to English; every Chinese string rendered by a demo is listed in DICT (or matched by RULES)
// so the header switch can restore the original Chinese at any time. Comments in the demos stay English.
(() => {
  "use strict";

  const STORAGE_KEY = "3a-labs-lang";
  const ATTRS = ["title", "placeholder", "aria-label", "alt"];

  // Full-string translations. Keys are the trimmed text as rendered by the demo.
  const DICT = {
    // Shared controls
    "拖拽": "Drag",
    "拖拽鼠标": "Drag the mouse",
    "环绕": "Orbit",
    "环绕观察": "Orbit",
    "环绕观察 ·": "orbit ·",
    "环绕 ·": "Orbit ·",
    "滚轮": "Scroll",
    "缩放": "Zoom",
    "缩放 ·": "zoom ·",
    "固定种子": "Fixed seed",
    "重置": "Reset",
    "重置 [R]": "Reset [R]",
    "开": "On",
    "关": "Off",

    // Accel Lab
    "Accel Lab · 光追加速结构实验室 (HPG 2026)": "Accel Lab · Ray-Tracing Acceleration Structures (HPG 2026)",
    "角色数 (crowd size)": "Crowd size",
    "笼分辨率 (voxels / longest axis)": "Cage resolution (voxels / longest axis)",
    "移动鼠标": "Move the mouse",
    "在人群上做射线拾取 (绿 = 四面体笼, 红 = SkinnedMeshBVH) ·": "Ray-pick the crowd (green = tet cage, red = SkinnedMeshBVH) ·",
    "环绕 · 左侧近景/远景叶片卡对比 DAG LOD 与 alphaHash (mip)": "orbit · near/far leaf cards on the left compare DAG LOD with alphaHash (mip)",

    // Blood Pool Lab
    "卧虎寺血池 · 3A 交互流体与血液实验室": "Crouching Tiger Blood Pool · 3A Interactive Fluid & Blood Lab",
    "血池互动招式 (Combat Actions)": "Blood Pool Actions",
    "裂池重砸 · 巨浪 + 漫天血珠": "Pool Slam · surge + blood beads",
    "旋风血刃 · 击打石虎挂血": "Crimson Slash · paints the stone tiger",
    "猩红血雨 · 连续落滴干涉": "Blood Rain · interfering drips",
    "猩红血雨 · 倾泻中…": "Blood Rain · pouring…",
    "氛围预设 (Temple Mood)": "Temple Mood",
    "卧虎黄昏": "Crouching Tiger Dusk",
    "猩红血月": "Crimson Blood Moon",
    "业火祭坛": "Karma Fire Altar",
    "左键工具 & 调试透视": "LMB tool & buffer view",
    "左键：划水造浪": "LMB: stir waves",
    "左键：倾泻鲜血": "LMB: pour blood",
    "巡战蹚水：开": "Wade mode: On",
    "巡战蹚水：关": "Wade mode: Off",
    "纹理透视：关": "Buffer view: Off",
    "透视：浅水波": "Buffer view: ShallowWater",
    "透视：鲜血场": "Buffer view: FreshBlood",
    "HDR 辉光强度 (Bloom)": "HDR bloom strength",
    "水面波浪阻尼 (Damping)": "Wave damping",
    "自动运镜：开": "Auto orbit: On",
    "自动运镜：关": "Auto orbit: Off",
    "重置血池": "Reset pool",
    "左键拖动": "LMB drag",
    "划水/泼血 ·": "stir / pour blood ·",
    "右键拖动": "RMB drag",
    "旋转视角 ·": "orbit ·",
    "奔跑蹚水 ·": "wade ·",
    "释放特效": "cast",

    // Classical graphics lab
    "3a.js 底层 WebGL2 传统图形学实验室 — Fire-X 燃烧灭火 · LBM 自由表面 · MPM 干湿沙土 · 光追高斯/SVGF/烘焙":
      "3a.js Low-Level WebGL2 Classical Graphics Lab — Fire-X combustion & firefighting · LBM free surface · MPM dry/wet sand · ray-traced Gaussians/SVGF/baking",
    "3a.js 底层 WebGL2 传统图形学与连续介质实验室": "3a.js Low-Level WebGL2 Classical Graphics & Continuum Lab",
    "100% 纯数学物理方程 + #version 300 es MRT 着色器（零神经网络 / 零黑盒权重）": "100% pure math and physics + #version 300 es MRT shaders (zero neural networks / zero black-box weights)",
    "切换底层算法试验场 (1–5)": "Switch low-level algorithm testbed (1–5)",
    "Fire-X 化学计量燃烧与喷水灭火": "Fire-X stoichiometric combustion & water mist",
    "WebGL2 MRT 自由表面格子玻尔兹曼": "WebGL2 MRT free-surface lattice Boltzmann",
    "MPM-Lite 干沙滑移 vs 湿泥粘聚": "MPM-Lite dry-sand slide vs wet-mud cohesion",
    "无散核动态 3D 高斯光追 (3DGRT)": "Divergence-free dynamic 3D Gaussian tracing (3DGRT)",
    "UV 光照贴图烘焙 + 接触阴影 + SSS": "UV lightmap baking + contact shadows + SSS",
    "这步干啥：": "What this step does:",
    "双浮点 MRT 同时推进燃料、氧气、水雾、温度与烟炱，按化学计量比放热并用普朗克黑体辐射着色。":
      "Dual-float MRT advances fuel, oxygen, mist, temperature and soot, releases heat at the stoichiometric ratio and shades it with Planck blackbody radiation.",
    "按空格：": "Press Space:",
    "打开高压水雾喷头，水滴蒸发吸热+排挤氧气把烈火真实扑灭！": "Open the high-pressure mist nozzle: droplets evaporate, absorb heat and displace oxygen to put the fire out for real.",
    "开关高压水雾灭火 [Space]": "Toggle high-pressure water mist [Space]",
    "切换玉石/皮肤/蜡烛/血浆散射 [Space]": "Cycle jade / skin / candle / plasma scattering [Space]",
    "反向溃坝造浪 [Space]": "Reverse dam-break surge [Space]",
    "反转无散涡流场 [Space]": "Reverse divergence-free vortex field [Space]",
    "给左侧干沙浇水变泥浆 [Space]": "Water the dry sand into mud [Space]",
    "最高火焰温度:": "Peak flame temperature:",
    "· 燃烧格数:": "· Burning cells:",
    "喷水灭火状态:": "Extinguishing:",
    "自由燃烧": "Free burning",
    "高压水雾开启": "Mist on",
    "异常": "NaN",
    "D2Q9 MRT 总液体质量:": "D2Q9 MRT total liquid mass:",
    "液体格 / 自由界面格:": "Liquid / interface cells:",
    "MPM 颗粒数:": "MPM particles:",
    "峰值高度:": "Peak height:",
    "横向坍塌跨度:": "Collapse span:",
    "平均含水饱和度:": "Mean saturation:",
    "UV1 蒙特卡洛烘焙贴图:": "UV1 Monte-Carlo lightmap:",
    "屏幕空间接触阴影 + 可分离次表面散射预设:": "SS contact shadows + separable SSS preset:",
    "光线追踪 3DGS 图元:": "Ray-traced 3DGS primitives:",
    "BVH 节点:": "BVH nodes:",
    "无散核协方差体积 det(Σ₀):": "Divergence-free covariance volume det(Σ₀):",
    "(严格保体积)": "(exact volume preserving)",
    "3 张 RGBA32F MRT 存 D2Q9 分布函数与 VOF 填充率，零泊松方程全并行跑自由表面飞溅与曲率表面张力。":
      "Three RGBA32F MRT targets store the D2Q9 distributions and VOF fill; the free-surface splash and curvature tension run fully in parallel without a Poisson solve.",
    "MPM-Lite 线性核固定求积点 + Drucker-Prager 岩土屈服面：左堆干沙滑移成安息角圆锥，右堆湿泥靠毛细粘聚力直立不倒！":
      "MPM-Lite fixed quadrature + Drucker-Prager soil yield: the dry sand slumps to its angle of repose while wet mud stands upright on capillary cohesion.",
    "· 峰值高度:": "· Peak height:",
    "· 平均含水饱和度:": "· Mean saturation:",
    "用解析无散核推进 3D 高斯（严格保协方差行列式体积），每帧建平坦 BVH 上传纹理，在片元里直接做光线追踪投出软阴影与地面反射！":
      "Advances 3D Gaussians with an analytic divergence-free kernel (exactly preserving the covariance determinant), builds a flat BVH per frame, uploads it as a texture and ray-traces soft shadows and floor reflections in the fragment shader.",
    "· BVH 节点:": "· BVH nodes:",
    "WebGL2 UV1 空间蒙特卡洛路径追踪烘焙三通道光照贴图（红墙漫反射溢色清晰可见），叠加屏幕空间接触阴影与 Jimenez 双趟次表面散射。":
      "WebGL2 UV1-space Monte-Carlo path-traced three-channel lightmap (red-wall bounce clearly visible), plus screen-space contact shadows and Jimenez two-pass subsurface scattering.",

    // Command-reading AI arena
    "3a.js 纯代码读指令 AI 竞技场 — Markov 链 · Path-Signature DTW · N-Gram Trie + MCTS/RHEA":
      "3a.js Pure-Code Command-Reading AI Arena — Markov chains · Path-Signature DTW · N-Gram trie + MCTS/RHEA",
    "纯代码“读玩家指令”三合一算法竞技场": "Pure-code “reads your inputs” three-in-one algorithm arena",
    "零神经网络、零权重文件：实时跑马尔可夫状态表、路径签名流式 DTW 与衰减 N-Gram 前缀树 + MCTS/RHEA 博弈搜索":
      "Zero neural nets, zero weight files: live Markov tables, streaming path-signature DTW and a decayed N-Gram trie + MCTS/RHEA game search",
    "前压": "Advance",
    "后撤无敌": "Backdash (i-frames)",
    "拉后防": "Block",
    "跳入过波": "Jump-in",
    "轻拳": "Light",
    "重斩": "Heavy",
    "破防投": "Throw",
    "236P 波": "236P Fireball",
    "623P 升龙": "623P DP",
    "236P → 波动拳": "236P → Fireball",
    "623P → 升龙拳": "623P → Dragon Punch",
    "模拟人类套路1：爱搓升龙": "Human habit 1: DP spam",
    "套路2：死防偷投": "Habit 2: turtle & throw",
    "套路3：后撤发波": "Habit 3: backdash fireball",
    "重置回合 (R)": "Reset round (R)",
    "AI 反制决策器切换": "AI counter-planner switch",
    "切换右侧纯代码搜索器，对比“带 N-Gram 读习惯”和“盲搜”的胜率差距：": "Switch the pure-code searcher on the right to compare N-Gram habit reading against blind search:",
    "无预判盲搜": "Blind search",
    "近期按键序列 (DFA 解析后):": "Recent inputs (after DFA):",
    "按下方按钮或键盘出招，观察右侧概率表实时跳变…": "Use the buttons or keyboard, then watch the probability tables on the right.",
    "1. m 阶滑动窗口马尔可夫链": "1. m-th order sliding-window Markov chain",
    "按「立回 / 贴身 / 远距」分表统计 P(a_t | a_{t-3}..a_{t-1})，超出窗口自动淘汰旧习惯。":
      "Tracks P(a_t | a_{t-3}..a_{t-1}) per neutral / close / far bucket and forgets habits that leave the window.",
    "命中阶数:": "Matched order:",
    "0 阶 (样本 0)": "Order 0 (samples 0)",
    "预判下一招:": "Predicted next move:",
    "待机 (10%)": "Idle (10%)",
    "待机": "Idle",
    "后撤步": "Backdash",
    "2. 路径签名 + 流式 DTW 意图识别": "2. Path signature + streaming DTW intent recognition",
    "提取玩家走位轨迹的一阶位移与二阶黎维有向面积（抗快慢变速），流式对比 4 条战术意图模板。":
      "Extracts first-order displacement and second-order Lévy signed area from the movement path (speed-invariant), then streams it against four tactical templates.",
    "实时走位意图:": "Live movement intent:",
    "置信度:": "Confidence:",
    "空中跳入过波": "Air jump-in over fireball",
    "地面前压抢投": "Ground advance into throw",
    "后撤拉开控场": "Backdash spacing",
    "前后微调骗招": "Shimmy bait",
    "3. 衰减 N-Gram 字典树 + 前向博弈搜索": "3. Decayed N-Gram trie + forward game search",
    "带 γ=0.92 指数衰减与 Backoff 退避；MCTS/RHEA 在前向模拟玩家出招时直接按此表采样并选出克制解。":
      "γ=0.92 exponential decay with backoff; MCTS/RHEA samples this table while simulating your next move and picks the counter.",
    "当前局面桶:": "Situation bucket:",
    "AI 选出克制招:": "AI counter:",
    "升龙拳": "Dragon Punch",
    "波动拳": "Fireball",
    "期望收益 (EV):": "Expected value (EV):",
    "对策说明:": "Counter note:",
    "预判玩家出「待机」→ 选最优帧数解": "You idle → pick the best frame-data punish",
    "左键拖拽": "LMB drag",
    "画切割线 (松开即切) · 撕扯模式下拖拽拉扯 ·": "Draw a cut line (release to cut) · drag to tear in tear mode ·",
    "右键": "RMB",
    "旋转视角": "Orbit",
    "玩家": "Player",
    "AI 读透套路获胜！(保留记忆进入下一局)": "The AI read you and won! (memory carries into the next round)",
    "玩家获胜！(尝试变换节奏骗过马尔可夫表)": "You win! (change your rhythm to fool the Markov table)",
    "双方同归于尽 (DOUBLE KO)": "Double KO",
    "收集玩家出招样本中": "Collecting your move samples",
    "收集玩家出招样本中…": "Collecting your move samples…",
    "正在记录你的按键转移矩阵…": "Recording your input transition matrix…",
    "盲搜模式：假设玩家均匀随机出招": "Blind mode: assumes uniform random inputs",
    "读出上前抢投 → 无敌帧/后撤步精准拆投！": "Reads the dash throw → i-frames / backdash punish!",
    "读出后撤发波 → 提前起跳飞越波动拳重击！": "Reads the backdash fireball → jump over it and punish!",
    "读出死防龟缩 → 直接上前破防指令投！": "Reads the turtle → walk up and command grab!",
    "读出爱搓升龙 → 提前防住等大硬直反打！": "Reads DP spam → block and punish the recovery!",
    "读出跳入意图 → 623P 升龙对空迎击！": "Reads the jump-in → 623P anti-air!",
    "跳入斩": "Jump slash",
    "升龙": "DP",

    // Compression lab
    "3A 资产压缩实验室 · 相机纹素密度预算 + 3AGP 零拷贝几何包 + Gzip 流式解压":
      "3A Asset Compression Lab · camera texel-density budget + 3AGP zero-copy packs + Gzip streaming",
    "1. 视图模式 (Visualization Mode)": "1. Visualization mode",
    "贴图档位热力图": "Texel-tier heatmap",
    "真实砖石渲染": "Real brick render",
    "2. 相机活动半径 & 场地贴图预算": "2. Camera radius & arena texel budget",
    "战斗相机可达半径 (m)": "Combat camera reach (m)",
    "全场贴图总预算 (Budget)": "Arena texel budget",
    "3. 3AGP + Gzip 实测压缩比 (实时编码)": "3. 3AGP + Gzip measured ratio (live encode)",
    "离散 JSON + 贴图": "Loose JSON + textures",
    "3AGP 二进制合包 (.gpack)": "3AGP binary pack (.gpack)",
    "3AGP.gz + 预算 WebP": "3AGP.gz + budgeted WebP",
    "↻ 重新执行 3AGP 打包 + Gzip 往返校验": "↻ Re-run 3AGP pack + Gzip round-trip check",
    "打包构件种类": "Packed part types",
    "零拷贝解码耗时": "Zero-copy decode",
    "压缩后总节省": "Total saving",
    "往返顶点误差": "Round-trip vertex error",
    "0.000000 (无损)": "0.000000 (lossless)",
    "绿色光圈": "Green ring",
    "= 玩家战斗相机可达区域 · 拖动滑块看远景建筑如何优先降档省体积，近景地面保持 2048px 高清":
      "= combat camera reach · drag the sliders to watch far buildings drop resolution first while near ground stays at 2048px",

    // FX lab
    "3A Boss Combat VFX Arena · 实时特效实验室": "3A Boss Combat VFX Arena · Live VFX Lab",
    "3A Combat Skills (实时大招连发)": "3A Combat Skills (live ultimates)",
    "烈焰重斩 + 空间冲击波": "Flame cleave + spatial shockwave",
    "紫霄分形天雷 + 水面巨浪": "Fractal sky lightning + giant waves",
    "熔岩余烬风暴 + 噪声溶解": "Lava ember storm + noise dissolve",
    "熔岩噪声溶解 (uFxDissolve)": "Lava noise dissolve (uFxDissolve)",
    "HDR Bloom 烈度": "HDR bloom intensity",
    "石化覆层 / 抖动透明": "Petrify coat / dither transparency",
    "自动演示: 开": "Auto demo: On",
    "自动演示: 关": "Auto demo: Off",
    "0.25x 林克慢放": "0.25x slow motion",
    "点击水面": "Click the water",
    "激发真实物理涟漪 ·": "trigger real ripples ·",
    "释放 3A 大招 ·": "cast a 3A ultimate ·",
    "拖拽鼠标": "Drag the mouse",

    // GI lab
    "GI Lab · 探针全局光照 / 辐射缓存": "GI Lab · Probe GI / radiance cache",
    "环绕观察 · 左右分屏对比：左 = 基线，右 = 论文方法 ·": "orbit · split view: left = baseline, right = paper method ·",

    // Grid fluid lab
    "3D dam break · 左: FLIP + ghost-fluid 表面重建 · 右: ST-FLIP 时空采样 + 相场投影 · 同一 CFL 目标步长":
      "3D dam break · left: FLIP + ghost-fluid surface · right: ST-FLIP space-time sampling + phase-field projection · same CFL target",
    "运行: 开": "Running: On",
    "运行: 暂停": "Running: Paused",
    "重置 dam break": "Reset dam break",
    "ST 去抖动渲染: 开": "ST unjitter: On",
    "ST 去抖动渲染: 关": "ST unjitter: Off",
    "障碍物: 开": "Obstacle: On",
    "障碍物: 关": "Obstacle: Off",
    "CFL 滑块": "CFL slider",
    "放大时间步，观察左侧 FLIP 的表面混叠/体积损失 · 右侧 ST-FLIP 保持连贯 ·":
      "Raise the timestep: the left FLIP loses volume and aliases, while ST-FLIP stays coherent ·",

    // Hair lab
    "Hair Lab · 毛发多次散射（BM2 Dual Scattering vs M2 Volumetric Approximation）":
      "Hair Lab · Multiple scattering (BM2 dual scattering vs M2 volumetric approximation)",
    "缩放 · Split 左半 Dual、右半 M2 · 参考块为显式纤维路径追踪（多次弹射）":
      "zoom · split: left dual, right M2 · reference block is explicit fiber path tracing (multiple bounces)",

    // Next-gen physics lab
    "3a.js 越级物理内核实验室 — AVBD 1000:1 刚体锁链 · VBD+OGC 零穿模披风 · ST-FLIP 大步长流体":
      "3a.js Next-Gen Physics Kernel Lab — AVBD 1000:1 rigid chains · VBD+OGC clip-free capes · ST-FLIP large-step fluids",
    "3a.js 越级物理内核沙盒 · AVBD + VBD/OGC + ST-FLIP": "3a.js Next-Gen Physics Sandbox · AVBD + VBD/OGC + ST-FLIP",
    "纯 JS TypedArray 零 GC 实现：专门治“重物压塌轻箱子、高速冲刺披风穿大腿、大步长水面炸数值”三大顽疾":
      "Pure-JS TypedArray with zero GC: fixes heavy boxes crushing light ones, capes clipping thighs at sprint speed, and large-timestep water blowing up",
    "切换物理与底层图形内核试验场 (1–5)": "Switch physics & low-level graphics testbed (1–5)",
    "AVBD 刚体 · 1000:1 铁球与锁链": "AVBD rigid bodies · 1000:1 ball & chain",
    "VBD+OGC+Anderson · 零穿模披风": "VBD+OGC+Anderson · clip-free cape",
    "ST-FLIP + WebGL2 SSFR 折射流体": "ST-FLIP + WebGL2 SSFR refracting fluid",
    "GJK/EPA + Voronoi 实时碎柱与布娃娃": "GJK/EPA + Voronoi live pillar fracture & ragdoll",
    "底层 WebGL2 EWA 3DGS 高斯泼溅": "Low-level WebGL2 EWA 3DGS splatting",
    "用 6×6 分块黑塞矩阵 + 增广拉格朗日乘子解刚体接触与关节。": "Solves rigid contacts and joints with 6×6 block Hessians and augmented Lagrange multipliers.",
    "每个布料顶点解 3×3 局部牛顿步（VBD），并用偏移接触安全半径（OGC）锁死每步最大内移量。":
      "Solves a 3×3 local Newton step per cloth vertex (VBD) and clamps the per-step inward motion with offset contact-safe radii (OGC).",
    "角色": "The character",
    "瞬移急停、挥舞长戟横扫后背，披风贴腿飞扬但": "teleports and stops, swings a halberd across its back; the cape whips against its legs but",
    "绝不穿进大腿半毫米": "never clips half a millimetre into the thigh",
    "ST-FLIP 混合流体算粒子运动，再用": "ST-FLIP moves the particles, then",
    "原生 WebGL2 屏幕空间流体渲染（SSFR）": "native WebGL2 screen-space fluid rendering (SSFR)",
    "做视空间球面深度、双边滤波平滑、法线重建和 Beer-Lambert 吸收折射。":
      "reconstructs view-space spherical depth, bilateral smoothing, normals and Beer-Lambert absorption/refraction.",
    "彻底去掉粒子“豆子颗粒感”，直接化成通透折射的连续水浪！": "removes the beady particle look and turns it into continuous, refracting water.",
    "· 渲染:": "· render:",
    "WebGL2 SSFR 曲面": "WebGL2 SSFR surface",
    "· 散度残差:": "· divergence residual:",
    "撞击瞬间用": "On impact",
    "3D Voronoi 半空间平面切割": "3D Voronoi half-space cuts",
    "把石柱实时切成严丝合缝的凸多面体，靠": "slice the pillar into watertight convex pieces, while",
    "算碎块碰撞，中间守卫用": "resolves shard collisions and the guard uses",
    "锥形限位布娃娃": "cone-limited ragdoll",
    "驱动。": "for its motion.",
    "不用预制死板的破片动画，每锤碎法都真实守恒，膝盖手肘绝不反折脱臼。":
      "No canned fracture animation: every hammer blow conserves volume, and knees and elbows never hyperextend.",
    "· Voronoi 凸碎块:": "· Voronoi shards:",
    "最大穿透:": "Max penetration:",
    "纯手写": "Hand-written",
    "WebGL2 (#version 300 es) EWA 三维高斯泼溅": "WebGL2 (#version 300 es) EWA 3D Gaussian splatting",
    "：算 3D 协方差透视雅可比投影与 2×2 特征分解，CPU 端跑 O(N) 16 位双趟基数排序。":
      ": projects 3D covariances through the perspective Jacobian, does 2×2 eigen-decomposition and runs an O(N) 16-bit two-pass radix sort on the CPU.",
    "零神经网络黑盒，几千个各向异性体积光斑半透明严丝合缝无闪烁。":
      "No neural black box: thousands of anisotropic volumetric splats composite seamlessly without flicker.",
    "修掉什么毛病：": "What it fixes:",
    "1 kg 细铁链吊着": "A 1 kg fine chain holds",
    "大铁球不拉长，右边的": "a massive iron ball without stretching; the",
    "铁砧压在": "anvil on",
    "蓝箱子上不塌不抖。": "blue crate stays solid.",
    "拉起大铁球砸塔 [Space]": "Hoist the iron ball and smash the tower [Space]",
    "重置当前场景 [R]": "Reset scene [R]",
    "大步长压测 (20Hz): 开": "Large-step stress (20Hz): On",
    "大步长压测 (20Hz): 关": "Large-step stress (20Hz): Off",
    "发射 300kg 炮弹 [F]": "Fire a 300 kg cannonball [F]",
    "发射 300kg 破城铁球 [F]": "Fire a 300 kg siege ball [F]",
    "砸下 1500kg 巨石 [F]": "Drop a 1500 kg boulder [F]",
    "25m/s 急停冲刺 [Space]": "25 m/s sprint & stop [Space]",
    "旋风挥戟转身 [F]": "Spin halberd turn [F]",
    "重锤震碎石柱+击飞守卫 [Space]": "Hammer the pillar apart and launch the guard [Space]",
    "掀起池底巨浪 [Space]": "Raise a pool-floor surge [Space]",
    "爆发星璇脉冲 [Space]": "Burst a star-swirl pulse [Space]",
    "切换混合模式 [F]": "Cycle blend mode [F]",
    "物理步长:": "Physics step:",
    "· 耗时:": "· solve:",
    "刚体 / 关节 / 接触点:": "Bodies / joints / contacts:",
    "1000:1 锁链最大拉伸误差:": "1000:1 chain max stretch:",
    "最大接触穿透:": "Max contact penetration:",
    "0 (稳如泰山)": "0 (rock solid)",
    "空格键": "Space",
    "触发极限压测动作 ·": "trigger a stress action ·",
    "F / 点击场景": "F / click the scene",
    "发射重球或激浪 ·": "fire a heavy ball or surge ·",
    "鼠标拖拽": "Mouse drag",
    "50.0ms (20Hz 极限大步长)": "50.0 ms (20 Hz extreme step)",
    "GJK/EPA 刚体 / 布娃娃关节 / 接触:": "GJK/EPA bodies / ragdoll joints / contacts:",
    "ST-FLIP 粒子 / 浪花白沫:": "ST-FLIP particles / foam:",
    "WebGL2 EWA 3DGS 图元数:": "WebGL2 EWA 3DGS primitives:",
    "三维网格:": "3D grid:",
    "散度残差:": "Divergence residual:",
    "历史最大穿模深度:": "Worst clip depth so far:",
    "大腿/躯干/长戟穿模顶点数:": "Thigh/torso/halberd clipping vertices:",
    "已碎石柱:": "Shattered pillars:",
    "Voronoi 凸碎块:": "Voronoi shards:",
    "披风网格:": "Cape mesh:",
    "顶点 /": "verts /",
    "弹簧": "springs",
    "排序算法:": "Sort:",
    "O(N) 16-bit 双趟基数排序": "O(N) 16-bit two-pass radix sort",
    "混合管线:": "Blend path:",
    "Additive 发光叠加": "Additive glow",
    "Premultiplied Over 体积透射": "Premultiplied-over volume",
    "越界丢失粒子:": "Out-of-bounds particles:",
    "0 (无条件稳定)": "0 (unconditionally stable)",

    // Post / LUT lab
    "3A 电影光影圣殿 · 体积丁达尔神光 + 湿石反射 + 3D LUT": "3A Cinematic Lighting Hall · volumetric god rays + wet stone + 3D LUT",
    "黄金圣殿": "Golden Sanctum",
    "赛博霓虹": "Cyber Neon",
    "寒霜极光": "Frost Aurora",
    "GTAO 接触阴影": "GTAO contact shadows",
    "体积丁达尔神光 (God Rays)": "Volumetric god rays",
    "HDR 选择性泛光 (Bloom)": "HDR selective bloom",
    "3D LUT 调色强度": "3D LUT strength",
    "观察积水湿石倒影、体积丁达尔光束、空气浮尘与金属球 fBm 云海反射":
      "Watch puddle reflections on wet stone, god rays, airborne dust and the metal sphere reflecting an fBm cloud sea",

    // ReSTIR lab
    "ReSTIR Lab · 数百个彩色火花光源的实时直接光照": "ReSTIR Lab · real-time direct light from hundreds of colored sparks",
    "火花生成率 / s": "Spark spawn rate / s",
    "冻结火花并累计精确参考 (逐光源阴影射线求和)，实时显示各模式误差 ·":
      "Freeze the sparks and accumulate an exact reference (per-light shadow rays) while live mode errors update ·",

    // Soft body lab
    "Soft Body Lab · 可切割软体 / 穿透-free 披风 / VBD 加速": "Soft Body Lab · cuttable soft bodies / clip-free capes / VBD acceleration",
    "披风 DAT": "Cape DAT",
    "切割果冻": "Cut jelly",
    "扭杆 PAA": "Twisted bar PAA",
    "披风飘动幅度 flutter": "Cape flutter",
    "左 · 无碰撞": "Left · no collision",
    "右 · Planar-DAT": "Right · Planar-DAT",
    "左键: 切割": "LMB: cut",
    "左键: 撕扯": "LMB: tear",
    "摘除器官": "Excise organ",
    "VBD: Chebyshev (左) vs PAA m=2 K=16 (右)": "VBD: Chebyshev (left) vs PAA m=2 K=16 (right)",
    "迭代次数 / 步": "Iterations / step",
    "左: 无碰撞 (红点 = 穿入身体的关节) · 右: DAT 截断 ·": "Left: no collision (red = joints inside the body) · right: DAT truncation ·",
    "拖拽鼠标画切割线": "Drag to draw a cut line",
    "预扭转半圈的杆，底端固定，每 3 s 释放一次；左 Chebyshev，右 PAA（同迭代预算）":
      "A bar pre-twisted half a turn, fixed at the base and released every 3 s; left Chebyshev, right PAA (same iteration budget)",

    // Stylize lab
    "Stylize Lab · 墨线描边 · 各向异性 Kuwahara · 移轴景深 · 像素画调色板 · NaN 防护":
      "Stylize Lab · Ink outline · anisotropic Kuwahara · tilt-shift · pixel-art palette · NaN guard",
    "墨线: 1/z 二阶差分 + 法线折角, 笔触噪声锚在世界空间 · 排线按明度阈值 + log2 LOD · 注入 NaN 时关掉 Guard 可见 bloom 黑斑扩散":
      "Ink: 1/z second derivative + normal creases, stroke noise anchored in world space · hatching by luminance threshold + log2 LOD · disable the guard while injecting NaN to see bloom blotches spread",
    "Passes (插入 PostProcessStack 的位置见下方)": "Passes (insertion points into PostProcessStack below)",
    "墨线 Ink": "Ink",
    "移轴 Tilt": "Tilt",
    "像素 Pixel": "Pixel",
    "注入 NaN": "Inject NaN",
    "Ink · 墨线与排线": "Ink · outlines & hatching",
    "排线强度 hatch": "Hatch strength",
    "线条抖动 wobble (px)": "Line wobble (px)",
    "Kuwahara · 油画": "Kuwahara · painterly",
    "半径 radius (px)": "Radius (px)",
    "Tilt-shift · 景深带": "Tilt-shift · focus band",
    "对焦距离 (m, 0 = 跟随目标)": "Focus distance (m, 0 = follow target)",
    "最大模糊半径 (px)": "Max blur radius (px)",
    "Pixel art · 调色板": "Pixel art · palette",
    "像素块 pixelSize": "Pixel size",
    "Bayer 抖动幅度": "Bayer dither amount",
    "缩放（看排线 LOD 保持屏幕间距）·": "zoom (watch hatch LOD keep screen spacing) ·",
    "切换各 pass ·": "switch passes ·",

    // Surface FX lab
    "Surface FX Lab · 常数时间闪光 NDF (Kemppinen 2025) · 极端形变波动纹理 (Kalinov 2026)":
      "Surface FX Lab · constant-time glint NDF (Kemppinen 2025) · wave textures for extreme deformation (Kalinov 2026)",
    "Glints · 雪 / 金属漆 / 宝石 (按 G 切换)": "Glints · snow / metallic paint / gem (G to cycle)",
    "微面密度 log10(P)": "Microfacet density log10(P)",
    "微面粗糙度 σ_μ": "Microfacet roughness σ_μ",
    "像素滤波 σ (px)": "Pixel filter σ (px)",
    "Wave textures · 熔岩 / 橡皮泥 / 泥浆 (按 W 切换)": "Wave textures · lava / putty / mud (W to cycle)",
    "UV 平流": "UV advection",
    "谱重缩放": "Spectral rescale",
    "保各向同性": "Isotropic",
    "UV 平流基线 (纹理随形变拉伸)": "UV advection baseline (texture stretches with deformation)",
    "谱重缩放 (世界空间特征尺寸不变)": "spectral rescale (world-space feature size preserved)",
    "保各向同性 (方向自适应细分)": "isotropic (direction-adaptive subdivision)",
    "熔岩流": "Lava flow",
    "拉伸橡皮泥": "Stretched putty",
    "倾泻泥浆": "Pouring mud",
    "最大拉伸倍率": "Max stretch",
    "动画: 开": "Animate: On",
    "动画: 关": "Animate: Off",
    "度量: 屏幕导数": "Metric: screen derivatives",
    "度量: 顶点属性": "Metric: vertex attributes",
    "推近看单个闪光点 ·": "zoom in on a single glint ·",
    "切换闪光/GGX ·": "toggle glints / GGX ·",
    "切换纹理算法": "Switch texture algorithm",

    // Volume lab
    "Volume Lab · 体积渲染实验室": "Volume Lab · Volumetric Rendering",
    "缩放 · split 模式左半 naive / 右半 jackknife（同样采样数）": "zoom · split: left naive / right jackknife (same sample count)",

    // Canvas labels (command-reading-ai)
    "间距": "Spacing",
    "纯算法 AI": "Pure AI",
  };

  // Dynamic strings (numbers, percentages, mode names) that exact lookup cannot cover.
  const RULES = [
    [/^(\d+(?:\.\d+)?)\s*次$/, "$1 hits"],
    [/^(\d+)\s*阶 \(样本 (\d+)\)$/, "Order $1 (samples $2)"],
    [/^(\d+) 种 \/ (\d+) 实例$/, "$1 types / $2 instances"],
    [/^(\d+) 顶点 \/ (\d+) 弹簧$/, "$1 verts / $2 springs"],
    [/^(.+) \(无损\)$/, "$1 (lossless)"],
    [/^间距: (\d+)px \(([^)]+)\)$/, "Spacing: $1px ($2)"],
    [/^纯算法 AI \(([^)]+)\) HP (\d+)\/(\d+)$/, "Pure AI ($1) HP $2/$3"],
    [/^玩家( \(套路托管中\))? HP (\d+)\/(\d+)$/, "Player$1 HP $2/$3"],
    [/^硬直\((\d+)f\)$/, "Hitstun ($1f)"],
    [/^硬直 \((\d+)f\)$/, "Hitstun ($1f)"],
    [/^预判玩家出「(.+)」→ 选最优帧数解$/, (m) => `You pick「${DICT[m[1]] || m[1]}」→ best frame-data punish`],
    [/^(.+?) \((\d+)%\)$/, (m) => `${DICT[m[1]] || m[1]} (${m[2]}%)`],
    [/^N-Gram 预判你下一招: (.+) \((\d+)%\) ➔ MCTS 选解: (.+)$/, "N-Gram expects $1 ($2%) ➔ MCTS picks $3"],
    [/^当前穿入\s+(\d+)\s+关节\s+累计\s+(\d+)\/(\d+)\s+\(([\d.]+)%\)\s+最深\s+([\d.]+)\s+cm$/,
      "Penetrating $1 joints\n  total $2/$3 ($4%)\n  worst $5 cm"],
    [/^当前穿入\s+(\d+)\s+累计\s+(\d+)\/(\d+)\s+截断骨骼\s+(\d+)\s+推出\s+(\d+)\s+min 截断比\s+([\d.]+)\s+([\d.]+) ms \(无 DAT ([\d.]+) ms\)\s+速度\s+([\d.]+) m\/s$/,
      "Penetrating $1\n  total $2/$3  bones truncated $4  pushed $5\n  min cut ratio $6   $7 ms (no DAT $8 ms)\nspeed $9 m/s"],
    [/^AA 混合 (\d+)\/步 帧 (\d+)\/(\d+)$/, "AA blends $1/step · frame $2/$3"],
    [/^min 截断比\s+([\d.]+)\s+([\d.]+) ms \(无 DAT ([\d.]+) ms\)\s+速度\s+([\d.]+) m\/s$/, "min cut ratio $1   $2 ms (no DAT $3 ms)\nspeed $4 m/s"],
    [/^可见 splat (\d+) \/ (\d+)$/, "Visible splats $1 / $2"],
    [/^求解 ([\d.]+) ms \((\d+) 粒子\/ms\) splat ([\d.]+) ms$/, "Solve $1 ms ($2 particles/ms) · splat $3 ms"],
    [/^粒子 (\d+) \(\+(\d+) ghost\) 区域 (\d+)$/, "Particles $1 (+$2 ghost) · regions $3"],
    [/^碎块 (\d+) 撕裂 bond (\d+)$/, "Fragments $1 · torn bonds $2"],
    [/^粒子\s+(\d+)\s+\(\+(\d+) ghost\)\s+区域\s+(\d+)\s*碎块$/, "Particles $1 (+$2 ghost) · regions $3 · shards"],
    [/^撕裂 bond (\d+)\s+可见 splat (\d+)\s+\/\s+(\d+)\s+求解 ([\d.]+) ms\s+\((\d+)\s+粒子\/ms\)\s+splat ([\d.]+) ms\s+拖拽鼠标画切割线$/,
      "torn bonds $1\nvisible splats $2 / $3\nsolve $4 ms ($5 particles/ms) · splat $6 ms\ndrag to draw a cut line"],
    [/^弹性能 E \(log 曲线, 每 3 s 重新释放\)\s+Chebyshev\s+E=([\d.]+)\s+([\d.]+) ms\/步$/,
      "Elastic energy E (log curve, released every 3 s)\nChebyshev  E=$1  $2 ms/step"],
    [/^E=([\d.]+)\s+([\d.]+) ms\/步\s+本轮平均能量比 PAA\/Cheb =$/, "E=$1  $2 ms/step\nmean energy ratio PAA/Cheb ="],
    [/^\(([\d.]+)% 更低\)\s+AA 混合 (\d+)\/步\s+帧 (\d+)\/(\d+)$/, "($1% lower)\nAA blends $2/step  frame $3/$4"],
    [/^左: 雪丘 · 中: 片状金属漆 · 右: 各向异性 Beckmann 宝石 \(world-uv\)\s+\|\s+前方:\s+(.+?)\s+表面,\s+(.+)$/,
      (m) => `Left: snow · middle: flake metallic paint · right: anisotropic Beckmann gem (world-uv)  |  front: ${DICT[m[1]] || m[1]} surface, ${DICT[m[2]] || m[2]}`],
    [/^动画: (开|关)$/, (m) => (m[1] === "开" ? "Animate: On" : "Animate: Off")],
    [/^(\d+)\/(\d+) 实例$/, "$1/$2 instances"],
  ];

  const params = new URLSearchParams(location.search);
  const fromQuery = params.get("lang");
  let stored = null;
  try { stored = localStorage.getItem(STORAGE_KEY); } catch {}
  let lang = fromQuery === "zh" || fromQuery === "en" ? fromQuery : stored === "zh" ? "zh" : "en";

  const originals = new WeakMap();
  let writing = false;

  const trimParts = (raw) => {
    const m = raw.match(/^(\s*)([\s\S]*?)(\s*)$/);
    return m ? { lead: m[1], core: m[2], tail: m[3] } : { lead: "", core: raw, tail: "" };
  };

  function translateCore(core) {
    if (!core || !/[\u4e00-\u9fff]/.test(core)) return null;
    if (Object.prototype.hasOwnProperty.call(DICT, core)) return DICT[core];
    for (const [re, rep] of RULES) {
      const m = core.match(re);
      if (!m) continue;
      return typeof rep === "function" ? rep(m) : core.replace(re, rep);
    }
    return null;
  }

  function applyTextNode(node) {
    const raw = node.nodeValue || "";
    const { lead, core, tail } = trimParts(raw);
    const translated = translateCore(core);
    writing = true;
    try {
      if (lang === "zh") {
        const original = originals.get(node);
        if (original != null && raw !== original) node.nodeValue = original;
      } else if (translated != null) {
        if (!originals.has(node)) originals.set(node, raw);
        const next = lead + translated + tail;
        if (raw !== next) node.nodeValue = next;
      }
    } finally {
      writing = false;
    }
  }

  function applyAttribute(el, name) {
    const raw = el.getAttribute(name);
    if (raw == null) return;
    const { lead, core, tail } = trimParts(raw);
    const translated = translateCore(core);
    const storeKey = `attr:${name}`;
    let store = originals.get(el);
    if (lang === "zh") {
      if (store && store[storeKey] != null && raw !== store[storeKey]) el.setAttribute(name, store[storeKey]);
    } else if (translated != null) {
      if (!store) { store = {}; originals.set(el, store); }
      if (store[storeKey] == null) store[storeKey] = raw;
      const next = lead + translated + tail;
      if (raw !== next) el.setAttribute(name, next);
    }
  }

  function walk(root) {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) { applyTextNode(root); return; }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
    const doc = root.ownerDocument || root;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        if (p && /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT)$/.test(p.tagName)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let n;
    while ((n = walker.nextNode())) applyTextNode(n);
    if (root.querySelectorAll) {
      for (const el of root.querySelectorAll("[title],[placeholder],[aria-label],[alt]")) {
        for (const a of ATTRS) if (el.hasAttribute(a)) applyAttribute(el, a);
      }
      const meta = root.querySelector?.('meta[name="description"]');
      if (meta) applyAttribute(meta, "content");
    }
  }

  const observer = new MutationObserver((mutations) => {
    if (writing || lang !== "en") return;
    for (const m of mutations) {
      if (m.type === "characterData") applyTextNode(m.target);
      else for (const node of m.addedNodes) if (node.nodeType === Node.ELEMENT_NODE || node.nodeType === Node.TEXT_NODE) walk(node);
    }
  });

  function buildSwitch() {
    const box = document.createElement("div");
    box.id = "lab-lang";
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", "Language");
    box.innerHTML =
      '<button type="button" data-lang="en" aria-pressed="false">EN</button>' +
      '<button type="button" data-lang="zh" aria-pressed="false">中文</button>';
    const style = document.createElement("style");
    style.textContent = `
      #lab-lang{position:fixed;left:10px;top:50%;transform:translateY(-50%);z-index:2147483000;display:flex;flex-direction:column;gap:2px;padding:2px;border-radius:999px;background:rgba(9,12,18,.78);border:1px solid rgba(255,255,255,.22);backdrop-filter:blur(6px);font:600 11px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,sans-serif;user-select:none}
      #lab-lang button{appearance:none;border:0;background:transparent;color:#94a3b8;padding:6px 8px;border-radius:999px;font:inherit;cursor:pointer;line-height:1}
      #lab-lang button:hover{color:#fff}
      #lab-lang button[aria-pressed="true"]{background:#76b900;color:#000}
      @media (max-width:520px){#lab-lang{top:auto;bottom:10px;left:auto;right:10px;transform:none;flex-direction:row}}
    `;
    document.head.appendChild(style);
    document.body.appendChild(box);
    for (const btn of box.querySelectorAll("[data-lang]")) {
      btn.addEventListener("click", () => setLang(btn.dataset.lang, true));
    }
    return box;
  }

  let switchEl = null;

  function syncSwitch() {
    if (!switchEl) return;
    for (const btn of switchEl.querySelectorAll("[data-lang]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.lang === lang));
    }
  }

  function setLang(next, persist) {
    lang = next === "zh" ? "zh" : "en";
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    if (persist) {
      try { localStorage.setItem(STORAGE_KEY, lang); } catch {}
    }
    syncSwitch();
    walk(document);
  }

  window.__LAB_I18N__ = {
    get lang() { return lang; },
    t(zh, en) { return lang === "zh" ? zh : en; },
    text(value) {
      if (lang === "zh") return value;
      const { lead, core, tail } = trimParts(String(value));
      const translated = translateCore(core);
      return translated == null ? value : lead + translated + tail;
    },
    set: setLang,
  };

  const start = () => {
    switchEl = buildSwitch();
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    syncSwitch();
    walk(document);
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
    // Several demos repaint their stats at 60 Hz; a cheap sweep keeps those nodes English even when a
    // mutation lands between observer microtasks.
    setInterval(() => { if (lang === "en" && !writing) walk(document.body); }, 400);
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
