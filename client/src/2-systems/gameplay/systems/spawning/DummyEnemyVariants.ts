/**
 * Enemy variant definitions and per-level scaling.
 *
 * Extracted from DummyEnemySystem so that tuning the roster is a content edit
 * rather than a change inside a 2000-line simulation file. This module is pure
 * data and pure maths: no engine imports, no state, no side effects. It can
 * therefore be unit-tested directly and read by a level designer without
 * touching the AI.
 *
 * Two independent axes define an enemy's effective stats:
 *   variant -> base stats and silhouette
 *   level   -> multipliers applied on top of those base stats
 *
 * Level 1 is deliberately identical to the pre-levels baseline so an unlevelled
 * spawner behaves exactly as it did before this system existed.
 */

import type { EnemyVariantId } from '@shared/contracts';

/**
 * The variant union, re-exported from its single source in shared-contracts.
 *
 * It used to be written out here as a second copy of the roster table's union,
 * and drift between two closed unions is invisible until a sixth variant is
 * added and half the consumers keep accepting three. Type-only import: this
 * module stays pure data at runtime.
 */
export type DummyEnemyVariantId = EnemyVariantId;

export interface DummyEnemyVariantDefinition {
  maxHealth: number;
  moveSpeed: number;
  renderColor: number;
  emissive: number;
  emissiveIntensity: number;
  hitFlash: number;
  scale: { x: number; y: number; z: number };
  geometry: { width: number; height: number; depth: number };
  projectileColor?: number;
  projectileEmissive?: number;
  /** Flat outgoing damage contribution, before the level multiplier. */
  meleeDamage?: number;
  /** Flat ranged damage contribution, before the level multiplier. */
  rangedDamage?: number;
  /**
   * Optional authored model, resolved by `createBestAvailableInstance(key)`
   * when the renderer builds the mob.
   *
   * Every roster entry now points at one of the tropical dark-fantasy bundle's
   * `model_enemy_*` templates (registered by `PrefabSystem`'s constructor via
   * `registerBuiltinModelAssets`), which is what makes a mob draw as a
   * witchdoctor or a drake instead of a coloured box. A `.glb` dropped at
   * `public/assets/models/<key>.glb` takes precedence once loaded — the same
   * resolution order the renderer uses for every other key — so the art
   * pipeline can replace any of these without a line of code here.
   *
   * Two contracts an AUTHORED FILE must honour, both enforced by the cache
   * rather than trusted: the origin has to end up on the ground plane, and
   * shoulder pivots have to be discoverable by `resolveArmPivots`, or
   * `poseArms` animates nothing. The procedural bundle models already expose
   * their limb names for the arm pass, but they predate `dismemberLimb`'s
   * named-limb convention, so amputation is art-pipeline work — see
   * MOB-002 in the sprint notes.
   *
   * A plain string, not a key union — the render and asset layers must not
   * acquire a content dependency, exactly as `enemyVariant` is forwarded.
   */
  authoredModel?: string;
}

/**
 * Per-level tuning.
 *
 * A level 12 deepwood enemy should be a real threat, but not a sponge that
 * trivialises weapon balance, so the curves are deliberately shallow.
 */
const LEVEL_HEALTH_STEP = 0.18;
const LEVEL_DAMAGE_STEP = 0.12;
const LEVEL_SPEED_STEP = 0.015;
const MAX_LEVEL = 30;

export function clampEnemyLevel(level: number): number {
  if (!Number.isFinite(level)) return 1;
  return Math.max(1, Math.min(MAX_LEVEL, Math.round(level)));
}

export function levelHealthMultiplier(level: number): number {
  return 1 + (clampEnemyLevel(level) - 1) * LEVEL_HEALTH_STEP;
}

export function levelDamageMultiplier(level: number): number {
  return 1 + (clampEnemyLevel(level) - 1) * LEVEL_DAMAGE_STEP;
}

