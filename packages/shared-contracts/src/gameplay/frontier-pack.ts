/**
 * Frontier pack â€” the contract both sides of the wire agree on.
 *
 * WHY THIS IS IN shared-contracts AND NOT IN EITHER RUNTIME
 * -------------------------------------------------------
 * The mob archetype table, the state bitmask and the snapshot record shape are
 * read by the server (to simulate) and by the client (to draw). A client that
 * imported the server's `FrontierPackRuntime` would pull in the whole pack
 * simulation â€” a layering violation that has bitten this project before â€” and a
 * server that imported the client's would do the same in the other direction.
 *
 * So the *data* is shared and the *behaviour* is not. `FrontierPackRuntime`
 * (server) and `FrontierPackPresenter` (client) each implement the behaviour
 * against this contract, independently. That is the same split the loot system
 * already uses, and the reason `attemptSmithRoll` exists on both sides.
 *
 * WHAT IS DELIBERATELY NOT HERE
 * -----------------------------
 * No AI, no movement integration, no separation, no spawn policy. Those are
 * server-only, and putting any of them in a shared module would make them
 * editable from the client.
 */

import type { EnemyVariantId } from './enemy-variants';

/**
 * The upper bound on simultaneously simulated mobs per session.
 *
 * This is not a performance guess, it is a CONTENT BUDGET, and the reason is a
 * silent failure: `FrontierPackRuntime.reconcilePopulation` fills zones in
 * table order and stops when the pool is full. A zone table whose
 * `populationCap` sum exceeds this constant means the zones at the tail of the
 * table never spawn a single mob â€” no error, no log, just a district that is
 * quietly empty forever. `test/shared/aurelia-zones.test.ts` pins
 * `sum(populationCap) <= MAX_FRONTIER_PACK_ACTORS` so the two move together.
 *
 * Raised 256 â†’ 512 on 2026-10-09 for the 10 km map expansion. The existing ten
 * zones already sum to 170, and filling the four empty macro-regions (Stonecrag,
 * Verdant Deep, Sunward Downs, the coast) needs roughly twenty more zones at
 * the authored 8â€“28 band â€” about 400 authored, which does not fit in 256. The
 * headroom above the authored sum is deliberate: a future zone edit must not be
 * able to reach the ceiling without the test saying so first.
 *
 * Cost, checked before raising rather than assumed: the SoA slot arrays are
 * sized by this constant (thirteen arrays Ã— 512 entries â€” a few KB), and the
 * SEND path is already bounded per player by the AoI router
 * (`DEFAULT_PACK_AOI_RADIUS_METERS`), so a wider pool does not widen what any
 * client receives. What it does widen is the server's per-tick INTEGRATION
 * cost, because every armed mob is stepped every tick with no proximity gate â€”
 * that gate is the change that has to come before this number is raised again,
 * and until it exists, "raise the cap" and "add a proximity gate" are the same
 * conversation.
 */
export const MAX_FRONTIER_PACK_ACTORS = 512;

/**
 * The archetype table: four BAND archetypes plus the elite, plus a
 * variant Ã— band matrix (2026-10-09).
 *
 * Numbers are deliberately unremarkable: Phase 3's acceptance is "both clients
 * see the same pack", not "the difficulty curve is correct". These exist so the
 * mechanism is exercised end to end, and re-tuning them is a separate job.
 *
 * `visualPrefab` was added 2026-10-05, and the choice of which enemy is which is
 * driven by SIZE: the presenter's composite bodies are authored at roughly human
 * height, and the tier's job is to read at a glance as "small thing", "the thing
 * that hurt me", "the big one". Getting the silhouette ordering right matters more
 * than matching a tier to a species, because a player who cannot tell a stalker
 * from a brute loses the one piece of information the render is there to give.
 *
 *   low   ~1.2 m  crouched, four-legged  -> reads as small and quick
 *   mid   ~1.8 m  upright, two legs      -> reads as the common shape
 *   high  ~2.2 m  broad-shouldered       -> reads as a bruiser
 *   elite ~3.0 m  massive                -> reads as the boss
 *
 * THE VARIANT MATRIX (nine rows below the four)
 * ---------------------------------------------
 * The zone table's `roster` (variantId + weight) used to be singleplayer-only:
 * the server picked `pack_common_low/mid/high` by TIER and ignored the roster
 * entirely, so in multiplayer every district on a 10 km map produced the same
 * three bodies â€” "I see only the pack mobs, never a decay-husk" was this bug
 * reported from the field. The nine rows below close it without touching the
 * wire format: `PackMobSnapshot.a` already carries an archetype id, so the
 * server can name a variant-flavoured archetype and the presenter resolves it
 * through the same `visualPrefab` path it always did.
 *
 * A ROW PER (variant Ã— band), NOT A ROW PER VARIANT. Stats are the band twin's
 * exactly â€” a variant expresses LOOKS, the tier band expresses THREAT, and a
 * variant that also re-rolled stats would make "how hard is this district"
 * unanswerable from the zone's level. `test/shared/frontier-pack-variants.test.ts`
 * pins that equality, and pins that no two rows share a body (the presenter's
 * silhouette contract) and that every row is animatable (the motion guard).
 *
 * The four BAND rows stay as the roster-less fallback: a zone with an empty
 * roster, or a roll that lands between weights, gets the unflavoured band body.
 * They are not superseded by the matrix; they ARE its default.
 */
