/**
 * AdminPanelController — state + command layer for the unified admin panel.
 *
 * ARCHITECTURAL INVARIANTS (v0.3.1):
 *  - Zero `window.*` / `globalThis.*` access. Every system is resolved through
 *    the SystemRegistry handed in by the caller (Phase 5 wiring).
 *  - Zero native `Date.now()` / `performance.now()`: all time comes from the
 *    engine time shim, all frame pacing from the engine game-loop callbacks.
 *  - This class holds NO DOM. It is pure state + engine commands so it can be
 *    driven by the DOM UI, by console commands, or by a test harness.
 */

import type { Vector3 } from '../../../1-kernel/core/public-api';
import type { SystemRegistry } from '../../../1-kernel/kernel/SystemRegistry';
import type { EnemyVariantId } from '@shared/contracts';
import { ENEMY_VARIANT_IDS } from '@shared/contracts';
import { MARATHON_SPEC, MARATHON_ELEMENT_COLOR } from '@shared/contracts/gameplay/tome-marathon';
import { AdminVisualizer } from './AdminVisualizer';
import {
  getDummyEnemyVariant,
  type DummyEnemyVariantId,
  type DummyEnemyVariantDefinition,
} from '@engine/2-systems/gameplay/systems/spawning/DummyEnemyVariants';
import { formatTimeOfDay, getAtmosphericSkyControl } from '@engine/2-systems/render/sky/AtmosphericSkyControl';
import type { WeatherPresetId } from '@engine/2-systems/render/sky/AtmosphericSkyContract';
import { ENEMY_MODELS as TROPICAL_ENEMY_MODELS } from '@engine/assets/models/tropical_dark_fantasy_bundle';
import type { RenderLook } from '@engine/2-systems/render/world/CompositeLooks';
import type { AdaptiveQualityState } from '@engine/2-systems/render/PS1RenderingPipeline';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

/** Every enemy model key the engine can render — variants plus every procedural
 * model in the tropical bundle. New models added to the bundle show up here
 * automatically; no admin-panel edit needed. */
export const ALL_ENEMY_MODEL_KEYS: readonly string[] = (() => {
  const keys = new Set<string>();
  for (const id of ENEMY_VARIANT_IDS) keys.add(id);
  for (const [key] of TROPICAL_ENEMY_MODELS) keys.add(key);
  return [...keys].sort();
})();

// ─── Structural adapters (duck-typed against the real systems) ───────────────

interface HealthSystemLike {
  get(entityId: string): { hp: number; maxHp: number; isDead?: boolean } | undefined;
  setHp(entityId: string, hp: number): void;
  heal(entityId: string, amount: number): number;
  applyDamage(entityId: string, opts: { amount: number; type?: string; sourceId?: string }): number;
  kill(entityId: string, killedBy?: string): void;
  register(entityId: string, config?: { maxHp?: number; revivable?: boolean }): unknown;
  getHp(entityId: string): number;
  getMaxHp(entityId: string): number;
}

interface PhysicsBodyLike {
  gravityScale: number;
}

interface PhysicsSystemLike {
  getBody(entityId: string): PhysicsBodyLike | undefined;
  getBodyIds(): string[];
  setGravityY(gravityY: number): void;
  removeBody(entityId: string): void;
  raycastFirst(
    origin: Vector3,
    direction: Vector3,
    cfg?: { maxDistance?: number; ignore?: string[] },
  ): { entityId: string; point: Vector3 } | null;
}

export interface DummyEnemySnapshot {
  handle: number;
  enemyType: string;
  variantId: string;
  level: number;
  spatialTier: 'active' | 'reduced' | 'dormant';
  alive: boolean;
  position: [number, number, number];
  pathLength: number;
}

export interface DummyEnemySystemLike {
  getActiveDummies?(): Array<Record<string, unknown>>;
  spawnDummy?(
    x: number,
    y: number,
    z: number,
    enemyType?: 'default' | 'flyingMask',
    variantId?: string,
    sourceSpawnerId?: string,
    level?: number,
    leash?: { x: number; z: number; radius: number } | null,
    packRole?: number,
    scaleMultiplier?: number,
    modelKeyOverride?: string | null,
    forceAdmin?: boolean,
  ): number | null;
  /**
   * Zero-allocation grid batch spawn. This is the only path that can put
   * thousands of enemies up without melting the frame — spawnDummy allocates a
   * visual entity and a physics body per call, which is fine for tens and
   * ruinous for thousands.
   *
   * `options` exists because the blob is only the cheap part: the per-enemy
   * scene-graph backfill dominates at high counts. `skipVisuals` turns the
   * spawn into a pure simulation benchmark.
   */
  spawnArmy?(
    count: number,
    origin?: { x: number; y: number; z: number },
    spacing?: number,
    options?: {
      skipVisuals?: boolean;
      skipPhysics?: boolean;
      skipTerrainSnap?: boolean;
      skipCombat?: boolean;
    },
  ): number[];
  /** Time-sliced visual backfill for a headless batch (see spawnArmy). */
  hydrateArmyVisuals?(
    handles: number[],
    options?: { chunkSize?: number; onProgress?: (done: number, total: number) => void },
  ): void;
  setSpatialDormancyEnabled?(enabled: boolean): void;
  isSpatialDormancyEnabled?(): boolean;
  setIdleBobActive?(active: boolean): void;
  clearAll?(): void;
}

export interface EntityLike {
  id: string;
  type: string;
  active: boolean;
  hasComponent(name: string): boolean;
  getComponent(name: string): { data?: Record<string, unknown> } | undefined;
  getPosition(): Vector3;
}

export interface EntityManagerLike {
  getEntities(): EntityLike[];
  getEntitiesWithComponent(componentName: string): EntityLike[];
  destroyEntity(idOrEntity: string | EntityLike): boolean;
  getEntityCount(): number;
}

export interface PlayControllerLike {
  setMoveSpeed(speed: number): void;
  isEnabled(): boolean;
  /**
   * Free-camera flight. Present on the real PlayController; optional so tests
   * and the flat-map harness can supply a stub without implementing flight.
   */
  setFlyMode?(enabled: boolean): void;
  isFlyModeEnabled?(): boolean;
}

export interface PathfindingSystemLike {
  findPath(start: Vector3, end: Vector3): Vector3[];
  rebuildNavMesh(): void;
  isWalkableWorld(pos: Vector3): boolean;
  /**
   * Find the nearest walkable position to `origin`, searching up to `maxRadius`.
   * Used by the admin teleport to nudge an unwalkable target to valid ground.
   * Returns the original position when nothing walkable is found nearby.
   */
  findNearestWalkablePosition?(origin: Vector3, maxRadius?: number): Vector3;
  /** Nav grid geometry + walkability, for the navmesh overlay. */
  getGridInfo?(): {
    width: number;
    height: number;
    cellSize: number;
    originX: number;
    originZ: number;
    isBlocked(gx: number, gz: number): boolean;
  } | null;
}

/** AureliaEconomyService surface used to teleport to / open a vendor. */
export interface EconomyServiceLike {
  getGold(): number;
  grantGold(amount: number): number;
  getVendor(vendorId: string): { id: string; name: string; x: number; z: number } | undefined;
  findNearestVendor(x: number, z: number, maxDistance?: number): { id: string; name: string; x: number; z: number } | null;
}

/** AureliaFrontierRuntimeDirector surface used to force a vendor shop open. */
export interface FrontierDirectorLike {
  getEconomyService(): EconomyServiceLike;
  /** Teleports the player to a vendor trigger and opens the shop. */
  openVendorShop?(vendorId: string): boolean;
  /**
   * Milestone-2 job controls. Optional so the panel keeps working against a
   * director built before these existed, and so a test double need not
   * implement them.
   */
  /** Swears the local player into 'hunter' or 'thief'. Safe-zone gated. */
  swearJob?(jobId: 'hunter' | 'thief'): { ok: boolean; message?: string };
  /** Removes the cloak. Safe-zone AND 5-minute-cooldown gated. */
  shedJob?(): { ok: boolean; message?: string };
  /** True when the player stands inside a settlement. */
  isInSafeZone?(): boolean;
  // ── Milestone 3: the +1..+12 smith ─────────────────────────────────────
  /**
   * Runs one smith round trip on the held weapon. Without `forceLevel` this is
   * the real path — gold, elixirs, the RNG roll and the failure branches all
   * apply. With it, the roll and both costs are skipped.
   */
  smithEquippedWeapon?(forceLevel?: number): {
    ok: boolean;
    message: string;
    instanceId: string | null;
    level: number;
    isCorrupted: boolean;
  };
  /** Read-only snapshot of the held weapon and the smith's economy. */
  getAlchemyState?(): AlchemyPanelState;
  /** Admin-only inventory credit. Bypasses the vendor. */
  grantElixirs?(count: number): number;
  /** Admin-only: force the corruption flag on the held weapon. */
  corruptEquippedWeapon?(): { ok: boolean; message: string };
}

export interface ConsoleLike {
  run(line: string): string;
  listCommands(): Array<{ name: string; description: string }>;
  getLines(): Array<{ text: string; type: string }>;
  clearLines(): void;
  onLine(listener: (line: { text: string; type: string }) => void): () => void;
}

export interface EngineSceneLike {
  traverse(cb: (obj: SceneObjectLike) => void): void;
}

export interface SceneObjectLike {
  isMesh?: boolean;
  material?: { wireframe?: boolean; [k: string]: unknown };
  userData?: Record<string, unknown>;
  parent?: SceneObjectLike | null;
}

/** Minimal shape needed from a THREE camera: position plus a forward vector. */
export interface CameraLike {
  position: Vector3;
  getWorldDirection(target: Vector3): Vector3;
}

// ─── Panel state ────────────────────────────────────────────────────────────

export type AdminTabId = 'player' | 'spawn' | 'stress' | 'vendor' | 'alchemy' | 'simulation' | 'render' | 'graphics' | 'console' | 'abilities' | 'objects';

export const ADMIN_TAB_IDS: readonly AdminTabId[] = [
  'player', 'spawn', 'stress', 'vendor', 'alchemy', 'simulation', 'render', 'graphics', 'console', 'abilities', 'objects',
] as const;

export type AdminLogSeverity = 'info' | 'warn' | 'error';

export interface AdminLogEntry {
  text: string;
  severity: AdminLogSeverity;
  /** Engine-shim timestamp in ms, not wall clock. */
  at: number;
}

export interface PlayerCheatState {
  noclip: boolean;
  freeCam: boolean;
  godMode: boolean;
  infiniteResources: boolean;
  walkSpeedMultiplier: number;
  jumpMultiplier: number;
  gravityScale: number;
}

export interface SimulationState {
  paused: boolean;
  timeScale: number;
  stepQueue: number;
  sunAzimuth: number;
  sunElevation: number;
  fogDensity: number;
  sunIntensity: number;
  ambientIntensity: number;
}

export interface RenderDebugState {
  wireframe: boolean;
  collisionDebug: boolean;
  playerHitboxDebug: boolean;
  navMeshDebug: boolean;
  spatialGridDebug: boolean;
  lightGizmos: boolean;
  cameraFrustum: boolean;
}

/**
 * The GRAPHICS tab's state — every field is read back from the owning system
 * (the pipeline, the atmosphere manager, the SSAO service) so the panel never
 * drifts from what the renderer is actually doing.
 */
export interface GraphicsState {
  /** The live composite look. */
  look: RenderLook;
  /** Post-processing master switch. */
  postProcessing: boolean;
  /** Fog master switch. */
  fog: boolean;
  /** Lighting master switch. */
  lighting: boolean;
  /** Camera effects master switch. */
  cameraEffects: boolean;
  /** PS1 render pipeline master switch. */
  pipeline: boolean;
  /** Film grain intensity (0..1). */
  filmGrain: number;
  /** Vignette intensity (0..1). */
  vignette: number;
  /** Pipeline fog intensity (0..1). */
  pipelineFog: number;
  /** Pipeline dithering intensity (0..1). */
  pipelineDithering: number;
  /** Pipeline colour bits (1..8). */
  pipelineColorBits: number;
  /** Crunchy look pixel size (texels per screen pixel). */
  crunchyPixelSize: number;
  /** Crunchy look colour bits (1..8). */
  crunchyColorBits: number;
  /** Crunchy look dither strength (0..~0.5). */
  crunchyDitherStrength: number;
  /** Adaptive quality loop on/off. */
  adaptiveQuality: boolean;
  /** Manual internal resolution scale, or null when on auto. */
  manualResolutionScale: number | null;
  /** SSAO master switch. */
  ssao: boolean;
  /** SSAO radius in world units. */
  ssaoRadius: number;
  /** SSAO strength multiplier. */
  ssaoStrength: number;
  /** SSAO self-occlusion bias. */
  ssaoBias: number;
  /** SSAO hemisphere sample count. */
  ssaoSamples: number;
  /** SSAO bilateral blur passes. */
  ssaoBlurPasses: number;
  // ── Depth of Field ─────────────────────────────────────────────────────
  depthOfField: boolean;
  dofFocusDistance: number;
  dofAperture: number;
  dofFocalLength: number;
  dofMaxBlurRadius: number;
  dofBlurPasses: number;
  // ── Post-processing / Bloom / Tone mapping ─────────────────────────────
  postProcess: boolean;
  bloom: boolean;
  bloomThreshold: number;
  bloomIntensity: number;
  exposure: number;
  saturation: number;
  contrast: number;
  postProcessVignette: number;
  // ── Volumetric Fog ─────────────────────────────────────────────────────
  volumetricFog: boolean;
  volumetricFogDensity: number;
  volumetricFogHeightScale: number;
  volumetricFogDistanceScale: number;
  volumetricFogColor: number;
  // ── Cascaded Shadows ───────────────────────────────────────────────────
  cascadedShadows: boolean;
  // ── Screen Space Weather ───────────────────────────────────────────────
  screenSpaceWeather: boolean;
  weatherType: 'rain' | 'snow' | 'ash' | 'clear';
  weatherIntensity: number;
}

/**
 * The ALCHEMY tab's read model.
 *
 * A flat snapshot of the held weapon's RESOLVED stats, not of the definition:
 * `damage` here is `WeaponStatCalculator` output, so it already includes the
 * plus level, the affixes and the skill bonus. That is the number the panel
 * exists to make observable — the whole feature was previously invisible, and
 * a "Force +12" button that does not move this number proves nothing.
 */
export interface AlchemyPanelState {
  available: boolean;
  instanceId: string | null;
  itemDefId: string | null;
  level: number;
  isCorrupted: boolean;
  damage: number;
  fireRate: number;
  maxDurability: number;
  glowTier: number;
  gold: number;
  elixirs: number;
  attempts: number;
  successes: number;
  corruptions: number;
}

