/**
 * ProceduralSoundSynth — zero-asset sound effects synthesized entirely with
 * Web Audio API OscillatorNodes and generated noise buffers. No MP3/WAV
 * assets are downloaded or decoded.
 *
 * Every voice routes through the SFX bus of the supplied AudioBusManager and
 * self-destructs (disconnects) when its envelope finishes, so nothing leaks.
 * Sound is silent until the SafeAudioContext gesture gate opens the context;
 * nodes are created eagerly so playback is sample-accurate the moment the
 * context is running.
 *
 * Zero dependencies beyond the browser's Web Audio API.
 */

import { SafeAudioContext } from './SafeAudioContext';
import { AudioBusManager } from './AudioBusManager';

export type FootstepSurface = 'grass' | 'stone' | 'wood';

export interface SynthOptions {
  volume?: number; // 0..1, defaults to the constructor default
}

interface SurfaceProfile {
  cutoff: number;   // noise lowpass cutoff in Hz
  pitch: number;    // base pitch multiplier
  duration: number; // noise burst in seconds
}

const SURFACE_PROFILES: Record<FootstepSurface, SurfaceProfile> = {
  grass: { cutoff: 2200, pitch: 0.95, duration: 0.07 },
  stone: { cutoff: 7000, pitch: 1.00, duration: 0.05 },
  wood:  { cutoff: 3400, pitch: 1.05, duration: 0.06 },
};

/** C6, E6, G6, C7 — the classic coin/loot arpeggio. */
const CHIME_NOTES = [1046.50, 1318.51, 1567.98, 2093.00];

export class ProceduralSoundSynth {
  private readonly context: AudioContext;
  private readonly sfx: GainNode;
  private readonly defaultVolume: number;
  private seed = 0x243F6A88;
  private noiseBuffer: AudioBuffer | null = null;

  constructor(
    audio: SafeAudioContext,
    bus: AudioBusManager,
    options: SynthOptions = {}
  ) {
    this.context = audio.getContext();
    this.sfx = bus.getSfxGain();
    this.defaultVolume = Math.max(0, Math.min(1, options.volume ?? 0.5));
  }

  /**
   * Fast exponential frequency sweep down — sawtooth synth starting near 1.2 kHz
   * and dropping to roughly 100 Hz over ~100 ms. Laser / blaster shot.
   */
  playLaserShot(options: SynthOptions = {}): void {
    if (this.context.state === 'closed') return;
    const now = this.context.currentTime;
    const volume = this.resolveVolume(options);
    const duration = Math.max(0.06, Math.min(1, (options as { durationMs?: number }).durationMs ?? 100) / 1000);

    const osc = this.context.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(1200, now);
    osc.frequency.exponentialRampToValueAtTime(100, now + duration);

    const gain = this.context.createGain();
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.00001, now + duration + 0.02);

    osc.connect(gain);
    gain.connect(this.sfx);

