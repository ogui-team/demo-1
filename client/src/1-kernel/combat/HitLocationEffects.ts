/**
 * HitLocationEffects — what a hit ZONE means, in one place.
 *
 * `CombatExecutionEngine` already computed a `HitLocation` ('head' | 'torso' |
 * 'limb') from the hurt-box overlap and then did nothing with it beyond the
 * floating combat text. The number that reached the target was the same whether
 * the player hit a skull or a shin.
 *
 * The decision itself is a TABLE, not a branch inside the pipeline: a head
 * multiplier, a stagger multiplier and a status descriptor per zone, so the
 * pipeline stays a pipeline and the balance lives where a designer can read it.
 *
 * Pure, deterministic, no DOM. The status descriptor is deliberately plain data
 * rather than a `StatusEffectDef`: the kernel does not need to know the status
 * engine's category enum, and a caller that wants a status builds one.
 */

import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export type HitLocation = 'head' | 'torso' | 'limb';

export type HitZoneEffectKind = 'headshot' | 'body' | 'limb_cripple';

export interface HitZoneEffect {
  readonly location: HitLocation;
  readonly kind: HitZoneEffectKind;
  /** Multiplies the attack's damage multiplier for this zone. */
  readonly damageMultiplier: number;
  /** Multiplies the attack's stagger duration for this zone. */
  readonly staggerMultiplier: number;
  /**
   * Status to apply, or null. `magnitude` is a MULTIPLIER (0.75 = the target
   * keeps 75% of its movement speed), which is what the status engine's `slow`
   * category documents, and `durationSec` is the effect's life.
   */
  readonly status: {
    readonly id: string;
    readonly name: string;
    readonly category: 'slow';
    readonly durationSec: number;
    readonly magnitude: number;
    readonly tag: string;
  } | null;
}

const HEAD: HitZoneEffect = {
  location: 'head',
  kind: 'headshot',
  damageMultiplier: 1.75,
  staggerMultiplier: 1.5,
  status: null,
};

const TORSO: HitZoneEffect = {
  location: 'torso',
  kind: 'body',
  damageMultiplier: 1,
  staggerMultiplier: 1,
  status: null,
};

const LIMB: HitZoneEffect = {
  location: 'limb',
  kind: 'limb_cripple',
  // A limb hit is reduced damage but it is not a wasted hit: the slow is the
  // payoff, and it is the reason the zone table exists at all.
  damageMultiplier: 0.65,
  staggerMultiplier: 0.75,
  status: {
    id: 'hit_zone_limb_slow',
    name: 'Crippled Limb',
    category: 'slow',
    durationSec: 4,
    magnitude: 0.75,
    tag: 'LimbCrippled',
  },
};

/**
 * The 25 / 75 height bands.
 *
 * Shared by the AABB pipeline and by the live raycast path, because a zone is a
 * statement about where on the BODY a hit landed. Two callers with two threshold
 * sets would headshot a mob in the arena and leg-shot the same mob in the world.
 */
export function classifyHitLocation(hitY: number, minY: number, maxY: number): HitLocation {
  const height = maxY - minY;
  if (!Number.isFinite(height) || height <= 0) return 'torso';
  if (hitY > minY + height * 0.75) return 'head';
  if (hitY < minY + height * 0.25) return 'limb';
  return 'torso';
}

/**
 * The effect for a hit location.
 *
 * A total function: an unrecognised string returns the torso row rather than
 * undefined, because a caller that has to null-check a zone will eventually
 * skip the multiplier entirely — and a silently skipped multiplier is the
 * "later pass undid the builder" shape.
 */
export function resolveHitLocationEffect(location: HitLocation | string): HitZoneEffect {
  switch (location) {
    case 'head':
      return HEAD;
    case 'limb':
      return LIMB;
    case 'torso':
      return TORSO;
    default:
      // Observable: an unrecognised location is logged, never silently filed as a body hit.
      getEngineLogger().warn('HitLocationEffects', `Unknown hit location '${String(location)}'; treated as torso.`);
      return TORSO;
  }
}