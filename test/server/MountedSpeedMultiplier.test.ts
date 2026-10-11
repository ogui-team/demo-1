/**
 * A mounted player moves at the mount's speed — on BOTH runtimes.
 *
 * THE FEATURE
 * -----------
 * The mount's variant table has carried `baseSpeedMult` (2.0–3.2) since it was
 * authored, and nothing ever read it for movement: you pressed Z, a prefab
 * appeared next to you, and you ran at exactly the same speed as before. The
 * mount was a horse that followed you on foot.
 *
 * `getMountedSpeedMultiplier` now owns the number in shared-contracts, the server
 * composes it into the authoritative `statusMovementModifier`, and the client's
 * `RuntimeAuxiliaryAssembly` predicts the same composition. Both sides read ONE
 * function, because the alternative — two literals that happen to agree — is the
 * shield-dash bug this repo has already paid for once.
 *
 * THE COMPOSITION RULE, AND WHY IT IS THE OTHER ONE
 * ------------------------------------------------
 * A status is a REDUCTION and a mount is a MULTIPLIER, and they do not compose
 * the same way:
 *
 *   min(0.5, 2.5) = 0.5  → a chilled strider is as slow as a chilled pedestrian,
 *                          which makes the mount stop existing the moment
 *                          anybody chills you.
 *   0.5 × 2.5 = 1.25     → faster than a chilled pedestrian, slower than a warm
 *                          strider, which is what both words mean.
 *
 * So the mount is applied AFTER the status loop, multiplying its result. The
 * root still blocks — a mount multiplies speed, not the block — and that is
 * pinned below too, because a mounted-immunity-to-root is the obvious way this
 * rule goes wrong.
 */
import { describe, expect, it } from 'vitest';
import { buildStatusMovementModifier } from '../../server/src/gameplay/StatusRuntime';
import { getMountedSpeedMultiplier, getMountVariantStats, MOUNT_VARIANTS } from '../../packages/shared-contracts/src/gameplay/frontier-mounts';

const STRIDER = 'frontier-strider'; // baseSpeedMult 2.5
const CHARGER = 'verdant-charger'; // baseSpeedMult 2.0

describe('the mounted speed multiplier', () => {
  it('reads the variant table, and is 1 when there is no mount', () => {
    // One function, so a rebalance lands here rather than in two runtimes.
    expect(getMountedSpeedMultiplier(STRIDER)).toBe(2.5);
    expect(getMountedSpeedMultiplier(CHARGER)).toBe(2.0);
    expect(getMountedSpeedMultiplier(null)).toBe(1);
    expect(getMountedSpeedMultiplier(undefined)).toBe(1);
  });

  it('refuses a corrupt multiplier rather than freezing or launching the player', () => {
    // A hand-edited or future table entry must not produce a player who moves at
    // 0 (frozen, and indistinguishable from a bug in collision) or at Infinity
    // (rubber-bands through the world on the first snapshot).
    //
    // This sweeps the REAL table, not a fixture: the case used to iterate a
    // literal `[]` on both arms of a ternary, so its body could never run and
    // the case passed on any table at all — including a corrupt one.
    expect(MOUNT_VARIANTS.length).toBeGreaterThan(0);
    for (const variant of MOUNT_VARIANTS) {
      const multiplier = getMountedSpeedMultiplier(variant.variantId);

      expect(Number.isFinite(multiplier), `${variant.variantId} resolved to ${multiplier}`).toBe(true);
      expect(multiplier, `${variant.variantId} resolved to ${multiplier}`).toBeGreaterThan(0);
      // The multiplier IS the table's number, so a rebalance cannot be answered
      // by a different one.
      expect(multiplier).toBe(variant.baseSpeedMult);
    }
  });

  it('composes as the server applies it', () => {
    const modifier = buildStatusMovementModifier({
      rotation: { x: 0, y: 0, z: 0 },
      mountVariantId: STRIDER,
    });

    expect(modifier).not.toBeNull();
    expect(modifier!.speedMultiplier).toBe(2.5);
    // No movement block: a mount is a speed, and riding one must not read as
    // rooted.
    expect(modifier!.blockMovement).toBeUndefined();
  });

  it('builds NO modifier for an unmounted player with no statuses', () => {
    // The common case must stay cheap and must not allocate.
    expect(buildStatusMovementModifier({ rotation: { x: 0, y: 0, z: 0 } })).toBeNull();
    expect(buildStatusMovementModifier({ rotation: { x: 0, y: 0, z: 0 }, mountVariantId: null })).toBeNull();
  });

  it('multiplies a chill instead of letting it cancel the mount', () => {
    // The composition rule, in the one case it is visible.
    const modifier = buildStatusMovementModifier({
      rotation: { x: 0, y: 0, z: 0 },
      mountVariantId: STRIDER,
      activeMovementStatuses: [
        { statusId: 'status_chilled', expiresAt: Number.MAX_SAFE_INTEGER, sourceAbilityId: 'test' },
      ],
    });

    expect(modifier!.speedMultiplier).toBeCloseTo(0.5 * 2.5, 5);
    expect(modifier!.blockMovement).toBeUndefined();
  });

  it('still blocks a rooted rider', () => {
    // A root roots. If the mount multiplies the block too, a rooted player on a
    // horse is mobile — and the client's prediction would say the same thing,
    // so nothing downstream would catch it either.
    const modifier = buildStatusMovementModifier({
      rotation: { x: 0, y: 0, z: 0 },
      mountVariantId: STRIDER,
      activeMovementStatuses: [
        { statusId: 'status_rooted', expiresAt: Number.MAX_SAFE_INTEGER, sourceAbilityId: 'test' },
      ],
    });

    expect(modifier!.blockMovement).toBe(true);
    expect(modifier!.speedMultiplier).toBe(0);
  });

  it('lets a debug root override the mount', () => {
    // The order this function composes in was the order a mounted player's debug
    // root was silently discarded — a root that does not root because someone is
    // riding a horse. Composed last, the override survives.
    const modifier = buildStatusMovementModifier({
      rotation: { x: 0, y: 0, z: 0 },
      mountVariantId: STRIDER,
      debugStatusOverride: { rooted: true, chilled: false, electrocuted: false, speedMultiplier: 0.5, impulseMagnitude: 0 },
    });

    expect(modifier!.blockMovement).toBe(true);
    expect(modifier!.speedMultiplier).toBe(0);
  });

  it('ignores an unknown variant instead of guessing a speed', () => {
    // The helper degrades to "unmounted", so a variant this build cannot
    // describe is a player walking — never a player frozen, and never a
    // number invented here.
    const modifier = buildStatusMovementModifier({
      rotation: { x: 0, y: 0, z: 0 },
      mountVariantId: 'mount_does_not_exist',
    });

    expect(modifier).toBeNull();
  });

  it('has no gallop term while the server has no gallop command', () => {
    // `mount_gallop` does not exist, so a gallop speed here would be a
    // multiplier the server applies and the client does not — the two-numbers
    // bug, on a system whose whole point is that there is one number.
    const strider = getMountVariantStats(STRIDER as never)!;
    const modifier = buildStatusMovementModifier({
      rotation: { x: 0, y: 0, z: 0 },
      mountVariantId: STRIDER,
    });

    expect(modifier!.speedMultiplier).toBe(strider.baseSpeedMult);
  });
});
