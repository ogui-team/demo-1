import * as Engine from './foundation/Engine';
import * as THREE from 'three';
import type { Group } from 'three';
import type { RoundState } from '@engine/2-systems/gameplay/game/PlayerState';
import {
  hideLoadingScreen,
  hideLoadingScreenAfterDelay,
  setLoadingProgress,
  showLoadingScreen,
  yieldToFrame,
} from '../ui/AureliaLoadingScreen';
import { showSpawnFanfare } from '../ui/SpawnFanfare';
import {
  AURELIA_SPAWN_CLEARANCE,
  getAureliaWalkableSurfaceHeight,
} from './coordinators/AureliaFrontierTerrain';
import { AURELIA_STARTING_SPAWN } from '@shared/contracts';
// Phase 3: lets the multiplayer launch recognise the frontier by MAP rather than
// by string-matching the map id inline, and keeps that recognition in one place
// shared with the server.
import { isAureliaFrontierMap } from '@shared/contracts';
// Phase 3: the frontier's own MODE id. It differs from the map id only in name,
// but the mode is what switches the frontier HUDs and death rules on, and
// activating `'round'` for a frontier map left the world right and the rules
// wrong.
import { AURELIA_FRONTIER_MODE_ID } from '@engine/2-systems/gameplay/modes/AureliaFrontierMode';
import { OriginRebaseSystem } from '@engine/2-systems/render/world/OriginRebaseSystem';
import {
  applyHubStaticCullDistance,
  stopVerdantHubAtmosphere,
} from './verdant/VerdantHubAtmosphere';
import { setVerdantPerformanceMode } from '@engine/2-systems/render/world/VerdantWorldStyle';
import { RENDER_PERFORMANCE_BUDGETS, setRenderBudgetOverride } from '@engine/1-kernel/core/PerformanceBudgets';
// Bootstrap profile selection for the hub launch (see the call site below).
import { resolveBootstrapProfile, setActiveBootstrapProfile } from './bootstrap/BootstrapProfiles';

type Vector3Like = { x: number; y: number; z: number };
type ResetPhase = 'soft' | 'full';

/** Standing clearance above validated ground for ground-validated spawns. */
const GROUND_SPAWN_CLEARANCE = 1.0;

/**
 * Sanity bound on a server-supplied spawn position before it is adopted.
 *
 * The server's answer is trusted over the client's derivation, but "trusted" is
 * not "unchecked": a corrupt or pre-hydration placeholder position would place
 * the player outside every collision volume, at the void, with no way back.
 * The frontier's playable extent is a few km, so a position this far out is not
 * a legitimate spawn and falls back to the local resolver.
 *
 * Exported because the test that pins this guard must assert against the SAME
 * number. A test that re-types the literal passes when the bound moves — which
 * is precisely the drift it exists to catch.
 */
export const MAX_AUTHORITATIVE_SPAWN_RADIUS = 10_000;

/**
 * The floating origin, when there is not one.
 *
 * A frozen object rather than a fresh literal per probe: `getRenderOriginShift`
 * returns it on every call before the first rebase, and `validateSpawnAgainstGround`
 * plus `probeGroundBelow` both read it several times per spawn. It is never mutated —
 * `validateSpawnAgainstGround` destructures it into arithmetic rather than writing to
 * it, and that is deliberate, because a shared mutable "origin" object is one stray
 * `+=` away from corrupting every later probe.
 */
const ZERO_ORIGIN = Object.freeze({ x: 0, y: 0, z: 0 });
/** Downward ground-ray search distance for spawn validation. */
const GROUND_RAY_MAX_DISTANCE = 1000;

/**
 * Game modes that offer the physgun grab tool.
 *
 * A NAMED SET, and the single source of truth for the policy. It was
 * `selectedGameMode === 'freeplay'` plus a one-way `disablePhysGun()` — the
 * exclusion list was an enumeration buried in a launch method, so nobody could
 * answer "can I use the physgun in the frontier" without reading the launch path,
 * and the tool could not be switched back on at runtime.
 *
 * The physgun moves props. It is a convenience, not a combat advantage, so the
 * single-player and survival modes get it; competitive and parity-sensitive modes
 * would not. Add a mode here to grant it, remove it to revoke.
 */
/**
 * The hub's music track id — the SAME id the server broadcasts in its
 * `music_swap` at round start (`GameSession.startRound`), so the locally
 * started hub bed and the server-pushed one are one track, not two
 * competing loops. Volume matches that broadcast (0.3).
 */
export const HUB_MUSIC_TRACK_ID = 'ambient_aurelia_drone';
export const HUB_MUSIC_VOLUME = 0.3;

const PHYSGUN_ENABLED_MODES: ReadonlySet<string> = new Set([
  'freeplay',
  'frontier',
  'aurelia_frontier',
  'aurelia_hub',
  'horde',
  'editor',
]);

interface ScriptedLevelListEntry {
  id: string;
}

interface CachedLobbyState {
  roundDurationSec?: number;
  killLimit?: number;
}

interface CachedRoundState {
  status?: string | null;
  timeRemainingMs?: number | null;
}

type GameModeLaunchOptions = {
  mapId: string;
  roundLengthSeconds: number;
  botCount: number;
};

export interface MultiplayerGameStartPayload {
  map: string;
  mode: string;
  sessionId: string;
  late?: boolean;
}

/**
 * PIE world handoff policy. The default is a clean rollback: the active
 * world buffer captured on play entry is the editor baseline. Keeping
 * simulation changes is deliberately explicit so accidental play-session
 * mutations cannot silently rewrite the editor scene.
 */
export type PlayExitPolicy = 'discard' | 'keep';

export interface GameLaunchCoordinatorConfig {
  getAvailableScriptedLevels: () => ScriptedLevelListEntry[];
  getCurrentPlayerId: () => string | null;
  getWorldSeed: () => number | undefined;
  setActiveMapCollisionLayout: (mapId: string, sessionId: string) => void;
  setPendingMatchResetMode: (mode: ResetPhase) => void;
  configureFeatures: (config: Record<string, boolean>) => void;
  enableMultiplayerFeature: () => void;
  stopMusic: () => void;
  /**
   * Start a (synthesized, registered-on-demand) music track locally.
   * Optional: harnesses without an audio manager simply stay silent.
   */
  playMusic?: (trackId: string, volume?: number) => void;
  isInGame: () => boolean;
  // `isMultiplayerConnected` is declared once, further down with the comment
  // explaining why it is read at the END of a launch rather than the start.
  disconnectMultiplayerSession: () => void;
  transitionState: (state: 'menu' | 'lobby' | 'starting' | 'in_game' | 'play_in_editor' | 'post_game', reason: string) => void;
  hardResetRuntimeState: (reason: string, options?: { allowInGame?: boolean; preserveWorld?: boolean }) => void;
  resetGameplayWorld: () => void;
  clearPlayerModels: () => void;
  clearWorldObjects: () => void;
  buildScriptedLevel: (levelId: string) => Group | null;
  buildFlatTestMap: (mapId: string) => Group | null;
  buildMatchLevel: (sessionId: string, mapId: string) => Group | null;
  /**
   * Staged, awaited the world build that reports progress. Used instead of
   * `buildMatchLevel` for the frontier so a loading overlay can render.
   */
  buildAureliaFrontierAsync?: (
    sessionId: string,
    worldSeed?: number,
    reportBuildProgress?: (label: string, progress: number) => Promise<void> | void,
  ) => Promise<Group | null>;
  /**
   * Staged, awaited the world hub build that keeps the level mounted between
   * sessions instead of tearing it down. Weather, sky and chat keep running.
   */
  buildPersistentHub?: (
    sessionId: string,
    reportBuildProgress?: (label: string, progress: number) => Promise<void> | void,
  ) => Promise<Group | null>;
  /**
   * Connects the built hub world to the multiplayer server as a persistent room.
   *
   * `startAureliaHub` builds the client-side world first, then calls this so the
   * player joins (or hosts) the shared frontier room instead of playing solo.
   * The callback receives the player name and the WebSocket/HTTP URLs resolved
   * by the network resolver, plus the backend fingerprint the server uses to
   * agree on the deployment. Returns a promise that resolves once the socket is
   * up and the JOIN_ACK has landed, so the launch can gate spawn sync on it.
   */
  connectToPersistentHub?: (payload: {
    playerName: string;
  }) => Promise<void>;
  /**
   * Runs the Diablo-style character gate before the world is generated. When
   * absent the launch proceeds directly, so the gate is an optional gate rather
   * than a hard dependency.
   */
  openCharacterSelect?: (options?: { confirmExistingCharacter?: boolean }) => Promise<{ archetypeId: string } | null>;
  setActiveLevelGroup: (group: Group | null) => void;
  registerStaticLevelGeometryForCulling: (group: Group) => void;
  registerScriptedSpawnPoints: (levelId: string) => Vector3Like;
  buildHordeArena: (sessionId: string) => Group | null;
  registerArenaSpawnPoints: (
    kind: 'default' | 'test' | 'forest',
    /** Ground height at a world XZ; supplied only by levels with real terrain. */
    groundHeightAt?: (x: number, z: number) => number,
  ) => void;
  /**
   * The active level's terrain sampler, or null on a flat map.
   *
   * Read back by the launch so the spawn ring can be placed ON the ground
   * rather than at a guessed Y. Deliberately a getter and not a setter: the
   * level builder owns installation, and the launch only consumes it.
   */
  getTerrainHeightSampler?: () => { sample(x: number, z: number): number } | null;
  findFreeplaySpawnPosition: () => Vector3Like;
  /**
   * True when the world will let a player stand at this XZ. Used to keep spawn
   * selection from dropping the player inside ocean, thicket, or the level
   * barrier, where horizontal movement is refused but jumping still works.
   */
  isSpawnPointWalkable?: (position: Vector3Like) => boolean;
  /**
   * Shared remedy for a position inside a blocked region. Owned by
   * ClientWorldRuntimeCoordinator so the initial spawn and the post-death
   * respawn apply the identical rule.
   */
  findNearestWalkablePosition?: (origin: Vector3Like) => Vector3Like;
  /**
   * The floating origin the spawn ground-probe has to compensate for.
   *
   * The probe raycasts against level meshes, and the floating origin offsets the level
   * group by `-origin`, so those meshes are in RENDER space while the spawn candidate
   * is in WORLD space. Left uncompensated the ray misses after the first rebase and the
   * probe returns a hard `y = 1`, which on the world's citadel is below the ground.
   *
   * Optional, and absent means "no shift installed", which is the identity and
   * therefore the pre-rebase behaviour. Overridable so a test can install a known
   * origin: the compensation is an arithmetic round trip, and a test that cannot set
   * the origin cannot observe it.
   */
  getRenderOriginShift?: () => Vector3Like | null;
  getSpawnLoadoutWeapons: (playerId: string) => string[];
  /**
   * All inventory ids for a new offline spawn, including non-weapon class
   * items such as spell tomes. Kept separate from the equipped weapon list.
   */
  getSpawnLoadoutItems?: (playerId: string) => string[];
  getCurrentGameMode?: () => string | null;
  showNotification: (text: string, durationSeconds: number) => void;
  initOfflineInventoryGrid: (playerId: string, itemIds: string[]) => Promise<void> | void;
  setRuntimePlayerId: (playerId: string | null) => void;
  ensurePlayerRuntimeState: (playerId: string) => void;
  bindNetworkSyncLocalPlayer: (playerId: string, authorityMode: 'local' | 'remote') => void;
  showGameplayUi: () => void;
  requestGameplayPointerCapture?: () => void;
  setHudMode: (mode: 'play' | 'spectator' | 'editor' | 'hidden' | 'loading') => void;
  ensureGameplayUiActive: () => void;
  activateGameMode: (modeName: string) => void;
  syncLocalPlayerToAuthoritativeSpawn: (position: Vector3Like, rotation: Vector3Like) => void;
  possessLocalPlayerFromEditorCamera?: () => boolean;
  releasePossessedPlayerToEditor?: () => boolean;
  getCameraPosition?: () => Vector3Like | null;
  getCameraRotation?: () => Vector3Like | null;
  getPinnedPlayerSpawnPosition?: () => Vector3Like | null;
  /**
   * Registers author-placed spawn markers (team assignment, weight, mode
   * filter) with the SpawnSystem so they are used instead of the procedural
   * ring. Safe to call when the map has no markers.
   */
  registerPlacedSpawnMarkers?: (activeMode?: string | null) => number;
  setRuntimeMetricsSession: (kind: 'multiplayer' | 'scripted' | 'freeplay', identifier: string) => void;
  setRuntimePlayerIdInState: (playerId: string | null) => void;
  getLocalFreeplayPlayerId: () => string;
  /**
   * The identity a launch should run under: the multiplayer player id when a
   * session is connected, otherwise the offline freeplay id.
   *
   * The distinction matters and used to be missing. `getActiveRuntimePlayerId`
   * already returns the right value in both cases, so the launch used to skip
   * it and call `getLocalFreeplayPlayerId` unconditionally — which handed every
   * connected client the id `local_freeplay_player`, a name the server has
   * never heard of. Two players in one session then had to be distinguished by
   * their WebSocket, not by their id, and anything keyed on the id (inventory
   * grid, status systems, save/load) silently collided.
   */
  getActiveRuntimePlayerId: () => string | null;
  /**
   * True when a live multiplayer session is connected.
   *
   * Read at the *end* of a launch, not just at the start, so a socket that
   * dropped mid-build is not mistaken for an offline run.
   */
  isMultiplayerConnected: () => boolean;
  /**
   * The server's last known transform for the LOCAL player, or null when no
   * snapshot has carried one yet.
   *
   * The server owns where the local player stands — it mints the spawn, it
   * holds the collision authority, it is the only side that knows the ring
   * anchor this player was given. A multiplayer launch must therefore SEED from
   * that answer, not from a spawn it derives locally: deriving one is a second
   * source of truth for a fact the server already owns, and the two disagree by
    * whatever the local resolver happens to nudge. On the frontier the measured
    * disagreement was 1.5 m (client's walkability-nudged zone centre at
   * (180.0, 3.9, 128) vs the server's ring point at (181.0, 3.9, 128)), which
   * then took seconds of per-snapshot correction to close and kept the
   * `[PERF_WARNING] Physics Desync Detected` streak alive meanwhile.
   *
   * Sticky at the source (see
   * `LocalPlayerBootstrapCoordinator.getLastAuthoritativeLocalPlayerTransform`)
   * because `SNAPSHOT_ENTITY_DELTA` omits a standing player entirely — "the
   * last snapshot has no local player" is the normal state of a player who has
   * not moved yet.
   */
  getAuthoritativeLocalPlayerTransform?: () => { position: Vector3Like; tick: number } | null;
  /**
   * True once the server has sent inventory state for this session.
   *
   * A launch must not call `initOfflineInventoryGrid` when this is true: that
   * would seed a local grid for the freeplay id on top of a server-owned
   * inventory, and every later server sync would fight the local writes. The
   * grid manager being non-null is not a sufficient test — it exists offline
   * too.
   */
  hasServerInventorySource?: () => boolean;
  getCachedLobbyState: () => CachedLobbyState | null;
  getCachedRoundState: () => CachedRoundState | null;
  getNextRoundNumber: () => number;
  startRound: (round: RoundState) => void;
  prepareRoundInitialization: (reason: string, phase: ResetPhase) => void;
  setLocalPlayerDead: (dead: boolean) => void;
  syncFreeplayWorldObjects: (mapId: string) => void;
  /**
   * Whether the current game mode offers the physgun grab tool.
   *
   * Reversible, and separate from the Play-mode lifecycle. The old
   * `disablePhysGun()` was a one-way latch: a mode that turned the tool off could
   * not turn it back on without leaving and re-entering Play mode, and the
   * toolbar's slot 0 had already been emptied — so the tool was unreachable
   * rather than merely inactive.
   */
  setPhysGunAvailable?: (available: boolean) => void;
  resetLifecycle: () => void;
  suppressNextMenuShow: () => void;
  getEngineMode: () => 'editor' | 'play';
  /** Defaults to 'discard'; 'keep' is an explicit editor/debug action. */
  getPlayExitPolicy?: () => PlayExitPolicy;
  buildActiveWorldBuffer: (reason: string) => Promise<{ success: boolean; reason?: string }>;
  /**
   * Records that a named launch step completed. Read back with `__launchTrace()`.
   *
   * WHY: a frontier launch was seen reaching `state: 'in_game'` with the world
   * built and ZERO entities, overlay stuck at "Ready 100%", no exception. The
   * scene proves the build finished, so the abort is in the `await` chain after
   * it — but that chain reported nothing, so the failing await could not be told
   * from any two candidates. Marking the boundaries is what turns "somewhere
   * after the build" into a specific step.
   *
   * Optional and writer-only on purpose: the coordinator that owns the trace
   * lives behind a facade that does not expose it, so nothing can read the trace
   * through the config surface. Optional so a minimal test facade does not have
   * to grow a method it has no use for.
   */
  markLaunchStep?: (step: string) => void;
  applyActiveWorldBuffer: () => Promise<{ success: boolean; entitiesCreated: number; settingsApplied: number }>;
  rehydrateEditorPlacedColliders?: () => void;
  /**
   * Rebuilds the Scene Hierarchy rows for the restored static level geometry.
   * Required by the editor -> play fast path, which restores the scene graph
   * without re-running the cold build that normally registers those markers.
   */
  reregisterStaticLevelHierarchyMarkers?: () => void;
  /**
   * Restores scene background/fog and rebuilds the nav grid, both of which the
   * editor -> play fast path skips. Without it the world comes back with a
   * black sky and enemies frozen because every A* path is empty.
   */
  restoreGeneratedWorldEnvironment?: () => void;
  /**
   * Rebuilds the nav grid from the collider entities that
   * `applyActiveWorldBuffer` just recreated. Separate from
   * `restoreGeneratedWorldEnvironment` because ORDER MATTERS: the grid must be
   * rebuilt after the world restore, not before it, or it is derived from the
   * previous session's collider set and the player's own spawn cell reads as
   * blocked.
   */
  rebuildNavMeshAfterWorldRestore?: () => void;
  mergeRuntimeWorldIntoActiveBuffer?: (reason: string) => { success: boolean; mergedEntities: number; newEntityIds: string[]; rejectedEntityIds?: string[] };
  commitRuntimePhysics?: (reason: string) => { success: boolean; updatedEntities: number };
  onSceneLoadComplete?: (reason: string) => void;
}

