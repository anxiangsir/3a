import type * as THREE from "three";

export const CAMERA_MODES: string[];
export const DRIVING_LINE_MODES: string[];
export const SURFACE_PROFILES: Record<string, any>;
export const AI_DIFFICULTIES: Record<string, any>;
export const DESTRUCTIBLE_PROFILES: Record<string, any>;
export const WEATHER_PRESETS: Record<string, any>;
export const WEATHER_KEYS: string[];
export const SKILL_CHAIN_WINDOW: number;

export class OpenWorldStage { [key: string]: any; constructor(...args: any[]); }
export class TerrainSurface { [key: string]: any; constructor(...args: any[]); }
export class VehiclePhysics { [key: string]: any; constructor(...args: any[]); }
export class ChaseCamera { [key: string]: any; constructor(...args: any[]); }
export class RaceDirector { [key: string]: any; constructor(...args: any[]); }
export class DrivingLine { [key: string]: any; constructor(...args: any[]); }
export class AiRacer { [key: string]: any; constructor(...args: any[]); }
export class OffroadVfx { [key: string]: any; constructor(...args: any[]); }
export class VolumetricDustPass { [key: string]: any; constructor(...args: any[]); }
export class EngineAudio { [key: string]: any; constructor(...args: any[]); }
export class VehicleRewindBuffer { [key: string]: any; constructor(...args: any[]); }
export class OffroadDestructibles { [key: string]: any; constructor(...args: any[]); }
export class VehicleWorld { [key: string]: any; constructor(...args: any[]); }

export function setBoneAxisDelta(bones: Record<string, any>, restQuats: Record<string, any>, name: string, axis: THREE.Vector3, angle: number): boolean;
export class ArcadeVehicleController { [key: string]: any; constructor(opts?: Record<string, any>); }
export class MountController { [key: string]: any; constructor(opts?: { maxInteractDist?: number; events?: any }); }

// ---- Lane-graph traffic with signals (ported from MIT Fable 5.2 works; see THIRD_PARTY_NOTICES.md) ----

export const SIGNAL_STATE: Readonly<{ NONE: -1; GREEN: 0; YELLOW: 1; RED: 2 }>;
export const TRAFFIC_FLAGS: Readonly<{ COMMITTED: 1; CREEP: 2; BRAKING: 4; BLOCKED: 8 }>;
export const TRAFFIC_OBSTACLE_STRIDE: 5;
export const PURSUIT_ROLE: Readonly<{ NONE: 0; TAIL: 1; SIDE_LEFT: 2; SIDE_RIGHT: 3; FRONT: 4 }>;
export type SignalStateValue = -1 | 0 | 1 | 2;
export type LanePoint = ArrayLike<number> | { x: number; z: number };

/** Traffic-light phases as a pure periodic function of time. */
export class SignalController {
  constructor(opts: { phases: { groups: number[]; duration: number }[]; yellow?: number; allRed?: number });
  static twoPhase(opts?: { green?: number; yellow?: number; allRed?: number }): SignalController;
  readonly yellow: number;
  readonly allRed: number;
  readonly phaseCount: number;
  readonly cycle: number;
  state(group: number, time: number): 0 | 1 | 2;
}

export interface LaneGridLayout { cols: number; rows: number; spacing: number; lanes: Int32Array; }
export interface LaneGridOptions {
  cols?: number; rows?: number; spacing?: number; laneOffset?: number; junctionHalf?: number;
  origin?: [number, number]; leftHand?: boolean; phasing?: "axis" | "approach"; green?: number;
  yellow?: number; allRed?: number; offsetStep?: [number, number]; straightWeight?: number;
  turnWeight?: number; samples?: number; conflictDistance?: number; speedLimit?: number; y?: number;
}

