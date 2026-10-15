/**
 * AureliaCharacterProfileBinding — folds a saved character sheet into the
 * existing spawn pipeline.
 *
 * WHY A SEPARATE MODULE
 * --------------------
 * `bootstrapClientRuntime.ts` is already 1400+ lines and owns a lot of
 * unrelated wiring. The spawn-loadout resolver is a pure function of
 * (profile, base loadout), so it belongs in its own testable file rather than
 * inline in the bootstrap.
 *
 * HOW IT ATTACHES
 * ---------------
 * Through the EXISTING `GameModeSystem.setSpawnLoadoutResolver` seam, not a
 * new path. That means the character sheet flows through the same code that
 * already handles archetype merging, multiplayer gating and the local-player
 * check, so none of that logic has to be duplicated or can be bypassed.
 *
 * The GAS attribute seeding is a separate, later step (attributes are seeded
 * once the player entity exists, not at loadout time) and is exposed here as
 * `applyFrontierPrimaryAttributes` for the caller to invoke after spawn.
 */

import type { SpawnLoadout } from '../../../2-systems/gameplay/game/GameModeSystem';
import type { AttributeContainer } from '../../../2-systems/gameplay/systems/gas/AttributeContainer';
import type { AbilitySystem } from '../../../2-systems/gameplay/systems/gas/AbilitySystem';
import { loadFrontierCharacterProfile } from '../../ui/AureliaAttributeAllocator';
import {
  FRONTIER_ARCHETYPES,
  deriveFrontierStats,
  type ICharacterProfile,
} from '../../../2-systems/gameplay/systems/frontier/FrontierContracts';
// Reach, not flavour. `isRangedWeapon` decides which weapon a player spawns
// holding, and it answers that from `resolveWeaponReach` rather than from
// `fireMode` — a projectile weapon like the Spirit-Swarm Staff has no `range`
// field at all and reaches `speed * lifetime`.
import { isRangedWeapon } from '@shared/contracts';

/**
 * The archetype's auto-equipped weapons first, then the mode's, deduplicated.
 *
 * Order is loadout semantics, not cosmetics: `buildOfflineInventory` equips the
 * FIRST `weapon_` item it is handed and the toolbar activates that slot. So
 * "first" is "in your hand at spawn", and putting the mode's list first would
 * quietly demote whatever the character sheet is for.
 *
 * …and that last clause is exactly what broke the first version of this. The
 * Vanguard's signature weapon is a `shortsword`, whose reach is 3.0 m. Leading
 * with the archetype therefore still spawned the player holding a blade, and a
 * zombie at 10 m stayed an unreachable raycast miss — the merge fixed "the kit
 * was deleted" and left "the kit cannot fight".
 *
 * So the archetype leads, EXCEPT that a melee-only first weapon yields to the
 * first weapon that can actually engage. This is the one rule that has to hold
 * for every archetype without special-casing any: a player must never spawn
 * holding something they cannot fight a zombie with, and the sheet still decides
 * what the rest of the kit is. Ordering is stable within each source, so the
 * class's own priority is preserved among weapons that can actually shoot.
 *
 * Deduplicated by item id, because a melee weapon in both lists is the NORMAL
 * case: `shortsword` is both the Vanguard's signature and the mode's
 * close-quarters answer. Without this the player would hold two identical blades.
 */
function mergeWeapons(archetypeWeapons: string[], modeWeapons: string[]): string[] {
  const merged: string[] = [];
  for (const weaponId of [...archetypeWeapons, ...modeWeapons]) {
    if (merged.includes(weaponId)) continue;
    merged.push(weaponId);
  }

  // Promote the first ranged weapon to the front. Scoped to the FIRST such
  // weapon only, so the archetype's own ordering is otherwise untouched — this
  // moves one entry, it does not sort the kit.
  const firstRanged = merged.findIndex((weaponId) => isRangedWeapon(stripItemPrefix(weaponId)));
  if (firstRanged > 0) {
    const [promoted] = merged.splice(firstRanged, 1);
    merged.unshift(promoted);
  }
  return merged;
}

function stripItemPrefix(itemId: string): string {
  return itemId.startsWith('weapon_') ? itemId.slice('weapon_'.length) : itemId;
}

/**
 * Rewrites a mode's spawn loadout from the character sheet.
 *
 * Every field is an OVERRIDE of the mode default rather than an addition: the
 * archetype is meant to define the character's identity, and a Vanguard that
 * inherited the mode's 160 health would not be a Vanguard. Fields the sheet
 * does not speak for (startAmmo) are left to the mode.
 */
