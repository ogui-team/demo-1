import { normalizeAvatarAppearance, type AvatarAppearance } from './gameplay/game/AvatarBuilder';
import {
  DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID,
  TROPICAL_HORROR_ARCHETYPE_IDS,
  TROPICAL_HORROR_ARCHETYPE_STORAGE_KEY,
  cloneTropicalHorrorArchetypeAppearance as cloneSharedTropicalHorrorArchetypeAppearance,
  getTropicalHorrorArchetype as getSharedTropicalHorrorArchetype,
  resolveTropicalHorrorArchetypeId,
  type TropicalHorrorArchetypeDefinition as SharedTropicalHorrorArchetypeDefinition,
  type TropicalHorrorArchetypeId,
  type TropicalHorrorDamageTheme,
  type TropicalHorrorHUDTheme,
} from '@shared/contracts';

export {
  DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID,
  TROPICAL_HORROR_ARCHETYPE_IDS,
  TROPICAL_HORROR_ARCHETYPE_STORAGE_KEY,
  resolveTropicalHorrorArchetypeId,
};
export type { TropicalHorrorArchetypeId, TropicalHorrorDamageTheme, TropicalHorrorHUDTheme };

export interface TropicalHorrorArchetypeDefinition extends Omit<SharedTropicalHorrorArchetypeDefinition, 'appearance'> {
  appearance: AvatarAppearance;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function toClientArchetypeDefinition(definition: SharedTropicalHorrorArchetypeDefinition): TropicalHorrorArchetypeDefinition {
  return {
    ...definition,
    appearance: normalizeAvatarAppearance(definition.appearance),
  };
}

export function cloneTropicalHorrorArchetypeAppearance(archetypeId: TropicalHorrorArchetypeId): AvatarAppearance {
  return normalizeAvatarAppearance(cloneSharedTropicalHorrorArchetypeAppearance(archetypeId));
}

export function listTropicalHorrorArchetypes(): TropicalHorrorArchetypeDefinition[] {
  return TROPICAL_HORROR_ARCHETYPE_IDS.map((id) => getTropicalHorrorArchetype(id));
}

export function getTropicalHorrorArchetype(archetypeId?: TropicalHorrorArchetypeId | null): TropicalHorrorArchetypeDefinition {
  return toClientArchetypeDefinition(getSharedTropicalHorrorArchetype(archetypeId));
}

export function persistTropicalHorrorArchetypeSelection(storage: StorageLike | null | undefined, archetypeId: TropicalHorrorArchetypeId): void {
  if (!storage) {
    return;
  }

  try {
    storage.setItem(TROPICAL_HORROR_ARCHETYPE_STORAGE_KEY, archetypeId);
  } catch {
    // Ignore storage failures in restrictive browser contexts.
  }
}

export function resolveTropicalHorrorArchetypeSelection(search: string, storage?: StorageLike | null): TropicalHorrorArchetypeId {
  const params = new URLSearchParams(search);
  const queryCandidate = resolveTropicalHorrorArchetypeId(
    params.get('archetype') ?? params.get('class') ?? params.get('loadout'),
  );
  if (queryCandidate) {
    return queryCandidate;
  }

  const storageCandidate = resolveTropicalHorrorArchetypeId(
    storage?.getItem(TROPICAL_HORROR_ARCHETYPE_STORAGE_KEY) ?? null,
  );
  return storageCandidate ?? DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID;
}

// `mergeSpawnLoadoutWithArchetype` was deleted here on 2026-10-01.
//
// It ran LAST in the spawn-loadout resolver and overwrote nine of thirteen
// fields — including the allocation-derived maxHealth, maxMana, moveSpeed and
// damageMultiplier that `applyProfileToSpawnLoadout` had just computed from the
// player's own sheet. The class name on the loadout was the LOBBY's
// (`Ravager` / `Shaman` / `Stalker`) while the sheet the player had built
// (`vanguard` / `ranger` / `arcanist`) was discarded, and the equipped weapon
// was the lobby's too, prepended ahead of the one the sheet granted.
//
// Two class systems both reaching one loadout, with the loser winning, is the
// failure this whole consolidation exists to remove — so the function is gone
// rather than merely uncalled. Leaving it exported means the next person to
// wire a second resolver reaches for it, and the bug returns with no test
// failing.
//
// The TropicalHorror archetype is still the source of the player's APPEARANCE
// and of the lobby's class badge. What it no longer does is decide stats.
//
// One casualty to be aware of: this also removed a silent unit swap. Line 109
// assigned `armor: archetype.stats.armor` — a FRACTION, 0.08 to 0.18 — into the
// loadout's `armor` field, which `AureliaFrontierMode` fills with an ABSOLUTE
// 15. Two units in one field, and the merge was the code that swapped them.
// Neither side has been reconciled yet; see the open armor-semantics question.