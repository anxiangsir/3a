// 3D open-world vehicle dynamics and offroad racing runtime built on Three.js and @3a/core.
export { OpenWorldStage } from "./OpenWorldStage.js";
export { TerrainSurface, SURFACE_PROFILES } from "./TerrainSurface.js";
export { VehiclePhysics } from "./VehiclePhysics.js";
export { ChaseCamera, CAMERA_MODES } from "./ChaseCamera.js";
export { RaceDirector, SKILL_CHAIN_WINDOW } from "./RaceDirector.js";
export { DrivingLine, DRIVING_LINE_MODES } from "./DrivingLine.js";
export { AiRacer, AI_DIFFICULTIES } from "./AiRacer.js";
export { OffroadVfx, getVolumetricNoise3DTexture } from "./OffroadVfx.js";
export { VolumetricDustPass } from "./VolumetricDustPass.js";
export { EngineAudio } from "./EngineAudio.js";
export { VehicleRewindBuffer } from "./VehicleRewindBuffer.js";
export { OffroadDestructibles, DESTRUCTIBLE_PROFILES } from "./OffroadDestructibles.js";
export { VehicleWorld, WEATHER_PRESETS, WEATHER_KEYS } from "./VehicleWorld.js";
export { MountController, ArcadeVehicleController, setBoneAxisDelta } from "../action-3d/MountVehicleController.js";
// Lane-graph traffic with signals (ported from MIT Fable 5.2 works; see THIRD_PARTY_NOTICES.md).
export { LaneGraph, SignalController, TrafficSystem, PursuitRoles, SIGNAL_STATE, TRAFFIC_FLAGS, TRAFFIC_OBSTACLE_STRIDE, PURSUIT_ROLE } from "./TrafficSystem.js";
// Lifting-line flight dynamics and wind field (ported from MIT Fable 5.2 works; see THIRD_PARTY_NOTICES.md).
export { AircraftPhysics, AIRCRAFT_PRESETS } from "./AircraftPhysics.js";
export { WindField, createFlightEnvironment, createWindSample, isaAtmosphere } from "./WindField.js";
