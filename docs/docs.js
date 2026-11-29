// 3a.js User Guide — Minimal NVIDIA NeMo / pydata-sphinx-theme SPA Engine

const UI = {
  zh: {
    searchPlaceholder: "搜索文档…",
    searchInput: "搜索页面、教程或 6 款游戏…",
    onThisPage: "本页目录",
    footerChangelog: "版本说明",
    footerExamples: "6 款示例游戏",
    prev: "上一页",
    next: "下一页",
    copy: "复制",
    copied: "已复制",
    playInline: "页内开玩",
    playLive: "新窗口 ↗",
    details: "页内开玩",
    fullscreen: "全屏",
    reload: "刷新",
    openNew: "新窗口打开 ↗",
    repo: "源码仓库 ↗",
    tapToRun: "点击加载试玩",
    tapToRunSub: "点击后才加载游戏，打开页面时不占用流量和显存；也可以点上方「新窗口打开 ↗」全屏玩",
    labLoad: "点击加载",
    labLoadSub: "点击后才开始运行并创建 WebGL 上下文，打开页面时不占用显存",
    noResults: "没有找到相关页面。",
    home: "首页",
  },
  en: {
    searchPlaceholder: "Search docs…",
    searchInput: "Search pages, tutorials, or 6 games…",
    onThisPage: "On this page",
    footerChangelog: "Release Notes",
    footerExamples: "6 Game Examples",
    prev: "Previous",
    next: "Next",
    copy: "Copy",
    copied: "Copied",
    playInline: "Play Inline",
    playLive: "New Tab ↗",
    details: "Play Inline",
    fullscreen: "Fullscreen",
    reload: "Reload",
    openNew: "Open Fullscreen ↗",
    repo: "GitHub Repo ↗",
    tapToRun: "Click to load & play",
    tapToRunSub: "The game loads only when you click, so opening this page uses no bandwidth or GPU; or use Open Fullscreen ↗ above",
    labLoad: "Click to load",
    labLoadSub: "Nothing runs until you click, so opening this page does not use the GPU",
    noResults: "No matching pages.",
    home: "Home",
  },
};

// ============================================================================
// 6 Production Games Data
// ============================================================================
const GAMES = [
  {
    id: "tiger",
    pageId: "examples/tiger",
    img: "./docs/media/thumb-tiger.jpg",
    poster: "./docs/media/tiger.jpg",
    liveUrl: "https://www.anxiangsir.com/wukong-tiger-engine/",
    embedUrl: "https://www.anxiangsir.com/wukong-tiger-engine/?quality=low",
    repoUrl: "https://github.com/anxiangsir/wukong-tiger-engine",
    repoPublic: true,
    pkgs: ["3a/core", "3a/3d", "3a/coach"],
    zh: {
      name: "黑神话：悟空 · 虎先锋 (卧虎寺)",
      short: "黑神话：虎先锋 (卧虎寺)",
      summary: "卧虎寺 Boss 战。84.6 万三角地形碰撞、劈立戳三棍势、身外身法分身、小黄龙变身和 G 键见切陪练。",
      intro: "把卧虎寺整个场地和虎先锋连招搬进浏览器。场景碰撞、胶囊体爬坡、三轴根运动缩放、相机防穿墙和 G 键慢放陪练全由 3a.js 接管，游戏仓库只写三棍势、法术和血池渲染。",
      specs: [
        ["场景与碰撞", "846,228 三角 WKC1 meshopt 压缩碰撞 + BVH 射线查询"],
        ["战斗机制", "劈/立/戳三棍势、定身术、身外身法 4 分身、定风珠、小黄龙变身"],
        ["视觉与陪练", "二维流体血池、1.5 万根发丝、G 键快慢刀见切陪练（0.25x 慢放）"],
        ["接入模块", "3a/core（AssetManager, Input）、3a/3d（Animator, CollisionWorld, Stage）、3a/coach"],
      ],
    },
    en: {
      name: "Black Myth: Wukong — Tiger Vanguard",
      short: "Tiger Vanguard",
      summary: "Crouching Tiger Temple boss fight with 846k-tri BVH arena, 3 stances, 4 clones, Yellow Loong form, and Coach [G].",
      intro: "Full browser boss encounter at Crouching Tiger Temple. Collision, capsule stepping, 3-axis root-motion scaling, camera wall pullback, and Link-Time coaching run on 3a.js while the game repo focuses on stances, spells, and the blood pool.",
      specs: [
        ["Arena & BVH", "846,228-triangle WKC1 meshopt collision with zero-alloc BVH raycasts"],
        ["Combat Stack", "3 stances, Immobilize, Pluck of Many (4 AI clones), Wind Tamer, Yellow Loong"],
        ["Visuals & Coach", "2D fluid blood pool, 15k hair strands, Link-Time Coach [G]"],
        ["3a Packages", "3a/core, 3a/3d, 3a/coach"],
      ],
    },
    codeTitle: "wukong-tiger-engine — 3a/3d + 3a/coach",
    code: `import { Animator, CollisionWorld, CapsuleController, OrbitCamera, Stage } from "3a/3d";
import { CoachEngine, CoachOverlay } from "3a/coach";

const world = new CollisionWorld(assets.collisionGeometry, arenaJson);
const player = new Animator(assets.player.gltf, assets.player.anims, "player");
const boss   = new Animator(assets.tiger.gltf, assets.tiger.anims, "tiger");
const cam    = new OrbitCamera(stage.camera, world, occluders, { distance: 7.2, lockDistance: 8.5 });

await Stage.prototype.warmUp.call(stageCtx, { extraObjects: [yellowLoongRoot] });

const coach = new CoachEngine({
  now: () => game.simTime,
  isPlaying: () => game.state === "fight",
  playerHp: () => game.player.hp,
  targetHp: () => game.boss.hp,
  linkTime: true,
  createScript: createTigerScript,
});`,
  },
  {
    id: "yanhu",
    pageId: "examples/yanhu",
    img: "./docs/media/thumb-yanhu.jpg",
    poster: "./docs/media/yanhu.jpg",
    liveUrl: "https://www.anxiangsir.com/wukong-yanhu/",
    embedUrl: "https://www.anxiangsir.com/wukong-yanhu/",
    repoUrl: "https://github.com/anxiangsir/wukong-yanhu",
    repoPublic: true,
    pkgs: ["3a/core", "3a/3d", "3a/coach"],
    zh: {
      name: "黑神话：悟空 · 寅虎 (如意画轴)",
      short: "黑神话：寅虎 (如意画轴)",
      summary: "如意画轴打铁铺 Boss 战。104 条骨骼蒙太奇、化风瞬移斩、格挡反击、赤潮变身与 T 键林克时间指引。",
      intro: "在六丁六甲村打铁铺和寅虎对招。用 3a/3d 的蒙太奇变速窗口和事件轨道还原化风隐身瞬移与大刀格挡，配合 Stage.warmUp 消除首帧着色器卡顿。",
      specs: [
        ["动作规模", "104 条原版骨骼蒙太奇，含变速曲线与窗口通知"],
        ["战斗机制", "化风隐身瞬移斩、铁刀格挡反击、赤潮变身、多段抓投"],
        ["画面与流畅度", "RVT 地面材质混合、Stage.warmUp 异步着色器预热、T 键林克时间陪练"],
        ["接入模块", "3a/core、3a/3d（Animator, PlayerLocomotion, Stage）、3a/coach"],
      ],
    },
    en: {
      name: "Black Myth: Wukong — Yin Tiger",
      short: "Yin Tiger",
      summary: "Painted Realm blacksmith fight with 104 skeletal montages, leaf-vanish teleports, iron parries, and Coach [T].",
      intro: "Duel against Yin Tiger in the Painted Realm forge. Built with 3a/3d montage speed curves, UE5 grounded locomotion, async shader warmup, and Link-Time dodge/parry coaching.",
      specs: [
        ["Animations", "104 skeletal montages with playRate windows and event notifies"],
        ["Combat Stack", "Leaf-vanish teleports, greatsword guard/parry, Red Tides form"],
        ["Rendering & Coach", "RVT terrain blending, Stage.warmUp precompile, Link-Time Coach [T]"],
        ["3a Packages", "3a/core, 3a/3d, 3a/coach"],
      ],
    },
    codeTitle: "wukong-yanhu — Montage + Locomotion + Coach",
    code: `import { Animator, PlayerLocomotion, CollisionWorld } from "3a/3d";
import { CoachEngine, CoachOverlay } from "3a/coach";

const loco = new PlayerLocomotion(locoExtra, movementData, 0.3);
const yanhu = new Animator(files.bossGlb, files.bossAnims, "yanhu");

// Play montage section with 3-axis root motion scaling
yanhu.play("AM_Hu_WindTeleportSlash", { fade: 0.12, rootMotion: true });
const delta = yanhu.update(dt, scratchVec4); // zero Vector3.clone() per frame`,
  },
  {
    id: "gotham",
    pageId: "examples/gotham",
    img: "./docs/media/thumb-gotham.jpg",
    poster: "./docs/media/gotham.jpg",
    liveUrl: "https://www.anxiangsir.com/lego-batman-gotham/",
    embedUrl: "https://www.anxiangsir.com/lego-batman-gotham/",
    repoUrl: "https://github.com/anxiangsir/lego-batman-gotham",
    pkgs: ["3a/core", "3a/3d", "3a/hud"],
    zh: {
      name: "LEGO 开放世界",
      short: "LEGO 开放世界",
      summary: "1280m × 1280m 乐高城市宏大街区。128m 流式分块、OBB 建筑碰撞、582 个钩爪点滑翔跑酷、8 角色秒切与陆空多载具驾驶。",
      intro: "直接跑在浏览器里的 1280 米见方乐高开放世界街区。v0.5.0 新增的大世界流式加载（ChunkStreamer）、旋转建筑碰撞（ObbSpatialGrid）、钩爪滑翔跑酷（GrappleGliderController）和一键陆空载具驾驶（MountController）就是从这个实战里沉淀出来的。",
      specs: [
        ["开放世界规模", "1280m × 1280m 乐高城市宏大街区，128m 流式分块，182,859 实例 / 3,540 个模型"],
        ["移动与跑酷", "OBB 贴墙滑行、二段跳、蹬墙跳、自动翻墙（Mantle）、582 个钩爪点与斗篷滑翔"],
        ["角色与载具", "Tab / 1~8 秒切 8 位主角（含 ACL 骨骼动作），F 键无缝驾驶陆地载具、摩托与飞行器"],
        ["接入模块", "3a/core、3a/3d（ChunkStreamer, ObbSpatialGrid, OpenWorldTraversal, MountController, SkeletonRigTools）、3a/hud、3a/qa"],
      ],
    },
    en: {
      name: "LEGO Open World",
      short: "LEGO Open World",
      summary: "1280m × 1280m LEGO city with 128m streamed chunks, OBB collisions, 582 grapple points, 8 heroes, and land/air vehicles.",
      intro: "A 1280m × 1280m streamed LEGO open-world city running directly in WebGL. Drives 3a.js v0.5.0's ChunkStreamer, ObbSpatialGrid, GrappleGliderController, MountController, CharacterSwitcher, and 3a/qa physics health checks.",
      specs: [
        ["World Scale", "1280m × 1280m LEGO city block, 128m streamed chunks, 182,859 scene instances"],
        ["Traversal", "2D OBB wall-slide, double jump, wall jump, auto-mantle, 582 grapple points, cape glide"],
        ["Heroes & Vehicles", "8 instant-swap playable heroes (ACL clips) + drivable cars, bikes & VTOL aircraft"],
        ["3a Packages", "3a/core, 3a/3d (streaming + traversal + mount), 3a/hud, 3a/qa"],
      ],
    },
    codeTitle: "LEGO Open World — Traversal, Mount & QA (v0.5.0)",
    code: `import {
  ChunkStreamer, ObbSpatialGrid, GrappleGliderController,
  MountController, CharacterSwitcher,
} from "3a/3d";

const chunks = new ChunkStreamer({ loadChunk, maxLoaded: 16, frameBudgetMs: 4 });
const obb = new ObbSpatialGrid({ cellSize: 32 });
const traversal = new GrappleGliderController({ obb, grapplePoints, levelGlidePitch: 0.28 });
const mount = new MountController({ vehicles: [batmobile2022, batmobile1989] });

// Per-frame: stream nearby city blocks and switch smoothly between parkour & driving
chunks.update(player.x, player.z);
mount.isMounted ? mount.update(dt, input) : traversal.update(dt, input);`,
  },
  {
    id: "fh5",
    pageId: "examples/fh5",
    img: "./docs/media/thumb-fh5.jpg",
    poster: "./docs/media/fh5.jpg",
    liveUrl: "https://www.anxiangsir.com/wilderness-rally/",
    embedUrl: "https://www.anxiangsir.com/wilderness-rally/",
    repoUrl: "https://github.com/anxiangsir/wilderness-rally",
    pkgs: ["3a/core", "3a/vehicle", "3a/hud"],
    zh: {
      name: "荒野大飞车",
      short: "荒野大飞车",
      summary: "荒野沙漠越野竞速。864 块高度图、四轮悬挂与 81 点扭矩曲线、AI 赛手超车、多转速声浪与地形小地图。",
      intro: "把真实物理参数表和越野赛道放进网页。3a/vehicle 负责四轮弹簧阻尼、五类地表摩擦、AI 赛手走线、刹车引导线和声浪合成，3a/hud 提供坡度着色小地图、AR 路标和转速表。",
      specs: [
        ["地形与赛道", "864 块 Float32 高度图、Route 1151 赛道样条、655 处场景陈设"],
        ["车辆物理", "81 点扭矩曲线、变速箱齿比、AWD/LSD 差速器、5 类地表摩擦圆"],
        ["赛事与表现", "AI 赛手超车、技术分连击、GTAO + Filmic LUT、多转速引擎声浪"],
        ["接入模块", "3a/core、3a/vehicle（VehicleWorld, VehiclePhysics, EngineAudio）、3a/hud（TerrainMinimap, AnalogTachometer）"],
      ],
    },
    en: {
      name: "Wilderness Rally",
      short: "Wilderness Rally",
      summary: "864 Float32 heightmap tiles, 4-wheel torque & slip physics, AI racers, multi-RPM synth audio, and terrain minimap.",
      intro: "Off-road wilderness rally race powered by 3a/vehicle and 3a/hud. Combines real torque/gear tables, 4-wheel spring-damper suspension, multi-surface tire slip, AI lookahead steering, and hillshaded minimap HUD.",
      specs: [
        ["Terrain & Route", "864 GeoChunk0 Float32 heightmap tiles, Route 1151 spline, 655 scene props"],
        ["Vehicle Physics", "81-point RPM torque, gear ratios, AWD/LSD, 5 surface friction profiles"],
        ["Race & Audio", "AI racers, skill chain multiplier, GTAO + Filmic LUT, EngineAudio synth"],
        ["3a Packages", "3a/core, 3a/vehicle, 3a/hud"],
      ],
    },
    codeTitle: "Wilderness Rally — VehicleWorld + 3a/hud",
    code: `import { AssetManager } from "3a/core";
import { VehicleWorld } from "3a/vehicle";
import { TerrainMinimap, AnalogTachometer } from "3a/hud";

const files = await new AssetManager({ concurrency: 6 }).loadManifest(BAJA_MANIFEST);
const world = new VehicleWorld(document.getElementById("viewport"), {
  fh5Db: files.physicsDb,
  audioDb: files.audioDb,
  onHudUpdate: (s) => { minimap.draw(s); tacho.draw(s.rpm, s.gear, s.kmh); },
});

world.loadTrack(files.trackBaja, { heightmapFloat32: files.heightmap });
world.start();`,
  },
  {
    id: "silksong",
    pageId: "examples/silksong",
    img: "./docs/media/thumb-silksong.jpg",
    poster: "./docs/media/silksong.jpg",
    liveUrl: "https://www.anxiangsir.com/silksong-beastfly-rebuild/",
    embedUrl: "https://www.anxiangsir.com/silksong-beastfly-rebuild/",
    repoUrl: "https://github.com/anxiangsir/silksong-beastfly-rebuild",
    repoPublic: true,
    pkgs: ["3a/2d", "3a/coach"],
    zh: {
      name: "空洞骑士：丝之歌",
      short: "空洞骑士：丝之歌",
      summary: "2D 动作 Boss 重制。直接解释执行 PlayMaker 状态图，带 Shuriken 视差粒子、SSPK 流式图集和 2D 节奏陪练。",
      intro: "不用重写 Boss AI 代码：直接把导出的 PlayMaker 状态机 JSON 交给 3a/2d 的 Fsm2D 解释运行，游戏层只注册少量自定义动作、接上粒子与 2D 陪练轨道。",
      specs: [
        ["AI 驱动", "直接解释执行 PlayMakerFSM 状态图（兽蝇、末代裁决者等 Boss）"],
        ["特效与资源", "Shuriken Z 轴视差粒子发射器、SSPK 二进制流式资源包解包"],
        ["操控与陪练", "2D 平台控制器、临界阻尼相机锁区、CoachCanvas2D 节奏提示轨道"],
        ["接入模块", "3a.2d.js、3a.2d.kit.js、3a.2d.particles.js、3a.coach2d.js"],
      ],
    },
    en: {
      name: "Hollow Knight: Silksong — Bosses",
      short: "Silksong",
      summary: "Data-driven PlayMakerFSM boss encounters with Shuriken 2D parallax particles, SSPK streaming, and CoachCanvas2D.",
      intro: "Runs exported PlayMakerFSM JSON state graphs directly on Canvas 2D. Custom boss abilities plug in via Fsm2D.action(...) without modifying engine code.",
      specs: [
        ["FSM Runtime", "PlayMakerFSM JSON interpreter (Savage Beastfly, Last Judge, Lace)"],
        ["VFX & Assets", "Shuriken Z-parallax 2D particles and SSPK binary pack streaming"],
        ["Camera & Coach", "smoothDamp lock areas and CoachCanvas2D rhythm lane"],
        ["3a Bundles", "3a.2d.js, 3a.2d.kit.js, 3a.2d.particles.js, 3a.coach2d.js"],
      ],
    },
    codeTitle: "silksong-beastfly-rebuild — Fsm2D + CoachCanvas2D",
    code: `const { Fsm2D, Kit2D, Particles2D, Coach } = window.ThreeA;

// Register host-specific PlayMaker action
Fsm2D.action("ControlNeedolin", {
  enter(a) { playNeedolinChord(a.go); a.finish(); },
});

const rt = Fsm2D.create(bossSceneJson, { api: gameApi });
rt.load();`,
  },
  {
    id: "pvz",
    pageId: "examples/pvz",
    img: "./docs/media/thumb-pvz.jpg",
    poster: "./docs/media/pvz.jpg",
    liveUrl: "https://www.anxiangsir.com/pvz-hybrid-edition/",
    embedUrl: "https://www.anxiangsir.com/pvz-hybrid-edition/",
    repoUrl: "https://github.com/anxiangsir/pvz-hybrid-edition",
    pkgs: ["3a/core", "3a/2d"],
    zh: {
      name: "植物大战僵尸杂交版",
      short: "植物大战僵尸杂交版",
      summary: "杂交版 v3.20.1 的浏览器复刻：抽奖盒子开出 326 种杂交植物，对战 60 种僵尸，附图鉴与铲子，规则和数值逆向自游戏 exe。",
      intro: "用 3a/2d 的 ReanimPlayer 按需加载并驱动游戏自带的 400 套 .reanim.compiled 骨骼动画，模拟和游戏一样按 100 Hz 运行。僵尸伤害链、钱币、小推车和粒子按原版《植物大战僵尸》的逻辑移植；杂交版的规则、僵尸技能和 48 种经典杂交植物从游戏 exe 逆向，其余植物由原版机制组件按图鉴数值组合。全部浏览器验证都通过 3a/core 的 DebugBridge 脚本化执行。",
      specs: [
        ["骨骼动画", "ReanimPlayer 按需加载 400 套 .reanim.compiled，支持轨道隐藏与破损贴图替换"],
        ["玩法还原", "16 个抽奖盒子卡槽、326 种杂交植物、60 种僵尸，每轮 20 波"],
        ["还原依据", "规则与数值逆向自游戏 exe 并标注地址；粒子、钱币、小推车、图鉴、铲子照游戏实现"],
        ["接入模块", "3a/core（EventBus、DebugBridge、Input）、3a/2d（ReanimPlayer、ClipVoice）"],
      ],
    },
    en: {
      name: "PvZ — Hybrid Edition",
      short: "PvZ: Hybrid",
      summary: "Browser rebuild of PvZ Hybrid Edition v3.20.1: lottery boxes open into 326 hybrid plants against 60 zombie types, with the almanac and shovel; rules and numbers traced from the game exe.",
      intro: "Loads the game's 400 .reanim.compiled rigs on demand through 3a/2d's ReanimPlayer and simulates at the game's 100 Hz. The zombie damage chain, coins, lawn mowers and particles are ports of the original Plants vs. Zombies logic; the Hybrid rules, zombie skills and 48 classic hybrid plants are traced from the game exe, and the remaining plants run on original-mechanics components driven by almanac numbers. Every browser check is scripted through 3a/core's DebugBridge.",
      specs: [
        ["Animation", "ReanimPlayer with 400 on-demand .reanim.compiled rigs, setHidden, overrideImage"],
        ["Gameplay", "16 lottery-box packets, 326 hybrid plants, 60 zombie types, 20 waves per round"],
        ["Fidelity", "Rules and numbers traced from the game exe with addresses; particles, coins, mowers, almanac and shovel rebuilt from the game"],
        ["3a Packages", "3a/core (EventBus, DebugBridge, Input), 3a/2d (ReanimPlayer, ClipVoice)"],
      ],
    },
    codeTitle: "pvz-hybrid-edition — ReanimPlayer + DebugBridge",
    code: `import { DebugBridge } from "3a/core";
import { ReanimPlayer } from "3a/2d";

// One of the game's 400 rigs, fetched on demand with the images it draws
await store.ensureReanim("Zombie_gargantuar");
const garg = new ReanimPlayer(store, "Zombie_gargantuar", {});
garg.play("anim_walk", { loop: true });
garg.overrideImage("Zombie_gargantua_body1", "IMAGE_REANIM_ZOMBIE_GARGANTUAR_BODY1_2"); // damage stage
garg.update(1 / 100); // the game simulates at 100 Hz
garg.draw(ctx, x, y);

// Every browser check drives the game through the bridge
new DebugBridge({ aliases: ["__PVZ_DEBUG__"] })
  .extend({ step: (n) => { for (let i = 0; i < n; i++) game.tick(); } })
  .install();`,
  },
];

// ============================================================================
// Tutorial categories: single source for the sidebar, the Tutorials overview page, breadcrumbs and search
// ============================================================================
const TUTORIAL_CATEGORIES = [
  {
    id: "gameplay",
    label: { zh: "玩法与 AI", en: "Gameplay & AI" },
    desc: {
      zh: "从零搭一个能玩的游戏：3D 动作战斗、越野车、2D Boss 状态机，以及不偷看按键的读指令 AI。",
      en: "Build playable games from scratch: 3D action combat, offroad racing, a 2D FSM boss, and a command-reading AI that never peeks at inputs.",
    },
    items: [
      {
        id: "tutorials/combat-3d",
        label: { zh: "3D 动作战斗 + 陪练", en: "3D Action Combat" },
        kicker: "LIVE SANDBOX",
        title: { zh: "3D 动作战斗与陪练", en: "3D Action Combat & Coach" },
        desc: {
          zh: "用 3a/3d + 3a/coach 搭建含 BVH 碰撞、锁定视角、连招和 G 键慢放陪练的 3D 决斗场。",
          en: "Build a 3D duel arena with BVH collisions, lock-on camera, combos, and Link-Time coaching.",
        },
      },
      {
        id: "tutorials/vehicle-3d",
        label: { zh: "3D 越野车辆", en: "3D Offroad Vehicle" },
        kicker: "LIVE SANDBOX",
        title: { zh: "3D 四轮越野竞速", en: "3D Offroad Vehicle Racing" },
        desc: {
          zh: "用 3a/vehicle 生成沙地/涉水/碎石多地表赛道，体验四轮滑移、漂移和 AI 赛手。",
          en: "Create a multi-surface desert circuit with 4-wheel slip physics, drift handbrake, and AI racers.",
        },
      },
      {
        id: "tutorials/boss-2d",
        label: { zh: "2D 状态机与骨骼", en: "2D FSM & Reanim" },
        kicker: "LIVE SANDBOX",
        title: { zh: "2D 状态机 Boss 与骨骼", en: "2D PlayMaker FSM & Reanim" },
        desc: {
          zh: "用 Fsm2D 注册自定义 Boss 招式状态，并接入 CoachCanvas2D 节奏提示。",
          en: "Register custom PlayMaker actions on ThreeA.Fsm2D and render rhythm lanes with CoachCanvas2D.",
        },
      },
      {
        id: "tutorials/command-reading-ai",
        label: { zh: "纯代码读指令与博弈反制 AI", en: "Pure-Code Command-Reading AI" },
        kicker: "PURE-CODE AI ARENA",
        title: { zh: "纯代码读玩家指令与反制 AI（零神经网络）", en: "Pure-Code Command-Reading & Counter AI" },
        desc: {
          zh: "拆解搓招 DFA、m 阶滑动窗口马尔可夫链、路径签名流式 DTW 意图识别，以及衰减 N-Gram 前缀树 + MCTS/RHEA 博弈搜索。",
          en: "DFA motion parser, sliding-window Markov chains, Path-Signature streaming DTW, and decaying N-gram Trie + MCTS/RHEA.",
        },
      },
    ],
  },
  {
    id: "rendering",
    label: { zh: "渲染与特效", en: "Rendering & VFX" },
    desc: {
      zh: "动作游戏常用的实时画面效果：血池与血迹、战斗特效、电影级光影与 3D LUT、底层 WebGL2 图形学实验室，以及 2025–2026 年新图形学算法（光追、GI、体积、毛发、流体与软体）的实现。",
      en: "Real-time visuals for action games: blood pools and decals, combat VFX, cinematic lighting and 3D LUTs, a raw WebGL2 graphics lab, and 2025–2026 graphics algorithms (ray tracing, GI, volumes, hair, fluids and soft bodies).",
    },
    items: [
      {
        id: "tutorials/blood-pool",
        label: { zh: "血池与血液图形学", en: "Blood Pool & Decals" },
        kicker: "GRAPHICS + LIVE SANDBOX",
        title: { zh: "互动血池与血液图形学（虎先锋同款）", en: "Interactive Blood Pool & Decals" },
        desc: {
          zh: "拆解有限体积浅水波、鲜血拉普拉斯扩散、防前景光晕折射、干地延迟贴花与绑定空间贴身血迹及 3a/3d 接口。",
          en: "Shallow-water wave solver, fresh-blood diffusion, depth-checked refraction, deferred floor stains, bind-space body blood, and full 3a/3d API.",
        },
      },
      {
        id: "tutorials/fx-lab",
        label: { zh: "3A 战斗特效（刀光/雷电/水波）", en: "3A Combat VFX Arena" },
        kicker: "3A VFX ARENA",
        title: { zh: "3A 战斗特效：水波池、烈焰刀光与分形天雷", en: "3A Combat VFX: Ripple Pool, Flame Ribbon & Lightning" },
        desc: {
          zh: "点击水面激起二维波动方程涟漪，一键触发烈焰刀光、分支分形天雷、熔岩溶解、冲击波与顿帧震屏。",
          en: "Interactive 2D shallow-water ripple pool, HDR flame BladeRibbon, fractal lightning bolts, ember dissolve & hitstop.",
        },
      },
      {
        id: "tutorials/post-lut",
        label: { zh: "3A 电影光影与 3D LUT", en: "3A God Rays & 3D LUT" },
        kicker: "3A LIGHTING LAB",
        title: { zh: "3A 电影光影圣殿：体积神光、湿石倒影与 3D LUT", en: "3A Cinematic Sanctuary: God Rays, Wet Stone & 3D LUT" },
        desc: {
          zh: "体积丁达尔光束、噪声雨洼湿石镜面反射、悬浮空气尘埃、GTAO、HDR Bloom 与 4 套 3D LUT 氛围。",
          en: "Volumetric God Rays, noise-shaped rain puddles, floating dust motes, GTAO, HDR Bloom & 4 LUT moods.",
        },
      },
      {
        id: "tutorials/classical-gfx",
        label: { zh: "底层 WebGL2 燃烧/LBM/光追烘焙", en: "Raw WebGL2 Fire-X / LBM / Baker" },
        kicker: "RAW WEBGL2 MRT & RAY TRACING",
        title: { zh: "底层 WebGL2 传统图形学：Fire-X 燃烧灭火、LBM、MPM 沙土与光追烘焙", en: "Raw WebGL2 Classical Graphics: Fire-X, LBM, MPM, GRT & Baker" },
        desc: {
          zh: "纯传统图形学：双浮点 MRT 化学计量燃烧与喷水灭火、D2Q9 自由表面 LBM、干湿沙土 MPM、无散 3DGS 光追、UV1 路径追踪烘焙、SVGF 与 SSS。",
          en: "Stoichiometric Fire-X suppression, D2Q9 Free-Surface LBM, Drucker-Prager MPM sand/mud, Div-Free 3DGS ray tracing, UV1 baker, SVGF & SSS.",
        },
      },
      {
        id: "tutorials/paper-graphics",
        label: { zh: "2025–2026 图形学算法实战", en: "2025–2026 Graphics Algorithms" },
        kicker: "21 ALGORITHMS + 11 LIVE LABS",
        title: { zh: "2025–2026 图形学算法实战：ReSTIR、DDGI、体积、毛发、流体与软体", en: "2025–2026 Graphics Algorithms: ReSTIR, DDGI, Volumes, Hair, Fluids & Soft Bodies" },
        desc: {
          zh: "21 项 2025–2026 年图形学算法在 3a.js 里的 WebGL2 / CPU 实现：用法、出处引用、和基线在同等预算下的实测对比（包括没赢的地方），以及 11 个按需加载的实验页。",
          en: "WebGL2 / CPU implementations of 21 graphics algorithms from 2025–2026 in 3a.js: usage, source citations, measured comparisons against baselines at equal budget (including where they lose), and 11 on-demand labs.",
        },
      },
    ],
  },
  {
    id: "physics",
    label: { zh: "物理与模拟", en: "Physics & Simulation" },
    desc: {
      zh: "刚体、布料、流体与碎裂：大质量比下不塌、零穿模、大步长流体不炸。",
      en: "Rigid bodies, cloth, fluids and fracture: stable at high mass ratios, zero penetration, large-step fluids.",
    },
    items: [
      {
        id: "tutorials/nextgen-physics",
        label: { zh: "越级物理内核（AVBD/OGC/破碎）", en: "Next-Gen Physics (AVBD/OGC)" },
        kicker: "AVBD + OGC + SSFR + 3DGS",
        title: { zh: "越级物理与几何内核：1000:1 锁链、零穿模披风与 Voronoi 实时碎柱", en: "Next-Gen Physics: AVBD 1000:1, OGC Cloth, Voronoi & SSFR" },
        desc: {
          zh: "五大实时试验场：AVBD 6×6 刚体锁链、VBD+OGC+Anderson 零穿模披风、ST-FLIP+SSFR 折射水浪、GJK/EPA 碎柱布娃娃与 EWA 3DGS。",
          en: "Five live arenas: AVBD 1000:1 chains/stacks, zero-penetration OGC cape, ST-FLIP+SSFR waves, Voronoi fracture/ragdoll & EWA 3DGS.",
        },
      },
    ],
  },
  {
    id: "pipeline",
    label: { zh: "资源与管线", en: "Assets & Pipeline" },
    desc: {
      zh: "离线压缩与浏览器端零拷贝解包，让大场景在网页里快速加载。",
      en: "Offline compression and zero-copy browser decoding so large scenes load fast on the web.",
    },
    items: [
      {
        id: "tutorials/compression",
        label: { zh: "资产压缩与流式解包管线", en: "Asset Compression & Streaming" },
        kicker: "3A/OPTIMIZE + LIVE LAB",
        title: { zh: "资产压缩与零拷贝流式解包（3a/optimize）", en: "Asset Compression & Zero-Copy Streaming" },
        desc: {
          zh: "拆解相机纹素密度预算 WebP、WKC1 无损碰撞、3AGP 零拷贝几何包、SSPK 2D 流式合包与 .gz 透明解压。",
          en: "Screen-texel WebP budget, lossless WKC1 collision, zero-copy 3AGP geometry packs, SSPK streaming & gzip.",
        },
      },
    ],
  },
  {
    id: "fable",
    label: { zh: "Fable 5.2 作品借鉴", en: "From Fable 5.2 Works" },
    desc: {
      zh: "从 88 个 Claude Fable 5.2 开源作品里挑出的引擎技术：IK 与步态、流场导航、区块 WFC、过场导演、风格化后处理、动态分辨率、程序化音频、交通与飞行。",
      en: "Engine techniques picked from 88 open-source Claude Fable 5.2 works: IK and gaits, flow-field navigation, chunked WFC, a cutscene director, stylized post, dynamic resolution, procedural audio, traffic and flight.",
    },
    items: [
      {
        id: "tutorials/fable-techniques",
        label: { zh: "Fable 5.2 作品引擎技术移植", en: "Techniques from Fable 5.2" },
        kicker: "17 MODULES + STYLIZE LAB",
        title: { zh: "Fable 5.2 作品引擎技术移植", en: "Engine Techniques from Fable 5.2 Works" },
        desc: {
          zh: "MIT 作品移植代码并署名，无许可、copyleft 和非商用作品只借思路独立实现。全部按需启用，附测试和风格化后处理实验页。",
          en: "Code ported with attribution from MIT works; ideas reimplemented independently from unlicensed, copyleft and non-commercial ones. All opt-in, with tests and a stylized-post lab.",
        },
      },
    ],
  },
];
const TUTORIAL_CATEGORY_OF = new Map(TUTORIAL_CATEGORIES.flatMap((cat) => cat.items.map((t) => [t.id, cat])));

// ============================================================================
// Sidebar Navigation Tree (Clean NVIDIA NeMo Structure)
// ============================================================================
const NAV_SECTIONS = [
  {
    caption: { zh: "3a.js Framework", en: "3a.js Framework" },
    items: [
      { id: "overview", label: { zh: "总览 (Overview)", en: "Overview" } },
    ],
  },
  {
    caption: { zh: "Releases", en: "Releases" },
    items: [
      { id: "releases/versions", label: { zh: "组件版本", en: "Component Versions" } },
      { id: "releases/changelog", label: { zh: "版本说明", en: "Release Notes" } },
      { id: "releases/known-issues", label: { zh: "已知问题", en: "Known Issues" } },
    ],
  },
  {
    caption: { zh: "Getting Started", en: "Getting Started" },
    items: [
      { id: "getting-started/quickstart", label: { zh: "安装与快速上手", en: "Installation & Quickstart" } },
      { id: "getting-started/cli", label: { zh: "CLI 与静态部署", en: "CLI & Deployment" } },
      { id: "getting-started/debugging", label: { zh: "浏览器调试", en: "Debugging" } },
    ],
  },
  {
    caption: { zh: "Examples", en: "Examples" },
    items: [
      { id: "examples", label: { zh: "6 款实战游戏", en: "All 6 Games" } },
      ...GAMES.map((g) => ({
        id: g.pageId,
        label: { zh: g.zh.short, en: g.en.short },
      })),
    ],
  },
  {
    caption: { zh: "Tutorials", en: "Tutorials" },
    items: [
      { id: "tutorials/index", label: { zh: "教程总览", en: "Tutorials Overview" } },
      // One collapsible group per category; the group containing the current page opens automatically.
      ...TUTORIAL_CATEGORIES.map((cat) => ({
        id: `tutorials/index#${cat.id}`,
        groupOnly: true,
        label: cat.label,
        children: cat.items.map(({ id, label }) => ({ id, label })),
      })),
    ],
  },
];

// ============================================================================
// HTML Helpers
// ============================================================================
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function codeBlock(title, code, lang) {
  return `<div class="code-block">
    <div class="code-head">
      <span>${esc(title)}</span>
      <button class="copy-btn" data-copy type="button">${UI[lang].copy}</button>
    </div>
    <pre><code>${esc(code)}</code></pre>
  </div>`;
}

function renderGameCards(lang, { hubMode = false } = {}) {
  const t = UI[lang];
  return `<div class="game-grid">
    ${GAMES.map((g) => {
      const info = g[lang];
      const thumbAttrs = hubMode
        ? `href="#/examples" data-hub-select="${g.id}" data-hub-scroll="1"`
        : `href="#/${g.pageId}"`;
      const playBtn = hubMode
        ? `<button class="btn-primary" type="button" data-hub-select="${g.id}" data-hub-scroll="1" data-hub-play="1">${t.playInline}</button>`
        : `<a class="btn-primary" href="#/${g.pageId}">${t.playInline}</a>`;
      return `<div class="game-card">
        <a class="game-thumb-link" ${thumbAttrs}>
          <img src="${g.img}" alt="${esc(info.name)}" width="800" height="450" decoding="async">
        </a>
        <div class="game-card-body">
          <div class="pill-row">${g.pkgs.map((p) => `<span class="pill">${p}</span>`).join("")}</div>
          <h3 class="game-card-title"><a href="#/${g.pageId}">${esc(info.name)}</a></h3>
          <p class="game-card-desc">${esc(info.summary)}</p>
          <div class="card-actions">
            ${playBtn}
            <a class="btn-secondary" href="${g.liveUrl}" target="_blank" rel="noopener">${t.playLive}</a>
          </div>
        </div>
      </div>`;
    }).join("")}
  </div>`;
}