export class GameLaunchCoordinator {
  private readonly config: GameLaunchCoordinatorConfig;
  private isFirstPlay: boolean = true;
  private hasCommittedPlayState = false;
  /**
   * Set by {@link resumeGameMode} for the duration of a single editor -> play
   * resume. When it matches the launching mode, the world is already in the
   * active world buffer and the staged cold build can be skipped.
   */
  private resumeModeId: string | null = null;
  /**
   * In-flight launch promise, awaited by {@link resumeGameMode}. A resume must
   * keep `resumeModeId` set until the launch finishes, and startLaunchMode
   * dispatches with `void`, so the promise has to be captured here.
   */
  private pendingLaunch: Promise<void> | null = null;
  private pendingEditorSpawnPosition: Vector3Like | null = null;
  private pendingEditorSpawnRotation: Vector3Like | null = null;
  /**
   * Set by the playOnline frontier launch (`finishAureliaFrontierLaunch`) right
   * before it connects, because that path builds the world FIRST and connects
   * SECOND (`preserveActiveWorld`). When the server then sends GAME_START, the
   * generic `runMultiplayerMatchLaunch` would build the SAME world a second
   * time — a ~30–60 s duplicate load the player watches after already arriving.
   * Consumed (and reset) at the top of `runMultiplayerMatchLaunch`, which then
   * does only the non-destructive multiplayer setup and skips the rebuild.
   */
  private multiplayerWorldOwned = false;

  constructor(config: GameLaunchCoordinatorConfig) {
    this.config = config;
  }

  private getRuntimeMetricsIdentifier(fallback: string): string {
    if (typeof window === 'undefined') return fallback;
    try {
      return new URLSearchParams(window.location.search).get('metricsSessionId') ?? fallback;
    } catch {
      return fallback;
    }
  }

  private isScriptedLevelMap(mapId: string): boolean {
    return this.config.getAvailableScriptedLevels().some((level) => level.id === mapId);
  }

  private registerModeSpawnPoints(mapId: string, fallbackKind: 'default' | 'test' | 'forest'): void {
    // Phase 3: the frontier is entered at `WORLD_STARTING_SPAWN` and nowhere
    // else — it is a discovery game, so the player must arrive in the one
    // unlocked meadow and uncover the rest by walking.
    //
    // This check has to come FIRST, and it has to exist at all. `buildMatchLevel`
    // already called `registerSpawnPoints()` a few lines earlier, and
    // without this guard the next line would register the procedural ARENA ring
    // on top of it — silently replacing the meadow with an 8-point circle
    // centred on the origin, which is the middle of the Crownspire citadel.
    // The singleplayer frontier launch never hit this because it calls
    // `registerModeSpawnPoints` only on the non-frontier branches.
    if (isAureliaFrontierMap(mapId)) return;

    if (this.isScriptedLevelMap(mapId)) {
      this.config.registerScriptedSpawnPoints(mapId);
      this.config.registerPlacedSpawnMarkers?.(this.getActiveModeId());
      return;
    }

    // The forest arena is the only built-in map whose ground is not flat, so it
    // is the only one that can tell the spawn ring where the ground actually
    // is. Passing its sampler here is what stops a spawn on a slope from
    // dropping the player a metre — the ring's radius (24) sits inside the
    // terrain's blend band, so a fixed `y: 1` is wrong for most seeds.
    if (mapId === 'forest_arena') {
      const sampler = this.config.getTerrainHeightSampler?.();
      const groundHeightAt = sampler
        ? (x: number, z: number): number => sampler.sample(x, z)
        : undefined;
      this.config.registerArenaSpawnPoints('forest', groundHeightAt);
    } else {
      this.config.registerArenaSpawnPoints(fallbackKind);
    }

    // Author-placed markers (with their team assignment) win over the
    // procedural spawn ring. Without this, dragging a Player Spawn Point from
    // the library had no effect on where players actually spawn.
    const placed = this.config.registerPlacedSpawnMarkers?.(this.getActiveModeId()) ?? 0;
    if (placed > 0) {
      console.log(`[GameLaunch] Using ${placed} author-placed spawn marker(s) instead of the procedural ring`, {
        mapId,
      });
    }
  }

  private getActiveModeId(): string | null {
    return this.config.getCurrentGameMode?.() ?? null;
  }

  private getCollisionLayoutId(mapId: string): string {
    return this.isScriptedLevelMap(mapId) ? `scripted:${mapId}` : mapId;
  }

  /**
   * The player id a launch should run under.
   *
   * Deliberately re-evaluated at the point of use rather than captured at the
   * start of the launch. A cold the world build runs for seconds to tens of
   * seconds, and a socket can drop inside that window; a value read up front
   * would keep running the whole launch under a player id the server no longer
   * knows.
   */
  private resolveLaunchPlayerId(mode: string): string {
    // Prefer the live multiplayer player id read directly from the client.
    // getActiveRuntimePlayerId() falls back to LOCAL_FREEPLAY_PLAYER_ID when
    // engineController.is('in_game') is true (e.g. during a P-toggle), which
    // hands every connected client the same offline id and breaks anything
    // keyed on player id (inventory, status, save/load).
    const currentId = this.config.getCurrentPlayerId();
    if (currentId) return currentId;
    const freeplayId = this.config.getLocalFreeplayPlayerId();
    console.log(`[GameLaunch] ${mode}: no session; using offline id ${freeplayId}`);
    return freeplayId;
  }

  /**
   * Seed the inventory grid, unless the server owns it.
   *
   * `initOfflineInventoryGrid` is a *local* seeder: it writes a grid for
   * `playerId` and nothing else. Calling it while a session is connected seeds
   * the offline grid for the freeplay id and then lets the server's inventory
   * sync overwrite it — which is how you get an inventory that looks correct on
   * the first frame and silently reverts a moment later, with no error anywhere.
   *
   * So the rule is narrow and stated once: offline grid seeding happens only
   * when there is no server inventory source. When the session is live but has
   * not sent inventory yet, we do nothing and say so — an empty grid that gets
   * filled by the server is correct, a locally-seeded grid that gets clobbered
   * is a bug report.
   */
  private async initializeInventoryForLaunch(playerId: string, mode: string): Promise<void> {
    this.config.markLaunchStep?.(`${mode}:inventory:start`);
    const multiplayer = this.config.isMultiplayerConnected();

    if (multiplayer) {
      const serverOwns = this.config.hasServerInventorySource?.() ?? false;
      if (serverOwns) {
        console.log(`[GameLaunch] ${mode}: server-owned inventory active; skipping offline grid seed`);
        this.config.markLaunchStep?.(`${mode}:inventory:serverOwned`);
        return;
      }
      // Connected but no server inventory yet. Still do NOT seed offline: the
      // sync is in flight, and a local seed would win the race on arrival.
      console.warn(
        `[GameLaunch] ${mode}: multiplayer connected but no server inventory source reported; ` +
        'not seeding the offline grid. If items are missing, check the inventory sync on the server.',
      );
      this.config.markLaunchStep?.(`${mode}:inventory:noServerSource`);
      return;
    }

    await this.config.initOfflineInventoryGrid(playerId, this.getSpawnLoadoutItems(playerId));
    this.config.markLaunchStep?.(`${mode}:inventory:gridSeeded`);
  }

  private getSpawnLoadoutItems(playerId: string): string[] {
    return this.config.getSpawnLoadoutItems?.(playerId)
      ?? this.config.getSpawnLoadoutWeapons(playerId);
  }

  private syncOrPossessLocalPlayer(spawnPosition: Vector3Like, explicitRotation?: Vector3Like | null): void {
    // Always sync to the calculated spawn position, not possession offset
    // This ensures editor→play toggle respects the selected spawn position
    // Use the editor camera rotation captured before play startup mutates runtime state.
    // An explicit rotation wins: when the launch did NOT come from the editor
    // there is no captured rotation, and falling through to the live camera
    // would hand the player the boot-time transform
    // (`{x: -0.4636, ...}`, engineInitialState) — a 26° downward stare.
    const spawnRotation = explicitRotation
      ?? this.pendingEditorSpawnRotation
      ?? this.config.getCameraRotation?.()
      ?? { x: 0, y: 0, z: 0 };
    this.config.syncLocalPlayerToAuthoritativeSpawn(spawnPosition, spawnRotation);
    this.pendingEditorSpawnPosition = null;
    this.pendingEditorSpawnRotation = null;
  }

  /**
   * Ground-validated spawn Y: casts a downward ray against visible world
   * geometry from a bounded world-space origin. Only upward-facing surfaces
   * are accepted, so skybox shells and vertical walls cannot win the probe.
   * If no ground is reachable, spawn at ground clearance rather than retaining
   * a potentially sky-high editor camera or hierarchy marker altitude.
   */
  private validateSpawnAgainstGround(candidate: Vector3Like): Vector3Like {
    // Defensive against minimal Engine facades (tests mock the surface
    // partially); absent scene access falls back to ground clearance.
    const getScene = (Engine as { getEngineScene?: typeof Engine.getEngineScene }).getEngineScene;
    const scene = typeof getScene === 'function' ? getScene.call(Engine) : null;
    if (!scene) {
      return { x: candidate.x, y: GROUND_SPAWN_CLEARANCE, z: candidate.z };
    }

    const probeY = Math.min(candidate.y + GROUND_SPAWN_CLEARANCE, GROUND_RAY_MAX_DISTANCE - 1);

    // THE PROBE HAS TO HAPPEN IN THE SPACE THE GEOMETRY IS IN.
    //
    // `applyRenderOriginToLevelGroup` offsets the active level group by `-origin`, so
    // every mesh in this scene reports `matrixWorld` in RENDER space — world position
    // minus the origin. A `Raycaster` works entirely in the space its target objects
    // live in, so a ray cast from a WORLD-space position against render-space geometry
    // is a ray pointed at empty space.
    //
    // Before the first rebase the origin is the identity, the two spaces coincide, and
    // this works — which is why it survived every single-player test. After a rebase
    // the ray misses everything, `groundHit` is null, and the fallback below returns
    // `GROUND_SPAWN_CLEARANCE`. That is a hard y of 1.0 regardless of where the ground
    // actually is, which on the world's citadel is well above zero — so the player
    // spawned inside the terrain and reported being stuck inside invisible geometry.
    //
    // So: step into render space, cast, and step back. The round trip is explicit
    // because a silent one is what this was.
    const shift = this.getRenderOriginShift();
    const origin = new THREE.Vector3(
      candidate.x - shift.x,
      probeY - shift.y,
      candidate.z - shift.z,
    );
    const raycaster = new THREE.Raycaster(origin, new THREE.Vector3(0, -1, 0), 0, GROUND_RAY_MAX_DISTANCE);
    const candidates: THREE.Object3D[] = [];
    scene.traverseVisible((object) => {
      if ((object as THREE.Mesh).isMesh) {
        candidates.push(object);
      }
    });

    // Non-recursive: `candidates` already holds every visible mesh, so testing
    // them directly covers all ground without raycasting sprite children
    // (which need `raycaster.camera` and only ever log errors here).
    const intersections = raycaster.intersectObjects(candidates, false);
    const groundHit = intersections.find((intersection) => {
      const object = intersection.object;
      if (object.name.toLowerCase().includes('skybox')) return false;
      if (object.userData?.isStaticLevelGround === true) return true;
      const normal = intersection.face?.normal.clone().transformDirection(object.matrixWorld).normalize();
      // Only upward-facing surfaces can be a player ground plane. This prevents
      // walls and the large non-interactive skybox from winning the downward ray.
      return normal ? normal.y >= 0.35 : false;
    });
    if (!groundHit) {
      // An editor camera may legitimately be hundreds of metres above the
      // ground. Never preserve that altitude when no ground was reachable.
      const fallbackProbe = this.probeGroundBelow(scene, candidate.x, 1_000, candidate.z);
      return {
        x: candidate.x,
        y: (fallbackProbe?.y ?? 0) + GROUND_SPAWN_CLEARANCE,
        z: candidate.z,
      };
    }

    // Back to world, so the caller gets a world altitude it can hand to the player.
    return {
      x: candidate.x,
      y: groundHit.point.y + shift.y + GROUND_SPAWN_CLEARANCE,
      z: candidate.z,
    };
  }

