/**
 * Enemy bestiary — "unlocked on first encounter/kill" player-facing records.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `enemy-variants.ts` and `frontier-pack.ts` define what enemies exist, but
 * nothing tracks "this player has seen (or killed) this kind" — the codex
 * unlock state an enemy bestiary needs. This module owns that table and the
 * unlock logic; nothing here draws a screen.
 *
 * One owner: every entry is keyed by an `EnemyVariantId`, and the table must
 * cover exactly the variants `enemy-variants.ts` names. A variant added to
 * the union but not the table is an enemy the codex can never record; an
 * entry for a variant that no longer exists is a dead row. Both are caught
 * by the parity test.
 *
 * Import-free: no engine, no THREE, no clock. Unlocks are pure over injected
 * timestamps.
 */

import type { EnemyVariantId } from './enemy-variants';

export type BestiaryUnlockOn = 'first-sight' | 'first-kill';

export interface BestiaryEntry {
  /** Matches one member of `EnemyVariantId` — one owner of this axis. */
  readonly enemyVariantId: EnemyVariantId;
  readonly label: string;
  readonly description: string;
  /** What first unlocks this entry. */
  readonly unlockOn: BestiaryUnlockOn;
}

/**
 * The authored bestiary table. One row per enemy variant.
 *
 * APPEND ONLY when a new variant lands in `enemy-variants.ts`, and the
 * parity test (`test/shared/bestiary.test.ts`) will fail until this table
 * grows to match.
 */
export const BESTIARY: readonly BestiaryEntry[] = [
  { enemyVariantId: 'decay-husk', label: 'Decay Husk', description: 'A shambling corpse animated by rot.', unlockOn: 'first-sight' },
  { enemyVariantId: 'canopy-stalker', label: 'Canopy Stalker', description: 'Leaps from the treeline; ambush predator.', unlockOn: 'first-sight' },
  { enemyVariantId: 'rot-mask', label: 'Rot-Mask', description: 'Wears a fungal mask that blocks the killing blow.', unlockOn: 'first-kill' },
  { enemyVariantId: 'bog-witch', label: 'Bog Witch', description: 'Hurls blight from the shallows.', unlockOn: 'first-kill' },
  { enemyVariantId: 'rootscourge', label: 'Rootscourge', description: 'Entangles prey in living roots.', unlockOn: 'first-kill' },
  { enemyVariantId: 'nightmare-raptor', label: 'Nightmare Raptor', description: 'Pack hunter; flanks the unwary.', unlockOn: 'first-kill' },
  { enemyVariantId: 'bog-fiend', label: 'Bog Fiend', description: 'A bloated thing of methane and sludge.', unlockOn: 'first-kill' },
  { enemyVariantId: 'ash-covenant', label: 'Ash Covenant', description: 'Cloaked in ash; strikes with blessed iron.', unlockOn: 'first-kill' },
  { enemyVariantId: 'drowned-court', label: 'Drowned Courtier', description: 'Drips brine from a crown that should have stayed lost.', unlockOn: 'first-kill' },
  { enemyVariantId: 'obsidian-choir', label: 'Obsidian Choir', description: 'Sings in stone; each voice a shard.', unlockOn: 'first-kill' },
  { enemyVariantId: 'harpy-clutch', label: 'Harpy Clutch', description: 'Dives from the cliffs in screeching numbers.', unlockOn: 'first-sight' },
  { enemyVariantId: 'sun-adept', label: 'Sun Adept', description: 'Channels the Sunwell into searing light.', unlockOn: 'first-kill' },
  { enemyVariantId: 'caiman-warden', label: 'Caiman Warden', description: 'Armored jaw and a tower shield.', unlockOn: 'first-kill' },
  { enemyVariantId: 'drake-ascendant', label: 'Drake Ascendant', description: 'Half-hatched, already burning.', unlockOn: 'first-kill' },
  { enemyVariantId: 'kraken-tide', label: 'Kraken Tide', description: 'Brings the deep with it wherever it walks.', unlockOn: 'first-kill' },
  { enemyVariantId: 'jungle-titan', label: 'Jungle Titan', description: 'A mountain that walks and frowns.', unlockOn: 'first-kill' },
  { enemyVariantId: 'blood-monarch', label: 'Blood Monarch', description: 'Commands the tide of its own spilled blood.', unlockOn: 'first-kill' },
  { enemyVariantId: 'abyssal-lords', label: 'Abyssal Lord', description: 'Whatever it is, it is not from this depth.', unlockOn: 'first-kill' },
];

/** Entry lookup by variant id. */
export const BESTIARY_BY_VARIANT: ReadonlyMap<EnemyVariantId, BestiaryEntry> = new Map(
  BESTIARY.map((entry) => [entry.enemyVariantId, entry]),
);

/** Is this variant id a recognized bestiary entry? */
export function isBestiaryVariantId(id: string): id is EnemyVariantId {
  return BESTIARY_BY_VARIANT.has(id as EnemyVariantId);
}

/** The player's bestiary: the set of variants they have unlocked. */
export interface BestiaryState {
  readonly unlocked: ReadonlySet<EnemyVariantId>;
}

/** Fresh bestiary state for a player who has seen nothing. */
export function createBestiaryState(): BestiaryState {
  return { unlocked: new Set<EnemyVariantId>() };
}

/**
 * Records that the player sighted a variant. Unlocks entries whose
 * `unlockOn` is `'first-sight'`; idempotent on repeats.
 */
export function onFirstSight(
  state: BestiaryState,
  variantId: EnemyVariantId,
): BestiaryState {
  const entry = BESTIARY_BY_VARIANT.get(variantId);
  if (entry == null || entry.unlockOn !== 'first-sight') return state;
  if (state.unlocked.has(variantId)) return state;
  return { unlocked: new Set([...state.unlocked, variantId]) };
}

/**
 * Records that the player killed a variant. Unlocks entries whose
 * `unlockOn` is `'first-kill'`; idempotent on repeats.
 */
export function onFirstKill(
  state: BestiaryState,
  variantId: EnemyVariantId,
): BestiaryState {
  const entry = BESTIARY_BY_VARIANT.get(variantId);
  if (entry == null || entry.unlockOn !== 'first-kill') return state;
  if (state.unlocked.has(variantId)) return state;
  return { unlocked: new Set([...state.unlocked, variantId]) };
}

/** True when the variant's entry is unlocked for this player. */
export function isUnlocked(state: BestiaryState, variantId: EnemyVariantId): boolean {
  return state.unlocked.has(variantId);
}
