/**
 * E20 content: 20 cult uniques + 4 sets (Anhang A seed).
 *
 * One definition per item; the server/client read the same table (one owner of
 * one mapping). IDs are the content-pack IDs (not renamed); slots are the
 * equipment slots used by the inventory; each unique carries DE/EN name, lore
 * flavor, the slot, the build-changing effect and a dedicated skinSeed.
 */

export type UniqueSlot =
  | 'mainhand' | 'offhand' | 'head' | 'chest' | 'boots' | 'belt' | 'ring1' | 'ring2';

export interface UniqueItem {
  readonly id: string;
  readonly nameDe: string;
  readonly nameEn: string;
  readonly slot: UniqueSlot;
  readonly effect: string;
  readonly source: string;
  readonly loreDe: string;
  readonly loreEn: string;
  readonly skinSeed: number;
}

export interface ItemSet {
  readonly id: string;
  readonly nameDe: string;
  readonly nameEn: string;
  readonly parts: readonly UniqueItem['id'][];
  readonly bonus: string;
  readonly loreDe: string;
  readonly loreEn: string;
}

export const CULT_UNIQUES: readonly UniqueItem[] = [
  { id: 'u_rusty_crown_sword', nameDe: 'Schwert der Rostigen Krone', nameEn: 'Rusty Crown Sword', slot: 'mainhand', effect: 'Every 4th hit: Sundered -30% defense for 5s (team)', source: 'windmill_crypt', loreDe: 'Ein Kronenfragment, das niemand mehr trägt.', loreEn: 'A crown fragment no one wears anymore.', skinSeed: 101 },
  { id: 'u_constable_baton', nameDe: 'Gesetzestreue', nameEn: 'Constable Baton', slot: 'mainhand', effect: '2x threat, +1s stun vs. Wanted, block shockwave', source: 'constable_vendor/boss', loreDe: 'Der Stock, der das Gesetz spricht.', loreEn: 'The staff that speaks the law.', skinSeed: 102 },
  { id: 'u_ashen_ember_staff', nameDe: 'Glutkern-Stab', nameEn: 'Ashen Ember Staff', slot: 'mainhand', effect: '+25% fire mana, +2 split projectiles', source: 'ashen_crater', loreDe: 'Der Kern brennt, solange der Krater lebt.', loreEn: 'The core burns while the crater lives.', skinSeed: 103 },
  { id: 'u_starsteel_scimitar', nameDe: 'Sternenstahl-Krummsäbel', nameEn: 'Starsteel Scimitar', slot: 'mainhand', effect: 'Dash loads crit + chain lightning', source: 'world_boss_lake', loreDe: 'Ein Schlag, der Sterne nachzieht.', loreEn: 'A strike that pulls the stars.', skinSeed: 104 },
  { id: 'u_clockwork_overheater', nameDe: 'Uhrwerk-Überhitzer', nameEn: 'Clockwork Overheater', slot: 'mainhand', effect: 'Tempo stacks to +45%, 10 stacks = steam nova', source: 'sun_citadel_raid', loreDe: 'Jeder Zahn dreht weiter.', loreEn: 'Every gear keeps turning.', skinSeed: 105 },
  { id: 'u_gravedigger_spade', nameDe: 'Schaufel des Totengräbers', nameEn: 'Gravedigger Spade', slot: 'mainhand', effect: 'Every 3rd kill: shadow nova, undead heal 5%', source: 'whisper_woods_night', loreDe: 'Sie gräbt tiefer als der Tod.', loreEn: 'They dig deeper than death.', skinSeed: 106 },
  { id: 'u_whispering_bough', nameDe: 'Flüsternder Ast', nameEn: 'Whispering Bough', slot: 'mainhand', effect: 'Arrows ricochet 1x, pierce chilled', source: 'whisper_woods', loreDe: 'Der Wald flüstert mit dir.', loreEn: 'The woods whisper with you.', skinSeed: 107 },
  { id: 'u_beggar_skewer', nameDe: 'Bettler-Spieß Stück Brot', nameEn: 'Beggar Skewer Stalk of Bread', slot: 'mainhand', effect: '<50g: +65% crit, +20% speed (gone past 1000g)', source: 'underworld_sewer', loreDe: 'Ein Spieß, der mehr Brot sagt als er hat.', loreEn: 'A skewer that says more bread than it has.', skinSeed: 108 },
  { id: 'u_windmill_bulwark', nameDe: 'Windmühlen-Bulwark', nameEn: 'Windmill Bulwark', slot: 'offhand', effect: 'Block -> frost nova', source: 'windmill_crypt', loreDe: 'Der Stein der Mühle erwacht.', loreEn: 'The mill stone awakens.', skinSeed: 109 },
  { id: 'u_nightwatch_lantern', nameDe: 'Nacht-Wächter-Laterne', nameEn: 'Nightwatch Lantern', slot: 'offhand', effect: 'Night: 2x light, +25% energy, marks shadow mobs', source: 'constable/night', loreDe: 'Ein Licht, das Schatten zählt.', loreEn: 'A light that counts shadows.', skinSeed: 110 },
  { id: 'u_swamp_skull_chalice', nameDe: 'Sumpfschädel-Kelch', nameEn: 'Swamp Skull Chalice', slot: 'offhand', effect: 'Heal costs 8% HP instead of mana, +40% heal', source: 'temple_catacombs', loreDe: 'Der Kelch trinkt, was du gibst.', loreEn: 'The chalice drinks what you give.', skinSeed: 111 },
  { id: 'u_dented_tin_plate', nameDe: 'Verbauter Blechpanzer', nameEn: 'Dented Tin Plate', slot: 'offhand', effect: '15% on-hit taken: heal coins for allies', source: 'beggar/hub_crate', loreDe: 'Blech, das noch hält.', loreEn: 'Tin that still holds.', skinSeed: 112 },
  { id: 'u_first_pilgrim_hood', nameDe: 'Erster Pilgrim-Mütze', nameEn: 'First Pilgrim Hood', slot: 'head', effect: '/pray blessing: 2x duration + AoE heal 15m', source: 'temple_catacombs', loreDe: 'Die Mütze des ersten Wanderers.', loreEn: 'The hood of the first wanderer.', skinSeed: 113 },
  { id: 'u_iron_ridge_greathelm', nameDe: 'Eiserner Grat-Riesenhelm', nameEn: 'Iron Ridge Greathelm', slot: 'head', effect: 'No knockback; 2s still = +35% armor', source: 'iron_ridge', loreDe: 'Ein Helm, der nicht bewegt wird.', loreEn: 'A helm that does not move.', skinSeed: 114 },
  { id: 'u_vagabond_mist_coat', nameDe: 'Wanderer-Nebenmantel', nameEn: 'Vagabond Mist Coat', slot: 'chest', effect: 'Dismount/glider end: 3s +40% speed, first hit crit', source: 'convoy_event', loreDe: 'Der Mantel, der verschwindet.', loreEn: 'The coat that vanishes.', skinSeed: 115 },
  { id: 'u_void_archivist_robe', nameDe: 'Void-Archiv-Robe', nameEn: 'Void Archivist Robe', slot: 'chest', effect: 'All equipped tomes +2 ranks over cap', source: 'sun_citadel_raid', loreDe: 'Die Robbe des leeren Archives.', loreEn: 'The robe of the empty archive.', skinSeed: 116 },
  { id: 'u_steamfeather_harness', nameDe: 'Dampf-Feder-Gurt', nameEn: 'Steamfeather Harness', slot: 'chest', effect: 'Climb/glide stamina halved, jump +20%', source: 'iron_ridge', loreDe: 'Federn, die dampfen.', loreEn: 'Feathers that steam.', skinSeed: 117 },
  { id: 'u_courier_boots', nameDe: 'Kurierer-Stiefel', nameEn: 'Courier Boots', slot: 'boots', effect: '+15% on roads; convoy +25% dodge', source: 'convoy_event', loreDe: 'Stiefel, die den Weg kennen.', loreEn: 'Boots that know the road.', skinSeed: 118 },
  { id: 'u_carouser_belt', nameDe: 'Karouser-Gürtel', nameEn: 'Carouser Belt', slot: 'belt', effect: 'Instant potions, 30% heal to melee party', source: 'tavern/ruins', loreDe: 'Der Gürtel, der spendet.', loreEn: 'The belt that gives.', skinSeed: 119 },
  { id: 'u_bloodpact_signet', nameDe: 'Blutpact-Siegel', nameEn: 'Bloodpact Signet', slot: 'ring1', effect: '30% vitality HP -> strength/energy', source: 'mythic_plus/raid', loreDe: 'Ein Siegel, das den Blutvertrag hält.', loreEn: 'A signet that holds the blood pact.', skinSeed: 120 },
];