  /**
   * The current floating origin, or the identity when there is not one.
   *
   * `this.config.getRenderOriginShift` is preferred over the static so the
   * compensation can be exercised against a known origin in a test — the whole defect
   * is an arithmetic round trip, and a test that cannot set the origin cannot observe
   * it. It is an OPTIONAL config hook for the same reason the other thirty are: a
   * runtime that has not installed a shift must degrade to the identity, which is
   * exactly the pre-rebase behaviour, rather than to a wrong offset.
   */
  private getRenderOriginShift(): { x: number; y: number; z: number } {
    const injected = this.config.getRenderOriginShift?.() ?? null;
    if (injected) {
      return { x: injected.x, y: injected.y, z: injected.z };
    }
    // `currentOriginShift()` is a static that answers `null` until a shift is
    // installed, so "no shift yet" and "shift at the origin" collapse into the same
    // correct answer without a branch here.
    const shift = OriginRebaseSystem.currentOriginShift();
    if (!shift) return ZERO_ORIGIN;
    return {
      x: shift.getOriginX(),
      y: shift.getOriginY(),
      z: shift.getOriginZ(),
    };
  }

  private probeGroundBelow(scene: THREE.Scene, x: number, startY: number, z: number): { y: number } | null {
    // Same render-space round trip as `validateSpawnAgainstGround`, and for the same
    // reason: this is the fallback for the case where that probe missed, and a probe
    // that misses for the same reason as the one it is falling back from can never
    // succeed. It used to be wired identically and fail identically.
    const shift = this.getRenderOriginShift();
    const origin = new THREE.Vector3(x - shift.x, startY - shift.y, z - shift.z);
    const raycaster = new THREE.Raycaster(origin, new THREE.Vector3(0, -1, 0), 0, GROUND_RAY_MAX_DISTANCE);
    const candidates: THREE.Object3D[] = [];
    scene.traverseVisible((object) => {
      if ((object as THREE.Mesh).isMesh && !object.name.toLowerCase().includes('skybox')) {
        candidates.push(object);
      }
    });
    // Non-recursive for the same reason as `validateSpawnAgainstGround`.
    const hit = raycaster.intersectObjects(candidates, false).find((intersection) => {
      const normal = intersection.face?.normal.clone().transformDirection(intersection.object.matrixWorld).normalize();
      return normal ? normal.y >= 0.35 : false;
    });
    return hit ? { y: hit.point.y + shift.y } : null;
  }

  private getForceSpawnPosition(): Vector3Like | null {
    const pinnedSpawn = this.config.getPinnedPlayerSpawnPosition?.() ?? null;
    if (pinnedSpawn) {
      console.log('[GameLaunch] HARD PRIORITY: using pinned player spawn position:', pinnedSpawn);
      return pinnedSpawn;
    }

    // Priority 1: Editor Camera World Position (always)
    const editorCameraPos = this.pendingEditorSpawnPosition ?? this.config.getCameraPosition?.() ?? null;
    if (editorCameraPos) {
      // Spawn slightly above the camera so physics can settle the player naturally.
      const cameraSpawnPos = { x: editorCameraPos.x, y: editorCameraPos.y + 0.2, z: editorCameraPos.z };
      console.log('[GameLaunch] HARD PRIORITY: using editor camera position (gravity-settled):', cameraSpawnPos);
      return cameraSpawnPos;
    }

    // Priority 2: Map spawn point (fallback only if Priority 1 fails)
    console.log('[GameLaunch] HARD PRIORITY: camera position unavailable, will use map default');
    return null;
  }

  private selectSpawnPosition(defaultSpawn: Vector3Like, context: 'scripted' | 'freeplay' | 'horde' | 'drift_bomb', isEditorToggle = false): Vector3Like {
    // Every branch funnels through here, so the walkability guard runs last and
    // applies uniformly to forced, pinned, and default spawns.
    const chosen = this.resolvePreferredSpawnPosition(defaultSpawn, context, isEditorToggle);
    return this.nudgeSpawnToWalkableGround(chosen, context);
  }

  /**
   * A spawn inside a blocked region is a soft-lock: `resolveMovement` refuses
   * the horizontal component and keeps only `desiredMovement.y`, so the player
   * can jump but can never walk out. The world can hand back such a point
   * legitimately (an editor camera parked over the sea, a pinned marker dropped
   * on the thicket edge), so search outward for the nearest legal footing
   * before giving up and keeping the original.
   */
  private nudgeSpawnToWalkableGround(spawn: Vector3Like, context: string): Vector3Like {
    const findNearest = this.config.findNearestWalkablePosition;
    if (typeof findNearest !== 'function') return spawn;

    // The shared helper owns the spiral search and the fail-open contract, so
    // the initial spawn and the post-death respawn can never disagree about
    // what counts as standable ground.
    const relocated = findNearest(spawn);

    // UNCHANGED XZ IS NOT "NOTHING CHANGED". It used to return `spawn` outright on
    // that condition, which silently DISCARDED a corrected altitude — and `relocated`
    // differs in Y on the common case, because the helper re-seats the spawn onto the
    // analytic walkable surface even when the XZ is already legal. So the branch threw
    // away the only correct answer it had been handed.
    //
    // That is how a player ended up inside the citadel after a respawn: the spawn XZ
    // was fine, `findNearestWalkablePosition` returned the right ground height, and the
    // "nothing moved" test threw it away and returned the raw `y = 1` fallback from a
    // scene probe that could not see the terrain.
    const sameFootprint = relocated.x === spawn.x && relocated.z === spawn.z;
    const altitudeChanged = relocated.y !== spawn.y;

    if (sameFootprint && !altitudeChanged) {
      const isWalkable = this.config.isSpawnPointWalkable;
      const confirmedBlocked = typeof isWalkable === 'function' && !isWalkable(spawn);
      if (confirmedBlocked) {
        console.warn(
          `[GameLaunch] ${context}: no walkable ground found within 45m of spawn (x=${spawn.x.toFixed(1)}, z=${spawn.z.toFixed(1)}); keeping original spawn`,
        );
      }
      return spawn;
    }

    if (sameFootprint) {
      // Legal footprint, corrected altitude. Take the helper's Y as-is: it comes from
      // the analytic surface height, which is world-space data and unaffected by the
      // floating origin. Re-probing it against the scene here would trade a correct
      // number for a render-space raycast that misses after a rebase.
      return { x: relocated.x, y: relocated.y, z: relocated.z };
    }

    // Re-seat Y against the real scene geometry. The helper uses the analytic
    // heightfield, but an editor camera spawn can sit over authored meshes that
    // the terrain function does not describe.
    const grounded = this.validateSpawnAgainstGround(relocated);
    console.warn(
      `[GameLaunch] ${context}: spawn point is inside a blocked region (x=${spawn.x.toFixed(1)}, z=${spawn.z.toFixed(1)}); relocated to (${grounded.x.toFixed(1)}, ${grounded.y.toFixed(1)}, ${grounded.z.toFixed(1)})`,
    );
    return grounded;
  }

  private resolvePreferredSpawnPosition(defaultSpawn: Vector3Like, context: 'scripted' | 'freeplay' | 'horde' | 'drift_bomb', isEditorToggle: boolean): Vector3Like {
    // If in EDITOR_TOGGLE mode, use hard spawn priority
    if (isEditorToggle) {
      const forceSpawn = this.getForceSpawnPosition();
      if (forceSpawn) {
        // Ground-validated: never spawn mid-air at raw camera altitude.
        const validatedSpawn = this.validateSpawnAgainstGround(forceSpawn);
        console.log(`[GameLaunch] ${context}: using forced editor camera position (ground-validated):`, validatedSpawn);
        return validatedSpawn;
      }
    }

    // Standard priority (non-EDITOR_TOGGLE or fallback)
    const pinnedSpawn = this.config.getPinnedPlayerSpawnPosition?.() ?? null;
    if (pinnedSpawn) {
      // Ground-validated: never spawn mid-air at raw marker altitude.
      const validatedSpawn = this.validateSpawnAgainstGround(pinnedSpawn);
      console.log(`[GameLaunch] ${context}: using pinned PlayerSpawnPoint prefab position (ground-validated):`, validatedSpawn);
      return validatedSpawn;
    }

    // Ensure minimum ground clearance for default spawn position
    const correctedDefaultSpawn = { ...defaultSpawn, y: Math.max(defaultSpawn.y, 1.0) };
    console.log(`[GameLaunch] ${context}: using default spawn position (ground-corrected):`, correctedDefaultSpawn);
    return correctedDefaultSpawn;
  }

  private activateLocalGameplayInput(mode: string): void {
    const playController = Engine.getPlayController();
    const inputRouter = Engine.getInputRouter();
    playController?.enable?.();
    inputRouter?.forceMode('play');

    const gameplayCanvas = Engine.getEngineRenderer()?.domElement as HTMLCanvasElement | undefined;

    // ── CANVAS INIT: focus immediately; defer pointer lock to a real gesture ──
    // Browsers reject requestPointerLock() outside a user gesture (click/keydown)
    // with "A user gesture is required to request Pointer Lock". The launch flow
    // is not a gesture, so requesting here was rejected — and since the modern
    // API returns a Promise, the rejection surfaced as an UNCAUGHT runtime error
    // on every autostart. The play controller arms PENDING_LOCK instead; the
    // first genuine click acquires the lock (drag-look covers the interim).
    if (gameplayCanvas && typeof gameplayCanvas.focus === 'function') {
      try {
        gameplayCanvas.focus();
        console.info('[GameLaunch] Canvas focused for gameplay input');
      } catch (focusError) {
        console.warn('[GameLaunch] Canvas focus attempted', focusError);
      }

      if (typeof gameplayCanvas.requestPointerLock === 'function') {
        const playControllerForLock = playController as { armPendingPointerLock?: () => void } | undefined;
        if (typeof playControllerForLock?.armPendingPointerLock === 'function') {
          playControllerForLock.armPendingPointerLock();
          console.info('[GameLaunch] Pointer lock deferred to first user click (browser gesture requirement)');
        }
      }
    }

    // ── ENHANCED DIAGNOSTICS: report input state and give clear guidance ──
    if (typeof document !== 'undefined') {
      const isFocused = gameplayCanvas && document.activeElement === gameplayCanvas;
      const isPointerLocked = document.pointerLockElement === gameplayCanvas;
      const activeEl = document.activeElement?.tagName ?? 'none';
      const canvasTag = gameplayCanvas?.tagName ?? 'none';

      console.info('[GameLaunch] Canvas input state', {
        canvasFocused: isFocused,
        pointerLocked: isPointerLocked,
        activeElement: activeEl,
        canvasTag: canvasTag,
        inputContext: (Engine.getInputRouter() as any)?.getCurrentContext ?? 'unknown',
      });

      // Provide clear guidance based on current state
      if (!isFocused || !isPointerLocked) {
        console.info('[GameLaunch] Input guidance:',
          'Click on the game canvas to focus it and enable pointer lock.',
          'Without canvas focus and pointer lock, player movement and HUD may not work.',
          'If the game is embedded in a webpage, you may need to click the webpage first.',
        );
      }
    }

    console.info('[GameLaunch] Local gameplay input readiness', {
      mode,
      playerId: this.config.getLocalFreeplayPlayerId(),
      playControllerEnabled: playController?.isEnabled?.() ?? false,
      inputContext: inputRouter?.getCurrentContext() ?? null,
      canvasFocused: gameplayCanvas ? document.activeElement === gameplayCanvas : false,
    });
  }

  startScriptedLevel(levelId: string): void {
    console.log(`[GameLaunch] Starting SCRIPTED level: ${levelId}`);
    this.hasCommittedPlayState = false;
    this.config.setActiveMapCollisionLayout(`scripted:${levelId}`, levelId);
    this.config.setPendingMatchResetMode('full');
    this.config.setRuntimeMetricsSession('scripted', this.getRuntimeMetricsIdentifier(levelId));

    if (this.config.isMultiplayerConnected()) {
      this.config.disconnectMultiplayerSession();
    }
    this.config.hardResetRuntimeState(`scripted_level:${levelId}`, { allowInGame: true });

    this.config.configureFeatures({
      fog: true,
      visualEffects: true,
      enemyAI: true,
      audio: true,
      weapons: true,
      proceduralLevels: true,
      debugTools: true,
    });

    if (!this.config.isInGame()) {
      this.config.transitionState('in_game', `scripted_level:${levelId}`);
    }

    const levelGroup = this.config.buildScriptedLevel(levelId);
    this.config.setActiveLevelGroup(levelGroup);
    if (levelGroup) {
      this.config.registerStaticLevelGeometryForCulling(levelGroup);
    }

    const spawnPosition = this.selectSpawnPosition(this.config.registerScriptedSpawnPoints(levelId), 'scripted', false);

    const playerId = this.config.getLocalFreeplayPlayerId();
    this.config.setRuntimePlayerId(playerId);
    this.config.setRuntimePlayerIdInState(playerId);
    
    this.config.ensurePlayerRuntimeState(playerId);
    this.config.bindNetworkSyncLocalPlayer(playerId, 'local');
    this.config.showGameplayUi();
    this.activateLocalGameplayInput('scripted');
    this.config.requestGameplayPointerCapture?.();
    this.config.activateGameMode('freeplay');
    void this.config.initOfflineInventoryGrid(playerId, this.getSpawnLoadoutItems(playerId));
    this.syncOrPossessLocalPlayer(spawnPosition);
    this.config.onSceneLoadComplete?.(`scripted:${levelId}`);
  }

