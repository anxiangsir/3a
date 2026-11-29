export type TimingGrade = "PERFECT" | "GREAT" | "GOOD" | "MISS";

export const DEFAULT_GLYPHS: Record<string, string>;
export const DEFAULT_COACH_COLORS: Record<string, string>;
export const COACH_TIMING: {
  PERFECT_FRACTION: number;
  GREAT_FRACTION: number;
  PERFECT_FLOOR: number;
  EDGE_SLACK: number;
  RESULT_TIME: number;
  POP_TIME: number;
  CAPTION_TIME: number;
  LINK: { scale: number; real: number; ease: number; clear: number };
};

export function defaultGlyph(code: string, glyphs?: Record<string, string>): string;
export function gradeTiming(step: { at: number; early: number; late: number }, t: number): TimingGrade;

export interface CoachStepSpec {
  key: string | string[];
  mod?: string;
  label?: string;
  at?: number;
  early?: number;
  late?: number;
  hold?: boolean | number;
  until?: () => boolean;
  gap?: number;
}

export interface CoachPromptSpec {
  kind: string;
  title: string;
  hint?: string;
  type?: "dodge" | "punish";
  counter?: boolean;
  steps: CoachStepSpec[];
  endsAt: number;
}

export interface CoachMoveAnnouncement {
  key: string;
  name: string;
  intro?: string;
  slow?: boolean;
}

export interface CoachScriptContext {
  readonly now: number;
  readonly current: any;
  show(def: CoachPromptSpec): void;
  end(prompt?: any): void;
  announce(move: CoachMoveAnnouncement): void;
  glyph(code: string): string;
  isHeld(code: string): boolean;
  [key: string]: any;
}

export interface CoachStats {
  PERFECT: number;
  GREAT: number;
  GOOD: number;
  MISS: number;
  wrong: number;
  dodges: number;
  dodged: number;
  punishes: number;
  punishHits: number;
  hitsTaken: number;
  unpromptedHits: number;
  maxCombo: number;
  kinds: Record<string, { seen: number; dodged: number; hit: number; punishHits: number }>;
}

export class CoachEngine {
  enabled: boolean;
  active: boolean;
  linkTime: boolean;
  combo: number;
  stats: CoachStats;
  prompt: any;
  constructor(opts: {
    now: () => number;
    isPlaying: () => boolean;
    playerHp: () => number;
    targetHp?: () => number;
    createScript?: (ctx: CoachScriptContext) => {
      name?: string;
      update?: (dt: number) => void;
      reset?: () => void;
      targetHp?: () => number;
    };
    enabled?: boolean;
    linkTime?: boolean;
    aliases?: Record<string, string>;
    actionKeys?: Set<string>;
    glyphs?: Record<string, string>;
    labels?: Record<string, any>;
    countDamageAsAmount?: boolean;
    extraCtx?: Record<string, any>;
  });
  glyph(code: string): string;
  reset(): void;
  setEncounter(specOrFactory: ((ctx: CoachScriptContext) => any) | { id?: string; name?: string; script?: (ctx: CoachScriptContext) => any }): this;
  loadEncounter(specOrFactory: ((ctx: CoachScriptContext) => any) | { id?: string; name?: string; script?: (ctx: CoachScriptContext) => any }): this;
  setEnabled(on: boolean): boolean;
  toggle(): boolean;
  announce(move: CoachMoveAnnouncement): void;
  show(def: CoachPromptSpec): void;
  finish(cancelled?: boolean, prompt?: any): void;
  timeScale(rawDt: number): number;
  onKey(code: string, isDown: boolean): void;
  update(simDt: number, rawDt?: number): void;
  cueKeys(): string[];
  snapshot(): Record<string, any>;
  summaryHtml(): string;
}

export class CoachOverlay {
  root: HTMLDivElement;
  constructor(coach: CoachEngine, opts?: { container?: HTMLElement; labels?: Record<string, any> });
  render(): void;
  dispose(): void;
}

export class CoachCanvas2D {
  constructor(coach: CoachEngine, opts: Record<string, any>);
  draw(): void;
}

export function buildClipRealTimeMap(clipMeta: Record<string, any>, sampleStep?: number): { dur: number; step: number; realAt: Float32Array | null };
export function clipSpanToRealSeconds(map: ReturnType<typeof buildClipRealTimeMap>, fromClipTime: number, toClipTime: number): number;
export function extractMontageThreats(clipMeta: Record<string, any>, opts?: { minClusterGap?: number }): Array<{ clipAt: number; clipEnd: number; kind: "sweep" | "groundSmash" | "bullet" }>;
export function createMontageCoachScript(world: any, opts?: Record<string, any>): (ctx: CoachScriptContext) => { readonly name: string; reset(): void; update(): void };

export interface TimingWindowResult {
  window: { early: number; late: number; at: number; frames: number } | null;
  latestFailure: { t: number; t0: number } | null;
}

export function scanTimingWindow(
  evaluateAt: (t: number) => { ok: boolean; hit?: boolean; t0?: number; by?: any },
  from: number,
  to: number,
  opts?: { dt?: number; safetyFrames?: number; edgeRatio?: number },
): TimingWindowResult;

export function searchMoveAnswer(spec: {
  simulate: (plan: Array<Record<string, any>>, horizon: number, opts?: any) => { hit: boolean; t0?: number; by?: any; [k: string]: any };
  now?: number;
  horizon?: number;
  scanSpan?: number;
  dt?: number;
  safetyFrames?: number;
  untimed?: Array<Record<string, any>>;
  timed?: Array<Record<string, any>>;
  fallbacks?: Array<Record<string, any>>;
  prefer?: string[];
  scoreOption?: (o: any) => number;
  then?: (plan: Array<Record<string, any>>, o: any) => boolean;
  thenTries?: number;
  simOpts?: any;
}): {
  option: any;
  family: string;
  window: { early: number; late: number; at: number; frames: number } | null;
  rescan?: (() => any) | null;
  leastDamage: boolean;
  candidatesCount: number;
} | null;

export class CoachPlanner {
  current: { cand: any; prompt: any } | null;
  constructor(opts: {
    coach?: CoachEngine | null;
    getNow: () => number;
    getCandidates: (now: number, current: any) => Array<{ key: string; rank: number; deadline?: number; make: () => any }>;
    onSwitch?: (cand: any, prompt: any) => void;
    handOver?: (prompt: any, busy: boolean, now: number) => boolean;
    cacheFrames?: number;
    refreshInterval?: number;
    dt?: number;
  });
  reset(): void;
  update(): { cand: any; prompt: any } | null;
}

export function createFsmRuntimeProbe(
  getView: (() => any) | any,
  opts?: { pixelsPerUnit?: number; unitToPx?: (ux: number, uy: number) => { x: number; y: number } },
): {
  rt(): any;
  go(path: string | any): any;
  fsm(target: string | any, name?: string): any;
  state(target: string | any, name?: string): { name: string; time: number; fsm: any } | null;
  wait(target: string | any, name?: string): { left: number; total: number } | null;
  variable(target: string | any, varName: string, fsmName?: string): any;
  pos(target: string | any): [number, number];
  px(target: string | any): { x: number; y: number };
  velocity(target: string | any): [number, number];
  facing(target: string | any): -1 | 1;
  hp(target: string | any): number | null;
  anim(target: string | any): Record<string, any> | null;
};