// Click-to-load game viewport: the iframe stays empty until the poster is clicked (the caller sets the screenshot
// as the viewport background), so opening a page never starts a game.
function renderViewportBody(embedUrl, title, lang, { idAttr = "" } = {}) {
  const t = UI[lang];
  const idPart = idAttr ? ` id="${idAttr}"` : "";
  return `<iframe${idPart} data-src="${embedUrl}" title="${esc(title)}" allow="fullscreen; pointer-lock; autoplay" style="display:none"></iframe>
      <button class="viewport-poster" type="button" data-launch-frame>
        <span class="viewport-play-pill">▶ ${esc(t.tapToRun)}</span>
        <span class="viewport-play-sub">${esc(t.tapToRunSub)}</span>
      </button>`;
}

function renderEmbeddedGameHub(lang, initialId = GAMES[0].id) {
  const t = UI[lang];
  const cur = GAMES.find((g) => g.id === initialId) || GAMES[0];
  const info = cur[lang];
  return `<div class="media-stage" id="embedded-game-hub">
    <div class="stage-tabs" role="tablist">
      ${GAMES.map((g) => `<button class="stage-tab ${g.id === cur.id ? "active" : ""}" type="button" data-hub-select="${g.id}">${esc(g[lang].short)}</button>`).join("")}
    </div>
    <div class="media-bar">
      <span class="media-bar-title"><span class="dot"></span><span id="hub-title">${esc(info.name)}</span></span>
      <div class="media-bar-actions">
        <button class="btn-secondary" data-reload-frame type="button">${t.reload}</button>
        <button class="btn-secondary" data-fullscreen-frame type="button">${t.fullscreen}</button>
        <a class="btn-primary" id="hub-live" href="${cur.liveUrl}" target="_blank" rel="noopener">${t.openNew}</a>
        <a class="btn-secondary" id="hub-repo" href="${cur.repoUrl}" target="_blank" rel="noopener"${cur.repoPublic ? "" : ' style="display:none"'}>${t.repo}</a>
      </div>
    </div>
    <div class="media-viewport" id="hub-viewport" style="background:#0d0f12 url('${cur.poster}') center/cover no-repeat">
      ${renderViewportBody(cur.embedUrl, info.name, lang, { idAttr: "hub-frame" })}
    </div>
  </div>`;
}

// Click-to-load sandbox: nothing runs until the poster is clicked; reload / fullscreen also load it.
// The poster is a screenshot of the page at docs/media/labs/<example file name>.webp.
function renderSandbox(url, title, lang) {
  const t = UI[lang];
  const frameUrl = `${url}${url.includes("?") ? "&" : "?"}lang=${lang}`;
  const poster = `./docs/media/labs/${url.split("/").pop().replace(/\.html$/, "")}.webp`;
  return `<div class="media-stage">
    <div class="media-bar">
      <span class="media-bar-title"><span class="dot"></span>${esc(title)}</span>
      <div class="media-bar-actions">
        <button class="btn-secondary" data-reload-frame type="button">${t.reload}</button>
        <button class="btn-secondary" data-fullscreen-frame type="button">${t.fullscreen}</button>
        <a class="btn-primary" href="${frameUrl}" target="_blank" rel="noopener">${t.openNew}</a>
      </div>
    </div>
    <div class="media-viewport" style="background:#0d0f12 url('${poster}') center/cover no-repeat">
      <iframe data-src="${frameUrl}" title="${esc(title)}" allow="fullscreen; pointer-lock; autoplay" style="display:none"></iframe>
      <button class="viewport-poster" type="button" data-launch-frame>
        <span class="viewport-play-pill">▶ ${esc(t.labLoad)}</span>
        <span class="viewport-play-sub">${esc(t.labLoadSub)}</span>
      </button>
    </div>
  </div>`;
}

// ============================================================================
// Page Definitions
// ============================================================================
function buildPages() {
  const pages = {
    overview: {
      group: { zh: "3a.js Framework", en: "3a.js Framework" },
      title: { zh: "总览", en: "Overview" },
      keywords: "overview architecture 3a.js runtime core coach hud 3d vehicle 2d games",
      render(lang) {
        if (lang === "zh") {
          return `
            <h1>3a.js 总览</h1>
            <p class="lead"><code>3a.js</code> 是一个面向浏览器游戏的零打包运行时库。Three.js 和 Canvas 2D 负责把画面画出来，<code>3a.js</code> 负责把 3D 动作战斗、开放世界跑酷、四轮越野物理、2D 状态机、通用 HUD 和出招陪练跑稳。</p>

            <div class="admonition">
              <div class="admonition-title">v0.5.0 最新动态</div>
              <p>已发布 <strong>v0.5.0</strong>：新增开放世界钩爪滑翔与载具切换、ARPG 通用插件、<code>3a/hud</code> 通用界面组件、<code>CoachPlanner</code>、2D 平台/分路网格组件，以及开箱即用的 <code>3a</code> 命令行工具。查看 <a href="#/releases/changelog">版本说明</a> 或 <a href="#/releases/versions">组件版本表</a>。</p>
            </div>

            <h2 id="what-3a-does">核心设计</h2>
            <p>引擎只做可复用的运行时能力，不绑定任何具体游戏的美术资源或页面壳子。每个游戏在自己仓库里通过原生 <code>&lt;script type="importmap"&gt;</code> 按需引入：</p>
            <dl class="simple">
              <dt><code>3a/core</code></dt>
              <dd>跨 3D / 2D 通用的基础层：6 路并发自动重试 + <code>.gz</code> 透明解压资源加载器、键鼠触屏输入、事件总线、时间缩放栈和调试桥。</dd>
              <dt><code>3a/3d</code></dt>
              <dd>3D 动作与开放世界层：骨骼蒙太奇与三轴根运动缩放、零分配 BVH 碰撞与胶囊体、大世界流式分块与 OBB 墙体、钩爪滑翔与骑乘、后处理（GTAO / HDR / LUT）。</dd>
              <dt><code>3a/vehicle</code></dt>
              <dd>四轮越野物理与竞速层：81 点扭矩曲线、独立悬挂与五类地表滑移、AI 赛手、动态走线和多转速引擎声浪合成。</dd>
              <dt><code>3a/2d</code></dt>
              <dd>2D 状态机与动画层：PlayMaker 状态机解释器、原版 <code>.reanim.compiled</code> 骨骼插值、视差粒子、平台控制器与分路网格战斗。</dd>
              <dt><code>3a/coach</code> &amp; <code>3a/hud</code></dt>
              <dd>连招节奏陪练（前摇自动慢放、3D DOM / 2D Canvas 双渲染器）与通用 HUD（坡度小地图、AR 路标、转速表、暂停菜单）。</dd>
            </dl>

            <h2 id="six-games">6 款实战游戏（点开即可页内试玩）</h2>
            <p>下面这 6 款完整网页游戏全部基于 <code>3a.js</code> 构建，点击任意卡片或「页内开玩」即可直接内嵌到网页里试玩：</p>
            ${renderGameCards("zh")}

            <h2 id="next-steps">从哪里开始</h2>
            <div class="card-grid">
              <a class="simple-card" href="#/getting-started/quickstart">
                <div class="simple-card-kicker">GETTING STARTED</div>
                <div class="simple-card-title">安装与快速上手</div>
                <div class="simple-card-desc">3 分钟配好 importmap，用 20 行代码跑起你的第一个 3a.js 场景。</div>
              </a>
              <a class="simple-card" href="#/examples">
                <div class="simple-card-kicker">EXAMPLES</div>
                <div class="simple-card-title">浏览全部 6 款游戏</div>
                <div class="simple-card-desc">逐个查看每款游戏用到的模块、参数规模和接入代码。</div>
              </a>
              <a class="simple-card" href="#/tutorials/index">
                <div class="simple-card-kicker">TUTORIALS</div>
                <div class="simple-card-title">交互教程与零素材沙盒</div>
                <div class="simple-card-desc">按玩法与 AI、渲染与特效、物理与模拟、资源与管线分类，每篇都带页内可运行的沙盒或实验页。</div>
              </a>
              <a class="simple-card" href="#/releases/changelog">
                <div class="simple-card-kicker">RELEASES</div>
                <div class="simple-card-title">v0.5.0 版本说明</div>
                <div class="simple-card-desc">查看组件版本矩阵、v0.5.0 新增能力与当前已知问题。</div>
              </a>
            </div>
          `;
        }
        return `
          <h1>3a.js Overview</h1>
          <p class="lead"><code>3a.js</code> is a zero-bundler JavaScript game runtime library for the browser. Three.js and Canvas 2D draw geometry and pixels, while <code>3a.js</code> provides the gameplay kernel for 3D action combat, open-world traversal, 4-wheel offroad vehicles, 2D FSMs, HUDs, and move coaching.</p>

          <div class="admonition">
            <div class="admonition-title">Latest Release — v0.5.0</div>
            <p><strong>v0.5.0</strong> adds open-world grapple/gliding and mounts, ARPG combat plugins, the <code>3a/hud</code> package, <code>CoachPlanner</code>, 2D platformer &amp; lane-grid primitives, and the unified <code>3a</code> CLI. See <a href="#/releases/changelog">Release Notes</a> and <a href="#/releases/versions">Component Versions</a>.</p>
          </div>

          <h2 id="what-3a-does">Architecture</h2>
          <p><code>3a.js</code> never bundles copyrighted assets or game-specific UI. Game repos load only the packages they need via browser native <code>importmap</code>:</p>
          <dl class="simple">
            <dt><code>3a/core</code></dt>
            <dd>Shared platform layer: retrying <code>AssetManager</code> with transparent <code>.gz</code> inflation, unified keyboard/mouse/touch <code>Input</code>, <code>EventBus</code>, <code>TimeScaleStack</code>, and <code>DebugBridge</code>.</dd>
            <dt><code>3a/3d</code></dt>
            <dd>3D action combat &amp; open-world stack: skeletal montages with 3-axis root motion, zero-allocation BVH collisions, streamed city chunks, OBB walls, grapple/glide traversal, and HDR/GTAO/LUT post-processing.</dd>
            <dt><code>3a/vehicle</code></dt>
            <dd>4-wheel offroad physics: 81-point RPM torque curves, suspension dampers, multi-surface tire slip, AI racers, driving lines, and multi-RPM engine audio.</dd>
            <dt><code>3a/2d</code></dt>
            <dd>2D FSM and animation runtime: PlayMaker state graph interpreter, original <code>.reanim.compiled</code> skeletal player, Shuriken parallax particles, 2D platformer, and lane-grid strategy helpers.</dd>
            <dt><code>3a/coach</code> &amp; <code>3a/hud</code></dt>
            <dd>Link-Time rhythm coaching (DOM + Canvas2D renderers) and reusable HUD widgets (terrain minimap, AR waypoints, tachometer, pause menu).</dd>
          </dl>

          <h2 id="six-games">6 Production Games (Play Inline)</h2>
          <p>All six browser games below run on <code>3a.js</code>. Click any card to play directly embedded inside the page:</p>
          ${renderGameCards("en")}

          <h2 id="next-steps">Next Steps</h2>
          <div class="card-grid">
            <a class="simple-card" href="#/getting-started/quickstart">
              <div class="simple-card-kicker">GETTING STARTED</div>
              <div class="simple-card-title">Installation &amp; Quickstart</div>
              <div class="simple-card-desc">Set up an importmap and run your first 3a.js scene in minutes.</div>
            </a>
            <a class="simple-card" href="#/examples">
              <div class="simple-card-kicker">EXAMPLES</div>
              <div class="simple-card-title">All 6 Game Examples</div>
              <div class="simple-card-desc">Explore screenshots, specs, and integration code for every game.</div>
            </a>
            <a class="simple-card" href="#/tutorials/index">
              <div class="simple-card-kicker">TUTORIALS</div>
              <div class="simple-card-title">Interactive Tutorials</div>
              <div class="simple-card-desc">Grouped into Gameplay &amp; AI, Rendering &amp; VFX, Physics &amp; Simulation, and Assets &amp; Pipeline, each with an embedded sandbox or lab.</div>
            </a>
            <a class="simple-card" href="#/releases/changelog">
              <div class="simple-card-kicker">RELEASES</div>
              <div class="simple-card-title">Release Notes (v0.5.0)</div>
              <div class="simple-card-desc">Component version matrix, v0.5.0 highlights, and known issues.</div>
            </a>
          </div>
        `;
      },
    },

    // ---- RELEASES ----
    "releases/versions": {
      group: { zh: "Releases", en: "Releases" },
      title: { zh: "组件版本", en: "Component Versions" },
      keywords: "release versions matrix bundles three three-mesh-bvh bun sizes",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "组件版本矩阵" : "Software Component Versions"}</h1>
          <p class="lead">${isZh ? "当前稳定版本为 <code>3a.js v0.5.0</code>。下表列出所有发布产物、模块入口和运行时依赖。" : "Current release: <code>3a.js v0.5.0</code>. Published subpaths, bundle files, and peer dependencies are listed below."}</p>

          <h2 id="packages-matrix">${isZh ? "子包与产物" : "Published Subpaths & Bundles"}</h2>
          <div class="table-wrap">
          <table class="doc-table matrix-table">
            <thead>
              <tr>
                <th>${isZh ? "子包入口" : "Subpath"}</th>
                <th>${isZh ? "构建文件" : "Artifact"}</th>
                <th>${isZh ? "体积" : "Size"}</th>
                <th>${isZh ? "外部依赖" : "Peer Deps"}</th>
                <th>${isZh ? "用途" : "Purpose"}</th>
              </tr>
            </thead>
            <tbody>
              <tr><td data-label="${isZh ? "子包入口" : "Subpath"}"><code>3a</code></td><td data-label="${isZh ? "构建文件" : "Artifact"}"><code>build/3a.module.js</code></td><td data-label="${isZh ? "体积" : "Size"}">~1.1 MB</td><td data-label="${isZh ? "外部依赖" : "Peer Deps"}"><code>three</code>, <code>three-mesh-bvh</code></td><td data-label="${isZh ? "用途" : "Purpose"}">${isZh ? "全量聚合入口" : "Unified umbrella entry"}</td></tr>
              <tr><td data-label="${isZh ? "子包入口" : "Subpath"}"><code>3a/core</code></td><td data-label="${isZh ? "构建文件" : "Artifact"}"><code>build/3a.core.module.js</code></td><td data-label="${isZh ? "体积" : "Size"}">~553 KB</td><td data-label="${isZh ? "外部依赖" : "Peer Deps"}">${isZh ? "无" : "None"}</td><td data-label="${isZh ? "用途" : "Purpose"}">${isZh ? "资源加载、输入、事件、时间缩放、调试桥" : "Assets, input, EventBus, TimeScaleStack, DebugBridge"}</td></tr>
              <tr><td data-label="${isZh ? "子包入口" : "Subpath"}"><code>3a/coach</code></td><td data-label="${isZh ? "构建文件" : "Artifact"}"><code>build/3a.coach.module.js</code></td><td data-label="${isZh ? "体积" : "Size"}">~57 KB</td><td data-label="${isZh ? "外部依赖" : "Peer Deps"}">${isZh ? "无" : "None"}</td><td data-label="${isZh ? "用途" : "Purpose"}">${isZh ? "林克时间节奏陪练与招式规划" : "Link-Time coaching, overlays, CoachPlanner"}</td></tr>
              <tr><td data-label="${isZh ? "子包入口" : "Subpath"}"><code>3a/hud</code></td><td data-label="${isZh ? "构建文件" : "Artifact"}"><code>build/3a.hud.module.js</code></td><td data-label="${isZh ? "体积" : "Size"}">~25 KB</td><td data-label="${isZh ? "外部依赖" : "Peer Deps"}">${isZh ? "无" : "None"}</td><td data-label="${isZh ? "用途" : "Purpose"}">${isZh ? "地形小地图、AR 路标、转速表、暂停菜单" : "Minimap, AR waypoints, tachometer, pause menu"}</td></tr>
              <tr><td data-label="${isZh ? "子包入口" : "Subpath"}"><code>3a/qa</code></td><td data-label="${isZh ? "构建文件" : "Artifact"}"><code>build/3a.qa.module.js</code></td><td data-label="${isZh ? "体积" : "Size"}">~14 KB</td><td data-label="${isZh ? "外部依赖" : "Peer Deps"}">${isZh ? "无" : "None"}</td><td data-label="${isZh ? "用途" : "Purpose"}">${isZh ? "确定性录像回放、热路径 0 分配检测、开放世界物理体检（跨帧率跳高/防穿地/斜坡盒）与 3a qa CLI" : "ReplayHarness, hot-path alloc audit, physics health checks (cross-FPS jump, fall, sloped AABBs) & 3a qa CLI"}</td></tr>
              <tr><td data-label="${isZh ? "子包入口" : "Subpath"}"><code>3a/3d</code></td><td data-label="${isZh ? "构建文件" : "Artifact"}"><code>build/3a.3d.module.js</code></td><td data-label="${isZh ? "体积" : "Size"}">~965 KB</td><td data-label="${isZh ? "外部依赖" : "Peer Deps"}"><code>three</code>, <code>three-mesh-bvh</code></td><td data-label="${isZh ? "用途" : "Purpose"}">${isZh ? "3D 动作战斗、大世界流式加载、滑翔载具、后处理" : "3D combat, open-world streaming, traversal, post-FX"}</td></tr>
              <tr><td data-label="${isZh ? "子包入口" : "Subpath"}"><code>3a/vehicle</code></td><td data-label="${isZh ? "构建文件" : "Artifact"}"><code>build/3a.vehicle.module.js</code></td><td data-label="${isZh ? "体积" : "Size"}">~198 KB</td><td data-label="${isZh ? "外部依赖" : "Peer Deps"}"><code>three</code></td><td data-label="${isZh ? "用途" : "Purpose"}">${isZh ? "四轮越野动力学、地形、AI 赛手、引擎声浪" : "4-wheel vehicle physics, terrain, AI racers, engine audio"}</td></tr>
              <tr><td data-label="${isZh ? "子包入口" : "Subpath"}"><code>3a/2d</code></td><td data-label="${isZh ? "构建文件" : "Artifact"}"><code>build/3a.2d.module.js</code><br><code>build/3a.2d*.js</code></td><td data-label="${isZh ? "体积" : "Size"}">~49 KB (ESM)<br>~778 KB (IIFE)</td><td data-label="${isZh ? "外部依赖" : "Peer Deps"}">${isZh ? "无" : "None"}</td><td data-label="${isZh ? "用途" : "Purpose"}">${isZh ? "PlayMaker 状态机、Reanim 骨骼、2D 平台与分路网格" : "PlayMaker FSM, ReanimPlayer, 2D platformer & lane grid"}</td></tr>
            </tbody>
          </table>
          </div>

          <h2 id="runtime-deps">${isZh ? "运行时与工具链要求" : "Runtime & Toolchain"}</h2>
          <div class="table-wrap">
          <table class="doc-table matrix-table">
            <thead>
              <tr><th>${isZh ? "组件" : "Component"}</th><th>${isZh ? "版本" : "Version"}</th><th>${isZh ? "说明" : "Notes"}</th></tr>
            </thead>
            <tbody>
              <tr><td data-label="${isZh ? "组件" : "Component"}"><code>three</code></td><td data-label="${isZh ? "版本" : "Version"}"><code>^0.186.1</code></td><td data-label="${isZh ? "说明" : "Notes"}">${isZh ? "3D 渲染与骨骼混合后端" : "WebGL rendering & AnimationMixer peer"}</td></tr>
              <tr><td data-label="${isZh ? "组件" : "Component"}"><code>three-mesh-bvh</code></td><td data-label="${isZh ? "版本" : "Version"}"><code>^0.9.16</code></td><td data-label="${isZh ? "说明" : "Notes"}">${isZh ? "高面数静态场景射线与胶囊碰撞加速" : "Accelerated BVH raycast & capsule sweeps"}</td></tr>
              <tr><td data-label="${isZh ? "组件" : "Component"}"><code>Bun</code></td><td data-label="${isZh ? "版本" : "Version"}"><code>&gt;= 1.2</code></td><td data-label="${isZh ? "说明" : "Notes"}">${isZh ? "本地构建、静态服务、单测与 CLI 运行环境" : "Build, dev server, verification tests, and CLI"}</td></tr>
              <tr><td data-label="${isZh ? "组件" : "Component"}">${isZh ? "浏览器" : "Browsers"}</td><td data-label="${isZh ? "版本" : "Version"}">Chrome 108+ / Edge / Safari 16.4+</td><td data-label="${isZh ? "说明" : "Notes"}">${isZh ? "需要原生 ES Modules、Import Maps 与 WebGL2" : "Requires native ESM, Import Maps, and WebGL2"}</td></tr>
            </tbody>
          </table>
          </div>
        `;
      },
    },

    "releases/changelog": {
      group: { zh: "Releases", en: "Releases" },
      title: { zh: "版本说明", en: "Release Notes" },
      keywords: "release notes changelog unreleased v0.5.0 latest",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "版本说明" : "Release Notes"}</h1>
          <p class="lead">${isZh ? "按版本列出 <code>3a.js</code> 的核心模块与特性。「未发布」是 main 分支上还没有打进版本的改动。" : "Core modules and features of <code>3a.js</code> by release. “Unreleased” lists changes on main that are not part of a tagged release yet."}</p>

          <h2 id="unreleased" data-toc="${isZh ? "未发布" : "Unreleased"}"><span class="release-head"><span>${isZh ? "未发布（main）" : "Unreleased (main)"}</span></span></h2>
          <ul>
            <li><strong>${isZh ? "统一调试桥与 source map" : "Unified debug bridge & source maps"}</strong>：${isZh ? "<code>DebugBridge.attach()</code> 新增运行时控制契约：<code>window.__3A_DEBUG__</code> 在 <code>3a/3d</code>、<code>3a/vehicle</code>、<code>3a/2d</code> 上统一提供 <code>ready</code>、<code>state()</code>、<code>step(dt, frames)</code>、<code>setKey()</code>、<code>reset(seed)</code>、<code>pause()</code>、<code>resume()</code>，非法参数直接抛错。<code>?qa=1</code> 由桥接管时钟，<code>?seed=</code> 让 <code>Math.random</code> 可复现。combat-3d 与 boss-2d 示例接入该契约（此前 <code>bun run test:e2e</code> 依赖的钩子在这两个示例里不存在）。<code>bun run build</code> 输出 <code>build/*.map</code>，<code>bun run serve</code> / <code>3a serve</code> 通过 <code>SourceMap</code> 响应头下发。用法见<a href=\"#/getting-started/debugging\">《浏览器调试》</a>。行为变化：<code>?qa=1</code> 下 <code>Action3DEngine.startLoop()</code> 与 <code>VehicleWorld.start()</code> 不再启动循环（<code>VehicleWorld</code> 也不再自动推进一帧），由 <code>step()</code> 或 <code>resume()</code> 驱动；<code>Animator.play()</code> 硬切（<code>fade: 0</code>）时把 mixer 时钟归零。" : "<code>DebugBridge.attach()</code> adds a runtime-control contract: <code>window.__3A_DEBUG__</code> exposes <code>ready</code>, <code>state()</code>, <code>step(dt, frames)</code>, <code>setKey()</code>, <code>reset(seed)</code>, <code>pause()</code> and <code>resume()</code> identically on <code>3a/3d</code>, <code>3a/vehicle</code> and <code>3a/2d</code>, and rejects invalid arguments by throwing. <code>?qa=1</code> hands the clock to the bridge and <code>?seed=</code> makes <code>Math.random</code> reproducible. The combat-3d and boss-2d examples now implement the contract (the hooks <code>bun run test:e2e</code> relies on did not exist in those two examples). <code>bun run build</code> writes <code>build/*.map</code>, served by <code>bun run serve</code> / <code>3a serve</code> through the <code>SourceMap</code> response header. See <a href=\"#/getting-started/debugging\">Debugging in the Browser</a>. Behaviour changes: under <code>?qa=1</code>, <code>Action3DEngine.startLoop()</code> and <code>VehicleWorld.start()</code> no longer start the loop (and <code>VehicleWorld</code> no longer advances one frame on its own); drive them with <code>step()</code> or <code>resume()</code>. <code>Animator.play()</code> restarts the mixer clock on a hard cut (<code>fade: 0</code>)."}</li>
            <li><strong>${isZh ? "Fable 5.2 作品借鉴" : "Techniques from Fable 5.2 works"}</strong>：${isZh ? "从 88 个开源 Fable 5.2 作品移植或独立实现 17 个模块：<code>LimbIK</code> / <code>ProceduralGait</code>、<code>SpineDeform</code>、<code>FlowFieldNav</code>、<code>WfcChunkGen</code>、<code>FirstPersonRig</code>、<code>CutsceneDirector</code> / <code>CinematicGradePass</code>、<code>StylizePasses</code>（配 <code>PostProcessStack.insertPass</code>）、<code>ResolutionGovernor</code> / <code>ShaderCompileMonitor</code>（<code>Stage</code> 可选接入）、<code>SynthAudio</code> / <code>SynthWorklet</code>、<code>TrafficSystem</code>、<code>AircraftPhysics</code> / <code>WindField</code>、<code>SakugaFx2D</code>，以及 <code>GamepadBridge</code> 分型震动。署名见 <code>THIRD_PARTY_NOTICES.md</code>，测试用 <code>bun run test:fable</code>，详见教程<a href=\"#/tutorials/fable-techniques\">《Fable 5.2 作品引擎技术移植》</a>。" : "17 modules ported or reimplemented from 88 open-source Fable 5.2 works: <code>LimbIK</code> / <code>ProceduralGait</code>, <code>SpineDeform</code>, <code>FlowFieldNav</code>, <code>WfcChunkGen</code>, <code>FirstPersonRig</code>, <code>CutsceneDirector</code> / <code>CinematicGradePass</code>, <code>StylizePasses</code> (with <code>PostProcessStack.insertPass</code>), <code>ResolutionGovernor</code> / <code>ShaderCompileMonitor</code> (opt-in on <code>Stage</code>), <code>SynthAudio</code> / <code>SynthWorklet</code>, <code>TrafficSystem</code>, <code>AircraftPhysics</code> / <code>WindField</code>, <code>SakugaFx2D</code>, plus cause-typed <code>GamepadBridge</code> rumble. Attributions in <code>THIRD_PARTY_NOTICES.md</code>; tests via <code>bun run test:fable</code>; see <a href=\"#/tutorials/fable-techniques\">Engine Techniques from Fable 5.2 Works</a>."}</li>
            <li><strong>${isZh ? "2025–2026 图形学算法" : "2025–2026 graphics algorithms"}</strong>：${isZh ? "<code>3a/3d</code> 新增 WebGL2 / CPU 实现：着色器光追 <code>GpuSceneBVH</code>、ReSTIR DI/GI（含兼容性邻居选择与 ReSTCV）、DDGI / Mobile-DDGI / SH 辐射缓存、四面体笼光追、alpha 掩码 DAG、合并节点 BVH、Jackknife 透射率体积与 Gabor Fields、IPBF / DFSPH + Tube Maps、ST-FLIP 与 GPU 烟雾、改进 curl noise 与 Mixwell、Divide-and-Truncate / 可切割软体 / VBD + 周期 Anderson 加速、恒定时间闪点 NDF 与形变波纹理、体积近似毛发多次散射、运动矢量；Mob-SS 超分（CC BY-NC）单独放在 <code>3a/t1</code>。每项附 <code>examples/*-lab-3d.html</code> 实验页与 <code>bun run test:papers</code> 对照测试，详见教程<a href=\"#/tutorials/paper-graphics\">《2025–2026 图形学算法实战》</a>。" : "<code>3a/3d</code> adds WebGL2 / CPU implementations: shader ray tracing (<code>GpuSceneBVH</code>), ReSTIR DI/GI with compatibility-guided neighbors and ReSTCV, DDGI / Mobile-DDGI / SH radiance cache, tet-cage ray tracing, alpha-mask DAG, merged-node BVH, jackknife-transmittance volumes and Gabor Fields, IPBF / DFSPH with Tube Maps, ST-FLIP and GPU smoke, improved curl noise and Mixwell, Divide-and-Truncate / dissectible soft bodies / VBD with periodic Anderson acceleration, constant-time glint NDFs and deformable wave textures, volumetric fur multiple scattering, and motion vectors; Mob-SS super-resolution (CC BY-NC) ships separately as <code>3a/t1</code>. Each has an <code>examples/*-lab-3d.html</code> lab and baseline tests in <code>bun run test:papers</code>; see the <a href=\"#/tutorials/paper-graphics\">2025–2026 Graphics Algorithms</a> tutorial."}</li>
            <li><strong>${isZh ? "新教程与教程分类" : "New tutorials, grouped by category"}</strong>：${isZh ? "新增<a href=\"#/tutorials/command-reading-ai\">《纯代码读玩家指令与反制 AI》</a>、<a href=\"#/tutorials/nextgen-physics\">《越级物理与几何内核》</a>（AVBD 刚体、VBD+OGC 布料、Voronoi 碎裂、SSFR 水面、EWA 3DGS）、<a href=\"#/tutorials/classical-gfx\">《底层 WebGL2 传统图形学实验室》</a>（Fire-X 燃烧、LBM、MPM 沙土、光追烘焙）。教程不再编号，改为按玩法与 AI、渲染与特效、物理与模拟、资源与管线四类分组。" : "Adds <a href=\"#/tutorials/command-reading-ai\">Pure-Code Command-Reading &amp; Counter AI</a>, <a href=\"#/tutorials/nextgen-physics\">Next-Gen Physics &amp; Geometry Kernel</a> (AVBD rigid bodies, VBD+OGC cloth, Voronoi fracture, SSFR water, EWA 3DGS) and <a href=\"#/tutorials/classical-gfx\">Raw WebGL2 Classical Graphics Lab</a> (Fire-X combustion, LBM, MPM sand, path-traced baking). Tutorials are no longer numbered; they are grouped into Gameplay &amp; AI, Rendering &amp; VFX, Physics &amp; Simulation, and Assets &amp; Pipeline."}</li>
            <li><strong>${isZh ? "示例沙盒统一画面" : "Unified look for the example sandboxes"}</strong>：${isZh ? "新增 <code>examples/shared/look.js</code>（程序化渐变天空 + PMREM 环境光、同色雾、接触阴影地面、主光/轮廓光/半球光、HDR 后期）和 <code>examples/shared/lab.css</code>（统一面板样式），实验页统一改用；仍然零外部素材，实验页的对比方法和测量路径不变。<code>Stage.setupEnvironment</code> 现在读取 <code>sky.zenith</code>/<code>top</code>、<code>horizon</code>、<code>ground</code>、<code>glow</code>、<code>clouds</code>，渐变同时作为背景和环境光照；新增 <code>Stage.setPostProcess()</code>。<code>OpenWorldStage</code> 在没有加载 HDR 天空时按天气预设烘焙程序化天空和环境贴图。修复 <code>VehiclePhysics</code> 给没有顶点色的模型开启 <code>vertexColors</code>、导致这些零件渲染成黑色的问题。2D 示例 boss-2d 和 command-reading-ai 重画了背景、角色和打击特效。" : "New <code>examples/shared/look.js</code> (procedural gradient sky + PMREM image-based lighting, matched fog, contact-shadow ground, key/rim/hemisphere lights, HDR post) and <code>examples/shared/lab.css</code> (shared panel styles), used by the example labs; still zero external assets, and the labs' comparison methods and measurement paths are unchanged. <code>Stage.setupEnvironment</code> now reads <code>sky.zenith</code>/<code>top</code>, <code>horizon</code>, <code>ground</code>, <code>glow</code> and <code>clouds</code> and uses the gradient as both background and image-based lighting; new <code>Stage.setPostProcess()</code>. <code>OpenWorldStage</code> bakes a procedural sky and environment map from the weather preset when no HDR sky is loaded. Fixed <code>VehiclePhysics</code> enabling <code>vertexColors</code> on models without a colour attribute, which rendered those parts black. The 2D examples boss-2d and command-reading-ai get redrawn backdrops, characters and hit effects."}</li>
          </ul>

          <h2 id="v0-5-0" data-toc="v0.5.0"><span class="release-head"><span>v0.5.0</span><span class="ver-tag">latest</span><span class="release-date">2026-11-27</span></span></h2>
          <ul>
            <li><strong>${isZh ? "新增 <code>3a/hud</code> 子包" : "New <code>3a/hud</code> package"}</strong>：${isZh ? "提供坡度着色 <code>TerrainMinimap</code>、<code>ArWaypointProjector</code>、<code>AnalogTachometer</code>、<code>KeyboardPauseMenu</code> 与 <code>ActionHudController</code>。" : "Adds <code>TerrainMinimap</code>, <code>ArWaypointProjector</code>, <code>AnalogTachometer</code>, <code>KeyboardPauseMenu</code>, and <code>ActionHudController</code>."}</li>
            <li><strong>${isZh ? "开放世界跑酷与载具切换" : "Open-world traversal & mounts"}</strong>：${isZh ? "新增 <code>GrappleGliderController</code>（钩爪/滑翔/自动翻墙）、<code>MountController</code> / <code>ArcadeVehicleController</code>、<code>InstancedScatter</code>、<code>ProceduralSkyEnv</code> 和 <code>SkeletonRigTools</code>（ACL 动作 + 角色秒切）。" : "Adds <code>GrappleGliderController</code>, <code>MountController</code>, <code>ArcadeVehicleController</code>, <code>InstancedScatter</code>, <code>ProceduralSkyEnv</code>, and <code>SkeletonRigTools</code>."}</li>
            <li><strong>${isZh ? "ARPG 战斗插件与 <code>CoachPlanner</code>" : "ARPG plugins & <code>CoachPlanner</code>"}</strong>：${isZh ? "抽离 Buff 叠加、技能槽冷却、棍势/蓄力、变身切换与召唤物管理，并补齐自动搜索招式解法的 <code>CoachPlanner</code>。" : "Adds <code>ActionRpgPlugins</code> (buffs, skills, stances, forms, summons) and automated move-window solver <code>CoachPlanner</code>."}</li>
            <li><strong>${isZh ? "2D 平台与分路网格工具" : "2D platformer & lane-grid primitives"}</strong>：${isZh ? "新增 <code>Platformer2DController</code>、<code>SpriteVfxPool2D</code>、<code>LaneGrid2D</code>、<code>CardDeckBar</code>、<code>Projectile2DSystem</code> 与 <code>SynthAudioBus</code>。" : "Adds <code>Platformer2DController</code>, <code>SpriteVfxPool2D</code>, <code>LaneGrid2D</code>, <code>CardDeckBar</code>, and <code>SynthAudioBus</code>."}</li>
            <li><strong>${isZh ? "统一 <code>3a</code> CLI" : "Unified <code>3a</code> CLI"}</strong>：${isZh ? "新增 <code>3a serve</code> 和 <code>3a build-pages</code>，单命令起本地开发服或打可直传 GitHub Pages 的静态包。" : "Adds <code>3a serve</code> and <code>3a build-pages</code> for standalone game repos."}</li>
            <li><strong>${isZh ? "近期微调" : "Post-release fixes"}</strong>：${isZh ? "对齐默认滑翔平飞俯仰角（0.28 rad），稳定飞行器高度保持与随速压坡度转弯。" : "Aligned default glide pitch to 0.28 rad and stabilized aircraft altitude hold & hover banking."}</li>
          </ul>
        `;
      },
    },

    "releases/known-issues": {
      group: { zh: "Releases", en: "Releases" },
      title: { zh: "已知问题", en: "Known Issues" },
      keywords: "known issues limitations safari pointer lock iframe audio gzip",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "已知问题与使用注意" : "Known Issues"}</h1>
          <p class="lead">${isZh ? "把目前在真实浏览器环境里踩过的坑直接写出来，方便接入时提前绕开。" : "Practical browser quirks and current limitations to keep in mind when shipping games on 3a.js."}</p>

          <h2 id="browser-policies">${isZh ? "浏览器权限与跨源限制" : "Browser Policies & Cross-Origin"}</h2>
          <ul>
            <li><strong>${isZh ? "iOS Safari 不支持鼠标锁定" : "No Pointer Lock on iOS Safari"}</strong>：${isZh ? "移动端浏览器会自动拒绝 <code>requestPointerLock()</code>。请配合 <code>TouchOverlay</code> / <code>detectTouchMode()</code> 或开启 <code>Input</code> 的 <code>dragLook: true</code> 拖拽转视角。" : "Mobile browsers reject <code>requestPointerLock()</code>. Use <code>TouchOverlay</code> or enable <code>dragLook: true</code> in <code>Input</code>."}</li>
            <li><strong>${isZh ? "跨源 iframe 里的全屏与锁定" : "Cross-origin iframe restrictions"}</strong>：${isZh ? "在文档页内嵌入的公网实战游戏，部分浏览器会限制跨源 Pointer Lock 或高分辨率显存占用；想获得最佳手感建议点「新窗口打开 ↗」全屏试玩。" : "Some browsers restrict Pointer Lock inside cross-origin iframes. Use Open Fullscreen for the best gameplay experience."}</li>
            <li><strong>${isZh ? "Web Audio 自动播放限制" : "Web Audio autoplay gate"}</strong>：${isZh ? "声音必须在用户首次按键或点击之后才能解锁，<code>AudioSystem</code> 与 <code>EngineAudio</code> 会在首次交互后自动恢复 <code>AudioContext</code>。" : "Audio playback requires an initial user gesture; <code>AudioSystem</code> and <code>EngineAudio</code> resume automatically on first click/key."}</li>
          </ul>

          <h2 id="asset-performance">${isZh ? "大体积资产与首帧卡顿" : "Large Assets & Shader Stutter"}</h2>
          <ul>
            <li><strong>${isZh ? "首帧出招掉帧" : "First-hit shader hitch"}</strong>：${isZh ? "首次渲染变身角色、刀光或复杂地面材质时 WebGL 会同步编译着色器。进战斗前务必调用 <code>stage.warmUp({ extraObjects })</code> 预热。" : "Always call <code>stage.warmUp({ extraObjects })</code> before combat starts so variant/VFX shaders compile ahead of time."}</li>
            <li><strong>${isZh ? "大场景模型加载慢" : "Large GLB/collision downloads"}</strong>：${isZh ? "建议静态资源离线预压缩为 <code>.gz</code> 并配合 <code>AssetManager</code> 流式解压，避免单文件未压缩阻塞加载。" : "Pre-compress large collision/terrain binaries as <code>.gz</code>; <code>AssetManager</code> inflates them transparently via <code>DecompressionStream</code>."}</li>
          </ul>

          <h2 id="qa-tooling">${isZh ? "浏览器 QA 工具" : "Browser QA Tooling"}</h2>
          <ul>
            <li><strong>${isZh ? "Windows 上用 Bun 启动不了无头 Chrome" : "Headless Chrome does not launch under Bun on Windows"}</strong>：${isZh ? "浏览器测试通过 playwright-core 启动 Chrome。在 Windows 上用 Bun 1.3.11 + playwright-core 1.65.1 运行时，<code>chromium.launch()</code> 和 <code>connectOverCDP()</code> 都会挂到超时；同一份 playwright-core 在 Node 下可以正常启动。所以 Windows 上用 Node 跑这些测试文件，例如 <code>node tests/e2e-browser.mjs</code>（开发服仍由 <code>bun</code> 子进程提供）；<code>3a qa</code> 只能在 Bun 下运行，Windows 上暂时用不了。交互调试（DevTools + <code>__3A_DEBUG__</code>）不受影响。" : "The browser tests launch Chrome through playwright-core. On Windows with Bun 1.3.11 + playwright-core 1.65.1, both <code>chromium.launch()</code> and <code>connectOverCDP()</code> hang until they time out; the same playwright-core launches fine under Node. On Windows, run those test files with Node, for example <code>node tests/e2e-browser.mjs</code> (the dev server still runs in a <code>bun</code> child process); <code>3a qa</code> only runs under Bun and is unavailable on Windows for now. Interactive debugging (DevTools + <code>__3A_DEBUG__</code>) is unaffected."}</li>
            <li><strong>${isZh ? "Chrome 路径" : "Chrome location"}</strong>：${isZh ? "Chrome 不在默认安装路径时，用环境变量 <code>CHROME_PATH</code> 指定。" : "Set <code>CHROME_PATH</code> when Chrome is not at a default install path."}</li>
          </ul>
        `;
      },
    },

    // ---- GETTING STARTED ----
    "getting-started/quickstart": {
      group: { zh: "Getting Started", en: "Getting Started" },
      title: { zh: "安装与快速上手", en: "Installation & Quickstart" },
      keywords: "getting started install quickstart importmap setup bun run serve",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "安装与快速上手" : "Installation & Quickstart"}</h1>
          <p class="lead">${isZh ? "不需要 Webpack 或 Vite，直接用浏览器原生 <code>importmap</code> 引入 <code>3a/*</code> 就能跑起来。" : "No bundler required. Map <code>3a/*</code> in a standard HTML <code>importmap</code> and import directly from ES Modules."}</p>

          <h2 id="step-1">${isZh ? "1. 拉取依赖并启动本地服务" : "1. Install & Run Locally"}</h2>
          ${codeBlock("Terminal", `bun install
