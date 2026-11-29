export function bakeTerrainHillshade(
  data: Float32Array | number[],
  gridSize: number,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  opts?: {
    upsample?: number;
    sunDir?: [number, number, number];
    lowColor?: [number, number, number];
    highColor?: [number, number, number];
  },
): {
  canvas: HTMLCanvasElement | null;
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
  minX: number;
  minZ: number;
  spanX: number;
  spanZ: number;
} | null;

export class TerrainMinimap {
  canvas: HTMLCanvasElement | null;
  zoom: number;
  backdrop: any;
  route: any;
  constructor(canvas?: HTMLCanvasElement | null, opts?: Record<string, any>);
  resize(cssScale?: number, dpr?: number): void;
  setTerrain(terrain: any, opts?: Record<string, any>): void;
  worldToMap(wx: number, wz: number, playerX: number, playerZ: number, playerYaw: number, zoom?: number): { x: number; y: number };
  draw(state: { x: number; z: number; yaw?: number; speed?: number; markers?: any[]; checkpoint?: any; dt?: number }): void;
}

export function fmtRaceTime(sec: number): string;

export function projectWorldToScreen(
  worldPos: { x: number; y: number; z: number } | readonly [number, number, number],
  camera: any,
  width: number,
  height: number,
  opts?: {
    heightOffset?: number;
    minDist?: number;
    fadeSpan?: number;
    clampEdge?: boolean;
    marginX?: number;
    marginTop?: number;
    marginBottom?: number;
  },
): {
  x: number;
  y: number;
  rawX: number;
  rawY: number;
  dist: number;
  behind: boolean;
  onScreen: boolean;
  clamped: boolean;
  visible: boolean;
  opacity: number;
};

export class ArWaypointProjector {
  constructor(defaults?: Record<string, any>);
  project(worldPos: any, camera: any, width: number, height: number, overrides?: Record<string, any>): ReturnType<typeof projectWorldToScreen>;
  projectBatch(items: any[], camera: any, width: number, height: number): any[];
}

export const HUD_FONT: string;

export class AnalogTachometer {
  needleRpm: number;
  constructor(canvas?: HTMLCanvasElement | null, opts?: Record<string, any>);
  resize(cssScale?: number, dpr?: number): void;
  stepNeedle(rpm: number, dt?: number): number;
  draw(state: { rpm?: number; speedMs?: number; gear?: number; dt?: number }): Record<string, any>;
}

export interface PauseMenuItem {
  label: string;
  run?: () => void;
  values?: Array<{ value: any; label: string }>;
  get?: () => any;
  set?: (v: any) => void;
  deferred?: boolean;
}

export class KeyboardPauseMenu {
  index: number;
  isOpen: boolean;
  constructor(opts: { root?: HTMLElement | null; list?: HTMLElement | null; items: PauseMenuItem[]; onOpen?: () => void; onClose?: () => void; target?: any });
  open(): void;
  close(): void;
  toggle(): void;
  move(delta: number): void;
  cycle(delta: number): boolean;
  activate(): boolean;
  handleKey(e: any): boolean;
  render(): void;
  dispose(): void;
}

export class ActionHudController {
  slots: Map<string, any>;
  gauges: Map<string, any>;
  toast: { text: string; remaining: number };
  damageNumbers: any[];
  constructor(opts?: { events?: any; elements?: Record<string, any> });
  addSlot(spec: Record<string, any>): any;
  updateSlot(patch: Record<string, any>): any;
  setGauge(g: Record<string, any>): any;
  showToast(text: string, duration?: number): void;
  pushDamage(ev: Record<string, any>): any;
  update(dt: number, state?: Record<string, any>): Record<string, any>;
  sortedSlots(): any[];
  dispose(): void;
}

export class EncounterRosterOverlay {
  root: HTMLDivElement | null;
  visible: boolean;
  activeChapter: string;
  filterStatus: string;
  coachDefault: boolean;
  constructor(opts?: Record<string, any>);
  setEncounters(encounters: any[], chapters?: any[]): void;
  filteredEncounters(): any[];
  render(): void;
  show(): void;
  hide(): void;
  toggle(): boolean;
  dispose(): void;
}
