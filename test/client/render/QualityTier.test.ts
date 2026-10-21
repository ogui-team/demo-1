// @vitest-environment happy-dom

/**
 * The quality tier, and the deletion that guards it.
 *
 * WHY THE DELETION IS GUARDED
 * ---------------------------
 * `QualityTierController.applyAdaptive()` used to step the tier DOWN on its
 * own when a frame ran long. It had no call site anywhere — a fully built
 * mechanism, switched off — and it was deleted rather than wired, because an
 * auto-downgrade moves a PLAYER-FACING SETTING behind the player's back, and
 * because the real adaptive mechanism now exists and moves the thing the tier
 * does not own (the internal resolution scale, which the tier BOUNDS).
 *
 * A deletion with no guard is a deletion with a half-life: the next person who
 * wants "the engine should protect the frame rate" writes it again, and this
 * time it gets wired to something that moves the tier under the player's
 * hand. So the guard is here, and it fails if the method comes back.
 *
 * THE SCOPE OF THE NEGATIVE CHECK
 * -------------------------------
 * A negative check that passes because the whole class is missing proves
 * nothing, so this one asserts the rest of the controller is still there
 * before asserting the method is gone.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  QUALITY_TIER_PROFILES,
  QualityTierController,
  getQualityTier,
  getQualityTierProfile,
  qualityTierController,
  type QualityTier,
} from '@engine/2-systems/render/QualityTier';

describe('the quality tier controller', () => {
  afterEach(() => {
    qualityTierController.setTier('medium');
  });

  it('has no adaptive downgrade, and the rest of the controller is still there', () => {
    const controller = new QualityTierController();

    // THE SCOPE OF THE CHECK. These are the parts that must survive the
    // deletion: a guard that passes because the controller had gone would pass
    // on any input whatsoever.
    expect(typeof controller.getTier).toBe('function');
    expect(typeof controller.getProfile).toBe('function');
    expect(typeof controller.setTier).toBe('function');
    expect(typeof controller.registerConsumer).toBe('function');
    expect(controller.getTier()).toBe('medium');
    expect(controller.getProfile().label).toBe(QUALITY_TIER_PROFILES.medium.label);

    // AND THE PART THAT MUST NOT COME BACK.
    expect('applyAdaptive' in QualityTierController.prototype).toBe(false);
    expect(
      (controller as unknown as Record<string, unknown>)['applyAdaptive'],
      'applyAdaptive is back: the tier is the player\'s choice, and the adaptive loop moves the scale',
    ).toBeUndefined();
  });

  it('notifies a consumer when the tier changes, and stops when it unsubscribes', () => {
    const controller = new QualityTierController();
    const seen: QualityTier[] = [];
    const unsubscribe = controller.registerConsumer((tier) => {
      seen.push(tier);
    });

    // The consumer is told the current tier as soon as it registers, so a
    // consumer that is constructed late is not left with a stale answer.
    expect(seen).toEqual(['medium']);

    controller.setTier('high');
    expect(seen).toEqual(['medium', 'high']);
    expect(controller.getTier()).toBe('high');

    // The same tier again is not a change: a consumer must not be woken for
    // something that did not change.
    controller.setTier('high');
    expect(seen).toEqual(['medium', 'high']);

    unsubscribe();
    controller.setTier('low');
    expect(seen).toEqual(['medium', 'high']);
  });

  it('carries a profile for every tier', () => {
    const tiers: QualityTier[] = ['low', 'medium', 'high'];
    for (const tier of tiers) {
      const profile = QUALITY_TIER_PROFILES[tier];
      expect(profile.label.length).toBeGreaterThan(0);
      expect(profile.foliageDensityMultiplier).toBeGreaterThan(0);
      expect(profile.particleCapacityMultiplier).toBeGreaterThan(0);
      expect(['low', 'medium', 'high']).toContain(profile.shadowQuality);
    }
    // The tiers are ordered: a higher tier never costs less.
    expect(QUALITY_TIER_PROFILES.low.foliageDensityMultiplier)
      .toBeLessThan(QUALITY_TIER_PROFILES.high.foliageDensityMultiplier);
    expect(QUALITY_TIER_PROFILES.low.maxActiveVFX)
      .toBeLessThan(QUALITY_TIER_PROFILES.high.maxActiveVFX);
  });

  it('reads the live tier through the module-level helpers', () => {
    qualityTierController.setTier('high');
    expect(getQualityTier()).toBe('high');
    expect(getQualityTierProfile().label).toBe(QUALITY_TIER_PROFILES.high.label);
  });
});
