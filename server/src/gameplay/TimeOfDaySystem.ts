/**
 * TimeOfDaySystem - Server-authoritative day/night cycle.
 *
 * Runs on the server tick, computes sun/moon positions deterministically from
 * a configured cycle length, and broadcasts ENVIRONMENT_SYNC messages to all
 * clients at a reduced cadence (e.g., every 20 ticks = ~3Hz at 60Hz tick).
 *
 * Deterministic: given same start time and cycle config, all servers produce
 * identical celestial positions. No Math.random().
 */
import type { ServerToClientMessage, WorldWeather } from '@shared/contracts';
import { isWorldWeather } from '@shared/contracts';

export interface TimeOfDayConfig {
  /** Length of a full day in milliseconds. Default: 24 minutes real time. */
  cycleDurationMs: number;
  /** Starting time offset in hours (0..24). Default: 12 (noon). */
  startTimeHours: number;
  /** Latitude for solar calculation (affects elevation curve). Default: 0 (equator). */
  latitudeDegrees: number;
  /** Axial tilt for seasonal variation (degrees). Default: 0 (no seasons). */
  axialTiltDegrees: number;
  /** Broadcast interval in server ticks. Default: 20 (~3Hz at 60Hz). */
  broadcastIntervalTicks: number;
  /** Server tick interval in milliseconds (fixed step). Default: 1000/60. */
  tickIntervalMs: number;
}

export interface CelestialState {
  timeOfDay: number;       // 0..24 hours
  sunAzimuth: number;      // degrees, 0 = North, 90 = East
  sunElevation: number;    // degrees, -90..90
  moonAzimuth: number;     // degrees
  moonElevation: number;   // degrees
  moonPhase: number;       // 0..1 (0 = new, 0.5 = full)
  /** Server-authoritative weather (E2); 'clear' unless setWeather ran. */
  weather: WorldWeather;
  tick: number;
}

const DEFAULT_CONFIG: TimeOfDayConfig = {
  cycleDurationMs: 24 * 60 * 1000, // 24 minutes real time = 1 game day
  startTimeHours: 12,
  latitudeDegrees: 0,
  axialTiltDegrees: 0,
  broadcastIntervalTicks: 20,
  tickIntervalMs: 1000 / 60,
};

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const TWO_PI = Math.PI * 2;

export class TimeOfDaySystem {
  private config: TimeOfDayConfig;
  private startTick: number | null = null;
  private lastBroadcastTick = -1;
  private lastTick = 0;
  private currentState: CelestialState;
  private weather: WorldWeather = 'clear';
  private weatherExpiresAtTick: number | null = null;

  constructor(config: Partial<TimeOfDayConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.currentState = this.computeState(0, 0);
  }

  /** Advance simulation by one tick (called from GameSession._gameTick). */
  tick(currentTick: number): CelestialState | null {
    this.lastTick = currentTick;
    if (this.weatherExpiresAtTick !== null && currentTick >= this.weatherExpiresAtTick) {
      this.weather = 'clear';
      this.weatherExpiresAtTick = null;
    }
    if (this.startTick === null) {
      this.startTick = currentTick;
    }
    this.currentState = this.computeState(currentTick, this.startTick);

    // Broadcast at configured interval
    if (currentTick - this.lastBroadcastTick >= this.config.broadcastIntervalTicks) {
      this.lastBroadcastTick = currentTick;
      return this.currentState;
    }
    return null;
  }

  /**
   * Jump the cycle to a given hour (0..24) and force a broadcast on the next
   * tick. The cycle origin is reset so the elapsed time restarts from zero at
   * the new hour, then advances normally from there.
   */
  setTimeOfDay(hours: number): CelestialState {
    const wrapped = ((hours % 24) + 24) % 24;
    this.config.startTimeHours = wrapped;
    this.startTick = this.lastTick;
    this.currentState = this.computeState(this.lastTick, this.lastTick);
    this.lastBroadcastTick = -1;
    return this.currentState;
  }

  /**
   * Set the authoritative weather (E2). `durationTicks` bounds it when
   * finite and positive; anything else means "until changed". Unknown values
   * are refused rather than folded into 'clear' — a typo'd storm must stay
   * observable, not silently become sunshine (black-hole classifier rule).
   * Forces a broadcast so clients pick the change up on the next tick.
   */
  setWeather(weather: WorldWeather, durationTicks?: number): boolean {
    if (!isWorldWeather(weather)) return false;
    this.weather = weather;
    this.weatherExpiresAtTick = durationTicks !== undefined && Number.isFinite(durationTicks) && durationTicks > 0
      ? this.lastTick + Math.floor(durationTicks)
      : null;
    this.currentState = { ...this.currentState, weather };
    this.lastBroadcastTick = -1;
    return true;
  }

