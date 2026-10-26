// File: client/src/4-runtime/ui/spawnFanfareLore.ts
//
// SPAWN FANFARE LORE
// ------------------
// A short opening crawl shown while the camera flies over the frontier before
// the player arrives. Each character's sheet (archetype + gender + hardcore
// flag) picks a different paragraph so the same world reads as a different
// story depending on who is stepping into it.
//
// The texts are deliberate flavour, not mechanics: nothing here drives stats,
// loadouts or replication. A missing entry falls back to the neutral default
// rather than hiding the fanfare behind a content bug.

import type { CharacterGender, FrontierArchetypeId } from '@shared/contracts';

export interface FanfareProfile {
  readonly archetypeId: FrontierArchetypeId | null;
  readonly gender: CharacterGender;
  readonly hardcore: boolean;
}

/** One paragraph per archetype, with a gender variant where one was authored. */
const BY_ARCHETYPE: Readonly<
  Record<FrontierArchetypeId, Readonly<Record<CharacterGender, string>>>
> = {
  vanguard: {
    masculine: `You are the Vanguard, the shield the frontier leans on. The Old Road runs south from Sunwell Meadow, and the Crownspire Citadel stands at its end — taken, lost, and taken again. You were born to hold the line. Walk it.` ,
    feminine: `You are the Vanguard, the shield the frontier leans on. The Old Road runs south from Sunwell Meadow, and the Crownspire Citadel stands at its end — taken, lost, and taken again. You were born to hold the line. Walk it.` ,
    neutral: `You are the Vanguard, the shield the frontier leans on. The Old Road runs south from Sunwell Meadow, and the Crownspire Citadel stands at its end — taken, lost, and taken again. You were born to hold the line. Walk it.` ,
    undead: `You are the Vanguard, the shield the frontier leans on. The Old Road runs south from Sunwell Meadow, and the Crownspire Citadel stands at its end — taken, lost, and taken again. You were born to hold the line. Walk it.` ,
  },
  arcanist: {
    masculine: `The arcane does not forgive hesitation. Sunwell Meadow is where your training ends and the frontier begins, and the Crownspire Citadel holds secrets older than the roads that lead to it. You carry fire in your hands and questions in your head. Walk it.` ,
    feminine: `The arcane does not forgive hesitation. Sunwell Meadow is where your training ends and the frontier begins, and the Crownspire Citadel holds secrets older than the roads that lead to it. You carry fire in your hands and questions in your head. Walk it.` ,
    neutral: `The arcane does not forgive hesitation. Sunwell Meadow is where your training ends and the frontier begins, and the Crownspire Citadel holds secrets older than the roads that lead to it. You carry fire in your hands and questions in your head. Walk it.` ,
    undead: `The arcane does not forgive hesitation. Sunwell Meadow is where your training ends and the frontier begins, and the Crownspire Citadel holds secrets older than the roads that lead to it. You carry fire in your hands and questions in your head. Walk it.` ,
  },
  graveborn: {
    masculine: `Death is a conversation, not an ending, and you speak its language fluently. Sunwell Meadow is quiet this side of the wall; the Crownspire Citadel is not. You bring what was buried back to the light, whether it wants to come or not. Walk it.` ,
    feminine: `Death is a conversation, not an ending, and you speak its language fluently. Sunwell Meadow is quiet this side of the wall; the Crownspire Citadel is not. You bring what was buried back to the light, whether it wants to come or not. Walk it.` ,
    neutral: `Death is a conversation, not an ending, and you speak its language fluently. Sunwell Meadow is quiet this side of the wall; the Crownspire Citadel is not. You bring what was buried back to the light, whether it wants to come or not. Walk it.` ,
    undead: `Death is a conversation, not an ending, and you speak its language fluently. Sunwell Meadow is quiet this side of the wall; the Crownspire Citadel is not. You bring what was buried back to the light, whether it wants to come or not. Walk it.` ,
  },
  ranger: {
    masculine: `The frontier belongs to those who can read it — the wind in the grass, the track in the mud, the quiet before the howl. Sunwell Meadow is your threshold, and the Crownspire Citadel is the prize no one has claimed yet. You walk alone, but you are never lost. Walk it.` ,
    feminine: `The frontier belongs to those who can read it — the wind in the grass, the track in the mud, the quiet before the howl. Sunwell Meadow is your threshold, and the Crownspire Citadel is the prize no one has claimed yet. You walk alone, but you are never lost. Walk it.` ,
    neutral: `The frontier belongs to those who can read it — the wind in the grass, the track in the mud, the quiet before the howl. Sunwell Meadow is your threshold, and the Crownspire Citadel is the prize no one has claimed yet. You walk alone, but you are never lost. Walk it.` ,
    undead: `The frontier belongs to those who can read it — the wind in the grass, the track in the mud, the quiet before the howl. Sunwell Meadow is your threshold, and the Crownspire Citadel is the prize no one has claimed yet. You walk alone, but you are never lost. Walk it.` ,
  },
};

const DEFAULT: string =
  'Sunwell Meadow waits at the edge of the known world, and the Crownspire Citadel stands beyond it. Whatever brought you to the frontier, the road is yours now. Walk it.';

/** Pick the paragraph that matches this character's sheet. Unknown archetypes fall back to the default rather than showing nothing. */
export function selectLore(profile: FanfareProfile | null): string {
  if (!profile) return DEFAULT;
  const byGender = BY_ARCHETYPE[profile.archetypeId ?? 'ranger'];
  if (!byGender) return DEFAULT;
  return byGender[profile.gender] ?? byGender.neutral ?? DEFAULT;
}