bun run build
bun run serve    # http://0.0.0.0:8090/
bun run verify   # Core tests + 1,000-frame zero-allocation audit`, lang)}

          <h2 id="step-2">${isZh ? "2. 在页面中配置 Importmap" : "2. Add Native Browser Importmap"}</h2>
          <p>${isZh ? "把 <code>three</code>、<code>three-mesh-bvh</code> 和你要用到的 <code>3a/*</code> 子包映射到对应构建文件（2D 传统页面也可以直接用 <code>&lt;script src=&quot;./build/3a.2d.js&quot;&gt;</code>）：" : "Map peer dependencies and the <code>3a/*</code> subpaths you use:"}</p>
          ${codeBlock("index.html", `<script type="importmap">
{
  "imports": {
    "three": "./vendor/three/build/three.module.js",
    "three-mesh-bvh": "./vendor/three-mesh-bvh/src/index.js",
    "3a/core": "./vendor/3a/build/3a.core.module.js",
    "3a/coach": "./vendor/3a/build/3a.coach.module.js",
    "3a/hud": "./vendor/3a/build/3a.hud.module.js",
    "3a/qa": "./vendor/3a/build/3a.qa.module.js",
    "3a/3d": "./vendor/3a/build/3a.3d.module.js",
    "3a/vehicle": "./vendor/3a/build/3a.vehicle.module.js",
    "3a/2d": "./vendor/3a/build/3a.2d.module.js"
  }
}
</script>`, lang)}

          <h2 id="step-3">${isZh ? "3. 最小可运行 3D 战斗入口" : "3. Minimal 3D Combat Entry"}</h2>
          ${codeBlock("main.js", `import { Action3DEngine, Actor, Animator, PlayerBrain, CapsuleController } from "3a/3d";
import { CoachEngine, CoachOverlay } from "3a/coach";

const engine = new Action3DEngine({ container: document.querySelector("#app") });
const files = await engine.assets.loadManifest(MANIFEST);
const world = engine.createWorld({
  arenaJson: files.arenaJson,
  arenaGltf: files.arenaGlb,
  collisionGeometry: files.collision,
});

const hero = new Actor(world, {
  id: "hero", team: "player", isPlayer: true,
  animator: new Animator(files.heroGlb, files.heroAnims, "hero"),
  controller: new CapsuleController(world.collision, files.heroAnims.capsule),
  data: files.heroData,
});
hero.setBrain(new PlayerBrain()).use(mySkillPlugin(world));
world.addActor(hero, { role: "player" });

const coach = new CoachEngine(coachConfig);
engine.attachCoach(coach, new CoachOverlay(coach));
engine.startLoop();`, lang)}
        `;
      },
    },

    "getting-started/cli": {
      group: { zh: "Getting Started", en: "Getting Started" },
      title: { zh: "CLI 与静态部署", en: "CLI & Deployment" },
      keywords: "cli 3a serve build-pages github pages",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "CLI 与静态部署" : "CLI & Static Deployment"}</h1>
          <p class="lead">${isZh ? "v0.5.0 自带统一命令行 <code>bin/3a.mjs</code>，用来启动独立游戏仓库的开发服或打包静态 GitHub Pages 产物。" : "v0.5.0 ships a unified CLI (<code>bin/3a.mjs</code>) to serve standalone game repos locally or build self-contained GitHub Pages bundles."}</p>

          <h2 id="cli-commands">${isZh ? "常用命令" : "CLI Commands"}</h2>
          ${codeBlock("3a CLI", isZh ? `# 1. 启动游戏开发服（自动挂载 /vendor/3a、/vendor/three、/vendor/three-mesh-bvh）
3a serve ./my-game --port 27100 --host 0.0.0.0

# 2. 打一份独立可部署的静态网站目录 _site/（自动带 .nojekyll 和 vendor 依赖）
3a build-pages ./my-game --out _site

# 3. 2D 游戏不需要 Three.js 时可跳过拷贝，减小体积
3a build-pages ./my-2d-game --no-three --no-bvh` : `# 1. Serve a game repo locally (mounts /vendor/3a, /vendor/three, /vendor/three-mesh-bvh)
3a serve ./my-game --port 27100 --host 0.0.0.0

# 2. Build a self-contained static site in _site/ (adds .nojekyll and vendor deps)
3a build-pages ./my-game --out _site

# 3. Skip the Three.js copies for 2D games to shrink the bundle
3a build-pages ./my-2d-game --no-three --no-bvh`, lang)}
        `;
      },
    },

    "getting-started/debugging": {
      group: { zh: "Getting Started", en: "Getting Started" },
      title: { zh: "浏览器调试", en: "Debugging in the Browser" },
      keywords: "debug debugging devtools breakpoint source map sourcemap __3A_DEBUG__ DebugBridge qa seed step reset pause resume replay deterministic",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "浏览器调试" : "Debugging in the Browser"}</h1>
          <p class="lead">${isZh ? "两样工具：source map 让你在 DevTools 里直接给 <code>packages/</code> 源码打断点；<code>window.__3A_DEBUG__</code> 让你在控制台里暂停、逐帧推进、注入按键、带种子重置。<code>3a/3d</code>、<code>3a/vehicle</code>、<code>3a/2d</code> 三个运行时用的是同一套接口。" : "Two tools: source maps put DevTools breakpoints on the original <code>packages/</code> files, and <code>window.__3A_DEBUG__</code> pauses, single-steps, injects keys and resets with a seed from the console. The <code>3a/3d</code>, <code>3a/vehicle</code> and <code>3a/2d</code> runtimes expose the same contract."}</p>

          <h2 id="source-maps">${isZh ? "Source map 与断点" : "Source Maps & Breakpoints"}</h2>
          <p>${isZh ? "<code>bun run build</code> 给每个打包产物写一份 <code>build/&lt;bundle&gt;.map</code>（不进 git，也不随 npm 包发布）。产物里没有 <code>sourceMappingURL</code> 注释，由 <code>bun run serve</code> 和 <code>3a serve</code> 通过 <code>SourceMap</code> 响应头下发，所以 DevTools 的 Sources 面板里能直接看到 <code>packages/**</code> 原文件并打断点。<code>build-pages</code> 产出的静态站点不带 map。<code>3a.2d.js</code> 和 <code>3a.2d.particles.js</code> 是源文件原样拼接，没有 map，直接在产物上打断点。" : "<code>bun run build</code> writes a <code>build/&lt;bundle&gt;.map</code> next to every bundled output (git-ignored and left out of the npm package). The bundles carry no <code>sourceMappingURL</code> comment; <code>bun run serve</code> and <code>3a serve</code> advertise the map through the <code>SourceMap</code> response header, so the DevTools Sources panel shows the original <code>packages/**</code> files and takes breakpoints there. Static sites from <code>build-pages</code> ship without maps. <code>3a.2d.js</code> and <code>3a.2d.particles.js</code> are plain concatenations of the source files and have no map: set breakpoints on the bundle itself."}</p>
          <p>${isZh ? "示例页加载的是 <code>build/</code> 产物，改了 <code>packages/</code> 之后要重新构建。" : "The examples load the <code>build/</code> bundles, so rebuild after editing <code>packages/</code>."}</p>
          ${codeBlock("Terminal", `bun run build   # build/*.js + build/*.js.map
bun run serve   # http://127.0.0.1:8090/examples/combat-3d.html`, lang)}

          <h2 id="debug-bridge">window.__3A_DEBUG__</h2>
          <p>${isZh ? "<code>Action3DEngine</code> 和 <code>VehicleWorld</code> 构造时就会发布它；2D 页面自己创建 <code>ThreeA.Kit2D.DebugBridge</code>。下面这些成员在三个运行时上含义相同，游戏再用 <code>extend()</code> 加自己的命令。" : "<code>Action3DEngine</code> and <code>VehicleWorld</code> publish it on construction; 2D pages create a <code>ThreeA.Kit2D.DebugBridge</code> themselves. The members below mean the same on all three runtimes, and games add their own commands with <code>extend()</code>."}</p>
          <div class="table-wrap">
          <table class="doc-table">
            <thead>
              <tr><th>${isZh ? "成员" : "Member"}</th><th>${isZh ? "作用" : "Behaviour"}</th></tr>
            </thead>
            <tbody>
              <tr><td><code>ready</code></td><td>${isZh ? "运行时已启动、可以逐帧推进。" : "The runtime has booted and can be stepped."}</td></tr>
              <tr><td><code>state()</code></td><td>${isZh ? "当前仿真的 JSON 快照（字段随运行时和游戏而定）。" : "JSON snapshot of the live simulation (fields depend on the runtime and the game)."}</td></tr>
              <tr><td><code>step(dt = 1/60, frames = 1)</code></td><td>${isZh ? "停掉实时循环，按固定步长推进若干帧（仿真 + 渲染），返回 <code>state()</code>。<code>dt</code> 须在 (0, 1] 秒内，<code>frames</code> 须是 1 到 36000 的整数，否则抛 <code>RangeError</code>。" : "Stops the realtime loop, advances that many fixed frames (simulation + render) and returns <code>state()</code>. <code>dt</code> must be within (0, 1] seconds and <code>frames</code> an integer from 1 to 36000, otherwise it throws a <code>RangeError</code>."}</td></tr>
              <tr><td><code>setKey(code, isDown)</code></td><td>${isZh ? "注入一次按键或鼠标键的按下 / 抬起，<code>code</code> 用 <code>KeyboardEvent.code</code>（鼠标键是 <code>Mouse0</code> 等）。" : "Injects a key or mouse-button press / release; <code>code</code> is a <code>KeyboardEvent.code</code> (mouse buttons are <code>Mouse0</code> and so on)."}</td></tr>
              <tr><td><code>reset(seed?)</code></td><td>${isZh ? "松开所有按键、清空日志、恢复初始仿真状态并渲染一帧，返回 <code>state()</code>。传了种子（或之前已有种子）就先把 <code>Math.random</code> 从该种子重新开始。" : "Releases every held key, clears the log, restores the initial simulation state, renders one frame and returns <code>state()</code>. With a seed (or one already active) <code>Math.random</code> restarts from it first."}</td></tr>
              <tr><td><code>pause()</code> / <code>resume()</code></td><td>${isZh ? "接管 / 交还时钟：<code>pause()</code> 之后只有 <code>step()</code> 能推进仿真。" : "Take / release the clock: after <code>pause()</code> only <code>step()</code> advances the simulation."}</td></tr>
              <tr><td><code>qa</code> / <code>paused</code> / <code>seed</code></td><td>${isZh ? "页面是否以 <code>?qa=1</code> 打开、桥是否握着时钟、当前随机种子（没有则为 <code>null</code>）。" : "Whether the page was opened with <code>?qa=1</code>, whether the bridge holds the clock, and the active random seed (<code>null</code> when unseeded)."}</td></tr>
              <tr><td><code>log</code></td><td>${isZh ? "最近 500 条带仿真时间戳的事件（<code>3a/3d</code> 会记录出招、受击、Boss 技能等）。" : "The last 500 events stamped with simulation time (<code>3a/3d</code> records attacks, hits, boss skills and more)."}</td></tr>
            </tbody>
          </table>
          </div>

          <h2 id="url-flags">${isZh ? "URL 开关" : "URL Flags"}</h2>
          <ul>
            <li><code>?qa=1</code>：${isZh ? "桥从启动起就握着时钟，实时循环不启动：用 <code>step()</code> 逐帧推进，或用 <code>resume()</code> 把时钟交还给实时循环。没带 <code>seed</code> 时使用固定种子 20260417。" : "the bridge holds the clock from boot and the realtime loop stays off: advance with <code>step()</code>, or hand the clock back to the realtime loop with <code>resume()</code>. Without <code>seed</code> it uses the fixed seed 20260417."}</li>
            <li><code>?seed=N</code>：${isZh ? "<code>Math.random</code> 换成以 N（0 到 4294967295 的整数）为种子的确定性序列，可以不带 <code>qa=1</code> 单独使用。" : "replaces <code>Math.random</code> with a deterministic sequence seeded by N (an integer from 0 to 4294967295); usable without <code>qa=1</code>."}</li>
          </ul>
          ${codeBlock("DevTools Console", `// examples/combat-3d.html?qa=1&seed=7
__3A_DEBUG__.state();
__3A_DEBUG__.setKey("KeyW", true);
__3A_DEBUG__.step(1 / 60, 110);     // returns state()
__3A_DEBUG__.setKey("KeyW", false);
console.table(__3A_DEBUG__.log);
__3A_DEBUG__.reset(7);              // same seed + same inputs = same result
__3A_DEBUG__.resume();              // back to realtime

// Without ?qa=1: freeze a running game, then advance one frame at a time
__3A_DEBUG__.pause();
__3A_DEBUG__.step();`, lang)}

          <h2 id="wire-your-game">${isZh ? "接入自己的游戏" : "Wiring Your Own Game"}</h2>
          <p>${isZh ? "<code>attach()</code> 可以多次调用，钩子会合并：引擎负责 <code>state</code> / <code>step</code> / <code>setKey</code> 和循环控制，游戏补上 <code>reset</code>。启动时走一次 <code>debug.reset()</code>，这样 <code>?qa=1&amp;seed=N</code> 的页面加载和之后的 <code>reset(N)</code> 是同一个状态。" : "<code>attach()</code> can be called more than once and merges hooks: the engine supplies <code>state</code> / <code>step</code> / <code>setKey</code> and loop control, the game adds <code>reset</code>. Boot through <code>debug.reset()</code> so that a <code>?qa=1&amp;seed=N</code> page load and a later <code>reset(N)</code> are the same state."}</p>
          ${codeBlock("main.js", `// 3a/3d
engine.debug.attach({ reset: resetEncounter });
engine.debug.extend({ boss });           // extra members for the console
engine.debug.reset();
engine.startLoop();                       // does nothing while the bridge holds the clock

// 3a/vehicle: VehicleWorld attaches every hook, including reset
world.debug.reset();
world.start();

// 3a/2d (classic scripts): the page owns the loop, so it supplies every hook
const debug = new ThreeA.Kit2D.DebugBridge();
debug.setClock(() => game.time);
debug.attach({ state, step, render, setKey, clearInput, reset, startLoop, stopLoop }).install();
debug.reset();
startLoop();                              // must return early while debug.paused`, lang)}

          <h2 id="determinism">${isZh ? "确定性的边界" : "What Replays Identically"}</h2>
          <ul>
            <li>${isZh ? "<code>reset()</code> 恢复仿真状态，并按该状态重画一帧（相机、HUD 同步刷新）。纯表现层的累积量会延续，例如 <code>3a/vehicle</code> 里还没消散的粒子、车身脏污和相机颠簸相位，所以像素基线要在一次全新的 <code>?qa=1&amp;seed=N</code> 页面加载上截取，不要在 <code>reset()</code> 之后截。" : "<code>reset()</code> restores the simulation and redraws that state (camera and HUD included). Presentation-only accumulators carry over, such as particles still in the air, body dirt and the camera rumble phase in <code>3a/vehicle</code>, so capture pixel baselines from a fresh <code>?qa=1&amp;seed=N</code> page load rather than after a <code>reset()</code>."}</li>
            <li>${isZh ? "仿真和表现共用 <code>Math.random</code>。桥在每个脚本帧开始时重新派生随机流，所以表现层在某一帧多抽或少抽几次，不会改变之后各帧的仿真结果；同一帧内排在这些抽取之后的仿真抽取仍会受影响。" : "Simulation and presentation share <code>Math.random</code>. The bridge re-keys the stream at the start of every scripted frame, so presentation code drawing more or fewer values in one frame does not change the simulation in later frames; a simulation draw that follows those draws within the same frame is still affected."}</li>
            <li>${isZh ? "桥握着时钟时，示例里靠 <code>setTimeout</code> 的自动重开不会触发；用 <code>reset()</code> 重开。" : "While the bridge holds the clock, the examples skip their <code>setTimeout</code>-based auto-restart; restart with <code>reset()</code>."}</li>
          </ul>
        `;
      },
    },

    // ---- TUTORIALS ----
    "tutorials/index": {
      group: { zh: "Tutorials", en: "Tutorials" },
      title: { zh: "教程总览", en: "Tutorials Overview" },
      keywords: "tutorials categories gameplay ai rendering vfx physics simulation algorithms assets pipeline sandbox combat 3d vehicle 2d fsm blood pool command reading markov dtw mcts",
      render(lang) {
        const isZh = lang === "zh";
        const total = TUTORIAL_CATEGORIES.reduce((n, cat) => n + cat.items.length, 0);
        const sections = TUTORIAL_CATEGORIES.map((cat) => `
          <h2 id="${cat.id}">${esc(cat.label[lang])}</h2>
          <p>${cat.desc[lang]}</p>
          <div class="card-grid">${cat.items.map((t) => `
            <a class="simple-card" href="#/${t.id}">
              <div class="simple-card-kicker">${esc(t.kicker)}</div>
              <div class="simple-card-title">${t.title[lang]}</div>
              <div class="simple-card-desc">${t.desc[lang]}</div>
            </a>`).join("")}
          </div>`).join("");
        return `
          <h1>${isZh ? "教程总览" : "Tutorials"}</h1>
          <p class="lead">${isZh ? `共 ${total} 篇零外部素材的交互式教程，每篇都带页内可运行的沙盒或实验页，按主题分成 ${TUTORIAL_CATEGORIES.length} 类。` : `${total} zero-asset interactive tutorials, each with an embedded sandbox or lab, grouped into ${TUTORIAL_CATEGORIES.length} topics.`}</p>
          ${sections}
        `;
      },
    },

    "tutorials/combat-3d": {
      group: { zh: "Tutorials", en: "Tutorials" },
      title: { zh: "3D 动作战斗 + 陪练", en: "3D Action Combat" },
      keywords: "tutorial combat 3d Action3DEngine Actor Animator CoachEngine sandbox",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "3D 动作战斗与陪练" : "3D Action Combat & Coach"}</h1>
          <p class="lead">${isZh ? "零外部素材跑通完整 3D 动作栈：程序化庭院 + BVH 碰撞 + 角色控制 + AI Boss + G 键林克时间陪练。" : "A complete zero-asset 3D combat loop combining procedural arena geometry, BVH collision, PlayerBrain/AIBrain, and CoachOverlay."}</p>

          <h2 id="live-sandbox">${isZh ? "在线交互沙盒" : "Interactive Sandbox"}</h2>
          <p>${isZh ? "点击画面锁定鼠标：<code>WASD</code> 移动、<code>Space</code> 闪避、<code>左键</code> 三连击、<code>按住右键</code> 跳劈、<code>Q</code> 锁定目标、<code>G</code> 开关陪练慢放、<code>R</code> 重置。" : "Click viewport to lock mouse: <code>WASD</code> move, <code>Space</code> dodge, <code>LMB</code> 3-hit combo, <code>Hold RMB</code> heavy leap, <code>Q</code> lock-on, <code>G</code> coach mode, <code>R</code> reset."}</p>
          ${renderSandbox("./examples/combat-3d.html", "Sandbox 01 · examples/combat-3d.html", lang)}

          <h2 id="how-it-works">${isZh ? "核心接线步骤" : "Core Setup"}</h2>
          <ol>
            <li>${isZh ? "用 <code>Action3DEngine</code> 创建渲染器与场景，再传入场地网格构造 <code>CombatWorld</code>（底层自动建 BVH）。" : "Instantiate <code>Action3DEngine</code> and build a <code>CombatWorld</code> with BVH collision."}</li>
            <li>${isZh ? "给主角和 Boss 分别创建 <code>Actor</code>，挂载 <code>Animator</code> 和 <code>CapsuleController</code>，分别绑定 <code>PlayerBrain</code> 与 <code>AIBrain</code>。" : "Attach <code>Animator</code> and <code>CapsuleController</code> to player and AI <code>Actor</code>s."}</li>
            <li>${isZh ? "挂上 <code>CoachEngine</code> + <code>CoachOverlay</code>，Boss 抬手前摇自动触发 0.25x 慢放，并在命中窗口前 200ms 平滑恢复原速。" : "Attach <code>CoachEngine</code> + <code>CoachOverlay</code> to get automatic pre-impact slow-mo and timing grades."}</li>
          </ol>
          ${codeBlock("examples/combat-3d.html (excerpt)", `import { Action3DEngine, Actor, Animator, CapsuleController, PlayerBrain, AIBrain } from "3a/3d";
import { CoachEngine, CoachOverlay } from "3a/coach";

const engine = new Action3DEngine({ container: document.getElementById("app") });
const world = engine.createWorld({ arenaJson, arenaGltf, collisionGeometry });

hero.setBrain(new PlayerBrain());
boss.setBrain(new AIBrain(bossBehaviorConfig));
engine.attachCoach(coach, new CoachOverlay(coach));
engine.startLoop();`, lang)}
        `;
      },
    },

    "tutorials/vehicle-3d": {
      group: { zh: "Tutorials", en: "Tutorials" },
      title: { zh: "3D 越野车辆", en: "3D Offroad Vehicle" },
      keywords: "tutorial vehicle 3d offroad VehicleWorld suspension drift ai racer sandbox",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "3D 四轮越野车辆" : "3D Offroad Vehicle"}</h1>
          <p class="lead">${isZh ? "不用导入外部赛道模型，几段路点数据就能在 <code>VehicleWorld</code> 里跑起四轮悬挂、漂移、多地表抓地力和 AI 赛手。" : "Run 4-wheel suspension, drift physics, multi-surface traction, and AI racers in <code>VehicleWorld</code> from procedural waypoints."}</p>

          <h2 id="live-sandbox">${isZh ? "在线交互沙盒" : "Interactive Sandbox"}</h2>
          <p>${isZh ? "操作：<code>W/S</code> 油门刹车、<code>A/D</code> 转向、<code>Space</code> 手刹漂移、<code>C</code> 切机位、<code>R</code> 复位。" : "Controls: <code>W/S</code> throttle &amp; brake, <code>A/D</code> steer, <code>Space</code> handbrake drift, <code>C</code> switch camera, <code>R</code> respawn."}</p>
          ${renderSandbox("./examples/vehicle-3d.html", "Sandbox 02 · examples/vehicle-3d.html", lang)}

          <h2 id="how-it-works">${isZh ? "核心接线步骤" : "Core Setup"}</h2>
          ${codeBlock("examples/vehicle-3d.html (excerpt)", `import { VehicleWorld } from "3a/vehicle";

const world = new VehicleWorld(document.getElementById("app"), {
  onHudUpdate(state) {
    // state.kmh, state.gear, state.rpm, state.surface, state.skillChain
  },
});
world.loadTrack(circuitData);
world.spawnRacers([
  { id: "player", isPlayer: true, model: playerMesh },
  { id: "ai-1", isPlayer: false, skill: 0.92, model: aiMesh },
]);
world.start();`, lang)}
        `;
      },
    },

    "tutorials/boss-2d": {
      group: { zh: "Tutorials", en: "Tutorials" },
      title: { zh: "2D 状态机与骨骼", en: "2D FSM & Reanim" },
      keywords: "tutorial 2d fsm playmaker boss CoachCanvas2D ReanimPlayer sandbox",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "2D 状态机 Boss 与骨骼" : "2D FSM & Reanim"}</h1>
          <p class="lead">${isZh ? "直接用经典 IIFE 包（<code>3a.2d.js</code> + <code>3a.coach2d.js</code>）在 Canvas 2D 上跑 PlayMaker 状态机和 2D 节奏提示轨道。" : "Run a data-driven 2D PlayMaker boss state machine and CoachCanvas2D rhythm lane directly on Canvas 2D."}</p>

          <h2 id="live-sandbox">${isZh ? "在线交互沙盒" : "Interactive Sandbox"}</h2>
          <p>${isZh ? "操作：<code>← →</code> 移动、<code>Z / Space</code> 跳跃、<code>X</code> 斩击、<code>C</code> 暗影冲刺（无敌帧）、<code>G</code> 开关陪练轨道、<code>R</code> 重置。" : "Controls: <code>← →</code> move, <code>Z / Space</code> jump, <code>X</code> slash, <code>C</code> dash (i-frames), <code>G</code> toggle coach lane, <code>R</code> reset."}</p>
          ${renderSandbox("./examples/boss-2d.html", "Sandbox 03 · examples/boss-2d.html", lang)}

          <h2 id="how-it-works">${isZh ? "扩展自定义状态动作" : "Extending Custom FSM Actions"}</h2>
          <p>${isZh ? "引擎不写死任何 Boss 技能。在游戏脚本里调用 <code>Fsm2D.action(name, def)</code> 注册动作，再把状态图 JSON 喂给 <code>Fsm2D.create()</code> 即可：" : "Register game-specific state actions with <code>Fsm2D.action(name, def)</code> and pass your state graph JSON to <code>Fsm2D.create()</code>:"}</p>
          ${codeBlock("examples/boss-2d.html (excerpt)", `const { Fsm2D, Kit2D, Coach } = window.ThreeA;

Fsm2D.action("BossTelegraph", {
  enter(a) { a.dur = a.p.duration || 0.65; a.elapsed = 0; },
  update(a) {
    a.elapsed += a.dt;
    if (a.elapsed >= a.dur) { a.event("STRIKE"); a.finish(); }
  },
});

const rt = Fsm2D.create(bossSceneJson, { api: encounterApi });
rt.load();`, lang)}
        `;
      },
    },

    "tutorials/fx-lab": {
      group: { zh: "Tutorials", en: "Tutorials" },
      title: { zh: "3A 战斗特效（刀光/雷电/水波）", en: "3A Combat VFX Arena" },
      keywords: "tutorial 3a vfx ripple water flame blade ribbon fractal lightning dissolve bloom hitstop",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "3A 战斗特效实验室（水波池 / 烈焰刀光 / 分形天雷）" : "3A Combat VFX Arena"}</h1>
          <p class="lead">${isZh ? "在一个暗夜祭坛里把动作游戏最核心的 3A 实时特效串在一起：实时二维波动方程水池、HDR 烈焰 <code>BladeRibbon</code>、分支分形天雷、<code>MaterialFx</code> 熔岩噪声溶解、高速弹跳火星、UE 无单位点光与 <code>TimeScaleStack</code> 顿帧震屏。" : "Combines a real-time 2D shallow-water ripple pool, HDR flame BladeRibbon, fractal branching lightning, MaterialFx lava dissolve, bouncing sparks, FlashLights, and TimeScaleStack hitstop."}</p>

          <h2 id="live-sandbox">${isZh ? "在线 3A 特效实验室" : "Live 3A VFX Arena"}</h2>
          <p>${isZh ? "直接<strong>点击水面</strong>激发物理涟漪；按 <code>1 / 2 / 3</code>（或点右侧按钮）释放烈焰重斩、紫霄分形天雷、熔岩余烬风暴；可切 <code>0.25x</code> 林克慢放细看每一帧刀光与火星弹跳。" : "<strong>Click the water</strong> for real-time ripples, press <code>1 / 2 / 3</code> for skills, or toggle <code>0.25x</code> Link-Time slow motion to inspect blade ribbons and sparks."}</p>
          ${renderSandbox("./examples/fx-lab-3d.html", "3A Combat VFX Lab · examples/fx-lab-3d.html", lang)}

          <h2 id="how-it-works">${isZh ? "核心接线方式" : "Core Setup"}</h2>
          ${codeBlock("examples/fx-lab-3d.html (excerpt)", `import { TimeScaleStack } from "3a/core";
import { PostProcessStack, patchFxMaterial, makeFxUniforms, BladeRibbon, FlipbookPool, FlashLights } from "3a/3d";

const fxUniforms = makeFxUniforms(rockTex, { ember: [7.5, 2.1, 0.25] });
patchFxMaterial(relicMat, fxUniforms, { rock: true });

const flameRibbon = new BladeRibbon(scene, gradTex, wispTex, { subdiv: 5, lifetime: 0.42 });
const sparks = new FlipbookPool(scene, sparkSheet, { cols: 4, rows: 2, maxCount: 360, groundHeight: () => 0.04 });
const flashes = new FlashLights(scene, 4, []);
const timeStack = new TimeScaleStack();
timeStack.playEffect("hitstop", { scale: 0.16, total: 0.06, blendOut: 0.08 });`, lang)}
        `;
      },
    },

    "tutorials/post-lut": {
      group: { zh: "Tutorials", en: "Tutorials" },
      title: { zh: "3A 电影光影与 3D LUT", en: "3A God Rays & 3D LUT" },
      keywords: "tutorial 3a lighting god rays volumetric wet stone gtao hdr bloom lut3d fbm sky",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "3A 电影光影圣殿（体积神光 / 湿石反射 / 3D LUT）" : "3A Cinematic Sanctuary (God Rays, Wet Stone & 3D LUT)"}</h1>
          <p class="lead">${isZh ? "实时演练电影级光影与后处理栈：斜射柱廊的体积丁达尔光束（God Rays）、fBm 有机噪声雨洼湿石镜面反射、悬浮发光尘埃、5 八度 fBm HDR 云海 + PMREM 反射、GTAO 接触阴影与 4 套 16³ 3D LUT 大片氛围。" : "Interactive lighting lab featuring volumetric God Rays, organic noise-shaped rain puddles, floating dust motes, 5-octave fBm HDR sky + PMREM, GTAO, HDR Bloom, and 4 procedural 16³ 3D LUT moods."}</p>

          <h2 id="live-sandbox">${isZh ? "在线 3A 光影实验室" : "Live 3A Lighting Lab"}</h2>
          <p>${isZh ? "点击右上角在「黄金圣殿 / 赛博霓虹 / 猩红血月 / 寒霜极光」间一键切换整套天光、体积光、Bloom 与 3D LUT 调色，并可随时开关 GTAO 对比接触阴影。" : "Switch between 4 complete lighting & 3D LUT moods, toggle GTAO contact shadows, and adjust God Rays and Bloom live."}</p>
          ${renderSandbox("./examples/post-lut-3d.html", "3A Lighting Lab · examples/post-lut-3d.html", lang)}

          <h2 id="how-it-works">${isZh ? "核心接线方式" : "Core Setup"}</h2>
          ${codeBlock("examples/post-lut-3d.html (excerpt)", `import { PostProcessStack, bakeGradientSkyTexture, createLut3DTexture } from "3a/3d";

