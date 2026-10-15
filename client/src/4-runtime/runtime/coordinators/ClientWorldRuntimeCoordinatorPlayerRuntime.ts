import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { SCHEMA_PATHS } from "@engine/4-runtime/runtime/foundation/state/hydrateStateManager";
import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { HUDSystem } from '../../../2-systems/gameplay/systems/HUDSystem';
import type { InventorySystem } from '../../../2-systems/gameplay/systems/inventory/InventorySystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/combat/WeaponSystem';
import type { GASBridge } from '../../../2-systems/gameplay/systems/gas/GASBridge';
import type { GameModeSystem } from '../../../2-systems/gameplay/game/GameModeSystem';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import type { AdaptiveRuntimeLayer } from '../../../2-systems/gameplay/systems/world/AdaptiveRuntimeLayer';
import type { GameModeManager } from '../../../2-systems/gameplay/game/GameModeManager';
import type { StateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager';
import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import { getTropicalHorrorArchetype } from '@engine/2-systems/ArchetypeDefinitions';
import { applyArchetypeSignatureAbility, applyFrontierPrimaryAttributes, applyHardcoreTag } from './AureliaCharacterProfileBinding';

export interface KernelBridgeAdapter {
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
  // Player init registration is idempotent and MUST run before the
  // PLAY_ACTIVE early-return below: the readiness record gates the
  // NetworkSyncSystem commandSink (PLAYER_INIT_COMPLETE). Skipping it when the
  // player was already actualized left the sink closed forever — inputs were
  // detoured away from the server and the player could never move.
  Engine.getEntityManager()?.registerPlayerInit(playerId);
  // 'entity', 'abilities', and 'avatar' marks are likewise idempotent and
  // belong before the early-return: the entity exists (it actualized the play
  // state) and the model bind re-runs harmlessly. The avatar phase previously
  // depended on the PlayerModelSystem non-repeated bind ordering — in
  // multiplayer, a hard_reset between binds nulled the local model and the
  // subsequent "repeated" bind skipped the mark, so PLAYER_INIT_COMPLETE never
  // fired, the commandSink stayed closed, and the player could never move.
  Engine.getEntityManager()?.markPlayerPhaseReady(playerId, 'entity');
  Engine.getEntityManager()?.markPlayerPhaseReady(playerId, 'abilities');
  Engine.getEntityManager()?.markPlayerPhaseReady(playerId, 'avatar');

  const currentPhase = (typeof window !== 'undefined' && (window as any).lifecycleOrchestrator?.getPhase?.()) ?? null;
  if (currentPhase === 'PLAY_ACTIVE') {
    const logEntry = `[ClientWorldRuntimeCoordinator] Skipped duplicate ensurePlayerRuntimeState call for already-active player ${playerId}`;
    console.info(logEntry, { timestamp: Engine.time.now(), phase: currentPhase });
    return;
  }

  context.gameHUD.setPlayerId(playerId);
  context.inventorySystem.initPlayer(playerId);
  context.weaponSystem.ensurePlayer(playerId);
  context.gasBridge.initPlayer(playerId);

  const loadout = context.engineGameModes.getSpawnLoadout(playerId);
  const archetype = getTropicalHorrorArchetype(loadout.archetypeId);
  context.abilitySystem.setConditionTags(playerId, [...(loadout.conditionTags ?? [])]);
  // `HasFireball` is NO LONGER added unconditionally here.
  //
  // It used to be, on the line below this comment, for every player of every
  // class. Only the Arcanist's starting staff grants it
  // (`frontier-archetypes.ts` arcanist.startItems → `grantsTag: 'HasFireball'`);
  // the Vanguard's and the Ranger's items both carry `grantsTag: null`, and
  // `mergeConditionTags` has already folded a real `grantsTag` into
  // `loadout.conditionTags` by the line above.
  //
  // So the unconditional add silently granted the Arcanist's signature ability
  // to all three classes, and `ability_fireball`'s `requiredTags: ['HasFireball']`
  // could never block anything — the gate read true for everyone. A class gate
  // that always passes is indistinguishable from no gate at all: it looks like
  // the Vanguard and the Ranger are fireball-capped, and nothing says otherwise.
  //
  // Do not re-add this as a blanket grant. If an ability should be available to
  // everyone, drop its `requiredTags` instead — that is an honest statement,
  // whereas a tag every player holds is a gate that lies about its own effect.
  //
  // Permadeath flag from the stored character sheet. Job tags are NOT set
  // here — FrontierJobSystem.registerPlayer owns those, and the sheet always
  // says 'neutral' while the player may already have sworn an oath.
  applyHardcoreTag(context.abilitySystem, playerId);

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

  // The CLASS's signature ability, armed from the character sheet.
  //
  // Every other ability in the game is granted by an item, which is why this
  // one was invisible: `signatureAbilityId` had no reader, so an Arcanist
  // spawned without Frost Nova and nothing anywhere said so. It is granted via
  // `grantClassAbility`, which re-arms on every item-grant rebuild, so picking
  // up loot cannot take the class's own spell away.
  applyArchetypeSignatureAbility(context.abilitySystem, playerId);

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
    // Aurelia Frontier D2 primaries, seeded from the stored character sheet.
    // These are SOURCE values, not modifiers: writing them via addModifiers
    // would re-apply on every modifier flush and compound without bound.
    // Spawn-vitals derived stats are deliberately NOT written here — they
    // already came in through the loadout above, and writing them again would
    // double-count. `CritChance` is the documented exception: it is not a
    // spawn vital and `SpawnLoadout` has no field for it, so the loadout cannot
    // carry it. See `applyFrontierPrimaryAttributes`.
    applyFrontierPrimaryAttributes(gasAttrs, playerId);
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
