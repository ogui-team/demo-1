import * as THREE from 'three';
import { AudioEngine, SoundCategory } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';
import { ChiptuneSequencer } from './ChiptuneSequencer';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { FeatureManager } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export type AudioChannel = 'master' | 'music' | 'sfx';

export interface ToneSequenceStep {
  time: string;
  note: string;
  duration: string;
  velocity?: number;
}

export interface MusicTrackDefinition {
  id: string;
  label: string;
  description?: string;
  soundKey?: string;
  soundUrl?: string;
  loop?: boolean;
  volume?: number;
  chiptune?: boolean;
  toneSequence?: {
    bpm?: number;
    loopEnd?: string;
    reverb?: number;
    steps: ToneSequenceStep[];
  };
}

export interface AudioTriggerDefinition {
  id: string;
  label: string;
  soundKey?: string;
  soundUrl?: string;
  category?: SoundCategory;
  volume?: number;
  loop?: boolean;
}

export interface AudioMixerState {
  master: number;
  music: number;
  sfx: number;
  muted: boolean;
  toneAvailable: boolean;
}

type ToneRuntime = {
  start?: () => Promise<void>;
  now?: () => number;
  Part?: new (...args: any[]) => any;
  PolySynth?: new (...args: any[]) => any;
  Reverb?: new (...args: any[]) => any;
  Transport?: {
    bpm?: { value: number };
    loop?: boolean;
    loopEnd?: string;
    start?: () => void;
    stop?: () => void;
    cancel?: () => void;
  };
  Destination?: {
    volume?: { value: number };
    mute?: boolean;
  };
};

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function linearToDb(value: number): number {
  if (value <= 0.0001) return -60;
  return 20 * Math.log10(value);
}

export const EXAMPLE_AUDIO_TRACKS: MusicTrackDefinition[] = [
  {
    id: 'menu_theme',
    label: 'Ambient Drift',
    description: 'Slow floating ambient pads — relaxing and atmospheric.',
    loop: true,
    volume: 0.28,
    chiptune: true,
    toneSequence: {
      bpm: 48,
      loopEnd: '8m',
      reverb: 5.0,
      steps: [
        // Bar 0 — root chord (Fmaj7 spread)
        { time: '0:0:0', note: 'F2',  duration: '2m',  velocity: 0.35 },
        { time: '0:0:0', note: 'A3',  duration: '2m',  velocity: 0.28 },
        { time: '0:0:0', note: 'C4',  duration: '2m',  velocity: 0.22 },
        { time: '0:0:0', note: 'E4',  duration: '2m',  velocity: 0.18 },
        // Bar 2 — Am7
        { time: '2:0:0', note: 'A2',  duration: '2m',  velocity: 0.35 },
        { time: '2:0:0', note: 'C4',  duration: '2m',  velocity: 0.28 },
        { time: '2:0:0', note: 'E4',  duration: '2m',  velocity: 0.22 },
        { time: '2:0:0', note: 'G4',  duration: '2m',  velocity: 0.18 },
        // Bar 4 — Cmaj7
        { time: '4:0:0', note: 'C3',  duration: '2m',  velocity: 0.35 },
        { time: '4:0:0', note: 'E4',  duration: '2m',  velocity: 0.28 },
        { time: '4:0:0', note: 'G4',  duration: '2m',  velocity: 0.22 },
        { time: '4:0:0', note: 'B4',  duration: '2m',  velocity: 0.18 },
        // Bar 6 — G add9
        { time: '6:0:0', note: 'G2',  duration: '2m',  velocity: 0.35 },
        { time: '6:0:0', note: 'B3',  duration: '2m',  velocity: 0.28 },
        { time: '6:0:0', note: 'D4',  duration: '2m',  velocity: 0.22 },
        { time: '6:0:0', note: 'A4',  duration: '2m',  velocity: 0.18 },
      ],
    },
  },
  {
    id: 'quarry_combat',
    label: 'Quarry Pulse',
    description: 'Slow textural loop for in-game ambience.',
    loop: true,
    volume: 0.25,
    chiptune: true,
    toneSequence: {
      bpm: 56,
      loopEnd: '4m',
      reverb: 3.5,
      steps: [
        { time: '0:0:0', note: 'D2',  duration: '1m',  velocity: 0.30 },
        { time: '0:0:0', note: 'A3',  duration: '1m',  velocity: 0.22 },
        { time: '1:0:0', note: 'F3',  duration: '1m',  velocity: 0.26 },
        { time: '1:0:0', note: 'C4',  duration: '1m',  velocity: 0.20 },
        { time: '2:0:0', note: 'G2',  duration: '1m',  velocity: 0.30 },
        { time: '2:0:0', note: 'D4',  duration: '1m',  velocity: 0.22 },
        { time: '3:0:0', note: 'A2',  duration: '1m',  velocity: 0.26 },
        { time: '3:0:0', note: 'E4',  duration: '1m',  velocity: 0.20 },
      ],
    },
  },
];

