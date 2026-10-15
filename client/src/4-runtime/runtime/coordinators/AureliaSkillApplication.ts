import type { HealthSystem } from '../../../2-systems/gameplay/systems/HealthSystem';
import type { GameModeSystem } from '../../../2-systems/gameplay/game/GameModeSystem';
import type { WeaponSystem } from '../../../2-systems/gameplay/systems/combat/WeaponSystem';
import type { AureliaEconomySnapshot } from './AureliaEconomyService';

export interface AureliaSkillApplyContext {
  healthSystem: HealthSystem;
  weaponSystem: WeaponSystem;
  engineGameModes: GameModeSystem;
  /** Writes a movement modifier onto the replicated player state. */
  setMovementSpeedMultiplier: (playerId: string, speedMultiplier: number) => void;
}

/**
 * Applies purchased skill bonuses to a live player.
 *
 * Vitals are clamped so a bonus never overheals above the new maximum, and the
 * movement bonus is written through the existing status movement modifier
 * channel that client prediction already reads.
 */
export function applyAureliaSkillBonuses(
  context: AureliaSkillApplyContext,
  playerId: string,
  snapshot: AureliaEconomySnapshot,
): void {
  const modifiers = snapshot.totalModifiers;

  // Weapon damage bonus FIRST, before the health guard below.
  //
  // This was computed and dropped on the floor: `weaponSystem` was passed in
  // and never touched, so 'Marksman Drill' (+18%) and 'Frontier Wrath' (+30%)
  // bought nothing at all. It goes through the stat block, the only place
  // weapon damage is derived, so it also folds in the player's plus levels and
  // affixes instead of fighting them.
  //
  // Ordering matters because the whole function used to bail out early on a
  // missing health record, which would have swallowed this buff too.
  context.weaponSystem.setSkillDamageBonus(playerId, modifiers.damageMultiplierBonus);

  // AGI: reload-speed bonus – wird in WeaponSystem.setSkillDamageBonus
  // weitergereicht, dort in WeaponStatModifier überführt und in
  // computeEffectiveWeaponStats in WeaponStatCalculator als Faktor für
  // reloadTime verwendet.
  context.weaponSystem.setAgiReloadSpeedBonus(playerId, modifiers.agiReloadSpeedBonus);

  // TEC: magazin-/recoil-Bonus – analog durch die gleiche Kette.
  context.weaponSystem.setTecMagazineBonus(playerId, modifiers.tecMagazineBonus);

  const health = context.healthSystem.get(playerId);
  if (!health) return;

  const baseLoadout = context.engineGameModes.getSpawnLoadout(playerId);
  const maxHp = (baseLoadout.maxHealth ?? 100) + modifiers.maxHealthBonus;
  const maxShield = (baseLoadout.maxShield ?? 0) + modifiers.maxShieldBonus;

  // A raised maximum must not leave the player overfull, and current values
  // must never exceed the new ceiling.
  //
  // `armor` is deliberately NOT passed. It used to be:
  //
  //   const armor = baseLoadout.armor ?? 0.1;
  //   ... syncVitals(playerId, { ..., armor });
  //
  // Nothing here justifies writing it. `AureliaSkillDefinition['modifiers']`
  // carries exactly four fields — `maxHealthBonus`, `maxShieldBonus`,
  // `moveSpeedMultiplier`, `damageMultiplierBonus` — and NOT ONE of them
  // touches damage reduction, so a purchased skill has no opinion about
  // armour at all. The write only re-stated whatever the loadout already
  // said, which is the second thing wrong with it: for a player with no
  // saved character sheet `baseLoadout.armor` is `undefined` (the Frontier
  // mode omits it on purpose and `applyProfileToSpawnLoadout` returns the
  // base loadout untouched without a sheet), so the `?? 0.1` fallback
  // overwrote the 0.18 the spawn path had set from the class sheet with a
  // magic constant that appears in no table. Buying your first skill
  // silently lowered the player's damage reduction.
  //
  // `syncVitals` only writes a field whose value is `typeof === 'number'`
  // (HealthSystem.syncVitals), so leaving `armor` out preserves it.
  context.healthSystem.syncVitals(playerId, {
    hp: Math.min(health.hp, maxHp),
    maxHp,
    shield: Math.min(health.shield, maxShield),
    maxShield,
  });

  context.setMovementSpeedMultiplier(playerId, modifiers.moveSpeedMultiplier);
}

/**
 * Grants a vendor-sold weapon to the player and makes it the active one.
 * Returns false when the weapon system rejects the id.
 *
 * The id is passed through as given — `weapon_<id>` from the panel, or a bare
 * preset key from a script — because `WeaponSystem.toDefinitionKey` owns that
 * resolution. This used to strip the prefix itself, which is the copy of the
 * guess that made an aliased id silently ungrantable here while the vendor path
 * beside it worked by accident.
 */
export function grantAureliaWeapon(
  context: Pick<AureliaSkillApplyContext, 'weaponSystem'>,
  playerId: string,
  weaponId: string,
): boolean {
  const added = context.weaponSystem.giveWeapon(playerId, weaponId, -1);
  if (!added) return false;
  context.weaponSystem.equip(playerId, weaponId);
  return true;
}
