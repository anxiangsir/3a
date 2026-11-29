export const FSM2D_CORE_ORDER: string[];
export function normalizeCatalog2D(rawCatalog: any, opts?: { basePath?: string }): any[];
export function streamAssetPack(...args: any[]): Promise<any>;
export function openAssetPack(...args: any[]): Promise<any>;
export function loadImageWithFallback(...args: any[]): Promise<any>;

export const EASE_2D: Record<string, (t: number) => number>;
export function smoothDamp(current: number, target: number, currentVelocity: number, smoothTime: number, maxSpeed?: number, dt?: number): { value: number; velocity: number };
export function pickCameraLockArea(areas: any[], x: number, y: number): any;
export class ArenaCamera2D { [key: string]: any; constructor(opts?: { pixelsPerUnit?: number; dampTime?: number; lock?: string }); }

export class ReanimPlayer { [key: string]: any; constructor(...args: any[]); }
export function renderReanimThumbnail(...args: any[]): any;
export class ClipVoice { [key: string]: any; constructor(...args: any[]); }
export class SynthAudioBus { [key: string]: any; constructor(opts?: Record<string, any>); }

export class Platformer2DController { [key: string]: any; constructor(opts?: Record<string, any>); }
export class DashFSM2D { [key: string]: any; constructor(opts?: Record<string, any>); }
export class AirSprintFSM2D { [key: string]: any; constructor(host: any, opts?: Record<string, any>); }
export class GroundSprintFSM2D { [key: string]: any; constructor(host: any, opts?: Record<string, any>); }
export class WallSlideFSM2D { [key: string]: any; constructor(opts?: Record<string, any>); }
export class ChargeSlashFSM2D { [key: string]: any; constructor(); }
export class AirMoveFSM2D { [key: string]: any; constructor(opts?: Record<string, any>); }
export class ProjectileRegistry2D extends Array<any> { [key: string]: any; constructor(); }
export class SpriteAnim2D { [key: string]: any; constructor(clips?: Record<string, any>); }
export class SpriteVfxPool2D { [key: string]: any; constructor(); }
export class Camera2DFx { [key: string]: any; constructor(opts?: Record<string, any>); }
export function pointInPolygon2D(px: number, py: number, poly: Array<[number, number]>): boolean;
export function polygonHitsCircle2D(poly: Array<[number, number]>, cx: number, cy: number, r: number): boolean;
export function polygonHitsRect2D(poly: Array<[number, number]>, rect: { left: number; right: number; top: number; bottom: number }): boolean;

export class LaneGrid2D { [key: string]: any; constructor(opts?: Record<string, any>); }
export class CardDeckBar { [key: string]: any; constructor(opts?: Record<string, any>); }
export class CollectiblePool2D { [key: string]: any; constructor(opts?: Record<string, any>); }
export function applyLayeredDamage(entity: any, amount: number, opts?: { bypassArmor2?: boolean; chillDuration?: number; explosive?: boolean }): Record<string, any>;
export class Projectile2DSystem { [key: string]: any; constructor(); }
export class VectorProjectile2DSystem { [key: string]: any; constructor(opts?: { limit?: number }); }
export class FloatingFeedback2D { [key: string]: any; constructor(); }

