// 2D entity-component FSM, 2D physics, platformer controller, lane-grid strategy, asset packs, 2D camera helpers, and Web Audio exports.
export { streamAssetPack, openAssetPack, loadImageWithFallback } from "./assets/asset-packs.js";
export { EASE_2D, smoothDamp, pickCameraLockArea } from "./render/camera-2d.js";
export { ArenaCamera2D } from "./render/arena-camera-2d.js";
export { ReanimPlayer, renderReanimThumbnail } from "./render/reanim-2d.js";
export { ClipVoice } from "./audio/clip-voice.js";
export { SynthAudioBus } from "./audio/synth-audio-bus.js";
export { Platformer2DController } from "./platformer/platformer-2d.js";
export { DashFSM2D } from "./platformer/dash-fsm-2d.js";
export { AirSprintFSM2D } from "./platformer/air-sprint-fsm-2d.js";
export { GroundSprintFSM2D } from "./platformer/ground-sprint-fsm-2d.js";
export { WallSlideFSM2D } from "./platformer/wall-slide-fsm-2d.js";
export { ChargeSlashFSM2D } from "./platformer/charge-slash-fsm-2d.js";
export { AirMoveFSM2D } from "./platformer/air-move-fsm-2d.js";
export { ProjectileRegistry2D } from "./platformer/projectile-registry-2d.js";
export {
  SpriteAnim2D,
  SpriteVfxPool2D,
  Camera2DFx,
  pointInPolygon2D,
  polygonHitsCircle2D,
  polygonHitsRect2D,
} from "./platformer/sprite-fx-2d.js";
export { LaneGrid2D } from "./grid/lane-grid-2d.js";
export { CardDeckBar, CollectiblePool2D } from "./grid/card-deck-2d.js";
export { applyLayeredDamage, Projectile2DSystem, FloatingFeedback2D } from "./grid/lane-combat-2d.js";
export { VectorProjectile2DSystem } from "./platformer/vector-projectile-2d.js";
// Vector sakuga VFX (ported from MIT Fable 5.2 works; attributions in THIRD_PARTY_NOTICES.md).
export {
  SakugaFx2D,
  springStep as springStep2D,
  beat as beat2D,
  ring as ring2D,
  drawCelShape as drawCelShape2D,
  drawNoodleLimb as drawNoodleLimb2D,
} from "./platformer/sakuga-fx-2d.js";

export const FSM2D_CORE_ORDER = [
  "core/runtime.js",
  "core/actions-core.js",
  "core/actions-data.js",
  "core/actions-object.js",
  "core/physics.js",
  "core/components.js",
  "core/actions-scene.js",
  "core/actions-motion.js",
  "core/actions-media.js",
  "core/actions-hero.js",
  "core/animator.js",
  "core/encounter.js",
];

/** Normalizes a 2D encounter catalog array into 3a's common catalog metadata shape. */
export function normalizeCatalog2D(rawCatalog, { basePath = "/" } = {}) {
  const entries = rawCatalog?.bosses || rawCatalog?.encounters || [];
  return entries.map((b) => ({
    id: b.id,
    name: b.name,
    icon: b.icon,
    runtime: "fsm-2d",
    basePath,
    arenas: b.arenas,
    modes: b.modes,
    scripts: b.scripts,
    dataDriven: (b.scripts || []).some((s) => s.includes("3a.2d.js") || s.includes("runtime.js")),
  }));
}