    const stopAt = now + duration + 0.05;
    osc.start(now);
    osc.stop(stopAt);
    osc.onended = (): void => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {}
    };
  }

  /**
   * Filtered white-noise burst plus a low-frequency sine thump (~110 Hz). Melee
   * weapon impact.
   */
  playMeleeHit(options: SynthOptions = {}): void {
    if (this.context.state === 'closed') return;
    const now = this.context.currentTime;
    const volume = this.resolveVolume(options);

    // Filtered noise burst.
    const noise = this.context.createBufferSource();
    noise.buffer = this.getNoiseBuffer();
    const filter = this.context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 900;
    filter.Q.value = 1;
    const env = this.context.createGain();
    env.gain.setValueAtTime(volume, now);
    env.gain.exponentialRampToValueAtTime(0.00001, now + 0.14);

    noise.connect(filter);
    filter.connect(env);
    env.connect(this.sfx);
    noise.start(now);
    noise.stop(now + 0.15);
    noise.onended = (): void => {
      try {
        noise.disconnect();
        filter.disconnect();
        env.disconnect();
      } catch {}
    };

    // Low-frequency body thump.
    const thump = this.context.createOscillator();
    thump.type = 'sine';
    thump.frequency.value = 110;
    const thumpEnv = this.context.createGain();
    thumpEnv.gain.setValueAtTime(volume * 0.5, now);
    thumpEnv.gain.exponentialRampToValueAtTime(0.00001, now + 0.35);

    thump.connect(thumpEnv);
    thumpEnv.connect(this.sfx);
    thump.start(now);
    thump.stop(now + 0.4);
    thump.onended = (): void => {
      try {
        thump.disconnect();
        thumpEnv.disconnect();
      } catch {}
    };
  }

  /**
   * High-pitched sine arpeggio (C6 E6 G6 C7). Coin / loot pickup.
   */
  playLootChime(options: SynthOptions = {}): void {
    if (this.context.state === 'closed') return;
    const now = this.context.currentTime;
    const volume = this.resolveVolume(options);
    const step = 0.055;

    for (let i = 0; i < CHIME_NOTES.length; i++) {
      const start = now + i * step;
      const osc = this.context.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = CHIME_NOTES[i];

      const env = this.context.createGain();
      env.gain.setValueAtTime(volume, start);
      env.gain.exponentialRampToValueAtTime(0.00001, start + 0.32);

      osc.connect(env);
      env.connect(this.sfx);
      osc.start(start);
      osc.stop(start + 0.4);
      osc.onended = (): void => {
        try {
          osc.disconnect();
          env.disconnect();
        } catch {}
      };
    }
  }

  /**
   * Surface-dependent noise impulse plus pitch variation.
   *   'grass'  — soft, dark thud
   *   'stone'  — bright, sharp click
   *   'wood'   — mid-range knock
   */
  playFootstep(surfaceType: FootstepSurface, options: SynthOptions = {}): void {
    if (this.context.state === 'closed') return;
    const now = this.context.currentTime;
    const volume = this.resolveVolume(options);
    const profile = SURFACE_PROFILES[surfaceType];
    const pitch = profile.pitch + (this.random() - 0.5) * 0.12;
    const cutoff = Math.max(200, Math.min(12000, profile.cutoff * pitch));

    const noise = this.context.createBufferSource();
    noise.buffer = this.getNoiseBuffer();
    const filter = this.context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    filter.Q.value = 1;
    const env = this.context.createGain();
    env.gain.setValueAtTime(volume, now);
    env.gain.exponentialRampToValueAtTime(0.00001, now + profile.duration + 0.03);

    noise.connect(filter);
    filter.connect(env);
    env.connect(this.sfx);
    noise.start(now);
    noise.stop(now + profile.duration + 0.05);
    noise.onended = (): void => {
      try {
        noise.disconnect();
        filter.disconnect();
        env.disconnect();
      } catch {}
    };
  }

  /** Deterministic PRNG (mulberry32) so the same steps sound identical across replays. */
  private random(): number {
    this.seed |= 0;
    this.seed = (this.seed + 0x6D2B79F5) | 0;
    let t = Math.imul(this.seed ^ (this.seed >>> 15), 1 | this.seed);
    t = Math.imul(t ^ (t >>> 11), t);
    t = Math.imul(t ^ (t >>> 7), t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Cached mono white-noise buffer, 2 seconds at the context sample rate. */
  private getNoiseBuffer(): AudioBuffer {
    if (this.noiseBuffer) return this.noiseBuffer;
    const sampleRate = this.context.sampleRate;
    const length = sampleRate * 2;
    const buffer = this.context.createBuffer(1, length, sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      channel[i] = this.random() * 2 - 1;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  private resolveVolume(options: SynthOptions): number {
    const value = options.volume ?? this.defaultVolume;
    return Math.max(0, Math.min(1, value));
  }
}
