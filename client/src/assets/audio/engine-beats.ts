/**
 * engine-beats.ts — industrieller Treibbeat für den Engine-Modus.
 *
 * 120 BPM, Kick auf 1, Snare auf 2+4, Hi-Hat 8tel, Bass auf der 1,
 * Synth-Stabs auf den Offbeats. Läuft über AudioEngine.playAt mit den
 * in client/src/assets/audio/ liegenden WAV-Samples.
 *
 * Usage:
 *   const beats = new EngineBeats(audioEngine);
 *   beats.preload();          // einmalig vor dem ersten start()
 *   beats.start({ x: 0, y: 0, z: 0 });  // world position für 3D-Panning
 *   beats.stop();
 */
import { AudioEngine, SoundCategory } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';

const ENGINE_BPM = 120;
const MS_PER_BEAT = (60 / ENGINE_BPM) * 1000;

const SOUND_KEYS = {
  kick: 'engine_kick',
  snare: 'engine_snare',
  hihat: 'engine_hihat',
  bass: 'engine_bass',
  synthC: 'engine_synth_c3',
  synthE: 'engine_synth_e3',
  synthG: 'engine_synth_g3',
  synthB: 'engine_synth_b3',
} as const;

const PRELOAD_MANIFEST: Record<string, string> = {
  [SOUND_KEYS.kick]: '/assets/audio/engine_kick.wav',
  [SOUND_KEYS.snare]: '/assets/audio/engine_snare.wav',
  [SOUND_KEYS.hihat]: '/assets/audio/engine_hihat.wav',
  [SOUND_KEYS.bass]: '/assets/audio/engine_bass.wav',
  [SOUND_KEYS.synthC]: '/assets/audio/engine_synth_c3.wav',
  [SOUND_KEYS.synthE]: '/assets/audio/engine_synth_e3.wav',
  [SOUND_KEYS.synthG]: '/assets/audio/engine_synth_g3.wav',
  [SOUND_KEYS.synthB]: '/assets/audio/engine_synth_b3.wav',
};

export interface BeatPosition {
  x: number;
  y: number;
  z: number;
}

export class EngineBeats {
  private readonly audio: AudioEngine;
  private position: BeatPosition;
  private running = false;
  private startTime = 0;
  private rafId: number | null = null;

  private readonly volume = {
    kick: 0.9,
    snare: 0.7,
    hihat: 0.45,
    bass: 0.65,
    synth: 0.3,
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

    // 1-bar loop (4 beats) — kick on 1, snare on 2+4
    const barPos = beat % 4;

    if (barPos === 0 && subBeat === 0) {
      this.audio.playAt(SOUND_KEYS.kick, this.position, {
        category: 'music',
        volume: this.volume.kick,
      });
    }

    if ((barPos === 2 || barPos === 0) && subBeat === 0 && barPos !== 0) {
      // snare on beats 2 and 4 (barPos 2 and next cycle barPos 0 handled above as kick)
      if (barPos === 2) {
        this.audio.playAt(SOUND_KEYS.snare, this.position, {
          category: 'music',
          volume: this.volume.snare,
        });
      }
    }

    // hi-hat every 8th note (every subBeat)
    if (subBeat % 1 === 0) {
      this.audio.playAt(SOUND_KEYS.hihat, this.position, {
        category: 'music',
        volume: this.volume.hihat,
      });
    }

    // bass on beat 1 and 3
    if ((barPos === 0 || barPos === 2) && subBeat === 0) {
      if (barPos === 2) {
        this.audio.playAt(SOUND_KEYS.bass, this.position, {
          category: 'music',
          volume: this.volume.bass,
        });
      }
    }

    // synth stabs on offbeats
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

    // Schedule next tick — aim for ~30Hz tick rate, tight enough for 16th notes
    this.rafId = requestAnimationFrame(() => this._tick());
  }
}
