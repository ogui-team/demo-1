/**
 * SDK Initialization - Tier 2 SDK setup for plugin system
 * Extracted from bootstrapClientRuntime.ts for modularity
 */

import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import type { HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import type { SystemContext } from '@engine/1-kernel/core/public-api';
import type { CollisionAuthoritySystem } from '../../../3-network/network/CollisionAuthoritySystem';
import type { WorldObjectAuthorityService } from '../../../2-systems/gameplay/game/WorldObjectAuthorityService';
import type { CharacterActorSystem } from '../../../2-systems/gameplay/game/CharacterActorSystem';
import type { PhysicsSystem } from '../../../2-systems/gameplay/systems/PhysicsSystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/WeaponSystem';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { InventorySystem } from '../../../2-systems/gameplay/systems/InventorySystem';
import type { PrefabSystem } from '../../../2-systems/gameplay/systems/PrefabSystem';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import type { SpawnSystem } from '../../../2-systems/gameplay/systems/SpawnSystem';
import type { HordeSystem } from '../../../2-systems/gameplay/systems/HordeSystem';
import type { UndoRedoSystem } from '../../../1-kernel/core/UndoRedoSystem';
import type { ObjectCreatorSystem } from '../../../2-systems/gameplay/game/ObjectCreatorSystem';
import type { AudioSystem } from '../../../2-systems/gameplay/systems/AudioSystem';
import type { VFXSystem } from '../../../2-systems/gameplay/systems/VFXSystem';
import type { PathfindingSystem } from '../../../2-systems/gameplay/systems/PathfindingSystem';
import type { GameModeSystem } from '../../../2-systems/gameplay/game/GameModeSystem';
import type { PlayerModelSystem } from '../../../2-systems/gameplay/game/PlayerModelSystem';
import type { WeaponPresentationSystem } from '../../../2-systems/gameplay/game/WeaponPresentationSystem';
import type { AdaptiveRuntimeLayer } from '../../../2-systems/gameplay/systems/AdaptiveRuntimeLayer';
import type { MaterialManager } from '../../../2-systems/gameplay/systems/MaterialManager';
import type { GameAudioManager } from '../../../2-systems/gameplay/systems/GameAudioManager';
import type { ScriptedLevelSystem } from '../../../2-systems/gameplay/game/ScriptedLevelSystem';
import type { FoliageSystem } from '../../../2-systems/gameplay/systems/2d/FoliageSystem';
import type { FoliageEntityBridgeSystem } from '../../../2-systems/gameplay/systems/2d/FoliageEntityBridgeSystem';
import type { SaveLoadManager } from '@engine/1-kernel/core/public-api';
import type { DebugManager } from '../../diagnostics/debug';
import { FeatureManager } from '../../../1-kernel/core/FeatureManager';
import { gameBus } from '../../../1-kernel/core/EventBus';
import * as Engine from '../../../0-foundation/foundation/Engine';
import { createPluginLogger, GameEngineSDKImpl, exposeGameEngineSDK } from '../GameEngineSdk';
import { PublicSystemRegistry } from '../../../1-kernel/core/PublicSystemRegistry';
import { PublicEventBus } from '../../../1-kernel/core/PublicEventBus';
import { PluginRegistry } from '../PluginRegistry';
import { DODInspectorPlugin } from '../DODInspectorPlugin';
import { EditorShellPlugin } from '../EditorShellPlugin';
import { AuthPlugin } from '../AuthPlugin';
import { RuntimeMixerPlugin } from '../RuntimeMixerPlugin';

export interface SDKInitializationContext {
  internalSystemRegistry: unknown;
  gameBus: typeof gameBus;
  stateManager: unknown;
  mpClient: MultiplayerClient;
  featureManager: typeof FeatureManager;
  config: unknown;
  // Systems needed for plugin context
  gameModeManager: GameModeManager;
  gameHUD: HUDSystem;
  collisionAuthoritySystem: CollisionAuthoritySystem;
  worldObjectAuthorityService: WorldObjectAuthorityService;
  characterActorSystem: CharacterActorSystem;
  physicsSystem: PhysicsSystem;
  weaponSystem: WeaponSystem;
  healthSystem: HealthSystem;
  inventorySystem: InventorySystem;
  prefabSystem: PrefabSystem;
  abilitySystem: AbilitySystem;
  spawnSystem: SpawnSystem;
  hordeSystem: HordeSystem;
  undoRedoSystem: UndoRedoSystem;
  objectCreator: ObjectCreatorSystem;
  audioSystem: AudioSystem;
  vfxSystem: VFXSystem;
  pathfindingSystem: PathfindingSystem;
  engineGameModes: GameModeSystem;
  playerModelSystem: PlayerModelSystem;
  weaponPresentationSystem: WeaponPresentationSystem;
  adaptiveRuntime: AdaptiveRuntimeLayer;
  materialManager: MaterialManager;
  audioManager: GameAudioManager;
  scriptedLevelSystem: ScriptedLevelSystem | null;
  foliageSystem: FoliageSystem;
  foliageEntityBridgeSystem: FoliageEntityBridgeSystem;
  debugManager: DebugManager;
}

export interface SDKInitializationResult {
  gameEngineSdk: ReturnType<typeof exposeGameEngineSDK>;
  pluginRegistry: PluginRegistry;
  publicSystemRegistry: PublicSystemRegistry;
  publicEventBus: PublicEventBus;
  pluginContext: unknown;
}

export async function initializeSDK(ctx: SDKInitializationContext): Promise<SDKInitializationResult> {
  const { internalSystemRegistry, gameBus, stateManager, mpClient, featureManager, config } = ctx;

  // Create public SDK components
  const publicSystemRegistry = new PublicSystemRegistry(internalSystemRegistry as any);
  const publicEventBus = new PublicEventBus(gameBus as any);
  const pluginRegistry = new PluginRegistry();
  const gameEngineSdk = exposeGameEngineSDK(
    new GameEngineSDKImpl(pluginRegistry, publicSystemRegistry, publicEventBus),
  );

  // Register built-in plugins
  pluginRegistry.register(new DODInspectorPlugin());
  pluginRegistry.register(new EditorShellPlugin());
  pluginRegistry.register(new AuthPlugin());
  pluginRegistry.register(new RuntimeMixerPlugin());

  // Note: Engine.time.now() and Engine.random.next() are already shimmed to be deterministic
  const pluginContext = {
    sdk: gameEngineSdk,
    gameLoop: Engine,
    systemContext: publicSystemRegistry,
    systemRegistry: publicSystemRegistry,
    gameBus: publicEventBus,
    eventBus: publicEventBus,
    stateManager,
    mpClient,
    features: {
      isEnabled: (feature: string) => gameEngineSdk.features.isEnabled(feature),
      enable: (feature: string) => featureManager.enable(feature as never),
      disable: (feature: string) => featureManager.disable(feature as never),
    },
    config: gameEngineSdk.config,
    logger: createPluginLogger('SDK'),
  };

  // Initialize all plugins
  await pluginRegistry.initializeAll(pluginContext);
  console.log('[SDK] Built-in plugins initialized', pluginRegistry.getLoadedPlugins());

  // Store on window for plugin access
  if (typeof window !== 'undefined') {
    (window as any).__gameEngineSdk = {
      ...gameEngineSdk,
      pluginRegistry,
      systemRegistry: publicSystemRegistry,
      eventBus: publicEventBus,
      pluginContext,
    };
  }

  return {
    gameEngineSdk,
    pluginRegistry,
    publicSystemRegistry,
    publicEventBus,
    pluginContext,
  };
}

export function createSDKTeardownHandler(
  pluginRegistry: PluginRegistry,
  gameEngineSdk: ReturnType<typeof exposeGameEngineSDK>,
  publicSystemRegistry: PublicSystemRegistry,
  publicEventBus: PublicEventBus
): () => Promise<void> {
  return async () => {
    console.log('[SDK] Shutting down plugin system...');
    await pluginRegistry.unloadAll();
    gameEngineSdk.dispose?.();
    pluginRegistry.dispose();
    publicSystemRegistry.dispose();
    publicEventBus.dispose();
  };
}