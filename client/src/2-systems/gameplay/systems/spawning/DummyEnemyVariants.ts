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
   * Optional authored model, served from `public/assets/models/<key>.glb`.
   *
   * Absent for all three roster entries today, which is why every enemy is
   * procedural. Setting it makes this variant — and ONLY this variant — draw
   * from the `GltfModelCache` instead, falling back to the procedural silhouette
   * when the file is missing, so a broken export degrades one mob's appearance
   * rather than removing it from the world.
   *
   * Two contracts the file must honour, both enforced by the cache rather than
   * trusted: the origin has to end up on the ground plane, and shoulder nodes
   * have to be discoverable, or `poseArms` animates detached copies.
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
  },
};

const FALLBACK_VARIANT = DUMMY_ENEMY_VARIANTS['decay-husk'];

export function getDummyEnemyVariant(variantId: DummyEnemyVariantId): DummyEnemyVariantDefinition {
  return DUMMY_ENEMY_VARIANTS[variantId] ?? FALLBACK_VARIANT;
}