export const EXAMPLE_AUDIO_TRIGGERS: AudioTriggerDefinition[] = [
  { id: 'ui_confirm', label: 'UI Confirm', category: 'ui', volume: 0.5 },
  { id: 'steam_hiss', label: 'Steam Hiss', category: 'ambient', volume: 0.35, loop: true },
  { id: 'pickup_ping', label: 'Pickup Ping', category: 'ui', volume: 0.45 },
];

export class GameAudioManager {
  private readonly audioEngine: AudioEngine;
  private readonly tone: ToneRuntime | null;
  private readonly tracks = new Map<string, MusicTrackDefinition>();
  private readonly triggers = new Map<string, AudioTriggerDefinition>();
  private readonly activeHandles = new Map<string, { stop: () => void }>();

  // Footstep tracking
  private readonly lastFootstepTime = new Map<string, number>();
  private readonly footstepInterval = 0.3; // seconds between footsteps

  private mixer: AudioMixerState = {
    master: 0.8,
    music: 0.55,
    sfx: 0.75,
    muted: false,
    toneAvailable: false,
  };

  private listenerCamera: THREE.Camera | null = null;
  private activeMusicId: string | null = null;
  private activeTonePart: any = null;
  private activeToneNodes: any[] = [];
  private activeChiptune: ChiptuneSequencer | null = null;
  private systemContext: SystemContext | null = null;
  private loadingScreenActive = false;
  private readonly loadingStateUnsub: () => void;

