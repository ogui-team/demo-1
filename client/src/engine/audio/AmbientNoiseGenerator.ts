/**
 * AmbientNoiseGenerator — procedural ambient beds synthesized from noise.
 *
 * Zero assets: pink noise is generated in-memory (Voss-McCartney 1/f noise)
 * and shaped with biquad filters and LFOs. Voices self-terminate when their
 * envelope finishes.
 *
 * Graph: noiseBuffer -> filter -> gain(envelope) -> bus.
 */

import { SafeAudioContext } from './SafeAudioContext';
import { AudioBusManager } from './AudioBusManager';

export type AmbientBus = 'sfx' | 'env';

interface AmbientVoice {
  stop(): void;
}

function ambientBusFor(bus: AmbientBus | undefined, manager: AudioBusManager): GainNode {
  return bus === 'sfx' ? manager.getSfxGain() : manager.getEnvGain();
}

export class AmbientNoiseGenerator {
  private readonly context: AudioContext;
  private readonly busManager: AudioBusManager;
  private seed = 0x243F6A88;
  private pinkBuffer: AudioBuffer | null = null;

  constructor(audio: SafeAudioContext, busManager: AudioBusManager) {
    this.context = audio.getContext();
    this.busManager = busManager;
  }

  /**
   * Wind: pink noise through a lowpass whose cutoff sweeps with a slow LFO,
   * plus an amplitude LFO for gusting. `intensity` 0..1 drives depth and
   * high-frequency content.
   */
  playWind(intensity: number, options: { durationMs?: number; volume?: number; bus?: AmbientBus } = {}): AmbientVoice {
    if (this.context.state === 'closed') return { stop: () => {} };

    const now = this.context.currentTime;
    const intensityClamped = Math.max(0, Math.min(1, intensity));
    const volume = options.volume ?? 0.15;
    // durationMs is MILLIseconds: convert to the envelope's seconds first, then
    // clamp. Clamping the raw millisecond value to [1, 120] first (the old code)
    // made every voice die within 120ms — a 5s stream became a 0.12s blip.
    const duration = Math.max(1, Math.min(120, (options.durationMs ?? 60_000) / 1000));

    const buffer = this.getPinkNoiseBuffer();
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    const filter = this.context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 1;
    // Base cutoff drops as intensity drops (muffled distant wind).
    filter.frequency.setValueAtTime(400 + intensityClamped * 3600, now);

    // Cutoff LFO: slow sweep for gust character.
    const lfo = this.context.createOscillator();
    lfo.frequency.value = 0.15 + intensityClamped * 0.25; // 0.15..0.4 Hz
    const lfoGain = this.context.createGain();
    lfoGain.gain.value = intensityClamped * 600;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start(now);

    const env = this.context.createGain();
    env.gain.setValueAtTime(0, now);
    env.gain.linearRampToValueAtTime(volume * (0.2 + intensityClamped * 0.8), now + 0.5);
    env.gain.linearRampToValueAtTime(0, now + duration - 0.5);

    const masterEnv = this.context.createGain();
    masterEnv.gain.setValueAtTime(1, now);
    masterEnv.gain.linearRampToValueAtTime(0, now + duration);

    source.connect(filter);
    filter.connect(env);
    env.connect(masterEnv);
    masterEnv.connect(ambientBusFor(options.bus, this.busManager));

    source.start(now);
    source.stop(now + duration + 0.1);

    let stopped = false;
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      try { source.stop(); } catch {}
      try { source.disconnect(); } catch {}
      try { filter.disconnect(); } catch {}
      try { lfo.disconnect(); } catch {}
      try { lfoGain.disconnect(); } catch {}
      try { env.disconnect(); } catch {}
      try { masterEnv.disconnect(); } catch {}
    };
    source.onended = stop;

