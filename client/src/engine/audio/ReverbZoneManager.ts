/**
 * ReverbZoneManager — procedural reverb zones with synthetic impulse responses.
 *
 * Every zone's impulse response is synthesised in memory from filtered noise
 * with an exponential decay envelope — no WAV/IR files are loaded. Zones can
 * be cross-faded when the player moves between them, so the reverb tail never
 * pops.
 *
 * Graph per zone: convolver(IR) -> gain -> reverbBus -> masterBus.
 * Two chains run in parallel (current + target) so `crossfadeTo` can interpolate
 * between them on the audio clock.
 */

import { SafeAudioContext } from './SafeAudioContext';
import { AudioBusManager } from './AudioBusManager';

export type ReverbZone = 'none' | 'cave' | 'forest' | 'dungeon';

interface ReverbZoneParams {
  /** IR length in seconds. */
  length: number;
  /** Exponential decay rate; larger = longer tail. */
  decay: number;
  /** Early-reflection density factor. */
  density: number;
  /** High-frequency rolloff applied to the IR. */
  hfCutoff: number;
  /** Pre-delay in seconds before the reverb starts. */
  preDelay: number;
}

const ZONE_PRESETS: Record<Exclude<ReverbZone, 'none'>, ReverbZoneParams> = {
  cave:    { length: 2.2, decay: 3.0, density: 0.85, hfCutoff: 3000, preDelay: 0.04 },
  forest:  { length: 0.6, decay: 1.6, density: 0.40, hfCutoff: 6000, preDelay: 0.015 },
  dungeon: { length: 1.4, decay: 2.4, density: 0.70, hfCutoff: 1500, preDelay: 0.03 },
};

interface ReverbChain {
  convolver: ConvolverNode | null;
  gain: GainNode;
}

export class ReverbZoneManager {
  private readonly context: AudioContext;
  private readonly reverbBus: GainNode;
  private readonly masterBus: GainNode;
  /** Stable send input: connected to both chains' convolvers, rewired on swap. */
  private readonly inputBus: GainNode;

  private currentZone: ReverbZone = 'none';
  private targetZone: ReverbZone = 'none';
  private crossfading = false;
  private crossfadeEnd = 0;
  private crossfadeStartGainA = 0;
  private crossfadeStartGainB = 0;

  private chainA: ReverbChain | null = null;
  private chainB: ReverbChain | null = null;
  private zoneA: ReverbZone = 'none';
  private zoneB: ReverbZone = 'none';

  constructor(audio: SafeAudioContext, busManager: AudioBusManager) {
    this.context = audio.getContext();

    this.reverbBus = this.context.createGain();
    this.reverbBus.gain.value = 0.25;
    this.reverbBus.connect(busManager.getMasterGain());

    this.masterBus = this.context.createGain();
    this.masterBus.gain.value = 1;
    this.masterBus.connect(busManager.getMasterGain());

    this.inputBus = this.context.createGain();
    this.inputBus.gain.value = 1;
  }

  /**
   * The stable send input. Connect sources here (a parallel send off an
   * existing bus); level is controlled by `setReverbMix`.
   *
   * This node survives zone changes: `crossfadeTo`/`commitZone` swap the
   * convolvers underneath it and rewire the connection, so a sender connected
   * once keeps feeding the new zone. Before this existed there was no input
   * accessor at all, and a sender wired straight into a convolver was
   * orphaned silently at the first zone commit.
   */
  getInputNode(): GainNode {
    return this.inputBus;
  }

  /** Global reverb wet mix 0..1 applied to the reverb bus. */
  setReverbMix(mix: number): void {
    const v = Math.max(0, Math.min(1, mix));
    const now = this.context.currentTime;
    this.reverbBus.gain.cancelScheduledValues(now);
    this.reverbBus.gain.setValueAtTime(this.reverbBus.gain.value, now);
    this.reverbBus.gain.linearRampToValueAtTime(v, now + 0.05);
  }

  /**
   * Cross-fade into a reverb zone over `durationMs`. While a fade is active,
   * further calls re-target the fade without restarting it.
   */
  crossfadeTo(zone: ReverbZone, durationMs = 300): void {
    if (zone === this.currentZone && this.targetZone === zone) return;

    const now = this.context.currentTime;
    const duration = Math.max(0.05, durationMs / 1000);

    // Ensure both chains exist.
    this.ensureChain('A');
    this.ensureChain('B');

    // Decide which chain carries the current zone and which carries the target.
    const gainA = this.chainA!.gain;
    const gainB = this.chainB!.gain;

    this.crossfadeStartGainA = gainA.gain.value;
    this.crossfadeStartGainB = gainB.gain.value;
    this.crossfadeEnd = now + duration;
    this.targetZone = zone;
    this.crossfading = true;

    // Snap the target chain's IR now so its tail is ready; gain ramps below.
    const targetChain = zone === 'none' ? null : this.buildChain(zone);
    if (targetChain) {
      // Swap B into target zone.
      this.replaceChain('B', targetChain);
      this.zoneB = zone;
      gainB.gain.cancelScheduledValues(now);
      gainB.gain.setValueAtTime(gainB.gain.value, now);
      gainB.gain.linearRampToValueAtTime(1, now + duration);
    }

    gainA.gain.cancelScheduledValues(now);
    gainA.gain.setValueAtTime(gainA.gain.value, now);
    gainA.gain.linearRampToValueAtTime(0, now + duration);
  }

  /** Current zone name reported by the manager. */
  get activeZone(): ReverbZone {
    return this.crossfading ? this.targetZone : this.currentZone;
  }

  /** Wet gain of the reverb bus (0..1). */
  get reverbGain(): number {
    return this.reverbBus.gain.value;
  }