export function applyProfileToSpawnLoadout(
  baseLoadout: SpawnLoadout,
  profile: ICharacterProfile | null,
): SpawnLoadout {
  if (!profile) return baseLoadout;
  const archetype = FRONTIER_ARCHETYPES[profile.archetypeId];
  const derived = deriveFrontierStats(archetype, profile.allocation);

  const archetypeWeapons = archetype.startItems
    .filter((item) => item.autoEquip)
    .map((item) => item.itemId);

  return {
    ...baseLoadout,
    // MERGED, not replaced. This was `weapons.length > 0 ? weapons :
    // baseLoadout.weapons`, which meant an archetype's start items were an
    // OVERRIDE of the whole loadout — the thing this function is explicitly
    // NOT supposed to do for any other field. The header says every field is an
    // override "rather than an addition", and for `maxHealth` that is correct:
    // a Vanguard that inherited 160 health would not be a Vanguard. For the
    // WEAPON LIST it is not, because the archetype's list is not a stat, it is
    // a starting kit, and the mode's list is the kit the map was balanced
    // around.
    //
    // What that produced: `FRONTIER_ARCHETYPES.vanguard.startItems` is a single
    // `shortsword`, so picking the Vanguard — the default first archetype —
    // replaced `['shortsword','pistol','shotgun']` with `['shortsword']`. The
    // player spawns holding a 3.0 m melee blade and nothing else, and every
    // hit on a zombie past 3 m is a clean raycast miss. That reads as "the
    // zombies have no hitbox"; the hitbox is fine, the weapon cannot reach.
    //
    // Archetype weapons come FIRST so the class still defines what is in hand
    // at spawn — that is the identity the sheet is selling, and the toolbar
    // equips the first entry. The mode's weapons follow as the baseline, so
    // the kit is a superset rather than a swap.
    weapons: mergeWeapons(archetypeWeapons, baseLoadout.weapons),
    maxHealth: derived.maxHealth,
    maxMana: derived.maxMana,
    maxShield: archetype.vitals.maxShield,
    armor: derived.armor,
    moveSpeed: derived.moveSpeed,
    damageMultiplier: derived.damageMultiplier,
    attackSpeed: baseLoadout.attackSpeed ?? 1,
    playerClass: archetype.label,
    // Preserve any condition tags the mode already declared (e.g.
    // 'open-world') and add the archetype's own grants on top.
    conditionTags: mergeConditionTags(
      baseLoadout.conditionTags,
      archetype.startItems.map((item) => item.grantsTag).filter((tag): tag is string => tag !== null),
    ),
  };
}

/**
 * Builds the resolver handed to `setSpawnLoadoutResolver`.
 *
 * Returns the base loadout untouched when there is no profile, so a player who
 * has never opened the creation screen still gets the mode's default kit
 * rather than being blocked or silently given an empty loadout.
 */
export function createCharacterProfileLoadoutResolver(
  loadProfile: () => ICharacterProfile | null,
): (playerId: string, baseLoadout: SpawnLoadout) => SpawnLoadout {
  return (_playerId, baseLoadout) => applyProfileToSpawnLoadout(baseLoadout, loadProfile());
}

/**
 * Seeds ONLY the four D2 primary attributes into the GAS attribute store.
 *
 * SCOPE IS DELIBERATELY NARROW. MaxHealth, MaxMana, MoveSpeed and
 * DamageMultiplier are intentionally NOT written here: they already reach the
 * player through the spawn loadout, which `applyProfileToSpawnLoadout` rewrites
 * from the very same sheet. Writing them here as well would double-count — the
 * player would show 380 health on a sheet that says 190, and it would be
 * non-deterministic about which path won.
 *
 * `CritChance` USED TO BE in that list, and the claim was that it too reached
 * the player "through the spawn loadout". That was false, and it is the reason
 * every class critted at the same 5% flat default: `SpawnLoadout` has no
 * `critChance` field at all (`GameModeSystem.ts` — maxHealth, maxMana,
 * maxShield, armor, moveSpeed, damageMultiplier, attackSpeed, and nothing
 * else), and `applyProfileToSpawnLoadout` writes maxHealth/maxMana/maxShield/
 * armor/moveSpeed/damageMultiplier — not critChance. `deriveFrontierStats`
 * returned the value, and it was then dropped on the floor.
 *
 * It is written here instead, because this IS the path for it. Crit is not a
 * spawn-vitals field: it is read per crit roll by `AbilitySystem._applyCrit`
 * from `snapshot.CritChance`, and GAS is the only store that read ever consults.
 * The loadout cannot carry it, so seeding the attribute is the fix rather than
 * a workaround — and it is the same one-line shape as the primaries below.
 *
 * This function is called from
 * `ClientWorldRuntimeCoordinatorPlayerRuntime.ensurePlayerRuntimeState`,
 * immediately after the attribute container is created, because that is the
 * single place every player — local, remote, or respawned — passes through.
 * Seeding it anywhere else risks a player existing without primaries.
 *
 * @returns false when the player has no attribute container yet.
 */
