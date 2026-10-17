/**
 * aurelia-beats.ts — mystischer, atmosphärischer Beat für den Aurelia-Modus.
 *
 * 90 BPM, entspannter als der Engine-Beat. Kick auf 1, Snare auf 3 (nicht 2+4,
 * dafür mehr Raum), Hi-Hat gepunktete 8tel, Bass auf 1+3, Synth-Pads mit
 * detunten Quinten für den ätherischen Aurelia-Sound.
 *
 * Usage:
 *   const beats = new AureliaBeats(audioEngine);
 *   beats.preload();
 *   beats.start({ x: 0, y: 0, z: 0 });
 *   beats.stop();
 */
import { AudioEngine } from '@engine/2-systems/gameplay/systems/audio/AudioEngine';

const AURELIA_BPM = 90;
const MS_PER_BEAT = (60 / AURELIA_BPM) * 1000;

const SOUND_KEYS = {
  kick: 'aurelia_kick',
  snare: 'aurelia_snare',
  hihat: 'aurelia_hihat',
  bass: 'aurelia_bass',
  synthC: 'aurelia_synth_c3',
  synthE: 'aurelia_synth_e3',
  synthG: 'aurelia_synth_g3',
  synthB: 'aurelia_synth_b3',
} as const;

const PRELOAD_MANIFEST: Record<string, string> = {
  [SOUND_KEYS.kick]: '/assets/audio/aurelia_kick.wav',
  [SOUND_KEYS.snare]: '/assets/audio/aurelia_snare.wav',
  [SOUND_KEYS.hihat]: '/assets/audio/aurelia_hihat.wav',
  [SOUND_KEYS.bass]: '/assets/audio/aurelia_bass.wav',
  [SOUND_KEYS.synthC]: '/assets/audio/aurelia_synth_c3.wav',
  [SOUND_KEYS.synthE]: '/assets/audio/aurelia_synth_e3.wav',
  [SOUND_KEYS.synthG]: '/assets/audio/aurelia_synth_g3.wav',
  [SOUND_KEYS.synthB]: '/assets/audio/aurelia_synth_b3.wav',
};

export interface BeatPosition {
  x: number;
  y: number;
  z: number;
}

export class AureliaBeats {
  private readonly audio: AudioEngine;
  private position: BeatPosition;
  private running = false;
  private startTime = 0;
  private rafId: number | null = null;

  private readonly volume = {
    kick: 0.7,
    snare: 0.55,
    hihat: 0.35,
    bass: 0.5,
    synth: 0.22,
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

    // 2-bar loop (8 beats) — kick on 1 of each bar, snare on 3 and 7
    const barPos = beat % 8;

    if (barPos === 0 && subBeat === 0) {
      this.audio.playAt(SOUND_KEYS.kick, this.position, {
        category: 'music',
        volume: this.volume.kick,
      });
    }

    if ((barPos === 4) && subBeat === 0) {
      this.audio.playAt(SOUND_KEYS.kick, this.position, {
        category: 'music',
        volume: this.volume.kick * 0.85,
      });
    }

    // snare on beats 3 and 7 (barPos 2 and 6)
    if ((barPos === 2 || barPos === 6) && subBeat === 0) {
      this.audio.playAt(SOUND_KEYS.snare, this.position, {
        category: 'music',
        volume: this.volume.snare,
      });
    }

    // hi-hat on every 8th note, accented on the beat
    this.audio.playAt(SOUND_KEYS.hihat, this.position, {
      category: 'music',
      volume: subBeat === 0 ? this.volume.hihat * 1.2 : this.volume.hihat * 0.6,
    });

    // bass on beats 1 and 3 of each bar (barPos 0, 2, 4, 6)
    if ((barPos === 0 || barPos === 2 || barPos === 4 || barPos === 6) && subBeat === 0) {
      this.audio.playAt(SOUND_KEYS.bass, this.position, {
        category: 'music',
        volume: barPos === 0 || barPos === 4 ? this.volume.bass : this.volume.bass * 0.8,
      });
    }

    // synth pads on offbeats, evolving chord
    if (subBeat === 1) {
      const synthKey = barPos === 0 || barPos === 4 ? SOUND_KEYS.synthC
        : barPos === 2 || barPos === 6 ? SOUND_KEYS.synthE
        : barPos === 1 || barPos === 5 ? SOUND_KEYS.synthG
        : SOUND_KEYS.synthB;
      this.audio.playAt(synthKey, this.position, {
        category: 'music',
        volume: this.volume.synth,
      });
    }

    this.rafId = requestAnimationFrame(() => this._tick());
  }
}
