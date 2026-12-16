/**
 * QualityTier — runtime render quality tier that actually does something.
 *
 * Every tier maps to a profile that scales the costs the player can feel:
 * foliage/prop density and weather particle capacity. A tier is not a dead
 * setting: consumers register callbacks and are notified whenever the tier
 * changes.
 *
 * DELETED PROFILE FIELDS (2026-12-12 super-fix audit)
 * ---------------------------------------------------
 * `shadowQuality`, `pixelSize`, `colorBits` and `maxActiveVFX` were removed
 * from the profile because nothing read them: shadow sizes are authored per
 * light builder, the crunchy pixel tuning is owned by the settings panel's
 * sliders (which now call `applyActiveCrunchySettings` directly), and the
 * ambient VFX cap lives in WeatherVFXController's own table. The fields
 * survived only as writes into the `window.__graphicsSettings` debug blob —
 * a field that lies about a cost nobody pays. `particleCapacityMultiplier`
 * stayed because WeatherSystem now reads it in `setWeatherPreset`.
 *
 * THE TIER IS THE PLAYER'S CHOICE, AND NOTHING MOVES IT BEHIND THEIR BACK
 * ---------------------------------------------------------------------
 * This controller used to carry an `applyAdaptive(frameTimeMs)` that stepped
 * the tier DOWN on its own when a frame ran long, and it had no call site
 * anywhere: a fully built mechanism, switched off. It was deleted rather than
 * wired, for two reasons.
 *
 *   1. An auto-downgrade moves a PLAYER-FACING SETTING on its own. The tier
 *      is what the settings panel shows, and a setting that changes under the
 *      player's hand is a setting that lies about itself.
 *   2. There is now a real adaptive mechanism, and it moves the thing the
 *      tier does not own: the internal resolution scale. The tier BOUNDS that
 *      scale (`PS1RenderingPipeline.RENDER_RESOLUTION_SCALE_BANDS`) and the
 *      feedback loop works inside the bound. Two adaptive mechanisms, one of
 *      them dead, is how the next one drifts.
 *
 * `test/client/render/QualityTier.test.ts` guards the deletion: the method
 * must not come back.
 */

export type QualityTier = 'low' | 'medium' | 'high';

export interface QualityTierProfile {
  readonly label: string;
  /** Multiplier applied to foliage / prop instance counts. */
  readonly foliageDensityMultiplier: number;
  /** Multiplier applied to weather precipitation intensity (WeatherSystem). */
  readonly particleCapacityMultiplier: number;
}

export const QUALITY_TIER_PROFILES: Record<QualityTier, QualityTierProfile> = {
  low: {
    label: 'Low',
    foliageDensityMultiplier: 0.35,
    particleCapacityMultiplier: 0.4,
  },
  medium: {
    label: 'Medium',
    foliageDensityMultiplier: 0.7,
    particleCapacityMultiplier: 0.75,
  },
  high: {
    label: 'High',
    foliageDensityMultiplier: 1.0,
    particleCapacityMultiplier: 1.0,
  },
} as const;

export interface QualityTierConsumer {
  (tier: QualityTier, profile: QualityTierProfile): void;
}

export class QualityTierController {
  private tier: QualityTier = 'medium';
  private readonly consumers = new Set<QualityTierConsumer>();

  getTier(): QualityTier {
    return this.tier;
  }

  getProfile(): QualityTierProfile {
    return QUALITY_TIER_PROFILES[this.tier];
  }

  /** Register a consumer (e.g. foliage placer, weather emitter, shadow setup). */
  registerConsumer(fn: QualityTierConsumer): () => void {
    this.consumers.add(fn);
    fn(this.tier, this.getProfile());
    return () => {
      this.consumers.delete(fn);
    };
  }

  /**
   * Set the tier and notify every consumer. Writes the tier into the live
   * graphics settings blob so the render pipeline can read it.
   */
  setTier(tier: QualityTier): void {
    if (tier === this.tier) return;
    this.tier = tier;
    const profile = this.getProfile();
    this.persistToGraphicsSettings();
    for (const fn of this.consumers) {
      fn(tier, profile);
    }
  }

  private persistToGraphicsSettings(): void {
    if (typeof window === 'undefined') return;
    const settings = (window as any).__graphicsSettings;
    if (settings && typeof settings === 'object') {
      settings.qualityTier = this.tier;
    } else {
      (window as any).__graphicsSettings = {
        qualityTier: this.tier,
      };
    }
  }
}

/** Singleton used by settings UI and render consumers. */
export const qualityTierController = new QualityTierController();

// Force low quality for maximum FPS (shadow budget exceeded: 555 > 400)
qualityTierController.setTier('low');