export function applyFrontierPrimaryAttributes(
  container: AttributeContainer,
  playerId: string,
): boolean {
  const profile = loadFrontierCharacterProfile();
  if (!profile) return false;
  container.setBase('Strength', profile.allocation.strength);
  container.setBase('Dexterity', profile.allocation.dexterity);
  container.setBase('Vitality', profile.allocation.vitality);
  container.setBase('Energy', profile.allocation.energy);
  // The crit chance the sheet actually implies, not the flat 0.05 default. The
  // per-class `critChancePerDexterity` is the whole reason a Ranger crits twice
  // as often as a Vanguard; without this line that coefficient is dead.
  const archetype = FRONTIER_ARCHETYPES[profile.archetypeId];
  if (archetype) {
    container.setBase('CritChance', deriveFrontierStats(archetype, profile.allocation).critChance);
  }
  return true;
}

/**
 * The `Hardcore` condition tag, derived from the sheet.
 *
 * JOB TAGS ARE DELIBERATELY NOT WRITTEN HERE. `FrontierJobSystem.registerPlayer`
 * already applies `Job.Neutral` on first sight of a player, and
 * `wearCloak` / `setDisguise` own every subsequent transition. Writing the job
 * tag from the character sheet as well would give the job two owners, and the
 * sheet's value (always 'neutral') would fight the oath the player actually
 * took at a settlement. The job is sworn in the world, not at character
 * creation — that is the whole point of the oath.
 *
 * Hardcore is the opposite case: it comes from the sheet, never changes at
 * runtime, and nothing else writes it.
 */
export function applyHardcoreTag(abilities: AbilitySystem, playerId: string): boolean {
  const profile = loadFrontierCharacterProfile();
  if (!profile) return false;
  if (profile.hardcore) {
    abilities.addConditionTag(playerId, 'Hardcore');
    return true;
  }
  return false;
}

/**
 * The CLASS's signature ability, armed into the GAS input path.
 *
 * THE BUG THIS FIXES
 * ------------------
 * `FRONTIER_ARCHETYPES[*].signatureAbilityId` was authored data with no reader
 * anywhere in the tree. The docblock that introduced it says the archetype is
 * "the source of truth for what a class can do", and nothing ever asked it
 * what the class could DO: abilities are granted by items, and no item grants
 * Frost Nova. So an Arcanist spawned with the right weapons and a
 * character sheet that named a spell they never had — and the actionbar had no
 * ability channel to show one in.
 *
 * The actionbar is grid/ability-fed through `ToolbarSystem` →
 * `AbilitySystem.resolveInput` → armed entries, so the honest route into it is
 * the ability layer's own public `grantClassAbility`, which is what makes the
 * ability answer the primary press at `INPUT_PRIORITY.primaryAbility`. The
 * equipped staff stays the fallback for the same press, which is the existing
 * behaviour when an armed ability is on cooldown.
 *
 * Called from `ensurePlayerRuntimeState`, the single place every player passes
 * through. Returns false when there is no sheet (a player who never opened the
 * creation screen spawns as the default archetype's class and gets its
 * signature) or when the registry does not know the ability.
 */
export function applyArchetypeSignatureAbility(
  abilities: AbilitySystem,
  playerId: string,
): boolean {
  const profile = loadFrontierCharacterProfile();
  if (!profile) return false;
  const archetype = FRONTIER_ARCHETYPES[profile.archetypeId];
  if (!archetype?.signatureAbilityId) return false;
  return abilities.grantClassAbility(playerId, archetype.signatureAbilityId);
}

/** Merges tag lists, de-duplicating. Neither input is mutated. */
function mergeConditionTags(
  base: string[] | undefined,
  extra: string[],
): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const tag of base ?? []) {
    if (seen.has(tag)) continue;
    seen.add(tag);
    merged.push(tag);
  }
  for (const tag of extra) {
    if (seen.has(tag)) continue;
    seen.add(tag);
    merged.push(tag);
  }
  return merged;
}
