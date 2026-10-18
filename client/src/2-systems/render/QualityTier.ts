/**
 * QualityTier — runtime render quality tier that actually does something.
 *
 * Every tier maps to a profile that scales the costs the player can feel:
 * foliage/prop density, particle capacity, shadow cost, and the crunchy
 * post-process pixel size. A tier is not a dead setting: consumers register
 * callbacks and are notified whenever the tier changes, and an adaptive
 * pass can auto-downgrade when frame time exceeds budget.
 */

export type QualityTier = 'low' | 'medium' | 'high';

export interface QualityTierProfile {
  readonly label: string;
  /** Multiplier applied to foliage / prop instance counts. */
  readonly foliageDensityMultiplier: number;
  /** Multiplier applied to VFX / weather emitter capacities. */
  readonly particleCapacityMultiplier: number;
  /** Shadow map quality hint consumed by the light setup. */
  readonly shadowQuality: 'low' | 'medium' | 'high';
  /** Crunchy pixel size override (0 means "use settings value"). */
  readonly pixelSize: number;
  /** Colour bits override (0 means "use settings value"). */
  readonly colorBits: number;
  /** Maximum concurrent VFX emitters before ambient ones are culled. */
  readonly maxActiveVFX: number;
}

export const QUALITY_TIER_PROFILES: Record<QualityTier, QualityTierProfile> = {
  low: {
    label: 'Low',
    foliageDensityMultiplier: 0.35,
    particleCapacityMultiplier: 0.4,
    shadowQuality: 'low',
    pixelSize: 6,
    colorBits: 4,
    maxActiveVFX: 6,
  },
  medium: {
    label: 'Medium',
    foliageDensityMultiplier: 0.7,
    particleCapacityMultiplier: 0.75,
    shadowQuality: 'medium',
    pixelSize: 4,
    colorBits: 5,
    maxActiveVFX: 12,
  },
  high: {
    label: 'High',
    foliageDensityMultiplier: 1.0,
    particleCapacityMultiplier: 1.0,
    shadowQuality: 'high',
    pixelSize: 2,
    colorBits: 6,
    maxActiveVFX: 24,
  },
} as const;

export interface QualityTierConsumer {
  (tier: QualityTier, profile: QualityTierProfile): void;
}

export class QualityTierController {
  private tier: QualityTier = 'medium';
  private readonly consumers = new Set<QualityTierConsumer>();
  private readonly frameTimeBudgetMs: number;

  constructor(frameTimeBudgetMs = 16.66) {
    this.frameTimeBudgetMs = frameTimeBudgetMs;
  }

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
    this.persistToGraphicsSettings(profile);
    for (const fn of this.consumers) {
      fn(tier, profile);
    }
  }

  /**
   * Adaptive downgrade: if frame time exceeds the budget, step the tier down
   * one level. Returns the new tier when a downgrade happened, null otherwise.
   * Never downgrades below 'low' and never upgrades automatically (the player
   * chooses upgrades; the engine only protects frame time).
   */
  applyAdaptive(frameTimeMs: number): QualityTier | null {
    if (frameTimeMs <= this.frameTimeBudgetMs) return null;
    const order: QualityTier[] = ['high', 'medium', 'low'];
    const index = order.indexOf(this.tier);
    if (index < 0 || index >= order.length - 1) return null;
    this.setTier(order[index + 1]);
    return order[index + 1];
  }

  private persistToGraphicsSettings(profile: QualityTierProfile): void {
    if (typeof window === 'undefined') return;
    const settings = (window as any).__graphicsSettings;
    if (settings && typeof settings === 'object') {
      settings.qualityTier = this.tier;
      settings.shadowQuality = profile.shadowQuality;
      if (profile.pixelSize > 0) settings.pixelSize = profile.pixelSize;
      if (profile.colorBits > 0) settings.colorBits = profile.colorBits;
    } else {
      (window as any).__graphicsSettings = {
        qualityTier: this.tier,
        shadowQuality: profile.shadowQuality,
        pixelSize: profile.pixelSize,
        colorBits: profile.colorBits,
        ditherEnabled: true,
      };
    }
  }
}

/** Singleton used by settings UI and render consumers. */
export const qualityTierController = new QualityTierController();

/** Read the current tier without importing the controller instance. */
export function getQualityTier(): QualityTier {
  return qualityTierController.getTier();
}

/** Read the current profile without importing the controller instance. */
export function getQualityTierProfile(): QualityTierProfile {
  return qualityTierController.getProfile();
}