export function levelSpeedMultiplier(level: number): number {
  return 1 + (clampEnemyLevel(level) - 1) * LEVEL_SPEED_STEP;
}

/**
 * Silhouette scale for the whole enemy roster.
 *
 * Applied as `geometry × ENEMY_SILHOUETTE_SCALE` (and to the matching collider
 * in `DummyEnemySystem.createVisualEntity`). The previous geometry produced a
 * ~1.19 m body — knee height next to a 1.8 m player, which read as a garden
 * gnome rather than a threat. 1.7 puts `decay-husk` at ~2.0 m.
 *
 * Defined as one exported constant because the number is meaningless on its
 * own: a designer who enlarges `geometry` without touching the collider,
 * the physics body and the separation radius gets a mob whose hitbox is a third
 * of its silhouette, which is worse than being small.
 */
export const ENEMY_SILHOUETTE_SCALE = 1.7;

export const DUMMY_ENEMY_VARIANTS: Record<DummyEnemyVariantId, DummyEnemyVariantDefinition> = {
  'decay-husk': {
    maxHealth: 58,
    moveSpeed: 2.18,
    renderColor: 0x6d7f58,
    emissive: 0x23311f,
    emissiveIntensity: 0.56,
    hitFlash: 0xd7efad,
    scale: { x: 1.05, y: 1.08, z: 1.05 },
    // 0.44 x 1.1 x 0.34 before ENEMY_SILHOUETTE_SCALE; ~2.0 m tall after.
    geometry: { width: 0.75, height: 1.87, depth: 0.58 },
    meleeDamage: 8,
    authoredModel: 'model_enemy_ash_zombie',
  },
  'canopy-stalker': {
    maxHealth: 64,
    moveSpeed: 2.68,
    renderColor: 0x3f7d4f,
    emissive: 0x173621,
    emissiveIntensity: 0.66,
    hitFlash: 0xbde7a4,
    scale: { x: 0.96, y: 1.02, z: 0.96 },
    // Slightly shorter and leaner than a husk, so the two stay distinguishable
    // at a distance now that both are human-sized.
    geometry: { width: 0.66, height: 1.73, depth: 0.51 },
    meleeDamage: 9,
    authoredModel: 'model_enemy_root_stalker',
  },
  'rot-mask': {
    maxHealth: 72,
    moveSpeed: 0,
    renderColor: 0x848b5b,
    emissive: 0x2f4528,
    emissiveIntensity: 0.82,
    hitFlash: 0xe1f1b8,
    scale: { x: 1.08, y: 1.08, z: 1.08 },
    geometry: { width: 0.78, height: 1.7, depth: 0.41 },
    projectileColor: 0xd0dc78,
    projectileEmissive: 0x7ea84b,
    rangedDamage: 14,
    authoredModel: 'model_enemy_skull_collector',
  },
  'bog-witch': {
    maxHealth: 66,
    moveSpeed: 1.90,
    renderColor: 0x6b4a7a,
    emissive: 0x2a1f3a,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 0.98, y: 1.00, z: 0.98 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 7,
    authoredModel: 'model_enemy_bog_witch',
  },
  'rootscourge': {
    maxHealth: 130,
    moveSpeed: 1.50,
    renderColor: 0x2a4a1a,
    emissive: 0x241c10,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 1.16, y: 1.06, z: 1.16 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 14,
    authoredModel: 'model_enemy_ironwood_treant',
  },
  'nightmare-raptor': {
    maxHealth: 54,
    moveSpeed: 3.60,
    renderColor: 0x3a2f4a,
    emissive: 0x181425,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 0.90, y: 0.98, z: 0.82 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 6,
    authoredModel: 'model_enemy_shadow_jaguar',
  },
  'bog-fiend': {
    maxHealth: 84,
    moveSpeed: 2.05,
    renderColor: 0x3f5a3a,
    emissive: 0x1a2a1a,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 1.02, y: 1.00, z: 1.00 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 9,
    authoredModel: 'model_enemy_bog_fiend',
  },
  'ash-covenant': {
    maxHealth: 70,
    moveSpeed: 2.30,
    renderColor: 0x6a6055,
    emissive: 0x241f18,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 1.00, y: 1.00, z: 0.98 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 7,
    authoredModel: 'model_enemy_sun_priest_mummy',
  },
  'drowned-court': {
    maxHealth: 96,
    moveSpeed: 2.15,
    renderColor: 0x3a5a6a,
    emissive: 0x14242e,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 1.06, y: 1.04, z: 1.04 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 10,
    authoredModel: 'model_enemy_drowned_conquistador',
  },
  'obsidian-choir': {
    maxHealth: 120,
    moveSpeed: 1.95,
    renderColor: 0x2f2f38,
    emissive: 0x16161e,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 1.12, y: 1.02, z: 1.12 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 13,
    authoredModel: 'model_enemy_obsidian_gargoyle',
  },
  'harpy-clutch': {
    maxHealth: 74,
    moveSpeed: 3.05,
    renderColor: 0x5a4a3a,
    emissive: 0x1e1812,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 0.90, y: 0.98, z: 0.90 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 8,
    authoredModel: 'model_enemy_harpy_matriarch',
  },
  'sun-adept': {
    maxHealth: 108,
    moveSpeed: 2.60,
    renderColor: 0x8a7a3a,
    emissive: 0x2e2410,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 1.04, y: 1.04, z: 1.00 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 12,
    authoredModel: 'model_enemy_serpent_priest',
  },
  'caiman-warden': {
    maxHealth: 128,
    moveSpeed: 2.20,
    renderColor: 0x3a4a2a,
    emissive: 0x141e12,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 1.18, y: 1.00, z: 1.12 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 14,
    authoredModel: 'model_enemy_caiman_beastlord',
  },
  'drake-ascendant': {
    maxHealth: 88,
    moveSpeed: 2.85,
    renderColor: 0x4a2f5a,
    emissive: 0x1a1224,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 1.00, y: 1.06, z: 0.94 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 9,
    authoredModel: 'model_enemy_shadow_drake',
  },
  'kraken-tide': {
    maxHealth: 140,
    moveSpeed: 1.85,
    renderColor: 0x2a3a5a,
    emissive: 0x101828,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 1.20, y: 1.00, z: 1.14 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 15,
    authoredModel: 'model_enemy_abyssal_kraken',
  },
  'jungle-titan': {
    maxHealth: 150,
    moveSpeed: 1.70,
    renderColor: 0x4a5a2a,
    emissive: 0x1a2410,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 1.24, y: 1.02, z: 1.18 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 16,
    authoredModel: 'model_enemy_wicker_colossus',
  },
  'blood-monarch': {
    maxHealth: 112,
    moveSpeed: 2.50,
    renderColor: 0x5a1f28,
    emissive: 0x240e12,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 1.08, y: 1.06, z: 1.04 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 12,
    authoredModel: 'model_enemy_camazotz_blood_monarch',
  },
  'abyssal-lords': {
    maxHealth: 160,
    moveSpeed: 1.95,
    renderColor: 0x2a1a3a,
    emissive: 0x140e20,
    emissiveIntensity: 0.72,
    hitFlash: 0xd8e8c8,
    scale: { x: 1.22, y: 1.04, z: 1.16 },
    // Collider envelope is the mid band's 2 x halfExtents, so the
    // body and the hitbox cannot drift apart.
    geometry: { width: 1.2, height: 2, depth: 1.2 },
    meleeDamage: 17,
    authoredModel: 'model_enemy_deep_trench_leviathan',
  },
};

const FALLBACK_VARIANT = DUMMY_ENEMY_VARIANTS['decay-husk'];

export function getDummyEnemyVariant(variantId: DummyEnemyVariantId): DummyEnemyVariantDefinition {
  return DUMMY_ENEMY_VARIANTS[variantId] ?? FALLBACK_VARIANT;
}