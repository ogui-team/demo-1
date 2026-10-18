/**
 * World Lore — shared contracts for factions, regions, and world history.
 *
 * Lives in shared-contracts so client (quest UI, lore books, world barks)
 * and server (faction reputation, region ownership, quest gating) read one
 * source of truth. No behaviour lives here — only identity and static data.
 */

export type FactionId = string & { readonly __factionBrand: unique symbol };
export type RegionId = string & { readonly __regionBrand: unique symbol };
export type LoreEntryId = string & { readonly __loreBrand: unique symbol };

/** A faction — players and NPCs can gain or lose reputation with each. */
export interface Faction {
  readonly id: FactionId;
  readonly name: string;
  readonly description: string;
  /** Starting reputation for new players (-100..100). */
  readonly startingReputation: number;
  /** Friendly factions share quests and safe zones. */
  readonly allies: readonly FactionId[];
  /** Hostile factions attack on sight. */
  readonly enemies: readonly FactionId[];
}

/** A region of the world map — zones, dungeons, towns. */
export interface Region {
  readonly id: RegionId;
  readonly name: string;
  readonly description: string;
  /** Controlling faction (undefined = contested/wild). */
  readonly controllingFaction?: FactionId;
  /** Minimum recommended character level. */
  readonly minLevel: number;
  /** Regions reachable from this one (for travel/quest pathing). */
  readonly connectsTo: readonly RegionId[];
  /** Ambient music / atmosphere tag. */
  readonly atmosphereTag?: string;
}

/** A single lore entry — a fragment of world history discoverable in-game. */
export interface LoreEntry {
  readonly id: LoreEntryId;
  readonly title: string;
  readonly body: string;
  /** Region where this entry can be found (undefined = global). */
  readonly region?: RegionId;
  /** Faction that knows/guards this lore (undefined = common knowledge). */
  readonly faction?: FactionId;
  /** Unlock condition: item id the player must carry. */
  readonly requiresItem?: string;
  /** When read, grants reputation with this faction. */
  readonly reputationGain?: { faction: FactionId; amount: number };
}

/** ─── Factions ─── */
export const FACTIONS: readonly Faction[] = [
  {
    id: 'sunwell_guard' as FactionId,
    name: 'Sunwell Guard',
    description: 'Keepers of the meadow and the Crownspire keep. Sworn to defend the living from the blight.',
    startingReputation: 10,
    allies: ['astral_scholars'],
    enemies: ['void_cult', 'blighted_horde'],
  },
  {
    id: 'astral_scholars' as FactionId,
    name: 'Astral Scholars',
    description: 'Mages and archivists of the floating library. Seekers of lost knowledge and arcane truth.',
    startingReputation: 0,
    allies: ['sunwell_guard', 'silver_venators'],
    enemies: ['void_cult'],
  },
  {
    id: 'silver_venators' as FactionId,
    name: 'Silver Venators',
    description: 'Monster hunters and monster-slayers. Paid in coin and trophies, loyal to coin.',
    startingReputation: -5,
    allies: ['sunwell_guard'],
    enemies: ['blighted_horde'],
  },
  {
    id: 'void_cult' as FactionId,
    name: 'Void Cult',
    description: 'Worshippers of the hollow between stars. They seek to unmake the world and wear its skin.',
    startingReputation: -100,
    allies: ['blighted_horde'],
    enemies: ['sunwell_guard', 'astral_scholars', 'silver_venators'],
  },
  {
    id: 'blighted_horde' as FactionId,
    name: 'Blighted Horde',
    description: 'Corrupted beasts and twisted humanoids driven by the blight. No parlay, only hunger.',
    startingReputation: -100,
    allies: ['void_cult'],
    enemies: ['sunwell_guard', 'silver_venators'],
  },
];

export function getFaction(id: FactionId): Faction | null {
  for (const f of FACTIONS) {
    if (f.id === id) return f;
  }
  return null;
}

/** ─── Regions ─── */
export const REGIONS: readonly Region[] = [
  {
    id: 'sunwell_meadow' as RegionId,
    name: 'Sunwell Meadow',
    description: 'Rolling grasslands beneath the Crownspire keep. Safe for new adventurers, home to the starter merchant and the quest NPC.',
    controllingFaction: 'sunwell_guard',
    minLevel: 1,
    connectsTo: ['crownspire_keep', 'verdant_deep', 'aurelia_frontier'],
    atmosphereTag: 'sunwell_day',
  },
  {
    id: 'crownspire_keep' as RegionId,
    name: 'Crownspire Keep',
    description: 'The mountain fortress of the Sunwell Guard. Quest hub, barracks, and the throne room where the King awaits.',
    controllingFaction: 'sunwell_guard',
    minLevel: 5,
    connectsTo: ['sunwell_meadow', 'crownspire_crypts'],
    atmosphereTag: 'keep_indoor',
  },
  {
    id: 'verdant_deep' as RegionId,
    description: 'Ancient forest where the trees remember older gods. Fog-laden, dangerous, home to root-bound horrors.',
    controllingFaction: undefined,
    minLevel: 15,
    connectsTo: ['sunwell_meadow', 'blighted_crater'],
    atmosphereTag: 'forest_fog',
  },
  {
    id: 'aurelia_frontier' as RegionId,
    name: 'Aurelia Frontier',
    description: 'The shattered borderlands where reality thins. Floating islands, ancient ruins, and the stress-tested edge of the world.',
    controllingFaction: undefined,
    minLevel: 50,
    connectsTo: ['sunwell_meadow'],
    atmosphereTag: 'frontier_stress',
  },
  {
    id: 'blighted_crater' as RegionId,
    name: 'Blighted Crater',
    description: 'A wound in the earth where the Void Cult dug too deep. The blight pools here, and the horde breeds.',
    controllingFaction: 'blighted_horde',
    minLevel: 40,
    connectsTo: ['verdant_deep'],
    atmosphereTag: 'blight',
  },
  {
    id: 'crownspire_crypts' as RegionId,
    name: 'Crownspire Crypts',
    description: 'Beneath the keep, the bones of ancient heroes rest — and stir. Dungeon for level 20+ parties.',
    controllingFaction: undefined,
    minLevel: 20,
    connectsTo: ['crownspire_keep'],
    atmosphereTag: 'crypt',
  },
];

