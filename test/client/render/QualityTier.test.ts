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
  FIRST_START_CALIBRATION_STORAGE_KEY,
  QUALITY_TIER_PROFILES,
  QualityTierController,
  calibrateQualityTierFromFrameTimes,
  completeFirstStartCalibration,
  getQualityTier,
  getQualityTierProfile,
  hasCompletedFirstStartCalibration,
  markFirstStartCalibrationDone,
  qualityTierController,
  type CalibrationStorageLike,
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
    }
    // The tiers are ordered: a higher tier never costs less.
    expect(QUALITY_TIER_PROFILES.low.foliageDensityMultiplier)
      .toBeLessThan(QUALITY_TIER_PROFILES.high.foliageDensityMultiplier);
    expect(QUALITY_TIER_PROFILES.low.particleCapacityMultiplier)
      .toBeLessThan(QUALITY_TIER_PROFILES.high.particleCapacityMultiplier);
  });

  it('reads the live tier through the module-level helpers', () => {
    qualityTierController.setTier('high');
    expect(getQualityTier()).toBe('high');
    expect(getQualityTierProfile().label).toBe(QUALITY_TIER_PROFILES.high.label);
  });
});

// E1 first-start calibration: a ONE-TIME pick from measured frame times.
// It must never become the deleted applyAdaptive loop (guarded above): once
// fired — or once the player chooses — it never moves the tier again.
describe('first-start calibration', () => {
  function fakeStorage(initial: Record<string, string> = {}): CalibrationStorageLike & { map: Map<string, string> } {
    const map = new Map(Object.entries(initial));
    return {
      map,
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => { map.set(key, value); },
    };
  }

  afterEach(() => {
    qualityTierController.setTier('medium');
    window.localStorage.removeItem(FIRST_START_CALIBRATION_STORAGE_KEY);
  });

  it('picks low for a slow machine, medium otherwise, by median not mean', () => {
    expect(calibrateQualityTierFromFrameTimes([40, 42, 38, 41])).toBe('low');
    expect(calibrateQualityTierFromFrameTimes([16, 17, 16, 18])).toBe('medium');
    // One compile spike must not sentence a fast machine to low.
    expect(calibrateQualityTierFromFrameTimes([16, 16, 16, 400])).toBe('medium');
    expect(calibrateQualityTierFromFrameTimes([])).toBe('medium');
    expect(calibrateQualityTierFromFrameTimes([Number.NaN])).toBe('medium');
  });

  it('fires exactly once, then leaves the player tier alone', () => {
    const storage = fakeStorage();
    expect(completeFirstStartCalibration([40, 40, 40], storage)).toBe('low');
    expect(qualityTierController.getTier()).toBe('low');
    qualityTierController.setTier('high');
    expect(completeFirstStartCalibration([40, 40, 40], storage)).toBeNull();
    expect(qualityTierController.getTier()).toBe('high');
  });

  it('an explicit player choice marks calibration done', () => {
    const storage = fakeStorage();
    markFirstStartCalibrationDone('high', storage);
    expect(hasCompletedFirstStartCalibration(storage)).toBe(true);
    expect(completeFirstStartCalibration([40, 40], storage)).toBeNull();
  });
});