// ---- Vector sakuga VFX (ported from MIT Fable 5.2 works; attributions in THIRD_PARTY_NOTICES.md) ----
export interface SpringState2D { x: number; v: number; to: number; }
/** Semi-implicit spring stepped in ≤ `maxStep` substeps; mutates `s` and returns `s.x`. */
export function springStep2D(s: SpringState2D, dt: number, k?: number, d?: number, maxStep?: number): number;
export function beat2D(t: number, bps?: number, phase?: number): number;
/** Damped-cosine settle curve evaluated in closed form (no integration). */
export function ring2D(k: number, life?: number, w?: number, d?: number): number;
export interface CelStyle2D { lineWidth?: number; line?: string; shade?: string; fill?: string; offX?: number; offY?: number; }
/** Three-layer cel fill: outline, clipped shade, offset light face. */
export function drawCelShape2D<T = unknown>(
  ctx: CanvasRenderingContext2D,
  shape: Path2D | ((ctx: CanvasRenderingContext2D, data: T) => void),
  style?: CelStyle2D,
  data?: T,
  inner?: (ctx: CanvasRenderingContext2D, data: T) => void,
): void;
/** Elbowless rubber-hose limb as one thick sagging bezier; returns the arrival angle. */
export function drawNoodleLimb2D(
  ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number,
  sag?: number, width?: number, arriveAngle?: number, color?: string,
): number;
export type SakugaFxKind2D = "smoke" | "impact" | "splash" | "slash" | "onomatopoeia" | "flame";
export interface SakugaPalette2D {
  fill: string; shade: string; line: string; accent: string; ink: string;
  flameCore: string; flameMid: string; flameOuter: string;
}
export interface SakugaCanvasLike2D {
  width: number; height: number;
  getContext(kind: "2d"): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
}
export interface SakugaFx2DOptions {
  seed?: number;
  rng?: () => number;
  palette?: Partial<SakugaPalette2D>;
  createCanvas?: ((w: number, h: number) => SakugaCanvasLike2D | null) | null;
  grainSize?: number;
}
export interface SakugaSmokeOpts2D { n?: number; size?: number; vx?: number; vy?: number; life?: number; spread?: number; }
export interface SakugaImpactOpts2D { r?: number; spikes?: number; life?: number; }
export interface SakugaSplashOpts2D { w?: number; h?: number; life?: number; drops?: number; gravity?: number; }
export interface SakugaSlashOpts2D { len?: number; angle?: number; life?: number; thick?: number; color?: string; flipX?: boolean; }
export interface SakugaWordOpts2D {
  text?: string; size?: number; rot?: number; life?: number; color?: string; edge?: string; dots?: boolean; font?: string;
}
export interface SakugaFlameOpts2D {
  dirX?: number; dirY?: number; len?: number; spread?: number; tongues?: number; embers?: number; power?: number;
  life?: number; fadeIn?: number; fadeOut?: number; emberSize?: number; core?: string; mid?: string; outer?: string;
}
export interface SakugaFxHandle2D { readonly kind: SakugaFxKind2D; x: number; y: number; t: number; life: number; dead: boolean; }
/** Seeded, steppable vector anime VFX layer (smoke, impact stars, splash crowns, slashes, onomatopoeia, flames). */
export class SakugaFx2D {
  constructor(opts?: SakugaFx2DOptions);
  readonly seed: number;
  readonly palette: SakugaPalette2D;
  readonly active: SakugaFxHandle2D[];
  readonly time: number;
  grainSize: number;
  readonly count: number;
  spawn(kind: "smoke", x: number, y: number, opts?: SakugaSmokeOpts2D): SakugaFxHandle2D;
  spawn(kind: "impact", x: number, y: number, opts?: SakugaImpactOpts2D): SakugaFxHandle2D;
  spawn(kind: "splash", x: number, y: number, opts?: SakugaSplashOpts2D): SakugaFxHandle2D;
  spawn(kind: "slash", x: number, y: number, opts?: SakugaSlashOpts2D): SakugaFxHandle2D;
  spawn(kind: "onomatopoeia", x: number, y: number, opts?: SakugaWordOpts2D): SakugaFxHandle2D;
  spawn(kind: "flame", x: number, y: number, opts?: SakugaFlameOpts2D): SakugaFxHandle2D;
  later(delay: number, fn: () => void): void;
  advance(dt: number): void;
  remove(fx: SakugaFxHandle2D | null | undefined): void;
  clear(): void;
  draw(ctx: CanvasRenderingContext2D): void;
  drawGrain(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, amount?: number): void;
}