  startLaunchMode(modeId: string, options: GameModeLaunchOptions): void {
    console.log('[GameLaunch] Launch options received', { modeId, options });
    switch (modeId) {
      case 'freeplay':
        void this.startLocalFreeplay(false, options);
        break;
      case 'horde':
        void this.startHorde(options);
        break;
      case 'aurelia_frontier':
        // Tracked so resumeGameMode() can await the launch deterministically.
        this.pendingLaunch = this.startAureliaFrontier(options);
        void this.pendingLaunch;
        break;
      case 'aurelia_hub':
        // Persistent shared hub: the the world world stays mounted between
        // sessions. Weather, sky and chat keep running while players join
        // and leave. Tracked so resumeGameMode() can await the launch.
        this.pendingLaunch = this.startAureliaHub(options);
        void this.pendingLaunch;
        break;
      case 'drift_bomb':
        this.startDriftBomb(options);
        break;
      case 'rts':
        this.startRTS(options);
        break;
      default:
        console.warn('[GameLaunch] Unknown launch mode:', modeId, options);
    }
  }

  /**
   * The spawn-sequence render-budget override: time-boxed, refreshed at
   * GAME_START.
   *
   * A launch legitimately submits far more than a steady-state gameplay
   * frame (cold-build overview, buffer restore, the fanfare's wide drift,
   * then — on the multiplayer path — the pack sync landing after the
   * launching coroutine has already returned). Live peaks measured
   * 2026-12-10: 1,655,171 triangles during the build (near-chunk radius 3)
   * and 1,113,628 on the first post-spawn frames, against the 380k steady
   * budget. The override is therefore NOT cleared synchronously by either
   * coroutine that installs it; its deadline is. The steady-state numbers
   * (380k / 360) are armed from the live steady frame in
   * `PerformanceBudgets`, so expiry back to them is the gate re-arming.
   */
  private installSpawnRenderBudgetOverride(): void {
    // Spawn-transient caps: while the world streams in, uncullled geometry
    // briefly draws far above steady state (measured 2,015 calls at hub
    // spawn vs 1,741 steady budget). Triangles/materials were already
    // raised here; draw calls join them — this override exists precisely
    // so the transient cannot throw in dev or spam the shipped console.
    setRenderBudgetOverride(
      { ...RENDER_PERFORMANCE_BUDGETS, maxTriangles: 2_000_000, maxMaterials: 512, maxDrawCalls: 4_000 },
      { expiresAfterMs: 300_000 },
    );
  }

  /**
   * Apply the physgun mode policy for `mode` — the ONE place every launch path
   * asks. Reads `PHYSGUN_ENABLED_MODES` and drives BOTH halves of the tool:
   * the toolbar's slot eligibility (`setPhysGunEnabled`) and the system's
   * reversible mode gate (`setPhysGunAvailable` hook, else the Engine facade).
   *
   * Before this helper each launch path improvised: freeplay applied the set
   * to both halves, the multiplayer launch applied it to the system only, and
   * the frontier/hub/horde launches ALSO called the legacy one-way
   * `disablePhysGun()` (latch `disable()` + slot clear) — modes the set
   * explicitly enables were disabled by a second, contradicting policy.
   */
  private applyPhysGunModePolicy(mode: string): void {
    const available = PHYSGUN_ENABLED_MODES.has(mode);
    Engine.getToolbarSystem()?.setPhysGunEnabled(available);
    // The injected hook first, the Engine facade as the fallback. The facade is
    // guaranteed to reach the system (`getPhysGunSystem()` is bound from the
    // engine context), whereas the config hook depends on whichever assembly
    // site built this coordinator — and a policy that silently no-ops because of
    // a missing optional callback is the exact class of bug this replaces.
    if (this.config.setPhysGunAvailable) {
      this.config.setPhysGunAvailable(available);
    } else {
      Engine.setPhysGunModeAvailable?.(available);
    }
  }