export const CULT_SETS: readonly ItemSet[] = [
  { id: 'set_haven_watch', nameDe: 'Aurelia-Stadtwache', nameEn: 'Aurelia City Watch', parts: ['u_iron_ridge_greathelm', 'u_windmill_bulwark', 'u_nightwatch_lantern'], bonus: 'Tank: +threat/block; battle cry 20% for 3s', loreDe: 'Die Wache, die bleibt.', loreEn: 'The watch that stays.' },
  { id: 'set_rag_king', nameDe: 'Lumpen des Straßenkönigs', nameEn: 'Rags of the Road King', parts: ['u_beggar_skewer', 'u_dented_tin_plate', 'u_courier_boots'], bonus: 'Dodge; /beg tag = 30min luck buff +15% rarity', loreDe: 'Der König der Ränder.', loreEn: 'The king of the fringes.' },
  { id: 'set_sun_pilgrim', nameDe: 'Reliquien des Sonnen-Pilgers', nameEn: 'Relics of the Sun Pilgrim', parts: ['u_first_pilgrim_hood', 'u_swamp_skull_chalice', 'u_carouser_belt'], bonus: 'Heal/regen; revive 2x faster at 80% HP', loreDe: 'Die Reliquien des Pilgers.', loreEn: 'The pilgrim\'s relics.' },
  { id: 'set_clockwork_storm', nameDe: 'Uhrwerk-Sturm', nameEn: 'Clockwork Storm', parts: ['u_clockwork_overheater', 'u_starsteel_scimitar', 'u_void_archivist_robe'], bonus: 'Lightning +15%; every 5th hit chain lightning <=4 targets', loreDe: 'Der Sturm der Uhr.', loreEn: 'The storm of the clock.' },
];

