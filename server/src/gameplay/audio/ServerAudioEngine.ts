import { createSeededRandom } from '../../actor/FrontierServerMob';

export type AudioEventType =
  | 'ambient_start'
  | 'ambient_stop'
  | 'wind'
  | 'lightning'
  | 'footstep'
  | 'music_swap'
  | 'music_stop';

export interface AudioEvent {
  type: AudioEventType;
  soundKey?: string;
  category?: 'music' | 'ambient' | 'weapon' | 'ui' | 'footstep' | 'enemy' | 'system';
  position?: { x: number; y: number; z: number };
  volume?: number;
  loop?: boolean;
  durationMs?: number;
  entityId?: string;
  trackId?: string;
  timestamp: number;
}

export type WeatherType = 'clear' | 'cloudy' | 'rainy' | 'stormy';

export interface WeatherState {
  type: WeatherType;
  intensity: number; // 0..1
}

export interface ServerAudioEngineOptions {
  sessionId: string;
  broadcast: (message: unknown) => void;
  getPlayerPositions: () => Map<string, { x: number; y: number; z: number }>;
  isAureliaFrontier: () => boolean;
  getWeather: () => WeatherState;
  getTimeOfDay: () => number; // 0 = midnight, 0.5 = noon, 1 = midnight
}

export class ServerAudioEngine {
  private readonly random: () => number;
  private readonly broadcast: (message: unknown) => void;
  private readonly getPlayerPositions: () => Map<string, { x: number; y: number; z: number }>;
  private readonly isAureliaFrontier: () => boolean;
  private readonly getWeather: () => WeatherState;
  private readonly getTimeOfDay: () => number;

  private activeAmbientId: string | null = null;
  private activeAmbientVolume = 0.15;
  private activeMusicId: string | null = null;
  private activeMusicVolume = 0.35;
  // Scheduling is in SECONDS of accumulated `step`, not ticks. The old
  // tick-count intervals (wind every 120–300 ticks) were authored as if a
  // tick were ~50 ms, but the session ticks at 60 Hz — so "wind" fired
  // every 2–5 seconds, a rhythmic bloop at spawn. Seconds are honest at
  // any tick rate.
  private elapsedSeconds = 0;
  private nextWindAtSeconds = 0;
  private nextLightningAtSeconds = 0;
  private lastFootstepAtSeconds = new Map<string, number>();
  private lastFootstepPos = new Map<string, { x: number; y: number; z: number }>();
  private disposed = false;

  constructor(options: ServerAudioEngineOptions) {
    this.random = createSeededRandom(hashSessionId(options.sessionId));
    this.broadcast = options.broadcast;
    this.getPlayerPositions = options.getPlayerPositions;
    this.isAureliaFrontier = options.isAureliaFrontier;
    this.getWeather = options.getWeather;
    this.getTimeOfDay = options.getTimeOfDay;
    this.scheduleWind();
    this.scheduleLightning();
  }

  private scheduleWind(): void {
    const weather = this.getWeather();
    const [min, max] = weather.type === 'stormy' ? [6, 12]
      : weather.type === 'rainy' ? [10, 18]
      : weather.type === 'cloudy' ? [14, 24]
      : [22, 38];
    this.nextWindAtSeconds = this.elapsedSeconds + this.randRange(min, max);
  }

  private scheduleLightning(): void {
    const weather = this.getWeather();
    const [min, max] = weather.type === 'stormy' ? [25, 50] : [120, 240];
    this.nextLightningAtSeconds = this.elapsedSeconds + this.randRange(min, max);
  }

  private randRange(min: number, max: number): number {
    return min + this.random() * (max - min);
  }

  private weatherWindIntensity(): number {
    const w = this.getWeather();
    switch (w.type) {
      case 'stormy': return 0.8 + w.intensity * 0.2;
      case 'rainy': return 0.5 + w.intensity * 0.3;
      case 'cloudy': return 0.3;
      default: return 0.15;
    }
  }

  private send(event: Omit<AudioEvent, 'timestamp'>): void {
    this.broadcast({
      ...event,
      type: 'AUDIO_EVENT',
      subType: event.type,
      timestamp: Date.now(),
    });
  }

  tick(step: number): void {
    if (this.disposed) return;
    if (!this.isAureliaFrontier()) return;

    this.elapsedSeconds += Math.max(0, step);
    const positions = this.getPlayerPositions();
    const now = Date.now();

    this._tickAmbient();
    this._tickWind(positions);
    this._tickLightning(positions);
    this._tickFootsteps(positions);
  }

  private _tickAmbient(): void {
    if (this.activeAmbientId === null && this.elapsedSeconds >= 10) {
      const timeOfDay = this.getTimeOfDay();
      const nightFactor = Math.abs(timeOfDay - 0.5) * 2; // 0 at noon, 1 at midnight
      this.activeAmbientId = 'ambient_aurelia_bed';
      this.activeAmbientVolume = 0.15 + nightFactor * 0.15;
      this.send({
        type: 'ambient_start',
        soundKey: 'ambient_aurelia_bed',
        category: 'ambient',
        loop: true,
        volume: this.activeAmbientVolume,
      });
    }
  }