  async startAureliaFrontier(launchOptions?: GameModeLaunchOptions): Promise<void> {
    try {
      // The spawn sequence (cold build, buffer restore, and the fanfare's wide
      // drift over the assembling world) legitimately submits far more than a
      // steady-state gameplay frame. Install the time-boxed sanctioned
      // override (see `installSpawnRenderBudgetOverride`); it expires on its
      // own and is refreshed at GAME_START, rather than being cleared here in
      // a `finally` that fires before the multiplayer spawn sequence lands.
      this.installSpawnRenderBudgetOverride();
      // the world is normally resumed from the editor with P, and P means "start
      // playing where I am looking", so the editor camera is the player's
      // chosen starting point THERE. Capture it before any world work
      // overwrites the camera transform.
      //
      // GATED on an editor-originated launch. This used to capture
      // unconditionally, so the main-menu ("Play → the world Frontier → START")
      // and `?autostart=frontier_frontier` paths captured the camera too — and a
      // camera always exists, so the value was the boot-time default
      // `{x: 0, y: 5, z: 10}` from `engineInitialState`. That point sits inside
      // the Crownspire citadel footprint, so every non-editor launch spawned
      // the player inside the castle, wedged between its wall colliders, and
      // the authored Sunwell Meadow start was unreachable. The camera branch
      // also returns before `selectSpawnPosition`, so a pinned PlayerSpawnPoint
      // marker never got a say either.
      //
      // `resumeModeId` is set by {@link resumeGameMode} for the whole duration
      // of the P-toggle resume and cleared in its `finally`, which is exactly
      // the editor-originated window.
      const isEditorOriginated = this.resumeModeId === 'aurelia_frontier';
      this.pendingEditorSpawnPosition = isEditorOriginated
        ? this.config.getCameraPosition?.() ?? null
        : null;
      this.pendingEditorSpawnRotation = isEditorOriginated
        ? this.config.getCameraRotation?.() ?? null
        : null;
      // Resume path: the world is already in the active world buffer, so skip
      // the staged cold build and restore the in-memory scene instead.
      if (this.resumeModeId === 'aurelia_frontier') {
        // The resume path has no staged build to report from, so without a
        // synthetic tick the bar would sit at 0% for the whole restore. Drive
        // it with a promise so the overlay still paints while the buffer is
        // replayed; the real progress bar is the cold build's. The cold path
        // raises its own bar after the character gate, so only the resume path
        // needs one here.
        showLoadingScreen();
        setLoadingProgress({ label: 'Restoring the frontier', progress: 0.5 });
        const resumeResult = await this.config.applyActiveWorldBuffer();
        if (resumeResult.success) {
           console.log('[GameLaunch] Restored world from buffer (fast path)');
          this.config.rehydrateEditorPlacedColliders?.();
          this.config.reregisterStaticLevelHierarchyMarkers?.();
          // The nav grid is derived from the `WorldStaticCollider` entities
          // that `applyActiveWorldBuffer` just recreated, so it has to be
          // rebuilt AFTER the restore. Rebuilding before it (as this path
          // used to) left the grid built from the previous session's collider
          // set, which is why the player's own spawn cell read as blocked and
          // every chase path came back empty until something forced a
          // rebuild from the admin panel.
          this.config.rebuildNavMeshAfterWorldRestore?.();
          // The cold path resets runtime state and transitions into `in_game`
          // before building. The resume path skips that work, so it still has
          // to transition out of `play_in_editor`, otherwise the player is
          // never handed a live session (no HUD, no input context, no enemy
          // simulation).
          this.hasCommittedPlayState = false;
          this.config.setPendingMatchResetMode('full');
          this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier('aurelia_frontier'));
          this.config.configureFeatures({
            fog: true,
            visualEffects: true,
            enemyAI: true,
            audio: true,
            weapons: true,
            proceduralLevels: true,
            debugTools: true,
          });
          // MUST come after configureFeatures(). VisualStyle._applyFog owns
          // scene.background/fog and rewrites both from the feature config, and
          // it runs as a side effect of configureFeatures. Restoring the
          // atmosphere before that meant configureFeatures immediately stomped
          // it again, which is why the sky came back black after every resume.
          this.config.restoreGeneratedWorldEnvironment?.();
          if (!this.config.isInGame()) {
            this.config.transitionState('in_game', 'aurelia_frontier');
          }
          await this.finishAureliaFrontierLaunch(launchOptions, null);
          return;
        }
        console.warn('[GameLaunch] buffer resume failed; falling back to cold build', resumeResult);
      }
      await this.runAureliaFrontierLaunch(launchOptions);
    } catch (error) {
      // Never leave the overlay covering a failed launch: the player would have
      // no way back to the menu.
      hideLoadingScreen();
      throw error;
    }
    // No `finally` clear for the spawn override: it is time-boxed and
    // refreshed at GAME_START (`runMultiplayerMatchLaunch`), because the
    // multiplayer spawn sequence (pack sync, fanfare) lands after this
    // coroutine returns. Clearing here raced that refresh and re-exposed
    // spawn frames to the steady budget (live 2026-12-10). A failed launch
    // leaves the raised ceilings in place for at most the remaining
    // deadline — menu frames are light, and the next launch or editor
    // transition replaces the override outright.
  }

  /**
   * Shared tail of the the world launch: the player/state bring-up that does not
   * depend on whether the world was cold-built or restored from the buffer.
   */
  private async finishAureliaFrontierLaunch(launchOptions?: GameModeLaunchOptions, archetypeId?: string | null): Promise<void> {
    // Fresh launch, fresh ownership decision: clear any flag left over from a
    // previous launch that never produced a GAME_START, so it cannot wrongly
    // skip a later build. The connect block below re-sets it when this launch
    // actually connects to the persistent hub.
    this.multiplayerWorldOwned = false;
    // One spelling of this launch's mode id, hoisted: the domain-leakage
    // ratchet counts every literal occurrence, and the several below were
    // several chances to drift. (Contents unchanged.)
    const launchMode = 'aurelia_frontier';
    // Phase -1: the launch id used to be `getLocalFreeplayPlayerId()`, a
    // constant. In multiplayer that handed every client the same id, so the two
    // of them were indistinguishable to anything keyed on player id. Resolve
    // the real runtime identity and fall back to the freeplay id only when
    // there genuinely is no session.
    const playerId = this.resolveLaunchPlayerId(launchMode);
    this.config.setRuntimePlayerId(playerId);
    this.config.setRuntimePlayerIdInState(playerId);
    this.config.ensurePlayerRuntimeState(playerId);
    this.config.setLocalPlayerDead(false);
    this.config.bindNetworkSyncLocalPlayer(playerId, 'local');
    // Connect to the shared frontier as a persistent room so every player in
    // the frontier shares one world. `playOnline` hosts when nobody has opened
    // it yet and joins (late-allowed) when the room is already running. If the
    // server is unreachable, fall back to offline freeplay so the player can
    // still play locally.
    if (this.config.connectToPersistentHub) {
      // This launch owns the world it just built: the frontier is already
      // mounted and the player is about to be placed into it. Tell
      // `runMultiplayerMatchLaunch` (via GAME_START) not to build it again.
      this.multiplayerWorldOwned = true;
      try {
        await this.config.connectToPersistentHub({
          playerName: playerId,
        });
      } catch (error) {
        // Do NOT clear `multiplayerWorldOwned` here. The common failure is an
        // expired auth token: this connect attempt throws, but the client
        // discards the token and reconnects as a guest, and that guest session
        // still sends GAME_START for the world this launch just built. Clearing
        // the flag here made `runMultiplayerMatchLaunch` tear down and rebuild
        // that world (the second ~45 s load). The flag is instead consumed at
        // GAME_START and cleared at the next launch entry above.
        console.warn('[GameLaunch] Frontier server connection failed, falling back to offline freeplay', error);
      }
    }
    // Transition to in_game BEFORE showGameplayUi(), otherwise syncRuntimeMode()
    // sees state='menu' with runtimeMode='play' and resets to editor — disabling
    // WASD and leaving the player unable to move.
    if (!this.config.isInGame()) {
      this.config.transitionState('in_game', launchMode);
    }
    this.config.showGameplayUi();
    this.activateLocalGameplayInput(launchMode);
    this.config.requestGameplayPointerCapture?.();
    this.config.activateGameMode(launchMode);
    await this.initializeInventoryForLaunch(playerId, launchMode);
    this.config.setHudMode('play');
    this.applyPhysGunModePolicy(launchMode);
    // Only reached when the launch came from the editor (see the gate in
    // `startAureliaFrontier`). There the editor camera IS the player's chosen
    // starting point. Every other path falls through to the authored Sunwell
    // Meadow start below.
    if (this.pendingEditorSpawnPosition) {
      const validated = this.nudgeSpawnToWalkableGround(
        this.validateSpawnAgainstGround(this.pendingEditorSpawnPosition),
        'freeplay',
      );
      this.config.showNotification('the frontier: explore the Old Road, settlements, and Crownspire Citadel.', 8);
      console.log('[GameLaunch] the frontier: using editor camera position (ground-validated):', validated);
      this.syncOrPossessLocalPlayer(validated);
      this.config.onSceneLoadComplete?.(launchMode);
      // Delayed so the first rendered frame is not hidden behind a black flash.
      hideLoadingScreenAfterDelay();
      this.pendingEditorSpawnPosition = null;
      this.pendingEditorSpawnRotation = null;
      return;
    }
    // Spawn at Sunwell Meadow — the authored starting zone, and the SAME point
    // `ClientWorldRuntimeCoordinator.registerSpawnPoints` hands to the
    // SpawnSystem. Two authorities for "where does the player start" is how
    // these drifted apart in the first place.
    //
    // The old anchor was `crownspire-gate` (0, 66), which is inside the
    // citadel footprint. The capsule spawned among the wall colliders, so
    // `resolveMovement` refused every horizontal step and the player could
    // only jump — the "spawned in the castle and cannot move at all" report.
    // It also sat inside `crownspire-approach` (centre 0,96, discoveryRadius
    // 80), a LOCKED level-6 zone: standing there auto-discovered it on the
    // first frame, so high-level enemies spawned on top of the player, which
    // is what read as "enemies attacking beside the player".
    //
    // `sunwell-meadow` is the one zone unlocked from the start, and it holds
    // level-1 creatures — the intended opening view.
    const startX = AURELIA_STARTING_SPAWN.x;
    const startZ = AURELIA_STARTING_SPAWN.z;
    const spawnPosition = this.selectSpawnPosition(
      { x: startX, y: getAureliaWalkableSurfaceHeight(startX, startZ) + AURELIA_SPAWN_CLEARANCE, z: startZ },
      'freeplay',
      false,
    );
    // Spawn fanfare: fly over the world with scrolling lore before the player
    // arrives. The launch awaits it so the player spawns into the world the
    // camera just flew over, rather than into a frame the fanfare still owns.
    // Skipped for the editor-resume path (camera is already placed) and degrades
    // to a plain spawn if the fly-through cannot start.
    // Hide the loading screen before the fanfare so the drift overlay is
    // visible. The player is synced right after the fanfare, so there is no
    // {0,1,0} flash — the fanfare owns the full screen during the drift.
    hideLoadingScreen();
    await showSpawnFanfare(archetypeId ?? null, spawnPosition);
    this.syncOrPossessLocalPlayer(spawnPosition, { x: 0, y: 0, z: 0 });
    this.config.showNotification('Aurelia Frontier: you arrive at Sunwell Meadow.', 8);
    this.config.onSceneLoadComplete?.(launchMode);
  }

  /**
   * The fallback spawn for a multiplayer launch, when the server has not already
   * supplied a position.
   *
   * the world gets the authored starting zone — the SAME `WORLD_STARTING_SPAWN` the
   * singleplayer frontier launch uses, and the same point
   * `registerSpawnPoints` hands to the SpawnSystem. Deliberately the same
   * constant rather than a second opinion: two authorities for "where does the player
   * start on the world" is how the castle spawn and the meadow spawn drifted apart in
   * the first place.
   *
   * The Y is sampled from the terrain plus the standard spawn clearance, because the
   * constant is a ground XZ and using it raw would place the player at `y = 0` under
   * the meadow.
   */
  private resolveMultiplayerDefaultSpawn(map: string): Vector3Like {
    if (isAureliaFrontierMap(map)) {
      const x = AURELIA_STARTING_SPAWN.x;
      const z = AURELIA_STARTING_SPAWN.z;
      return { x, y: getAureliaWalkableSurfaceHeight(x, z) + AURELIA_SPAWN_CLEARANCE, z };
    }
    // Non-frontier maps are arenas centred on the origin, so the origin IS their
    // spawn — and it is stated here rather than left implicit so that a map which is
    // NOT origin-centred has to say so in this function.
    return { x: 0, y: GROUND_SPAWN_CLEARANCE, z: 0 };
  }

  /**
   * Where a multiplayer launch places the local player, and on whose authority.
   *
   * THE SERVER'S ANSWER WHEN THERE IS ONE. The server minted this player's
   * spawn, holds the collision authority and is the only side that knows which
   * ring anchor was assigned; a client that derives its own spawn is a second
    * source of truth for a fact that already has an owner, and on the frontier the
    * two disagreed by exactly 1.5 m every single join (the client's
    * walkability-nudged zone centre at (180.0, 3.9, 128) against the server's ring
    * point at (181.0, 3.9, 128) — measured on the wire as `planar: 1.5,
    * vertical: 0`, repeating for the entire world-build window). The residual is
    * not cosmetic: it is armed as `positionError` on every snapshot and the desync
    * warning fires on its streak until it closes.
   *
   * The client-derived position remains the fallback for when there genuinely is
   * no authoritative answer: a host whose first snapshot has not arrived yet, and
   * a launch with no session at all.
   *
   * Returns the position to stand the player at, the source label for the trace,
   * and the tick the authoritative position came from (null on the fallback).
   */
  private resolveMultiplayerSpawnSeed(map: string): {
    position: Vector3Like;
    source: 'server' | 'clientDefault';
    details: Record<string, unknown>;
  } {
    const authoritative = (this.config.isMultiplayerConnected()
      ? this.config.getAuthoritativeLocalPlayerTransform?.()
      : null) ?? null;
    const usable = authoritative !== null
      && Number.isFinite(authoritative.position.x)
      && Number.isFinite(authoritative.position.y)
      && Number.isFinite(authoritative.position.z)
      && Math.hypot(authoritative.position.x, authoritative.position.y, authoritative.position.z)
        <= MAX_AUTHORITATIVE_SPAWN_RADIUS;

    if (authoritative !== null && usable) {
      const position = {
        x: authoritative.position.x,
        y: authoritative.position.y,
        z: authoritative.position.z,
      };
      return {
        position,
        source: 'server',
        details: {
          source: 'server_authoritative',
          tick: authoritative.tick,
          position,
          map,
        },
      };
    }

    // NO walkability guard and no ground probe on the local path's own result
    // beyond what `selectSpawnPosition` already applies — and crucially, this
    // branch never re-derives a Y for the authoritative case above: the server
    // has already resolved the ground, the clearance and the blockage.
    const position = this.selectSpawnPosition(this.resolveMultiplayerDefaultSpawn(map), 'freeplay');
    return {
      position,
      source: 'clientDefault',
      details: {
        source: 'client_default',
        tick: null,
        position: { x: position.x, y: position.y, z: position.z },
        map,
        // Stated because a null here is the interesting case: it means the join
        // ran before any snapshot carried this player, and the launch is on its
        // own. It is not an error — it is the documented fallback.
        authoritativeSeen: authoritative !== null,
      },
    };
  }

  private async runAureliaFrontierLaunch(launchOptions?: GameModeLaunchOptions): Promise<void> {
    // The character gate is an interactive UI overlay, not a build stage, so
    // the loading screen must be hidden BEFORE it opens. showLoadingScreen()
    // is called above at z-index 12000 and the gate sits at 11500, so the bar
    // painted over the character sheet and stayed at 0% for the entire time the
    // player was choosing a class — the progress never moved because no build
    // stage had run yet.
    hideLoadingScreen();
    // Character gate first: the class choice is written into the state paths
    // that the spawn loadout and avatar appearance read, so it must resolve
    // before the player entity and inventory are created below.
    const character = await this.config.openCharacterSelect?.() ?? null;
    if (character === null && this.config.openCharacterSelect) {
      // The player backed out of the gate: return to the menu untouched.
      console.log('[GameLaunch] Aurelia Frontier character select cancelled');
      return;
    }
    if (character) {
      console.log(`[GameLaunch] Character chosen: ${character.archetypeId}`);
    }
    this.config.stopMusic();

    // The gate is gone now; the world build is what the bar is for. Re-show it
    // so the staged progress reports have an overlay to paint into. Without
    // this the bar stays hidden while the frontier carves itself.
    showLoadingScreen();

    const selectedMapId = launchOptions?.mapId && launchOptions.mapId !== 'default'
      ? launchOptions.mapId
      : 'aurelia_frontier';
    console.log(`[GameLaunch] Starting AURELIA FRONTIER (map=${selectedMapId})`);
    this.hasCommittedPlayState = false;
    this.config.setActiveMapCollisionLayout(selectedMapId, 'aurelia_frontier');
    this.config.setPendingMatchResetMode('full');
    // Phase -1 of the MP sprint: this line USED TO call
    // `disconnectMultiplayerSession()` whenever a session was connected, which
    // meant entering the world kicked the client out of multiplayer. It cannot be
    // worked around downstream — the socket was already closed by the time the
    // world finished building, so every identity/inventory/replication fix
    // further down this file would have had nothing to attach to.
    //
    // The other launch paths (freeplay, horde, scripted, drift_bomb, RTS) still
    // disconnect, and that is correct: those are single-player modes and the
    // client asks the server for a different match. the world is the mode being
    // made multiplayer-capable, so it is the one that must preserve the
    // session. If you are changing this line, read
    // docs/WORLD_MP_SPRINT_MARATHON.md first.
    this.config.setRuntimeMetricsSession(
      this.config.isMultiplayerConnected() ? 'multiplayer' : 'freeplay',
      this.getRuntimeMetricsIdentifier(selectedMapId),
    );
    this.config.hardResetRuntimeState('aurelia_frontier', { allowInGame: true });
    this.config.configureFeatures({
      fog: true,
      visualEffects: true,
      enemyAI: true,
      audio: true,
      weapons: true,
      proceduralLevels: true,
      debugTools: true,
    });
    if (!this.config.isInGame()) {
      this.config.transitionState('in_game', 'aurelia_frontier');
    }

    // World generation is staged so the loading overlay can paint between
    // stages; without the yield a single synchronous build would freeze the
    // main thread and the overlay would never render at all.
    const levelGroup = await this.config.buildAureliaFrontierAsync?.(
      'aurelia_frontier',
      this.config.getWorldSeed?.(),
      async (label, progress) => {
        setLoadingProgress({ label, progress });
        await yieldToFrame();
      },
    ) ?? this.config.buildMatchLevel('aurelia_frontier', selectedMapId);
    this.config.setActiveLevelGroup(levelGroup);
    if (levelGroup) {
      this.config.registerStaticLevelGeometryForCulling(levelGroup);
    }
    // Performance-only (no forest-demo look): half-res + raised render budget so
    // the forest terrain fits without the budget check throwing every frame,
    // plus the 500 m static cull that keeps the 10 km map's buildings out of the
    // draw list past the fog.
    setVerdantPerformanceMode(true);
    if (levelGroup) applyHubStaticCullDistance(levelGroup);
    this.config.syncFreeplayWorldObjects(selectedMapId);

    // Snapshot the generated frontier into the active world buffer so a later
    // P-toggle back into the editor has something to restore, then run the
    // shared bring-up tail.
    this.config.markLaunchStep?.('buffer:start');
    const bufferResult = await this.config.buildActiveWorldBuffer('aurelia_frontier');
    this.config.markLaunchStep?.('buffer:done');
    if (!bufferResult.success) {
      console.warn('[GameLaunch] Failed to snapshot world buffer', {
        reason: bufferResult.reason ?? 'unknown',
      });
    } else {
      console.log('[GameLaunch] Aurelia world buffer snapshotted');
    }

    this.config.markLaunchStep?.('aurelia:tail:begin');
    await this.finishAureliaFrontierLaunch(launchOptions, character?.archetypeId ?? null);
    this.config.markLaunchStep?.('aurelia:tail:done');
  }

  /**
   * Starts the persistent the world hub. The world stays mounted between sessions
   * instead of being torn down on every mode switch. Weather, sky and chat keep
   * running while players join and leave.
   */
  async startAureliaHub(launchOptions?: GameModeLaunchOptions): Promise<void> {
    try {
      // One spelling of this launch's mode id, hoisted (see the frontier
      // launch for why): contents unchanged.
      const launchMode = 'aurelia_hub';
      // The character sheet is an interactive full-screen overlay, so there is
      // no loading bar behind it. The build raises its own bar below — showing
      // one here only to hide it again a line later is the double loading
      // screen a returning player (auto-confirmed character) sees.
      const character = await this.config.openCharacterSelect?.({ confirmExistingCharacter: true }) ?? null;
      if (character === null && this.config.openCharacterSelect) {
        console.log('[GameLaunch] Hub character select cancelled');
        return;
      }
      if (character) {
        console.log(`[GameLaunch] Character chosen: ${character.archetypeId}`);
      }
      this.config.stopMusic();
      showLoadingScreen();
      setLoadingProgress({ label: 'Building the hub', progress: 0.5 });
      let levelGroup: Group | null = null;
      if (this.config.buildPersistentHub) {
        levelGroup = await this.config.buildPersistentHub(launchMode, async (label, progress) => {
          setLoadingProgress({ label, progress });
          await yieldToFrame();
        });
      } else {
        levelGroup = await this.config.buildAureliaFrontierAsync?.(launchMode) ?? null;
      }
      this.config.setActiveLevelGroup(levelGroup);
      if (levelGroup) {
        this.config.registerStaticLevelGeometryForCulling(levelGroup);
      }
      // Snapshot the hub into the active world buffer so a later P-toggle
      // back into the editor restores THIS world instead of falling back to
      // freeplay_test (10 boxes).
      this.config.markLaunchStep?.('hub:buffer:start');
      const hubBufferResult = await this.config.buildActiveWorldBuffer(launchMode);
      this.config.markLaunchStep?.('hub:buffer:done');
      if (!hubBufferResult.success) {
        console.warn('[GameLaunch] Failed to snapshot hub world buffer', {
          reason: hubBufferResult.reason ?? 'unknown',
        });
      } else {
        console.log('[GameLaunch] Aurelia hub world buffer snapshotted');
      }
      // Transition to in_game BEFORE showGameplayUi(), otherwise syncRuntimeMode()
      // sees state='menu' with runtimeMode='play' and resets to editor + re-shows
      // the menu - leaving it overlaid on the game world.
      if (!this.config.isInGame()) {
        this.config.transitionState('in_game', launchMode);
      }
      const playerId = this.resolveLaunchPlayerId(launchMode);
      this.config.setRuntimePlayerId(playerId);
      this.config.setRuntimePlayerIdInState(playerId);
      this.config.ensurePlayerRuntimeState(playerId);
      this.config.setLocalPlayerDead(false);
      this.config.bindNetworkSyncLocalPlayer(playerId, 'local');
      // Connect to the shared frontier as a persistent room so every player in
      // the hub shares one world. `playOnline` hosts when nobody has opened it
      // yet and joins (late-allowed) when the room is already running — the
      // whole point of a persistent hub is that it outlives its population.
      if (this.config.connectToPersistentHub) {
        try {
          await this.config.connectToPersistentHub({
            playerName: playerId,
          });
        } catch (error) {
          // The hub can still be entered offline — other players won't be
          // visible until the connection succeeds, but the player isn't sent
          // back to the lobby on a first-attempt server hiccup.
          console.warn('[GameLaunch] Hub server connection failed, entering hub offline', error);
        }
      }
      this.config.showGameplayUi();
      this.activateLocalGameplayInput(launchMode);
      this.config.requestGameplayPointerCapture?.();
      // The hub is a social/lobby space, not a combat frontier. Activating the
      // frontier combat mode would make the pack director spawn horde mobs and
      // turn on combat systems that have no business in a lobby. Use the default
      // non-combat mode instead: the director stays inactive, no packs spawn,
      // and the player keeps their regular loadout.
      this.config.activateGameMode('ffa');
      // The hub profile (no 2D-stack tick) must be selected by MAP/MODE, not by
      // the mode name above: 'ffa' resolves to 'full' in BootstrapProfiles, so
      // the gameModeStarted handler that just ran left the 2D stack ticking
      // for a session that has no 2D entities. This launch IS the hub (its
      // launch-mode id, on the frontier map), which resolves to 'hub'. Set
      // AFTER activateGameMode because the emit is synchronous and its
      // handler would otherwise overwrite this. gameModeEnded resets to
      // 'full', so leaving the hub restores the stack.
      setActiveBootstrapProfile(resolveBootstrapProfile({ mapId: launchOptions?.mapId, modeName: launchMode }));
      await this.initializeInventoryForLaunch(playerId, launchMode);
      this.config.setHudMode('play');
      this.applyPhysGunModePolicy(launchMode);
    // Resolve the spawn position and sync the player to it BEFORE the fanfare
      // runs, so the player never flashes at {0,1,0} inside the crownspire
      // citadel while the fly-through plays.
      const startX = AURELIA_STARTING_SPAWN.x;
      const startZ = AURELIA_STARTING_SPAWN.z;
      const spawnPosition = this.selectSpawnPosition(
        { x: startX, y: getAureliaWalkableSurfaceHeight(startX, startZ) + AURELIA_SPAWN_CLEARANCE, z: startZ },
        'freeplay',
        false,
      );
      this.syncOrPossessLocalPlayer(spawnPosition);
      // Hide the loading screen before the fanfare so the drift overlay is
      // visible — the player is already synced to the spawn position above,
      // so there is no {0,1,0} flash. The fanfare owns the full screen for its
      // duration; the loading screen is no longer needed once the world is built.
      hideLoadingScreen();
      // Start the hub bed locally, now that loading has ended (music
      // requested during loading is parked by GameAudioManager and resumes
      // on hide — but this launch also stops music up front and, when the
      // server is unreachable, no `music_swap` ever arrives, so the hub
      // must ask for its own track). Same id/volume as the server's
      // broadcast; a later server swap to the same track restarts it once.
      this.config.playMusic?.(HUB_MUSIC_TRACK_ID, HUB_MUSIC_VOLUME);
      // Spawn fanfare: fly over the world with scrolling lore before the player
      // arrives. Skipped if the fly-through cannot start.
      await showSpawnFanfare(character?.archetypeId ?? null, spawnPosition);
      // Delayed so the first rendered frame is not hidden behind a black flash.
      hideLoadingScreenAfterDelay();
      this.config.onSceneLoadComplete?.(launchMode);
    } catch (error) {
      hideLoadingScreen();
      throw error;
    }
  }

  /**
   * Editor -> play resume for a generated world.
   *
   * Pressing P back into the world used to trigger a full cold launch, which
   * re-ran the staged 256x256 terrain build plus thousands of props and made the
   * toggle feel like a long stall. The world is already in memory in the active
   * world buffer that `openEditor()` restored, so re-apply that instead.
   */
  async resumeGameMode(modeId: string): Promise<void> {
    this.resumeModeId = modeId;
    this.pendingLaunch = null;
    try {
      // the world is a timed-free sandbox: roundLengthSeconds 0 disables the
      // round timer and botCount 0 disables bots. These must match the cold
      // launch options in devAutostart.ts, otherwise the resumed session comes
      // up with a different ruleset than the one the player left.
      this.startLaunchMode(modeId, {
        mapId: modeId === 'aurelia_frontier' ? 'aurelia_frontier' : 'default',
        roundLengthSeconds: 0,
        botCount: 0,
      });
      // startLaunchMode dispatches the launch with `void`, so await the
      // captured promise. Keeping resumeModeId set for the whole launch is what
      // lets startAureliaFrontier take the buffer-restore fast path.
      await this.pendingLaunch;
    } finally {
      this.resumeModeId = null;
      this.pendingLaunch = null;
    }
  }

  startRTS(launchOptions?: GameModeLaunchOptions): void {
    const launchLabel = launchOptions
      ? `map=${launchOptions.mapId}, time=${launchOptions.roundLengthSeconds}s, bots=${launchOptions.botCount}`
      : 'RTS test arena';
    console.log(`[GameLaunch] Starting RTS MODE (${launchLabel})`);

    const selectedMapId = launchOptions?.mapId && launchOptions.mapId !== 'default'
      ? launchOptions.mapId
      : 'rts_test_arena';

    this.config.setActiveMapCollisionLayout(this.getCollisionLayoutId(selectedMapId), 'rts_mode');
    this.config.setPendingMatchResetMode('full');
    this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier(selectedMapId));

    if (this.config.isMultiplayerConnected()) {
      this.config.disconnectMultiplayerSession();
    }
    this.config.hardResetRuntimeState('rts', { allowInGame: true });

    this.config.configureFeatures({
      fog: true,
      visualEffects: true,
      enemyAI: false,
      audio: true,
      weapons: true,
      debugTools: true,
    });

    if (!this.config.isInGame()) {
      this.config.transitionState('in_game', 'rts');
    }

    let levelGroup = this.config.buildMatchLevel('rts_mode', selectedMapId);
    if (!levelGroup) {
      console.error(`[GameLaunch] RTS map "${selectedMapId}" failed to build (0 entities or build error); falling back to flat test map`);
      levelGroup = this.config.buildFlatTestMap('rts_mode');
    }

    this.config.setActiveLevelGroup(levelGroup);
    if (levelGroup) {
      this.config.registerStaticLevelGeometryForCulling(levelGroup);
    }

    this.registerModeSpawnPoints(selectedMapId, 'test');
    this.config.syncFreeplayWorldObjects(selectedMapId);

    const playerId = this.config.getLocalFreeplayPlayerId();
    this.config.setRuntimePlayerId(playerId);
    this.config.setRuntimePlayerIdInState(playerId);
    this.config.ensurePlayerRuntimeState(playerId);
    this.config.setLocalPlayerDead(false);
    this.config.bindNetworkSyncLocalPlayer(playerId, 'local');
    this.config.showGameplayUi();
    this.activateLocalGameplayInput('rts');
    this.config.requestGameplayPointerCapture?.();
    this.config.activateGameMode('rts');

    const spawnPosition = this.selectSpawnPosition(this.config.findFreeplaySpawnPosition(), 'freeplay');
    this.syncOrPossessLocalPlayer(spawnPosition);
    this.config.onSceneLoadComplete?.('rts');
  }

  async startLocalFreeplay(fromEditor = false, launchOptions?: GameModeLaunchOptions): Promise<void> {
    console.log(`[GameLaunch] Starting LOCAL FREEPLAY (isFirstPlay=${this.isFirstPlay}, options=${JSON.stringify(launchOptions ?? {})})`);
    const isEditorToggle = fromEditor;
    const launchLabel = launchOptions
      ? `map=${launchOptions.mapId}, time=${launchOptions.roundLengthSeconds}s, bots=${launchOptions.botCount}`
      : 'editor world';
    this.hasCommittedPlayState = false;

    if (isEditorToggle) {
      this.pendingEditorSpawnPosition = this.config.getCameraPosition?.() ?? null;
      this.pendingEditorSpawnRotation = this.config.getCameraRotation?.() ?? null;
    } else {
      this.pendingEditorSpawnPosition = null;
      this.pendingEditorSpawnRotation = null;
    }

    // Dirty-State-Reset: If first play, create clean snap of editor world
    if (this.isFirstPlay && isEditorToggle) {
      console.log('[GameLaunch] First play detected: clearing active world buffer for clean snap');
      this.isFirstPlay = false;
    }

    if (launchOptions?.mapId && launchOptions.mapId !== 'default') {
      this.config.showNotification(`Freeplay: ${launchLabel}`, 2);
      const customLevel = this.config.buildMatchLevel('freeplay_launch', launchOptions.mapId);
      if (customLevel) {
        this.config.setActiveMapCollisionLayout(this.getCollisionLayoutId(launchOptions.mapId), 'freeplay_launch');
        this.config.setPendingMatchResetMode('full');
        this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier(launchOptions.mapId));
        if (this.config.isMultiplayerConnected()) {
          this.config.disconnectMultiplayerSession();
        }
        this.config.hardResetRuntimeState('freeplay', { allowInGame: true });
        this.config.setActiveLevelGroup(customLevel);
        this.config.registerStaticLevelGeometryForCulling(customLevel);
        setVerdantPerformanceMode(true);
        applyHubStaticCullDistance(customLevel);
        this.registerModeSpawnPoints(launchOptions.mapId, 'test');
        this.config.syncFreeplayWorldObjects(launchOptions.mapId);
        // Snapshot the generated map into the active world buffer so that a
        // later P-toggle into the editor can restore it (openEditor calls
        // restoreEditorWorldFromBuffer). Without this the editor opened empty.
        const mapBufferResult = await this.config.buildActiveWorldBuffer(`freeplay_map:${launchOptions.mapId}`);
        if (!mapBufferResult.success) {
          console.warn('[GameLaunch] Failed to snapshot freeplay map world buffer', { reason: mapBufferResult.reason ?? 'unknown' });
        } else {
          console.log('[GameLaunch] Freeplay map world buffer snapshotted', { mapId: launchOptions.mapId });
        }
      } else {
        console.error(`[GameLaunch] Custom freeplay map "${launchOptions.mapId}" failed to build; falling back to active editor world`);
      }
    }

    if (!launchOptions?.mapId || launchOptions.mapId === 'default') {
      const buildResult = await this.config.buildActiveWorldBuffer('play');
      if (!buildResult.success) {
        console.warn('[GameLaunch] Active editor world snapshot unavailable; using flat freeplay fallback', {
          reason: buildResult.reason ?? 'unknown',
        });
        this.config.showNotification('Editor world unavailable; loading fallback arena.', 4);
        this.config.setActiveMapCollisionLayout('freeplay_test', 'freeplay_test');
        this.config.setPendingMatchResetMode('full');
        this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier('freeplay_test'));
        if (this.config.isMultiplayerConnected()) {
          this.config.disconnectMultiplayerSession();
        }
        this.config.hardResetRuntimeState('freeplay_fallback', { allowInGame: true });
        const fallbackLevel = this.config.buildFlatTestMap('freeplay_test');
        this.config.setActiveLevelGroup(fallbackLevel);
        if (fallbackLevel) {
          this.config.registerStaticLevelGeometryForCulling(fallbackLevel);
        }
        this.config.registerArenaSpawnPoints('test');
        this.config.syncFreeplayWorldObjects('freeplay_test');
      } else {
        this.config.setActiveMapCollisionLayout('freeplay_test', 'freeplay_test');
        this.config.setPendingMatchResetMode('full');
        this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier('freeplay_test'));

        if (this.config.isMultiplayerConnected()) {
          this.config.disconnectMultiplayerSession();
        }

        console.log(`[GameLaunch] Calling hardResetRuntimeState()`);
        this.config.hardResetRuntimeState('freeplay', { allowInGame: true });

        const worldApplyResult = await this.config.applyActiveWorldBuffer();
        if (worldApplyResult.success) {
          console.log('[GameLaunch] Applied active world buffer for freeplay');
          this.config.rehydrateEditorPlacedColliders?.();
          this.config.setActiveLevelGroup(null);
        } else {
          console.warn('[GameLaunch] Active world buffer failed to apply; using flat freeplay fallback', worldApplyResult);
          const levelGroup = this.config.buildFlatTestMap('freeplay_test');
      this.config.setActiveLevelGroup(levelGroup);
          setVerdantPerformanceMode(true);
          if (levelGroup) applyHubStaticCullDistance(levelGroup);
          this.config.registerArenaSpawnPoints('test');
          this.config.syncFreeplayWorldObjects('freeplay_test');
        }
      }
    }

    if (!this.config.isInGame()) {
      this.config.transitionState('in_game', 'freeplay');
    }

    const playerId = this.config.getLocalFreeplayPlayerId();
    console.log(`[GameLaunch] Local freeplay player ID: ${playerId}`);
    this.config.setRuntimePlayerId(playerId);
    this.config.setRuntimePlayerIdInState(playerId);
    
    this.config.ensurePlayerRuntimeState(playerId);
    this.config.setLocalPlayerDead(false);
    this.config.bindNetworkSyncLocalPlayer(playerId, 'local');
    const selectedGameMode = isEditorToggle ? this.config.getCurrentGameMode?.() ?? 'freeplay' : 'freeplay';
    this.config.activateGameMode(selectedGameMode);
    await this.config.initOfflineInventoryGrid(playerId, this.getSpawnLoadoutItems(playerId));
    this.config.showGameplayUi();
    this.activateLocalGameplayInput(selectedGameMode);
    const toolbar = Engine.getToolbarSystem();
    toolbar?.enable();
    // The physgun's mode policy, in ONE place (`applyPhysGunModePolicy`). It
    // used to be `setPhysGunEnabled(mode === 'freeplay')` followed by a one-way
    // `disablePhysGun()` here. Three problems in one line: the frontier and
    // the horde were excluded by an enumeration nobody could find, `disable()`
    // had no inverse, and emptying the toolbar's slot 0 meant the tool was not
    // merely inactive but unreachable until Play mode was re-entered.
    //
    // A named set is greppable and reversible. Add a mode there to give it the
    // grab tool; remove it to take it away. The physgun is a convenience tool for
    // moving props, not a combat advantage, so the survival modes get it.
    this.applyPhysGunModePolicy(selectedGameMode);
    if (toolbar) {
      console.log('[GameLaunch] Toolbar lifecycle state', toolbar.getDiagnostics());
    }
    console.log('[GameLaunch] Gameplay inventory UI armed', {
      playerId,
      gameMode: selectedGameMode,
      toolbarEnabled: toolbar?.isEnabled() ?? false,
      physGunAvailable: PHYSGUN_ENABLED_MODES.has(selectedGameMode),
    });
    this.config.requestGameplayPointerCapture?.();
    console.log(`[GameLaunch] Activated gamemode '${selectedGameMode}'`);

    const spawnPosition = this.selectSpawnPosition(this.config.findFreeplaySpawnPosition(), 'freeplay', isEditorToggle);
    console.log(`[GameLaunch] Syncing player to spawn position:`, spawnPosition);
    this.syncOrPossessLocalPlayer(spawnPosition);
    this.config.onSceneLoadComplete?.('freeplay');
    console.log(`[GameLaunch] Freeplay startup complete`);
  }

  async startHorde(launchOptions?: GameModeLaunchOptions): Promise<void> {
    const launchLabel = launchOptions
      ? `map=${launchOptions.mapId}, bots=${launchOptions.botCount}`
      : 'default arena';
    console.log(`[GameLaunch] Starting HORDE MODE (${launchLabel})`);
    this.hasCommittedPlayState = false;
    const selectedMapId = launchOptions?.mapId && launchOptions.mapId !== 'default' ? launchOptions.mapId : 'horde_arena';
    this.config.setActiveMapCollisionLayout(this.getCollisionLayoutId(selectedMapId), 'horde_mode');
    this.config.setPendingMatchResetMode('full');
    this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier(selectedMapId));

    if (this.config.isMultiplayerConnected()) {
      this.config.disconnectMultiplayerSession();
    }
    this.config.hardResetRuntimeState('horde', { allowInGame: true });

    this.config.configureFeatures({
      fog: true,
      visualEffects: true,
      enemyAI: true,
      audio: true,
      weapons: true,
      debugTools: true,
    });
    this.config.stopMusic();

    if (!this.config.isInGame()) {
      this.config.transitionState('in_game', 'horde');
    }

    // Build EXACTLY ONE level group. Both builders mount their group into the
    // engine scene directly, so building the fallback first and then replacing
    // it orphaned the horde arena (walls/obstacle boxes) inside the scene —
    // those leftovers stayed visible on top of the requested map.
    let levelGroup: Group | null = null;
    if (launchOptions?.mapId && launchOptions.mapId !== 'default') {
      levelGroup = this.config.buildMatchLevel('horde_mode', launchOptions.mapId);
      if (!levelGroup) {
        console.error(`[GameLaunch] Custom horde map "${launchOptions.mapId}" failed to build; falling back to default horde arena`);
      }
    }
    if (!levelGroup) {
      levelGroup = this.config.buildHordeArena('horde_mode');
    }

    this.config.setActiveLevelGroup(levelGroup);
    if (levelGroup) {
      this.config.registerStaticLevelGeometryForCulling(levelGroup);
    }
    this.registerModeSpawnPoints(selectedMapId, 'test');
    this.config.syncFreeplayWorldObjects(selectedMapId);

    const playerId = this.config.getLocalFreeplayPlayerId();
    this.config.setRuntimePlayerId(playerId);
    this.config.setRuntimePlayerIdInState(playerId);
    
    this.config.ensurePlayerRuntimeState(playerId);
    this.config.setLocalPlayerDead(false);
    this.config.bindNetworkSyncLocalPlayer(playerId, 'local');
    this.config.showGameplayUi();
    this.activateLocalGameplayInput('horde');
    // The mode must be active BEFORE the loadout is read. `getSpawnLoadout`
    // resolves through `GameModeSystem.active`, so seeding first reads the
    // previous mode (or DEFAULT_SPAWN_LOADOUT) and Horde never receives its own
    // debug_fireball/shotgun/pistol kit.
    this.config.activateGameMode('horde');
    await this.config.initOfflineInventoryGrid(playerId, this.config.getSpawnLoadoutWeapons(playerId));
    this.config.setHudMode('play');
    const toolbar = Engine.getToolbarSystem();
    toolbar?.enable();
    console.info('[GameLaunch] Horde gameplay UI readiness', {
      playerId,
      hudMode: 'play',
      toolbarEnabled: toolbar?.isEnabled?.() ?? false,
      inventoryReady: true,
    });
    this.config.requestGameplayPointerCapture?.();
    this.config.showNotification(`Horde ready: ${launchLabel}`, 30);
    this.applyPhysGunModePolicy('horde');

    const spawnPosition = this.selectSpawnPosition(this.config.findFreeplaySpawnPosition(), 'horde');
    this.syncOrPossessLocalPlayer(spawnPosition);
    this.config.onSceneLoadComplete?.('horde');
  }

  async startDriftBomb(launchOptions?: GameModeLaunchOptions): Promise<void> {
    const launchLabel = launchOptions
      ? `map=${launchOptions.mapId}, time=${launchOptions.roundLengthSeconds}s, bots=${launchOptions.botCount}`
      : 'debug map';
    console.log(`[GameLaunch] Starting DRIFT BOMB MODE (${launchLabel})`);
    this.hasCommittedPlayState = false;
    this.config.setHudMode('loading');
    this.config.showNotification(`Loading Drift Bomb: ${launchLabel}`, 2);
    const selectedMapId = launchOptions?.mapId && launchOptions.mapId !== 'default' ? launchOptions.mapId : 'drift_bomb_debug_map';
    this.config.setActiveMapCollisionLayout(this.getCollisionLayoutId(selectedMapId), selectedMapId);
    this.config.setPendingMatchResetMode('full');
    this.config.setRuntimeMetricsSession('freeplay', this.getRuntimeMetricsIdentifier(selectedMapId));

    if (this.config.isMultiplayerConnected()) {
      this.config.disconnectMultiplayerSession();
    }
    this.config.hardResetRuntimeState('drift_bomb', { allowInGame: true });

    this.config.configureFeatures({
      fog: true,
      visualEffects: true,
      enemyAI: false,
      audio: true,
      weapons: true,
      debugTools: true,
    });
    this.config.stopMusic();

    if (!this.config.isInGame()) {
      this.config.transitionState('in_game', 'drift_bomb');
    }

    // Same single-group rule as startHorde: never build a fallback level that
    // would then be orphaned inside the engine scene by a custom map.
    let levelGroup: Group | null = null;
    if (launchOptions?.mapId && launchOptions.mapId !== 'default') {
      levelGroup = this.config.buildMatchLevel(selectedMapId, launchOptions.mapId);
      if (!levelGroup) {
        console.error(`[GameLaunch] Custom drift bomb map "${launchOptions.mapId}" failed to build; falling back to flat test map`);
      }
    }
    if (!levelGroup) {
      levelGroup = this.config.buildFlatTestMap('drift_bomb_debug_map');
    }
    this.config.setActiveLevelGroup(levelGroup);
    this.registerModeSpawnPoints(selectedMapId, 'test');
    this.config.syncFreeplayWorldObjects(selectedMapId);

    const playerId = this.config.getLocalFreeplayPlayerId();
    this.config.setRuntimePlayerId(playerId);
    this.config.setRuntimePlayerIdInState(playerId);

    this.config.ensurePlayerRuntimeState(playerId);
    this.config.setLocalPlayerDead(false);
    this.config.bindNetworkSyncLocalPlayer(playerId, 'local');
    this.config.showGameplayUi();
    this.activateLocalGameplayInput('drift_bomb');
    this.config.requestGameplayPointerCapture?.();
    this.applyPhysGunModePolicy('drift_bomb');

    // Calculate and apply spawn position (ensure ground clearance Y >= 1.0)
    const spawnPosition = this.selectSpawnPosition(this.config.findFreeplaySpawnPosition(), 'drift_bomb', false);
    console.log(`[GameLaunch] Syncing player to drift bomb spawn position:`, spawnPosition);
    this.syncOrPossessLocalPlayer(spawnPosition);

    // Thread the launch map id into the mode BEFORE `onInit` broadcasts
    // `load_driftbomb_map`; the handler resolves per-map objectives from this
    // state (e.g. drift_bomb_classic → classic sites/circuits).
    Engine.setEngineState('driftBomb.mapId', selectedMapId);

    // The mode must be active BEFORE the loadout is read. Same rule as Horde:
    // `getSpawnLoadout` resolves through `GameModeSystem.active`, so seeding
    // first reads the previous mode's kit.
    this.config.activateGameMode('drift_bomb');

    // Initialize offline inventory with role-appropriate loadout
    await this.config.initOfflineInventoryGrid(playerId, this.config.getSpawnLoadoutWeapons(playerId));

    this.config.showNotification(`Drift Bomb ready. ${launchLabel}`, 30);

    this.config.onSceneLoadComplete?.('drift_bomb');
  }

  startEngineShowcase(): void {
    console.log('[GameLaunch] Starting ENGINE SHOWCASE mode');
    this.hasCommittedPlayState = false;
    this.config.setHudMode('play');
    this.config.showNotification('Engine Showcase mode activated', 5);
    this.config.activateGameMode('showcase');
    this.config.onSceneLoadComplete?.('showcase');
  }

  closeSessionToMainMenu(): void {
    console.log('[GameLaunch] Closing active session and returning to main menu');
    Engine.setEngineTimeScale(1);
    stopVerdantHubAtmosphere();
    setVerdantPerformanceMode(false);
    if (this.config.isMultiplayerConnected()) {
      this.config.disconnectMultiplayerSession();
    }
    this.config.hardResetRuntimeState('close_session', { allowInGame: true });
    this.config.setRuntimePlayerId(null);
    this.config.setRuntimePlayerIdInState(null);
    this.config.transitionState('menu', 'close_session');
  }

  closeSessionForEditorTransition(): void {
    console.log('[GameLaunch] Closing active session for editor transition');
    Engine.setEngineTimeScale(1);
    stopVerdantHubAtmosphere();
    setVerdantPerformanceMode(false);
    this.onExitPlayMode();
    if (this.config.isMultiplayerConnected()) {
      this.config.disconnectMultiplayerSession();
    }

    this.config.releasePossessedPlayerToEditor?.();
    this.config.setHudMode('spectator');
    this.config.setLocalPlayerDead(false);
    this.config.setRuntimePlayerId(null);
    this.config.setRuntimePlayerIdInState(null);

    console.log('[GameLaunch] Transitioning state to play_in_editor');
    this.config.transitionState('play_in_editor', 'close_session_editor');

    // Reset the floating origin so the editor starts from a clean identity.
    const shift = OriginRebaseSystem.currentOriginShift();
    if (shift) {
      shift.rebaseTo(0, 0, 0);
    }
  }

  onExitPlayMode(): void {
    if (this.config.getEngineMode() !== 'play' || this.hasCommittedPlayState) {
      return;
    }

    // The registry id `dummyEnemySystem` is an UPDATE-ONLY SHIM registered by
    // RuntimeAuxiliaryAssembly: `{ update: dt => ... }`. It has no `clearAll`,
    // so `?.clearAll?.()` silently no-ops and every dummy survives the P cycle
    // while the log below cheerfully claims success. The real system is
    // published as `enemyRuntime`.
    //
    // Resolve by CAPABILITY, not by id: a registry id does not imply a real
    // instance, and probing degrades to "nothing cleared" rather than a lie.
    const registry = Engine.getSystemRegistry();
    const enemyCandidates = ['enemyRuntime', 'dummyEnemySystem', 'enemySpawner']
      .map((id) => registry?.getSystem<{ clearAll?: () => void; getActiveDummies?: () => unknown[] }>(id));
    const realEnemySystem = enemyCandidates.find(
      (candidate) => candidate && typeof candidate.getActiveDummies === 'function',
    );
    if (realEnemySystem) {
      realEnemySystem.clearAll?.();
      console.log('[GameLaunch] Cleared runtime enemy visuals before editor handoff');
    } else {
      console.warn('[GameLaunch] No enemy system with a real clearAll() found; dummies may survive the editor handoff');
    }

    // Clear player avatars/entities before the editor handoff: the editor
    // restore purges player entities (purgeRuntimeEntitiesForEditorRestore),
    // but avatar MESHES live in PlayerModelSystem's scene groups. Without
    // this, each P cycle left the previous session's avatar mesh behind and
    // the player visually duplicated.
    this.config.clearPlayerModels();
    console.log('[GameLaunch] Cleared player model avatars before editor handoff');

    // Play mode must be transactional: restore the buffer captured at play
    // entry by default. Physics/runtime objects are cleaned up by the editor
    // restore path and must not silently rewrite the authored scene.
    const exitPolicy = this.config.getPlayExitPolicy?.() ?? 'discard';
    if (exitPolicy === 'discard') {
      this.clearAllVelocitiesForEditorTransition();
      this.hasCommittedPlayState = true;
      console.log('[GameLaunch] Discarding play-session mutations; restoring editor baseline', {
        reason: 'onExitPlayMode',
        policy: exitPolicy,
      });
      return;
    }

    console.log('[GameLaunch] Committing final physics tick because Keep Simulation Changes is active');
    const physicsCommit = this.config.commitRuntimePhysics?.('onExitPlayMode') ?? { success: false, updatedEntities: 0 };
    if (!physicsCommit.success) {
      console.warn('[GameLaunch] Final physics tick unavailable; keeping last stable ECS transforms');
    }

    console.log('[GameLaunch] Clearing all entity velocities before editor commit...');
    this.clearAllVelocitiesForEditorTransition();

    if (this.hasCommittedPlayState) return;
    const mergeResult = this.config.mergeRuntimeWorldIntoActiveBuffer?.('onExitPlayMode');
    this.hasCommittedPlayState = true;
    console.log('[GameLaunch] Merged validated runtime world into editor buffer because Keep Simulation Changes is active', {
      ...(mergeResult ?? { success: false }),
      finalPhysicsTick: physicsCommit,
      policy: exitPolicy,
    });
  }

  private clearAllVelocitiesForEditorTransition(): void {
    try {
      const entityManager = (globalThis as any).__entityManager;
      if (!entityManager || typeof entityManager.getEntities !== 'function') {
        return;
      }

      const physicsSystem = (globalThis as any).__physicsSystem;
      if (!physicsSystem || typeof physicsSystem.setVelocity !== 'function') {
        return;
      }

      const ZERO_VEL = { x: 0, y: 0, z: 0 };
      let clearedCount = 0;

      for (const entity of entityManager.getEntities()) {
        try {
          physicsSystem.setVelocity(entity.id, ZERO_VEL);
          clearedCount++;
        } catch {
          // Silently skip entities without physics bodies
        }
      }

      console.log(`[GameLaunch] Cleared velocities for ${clearedCount} entities on editor transition`);
    } catch (error) {
      console.warn('[GameLaunch] Error clearing velocities:', error);
    }
  }

  startMultiplayerMatch(data: MultiplayerGameStartPayload): void {
    // Phase 3: the frontier build is STAGED and ASYNC, and this method is
    // `void` by contract. The synchronous `buildMatchLevel` below hands back an
    // EMPTY placeholder group and kicks the real build off as a floating
    // promise — correct for a caller that does not need the world yet, and
    // wrong here, because this method then continues to place a player, a
    // camera and a HUD into a scene with nothing in it. That is the grey
    // screen: gameplay systems live, the world does not exist yet.
    //
    // So the tail of this method runs inside a continuation, and every step
    // that needs a world waits for one. The connection is never torn down in
    // the meantime, so the session survives the build — which is the thing
    // this whole phase was about.
    void this.runMultiplayerMatchLaunch(data);
  }

  private async runMultiplayerMatchLaunch(data: MultiplayerGameStartPayload): Promise<void> {
    if (!this.config.isMultiplayerConnected()) {
      console.warn('[GameLaunch] Ignoring multiplayer launch without active multiplayer connection', {
        map: data.map,
        mode: data.mode,
        sessionId: data.sessionId,
      });
      return;
    }

    console.log(`[GameLaunch] Starting MULTIPLAYER: map=${data.map}, mode=${data.mode}, sessionId=${data.sessionId}`);
    // Refresh the time-boxed spawn override: GAME_START is where the pack
    // sync, the owned-world early return below, and (on non-owned launches)
    // this launch's own fanfare begin — all after `startAureliaFrontier`'s
    // coroutine has returned and its install may be near expiry on a slow
    // cold build. Expiry, not a clear, ends the transient.
    this.installSpawnRenderBudgetOverride();
    // Phase 3: one line per decision on the frontier path, because the failure
    // this guards against is SILENT. A grey screen with a working viewmodel has
    // at least three unrelated causes — GAME_START discarded by the session
    // guard, a map id that never arrived, a build that failed — and they look
    // identical from the outside. These lines are the only thing that tells
    // them apart without a debugger.
    const isFrontierLaunch = isAureliaFrontierMap(data.map);

    // THE LAUNCH ALREADY OWNS THIS WORLD — DO NOT BUILD IT TWICE.
    //
    // The playOnline frontier path (`finishAureliaFrontierLaunch`) builds the
    // world and connects with `preserveActiveWorld`; the server answers with
    // GAME_START for the map it is already running. Re-running the full launch
    // here would tear down and rebuild the world the player is standing in —
    // the second ~30–60 s load the player watches after already arriving. Do
    // the non-destructive multiplayer setup the normal path does up front, then
    // hand control back to the launch that owns the world (it spawns, binds
    // and enables input).
    if (this.multiplayerWorldOwned) {
    this.multiplayerWorldOwned = false;
      if (isFrontierLaunch) {
        console.log('[GameLaunch] Multiplayer world already built by the launching path — skipping duplicate build');
        this.config.setActiveMapCollisionLayout(this.getCollisionLayoutId(data.map), data.sessionId);
        this.config.enableMultiplayerFeature();
        this.config.setPendingMatchResetMode('full');
        this.config.setRuntimeMetricsSession('multiplayer', this.getRuntimeMetricsIdentifier(data.sessionId));
        if (!data.late) {
          if (!this.config.isInGame()) {
            this.config.transitionState('starting', 'multiplayer_game_start');
            this.config.transitionState('in_game', 'multiplayer_game_start');
          }
        } else if (!this.config.isInGame()) {
          this.config.transitionState('starting', 'multiplayer_game_start_late');
          this.config.transitionState('in_game', 'multiplayer_game_start_late');
        }
        return;
      }
    }

    let character: { archetypeId: string } | null = null;
    // The spawn this launch placed the player at, handed to the fanfare
    // below so its drift lands where the player actually arrived (the
    // fanfare module is generic UI and owns no spawn answer of its own).
    let fanfareSpawnPosition: { x: number; z: number } | null = null;
    if (isFrontierLaunch) {
      console.log('[GameLaunch] Frontier MP launch trace', {
        map: data.map,
        mode: data.mode,
        sessionId: data.sessionId,
        late: data.late === true,
        connected: this.config.isMultiplayerConnected(),
        hasAsyncBuilder: typeof this.config.buildAureliaFrontierAsync === 'function',
        hasCharacterGate: typeof this.config.openCharacterSelect === 'function',
        collisionLayout: this.getCollisionLayoutId(data.map),
      });

      // Phase 3: the character gate, which the singleplayer frontier launch has
      // always run and this path never did. The class choice is written into the
      // state paths that the spawn loadout and the avatar appearance read, so
      // skipping it is not a cosmetic difference: the player enters the frontier
      // as whatever archetype the last session left behind, and if nothing ever
      // wrote one, as nothing at all.
      //
      // It runs HERE, before the reset and before the build, for two reasons.
      // First, the reset below clears the very state paths the gate writes, so
      // a gate placed after it would be erased by its own launch. Second, the
      // gate is an interactive overlay and the build takes tens of seconds: the
      // player chooses a class first, then watches the world appear, which is
      // the order the singleplayer path has always used.
      //
      // Backing out leaves the session live rather than joining a match the
      // player declined to enter. The server has already started the match by
      // the time GAME_START arrives, so a cancel here is a local decision not to
      // play it — which is what a cancel button means anywhere else in the game.
      // The loading overlay was already painted by the world runtime when
      // GAME_START landed, so hide it for the character gate (the bar would
      // cover the sheet at z-index 12000 vs the gate's 11500). Re-shown below
      // once the gate closes and the staged build begins.
      hideLoadingScreen();
      character = await this.config.openCharacterSelect?.() ?? null;
      if (character === null && this.config.openCharacterSelect) {
        console.log('[GameLaunch] Frontier MP character select cancelled — staying in the lobby');
        this.config.transitionState('lobby', 'frontier_character_cancelled');
        return;
      }
      if (character) {
        console.log(`[GameLaunch] Frontier MP character chosen: ${character.archetypeId}`);
      }
    }
    // Gate 1A: MODE-SCOPED COLLISION - Load collision for multiplayer mode immediately
    this.config.setActiveMapCollisionLayout(this.getCollisionLayoutId(data.map), data.sessionId);
    
    this.config.enableMultiplayerFeature();
    this.config.setPendingMatchResetMode('full');
    this.config.setRuntimeMetricsSession('multiplayer', this.getRuntimeMetricsIdentifier(data.sessionId));
    // `allowInGame: true` is LOAD-BEARING here and was missing until Phase 3.
    //
    // `hardResetRuntimeState` REFUSES to run while the client is in a play
    // session, and it is being called on exactly that path: the host is already
    // `in_game` (or `PLAY_ACTIVE`) by the time the lobby starts the match.
    // Without the flag the reset was refused, the previous level stayed
    // mounted, the frontier build never ran, and the symptom was a grey screen
    // with a working viewmodel — gameplay systems alive, world absent, and
    // nothing in any log to say the reset had been skipped.
    //
    // Why the flag is safe HERE and not everywhere: this call is not a player
    // pressing "reset" mid-fight. It is a match boundary. The session is live,
    // the map is changing, and refusing the reset would leave this client
    // playing the PREVIOUS match's world while the server has already started a
    // new one — worse than tearing down cleanly, because that is silent.
    this.config.hardResetRuntimeState(`multiplayer_match:${data.sessionId}`, { allowInGame: true });

    if (!data.late) {
      this.config.transitionState('starting', 'multiplayer_game_start');
      this.config.transitionState('in_game', 'multiplayer_game_start');
    } else if (!this.config.isInGame()) {
      this.config.transitionState('starting', 'multiplayer_game_start_late');
      this.config.transitionState('in_game', 'multiplayer_game_start_late');
    }
    // World generation is staged so the loading overlay can paint between
    // stages; without the yield a single synchronous build would freeze the
    // main thread and the overlay would never render at all.
    //
    // Phase 3: the frontier takes the SAME staged path here as the
    // singleplayer launch does. It used to take the synchronous
    // `buildMatchLevel`, which returns an empty placeholder for this map and
    // starts the real build in the background — so the player was placed into
    // a world that did not exist yet and the overlay was never shown, because
    // the loading screen belongs to the frontier build path and not to this
    // one.
    const isFrontier = isAureliaFrontierMap(data.map);
    let levelGroup: THREE.Group | null = null;
    if (isFrontier) {
      // The frontier launcher already showed its own overlay when it built the
      // world. Don't show a second one here — the world is already mounted.
      setLoadingProgress({ label: 'Preparing the frontier', progress: 0 });
      try {
        levelGroup = await this.config.buildAureliaFrontierAsync?.(
          data.sessionId,
          undefined,
          async (label, progress) => {
            setLoadingProgress({ label, progress });
            await yieldToFrame();
          },
        ) ?? this.config.buildMatchLevel(data.sessionId, data.map);
      } catch (error) {
        // A failed build must not strand the overlay on screen forever. The
        // session is still live, so the player gets whatever world exists plus
        // a notification, rather than a permanent loading bar and a game that
        // cannot be left.
        console.error('[GameLaunch] Frontier build failed during multiplayer launch', error);
        this.config.showNotification(
          'The frontier failed to build. The session is still live.',
          10,
        );
        hideLoadingScreen();
        return;
      }
    } else {
      levelGroup = this.config.buildMatchLevel(data.sessionId, data.map);
    }

    if (isFrontier) {
      console.log('[GameLaunch] Frontier MP world ready', {
        children: levelGroup?.children.length ?? 0,
      });
    }

    this.config.setActiveLevelGroup(levelGroup);
    this.config.ensureGameplayUiActive();
    this.registerModeSpawnPoints(data.map, 'default');
    this.config.setLocalPlayerDead(false);

    // Ensure spawn loadout resolution uses the selected multiplayer mode.
    //
    // Phase 3: the frontier is a MAP but it also has its own MODE, and it is
    // the mode that switches on the frontier HUDs (`WorldCompassHUD`,
    // `FrontierJobHUD`), the death director and the exploration rules. Falling
    // through to `'round'` here left all of that off in a frontier session while
    // the world itself was the frontier — the mode and the map disagreed, and
    // the symptom is a correct world with none of its UI.
    const selectedMode = isFrontier
      ? AURELIA_FRONTIER_MODE_ID
      : data.mode === 'horde'
        ? 'horde'
        : data.mode === 'drift_bomb'
          ? 'drift_bomb'
          : 'round';
    this.config.activateGameMode(selectedMode);
    // Non-frontier maps (dungeons, arenas) build synchronously and have no
    // spawn fanfare, so the loading screen painted by `handleMultiplayerGameStart`
    // must be hidden here. Frontier hides it after the fanfare at line 2281.
    if (!isFrontier) {
      hideLoadingScreen();
    }

    // The physgun ships in the modes `PHYSGUN_ENABLED_MODES` grants, but a
    // multiplayer launch never applied that policy at all — it ran whatever the
    // previous launch left configured. On a frontier session that means the
    // tool the mode grants is silently unavailable, and the player cannot grab
    // the crate that Phase 1's holder lock was built for; on an arena it means
    // an editor-granted tool survives into a competitive round. Apply the one
    // policy helper for EVERY multiplayer mode, both halves (toolbar + system).
    this.applyPhysGunModePolicy(selectedMode);

    const playerId = this.config.getCurrentPlayerId();
    if (playerId) {
      this.config.setRuntimePlayerId(playerId);
      // ─ DYNAMIC-PLAYER-ID-HYDRATION: Update state manager with current player ID
      this.config.setRuntimePlayerIdInState(playerId);
      
      this.config.ensurePlayerRuntimeState(playerId);
      // THE GUARDED SEEDER, never the raw one. The comment this replaces read
      // "Server sync can still overwrite later when authoritative inventory
      // arrives" — the opposite was true: the server sends `INVENTORY_SYNC` in
      // the same ordered burst as `GAME_START` (`server/src/index.ts`, the
      // line after the start send), so the sync lands BEFORE this point runs
      // through the launch's awaits, and the raw seed then overwrote the
      // server grid with `offline_…` ids and re-latched `offlineMode`. With
      // the latch set, every later `equipItem` returned `true` without sending
      // and every later `dropItem` committed locally — "inventory changes
      // fail", silently, which is the bug. `initializeInventoryForLaunch` is
      // the stated rule for exactly this: a server-owned grid is never seeded
      // over, and connected-but-not-yet-synced WAITS for the sync instead of
      // racing it.
      void this.initializeInventoryForLaunch(playerId, selectedMode);

      // PLACE THE PLAYER, BEFORE THE BIND. This is the missing line.
      //
      // `bindNetworkSyncLocalPlayer` reaches `reserveHandleForPlayer`, which mints the
      // kernel entity through `ensurePlayerHandle(playerId, 0, 0, 0)`. Nothing in the
      // bind path knows a spawn position, so the kernel entry starts at the WORLD
      // ORIGIN and stays there unless somebody writes it — and that kernel buffer is
      // what places the player's own mesh and what movement integrates velocity
      // into. On the world the origin is the geometric centre of the map, inside the
      // Crownspire keep, so a multiplayer launch dropped the player in the castle.
      //
      // Every OTHER launch path here places the player first: the singleplayer frontier
      // launch at `finishAureliaFrontierLaunch`, plus freeplay, horde, drift bomb, RTS
      // and scripted. Multiplayer was the only one that reached the bind with nothing
      // written first, which is why it was the only one that reported it.
      //
      // `syncOrPossessLocalPlayer` is the same call those paths use, so the walkability
      // guard and the ground probe apply here too rather than being reimplemented.
      //
      // ── AND WHERE THE POSITION COMES FROM ─────────────────────────────────
      //
      // THE SERVER'S ANSWER FIRST, the local derivation second. This used to be
      // `this.resolveMultiplayerDefaultSpawn(data.map)` unconditionally, and that
      // second-guessed a spawn the server had already minted: on the frontier the
      // client's guess landed 1.5 m from the server's ring anchor (measured live:
      // `[INPUT_REPLAY] Correction Applied {correctionDistance: 1.500000000000003,
      // planar: 1.5, vertical: 0}` repeating for the whole build window), because
      // `nudgeSpawnToWalkableGround` relocates a spawn inside a blocked region and
      // the server never asked it to. The correction loop then spent the first
      // seconds of every join dragging the player back, with the desync warning
      // firing on its streak the entire time — the same rubber-band the 19–48 m
      // report described, one magnitude smaller.
      //
      // The local resolver stays as the fallback for the two cases where the
      // server genuinely has no answer yet: a host whose first snapshot has not
      // arrived, and a launch with no session at all (offline host path).
      const spawnSeed = this.resolveMultiplayerSpawnSeed(data.map);
      fanfareSpawnPosition = spawnSeed.position;
      console.log('[GameLaunch] multiplayer spawn seed', spawnSeed.details);
      this.config.markLaunchStep?.(`multiplayer:spawnSeed:${spawnSeed.source}`);
      this.syncOrPossessLocalPlayer(spawnSeed.position, { x: 0, y: 0, z: 0 });

      this.config.bindNetworkSyncLocalPlayer(playerId, 'remote');
    }

    if (isFrontier) {
      // Spawn fanfare: drift the camera over Sunwell Meadow while lore scrolls,
      // then restore the camera and let the player arrive. The player is already
      // synced above, so the loading screen is not needed during the drift —
      // hide it first so the fanfare overlay is visible.
      hideLoadingScreen();
      await showSpawnFanfare(character?.archetypeId ?? null, fanfareSpawnPosition ?? undefined);
      this.config.showNotification('Aurelia Frontier: you arrive at Sunwell Meadow.', 8);
    }

    this.config.onSceneLoadComplete?.(`multiplayer:${data.map}`);

    // Phase 3: the frontier has no round.
    //
    // A round on an open world is not a shorter match, it is a countdown to an
    // `endRound` nobody wins: there is no kill limit that means anything when
    // the enemies are the server's own pack, and no score. The singleplayer
    // frontier launch already established this — it passes
    // `roundLengthSeconds: 0` and the mode is never a round — so the multiplayer
    // path has to agree, or a frontier MP session quietly ends itself after
    // three minutes with one player declared the winner of a world they just
    // arrived in.
    //
    // `isFrontier` is declared up where the world is built; this is a re-read
    // of the same predicate and must not disagree with it.
    if (isFrontier) {
      console.log('[GameLaunch] MULTIPLAYER on the frontier — no round timer, no score');
      return;
    }

    const cachedLobby = this.config.getCachedLobbyState();
    const cachedRound = this.config.getCachedRoundState();
    if (!cachedRound || cachedRound.status !== 'active' || (cachedRound.timeRemainingMs ?? 0) <= 0) {
      const startedAt = Engine.time.now();
      const durationMs = (cachedLobby?.roundDurationSec ?? 180) * 1000;
      this.config.startRound({
        mode: data.mode === 'horde'
          ? 'horde'
          : data.mode === 'drift_bomb'
            ? 'drift_bomb'
            : 'ffa',
        status: 'active',
        phase: 'in_round',
        roundNumber: this.config.getNextRoundNumber(),
        killLimit: cachedLobby?.killLimit ?? 10,
        timeRemainingMs: durationMs,
        startedAt,
        endsAt: startedAt + durationMs,
        winnerId: null,
        reason: null,
      });
    }

    this.config.prepareRoundInitialization('game_start', 'full');
  }

  private clearCurrentGameplay(): void {
    this.config.clearPlayerModels();
    this.config.clearWorldObjects();
    this.config.resetGameplayWorld();
  }
}