/** Polyline lanes joined at junctions by C1 turn connectors, compiled into typed arrays with a conflict table. */
export class LaneGraph {
  constructor();
  junctions: { x: number; z: number; signal: SignalController | null; offset: number }[];
  finalized: boolean;
  gridLayout: LaneGridLayout | null;
  /** Set by finalize(). */
  pathCount: number;
  /** Set by finalize(). */
  laneIds: Int32Array;
  addJunction(opts?: { x?: number; z?: number; signal?: SignalController | null; offset?: number }): number;
  addLane(points: LanePoint[], opts?: { from?: number; to?: number; signalGroup?: number; y?: number; speedLimit?: number }): number;
  connect(fromLane: number, toLane: number, opts?: { weight?: number; samples?: number }): number;
  autoConnect(junction: number, opts?: { straightWeight?: number; turnWeight?: number; uTurns?: boolean; samples?: number }): number;
  finalize(opts?: { conflictDistance?: number }): this;
  isConnector(id: number): boolean;
  pathLength(id: number): number;
  connectorFrom(id: number): number;
  connectorTo(id: number): number;
  outgoing(lane: number, out: Int32Array | number[]): number;
  conflicts(connector: number, out: Int32Array | number[]): number;
  samplePath<T extends Float32Array | Float64Array | number[]>(id: number, s: number, out: T): T;
  signalState(lane: number, time: number): SignalStateValue;
  static grid(opts?: LaneGridOptions): LaneGraph;
}

export interface TrafficSystemOptions {
  graph: LaneGraph; seed?: number; maxCars?: number; carLength?: number; carWidth?: number;
  cruiseSpeed?: number; speedSpread?: number; accel?: number; comfortDecel?: number; stopDecel?: number;
  maxDecel?: number; yellowDecel?: number; minGap?: number; headway?: number; turnLatAccel?: number;
  stopMargin?: number; commitBuffer?: number; lookahead?: number; maxSubstep?: number;
  creepDelay?: number; creepSpeed?: number; maxLateralOffset?: number; lateralGrip?: number;
  lateralSpeed?: number; lateralGain?: number; obstacleMargin?: number; maxObstacles?: number;
  rerouteDelay?: number; obstacles?: ((out: Float32Array, time: number) => number) | null;
}

/**
 * Signalized lane-graph traffic: car following, stop lines, junction reservations (no gridlock in junctions),
 * reroute on full exits, jam creep around obstacles. Fixed substeps, zero-alloc, deterministic per seed.
 */
export class TrafficSystem {
  constructor(opts: TrafficSystemOptions);
  readonly graph: LaneGraph;
  readonly maxCars: number;
  carLength: number; carWidth: number; cruiseSpeed: number; speedSpread: number; accel: number;
  comfortDecel: number; stopDecel: number; maxDecel: number; yellowDecel: number; minGap: number;
  headway: number; turnLatAccel: number; stopMargin: number; commitBuffer: number; lookahead: number;
  maxSubstep: number; creepDelay: number; creepSpeed: number; maxLateralOffset: number; lateralGrip: number;
  lateralSpeed: number; lateralGain: number; obstacleMargin: number; rerouteDelay: number; maxObstacles: number;
  obstacles: ((out: Float32Array, time: number) => number) | null;
  time: number;
  despawnedCount: number;
  readonly active: Uint8Array;
  readonly path: Int32Array;
  readonly nextPath: Int32Array;
  readonly prevPath: Int32Array;
  readonly s: Float64Array;
  readonly speed: Float32Array;
  readonly cruise: Float32Array;
  readonly halfLen: Float32Array;
  readonly halfWid: Float32Array;
  readonly lat: Float32Array;
  readonly latV: Float32Array;
  readonly latTarget: Float32Array;
  readonly blockedTime: Float32Array;
  readonly flags: Uint8Array;
  readonly kind: Uint8Array;
  readonly yaw: Float32Array;
  readonly position: Float32Array;
  readonly dirX: Float32Array;
  readonly dirZ: Float32Array;
  readonly activeCount: number;
  spawn(lane: number, s: number, opts?: { speed?: number; cruise?: number; length?: number; width?: number; kind?: number }): number;
  spawnRandom(count: number, opts?: { maxAttempts?: number; length?: number; width?: number; kind?: number }): number;
  despawn(i: number): void;
  nudge(i: number, vx: number, vz: number): void;
  signalState(lane: number): SignalStateValue;
  step(dt: number): void;
  writeInstanceMatrices(array: Float32Array, offset?: number): number;
}

