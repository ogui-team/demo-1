/**
 * Every id the registry references must exist.
 *
 * THE BUG CLASS
 * -------------
 * `DataRegistry` stores its three arrays in `Map`s built by a `for`-loop and a
 * `set`, which means a reference to an id that does not exist is not an error.
 * It resolves to `undefined`, the caller takes a default branch, and the game
 * carries on. Three real bugs lived in exactly that space for long enough to be
 * reported as "that weapon does nothing":
 *
 *   - `weapon_pistol` → `ability_pistol_shot` (real: `ability_shoot_pistol`)
 *   - `weapon_shotgun` → `ability_shotgun_blast` (real: `ability_shoot_shotgun`)
 *   - `sigil_shroud` → `affix_stealthy` in its `affixPool`
 *
 * The third is the worst shape of the three, because an affix pool is a LIST:
 * one bad entry simply makes the roll come up empty sometimes, which looks like
 * bad luck rather than like a typo.
 *
 * And a fourth that is not a dangling reference at all: `status_marked` was
 * declared TWICE, 260 lines apart, with different durations and different
 * mechanics. The constructor's `Map.set` let the later one win, so the documented
 * tag-only version was dead code and `listEffects()` counted 39 entries for 38
 * effects. Duplicate ids are therefore checked too, even though nothing about
 * them is a compile error.
 */
import { describe, it, expect } from 'vitest';
import type { ItemTemplate } from '../../client/src/2-systems/gameplay/systems/gas/CombatTypes';
import { DATA_REGISTRY } from '../../client/src/2-systems/gameplay/systems/gas/DataRegistry';

describe('DataRegistry referential integrity', () => {
  const abilityIds = new Set(DATA_REGISTRY.abilities.map((a) => a.id));
  const effectIds = new Set(DATA_REGISTRY.effects.map((e) => e.id));

  it('has no duplicate ability ids', () => {
    const seen = new Set<string>();
    const duplicates = DATA_REGISTRY.abilities
      .map((a) => a.id)
      .filter((id) => (seen.has(id) ? true : (seen.add(id), false)));
    expect(duplicates).toEqual([]);
  });

  it('has no duplicate effect ids', () => {
    // The `status_marked` case. A Map silently collapses these, so the array is
    // the only place the duplication is still visible.
    const seen = new Set<string>();
    const duplicates = DATA_REGISTRY.effects
      .map((e) => e.id)
      .filter((id) => (seen.has(id) ? true : (seen.add(id), false)));
    expect(duplicates).toEqual([]);
  });

  it('has no duplicate item ids', () => {
    const seen = new Set<string>();
    const duplicates = DATA_REGISTRY.items
      .map((i) => i.id)
      .filter((id) => (seen.has(id) ? true : (seen.add(id), false)));
    expect(duplicates).toEqual([]);
  });

  it('every item activeAbilityId resolves to an ability', () => {
    // `null` IS a legal value and is not checked here.
    //
    // Ammunition, health packs and elixirs, melee weapons, and the direct-fire
    // tomes declare `activeAbilityId: null`, because they have no ability to
    // fire — they are consumed or swing directly. The field is typed
    // `string | null` so the data and the contract agree; this test guards the
    // opposite mistake: an activatable item that names an ability which does
    // not exist. Those were `weapon_pistol` and `weapon_shotgun`, two of the
    // most common elite drops, which equipped, rolled affixes and fired nothing.
    const activatable = DATA_REGISTRY.items.filter(
      (item): item is ItemTemplate & { activeAbilityId: string } =>
        item.activeAbilityId !== null && item.activeAbilityId !== undefined,
    );
    const dangling = activatable
      .filter((item) => !abilityIds.has(item.activeAbilityId))
      .map((item) => `${item.id} -> ${item.activeAbilityId}`);
    expect(dangling).toEqual([]);
  });

  it('every grantedAbilities entry resolves to an ability', () => {
    const dangling: string[] = [];
    for (const item of DATA_REGISTRY.items) {
      for (const abilityId of item.grantedAbilities ?? []) {
        if (!abilityIds.has(abilityId)) dangling.push(`${item.id} -> ${abilityId}`);
      }
    }
    expect(dangling).toEqual([]);
  });

  it('every affixPool entry resolves to an effect', () => {
    const dangling: string[] = [];
    for (const item of DATA_REGISTRY.items) {
      for (const affixId of item.affixPool ?? []) {
        if (!effectIds.has(affixId)) dangling.push(`${item.id} -> ${affixId}`);
      }
    }
    expect(dangling).toEqual([]);
  });

  it('every passiveEffectIds entry resolves to an effect', () => {
    const dangling: string[] = [];
    for (const item of DATA_REGISTRY.items) {
      for (const effectId of item.passiveEffectIds ?? []) {
        if (!effectIds.has(effectId)) dangling.push(`${item.id} -> ${effectId}`);
      }
    }
    expect(dangling).toEqual([]);
  });

  it('every ability effect reference resolves to an effect', () => {
    const dangling: string[] = [];
    for (const ability of DATA_REGISTRY.abilities) {
      for (const list of [ability.onHitEffectIds, ability.onCastEffectIds]) {
        for (const effectId of list ?? []) {
          if (!effectIds.has(effectId)) dangling.push(`${ability.id} -> ${effectId}`);
        }
      }
      for (const reaction of [...(ability.reactions ?? []), ...(ability.castReactions ?? [])]) {
        for (const effectId of reaction.effectIds ?? []) {
          if (!effectIds.has(effectId)) dangling.push(`${ability.id} -> ${effectId}`);
        }
      }
    }
    expect(dangling).toEqual([]);
  });

  it('every reaction effect reference resolves — including cast reactions', () => {
    // Split out from the block above on purpose. `castReactions` were added after
    // `reactions` and both are easy to forget when sweeping, and a `selfEffect`
    // with a bad id is a buff that never appears — the quietest possible
    // failure, since nothing fires and nothing breaks.
    const dangling: string[] = [];
    for (const ability of DATA_REGISTRY.abilities) {
      for (const reaction of ability.castReactions ?? []) {
        for (const effectId of reaction.effectIds ?? []) {
          if (!effectIds.has(effectId)) dangling.push(`${ability.id} -> ${effectId}`);
        }
      }
    }
    expect(dangling).toEqual([]);
  });

  it('every emitter ability reference resolves to an ability', () => {
    // `emitAbilityId` names another ABILITY, not an effect, and it is the one
    // reference type no other check covers: a turret whose emit id is wrong is a
    // drone that hovers for nine seconds and drops nothing.
    const dangling: string[] = [];
    for (const ability of DATA_REGISTRY.abilities) {
      const emitId = ability.projectile?.emitAbilityId;
      if (emitId !== undefined && !abilityIds.has(emitId)) {
        dangling.push(`${ability.id} -> ${emitId}`);
      }
      for (const id of ability.projectile?.burstAbilityIds ?? []) {
        if (!abilityIds.has(id)) dangling.push(`${ability.id} -> ${id}`);
      }
    }
    expect(dangling).toEqual([]);
  });
});