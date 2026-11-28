import type { MovementAuthorityDebugState, NetworkMovementIntent, NetworkSyncSystem } from '../../3-network/network/NetworkSyncSystem';
import type { StatusMovementModifier } from '../../3-network/network/MovementModifierContracts';
import type { ResolvedMovementTuningConfig } from '../../3-network/network/MovementTuningConfig';
import type { GameModeManager } from '../../2-systems/gameplay/game/GameModeManager';
import type { GameModeSystem } from '../../2-systems/gameplay/game/GameModeSystem';
import type { PlayerModelSystem } from '../../2-systems/gameplay/game/PlayerModelSystem';
import type { ViewModelSystem } from '../../2-systems/gameplay/game/ViewModelSystem';
import type { WeaponPresentationSystem } from '../../2-systems/gameplay/game/WeaponPresentationSystem';
import type { CharacterActorSystem } from '../../2-systems/gameplay/game/CharacterActorSystem';
import type { RuntimeDiagnosticsCoordinator } from '../diagnostics/debug/RuntimeDiagnosticsCoordinator';
import type { RuntimeMetricsReporter } from '../diagnostics/debug/RuntimeMetricsReporter';
import type { MultiplayerClient } from '../../3-network/network/MultiplayerClient';
import type { HUDSystem } from '../../2-systems/gameplay/systems/HUDSystem';
import type { HealthSystem } from '../../2-systems/gameplay/systems/HealthSystem';
import type { WeaponSystem } from '../../2-systems/gameplay/systems/combat/WeaponSystem';
import type { InventorySystem } from '../../2-systems/gameplay/systems/inventory/InventorySystem';
import type { PrefabSystem } from '../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { AdaptiveRuntimeLayer } from '../../2-systems/gameplay/systems/world/AdaptiveRuntimeLayer';
import type { GameAudioManager } from '../../2-systems/gameplay/systems/audio/GameAudioManager';
import type { AudioSystem } from '../../2-systems/gameplay/systems/audio/AudioSystem';
import type { HordeSystem } from '../../2-systems/gameplay/systems/spawning/HordeSystem';
import type { PathfindingSystem } from '../../2-systems/gameplay/systems/ai/PathfindingSystem';
import type { ObjectBehaviorRuntimeSystem } from '../../2-systems/gameplay/systems/world/ObjectBehaviorRuntimeSystem';
import type { DoorRuntimeSystem } from '../../2-systems/gameplay/systems/world/DoorRuntimeSystem';
import type { WallOpeningSystem } from '../../2-systems/gameplay/systems/world/WallOpeningSystem';
import type { VFXSystem } from '../../2-systems/gameplay/systems/rendering/VFXSystem';
import type { VFXMaker } from '../../2-systems/gameplay/systems/rendering/VFXMaker';
import type { AbilitySystem } from '../../2-systems/gameplay/systems/gas/AbilitySystem';
import type { StateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager';
import type { ReplaySystem } from '../../1-kernel/core/ReplaySystem';
import type { SpatialGridSystem } from '../../2-systems/gameplay/systems/physics/SpatialGridSystem';
import type { VisibilitySystem } from '../../2-systems/gameplay/systems/rendering/VisibilitySystem';
import type { ClientWorldRuntimeCoordinator } from './coordinators/ClientWorldRuntimeCoordinator';
import type { MultiplayerRuntimeCoordinator } from './coordinators/MultiplayerRuntimeCoordinator';
import type { TitanContentPipeline } from '../content/TitanContentPipeline';

export interface UpdatableBridge {
  update(dt: number): void;
}

export interface NetGraphBridge extends UpdatableBridge {
  toggle(): void;
  isVisible(): boolean;
  destroy(): void;
}

export interface HitFeedbackBridge extends UpdatableBridge {
  showHitMarker(isKill: boolean): void;
  showDamageTaken(amount: number, options?: { direction?: 'front' | 'back' | 'left' | 'right' | null }): void;
  showKillConfirm(targetId: string): void;
  showDeathScreen(killedById: string): void;
  setDeathActions(actions: { onRespawnWaveOne?: () => void; onMainMenu?: () => void } | null): void;
  /**
   * Suppresses the death-screen action buttons so non-wave modes auto-respawn.
   */
  setDeathActionsSuppressed(suppressed: boolean): void;
  hideDeathScreen(): void;
  destroy(): void;
}

export interface RuntimeIssueInspectorBridge {
  update(): void;
}

export interface RuntimeAuxiliaryAssemblyConfig {
  engineController: { registerSystems(systems: unknown): void };
  stateManager: StateManager;
  replaySystem: ReplaySystem;
  mpClient: MultiplayerClient;
  networkSyncSystem: NetworkSyncSystem;
  gameHUD: HUDSystem;
  gameModeManager: GameModeManager;
  engineGameModes: GameModeSystem;
  playerModelSystem: PlayerModelSystem;
  viewModelSystem: ViewModelSystem;
  weaponPresentationSystem: WeaponPresentationSystem;
  characterActorSystem: CharacterActorSystem;
  runtimeDiagnosticsCoordinator: RuntimeDiagnosticsCoordinator;
  worldRuntime: ClientWorldRuntimeCoordinator;
  multiplayerRuntime: MultiplayerRuntimeCoordinator;
  healthSystem: HealthSystem;
  weaponSystem: WeaponSystem;
  inventorySystem: InventorySystem;
  prefabSystem: PrefabSystem;
  adaptiveRuntime: AdaptiveRuntimeLayer;
  audioManager: GameAudioManager;
  audioSystem: AudioSystem;
  vfxMaker: VFXMaker;
  vfxSystem: VFXSystem;
  abilitySystem: AbilitySystem;
  hordeSystem: HordeSystem;
  /**
   * The mount system, for the riding speed multiplier.
   *
   * Constructed inert in phase 3 and re-bound by the frontier director, so it is
   * OPTIONAL here: the assembly is built before the frontier exists, and a
   * non-frontier mode has no mounts to ride. `buildLocalStatusMovementModifier`
   * reads `isMounted()`/`getVariant()` and composes nothing when either is false.
   *
   * Only two methods are needed, and only those are declared — the assembly must
   * not grow a reference to a system whose rest it does not use.
   */
  mountSystem?: {
    isMounted(): boolean;
    getVariant(): string | null;
  };
  pathfindingSystem: PathfindingSystem;
  objectBehaviorSystem: ObjectBehaviorRuntimeSystem;
  doorRuntimeSystem: DoorRuntimeSystem;
  wallOpeningSystem: WallOpeningSystem;
  spatialGridSystem: SpatialGridSystem;
  visibilitySystem: VisibilitySystem;
  contentPipeline: TitanContentPipeline | null;
  getFocusPosition: () => { x: number; y: number; z: number } | null;
  netGraphBridge: NetGraphBridge;
  hitFeedbackBridge: HitFeedbackBridge;
  runtimeIssueInspectorBridge: RuntimeIssueInspectorBridge;
  runtimeMetricsReporterRef: () => RuntimeMetricsReporter | null;
  worldObjectAuthorityDiagnostics: () => Record<string, unknown>;
  spriteSystems: Record<string, UpdatableBridge>;
}

export interface StatusMovementDebugConfig {
  rooted: boolean;
  chilled: boolean;
  electrocuted: boolean;
  speedMultiplier: number;
  impulseMagnitude: number;
  feelSpeedMultiplier: number;
  feelAccelerationMultiplier: number;
  feelFrictionMultiplier: number;
  feelFloatiness: number;
  feelAirControlEnabled: boolean;
  networkSimulation: boolean;
  logEachFrame: boolean;
}

export interface MovementFeelDebugState {
  authorityLabel: string;
  live: ResolvedMovementTuningConfig | null;
  hasDebugOverride: boolean;
  hooks: {
    jumpPrepared: boolean;
    sprintPrepared: boolean;
    airControlPrepared: boolean;
    jumpRequested: boolean;
    sprintRequested: boolean;
    airborne: boolean;
    airControlEnabled: boolean;
    lastJumpImpulse: number;
  } | null;
}

export interface ResolvedDebugMovementState {
  playerId: string;
  entityId: string;
  networkEntityId: string;
  movementDelta: number;
  hasMovementDelta: boolean;
  authoritative: StatusMovementModifier;
  local: StatusMovementModifier;
  debug: StatusMovementModifier;
  resolved: StatusMovementModifier;
  hasAuthoritative: boolean;
  hasLocal: boolean;
  hasDebug: boolean;
  hasResolved: boolean;
  movementIntent: NetworkMovementIntent | Record<string, never>;
  hasMovementIntent: boolean;
}

export interface StatusMovementDebugSourceState {
  playerId: string | null;
  entityId: string | null;
  networkEntityId: string | null;
  currentPosition: { x: number; y: number; z: number } | null;
  movementIntent: NetworkMovementIntent | null;
  statusMovementModifier: StatusMovementModifier | null;
  derivedStatusMovementModifier: StatusMovementModifier | null;
  debugStatusMovementModifier: StatusMovementModifier | null;
  effectiveStatusMovementModifier: StatusMovementModifier | null;
}

export interface StatusMovementDebugState {
  config: StatusMovementDebugConfig;
  mode: 'disabled' | 'local' | 'authoritative';
  connected: boolean;
  gameplayActive: boolean;
  selectedPlayerId: string;
  movementFeel: MovementFeelDebugState;
  players: ResolvedDebugMovementState[];
}