    return { stop };
  }

  /**
   * Water stream: modulated broadband noise. Two noise bands with slow, detuned
   * LFOs on gain and cutoff produce the burble of flowing water without a loop
   * point ever becoming audible.
   */
  playWaterStream(options: { intensity?: number; durationMs?: number; volume?: number; bus?: AmbientBus } = {}): AmbientVoice {
    if (this.context.state === 'closed') return { stop: () => {} };

    const now = this.context.currentTime;
    const intensity = Math.max(0, Math.min(1, options.intensity ?? 0.6));
    const volume = options.volume ?? 0.12;
    // durationMs is MILLIseconds: convert to the envelope's seconds first, then
    // clamp. Clamping the raw millisecond value to [1, 120] first (the old code)
    // made every voice die within 120ms — a 5s stream became a 0.12s blip.
    const duration = Math.max(1, Math.min(120, (options.durationMs ?? 60_000) / 1000));

    const buffer = this.getPinkNoiseBuffer();

    const buildBand = (baseFreq: number, lfoHz: number, panDelay: number) => {
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;

      const filter = this.context.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = 1.2;
      filter.frequency.setValueAtTime(baseFreq, now);

      const lfo = this.context.createOscillator();
      lfo.frequency.value = lfoHz;
      const lfoGain = this.context.createGain();
      lfoGain.gain.value = baseFreq * 0.35;
      lfo.connect(lfoGain);
      lfoGain.connect(filter.frequency);
      lfo.start(now);

      const gain = this.context.createGain();
      const gainLfo = this.context.createOscillator();
      gainLfo.frequency.value = lfoHz * 1.7 + panDelay;
      const gainLfoGain = this.context.createGain();
      gainLfoGain.gain.value = intensity * 0.12;
      gainLfo.connect(gainLfoGain);
      gainLfoGain.connect(gain.gain);
      gainLfo.start(now);

      const env = this.context.createGain();
      env.gain.setValueAtTime(0, now);
      env.gain.linearRampToValueAtTime(volume * intensity, now + 0.4);
      env.gain.linearRampToValueAtTime(0, now + duration - 0.4);

      source.connect(filter);
      filter.connect(gain);
      gain.connect(env);
      return { source, filter, lfo, lfoGain, gain, gainLfo, gainLfoGain, env };
    };

    const bandA = buildBand(700, 0.22, 0);
    const bandB = buildBand(1600, 0.31, 0.13);

    const master = this.context.createGain();
    master.gain.setValueAtTime(1, now);
    master.gain.linearRampToValueAtTime(0, now + duration);

    bandA.env.connect(master);
    bandB.env.connect(master);
    master.connect(ambientBusFor(options.bus, this.busManager));

    bandA.source.start(now);
    bandB.source.start(now);
    bandA.source.stop(now + duration + 0.1);
    bandB.source.stop(now + duration + 0.1);

    const all = [bandA, bandB];
    let stopped = false;
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      for (const b of all) {
        try { b.source.stop(); } catch {}
        try { b.source.disconnect(); } catch {}
        try { b.filter.disconnect(); } catch {}
        try { b.lfo.disconnect(); } catch {}
        try { b.lfoGain.disconnect(); } catch {}
        try { b.gain.disconnect(); } catch {}
        try { b.gainLfo.disconnect(); } catch {}
        try { b.gainLfoGain.disconnect(); } catch {}
        try { b.env.disconnect(); } catch {}
      }
      try { master.disconnect(); } catch {}
    };

    const onEnded = (): void => { stop(); };
    bandA.source.onended = onEnded;
    bandB.source.onended = onEnded;

    return { stop };
  }

  /** Deterministic PRNG (mulberry32) for noise generation. */
  private random(): number {
    this.seed |= 0;
    this.seed = (this.seed + 0x6D2B79F5) | 0;
    let t = Math.imul(this.seed ^ (this.seed >>> 15), 1 | this.seed);
    t = Math.imul(t ^ (t >>> 11), t);
    t = Math.imul(t ^ (t >>> 7), t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /**
   * Pink (1/f) noise buffer via Voss-McCartney: sum of random sources updated
   * at dyadic intervals. Cached per context sample rate.
   */
  private getPinkNoiseBuffer(): AudioBuffer {
    if (this.pinkBuffer) return this.pinkBuffer;
    const sampleRate = this.context.sampleRate;
    const length = sampleRate * 8; // 8 seconds, looped
    const buffer = this.context.createBuffer(1, length, sampleRate);
    const channel = buffer.getChannelData(0);

    const sources = new Array(5).fill(0);
    const updateAt = [1, 2, 4, 8, 16];
    let sampleIndex = 0;
    for (let i = 0; i < length; i++) {
      for (let s = 0; s < sources.length; s++) {
        if (i % updateAt[s] === 0) sources[s] = this.random() * 2 - 1;
      }
      let sum = 0;
      for (const v of sources) sum += v;
      channel[i] = sum / sources.length;
    }
    this.pinkBuffer = buffer;
    return buffer;
  }
}