export function getRegion(id: RegionId): Region | null {
  for (const r of REGIONS) {
    if (r.id === id) return r;
  }
  return null;
}

/** ─── Lore entries ─── */
export const LORE_ENTRIES: readonly LoreEntry[] = [
  {
    id: 'sunwell_founding' as LoreEntryId,
    title: 'The Founding of Sunwell',
    body: 'Three centuries ago, the first Guard captain drove a silver stake into the meadow and swore an oath: this land would not fall to the blight. The stake grew into the Sunwell tree, whose roots still drink clean water.',
    region: 'sunwell_meadow',
    faction: 'sunwell_guard',
    reputationGain: { faction: 'sunwell_guard' as FactionId, amount: 5 },
  },
  {
    id: 'void_whispers' as LoreEntryId,
    title: 'Whispers from the Hollow',
    body: 'The Void Cult does not speak in words. They speak in absences — the silence between heartbeats, the dark behind the eyes. Listen too long, and you hear them answering.',
    region: 'blighted_crater',
    faction: 'void_cult',
    reputationGain: { faction: 'void_cult' as FactionId, amount: -10 },
  },
  {
    id: 'astral_floating' as LoreEntryId,
    title: 'Why the Library Floats',
    body: 'The Astral Scholars did not build the floating library — they found it, already aloft, already full of books no one had written. They guard it now, and learn from its impossible pages.',
    region: 'aurelia_frontier',
    faction: 'astral_scholars',
    reputationGain: { faction: 'astral_scholars' as FactionId, amount: 5 },
  },
  {
    id: 'blight_origin' as LoreEntryId,
    title: 'The First Blight',
    body: 'The blight was not a plague. It was a choice. A mage in the crypts tried to cheat death, and the earth took offense. Now the dead walk, and the trees bleed sap like blood.',
    region: 'crownspire_crypts',
    faction: undefined,
    reputationGain: undefined,
  },
  {
    id: 'void_cult_rituals' as LoreEntryId,
    title: 'Rituals of the Hollow',
    body: 'The Void Cult gathers at the new moon to carve sigils into living stone. Each sigil is a promise — and each promise is paid in blood. They do not seek to rule the world. They seek to unmake it, one silence at a time.',
    region: 'blighted_crater',
    faction: 'void_cult',
    reputationGain: { faction: 'void_cult' as FactionId, amount: 5 },
  },
  {
    id: 'astral_tome_chronicle' as LoreEntryId,
    title: 'The Unwritten Codex',
    body: 'Deepest in the floating library lies a shelf of blank books. The Scholars say they are not blank — they are waiting. Waiting for a reader who can see what was never written, and write what was never read.',
    region: 'aurelia_frontier',
    faction: 'astral_scholars',
    reputationGain: { faction: 'astral_scholars' as FactionId, amount: 5 },
  },
  {
    id: 'crownspire_oath' as LoreEntryId,
    title: 'The Silver Stake Oath',
    body: 'Every Sunwell Guard recruit repeats the oath at dawn: I will stand where the light breaks. I will not let the blight take one more breath. The silver stake that started it all still stands in the meadow, and its shadow covers every Guard who swears the same.',
    region: 'crownspire_keep',
    faction: 'sunwell_guard',
    reputationGain: { faction: 'sunwell_guard' as FactionId, amount: 5 },
  },
  {
    id: 'venators_codex' as LoreEntryId,
    title: 'The Venator Codex',
    body: 'A hunter does not kill for sport. A hunter kills because something must die. The Silver Venators carry no banners, no oaths beyond the coin and the contract. But in the quiet hours, even they whisper the names of the monsters they could not save.',
    region: 'verdant_deep',
    faction: 'silver_venators',
    reputationGain: { faction: 'silver_venators' as FactionId, amount: 5 },
  },
  {
    id: 'meadow_song' as LoreEntryId,
    title: 'The Meadow\'s Lullaby',
    body: 'Old shepherds tell of a song the meadow sings at twilight — a low hum beneath the wind, rising from the Sunwell roots. Those who hear it claim their wounds close faster, their dreams turn kinder. The Guard forbids singing it aloud, lest the blight learn the tune.',
    region: 'sunwell_meadow',
    faction: undefined,
    reputationGain: undefined,
  },
];

export function getLoreEntry(id: LoreEntryId): LoreEntry | null {
  for (const e of LORE_ENTRIES) {
    if (e.id === id) return e;
  }
  return null;
}

export function getLoreEntriesForRegion(regionId: RegionId): readonly LoreEntry[] {
  return LORE_ENTRIES.filter((e) => e.region === regionId);
}

export function getLoreEntriesForFaction(factionId: FactionId): readonly LoreEntry[] {
  return LORE_ENTRIES.filter((e) => e.faction === factionId);
}