  private _tickWind(positions: Map<string, { x: number; y: number; z: number }>): void {
    if (this.elapsedSeconds < this.nextWindAtSeconds) return;
    this.scheduleWind();

    const posArray = Array.from(positions.values());
    if (posArray.length === 0) return;

    const center = posArray[Math.floor(this.random() * posArray.length)];
    const offset = {
      x: center.x + (this.random() - 0.5) * 40,
      y: center.y,
      z: center.z + (this.random() - 0.5) * 40,
    };

    this.send({
      type: 'wind',
      soundKey: 'wind_gust',
      category: 'ambient',
      position: offset,
      volume: this.weatherWindIntensity(),
      durationMs: 1500 + this.random() * 2500,
    });
  }

  private _tickLightning(positions: Map<string, { x: number; y: number; z: number }>): void {
    if (this.elapsedSeconds < this.nextLightningAtSeconds) return;
    this.scheduleLightning();

    const posArray = Array.from(positions.values());
    if (posArray.length === 0) return;

    const center = posArray[Math.floor(this.random() * posArray.length)];
    const offset = {
      x: center.x + (this.random() - 0.5) * 60,
      y: center.y + 20,
      z: center.z + (this.random() - 0.5) * 60,
    };

    this.send({
      type: 'lightning',
      soundKey: 'lightning_crack',
      category: 'weapon',
      position: offset,
      volume: this.randRange(0.6, 1.0),
    });
  }

  private _tickFootsteps(positions: Map<string, { x: number; y: number; z: number }>): void {
    const minIntervalSeconds = 0.4;
    // A footstep is a MOVEMENT event. This used to fire on a timer for every
    // player whether they were walking or standing still, so a hub player
    // idle at spawn got a thud every ~2 s for the whole session — the
    // constant knocking that surfaced the moment the Effects slider rose.
    // Gate on planar distance travelled since the last step (mirrors the
    // client's own movement gate in GameAudioManager.updateFootsteps).
    const STEP_MIN_DISTANCE = 0.9;

    for (const [entityId, position] of positions) {
      const prev = this.lastFootstepPos.get(entityId);
      this.lastFootstepPos.set(entityId, { x: position.x, y: position.y, z: position.z });
      if (!prev) continue;
      const movedSq = (position.x - prev.x) ** 2 + (position.z - prev.z) ** 2;
      // Accumulate sub-threshold movement instead of discarding it: record
      // the position only once a step actually sounds, by keeping `prev`
      // anchored at the last step.
      if (movedSq < STEP_MIN_DISTANCE * STEP_MIN_DISTANCE) {
        this.lastFootstepPos.set(entityId, prev);
        continue;
      }
      const last = this.lastFootstepAtSeconds.get(entityId) ?? -Infinity;
      if (this.elapsedSeconds - last < minIntervalSeconds) continue;

      this.lastFootstepAtSeconds.set(entityId, this.elapsedSeconds);

      this.send({
        type: 'footstep',
        soundKey: 'footstep_default',
        category: 'footstep',
        position,
        volume: 0.4,
        entityId,
      });
    }
  }

  swapMusic(trackId: string, volume = 0.35): void {
    if (this.activeMusicId === trackId) return;
    if (this.activeMusicId !== null) {
      this.send({ type: 'music_stop', trackId: this.activeMusicId });
    }
    this.activeMusicId = trackId;
    this.activeMusicVolume = volume;
    this.send({
      type: 'music_swap',
      trackId,
      category: 'music',
      volume,
      loop: true,
    });
  }

  stopMusic(): void {
    if (this.activeMusicId === null) return;
    this.send({ type: 'music_stop', trackId: this.activeMusicId });
    this.activeMusicId = null;
  }

  stopAmbient(): void {
    if (this.activeAmbientId === null) return;
    this.send({ type: 'ambient_stop', soundKey: this.activeAmbientId });
    this.activeAmbientId = null;
  }

  /**
   * Re-send the currently active music/ambient beds to ONE player.
   *
   * `swapMusic` and the ambient tick are broadcast-once events: the hub is
   * persistent, so the session (and its one `music_swap`) long predates most
   * joiners, and a late joiner otherwise stands in a world whose server side
   * believes music is playing while their client never heard of it. Called
   * from `GameSession.addPlayer` — the one seam every join path passes
   * through — with a sender bound to that player's socket.
   */
  sendActiveAudioTo(sendToPlayer: (message: unknown) => void): void {
    if (this.disposed) return;
    if (this.activeMusicId !== null) {
      sendToPlayer({
        type: 'AUDIO_EVENT',
        subType: 'music_swap',
        trackId: this.activeMusicId,
        category: 'music',
        volume: this.activeMusicVolume,
        loop: true,
        timestamp: Date.now(),
      });
    }
    if (this.activeAmbientId !== null) {
      sendToPlayer({
        type: 'AUDIO_EVENT',
        subType: 'ambient_start',
        soundKey: this.activeAmbientId,
        category: 'ambient',
        loop: true,
        volume: this.activeAmbientVolume,
        timestamp: Date.now(),
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopMusic();
    this.stopAmbient();
    this.lastFootstepAtSeconds.clear();
    this.lastFootstepPos.clear();
  }
}

function hashSessionId(sessionId: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < sessionId.length; index += 1) {
    hash ^= sessionId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}