  constructor() {
    this.audioEngine = new AudioEngine();
    this.loadingStateUnsub = gameBus.on('AUDIO_LOADING_STATE', ({ loading }) => {
      this.loadingScreenActive = loading;
      if (loading) this.stopMusic();
    });
    this.tone = ((globalThis as any).Tone ?? null) as ToneRuntime | null;
    this.mixer.toneAvailable = !!this.tone;
    // Persisted mute state: a returning player's mute choice survives a reload.
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const raw = window.localStorage.getItem('nexus-audio-muted-v1');
        if (raw !== null) this.mixer.muted = raw === 'true';
      } catch {
        // Best effort only.
      }
    }
    this._applyMixerState();
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: this.activeMusicId ? 'active' : 'idle',
      active: this.activeMusicId !== null,
      metrics: {
        activeMusicId: this.activeMusicId,
        trackCount: this.tracks.size,
        triggerCount: this.triggers.size,
        activeHandleCount: this.activeHandles.size,
        toneAvailable: this.mixer.toneAvailable,
        hasSystemContext: this.systemContext !== null,
      },
      mixer: this.getMixerState(),
      voice: this.audioEngine.getVoiceStats(),
    };
  }

  hasToneJs(): boolean {
    return !!this.tone;
  }

  registerTrack(track: MusicTrackDefinition): void {
    this.tracks.set(track.id, track);
    if (track.soundKey && track.soundUrl) {
      void this.audioEngine.preload({ [track.soundKey]: track.soundUrl });
    }
  }

  registerSynthesizedTrack(trackId: string, volume = 0.25): void {
    if (this.tracks.has(trackId)) return;
    this.registerTrack({
      id: trackId,
      label: 'Server Music',
      description: 'Procedural synthesized music loop.',
      loop: true,
      volume: clamp01(volume),
      chiptune: true,
    });
  }

  registerTrigger(trigger: AudioTriggerDefinition): void {
    this.triggers.set(trigger.id, trigger);
    if (trigger.soundKey && trigger.soundUrl) {
      void this.audioEngine.preload({ [trigger.soundKey]: trigger.soundUrl });
    }
  }

  registerDefaults(): void {
    for (const track of EXAMPLE_AUDIO_TRACKS) this.registerTrack(track);
    for (const trigger of EXAMPLE_AUDIO_TRIGGERS) this.registerTrigger(trigger);
  }

  getTrack(trackId: string): MusicTrackDefinition | null {
    return this.tracks.get(trackId) ?? null;
  }

  getTrackDefinitions(): MusicTrackDefinition[] {
    return Array.from(this.tracks.values());
  }

  getActiveMusicId(): string | null {
    return this.activeMusicId;
  }

  attachCamera(camera: THREE.Camera | null): void {
    this.listenerCamera = camera;
  }

  // Synthesized ambient drone handles (used when Tone.js is unavailable)
  private ambientDroneNodes: { id: string; stop: () => void }[] = [];

  playMusic(trackId: string, requestedVolume?: number): void {
    if (this.loadingScreenActive) return;
    const track = this.tracks.get(trackId);
    if (!track) return;

    this.stopMusic();
    this.activeMusicId = trackId;
    gameBus.emit('stateMutation', {
      source: 'gameAudioManager',
      path: 'audio.music',
      changedCount: 1,
    });

    if (track.chiptune) {
      const voice = this.audioEngine.startMusicSynth(
        clamp01(requestedVolume ?? track.volume ?? 0.25),
      );
      if (!voice) {
        this.activeMusicId = null;
        getEngineLogger().warn('GameAudioManager', `Music voice budget refused chiptune track "${trackId}"`);
        return;
      }
      this.activeHandles.set(voice.handle.id, voice.handle);
      this.activeChiptune = new ChiptuneSequencer(voice);
      this.activeChiptune.update();
      return;
    }

    if (this.tone && track.toneSequence) {
      void this._playToneTrack(track);
      return;
    }

    if (track.soundKey) {
      const handle = this.audioEngine.play(track.soundKey, {
        category: 'music',
        loop: track.loop ?? true,
        volume: clamp01(requestedVolume ?? track.volume ?? 0.4),
      });
      if (handle) {
        this.activeHandles.set(handle.id, handle);
      }
      return;
    }
    this._startAmbientDrone(track.volume ?? 0.25);
  }

  stopMusic(): void {
    this.activeChiptune?.stop();
    this.activeChiptune = null;
    for (const [id, handle] of [...this.activeHandles.entries()]) {
      handle.stop();
      this.activeHandles.delete(id);
    }
    this.activeMusicId = null;
    gameBus.emit('stateMutation', {
      source: 'gameAudioManager',
      path: 'audio.music',
      changedCount: 1,
    });

    if (this.tone?.Transport) {
      this.tone.Transport.stop?.();
      this.tone.Transport.cancel?.();
    }
    this.activeTonePart?.dispose?.();
    this.activeTonePart = null;
    for (const node of this.activeToneNodes) {
      node.dispose?.();
    }
    this.activeToneNodes = [];
    this._stopAmbientDrone();
  }

  playTrigger(triggerId: string, position?: { x: number; y: number; z: number }): string | null {
    const trigger = this.triggers.get(triggerId);
    if (!trigger) return null;
    if (!trigger.soundKey) {
      return this.playSyntheticTrigger(triggerId, trigger, position);
    }
    const handle = position
      ? this.audioEngine.playAt(trigger.soundKey, position, {
          category: trigger.category ?? 'ambient',
          volume: trigger.volume ?? 0.5,
          loop: trigger.loop ?? false,
        })
      : this.audioEngine.play(trigger.soundKey, {
          category: trigger.category ?? 'ui',
          volume: trigger.volume ?? 0.5,
          loop: trigger.loop ?? false,
        });

    if (!handle) return null;
    this.activeHandles.set(handle.id, handle);
    return handle.id;
  }

  private playSyntheticTrigger(
    triggerId: string,
    trigger: AudioTriggerDefinition,
    position?: { x: number; y: number; z: number },
  ): string | null {
    if ((trigger.category ?? 'ui') !== 'ui') {
      return null;
    }

    const listenerPosition = this.listenerCamera
      ? {
          x: this.listenerCamera.position.x,
          y: this.listenerCamera.position.y,
          z: this.listenerCamera.position.z,
        }
      : { x: 0, y: 0, z: 0 };
    const tonePosition = position ?? listenerPosition;
    const frequency = triggerId === 'ui_confirm' ? 880 : 1320;
    const handle = this.audioEngine.playToneAt(frequency, tonePosition, {
      category: 'ui',
      durationMs: triggerId === 'ui_confirm' ? 90 : 60,
      volume: trigger.volume ?? 0.2,
      waveform: triggerId === 'ui_confirm' ? 'triangle' : 'sine',
      maxDist: 1000,
    });
    if (!handle) {
      return null;
    }
    this.activeHandles.set(handle.id, handle);
    return handle.id;
  }

  /**
   * Play a synthetic footstep sound at the given position.
   * Uses tone generation for a simple thud/click sound.
   */
  playFootstep(position: { x: number; y: number; z: number }, entityId?: string): string | null {
    // Generate a simple footstep sound: short low-frequency tone with slight randomization
    const frequency = 80 + Engine.random.next() * 40; // 80-120 Hz for a thud
    const handle = this.audioEngine.playToneAt(frequency, position, {
      category: 'footstep',
      volume: 0.4 + Engine.random.next() * 0.2, // 0.4-0.6
      durationMs: 150 + Engine.random.next() * 100, // 150-250ms
      pitch: 0.8 + Engine.random.next() * 0.4, // slight pitch variation
      entityId,
    });
    if (!handle) return null;
    this.activeHandles.set(handle.id, handle);
    return handle.id;
  }

  /**
   * Play a synthetic enemy growl or attack sound.
   */
  playEnemySound(soundType: 'growl' | 'attack' | 'death', position: { x: number; y: number; z: number }, entityId?: string): string | null {
    let frequency: number;
    let duration: number;
    let volume: number;

    switch (soundType) {
      case 'growl':
        frequency = 100 + Engine.random.next() * 50; // low growl
        duration = 500 + Engine.random.next() * 500;
        volume = 0.6;
        break;
      case 'attack':
        frequency = 200 + Engine.random.next() * 100; // higher pitched attack
        duration = 200 + Engine.random.next() * 200;
        volume = 0.8;
        break;
      case 'death':
        frequency = 150 + Engine.random.next() * 50; // medium death groan
        duration = 800 + Engine.random.next() * 400;
        volume = 0.7;
        break;
    }

    const handle = this.audioEngine.playToneAt(frequency, position, {
      category: 'enemy',
      volume,
      durationMs: duration,
      entityId,
    });
    if (!handle) return null;
    this.activeHandles.set(handle.id, handle);
    return handle.id;
  }

  stopHandle(handleId: string): void {
    const handle = this.activeHandles.get(handleId);
    if (!handle) return;
    handle.stop();
    this.activeHandles.delete(handleId);
  }

  toggleMute(): void {
    this.mixer.muted = !this.mixer.muted;
    this._persistMuted();
    this._applyMixerState();
  }

  setMuted(value: boolean): void {
    this.mixer.muted = value;
    this._persistMuted();
    this._applyMixerState();
  }

  private _persistMuted(): void {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      window.localStorage.setItem('nexus-audio-muted-v1', String(this.mixer.muted));
    } catch {
      // Best effort only.
    }
  }

  setChannelVolume(channel: AudioChannel, value: number): void {
    this.mixer[channel] = clamp01(value);
    this._applyMixerState();
    gameBus.emit('stateMutation', {
      source: 'gameAudioManager',
      path: `audio.${channel}`,
      changedCount: 1,
    });
  }

  adjustChannelVolume(channel: AudioChannel, delta: number): void {
    this.setChannelVolume(channel, this.mixer[channel] + delta);
  }

  getMixerState(): AudioMixerState {
    return { ...this.mixer };
  }

  update(_dt: number, entityPositions?: Map<string, { x: number; y: number; z: number }>): void {
    this.activeChiptune?.update();
    if (this.listenerCamera instanceof THREE.PerspectiveCamera) {
      this.audioEngine.setListenerPosition(this.listenerCamera.position, this.listenerCamera.rotation);
    }
    this.audioEngine.update(entityPositions);

    // Handle footstep sounds
    this.updateFootsteps(_dt, entityPositions);
  }

  private updateFootsteps(dt: number, entityPositions?: Map<string, { x: number; y: number; z: number }>): void {
    if (!entityPositions || !FeatureManager.isEnabled('audio')) return;

    const now = performance.now() / 1000; // seconds

    for (const [entityId, position] of entityPositions) {
      const lastTime = this.lastFootstepTime.get(entityId) ?? 0;
      if (now - lastTime >= this.footstepInterval) {
        // Check if entity is moving (simple distance check from last position)
        // For now, assume all entities make footsteps when position updates
        // In a real implementation, you'd check velocity or movement state
        this.playFootstep(position, entityId);
        this.lastFootstepTime.set(entityId, now);
      }
    }
  }

  dispose(): void {
    this.loadingStateUnsub();
    this.stopMusic();
    this.audioEngine.destroy();
  }

  private async _playToneTrack(track: MusicTrackDefinition): Promise<void> {
    if (!this.tone || !track.toneSequence) return;

    await this.tone.start?.();
    if (this.loadingScreenActive || this.activeMusicId !== track.id) return;
    this.tone.Transport?.cancel?.();
    if (this.tone.Transport?.bpm) {
      this.tone.Transport.bpm.value = track.toneSequence.bpm ?? 48;
    }
    if (this.tone.Transport) {
      this.tone.Transport.loop = track.loop ?? true;
      this.tone.Transport.loopEnd = track.toneSequence.loopEnd ?? '8m';
    }

    // Use a soft sine-wave PolySynth for ambient pads
    const synthOptions = {
      oscillator: { type: 'sine' },
      envelope: {
        attack: 2.5,
        decay: 1.0,
        sustain: 0.85,
        release: 5.0,
      },
    };
    const synth = this.tone.PolySynth ? new this.tone.PolySynth(undefined, synthOptions).toDestination() : null;
    let reverb: any = null;
    if (this.tone.Reverb && synth) {
      reverb = new this.tone.Reverb(track.toneSequence.reverb ?? 5.0).toDestination();
      if (typeof reverb.generate === 'function') {
        await reverb.generate();
      }
      if (typeof synth.connect === 'function') {
        synth.connect(reverb);
      }
    }

    if (this.tone.Part && synth) {
      this.activeTonePart = new this.tone.Part((time: unknown, event: ToneSequenceStep) => {
        synth.triggerAttackRelease(event.note, event.duration, time, event.velocity ?? 0.3);
      }, track.toneSequence.steps.map((step) => [step.time, step])).start(0);
    }

    this.activeToneNodes = [synth, reverb].filter(Boolean);
    this._applyMixerState();
    this.tone.Transport?.start?.();
  }

  /**
   * Synthesize a soft ambient drone directly through the AudioEngine.
   * Layered detuned sine oscillators — produces a relaxing, gently evolving pad
   * without any external library, routed through the `ambient` category so it
   * participates in voice budgeting and mixing.
   */
  private _startAmbientDrone(targetVolume: number): void {
    const baseFreqs = [87.31, 110.00, 130.81, 164.81]; // F2, A2, C3, E3
    const master = this.mixer.muted ? 0 : this.mixer.master * this.mixer.music;
    const volume = clamp01(targetVolume * master);

    for (let i = 0; i < baseFreqs.length; i += 1) {
      const baseF = baseFreqs[i];
      for (const detune of [-3, +3]) {
        const handle = this.audioEngine.playToneAt(baseF * Math.pow(2, detune / 1200), { x: 0, y: 0, z: 0 }, {
          category: 'ambient',
          loop: true,
          volume: 0.09 - i * 0.015,
          waveform: 'sine',
          maxDist: 999,
          pitchJitter: 0,
        });
        if (handle) {
          this.ambientDroneNodes.push({ id: handle.id, stop: () => handle.stop() });
        }
      }
    }

    this._applyMixerState();
  }

  private _stopAmbientDrone(): void {
    for (const { stop } of this.ambientDroneNodes) {
      stop();
    }
    this.ambientDroneNodes = [];
  }

  playWind(position: { x: number; y: number; z: number }, intensity = 0.5): string | null {
    const handle = this.audioEngine.playWind(position, { intensity });
    if (!handle) return null;
    this.activeHandles.set(handle.id, handle);
    return handle.id;
  }

  playLightning(position: { x: number; y: number; z: number }, intensity = 0.7): string | null {
    const handle = this.audioEngine.playLightning(position, { intensity });
    if (!handle) return null;
    this.activeHandles.set(handle.id, handle);
    return handle.id;
  }

  private _applyMixerState(): void {
    const master = this.mixer.muted ? 0 : this.mixer.master;
    this.audioEngine.setMasterVolume(master);
    this.audioEngine.setCategoryVolume('music', master * this.mixer.music);
    this.audioEngine.setCategoryVolume('ui', master * this.mixer.sfx);
    this.audioEngine.setCategoryVolume('weapon', master * this.mixer.sfx);
    this.audioEngine.setCategoryVolume('ambient', master * this.mixer.sfx);
    this.audioEngine.setCategoryVolume('enemy', master * this.mixer.sfx);
    this.audioEngine.setCategoryVolume('footstep', master * this.mixer.sfx);

    if (this.tone?.Destination) {
      if (typeof this.tone.Destination.mute === 'boolean') {
        this.tone.Destination.mute = this.mixer.muted;
      }
      if (this.tone.Destination.volume) {
        this.tone.Destination.volume.value = linearToDb(master * this.mixer.music);
      }
    }
  }
}