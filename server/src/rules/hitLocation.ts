/**
 * The authoritative half of the hit-zone classifier.
 *
 * WHY THIS EXISTS BESIDE THE CLIENT'S COPY
 * ----------------------------------------
 * `client/src/1-kernel/combat/HitLocationEffects.ts` classifies a hit against
 * the RENDERED bounds of a target, because the client is the only side that
 * knows what the target looks like. The server has no mesh; it has the
 * authoritative capsule position and the ray. Both sides must agree on where
 * the head ends and the legs begin, or a client-side headshot multiplier and a
 * server-side limb slow describe the same ray differently.
 *
 * The rule is duplicated rather than shared because
 * `packages/shared-contracts/**` is lead-only and this file is server-owned.
 * The duplication is guarded by `test/server/HitZoneSlow.test.ts`, which
 * imports BOTH classifiers and sweeps a standing capsule: any drift between
 * the two fails the suite. That is the same shape as
 * `test/network/StandingCapsuleParity.test.ts` — two reads of one rule, pinned
 * by a parity test until the rule can move into the shared package.
 *
 * KEEP THE SIGNATURE AND THE BANDS IDENTICAL TO THE CLIENT. `minY`/`maxY` are
 * the feet and the crown, not a feet + height pair: the client's callers pass
 * AABB bounds, and a second convention here would be the "three Y's, one
 * player" bug in a new costume.
 */

export type HitLocation = 'head' | 'torso' | 'limb';

export function classifyHitLocation(hitY: number, minY: number, maxY: number): HitLocation {
  const height = maxY - minY;
  if (!Number.isFinite(height) || height <= 0) return 'torso';
  if (hitY > minY + height * 0.75) return 'head';
  if (hitY < minY + height * 0.25) return 'limb';
  return 'torso';
}

/**
 * The damage multiplier for each zone.
 *
 * Mirrors the client's `HitLocationEffects.HIT_LOCATION_EFFECTS` table
 * (head 1.75, limb 0.65). `test/server/HitZoneSlow.test.ts` imports BOTH
 * tables and asserts every entry agrees, so the two cannot drift the way the
 * thresholds would without a parity test.
 */
const HIT_ZONE_DAMAGE_MULTIPLIER: Readonly<Record<HitLocation, number>> = {
  head: 1.75,
  torso: 1.0,
  limb: 0.65,
};

export function hitZoneDamageMultiplier(zone: HitLocation): number {
  return HIT_ZONE_DAMAGE_MULTIPLIER[zone];
}

/**
 * Scale a damage amount by the zone, clamping negatives to zero.
 *
 * One helper for both the player and the mob path: the zone multiplier is a
 * balance rule, and two copies of `amount * multiplier` are how one path ends
 * up forgetting the clamp.
 */
export function scaleDamageByZone(amount: number, zone: HitLocation | undefined): number {
  const multiplier = zone ? hitZoneDamageMultiplier(zone) : 1;
  return Math.max(0, amount * multiplier);
}