/** Pursuit slots (tail / sides / front) around a target with heat-ordered filling and seeded brake checks. */
export class PursuitRoles {
  constructor(opts?: {
    maxPursuers?: number; seed?: number; sideOffset?: number; leanOffset?: number; tailGap?: number;
    frontLead?: number; overtakeOffset?: number; maxSpeed?: number; brakeCheck?: boolean; aggressiveHeat?: number;
  });
  readonly maxPursuers: number;
  sideOffset: number; leanOffset: number; tailGap: number; frontLead: number; overtakeOffset: number;
  maxSpeed: number; brakeCheck: boolean; aggressiveHeat: number;
  heat: number;
  readonly active: Uint8Array;
  readonly role: Uint8Array;
  readonly phase: Uint8Array;
  readonly phaseTime: Float32Array;
  readonly side: Int8Array;
  readonly braking: Uint8Array;
  readonly x: Float32Array;
  readonly z: Float32Array;
  readonly vx: Float32Array;
  readonly vz: Float32Array;
  readonly goalX: Float32Array;
  readonly goalZ: Float32Array;
  readonly goalSpeed: Float32Array;
  add(i: number): number;
  remove(i: number): void;
  setPursuer(i: number, x: number, z: number, vx: number, vz: number): void;
  update(dt: number, tx: number, tz: number, tvx: number, tvz: number, yaw: number): void;
}

// ---- Lifting-line flight dynamics and wind field (ported from MIT Fable 5.2 works; see THIRD_PARTY_NOTICES.md) ----

export interface AtmosphereState { T: number; p: number; rho: number }
/** International Standard Atmosphere at `altitude` metres. */
export function isaAtmosphere(altitude: number, out?: AtmosphereState): AtmosphereState;

export interface WindSample {
  velocity: THREE.Vector3; rotation: THREE.Vector3;
  updraft: number; thermal: number; ridge: number; sink: number; sigma: number;
}
export function createWindSample(): WindSample;

export interface WindShearOptions { x?: number; z?: number; refHeight?: number; roughness?: number; topHeight?: number }
export interface WindTurbulenceOptions {
  sigma?: number; timeScale?: number; verticalSigma?: number; verticalTimeScale?: number;
  rotationSigma?: [number, number, number]; rotationTimeScale?: number;
}
export interface ThermalOptions {
  x: number; z: number; radius?: number; strength?: number; base?: number; ceiling?: number;
  compensation?: number; rampHeight?: number; fadeDepth?: number;
}
export interface RidgeLiftOptions { scale?: number; probe?: number; decayHeight?: number; onsetHeight?: number; maxRate?: number }
export interface WindFieldOptions {
  seed?: number;
  shear?: WindShearOptions | null;
  turbulence?: WindTurbulenceOptions | null;
  thermals?: ThermalOptions[];
  ridgeLift?: boolean | RidgeLiftOptions | null;
  heightAt?: (x: number, z: number) => number;
  surfaceSink?: (x: number, z: number) => number;
  surfaceSinkHeight?: number;
}
export interface ThermalState {
  x: number; z: number; radius: number; strength: number; base: number; ceiling: number;
  compensation: number; rampHeight: number; fadeDepth: number;
}
/** Log-law shear, exact-discretized 6-channel OU turbulence, wind-tilted thermals with sink rings, ridge lift, surface sink. */
export class WindField {
  constructor(opts?: WindFieldOptions);
  seed: number;
  time: number;
  heightAt: (x: number, z: number) => number;
  shear: Required<WindShearOptions>;
  channelSigma: Float64Array;
  channelTau: Float64Array;
  thermals: ThermalState[];
  ridgeLift: Required<RidgeLiftOptions> | null;
  surfaceSink: ((x: number, z: number) => number) | null;
  surfaceSinkHeight: number;
  reset(seed?: number): void;
  advanceTo(t: number): void;
  shearFactor(agl: number): number;
  sample(pos: { x: number; y: number; z: number }, t: number, out?: WindSample): WindSample;
}