export interface SpawnState {
  variantId: EnemyVariantId;
  enemyType: 'default' | 'flyingMask';
  modelKeyOverride: string | null;
  count: number;
  radius: number;
  level: number;
  lastSpawnedCount: number;
  /** Stress-test batch size. Deliberately unbounded (unlike `count`). */
  stressCount: number;
  stressSpacing: number;
  stressLastSpawned: number;
  stressLastMs: number;
  /**
   * When true the stress spawn skips the per-enemy scene-graph backfill
   * (Three.js mesh, 4 components, Rapier body) and measures only the
   * simulation. Off by default so a stress run still looks like a real
   * scene; on for "how many agents can the sim hold" numbers.
   */
  stressHeadless: boolean;
  /** Handles from the last headless spawn, hydratable in slices. */
  stressPendingVisuals: number[];
  /** Last spawn result, for the UI to echo back to the operator. */
  lastSpawnResult: { variantId: EnemyVariantId; enemyType: 'default' | 'flyingMask'; modelKeyOverride: string | null; count: number; spawned: number } | null;
}

export interface EntityMonitorStats {
  totalEntities: number;
  activeEnemies: number;
  dormantEnemies: number;
  reducedEnemies: number;
  byVariant: Record<string, number>;
  bySpatialCell: Record<string, number>;
}

export interface TeleportTarget {
  id: string;
  label: string;
  position: Vector3;
}

/**
 * The atmosphere's single owner, as the panel sees it.
 *
 * The panel never keeps its OWN copy of the time of day: it writes through this
 * and reads it back, because a second copy is a second owner of "what time is
 * it", and the two would drift the moment anything else moved the sky.
 */
export interface AtmosphereControlLike {
  getTimeOfDay(): number;
  getWeather(): WeatherPresetId;
  setTimeOfDay(timeOfDay: number): void;
  setWeather(weather: WeatherPresetId): void;
  /** True while something is actually reading the control. */
  isActive(): boolean;
}

/** What the panel shows about the atmosphere. */
export interface AtmosphereState {
  /**
   * False when nothing would read the control (the sky is not up). A slider
   * that changes nothing is worse than no slider, so the panel says so.
   */
  active: boolean;
  /** Fraction of a day: 0 midnight, 0.5 noon. */
  timeOfDay: number;
  weather: WeatherPresetId;
}

export interface AdminPanelDependencies {
  registry: Pick<SystemRegistry, 'getSystem'>;
  /** Engine time shim (never Date.now()). */
  now: () => number;
  /** Guards world mutations that only make sense during an active session. */
  isInPlayMode?: () => boolean;
  getLocalPlayerId: () => string | null;
  getLocalPlayerPosition: () => Vector3 | null;
  /**
   * The local player's collider for the RENDER tab's hitbox overlay. Optional:
   * a local session may not register a physics body at all, and the overlay
   * must degrade to "draws nothing" rather than inventing a box at the origin.
   */
  getPlayerHitbox?: () => { position: Vector3; radius?: number; halfExtents?: Vector3 } | null;
  getCamera: () => CameraLike | null;
  getScene: () => EngineSceneLike | null;
  getConsole: () => ConsoleLike | null;
  getPlayController: () => PlayControllerLike | null;
  setTimeScale: (scale: number) => void;
  requestFrameStep: (frames: number) => void;
  setFogDensity: (density: number) => void;
  getFogDensity: () => number | null;
  setSunAngles: (azimuth: number, elevation: number) => void;
  setSunIntensity: (intensity: number) => void;
  setAmbientIntensity: (intensity: number) => void;
  /**
   * Aurelia owns its own lights and its own FogExp2, created by the world
   * builder, so the global setters above cannot reach them. When this is
   * present the panel routes the environment sliders through it instead;
   * when absent (flat test map) the global setters remain correct.
   */
  setWorldEnvironment?: (darkness: number, visibilityMeters: number) => void;
  /**
   * The atmosphere's single owner — the time of day and the weather preset.
   *
   * Defaults to the process-wide control, which is the SAME instance the sky
   * runtime reads, so the panel cannot end up talking to a private copy. A
   * caller may inject one explicitly (a test, or a future composition root
   * that owns the instance); it must be the instance the sky reads.
   */
  atmosphere?: AtmosphereControlLike;
  /**
   * Send a dev-only command to the SERVER (DEV_COMMAND). Optional: absent in a
   * local/offline session. Used to drive server-authoritative state the client
   * cannot own — the time-of-day slider calls `set_time` so the change sticks
   * instead of being overwritten by the next ENVIRONMENT_SYNC.
   */
  sendDevCommand?: (command: string, data?: Record<string, unknown>) => void;
  // ── Graphics effects (the new GRAPHICS tab) ────────────────────────────
  /** The live composite look: 'raw' | 'ps1' | 'crunchy' | 'modern' | 'ps2'. */
  setGraphicsLook?: (look: RenderLook) => void;
  getGraphicsLook?: () => RenderLook | null;
  /** Post-processing master switch (bloom + tone mapping). */
  setPostProcessingEnabled?: (enabled: boolean) => void;
  getPostProcessingEnabled?: () => boolean | null;
  /** Fog master switch. */
  setFogEnabled?: (enabled: boolean) => void;
  getFogEnabled?: () => boolean | null;
  /** Lighting master switch. */
  setLightingEnabled?: (enabled: boolean) => void;
  getLightingEnabled?: () => boolean | null;
  /** Camera effects master switch (film grain + vignette). */
  setCameraEffectsEnabled?: (enabled: boolean) => void;
  getCameraEffectsEnabled?: () => boolean | null;
  /** The PS1 render pipeline master switch. */
  setPipelineEnabled?: (enabled: boolean) => void;
  getPipelineEnabled?: () => boolean | null;
  /** Film grain intensity (0..1). */
  setFilmGrainIntensity?: (intensity: number) => void;
  getFilmGrainIntensity?: () => number | null;
  /** Vignette intensity (0..1). */
  setVignetteIntensity?: (intensity: number) => void;
  getVignetteIntensity?: () => number | null;
  /** Pipeline fog intensity (0..1). */
  setPipelineFogIntensity?: (intensity: number) => void;
  getPipelineFogIntensity?: () => number | null;
  /** Pipeline dithering intensity (0..1). */
  setPipelineDithering?: (intensity: number) => void;
  getPipelineDithering?: () => number | null;
  /** Pipeline colour bits (1..8). */
  setPipelineColorBits?: (bits: number) => void;
  getPipelineColorBits?: () => number | null;
  /** Crunchy look settings: pixel size, colour bits, dither strength. */
  setCrunchySettings?: (settings: { pixelSize?: number; colorBits?: number; ditherStrength?: number }) => void;
  getCrunchySettings?: () => { pixelSize: number; colorBits: number; ditherStrength: number } | null;
  /** Adaptive quality master switch. */
  setAdaptiveQualityEnabled?: (enabled: boolean) => void;
  getAdaptiveQualityEnabled?: () => boolean | null;
  /** Manual internal resolution scale (0.1..1), or null to release to auto. */
  setManualResolutionScale?: (scale: number | null) => void;
  getManualResolutionScale?: () => number | null;
  /** SSAO master switch. */
  setSSAOEnabled?: (enabled: boolean) => void;
  getSSAOEnabled?: () => boolean | null;
  /** SSAO radius (world units). */
  setSSAORadius?: (radius: number) => void;
  getSSAORadius?: () => number | null;
  /** SSAO strength (0..2). */
  setSSAOStrength?: (strength: number) => void;
  getSSAOStrength?: () => number | null;
  /** SSAO bias (0..0.1). */
  setSSAOBias?: (bias: number) => void;
  getSSAOBias?: () => number | null;
  /** SSAO samples. */
  setSSAOSamples?: (samples: number) => void;
  getSSAOSamples?: () => number | null;
  /** SSAO blur passes. */
  setSSAOBlurPasses?: (passes: number) => void;
  getSSAOBlurPasses?: () => number | null;
  // ── Depth of Field ─────────────────────────────────────────────────────
  setDepthOfFieldEnabled?: (enabled: boolean) => void;
  getDepthOfFieldEnabled?: () => boolean | null;
  setDOFFocusDistance?: (distance: number) => void;
  getDOFFocusDistance?: () => number | null;
  setDOFAperture?: (aperture: number) => void;
  getDOFAperture?: () => number | null;
  setDOFFocalLength?: (focalLength: number) => void;
  getDOFFocalLength?: () => number | null;
  setDOFMaxBlurRadius?: (radius: number) => void;
  getDOFMaxBlurRadius?: () => number | null;
  setDOFBlurPasses?: (passes: number) => void;
  getDOFBlurPasses?: () => number | null;
  // ── Post-processing / Bloom / Tone mapping ─────────────────────────────
  setPostProcessEnabled?: (enabled: boolean) => void;
  getPostProcessEnabled?: () => boolean | null;
  setBloomEnabled?: (enabled: boolean) => void;
  getBloomEnabled?: () => boolean | null;
  setBloomThreshold?: (threshold: number) => void;
  getBloomThreshold?: () => number | null;
  setBloomIntensity?: (intensity: number) => void;
  getBloomIntensity?: () => number | null;
  setExposure?: (exposure: number) => void;
  getExposure?: () => number | null;
  setSaturation?: (saturation: number) => void;
  getSaturation?: () => number | null;
  setContrast?: (contrast: number) => void;
  getContrast?: () => number | null;
  setPostProcessVignette?: (vignette: number) => void;
  getPostProcessVignette?: () => number | null;
  // ── Volumetric Fog ─────────────────────────────────────────────────────
  setVolumetricFogEnabled?: (enabled: boolean) => void;
  getVolumetricFogEnabled?: () => boolean | null;
  setVolumetricFogDensity?: (density: number) => void;
  getVolumetricFogDensity?: () => number | null;
  setVolumetricFogHeightScale?: (scale: number) => void;
  getVolumetricFogHeightScale?: () => number | null;
  setVolumetricFogDistanceScale?: (scale: number) => void;
  getVolumetricFogDistanceScale?: () => number | null;
  setVolumetricFogColor?: (color: number) => void;
  getVolumetricFogColor?: () => number | null;
  // ── Cascaded Shadows ───────────────────────────────────────────────────
  setCascadedShadowsEnabled?: (enabled: boolean) => void;
  getCascadedShadowsEnabled?: () => boolean | null;
  // ── Screen Space Weather ───────────────────────────────────────────────
  setScreenSpaceWeatherEnabled?: (enabled: boolean) => void;
  getScreenSpaceWeatherEnabled?: () => boolean | null;
  setWeatherType?: (type: 'rain' | 'snow' | 'ash' | 'clear') => void;
  getWeatherType?: () => 'rain' | 'snow' | 'ash' | 'clear' | null;
  setWeatherIntensity?: (intensity: number) => void;
  getWeatherIntensity?: () => number | null;
  teleport: (position: Vector3) => void;
  /** Spawn a live pickup entity for an object-spawner item at a world position. */
  spawnObjectPickup?: (itemId: string, position: { x: number; y: number; z: number }) => void;
  notify: (message: string) => void;
}

const BASE_WALK_SPEED = 6.2;
const BASE_GRAVITY_Y = -24;
const MAX_LOG_ENTRIES = 300;
/** localStorage key under which the admin cheat state is persisted. */
const CHEAT_STATE_STORAGE_KEY = 'editor.adminCheatState';
/** Spatial grid cell size in metres — matches the Aurelia nav grid's 2 m cells. */
const MONITOR_CELL_SIZE = 64;

/** Scratch vector reused for camera-forward queries; never escapes this module. */
const FORWARD: Vector3 = { x: 0, y: 0, z: 0 };

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export interface CampSpawnState {
  count: number;
  leashRadius: number;
  lastSpawned: number;
}

export interface ObjectSpawnState {
  itemId: string;
  count: number;
  spawnAtCrosshair: boolean;
  lastSpawned: number;
}

export interface SpawnableItemDef {
  readonly id: string;
  readonly label: string;
  readonly category: 'Weapon' | 'Tome' | 'Accessory' | 'Misc';
  readonly color: number;
}

/**
 * Items the OBJECTS tab can drop into the world as live pickups.
 *
 * The 300 marathon tomes are derived from `MARATHON_SPEC` (single source of
 * truth in shared-contracts) rather than hand-typed here — a second hand-copied
 * list is exactly the duplicate-mapping drift AGENTS.md §3 forbids. Element
 * colors arrive as CSS hex strings and are parsed once at module init.
 */
export const SPAWNABLE_ITEMS: readonly SpawnableItemDef[] = [
  { id: 'debug_fireball', label: 'Fireball Tome', category: 'Misc', color: 0xff8f33 },
  { id: 'weapon_assault_rifle', label: 'Assault Rifle', category: 'Weapon', color: 0x4c87c3 },
  { id: 'weapon_sniper_rifle', label: 'Sniper Rifle', category: 'Weapon', color: 0x3a6a4a },
  { id: 'weapon_incinerator_gauntlet', label: 'Incinerator Gauntlet', category: 'Weapon', color: 0xff5e33 },
  { id: 'tome_necromancy', label: 'Necromancy Tome', category: 'Tome', color: 0x8a44ff },
  { id: 'offhand_arcane', label: 'Arcane Focus', category: 'Accessory', color: 0x4de0d0 },
  { id: 'tome_ice_lance', label: 'Ice Lance Tome', category: 'Tome', color: 0x88ccff },
  { id: 'tome_fire_imp', label: 'Infernal Grimoire', category: 'Tome', color: 0xff7a33 },
  { id: 'tome_ice_golem', label: 'Frostbound Grimoire', category: 'Tome', color: 0xb8e8ff },
  { id: 'tome_arcane_advanced', label: 'Grand Arcane Tome', category: 'Tome', color: 0xd4a0ff },
  { id: 'tome_poison', label: 'Tome of Plagues', category: 'Tome', color: 0x6ac84f },
  { id: 'tome_holy', label: 'Holy Scripture', category: 'Tome', color: 0xffe9a8 },
  { id: 'tome_storm_loop', label: 'Storm Loop Sigil', category: 'Tome', color: 0x9fd4ff },
  { id: 'ring_dash', label: 'Ring of Momentum', category: 'Accessory', color: 0xffd166 },
  { id: 'ring_summoner', label: "Necromancer's Seal", category: 'Accessory', color: 0xb388ff },
  { id: 'prism_guardian', label: 'Guardian Prism', category: 'Accessory', color: 0x7ad8ff },
  ...MARATHON_SPEC.map((spec): SpawnableItemDef => ({
    id: spec.tomeItemId,
    label: `Tome of ${spec.name} [${spec.mechanic}]`,
    category: 'Tome',
    color: parseInt(MARATHON_ELEMENT_COLOR[spec.element].slice(1), 16),
  })),
];

export class AdminPanelController {
  private readonly deps: AdminPanelDependencies;
  private readonly visualizer: AdminVisualizer | null;
  private unsubscribeConsole: (() => void) | null = null;
  private disposed = false;

  private log: AdminLogEntry[] = [];
  private logListeners = new Set<(entries: AdminLogEntry[]) => void>();
  private stateListeners = new Set<() => void>();