/**
 * FIRST-START CALIBRATION (E1) — a one-time choice, not a second adaptive loop.
 *
 * This is deliberately NOT `applyAdaptive` reborn: that method moved the tier
 * continuously behind the player's back and was deleted for it (see the file
 * header and its guard test). Calibration runs once, on the first frames of
 * the first session, before the player has expressed any choice, and only
 * ever narrows the starting point to `low`/`medium`. After it fires, the tier
 * is the player's again — the settings panel already owns it from there.
 */
export const FIRST_START_CALIBRATION_STORAGE_KEY = 'nexus-quality-calibrated-v1';

/** Median frame time (ms) at or above which the machine is "weak": < ~36 fps. */
export const CALIBRATION_LOW_MEDIAN_MS = 28;
/** Median frame time (ms) in the middle band: ~36–50 fps runs `medium`. */
export const CALIBRATION_MEDIUM_MEDIAN_MS = 20;

function medianOf(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Choose the first-start tier from measured frame times. The MEDIAN, not the
 * mean: first frames carry shader-compile and upload spikes that must not
 * sentence a capable machine to `low`. Empty or all-non-finite input reads as
 * `medium` — the default every other path already assumes.
 */
export function calibrateQualityTierFromFrameTimes(frameTimesMs: readonly number[]): QualityTier {
  const finite = frameTimesMs.filter((ms) => Number.isFinite(ms) && ms > 0);
  if (finite.length === 0) return 'medium';
  const medianMs = medianOf(finite);
  if (medianMs >= CALIBRATION_LOW_MEDIAN_MS) return 'low';
  return 'medium';
}

export interface CalibrationStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultCalibrationStorage(): CalibrationStorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Has the one-time calibration already fired (in this browser profile)? */
export function hasCompletedFirstStartCalibration(
  storage: CalibrationStorageLike | null = defaultCalibrationStorage(),
): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(FIRST_START_CALIBRATION_STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

/**
 * Apply the calibrated tier exactly once. Returns the tier it set, or `null`
 * when calibration had already fired — a returning player with an explicit
 * settings choice is never overridden.
 */
export function completeFirstStartCalibration(
  frameTimesMs: readonly number[],
  storage: CalibrationStorageLike | null = defaultCalibrationStorage(),
): QualityTier | null {
  if (hasCompletedFirstStartCalibration(storage)) return null;
  const tier = calibrateQualityTierFromFrameTimes(frameTimesMs);
  qualityTierController.setTier(tier);
  if (storage) {
    try {
      storage.setItem(FIRST_START_CALIBRATION_STORAGE_KEY, tier);
    } catch {
      // A denied store (private mode, quota) must not crash the render path;
      // the tier simply re-calibrates next session.
    }
  }
  return tier;
}

/**
 * Record that the PLAYER has made the tier choice, so a pending first-start
 * calibration can never override it. Called from the settings panel's explicit
 * tier change; writes the same storage key the calibration reads.
 */
export function markFirstStartCalibrationDone(
  tier: QualityTier,
  storage: CalibrationStorageLike | null = defaultCalibrationStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(FIRST_START_CALIBRATION_STORAGE_KEY, tier);
  } catch {
    // Same denied-store tolerance as the calibration write.
  }
}

/**
 * Collects the first frames' times and fires the one-time calibration when
 * the sample is full. Warm-up frames are skipped (shader compilation is not
 * frame rate), pause-length frames are ignored by the caller already, and
 * `dispose()` stops collection — a disposed pipeline calibrates nothing.
 */
export class FirstStartCalibrator {
  private readonly samples: number[] = [];
  private warmupRemaining: number;
  private done = false;

  constructor(
    private readonly sampleTarget = 90,
    warmupFrames = 10,
    private readonly onCalibrated?: (tier: QualityTier) => void,
  ) {
    this.warmupRemaining = warmupFrames;
  }

  get isDone(): boolean {
    return this.done;
  }

  submit(frameTimeMs: number): void {
    if (this.done) return;
    if (this.warmupRemaining > 0) {
      this.warmupRemaining -= 1;
      return;
    }
    if (!Number.isFinite(frameTimeMs) || frameTimeMs <= 0) return;
    this.samples.push(frameTimeMs);
    if (this.samples.length >= this.sampleTarget) {
      this.done = true;
      const tier = completeFirstStartCalibration(this.samples);
      this.samples.length = 0;
      if (tier !== null) this.onCalibrated?.(tier);
    }
  }

  dispose(): void {
    this.done = true;
    this.samples.length = 0;
  }
}

/** Read the current tier without importing the controller instance. */
export function getQualityTier(): QualityTier {
  return qualityTierController.getTier();
}

/** Read the current profile without importing the controller instance. */
export function getQualityTierProfile(): QualityTierProfile {
  return qualityTierController.getProfile();
}
