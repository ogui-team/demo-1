/**
 * WeatherAtmosphereBridge — connects weather presets to fog, weather, and day/night.
 *
 * PURPOSE
 * -------
 * Bridges weather presets (clear, rain, snowstorm, thunderstorm, ashfall) to the
 * VolumetricFogService, ScreenSpaceWeatherService, and DayNightCycleController.
 * On weather change, light colors, fog density, and particle emissions are
 * smoothly blended over a transition window rather than snapping.
 *
 * DESIGN
 * ------
 * - Weather presets define target fog density, color, particle type/intensity,
 *   and light color multipliers.
 * - `setWeather(type, intensity)` cross-fades from the current weather to the
 *   new one over `transitionSeconds` (default 5s).
 * - Each frame, `update(dt)` advances the blend and applies interpolated values
 *   to the fog, weather, and day/night controllers.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { VolumetricFogService } from './VolumetricFogService';
import { ScreenSpaceWeatherService } from '../vfx/ScreenSpaceWeatherService';
import { DayNightCycleController } from '../lighting/DayNightCycleController';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** Weather type. */
export type WeatherType = 'clear' | 'rain' | 'snowstorm' | 'thunderstorm' | 'ashfall';

/** Weather preset targets. */
interface WeatherPreset {
  readonly fogDensity: number;
  readonly fogColor: number;
  readonly fogHeightScale: number;
  readonly particleType: 'rain' | 'snow' | 'ash' | 'clear';
  readonly particleIntensity: number;
  readonly lightColorMult: number;
  readonly lightIntensityMult: number;
}

/** Weather preset definitions. */
const WEATHER_PRESETS: Record<WeatherType, WeatherPreset> = {
  clear: {
    fogDensity: 0.004,
    fogColor: 0x9fd0e8,
    fogHeightScale: 20,
    particleType: 'clear',
    particleIntensity: 0,
    lightColorMult: 1.0,
    lightIntensityMult: 1.0,
  },
  rain: {
    fogDensity: 0.01,
    fogColor: 0x667788,
    fogHeightScale: 15,
    particleType: 'rain',
    particleIntensity: 0.7,
    lightColorMult: 0.8,
    lightIntensityMult: 0.7,
  },
  snowstorm: {
    fogDensity: 0.02,
    fogColor: 0xddddff,
    fogHeightScale: 10,
    particleType: 'snow',
    particleIntensity: 0.9,
    lightColorMult: 0.9,
    lightIntensityMult: 0.6,
  },
  thunderstorm: {
    fogDensity: 0.015,
    fogColor: 0x444455,
    fogHeightScale: 12,
    particleType: 'rain',
    particleIntensity: 1.0,
    lightColorMult: 0.5,
    lightIntensityMult: 0.4,
  },
  ashfall: {
    fogDensity: 0.03,
    fogColor: 0x554433,
    fogHeightScale: 8,
    particleType: 'ash',
    particleIntensity: 0.8,
    lightColorMult: 0.6,
    lightIntensityMult: 0.5,
  },
} as const;

/** Configuration for the weather bridge. */
export interface WeatherAtmosphereBridgeConfig {
  /** Seconds to cross-fade between weather presets. Default 5. */
  readonly transitionSeconds?: number;
  /** Whether the bridge is active. Default true. */
  readonly enabled?: boolean;
}

/**
 * WeatherAtmosphereBridge — owns the weather blend state and applies it.
 *
 * Call `setWeather(type, intensity)` to change weather, then `update(dt)` each
 * frame from the render/update channel.
 */
export class WeatherAtmosphereBridge {
  private readonly fog: VolumetricFogService | null;
  private readonly weather: ScreenSpaceWeatherService | null;
  private readonly dayNight: DayNightCycleController | null;
  private readonly manager: GPUResourceManager | null;
  private readonly config: Required<WeatherAtmosphereBridgeConfig>;

  private currentWeather: WeatherType = 'clear';
  private targetWeather: WeatherType = 'clear';
  private currentIntensity = 0;
  private targetIntensity = 0;
  private blendProgress = 1; // 1 = fully blended to current
  private enabled: boolean;
  private disposed = false;