export interface FlightEnvironment {
  groundHeight(x: number, z: number): number;
  atmosphere(y: number, out: AtmosphereState): AtmosphereState;
  wind(pos: { x: number; y: number; z: number }, t: number, out: WindSample): WindSample;
}
export function createFlightEnvironment(opts?: {
  wind?: WindField;
  ground?: { sampleHeight(x: number, z: number): number } | ((x: number, z: number) => number);
  seaLevelY?: number;
  temperatureOffset?: number;
}): FlightEnvironment;

export interface WingSectionDef { slope?: number; alpha0?: number; clmax: [number, number]; clmin: number; sep: number; cd0: number; k: number; clmd: number; cm0: number }
export interface WingDef {
  span: number; area: number; x: number; z: number; strips?: number;
  chord: Array<[number, number]>; twist?: Array<[number, number]>;
  dihedral?: number | Array<[number, number]>; dihedralEff?: number | Array<[number, number]>;
  section: WingSectionDef;
  aileron?: { y0: number; y1: number; tau: number; up: number; down: number };
  spoiler?: { y0: number; y1: number; dAlpha0: number; dCd: number; dClmax?: number };
}
export interface HTailDef { xLE: number; sweep?: number; z: number; halfSpan: number; chord: [number, number]; area: number; incidence?: number; e: number; slope?: number; clmax: number; tau: number }
export interface FinDef { xLE: number; sweep?: number; h0: number; h1: number; chord: [number, number]; area: number; a: number; clmax: number; tau: number }
export interface AircraftContactDef { name: string; r: [number, number, number]; k: number; c: number; wheel?: boolean; steer?: number; brake?: boolean }
export interface AircraftDef {
  name?: string;
  mass: number;
  inertia: { Ixx: number; Iyy: number; Izz: number };
  wing: WingDef;
  htail?: HTailDef | null;
  fin?: FinDef | null;
  controls: { elevUp: number; elevDown: number; trim: number; rudder: number; steer?: number };
  body?: { stations: Array<[number, number, number, number]>; munkYaw?: number; munkPitch?: number; cda?: number } | null;
  parts?: Array<{ r: [number, number, number]; cda: number }>;
  engine?: { power: number; staticThrust: number; efficiency?: number; hub: [number, number]; idleDragArea?: number } | null;
  contacts?: AircraftContactDef[];
  reference?: { glideRatio: number; bestGlideSpeed: number; stallSpeed: number };
}
export const AIRCRAFT_PRESETS: { lightSingle: AircraftDef; sailplane: AircraftDef };

export interface AircraftControls { pitch?: number; roll?: number; yaw?: number; trim?: number; throttle?: number; airbrake?: number; brake?: number }
export interface AircraftOutput {
  alpha: number; beta: number; airspeed: number; indicatedAirspeed: number;
  lift: number; drag: number; liftCoefficient: number; dragCoefficient: number; thrust: number;
  stallFraction: number; stalled: boolean;
  onGround: boolean; touchdown: boolean; touchdownSpeed: number; groundLoad: number;
  agl: number; verticalSpeed: number; gLoad: number; pitch: number; roll: number; heading: number; rho: number;
}
export interface WingSample { CL: number; CD: number; CDi: number; stallFraction: number; stalled: boolean }

/**
 * 6-DOF aircraft: 40-horseshoe-vortex lifting-line wing (precomputed downwash, mirror-vortex ground effect),
 * stall separation, tail in the wing wake, thrust, spring-damper gear. Fixed substeps.
 */
export class AircraftPhysics {
  constructor(def: AircraftDef, env?: Partial<FlightEnvironment>, opts?: { substep?: number; maxSubsteps?: number });
  def: AircraftDef;
  mass: number;
  S: number;
  span: number;
  aspectRatio: number;
  substep: number;
  maxSubsteps: number;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  quaternion: THREE.Quaternion;
  angularVelocity: THREE.Vector3;
  time: number;
  contactLoads: Float64Array;
  out: AircraftOutput;
  reset(o?: {
    position?: { x: number; y: number; z: number };
    heading?: number; pitch?: number; roll?: number; speed?: number;
    velocity?: { x: number; y: number; z: number };
  }): this;
  step(dt: number, controls?: AircraftControls): AircraftOutput;
  sampleWing(alpha: number, out?: WingSample, opts?: { beta?: number; airspeed?: number; heightAboveGround?: number; rho?: number }): WingSample;
}
