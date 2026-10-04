// Barrel for the cinematic fly-through package.
//
// The barrel exports TYPES and the system class only. It deliberately does not
// re-export the showcase landscape or the shot list as loose functions: both are
// implementation detail of `FlythroughCameraSystem`, and a second import path to
// them is a second way to end up with two different height samplers in play.

export type {
  FlythroughEnvironmentSnapshot,
  FlythroughFrameStats,
  FlythroughGpuCounters,
  FlythroughHost,
  FlythroughRenderOrigin,
  FlythroughStage,
  FlythroughStartOptions,
  GpuTimingSnapshot,
} from './FlythroughCameraSystem';

export { FlythroughCameraSystem } from './FlythroughCameraSystem';

export { FlythroughSweep, GEOMETRY_FLOOR_SUBSTITUTE, GEOMETRY_RUNGS, describeGeometryRung } from './FlythroughSweep';
export type {
  FlythroughSweepHost,
  SweepResult,
  SweepRung,
  SweepSample,
} from './FlythroughSweep';

export { PIPELINE_RUNGS } from './PipelinePresets';
export type { PipelinePreset } from './PipelinePresets';

export { buildSkyIslands, DEFAULT_SKY_ISLAND_OPTIONS, islandHeight } from './SkyIslands';
export type { SkyIslandField, SkyIslandOptions } from './SkyIslands';

export { buildSwarm, BIRD_TRIANGLES, DEFAULT_SWARM_OPTIONS } from './Swarm';
export type { Swarm, SwarmOptions } from './Swarm';

export { buildIslandDwellers, DEFAULT_ISLAND_DWELLER_OPTIONS } from './IslandDwellers';
export type { IslandDwellerField, IslandDwellerOptions } from './IslandDwellers';

export { StreamedTerrain } from './StreamedTerrain';
export type { StreamedTerrainOptions, StreamedTerrainStats } from './StreamedTerrain';

export { FreeCamera } from './FreeCamera';
export type { FreeCameraState, GroundHeightSampler } from './FreeCamera';

export { ALL_KEYMAP_GROUPS, compactKeymapRows, ENGINE_KEYMAP, FLYTHROUGH_KEYMAP } from './FlythroughKeymap';
export type { KeyBinding, KeymapGroup } from './FlythroughKeymap';

export type { ShowcaseLoadConfig } from './ShowcaseLoad';
export {
  estimateTriangleCount,
  estimateVertexBytes,
  MAX_VERTEX_BYTES,
  metresPerVertex,
  scaledPeakMetres,
  SHOWCASE_REFERENCE_METRES,
  SHOWCASE_REFERENCE_PEAK_METRES,
  showcaseWorldScale,
  terrainTriangleCount,
} from './ShowcaseLoad';

export { FlythroughOverlay } from './FlythroughOverlay';
export type { FlythroughOverlayState } from './FlythroughOverlay';

export type { FlythroughEnvironment, FlythroughShot, ShotTrack } from './FlythroughShots';
export { SHOWCASE_SHOTS } from './FlythroughShots';

export type { ShowcaseField, ShowcaseLandscape } from './ShowcaseLandscape';
export {
  SHOWCASE_BASIN_DEPTH_METRES,
  SHOWCASE_PEAK_METRES,
  SHOWCASE_SIZE_METRES,
  SHOWCASE_WATER_LEVEL,
} from './ShowcaseLandscape';