const skyTex = bakeGradientSkyTexture({
  zenith: 0x102242, horizon: 0xd98e54,
  glow: { color: 0xffbc68, intensity: 1.05 },
  clouds: { coverage: 0.58, color: 0xf2cfa6, scale: 1.2 },
});
const post = new PostProcessStack(renderer, scene, camera, {
  samples: 2,
  gtao: { radius: 0.68, blendIntensity: 0.62 },
  bloom: { strength: 0.54, threshold: 1.18 },
  vignette: 0.32,
  lut: { texture: createLut3DTexture(lutBytes, 16), intensity: 0.92 },
});`, lang)}
        `;
      },
    },

    "tutorials/blood-pool": {
      group: { zh: "Tutorials", en: "Tutorials" },
      title: { zh: "血池与血液图形学", en: "Blood Pool & Decals" },
      keywords: "blood pool shallow water fresh blood refraction fresnel deferred blood stains body blood decals tiger shader api",
      render(lang) {
        const isZh = lang === "zh";
        const pipelineSvg = `<div class="diagram-box">
          <svg viewBox="0 0 800 198" role="img" aria-label="${isZh ? "互动血池与血液系统每帧渲染流程" : "Per-frame Blood Pool and Decal Rendering Pipeline"}">
            <defs>
              <marker id="bp-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 0 1 L 8 5 L 0 9 z" fill="var(--nv-green)"/>
              </marker>
            </defs>
            <!-- Stage 1 -->
            <rect x="16" y="18" width="174" height="162" rx="5" fill="var(--bg)" stroke="var(--border-strong)" stroke-width="1.2"/>
            <rect x="16" y="18" width="174" height="28" rx="5" fill="var(--nv-green-soft)"/>
            <text x="28" y="37" fill="var(--nv-green-deep)" font-size="12" font-weight="700" font-family="var(--font-sans)">1. ${isZh ? "物理场更新 (CPU)" : "Field Update (CPU)"}</text>
            <text x="28" y="66" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">ShallowWater</text>
            <text x="28" y="83" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 有限体积浅水波 + 泡沫" : "• Finite-volume waves"}</text>
            <text x="28" y="100" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 干石壁自动反射挡波" : "• Dry-cell wave reflection"}</text>
            <text x="28" y="126" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">FreshBlood</text>
            <text x="28" y="143" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 20Hz 拉普拉斯扩散淡出" : "• 20Hz diffusion &amp; fade"}</text>
            <text x="28" y="160" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 打包 RGBA8 / R8 纹理" : "• Pack RGBA8 / R8 textures"}</text>

            <line x1="190" y1="99" x2="212" y2="99" stroke="var(--nv-green)" stroke-width="1.8" marker-end="url(#bp-arrow)"/>

            <!-- Stage 2 -->
            <rect x="214" y="18" width="174" height="162" rx="5" fill="var(--bg)" stroke="var(--border-strong)" stroke-width="1.2"/>
            <rect x="214" y="18" width="174" height="28" rx="5" fill="var(--nv-green-soft)"/>
            <text x="226" y="37" fill="var(--nv-green-deep)" font-size="12" font-weight="700" font-family="var(--font-sans)">2. ${isZh ? "场景与深度快照" : "Opaque &amp; Snapshot"}</text>
            <text x="226" y="66" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">WaterFrame.capture</text>
            <text x="226" y="83" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 先画地形、石阶、角色" : "• Draw arena &amp; actors"}</text>
            <text x="226" y="100" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 进血池前拷颜色+深度" : "• Blit color + depth RT"}</text>
            <text x="226" y="126" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">PoolReflection</text>
            <text x="226" y="143" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• Layer 3 平面镜反射" : "• Layer 3 planar mirror"}</text>
            <text x="226" y="160" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 桌面 15Hz 节流刷新" : "• 15Hz desktop throttle"}</text>

            <line x1="388" y1="99" x2="410" y2="99" stroke="var(--nv-green)" stroke-width="1.8" marker-end="url(#bp-arrow)"/>

            <!-- Stage 3 -->
            <rect x="412" y="18" width="174" height="162" rx="5" fill="var(--bg)" stroke="var(--border-strong)" stroke-width="1.2"/>
            <rect x="412" y="18" width="174" height="28" rx="5" fill="var(--nv-green-soft)"/>
            <text x="424" y="37" fill="var(--nv-green-deep)" font-size="12" font-weight="700" font-family="var(--font-sans)">3. ${isZh ? "血池光学着色" : "Blood Pool Shading"}</text>
            <text x="424" y="66" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">patchBloodWater</text>
            <text x="424" y="83" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 顶点抬升 + 双尺度法线" : "• Vertex lift + dual normal"}</text>
            <text x="424" y="100" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 折射深度校验防光晕" : "• Depth-checked refraction"}</text>
            <text x="424" y="117" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• Beer-Lambert 波长吸收" : "• Beer-Lambert extinction"}</text>
            <text x="424" y="134" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 浮渣 + 鲜血 + 泡沫" : "• Floater + fresh + foam"}</text>
            <text x="424" y="151" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• Schlick Fresnel 混反射" : "• Schlick Fresnel mirror"}</text>

            <line x1="586" y1="99" x2="608" y2="99" stroke="var(--nv-green)" stroke-width="1.8" marker-end="url(#bp-arrow)"/>

            <!-- Stage 4 -->
            <rect x="610" y="18" width="174" height="162" rx="5" fill="var(--bg)" stroke="var(--border-strong)" stroke-width="1.2"/>
            <rect x="610" y="18" width="174" height="28" rx="5" fill="var(--nv-green-soft)"/>
            <text x="622" y="37" fill="var(--nv-green-deep)" font-size="12" font-weight="700" font-family="var(--font-sans)">4. ${isZh ? "干地与角色挂血" : "Floor &amp; Body Stains"}</text>
            <text x="622" y="66" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">DeferredBloodStains</text>
            <text x="622" y="83" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 反算深度贴合石阶折角" : "• Depth-reconstructed box"}</text>
            <text x="622" y="100" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 45s 湿红渐干成暗褐" : "• 45s wet red → dry brown"}</text>
            <text x="622" y="126" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">SkinnedBodyBlood</text>
            <text x="622" y="143" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 绑定空间存点防穿模" : "• Bind-space hit points"}</text>
            <text x="622" y="160" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 切面重力下淌 + 避石化" : "• Gravity drip + rock mask"}</text>
          </svg>
          <div class="diagram-caption">${isZh ? "整个系统复用了虎先锋卧虎寺的 1:1 血池算法，已抽离为 3a/3d 通用模块（packages/action-3d/ShallowBloodPool.js），不依赖外部贴图也能直接运行。" : "1:1 generalized from the Crouching Tiger Temple boss fight into 3a/3d (packages/action-3d/ShallowBloodPool.js) with built-in procedural fallback textures."}</div>
        </div>`;

        return `
          <h1>${isZh ? "互动血池与血液图形学" : "Interactive Blood Pool & Decals"}</h1>
          <p class="lead">${isZh ? "这一篇把《黑神话：悟空 · 虎先锋》卧虎寺里的整套血池和血液效果拆开讲清楚：为什么水波撞石头会反弹、鲜血怎么在池里散开、折射怎么去掉前景黑边、干地血渍怎么贴合台阶、角色身上的血怎么跟着骨骼动不乱涂，并给出 <code>3a/3d</code> 里可直接调用的完整接口。" : "A deep dive into the interactive blood pool, diffusing fresh blood, depth-validated refraction, deferred floor stains, and bind-space skinned body blood extracted from Tiger Vanguard into <code>3a/3d</code>."}</p>

          <h2 id="live-sandbox">${isZh ? "在线交互沙盒" : "Interactive Sandbox"}</h2>
          <p>${isZh ? "零外部素材卧虎寺实时实验室（内置程序化火焰火盆倒影、HDR 辉光、体积神光与蒙皮石虎挂血）：<strong>左键拖动</strong>在池面划水造浪或倾泻鲜血，<strong>右键拖动</strong>旋转镜头，按 <code>1 / 2 / 3</code> 释放「裂池重砸」「旋风血刃（击打石虎挂血）」「猩红血雨」，<code>WASD</code> 操控武僧蹚水，还可切换 3 套氛围并透视 <code>ShallowWater / FreshBlood</code> 原始数据纹理。" : "Zero-asset Crouching Tiger Temple lab with HDR bloom, shader fire braziers, god rays, and a skinned stone sentinel: <strong>LMB drag</strong> to ripple or pour blood, <strong>RMB drag</strong> to orbit, press <code>1 / 2 / 3</code> for Pool Slam / Crimson Slash (paints <code>SkinnedBodyBlood</code>) / Blood Rain, <code>WASD</code> to wade, or inspect the live <code>ShallowWater / FreshBlood</code> buffers."}</p>
          ${renderSandbox("./examples/blood-pool-3d.html", "Blood Pool Lab · examples/blood-pool-3d.html", lang)}

          <h2 id="pipeline">${isZh ? "每帧数据流" : "Per-Frame Pipeline"}</h2>
          ${pipelineSvg}

          <h2 id="shallow-water">${isZh ? "1. 浅水波浪：ShallowWater" : "1. Shallow-Water Waves: ShallowWater"}</h2>
          <p>${isZh ? "<strong>这步干啥</strong>：在池面上铺一张二维网格（桌面默认 <code>192×144</code>，手机 <code>128×96</code>），每个格子只存三个数：水面高度 <code>h</code>、垂向速度 <code>v</code>、泡沫 <code>foam</code>，用有限体积法算波浪往四周传播。" : "<strong>What it does</strong>: Solves the linearized shallow-water height equation on a 2D grid (default <code>192×144</code> desktop / <code>128×96</code> mobile) tracking height <code>h</code>, vertical velocity <code>v</code>, and foam."}</p>
          <ul>
            <li><strong>${isZh ? "为什么要按格子取 min(相邻水深)" : "Why face depth uses min(d_a, d_b)"}</strong>：${isZh ? "石阶和凸出水面的石头处水深为 0。两格交界处的通量用 <code>min(左水深, 右水深)</code> 乘高度差，干湿边界的通量自然就是 0——水波撞到石头和池壁会自动反射回来，绝不会穿墙跑到干地上。" : "Setting interface depth to <code>min(d_a, d_b)</code> forces zero flux across wet/dry borders, so waves reflect cleanly off rocks and steps without leaking onto dry ground."}</li>
            <li><strong>${isZh ? "为什么要算 CFL 固定步长" : "Why fixed CFL sub-stepping"}</strong>：${isZh ? "浅水波传播速度是 <code>√(g·d)</code>。代码启动时按最大水深自动算出稳定步长 <code>stepSize = min(1/60, 0.45 / √(9.81·d_max·(1/dx² + 1/dz²)))</code>，30fps 和 60fps 跑出来的波形完全一致，切后台回来也不会炸成 <code>NaN</code>。" : "Automatic CFL clamping guarantees identical waves at 30fps and 60fps and prevents blowups on long tab switches."}</li>
            <li><strong>${isZh ? "踩水冲量怎么做才不胀水" : "Zero-net-volume contact impulse"}</strong>：${isZh ? "角色踩水或砸地时，用的是「墨西哥帽」核函数 <code>(q - 1)·exp(-q)</code>（中心压下去、外圈抬起来），总水量基本不变，波纹一圈圈扩散更自然。" : "Each disturbance uses a Mexican-hat kernel <code>(q - 1)·exp(-q)</code> (depressed center, raised rim) so total pool volume stays roughly conserved."}</li>
            <li><strong>${isZh ? "怎么喂给 GPU" : "GPU packing"}</strong>：${isZh ? "每帧把中心差分法线 <code>(dh/dx, dh/dz)</code>、<code>foam</code> 和 <code>h</code> 打进一张 <code>RGBA8 DataTexture</code>：<code>R/G</code> 存坡度、<code>B</code> 存泡沫、<code>A</code> 存高度。" : "Packs finite-difference slopes into <code>RG</code>, foam into <code>B</code>, and height into <code>A</code> of a single <code>RGBA8 DataTexture</code>."}</li>
          </ul>

          <h2 id="fresh-blood">${isZh ? "2. 鲜血扩散：FreshBlood" : "2. Diffusing Fresh Blood: FreshBlood"}</h2>
          <p>${isZh ? "<strong>这步干啥</strong>：打中敌人溅进池子的新鲜血液，一开始是亮红浓稠的一团，然后顺着池水慢慢晕开，大约 45 秒淡回原本的暗褐血池颜色。" : "<strong>What it does</strong>: Tracks fresh blood density (0..1) per wet cell, spreading via explicit Laplacian diffusion and exponentially fading back into the aged pool."}</p>
          <ul>
            <li><strong>${isZh ? "为什么单独跑 20Hz 而不是 60Hz" : "Why 20Hz with automatic sleep"}</strong>：${isZh ? "血液晕开很慢，20Hz 更新肉眼完全平滑；并且当所有格子的浓度都小于 <code>0.002</code> 时直接把 <code>active</code> 置 <code>false</code> 停算，平时 0 CPU 开销。" : "20Hz diffusion looks smooth while saving CPU, and once every cell drops below <code>0.002</code> it sleeps with zero per-frame cost."}</li>
            <li><strong>${isZh ? "不会染到干地上" : "Wet-cell isolation"}</strong>：${isZh ? "拉普拉斯扩散只累加同样是湿格（<code>depth &gt;= 0.035m</code>）的邻居，碰到石头自动绕开。" : "Diffusion fluxes only cross into wet neighbors (<code>depth &gt;= 0.035m</code>), keeping emergent stones clean."}</li>
          </ul>

          <h2 id="water-optics">${isZh ? "3. 水面光学与反射：patchBloodWaterShader &amp; PoolReflection" : "3. Water Optics &amp; Reflection"}</h2>
          <p>${isZh ? "直接挂在 Three.js 原生 <code>MeshStandardMaterial</code> 的 <code>onBeforeCompile</code> 上，保留场景里所有阴影和 PBR 光照，再叠上血池光学：" : "Injected into Three.js <code>MeshStandardMaterial</code> via <code>onBeforeCompile</code> so sun shadows and PBR lighting stay intact:"}</p>
          <ul>
            <li><strong>${isZh ? "修掉折射常见的「前景光晕」毛病" : "Fixing refraction foreground halos"}</strong>：${isZh ? "普通屏幕折射按法线偏移 UV 去采背景图，很容易把站在水里的角色小腿也拉歪进水面里。这里先读 <code>poolSceneDepth</code> 校验偏移后的像素是不是真的在水面后面；如果采到了前景物体，就退回未偏移的当前像素。" : "Validates the refracted UV against <code>poolSceneDepth</code>; if the offset hits a foreground object in front of the water surface, it falls back to the unperturbed screen UV."}</li>
            <li><strong>${isZh ? "Beer-Lambert 深度透红" : "Beer-Lambert absorption"}</strong>：${isZh ? "按视线穿过水体的真实厚度计算吸收 <code>exp(-pathLength * vec3(6.5, 14.0, 18.0))</code>——红光衰减慢、绿蓝光衰减极快，浅边能隐约透出池底石块，深处自然变暗红不透明。" : "Uses wavelength-dependent extinction <code>exp(-path * vec3(6.5, 14.0, 18.0))</code> so red penetrates further than green/blue, revealing shallow stones while deep water turns opaque dark crimson."}</li>
            <li><strong>${isZh ? "浮渣、鲜血与 15Hz 平面镜" : "Floaters, fresh blood &amp; 15Hz mirror"}</strong>：${isZh ? "两层反向流动的法线贴图自带高度通道，顺手拉出水面浮渣；叠加 <code>FreshBlood</code> 的暗红血膜（同时压低粗糙度显得更粘亮）；最后用 Schlick Fresnel（<code>F0 = 0.04</code>）混入桌面端 <code>PoolReflection</code>（Layer 3 独立平面镜，15Hz 节流）或移动端带天空遮蔽的环境反射。" : "Dual scrolling detail normals supply both ripples and floater masks; fresh blood reddens and smooths the film; Schlick Fresnel (<code>F0 = 0.04</code>) blends the 15Hz Layer-3 planar reflector on desktop or sky-occluded envMap on mobile."}</li>
          </ul>

          <h2 id="decals-and-body">${isZh ? "4. 干地血渍与贴身血迹：DeferredBloodStains &amp; SkinnedBodyBlood" : "4. Floor Decals &amp; Skinned Body Blood"}</h2>
          <ul>
            <li><strong>${isZh ? "干地血渍为什么不浮空穿模（DeferredBloodStains）" : "Why floor stains wrap steps cleanly"}</strong>：${isZh ? "如果直接贴一张平面四边形，在台阶和碎石上一定会悬空或穿帮。这里为每滩血画一个背面剔除（<code>BackSide</code>）的 3D 盒子，片元里从 <code>WaterFrame</code> 的深度图反算像素的世界坐标，投影回盒子局部空间——血渍严丝合缝包在石阶折角上；再用 <code>dFdx/dFdy</code> 算出真实法线，只涂朝上的面，不把竖直墙面拉花。血落进池区时自动转交 <code>BloodPool.addBlood()</code>，干地上则 45 秒内从湿红干成褐红。" : "Renders instanced <code>BackSide</code> decal boxes, reconstructs world position from the depth snapshot, rejects steep vertical walls via <code>dFdx/dFdy</code>, routes wet hits straight into <code>BloodPool.addBlood()</code>, and dries dry-stone stains over 45 seconds."}</li>
            <li><strong>${isZh ? "贴身血迹为什么不蹭到别的肢体（SkinnedBodyBlood）" : "Why body blood never smears across limbs"}</strong>：${isZh ? "如果把血渍绑在骨骼原点上，关节弯折时会错位，或者贴到挥过旁边的手臂上。<code>SkinnedBodyBlood</code> 在受击瞬间对受击点做一次蒙皮顶点查找，把血渍中心、法线和重力下淌方向存回<strong>绑定姿势空间（Bind Space）</strong>，片元着色器里直接在绑定空间算距离和流淌条纹——无论角色怎么翻滚、挥拳，血渍都死死焊在挨打的那块皮肉上，而且自动乘上 <code>1 - rockWeight</code> 避开石化皮肤。" : "Stores hit centers, normals, and tangent-projected gravity drip vectors in the rig's bind space rather than on bone axes, so stains deform with multi-bone skinning, never smear onto passing limbs, and fade under petrification (<code>rockWeight</code>)."}</li>
          </ul>

          <h2 id="key-params">${isZh ? "核心参数速查" : "Key Parameters"}</h2>
          <div class="table-wrap">
          <table class="doc-table">
            <thead>
              <tr><th>${isZh ? "模块" : "Module"}</th><th>${isZh ? "关键参数" : "Key Constants"}</th><th>${isZh ? "作用" : "Effect"}</th></tr>
            </thead>
            <tbody>
              <tr><td><code>ShallowWater</code></td><td><code>192×144</code> (PC) / <code>128×96</code> (Mobile)${isZh ? "，阻尼" : ", damping"} <code>exp(-1.05·dt)</code></td><td>${isZh ? "控制波浪细腻度与衰减速度" : "Wave grid resolution and exponential damping"}</td></tr>
              <tr><td><code>FreshBlood</code></td><td><code>diffusion = 0.05</code>，<code>fade = 45s</code>，<code>rate = 20Hz</code></td><td>${isZh ? "鲜血在池水中的扩散速度和淡回旧池时长" : "Fresh blood spread speed and fade duration"}</td></tr>
              <tr><td><code>patchBloodWaterShader</code></td><td>${isZh ? "吸收" : "Absorption"} <code>[6.5, 14.0, 18.0]</code>, <code>F0 = 0.04</code>${isZh ? "，浮渣不透明度" : ", floater opacity"} <code>0.88</code></td><td>${isZh ? "浅边透石、深处暗红与镜面菲涅尔反射比例" : "Depth absorption, Fresnel F0, and floater coverage"}</td></tr>
              <tr><td><code>PoolReflection</code></td><td><code>512×288</code>${isZh ? "，" : ", "}<code>15Hz</code> ${isZh ? "节流" : "throttle"}, <code>Layer 3</code></td><td>${isZh ? "只反射近景建筑与角色，跳过粒子与阴影重算" : "Planar reflection of nearby scenery and characters"}</td></tr>
              <tr><td><code>DeferredBloodStains</code></td><td>${isZh ? "盒高" : "Box height"} <code>±0.35m</code>${isZh ? "，最大半径" : ", max radius"} <code>1.6m</code>${isZh ? "，干涸" : ", dry in"} <code>45s</code>${isZh ? "，" : ", "}<code>Multiply</code> ${isZh ? "混合" : "blend"}</td><td>${isZh ? "保留石面自身光影，避免叠加过曝" : "Preserves ground lighting while drying wet red to brown"}</td></tr>
              <tr><td><code>SkinnedBodyBlood</code></td><td>${isZh ? "桌面" : "Desktop"} <code>24</code> ${isZh ? "槽" : "slots"} / ${isZh ? "手机" : "mobile"} <code>12</code> ${isZh ? "槽，晕开" : "slots, spread"} <code>0.45s</code>${isZh ? "，下淌" : ", drip"} <code>6.5s</code>${isZh ? "，干涸" : ", dry"} <code>40s</code></td><td>${isZh ? "满槽时自动顶掉最淡最干的旧血迹" : "Evicts the weakest/driest stain when full"}</td></tr>
            </tbody>
          </table>
          </div>

          <h2 id="api-reference">${isZh ? "3a/3d 接口说明" : "3a/3d API Reference"}</h2>
          <p>${isZh ? "全部 8 个接口均从 <code>3a/3d</code>（源码 <code>packages/action-3d/ShallowBloodPool.js</code>）直接导出，不耦合任何具体游戏对象：" : "All 8 exports are available from <code>3a/3d</code> (source: <code>packages/action-3d/ShallowBloodPool.js</code>) with zero game-specific coupling:"}</p>
          <div class="table-wrap">
          <table class="doc-table">
            <thead>
              <tr><th>${isZh ? "导出符号" : "Export"}</th><th>${isZh ? "核心方法 / 签名" : "Core Methods &amp; Signature"}</th><th>${isZh ? "职责" : "Responsibility"}</th></tr>
            </thead>
            <tbody>
              <tr>
                <td><code>BloodPool</code></td>
                <td><code>new BloodPool({ scene, renderer, boundsMin, boundsMax, height, sampleGround, waterFrame, waveTexture?, reflection? })</code><br><code>.disturb(pos, strength?)</code> · <code>.addBlood(amount, pos, radius?)</code> · <code>.update(dt, actors?)</code> · <code>.surfaceAt(pos)</code> · <code>.reset()</code> · <code>.dispose()</code></td>
                <td>${isZh ? "一站式血池总控：采样深度遮罩、驱动浅水波/鲜血/反射并挂载渲染网格。" : "High-level pool controller managing depth mask, waves, fresh blood, reflection, and mesh."}</td>
              </tr>
              <tr>
                <td><code>ShallowWater</code></td>
                <td><code>new ShallowWater(cols, rows, width, length, depths, opts?)</code><br><code>.impulse(x, z, strength?, radius?)</code> · <code>.update(dt)</code> · <code>.reset()</code></td>
                <td>${isZh ? "独立 2D 有限体积浅水波求解器，可脱离 Three.js 单独单测。" : "Standalone 2D finite-volume shallow-water solver; headless-testable."}</td>
              </tr>
              <tr>
                <td><code>FreshBlood</code></td>
                <td><code>new FreshBlood(cols, rows, dx, dz, depths, opts?)</code><br><code>.add(x, z, amount, radius)</code> · <code>.update(dt)</code> · <code>.reset()</code></td>
                <td>${isZh ? "湿格限定拉普拉斯鲜血扩散场，输出单通道 <code>Uint8Array</code>。" : "Wet-cell Laplacian fresh-blood diffusion field."}</td>
              </tr>
              <tr>
                <td><code>PoolReflection</code></td>
                <td><code>new PoolReflection(opts)</code><br><code>.includeObject(obj)</code> · <code>.render(renderer, scene, camera)</code> · <code>.reset()</code> · <code>.dispose()</code></td>
                <td>${isZh ? "Layer 3 节流平面镜反射，支持按距离筛选参与反射的建筑与角色。" : "Throttled Layer-3 planar reflector with distance-filtered scenery."}</td>
              </tr>
              <tr>
                <td><code>DeferredBloodStains</code></td>
                <td><code>new DeferredBloodStains({ scene, camera, waterFrame, sampleGround, bloodPool?, max? })</code><br><code>.land(point, radius?, amount?, delay?)</code> · <code>.add(point, normal, radius?, amount?)</code> · <code>.update(dt)</code> · <code>.reset()</code></td>
                <td>${isZh ? "干地延迟盒血渍贴花；落水自动转给 <code>bloodPool.addBlood()</code>。" : "Depth-reconstructed dry-floor blood decals with pool handoff."}</td>
              </tr>
              <tr>
                <td><code>SkinnedBodyBlood</code></td>
                <td><code>new SkinnedBodyBlood(modelRoot, { max?, mobile?, bodyMaterialPattern?, furMaterialPattern?, getAttackerPosition? })</code><br><code>.hit(worldPoint, strength?, attackerPos?)</code> · <code>.update(dt)</code> · <code>.reset()</code></td>
                <td>${isZh ? "骨骼绑定空间贴身血迹与重力流淌，兼容皮肤石化 <code>rockWeight</code>。" : "Bind-space skinned-mesh wounds with gravity drips and rock masking."}</td>
              </tr>
              <tr>
                <td><code>patchBloodWaterShader</code></td>
                <td><code>patchBloodWaterShader(shader, opts?)</code></td>
                <td>${isZh ? "给 <code>MeshStandardMaterial</code> 注入血池顶点/片元光学着色，可覆写吸收率、浮渣和鲜血色。" : "Patches <code>MeshStandardMaterial</code> with customizable blood-pool optics."}</td>
              </tr>
              <tr>
                <td><code>makeProceduralWaveTexture</code></td>
                <td><code>makeProceduralWaveTexture(size = 256)</code></td>
                <td>${isZh ? "零外部贴图时生成周期性法线 + 高度 <code>DataTexture</code>。" : "Generates a tileable procedural normal+height fallback texture."}</td>
              </tr>
            </tbody>
          </table>
          </div>

          <h2 id="quickstart-code">${isZh ? "最小接入代码" : "Minimal Integration"}</h2>
          ${codeBlock("blood-pool-setup.js", `import { BloodPool, DeferredBloodStains, SkinnedBodyBlood } from "3a/3d";

// 1. Create the shallow-water blood pool (uses procedural wave texture if waveTexture is omitted)
const pool = new BloodPool({
  scene,
  renderer,
  boundsMin: [-18, 22],
  boundsMax: [18, 56],
  height: -5.9725,
  sampleGround: (x, z) => collisionWorld.groundAt(x, z),
  waterFrame,                       // supplies snapshot.texture, snapshot.depthTexture & capture()
  reflection: !isMobile,
  reflectionScenery: arenaRoot,
});

// 2. Dry-floor deferred blood decals (wet hits automatically feed pool.addBlood)
const stains = new DeferredBloodStains({
  scene, camera, waterFrame,
  sampleGround: (x, z) => collisionWorld.groundAt(x, z),
  bloodPool: pool,
});

// 3. Bind-space persistent blood on a skinned boss mesh
const bodyBlood = new SkinnedBodyBlood(bossRoot, {
  bodyMaterialPattern: /body|skin/i,
  furMaterialPattern: /hair|fur/i,
});

// On weapon impact:
bodyBlood.hit(hitPoint, 1.0, playerPos);
stains.land(hitPoint, 0.55, 0.8);

// Each frame:
pool.update(dt, [
  { position: player.pos, mesh: player.root, strength: 0.38 },
  { position: boss.pos,   mesh: boss.root,   strength: 0.65 },
]);
stains.update(dt);
bodyBlood.update(dt);`, lang)}
        `;
      },
    },

    "tutorials/compression": {
      group: { zh: "Tutorials", en: "Tutorials" },
      title: { zh: "资产压缩与流式解包管线", en: "Asset Compression & Streaming" },
      keywords: "tutorial compression optimize WKC1 3AGP SSPK meshopt gltfpack webp texel density gzip DecompressionStream",
      render(lang) {
        const isZh = lang === "zh";
        const flowSvg = `<div class="diagram-box">
          <svg viewBox="0 0 800 186" role="img" aria-label="${isZh ? "3a.js 离线压缩与浏览器零拷贝解压流程" : "3a.js Offline Compression and Browser Zero-Copy Streaming Pipeline"}">
            <defs>
              <marker id="cp-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 0 1 L 8 5 L 0 9 z" fill="var(--nv-green)"/>
              </marker>
            </defs>
            <rect x="14" y="16" width="176" height="154" rx="5" fill="var(--bg)" stroke="var(--border-strong)" stroke-width="1.2"/>
            <rect x="14" y="16" width="176" height="28" rx="5" fill="var(--nv-green-soft)"/>
            <text x="26" y="35" fill="var(--nv-green-deep)" font-size="12" font-weight="700" font-family="var(--font-sans)">1. ${isZh ? "视距纹素预算" : "Texel Budget"}</text>
            <text x="26" y="62" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">compressTextures</text>
            <text x="26" y="81" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 算 UV 密度 × 相机最近距离" : "• UV density × cam distance"}</text>
            <text x="26" y="99" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 近景 4× 保护 + Alpha 保真" : "• 4× near prio + alpha lock"}</text>
            <text x="26" y="117" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 远景优先对半砍 + WebP" : "• Halve far first + WebP"}</text>
            <text x="26" y="135" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 负缩放节点预烘焙防黑面" : "• Bake mirrored scales"}</text>

            <line x1="190" y1="93" x2="212" y2="93" stroke="var(--nv-green)" stroke-width="1.8" marker-end="url(#cp-arrow)"/>

            <rect x="214" y="16" width="176" height="154" rx="5" fill="var(--bg)" stroke="var(--border-strong)" stroke-width="1.2"/>
            <rect x="214" y="16" width="176" height="28" rx="5" fill="var(--nv-green-soft)"/>
            <text x="226" y="35" fill="var(--nv-green-deep)" font-size="12" font-weight="700" font-family="var(--font-sans)">2. ${isZh ? "网格 / 碰撞 / 动画量化" : "Mesh &amp; Anim Codecs"}</text>
            <text x="226" y="62" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">gltfpack + WKC1</text>
            <text x="226" y="81" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• KHR_meshopt + 顶点量化" : "• KHR_meshopt + quantize"}</text>
            <text x="226" y="99" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 骨骼 30Hz 重采样剔静态轨" : "• 30Hz anim + drop static"}</text>
            <text x="226" y="117" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• WKC1 逐位焊接无损碰撞" : "• Bitwise lossless WKC1"}</text>
            <text x="226" y="135" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 84.6 万三角压至 4.1 MB" : "• 846k tris -> 4.1 MB"}</text>

            <line x1="390" y1="93" x2="412" y2="93" stroke="var(--nv-green)" stroke-width="1.8" marker-end="url(#cp-arrow)"/>

            <rect x="414" y="16" width="176" height="154" rx="5" fill="var(--bg)" stroke="var(--border-strong)" stroke-width="1.2"/>
            <rect x="414" y="16" width="176" height="28" rx="5" fill="var(--nv-green-soft)"/>
            <text x="426" y="35" fill="var(--nv-green-deep)" font-size="12" font-weight="700" font-family="var(--font-sans)">3. ${isZh ? "紧凑二进制分包" : "Binary Containers"}</text>
            <text x="426" y="62" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">3AGP · SSPK · .gz</text>
            <text x="426" y="81" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 3AGP 合并数百碎 GLB" : "• 3AGP merges tiny GLBs"}</text>
            <text x="426" y="99" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• SSPK 合并 2D 帧与音效" : "• SSPK packs 2D sprites"}</text>
            <text x="426" y="117" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• Gzip / Brotli 二次压缩" : "• Gzip / Brotli framing"}</text>
            <text x="426" y="135" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• JSON 摆放表省掉 92.4%" : "• 92.4% smaller JSONs"}</text>

            <line x1="590" y1="93" x2="612" y2="93" stroke="var(--nv-green)" stroke-width="1.8" marker-end="url(#cp-arrow)"/>

            <rect x="614" y="16" width="172" height="154" rx="5" fill="var(--bg)" stroke="var(--border-strong)" stroke-width="1.2"/>
            <rect x="614" y="16" width="172" height="28" rx="5" fill="var(--nv-green-soft)"/>
            <text x="626" y="35" fill="var(--nv-green-deep)" font-size="12" font-weight="700" font-family="var(--font-sans)">4. ${isZh ? "浏览器流式零拷贝" : "Browser Zero-Copy"}</text>
            <text x="626" y="62" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">AssetManager</text>
            <text x="626" y="81" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• DecompressionStream 解压" : "• Native gzip inflation"}</text>
            <text x="626" y="99" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• ArrayBuffer 原地切视图" : "• Zero-copy typed views"}</text>
            <text x="626" y="117" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• ReadableStream 边下边吐" : "• Chunked SSPK streaming"}</text>
            <text x="626" y="135" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• X-Raw-Length 精准进度" : "• Exact progress bar"}</text>
          </svg>
        </div>`;

        return `
          <h1>${isZh ? "资产压缩与零拷贝流式解包（3a/optimize）" : "Asset Compression & Zero-Copy Streaming (3a/optimize)"}</h1>
          <p class="lead">${isZh ? "为什么几十 GB 的主机动作游戏和大城市能塞进几十 MB 并在网页秒开？这一篇把 <code>3a/optimize</code> 离线压缩管线与浏览器端零拷贝解码器完整摊开讲清。" : "How multi-gigabyte 3D arenas, 1280m open-world cities, and 2D boss packs shrink down to fast web bundles via <code>3a/optimize</code> and zero-copy browser decoders."}</p>

          <h2 id="live-lab">${isZh ? "在线压缩实验室（实时 3AGP + Gzip + 纹素预算热力图）" : "Interactive Compression Lab"}</h2>
          <p>${isZh ? "拖动右侧「战斗相机可达半径」与「全场贴图总预算」滑块：绿色光圈内的近景地面享受 <code>4×</code> 保护权重保持 <code>2048px</code>（红），外围城墙与远塔优先自动降档到 <code>512~128px</code>（绿/蓝/紫）；同时页面实时运行 <code>encodeGeometryPack → CompressionStream('gzip') → gunzipBytes → parseGeometryPack</code> 并校验顶点误差为 <code>0</code>。" : "Drag the play-radius and texture-budget sliders to watch distant towers step down to 256/128px first while the combat courtyard stays crisp at 2048px, alongside a live <code>3AGP + Gzip</code> zero-copy round-trip benchmark."}</p>
          ${renderSandbox("./examples/compression-lab.html", "Compression Lab · examples/compression-lab.html", lang)}

          <h2 id="pipeline">${isZh ? "四步全链路架构" : "Four-Stage Pipeline"}</h2>
          ${flowSvg}

          <h2 id="benchmarks">${isZh ? "6 款实战游戏真实压缩账本" : "Production Compression Benchmarks"}</h2>
          <div class="table-wrap">
            <table class="doc-table">
              <thead>
                <tr>
                  <th>${isZh ? "项目 / 资产" : "Asset / Game"}</th>
                  <th>${isZh ? "原始规模" : "Raw Input"}</th>
                  <th>${isZh ? "网页终态" : "Web Output"}</th>
                  <th>${isZh ? "核心算法" : "Primary Codec"}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>${isZh ? "卧虎寺碰撞网格 (<code>collision.bin</code>)" : "Temple Collision (<code>collision.bin</code>)"}</td>
                  <td><code>14.92 MB</code> ${isZh ? "(84.6 万三角)" : "(846k tris)"}</td>
                  <td><strong><code>4.14 MB</code> (27.7%)</strong></td>
                  <td><code>WKC1</code> ${isZh ? "逐位精确焊接 + Meshopt 无损流" : "Bitwise weld + lossless Meshopt"}</td>
                </tr>
                <tr>
                  <td>${isZh ? "哥谭 89 个街区几何包 (<code>*.gpack.gz</code>)" : "Gotham 89 City Chunks (<code>*.gpack.gz</code>)"}</td>
                  <td><code>144.1 MB</code> ${isZh ? "(3,540 模型)" : "(3,540 models)"}</td>
                  <td><strong><code>40.6 MB</code> (28.2%)</strong></td>
                  <td><code>3AGP</code> ${isZh ? "零拷贝合包 + <code>Uint16</code> 索引 + Gzip" : "Zero-copy pack + <code>Uint16</code> idx + Gzip"}</td>
                </tr>
                <tr>
                  <td>${isZh ? "哥谭 88 个实例摆放表 (<code>*.json.gz</code>)" : "Gotham 88 Placement Tables (<code>*.json.gz</code>)"}</td>
                  <td><code>122.9 MB</code> ${isZh ? "(18.2 万实例)" : "(182k instances)"}</td>
                  <td><strong><code>9.4 MB</code> (7.6%)</strong></td>
                  <td>${isZh ? "透明 <code>DecompressionStream('gzip')</code>" : "Transparent <code>DecompressionStream('gzip')</code>"}</td>
                </tr>
                <tr>
                  <td>${isZh ? "悟空 81 条棍势动画 (<code>stances.glb</code>)" : "81 Staff Montages (<code>stances.glb</code>)"}</td>
                  <td>81 ${isZh ? "条全身骨骼" : "full-body clips"}</td>
                  <td><strong><code>3.74 MB</code> ${isZh ? "(~46 KB/条)" : "(~46 KB/clip)"}</strong></td>
                  <td>${isZh ? "模型/动作拆包 + 30Hz 量化 + 剔除静态轨" : "Meshless GLB + 30Hz quantize + drop static"}</td>
                </tr>
                <tr>
                  <td>${isZh ? "荒野大飞车 864 块地形" : "Wilderness Rally 864 Terrain Tiles"}</td>
                  <td>864 ${isZh ? "块 3D 地形网格" : "3D terrain tiles"}</td>
                  <td><strong><code>256 KB</code></strong></td>
                  <td><code>Float32</code> ${isZh ? "二维高度场 + 前端实时铺网混合" : "2D heightfield + procedural splat mesh"}</td>
                </tr>
                <tr>
                  <td>${isZh ? "植物大战僵尸：我是僵尸整包" : "PvZ: I, Zombie Full Game"}</td>
                  <td><code>main.pak</code> ${isZh ? "全骨骼/贴图/音效" : "all rigs/sprites/audio"}</td>
                  <td><strong><code>8.6 MB</code></strong></td>
                  <td><code>.reanim</code> ${isZh ? "2D 骨骼矩阵插值代替序列帧" : "2D affine bone tracks instead of frame sheets"}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <h2 id="cli-and-api">${isZh ? "一键命令行与代码调用" : "CLI & Programmatic Usage"}</h2>
          ${codeBlock(isZh ? "1. CLI 一键压缩整个游戏目录" : "1. Compress a Whole Game Directory from the CLI", isZh ? `# 自动扫描 .glb（视距纹素预算 WebP + gltfpack 量化）、collision.bin（WKC1 无损）和 *.anims.json
bun bin/3a.mjs optimize ./my-game/assets --arena-texture-budget 15` : `# Scans .glb files (texel-budget WebP + gltfpack quantization), collision.bin (lossless WKC1) and *.anims.json
bun bin/3a.mjs optimize ./my-game/assets --arena-texture-budget 15`, lang)}

          ${codeBlock(isZh ? "2. 在代码里调用 WKC1 / 3AGP / SSPK 编解码" : "2. Call the WKC1 / 3AGP / SSPK Codecs from Code", `import {
  encodeCollisionBinary,
  encodeGeometryPack, parseGeometryPack,
  encodeAssetPack, writeAssetPackFile,
  optimizeGlbFile,
} from "3a/optimize";
import { gunzipBytes } from "3a/core";
import { parseCollisionBinary } from "3a/3d";
import { streamAssetPack } from "3a/2d";

// A) Losslessly compress the collision mesh -> feed it straight to MeshoptDecoder in the browser
const wkc1Bytes = await encodeCollisionBinary({ pos: float32Xyz, idx: uint32Tris });
const collisionGeo = parseCollisionBinary(wkc1Bytes, MeshoptDecoder);

// B) Pack hundreds of small meshes into one 3AGP file -> zero-copy TypedArray views in the browser
const gpackBytes = encodeGeometryPack({ pillar: [{ geometry: pillarGeo, matName: "Stone" }] });
const meshes = parseGeometryPack(await gunzipBytes(gpackBytes));

// C) Pack 2D sprite sheets and audio into a streaming SSPK pack -> one file at a time in the browser
await writeAssetPackFile("./game", ["sprites/idle_0.webp", "sfx/slash.ogg"], "./packs/common.pack");
await streamAssetPack("./packs/common.pack", (path, bytesView) => { /* fires as soon as each file arrives */ });`, lang)}
        `;
      },
    },

    "tutorials/command-reading-ai": {
      group: { zh: "Tutorials", en: "Tutorials" },
      title: { zh: "纯代码读指令与博弈反制 AI", en: "Pure-Code Command-Reading AI" },
      keywords: "tutorial pure code ai command reading markov chain path signature levy area dtw ngram trie mcts rhea fighting game opponent modeling",
      render(lang) {
        const isZh = lang === "zh";
        const aiPipelineSvg = `<div class="diagram-box">
          <svg viewBox="0 0 800 198" role="img" aria-label="${isZh ? "纯代码读玩家指令与前向博弈反制每步流程" : "Pure-code player command reading and forward counter-planning pipeline"}">
            <defs>
              <marker id="ai-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 0 1 L 8 5 L 0 9 z" fill="var(--nv-green)"/>
              </marker>
            </defs>
            <!-- Stage 1 -->
            <rect x="16" y="18" width="174" height="162" rx="5" fill="var(--bg)" stroke="var(--border-strong)" stroke-width="1.2"/>
            <rect x="16" y="18" width="174" height="28" rx="5" fill="var(--nv-green-soft)"/>
            <text x="28" y="37" fill="var(--nv-green-deep)" font-size="12" font-weight="700" font-family="var(--font-sans)">1. ${isZh ? "环形缓冲与搓招解析" : "Ring Buffer &amp; DFA"}</text>
            <text x="28" y="66" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">MotionCommandParser</text>
            <text x="28" y="84" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 60 帧环形队列存按键" : "• 60f ring input buffer"}</text>
            <text x="28" y="102" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 容错匹配 236P / 623P" : "• Non-strict 236P / 623P"}</text>
            <text x="28" y="120" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 超帧窗口自动作废防误触" : "• Frame-window expiry"}</text>
            <text x="28" y="146" fill="var(--text)" font-size="11" font-weight="600" font-family="var(--font-mono)">O(C·W) &lt; 0.01ms</text>

            <line x1="190" y1="99" x2="212" y2="99" stroke="var(--nv-green)" stroke-width="1.8" marker-end="url(#ai-arrow)"/>

            <!-- Stage 2 -->
            <rect x="214" y="18" width="174" height="162" rx="5" fill="var(--bg)" stroke="var(--border-strong)" stroke-width="1.2"/>
            <rect x="214" y="18" width="174" height="28" rx="5" fill="var(--nv-green-soft)"/>
            <text x="226" y="37" fill="var(--nv-green-deep)" font-size="12" font-weight="700" font-family="var(--font-sans)">2. ${isZh ? "走位几何意图识别" : "Trajectory Intent"}</text>
            <text x="226" y="66" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">PathSig + Stream DTW</text>
            <text x="226" y="84" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 二阶黎维面积抓弯曲方向" : "• Depth-2 Levy signed area"}</text>
            <text x="226" y="102" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 快慢走位弹性对齐不敏感" : "• Speed-invariant warping"}</text>
            <text x="226" y="120" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 落地前提前算出跳入概率" : "• Early prefix recognition"}</text>
            <text x="226" y="146" fill="var(--text)" font-size="11" font-weight="600" font-family="var(--font-mono)">IJCAI 2026</text>

            <line x1="388" y1="99" x2="410" y2="99" stroke="var(--nv-green)" stroke-width="1.8" marker-end="url(#ai-arrow)"/>

            <!-- Stage 3 -->
            <rect x="412" y="18" width="174" height="162" rx="5" fill="var(--bg)" stroke="var(--border-strong)" stroke-width="1.2"/>
            <rect x="412" y="18" width="174" height="28" rx="5" fill="var(--nv-green-soft)"/>
            <text x="424" y="37" fill="var(--nv-green-deep)" font-size="12" font-weight="700" font-family="var(--font-sans)">3. ${isZh ? "连招肌肉记忆统计" : "Habit Probability"}</text>
            <text x="424" y="66" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">Markov / N-Gram Trie</text>
            <text x="424" y="84" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 按近/中/远距离分桶建树" : "• Context-bucketed Trie"}</text>
            <text x="424" y="102" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 滑动窗口 + γ 指数遗忘" : "• Window + γ time decay"}</text>
            <text x="424" y="120" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 变阶退避防冷启动稀疏" : "• N → 1 backoff smoothing"}</text>
            <text x="424" y="146" fill="var(--text)" font-size="11" font-weight="600" font-family="var(--font-mono)">COTB 2026</text>

            <line x1="586" y1="99" x2="608" y2="99" stroke="var(--nv-green)" stroke-width="1.8" marker-end="url(#ai-arrow)"/>

            <!-- Stage 4 -->
            <rect x="610" y="18" width="174" height="162" rx="5" fill="var(--bg)" stroke="var(--border-strong)" stroke-width="1.2"/>
            <rect x="610" y="18" width="174" height="28" rx="5" fill="var(--nv-green-soft)"/>
            <text x="622" y="37" fill="var(--nv-green-deep)" font-size="12" font-weight="700" font-family="var(--font-sans)">4. ${isZh ? "前向推演选克制解" : "Forward Counter Search"}</text>
            <text x="622" y="66" fill="var(--text)" font-size="11.5" font-weight="600" font-family="var(--font-mono)">MCTS / RHEA + FrameSim</text>
            <text x="622" y="84" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 绝不偷看玩家当帧按键" : "• Zero cheating input peek"}</text>
            <text x="622" y="102" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 按 N-Gram 表采样对手招" : "• Rollouts sample N-Gram"}</text>
            <text x="622" y="120" fill="var(--text-secondary)" font-size="11" font-family="var(--font-sans)">${isZh ? "• 算发生/无敌/硬直选最优" : "• Exact frame-data punish"}</text>
            <text x="622" y="146" fill="var(--text)" font-size="11" font-weight="600" font-family="var(--font-mono)">IEEE CoG</text>
          </svg>
          <div class="diagram-caption">${isZh ? "整套管线 100% 纯代码数据结构（哈希表、前缀树、动态规划列与树搜索），零神经网络权重，单次决策仅需 0.1~0.3ms，已内置于 3a/core（packages/core/PlayerCommandAlgorithms.js）。" : "100% pure-code data structures (hash tables, suffix tries, streaming DP columns, and tree search) with zero neural weights (< 0.3ms/tick), built into 3a/core (packages/core/PlayerCommandAlgorithms.js)."}</div>
        </div>`;

        return `
          <h1>${isZh ? "纯代码读玩家指令与反制 AI（零神经网络）" : "Pure-Code Command-Reading & Counter AI"}</h1>
          <p class="lead">${isZh ? "传统动作与格斗游戏如果直接偷看玩家底层按键缓冲（暴力读指令），玩家一喝药或一按键 Boss 就秒出招，体验极假；而上大模型或深度强化学习又重又难控。这一篇用纯代码把 2025–2026 年三篇代表性论文里的统计状态表、几何轨迹对齐和前向博弈搜索串起来：<strong>不偷看当前帧按键，照样在几招之内摸透玩家的肌肉记忆并打出精准克制</strong>。" : "Peeking directly at the player's current-frame input buffer feels unfair, while neural models add weight and unpredictability. This tutorial implements three 2025–2026 pure-code game AI papers in <code>3a/core</code>: sliding-window Markov chains, Chen Path-Signature streaming DTW, and decaying N-gram Tries coupled with Simultaneous-Move MCTS &amp; RHEA."}</p>

          <h2 id="live-sandbox">${isZh ? "在线纯算法博弈竞技场" : "Interactive Pure-Code AI Arena"}</h2>
          <p>${isZh ? "直接按键盘（<code>A/D</code> 前后、<code>S</code> 防御、<code>W</code> 跳入、<code>J/K</code> 轻重斩、<code>U</code> 破防投、<code>I</code> 波动拳、<code>O</code> 升龙，也支持 <code>↓→J</code> 搓波动拳）和 AI 过招；或者点下方<strong>「模拟人类套路 1/2/3」</strong>，盯着右侧三块仪表盘看概率条怎么一步步锁定你的习惯，并切到「无预判盲搜」对比胜率差距：" : "Fight the AI with keyboard/buttons (<code>A/D</code> move, <code>S</code> block, <code>W</code> jump-in, <code>J/K</code> attacks, <code>U</code> throw, <code>I</code> fireball, <code>O</code> DP) or click the 3 human-habit presets at the bottom to watch the Markov, Path-Signature DTW, and MCTS panels lock onto patterns in real time:"}</p>
          ${renderSandbox("./examples/command-reading-ai.html", "Pure-Code Command AI Arena · examples/command-reading-ai.html", lang)}

          <h2 id="pipeline">${isZh ? "整体工作流" : "How the 4 Pure-Code Stages Fit Together"}</h2>
          ${aiPipelineSvg}

          <h2 id="markov-chain">${isZh ? "1. m 阶滑动窗口马尔可夫链：MarkovCommandPredictor" : "1. Sliding-Window m-th Order Markov Chain: MarkovCommandPredictor"}</h2>
          <p>${isZh ? "<strong>这步干啥</strong>：复现 <em>Analysis of Markov Chains to Predict Human Behavior in Fighting Games</em>（COTB 2026）。人类打动作游戏有极强的肌肉记忆（比如轻拳被防后习惯接升龙、起身习惯拉后防）。我们把离散招式编成符号，按战局阶段分表统计 <code>P(下一招 | 前 m 招)</code>。" : "<strong>What it does</strong>: Implements <em>Analysis of Markov Chains to Predict Human Behavior in Fighting Games</em> (COTB 2026), maintaining conditional transition counts <code>P(a_t | a_{t-m}..a_{t-1})</code> per combat phase."}</p>
          <ul>
            <li><strong>${isZh ? "为什么必须带「精确滑动窗口淘汰」" : "Why exact sliding-window eviction matters"}</strong>：${isZh ? "如果只往表里累加次数，玩家前两局搓了 20 次升龙，第三局学乖改成防御了，老计数器还是升龙占大头，AI 就会一直傻等升龙。<code>MarkovCommandPredictor</code> 用定长队列记住最近 <code>windowSize</code> 次转移，一旦超长就把最早那次在 <code>0..m</code> 阶表里的计数精确减掉，玩家变招后几回合就能改口。" : "Without eviction, early-match habits dominate forever. Evicting transitions older than <code>windowSize</code> across orders <code>0..m</code> lets the AI adapt within a few exchanges when the player switches mixups."}</li>
            <li><strong>${isZh ? "修掉高阶表刚开始没数据的毛病" : "Fixing cold-start sparsity via variable-order backoff"}</strong>：${isZh ? "开局前几秒 3 阶历史还没攒够，查不到完全一致的前 3 招怎么办？代码自动从 <code>3 阶 → 2 阶 → 1 阶 → 单招频次</code> 逐级退避（Backoff），再叠一层拉普拉斯平滑，保证第一帧起就能给出平滑概率和基于信息熵的置信度。" : "Automatically backs off from order <code>m</code> down to <code>1</code> and unigram priors with Laplace smoothing, returning normalized Shannon-entropy confidence."}</li>
          </ul>

          <h2 id="path-signature-dtw">${isZh ? "2. 路径签名 + 流式 DTW 走位意图识别：OnlinePathSignatureDtwRecognizer" : "2. Path Signature + Streaming DTW: OnlinePathSignatureDtwRecognizer"}</h2>
          <p>${isZh ? "<strong>这步干啥</strong>：复现 IJCAI 2026 论文 <em>Online Goal Recognition Using Path Signature and Dynamic Time Warping</em>。有些意图光看离散按键太晚了，得看连续走位和摇杆轨迹（比如「跳入过波」「贴脸抢投」「前后微调骗招」），而且玩家每次推摇杆有快有慢。" : "<strong>What it does</strong>: Implements Tesch et al. (IJCAI 2026), recognizing continuous movement/stick intents online before the move finishes, regardless of execution speed."}</p>
          <ul>
            <li><strong>${isZh ? "为什么要算二阶「路径签名（Path Signature）」" : "Why Depth-2 Chen Path Signatures"}</strong>：${isZh ? "如果只拿起点到终点的位移（一阶特征）做对比，「往下绕到前（236 搓波弧线）」和「往上跳到前（跳入抛物线）」起点终点一模一样，根本分不清！二阶迭代积分算出了轨迹围出的<strong>有向黎维面积（Signed Lévy Area）</strong>——顺时针弯是正号，逆时针弯是负号，而且无论玩家走得快还是走得慢，这段几何面积严格不变。" : "Two curves sharing identical start and end points (e.g. a downward 236 quarter-circle vs. an upward jump arc) have identical Level-1 displacements, but opposite-signed Level-2 Lévy areas—and path signatures are invariant to reparameterization speed."}</li>
            <li><strong>${isZh ? "为什么用 Spring 流式单列 DTW" : "Why streaming single-column Spring DTW"}</strong>：${isZh ? "传统动态时间规整（DTW）要等整段动作做完才能建 <code>N×M</code> 矩阵，打架早就挨揍了。这里把模板第一行初始化为 0（允许玩家在任意帧随时起手新意图），每来一帧新坐标只花 <code>O(M)</code> 更新一列 DP 数组，在跳入还在半空时就能算出最高后验概率。" : "Setting row-0 cost to zero lets new gestures start at any frame without manual segmentation, updating a single <code>O(M)</code> column per frame for early pre-landing detection."}</li>
          </ul>

          <h2 id="ngram-mcts">${isZh ? "3. 分桶衰减 N-Gram 前缀树 + MCTS / RHEA 博弈反制" : "3. Context N-Gram Trie + MCTS / RHEA Counter Planning"}</h2>
          <p>${isZh ? "<strong>这步干啥</strong>：光猜出玩家下一招要按什么还不够，AI 得知道「怎么接招收益最大」。这里采用 IEEE CoG 格斗 AI 竞赛（FightingICE）纯算法主线：把<strong>距离分桶的指数衰减 N-Gram 前缀树</strong>直接塞进 <strong>MCTS（蒙特卡洛树搜索）</strong> 和 <strong>RHEA（滚动时域进化算法）</strong> 的前向模拟器里。" : "<strong>What it does</strong>: Couples a distance-bucketed, exponentially decaying N-gram Suffix Trie with Simultaneous-Move MCTS and RHEA over a deterministic frame-data forward simulator."}</p>
          <ul>
            <li><strong>${isZh ? "公平不作弊，但招招抓破绽" : "Zero cheating, pure statistical anticipation"}</strong>：${isZh ? "AI 在决定的那一刻<strong>完全不知道你这一帧按了什么键</strong>。但它在脑子里用帧数模拟器（<code>createFightingForwardModel</code>，含发生帧、持续帧、收招硬直、1~8 帧无敌帧、投技破防、跳入过波）往后推演未来 3 拍时，不再假设你瞎按，而是从 <code>ContextNGramTrie</code> 里按你的历史习惯采样你的出招：" : "The AI commits its move <em>before</em> seeing your current-frame input. During 3-step forward rollouts in <code>createFightingForwardModel</code>, opponent actions are sampled from <code>ContextNGramTrie</code>:"}
              <ul>
                <li>${isZh ? "发现你贴身爱搓无敌升龙（<code>DP</code>，前 8 帧无敌但被防罚 22 帧大硬直）→ MCTS 算出硬拼必输，自动选 <code>BLOCK</code> 提前防住，下一拍稳吃一套重斩反击；" : "Habitual close-range <code>DP</code> (frames 1–8 invulnerable, -22f on block) → MCTS picks <code>BLOCK</code> to bait and punish recovery;"}</li>
                <li>${isZh ? "发现你改掉升龙开始死防龟缩（<code>BLOCK</code>）→ <code>γ=0.92</code> 指数衰减迅速忘掉旧升龙，MCTS 立刻切 <code>THROW</code> 上前指令投破防；" : "Player adapts and turtles with <code>BLOCK</code> → exponential decay forgets <code>DP</code>, and MCTS switches to unblockable <code>THROW</code>;"}</li>
                <li>${isZh ? "发现你拉开中距离就爱发波（<code>FIREBALL</code>）→ MCTS 提前选带飞行道具免疫的 <code>JUMP_IN</code> 从波顶跳过去骑脸。" : "Habitual mid-range <code>FIREBALL</code> → MCTS preemptively launches projectile-immune <code>JUMP_IN</code>."}</li>
              </ul>
            </li>
          </ul>

          <h2 id="api-reference">${isZh ? "3a/core 接口速查" : "3a/core API Reference"}</h2>
          <p>${isZh ? "全部纯算法组件均从 <code>3a/core</code>（源码 <code>packages/core/PlayerCommandAlgorithms.js</code>）直接导出，零外部依赖，可在 Node/Bun、Web Worker 或主线程帧循环中直接调用：" : "All pure-code modules are exported from <code>3a/core</code> (<code>packages/core/PlayerCommandAlgorithms.js</code>) with zero external dependencies:"}</p>
          <div class="table-wrap">
          <table class="doc-table">
            <thead>
              <tr><th>${isZh ? "导出类 / 函数" : "Export"}</th><th>${isZh ? "核心调用方式" : "Key Methods"}</th><th>${isZh ? "适用场景" : "Use Case"}</th></tr>
            </thead>
            <tbody>
              <tr>
                <td><code>MotionCommandParser</code></td>
                <td><code>new MotionCommandParser({ commands?, capacity? })</code><br><code>.push(token, frame) → commandId | null</code></td>
                <td>${isZh ? "环形输入缓冲 + 搓招帧窗口解析（236P 波动、623P 升龙、66 前冲）" : "Ring input buffer &amp; frame-window motion parser (236P, 623P, 66)"}</td>
              </tr>
              <tr>
                <td><code>MarkovCommandPredictor</code></td>
                <td><code>new MarkovCommandPredictor({ order, windowSize, actions })</code><br><code>.observe(action, phase?)</code> · <code>.predict(phase?, seq?)</code></td>
                <td>${isZh ? "带精确滑动窗口淘汰与变阶退避的 m 阶马尔可夫按键预测器" : "Sliding-window m-th order Markov predictor with variable-order backoff"}</td>
              </tr>
              <tr>
                <td><code>OnlinePathSignatureDtwRecognizer</code></td>
                <td><code>new OnlinePathSignatureDtwRecognizer({ sigWindow, depth })</code><br><code>.registerGoal(id, exemplars)</code> · <code>.observe(point)</code></td>
                <td>${isZh ? "二阶路径签名 + 流式 DTW，抗变速识别连续走位/摇杆轨迹意图" : "Depth-2 Path Signature + streaming DTW for speed-invariant trajectory intent"}</td>
              </tr>
              <tr>
                <td><code>ContextNGramTrie</code></td>
                <td><code>new ContextNGramTrie({ maxN, decay, backoffAlpha })</code><br><code>.observe(action, ctx, hist?)</code> · <code>.predict(ctx, hist?)</code> · <code>.sample(ctx)</code></td>
                <td>${isZh ? "按距离/状态分桶、带指数时间遗忘的 N-Gram 后缀字典树" : "Context-bucketed, exponentially decaying N-gram suffix Trie"}</td>
              </tr>
              <tr>
                <td><code>OpponentModelMcts</code> / <code>OpponentModelRhea</code></td>
                <td><code>new OpponentModelMcts({ forwardModel, opponentModel, iterations })</code><br><code>.search(rootState) → { action, expectedValue, ranking }</code></td>
                <td>${isZh ? "耦合对手习惯采样的同时出招蒙特卡洛树搜索与滚动时域进化规划" : "Simultaneous-move MCTS &amp; Rolling Horizon Evolution guided by opponent habits"}</td>
              </tr>
            </tbody>
          </table>
          </div>

          <h2 id="quickstart-code">${isZh ? "最小接入代码" : "Minimal Integration"}</h2>
          ${codeBlock("counter-ai-setup.js", `import {
  MotionCommandParser,
  MarkovCommandPredictor,
  OnlinePathSignatureDtwRecognizer,
  ContextNGramTrie,
  createFightingForwardModel,
  OpponentModelMcts,
} from "3a/core";

// 1. Parse raw frame directional/button inputs into discrete moves (236P / 623P)
const dfa = new MotionCommandParser();
const special = dfa.push("P", currentFrame); // returns "DP" or "QCF" if motion completed within window

// 2. Track sliding-window Markov transitions & context-bucketed decaying N-Gram Trie
const fm = createFightingForwardModel();
const markov = new MarkovCommandPredictor({ order: 3, windowSize: 36, actions: fm.moveList });
const trie = new ContextNGramTrie({ maxN: 3, decay: 0.92, actions: fm.moveList });

// 3. Recognize continuous movement arcs online via Depth-2 Path Signature + Streaming DTW
const intentRecognizer = new OnlinePathSignatureDtwRecognizer({ sigWindow: 5, depth: 2 });
intentRecognizer.registerGoal("JUMP_IN", [[0.8, 0], [0.65, 0.4], [0.5, 0.8], [0.3, 0.5], [0.15, 0]]);
const intent = intentRecognizer.observe([normDist, playerHeightY]); // { topGoal, probability, confidence }

// 4. Fair forward-simulation counter planning (decides BEFORE seeing current-frame player input!)
const mcts = new OpponentModelMcts({ forwardModel: fm, opponentModel: trie, iterations: 160, maxDepth: 3 });
const { action: aiCounterMove, expectedValue } = mcts.search(combatState);

// After the exchange resolves, feed the player's observed move back into the statistical tables:
const ctx = fm.contextOf(combatState); // "close" | "mid" | "far"
markov.observe(observedPlayerMove, ctx);
trie.observe(observedPlayerMove, ctx, combatState.playerHistory);`, lang)}
        `;
      },
    },

    "tutorials/nextgen-physics": {
      group: { zh: "Tutorials", en: "Tutorials" },
      title: { zh: "越级物理内核（AVBD/OGC/破碎）", en: "Next-Gen Physics (AVBD/OGC)" },
      keywords: "physics avbd vbd ogc cloth st-flip ssfr gjk epa voronoi fracture ragdoll 3dgs gaussian splatting",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "越级物理与几何内核（AVBD · VBD+OGC · ST-FLIP · Voronoi · EWA 3DGS）" : "Next-Gen Physics & Geometry Kernel"}</h1>
          <p class="lead">${isZh ? "不靠黑盒近似，直接用纯 JS TypedArray 和原生 WebGL2 解决动作游戏物理三大顽疾：<strong>1000:1 重铁球砸 1kg 木箱不塌不拉长、28m/s 冲刺急停披风绝对 0.000mm 穿模、20Hz 大步长流体造浪不炸数值</strong>，外加实时 3D Voronoi 石柱粉碎、锥形限位布娃娃和 EWA 高斯泼溅。" : "Pure TypedArray &amp; raw WebGL2 implementations of AVBD 6×6 rigid/joint solvers, VBD+OGC+Anderson zero-penetration cloth, ST-FLIP + SSFR refractive fluids, GJK/EPA + 3D Voronoi fracture, 11-body ragdolls, and EWA 3D Gaussian Splatting."}</p>
          <h2 id="live-sandbox">${isZh ? "五合一在线物理沙盒" : "5-in-1 Interactive Physics Sandbox"}</h2>
          <p>${isZh ? "按数字键 <code>1 ~ 5</code> 切换五个试验场，<code>Space</code> 触发大冲击，<code>F</code> 投掷炮弹/巨石，右侧还能打开 <strong>20Hz 极限大步长压测</strong>：" : "Press <code>1–5</code> to switch arenas, <code>Space</code> for primary impact, <code>F</code> for secondary action, or toggle the <strong>20Hz coarse-dt stress test</strong>:"}</p>
          ${renderSandbox("./examples/nextgen-physics-lab-3d.html", "Next-Gen Physics Lab · examples/nextgen-physics-lab-3d.html", lang)}
        `;
      },
    },

    "tutorials/classical-gfx": {
      group: { zh: "Tutorials", en: "Tutorials" },
      title: { zh: "底层 WebGL2 燃烧/LBM/光追烘焙", en: "Raw WebGL2 Fire-X / LBM / Baker" },
      keywords: "webgl2 mrt fire-x combustion lbm mpm drucker prager sand mud wavelet fluid svgf lightmap baker sss contact shadows",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "底层 WebGL2 传统图形学实验室（零神经网络）" : "Raw WebGL2 Classical Graphics Lab"}</h1>
          <p class="lead">${isZh ? "100% 经典物理方程与信号处理管线：双浮点 MRT 化学计量燃烧与喷水蒸发灭火（<code>FireXCombustion2D</code>）、零泊松方程 D2Q9 自由表面格子玻尔兹曼（<code>FreeSurfaceLbm2D</code>）、Drucker-Prager 干湿沙土（<code>MpmSandMud3D</code>）、保体积无散 3DGS 光线追踪（<code>GaussianRayTracer</code>）、UV1 蒙特卡洛路径追踪光照贴图烘焙器（<code>WebglLightmapBaker</code>）、<code>SvgfDenoiser</code> 小波降噪与可分离次表面散射。" : "100% classical PDEs, kinetic theory, and signal processing in raw WebGL2 (#version 300 es MRT): Fire-X stoichiometric combustion &amp; water suppression, D2Q9 Free-Surface LBM, Drucker-Prager MPM sand/mud, divergence-free 3DGS ray tracing, UV1 Monte Carlo lightmap baker, SVGF wavelet denoiser, and Jimenez separable SSS."}</p>
          <h2 id="live-sandbox">${isZh ? "五合一底层 WebGL2 实验室" : "5-in-1 Raw WebGL2 Lab"}</h2>
          <p>${isZh ? "按 <code>1 ~ 5</code> 切换：<code>1</code> 高压水雾喷灭黑体烈焰、<code>2</code> D2Q9 自由表面溃坝、<code>3</code> 给干沙浇水变直立泥浆、<code>4</code> 无散核 3DGS 实时投射软阴影与地面反射、<code>5</code> UV1 路径追踪烘焙红墙漫反射溢色 + 接触阴影 + 玉石/皮肤/血浆次表面散射：" : "Press <code>1–5</code> to switch between Fire-X water suppression, D2Q9 Free-Surface LBM, dry-sand vs. wet-mud MPM, divergence-free ray-traced 3DGS, and UV1 path-traced lightmap baking + Contact Shadows + SSS:"}</p>
          ${renderSandbox("./examples/classical-gfx-lab-3d.html", "Classical WebGL2 Lab · examples/classical-gfx-lab-3d.html", lang)}
        `;
      },
    },

    "tutorials/paper-graphics": {
      group: { zh: "Tutorials", en: "Tutorials" },
      title: { zh: "2025–2026 图形学算法实战", en: "2025–2026 Graphics Algorithms" },
      keywords: "algorithms papers 2025 2026 siggraph hpg egsr i3d restir ris ddgi mobile-ddgi radiance cache mobilerc gpuscenebvh ray tracing tet cage alpha mask dag opacity micromap merged node bvh volume raymarcher jackknife transmittance gabor fields hair dual scattering m2 glint ndf wave texture velocity buffer mob-ss t1 supersampling frame interpolation pbf ipbf dfsph tube maps flip st-flip smoke curl noise mixwell divide and truncate breakable shape vbd chebyshev anderson",
      render(lang) {
        const isZh = lang === "zh";
        const L = (zh, en) => (isZh ? zh : en);
        const doi = (d) => `<a href="https://doi.org/${d}" target="_blank" rel="noopener">${d}</a>`;
        const cites = (items) => `<ul class="paper-cites">${items.map(([tag, text, link]) => `<li><strong>${tag}</strong> · ${text} · ${link.startsWith("https://") ? `<a href="${link}" target="_blank" rel="noopener">${link.replace("https://", "")}</a>` : doi(link)}</li>`).join("")}</ul>`;
        const table = (head, rows) => `<div class="table-wrap"><table class="doc-table">
            <thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead>
            <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody>
          </table></div>`;
        const resultHead = [L("测试", "Test"), L("基线", "Baseline"), L("3a 实现", "3a implementation"), L("说明", "Notes")];
        const lab = (n, name) => renderSandbox(`./examples/${name}-lab-3d.html`, `Lab ${String(n).padStart(2, "0")} · examples/${name}-lab-3d.html`, lang);
        const label = (zh, en) => `<p class="paper-label">${L(zh, en)}</p>`;

        // Dependency diagram: baseline / shared module (left, green) -> algorithm module (right)
        const node = (x, y, w, name, tag, root) => `<rect x="${x}" y="${y}" width="${w}" height="26" rx="4" fill="${root ? "var(--nv-green-soft)" : "var(--bg)"}" stroke="var(--border-strong)" stroke-width="1.1"/>
            <text x="${x + 8}" y="${y + 17}" fill="${root ? "var(--nv-green-deep)" : "var(--text)"}" font-size="11" font-weight="600" font-family="var(--font-mono)">${name}</text>
            <text x="${x + w - 7}" y="${y + 17}" text-anchor="end" fill="var(--text-muted)" font-size="10" font-family="var(--font-sans)">${tag}</text>`;
        const edge = (x1, y1, x2, y2) => `<path d="M ${x1} ${y1 + 13} C ${(x1 + x2) / 2} ${y1 + 13}, ${(x1 + x2) / 2} ${y2 + 13}, ${x2 - 3} ${y2 + 13}" fill="none" stroke="var(--nv-green)" stroke-width="1.4" marker-end="url(#pg-arrow)"/>`;
        const fan = (root, targets) => {
          const [rx, ry, rw, rn, rt] = root;
          return node(rx, ry, rw, rn, rt, true) + targets.map(([tx, ty, tw, tn, tt]) => edge(rx + rw, ry, tx, ty) + node(tx, ty, tw, tn, tt, false)).join("");
        };
        const LX = 12, LW = 150, TX = 200, TW = 200, RX = 420, RW = 180, SX = 622, SW = 168;
        const depSvg = `<div class="diagram-box">
          <svg viewBox="0 0 800 352" role="img" aria-label="${L("3a.js 图形学算法模块依赖关系", "Dependencies between the algorithm modules in 3a.js")}">
            <defs>
              <marker id="pg-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                <path d="M 0 1 L 8 5 L 0 9 z" fill="var(--nv-green)"/>
              </marker>
            </defs>
            ${fan([LX, 82, LW, "GpuSceneBVH", "B1"], [
              [TX, 14, TW, "ReSTIRDirectLighting", "B2 R2 R3"],
              [TX, 48, TW, "ReSTIRGI", "B3"],
              [TX, 82, TW, "DdgiProbeVolume", "BG1 G4"],
              [TX, 116, TW, "RadianceCacheSH", "G3"],
              [TX, 150, TW, "MergedNodeBVH", "A1"],
            ])}
            ${fan([LX, 196, LW, "VelocityBuffer", "BT1"], [[TX, 196, TW, "TemporalSupersampler", "T1 · 3a/t1"]])}
            ${fan([LX, 280, LW, "DivideAndTruncate", "D1"], [
              [TX, 242, TW, "BoneChainPhysics", "D1"],
              [TX, 280, TW, "VertexBlockDescent", "BD2 BD3 D2"],
              [TX, 318, TW, "BreakableShapeBody", "D3"],
            ])}
            ${fan([RX, 14, RW, 'FlipFluid "flip"', "BF4"], [[SX, 14, SW, 'FlipFluid "stflip"', "F1"]])}
            ${fan([RX, 52, RW, 'ParticleFluid "pbf"', "BF2"], [[SX, 52, SW, 'ParticleFluid "ipbf"', "F2"]])}
            ${fan([RX, 90, RW, "VolumeMapBoundary", "BF3"], [[SX, 90, SW, "TubeMapBoundary", "F3"]])}
            ${fan([RX, 128, RW, "VolumeRaymarcher", "BV1"], [[SX, 128, SW, 'estimator "jackknife"', "V5"]])}
            ${fan([RX, 166, RW, "Gaussian mixture", "BV5"], [[SX, 166, SW, "GaborFieldVolume", "V4"]])}
            ${fan([RX, 204, RW, "BridsonCurlNoiseField", "BF9"], [[SX, 204, SW, "DivFreeNoiseField", "F7"]])}
            ${fan([RX, 242, RW, 'HairRenderer "dual"', "BM2"], [[SX, 242, SW, 'HairRenderer "m2"', "M2"]])}
            ${fan([RX, 280, RW, "encodeAlphaMaskDag", "optimize"], [[SX, 280, SW, "AlphaMaskDag", "A4"]])}
            ${fan([RX, 318, RW, "TetCage", "A2"], [[SX, 318, SW, "TetCageRaycaster", "A2"]])}
          </svg>
          <div class="diagram-caption">${L(
            "绿色是基线或共用模块，箭头指向在它之上实现的新算法。基线都保留为可切换的选项（如 <code>method: \"flip\"</code>、<code>solver: \"pbf\"</code>、<code>mode: \"dual\"</code>），测试和实验页就是用它们做对照。<code>patchGlintMaterial</code>（M3）、<code>patchDeformableWaveTexture</code>（F13）、<code>MixwellMarbling</code>（F12）和 <code>GpuSmoke2D</code>（BF1）不依赖其他算法模块。",
            "Green boxes are baselines or shared modules; arrows point to the new algorithms built on them. Baselines stay available as options (<code>method: \"flip\"</code>, <code>solver: \"pbf\"</code>, <code>mode: \"dual\"</code>, …), which is what the tests and labs compare against. <code>patchGlintMaterial</code> (M3), <code>patchDeformableWaveTexture</code> (F13), <code>MixwellMarbling</code> (F12) and <code>GpuSmoke2D</code> (BF1) do not depend on other algorithm modules.",
          )}</div>
        </div>`;

        const areas = [
          ["restir", L("着色器光追与 ReSTIR 多光源", "Shader ray tracing & ReSTIR many lights"), "B1 B2 <strong>R2 R3</strong> B3", "<code>GpuSceneBVH</code>, <code>ReSTIRDirectLighting</code>, <code>ReSTIRGI</code>, <code>FlashLights.attachManyLights</code>"],
          ["gi", L("探针 GI 与辐射缓存", "Probe GI & radiance caching"), "BG1 <strong>G4 G3</strong>", "<code>DdgiProbeVolume</code>, <code>patchDdgiMaterial</code>, <code>RadianceCacheSH</code>"],
          ["accel", L("光追加速结构", "Ray-tracing acceleration structures"), "<strong>A2 A4 A1</strong>", "<code>TetCageRaycaster</code>, <code>AlphaMaskDag</code> (+ <code>3a/optimize</code>), <code>MergedNodeBVH</code>"],
          ["volume", L("体积渲染", "Volume rendering"), "BV1 <strong>V5 V4</strong> (BV5)", "<code>VolumeRaymarcher</code>, <code>GaborFieldVolume</code>"],
          ["hair", L("毛发多次散射", "Hair multiple scattering"), "BM2 <strong>M2</strong>", "<code>HairStrands</code>, <code>HairRenderer</code>"],
          ["surface-fx", L("表面材质", "Surface materials"), "<strong>M3 F13</strong>", "<code>patchGlintMaterial</code>, <code>patchDeformableWaveTexture</code>"],
          ["temporal-sr", L("时域超分与插帧", "Temporal super-resolution & frame interpolation"), "BT1 <strong>T1</strong>", "<code>VelocityBuffer</code>; <code>TemporalSupersampler</code>, <code>TemporalUpscalePass</code> (<code>3a/t1</code>)"],
          ["particle-fluid", L("粒子流体", "Particle fluids"), "BF2 <strong>F2</strong> BF3 <strong>F3</strong>", "<code>ParticleFluid</code>, <code>TubeMapBoundary</code>, <code>TubeMapGrid</code>, <code>VolumeMapBoundary</code>"],
          ["grid-fluid", L("网格流体", "Grid fluids"), "BF4 <strong>F1</strong> BF1", "<code>FlipFluid</code>, <code>GpuSmoke2D</code>"],
          ["flow-noise", L("流场特效", "Flow-field effects"), "BF9 <strong>F7 F12</strong>", "<code>DivFreeNoiseField</code>, <code>attachDivFreeFlow</code>, <code>MixwellMarbling</code>"],
          ["softbody", L("软体与碰撞", "Soft bodies & collision"), "<strong>D1 D3</strong> BD2 BD3 <strong>D2</strong>", "<code>DivideAndTruncate</code>, <code>BoneChainPhysics({ collision })</code>, <code>BreakableShapeBody</code>, <code>VertexBlockDescent</code>"],
        ];

        return `
          <h1>${L("2025–2026 图形学算法实战", "2025–2026 Graphics Algorithms in 3a.js")}</h1>
          <p class="lead">${L(
            "3a.js 用 WebGL2 着色器和 CPU JS 实现了 21 项 2025–2026 年发表的图形学算法，以及它们依赖的经典基线（编号 B*）。这一页按领域分 11 节，每节说明算法解决什么问题、核心思路、出处引用、在 3a 里的最小用法、和基线在同等预算下的实测数字（没赢基线的地方也照写），最后是一个按需加载的实验页。",
            "3a.js implements 21 graphics algorithms published in 2025–2026 in WebGL2 shaders and CPU JS, plus the classic baselines they build on (labelled B*). This page has 11 sections by area. Each one covers the problem the algorithm solves, its core idea, source citations, minimal usage in 3a, measured numbers against the baseline at equal budget (including where it does not win), and a lab that loads on demand.",
          )}</p>

          <h2 id="overview">${L("总览", "Overview")}</h2>
          <p>${L(
            "编号沿用仓库根目录 <code>TODO.md</code>：加粗的是 2025–2026 年的新算法，其余是前置基线。模块都从 <code>3a/3d</code> 导出，只有 Mob-SS 超分在 <code>3a/t1</code>、alpha 遮罩 DAG 的编码器在 <code>3a/optimize</code>。",
            "IDs follow <code>TODO.md</code> in the repo root: bold IDs are the 2025–2026 algorithms, the rest are prerequisite baselines. All modules are exported from <code>3a/3d</code>, except Mob-SS super-resolution (<code>3a/t1</code>) and the alpha-mask DAG encoder (<code>3a/optimize</code>).",
          )}</p>
          ${table(["#", L("领域", "Area"), L("编号", "IDs"), L("3a 模块", "3a modules"), L("实验页", "Lab")],
            areas.map(([id, name, ids, mods], i) => [String(i + 1), `<a href="#/tutorials/paper-graphics#${id}">${name}</a>`, ids, mods, `<code>${id}-lab-3d</code>`]))}
          ${depSvg}
          <p>${L(
            "每个测试都在同等预算（光线数、样本数、迭代次数或耗时）下和基线比较，并带一个必须失败的对照组（例如关掉蒙皮的四面体笼、错误顺序的笔刷组合），用来证明测试本身能分辨好坏。全部测试在 headless Chrome + SwiftShader 下运行：",
            "Every test compares against a baseline at equal budget (rays, samples, iterations or time) and includes a control that must fail (for example a tet cage that is not skinned, or strokes composed in the wrong order) to show the test can tell good from bad. All tests run in headless Chrome with SwiftShader:",
          )}</p>
          ${codeBlock("tests/papers — headless Chrome + SwiftShader", `# all 12 test files in tests/papers/
bun run test:papers

# one area by file-name filter: restir, probe-gi, accel-structures, volumes, hair-scattering,
# glints-wavetex, temporal-sr, particle-fluids, grid-fluids, flow-noise, deformables, gpu-scene-bvh
bun tests/test-papers.mjs restir`, lang)}
          <div class="admonition warn">
            <div class="admonition-title">${L("注意", "Caveats")}</div>
            <ul>
              <li>${L(
                "这些是 WebGL2 下的缩小版：没有 compute shader、硬件光追和 64 位原子操作，光线遍历在片元着色器里做（three-mesh-bvh 的纹理 BVH），流体、软体和 A2 的射线查询在 CPU 上跑，场景规模也比原作者的测试场景小。",
                "These are reduced WebGL2 versions: no compute shaders, hardware ray tracing or 64-bit atomics. Ray traversal runs in fragment shaders over texture-packed BVHs (three-mesh-bvh); fluids, soft bodies and A2 ray queries run on the CPU, and scenes are smaller than the original authors' test scenes.",
              )}</li>
              <li>${L(
                "表里的耗时都是 SwiftShader（用 CPU 模拟的 GPU）测得的，只能看相对关系，不代表真实显卡上的速度。误差参考是自建的（CPU 蒙特卡洛、高采样数或小时间步），不是 Mitsuba。",
                "All timings were measured under SwiftShader (a CPU-emulated GPU); only the relative values mean anything, not the speed on real GPUs. Error references are self-built (CPU Monte Carlo, high sample counts or small time steps), not Mitsuba.",
              )}</li>
              <li>${L(
                "<code>3a/t1</code> 移植自官方 Mob-SS 代码，许可证是 CC BY-NC 4.0，只能用于非商业用途，因此没有打进 <code>3a/3d</code>。",
                "<code>3a/t1</code> is a port of the official Mob-SS code under CC BY-NC 4.0 — non-commercial use only — and is therefore kept out of <code>3a/3d</code>.",
              )}</li>
            </ul>
          </div>

          <h2 id="restir">1. ${L("着色器光追与 ReSTIR 多光源", "Shader Ray Tracing & ReSTIR Many Lights")}</h2>
          <p>${L(
            "火花、爆炸和法术经常让屏幕上同时有上百个光源，<code>FlashLights</code> 以前只把最亮的 8 个放进 PointLight 池，其余直接丢掉。ReSTIR（B2）让每个像素先随机挑几个候选光源，用 reservoir 按贡献重采样留下一个，再合并相邻像素和上一帧对应像素的 reservoir，每像素只发少量阴影光线就能复用大量样本。R2 把空间复用时随机挑邻居改成按路径兼容性挑邻居；R3（ReSTCV）在复用上加时空控制变量，减少不同颜色光源混合时的色噪；B3 把同样的复用用在一次反弹的间接光上。阴影光线和间接光线都走 B1 <code>GpuSceneBVH</code>：它把场景三角形和 BVH 打包成纹理，在片元着色器里遍历。",
            "Sparks, explosions and spells often put hundreds of lights on screen; <code>FlashLights</code> used to keep only the 8 brightest in a PointLight pool and drop the rest. ReSTIR (B2) gives each pixel a few random candidate lights, keeps one by weighted resampling in a reservoir, then merges the reservoirs of neighbouring pixels and of the previous frame, so a few shadow rays per pixel reuse many samples. R2 replaces random spatial neighbours with neighbours chosen by path compatibility; R3 (ReSTCV) adds spatio-temporal control variates that reduce chromatic noise when lights of different colours mix; B3 applies the same reuse to one-bounce indirect light. Shadow and indirect rays go through B1 <code>GpuSceneBVH</code>, which packs scene triangles and their BVH into textures and traverses them in a fragment shader.",
          )}</p>
          ${cites([
            ["B2", "Bitterli et al., “Spatiotemporal reservoir resampling for real-time ray tracing with dynamic direct lighting”, <em>ACM TOG 2020</em>", "10.1145/3386569.3392481"],
            ["R2", "Junkins et al., “Compatibility-Guided Neighbor Selection for ReSTIR”, <em>HPG 2026</em>", "10.1145/3820024"],
            ["R3", "Shi et al., “Spatio-Temporal Control Variates with ReSTIR (ReSTCV)”, <em>SIGGRAPH 2026</em>", "10.1145/3799902.3811113"],
            ["B3", "Ouyang et al., “ReSTIR GI: Path Resampling for Real-Time Path Tracing”, <em>CGF 2021 (HPG)</em>", "10.1111/cgf.14378"],
          ])}
          ${label("在 3a 里怎么用", "Usage in 3a")}
          ${codeBlock("3a/3d — GpuSceneBVH + ReSTIR DI (R2, R3) + ReSTIR GI", `import { GpuSceneBVH, ManyLightBuffer, FlashLights, ReSTIRDirectLighting, ReSTIRGI } from "3a/3d";

const tracer = new GpuSceneBVH({ defaultRoughness: 0.8 }).build(arena);   // B1: BVH in textures
const lights = new ManyLightBuffer(2048);
const flashes = new FlashLights(scene, 8, []);
flashes.attachManyLights(lights);         // every active flash feeds ReSTIR; null = back to top-8 PointLights

const restir = new ReSTIRDirectLighting(renderer, {
  tracer, lights, width, height,
  initialCandidates: 8, spatialNeighbors: 2, spatialRadius: 24,
  neighborSelection: "compatibility",     // R2 ("random" = plain ReSTIR)
  controlVariates: true,                  // R3 ReSTCV
});
const gi = new ReSTIRGI(renderer, { direct: restir, spatialNeighbors: 2, spatialRadius: 24 });  // B3

composer.addPass(new RenderPass(scene, camera));
composer.addPass(restir.createCompositePass({ indirect: gi }));
composer.addPass(new OutputPass());

// every frame
restir.render(scene, camera);
gi.render();
composer.render();`, lang)}
          ${label("实测（对基线）", "Measured against baselines")}
          ${table(resultHead, [
            [L("128 个光源，每像素 4 个候选，SMAPE", "128 lights, 4 candidates/px, SMAPE"), L("top-8 PointLights 92.3；RIS 77.8（64 候选 27.0）", "top-8 PointLights 92.3; RIS 77.8 (27.0 with 64 candidates)"), "ReSTIR DI <strong>9.6</strong>", L("越低越好；top-8 整体偏暗 94%", "lower is better; top-8 is 94% too dark")],
            [L("R2 邻居选择（3 个种子），SMAPE", "R2 neighbour selection (3 seeds), SMAPE"), L("随机邻居 9.49", "random neighbours 9.49"), "<strong>8.46</strong> (−11%)", L("难像素在开时域复用时 14.6 → 14.2，基本不变；只做空间复用时 70.6 → 61.2；SwiftShader 下每帧开销 ×1.32", "hard pixels 14.6 → 14.2 with temporal reuse (about unchanged); 70.6 → 61.2 with spatial-only reuse; frame cost ×1.32 under SwiftShader")],
            [L("R3 色度误差（静止 / 移动相机）", "R3 chroma error (static / moving camera)"), "R2 1.439 / 1.947", "<strong>0.639 / 1.026</strong> (×0.44 / ×0.53)", L("纯白光源时反而变差 ×1.18；不增加光线", "slightly worse with white lights (×1.18); no extra rays")],
            [L("ReSTIR GI 一次反弹，relMSE", "ReSTIR GI one bounce, relMSE"), L("不复用 9.47", "no reuse 9.47"), "<strong>0.97</strong>", L("SMAPE 90.8 → 18.0（+R2 16.6）", "SMAPE 90.8 → 18.0 (+R2 16.6)")],
            [L("B1 GPU 与 CPU 命中一致", "B1 GPU vs CPU hits"), "—", "9216/9216", L("96×96 全像素；阴影光线 5655/5655", "all 96×96 pixels; shadow rays 5655/5655")],
          ])}
          <p>${L("实验页：切换 Top-N / RIS / ReSTIR / +R2 / +R3 / +GI 六种模式，调火花生成率，按 Freeze + measure 冻结画面并和全光源参考比较误差。", "Lab: switch between Top-N / RIS / ReSTIR / +R2 / +R3 / +GI, change the spark rate, and use Freeze + measure to compare against the all-lights reference.")}</p>
          ${lab(1, "restir")}

          <h2 id="gi">2. ${L("探针 GI 与辐射缓存", "Probe GI & Radiance Caching")}</h2>
          <p>${L(
            "DDGI（BG1）在场景里摆一格探针，每个探针每帧发一批光线（走 <code>GpuSceneBVH</code>），把辐照度和到最近表面的距离存进八面体贴图；着色时在周围 8 个探针之间按可见性插值，得到随灯光变化的漫反射间接光。全量 DDGI 每帧更新全部探针。Mobile-DDGI（G4）每帧只给很小的探针预算：先更新新进入范围的探针，其余预算按屏幕引用、距离和中心权重算出的重要性分配。MobileRC（G3）走另一条路：在体素网格里用球谐系数存辐射，用路径追踪样本在线训练，路径在后续反弹处直接查缓存结束；训练按样本局部性组织，适合没有矩阵单元的移动 GPU。",
            "DDGI (BG1) places a grid of probes; each probe traces a batch of rays per frame (through <code>GpuSceneBVH</code>) and stores irradiance and distance to the nearest surface in octahedral maps. Shading interpolates the 8 surrounding probes with a visibility test, giving diffuse indirect light that follows light changes. Full DDGI updates every probe every frame. Mobile-DDGI (G4) gets a small probe budget per frame: newly entered probes first, the rest by an importance built from screen references, distance and centre weights. MobileRC (G3) takes another route: radiance stored as spherical-harmonic coefficients in a voxel grid, trained online from path-tracing samples, with paths terminated into the cache at later bounces; training is organised by sample locality so it suits mobile GPUs without matrix units.",
          )}</p>
          ${cites([
            ["BG1", "Majercik et al., “Dynamic Diffuse Global Illumination with Ray-Traced Irradiance Fields”, <em>JCGT 2019</em>", "https://jcgt.org/published/0008/02/01/"],
            ["G4", "You et al., “Mobile-DDGI”, <em>I3D 2026 Companion</em>", "10.1145/3807895.3807920"],
            ["G3", "Yu et al., “Locality-aware Training for Online Radiance Caching on Mobile (MobileRC)”, <em>CGF 2026 / EGSR 2026</em>", "10.1111/cgf.70537"],
          ])}
          ${label("在 3a 里怎么用", "Usage in 3a")}
          ${codeBlock("3a/3d — DDGI / Mobile-DDGI + SH radiance cache", `import * as THREE from "three";
import { GpuSceneBVH, DdgiProbeVolume, patchDdgiMaterial, RadianceCacheSH } from "3a/3d";

const tracer = new GpuSceneBVH().build(scene);
const ddgi = new DdgiProbeVolume({
  tracer, lights: [light], counts: [8, 6, 8], raysPerProbe: 64,
  origin: new THREE.Vector3(-1.75, 0.25, -1.75), spacing: new THREE.Vector3(0.5, 0.5, 0.5),
  budget: 64, policy: "importance",      // G4 Mobile-DDGI; budget 0 = full DDGI
});
for (const m of materials) patchDdgiMaterial(m, ddgi);

// G3: path tracing with an online-trained SH voxel cache
const cache = new RadianceCacheSH({ tracer, lights: [light], resolution: 24, trainingPaths: [48, 32], maxBounces: 6 });
cache.setSize(320, 180);

// every frame
ddgi.update(renderer, camera);
cache.train(renderer, camera);
const pathTraced = cache.render(renderer, camera, { useCache: true });`, lang)}
          ${label("实测（对基线）", "Measured against baselines")}
          ${table(resultHead, [
            [L("DDGI 收敛（对 CPU 蒙特卡洛参考，相对 RMSE）", "DDGI convergence (rel. RMSE vs CPU Monte Carlo)"), L("1 帧 0.191", "1 frame 0.191"), L("64 帧 <strong>0.070</strong>", "64 frames <strong>0.070</strong>"), L("换灯后 2 帧回到收敛误差的 1.5 倍以内；普通 0.97 滞后需要 40 帧以上", "back within 1.5× of the converged error 2 frames after a light change; plain 0.97 hysteresis needs more than 40")],
            [L("Mobile-DDGI，换灯后的瞬态误差", "Mobile-DDGI, transient error after a light change"), L("全量 DDGI 0.155；round-robin 0.493", "full DDGI 0.155; round-robin 0.493"), "<strong>0.182</strong>", L("2048 vs 16384 光线/帧（少 8 倍）；稳态 0.111 / 全量 0.097 / round-robin 0.209。全量 DDGI 在每个时间窗口都更好", "2048 vs 16384 rays/frame (8× fewer); steady state 0.111 / full 0.097 / round-robin 0.209. Full DDGI is better in every window")],
            [L("MobileRC 等时误差（MRSE）", "MobileRC equal-time error (MRSE)"), L("纯路径追踪 13 帧 0.049", "plain path tracing, 13 frames 0.049"), L("带缓存 16 帧 <strong>0.028</strong>", "with cache, 16 frames <strong>0.028</strong>"), L("同为 16 spp 时 0.028 vs 0.043；缓存占 2304 KiB", "at 16 spp each: 0.028 vs 0.043; cache uses 2304 KiB")],
          ])}
          <p>${L("实验页：画面左右分别是全量 DDGI 和 Mobile-DDGI，可以调探针预算、切到 round-robin、显示探针重要性；另一个视图对比纯路径追踪和带缓存的路径追踪。", "Lab: full DDGI and Mobile-DDGI side by side, with the probe budget, round-robin policy and probe-importance display; another view compares plain path tracing with the cached version.")}</p>
          ${lab(2, "gi")}

          <h2 id="accel">3. ${L("光追加速结构", "Ray-Tracing Acceleration Structures")}</h2>
          <p>${L(
            "<strong>A2</strong>：动画角色每帧都在变形，CPU 射线查询通常要每帧 refit 或重建蒙皮网格的 BVH。A2 用一个粗的四面体笼包住静止网格，笼里每个四面体对应的三角形只在静止姿态下建一次 BVH；每帧只蒙皮笼的顶点、重建四面体这一层，射线进入四面体后用重心坐标变换回静止空间再求交。代价是四面体内部的变形被近似成线性。<strong>A4</strong>：植被和镂空材质用 1-bit alpha 遮罩。A4 把遮罩按 Morton 顺序组织成 16 叉树，再把相同的子树合并成 DAG，得到可以随机访问、无需解压的无损编码；每个节点还存聚合不透明度，远处直接按层级取覆盖率。原方法针对硬件 opacity micromap，WebGL2 没有这个功能，3a 把它用在普通 alpha 遮罩纹理上。<strong>A1</strong>：把 BVH 的内部节点和叶子分别合并成固定大小的块（64 B 节点块、128 B 图元块），按每条光线搬运的字节数而不是计算量做 SAH。原方法面向硬件光追，3a 用这个布局改写 <code>GpuSceneBVH</code> 的着色器遍历。",
            "<strong>A2</strong>: animated characters deform every frame, so CPU ray queries usually refit or rebuild a skinned-mesh BVH per frame. A2 wraps the rest-pose mesh in a coarse tetrahedral cage and builds the BVH of the triangles inside each tet once, in rest pose. Per frame only the cage vertices are skinned and the tet level is rebuilt; a ray entering a tet is mapped back to rest space with barycentric coordinates and intersected there. The cost is that deformation inside a tet is approximated as linear. <strong>A4</strong>: foliage and cut-out materials use 1-bit alpha masks. A4 arranges the mask as a Morton-ordered 16-ary tree and merges identical subtrees into a DAG, giving a lossless encoding with random access and no decompression; each node also stores aggregate opacity, so distant lookups read coverage at the matching level. The original method targets hardware opacity micromaps, which WebGL2 lacks, so 3a applies it to ordinary alpha-mask textures. <strong>A1</strong>: BVH inner nodes and leaves are merged into fixed-size blocks (64 B node blocks, 128 B primitive blocks), and the SAH counts bytes moved per ray instead of operations. The original method targets hardware ray tracing; 3a uses the layout for the shader traversal of <code>GpuSceneBVH</code>.",
          )}</p>
          ${cites([
            ["A2", "Gruen et al., “Ray Tracing Massive Amounts of Animated Geometry”, <em>HPG 2026</em>", "10.1145/3820014"],
            ["A4", "Chernaik, Modisett, Billeter, “Common Subtree Merging Compressed Opacity Micromaps”, <em>HPG 2026</em>", "10.1145/3820017"],
            ["A1", "Haydel et al., “Memory-Efficient Bounding Volume Hierarchies with Merged Nodes for Hardware Ray Tracing”, <em>HPG 2026</em>", "10.1145/3820018"],
          ])}
          ${label("在 3a 里怎么用", "Usage in 3a")}
          ${codeBlock("3a/3d + 3a/optimize — tet cage, alpha-mask DAG, merged-node BVH", `import { TetCage, TetCageRaycaster, AlphaMaskDag, patchAlphaMaskDagMaterial, GpuSceneBVH, MergedNodeBVH } from "3a/3d";
import { encodeAlphaMaskDag } from "3a/optimize";

// A2: one cage per character geometry, shared by every instance
const cage = new TetCage(characterGeometry, { resolution: 16 });
const crowdRays = new TetCageRaycaster();
for (const mesh of crowd) crowdRays.add(mesh, cage);
// every frame, after posing the skeletons
crowdRays.update();
const hit = crowdRays.raycastFirst(ray.origin, ray.direction, 40);

// A4: alpha bytes (0..255) -> DAG; "dither" behaves like alphaHash, "threshold" like alphaTest
const dag = AlphaMaskDag.fromAlpha(alphaBytes, 1024, 1024);
patchAlphaMaskDagMaterial(leafMaterial, dag, { mode: "dither", flipY: true });
// offline: the same encoder with size statistics; new AlphaMaskDag(encoding) accepts its output
const encoding = encodeAlphaMaskDag(alphaBytes, 4096, 4096);
console.log(encoding.stats.bitsPerTexel);

// A1: merged-node layout built from the shared scene BVH
const tracer = new GpuSceneBVH().build([ground, props]);
const merged = MergedNodeBVH.fromSceneBVH(tracer);
const uniforms = { ...tracer.uniforms, ...merged.uniforms };   // traverse with MERGED_SCENE_BVH_GLSL`, lang)}
          ${label("实测（对基线）", "Measured against baselines")}
          ${table(resultHead, [
            [L("A2 与精确蒙皮网格命中一致", "A2 hits vs exact skinned mesh"), "—", "<strong>99.10%</strong>", L("深度差 p95 15.9 mm；124 个四面体的粗笼 91.63%", "depth difference p95 15.9 mm; coarse 124-tet cage 91.63%")],
            [L("A2，32 个角色每帧更新（CPU）", "A2, 32 characters, per-frame update (CPU)"), L("<code>SkinnedMeshBVH</code> refit 558.9 ms；重建 735.7 ms", "<code>SkinnedMeshBVH</code> refit 558.9 ms; rebuild 735.7 ms"), "<strong>13.42 ms</strong>", L("内存 6.40 MB vs 10.38 MB；查询 14.2 vs 39.9 µs/光线", "memory 6.40 MB vs 10.38 MB; query 14.2 vs 39.9 µs/ray")],
            [L("A4，4096² 叶片遮罩", "A4, 4096² leaf mask"), L("原始 1-bit 2 MiB；顺序 RLE 46,090 B；无损 WebP 26,136 B", "raw 1-bit 2 MiB; sequential RLE 46,090 B; lossless WebP 26,136 B"), "95,828 B (0.0457 bit/texel)", L("无损。DAG 比 RLE 和 WebP 都大，它的价值是不解压就能随机访问。草地 4096²：188,532 B vs RLE 150,702 B vs WebP 44,014 B；随机噪声对照 1.267 bit/texel，没有压缩", "lossless. The DAG is larger than RLE and WebP; its value is random access without decoding. Grass 4096²: 188,532 B vs RLE 150,702 B vs WebP 44,014 B; random-noise control 1.267 bit/texel (no gain)")],
            [L("A1 每条主光线读取的字节", "A1 bytes fetched per primary ray"), L("二叉 BVH 1651 B", "binary BVH 1651 B"), "<strong>540 B</strong>", L("非相干光线 409 vs 1309 B", "incoherent rays 409 vs 1309 B")],
            [L("A1 显存", "A1 GPU memory"), L("二叉 BVH 951 KiB", "binary BVH 951 KiB"), L("closest-hit 912 KiB；仅遮挡 624 KiB", "closest hit 912 KiB; occlusion only 624 KiB"), L("closest-hit 只省约 4%，仅遮挡省约 34%", "closest hit saves only ~4%, occlusion-only ~34%")],
            [L("A1 96×96 主光线耗时（SwiftShader）", "A1 96×96 primary rays (SwiftShader)"), L("二叉 10 ms", "binary 10 ms"), "19 ms", L("更慢：在 CPU 模拟下只有读取字节变少，时间没有变短", "slower: under CPU emulation only the fetched bytes improve, not the time")],
          ])}
          <p>${L("实验页：调人群数量和四面体笼分辨率、显示笼子、对人群发射射线；对比 DAG 遮罩和 alphaHash 的植被卡片；用合并节点 BVH 在 GPU 上追踪场景。", "Lab: change crowd size and cage resolution, show the cages and cast rays into the crowd; compare DAG masks with alphaHash on foliage cards; trace the scene on the GPU with the merged-node BVH.")}</p>
          ${lab(3, "accel")}

          <h2 id="volume">4. ${L("体积渲染", "Volume Rendering")}</h2>
          <p>${L(
            "BV1 <code>VolumeRaymarcher</code> 是通用的雾 / 云 / 烟 raymarcher：程序化噪声或 3D 纹理密度、单次散射、抖动步进，按深度和不透明场景合成，还能回放离线烘焙的密度序列（帧间线性插值）。V5 关注透射率：ray marching 得到的是光学深度 τ 的随机估计，直接取 exp(−τ̂) 有系统偏差。Jackknife 估计用两组随机数得到两个估计 τ0、τ1，再按 exp(−(τ0+τ1)/2)·cos((τ0−τ1)/2) 合成，近似无偏，步数和开销不变。V4 用 Gabor 核（高斯乘余弦）的混合表示体积：大形状用高斯，细节用 Gabor 核；远处按屏幕频率剪掉高频核来做 LOD，不需要重新拟合，也不增加存储。",
            "BV1 <code>VolumeRaymarcher</code> is a general fog / cloud / smoke ray marcher: procedural noise or 3D-texture density, single scattering, jittered steps, depth-composited with the opaque scene, and playback of offline-baked density sequences with linear blending between frames. V5 is about transmittance: ray marching gives a random estimate of optical depth τ, and taking exp(−τ̂) directly is biased. The jackknife estimator takes two estimates τ0, τ1 from two sets of random numbers and combines them as exp(−(τ0+τ1)/2)·cos((τ0−τ1)/2), which is close to unbiased at the same step count and cost. V4 represents a volume as a mixture of Gabor kernels (Gaussian times cosine): Gaussians for the large shapes, Gabor kernels for detail. Far away, high-frequency kernels are pruned by screen frequency for LOD, without refitting or extra storage.",
          )}</p>
          ${cites([
            ["V5", "Peters, “Jackknife Transmittance and MIS Weight Estimation”, <em>ACM TOG 2025 (SIGGRAPH Asia)</em>", "10.1145/3763273"],
            ["V4", "Condor et al., “Gabor Fields: Orientation-Selective Level-of-Detail for Volume Rendering”, <em>ACM TOG 2026</em>", "10.1145/3811369"],
            ["BV5", "Condor et al., “Don't Splat your Gaussians”, <em>ACM TOG 2025</em>", "10.1145/3711853"],
          ])}
          ${label("在 3a 里怎么用", "Usage in 3a")}
          ${codeBlock("3a/3d — VolumeRaymarcher (BV1 + V5) and GaborFieldVolume (V4)", `import * as THREE from "three";
import { VolumeRaymarcher, bakeSmokeSequence, GaborFieldVolume, generateCloudField } from "3a/3d";

const smoke = new VolumeRaymarcher({
  bounds: new THREE.Box3(new THREE.Vector3(-2, 0, -2), new THREE.Vector3(2, 4, 2)),
  shape: "plume", steps: 48, lightSteps: 4, misSteps: 4,
  lightDirection: sun.position.clone().normalize(),
  estimator: "naive",                  // default: lower error per frame
});
smoke.setDepthTexture(opaqueTarget.depthTexture);
scene.add(smoke.mesh);
smoke.setEstimator("jackknife");       // when frames are accumulated (TAA, captures, bakes)
smoke.setDensitySequence(bakeSmokeSequence({ frames: 12, size: 40 }), { fps: 10, loop: true });

const clouds = new GaborFieldVolume(generateCloudField({ count: 14, size: [14, 2, 14] }), {
  gridResolution: 32, lod: { mode: "smooth" },
});
scene.add(clouds.mesh);

// every frame
smoke.update(dt);
clouds.update(camera, renderer.domElement.height);`, lang)}
          ${label("实测（对基线）", "Measured against baselines")}
          ${table(resultHead, [
            [L("透射率偏差（40 种一维介质 × 3000 次，各 8 个样本）", "Transmittance bias (40 1D media × 3000 trials, 8 samples each)"), "exp(−τ̂) 5.27e-3", "<strong>1.18e-3</strong> (4.5×)", L("方差感知采样下低 8.8 倍", "8.8× lower with variance-aware sampling")],
            [L("渲染烟雾，累积 96 帧，平均带符号误差", "Rendered smoke, 96 accumulated frames, mean signed error"), "naive 3.47e-4", "<strong>4.95e-5</strong> (7.0×)", L("重要性采样光线时低 8.7 倍", "8.7× lower with importance-sampled light rays")],
            [L("同一场景单帧 MAE", "Same scene, single-frame MAE"), "naive <strong>8.20e-4</strong>", "1.57e-3", L("jackknife 单帧差 1.91 倍，所以默认估计器是 naive，累积输出时再切 jackknife", "jackknife is 1.91× worse per frame, so the default estimator is naive; switch to jackknife for accumulated output")],
            [L("同预算拟合（96 个核）", "Equal-budget fit (96 kernels)"), L("带符号高斯 40.95 dB；非负高斯 35.56 dB", "signed Gaussians 40.95 dB; non-negative 35.56 dB"), "Gabor <strong>47.58 dB</strong>", "PSNR"],
            [L("远景 LOD（距离 24）", "Far LOD (distance 24)"), L("不剪枝 129,784 次核求值；混叠闪烁 2.89e-3", "no pruning: 129,784 kernel evaluations; alias flicker 2.89e-3"), L("46,869 次（少 2.8 倍）；1.52e-3", "46,869 (2.8× fewer); 1.52e-3"), L("中距离时 LOD 误差 4.14e-3，略高于不剪枝的 3.61e-3", "at mid distance the LOD error 4.14e-3 is slightly higher than 3.61e-3 without pruning")],
            [L("密度序列回放", "Density-sequence playback"), "—", L("GPU 与 CPU 插值差 2.5e-6", "GPU vs CPU blend 2.5e-6"), L("取最近帧的对照误差最高 1.48", "nearest-frame control error up to 1.48")],
          ])}
          <p>${L("实验页：烟雾场景里切换 naive / jackknife / 分屏、换密度来源（fbm、雾堤、烘焙序列）并测对参考的误差；云层场景对比 Gabor 和只用高斯，并切换 LOD 模式。", "Lab: in the smoke scene switch naive / jackknife / split view, change the density source (fbm, fog bank, baked sequence) and measure the error against a reference; in the cloud scene compare Gabor against Gaussians only and switch LOD modes.")}</p>
          ${lab(4, "volume")}

          <h2 id="hair">5. ${L("毛发多次散射", "Hair Multiple Scattering")}</h2>
          <p>${L(
            "光在毛发里会在成千上万根纤维之间反复散射，浅色毛发的亮度大部分来自多次散射，只算单次散射（加阴影）会明显偏暗。BM2 dual scattering 用沿光照方向的纤维密度（deep opacity map）统计近似全局多次散射，是确定性的，一帧就收敛。M2 把毛发当成体积：先把纤维密度体素化，在体积里近似追踪多次散射，再在表面用纤维 BCSDF 出射；它是随机采样，逐帧累积。",
            "Light bounces between thousands of fibres; most of the brightness of light-coloured hair comes from multiple scattering, so single scattering with shadows alone is clearly too dark. BM2 dual scattering approximates global multiple scattering from fibre-density statistics along the light direction (a deep opacity map); it is deterministic and converges in one frame. M2 treats the hair as a volume: it voxelises fibre density, traces approximate multiple scattering through that volume and exits through the fibre BCSDF at the surface. It is stochastic and accumulates over frames.",
          )}</p>
          ${cites([
            ["BM2", "Zinke et al., “Dual Scattering Approximation for Fast Multiple Scattering in Hair”, <em>ACM TOG 2008</em>", "10.1145/1360612.1360631"],
            ["M2", "Hu et al., “Efficient Fur and Hair Multiple Scattering Using Volumetric Approximation”, <em>ACM TOG 2026</em>", "10.1145/3811343"],
          ])}
          ${label("在 3a 里怎么用", "Usage in 3a")}
          ${codeBlock("3a/3d — HairStrands + HairRenderer", `import { HairStrands, HairFiberBCSDF, HairRenderer, HAIR_M2_PRESETS } from "3a/3d";

const strands = HairStrands.furBall({ strandCount: 22000, guideCount: 200, radius: 0.0026 });
const fiber = new HairFiberBCSDF({ sigmaA: HairFiberBCSDF.sigmaAFromHairTone(0.8), betaM: 0.3, betaN: 0.3 });
const hair = new HairRenderer(renderer, strands, {
  width, height, fiber, domSize: 1024,
  mode: "m2",                          // "single" | "dual" (BM2) | "m2"
  m2: { ...HAIR_M2_PRESETS.fur },
});

// every frame
hair.lightDir.copy(sunDirection);
hair.render(camera);
hair.present();`, lang)}
          ${label("实测（对基线）", "Measured against baselines")}
          ${table(resultHead, [
            [L("浅色绒毛，4 个未参与调参的视角，块相对 L2 误差", "Light fur, 4 held-out views, block relative L2 error"), L("单次散射 0.601；dual 0.363", "single 0.601; dual 0.363"), L("M2 0.334（1 帧）/ <strong>0.233</strong>（32 帧）", "M2 0.334 (1 frame) / <strong>0.233</strong> (32 frames)")],
            [L("逆光视角", "Backlit views"), "—", L("M2 平均亮度是参考的 1.29 / 1.26 倍", "M2 mean brightness 1.29× / 1.26× the reference"), L("重新拟合后仍偏亮；单帧 M2 在一个逆光视角（rim-below）不如 dual", "still too bright after refitting; single-frame M2 loses to dual on one backlit view (rim-below)")],
            [L("深色毛发", "Dark hair"), L("单次 0.1688；dual 0.1672", "single 0.1688; dual 0.1672"), "0.1677", L("多次散射弱，三者差不多", "little multiple scattering; all three are close")],
            [L("灯光每帧转 0.5°，帧间变化", "Light rotating 0.5°/frame, frame-to-frame change"), L("每帧重置 20.8%", "reset every frame 20.8%"), L("<strong>4.4%</strong>（4 帧灯光历史）", "<strong>4.4%</strong> (4-frame light history)"), L("dual（确定性）2.1%；相机移动时 M2 历史直接重置", "dual (deterministic) 2.1%; camera motion resets the M2 history")],
            [L("64×64 重新着色（SwiftShader）", "64×64 re-shade (SwiftShader)"), L("单次 2.7 ms；dual 2.4 ms", "single 2.7 ms; dual 2.4 ms"), "3.8 ms", ""],
          ].map((r) => (r.length === 3 ? [...r, ""] : r)))}
          <p>${L("实验页：绒球或长发，切换单次 / dual / M2、分屏对比、调发色和灯光方位，并可以和 CPU 路径追踪的小块参考比较。", "Lab: fur ball or long hair, switch single / dual / M2, split view, change hair colour and light azimuth, and compare with a CPU path-traced reference patch.")}</p>
          ${lab(5, "hair")}

          <h2 id="surface-fx">6. ${L("表面材质", "Surface Materials")}</h2>
          <p>${L(
            "<strong>M3</strong>：金属漆、雪和砂石上的闪点来自表面上大量微小镜面面元。M3 把 NDF 写成平滑 NDF 乘一个随机离散项，对一个像素覆盖的 UV 足迹，用常数次运算估计其中有多少面元朝向半向量：近处是一颗颗闪点，远处平滑收敛到 GGX / Beckmann，开销与面元密度无关。<strong>F13</strong>：被大幅拉伸的表面（岩浆、泥浆、被拉扯的软体）用普通 UV 纹理会被拉成长条。F13 用一组方向波叠加生成程序化纹理，按每个片元的局部形变（UV 导数或顶点属性）调整波的频谱，让细节尺度保持不变（spectrum / isotropy 模式），或者有意随表面平流（advect 模式）。除 UV 外不存任何形变历史。",
            "<strong>M3</strong>: the glints on metallic paint, snow and sand come from many tiny mirror facets. M3 writes the NDF as a smooth NDF times a random discrete term and, for the UV footprint of a pixel, estimates in a constant number of operations how many facets face the half vector: up close you see individual glints, far away it converges smoothly to GGX / Beckmann, and the cost does not depend on facet density. <strong>F13</strong>: on heavily stretched surfaces (lava, mud, pulled soft bodies) an ordinary UV texture smears into streaks. F13 builds a procedural texture from a set of directional waves and adapts their spectrum to the local deformation of each fragment (UV derivatives or a vertex attribute), so the detail scale stays constant (spectrum / isotropy modes) or is deliberately advected with the surface (advect mode). Nothing but the UVs is stored.",
          )}</p>
          ${cites([
            ["M3", "Kemppinen et al., “Evaluating and Sampling Glinty NDFs in Constant Time”, <em>ACM TOG 2025 (SIGGRAPH Asia)</em>", "10.1145/3763282"],
            ["F13", "Kalinov et al., “Physics-Inspired Procedural Texturing of Extremely Deformable Surfaces”, <em>ACM TOG 2026</em>", "10.1145/3811353"],
          ])}
          ${label("在 3a 里怎么用", "Usage in 3a")}
          ${codeBlock("3a/3d — glint NDF and deformable wave textures (material patches)", `import * as THREE from "three";
import { patchGlintMaterial, patchDeformableWaveTexture } from "3a/3d";

const paint = new THREE.MeshPhysicalMaterial({ color: 0x7a1020, roughness: 0.25, metalness: 0.85, clearcoat: 1 });
const glintUniforms = patchGlintMaterial(paint, {
  env: true, density: 1.2e6, microRoughness: 0.012, uvScale: 3,
  colorMix: 0.6, colorA: 0xffd080, colorB: 0x80c0ff,
});

const lava = new THREE.MeshStandardMaterial();
patchDeformableWaveTexture(lava, {
  mode: "spectrum",                    // "spectrum" | "isotropy" | "advect"
  directions: 32, metric: "derivative", restScale: 4,
});`, lang)}
          ${label("实测（对基线）", "Measured against baselines")}
          ${table(resultHead, [
            [L("M3 GPU 与 JS 参考", "M3 GPU vs JS reference"), "—", L("9216/9216 像素误差 &lt; 3%", "9216/9216 pixels within 3%"), ""],
            [L("M3 视野拉远（7.5e-2 uv/像素）", "M3 far view (7.5e-2 uv/px)"), L("平滑 GGX", "smooth GGX"), L("平均亮度比 0.999，无闪点", "mean ratio 0.999, no glints"), L("近处（1.7e-3 uv/像素）126 个闪点", "126 glints up close (1.7e-3 uv/px)")],
            [L("M3 平移时闪烁", "M3 flicker while panning"), L("点采样对照 0.06", "point-sampled control 0.06"), "<strong>0.0172</strong>", L("足迹滤波", "footprint filtering")],
            [L("M3 着色器开销", "M3 shader cost"), L("普通 GGX：ALU 38", "plain GGX: ALU 38"), L("ALU 184，1 次纹理读取", "ALU 184, 1 texture fetch"), ""],
            [L("F13 拉伸 10 倍后的细节尺度", "F13 detail scale after 10× stretch"), L("advect ×10.9（随表面拉长）", "advect ×10.9 (stretches with the surface)"), "spectrum ×0.72; isotropy <strong>×0.97</strong>", L("1.0 表示完全不变", "1.0 = unchanged")],
          ])}
          <p>${L("实验页：闪点 NDF 和普通 GGX 对比（雪堆、车漆、宝石），调密度和微粗糙度；形变波纹理在 UV 平铺、spectrum、isotropy、advect 之间切换，可以调最大拉伸。", "Lab: glint NDF vs plain GGX (snow mound, car paint, gem) with density and micro-roughness controls; deformable wave textures switch between plain UVs, spectrum, isotropy and advect, with an adjustable maximum stretch.")}</p>
          ${lab(6, "surface-fx")}

          <h2 id="temporal-sr">7. ${L("时域超分与插帧", "Temporal Super-Resolution & Frame Interpolation")}</h2>
          <p>${L(
            "BT1 <code>VelocityBuffer</code> 输出每像素运动矢量（当前帧与上一帧屏幕 UV 之差），支持普通网格、InstancedMesh 和 SkinnedMesh，同时输出线性深度和动态物体标记。T1（Mob-SS）用它做移动端时域超分：以较低分辨率渲染，每个 2×2 低分辨率块按深度的三值模式判定边缘方向，查一张训练好的 LUT 得到 4×4 重建滤波器（运行时不做神经网络推理），再做时域累积；插帧部分在阴影遮罩上做块匹配光流，补上运动矢量覆盖不到的阴影移动。3a 的端口放在单独的 <code>3a/t1</code> 包里，因为官方代码是 CC BY-NC 4.0。",
            "BT1 <code>VelocityBuffer</code> writes per-pixel motion vectors (current minus previous screen UV) for meshes, InstancedMesh and SkinnedMesh, together with linear depth and a dynamic-object flag. T1 (Mob-SS) uses them for mobile temporal super-resolution: render at reduced resolution, classify each 2×2 low-res patch by a ternary depth pattern into an edge direction, look up a trained LUT for a 4×4 reconstruction filter (no neural inference at runtime), then accumulate over time. Frame interpolation adds block-matching optical flow on a shadow mask to catch shadow motion that motion vectors miss. The 3a port lives in the separate <code>3a/t1</code> package because the official code is CC BY-NC 4.0.",
          )}</p>
          ${cites([
            ["T1", "Yang et al., “Lightweight, Edge-Aware, and Temporally Consistent Supersampling for Mobile Real-Time Rendering”, <em>ACM TOG 2025</em>", "10.1145/3763348"],
          ])}
          ${label("在 3a 里怎么用", "Usage in 3a")}
          ${codeBlock("3a/3d + 3a/t1 (CC BY-NC 4.0) — Mob-SS inside PostProcessStack", `import { PostProcessStack, VelocityBuffer } from "3a/3d";
import { TemporalSupersampler, TemporalUpscalePass } from "3a/t1";

const sr = new TemporalSupersampler(renderer, { width, height, scale: 0.5, mode: "t1", interpolation: false });
const post = new PostProcessStack(renderer, scene, camera, {
  width, height, bloom: { strength: 0.6 },
  scenePass: new TemporalUpscalePass(scene, camera, sr),   // replaces the RenderPass
});

// every frame
post.render();

// without the post stack: sr.render(scene, camera) returns the upscaled texture.
// Motion vectors alone (RGBA = uv delta, linear depth, dynamic flag):
const velocity = new VelocityBuffer(renderer, { width, height });
const motion = velocity.render(scene, camera);`, lang)}
          ${label("实测（对基线）", "Measured against baselines")}
          ${table(resultHead, [
            [L("运动矢量最大误差（像素）", "Motion-vector max error (px)"), L("只算相机运动的对照 0.402 / 1.321 / 2.313", "camera-only control 0.402 / 1.321 / 2.313"), L("网格 0.013；Instanced 0.020；蒙皮 0.073", "mesh 0.013; instanced 0.020; skinned 0.073"), ""],
            [L("¼ 像素超分 PSNR", "¼-pixel SR, PSNR"), L("双线性 26.83；调好的 TAA <strong>28.34</strong>", "bilinear 26.83; tuned TAA <strong>28.34</strong>"), "T1 27.36", L("TAA 高 0.97 dB；T1 不需要子像素抖动", "TAA is 0.97 dB better; T1 needs no sub-pixel jitter")],
            [L("½ 像素超分 PSNR", "½-pixel SR, PSNR"), L("双线性 29.32；TAA <strong>30.53</strong>", "bilinear 29.32; TAA <strong>30.53</strong>"), "T1 29.64", L("TAA 高 0.89 dB", "TAA is 0.89 dB better")],
            [L("闪烁（¼ 像素，16 帧）", "Flicker (¼ pixels, 16 frames)"), L("双线性 0.0012；TAA 0.0047", "bilinear 0.0012; TAA 0.0047"), "<strong>0.0009</strong>", ""],
            [L("插帧 PSNR", "Frame interpolation, PSNR"), L("帧混合 28.44；只用运动矢量 29.04", "frame blend 28.44; motion vectors only 29.04"), "<strong>29.73</strong>", L("阴影区域 21.71 vs 只用运动矢量 19.89", "shadow pixels 21.71 vs 19.89 with motion vectors only")],
            [L("每次耗时（SwiftShader，¼ 像素）", "Time per pass (SwiftShader, ¼ pixels)"), L("双线性 1.22 ms；TAA 5.20 ms", "bilinear 1.22 ms; TAA 5.20 ms"), "10.65 ms", ""],
          ])}
          <p>${L("实验页：切换原生 / 双线性 / TAA / T1 / 运动矢量视图，选择渲染像素比例（¼、½），打开插帧，或显示与原生渲染的误差（×4）。", "Lab: switch native / bilinear / TAA / T1 / motion-vector view, choose the render pixel ratio (¼, ½), enable interpolation, or show the error against native rendering (×4).")}</p>
          ${lab(7, "temporal-sr")}

          <h2 id="particle-fluid">8. ${L("粒子流体", "Particle Fluids")}</h2>
          <p>${L(
            "PBF（BF2）把不可压缩写成每个粒子的密度约束，用 Jacobi 迭代投影粒子位置；迭代次数少时水会被压缩。IPBF（F2）把约束写成带柔度的隐式能量并加阻尼项，按 XPBD 的方式求解。DFSPH（BF3）是基于压力求解的 SPH，用 Volume Maps 处理边界。SPH 的一个难点是边界：常见做法是在墙里铺一层边界粒子，或在墙附近做数值积分。Tube Maps（F3）只用到墙面最近点的距离和该点的平均 / 高斯曲率，按闭式公式算出边界对密度的贡献；静态边界还能预先烘焙到网格上，运行时三线性查表。",
            "PBF (BF2) writes incompressibility as one density constraint per particle and projects positions with Jacobi iterations; with few iterations the fluid compresses. IPBF (F2) writes the constraints as an implicit compliant energy with a damping term and solves it XPBD-style. DFSPH (BF3) is pressure-solver SPH with Volume Maps for boundaries. Boundaries are one of the hard parts of SPH: the usual options are a layer of boundary particles inside walls or numerical integration near walls. Tube Maps (F3) only needs the distance to the closest wall point and the mean / Gaussian curvature there, and gives the boundary density contribution in closed form; static boundaries can be baked to a grid and looked up trilinearly at runtime.",
          )}</p>
          ${cites([
            ["BF2", "Macklin, Müller, “Position Based Fluids”, <em>ACM TOG 2013</em>", "10.1145/2461912.2461984"],
            ["F2", "Diaz et al., “Implicit Position-Based Fluids”, <em>SIGGRAPH Asia 2025</em>", "10.1145/3757377.3764005"],
            ["BF3", "Bender, Koschier, “Divergence-Free Smoothed Particle Hydrodynamics”, <em>SCA 2015</em>", "10.1145/2786784.2786796"],
            ["BF3", "Bender et al., “Volume Maps: An Implicit Boundary Representation for SPH”, <em>MIG 2019</em>", "10.1145/3359566.3360077"],
            ["F3", "Nogina, Sellán, “Tube Maps: Fast SPH Boundary Handling with Tubular Coordinates”, <em>SIGGRAPH 2026</em>", "10.1145/3799902.3811118"],
          ])}
          ${label("在 3a 里怎么用", "Usage in 3a")}
          ${codeBlock("3a/3d — ParticleFluid (IPBF / PBF / DFSPH) + Tube Maps", `import * as THREE from "three";
import { ParticleFluid, TubeMapShape, TubeMapBoundary, TubeMapGrid, createBowlGeometry } from "3a/3d";

const r = 0.022, h = 4 * r;                               // particle radius, SPH support radius
const bowl = TubeMapShape.mesh(createBowlGeometry({ radius: 0.5, height: 0.85 }));
const tube = new TubeMapBoundary({ supportRadius: h, shapes: [bowl] });
const baked = new TubeMapGrid(tube, {                      // static solid: bake once
  min: new THREE.Vector3(-0.56, -0.06, -0.56), max: new THREE.Vector3(0.56, 0.91, 0.56), cellSize: h / 3,
});
const fluid = new ParticleFluid({
  maxParticles: 6000, particleRadius: r, boundaries: [baked],
  solver: "ipbf", iterations: 8,                           // "ipbf" | "pbf" | "dfsph"
});
fluid.addBlock(new THREE.Vector3(-0.47, 0.03, -0.2), new THREE.Vector3(-0.08, 0.62, 0.2));

// every frame; positions in fluid.pos (Float64Array xyz, fluid.count particles)
fluid.step(1 / 120);`, lang)}
          ${label("实测（对基线）", "Measured against baselines")}
          ${table(resultHead, [
            [L("边界密度求值速度", "Boundary density evaluation speed"), L("3072 点数值积分；边界粒子", "3072-node quadrature; boundary particles"), L("快 <strong>343</strong> 倍；比边界粒子快 1.43 倍", "<strong>343×</strong> faster; 1.43× vs boundary particles"), ""],
            [L("碗形网格溃坝", "Dam break in a mesh bowl"), L("边界粒子：0 穿透，墙边密度 0.9938", "boundary particles: 0 penetrations, wall density 0.9938"), L("0 穿透；0.9978（直接）/ 0.9974（烘焙）", "0 penetrations; 0.9978 (direct) / 0.9974 (baked)"), ""],
            [L("单步收敛误差比 IPBF/PBF，1/2/4/8 次迭代", "One-step error ratio IPBF/PBF at 1/2/4/8 iterations"), "—", "1.42 / 1.58 / 0.80 / 0.04", L("小于 1 表示 IPBF 更好；1–2 次迭代时更差", "below 1 means IPBF is better; worse at 1–2 iterations")],
            [L("静止水柱 |ρ−1| 比 IPBF/PBF，2/4/8 次迭代", "Resting column |ρ−1| ratio IPBF/PBF at 2/4/8 iterations"), "—", "0.26 / 0.60 / 0.44", L("去掉阻尼后 0.36 / 1.16 / 1.81：4/8 次迭代的优势来自阻尼", "without damping 0.36 / 1.16 / 1.81: the 4/8-iteration advantage comes from damping")],
            [L("最大稳定时间步（2 次迭代）", "Largest stable time step (2 iterations)"), "PBF 1/60", "IPBF 1/60", L("没有扩大稳定步长；dt ≥ 1/30 时 IPBF 不发散但过度压缩", "no larger stable step; at dt ≥ 1/30 IPBF stays finite but over-compresses")],
            [L("DFSPH 静止水柱 |ρ−1|", "DFSPH resting column |ρ−1|"), "—", "1.4e-2 – 2.9e-2", ""],
          ])}
          <p>${L("实验页：在 IPBF / PBF / DFSPH 之间切换，调时间步和迭代次数，边界可选烘焙 Tube Map、直接 Tube Map 或边界粒子；粒子按密度误差着色。", "Lab: switch IPBF / PBF / DFSPH, change the time step and iteration count, and choose a baked tube map, direct tube map or boundary particles; particles are coloured by density error.")}</p>
          ${lab(8, "particle-fluid")}

          <h2 id="grid-fluid">9. ${L("网格流体", "Grid Fluids")}</h2>
          <p>${L(
            "FLIP（BF4）在粒子和 MAC 网格之间来回传递速度：网格上做压力投影保证不可压缩，粒子负责平流并保留细节。时间步大（CFL 数高）时，粒子一步穿过很多格子，体积会漂移、水面出现锯齿。ST-FLIP（F1）给每个粒子一个时间偏移，粒子到网格的传输同时在空间和时间上加权，再按 CFL 目标自适应划分子步，大步长下更准。BF1 是经典的 Stam 稳定流体烟雾，在 WebGL2 浮点纹理上 ping-pong：半拉格朗日平流、浮力、涡量约束、Jacobi 压力投影。",
            "FLIP (BF4) transfers velocity between particles and a MAC grid: the grid does the pressure projection for incompressibility, the particles advect and keep detail. At large time steps (high CFL numbers) particles cross many cells per step, volume drifts and the surface gets jagged. ST-FLIP (F1) gives each particle a time offset and weights the particle-to-grid transfer in space and time, with CFL-adaptive sub-steps, so it stays more accurate at large steps. BF1 is the classic Stam stable-fluids smoke, ping-ponged on WebGL2 float textures: semi-Lagrangian advection, buoyancy, vorticity confinement, Jacobi pressure projection.",
          )}</p>
          ${cites([
            ["BF4", "Zhu, Bridson, “Animating Sand as a Fluid”, <em>ACM TOG 2005</em>", "10.1145/1073204.1073298"],
            ["F1", "Braun et al., “Spatiotemporal FLIP (ST-FLIP)”, <em>ACM TOG 2026</em>", "10.1145/3811289"],
            ["BF1", "Stam, “Stable Fluids”, <em>SIGGRAPH 1999</em>", "10.1145/311535.311548"],
            ["BF1", "Fedkiw, Stam, Jensen, “Visual Simulation of Smoke”, <em>SIGGRAPH 2001</em>", "10.1145/383259.383260"],
          ])}
          ${label("在 3a 里怎么用", "Usage in 3a")}
          ${codeBlock("3a/3d — FlipFluid (FLIP / ST-FLIP) + GpuSmoke2D", `import { FlipFluid, GpuSmoke2D } from "3a/3d";

const fluid = new FlipFluid({
  nx: 32, ny: 16, nz: 8, dx: 0.05, origin: [0, 0, -0.2],
  maxParticles: 32 * 16 * 8 * 6,
  method: "stflip",                    // "flip" = classic FLIP baseline
});
fluid.addSolidBox([0.62, 0, -0.08], [0.7, 0.22, 0.08]);
fluid.addParticleBox([0, 0, -0.2], [0.5, 0.45, 0.2]);

const smoke = new GpuSmoke2D(renderer, { width: 128, height: 128, pressureIterations: 40, vorticity: 1.5, openTop: true });
smoke.addEmitter({ x: 64, y: 14, radius: 6, density: 1.2, temperature: 1.6, vy: 25 });
smoke.setObstacleCircle(78, 70, 9).updateObstacles();

// every frame
fluid.advanceFrame(1 / 60);           // CFL-adaptive sub-steps inside the frame
const points = fluid.getRenderPositions();   // Float32Array xyz, fluid.count particles
smoke.step(1 / 60);
smokeMaterial.map = smoke.texture;`, lang)}
          ${codeBlock("3a/3d — FlipFluid two-way coupled with AvbdRigidWorld + screen-space water", `import { FlipFluid, AvbdRigidWorld, ScreenSpaceFluidRenderer } from "3a/3d";

const tank = FlipFluid.fromBounds({
  boundsMin: [-4, 0, -2.5], boundsMax: [4, 5, 2.5], cellSize: 0.36,
  maxParticles: 16000, method: "stflip",
});
tank.addParticleBox([-3.8, 0.1, -2.3], [1.8, 2.7, 2.3]);
const world = new AvbdRigidWorld({ groundY: 0 });
const crate = world.addBody({ shape: "box", position: [-1, 0.55, 0], halfExtents: [0.38, 0.25, 0.38], mass: 38 });
// static bodies (mass 0), e.g. tank walls, are obstacles for the water as well; shapes are exact
// (box, sphere, capsule, convex hull), not bounding boxes
const ssfr = new ScreenSpaceFluidRenderer(renderer, { maxParticles: tank.maxParticles, preset: "water" });

// every frame: bodies become moving solid cells; buoyancy acts at the centre of buoyancy and drag is
// summed over volume samples (force + torque, linearly implicit), plus added mass
tank.step(dt, { rigidWorld: world });   // or tank.advanceFrame(dt, 4, { rigidWorld: world })
world.step(dt);
renderer.render(scene, camera);
ssfr.render(tank, camera);              // smoothed water surface, whitecaps from tank.foam

// on input: a wave pushed into the tank
tank.applyWaveImpulse([-2.5, 1, 0], [14, 7.5, 0], 2.2);`, lang)}
          ${label("实测（对基线）", "Measured against baselines")}
          ${table(resultHead, [
            [L("CFL 8 误差（对小步长参考，2 个种子，t = 1 s）", "CFL 8 error (vs small-step reference, 2 seeds, t = 1 s)"), L("FLIP 0.610；PF-FLIP 0.482", "FLIP 0.610; PF-FLIP 0.482"), "<strong>0.362</strong>", L("PF-FLIP 是 ST-FLIP 只有空间部分的版本；种子间噪声 0.146", "PF-FLIP is ST-FLIP's spatial part only; seed-to-seed noise 0.146")],
            [L("CFL 8 体积漂移", "CFL 8 volume drift"), "0.571; 0.371", "<strong>0.218</strong>", ""],
            [L("CFL 4 误差", "CFL 4 error"), "0.250; 0.275", "<strong>0.218</strong>", L("CFL 1 时 0.145", "0.145 at CFL 1")],
            [L("CFL 8 每步耗时（CPU）", "CFL 8 time per step (CPU)"), "FLIP 61.5 ms", "43.7 ms", ""],
            [L("BF1 GPU 压力投影 vs CPU 参考", "BF1 GPU pressure projection vs CPU reference"), "—", "max |Δu| 9.54e-7", L("散度 rms 1.49e-2 → 8.57e-4", "divergence rms 1.49e-2 → 8.57e-4")],
            [L("与 <code>AvbdRigidWorld</code> 双向耦合（20 Hz × 90 步，浪冲击后）", "Two-way coupling with <code>AvbdRigidWorld</code> (20 Hz × 90 steps, after a wave impulse)"), L("关掉浮力（<code>fluidDensity: 0</code>）：38 kg 木箱留在底部 0.00 m", "buoyancy off (<code>fluidDensity: 0</code>): the 38 kg crate stays at 0.00 m"), L("木箱从水底浮起、最后浮在水面；1600 kg 铁球沉底", "the crate rises from the bottom and ends floating on the surface; the 1600 kg iron ball sinks"), L("无 NaN、无粒子越界。浪沿墙涌到水箱顶时木箱随水柱上升，最高 4.85 m，不超过附近水的上抛高度 5.25 m", "no NaN, no particle out of bounds. When the wave runs up the wall to the tank top the crate rides the column, peaking at 4.85 m, below the ballistic apex of the nearby water (5.25 m)")],
            [L("浮力力矩：倾斜 35° 的浮板（300 kg/m³），3.5–5 s 平均倾角", "Buoyancy torque: plank tilted 35° (300 kg/m³), mean tilt over 3.5–5 s"), L("浮力作用在质心：36.2°", "buoyancy at the centre of mass: 36.2°"), "<strong>6.2°</strong>", L("FLIP 水面噪声让浮板晃几度", "FLIP surface noise rocks the plank by a few degrees")],
            [L("旋转凸包排开的体积", "Volume displaced by a rotated convex hull"), L("按包围盒：0.990 m³（+200%）", "as its bounding box: 0.990 m³ (+200%)"), L("<strong>0.328 m³</strong>（凸包 0.330 m³）", "<strong>0.328 m³</strong> (hull 0.330 m³)"), L("凸包内 0 个粒子", "0 particles inside the hull")],
          ])}
          <p>${L("耦合方式：每步把刚体按真实形状（盒、球、胶囊、凸包）体素化成运动固体，固体面上的速度是刚体速度 v + ω×r；浮力按当前浸没体积在浮心施加，阻力按体积采样点逐点计算并用线性隐式积分，不会超过水和物体的相对速度，同时计入附加质量。浪冲击时水会沿墙涌到水箱顶，木箱随水上升；越级物理内核教程里的水箱画的是封闭玻璃箱，水和刚体共用同一个顶。", "Coupling: every step the bodies are voxelised with their exact shapes (box, sphere, capsule, convex hull) into moving solid cells whose faces carry the rigid velocity v + ω×r; buoyancy uses the current submerged volume and acts at the centre of buoyancy; drag is summed over volume samples with a linearly implicit update, so it never exceeds the relative velocity of water and body; added mass is included. A wave impulse pushes water up the wall to the tank top and crates rise with it; the tank in the Next-Gen Physics tutorial is drawn as a closed glass box, and water and bodies share its top.")}</p>
          <p>${L("实验页：左边 FLIP、右边 ST-FLIP 同时溃坝，调 CFL 和网格分辨率、加障碍；另有 GPU 烟雾 / 火焰广告牌。<a href=\"#/tutorials/nextgen-physics\">越级物理内核教程</a>里的水箱场景（木箱、铁球、SSFR 水面）也用 <code>FlipFluid</code>。", "Lab: FLIP (left) and ST-FLIP (right) run the same dam break; change CFL and grid resolution, add an obstacle; plus a GPU smoke / fire billboard. The water tank in the <a href=\"#/tutorials/nextgen-physics\">Next-Gen Physics tutorial</a> (crates, iron balls, SSFR surface) also runs on <code>FlipFluid</code>.")}</p>
          ${lab(9, "grid-fluid")}

          <h2 id="flow-noise">10. ${L("流场特效", "Flow-Field Effects")}</h2>
          <p>${L(
            "Curl noise（BF9）对噪声势场取旋度得到无散速度场，粒子不会聚团，常用来做火星和烟尘。要让粒子绕开障碍，Bridson 的做法是在障碍附近衰减势场，但数值积分后粒子仍会钻进障碍。F7 换了构造：用两个标量函数梯度的叉积 ∇φ₁ × ∇φ₂ 得到无散场，并把其中一个函数换成障碍物的有符号距离，速度就沿着距离等值面流动、不穿过表面；还可以把粒子重投影回等值面，消除积分误差。F12 Mixwell 是 2D 流体笔刷：每一笔是正则化的速度笔刷，粒子漂移可以写成解析的反向漂移函数（RDF），多笔在着色器里逐像素串联求值，不需要网格平流，所以几百笔之后纹样依然清晰。",
            "Curl noise (BF9) takes the curl of a noise potential to get a divergence-free velocity field, so particles do not clump; it is the usual tool for embers and dust. To route particles around obstacles, Bridson attenuates the potential near the obstacle, but after numerical integration particles still enter it. F7 changes the construction: the cross product of two scalar gradients ∇φ₁ × ∇φ₂ is divergence-free, and when one of the functions is the obstacle's signed distance the velocity follows its level sets and never crosses the surface; particles can also be re-projected onto their level set to remove integration error. F12 Mixwell is a 2D fluid brush: each stroke is a regularised velocity brush whose particle drift has an analytic reverse-drift function (RDF), and strokes are chained per pixel in a shader with no grid advection, so patterns stay sharp after hundreds of strokes.",
          )}</p>
          ${cites([
            ["BF9", "Bridson, Houriham, Nordenstam, “Curl-Noise for Procedural Fluid Flow”, <em>ACM TOG 2007</em>", "10.1145/1276377.1276435"],
            ["F7", "Bærentzen et al., “Improving Curl Noise”, <em>SIGGRAPH Asia 2025</em>", "10.1145/3757377.3763980"],
            ["F12", "James, James, “Mixwell: Sharp 2D Fluid Brushes for Progressive Physics-Based Mixing”, <em>ACM TOG 2026</em>", "10.1145/3811312"],
          ])}
          ${label("在 3a 里怎么用", "Usage in 3a")}
          ${codeBlock("3a/3d — DivFreeNoiseField on a VfxSystem + MixwellMarbling", `import { DivFreeNoiseField, sphereSdf, attachDivFreeFlow, MixwellMarbling } from "3a/3d";

const field = new DivFreeNoiseField({
  frequency: 0.9, amplitude: 0.55, octaves: 2, seed: 7, flow: [0, 0.75, 0],
  bound: sphereSdf(0, 1.2, 0, 0.6), boundWidth: 0.7,    // particles flow around this sphere
});
const detach = attachDivFreeFlow(vfx, { layers: ["embers"], field, order: 2, reproject: true });   // vfx: VfxSystem

const marbling = new MixwellMarbling({ width: 512, height: 512, pattern: "marble", capacity: 2048 });
marbling.strokes.addPolyline([0.2, 0.5, 0.8, 0.5], 0.03, 0.18);   // points, eps, max segment length
marbling.invalidate();

// every frame
marbling.render(renderer);
poolMaterial.map = marbling.texture;   // re-read every frame`, lang)}
          ${label("实测（对基线）", "Measured against baselines")}
          ${table(resultHead, [
            [L("散度 max |∇·v| / ‖∇v‖", "Divergence max |∇·v| / ‖∇v‖"), L("可压缩对照（中位数）0.805", "compressible control (median) 0.805"), "1.65e-8", ""],
            [L("绕球形障碍，5 个种子 × 1000 粒子 × 200 步，进入障碍次数", "Around a sphere, 5 seeds × 1000 particles × 200 steps, obstacle entries"), "Bridson 4", "<strong>0</strong>", ""],
            [L("绕圆角盒，同上", "Around a rounded box, same setup"), "Bridson 14", "<strong>0</strong>", L("不重投影时 1", "1 without re-projection")],
            [L("JS 求值速度", "JS evaluation speed"), "Bridson 2.65 M/s", "3.91 M/s (1.48×)", ""],
            [L("Mixwell 398 笔后梯度能量（相对 16 spp 参考，1.0 = 同样锐利）", "Mixwell gradient energy after 398 strokes (vs 16-spp reference, 1.0 = equally sharp)"), L("半拉格朗日平流 0.363", "semi-Lagrangian advection 0.363"), L("RDF 4 spp 1.097（1 spp 1.669）", "RDF 4 spp 1.097 (1 spp 1.669)"), L("RMSE 0.0661 vs 0.1249", "RMSE 0.0661 vs 0.1249")],
          ])}
          <p>${L("实验页：左边火星绕障碍上升，在 F7 和 Bridson 之间切换、换球或圆角盒障碍；右边在池面上拖动画 Mixwell 笔刷，对比 RDF 组合和双线性平流。", "Lab: on the left, embers rise around an obstacle — switch F7 / Bridson and sphere / rounded box; on the right, drag on the pool to paint Mixwell strokes and compare RDF composition with bilinear advection.")}</p>
          ${lab(10, "flow-noise")}

          <h2 id="softbody">11. ${L("软体与碰撞", "Soft Bodies & Collision")}</h2>
          <p>${L(
            "<strong>D1</strong>：罚函数碰撞会穿透，连续碰撞检测又贵。Divide and Truncate 给每个顶点划出一个不与其他物体重叠的区域（由分隔平面切出），求解器给出的位移只要会越界就按比例缩短到区域内，所以无论求解器给出什么位移都不会穿透。planar 模式给每对物体放一个半空间，沿表面滑动和互相分离的位移不会被截断，只有会穿过平面的位移才被整体缩短；isotropic 模式让每个图元最多走到最近距离的一半，任何方向都受限，更简单但带来人工阻尼。3a 把它接进 <code>BoneChainPhysics({ collision })</code>，让披风、围巾的骨骼链不穿进身体胶囊体，关闭时与原实现逐位一致。<strong>D3</strong>：用形状匹配约束模拟可切割软体，体素化的身体分成互相重叠的区域；刀刃三角形切过时把区域沿切面拆成克隆区域，各块自然分开，也支持按组织类别摘除和拉扯撕裂。<strong>D2</strong>：VBD（BD2）对每个顶点做局部牛顿步、按图着色并行；迭代次数有限时常用 Chebyshev（BD3）加速，但它消除不了跨整个网格的低频误差。周期 Anderson 加速保留 Chebyshev 扫描，每隔 K 次迭代用最近两次的残差做一次最小二乘外推（窗口 m = 2），只多一个整数参数 K。3a 把这部分做成可复用的 <code>VbdAccelerator</code>，四面体 VBD 和布料 <code>VbdOgcCloth</code> 共用。",
            "<strong>D1</strong>: penalty collisions penetrate and continuous collision detection is expensive. Divide and Truncate gives every vertex a region that cannot overlap other objects (cut out by separating planes) and scales down any solver displacement that would leave it, so nothing penetrates whatever displacement the solver produces. Planar mode places one half-space per pair: sliding along and moving away from a surface is never truncated, only displacements that would cross the plane are shortened as a whole. Isotropic mode lets each primitive move at most half its closest distance in any direction, which is simpler but adds artificial damping. 3a wires it into <code>BoneChainPhysics({ collision })</code> so cape and scarf bone chains stay out of the body capsules; disabled, it is bit-for-bit identical to the original. <strong>D3</strong>: a cuttable soft body from shape-matching constraints over overlapping regions of a voxelised body; when blade triangles pass through, regions are split along the cut into cloned regions, so pieces separate, with excision by tissue class and tearing as well. <strong>D2</strong>: VBD (BD2) takes a local Newton step per vertex with graph-coloured parallelism; with a fixed iteration budget, Chebyshev acceleration (BD3) is common but cannot remove low-frequency error that spans the whole mesh. Periodic Anderson acceleration keeps the Chebyshev sweeps and, every K iterations, does a least-squares extrapolation from the last two residuals (window m = 2), adding a single integer parameter K. 3a packages it as a reusable <code>VbdAccelerator</code>, shared by tetrahedral VBD and the <code>VbdOgcCloth</code> cloth.",
          )}</p>
          ${cites([
            ["D1", "Chen et al., “Divide and Truncate”, <em>SIGGRAPH 2026</em>", "10.1145/3799902.3811143"],
            ["D3", "Myers, McGraw, “Real-Time Dissectible Deformable Models Using High-Performance Breakable Shape Constraints”, <em>HPG 2026</em>", "10.1145/3820013"],
            ["BD2", "Chen et al., “Vertex Block Descent”, <em>ACM TOG 2024</em>", "10.1145/3658179"],
            ["BD3", "Wang, “A Chebyshev Semi-Iterative Approach for Accelerating Projective and Position-Based Dynamics”, <em>ACM TOG 2015</em>", "10.1145/2816795.2818063"],
            ["D2", "Yang, Navkar, Deng, “Periodic Anderson Acceleration for GPU-based Elastic Body Simulation”, <em>HPG 2026</em>", "10.1145/3819834"],
          ])}
          ${label("在 3a 里怎么用", "Usage in 3a")}
          ${codeBlock("3a/3d — Divide-and-Truncate, breakable shape constraints, VBD + PAA", `import {
  DivideAndTruncate, DatPlane, BoneChainPhysics, BreakableShapeBody, VertexBlockDescent, createTetCylinder,
  createCapeMeshCloth, VbdAccelerator,
} from "3a/3d";

// D1 inside BoneChainPhysics: cape / scarf joints vs body capsules
const cape = new BoneChainPhysics({
  bones, chains,
  collision: {
    capsules: [{ bone: bones.spine, a: [0, 0, 0], b: [0, 0.5, 0], radius: 0.17 }],
    frame: characterRoot, radius: 0.03, mode: "planar",
  },
}).captureRestPose();
cape.update(dt, { speed });

// D1 standalone: truncate per-vertex displacements D (in place) for positions X
const dat = new DivideAndTruncate({ count: vertexCount, mode: "planar", colliders: [new DatPlane({ normal: [0, 1, 0], offset: 0 })] });
dat.detect(X);
dat.truncate(X, D);

// D3: cuttable body on a DAT ground plane
const body = new BreakableShapeBody({ center: [0, 0.3, 0], colliders: [new DatPlane({ normal: [0, 1, 0], offset: 0 })] });
scene.add(body.createSplatMesh());
body.cut(bladeTriangles);              // world-space [ax, ay, az, bx, by, bz, cx, cy, cz, ...]
body.step(1 / 60);
body.updateSplats();

// BD2 + D2: tetrahedral VBD with periodic Anderson acceleration
const bar = createTetCylinder({ radius: 0.11, height: 1.2, radialCells: 3, heightCells: 14, center: [0, 0.6, 0] });
const vbd = new VertexBlockDescent({ positions: bar.positions, tets: bar.tets, acceleration: "paa", iterations: 100 });
vbd.step();                            // vbd.x: Float64Array positions

// D2 for cloth: same accelerator; cloth defaults are period 6, rho 0.9 and an energy safeguard
const { cloth } = createCapeMeshCloth({ cols: 15, rows: 18, iterations: 9, acceleration: { mode: "paa", period: 6 } });
cloth.step(1 / 60);

// any other block-descent solver over vertexCount 3-vectors
const accel = new VbdAccelerator(vertexCount, { mode: "paa", rho: 0.9, period: 6 });
accel.begin(x);
for (let k = 1; k <= iterations; k++) {
  sweep(x);                            // your Gauss–Seidel / block-descent sweep, in place
  accel.after(k, x, pinned);           // pinned: per-vertex flags, or null
}`, lang)}
          ${label("实测（对基线）", "Measured against baselines")}
          ${table(resultHead, [
            [L("披风骨骼链冲刺转身（12 关节 × 330 帧）", "Cape chains, sprint and turn (12 joints × 330 frames)"), L("无 DAT：43.3% 关节采样在身体里", "no DAT: 43.3% of joint samples inside the body"), "<strong>0</strong>", L("planar 和 isotropic 都是 0；关闭时与原实现逐位一致", "0 for planar and isotropic; disabled = original bit-for-bit")],
            [L("对抗性碰撞（600 点 × 120 步；平面、球、胶囊、网格）", "Adversarial collisions (600 points × 120 steps; plane, sphere, capsule, mesh)"), L("65,784 条穿透轨迹", "65,784 penetrating trajectories"), "<strong>0</strong>", ""],
            [L("贴地 2 mm 切向滑动保留比例", "Tangential sliding kept, 2 mm above ground"), "isotropic 2.6%", "planar <strong>100%</strong>", ""],
            [L("四面体反转（192 个四面体）", "Tet inversions (192 tets)"), "87,331", "<strong>0</strong>", L("需要额外加一个逐四面体体积的线搜索才能保证 0 反转", "needed an extra per-tet volume line search to guarantee zero inversions")],
            [L("VBD 落地", "VBD drop test"), L("只用罚函数：734 次穿透", "penalty only: 734 penetrations"), L("+DAT：0 穿透，0 反转", "+DAT: 0 penetrations, 0 inversions"), ""],
            [L("D3 切割", "D3 cutting"), "—", L("1 → 4 块；能量漂移 0.10%", "1 → 4 pieces; energy drift 0.10%"), L("995 粒子/ms", "995 particles/ms")],
            [L("D2 弹性能量（每步 100 次迭代）", "D2 elastic energy (100 iterations/step)"), L("调到最优 ρ 的 Chebyshev", "Chebyshev with the best ρ"), L("低 6.5–76.8%", "6.5–76.8% lower"), L("加速开销占墙钟时间 2.3%", "acceleration costs 2.3% of wall time")],
            [L("布料 <code>VbdOgcCloth</code>（每子步 9 次迭代；离收敛能量的距离，中位数）", "<code>VbdOgcCloth</code> cloth (9 iterations per substep; distance from the converged energy, median)"), L("普通 VBD 100%；同样的重启节奏但不做混合 33%", "plain VBD 100%; same restart schedule without mixing 33%"), "<strong>17%</strong>", L("无接触的飘动披风；能量保护会拒绝让能量变大的外推。接触多时这个能量不能衡量收敛", "contact-free flapping cape; the safeguard rejects extrapolations that raise the energy. With heavy contact this energy does not measure convergence")],
          ])}
          <p>${L("实验页：两个假人对比有无 DAT 的披风（可切 planar / isotropic）；切割、摘除、撕裂果冻软体；VBD 扭转棒对比 Chebyshev 和 PAA。<a href=\"#/tutorials/nextgen-physics\">越级物理内核教程</a>里的零穿模披风也用 <code>VbdAccelerator</code>。", "Lab: two dummies compare capes with and without DAT (planar / isotropic); cut, excise and tear a jelly body; a twisted VBD bar compares Chebyshev and PAA. The zero-penetration cape in the <a href=\"#/tutorials/nextgen-physics\">Next-Gen Physics tutorial</a> also uses <code>VbdAccelerator</code>.")}</p>
          ${lab(11, "softbody")}
        `;
      },
    },

    "tutorials/fable-techniques": {
      group: { zh: "Tutorials", en: "Tutorials" },
      title: { zh: "Fable 5.2 作品引擎技术移植", en: "Engine Techniques from Fable 5.2 Works" },
      keywords: "fable claude awesome-fable ik two-bone foot planting procedural gait spine deform worm dragon flow field navigation wfc wave function collapse chunk reveal floating origin fps weapon recoil aim assist attack magnet cutscene director shot list camera crane impact frame grade ink outline hatching kuwahara pixel art tilt shift nan guard dynamic resolution governor shader compile monitor warm-up synth audio lufs reverb karplus modal audioworklet engine sound rumble traffic lane graph signals aircraft lifting line wind thermals sakuga",
      render(lang) {
        const isZh = lang === "zh";
        const L = (zh, en) => (isZh ? zh : en);
        const table = (head, rows) => `<div class="table-wrap"><table class="doc-table">
            <thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead>
            <tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody>
          </table></div>`;
        const sep = L("、", ", ");
        const repos = (list) => list.map((r) => `<a href="https://github.com/${r}" target="_blank" rel="noopener">${r.split("/")[1]}</a>`).join(sep);
        const idea = (list) => ` · ${repos(list)}${L("（仅思路）", " (idea only)")}`;
        const code = (names) => names.map((n) => `<code>${n}</code>`).join(" ");
        const rows = [
          [L("程序化动画", "Procedural animation"), code(["solveTwoBoneIK", "TwoBoneIK", "FootPlanter", "LegIKRig", "createGait", "sampleGait", "forEachFootfall"]), "3a/3d", repos(["Leonxlnx/unsung-vale", "Leonxlnx/walking-block"])],
          [L("长体生物", "Long creatures"), code(["SpineTrail", "SpineTexture", "applySpineDeform", "deformPointCpu"]), "3a/3d", repos(["amirmushichge/worm-rider", "0xCodez/thousand-peaks"])],
          [L("导航", "Navigation"), code(["FlowFieldNav"]), "3a/3d", repos(["Leonxlnx/valle-morta"])],
          [L("程序化世界", "Procedural worlds"), code(["WfcChunkGen", "ChunkRevealScheduler", "FloatingOrigin"]), "3a/3d", repos(["xikhar/papertrails"])],
          [L("第一人称与近战手感", "First-person and melee feel"), code(["WeaponFeel", "ViewModelRig", "AimAssist", "AttackMagnet"]), "3a/3d", repos(["wquguru/fable52-fps-repro"]) + idea(["op7418/guizang-game-skill", "Raynos/showcase-zone-clean-room"])],
          [L("过场", "Cutscenes"), code(["CutsceneDirector", "cameraCrane", "cameraCloseUp", "CinematicGradePass"]), "3a/3d", repos(["anstapnever/blackout", "anstapnever/one-sweep", "Florencvv/kagami", "seeconever/ryu"]) + idea(["ChetasLua/crimson-loong"])],
          [L("风格化后处理", "Stylized post"), code(["InkOutlinePass", "KuwaharaPass", "PixelArtPass", "TiltShiftPass", "NanGuardPass", "NormalDepthPass"]), "3a/3d", repos(["kevintngo/cinderwatch", "kevintngo/procedural-rpg", "yaoderek/littlecity.io", "coding-nanami/davinci-mechanics"]) + idea(["Leonxlnx/beautiful-wonderland", "cola5939/pixel-dioramas", "emollick/ai-portals"])],
          [L("性能", "Performance"), code(["ResolutionGovernor", "ShaderCompileMonitor", "GpuTimerQuery", "Stage"]), "3a/core · 3a/3d", repos(["Leonxlnx/unsung-vale", "Leonxlnx/valle-morta", "kevintngo/procedural-rpg", "pixijs/open-games"]) + idea(["emollick/ai-portals"])],
          [L("程序化音频", "Procedural audio"), code(["renderNoiseLoop", "renderModal", "generateReverbIR", "measureLufs", "SvfFilter", "EventScheduler", "playSynthVoice", "registerSynthWorklet"]), "3a/core", repos(["ChetasLua/the-last-good-pelican-fable-5.2", "kevintngo/procedural-rpg", "0xCodez/thousand-peaks", "lauramionel/cayley-flight-simulator"]) + idea(["ChetasLua/pelican-riding-a-bicycle", "emollick/ai-portals"])],
          [L("输入", "Input"), code(["GamepadBridge.rumble", "setRumbleChannel"]), "3a/core", repos(["satyam-fp/race"]) + L("（仅思路）", " (idea only)")],
          [L("载具与飞行", "Vehicles and flight"), code(["TrafficSystem", "LaneGraph", "SignalController", "PursuitRoles", "AircraftPhysics", "WindField"]), "3a/vehicle", repos(["mikenevermiss/midnight-grid", "noclipepe/red-clay-chase", "lauramionel/cayley-flight-simulator"]) + idea(["loktar00/llm-test-pages"])],
          [L("2D 特效", "2D VFX"), code(["SakugaFx2D", "drawCelShape2D", "drawNoodleLimb2D"]), "3a/2d", repos(["finktheartist/sakuga-vfx", "finktheartist/rubber-hose-ui", "ChetasLua/godzilla-nights"])],
        ];
        return `
          <h1>${L("Fable 5.2 作品引擎技术移植", "Engine Techniques from Fable 5.2 Works")}</h1>
          <p class="lead">${L(
            "<a href=\"https://github.com/fengyiqicoder/awesome-fable-5.2\" target=\"_blank\" rel=\"noopener\">awesome-fable-5.2</a> 收录的作品里，有 88 个公开了源码。这里是从中挑出、补进 3a.js 的引擎技术：全部按需启用，不改现有模块的默认行为，每个模块都有对照解析解或参考实现的测试。",
            "Of the works collected in <a href=\"https://github.com/fengyiqicoder/awesome-fable-5.2\" target=\"_blank\" rel=\"noopener\">awesome-fable-5.2</a>, 88 publish their source. These are the engine techniques picked from them for 3a.js: every module is opt-in, existing defaults are unchanged, and each one is tested against an analytic solution or a reference implementation.",
          )}</p>

          <h2 id="license">${L("许可约定", "Licensing")}</h2>
          <ul>
            <li>${L("MIT / ISC / Apache 的作品：移植代码，文件头写明出处，版权行和许可全文在 <code>THIRD_PARTY_NOTICES.md</code>（随 npm 包发布）。", "MIT / ISC / Apache works: code is ported; each file header names its sources, and the copyright lines plus license text are in <code>THIRD_PARTY_NOTICES.md</code> (shipped with the npm package).")}</li>
            <li>${L("无许可、GPL / AGPL、非商用（PolyForm NC、CC BY-NC-SA）的作品：只借思路，不复制代码、注释、标识符和特有常数，独立实现。", "Unlicensed, GPL / AGPL and non-commercial (PolyForm NC, CC BY-NC-SA) works: only the idea is used; no code, comments, identifiers or project-specific constants are copied.")}</li>
          </ul>

          <h2 id="modules">${L("模块一览", "Modules")}</h2>
          ${table([L("领域", "Area"), L("API", "API"), L("包", "Bundle"), L("来源", "Sources")], rows)}

          <h2 id="stylize-lab">${L("风格化后处理实验页", "Stylized post lab")}</h2>
          <p>${L("墨线排线、各向异性 Kuwahara、像素化、移轴和 NaN 守卫都通过 <code>PostProcessStack.insertPass</code> 插进现有后处理链，可以叠加：", "Ink outlines and hatching, anisotropic Kuwahara, pixel art, tilt-shift and the NaN guard are inserted into the existing chain with <code>PostProcessStack.insertPass</code> and can be stacked:")}</p>
          ${renderSandbox("./examples/stylize-lab-3d.html", "Stylize Lab · examples/stylize-lab-3d.html", lang)}
          ${codeBlock("stylized post", `import { PostProcessStack, NormalDepthPass, NanGuardPass, InkOutlinePass, KuwaharaPass, PixelArtPass } from "3a/3d";

const post = new PostProcessStack(renderer, scene, camera, { bloom: { strength: 0.4 } });
const prepass = post.insertPass(new NormalDepthPass(scene, camera), { after: "scene" });
post.insertPass(new NanGuardPass(), { before: "bloom" });
post.insertPass(new InkOutlinePass({ prepass, hatch: 0.6 }), { before: "bloom" });
post.insertPass(new KuwaharaPass({ radius: 4 }), { before: "output" });
// pixel art works in display space: post.insertPass(new PixelArtPass({ pixelSize: 4 }), { after: "output" });
stage.setPostProcess(post);`, lang)}

          <h2 id="animation">${L("IK、步态与长体生物", "IK, gaits and long creatures")}</h2>
          ${codeBlock("LegIKRig + ProceduralGait", `import { LegIKRig, createGait, fitGaitToSpeed, createGaitSample, sampleGait } from "3a/3d";

// Feet stay pinned in the world and step to velocity-predicted targets; run after Animator.update().
const legs = new LegIKRig({
  body: hero.root,
  legs: [
    { upper: bones.thigh_l, lower: bones.calf_l, end: bones.foot_l, home: { x: 0.12, z: 0.05 } },
    { upper: bones.thigh_r, lower: bones.calf_r, end: bones.foot_r, home: { x: -0.12, z: 0.05 } },
  ],
  heightAt: (x, z) => heightfield.sampleHeight(x, z),
  onFootDown: (foot, x, y, z) => vfx.dust(x, y, z),
});
legs.update(dt);

// Stateless multi-leg gait: a pure function of time, footfalls computed analytically.
const gait = fitGaitToSpeed(createGait("hexapod", { stride: 0.6, lift: 0.25 }), 2.5, 1.1);
const pose = sampleGait(t, gait, createGaitSample(gait.legCount)); // pose.offset / pose.lift per leg, pose.bodyY`, lang)}
          ${codeBlock("SpineDeform", `import { SpineTrail, SpineTexture, applySpineDeform } from "3a/3d";

const trail = new SpineTrail({ spacing: 0.5, count: 64 });
const spineTex = new SpineTexture(64);
applySpineDeform(wormMesh, spineTex, { axis: "z" }); // straight mesh modelled along +z, shadows included
trail.reset(head.position, forward);
// per frame:
spineTex.update(trail.update(head.position));`, lang)}

          <h2 id="world">${L("导航与程序化世界", "Navigation and procedural worlds")}</h2>
          ${codeBlock("FlowFieldNav + WfcChunkGen", `import { FlowFieldNav, WfcChunkGen, createDemoWfcTileset, DEMO_WFC_CHANNELS, ChunkRevealScheduler } from "3a/3d";

const nav = FlowFieldNav.fromCollisionWorld(collisionWorld, { cellSize: 1.5 });
nav.update(player.position.x, player.position.z); // or beginUpdate() / addGoal() / step(maxNodes) across frames
if (nav.sample(zombie.position.x, zombie.position.z, dir, true)) brain.locomote(dir, speed, "free", dt); // "target" = lock-on facing

// Each chunk depends only on (seed, cx, cz); seams match whatever order chunks are generated in.
const gen = new WfcChunkGen({ tileset: createDemoWfcTileset(), channels: DEMO_WFC_CHANNELS, chunkSize: 8, seed: 42 });
const reveal = new ChunkRevealScheduler({ cellSize: 8, revealRadius: 6, onEnter: (cx, cz) => build(gen.generate(cx, cz)) });
reveal.update(dt, player.position.x, player.position.z, heading.x, heading.z);`, lang)}

          <h2 id="cutscene">${L("过场导演与冲击帧", "Cutscene director and impact frames")}</h2>
          ${codeBlock("CutsceneDirector + CinematicGradePass", `import { CutsceneDirector, CinematicGradePass, cameraCrane, cameraOrbit } from "3a/3d";

const director = new CutsceneDirector({
  shots: [
    { id: "reveal", duration: 3, camera: cameraCrane({ keys: [[0, 0, 2, 12], [3, 4, 6, 8]], look: boss.position }) },
    { id: "roar", duration: 2, blendIn: 0.4, camera: cameraOrbit({ center: boss.position, radius: 7, yawTo: 1.2 }), grade: { split: 0.4 } },
  ],
  impacts: [{ t: 3.6, kind: "negative", frames: 3 }],
  cues: { roar: 3.5 },
  onCue: (cue) => audio.play(cue.id),
});
const grade = post.insertPass(new CinematicGradePass(), { before: "output" });
director.begin({ camera });
// per frame (evaluate(t) is a pure function of film time, so scrubbing and reverse play are safe):
grade.setGrade(director.update(dt).grade).update(dt);
director.apply(camera);
// in gameplay: grade.hit({ strength: 1, ring: true, impact: "ink" });`, lang)}

          <h2 id="performance">${L("动态分辨率与零编译预热", "Dynamic resolution and zero-compile warm-up")}</h2>
          ${codeBlock("Stage governor + ShaderCompileMonitor", `import { Stage } from "3a/3d";
import { ShaderCompileMonitor } from "3a/core";

const stage = new Stage(container, { governor: { targetFps: 60, minScale: 0.6 } });
const monitor = new ShaderCompileMonitor(stage.renderer);
await stage.warmUp({ settleFrames: 3, textureBytesPerFrame: 8 << 20, compileMonitor: monitor });
const checkpoint = monitor.checkpoint();
// ... play, calling monitor.markFrame() once per frame ...
monitor.assertNoCompilesSince(checkpoint, "gameplay"); // QA: throws with frame numbers and material labels`, lang)}

          <h2 id="audio">${L("程序化音频与震动", "Procedural audio and rumble")}</h2>
          ${codeBlock("SynthAudio + SynthWorklet", `import { registerSynthWorklet, generateReverbIR, createConvolverFromIR, playSynthVoice, renderModal, MODAL_PRESETS } from "3a/core";

const engine = await registerSynthWorklet(ctx, { processorOptions: { cylinders: 4 } });
engine.connect(ctx.destination);
engine.parameters.get("rpm").value = vehicle.rpm; // also load / throttle / airspeed

const hall = createConvolverFromIR(ctx, generateReverbIR({ sampleRate: ctx.sampleRate, rt60: 1.8 }));
hall.connect(ctx.destination);
playSynthVoice(ctx, { kind: "noise", cutoff: 4000, cutoffTo: 400, decay: 0.25, destination: hall });
const bell = renderModal({ partials: MODAL_PRESETS.bell, fundamental: 440, seconds: 3, sampleRate: ctx.sampleRate });

gamepad.rumble("impact"); // presets: impact, hit, land, shot, explosion, kerb, gravel
gamepad.setRumbleChannel("slip", slip * 0.3, slip * 0.6);`, lang)}

          <h2 id="vehicles">${L("交通与飞行", "Traffic and flight")}</h2>
          ${codeBlock("TrafficSystem + AircraftPhysics", `import { LaneGraph, TrafficSystem, AircraftPhysics, AIRCRAFT_PRESETS, WindField, createFlightEnvironment } from "3a/vehicle";

const traffic = new TrafficSystem({ graph: LaneGraph.grid({ cols: 4, rows: 4, spacing: 60 }), seed: 1, maxCars: 64 });
traffic.spawnRandom(40);
traffic.step(dt);
carMesh.count = traffic.writeInstanceMatrices(carMesh.instanceMatrix.array);
carMesh.instanceMatrix.needsUpdate = true;

const wind = new WindField({ seed: 7, thermals: [{ x: 300, z: -200, radius: 120, strength: 3 }], ridgeLift: true, heightAt });
const glider = new AircraftPhysics(AIRCRAFT_PRESETS.sailplane, createFlightEnvironment({ wind, ground: heightfield }));
glider.reset({ position: { x: 0, y: 600, z: 0 }, speed: 28 });
const out = glider.step(dt, { pitch: stickY, roll: stickX, yaw: pedals }); // out.alpha, out.airspeed, out.stalled ...`, lang)}

          <h2 id="tests">${L("测试", "Tests")}</h2>
          <p>${L("<code>bun run test:fable</code> 跑全部 13 个测试文件。Windows 上 playwright 不能从 Bun 驱动 Chrome，GPU 段会打印 SKIP，要用 Node 跑同一个文件，比如 <code>node tests/test-stylize-passes.mjs</code>。", "<code>bun run test:fable</code> runs all 13 test files. On Windows Playwright cannot drive Chrome from Bun, so the GPU sections print SKIP; run the same file with Node, for example <code>node tests/test-stylize-passes.mjs</code>.")}</p>
        `;
      },
    },

    // ---- EXAMPLES (ALL 6 GAMES) ----
    examples: {
      group: { zh: "Examples", en: "Examples" },
      title: { zh: "6 款实战游戏", en: "All 6 Games" },
      keywords: "examples 6 games tiger yanhu gotham fh5 wilderness rally silksong pvz showcase",
      render(lang) {
        const isZh = lang === "zh";
        return `
          <h1>${isZh ? "实战游戏示例（6 款）" : "Game Examples (6 Games)"}</h1>
          <p class="lead">${isZh ? "6 款基于 <code>3a.js</code> 的完整网页游戏。点下方视口即可在页内加载试玩，也可以点击任意标签或卡片切换。" : "Six full production browser games built on <code>3a.js</code>. Click the stage below to load one in the page, or switch games from the tabs and cards."}</p>
          ${renderEmbeddedGameHub(lang)}
          <h2 id="all-games">${isZh ? "全部游戏列表" : "All Games"}</h2>
          ${renderGameCards(lang, { hubMode: true })}
        `;
      },
    },
  };

  // Register individual detail page for each of the 6 games (directly embedded & playable)
  for (const g of GAMES) {
    pages[g.pageId] = {
      group: { zh: "Examples", en: "Examples" },
      title: { zh: g.zh.name, en: g.en.name },
      keywords: `example game ${g.id} ${g.zh.name} ${g.en.name} ${g.pkgs.join(" ")}`,
      render(lang) {
        const info = g[lang];
        const t = UI[lang];
        const isZh = lang === "zh";
        return `
          <h1>${esc(info.name)}</h1>
          <div class="pill-row" style="margin-bottom:14px">${g.pkgs.map((p) => `<span class="pill">${p}</span>`).join("")}</div>
          <p class="lead">${esc(info.intro)}</p>

          <div class="media-stage" data-game-stage="${g.id}">
            <div class="media-bar">
              <span class="media-bar-title"><span class="dot"></span>${esc(info.name)}</span>
              <div class="media-bar-actions">
                <button class="btn-secondary" data-reload-frame type="button">${t.reload}</button>
                <button class="btn-secondary" data-fullscreen-frame type="button">${t.fullscreen}</button>
                <a class="btn-primary" href="${g.liveUrl}" target="_blank" rel="noopener">${t.openNew}</a>
                ${g.repoPublic ? `<a class="btn-secondary" href="${g.repoUrl}" target="_blank" rel="noopener">${t.repo}</a>` : ""}
              </div>
            </div>
            <div class="media-viewport" style="background:#0d0f12 url('${g.poster}') center/cover no-repeat">
              ${renderViewportBody(g.embedUrl, info.name, lang)}
            </div>
          </div>

          <h2 id="highlights">${isZh ? "技术规格与特点" : "Technical Highlights"}</h2>
          <div class="table-wrap">
          <table class="doc-table specs-table">
            <tbody>
              ${info.specs.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}
            </tbody>
          </table>
          </div>

          <h2 id="integration">${isZh ? "接入方式示例" : "Integration Snippet"}</h2>
          ${codeBlock(g.codeTitle, g.code, lang)}
          ${g.id === "tiger" ? `<div class="admonition">
            <div class="admonition-title">${isZh ? "血池与血液图形学专题" : "Blood Pool &amp; Decals Deep Dive"}</div>
            <p>${isZh ? "卧虎寺的浅水波浪、鲜血扩散、折射反射、干地血渍与虎先锋贴身血迹已整理为 <code>3a/3d</code> 通用模块，并附带零素材可交互沙盒与完整接口文档：<a href=\"#/tutorials/blood-pool\">查看教程《互动血池与血液图形学》→</a>" : "The Crouching Tiger Temple shallow-water blood pool, fresh blood diffusion, deferred floor stains, and bind-space body blood are now part of <code>3a/3d</code> with an interactive zero-asset sandbox: <a href=\"#/tutorials/blood-pool\">Read the Blood Pool &amp; Decals tutorial →</a>"}</p>
          </div>` : ""}
        `;
      },
    };
  }

  return pages;
}

const PAGES = buildPages();

// Flatten ordered route list for Previous / Next footer
const ORDERED_IDS = [];
for (const sec of NAV_SECTIONS) {
  for (const item of sec.items) {
    if (!item.groupOnly) ORDERED_IDS.push(item.id);
    if (item.children) {
      for (const ch of item.children) ORDERED_IDS.push(ch.id);
    }
  }
}

// ============================================================================
// State & DOM Refs
// ============================================================================
const htmlEl = document.documentElement;
const sidebarNavEl = document.getElementById("sidebar-nav");
const breadcrumbsEl = document.getElementById("breadcrumbs");
const articleEl = document.getElementById("doc-article");
const prevNextEl = document.getElementById("prev-next");
const pageTocEl = document.getElementById("page-toc");
const langToggleEl = document.getElementById("lang-toggle");
const themeToggleBtn = document.getElementById("theme-toggle");
const searchModal = document.getElementById("search-modal");
const searchInput = document.getElementById("search-input");
const searchResults = document.getElementById("search-results");
const backToTopBtn = document.getElementById("back-to-top");

let currentLang = (() => {
  try {
    const q = new URLSearchParams(location.search).get("lang");
    if (q === "zh" || q === "en") return q;
    const saved = localStorage.getItem("3a-docs-lang-v2");
    if (saved === "zh" || saved === "en") return saved;
    return "en";
  } catch {
    return "en";
  }
})();

let currentTheme = (() => {
  try { return localStorage.getItem("3a-docs-theme") || "light"; } catch { return "light"; }
})();

let currentPageId = "overview";
let tocObserver = null;

function applyTheme(t) {
  currentTheme = t === "dark" ? "dark" : "light";
  htmlEl.dataset.theme = currentTheme;
  try { localStorage.setItem("3a-docs-theme", currentTheme); } catch {}
}

function applyLang(l, persist = false) {
  currentLang = l === "zh" ? "zh" : "en";
  htmlEl.dataset.lang = currentLang;
  htmlEl.lang = currentLang === "zh" ? "zh-CN" : "en";
  if (langToggleEl) {
    for (const btn of langToggleEl.querySelectorAll("[data-lang]")) {
      const active = btn.dataset.lang === currentLang;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  }
  if (persist) {
    try { localStorage.setItem("3a-docs-lang-v2", currentLang); } catch {}
  }

  for (const el of document.querySelectorAll("[data-i18n]")) {
    const key = el.dataset.i18n;
    if (UI[currentLang][key]) el.textContent = UI[currentLang][key];
  }
  if (searchInput) searchInput.placeholder = UI[currentLang].searchInput;

  renderSidebar();
  renderPage(currentPageId, null, false);
}

// ============================================================================
// Sidebar & Routing
// ============================================================================
const CHEV_SVG = `<svg class="chev" viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4.2 2.5 7.8 6 4.2 9.5"/></svg>`;

function renderSidebar() {
  if (!sidebarNavEl) return;
  const html = NAV_SECTIONS.map((sec) => {
    const itemsHtml = sec.items.map((item) => {
      if (item.children) {
        const hasActiveChild = item.children.some((c) => c.id === currentPageId) || item.id === currentPageId;
        const openAttr = item.defaultOpen || hasActiveChild ? " open" : "";
        const sub = item.children
          .map((c) => `<li><a class="nav-link ${c.id === currentPageId ? "active" : ""}" href="#/${c.id}">${esc(c.label[currentLang])}</a></li>`)
          .join("");
        const topItem = item.groupOnly
          ? ""
          : `<li><a class="nav-link ${item.id === currentPageId ? "active" : ""}" href="#/${item.id}">${esc(item.label[currentLang])}</a></li>`;
        return `<li>
          <details class="nav-group${item.groupOnly ? " nav-group-category" : ""}"${openAttr}>
            <summary><span>${esc(item.label[currentLang])}</span>${CHEV_SVG}</summary>
            <ul class="nav-sublist">${topItem}${sub}</ul>
          </details>
        </li>`;
      }
      return `<li><a class="nav-link ${item.id === currentPageId ? "active" : ""}" href="#/${item.id}">${esc(item.label[currentLang])}</a></li>`;
    }).join("");
    return `<div class="nav-caption">${esc(sec.caption[currentLang])}</div><ul class="nav-list">${itemsHtml}</ul>`;
  }).join("");

  sidebarNavEl.innerHTML = html;
}

function parseHash() {
  const raw = (location.hash || "#/overview").replace(/^#\/?/, "");
  if (!raw) return { pageId: "overview", anchor: null };
  const [pathPart, anchorPart] = raw.split("#");
  const clean = pathPart.replace(/\/+$/, "");
  if (PAGES[clean]) return { pageId: clean, anchor: anchorPart || null };
  // Back-compat anchors from old single-page URLs
  if (clean === "production-games" || clean.startsWith("ex-")) return { pageId: "examples", anchor: null };
  if (clean === "installation") return { pageId: "getting-started/quickstart", anchor: null };
  return { pageId: "overview", anchor: null };
}

function renderBreadcrumbs(page) {
  if (!breadcrumbsEl) return;
  const homeSvg = `<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor"><path d="M8 1.5 1.5 7h1.8v6.5h3.5V9.8h2.4v3.7h3.5V7h1.8L8 1.5Z"/></svg>`;
  const parts = [`<a href="#/overview" aria-label="${UI[currentLang].home}">${homeSvg}</a>`];
  if (currentPageId !== "overview") {
    parts.push(`<span class="sep">/</span><span>${esc(page.group[currentLang])}</span>`);
    const cat = TUTORIAL_CATEGORY_OF.get(currentPageId);
    if (cat) parts.push(`<span class="sep">/</span><a href="#/tutorials/index#${cat.id}">${esc(cat.label[currentLang])}</a>`);
  }
  parts.push(`<span class="sep">/</span><span>${esc(page.title[currentLang])}</span>`);
  breadcrumbsEl.innerHTML = parts.join("");
}

function renderPrevNext() {
  if (!prevNextEl) return;
  const idx = ORDERED_IDS.indexOf(currentPageId);
  const prevId = idx > 0 ? ORDERED_IDS[idx - 1] : null;
  const nextId = idx >= 0 && idx < ORDERED_IDS.length - 1 ? ORDERED_IDS[idx + 1] : null;
  const t = UI[currentLang];

  const prevHtml = prevId && PAGES[prevId]
    ? `<a class="pn-link prev" href="#/${prevId}"><span class="pn-sub">← ${t.prev}</span><span class="pn-title">${esc(PAGES[prevId].title[currentLang])}</span></a>`
    : `<span></span>`;
  const nextHtml = nextId && PAGES[nextId]
    ? `<a class="pn-link next" href="#/${nextId}"><span class="pn-sub">${t.next} →</span><span class="pn-title">${esc(PAGES[nextId].title[currentLang])}</span></a>`
    : `<span></span>`;
  prevNextEl.innerHTML = prevHtml + nextHtml;
}

function buildRightToc() {
  if (!pageTocEl || !articleEl) return;
  if (tocObserver) { tocObserver.disconnect(); tocObserver = null; }

  const headings = [...articleEl.querySelectorAll("h2[id], h3[id]")];
  const tocAside = pageTocEl.closest(".bd-sidebar-secondary");
  if (!headings.length) {
    pageTocEl.innerHTML = "";
    if (tocAside) tocAside.style.visibility = "hidden";
    return;
  }
  if (tocAside) tocAside.style.visibility = "";

  pageTocEl.innerHTML = `<ul class="toc-list">${headings.map((h) => {
    const cls = h.tagName === "H3" ? "toc-link sub" : "toc-link";
    const label = h.dataset.toc || h.textContent.trim();
    return `<li><a class="${cls}" href="#/${currentPageId}#${h.id}" data-toc-id="${h.id}">${esc(label)}</a></li>`;
  }).join("")}</ul>`;

  for (const a of pageTocEl.querySelectorAll(".toc-link")) {
    a.addEventListener("click", (e) => {
      e.preventDefault();
      const target = document.getElementById(a.dataset.tocId);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      history.replaceState(null, "", `#/${currentPageId}#${a.dataset.tocId}`);
    });
  }

  tocObserver = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      for (const a of pageTocEl.querySelectorAll(".toc-link")) {
        a.classList.toggle("active", a.dataset.tocId === e.target.id);
      }
    }
  }, { rootMargin: "-10% 0px -75% 0px" });

  for (const h of headings) tocObserver.observe(h);
  pageTocEl.querySelector(".toc-link")?.classList.add("active");
}

