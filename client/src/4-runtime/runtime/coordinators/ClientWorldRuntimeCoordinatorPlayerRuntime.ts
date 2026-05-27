import * as Engine from '../../../0-foundation/foundation/Engine';
import { SCHEMA_PATHS } from '../../../0-foundation/foundation/state/hydrateStateManager';
import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import type { InventorySystem } from '../../../2-systems/gameplay/systems/InventorySystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/WeaponSystem';
import type { GASBridge } from '../../../2-systems/gameplay/systems/gas/GASBridge';
import type { GameModeSystem } from '../../../2-systems/gameplay/game/GameModeSystem';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import type { AdaptiveRuntimeLayer } from '../../../2-systems/gameplay/systems/AdaptiveRuntimeLayer';
import type { GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import type { StateManager } from '../../../0-foundation/foundation/state/StateManager';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import { getTropicalHorrorArchetype } from '@engine/2-systems/ArchetypeDefinitions';

interface KernelBridgeAdapter {
  getPlayerHandle(playerId: string): number | null;
  syncPlayerVitals(playerId: string, vitals: { hp?: number; maxHp?: number }): void;
}

export interface PlayerRuntimeStateContext {
  mpClientConnected: boolean;
  mpClientPlayerId: string | null;
  localFreeplayPlayerId: string;
  getActiveRuntimePlayerId: () => string | null;
  gameHUD: HUDSystem;
  inventorySystem: InventorySystem;
  weaponSystem: WeaponSystem;
  gasBridge: GASBridge;
  engineGameModes: GameModeSystem;
  abilitySystem: AbilitySystem;
  adaptiveRuntime: AdaptiveRuntimeLayer;
  gameModeManager: GameModeManager;
  stateManager: StateManager;
  healthSystem: HealthSystem;
  kernelBridge: KernelBridgeAdapter | null;
}

export function ensurePlayerRuntimeState(
  context: PlayerRuntimeStateContext,
  playerId: string,
): void {
  const currentPhase = (typeof window !== 'undefined' && (window as any).lifecycleOrchestrator?.getPhase?.()) ?? null;
  if (currentPhase === 'PLAY_ACTIVE') {
    const logEntry = `[ClientWorldRuntimeCoordinator] Skipped duplicate ensurePlayerRuntimeState call for already-active player ${playerId}`;
    console.info(logEntry, { timestamp: Engine.time.now(), phase: currentPhase });
    return;
  }

  Engine.getEntityManager()?.registerPlayerInit(playerId);
  context.gameHUD.setPlayerId(playerId);
  context.inventorySystem.initPlayer(playerId);
  context.weaponSystem.ensurePlayer(playerId);
  context.gasBridge.initPlayer(playerId);

  const loadout = context.engineGameModes.getSpawnLoadout(playerId);
  const archetype = getTropicalHorrorArchetype(loadout.archetypeId);
  context.abilitySystem.setConditionTags(playerId, [...(loadout.conditionTags ?? [])]);
  context.abilitySystem.addConditionTag(playerId, 'HasFireball');

  const spawnMaxHealth = loadout.maxHealth ?? 100;
  const spawnMaxShield = loadout.maxShield ?? 0;
  const spawnMaxMana = loadout.maxMana ?? 100;
  const spawnArmor = loadout.armor ?? archetype.stats.armor;

  context.gameModeManager.setPlayerArchetype(playerId, archetype.id);
  context.adaptiveRuntime.applyPlayerArchetype(playerId, archetype.id);

  const localPlayerId = context.getActiveRuntimePlayerId() ?? context.mpClientPlayerId ?? context.localFreeplayPlayerId;
  const isLocalRuntimePlayer = !context.mpClientConnected
    ? playerId === context.localFreeplayPlayerId || playerId === localPlayerId
    : playerId === localPlayerId;

  if (isLocalRuntimePlayer) {
    context.stateManager.set(SCHEMA_PATHS.PLAYER_LOCAL_ARCHETYPE, archetype.id);
    context.stateManager.set(SCHEMA_PATHS.PLAYERS_LOCAL_ARCHETYPE, archetype.id);
    context.stateManager.set(SCHEMA_PATHS.LOBBY_LOCAL_PLAYER_ARCHETYPE, archetype.id);

    if (loadout.appearance) {
      context.stateManager.set(SCHEMA_PATHS.PLAYER_LOCAL_APPEARANCE, { ...loadout.appearance });
      context.stateManager.set(SCHEMA_PATHS.LOBBY_LOCAL_PLAYER_APPEARANCE, { ...loadout.appearance });
    }
  }

  const gasAttrs = Engine.getGasAttributeStore()?.ensure(playerId, {
    Health: spawnMaxHealth,
    MaxHealth: spawnMaxHealth,
    Mana: spawnMaxMana,
    MaxMana: spawnMaxMana,
    Shield: spawnMaxShield,
    MaxShield: spawnMaxShield,
  });

  if (gasAttrs) {
    gasAttrs.setBase('MaxHealth', spawnMaxHealth);
    gasAttrs.setBase('Health', spawnMaxHealth);
    gasAttrs.setBase('MaxMana', spawnMaxMana);
    gasAttrs.setBase('Mana', spawnMaxMana);
    gasAttrs.setBase('MaxShield', spawnMaxShield);
    gasAttrs.setBase('Shield', spawnMaxShield);
  }

  if (!context.healthSystem.get(playerId)) {
    context.healthSystem.register(playerId, {
      maxHp: spawnMaxHealth,
      armor: spawnArmor,
      revivable: true,
      maxShield: spawnMaxShield,
      shield: spawnMaxShield,
      shieldRegenRate: 4,
      shieldRegenDelay: 4,
    });
  }

  context.healthSystem.syncVitals(playerId, {
    hp: spawnMaxHealth,
    maxHp: spawnMaxHealth,
    shield: spawnMaxShield,
    maxShield: spawnMaxShield,
    armor: spawnArmor,
  });

  const spawnWeapons = loadout.weapons.length > 0 ? loadout.weapons : ['pistol'];
  for (const weaponId of spawnWeapons) {
    const reserveAmmo = loadout.startAmmo?.[weaponId]?.reserve ?? (weaponId === 'pistol' ? 48 : 24);
    if (!context.weaponSystem.getInventoryEntry(playerId, weaponId)) {
      context.weaponSystem.giveWeapon(playerId, weaponId, reserveAmmo);
    }
  }

  context.weaponSystem.equip(playerId, spawnWeapons[0]);
  syncHealthChannelsFromGAS(context, playerId);

  context.gameHUD.setPlayerId(playerId);
  Engine.getEntityManager()?.markPlayerPhaseReady(playerId, 'entity');
  Engine.getEntityManager()?.markPlayerPhaseReady(playerId, 'abilities');
}

export function syncHealthChannelsFromGAS(context: PlayerRuntimeStateContext, playerId: string): void {
  const attrs = Engine.getGasAttributeStore()?.get(playerId)?.snapshot();
  if (!attrs) return;

  if (!context.healthSystem.get(playerId)) {
    context.healthSystem.register(playerId, {
      maxHp: attrs.MaxHealth,
      revivable: true,
      maxShield: attrs.MaxShield,
      shield: attrs.Shield,
      shieldRegenRate: 4,
      shieldRegenDelay: 4,
    });
  }

  context.healthSystem.syncVitals(playerId, {
    hp: attrs.Health,
    maxHp: attrs.MaxHealth,
    shield: attrs.Shield,
    maxShield: attrs.MaxShield,
  });

  syncKernelHealthChannels(context, playerId, {
    health: attrs.Health,
    maxHealth: attrs.MaxHealth,
  });
}

export function syncGasVitalsFromHealth(context: PlayerRuntimeStateContext, playerId: string): void {
  const attrs = Engine.getGasAttributeStore()?.get(playerId);
  const health = context.healthSystem.get(playerId);
  if (!attrs || !health) return;

  attrs.setBase('MaxHealth', health.maxHp);
  attrs.setBase('Health', health.hp);
  attrs.setBase('MaxShield', health.maxShield);
  attrs.setBase('Shield', health.shield);

  syncKernelHealthChannels(context, playerId, {
    health: health.hp,
    maxHealth: health.maxHp,
  });
}

export function syncKernelHealthChannels(
  context: PlayerRuntimeStateContext,
  playerId: string,
  vitals: { health?: number; maxHealth?: number },
): void {
  if (!context.kernelBridge) return;

  const runtimePlayerId = context.getActiveRuntimePlayerId() ?? context.mpClientPlayerId;
  if (!runtimePlayerId || playerId !== runtimePlayerId) return;

  context.kernelBridge.syncPlayerVitals(playerId, {
    hp: vitals.health,
    maxHp: vitals.maxHealth,
  });
}

export function syncActiveHealthChannels(context: PlayerRuntimeStateContext): void {
  const playerId = context.getActiveRuntimePlayerId() ?? context.mpClientPlayerId;
  if (!playerId) return;
  syncHealthChannelsFromGAS(context, playerId);
}

export function getHealthChannelHpSummary(context: PlayerRuntimeStateContext): string {
  const playerId = context.getActiveRuntimePlayerId() ?? context.mpClientPlayerId;
  if (!playerId) return '—';
  return `${Math.round(context.healthSystem.getHp(playerId))}/${Math.round(context.healthSystem.getMaxHp(playerId))}`;
}

export function getHealthChannelShieldSummary(context: PlayerRuntimeStateContext): string {
  const playerId = context.getActiveRuntimePlayerId() ?? context.mpClientPlayerId;
  if (!playerId) return '—';
  return `${Math.round(context.healthSystem.getShield(playerId))}/${Math.round(context.healthSystem.getMaxShield(playerId))}`;
}

export function getHealthChannelGasSummary(context: PlayerRuntimeStateContext): string {
  const playerId = context.getActiveRuntimePlayerId() ?? context.mpClientPlayerId;
  if (!playerId) return '—';
  const attrs = Engine.getGasAttributeStore()?.get(playerId)?.snapshot();
  if (!attrs) return '—';
  return `HP ${Math.round(attrs.Health)}/${Math.round(attrs.MaxHealth)} | SH ${Math.round(attrs.Shield)}/${Math.round(attrs.MaxShield)}`;
}