  /** Call once per frame to drive cross-fades on the audio clock. */
  update(): void {
    const now = this.context.currentTime;
    if (!this.crossfading || now >= this.crossfadeEnd) {
      if (this.crossfading) {
        this.commitZone(this.targetZone);
      }
      return;
    }
  }

  /** Disconnect both reverb chains and the reverb bus. */
  disconnect(): void {
    for (const chain of [this.chainA, this.chainB]) {
      if (!chain) continue;
      if (chain.convolver) {
        try { chain.convolver.disconnect(); } catch {}
      }
      try { chain.gain.disconnect(); } catch {}
    }
    this.chainA = null;
    this.chainB = null;
    try { this.inputBus.disconnect(); } catch {}
    try { this.reverbBus.disconnect(); } catch {}
    try { this.masterBus.disconnect(); } catch {}
  }

  // ─── Internal ──────────────────────────────────────────────────────────────

  private ensureChain(side: 'A' | 'B'): void {
    const chain = side === 'A' ? this.chainA : this.chainB;
    if (chain) return;
    const c = this.createChain('none');
    if (side === 'A') { this.chainA = c; this.zoneA = 'none'; }
    else { this.chainB = c; this.zoneB = 'none'; }
  }

  private createChain(zone: ReverbZone): ReverbChain | null {
    if (zone === 'none') {
      const gain = this.context.createGain();
      gain.gain.value = 0;
      gain.connect(this.reverbBus);
      this.inputBus.connect(gain);
      return { convolver: null, gain };
    }
    const convolver = this.context.createConvolver();
    convolver.buffer = this.buildImpulseResponse(zone);
    const gain = this.context.createGain();
    gain.gain.value = zone === this.currentZone ? 1 : 0;
    convolver.connect(gain);
    gain.connect(this.reverbBus);
    this.inputBus.connect(convolver);
    return { convolver, gain };
  }

  private replaceChain(side: 'A' | 'B', chain: ReverbChain): void {
    const old = side === 'A' ? this.chainA : this.chainB;
    if (old) {
      // Detach the stable input from the dying chain first, or the sender
      // keeps feeding a convolver nobody listens to any more.
      try { this.inputBus.disconnect(old.convolver ?? old.gain); } catch {}
      if (old.convolver) {
        try { old.convolver.disconnect(); } catch {}
      }
      try { old.gain.disconnect(); } catch {}
    }
    if (side === 'A') this.chainA = chain;
    else this.chainB = chain;
  }

  private commitZone(zone: ReverbZone): void {
    this.currentZone = zone;
    this.targetZone = zone;
    this.crossfading = false;
    const a = this.chainA;
    const b = this.chainB;
    if (!a || !b) return;

    const gainA = a.gain;
    const gainB = b.gain;
    gainA.gain.cancelScheduledValues(this.context.currentTime);
    gainB.gain.cancelScheduledValues(this.context.currentTime);

    if (zone === 'none') {
      gainA.gain.value = 0;
      gainB.gain.value = 0;
      this.zoneA = 'none';
      this.zoneB = 'none';
      return;
    }

    // Keep the zone on chain A, silence B.
    const targetChain = this.buildChain(zone);
    this.replaceChain('A', targetChain);
    this.zoneA = zone;
    this.zoneB = 'none';
    gainA.gain.value = 1;
    gainB.gain.value = 0;
  }

  private buildChain(zone: ReverbZone): ReverbChain {
    const chain = this.createChain(zone);
    if (!chain) {
      const gain = this.context.createGain();
      gain.gain.value = 0;
      gain.connect(this.reverbBus);
      return { convolver: null, gain };
    }
    return chain;
  }

  /**
   * Synthesise a stereo impulse response: burst of noise multiplied by an
   * exponential decay envelope, with optional early reflections and HF damping.
   */
  private buildImpulseResponse(zone: ReverbZone): AudioBuffer {
    if (zone === 'none') {
      return this.context.createBuffer(2, 1, this.context.sampleRate);
    }
    const p = ZONE_PRESETS[zone];
    const sampleRate = this.context.sampleRate;
    const length = Math.floor(p.length * sampleRate);
    const impulse = this.context.createBuffer(2, length, sampleRate);

    const seed = 0x9E3779B9;
    let state = seed;
    const next = (): number => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return (state >>> 0) / 0xffffffff * 2 - 1;
    };

    const earlyCount = Math.floor(p.density * 8);
    const earlyTimes: number[] = [];
    const earlyGains: number[] = [];
    for (let e = 0; e < earlyCount; e++) {
      earlyTimes.push(next() * p.preDelay * 0.5);
      earlyGains.push(0.3 + next() * 0.2);
    }

    for (let c = 0; c < 2; c++) {
      const channel = impulse.getChannelData(c);
      let local = seed + c * 7919;
      const localNext = (): number => {
        local = (local * 1664525 + 1013904223) >>> 0;
        return (local >>> 0) / 0xffffffff * 2 - 1;
      };

      for (let i = 0; i < length; i++) {
        const t = i / sampleRate;
        const decay = Math.exp(-t * p.decay);
        const noise = localNext() * decay * 0.5;

        // Early reflections.
        let reflections = 0;
        for (let e = 0; e < earlyCount; e++) {
          const et = earlyTimes[e];
          if (t >= et && t < et + 0.02) {
            reflections += earlyGains[e] * Math.exp(-(t - et) * 8);
          }
        }

        let sample = noise + reflections * 0.3;

        // HF damping: simple one-pole lowpass approximation on the tail.
        if (i > 0) {
          const cutoff = Math.min(1, p.hfCutoff / (sampleRate * 0.5));
          sample = channel[i - 1] * (1 - cutoff) + sample * cutoff;
        }

        channel[i] = sample;
      }
    }

    return impulse;
  }
}
