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

export interface ServerAudioEngineOptions {
  sessionId: string;
  broadcast: (message: unknown) => void;
  getPlayerPositions: () => Map<string, { x: number; y: number; z: number }>;
  isAureliaFrontier: () => boolean;
}

export class ServerAudioEngine {
  private readonly random: () => number;
  private readonly broadcast: (message: unknown) => void;
  private readonly getPlayerPositions: () => Map<string, { x: number; y: number; z: number }>;
  private readonly isAureliaFrontier: () => boolean;

  private activeAmbientId: string | null = null;
  private activeMusicId: string | null = null;
  private lastWindTick = 0;
  private lastLightningTick = 0;
  private lastFootstepTick = new Map<string, number>();
  private windIntervalTicks = 0;
  private lightningIntervalTicks = 0;
  private tickCount = 0;

  constructor(options: ServerAudioEngineOptions) {
    this.random = createSeededRandom(hashSessionId(options.sessionId));
    this.broadcast = options.broadcast;
    this.getPlayerPositions = options.getPlayerPositions;
    this.isAureliaFrontier = options.isAureliaFrontier;
    this.resetIntervals();
  }

  private resetIntervals(): void {
    this.windIntervalTicks = 120 + Math.floor(this.random() * 180);
    this.lightningIntervalTicks = 300 + Math.floor(this.random() * 600);
  }

  private randRange(min: number, max: number): number {
    return min + this.random() * (max - min);
  }

  private send(event: Omit<AudioEvent, 'timestamp'>): void {
    this.broadcast({
      ...event,
      type: 'AUDIO_EVENT',
      timestamp: Date.now(),
    });
  }

  tick(step: number): void {
    if (!this.isAureliaFrontier()) return;

    this.tickCount += 1;
    const positions = this.getPlayerPositions();
    const now = Date.now();

    this._tickAmbient();
    this._tickWind(now, positions);
    this._tickLightning(now, positions);
    this._tickFootsteps(now, positions);
  }

  private _tickAmbient(): void {
    if (this.activeAmbientId === null && this.tickCount % 600 === 0) {
      this.activeAmbientId = 'ambient_aurelia_bed';
      this.send({
        type: 'ambient_start',
        soundKey: 'ambient_aurelia_bed',
        category: 'ambient',
        loop: true,
        volume: 0.25,
      });
    }
  }

  private _tickWind(now: number, positions: Map<string, { x: number; y: number; z: number }>): void {
    if (this.tickCount < this.lastWindTick + this.windIntervalTicks) return;
    this.lastWindTick = this.tickCount;
    this.resetIntervals();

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
      volume: this.randRange(0.2, 0.5),
      durationMs: 1500 + this.random() * 2500,
    });
  }

  private _tickLightning(now: number, positions: Map<string, { x: number; y: number; z: number }>): void {
    if (this.tickCount < this.lastLightningTick + this.lightningIntervalTicks) return;
    this.lastLightningTick = this.tickCount;
    this.resetIntervals();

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

  private _tickFootsteps(now: number, positions: Map<string, { x: number; y: number; z: number }>): void {
    const intervalTicks = 45;

    for (const [entityId, position] of positions) {
      const last = this.lastFootstepTick.get(entityId) ?? 0;
      if (this.tickCount - last < intervalTicks) continue;

      this.lastFootstepTick.set(entityId, this.tickCount);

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

  dispose(): void {
    this.stopMusic();
    this.stopAmbient();
    this.lastFootstepTick.clear();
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
