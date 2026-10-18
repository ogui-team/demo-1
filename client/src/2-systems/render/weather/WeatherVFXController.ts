/**
 * WeatherVFXController — ambient world particles driven by the weather preset
 * and the render quality tier.
 *
 * Plays looping VFX presets (dust motes, campfire sparks, snow flurry) that
 * dress the world without touching the gameplay particle system. Capacity and
 * spawn rates scale with the quality tier so low-end hardware pays less.
 *
 * Layer: 2-systems render. Reads the weather preset id and tier, owns its
 * emitter ids, disposes them on teardown.
 */

import { VFXSystem } from '../../gameplay/systems/rendering/VFXSystem';
import { VFX_PRESETS } from '../../gameplay/systems/rendering/VFXMaker';
import { getQualityTier, qualityTierController } from '../QualityTier';

/** How many active ambient emitters are allowed at each tier. */
const MAX_AMBIENT_EMITTERS: Record<ReturnType<typeof getQualityTier>, number> = {
  low: 1,
  medium: 2,
  high: 3,
};

/** One running ambient emitter. */
interface AmbientEmitter {
  id: string;
}

/** Map a weather preset id to its ambient VFX preset and tier-scaled spawn rate. */
function presetForWeather(
  weather: string,
  tier: ReturnType<typeof getQualityTier>,
): { preset: keyof typeof VFX_PRESETS; rateMultiplier: number } | null {
  const base = { preset: 'dustMotes' as const, rateMultiplier: 0.5 } as const;
  switch (weather) {
    case 'clear_day':
      return { ...base, rateMultiplier: 0.15 };
    case 'storm_front':
      return { preset: 'campfireSparks', rateMultiplier: 1.2 };
    case 'overcast_mist':
      return { ...base, rateMultiplier: 0.35 };
    case 'clear_night':
      return { ...base, rateMultiplier: 0.2 };
    case 'lunar_eclipse':
      return { ...base, rateMultiplier: 0.25 };
    default:
      return null;
  }
}

export class WeatherVFXController {
  private readonly vfxSystem: VFXSystem;
  private active = new Set<string>();
  private weather: string | null = null;

  constructor(vfxSystem: VFXSystem) {
    this.vfxSystem = vfxSystem;
    this.unsubscribeTier = qualityTierController.registerConsumer((tier) => {
      this.setQualityTier(tier);
    });
  }

  private unsubscribeTier: (() => void) = () => {
    /* no-op until constructed */
  };

  /**
   * Drive the ambient VFX from a weather preset. Stops the previous ambient
   * emitter and starts the one matching the new preset. `null` disables all
   * ambient weather particles.
   */
  setWeatherPreset(weather: string | null): void {
    this.stopAll();
    this.weather = weather;
    if (!weather) return;

    const tier = getQualityTier();
    const max = MAX_AMBIENT_EMITTERS[tier];
    if (this.active.size >= max) return;

    const match = presetForWeather(weather, tier);
    if (!match) return;

    const presetCfg = VFX_PRESETS[match.preset];
    const id = `weather_vfx_${match.preset}`;
    // Origin is (0,0,0); particles are billboarded and face the live camera,
    // so ambience paints inside the viewport wherever the player stands.
    this.vfxSystem.createEmitter(
      {
        ...presetCfg,
        origin: { x: 0, y: 0, z: 0 },
        spawnRate: Math.max(1, Math.round(presetCfg.spawnRate * match.rateMultiplier)),
      },
      id,
    );
    this.active.add(id);
  }

  /** Scale ambient emitter spawn rates when the quality tier changes. */
  setQualityTier(tier: ReturnType<typeof getQualityTier>): void {
    const max = MAX_AMBIENT_EMITTERS[tier];
    while (this.active.size > max) {
      const first = this.active.values().next().value;
      if (!first) break;
      this.stopEmitter(first);
    }
    const current = this.weather;
    this.weather = null;
    this.setWeatherPreset(current);
  }

  private stopEmitter(id: string): void {
    this.vfxSystem.removeEmitter(id);
    this.active.delete(id);
  }

  private stopAll(): void {
    for (const id of [...this.active]) {
      this.stopEmitter(id);
    }
  }

  /** Drop every ambient emitter and unregister the tier consumer. */
  dispose(): void {
    this.stopAll();
    this.unsubscribeTier();
  }
}