function wireArticleInteractions() {
  if (!articleEl) return;

  // Copy buttons (with fallback for non-HTTPS LAN origins)
  for (const btn of articleEl.querySelectorAll("[data-copy]")) {
    btn.addEventListener("click", async () => {
      const text = btn.closest(".code-block")?.querySelector("pre")?.textContent || "";
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        btn.textContent = UI[currentLang].copied;
        setTimeout(() => { btn.textContent = UI[currentLang].copy; }, 1100);
      } catch {}
    });
  }

  // Click-to-load poster: games and sandboxes only start when the user asks for them
  for (const posterBtn of articleEl.querySelectorAll("[data-launch-frame]")) {
    posterBtn.addEventListener("click", () => {
      const vp = posterBtn.closest(".media-viewport");
      const iframe = vp?.querySelector("iframe");
      if (!iframe) return;
      const target = iframe.dataset.src || iframe.getAttribute("src");
      if (target && !iframe.getAttribute("src")) iframe.src = target;
      iframe.style.display = "block";
      posterBtn.style.display = "none";
    });
  }

  // Reload local or embedded game iframe
  for (const btn of articleEl.querySelectorAll("[data-reload-frame]")) {
    btn.addEventListener("click", () => {
      const stage = btn.closest(".media-stage");
      const iframe = stage?.querySelector("iframe");
      const posterBtn = stage?.querySelector("[data-launch-frame]");
      if (!iframe) return;
      const url = iframe.getAttribute("src") || iframe.dataset.src;
      if (url) {
        iframe.src = url;
        iframe.style.display = "block";
        if (posterBtn) posterBtn.style.display = "none";
      }
    });
  }

  // Fullscreen embedded game / sandbox iframe (falls back to new tab on iOS Safari)
  for (const btn of articleEl.querySelectorAll("[data-fullscreen-frame]")) {
    btn.addEventListener("click", () => {
      const stage = btn.closest(".media-stage");
      const iframe = stage?.querySelector("iframe");
      if (!iframe) return;
      const url = iframe.getAttribute("src") || iframe.dataset.src;
      if (!iframe.getAttribute("src") && url) {
        iframe.src = url;
        iframe.style.display = "block";
        const posterBtn = stage?.querySelector("[data-launch-frame]");
        if (posterBtn) posterBtn.style.display = "none";
      }
      const req = iframe.requestFullscreen || iframe.webkitRequestFullscreen || stage?.requestFullscreen || stage?.webkitRequestFullscreen;
      if (req) {
        Promise.resolve(req.call(iframe.requestFullscreen || iframe.webkitRequestFullscreen ? iframe : stage)).catch(() => {
          if (url) window.open(url, "_blank", "noopener");
        });
      } else if (url) {
        window.open(url, "_blank", "noopener");
      }
    });
  }

  // Switch active game inside the #/examples embedded hub
  for (const el of articleEl.querySelectorAll("[data-hub-select]")) {
    el.addEventListener("click", (e) => {
      const id = el.dataset.hubSelect;
      const g = GAMES.find((item) => item.id === id);
      const hub = articleEl.querySelector("#embedded-game-hub");
      if (!g || !hub) return;
      e.preventDefault();
      const info = g[currentLang];
      const iframe = hub.querySelector("#hub-frame");
      const vpEl = hub.querySelector("#hub-viewport");
      const posterBtn = hub.querySelector("[data-launch-frame]");
      const titleEl = hub.querySelector("#hub-title");
      const liveEl = hub.querySelector("#hub-live");
      const repoEl = hub.querySelector("#hub-repo");
      if (vpEl) vpEl.style.backgroundImage = `url('${g.poster}')`;
      if (iframe) {
        iframe.dataset.src = g.embedUrl;
        iframe.title = info.name;
        if (el.dataset.hubPlay) {
          // "Play inline" is an explicit request to play: load right away.
          iframe.src = g.embedUrl;
          iframe.style.display = "block";
          if (posterBtn) posterBtn.style.display = "none";
        } else {
          // Tabs and thumbnails only select: unload the previous game and show the new poster.
          iframe.removeAttribute("src");
          iframe.style.display = "none";
          if (posterBtn) posterBtn.style.display = "flex";
        }
      }
      if (titleEl) titleEl.textContent = info.name;
      if (liveEl) liveEl.href = g.liveUrl;
      if (repoEl) {
        repoEl.href = g.repoUrl;
        repoEl.style.display = g.repoPublic ? "" : "none";
      }
      for (const tab of hub.querySelectorAll(".stage-tab")) {
        tab.classList.toggle("active", tab.dataset.hubSelect === id);
      }
      if (el.dataset.hubScroll) {
        hub.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  }
}

function releaseArticleFrames() {
  if (!articleEl) return;
  for (const frame of articleEl.querySelectorAll("iframe")) {
    try {
      const canvases = frame.contentDocument?.querySelectorAll("canvas") || [];
      for (const c of canvases) {
        const gl = c.getContext?.("webgl2") || c.getContext?.("webgl");
        gl?.getExtension?.("WEBGL_lose_context")?.loseContext?.();
      }
    } catch {}
    frame.src = "about:blank";
  }
}

function renderPage(pageId, anchor = null, scrollTop = true) {
  const page = PAGES[pageId] || PAGES.overview;
  currentPageId = PAGES[pageId] ? pageId : "overview";

  document.title = `${page.title[currentLang]} — 3a.js User Guide`;
  releaseArticleFrames();
  renderSidebar();
  renderBreadcrumbs(page);
  articleEl.innerHTML = page.render(currentLang);
  renderPrevNext();
  buildRightToc();
  wireArticleInteractions();

  document.body.classList.remove("nav-open");

  if (anchor) {
    requestAnimationFrame(() => {
      document.getElementById(anchor)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  } else if (scrollTop) {
    window.scrollTo({ top: 0, behavior: "instant" });
  }
}

function handleRoute() {
  const { pageId, anchor } = parseHash();
  if (pageId === currentPageId && anchor) {
    document.getElementById(anchor)?.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  renderPage(pageId, anchor, true);
}

// ============================================================================
// Header Controls: Theme, Lang, Mobile Drawer, Search
// ============================================================================
themeToggleBtn?.addEventListener("click", () => applyTheme(currentTheme === "dark" ? "light" : "dark"));
langToggleEl?.addEventListener("click", (event) => {
  const btn = event.target.closest("[data-lang]");
  if (btn) applyLang(btn.dataset.lang, true);
});

document.getElementById("mobile-menu-btn")?.addEventListener("click", () => {
  document.body.classList.toggle("nav-open");
});
document.getElementById("sidebar-backdrop")?.addEventListener("click", () => {
  document.body.classList.remove("nav-open");
});
sidebarNavEl?.addEventListener("click", (e) => {
  if (e.target.closest("a.nav-link")) {
    document.body.classList.remove("nav-open");
  }
});

// Back to top
window.addEventListener("scroll", () => {
  backToTopBtn?.classList.toggle("show", window.scrollY > 360);
}, { passive: true });
backToTopBtn?.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));

// Ctrl+K / Cmd+K Search Modal
function renderSearch(q) {
  if (!searchResults) return;
  const norm = q.trim().toLowerCase();
  const entries = ORDERED_IDS.map((id) => {
    const p = PAGES[id];
    const cat = TUTORIAL_CATEGORY_OF.get(id);
    return {
      id,
      title: p.title[currentLang],
      group: cat ? `${p.group[currentLang]} · ${cat.label[currentLang]}` : p.group[currentLang],
      haystack: `${id} ${p.title.zh} ${p.title.en} ${p.group.zh} ${p.group.en} ${cat ? `${cat.label.zh} ${cat.label.en}` : ""} ${p.keywords || ""}`.toLowerCase(),
    };
  });

  const hits = (norm
    ? entries
        .filter((e) => e.haystack.includes(norm))
        .sort((a, b) => {
          const aTitle = `${a.id} ${a.title}`.toLowerCase().includes(norm) ? 0 : 1;
          const bTitle = `${b.id} ${b.title}`.toLowerCase().includes(norm) ? 0 : 1;
          return aTitle - bTitle;
        })
    : entries
  ).slice(0, 12);
  searchResults.innerHTML = hits.length
    ? hits.map((h) => `<a class="search-hit" href="#/${h.id}">
        <div class="search-hit-top">
          <span class="search-hit-title">${esc(h.title)}</span>
          <span class="search-hit-group">${esc(h.group)}</span>
        </div>
        <div class="search-hit-sub">#/${h.id}</div>
      </a>`).join("")
    : `<div style="padding:14px;font-size:13px;color:var(--text-muted)">${UI[currentLang].noResults}</div>`;

  for (const a of searchResults.querySelectorAll(".search-hit")) {
    a.addEventListener("click", closeSearch);
  }
}

function openSearch() {
  if (!searchModal) return;
  searchModal.classList.add("open");
  renderSearch(searchInput?.value || "");
  setTimeout(() => searchInput?.focus(), 20);
}
function closeSearch() { searchModal?.classList.remove("open"); }

document.getElementById("search-open")?.addEventListener("click", openSearch);
searchModal?.addEventListener("click", (e) => { if (e.target === searchModal) closeSearch(); });
searchInput?.addEventListener("input", () => renderSearch(searchInput.value));
searchInput?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const first = searchResults?.querySelector(".search-hit");
    if (first) {
      location.hash = first.getAttribute("href");
      closeSearch();
    }
  }
});

window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault();
    searchModal?.classList.contains("open") ? closeSearch() : openSearch();
  } else if (e.key === "Escape" && searchModal?.classList.contains("open")) {
    closeSearch();
  }
});

window.addEventListener("hashchange", handleRoute);

// Boot
applyTheme(currentTheme);
const initial = parseHash();
currentPageId = initial.pageId;
applyLang(currentLang);
if (initial.anchor) {
  requestAnimationFrame(() => document.getElementById(initial.anchor)?.scrollIntoView());
}