export const UNIQUE_BY_ID: ReadonlyMap<string, UniqueItem> = new Map(CULT_UNIQUES.map((i) => [i.id, i]));
export const SET_BY_ID: ReadonlyMap<string, ItemSet> = new Map(CULT_SETS.map((s) => [s.id, s]));

export const VALID_UNIQUE_SLOTS: readonly UniqueSlot[] = ['mainhand', 'offhand', 'head', 'chest', 'boots', 'belt', 'ring1', 'ring2'];

/** Every set part must exist in the unique table (a dangling set part is a bug). */
export function validateCultContent(): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  for (const u of CULT_UNIQUES) {
    if (!VALID_UNIQUE_SLOTS.includes(u.slot)) issues.push(`bad_slot:${u.id}`);
    if (!u.skinSeed || u.skinSeed < 0) issues.push(`bad_seed:${u.id}`);
    if (!u.nameDe || !u.nameEn) issues.push(`missing_name:${u.id}`);
  }
  for (const s of CULT_SETS) {
    for (const p of s.parts) if (!UNIQUE_BY_ID.has(p)) issues.push(`dangling_set_part:${s.id}:${p}`);
    if (s.parts.length < 2) issues.push(`set_too_small:${s.id}`);
  }
  return { ok: issues.length === 0, issues };
}
