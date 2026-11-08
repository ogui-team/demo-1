/**
 * cheetahmen-beats.ts — upbeat action-platformer music for the cheetahmen
 * minigame. 140 BPM, kick on 1, snare on 2+4, hi-hat 8ths, bass on 1+3,
 * synth stabs on offbeats. Drives the cheetahman combat loop with energy.
 *
 * Usage:
 *   const beats = new CheetahmenBeats(audioEngine);
 *   await beats.preload();
 *   beats.start({ x: 0, y: 0, z: 0 });
 *   beats.stop();
 */

import { AudioEngine, SoundCategory } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';

const CHEETAHMEN_BPM = 140;
const MS_PER_BEAT = (60 / CHEETAHMEN_BPM) * 1000;

const SOUND_KEYS = {
  kick:   'cheetah_kick',
  snare:  'cheetah_snare',
  hihat:  'cheetah_hihat',
  bass:   'cheetah_bass',
  synthC: 'cheetah_synth_C3',
  synthE: 'cheetah_synth_E3',
  synthG: 'cheetah_synth_G3',
  synthB: 'cheetah_synth_B3',
} as const;

const PRELOAD_MANIFEST: Record<string, string> = {
  [SOUND_KEYS.kick]:   '/assets/audio/cheetah_kick.wav',
  [SOUND_KEYS.snare]:  '/assets/audio/cheetah_snare.wav',
  [SOUND_KEYS.hihat]:  '/assets/audio/cheetah_hihat.wav',
  [SOUND_KEYS.bass]:   '/assets/audio/cheetah_bass.wav',
  [SOUND_KEYS.synthC]: '/assets/audio/cheetah_synth_C3.wav',
  [SOUND_KEYS.synthE]: '/assets/audio/cheetah_synth_E3.wav',
  [SOUND_KEYS.synthG]: '/assets/audio/cheetah_synth_G3.wav',
  [SOUND_KEYS.synthB]: '/assets/audio/cheetah_synth_B3.wav',
};

export interface BeatPosition {
  x: number;
  y: number;
  z: number;
}

export class CheetahmenBeats {
  private readonly audio: AudioEngine;
  private position: BeatPosition;
  private running = false;
  private startTime = 0;
  private rafId: number | null = null;

  private readonly volume = {
    kick:   0.85,
    snare:  0.7,
    hihat:  0.4,
    bass:   0.6,
    synth:  0.3,
  };

  constructor(audio: AudioEngine, position: BeatPosition = { x: 0, y: 0, z: 0 }) {
    this.audio = audio;
    this.position = position;
  }

  preload(): Promise<void> {
    return this.audio.preload(PRELOAD_MANIFEST);
  }

  setPosition(pos: BeatPosition): void {
    this.position = pos;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.startTime = performance.now();
    this._tick();
  }

  stop(): void {
    this.running = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  private _tick(): void {
    if (!this.running) return;

    const now = performance.now();
    const elapsedMs = now - this.startTime;
    const beat = Math.floor(elapsedMs / MS_PER_BEAT);
    const subBeat = Math.floor((elapsedMs % MS_PER_BEAT) / (MS_PER_BEAT / 2));

    const barPos = beat % 4;

    // Kick on beat 1
    if (barPos === 0 && subBeat === 0) {
      this.audio.playAt(SOUND_KEYS.kick, this.position, {
        category: 'music',
        volume: this.volume.kick,
      });
    }

    // Snare on beats 2 and 4 (barPos 2 and next cycle barPos 0 handled as kick)
    if (barPos === 2 && subBeat === 0) {
      this.audio.playAt(SOUND_KEYS.snare, this.position, {
        category: 'music',
        volume: this.volume.snare,
      });
    }

    // Hi-hat every 8th note
    if (subBeat % 1 === 0) {
      this.audio.playAt(SOUND_KEYS.hihat, this.position, {
        category: 'music',
        volume: subBeat === 0 ? this.volume.hihat * 1.2 : this.volume.hihat,
      });
    }

    // Bass on beats 1 and 3
    if ((barPos === 0 || barPos === 2) && subBeat === 0 && barPos !== 0) {
      this.audio.playAt(SOUND_KEYS.bass, this.position, {
        category: 'music',
        volume: this.volume.bass,
      });
    }

    // Synth stabs on offbeats
    if (subBeat === 1) {
      const synthKey = barPos === 0 ? SOUND_KEYS.synthC
        : barPos === 1 ? SOUND_KEYS.synthE
        : barPos === 2 ? SOUND_KEYS.synthG
        : SOUND_KEYS.synthB;
      this.audio.playAt(synthKey, this.position, {
        category: 'music',
        volume: this.volume.synth,
      });
    }

    this.rafId = requestAnimationFrame(() => this._tick());
  }
}