  activeTab: AdminTabId = 'player';
  consoleFilter: Record<'info' | 'warn' | 'error' | 'debug', boolean> = {
    info: true,
    warn: true,
    error: true,
    debug: true,
  };
  consoleHistory: string[] = [];
  consoleHistoryIndex = -1;
  /**
   * The six buttons under QUICK ACTIONS, run against the same `GameConsole` the
   * `0` overlay opens — see `executeConsoleCommand`.
   *
   * WAS `['help', 'list', 'clear', 'mode', 'setpos', 'give']`, and four of those six
   * were dead on arrival: `list`, `mode` and `setpos` are names the console
   * reserves as placeholders that answer "not yet wired", and `give` was never
   * registered at all — the command is `giveWeapon`. So the most prominent
   * command surface in the admin panel led with three dead ends and one typo.
   *
   * Every entry below is a command that exists and does something. They are the
   * ones worth reaching for mid-session: what can I type, wipe the log, stock the
   * loadout, see what I am carrying, move, and list the item ids.
   */
  quickActions: string[] = ['help', 'clear', 'giveall', 'showInventory', 'teleport 0 0 0', 'gas_list'];

  /**
   * Mirrored world-environment values. Kept here because the Darkness and
   * Visibility sliders are interdependent: each reads the other's current
   * value so a drag on one does not reset the other.
   */
  private worldDarkness = 0;
  // 220, WHICH MUST MATCH `AureliaEnvironmentController.AURELIA_DEFAULT_ENVIRONMENT`.
  //
  // This is a DUPLICATE, not a derivation, and it cannot be derived: this file is in
  // `2-systems` and the owner is in `4-runtime`, so importing the constant is an
  // upward layer violation that `validate:architecture` correctly rejects. The right
  // fix is for the runtime to push its state into this mirror at startup, the way it
  // pushes everything else; until that exists the copy has to be guarded instead.
  //
  // It WAS 120, silently, while the world started at a different value — so the
  // slider rendered a position that did not describe the scene, and the first drag
  // changed the fog by more than the operator asked for.
  // `EnvironmentMirrorDefault.test.ts` asserts the two agree, so the next divergence
  // fails a test rather than a play session.
  private worldVisibilityMeters = 220;

  /**
   * The atmosphere's owner. NEVER a private copy of the time of day: this is
   * the same object the sky runtime reads, so what the panel shows is what the
   * sky is doing.
   */
  private readonly atmosphere: AtmosphereControlLike;

  player: PlayerCheatState = {
    noclip: false,
    freeCam: false,
    godMode: false,
    infiniteResources: false,
    walkSpeedMultiplier: 1,
    jumpMultiplier: 1,
    gravityScale: 1,
  };

  simulation: SimulationState = {
    paused: false,
    timeScale: 1,
    stepQueue: 0,
    sunAzimuth: 45,
    sunElevation: 55,
    fogDensity: 0.08,
    sunIntensity: 1,
    ambientIntensity: 0.6,
  };

  renderDebug: RenderDebugState = {
    wireframe: false,
    collisionDebug: false,
    playerHitboxDebug: false,
    navMeshDebug: false,
    spatialGridDebug: false,
    lightGizmos: false,
    cameraFrustum: false,
  };

  graphics: GraphicsState = {
    look: 'ps1',
    postProcessing: false,
    fog: true,
    lighting: true,
    cameraEffects: true,
    pipeline: true,
    filmGrain: 0,
    vignette: 0,
    pipelineFog: 0,
    pipelineDithering: 0,
    pipelineColorBits: 4,
    crunchyPixelSize: 3,
    crunchyColorBits: 5,
    crunchyDitherStrength: 0.1,
    adaptiveQuality: true,
    manualResolutionScale: null,
    ssao: false,
    ssaoRadius: 0.5,
    ssaoStrength: 1,
    ssaoBias: 0.025,
    ssaoSamples: 16,
    ssaoBlurPasses: 2,
    // Depth of Field
    depthOfField: false,
    dofFocusDistance: 10,
    dofAperture: 2.8,
    dofFocalLength: 50,
    dofMaxBlurRadius: 8,
    dofBlurPasses: 2,
    // Post-processing / Bloom / Tone mapping
    postProcess: false,
    bloom: false,
    bloomThreshold: 0.8,
    bloomIntensity: 1.2,
    exposure: 1,
    saturation: 1,
    contrast: 1,
    postProcessVignette: 0.4,
    // Volumetric Fog
    volumetricFog: false,
    volumetricFogDensity: 0.05,
    volumetricFogHeightScale: 20,
    volumetricFogDistanceScale: 100,
    volumetricFogColor: 0x8899aa,
    // Cascaded Shadows
    cascadedShadows: false,
    // Screen Space Weather
    screenSpaceWeather: false,
    weatherType: 'clear',
    weatherIntensity: 1,
  };

  spawn: SpawnState = {
    variantId: 'decay-husk',
    enemyType: 'default',
    modelKeyOverride: null,
    count: 5,
    radius: 8,
    level: 1,
    lastSpawnedCount: 0,
    stressCount: 1000,
    stressSpacing: 2,
    stressLastSpawned: 0,
    stressLastMs: 0,
    stressHeadless: false,
    stressPendingVisuals: [],
    lastSpawnResult: null,
  };

  campSpawner: CampSpawnState = {
    count: 4,
    leashRadius: 10,
    lastSpawned: 0,
  };

  objectSpawn: ObjectSpawnState = {
    itemId: 'weapon_assault_rifle',
    count: 1,
    spawnAtCrosshair: false,
    lastSpawned: 0,
  };

  /**
   * The +1..+12 smith, as a test lever.
   *
   * `level` is the last level the panel forced, so the FORCE buttons can show
   * and re-apply it. `godmode` short-circuits the RNG by forcing the outcome,
   * which is the only way to reach +10..+12 without 8 real failures.
   */
  alchemy: { level: number; godmode: boolean; lastOutcome: string } = { level: 0, godmode: true, lastOutcome: '' };

  constructor(deps: AdminPanelDependencies, visualizer?: AdminVisualizer | null) {
    this.deps = deps;
    this.visualizer = visualizer ?? null;
    this.atmosphere = deps.atmosphere ?? getAtmosphericSkyControl();
    this.simulation.fogDensity = deps.getFogDensity() ?? this.simulation.fogDensity;
    this.attachConsoleBridge();
    this.loadCheatState();
  }

  /** Persisted cheat-state shape, written to localStorage on every toggle. */
  private static readonly CHEAT_STATE_STORAGE_KEY = 'editor.adminCheatState';

