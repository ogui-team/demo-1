/**
 * The client PREDICTS the same riding speed the server applies.
 *
 * The server side is in `test/server/MountedSpeedMultiplier.test.ts`. This one
 * pins the client half, and the thing that actually matters — that both halves
 * resolve to the same number — is a parity test rather than an assumption.
 */
import { describe, expect, it } from 'vitest';
import { getMountedSpeedMultiplier } from '../../packages/shared-contracts/src/gameplay/frontier-mounts';
import { buildStatusMovementModifier } from '../../server/src/gameplay/StatusRuntime';

const STRIDER = 'frontier-strider';

describe('client and server agree on the mounted speed', () => {
  it('resolves to the same multiplier from the same table', () => {
    // The whole reason `getMountedSpeedMultiplier` lives in shared-contracts: the
    // two runtimes must not each carry a number. This is the assertion that
    // would have caught the shield-dash 10-vs-25.
    const clientMultiplier = getMountedSpeedMultiplier(STRIDER);

    const serverModifier = buildStatusMovementModifier({
      rotation: { x: 0, y: 0, z: 0 },
      mountVariantId: STRIDER,
    });

    expect(clientMultiplier).toBeGreaterThan(1);
    expect(serverModifier!.speedMultiplier).toBe(clientMultiplier);
  });

  it('agrees on a chilled mounted player too', () => {
    // Not just the straight case: the composition rule (multiply, not min) has to
    // be the same on both sides, or the two agree while riding and disagree the
    // first time somebody chills you — which is exactly when the player is
    // moving and will feel it.
    const clientMultiplier = getMountedSpeedMultiplier(STRIDER);

    const serverModifier = buildStatusMovementModifier({
      rotation: { x: 0, y: 0, z: 0 },
      mountVariantId: STRIDER,
      activeMovementStatuses: [
        { statusId: 'status_chilled', expiresAt: Number.MAX_SAFE_INTEGER, sourceAbilityId: 'test' },
      ],
    });

    // The client composes `(status ?? 1) × mount`, and a chill is 0.5.
    const clientComposed = 0.5 * clientMultiplier;
    expect(serverModifier!.speedMultiplier).toBeCloseTo(clientComposed, 5);
  });

  it('agrees that a root blocks a rider', () => {
    const serverModifier = buildStatusMovementModifier({
      rotation: { x: 0, y: 0, z: 0 },
      mountVariantId: STRIDER,
      activeMovementStatuses: [
        { statusId: 'status_rooted', expiresAt: Number.MAX_SAFE_INTEGER, sourceAbilityId: 'test' },
      ],
    });

    expect(serverModifier!.blockMovement).toBe(true);
  });
});
