/**
 * DayNightCycleController — dynamic sun/moon trajectory and lighting.
 *
 * PURPOSE
 * -------
 * Drives an astronomical day/night cycle over a 24-hour clock:
 *   - Sun/moon position on a celestial arc (elevation + azimuth).
 *   - Directional light color/intensity gradients for dawn, noon, dusk, night.
 *   - Ambient light color/intensity matching the time of day.
 *   - Moon takes over at night with dimmer, cooler light.
 *
 * The controller writes into the engine's global directional light and ambient
 * light, and syncs the light direction with the CascadedShadowMapService so
 * shadows follow the sun.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { getDirectionalLight, getAmbientLight, setSunAngles, setAmbientIntensity, setDirectionalIntensity } from '@engine/2-systems/render/Lights';
import type { CascadedShadowMapService } from './CascadedShadowMapService';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** Time of day in hours [0, 24). */
export type TimeOfDay = number;

/** Lighting preset for a given time of day. */
interface LightingKeyframe {
  readonly time: number; // hours [0, 24)
  readonly sunColor: number;
  readonly sunIntensity: number;
  readonly ambientColor: number;
  readonly ambientIntensity: number;
  readonly sunElevation: number; // degrees above horizon
  readonly sunAzimuth: number; // degrees, 0 = north, 90 = east
}

/** Keyframes for the day/night cycle. */
const DAY_NIGHT_KEYFRAMES: LightingKeyframe[] = [
  { time: 0,   sunColor: 0x2a2a4a, sunIntensity: 0.1, ambientColor: 0x1a1a2a, ambientIntensity: 0.2, sunElevation: -30, sunAzimuth: 0 },     // midnight
  { time: 6,   sunColor: 0xffaa66, sunIntensity: 0.6, ambientColor: 0xffccaa, ambientIntensity: 0.5, sunElevation: 15,  sunAzimuth: 90 },   // dawn
  { time: 12,  sunColor: 0xffffff, sunIntensity: 1.2, ambientColor: 0xffffff, ambientIntensity: 1.0, sunElevation: 60,  sunAzimuth: 180 },  // noon
  { time: 18,  sunColor: 0xff6633, sunIntensity: 0.8, ambientColor: 0xffaa44, ambientIntensity: 0.6, sunElevation: 15,  sunAzimuth: 270 },  // dusk
  { time: 24,  sunColor: 0x2a2a4a, sunIntensity: 0.1, ambientColor: 0x1a1a2a, ambientIntensity: 0.2, sunElevation: -30, sunAzimuth: 0 },     // midnight
];

/** Moon phase color/intensity multiplier at night. */
const MOON_INTENSITY = 0.35;
const MOON_COLOR = 0xccddff;

/** Configuration for the day/night cycle. */
export interface DayNightCycleConfig {
  /** Hours per real-world second. Default 0.5 (24h in 48s). */
  readonly hoursPerSecond?: number;
  /** Starting time of day in hours. Default 12 (noon). */
  readonly startTime?: number;
  /** Whether the cycle is active. Default true. */
  readonly enabled?: boolean;
}

/**
 * DayNightCycleController — owns the time-of-day clock and applies lighting.
 *
 * Call `update(dt)` each frame from the render/update channel. The controller
 * writes into the global directional/ambient lights and syncs with the CSM
 * service so shadow cascades follow the sun.
 */
export class DayNightCycleController {
  private readonly csm: CascadedShadowMapService | null;
  private readonly manager: GPUResourceManager | null;
  private readonly config: Required<DayNightCycleConfig>;

  private timeOfDay: number;
  private enabled: boolean;
  private disposed = false;

  constructor(
    config: DayNightCycleConfig = {},
    csm: CascadedShadowMapService | null = null,
    manager: GPUResourceManager | null = null,
  ) {
    this.config = {
      hoursPerSecond: config.hoursPerSecond ?? 0.5,
      startTime: config.startTime ?? 12,
      enabled: config.enabled ?? true,
    };
    this.csm = csm ?? null;
    this.manager = manager ?? null;
    this.timeOfDay = this.config.startTime;
    this.enabled = this.config.enabled;
  }

  /** Advance the time of day by `dt` seconds. Call once per frame. */
  update(dt: number): void {
    if (this.disposed || !this.enabled) return;

    this.timeOfDay = (this.timeOfDay + dt * this.config.hoursPerSecond) % 24;
    this.applyLighting();
  }

  /** Set the time of day directly (hours [0, 24)). */
  setTimeOfDay(hours: number): void {
    this.timeOfDay = ((hours % 24) + 24) % 24;
    this.applyLighting();
  }

  /** Get the current time of day in hours [0, 24). */
  getTimeOfDay(): number {
    return this.timeOfDay;
  }

  /** Enable or disable the cycle. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /** Whether the cycle is active. */
  get isEnabled(): boolean {
    return this.enabled;
  }

  /** Apply lighting for the current time of day. */
  private applyLighting(): void {
    const t = this.timeOfDay;
    const kf = this.interpolateKeyframes(t);

    const dirLight = getDirectionalLight();
    const ambLight = getAmbientLight();

    if (dirLight) {
      // Determine if it's night (sun below horizon).
      const isNight = kf.sunElevation < 0;

      if (isNight) {
        // Moonlight: dim, cool, from the moon's position (opposite the sun).
        dirLight.color.setHex(MOON_COLOR);
        dirLight.intensity = kf.sunIntensity * MOON_INTENSITY;
        // Moon is opposite the sun: flip azimuth by 180.
        const moonAzimuth = (kf.sunAzimuth + 180) % 360;
        setSunAngles(moonAzimuth, Math.max(0, -kf.sunElevation));
      } else {
        dirLight.color.setHex(kf.sunColor);
        dirLight.intensity = kf.sunIntensity;
        setSunAngles(kf.sunAzimuth, kf.sunElevation);
      }
      setDirectionalIntensity(dirLight.intensity);
    }

    if (ambLight) {
      ambLight.color.setHex(kf.ambientColor);
      ambLight.intensity = kf.ambientIntensity;
      setAmbientIntensity(ambLight.intensity);
    }

    // Sync CSM light direction with the sun.
    if (this.csm) {
      this.csm.update();
    }
  }

  /** Interpolate between day/night keyframes. */
  private interpolateKeyframes(t: number): LightingKeyframe {
    // Find the segment containing t.
    for (let i = 0; i < DAY_NIGHT_KEYFRAMES.length - 1; i++) {
      const a = DAY_NIGHT_KEYFRAMES[i];
      const b = DAY_NIGHT_KEYFRAMES[i + 1];
      if (t >= a.time && t <= b.time) {
        const s = (t - a.time) / (b.time - a.time);
        return {
          time: t,
          sunColor: this.lerpColor(a.sunColor, b.sunColor, s),
          sunIntensity: a.sunIntensity + (b.sunIntensity - a.sunIntensity) * s,
          ambientColor: this.lerpColor(a.ambientColor, b.ambientColor, s),
          ambientIntensity: a.ambientIntensity + (b.ambientIntensity - a.ambientIntensity) * s,
          sunElevation: a.sunElevation + (b.sunElevation - a.sunElevation) * s,
          sunAzimuth: a.sunAzimuth + (b.sunAzimuth - a.sunAzimuth) * s,
        };
      }
    }
    // Fallback: return the last keyframe.
    return DAY_NIGHT_KEYFRAMES[DAY_NIGHT_KEYFRAMES.length - 1];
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