  constructor(
    config: WeatherAtmosphereBridgeConfig = {},
    fog: VolumetricFogService | null = null,
    weather: ScreenSpaceWeatherService | null = null,
    dayNight: DayNightCycleController | null = null,
    manager: GPUResourceManager | null = null,
  ) {
    this.config = {
      transitionSeconds: config.transitionSeconds ?? 5,
      enabled: config.enabled ?? true,
    };
    this.fog = fog ?? null;
    this.weather = weather ?? null;
    this.dayNight = dayNight ?? null;
    this.manager = manager ?? null;
    this.enabled = this.config.enabled;
  }

  /** Change the weather with a smooth cross-fade. */
  setWeather(type: WeatherType, intensity: number): void {
    if (this.disposed || !this.enabled) return;

    this.targetWeather = type;
    this.targetIntensity = Math.max(0, Math.min(1, intensity));
    this.blendProgress = 0; // start a new cross-fade
  }

  /** Advance the weather blend by `dt`. Call once per frame. */
  update(dt: number): void {
    if (this.disposed || !this.enabled) return;

    // Advance the cross-fade.
    if (this.blendProgress < 1) {
      this.blendProgress = Math.min(1, this.blendProgress + dt / this.config.transitionSeconds);
    }

    // If fully blended and nothing changed, nothing to do.
    if (this.blendProgress === 1 &&
        this.currentWeather === this.targetWeather &&
        this.currentIntensity === this.targetIntensity) {
      return;
    }

    // Interpolate current toward target.
    const t = this.blendProgress;
    const preset = WEATHER_PRESETS[this.targetWeather];
    const currentPreset = WEATHER_PRESETS[this.currentWeather];

    // Fog density.
    const fogDensity = currentPreset.fogDensity + (preset.fogDensity - currentPreset.fogDensity) * t;
    // Fog color.
    const fogColor = this.lerpColor(currentPreset.fogColor, preset.fogColor, t);
    // Fog height scale.
    const fogHeightScale = currentPreset.fogHeightScale + (preset.fogHeightScale - currentPreset.fogHeightScale) * t;

    // Particle intensity.
    const particleIntensity = currentPreset.particleIntensity + (preset.particleIntensity - currentPreset.particleIntensity) * t;

    // Light multipliers.
    const lightColorMult = currentPreset.lightColorMult + (preset.lightColorMult - currentPreset.lightColorMult) * t;
    const lightIntensityMult = currentPreset.lightIntensityMult + (preset.lightIntensityMult - currentPreset.lightIntensityMult) * t;

    // Apply to fog.
    if (this.fog) {
      this.fog.setDensity(fogDensity);
      this.fog.setColor(fogColor);
      this.fog.setHeightScale(fogHeightScale);
    }

    // Apply to weather particles.
    if (this.weather) {
      this.weather.setWeather(preset.particleType, particleIntensity * this.targetIntensity);
    }

    // Apply light multipliers to day/night (via the directional light).
    if (this.dayNight) {
      // The day/night controller owns the base lighting; we apply a multiplier
      // by adjusting the fog color which the sky reads, and the weather
      // intensity already modulates particle emission. For light color we
      // store the multiplier on the bridge for the day/night to read.
      (this.dayNight as { weatherLightMult?: number }).weatherLightMult = lightColorMult;
      (this.dayNight as { weatherIntensityMult?: number }).weatherIntensityMult = lightIntensityMult;
    }

    // Update current state when fully blended.
    if (t >= 1) {
      this.currentWeather = this.targetWeather;
      this.currentIntensity = this.targetIntensity;
    }
  }

  /** Get the current weather type. */
  getWeather(): WeatherType {
    return this.currentWeather;
  }

  /** Get the current weather intensity [0,1]. */
  getIntensity(): number {
    return this.currentIntensity;
  }

  /** Enable or disable the bridge. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /** Whether the bridge is active. */
  get isEnabled(): boolean {
    return this.enabled;
  }

  /** Linear interpolate between two hex colors. */
  private lerpColor(a: number, b: number, s: number): number {
    const ar = (a >> 16) & 0xff;
    const ag = (a >> 8) & 0xff;
    const ab = a & 0xff;
    const br = (b >> 16) & 0xff;
    const bg = (b >> 8) & 0xff;
    const bb = b & 0xff;
    const r = Math.round(ar + (br - ar) * s);
    const g = Math.round(ag + (bg - ag) * s);
    const bb2 = Math.round(ab + (bb - ab) * s);
    return (r << 16) | (g << 8) | bb2;
  }

  /** Dispose. Idempotent. */
  dispose(): void {
    this.disposed = true;
  }
}