  /** Current authoritative weather. */
  getWeather(): WorldWeather {
    return this.weather;
  }

  /** Get current state without advancing. */
  getState(): CelestialState {
    return this.currentState;
  }

  /** Compute celestial positions from elapsed fixed-step time. */
  private computeState(currentTick: number, startTick: number): CelestialState {
    const elapsedTicks = Math.max(0, currentTick - startTick);
    const elapsedMs = elapsedTicks * this.config.tickIntervalMs;
    const cycleProgress = (elapsedMs % this.config.cycleDurationMs) / this.config.cycleDurationMs;
    const timeOfDay = (this.config.startTimeHours + cycleProgress * 24) % 24;

    // Solar position
    // Hour angle: 0 at solar noon, -180 at midnight, +180 at next noon
    const hourAngleDeg = (timeOfDay - 12) * 15; // 15 deg per hour
    const latRad = this.config.latitudeDegrees * DEG_TO_RAD;
    const declinationRad = this.config.axialTiltDegrees * DEG_TO_RAD * Math.sin(cycleProgress * TWO_PI);

    // Solar elevation: sin(el) = sin(lat)sin(dec) + cos(lat)cos(dec)cos(hourAngle)
    const hourAngleRad = hourAngleDeg * DEG_TO_RAD;
    const sinElevation = Math.sin(latRad) * Math.sin(declinationRad) +
                         Math.cos(latRad) * Math.cos(declinationRad) * Math.cos(hourAngleRad);
    const sunElevation = Math.asin(Math.max(-1, Math.min(1, sinElevation))) * RAD_TO_DEG;

    // Solar azimuth: atan2(sin(hourAngle), cos(hourAngle)sin(lat) - tan(dec)cos(lat))
    const cosElevation = Math.cos(sunElevation * DEG_TO_RAD);
    let sunAzimuth = 0;
    if (cosElevation > 1e-6) {
      const sinAz = -Math.sin(hourAngleRad);
      const cosAz = Math.tan(declinationRad) * Math.cos(latRad) - Math.sin(latRad) * Math.cos(hourAngleRad);
      sunAzimuth = Math.atan2(sinAz, cosAz) * RAD_TO_DEG;
    }
    // Normalize to 0..360
    sunAzimuth = ((sunAzimuth % 360) + 360) % 360;

    // Moon is roughly opposite the sun (simplified)
    const moonAzimuth = (sunAzimuth + 180) % 360;
    const moonElevation = -sunElevation;

    // Moon phase: 0 at new moon (sun/moon aligned), 0.5 at full (opposite)
    // Simplified: 29.5 day lunar cycle, but we map to our game day for gameplay
    const lunarCycleDays = 29.5;
    const gameDaysElapsed = elapsedMs / this.config.cycleDurationMs;
    const moonPhase = (gameDaysElapsed % lunarCycleDays) / lunarCycleDays;

    return {
      timeOfDay,
      sunAzimuth,
      sunElevation,
      moonAzimuth,
      moonElevation,
      moonPhase,
      weather: this.weather,
      tick: currentTick,
    };
  }

  /** Create ENVIRONMENT_SYNC message payload. */
  createSyncMessage(): ServerToClientMessage {
    const s = this.currentState;
    return {
      type: 'ENVIRONMENT_SYNC',
      timeOfDay: s.timeOfDay,
      sunAzimuth: s.sunAzimuth,
      sunElevation: s.sunElevation,
      moonAzimuth: s.moonAzimuth,
      moonElevation: s.moonElevation,
      moonPhase: s.moonPhase,
      weather: s.weather,
      timestamp: Date.now(),
    };
  }

  /** Reset cycle (e.g., on new round/map). */
  reset(newStartHours?: number): void {
    this.weather = 'clear';
    this.weatherExpiresAtTick = null;
    this.startTick = null;
    if (typeof newStartHours === 'number') {
      this.config.startTimeHours = newStartHours;
    }
    this.lastBroadcastTick = -1;
  }

  /** Set cycle duration (e.g., admin command). */
  setCycleDurationMs(ms: number): void {
    if (ms > 0 && Number.isFinite(ms)) {
      this.config.cycleDurationMs = ms;
    }
  }

  getConfig(): Readonly<TimeOfDayConfig> {
    return this.config;
  }
}