/**
 * Enemy visual VARIANT identity — the one union, the one list.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Until 2026-10-09 this three-member union was written out by hand in FIVE
 * places: `world/aurelia-zones.ts` (the roster table), `DummyEnemyVariants.ts`
 * (offline stats), `EnemyHealthBars.ts`, `AdminPanelController.ts` and
 * `AureliaZoneRegistry.ts`. Five copies of a closed union is the worst version
 * of a closed union: adding a sixth variant means the compiler only complains
 * about the copies somebody happens to have open, and the ones it does not see
 * keep accepting the old three forever — a content addition that silently does
 * not reach half its consumers.
 *
 * It lives HERE rather than in `frontier-pack.ts` because the variant axis is
 * not a pack concept: the offline dummy spawner and the zone roster table both
 * speak it, and `world/aurelia-zones.ts` importing a pack simulation contract
 * would invert the content/behaviour split that file's header is at pains to
 * keep. This module is pure vocabulary — no imports, no behaviour.
 *
 * CONSUMERS OF NOTE
 * -----------------
 *  - `world/aurelia-zones.ts` — `AureliaZoneEnemy.variantId`.
 *  - `gameplay/frontier-pack.ts` — the variant archetype matrix
 *    (`PACK_ARCHETYPE_IDS_BY_VARIANT_BAND`), which is what makes a zone's
 *    roster visible in MULTIPLAYER instead of singleplayer-only.
 *  - client `DummyEnemyVariants.ts` — re-exports this as
 *    `DummyEnemyVariantId`, so offline tuning and shared content cannot drift.
 */

/** Which procedural body a frontier enemy is drawn with. */
export type EnemyVariantId =
  | 'decay-husk'
  | 'canopy-stalker'
  | 'rot-mask'
  | 'bog-witch'
  | 'rootscourge'
  | 'nightmare-raptor'
  | 'bog-fiend'
  | 'ash-covenant'
  | 'drowned-court'
  | 'obsidian-choir'
  | 'harpy-clutch'
  | 'sun-adept'
  | 'caiman-warden'
  | 'drake-ascendant'
  | 'kraken-tide'
  | 'jungle-titan'
  | 'blood-monarch'
  | 'abyssal-lords';

/** The member list, for weighted rolls and exhaustiveness checks at runtime. */
export const ENEMY_VARIANT_IDS: readonly EnemyVariantId[] = [
  'decay-husk',
  'canopy-stalker',
  'rot-mask',
  'bog-witch',
  'rootscourge',
  'nightmare-raptor',
  'bog-fiend',
  'ash-covenant',
  'drowned-court',
  'obsidian-choir',
  'harpy-clutch',
  'sun-adept',
  'caiman-warden',
  'drake-ascendant',
  'kraken-tide',
  'jungle-titan',
  'blood-monarch',
  'abyssal-lords',
];