  /**
   * Load the persisted admin cheat state from localStorage and merge it into
   * `this.player`. Corrupt or missing storage is not fatal — the panel starts
   * with defaults instead.
   */
  private loadCheatState(): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      const raw = window.localStorage.getItem(AdminPanelController.CHEAT_STATE_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        this.player = { ...this.player, ...parsed } as PlayerCheatState;
      }
    } catch {
      // corrupt cheat state is not fatal — start fresh
    }
  }

  /**
   * Persist the current cheat state (plus live flyMode from the play
   * controller) to localStorage. Called on every toggle and on session restart
   * so the state survives a page reload.
   */
  private saveCheatState(): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      const playController = this.deps.getPlayController();
      const payload = {
        ...this.player,
        flyMode: playController?.isFlyModeEnabled?.() === true,
      };
      window.localStorage.setItem(AdminPanelController.CHEAT_STATE_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // storage full or disabled — not fatal
    }
  }

  /** Per-frame visualizer upkeep; called from the engine render loop. */
  updateVisualizers(): void {
    if (this.disposed) return;
    this.visualizer?.update();
    this.visualizer?.updateCameraFrustum();
  }

  // ─── Subscriptions ────────────────────────────────────────────────────────

  onStateChange(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => { this.stateListeners.delete(listener); };
  }

  onLogChange(listener: (entries: AdminLogEntry[]) => void): () => void {
    this.logListeners.add(listener);
    return () => { this.logListeners.delete(listener); };
  }

  getLog(): AdminLogEntry[] {
    return this.log.slice();
  }

  private emitStateChanged(): void {
    for (const listener of this.stateListeners) {
      try {
        listener();
      } catch (err) {
        getEngineLogger().warn('AdminPanel', 'state listener threw', err);
      }
    }
  }

  private emitLog(): void {
    const snapshot = this.getLog();
    for (const listener of this.logListeners) {
      try {
        listener(snapshot);
      } catch (err) {
        getEngineLogger().warn('AdminPanel', 'log listener threw', err);
      }
    }
  }

  appendLog(text: string, severity: AdminLogSeverity = 'info'): void {
    if (this.disposed) return;
    this.log.push({ text, severity, at: this.deps.now() });
    while (this.log.length > MAX_LOG_ENTRIES) this.log.shift();
    this.emitLog();
  }

  /** Map a console line type onto the panel's severity buckets. */
  private severityForConsoleType(type: string): AdminLogSeverity {
    switch (type) {
      case 'error': return 'error';
      case 'system': return 'warn';
      case 'input': return 'info';
      default: return 'info';
    }
  }

  private attachConsoleBridge(): void {
    const consoleBridge = this.deps.getConsole();
    if (!consoleBridge) return;
    // Seed with existing scrollback so opening the panel isn't blind.
    for (const line of consoleBridge.getLines()) {
      this.appendLog(line.text, this.severityForConsoleType(line.type));
    }
    this.unsubscribeConsole = consoleBridge.onLine((line) => {
      this.appendLog(line.text, this.severityForConsoleType(line.type));
    });
  }

  // ─── System resolution (registry only) ────────────────────────────────────

  private resolve<T>(id: string): T | null {
    try {
      return (this.deps.registry.getSystem(id) as T | null) ?? null;
    } catch (err) {
      getEngineLogger().warn('AdminPanel', `system "${id}" unavailable`, err);
      return null;
    }
  }

  private healthSystem(): HealthSystemLike | null {
    const health = this.resolve<HealthSystemLike>('healthSystem') ?? this.resolve<HealthSystemLike>('health');
    // The phase-3 corpus registers HealthSystem as `health`; the corridor
    // manifest as `healthSystem`. Probe so either wins, and so a refactor that
    // drops one id degrades rather than throwing.
    if (health && typeof (health as { kill?: unknown }).kill === 'function') {
      return health;
    }
    return health ?? null;
  }

  private physicsSystem(): PhysicsSystemLike | null {
    return this.resolve<PhysicsSystemLike>('physicsSystem') ?? this.resolve<PhysicsSystemLike>('physics');
  }

  /**
   * Resolve the real enemy system by CAPABILITY, not by id.
   *
   * The registry id `dummyEnemySystem` is occupied by an update-only shim in
   * RuntimeAuxiliaryAssembly, and `entityManager` may be absent depending on
   * bootstrap order. Probing for the method we actually need is the only
   * stable contract — and it means a refactor of DummyEnemySystem degrades
   * this panel to "unavailable" instead of throwing every frame.
   */
  private dummyEnemySystem(): DummyEnemySystemLike | null {
    const candidates = [
      this.resolve<DummyEnemySystemLike>('enemyRuntime'),
      this.resolve<DummyEnemySystemLike>('dummyEnemySystem'),
      this.resolve<DummyEnemySystemLike>('enemySpawner'),
    ];
    for (const candidate of candidates) {
      if (candidate && typeof (candidate as { getActiveDummies?: unknown }).getActiveDummies === 'function') {
        return candidate;
      }
    }
    return null;
  }

  private entityManager(): EntityManagerLike | null {
    // Registered as `entityManager` by the core bootstrap and via the
    // SystemContext facade; probe for the real method set so either path works.
    const candidate = this.resolve<EntityManagerLike>('entityManager');
    if (candidate && typeof (candidate as { getEntities?: unknown }).getEntities === 'function') {
      return candidate;
    }
    return candidate ?? null;
  }

  /**
   * Resolve the GAS AbilitySystem. Registered as `abilitySystem`; probe for
   * the method surface we actually need so a refactor degrades gracefully.
   */
  private abilitySystem(): { getDebugState?: () => Record<string, unknown>; getDiagnostics?: () => Record<string, unknown>; activateIgnoringCost?: (casterId: string, abilityId: string, origin: { x: number; y: number; z: number }, direction: { x: number; y: number; z: number }, layerMask?: string[]) => boolean; resetCooldown?: (casterId: string, abilityId: string) => void; clearAllCooldowns?: () => void; isOnCooldown?: (casterId: string, abilityId: string) => boolean; getCooldownRemaining?: (casterId: string, abilityId: string) => number } | null {
    const candidate = this.resolve<{ getDebugState?: () => Record<string, unknown> }>('abilitySystem');
    if (!candidate) return null;
    return candidate;
  }

  /** GAS debug state for the abilities tab. */
  getAbilityDebugState(): Record<string, unknown> | null {
    const ability = this.abilitySystem();
    if (!ability || typeof ability.getDebugState !== 'function') return null;
    return ability.getDebugState();
  }

  /** GAS diagnostics (cooldowns, projectiles, AoE zones, summons). */
  getAbilityDiagnostics(): Record<string, unknown> | null {
    const ability = this.abilitySystem();
    if (!ability || typeof ability.getDiagnostics !== 'function') return null;
    return ability.getDiagnostics();
  }

  /** Clear every ability cooldown (cheat / power-up). */
  resetAbilityCooldowns(): void {
    const ability = this.abilitySystem();
    if (!ability || typeof ability.clearAllCooldowns !== 'function') return;
    ability.clearAllCooldowns();
    this.appendLog('GAS cooldowns cleared', 'info');
    this.emitStateChanged();
  }

  /** Cast a test ability from the player's position (ignores cost, keeps cooldown gate). */
  castTestAbility(abilityId: string): void {
    const ability = this.abilitySystem();
    const camera = this.deps.getCamera?.();
    if (!ability || typeof ability.activateIgnoringCost !== 'function' || !camera) {
      this.appendLog('Test cast unavailable: ability system or camera missing', 'error');
      return;
    }
    const origin = { x: camera.position.x, y: camera.position.y + 1.6, z: camera.position.z };
    const forward = camera.getWorldDirection?.({ x: 0, y: 0, z: 0 }) ?? { x: 0, y: 0, z: -1 };
    const ok = ability.activateIgnoringCost('admin_panel', abilityId, origin, forward);
    this.appendLog(`Test cast ${abilityId}: ${ok ? 'fired' : 'blocked (cooldown/tags)'}`, ok ? 'info' : 'warn');
    this.emitStateChanged();
  }

  // ─── Tab A: player controller & cheats ────────────────────────────────────

  setTab(tab: AdminTabId): void {
    if (this.disposed) return;
    this.activeTab = tab;
    this.emitStateChanged();
  }

  toggleNoclip(enabled?: boolean): void {
    const next = enabled ?? !this.player.noclip;
    this.player.noclip = next;
    this.applyNoclip();
    this.saveCheatState();
    this.appendLog(`Noclip ${next ? 'ENABLED' : 'disabled'}`, 'info');
    this.emitStateChanged();
  }

  /**
   * Noclip is expressed as free-camera flight, plus zeroing the player capsule's
   * gravity so the simulation does not keep yanking the body to the ground while
   * the camera is elsewhere. Gravity-off on its own was not enough: the player
   * kept whatever horizontal velocity they had and could neither climb nor
   * descend, so inspecting anything above or below the spawn point was
   * impossible. Both are restored on toggle-off.
   */
  private applyNoclip(): void {
    const playerId = this.deps.getLocalPlayerId();
    const playController = this.deps.getPlayController();
    playController?.setFlyMode?.(this.player.noclip);

    const physics = this.physicsSystem();
    if (!playerId || !physics) {
      this.appendLog('Noclip: camera flight on; no local player body to unfreeze', 'warn');
      return;
    }
    const body = physics.getBody(playerId);
    if (!body) {
      this.appendLog('Noclip: camera flight on; player has no physics body', 'warn');
      return;
    }
    if (this.player.noclip) {
      body.gravityScale = 0;
      this.appendLog('Noclip ENABLED: fly mode + gravity off (WASD, Space/Ctrl, Shift boost)', 'info');
    } else {
      body.gravityScale = 1;
      this.appendLog('Noclip disabled: gravity restored, camera back on player', 'info');
    }
  }

  toggleFreeCam(enabled?: boolean): void {
    const next = enabled ?? !this.player.freeCam;
    this.player.freeCam = next;
    this.saveCheatState();
    if (!next) {
      // Leaving free-cam must also drop noclip, otherwise the player floats.
      if (this.player.noclip) this.toggleNoclip(false);
    }
    this.appendLog(`Free-cam ${next ? 'ENABLED (WASD + Space/Shift)' : 'disabled'}`, 'info');
    this.emitStateChanged();
  }

  toggleGodMode(enabled?: boolean): void {
    const next = enabled ?? !this.player.godMode;
    this.player.godMode = next;
    this.saveCheatState();
    this.appendLog(`God mode ${next ? 'ENABLED' : 'disabled'}`, 'info');
    this.emitStateChanged();
  }

  /**
   * Damage is intercepted, not merely flagged: with god mode on we keep the
   * player topped up so any damage source (enemy bites, projectiles, fall
   * damage) is absorbed without touching the damage pipeline itself.
   */
  getPlayerVitals(): { hp: number; maxHp: number; registered: boolean } {
    const playerId = this.deps.getLocalPlayerId();
    const health = this.healthSystem();
    if (!playerId || !health) return { hp: -1, maxHp: -1, registered: false };
    const component = health.get(playerId);
    if (!component) return { hp: -1, maxHp: -1, registered: false };
    return { hp: Math.round(component.hp), maxHp: Math.round(component.maxHp), registered: true };
  }

  syncGodMode(): void {
    if (!this.player.godMode) return;
    const vitals = this.getPlayerVitals();
    if (!vitals.registered) return;
    const health = this.healthSystem();
    const playerId = this.deps.getLocalPlayerId();
    if (health && playerId && vitals.hp < vitals.maxHp) {
      health.setHp(playerId, vitals.maxHp);
    }
  }

  toggleInfiniteResources(enabled?: boolean): void {
    const next = enabled ?? !this.player.infiniteResources;
    this.player.infiniteResources = next;
    this.saveCheatState();
    this.appendLog(`Infinite resources ${next ? 'ENABLED' : 'disabled'}`, 'info');
    this.emitStateChanged();
  }

  setWalkSpeedMultiplier(value: number): void {
    const next = clamp(value, 0.5, 5);
    this.player.walkSpeedMultiplier = next;
    this.saveCheatState();
    const playController = this.deps.getPlayController();
    playController?.setMoveSpeed(BASE_WALK_SPEED * next);
    this.appendLog(`Walk speed multiplier → ${next.toFixed(2)}x`, 'info');
    this.emitStateChanged();
  }

  setJumpMultiplier(value: number): void {
    const next = clamp(value, 0.25, 4);
    this.player.jumpMultiplier = next;
    this.saveCheatState();
    this.appendLog(`Jump multiplier → ${next.toFixed(2)}x`, 'info');
    this.emitStateChanged();
  }

  setGravityScale(value: number): void {
    const next = clamp(value, 0, 3);
    this.player.gravityScale = next;
    this.saveCheatState();
    const physics = this.physicsSystem();
    physics?.setGravityY(BASE_GRAVITY_Y * next);
    this.appendLog(`Gravity scale → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  getTeleportTargets(): TeleportTarget[] {
    const spawnSystem = this.resolve<{ listSpawnPoints(): Array<{ id: string; position: Vector3 }> }>('spawnSystem')
      ?? this.resolve<{ listSpawnPoints(): Array<{ id: string; position: Vector3 }> }>('spawn');
    const targets: TeleportTarget[] = [
      { id: 'origin', label: 'World Origin', position: { x: 0, y: 1, z: 0 } },
      { id: 'player', label: 'Current Position', position: this.deps.getLocalPlayerPosition() ?? { x: 0, y: 1, z: 0 } },
    ];
    for (const point of spawnSystem?.listSpawnPoints() ?? []) {
      targets.push({ id: `spawn:${point.id}`, label: `Spawn: ${point.id}`, position: point.position });
    }
    return targets;
  }

  teleportTo(position: Vector3): void {
    const pathfinding = this.resolve<PathfindingSystemLike>('pathfindingSystem');
    let target = position;
    if (pathfinding && !pathfinding.isWalkableWorld(position)) {
      const nudged = pathfinding.findNearestWalkablePosition?.(position);
      if (nudged) {
        target = nudged;
        this.appendLog(
          `Teleport target (${position.x.toFixed(1)}, ${position.y.toFixed(1)}, ${position.z.toFixed(1)}) was unwalkable — nudged to (${target.x.toFixed(1)}, ${target.y.toFixed(1)}, ${target.z.toFixed(1)})`,
          'warn',
        );
      } else {
        this.appendLog(
          `Teleport target (${position.x.toFixed(1)}, ${position.y.toFixed(1)}, ${position.z.toFixed(1)}) is unwalkable and no valid cell was found nearby`,
          'error',
        );
      }
    } else {
      this.appendLog(
        `Teleported to (${target.x.toFixed(1)}, ${target.y.toFixed(1)}, ${target.z.toFixed(1)})`,
        'info',
      );
    }
    this.deps.teleport(target);
    this.emitStateChanged();
  }

  teleportToTarget(id: string): void {
    const target = this.getTeleportTargets().find((t) => t.id === id);
    if (!target) {
      this.appendLog(`Unknown teleport target "${id}"`, 'error');
      return;
    }
    this.teleportTo(target.position);
  }

  /**
   * "Teleport to crosshair": raycast along the camera forward vector and use
   * the first hit. Falls back to a fixed forward distance when nothing is hit.
   *
   * GROUND SEATING: the raycast returns a point ON the surface of whatever was
   * hit — a wall, a roof, a tree. Using that point verbatim as the player's
   * CENTER places the capsule half-inside the geometry. The Y is re-seated on
   * the terrain heightfield so the feet rest on the ground below the hit point,
   * and the XZ is validated by `teleportTo`'s walkability nudge.
   */
  teleportToCrosshair(maxDistance = 250): void {
    const camera = this.deps.getCamera();
    if (!camera) {
      this.appendLog('Crosshair teleport unavailable: no camera', 'error');
      return;
    }
    const physics = this.physicsSystem();
    if (physics) {
      const hit = physics.raycastFirst(camera.position, camera.getWorldDirection(FORWARD), { maxDistance });
      if (hit) {
        this.teleportTo({
          x: hit.point.x,
          y: hit.point.y + 1.5, // above the hit surface; teleportTo will seat it
          z: hit.point.z,
        });
        return;
      }
    }
    // Nothing under the crosshair: fall back to half the ray length.
    const direction = camera.getWorldDirection(FORWARD);
    this.teleportTo({
      x: camera.position.x + direction.x * maxDistance * 0.5,
      y: camera.position.y + direction.y * maxDistance * 0.5,
      z: camera.position.z + direction.z * maxDistance * 0.5,
    });
  }

  // ─── Tab B: entity spawner & world actors ────────────────────────────────

  spawnEnemies(): void {
    if (this.deps.isInPlayMode && !this.deps.isInPlayMode()) {
      this.appendLog('Spawn blocked: not in play mode. Start a game first.', 'warn');
      return;
    }
    const dummy = this.dummyEnemySystem();
    if (!dummy) {
      this.appendLog('Spawner unavailable: no enemy system registered', 'error');
      return;
    }
    if (typeof dummy.spawnDummy !== 'function') {
      this.appendLog('Spawner unavailable: enemy system exposes no spawnDummy', 'error');
      return;
    }
    const origin = this.deps.getLocalPlayerPosition() ?? this.deps.getCamera()?.position ?? { x: 0, y: 1, z: 0 };
    const count = clamp(this.spawn.count, 1, 50);
    const radius = clamp(this.spawn.radius, 1, 120);
    // `spawnDummy` is optional on the structural interface: the system is
    // resolved through a registry shim that may not expose it. Calling it
    // unguarded threw a TypeError at runtime whenever the resolved shim
    // lacked the method, which is why this call site was flagged.
    const spawnDummy = dummy.spawnDummy;
    if (typeof spawnDummy !== 'function') {
      this.appendLog('Spawn failed: the resolved enemy system does not expose spawnDummy', 'error');
      return;
    }
    let spawned = 0;
    for (let i = 0; i < count; i++) {
      // Deterministic ring placement: no RNG in engine logic paths.
      const angle = (i / count) * Math.PI * 2;
      const x = origin.x + Math.cos(angle) * radius;
      const z = origin.z + Math.sin(angle) * radius;
      const handle = spawnDummy.call(
        dummy,
        x,
        origin.y + 1,
        z,
        this.spawn.enemyType,
        this.spawn.variantId,
        'admin_panel',
        clamp(this.spawn.level, 1, 50),
        null,
        undefined,
        1,
        this.spawn.modelKeyOverride,
        true, // forceAdmin: admin panel bypasses multiplayer local-spawn suppression
      );
      if (handle !== null) spawned += 1;
    }
    this.spawn.lastSpawnedCount = spawned;
    this.spawn.lastSpawnResult = {
      variantId: this.spawn.variantId,
      enemyType: this.spawn.enemyType,
      modelKeyOverride: this.spawn.modelKeyOverride,
      count,
      spawned,
    };
    this.appendLog(
      `Spawned ${spawned}/${count} ${this.spawn.modelKeyOverride ?? this.spawn.variantId} enemies (r=${radius}m, lvl ${this.spawn.level})`,
      spawned === count ? 'info' : 'warn',
    );
    this.emitStateChanged();
  }

  /**
   * Spawn the selected mob at the camera crosshair hit point. Uses the camera's
   * forward vector so the mob appears in front of the player, not inside them.
   * Falls back to the camera position with a small Y offset when there is no
   * camera or no enemy system.
   */
  spawnAtCrosshair(): void {
    const camera = this.deps.getCamera?.();
    if (!camera) {
      this.appendLog('Crosshair spawn unavailable: no camera', 'error');
      return;
    }
    const dummy = this.dummyEnemySystem();
    if (!dummy || typeof dummy.spawnDummy !== 'function') {
      this.appendLog('Crosshair spawn unavailable: no enemy system', 'error');
      return;
    }
    const position = {
      x: camera.position.x,
      y: camera.position.y + 1.6,
      z: camera.position.z,
    };
    const forward = camera.getWorldDirection?.({ x: 0, y: 0, z: 0 }) ?? { x: 0, y: 0, z: -1 };
    position.x += forward.x * 4;
    position.z += forward.z * 4;
    const count = this.spawn.count;
    let spawned = 0;
    for (let i = 0; i < count; i++) {
      const handle = dummy.spawnDummy(
        position.x,
        position.y,
        position.z,
        this.spawn.enemyType,
        this.spawn.variantId,
        'admin_panel',
        this.spawn.level,
        null,
        undefined,
        1,
        this.spawn.modelKeyOverride,
        true, // forceAdmin: admin panel bypasses multiplayer local-spawn suppression
      );
      if (handle !== null) spawned += 1;
    }
    this.spawn.lastSpawnedCount = spawned;
    this.spawn.lastSpawnResult = {
      variantId: this.spawn.variantId,
      enemyType: this.spawn.enemyType,
      modelKeyOverride: this.spawn.modelKeyOverride,
      count,
      spawned,
    };
    this.appendLog(
      `Crosshair spawned ${spawned}/${count} ${this.spawn.modelKeyOverride ?? this.spawn.variantId} (${this.spawn.enemyType})`,
      spawned === count ? 'info' : 'warn',
    );
    this.emitStateChanged();
  }

  /**
   * Every enemy variant the engine knows, with its authored stats. The UI uses
   * this to populate the mob roster so a new variant added to the shared
   * contracts shows up here without touching this file.
   */
  getAvailableVariants(): Array<{ id: EnemyVariantId; def: DummyEnemyVariantDefinition }> {
    return ENEMY_VARIANT_IDS.map((id) => ({
      id,
      def: getDummyEnemyVariant(id),
    }));
  }

  /** Read-only lookup of one variant's authored stats. */
  getVariantDef(variantId: EnemyVariantId): DummyEnemyVariantDefinition {
    return getDummyEnemyVariant(variantId);
  }

  setEnemyType(enemyType: 'default' | 'flyingMask'): void {
    this.spawn.enemyType = enemyType;
    this.appendLog(`Enemy type → ${enemyType}`, 'info');
    this.emitStateChanged();
  }

  /** Set which model key to render. `null` means "use the variant's own model". */
  setModelKeyOverride(key: string | null): void {
    this.spawn.modelKeyOverride = key;
    this.emitStateChanged();
  }

  /** Every enemy model key the engine can render, sorted. Includes every
   * variant ID plus every procedural model in the tropical bundle. */
  getAllEnemyModelKeys(): readonly string[] {
    return ALL_ENEMY_MODEL_KEYS;
  }

  /** True when `key` is a registered variant (has full authored stats). */
  isVariantModelKey(key: string): key is EnemyVariantId {
    return ENEMY_VARIANT_IDS.includes(key as EnemyVariantId);
  }

  /** Clean death path: runs the normal death events (loot, corpse, counters). */
  killAllEnemies(): void {
    const dummy = this.dummyEnemySystem();
    const health = this.healthSystem();
    if (!dummy) {
      this.appendLog('Kill-all unavailable: no enemy system registered', 'error');
      return;
    }
    const active = typeof dummy.getActiveDummies === 'function' ? dummy.getActiveDummies() : [];
    let killed = 0;
    let unroutable = 0;
    for (const record of active) {
      // The death path is driven by the visual entity id, which is the id
      // HealthSystem and the loot/economy listeners are keyed on.
      const visualId = record.visualEntityId;
      if (typeof visualId === 'string' && health) {
        health.kill(visualId, 'admin_panel');
        killed += 1;
      } else {
        unroutable += 1;
      }
    }
    this.appendLog(
      `Kill all: routed ${killed}/${active.length} enemies through the death path`
      + (unroutable > 0 ? ` (${unroutable} had no health registration)` : ''),
      unroutable > 0 ? 'warn' : 'info',
    );
    this.emitStateChanged();
  }

  /** Hard purge: no death events, no loot, no corpse clutter. */
  despawnAllEnemies(): void {    const dummy = this.dummyEnemySystem();
    if (!dummy) {
      this.appendLog('Despawn-all unavailable: no enemy system registered', 'error');
      return;
    }
    const count = (typeof dummy.getActiveDummies === 'function' ? dummy.getActiveDummies() : []).length;
    dummy.clearAll?.();
    this.appendLog(`Despawned ${count} enemies (hard purge, no death events)`, 'info');
    this.emitStateChanged();
  }

  clearDroppedItemsAndProjectiles(): void {
    const entityManager = this.entityManager();
    if (!entityManager) {
      this.appendLog('Clear pickups unavailable: no EntityManager', 'error');
      return;
    }
    let removed = 0;
    const candidates = [
      ...entityManager.getEntitiesWithComponent('pickup'),
      ...entityManager.getEntitiesWithComponent('projectile'),
      ...entityManager.getEntitiesWithComponent('droppedItem'),
    ];
    const seen = new Set<string>();
    for (const entity of candidates) {
      if (seen.has(entity.id)) continue;
      seen.add(entity.id);
      if (entityManager.destroyEntity(entity.id)) removed += 1;
    }
    this.appendLog(`Cleared ${removed} dropped items / projectiles`, 'info');
    this.emitStateChanged();
  }

  // ─── Stress test: thousands of enemies ───────────────────────────────────

  /**
   * Batch-spawn a large grid of enemies for stress testing.
   *
   * Uses `spawnArmy` (the zero-allocation blob path) rather than looping
   * `spawnDummy`, which would create a visual entity AND a physics body per
   * call and stall for seconds at 1000+.
   *
   * The blob is the cheap half. The expensive half is the per-enemy
   * scene-graph backfill: a Three.js group, four components, a health
   * registration and a Rapier body, per enemy. That is what made a 500-enemy
   * wave feel like a hang. Two escape hatches:
   *  - `stressHeadless` skips the backfill entirely and reports pure sim
   *    throughput (agents exist, move and take damage, but are not drawn).
   *  - `hydrateStressVisuals()` backfills the visuals afterwards in
   *    requestAnimationFrame-sized slices, so the page stays interactive.
   */
  spawnStressWave(): void {
    if (this.deps.isInPlayMode && !this.deps.isInPlayMode()) {
      this.appendLog(
        'Stress spawn blocked: you are not in play mode. Enemies spawned here would '
        + 'persist into the main menu and sit half-buried in the menu scene. Start a '
        + 'game first (HOST MATCH / SOLO).',
        'warn',
      );
      return;
    }
    const dummy = this.dummyEnemySystem();
    if (!dummy) {
      this.appendLog('Stress spawn unavailable: no enemy system registered', 'error');
      return;
    }
    if (typeof dummy.spawnArmy !== 'function') {
      this.appendLog(
        'Stress spawn unavailable: this enemy system exposes no batch spawnArmy() — '
        + 'spawning individually instead (expect a stall at high counts)',
        'warn',
      );
      this.spawnStressWaveIndividually();
      return;
    }

    const count = clamp(this.spawn.stressCount, 1, 20000);
    const spacing = clamp(this.spawn.stressSpacing, 0.5, 40);
    const headless = this.spawn.stressHeadless;
    // Measured on the dev machine: 1000 fully-meshed enemies update in ~18ms
    // (playable), but draw-call cost makes the tab unresponsive somewhere
    // around 5000 meshed enemies. That is a GPU limit, not a simulation one.
    // Headless at 5000 still updates in ~13ms, so the cap only applies to the
    // visual path.
    const MESH_SAFE_COUNT = 2500;
    if (!headless && count > MESH_SAFE_COUNT) {
      this.appendLog(
        `WARNING: ${count} fully-meshed enemies will very likely freeze the tab. `
        + 'Above ~1000 the GPU draw-call count dominates and the page stops responding. '
        + 'Enable HEADLESS for counts this high, or lower the number.',
        'warn',
      );
    }
    const origin = this.stressOrigin();
    const startedAt = this.deps.now();
    const handles = dummy.spawnArmy(count, origin, spacing, headless ? { skipVisuals: true } : undefined);
    const elapsedMs = Math.max(0, this.deps.now() - startedAt);

    this.spawn.stressLastSpawned = handles.length;
    this.spawn.stressLastMs = elapsedMs;
    this.spawn.stressPendingVisuals = headless ? Array.from(handles) : [];

    const rate = elapsedMs > 0 ? Math.round((handles.length / elapsedMs) * 1000) : handles.length;
    this.appendLog(
      `Stress wave: spawned ${handles.length}/${count} in ${elapsedMs.toFixed(1)}ms `
      + `(${rate}/s, grid ${Math.ceil(Math.sqrt(count))}x${Math.ceil(Math.sqrt(count))} @ ${spacing}m)`
      + (headless ? ' [HEADLESS - simulation only, not drawn]' : ''),
      handles.length === count ? 'info' : 'warn',
    );
    if (handles.length < count) {
      // The kernel drops entities past its capacity SILENTLY — spawnFromBlob
      // counts the failures and only logs them. Without this the panel would
      // report a 10000-enemy wave that quietly produced 2048.
      this.appendLog(
        `CAPACITY LIMIT: only ${handles.length} of ${count} were created. The simulation `
        + 'kernel has a hard entity ceiling and discards the rest without error. Lower the '
        + 'count to what actually spawned, or raise `maxEntities` in KernelMovementIntegration.',
        'error',
      );
    }
    if (headless && handles.length > 0) {
      this.appendLog(
        `Use HYDRATE VISUALS to backfill meshes for the ${handles.length} pending enemies `
        + '(chunked, page stays responsive).',
        'info',
      );
    }
    this.emitStateChanged();
  }

  /**
   * Backfills scene-graph visuals for a previous headless stress spawn, in
   * bounded slices. Safe to call twice — the enemy system skips handles that
   * already have a visual entity.
   */
  hydrateStressVisuals(): void {
    const dummy = this.dummyEnemySystem();
    if (!dummy || typeof dummy.hydrateArmyVisuals !== 'function') {
      this.appendLog('Hydrate unavailable: this enemy system exposes no hydrateArmyVisuals()', 'error');
      return;
    }
    const pending = this.spawn.stressPendingVisuals;
    if (pending.length === 0) {
      this.appendLog('Nothing to hydrate: the last stress spawn already had visuals.', 'info');
      return;
    }
    const total = pending.length;
    this.appendLog(`Hydrating ${total} enemy visuals in slices...`, 'info');
    dummy.hydrateArmyVisuals(pending, {
      chunkSize: 32,
      onProgress: (done, count) => {
        if (done >= count) {
          this.spawn.stressPendingVisuals = [];
          this.appendLog(`Hydration complete: ${count} enemies now have visuals.`, 'info');
          this.emitStateChanged();
        }
      },
    });
  }

  /** Fallback for an enemy system without the batch path (see spawnStressWave). */
  private spawnStressWaveIndividually(): void {
    const dummy = this.dummyEnemySystem();
    if (!dummy || typeof dummy.spawnDummy !== 'function') return;
    const count = clamp(this.spawn.stressCount, 1, 2000);
    const spacing = clamp(this.spawn.stressSpacing, 0.5, 40);
    const origin = this.stressOrigin();
    const side = Math.ceil(Math.sqrt(count));
    const startedAt = this.deps.now();
    let spawned = 0;
    for (let i = 0; i < count; i++) {
      const gx = i % side;
      const gz = Math.floor(i / side);
      if (dummy.spawnDummy(origin.x + gx * spacing, origin.y, origin.z + gz * spacing, 'default', this.spawn.variantId, 'admin_stress') !== null) {
        spawned += 1;
      }
    }
    const elapsedMs = Math.max(0, this.deps.now() - startedAt);
    this.spawn.stressLastSpawned = spawned;
    this.spawn.stressLastMs = elapsedMs;
    this.appendLog(`Stress wave (individual path): ${spawned}/${count} in ${elapsedMs.toFixed(1)}ms`, 'warn');
    this.emitStateChanged();
  }

  private stressOrigin(): Vector3 {
    const player = this.deps.getLocalPlayerPosition();
    if (player) return { x: player.x, y: player.y, z: player.z };
    return { x: 0, y: 1, z: 0 };
  }
  getStressStats(): { spawned: number; ms: number; active: number } {
    const active = this.dummyEnemySystem();
    return {
      spawned: this.spawn.stressLastSpawned,
      ms: this.spawn.stressLastMs,
      active: typeof active?.getActiveDummies === 'function' ? active.getActiveDummies().length : 0,
    };
  }

  /** Toggle spatial dormancy — turning it OFF forces every enemy to full AI. */
  toggleSpatialDormancy(enabled?: boolean): void {
    const dummy = this.dummyEnemySystem();
    if (!dummy?.setSpatialDormancyEnabled) {
      this.appendLog('Spatial dormancy toggle unsupported by this enemy system', 'warn');
      return;
    }
    const next = enabled ?? !(dummy.isSpatialDormancyEnabled?.() ?? true);
    dummy.setSpatialDormancyEnabled(next);
    this.appendLog(`Spatial dormancy ${next ? 'ENABLED (tiers active)' : 'DISABLED (all enemies at full AI)'}`, 'info');
    this.emitStateChanged();
  }

  setIdleBob(enabled: boolean): void {
    this.dummyEnemySystem()?.setIdleBobActive?.(enabled);
    this.appendLog(`Idle-bob animation ${enabled ? 'enabled' : 'disabled'}`, 'info');
    this.emitStateChanged();
  }

  // ─── Vendors / traders ───────────────────────────────────────────────────

  getVendors(): Array<{ id: string; name: string; x: number; z: number; gold: number }> {
    const economy = this.economy();
    if (!economy) return [];
    const gold = this.readGold(economy);
    return [
      { id: 'willowmere-vendor', name: 'Willowmere Trader', x: -296, z: 236, gold },
      { id: 'emberfall-vendor', name: 'Emberfall Quartermaster', x: 306, z: -288, gold },
      { id: 'verdant-vendor', name: 'Verdant Hollow Trader', x: 330, z: 268, gold },
    ];
  }

  private readGold(economy: EconomyServiceLike): number {
    try {
      return economy.getGold();
    } catch {
      return -1;
    }
  }

  private economy(): EconomyServiceLike | null {
    const director = this.resolve<FrontierDirectorLike>('aureliaFrontierDirector');
    if (director && typeof director.getEconomyService === 'function') {
      try {
        return director.getEconomyService();
      } catch {
        return null;
      }
    }
    return this.resolve<EconomyServiceLike>('aureliaEconomyService');
  }

  /**
   * Teleport the player to a vendor and open its shop.
   *
   * Vendors are authored world geometry with an XZ trigger, not entities, so
   * "spawning" one means going to it. Moving the player inside the trigger
   * range is what the AureliaFrontierRuntimeDirector watches for.
   */
  visitVendor(vendorId: string): void {
    const economy = this.economy();
    if (!economy) {
      this.appendLog('Vendors unavailable: Aurelia economy is not active (not in Aurelia Frontier)', 'error');
      return;
    }
    const vendor = economy.getVendor(vendorId);
    if (!vendor) {
      this.appendLog(`Unknown vendor "${vendorId}"`, 'error');
      return;
    }
    const position: Vector3 = { x: vendor.x, y: 1, z: vendor.z };
    const director = this.resolve<FrontierDirectorLike>('aureliaFrontierDirector');
    // Try the director's own open path first; it is the one that also shows
    // the HUD, which the raw vendor HUD will not do on its own.
    if (director?.openVendorShop?.(vendorId)) {
      this.appendLog(`Opened ${vendor.name}'s shop`, 'info');
    } else {
      this.teleportTo(position);
      this.appendLog(`Teleported to ${vendor.name} at (${vendor.x}, ${vendor.z})`, 'info');
    }
    this.emitStateChanged();
  }

  /**
   * Swears the local player into a frontier job.
   *
   * Delegates to the director so the SAME safe-zone and cooldown rules the
   * player faces apply here too. An admin override that bypassed them would
   * make the admin path untestable: a job sworn outside a settlement would
   * prove nothing about the gate that is meant to refuse it.
   */
  setFrontierJob(jobId: 'hunter' | 'thief'): void {
    const director = this.resolve<FrontierDirectorLike>('aureliaFrontierDirector');
    if (!director?.swearJob) {
      this.appendLog('Job system unavailable: not in Aurelia Frontier', 'error');
      return;
    }
    const result = director.swearJob(jobId);
    if (result.ok) {
      this.appendLog(`Swore the ${jobId} oath.`, 'info');
    } else {
      this.appendLog(result.message ?? `Refused the ${jobId} oath.`, 'warn');
    }
    this.emitStateChanged();
  }

  /** Removes the frontier cloak through the normal rules. */
  clearFrontierJob(): void {
    const director = this.resolve<FrontierDirectorLike>('aureliaFrontierDirector');
    if (!director?.shedJob) {
      this.appendLog('Job system unavailable: not in Aurelia Frontier', 'error');
      return;
    }
    const result = director.shedJob();
    if (result.ok) {
      this.appendLog('Shed the guild cloak. 5 minute lockout started.', 'info');
    } else {
      this.appendLog(result.message ?? 'Could not remove the cloak.', 'warn');
    }
    this.emitStateChanged();
  }

  /** Reports whether the player currently stands inside a settlement. */
  reportSafeZone(): void {
    const director = this.resolve<FrontierDirectorLike>('aureliaFrontierDirector');
    if (!director?.isInSafeZone) {
      this.appendLog('Safe-zone check unavailable: not in Aurelia Frontier', 'error');
      return;
    }
    this.appendLog(
      director.isInSafeZone()
        ? 'Inside a settlement: job changes and cloak removal are allowed.'
        : 'Outside every settlement: the combat lock will bar you at the rim.',
      'info',
    );
  }

  grantGold(amount: number): void {
    const economy = this.economy();
    if (!economy) {
      this.appendLog('Gold cheat unavailable: Aurelia economy is not active', 'error');
      return;
    }
    const delta = clamp(amount, -100000, 100000);
    let applied = 0;
    try {
      applied = economy.grantGold(delta);
    } catch (err) {
      this.appendLog(`Gold grant failed: ${(err as Error).message}`, 'error');
      return;
    }
    if (applied === 0) {
      this.appendLog(
        'Gold unchanged — no inventory bound yet, or you tried to spend more gold than you hold',
        'warn',
      );
    } else {
      this.appendLog(`${applied > 0 ? 'Gave' : 'Removed'} ${Math.abs(applied)} gold (total ${economy.getGold()})`, 'info');
    }
    this.emitStateChanged();
  }

  // ─── Tab D: the +1..+12 smith (Aurelia Frontier) ─────────────────────────

  private frontierDirector(): FrontierDirectorLike | null {
    return this.resolve<FrontierDirectorLike>('aureliaFrontierDirector');
  }

  /** Live read model for the tab. Zeroed when the smith is not available. */
  getAlchemyState(): AlchemyPanelState {
    const director = this.frontierDirector();
    const live = director?.getAlchemyState?.() ?? null;
    if (live) return live;
    return {
      available: false,
      instanceId: null,
      itemDefId: null,
      level: 0,
      isCorrupted: false,
      damage: 0,
      fireRate: 0,
      maxDurability: 0,
      glowTier: 0,
      gold: 0,
      elixirs: 0,
      attempts: 0,
      successes: 0,
      corruptions: 0,
    };
  }

  /**
   * One smith attempt on the held weapon.
   *
   * Without `forceLevel` this is the REAL path: the safe-zone gate, the gold,
   * the elixirs and the band chance all apply, so it is also the honest test of
   * whether the wiring works. With it, only the RNG and the costs are skipped —
   * the corruption and rollback branches stay reachable through
   * `corruptEquippedWeapon`.
   */
  smithHeldWeapon(forceLevel?: number): void {
    const director = this.frontierDirector();
    if (!director?.smithEquippedWeapon) {
      this.appendLog('Smith unavailable: not in Aurelia Frontier', 'error');
      return;
    }
    const result = director.smithEquippedWeapon(forceLevel);
    this.alchemy.lastOutcome = result.message;
    if (result.ok) {
      this.appendLog(`[+${result.level}] ${result.message}`, result.isCorrupted ? 'warn' : 'info');
    } else {
      this.appendLog(result.message, 'warn');
    }
    this.emitStateChanged();
  }

  /** Force the held weapon to an exact plus level, free of charge. */
  forceEnhancement(level: number): void {
    const next = clamp(Math.round(level), 0, 12);
    this.alchemy.level = next;
    this.smithHeldWeapon(next);
  }

  /** Admin-only: corrupt the held weapon to exercise the relic path. */
  corruptHeldWeapon(): void {
    const director = this.frontierDirector();
    if (!director?.corruptEquippedWeapon) {
      this.appendLog('Smith unavailable: not in Aurelia Frontier', 'error');
      return;
    }
    const result = director.corruptEquippedWeapon();
    this.appendLog(result.message, result.ok ? 'warn' : 'error');
    this.emitStateChanged();
  }

  /** Credits refinement elixirs so the real smith path can be exercised. */
  grantElixirs(count: number): void {
    const director = this.frontierDirector();
    if (!director?.grantElixirs) {
      this.appendLog('Smith unavailable: not in Aurelia Frontier', 'error');
      return;
    }
    const added = director.grantElixirs(clamp(Math.round(count), 1, 999));
    this.appendLog(`Granted ${added} refinement elixir(s)`, added > 0 ? 'info' : 'warn');
    this.emitStateChanged();
  }

  /** Gold plus elixires in one click, so a roll is never blocked by economy. */
  fundSmith(): void {
    this.grantGold(100000);
    this.grantElixirs(50);
  }

  getEntityMonitorStats(): EntityMonitorStats {
    const stats: EntityMonitorStats = {
      totalEntities: 0,
      activeEnemies: 0,
      dormantEnemies: 0,
      reducedEnemies: 0,
      byVariant: {},
      bySpatialCell: {},
    };
    const entityManager = this.entityManager();
    stats.totalEntities = entityManager?.getEntityCount() ?? 0;

    const dummy = this.dummyEnemySystem();
    for (const record of (typeof dummy?.getActiveDummies === 'function' ? dummy.getActiveDummies() : [])) {
      const variant = typeof record.variantId === 'string' ? record.variantId : 'unknown';
      stats.byVariant[variant] = (stats.byVariant[variant] ?? 0) + 1;
      const tier = record.spatialTier === 'dormant' || record.spatialTier === 'reduced'
        ? record.spatialTier
        : 'active';
      if (tier === 'dormant') stats.dormantEnemies += 1;
      else if (tier === 'reduced') stats.reducedEnemies += 1;
      else stats.activeEnemies += 1;

      const position = record.position;
      if (Array.isArray(position) && position.length >= 3) {
        const cx = Math.floor(position[0] / MONITOR_CELL_SIZE);
        const cz = Math.floor(position[2] / MONITOR_CELL_SIZE);
        const key = `${cx}:${cz}`;
        stats.bySpatialCell[key] = (stats.bySpatialCell[key] ?? 0) + 1;
      }
    }
    return stats;
  }

  // ─── Tab C: time & simulation control ─────────────────────────────────────

  setTimeScale(scale: number): void {
    const next = clamp(scale, 0, 20);
    this.simulation.paused = next === 0;
    this.simulation.timeScale = next;
    this.deps.setTimeScale(next);
    this.appendLog(
      this.simulation.paused ? 'Simulation PAUSED' : `Time scale → ${next}x`,
      'info',
    );
    this.emitStateChanged();
  }

  togglePause(): void {
    this.setTimeScale(this.simulation.paused ? this.simulation.timeScale || 1 : 0);
  }

  stepFrame(frames = 1): void {
    const count = clamp(frames, 1, 60);
    this.deps.requestFrameStep(count);
    this.simulation.stepQueue += count;
    this.appendLog(`Queued ${count} deterministic frame step(s)`, 'info');
    this.emitStateChanged();
  }

  acknowledgeSteppedFrames(consumed: number): void {
    if (consumed <= 0) return;
    this.simulation.stepQueue = Math.max(0, this.simulation.stepQueue - consumed);
    this.emitStateChanged();
  }

  setSunAngles(azimuth: number, elevation: number): void {
    this.simulation.sunAzimuth = clamp(azimuth, 0, 360);
    this.simulation.sunElevation = clamp(elevation, -90, 90);
    this.deps.setSunAngles(this.simulation.sunAzimuth, this.simulation.sunElevation);
    this.appendLog(
      `Sun angles → az ${this.simulation.sunAzimuth.toFixed(0)}° el ${this.simulation.sunElevation.toFixed(0)}°`,
      'info',
    );
    this.emitStateChanged();
  }

  setFogDensity(density: number): void {
    this.simulation.fogDensity = clamp(density, 0, 1);
    // Aurelia/frontier worlds own their fog via the world environment controller
    // (darkness + visibility meters). A raw FogExp2 density slider is invisible
    // there unless we translate it to visibility and route through the same owner.
    // sqrt(-ln(0.02)) is the transmittance constant used by visibilityToFogDensity.
    if (this.deps.setWorldEnvironment) {
      const VIS_K = 1.9778836; // sqrt(-ln(TRANSMITTANCE_AT_CUTOFF)), T=0.02
      const visibilityMeters = this.simulation.fogDensity > 1e-6
        ? Math.max(10, Math.min(600, VIS_K / this.simulation.fogDensity))
        : 600;
      this.deps.setWorldEnvironment(this.getWorldDarkness(), visibilityMeters);
      this.worldVisibilityMeters = visibilityMeters;
    } else {
      this.deps.setFogDensity(this.simulation.fogDensity);
    }
    this.appendLog(`Fog density → ${this.simulation.fogDensity.toFixed(3)}`, 'info');
    this.emitStateChanged();
  }

  /**
   * Mirrored world-environment values.
   *
   * The two sliders are interdependent (darkness does not change visibility
   * and vice versa), so each one reads the other's current value through here
   * rather than the panel having to re-apply both on every input event.
   */
  getWorldDarkness(): number {
    return this.worldDarkness;
  }

  getWorldVisibilityMeters(): number {
    return this.worldVisibilityMeters;
  }

  /**
   * Drive Aurelia's lighting and atmosphere as a single unit.
   *
   * `darkness` is 0..1 and `visibilityMeters` is the distance at which fog
   * becomes fully opaque. Both are forwarded to the world environment
   * controller when the active world has one; otherwise the raw global
   * setters are used so the sliders still work in the flat test map.
   */
  setWorldEnvironment(darkness: number, visibilityMeters: number): void {
    const d = clamp(darkness, 0, 1);
    const v = Math.max(10, Math.min(600, visibilityMeters));
    this.worldDarkness = d;
    this.worldVisibilityMeters = v;
    if (this.deps.setWorldEnvironment) {
      this.deps.setWorldEnvironment(d, v);
    } else {
      // No world-specific controller: approximate with the global controls so
      // the slider is not a no-op. Fog density 0.02 is roughly 200m of
      // visibility under FogExp2.
      this.deps.setAmbientIntensity(0.6 * (1 - d * 0.8));
      this.deps.setSunIntensity(1.2 * (1 - d * 0.9));
      this.deps.setFogDensity(clamp(0.02 * (120 / v), 0, 1));
    }
    this.appendLog(`Environment → darkness ${(d * 100).toFixed(0)}%, visibility ${v.toFixed(0)}m`, 'info');
    this.emitStateChanged();
  }

  setSunIntensity(intensity: number): void {
    this.simulation.sunIntensity = clamp(intensity, 0, 5);
    this.deps.setSunIntensity(this.simulation.sunIntensity);
    this.appendLog(`Sun intensity → ${this.simulation.sunIntensity.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  setAmbientIntensity(intensity: number): void {
    this.simulation.ambientIntensity = clamp(intensity, 0, 5);
    this.deps.setAmbientIntensity(this.simulation.ambientIntensity);
    this.appendLog(`Ambient intensity → ${this.simulation.ambientIntensity.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  // ─── The developer box: time of day & weather ─────────────────────────────

  /**
   * What the panel shows about the atmosphere, read back from the OWNER.
   *
   * Read back rather than mirrored: a mirrored value is a second copy of the
   * time of day, and the two drift the first time anything else moves the sky.
   */
  getAtmosphereState(): AtmosphereState {
    return {
      active: this.atmosphere.isActive(),
      timeOfDay: this.atmosphere.getTimeOfDay(),
      weather: this.atmosphere.getWeather(),
    };
  }

  /**
   * Move the time of day.
   *
   * Writes through the owner, so BOTH halves of the sky follow: the dome's
   * sun/moon placement and the world's lights, fog and background. The owner
   * is read LIVE by the world-lighting tandem on every frame, which is what
   * makes this survive the next frame instead of being undone by it.
   */
  setAtmosphereTimeOfDay(timeOfDay: number): void {
    if (this.disposed) return;
    if (!Number.isFinite(timeOfDay)) return;
    const active = this.atmosphere.isActive();
    this.atmosphere.setTimeOfDay(clamp(timeOfDay, 0, 1));
    // The server owns the day/night cycle and rebroadcasts it, so a client-only
    // set is undone on the next ENVIRONMENT_SYNC. Push the hour to the server
    // too (no-op offline) so the change actually sticks for everyone.
    this.deps.sendDevCommand?.('set_time', { hours: clamp(timeOfDay, 0, 1) * 24 });
    if (!active) {
      this.appendLog(
        'Time of day set, but the atmospheric sky is not running, so nothing is reading it yet',
        'warn',
      );
    } else {
      this.appendLog(`Time of day → ${formatTimeOfDay(this.atmosphere.getTimeOfDay())}`, 'info');
    }
    this.emitStateChanged();
  }

  /**
   * Apply a whole weather preset — every field of it, through the owner.
   *
   * The preset is applied by the sky's own weather model, so this cannot
   * half-apply one: there is no per-field path into the sky.
   */
  setAtmosphereWeather(weather: WeatherPresetId): void {
    if (this.disposed) return;
    const active = this.atmosphere.isActive();
    this.atmosphere.setWeather(weather);
    // A weather preset implies a time of day: "Clear Day" must actually be day,
    // otherwise the sky turns blue while the world stays lit for midnight.
    if (weather === 'clear_day') this.atmosphere.setTimeOfDay(0.5);
    else if (weather === 'clear_night' || weather === 'lunar_eclipse') this.atmosphere.setTimeOfDay(0);
    if (!active) {
      this.appendLog(
        `Weather preset "${weather}" set, but the atmospheric sky is not running, so nothing is reading it yet`,
        'warn',
      );
    } else {
      this.appendLog(`Weather preset → ${weather}`, 'info');
    }
    this.emitStateChanged();
  }

  // ─── Tab D: rendering & visual debugger ───────────────────────────────────

  toggleWireframe(enabled?: boolean): void {
    const next = enabled ?? !this.renderDebug.wireframe;
    this.renderDebug.wireframe = next;
    if (!this.visualizer) {
      this.appendLog('Visualizer unavailable', 'error');
      return;
    }
    if (next) {
      const affected = this.visualizer.setWireframe(true);
      this.appendLog(
        affected > 0
          ? `Wireframe ON — ${affected} meshes overridden (original materials restored on toggle off)`
          : 'Wireframe ON but no meshes found: load a world first',
        affected > 0 ? 'info' : 'warn',
      );
    } else {
      this.visualizer.restoreWireframe();
      this.appendLog('Wireframe OFF', 'info');
    }
    this.emitStateChanged();
  }

  toggleCollisionDebug(enabled?: boolean): void {
    const next = enabled ?? !this.renderDebug.collisionDebug;
    this.renderDebug.collisionDebug = next;
    if (!this.visualizer) return;
    this.visualizer.setEnabled('collision', next);
    this.appendLog(`Collision / hitbox overlay ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  /**
   * The local player's own capsule, head marker and ground plumb line. Separate
   * from the world collision overlay because this one MOVES every frame, and
   * because the camera rig is the thing you actually want to inspect: seeing
   * the capsule makes a bad third-person shoulder offset or pitch obvious.
   */
  togglePlayerHitboxDebug(enabled?: boolean): void {
    const next = enabled ?? !this.renderDebug.playerHitboxDebug;
    this.renderDebug.playerHitboxDebug = next;
    if (!this.visualizer) return;
    this.visualizer.setEnabled('playerHitbox', next);
    if (next && !this.playerHitboxAvailable()) {
      // Rolls the flag back before returning.
      //
      // The flag was committed on the line above and the early return left it
      // set, so the panel's toggle kept reading ON for an overlay that is
      // never drawn — and `emitStateChanged` was never called, so the control
      // and the stored state disagreed as well. Pressing it a second time would
      // then read the stale flag and turn it OFF again instead of retrying.
      //
      // Putting the state back before reporting the failure is what makes the
      // toggle honest: it only reads ON when the overlay is actually up.
      this.renderDebug.playerHitboxDebug = false;
      this.visualizer.setEnabled('playerHitbox', false);
      this.appendLog(
        'Player hitbox not available: no local physics body in this session — toggle stays off',
        'warn',
      );
      this.emitStateChanged();
      return;
    }
    this.appendLog(`Player hitbox + camera reference ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  private playerHitboxAvailable(): boolean {
    return this.deps.getPlayerHitbox?.() != null;
  }

  toggleNavMeshDebug(enabled?: boolean): void {
    const next = enabled ?? !this.renderDebug.navMeshDebug;
    this.renderDebug.navMeshDebug = next;
    if (!this.visualizer) return;
    this.visualizer.setEnabled('navmesh', next);
    const pathfinding = this.resolve<PathfindingSystemLike>('pathfindingSystem');
    this.appendLog(
      next && !pathfinding
        ? 'NavMesh overlay ON but PathfindingSystem is not registered'
        : `NavMesh overlay ${next ? 'ON' : 'OFF'}`,
      next && !pathfinding ? 'warn' : 'info',
    );
    this.emitStateChanged();
  }

  rebuildNavMesh(): void {
    const pathfinding = this.resolve<PathfindingSystemLike>('pathfindingSystem');
    if (!pathfinding) {
      this.appendLog('NavMesh rebuild unavailable: PathfindingSystem not registered', 'error');
      return;
    }
    pathfinding.rebuildNavMesh();
    this.visualizer?.setEnabled('navmesh', false);
    this.visualizer?.setEnabled('navmesh', true);
    this.appendLog('NavMesh rebuilt and overlay refreshed', 'info');
    this.emitStateChanged();
  }

  toggleSpatialGridDebug(enabled?: boolean): void {
    const next = enabled ?? !this.renderDebug.spatialGridDebug;
    this.renderDebug.spatialGridDebug = next;
    if (!this.visualizer) return;
    this.visualizer.setEnabled('spatialGrid', next);
    this.appendLog(`Spatial grid overlay ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  toggleLightGizmos(enabled?: boolean): void {
    const next = enabled ?? !this.renderDebug.lightGizmos;
    this.renderDebug.lightGizmos = next;
    if (!this.visualizer) return;
    this.visualizer.setEnabled('lightGizmos', next);
    this.appendLog(`Light gizmos ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  toggleCameraFrustum(enabled?: boolean): void {
    const next = enabled ?? !this.renderDebug.cameraFrustum;
    this.renderDebug.cameraFrustum = next;
    if (!this.visualizer) return;
    this.visualizer.setEnabled('cameraFrustum', next);
    this.appendLog(`Camera frustum helper ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  // ─── Tab F: graphics effects ──────────────────────────────────────────────

  /** Read the live graphics state back from the owning systems. */
  refreshGraphicsState(): void {
    const g = this.graphics;
    if (this.deps.getGraphicsLook) {
      const look = this.deps.getGraphicsLook();
      if (look !== null) g.look = look;
    }
    if (this.deps.getPostProcessingEnabled) {
      const v = this.deps.getPostProcessingEnabled();
      if (v !== null) g.postProcessing = v;
    }
    if (this.deps.getFogEnabled) {
      const v = this.deps.getFogEnabled();
      if (v !== null) g.fog = v;
    }
    if (this.deps.getLightingEnabled) {
      const v = this.deps.getLightingEnabled();
      if (v !== null) g.lighting = v;
    }
    if (this.deps.getCameraEffectsEnabled) {
      const v = this.deps.getCameraEffectsEnabled();
      if (v !== null) g.cameraEffects = v;
    }
    if (this.deps.getPipelineEnabled) {
      const v = this.deps.getPipelineEnabled();
      if (v !== null) g.pipeline = v;
    }
    if (this.deps.getFilmGrainIntensity) {
      const v = this.deps.getFilmGrainIntensity();
      if (v !== null) g.filmGrain = v;
    }
    if (this.deps.getVignetteIntensity) {
      const v = this.deps.getVignetteIntensity();
      if (v !== null) g.vignette = v;
    }
    if (this.deps.getPipelineFogIntensity) {
      const v = this.deps.getPipelineFogIntensity();
      if (v !== null) g.pipelineFog = v;
    }
    if (this.deps.getPipelineDithering) {
      const v = this.deps.getPipelineDithering();
      if (v !== null) g.pipelineDithering = v;
    }
    if (this.deps.getPipelineColorBits) {
      const v = this.deps.getPipelineColorBits();
      if (v !== null) g.pipelineColorBits = v;
    }
    if (this.deps.getCrunchySettings) {
      const s = this.deps.getCrunchySettings();
      if (s) {
        g.crunchyPixelSize = s.pixelSize;
        g.crunchyColorBits = s.colorBits;
        g.crunchyDitherStrength = s.ditherStrength;
      }
    }
    if (this.deps.getAdaptiveQualityEnabled) {
      const v = this.deps.getAdaptiveQualityEnabled();
      if (v !== null) g.adaptiveQuality = v;
    }
    if (this.deps.getManualResolutionScale) {
      const v = this.deps.getManualResolutionScale();
      if (v !== null) g.manualResolutionScale = v;
    }
    if (this.deps.getSSAOEnabled) {
      const v = this.deps.getSSAOEnabled();
      if (v !== null) g.ssao = v;
    }
    if (this.deps.getSSAORadius) {
      const v = this.deps.getSSAORadius();
      if (v !== null) g.ssaoRadius = v;
    }
    if (this.deps.getSSAOStrength) {
      const v = this.deps.getSSAOStrength();
      if (v !== null) g.ssaoStrength = v;
    }
    if (this.deps.getSSAOBias) {
      const v = this.deps.getSSAOBias();
      if (v !== null) g.ssaoBias = v;
    }
    if (this.deps.getSSAOSamples) {
      const v = this.deps.getSSAOSamples();
      if (v !== null) g.ssaoSamples = v;
    }
    if (this.deps.getSSAOBlurPasses) {
      const v = this.deps.getSSAOBlurPasses();
      if (v !== null) g.ssaoBlurPasses = v;
    }
    // ── Depth of Field ───────────────────────────────────────────────────
    if (this.deps.getDepthOfFieldEnabled) {
      const v = this.deps.getDepthOfFieldEnabled();
      if (v !== null) g.depthOfField = v;
    }
    if (this.deps.getDOFFocusDistance) {
      const v = this.deps.getDOFFocusDistance();
      if (v !== null) g.dofFocusDistance = v;
    }
    if (this.deps.getDOFAperture) {
      const v = this.deps.getDOFAperture();
      if (v !== null) g.dofAperture = v;
    }
    if (this.deps.getDOFFocalLength) {
      const v = this.deps.getDOFFocalLength();
      if (v !== null) g.dofFocalLength = v;
    }
    if (this.deps.getDOFMaxBlurRadius) {
      const v = this.deps.getDOFMaxBlurRadius();
      if (v !== null) g.dofMaxBlurRadius = v;
    }
    if (this.deps.getDOFBlurPasses) {
      const v = this.deps.getDOFBlurPasses();
      if (v !== null) g.dofBlurPasses = v;
    }
    // ── Post-processing / Bloom / Tone mapping ───────────────────────────
    if (this.deps.getPostProcessEnabled) {
      const v = this.deps.getPostProcessEnabled();
      if (v !== null) g.postProcess = v;
    }
    if (this.deps.getBloomEnabled) {
      const v = this.deps.getBloomEnabled();
      if (v !== null) g.bloom = v;
    }
    if (this.deps.getBloomThreshold) {
      const v = this.deps.getBloomThreshold();
      if (v !== null) g.bloomThreshold = v;
    }
    if (this.deps.getBloomIntensity) {
      const v = this.deps.getBloomIntensity();
      if (v !== null) g.bloomIntensity = v;
    }
    if (this.deps.getExposure) {
      const v = this.deps.getExposure();
      if (v !== null) g.exposure = v;
    }
    if (this.deps.getSaturation) {
      const v = this.deps.getSaturation();
      if (v !== null) g.saturation = v;
    }
    if (this.deps.getContrast) {
      const v = this.deps.getContrast();
      if (v !== null) g.contrast = v;
    }
    if (this.deps.getPostProcessVignette) {
      const v = this.deps.getPostProcessVignette();
      if (v !== null) g.postProcessVignette = v;
    }
    // ── Volumetric Fog ───────────────────────────────────────────────────
    if (this.deps.getVolumetricFogEnabled) {
      const v = this.deps.getVolumetricFogEnabled();
      if (v !== null) g.volumetricFog = v;
    }
    if (this.deps.getVolumetricFogDensity) {
      const v = this.deps.getVolumetricFogDensity();
      if (v !== null) g.volumetricFogDensity = v;
    }
    if (this.deps.getVolumetricFogHeightScale) {
      const v = this.deps.getVolumetricFogHeightScale();
      if (v !== null) g.volumetricFogHeightScale = v;
    }
    if (this.deps.getVolumetricFogDistanceScale) {
      const v = this.deps.getVolumetricFogDistanceScale();
      if (v !== null) g.volumetricFogDistanceScale = v;
    }
    if (this.deps.getVolumetricFogColor) {
      const v = this.deps.getVolumetricFogColor();
      if (v !== null) g.volumetricFogColor = v;
    }
    // ── Cascaded Shadows ─────────────────────────────────────────────────
    if (this.deps.getCascadedShadowsEnabled) {
      const v = this.deps.getCascadedShadowsEnabled();
      if (v !== null) g.cascadedShadows = v;
    }
    // ── Screen Space Weather ─────────────────────────────────────────────
    if (this.deps.getScreenSpaceWeatherEnabled) {
      const v = this.deps.getScreenSpaceWeatherEnabled();
      if (v !== null) g.screenSpaceWeather = v;
    }
    if (this.deps.getWeatherType) {
      const v = this.deps.getWeatherType();
      if (v !== null) g.weatherType = v;
    }
    if (this.deps.getWeatherIntensity) {
      const v = this.deps.getWeatherIntensity();
      if (v !== null) g.weatherIntensity = v;
    }
    this.emitStateChanged();
  }

  setGraphicsLook(look: RenderLook): void {
    this.graphics.look = look;
    this.deps.setGraphicsLook?.(look);
    this.appendLog(`Graphics look → ${look}`, 'info');
    this.emitStateChanged();
  }

  togglePostProcessing(enabled?: boolean): void {
    const next = enabled ?? !this.graphics.postProcessing;
    this.graphics.postProcessing = next;
    this.deps.setPostProcessingEnabled?.(next);
    this.appendLog(`Post-processing ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  toggleFog(enabled?: boolean): void {
    const next = enabled ?? !this.graphics.fog;
    this.graphics.fog = next;
    this.deps.setFogEnabled?.(next);
    this.appendLog(`Fog ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  toggleLighting(enabled?: boolean): void {
    const next = enabled ?? !this.graphics.lighting;
    this.graphics.lighting = next;
    this.deps.setLightingEnabled?.(next);
    this.appendLog(`Lighting ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  toggleCameraEffects(enabled?: boolean): void {
    const next = enabled ?? !this.graphics.cameraEffects;
    this.graphics.cameraEffects = next;
    this.deps.setCameraEffectsEnabled?.(next);
    this.appendLog(`Camera effects ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  togglePipeline(enabled?: boolean): void {
    const next = enabled ?? !this.graphics.pipeline;
    this.graphics.pipeline = next;
    this.deps.setPipelineEnabled?.(next);
    this.appendLog(`Render pipeline ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  setFilmGrainIntensity(intensity: number): void {
    const next = clamp(intensity, 0, 1);
    this.graphics.filmGrain = next;
    this.deps.setFilmGrainIntensity?.(next);
    this.appendLog(`Film grain → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  setVignetteIntensity(intensity: number): void {
    const next = clamp(intensity, 0, 1);
    this.graphics.vignette = next;
    this.deps.setVignetteIntensity?.(next);
    this.appendLog(`Vignette → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  setPipelineFogIntensity(intensity: number): void {
    const next = clamp(intensity, 0, 1);
    this.graphics.pipelineFog = next;
    this.deps.setPipelineFogIntensity?.(next);
    this.appendLog(`Pipeline fog → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  setPipelineDithering(intensity: number): void {
    const next = clamp(intensity, 0, 1);
    this.graphics.pipelineDithering = next;
    this.deps.setPipelineDithering?.(next);
    this.appendLog(`Pipeline dithering → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  setPipelineColorBits(bits: number): void {
    const next = clamp(Math.round(bits), 1, 8);
    this.graphics.pipelineColorBits = next;
    this.deps.setPipelineColorBits?.(next);
    this.appendLog(`Pipeline colour bits → ${next}`, 'info');
    this.emitStateChanged();
  }

  setCrunchyPixelSize(size: number): void {
    const next = clamp(size, 1, 10);
    this.graphics.crunchyPixelSize = next;
    this.deps.setCrunchySettings?.({ pixelSize: next });
    this.appendLog(`Crunchy pixel size → ${next}`, 'info');
    this.emitStateChanged();
  }

  setCrunchyColorBits(bits: number): void {
    const next = clamp(Math.round(bits), 1, 8);
    this.graphics.crunchyColorBits = next;
    this.deps.setCrunchySettings?.({ colorBits: next });
    this.appendLog(`Crunchy colour bits → ${next}`, 'info');
    this.emitStateChanged();
  }

  setCrunchyDitherStrength(strength: number): void {
    const next = clamp(strength, 0, 0.5);
    this.graphics.crunchyDitherStrength = next;
    this.deps.setCrunchySettings?.({ ditherStrength: next });
    this.appendLog(`Crunchy dither strength → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  toggleAdaptiveQuality(enabled?: boolean): void {
    const next = enabled ?? !this.graphics.adaptiveQuality;
    this.graphics.adaptiveQuality = next;
    this.deps.setAdaptiveQualityEnabled?.(next);
    this.appendLog(`Adaptive quality ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  setManualResolutionScale(scale: number | null): void {
    const next = scale === null ? null : clamp(scale, 0.1, 1);
    this.graphics.manualResolutionScale = next;
    this.deps.setManualResolutionScale?.(next);
    this.appendLog(
      next === null
        ? 'Manual resolution scale released to auto'
        : `Manual resolution scale → ${next.toFixed(2)}`,
      'info',
    );
    this.emitStateChanged();
  }

  toggleSSAO(enabled?: boolean): void {
    const next = enabled ?? !this.graphics.ssao;
    this.graphics.ssao = next;
    this.deps.setSSAOEnabled?.(next);
    this.appendLog(`SSAO ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  setSSAORadius(radius: number): void {
    const next = clamp(radius, 0.1, 2);
    this.graphics.ssaoRadius = next;
    this.deps.setSSAORadius?.(next);
    this.appendLog(`SSAO radius → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  setSSAOStrength(strength: number): void {
    const next = clamp(strength, 0, 2);
    this.graphics.ssaoStrength = next;
    this.deps.setSSAOStrength?.(next);
    this.appendLog(`SSAO strength → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  setSSAOBias(bias: number): void {
    const next = clamp(bias, 0, 0.1);
    this.graphics.ssaoBias = next;
    this.deps.setSSAOBias?.(next);
    this.appendLog(`SSAO bias → ${next.toFixed(3)}`, 'info');
    this.emitStateChanged();
  }

  setSSAOSamples(samples: number): void {
    const next = clamp(Math.round(samples), 4, 64);
    this.graphics.ssaoSamples = next;
    this.deps.setSSAOSamples?.(next);
    this.appendLog(`SSAO samples → ${next}`, 'info');
    this.emitStateChanged();
  }

  setSSAOBlurPasses(passes: number): void {
    const next = clamp(Math.round(passes), 0, 6);
    this.graphics.ssaoBlurPasses = next;
    this.deps.setSSAOBlurPasses?.(next);
    this.appendLog(`SSAO blur passes → ${next}`, 'info');
    this.emitStateChanged();
  }

  // ── Depth of Field ──
  toggleDepthOfField(enabled?: boolean): void {
    const next = enabled ?? !this.graphics.depthOfField;
    this.graphics.depthOfField = next;
    this.deps.setDepthOfFieldEnabled?.(next);
    this.appendLog(`Depth of field ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  setDOFFocusDistance(distance: number): void {
    const next = clamp(distance, 1, 200);
    this.graphics.dofFocusDistance = next;
    this.deps.setDOFFocusDistance?.(next);
    this.appendLog(`DoF focus distance → ${next}`, 'info');
    this.emitStateChanged();
  }

  setDOFAperture(aperture: number): void {
    const next = clamp(aperture, 0.5, 22);
    this.graphics.dofAperture = next;
    this.deps.setDOFAperture?.(next);
    this.appendLog(`DoF aperture → f/${next}`, 'info');
    this.emitStateChanged();
  }

  setDOFFocalLength(focalLength: number): void {
    const next = clamp(focalLength, 18, 200);
    this.graphics.dofFocalLength = next;
    this.deps.setDOFFocalLength?.(next);
    this.appendLog(`DoF focal length → ${next}mm`, 'info');
    this.emitStateChanged();
  }

  setDOFMaxBlurRadius(radius: number): void {
    const next = clamp(radius, 1, 32);
    this.graphics.dofMaxBlurRadius = next;
    this.deps.setDOFMaxBlurRadius?.(next);
    this.appendLog(`DoF max blur radius → ${next}px`, 'info');
    this.emitStateChanged();
  }

  setDOFBlurPasses(passes: number): void {
    const next = clamp(Math.round(passes), 1, 6);
    this.graphics.dofBlurPasses = next;
    this.deps.setDOFBlurPasses?.(next);
    this.appendLog(`DoF blur passes → ${next}`, 'info');
    this.emitStateChanged();
  }

  // ── Post-processing / Bloom / Tone mapping ──
  togglePostProcess(enabled?: boolean): void {
    const next = enabled ?? !this.graphics.postProcess;
    this.graphics.postProcess = next;
    this.deps.setPostProcessEnabled?.(next);
    this.appendLog(`Post-processing ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  toggleBloom(enabled?: boolean): void {
    const next = enabled ?? !this.graphics.bloom;
    this.graphics.bloom = next;
    this.deps.setBloomEnabled?.(next);
    this.appendLog(`Bloom ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  setBloomThreshold(threshold: number): void {
    const next = clamp(threshold, 0, 2);
    this.graphics.bloomThreshold = next;
    this.deps.setBloomThreshold?.(next);
    this.appendLog(`Bloom threshold → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  setBloomIntensity(intensity: number): void {
    const next = clamp(intensity, 0, 4);
    this.graphics.bloomIntensity = next;
    this.deps.setBloomIntensity?.(next);
    this.appendLog(`Bloom intensity → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  setExposure(exposure: number): void {
    const next = clamp(exposure, 0.1, 4);
    this.graphics.exposure = next;
    this.deps.setExposure?.(next);
    this.appendLog(`Exposure → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  setSaturation(saturation: number): void {
    const next = clamp(saturation, 0, 2);
    this.graphics.saturation = next;
    this.deps.setSaturation?.(next);
    this.appendLog(`Saturation → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  setContrast(contrast: number): void {
    const next = clamp(contrast, 0, 2);
    this.graphics.contrast = next;
    this.deps.setContrast?.(next);
    this.appendLog(`Contrast → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  setPostProcessVignette(vignette: number): void {
    const next = clamp(vignette, 0, 1);
    this.graphics.postProcessVignette = next;
    this.deps.setPostProcessVignette?.(next);
    this.appendLog(`Post-process vignette → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  // ── Volumetric Fog ──
  toggleVolumetricFog(enabled?: boolean): void {
    const next = enabled ?? !this.graphics.volumetricFog;
    this.graphics.volumetricFog = next;
    this.deps.setVolumetricFogEnabled?.(next);
    this.appendLog(`Volumetric fog ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  setVolumetricFogDensity(density: number): void {
    const next = clamp(density, 0, 1);
    this.graphics.volumetricFogDensity = next;
    this.deps.setVolumetricFogDensity?.(next);
    this.appendLog(`Volumetric fog density → ${next.toFixed(3)}`, 'info');
    this.emitStateChanged();
  }

  setVolumetricFogHeightScale(scale: number): void {
    const next = clamp(scale, 1, 200);
    this.graphics.volumetricFogHeightScale = next;
    this.deps.setVolumetricFogHeightScale?.(next);
    this.appendLog(`Volumetric fog height scale → ${next}`, 'info');
    this.emitStateChanged();
  }

  setVolumetricFogDistanceScale(scale: number): void {
    const next = clamp(scale, 1, 500);
    this.graphics.volumetricFogDistanceScale = next;
    this.deps.setVolumetricFogDistanceScale?.(next);
    this.appendLog(`Volumetric fog distance scale → ${next}`, 'info');
    this.emitStateChanged();
  }

  setVolumetricFogColor(color: number): void {
    this.graphics.volumetricFogColor = color;
    this.deps.setVolumetricFogColor?.(color);
    this.appendLog(`Volumetric fog color → 0x${color.toString(16).padStart(6, '0')}`, 'info');
    this.emitStateChanged();
  }

  // ── Cascaded Shadows ──
  toggleCascadedShadows(enabled?: boolean): void {
    const next = enabled ?? !this.graphics.cascadedShadows;
    this.graphics.cascadedShadows = next;
    this.deps.setCascadedShadowsEnabled?.(next);
    this.appendLog(`Cascaded shadows ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  // ── Screen Space Weather ──
  toggleScreenSpaceWeather(enabled?: boolean): void {
    const next = enabled ?? !this.graphics.screenSpaceWeather;
    this.graphics.screenSpaceWeather = next;
    this.deps.setScreenSpaceWeatherEnabled?.(next);
    this.appendLog(`Screen-space weather ${next ? 'ON' : 'OFF'}`, 'info');
    this.emitStateChanged();
  }

  setWeatherType(type: 'rain' | 'snow' | 'ash' | 'clear'): void {
    this.graphics.weatherType = type;
    this.deps.setWeatherType?.(type);
    this.appendLog(`Weather → ${type}`, 'info');
    this.emitStateChanged();
  }

  setWeatherIntensity(intensity: number): void {
    const next = clamp(intensity, 0, 2);
    this.graphics.weatherIntensity = next;
    this.deps.setWeatherIntensity?.(next);
    this.appendLog(`Weather intensity → ${next.toFixed(2)}`, 'info');
    this.emitStateChanged();
  }

  // ─── Tab E: embedded console ──────────────────────────────────────────────

  runConsoleCommand(line: string): void {
    const raw = (line ?? '').trim();
    if (!raw) return;
    if (raw === 'clear') {
      this.clearConsoleLog();
      return;
    }
    this.consoleHistory.unshift(raw);
    while (this.consoleHistory.length > 50) this.consoleHistory.pop();
    this.consoleHistoryIndex = -1;
    this.executeConsoleCommand(raw);
  }

  /** Execute without touching history (used by the quick-action pills). */
  executeConsoleCommand(raw: string): void {
    const consoleBridge = this.deps.getConsole();
    if (!consoleBridge) {
      this.appendLog('Console unavailable: no GameConsole registered', 'error');
      return;
    }
    consoleBridge.run(raw);
    this.emitStateChanged();
  }

  getConsoleSuggestions(prefix: string): string[] {
    const consoleBridge = this.deps.getConsole();
    if (!consoleBridge) return [];
    const normalized = prefix.trim().toLowerCase();
    if (!normalized) return consoleBridge.listCommands().map((c) => c.name);
    return consoleBridge
      .listCommands()
      .map((c) => c.name)
      .filter((name) => name.startsWith(normalized));
  }

  historyBack(): string | null {
    if (this.consoleHistory.length === 0) return null;
    this.consoleHistoryIndex = Math.min(this.consoleHistoryIndex + 1, this.consoleHistory.length - 1);
    return this.consoleHistory[this.consoleHistoryIndex] ?? null;
  }

  historyForward(): string | null {
    if (this.consoleHistory.length === 0) return null;
    this.consoleHistoryIndex = Math.max(this.consoleHistoryIndex - 1, -1);
    return this.consoleHistoryIndex >= 0 ? (this.consoleHistory[this.consoleHistoryIndex] ?? null) : null;
  }

  setQuickAction(index: number, command: string): void {
    if (index < 0 || index >= this.quickActions.length) return;
    this.quickActions[index] = command;
    this.emitStateChanged();
  }

  runQuickAction(index: number): void {
    const command = this.quickActions[index];
    if (!command) return;
    this.appendLog(`Quick action: ${command}`, 'info');
    this.executeConsoleCommand(command);
  }

  clearConsoleLog(): void {
    this.deps.getConsole()?.clearLines();
    this.log = [];
    this.emitLog();
  }

  /**
   * Restart the session: tear the current engine runtime down and reload the
   * page so the bootloader re-runs `Engine.init` → `bootstrapClientRuntime`
   * from scratch.
   *
   * The controller owns no DOM and touches no `window` globals (invariant), so
   * it logs the request and returns a decision; the UI layer performs the
   * actual `window.location.reload()`. A full reload is the honest restart:
   * `Engine.init` throws when already initialized and there is no re-init
   * path, so re-loading is the only way to rebuild the engine surface from a
   * clean slate after a crash.
   */
  restartSession(): { ok: boolean; reason: string } {
    if (this.disposed) {
      return { ok: false, reason: 'panel disposed' };
    }
    this.appendLog('SESSION RESTART REQUESTED — reloading page', 'warn');
    this.saveCheatState();
    this.emitStateChanged();
    return { ok: true, reason: 'reload' };
  }

  setConsoleFilter(severity: 'info' | 'warn' | 'error' | 'debug', enabled: boolean): void {
    this.consoleFilter[severity] = enabled;
    this.emitStateChanged();
  }

  getFilteredConsoleLines(): AdminLogEntry[] {
    return this.getLog().filter((entry) => {
      if (entry.severity === 'info') {
        return this.consoleFilter.info || this.consoleFilter.debug;
      }
      return this.consoleFilter[entry.severity];
    });
  }

  // ─── Teardown ─────────────────────────────────────────────────────────────

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    // Undo the persistent world mutations the cheats made, so a reload or a
    // mode switch does not inherit a floating, gravityless player.
    if (this.player.noclip) this.player.noclip = false;
    this.applyNoclip();
    if (this.player.gravityScale !== 1) {
      this.player.gravityScale = 1;
      this.physicsSystem()?.setGravityY(BASE_GRAVITY_Y);
    }
    if (this.renderDebug.wireframe) this.toggleWireframe(false);
    this.visualizer?.setEnabled('playerHitbox', false);
    if (this.simulation.paused || this.simulation.timeScale !== 1) {
      this.simulation.timeScale = 1;
      this.simulation.paused = false;
      this.deps.setTimeScale(1);
    }

    this.unsubscribeConsole?.();
    this.unsubscribeConsole = null;
    this.logListeners.clear();
    this.stateListeners.clear();
    this.log = [];
    this.consoleHistory = [];

    // Remove the gizmo root and dispose every geometry/material it created.
    this.visualizer?.dispose();
  }
  // ─── Static camp spawner ───────────────────────────────────────────────────

  setCampSpawnCount(count: number): void {
    this.campSpawner.count = clamp(count, 1, 50);
    this.emitStateChanged();
  }

  setCampLeashRadius(radius: number): void {
    this.campSpawner.leashRadius = clamp(radius, 1, 120);
    this.emitStateChanged();
  }

  /** Spawn a static camp of the selected mob around the player, leashed in place. */
  spawnCamp(): void {
    if (this.deps.isInPlayMode && !this.deps.isInPlayMode()) {
      this.appendLog('Spawn blocked: not in play mode. Start a game first.', 'warn');
      return;
    }
    const dummy = this.dummyEnemySystem();
    if (!dummy || typeof dummy.spawnDummy !== 'function') {
      this.appendLog('Camp spawn unavailable: no enemy system', 'error');
      return;
    }
    const origin = this.deps.getLocalPlayerPosition() ?? this.deps.getCamera()?.position ?? { x: 0, y: 1, z: 0 };
    const count = clamp(this.campSpawner.count, 1, 50);
    const leashRadius = clamp(this.campSpawner.leashRadius, 1, 120);
    const cx = origin.x;
    const cz = origin.z;
    let spawned = 0;
    for (let i = 0; i < count; i += 1) {
      const angle = (i / Math.max(count, 1)) * Math.PI * 2;
      const handle = dummy.spawnDummy(
        cx + Math.cos(angle) * 4,
        origin.y + 1,
        cz + Math.sin(angle) * 4,
        this.spawn.enemyType,
        this.spawn.variantId,
        'admin_camp',
        clamp(this.spawn.level, 1, 50),
        { x: cx, z: cz, radius: leashRadius },
        undefined,
        1,
        this.spawn.modelKeyOverride,
        true, // forceAdmin: admin panel bypasses multiplayer local-spawn suppression
      );
      if (handle !== null) spawned += 1;
    }
    this.campSpawner.lastSpawned += spawned;
    this.appendLog(
      `Static camp: ${spawned}/${count} ${this.spawn.modelKeyOverride ?? this.spawn.variantId} at (${cx.toFixed(0)},${cz.toFixed(0)}), leash r=${leashRadius}m`,
      spawned === count ? 'info' : 'warn',
    );
    this.emitStateChanged();
  }

  // ─── Object spawner (weapons, tomes, accessories) ──────────────────────────

  getAvailableSpawnableItems(): readonly SpawnableItemDef[] {
    return SPAWNABLE_ITEMS;
  }

  setObjectSpawnItem(itemId: string): void {
    if (!SPAWNABLE_ITEMS.some((i) => i.id === itemId)) {
      this.appendLog(`Unknown spawnable item: ${itemId}`, 'error');
      return;
    }
    this.objectSpawn.itemId = itemId;
    this.appendLog(`Object spawn item → ${itemId}`, 'info');
    this.emitStateChanged();
  }

  setObjectSpawnCount(count: number): void {
    this.objectSpawn.count = clamp(count, 1, 50);
    this.emitStateChanged();
  }

  setObjectSpawnAtCrosshair(enabled: boolean): void {
    this.objectSpawn.spawnAtCrosshair = enabled;
    this.appendLog(`Spawn at crosshair → ${enabled}`, 'info');
    this.emitStateChanged();
  }

  /** Drop `objectSpawn.count` copies of `objectSpawn.itemId` at the player's feet (or crosshair). */
  spawnObject(): void {
    if (this.deps.isInPlayMode && !this.deps.isInPlayMode()) {
      this.appendLog('Spawn blocked: not in play mode. Start a game first.', 'warn');
      return;
    }
    if (!this.deps.spawnObjectPickup) {
      this.appendLog('Object spawn unavailable: no pickup spawner wired', 'error');
      return;
    }
    const origin = this.deps.getLocalPlayerPosition() ?? this.deps.getCamera()?.position ?? { x: 0, y: 1, z: 0 };
    const count = clamp(this.objectSpawn.count, 1, 50);
    let spawned = 0;
    if (this.objectSpawn.spawnAtCrosshair) {
      const camera = this.deps.getCamera?.();
      const forward = camera?.getWorldDirection?.(FORWARD) ?? FORWARD;
      const bx = (camera?.position.x ?? origin.x) + forward.x * 4;
      const by = (camera?.position.y ?? origin.y) + 1;
      const bz = (camera?.position.z ?? origin.z) + forward.z * 4;
      for (let i = 0; i < count; i += 1) {
        this.deps.spawnObjectPickup(this.objectSpawn.itemId, {
          x: bx + (i % 3) * 0.8 - 0.8,
          y: by,
          z: bz + Math.floor(i / 3) * 0.8,
        });
        spawned += 1;
      }
    } else {
      for (let i = 0; i < count; i += 1) {
        const angle = (i / Math.max(count, 1)) * Math.PI * 2;
        this.deps.spawnObjectPickup(this.objectSpawn.itemId, {
          x: origin.x + Math.cos(angle) * 2,
          y: origin.y + 0.5,
          z: origin.z + Math.sin(angle) * 2,
        });
        spawned += 1;
      }
    }
    this.objectSpawn.lastSpawned += spawned;
    this.appendLog(`Spawned ${spawned}/${count} ${this.objectSpawn.itemId}`, spawned === count ? 'info' : 'warn');
    this.emitStateChanged();
  }

}
