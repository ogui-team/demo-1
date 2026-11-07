/**
 * PseudoVoiceSynth — formant speech synthesizer for NPC dialog babble.
 *
 * Simlish / Animal Crossing-style vocalisation: a glottal impulse train
 * (sawtooth excitation) drives two or three parallel bandpass filters at
 * formant frequencies, with formants and pitch jittered over time so each
 * utterance is unique but consistent.
 *
 * Graph: impulseTrain -> gain -> [bandpass(f1), bandpass(f2), bandpass(f3)] ->
 * outputGain -> bus. Filters are summed in parallel.
 *
 * Zero assets, zero external dependencies.
 */

import { SafeAudioContext } from './SafeAudioContext';
import { AudioBusManager } from './AudioBusManager';

export interface VoiceSettings {
  /** Fundamental pitch in Hz. Default ~130 (adult-ish). */
  pitch?: number;
  /** How much pitch wobbles (± fraction). Default 0.08. */
  pitchWobble?: number;
  /** Overall volume 0..1. Default 0.18. */
  volume?: number;
  /** Formant frequencies in Hz. Defaults to a neutral vowel-ish triple. */
  formants?: [number, number, number];
  /** Filter Q for each formant. Default 3.5. */
  q?: number;
}

export interface BabbleOptions {
  /** How long the voice babbles in ms. Default 1200. */
  durationMs?: number;
  /** How often a new formant target is chosen, in ms. Default 180. */
  phraseMs?: number;
}

const DEFAULT_FORMANTS: [number, number, number] = [650, 1250, 2600];

export class PseudoVoiceSynth {
  private readonly context: AudioContext;
  private readonly bus: GainNode;
  private readonly settings: Required<VoiceSettings>;

  private excitation: OscillatorNode | null = null;
  private excitationGain: GainNode | null = null;
  private filters: BiquadFilterNode[] = [];
  private outputGain: GainNode | null = null;

  private rng = 0x243F6A88;
  private phraseTargets: [number, number, number] = DEFAULT_FORMANTS;
  private phraseTimer = 0;

  constructor(audio: SafeAudioContext, busManager: AudioBusManager, settings: VoiceSettings = {}) {
    this.context = audio.getContext();
    this.bus = busManager.getSfxGain();

    this.settings = {
      pitch: settings.pitch ?? 130,
      pitchWobble: settings.pitchWobble ?? 0.08,
      volume: Math.max(0, Math.min(1, settings.volume ?? 0.18)),
      formants: settings.formants ?? DEFAULT_FORMANTS,
      q: settings.q ?? 3.5,
    };
  }

  /**
   * Start continuous babble. Returns a stop() handle. While active the
   * formants and pitch drift randomly every phrase interval so the output
   * reads as procedural speech rather than a steady drone.
   */
  babble(options: BabbleOptions = {}): () => void {
    const opts: BabbleOptions = (options as BabbleOptions) ?? {};
    const duration = Math.max(200, Math.min(10000, opts.durationMs ?? 1200)) / 1000;
    const phraseInterval = Math.max(80, Math.min(2000, opts.phraseMs ?? 180)) / 1000;

    if (this.context.state === 'closed') return () => {};

    const now = this.context.currentTime;

    // Glottal excitation: sawtooth at fundamental pitch.
    const excitation = this.context.createOscillator();
    excitation.type = 'sawtooth';
    excitation.frequency.setValueAtTime(this.settings.pitch, now);

    const excitationGain = this.context.createGain();
    excitationGain.gain.setValueAtTime(0.6, now);

    // Formant bandpass filters in parallel.
    const filters: BiquadFilterNode[] = [];
    const formants = [...this.settings.formants];
    for (let i = 0; i < 3; i++) {
      const f = this.context.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.setValueAtTime(formants[i] ?? DEFAULT_FORMANTS[i], now);
      f.Q.value = this.settings.q;
      filters.push(f);
    }

    const outputGain = this.context.createGain();
    outputGain.gain.setValueAtTime(this.settings.volume, now);

    excitation.connect(excitationGain);
    for (const f of filters) excitationGain.connect(f);
    for (const f of filters) f.connect(outputGain);
    outputGain.connect(this.bus);

    excitation.start(now);
    const stopAt = now + duration;
    excitation.stop(stopAt + 0.05);

    this.excitation = excitation;
    this.excitationGain = excitationGain;
    this.filters = filters;
    this.outputGain = outputGain;
    this.phraseTargets = [...this.settings.formants] as [number, number, number];
    this.phraseTimer = now;

    // Drift formants + pitch on the audio clock via scheduled ramps.
    let phraseTime = now;
    while (phraseTime < stopAt) {
      phraseTime += phraseInterval;
      if (phraseTime >= stopAt) break;
      this.schedulePhraseDrift(phraseTime, phraseInterval);
    }

    let stopped = false;
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      try { excitation.stop(); } catch {}
      try { excitation.disconnect(); } catch {}
      try { excitationGain.disconnect(); } catch {}
      for (const f of filters) {
        try { excitationGain.disconnect(f); } catch {}
        try { f.disconnect(outputGain); } catch {}
      }
      try { outputGain.disconnect(); } catch {}
      this.excitation = null;
      this.excitationGain = null;
      this.filters = [];
      this.outputGain = null;
    };

