// Classic browser entry point exposing 3a 2D toolkit primitives on globalThis.ThreeA.Kit2D.
import { installTouchKeys2D } from "../core/TouchKeys2D.js";
import { DebugBridge } from "../core/DebugBridge.js";
import { streamAssetPack, openAssetPack, loadImageWithFallback } from "./assets/asset-packs.js";
import { EASE_2D, smoothDamp, pickCameraLockArea } from "./render/camera-2d.js";
import { ReanimPlayer, renderReanimThumbnail } from "./render/reanim-2d.js";
import { ClipVoice } from "./audio/clip-voice.js";
import { SynthAudioBus } from "./audio/synth-audio-bus.js";
import { Platformer2DController } from "./platformer/platformer-2d.js";
import {
  SpriteAnim2D,
  SpriteVfxPool2D,
  Camera2DFx,
  pointInPolygon2D,
  polygonHitsCircle2D,
  polygonHitsRect2D,
} from "./platformer/sprite-fx-2d.js";
import { LaneGrid2D } from "./grid/lane-grid-2d.js";
import { CardDeckBar, CollectiblePool2D } from "./grid/card-deck-2d.js";
import { applyLayeredDamage, Projectile2DSystem, FloatingFeedback2D } from "./grid/lane-combat-2d.js";
import { SakugaFx2D, springStep, beat, ring, drawCelShape, drawNoodleLimb } from "./platformer/sakuga-fx-2d.js";

const root = typeof window !== "undefined" ? window : globalThis;
root.ThreeA = root.ThreeA || {};
root.ThreeA.Kit2D = {
  installTouchKeys2D,
  DebugBridge,
  streamAssetPack,
  openAssetPack,
  loadImageWithFallback,
  EASE_2D,
  smoothDamp,
  pickCameraLockArea,
  ReanimPlayer,
  renderReanimThumbnail,
  ClipVoice,
  SynthAudioBus,
  Platformer2DController,
  SpriteAnim2D,
  SpriteVfxPool2D,
  Camera2DFx,
  pointInPolygon2D,
  polygonHitsCircle2D,
  polygonHitsRect2D,
  LaneGrid2D,
  CardDeckBar,
  CollectiblePool2D,
  applyLayeredDamage,
  Projectile2DSystem,
  FloatingFeedback2D,
  SakugaFx2D,
  springStep2D: springStep,
  beat2D: beat,
  ring2D: ring,
  drawCelShape2D: drawCelShape,
  drawNoodleLimb2D: drawNoodleLimb,
};