export const PACK_ARCHETYPES: readonly PackMobArchetype[] = [
  {
    id: 'pack_common_low',
    label: 'Crownspire Grunt',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_jungle_stalker',
    lootTableId: 'loot_low',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_common_mid',
    label: 'Old Growth Stalker',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_hollow_stalker',
    lootTableId: 'loot_mid',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_common_high',
    label: 'Sunwell Sentinel',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_tusked_brute',
    lootTableId: 'loot_high',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_elite',
    label: 'Crownspire Elite',
    entityType: 'prop',
    moveSpeed: 3.6,
    detectionRange: 28,
    meleeRange: 3,
    maxHealth: 900,
    halfExtents: { x: 1, y: 1.5, z: 1 },
    renderData: { meshType: 'box', color: 0xc8a030, geometry: { width: 2, height: 3, depth: 2 } },
    visualPrefab: 'enemy_oblivion_warden',
    lootTableId: 'loot_elite',
    abilityId: 'ability_fireball',
    eliteModifierId: 'elite_aurora',
  },

  // â”€â”€ The variant matrix: (variant Ã— band), appended 2026-10-09 â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  //
  // APPENDED, never inserted: `FrontierPackMobVisuals` measures
  // `PACK_ARCHETYPES[0..3]` by INDEX for the tier silhouette ordering, so the
  // historical four own the first four slots for as long as that test exists.
  //
  // Every row's stats are its band twin's, byte for byte â€” see the note above
  // the table. The bodies are drawn from the tropical-horror prefab catalogue
  // and are pinned unique and animatable by `FrontierPackMobVisuals` /
  // `FrontierPackMobMotion`, which iterate the WHOLE table; that is also why
  // each pick carries at least one `wiggle`/`float` part.
  {
    id: 'pack_husk_low',
    label: 'Toxic Aspirant',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_toxic_aspirant',
    lootTableId: 'loot_low',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_husk_mid',
    label: 'Pilgrim Husk',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_pilgrim_husk',
    lootTableId: 'loot_mid',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_husk_high',
    label: 'Corrupted Mud Golem',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_mud_golem_corrupted',
    lootTableId: 'loot_high',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_stalker_low',
    label: 'Shadow-stalker Panther',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_panther_shadow',
    lootTableId: 'loot_low',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_stalker_mid',
    label: 'Chittering Fiend',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_chittering_fiend',
    lootTableId: 'loot_mid',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_stalker_high',
    label: 'Slime Colossus',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_slug_colossus',
    lootTableId: 'loot_high',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_mask_low',
    label: 'Ghostly Horde',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_ghostly_horde',
    lootTableId: 'loot_low',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_mask_mid',
    label: 'Swamp Banshee',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_swamp_banshee',
    lootTableId: 'loot_mid',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_mask_high',
    label: 'Swamp Hag',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_swamp_hag',
    lootTableId: 'loot_high',
    abilityId: null,
    eliteModifierId: null,
  },

  {
    id: 'pack_witch_low',
    label: 'Mire Sigil-Witch',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_witch_doctor',
    lootTableId: 'loot_low',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_witch_mid',
    label: 'Cenote Sigil-Witch',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_serpent_shadow',
    lootTableId: 'loot_mid',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_witch_high',
    label: 'Abyssal Sigil-Witch',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_spirit_hunter',
    lootTableId: 'loot_high',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_scourge_low',
    label: 'Rootbound Scourge',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_rootscourge',
    lootTableId: 'loot_low',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_scourge_mid',
    label: 'Mangrove Scourge',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_bloodspawn',
    lootTableId: 'loot_mid',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_scourge_high',
    label: 'Ironwood Scourge',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_vinewalker',
    lootTableId: 'loot_high',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_raptor_low',
    label: 'Nightmarsh Raptor',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_nightmare_raptor',
    lootTableId: 'loot_low',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_raptor_mid',
    label: 'Bloodwing Raptor',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_cursed_hunter',
    lootTableId: 'loot_mid',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_raptor_high',
    label: 'Dreadwing Raptor',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_spider_venomous',
    lootTableId: 'loot_high',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_bog_fiend_low',
    label: 'Bogfiend',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_bog_fiend_low',
    lootTableId: 'loot_low',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_bog_fiend_mid',
    label: 'Mirefiend',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_bog_fiend_mid',
    lootTableId: 'loot_mid',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_bog_fiend_high',
    label: 'Ashenfiend',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_bog_fiend_high',
    lootTableId: 'loot_high',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_ash_covenant_low',
    label: 'Ash Acolyte',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_ash_covenant_low',
    lootTableId: 'loot_low',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_ash_covenant_mid',
    label: 'Ashen Prior',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_ash_covenant_mid',
    lootTableId: 'loot_mid',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_ash_covenant_high',
    label: 'Cinder Hierophant',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_ash_covenant_high',
    lootTableId: 'loot_high',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_drowned_court_low',
    label: 'Drowned Sworn',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_drowned_court_low',
    lootTableId: 'loot_low',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_drowned_court_mid',
    label: 'Drowned Chaplain',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_drowned_court_mid',
    lootTableId: 'loot_mid',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_drowned_court_high',
    label: 'Coral Prelate',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_drowned_court_high',
    lootTableId: 'loot_high',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_obsidian_choir_low',
    label: 'Obsidian Acolyte',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_obsidian_choir_low',
    lootTableId: 'loot_low',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_obsidian_choir_mid',
    label: 'Glass Chantor',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_obsidian_choir_mid',
    lootTableId: 'loot_mid',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_obsidian_choir_high',
    label: 'Obsidian Centurion',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_obsidian_choir_high',
    lootTableId: 'loot_high',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_harpy_clutch_low',
    label: 'Windthief',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_harpy_clutch_low',
    lootTableId: 'loot_low',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_harpy_clutch_mid',
    label: 'Stormclaw',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_harpy_clutch_mid',
    lootTableId: 'loot_mid',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_harpy_clutch_high',
    label: 'Skyterror',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_harpy_clutch_high',
    lootTableId: 'loot_high',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_sun_adept_low',
    label: 'Sun Attendant',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_sun_adept_low',
    lootTableId: 'loot_low',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_sun_adept_mid',
    label: 'Sun Warden',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_sun_adept_mid',
    lootTableId: 'loot_mid',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_sun_adept_high',
    label: 'Disc Sentinel',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_sun_adept_high',
    lootTableId: 'loot_high',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_caiman_warden_low',
    label: 'Caiman Whelp',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_caiman_warden_low',
    lootTableId: 'loot_low',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_caiman_warden_mid',
    label: 'Reed Warden',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_caiman_warden_mid',
    lootTableId: 'loot_mid',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_caiman_warden_high',
    label: 'Mire Behemoth',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_caiman_warden_high',
    lootTableId: 'loot_high',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_drake_ascendant_low',
    label: 'Ember Drake',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_drake_ascendant_low',
    lootTableId: 'loot_low',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_drake_ascendant_mid',
    label: 'Cinder Drake',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_drake_ascendant_mid',
    lootTableId: 'loot_mid',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_drake_ascendant_high',
    label: 'Eclipse Drake',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_drake_ascendant_high',
    lootTableId: 'loot_high',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_kraken_tide_low',
    label: 'Tide Spawn',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_kraken_tide_low',
    lootTableId: 'loot_low',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_kraken_tide_mid',
    label: 'Deep Spawn',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_kraken_tide_mid',
    lootTableId: 'loot_mid',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_kraken_tide_high',
    label: 'Cenote Horror',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_kraken_tide_high',
    lootTableId: 'loot_high',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_jungle_titan_low',
    label: 'Sapling Titan',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_jungle_titan_low',
    lootTableId: 'loot_low',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_jungle_titan_mid',
    label: 'Rootbound Titan',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_jungle_titan_mid',
    lootTableId: 'loot_mid',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_jungle_titan_high',
    label: 'Elder Colossus',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_jungle_titan_high',
    lootTableId: 'loot_high',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_blood_monarch_low',
    label: 'Blood Knight',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_blood_monarch_low',
    lootTableId: 'loot_low',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_blood_monarch_mid',
    label: 'Blood Baron',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_blood_monarch_mid',
    lootTableId: 'loot_mid',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_blood_monarch_high',
    label: 'Blood Monarch',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_blood_monarch_high',
    lootTableId: 'loot_high',
    abilityId: null,
    eliteModifierId: null,
  },
  {
    id: 'pack_abyssal_lords_low',
    label: 'Abyssal Adept',
    entityType: 'prop',
    moveSpeed: 2.1,
    detectionRange: 16,
    meleeRange: 2.2,
    maxHealth: 60,
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    renderData: { meshType: 'box', color: 0x7a4a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    visualPrefab: 'enemy_abyssal_lords_low',
    lootTableId: 'loot_low',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_abyssal_lords_mid',
    label: 'Abyssal Archon',
    entityType: 'prop',
    moveSpeed: 2.8,
    detectionRange: 20,
    meleeRange: 2.4,
    maxHealth: 120,
    halfExtents: { x: 0.6, y: 1, z: 0.6 },
    renderData: { meshType: 'box', color: 0x5a6b3a, geometry: { width: 1.2, height: 2, depth: 1.2 } },
    visualPrefab: 'enemy_abyssal_lords_mid',
    lootTableId: 'loot_mid',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
  {
    id: 'pack_abyssal_lords_high',
    label: 'Dreadlord',
    entityType: 'prop',
    moveSpeed: 3.2,
    detectionRange: 24,
    meleeRange: 2.6,
    maxHealth: 210,
    halfExtents: { x: 0.7, y: 1.1, z: 0.7 },
    renderData: { meshType: 'box', color: 0x3a5a7a, geometry: { width: 1.4, height: 2.2, depth: 1.4 } },
    visualPrefab: 'enemy_abyssal_lords_high',
    lootTableId: 'loot_high',
    abilityId: 'ability_fireball',
    eliteModifierId: null,
  },
];

export const PACK_ARCHETYPES_BY_ID: ReadonlyMap<string, PackMobArchetype> = new Map(
  PACK_ARCHETYPES.map((archetype) => [archetype.id, archetype]),
);

/**
 * The threat bands a zone's tier can select, and the roster-less archetype
 * each one falls back to.
 *
 * `low | mid | high` â€” the elite is deliberately NOT a band: it is a capped
 * probability roll above them (see `rollArchetype` server-side), and putting it
 * in this union would make "which common body spawns here" a three-way choice
 * including a 900-HP boss.
 */
export const PACK_ARCHETYPE_BANDS = ['low', 'mid', 'high'] as const;
export type PackArchetypeBand = (typeof PACK_ARCHETYPE_BANDS)[number];

/** Band â†’ the historical, unflavoured archetype for that band. */
export const PACK_ARCHETYPE_IDS_BY_BAND: Record<PackArchetypeBand, string> = {
  low: 'pack_common_low',
  mid: 'pack_common_mid',
  high: 'pack_common_high',
};

/**
 * (variant Ã— band) â†’ archetype id. The lookup the server rolls against once it
 * has read a zone's roster.
 *
 * A `Record` over the SHARED `EnemyVariantId` union, so a sixth variant cannot
 * compile without a matrix row â€” the same closedness the roster table relies on,
 * now applied to the MP side instead of only the offline one.
 */
export const PACK_ARCHETYPE_IDS_BY_VARIANT_BAND: Record<
  EnemyVariantId,
  Record<PackArchetypeBand, string>
> = {
  'decay-husk': { low: 'pack_husk_low', mid: 'pack_husk_mid', high: 'pack_husk_high' },
  'canopy-stalker': { low: 'pack_stalker_low', mid: 'pack_stalker_mid', high: 'pack_stalker_high' },
  'rot-mask': { low: 'pack_mask_low', mid: 'pack_mask_mid', high: 'pack_mask_high' },
  'bog-witch': { low: 'pack_witch_low', mid: 'pack_witch_mid', high: 'pack_witch_high' },
  'rootscourge': { low: 'pack_scourge_low', mid: 'pack_scourge_mid', high: 'pack_scourge_high' },
  'nightmare-raptor': { low: 'pack_raptor_low', mid: 'pack_raptor_mid', high: 'pack_raptor_high' },
  'bog-fiend': { low: 'pack_bog_fiend_low', mid: 'pack_bog_fiend_mid', high: 'pack_bog_fiend_high' },
  'ash-covenant': { low: 'pack_ash_covenant_low', mid: 'pack_ash_covenant_mid', high: 'pack_ash_covenant_high' },
  'drowned-court': { low: 'pack_drowned_court_low', mid: 'pack_drowned_court_mid', high: 'pack_drowned_court_high' },
  'obsidian-choir': { low: 'pack_obsidian_choir_low', mid: 'pack_obsidian_choir_mid', high: 'pack_obsidian_choir_high' },
  'harpy-clutch': { low: 'pack_harpy_clutch_low', mid: 'pack_harpy_clutch_mid', high: 'pack_harpy_clutch_high' },
  'sun-adept': { low: 'pack_sun_adept_low', mid: 'pack_sun_adept_mid', high: 'pack_sun_adept_high' },
  'caiman-warden': { low: 'pack_caiman_warden_low', mid: 'pack_caiman_warden_mid', high: 'pack_caiman_warden_high' },
  'drake-ascendant': { low: 'pack_drake_ascendant_low', mid: 'pack_drake_ascendant_mid', high: 'pack_drake_ascendant_high' },
  'kraken-tide': { low: 'pack_kraken_tide_low', mid: 'pack_kraken_tide_mid', high: 'pack_kraken_tide_high' },
  'jungle-titan': { low: 'pack_jungle_titan_low', mid: 'pack_jungle_titan_mid', high: 'pack_jungle_titan_high' },
  'blood-monarch': { low: 'pack_blood_monarch_low', mid: 'pack_blood_monarch_mid', high: 'pack_blood_monarch_high' },
  'abyssal-lords': { low: 'pack_abyssal_lords_low', mid: 'pack_abyssal_lords_mid', high: 'pack_abyssal_lords_high' },
};

/** The band's fallback archetype. Non-null by construction â€” see the test note. */
export function getPackArchetypeForBand(band: PackArchetypeBand): PackMobArchetype {
  // The `!` is not a guess: `test/shared/frontier-pack-variants.test.ts` asserts
  // every id in `PACK_ARCHETYPE_IDS_BY_BAND` resolves. If a row is ever renamed
  // out from under this, the lookup returns `undefined` and the spawn crashes
  // LOUDLY on the next `.id` read rather than silently substituting another
  // band's body â€” which is the correct failure direction for a content bug.
  return PACK_ARCHETYPES_BY_ID.get(PACK_ARCHETYPE_IDS_BY_BAND[band])!;
}

/**
 * The variant-flavoured archetype for a band, or (only if the matrix were
 * somehow incomplete) undefined at runtime.
 *
 * Same `!` contract as `getPackArchetypeForBand`, with the same test pinning it.
 */
export function getPackArchetypeForVariantBand(
  variant: EnemyVariantId,
  band: PackArchetypeBand,
): PackMobArchetype {
  return PACK_ARCHETYPES_BY_ID.get(PACK_ARCHETYPE_IDS_BY_VARIANT_BAND[variant][band])!;
}

/**
 * Mob lifecycle, as a bitmask. See the note on `PackStateBits` below.
 *
 * Every state here is reachable, and each one is a distinct thing the client
 * can act on:
 *
 *  - `wander`  â€” patrolling its spawn orbit.
 *  - `chase`   â€” has a target and is closing on it. No damage yet.
 *  - `attack`  â€” COMMITTED to a swing. Telegraphed for
 *                `PACK_ATTACK_WINDUP_SECONDS`, then the hit lands. This is the
 *                state the player reacts to, and it is why a mob that has
 *                reached you is distinguishable from one merely walking at you.
 *  - `return`  â€” lost its target, walking back to its spawn anchor.
 *  - `dead`    â€” a released SoA slot holding a corpse, not a live mob.
 *  - `idle`    â€” the fallback for an unrecognised bitmask. Decoding an
 *                unknown value must not throw, and must not be mistaken for a
 *                live combat state.
 *
 * `idle` and `dead` were previously declared but never ASSIGNED by the
 * runtime, so both arms of this union were fiction; `attack` did not exist at
 * all and a mob in melee range dealt damage on a bare timer with no tell.
 */
export type PackMobState = 'idle' | 'wander' | 'chase' | 'attack' | 'return' | 'dead' | 'casting';

/**
 * Winding up a SKILL rather than a basic swing.
 *
 * The distinction is the telegraph. `attack` is the melee cycle the client
 * already reads; `casting` is a pack-mob ability committing — the brute's
 * lunge, the caster's pulse. A player who can tell the two apart can answer
 * them differently: back out of a lunge, or kill the healer before it fires.
 *
 * `decodePackState` orders it with `attack` because it has the same shape —
 * committed, stationary, incoming — and the client's facing rule treats it the
 * same way. What the client does with the difference is a later, presentational
 * job; the state is replicated now because a bit that arrives later cannot
 * describe a hit the player already took.
 */
export type PackMobSkillId = 'none' | 'charge' | 'heal_aura' | 'frenzy';

/**
 * One pack-mob skill, as data.
 *
 * SHAPED AFTER THE ABILITY PIPELINE, NOT IMPORTED FROM IT
 * ------------------------------------------------------
 * The client's GAS (`AbilityTemplate` in
 * `client/src/2-systems/gameplay/systems/gas/CombatTypes.ts`) is the
 * vocabulary this mirrors: an id, a label, a cooldown, a range, a damage type,
 * and a scale factor for what it does. It is a MIRROR and not an import,
 * because `AbilityTemplate` lives in a client layer the server may not reach
 * (layer order is law, and the server imports only shared-contracts). A single
 * shared definition would be better in the abstract — one copy of every number
 * — but the numbers are not the same numbers: the client's abilities are player
 * casts validated against `ABILITY_VALIDATION_PROFILES`, and these are mob
 * behaviours simulated on the server tick. Duplicating the *shape* while owning
 * separate *values* is the honest split, exactly as
 * `ABILITY_VALIDATION_PROFILES` duplicates the client's ability table for the
 * same reason.
 *
 * `damageScale` is a fraction of the mob's OWN maxHealth, which is the unit
 * `resolveMelee` already uses for melee (`archetype.maxHealth * 0.05`), so a
 * skill's hit reads at a known ratio to a grunt's hit without a second damage
 * stat to keep in sync.
 */
export interface PackMobSkillDefinition {
  id: PackMobSkillId;
  label: string;
  /** Seconds between uses. */
  cooldownSec: number;
  /** How long the mob telegraphs before the skill lands, in seconds. */
  telegraphSec: number;
  /** Distance at which the skill may be used, in metres. */
  rangeM: number;
  /** Damage as a fraction of the mob's own maxHealth, per landing. */
  damageScale: number;
  /** Movement multiplier while the skill's action runs. */
  speedMultiplier?: number;
  /** How long the movement boost lasts, in seconds. */
  actionSec?: number;
  /** Aura radius, for the support pulse, in metres. */
  radiusM?: number;
  /** Heal per pulse, as a fraction of the HEALED mob's maxHealth. */
  healScale?: number;
  /** Health fraction below which the skill's condition holds. */
  healthThreshold?: number;
}

/**
 * THE SKILL TABLE.
 *
 * Three skills, chosen because each answers a different player behaviour and
 * none of them needs a new wire field:
 *
 *   charge     the brute commits, then closes. Answers "stand still and tank":
 *              the player must move, or eat a hit bigger than a grunt's.
 *   heal_aura  the support keeps its friends alive and never closes itself.
 *              Answers "focus the healer": the priority target is visible in
 *              the health bars refilling.
 *   frenzy     the wounded hits harder. Answers "finish what you started",
 *              and it is the only one with no cast at all.
 *
 * All three are GATED BEHAVIOUR, not extra content: every value here is read
 * by the server tick, and a skill that is not in this table does not exist on
 * the wire either — the archetype carries only its id string, which is already
 * on `PackMobSnapshot.a`.
 */
export const PACK_MOB_SKILLS: Readonly<Record<PackMobSkillId, PackMobSkillDefinition>> = {
  none: {
    id: 'none',
    label: 'Melee',
    cooldownSec: 0,
    telegraphSec: 0,
    rangeM: 0,
    damageScale: 0, // melee uses PACK_ATTACK_* constants, not this
  },
  charge: {
    id: 'charge',
    label: 'Lunge',
    cooldownSec: 6,
    telegraphSec: 0.45,
    rangeM: 10,
    // Double a grunt's hit. A skill that does the same damage as the basic
    // swing is not a skill, it is a particle effect.
    damageScale: 0.1,
    speedMultiplier: 2.6,
    actionSec: 0.5,
  },
  heal_aura: {
    id: 'heal_aura',
    label: 'Mend Pulse',
    cooldownSec: 3,
    telegraphSec: 0.4,
    rangeM: 0, // it never needs to reach a player to work
    damageScale: 0, // a support that swings is not a support
    radiusM: 8,
    // A fraction of the healed mob's OWN maxHealth, so the pulse is worth the
    // same on every band instead of being invisible on a high-tier body.
    healScale: 0.08,
  },
  frenzy: {
    id: 'frenzy',
    label: 'Bloodrage',
    cooldownSec: 0,
    telegraphSec: 0,
    rangeM: 0,
    damageScale: 0,
    speedMultiplier: 1.6,
    healthThreshold: 0.35,
  },
};

/** The definition for a skill id, or the melee default — never undefined. */
export function getPackMobSkill(skillId: PackMobSkillId): PackMobSkillDefinition {
  return PACK_MOB_SKILLS[skillId] ?? PACK_MOB_SKILLS.none;
}

/**
 * Which skill each VARIANT FAMILY brings to a fight.
 *
 * WHY THE FAMILY AND NOT THE ARCHETYPE ROW
 * ----------------------------------------
 * A variant expresses looks, a band expresses threat
 * (`PACK_ARCHETYPES`' matrix note), and a skill expresses behaviour. Putting
 * the skill on the family keeps all three answers to one question each: "how
 * hard is this district" stays a function of the band, and adding a fourth band
 * later does not silently rename fifty-eight behaviours.
 *
 * A `Record` over the shared `EnemyVariantId` union rather than a partial map:
 * a nineteenth variant cannot compile without deciding what it does. The
 * alternative — an optional per-row field on `PackMobArchetype` — makes "no
 * skill" and "nobody decided" the same value, which is exactly the black hole
 * `normalizeCategory`'s catch-all was.
 *
 * `pack_elite` is assigned here rather than derived, because the elite roll is
 * deliberately variant-less: a capped boss chance is a difficulty knob
 * (`rollArchetype`), and a difficulty knob may still have a behaviour.
 */
export const PACK_SKILL_BY_VARIANT: Readonly<Record<EnemyVariantId, PackMobSkillId>> = {
  // The healers. Casters and coven-kin read as support, and a player who
  // cannot find them has no reason to hold position.
  'bog-witch': 'heal_aura',
  'ash-covenant': 'heal_aura',
  'sun-adept': 'heal_aura',
  'obsidian-choir': 'heal_aura',
  // The brutes. Big-bodied families that close distance are the ones whose
  // lunge is readable rather than a cheap random gap-closer.
  'jungle-titan': 'charge',
  'caiman-warden': 'charge',
  'kraken-tide': 'charge',
  // The relentless. Wounded-and-angry is the flavour of these four, and the
  // threshold makes the tell legible: a husk that speeding up is a husk that
  // is nearly dead, which is information the player can act on.
  'decay-husk': 'frenzy',
  'rootscourge': 'frenzy',
  'blood-monarch': 'frenzy',
  'abyssal-lords': 'frenzy',
  // Everything else is a swarmer: the basic chase → windup → swing cycle,
  // which is a real behaviour and not a placeholder. These families get their
  // threat from the band, exactly as before this table existed.
  'canopy-stalker': 'none',
  'rot-mask': 'none',
  'nightmare-raptor': 'none',
  'bog-fiend': 'none',
  'drowned-court': 'none',
  'harpy-clutch': 'none',
  'drake-ascendant': 'none',
};

/**
 * (skill → archetype id) for every archetype, built ONCE.
 *
 * The runtime resolves a mob's skill once at spawn rather than per tick, so the
 * per-tick path is a table lookup and a skill cannot be re-derived differently
 * two ticks apart. Built from `PACK_ARCHETYPE_IDS_BY_VARIANT_BAND` so it cannot
 * drift from the matrix: a new band row appears in both or neither.
 */
export const PACK_SKILL_BY_ARCHETYPE_ID: ReadonlyMap<string, PackMobSkillId> = (() => {
  const table = new Map<string, PackMobSkillId>();
  // The elite roll is variant-less and is the only archetype assigned directly.
  table.set('pack_elite', 'charge');
  for (const [variantId, bands] of Object.entries(PACK_ARCHETYPE_IDS_BY_VARIANT_BAND)) {
    const skill = PACK_SKILL_BY_VARIANT[variantId as EnemyVariantId];
    for (const archetypeId of Object.values(bands)) {
      table.set(archetypeId, skill);
    }
  }
  return table;
})();

/**
 * The skill an archetype brings, or `'none'`.
 *
 * `'none'` is the band fallback bodies (`pack_common_low/mid/high`) and any id
 * this table has not heard of. An unknown id degrades to the melee cycle, which
 * is the behaviour those bodies had before skills existed — the failure mode is
 * "this mob is ordinary", never "this mob is broken". It is NOT a catch-all
 * that hides a misconfigured table: `PACK_SKILL_BY_VARIANT`'s `Record` over the
 * union is what makes an undecided variant uncompilable, so the only ids that
 * can reach here unknown are ones that no longer exist in the matrix at all,
 * and `rollArchetype` cannot produce those.
 */
export function getPackSkillForArchetype(archetypeId: string): PackMobSkillId {
  return PACK_SKILL_BY_ARCHETYPE_ID.get(archetypeId) ?? 'none';
}


export interface PackMobArchetype {
  id: string;
  /** Display name, replicated so the client need not look it up. */
  label: string;
  entityType: string;
  moveSpeed: number;
  detectionRange: number;
  meleeRange: number;
  maxHealth: number;
  /** Half-extents of the collision volume. Drives both scale and hit radius. */
  halfExtents: { x: number; y: number; z: number };
  renderData: {
    meshType: string;
    color: number;
    geometry: Record<string, unknown>;
  };
  /**
   * Which prefab to DRAW, or null to draw `renderData`'s primitive.
   *
   * This is the field the audit called "a Phase 3 follow-up" and the presenter
   * called a reason it drew boxes. Both were right about the state and wrong
   * about the consequence: the type had no place to name a prefab, so the
   * renderer had nothing to read and fell back to a `BoxGeometry`.
   *
   * A NAME, not the prefab itself. The prefab catalogue is client-side content
   * (`client/src/assets/prefabs/`), and duplicating a composite body into this
   * shared table would put two copies of every enemy's geometry in the repo with
   * no way to tell which one the renderer read â€” the `duplicate-mapping-ownership`
   * shape in AGENTS.md Â§4. So the contract carries the key and the client
   * resolves it against the one catalogue that owns the body.
   *
   * `null` is not a fallback for "unauthored": it means "this mob is intentionally
   * a primitive". A name that does not resolve is a different thing entirely and
   * is reported, not silently turned into a cube.
   */
  visualPrefab: string | null;
  /** Which drop table this archetype rolls on death. */
  lootTableId: string;
  /** Elite modifier id, or null for a common mob. */
  eliteModifierId: string | null;
  /**
   * What this mob CAN CAST, or null for a pure melee body.
   *
   * A GAS ability id, resolved through `DataRegistry`, so the delivery, the
   * damage and the status payload are the SAME data the player's own copy of
   * the ability uses - a mob casting `ability_fireball` is not a reimplementation
   * of a fireball, it is the fireball.
   *
   * Why this is here and not in the mob role: a ROLE is client AI intent
   * (chase, kite, hover) and this is CONTENT the server is authoritative for.
   * The cast cannot be decided by the client, because the client is the thing
   * rendering it; putting the ability on the archetype row means the server
   * decides who can cast and the client decides how it looks.
   */
  abilityId: string | null;
}

/**
 * Pack state as a bitmask, one byte per mob.
 *
 * A bitmask rather than a 2-bit enum so a future state can be added without
 * breaking the wire format: a new bit is a new value, whereas a widened enum
 * would make every old client misread every mob it receives.
 */
export const PackStateBits = {
  Idle: 1 << 0,
  Wander: 1 << 1,
  Chase: 1 << 2,
  Return: 1 << 3,
  Dead: 1 << 4,
  /** Set when HP changed since the last snapshot, so `h` is meaningful. */
  Dirty: 1 << 5,
  /**
   * Winding up a melee strike.
   *
   * This is the bit the sprint was missing. Without it a mob that reached
   * melee range simply stood there and applied damage on a 0.9 s timer, so
   * "about to hit me" and "standing next to me" were the same picture â€” the
   * player got a damage number with no tell, and no way to react to one.
   *
   * `Attack` occupies bit 6, above `Dirty` rather than below it, so the
   * historical bit values are untouched: a bitmask widened at the top is the
   * whole reason this format was chosen.
   */
  Attack: 1 << 6,
  /**
   * Winding up a SKILL — the brute's lunge, the support's pulse.
   *
   * Same shape as `Attack` and deliberately so: a mob committed to an ability
   * is stationary and incoming, and the client's facing rule treats it
   * identically. It is a separate bit rather than a reuse of `Attack` because a
   * player who can tell a lunge from a swing can answer them differently, and
   * that difference has to be visible on the wire to exist at all.
   *
   * Bit 7, the top of the byte. The whole reason `PackStateBits` is a bitmask
   * is that it widens at the top: adding a state here does not make an old
   * client misread any value it already receives.
   */
  Casting: 1 << 7,
} as const;

/** Decode a state bitmask back to a state name. Shared so both agree. */
export function decodePackState(bits: number): PackMobState {
  // Ordered by specificity: Dead must beat the live states, or a mob that died
  // on the same frame it was attacking renders as an attacker for one frame.
  // Attack beats Chase because a winding-up mob is still chasing its target —
  // it simply has committed — and the client needs the commit, not the pursuit.
  // Casting sits with Attack for the same reason, and beats it: a mob committing
  // to a LUNGE is not committing to a swing, and the two telegraphs are not
  // interchangeable to the player being hit by one.
  if (bits & PackStateBits.Dead) return 'dead';
  if (bits & PackStateBits.Casting) return 'casting';
  if (bits & PackStateBits.Attack) return 'attack';
  if (bits & PackStateBits.Chase) return 'chase';
  if (bits & PackStateBits.Return) return 'return';
  if (bits & PackStateBits.Wander) return 'wander';
  return 'idle';
}

/**
 * Encode a state name to its bitmask value. The inverse of `decodePackState`.
 *
 * This function existed in THREE hand-rolled copies â€” here, in
 * `FrontierPackRuntime.stateToCode`, and in `FrontierPackSnapshot.stateToBits`
 * â€” while one of those copies carried a comment asserting that the encoding
 * "lives in shared-contracts so the client's decoder and this encoder cannot
 * drift". They were byte-identical, and adding a state meant editing all
 * three, which is precisely the drift the comment was warning about. The
 * decoder and the encoder are now two halves of one pair.
 */
export function encodePackState(state: PackMobState): number {
  switch (state) {
    case 'idle': return PackStateBits.Idle;
    case 'wander': return PackStateBits.Wander;
    case 'chase': return PackStateBits.Chase;
    case 'attack': return PackStateBits.Attack;
    case 'casting': return PackStateBits.Casting;
    case 'return': return PackStateBits.Return;
    case 'dead': return PackStateBits.Dead;
    default: return PackStateBits.Idle;
  }
}

/**
 * How long a mob telegraphs before its hit lands, and how long it then rests.
 *
 * Both are in seconds and both are part of the combat contract, not tuning:
 * the client reads `Attack` and starts a wind-up animation, so a mismatch
 * between this and the client's animation length means the tell fires at the
 * wrong moment. Shared so both sides read one number.
 */
export const PACK_ATTACK_WINDUP_SECONDS = 0.45;
export const PACK_ATTACK_COOLDOWN_SECONDS = 0.9;

/**
 * One mob in a pack snapshot.
 *
 * Field names are single characters because this list is the highest-volume
 * thing the frontier sends: `archetypeId` becomes `a` for roughly a third less
 * payload, which is nothing at 8 mobs and decisive at 50.
 */
export interface PackMobSnapshot {
  /**
   * The mob's SoA slot. NOT unique â€” slots are recycled when a mob dies, so
   * this identifies a slot, never a mob. Always read together with `g`.
   */
  i: number;
  /**
   * Generation of slot `i`, bumped server-side on every release.
   *
   * A client that already has a mob in slot `i` at generation `g'` must DROP a
   * record whose `g` differs, rather than overwrite it. Without this, recycling
   * a slot silently turns any in-flight record for a dead mob into a teleport
   * for whichever mob took its place, and a late hit confirmation into a hit
   * spark on a live, unrelated mob.
   *
   * Non-zero, and required. Zero is reserved so a malformed or legacy record
   * is detectable rather than ambiguous. An old client ignores the extra field
   * harmlessly, so this deploys without a version handshake: the server and
   * client are built and shipped by the same Render command.
   */
  g: number;
  /** Archetype id. */
  a: string;
  x: number;
  y: number;
  z: number;
  /** Yaw only. The pack never pitches or rolls a mob. */
  r: number;
  /** State bitmask. See `PackStateBits`. */
  s: number;
  /** HP. Present only when the `Dirty` bit is set. */
  h?: number;
  /**
   * The mob's level, for the health-bar readout.
   *
   * The zone tier the server spawned it in, not a derived difficulty: the tier
   * is authored per zone in `AURELIA_SPAWN_ZONES` and is the one number that
   * answers "what is this thing" before the player has hit it.
   *
   * Present only when the record introduces a NEW occupant of the slot, which
   * is the same gating `h` gets and for the same reason. The level never changes
   * for a given mob, so sending it on every frame would pay a byte per mob per
   * tick for a value that cannot move; a client keeps the last level it saw for
   * that `i` + `g` pair, exactly as it keeps the last health. Recycled slots are
   * covered because a recycled slot IS a new occupant.
   */
  lv?: number;
}

export interface PackSnapshotPayload {
  /** Server tick this describes. Clients discard snapshots older than this. */
  tick: number;
  timestamp: number;
  mobs: PackMobSnapshot[];
  /**
   * True on the first snapshot and after any full resend. Tells the client to
   * replace its mob list wholesale rather than merge into it â€” which is the
   * only way a despawn can be expressed, since absence is not a field.
   */
  full: boolean;
}

/** The player shape the mob simulation reads. Read-only by contract. */
export interface FrontierPackPlayerView {
  id: string;
  position: { x: number; y: number; z: number };
  dead: boolean;
  /** Read for tier scaling; never written. */
  level?: number;
}

/** Default snapshot cadence, in Hz. Exposed so both sides interpolate alike. */
export const DEFAULT_PACK_SNAPSHOT_HZ = 20;

/**
 * Server AI interest radius, in metres (CM-1).
 *
 * A mob farther than this (XZ) from every player is DORMANT: the server skips
 * its state decision, integration, separation and herd advance, and its zone
 * does not reconcile population. The broadcast AOI (`120` m, server-side
 * `PerPlayerPackSnapshotRouter`) is deliberately SMALLER: AI must already be
 * awake before a mob enters broadcast range, or it would pop in frozen.
 * A zone counts as active when a player is within this radius PLUS the zone
 * radius of its centre, so a zone can spawn its population as a player
 * approaches instead of never spawning because no mob is near yet.
 */
export const PACK_AI_INTEREST_RADIUS_METRES = 150;
