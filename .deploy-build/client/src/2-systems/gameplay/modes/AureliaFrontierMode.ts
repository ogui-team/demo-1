import {
  BaseGameMode,
  type GameModeContext,
  type SpawnLoadout,
} from '../game/GameModeSystem';

export const AURELIA_FRONTIER_MODE_ID = 'aurelia_frontier';
export const AURELIA_FRONTIER_MAP_ID = 'aurelia_frontier';

/**
 * Authored world extents. Mirrored from the runtime terrain module on purpose:
 * 2-systems must not import 4-runtime, so these are duplicated as plain data.
 */
import { AURELIA_PLAYABLE_HALF, AURELIA_WORLD_SIZE } from '@shared/contracts';
const WORLD_SIZE_METERS = AURELIA_WORLD_SIZE;
const PLAYABLE_HALF_METERS = AURELIA_PLAYABLE_HALF;

/**
 * Local-first open-world rules layer for the Aurelia Frontier tech demo.
 * World generation and population zones are owned by the runtime world
 * builder; this mode supplies the player-facing rules and exploration loadout.
 */
export class AureliaFrontierMode extends BaseGameMode {
  readonly name = AURELIA_FRONTIER_MODE_ID;
  readonly displayName = 'Aurelia Frontier';

  private discoveredRegions = new Set<string>(['willowmere-gate']);
  private explorationTimer = 0;

  protected override onInit(ctx: GameModeContext): void {
    ctx.broadcastEvent('exploration_session_start', {
      map: AURELIA_FRONTIER_MAP_ID,
      worldSizeMeters: WORLD_SIZE_METERS,
      playableHalfMeters: PLAYABLE_HALF_METERS,
      regions: [
        'Willowmere', 'Emberfall', 'Greenford', 'Crownspire Citadel',
        'Verdant Hollow', 'The Old Road', 'The Kingsway', 'Shattered Grove',
        'Ocean of Aurelia', 'Stonecrag Spine', 'Sunward Downs',
      ],
    });
  }

  protected override onTick(_ctx: GameModeContext, dt: number): void {
    this.explorationTimer += dt;
    if (this.explorationTimer < 15) return;
    this.explorationTimer = 0;
    // Kept as mode-owned state so a future quest/POI service can consume it
    // without coupling discovery rules to the procedural world renderer.
    this.discoveredRegions.add('frontier-open');
  }

  getSpawnLoadout(_playerId: string): SpawnLoadout {
    return {
      // ORDER IS LOADOUT SEMANTICS, not a preference.
      //
      // `buildOfflineInventory` equips the FIRST `weapon_` item it is handed,
      // and the toolbar activates that slot — so "first" is "in your hand at
      // spawn". This list led with `shortsword`, whose hitscan `range` is 3.0 m.
      // Every zombie past three metres was therefore a clean raycast miss, and
      // the shortsword has `muzzleFlash: false` with a 3.6 m, 60 ms tracer, so a
      // miss produced nothing on screen at all. That is the whole "the zombies
      // have no hitbox" report: the hitbox was always there, and nothing in the
      // player's hands could reach it.
      //
      // A firearm leads, the blade follows as the close-quarters answer. Both
      // ids resolve to real inventory items and real WEAPON_PRESETS entries.
      weapons: ['pistol', 'shotgun', 'shortsword'],
      startAmmo: {
        pistol: { current: 24, reserve: 240 },
        shotgun: { current: 16, reserve: 96 },
      },
      maxHealth: 160,
      maxMana: 75,
      // The SHIELD POOL, in hit points. This is the armor concept, stated once.
      //
      // The line below it used to read `armor: 15` — an ABSOLUTE number in the
      // FRACTION slot. `HealthSystem.register` clamps that field to [0, 1], so
      // 15 became 1.0, which is 100% damage reduction: a player with no saved
      // character sheet was COMPLETELY INVULNERABLE. And because
      // `applyProfileToSpawnLoadout` overwrites the field with a correct
      // fraction the moment a sheet exists, it only ever bit players who had
      // never opened the creation screen — the population a fresh tester is in.
      //
      // `armor` is now deliberately absent. The CLASS owns the damage-reduction
      // fraction (`FRONTIER_ARCHETYPES[x].vitals.armor` — 0.35 / 0.18 / 0.12),
      // exactly as the server's `damageReduction` reads it. A mode defaulting
      // the mode's own armor would be the third place to answer the same
      // question, and the other two disagree.
      moveSpeed: 6.2,
      damageMultiplier: 1.15,
      attackSpeed: 1,
      playerClass: 'Frontier Wayfarer',
      conditionTags: ['open-world', 'explorer'],
    };
  }
}