    excitation.onended = stop;
    return stop;
  }

  /**
   * Speak one phoneme-like burst: rapid formant transition then decay.
   * `formants` override the default triple for this utterance.
   */
  speak(formants: [number, number, number], options: { durationMs?: number; volume?: number } = {}): () => void {
    if (this.context.state === 'closed') return () => {};

    const now = this.context.currentTime;
    const duration = Math.max(100, Math.min(3000, options.durationMs ?? 400)) / 1000;
    const volume = options.volume ?? this.settings.volume;

    const excitation = this.context.createOscillator();
    excitation.type = 'sawtooth';
    excitation.frequency.setValueAtTime(this.settings.pitch, now);

    const excitationGain = this.context.createGain();
    excitationGain.gain.setValueAtTime(0.5, now);
    excitationGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    const filters: BiquadFilterNode[] = [];
    for (let i = 0; i < 3; i++) {
      const f = this.context.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.setValueAtTime(formants[i] ?? DEFAULT_FORMANTS[i], now);
      f.Q.value = this.settings.q;
      filters.push(f);
    }

    const outputGain = this.context.createGain();
    outputGain.gain.setValueAtTime(volume, now);
    outputGain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    excitation.connect(excitationGain);
    for (const f of filters) excitationGain.connect(f);
    for (const f of filters) f.connect(outputGain);
    outputGain.connect(this.bus);

    excitation.start(now);
    excitation.stop(now + duration + 0.05);

    let stopped = false;
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      try { excitation.stop(); } catch {}
      try { excitation.disconnect(); } catch {}
      try { excitationGain.disconnect(); } catch {}
      for (const f of filters) {
        try { excitationGain.disconnect(f); } catch {}
        try { f.disconnect(outputGain); } catch {}
      }
      try { outputGain.disconnect(); } catch {}
    };

    excitation.onended = stop;
    return stop;
  }

  /** Set a new default formant triple; in-flight babble drifts toward it on its next phrase. */
  setFormants(formants: [number, number, number]): void {
    this.settings.formants = formants;
    this.phraseTargets = formants;
  }

  /** Set fundamental pitch in Hz. */
  setPitch(pitch: number): void {
    this.settings.pitch = Math.max(40, Math.min(600, pitch));
    if (this.excitation) {
      this.excitation.frequency.cancelScheduledValues(this.context.currentTime);
      this.excitation.frequency.setValueAtTime(this.settings.pitch, this.context.currentTime);
    }
  }

  /** Stop every voice owned by this synth. */
  stopAll(): void {
    if (this.excitation) {
      try { this.excitation.stop(); } catch {}
    }
  }

  /** Tear down. */
  destroy(): void {
    this.stopAll();
    if (this.outputGain) {
      try { this.outputGain.disconnect(); } catch {}
    }
    if (this.excitationGain) {
      try { this.excitationGain.disconnect(); } catch {}
    }
    for (const f of this.filters) {
      try { f.disconnect(); } catch {}
    }
    this.filters = [];
    this.outputGain = null;
    this.excitationGain = null;
    this.excitation = null;
  }

  // ─── Internal ──────────────────────────────────────────────────────────────

  private random(): number {
    this.rng |= 0;
    this.rng = (this.rng + 0x6D2B79F5) | 0;
    let t = Math.imul(this.rng ^ (this.rng >>> 15), 1 | this.rng);
    t = Math.imul(t ^ (t >>> 11), t);
    t = Math.imul(t ^ (t >>> 7), t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  private schedulePhraseDrift(at: number, interval: number): void {
    const ctx = this.context;
    const pitchWobble = this.settings.pitchWobble;

    // New random formant targets within ±25% of defaults, plus slight pitch drift.
    const nextFormants: [number, number, number] = [
      this.clampFormant(DEFAULT_FORMANTS[0] + (this.random() - 0.5) * DEFAULT_FORMANTS[0] * 0.5),
      this.clampFormant(DEFAULT_FORMANTS[1] + (this.random() - 0.5) * DEFAULT_FORMANTS[1] * 0.5),
      this.clampFormant(DEFAULT_FORMANTS[2] + (this.random() - 0.5) * DEFAULT_FORMANTS[2] * 0.5),
    ];
    const nextPitch = this.settings.pitch * (1 + (this.random() - 0.5) * pitchWobble);

    for (let i = 0; i < 3; i++) {
      const f = this.filters[i];
      if (!f) continue;
      f.frequency.cancelScheduledValues(at);
      f.frequency.setValueAtTime(f.frequency.value, at);
      f.frequency.linearRampToValueAtTime(nextFormants[i], at + interval);
    }

    if (this.excitation) {
      this.excitation.frequency.cancelScheduledValues(at);
      this.excitation.frequency.setValueAtTime(this.excitation.frequency.value, at);
      this.excitation.frequency.linearRampToValueAtTime(nextPitch, at + interval);
    }
  }

  private clampFormant(f: number): number {
    return Math.max(200, Math.min(5000, f));
  }
}
