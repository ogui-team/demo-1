/**
 * AudioBusManager — gain-node routing for Master, SFX, UI and Environment
 * buses, plus a dynamic lowpass filter for spatial audio occlusion.
 *
 * Graph:
 *   SFX  --> Master --> destination
 *   UI   --> Master --> destination
 *   ENV  --> Master --> destination
 *
 * The occlusion lowpass is insertable between any spatial source and its bus.
 * `setOcclusion(0..1)` sweeps the cutoff from full bandwidth to muffled, which
 * reads as a source moving behind an obstacle.
 *
 * Zero dependencies beyond the browser's Web Audio API.
 */

export interface AudioBusManagerOptions {
  masterVolume?: number; // 0..1
  sfxVolume?: number;    // 0..1
  uiVolume?: number;     // 0..1
  envVolume?: number;    // 0..1
}

export interface OccludedPath {
  /** The lowpass filter sitting between the source and the bus. */
  filter: BiquadFilterNode;
  /** Disconnect the filter from source and bus. */
  disconnect(): void;
}

/** Occlusion amount: 0 = transparent, 1 = heavily muffled. */
export type OcclusionAmount = number;

const MIN_OCCLUSION_HZ = 120;
const MAX_OCCLUSION_HZ = 20000;

function occlusionFrequency(amount: number): number {
  const a = Math.max(0, Math.min(1, amount));
  return Math.exp(Math.log(MIN_OCCLUSION_HZ) + a * (Math.log(MAX_OCCLUSION_HZ) - Math.log(MIN_OCCLUSION_HZ)));
}

function clampVolume(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export class AudioBusManager {
  private readonly context: AudioContext;
  private readonly master: GainNode;
  private readonly sfx: GainNode;
  private readonly ui: GainNode;
  private readonly env: GainNode;
  /** Shared dynamic lowpass driven by `setOcclusion`. */
  private readonly occlusionFilter: BiquadFilterNode;

  constructor(context: AudioContext, options: AudioBusManagerOptions = {}) {
    this.context = context;

    this.master = context.createGain();
    this.master.gain.value = clampVolume(options.masterVolume ?? 1);
    this.master.connect(context.destination);

    const attachBus = (bus: GainNode): void => {
      bus.connect(this.master);
    };

    this.sfx = context.createGain();
    this.sfx.gain.value = clampVolume(options.sfxVolume ?? 1);
    attachBus(this.sfx);

    this.ui = context.createGain();
    this.ui.gain.value = clampVolume(options.uiVolume ?? 1);
    attachBus(this.ui);

    this.env = context.createGain();
    this.env.gain.value = clampVolume(options.envVolume ?? 1);
    attachBus(this.env);

    this.occlusionFilter = context.createBiquadFilter();
    this.occlusionFilter.type = 'lowpass';
    this.occlusionFilter.Q.value = 1;
    this.setOcclusion(0);
  }

  /** Master bus — every other bus sums into it before the destination. */
  getMasterGain(): GainNode {
    return this.master;
  }

  /** SFX bus — procedural sound effects route here by default. */
  getSfxGain(): GainNode {
    return this.sfx;
  }

  /** UI bus — clicks, chimes, menu feedback. */
  getUiGain(): GainNode {
    return this.ui;
  }

  /** Environment bus — ambient beds, wind, room tone. */
  getEnvGain(): GainNode {
    return this.env;
  }

  setMasterVolume(value: number): void {
    this.master.gain.value = clampVolume(value);
  }

  setSfxVolume(value: number): void {
    this.sfx.gain.value = clampVolume(value);
  }

  setUiVolume(value: number): void {
    this.ui.gain.value = clampVolume(value);
  }

  setEnvVolume(value: number): void {
    this.env.gain.value = clampVolume(value);
  }

  /**
   * Occlusion amount 0..1 applied to the shared lowpass. 0 = fully open
   * (20 kHz), 1 = heavily muffled (120 Hz).
   */
  setOcclusion(amount: number): void {
    this.occlusionFilter.frequency.setValueAtTime(
      occlusionFrequency(amount),
      this.context.currentTime
    );
  }

  /** The shared occlusion lowpass. Insert it between a spatial source and a bus. */
  getOcclusionFilter(): BiquadFilterNode {
    return this.occlusionFilter;
  }

  /**
   * Build a per-source occluded path: source -> lowpass -> bus. The lowpass
   * cutoff follows the shared occlusion state; sweep it with `setOcclusion`.
   * Returns a disconnect helper to tear the path down when the source stops.
   */
  occlude(source: AudioNode, bus: GainNode, amount: OcclusionAmount): OccludedPath {
    const filter = this.context.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 1;
    filter.frequency.setValueAtTime(occlusionFrequency(amount), this.context.currentTime);

    source.connect(filter);
    filter.connect(bus);

    return {
      filter,
      disconnect(): void {
        try {
          source.disconnect(filter);
        } catch {}
        try {
          filter.disconnect(bus);
        } catch {}
      },
    };
  }

  /** Disconnect every bus from the master and the master from the destination. */
  disconnect(): void {
    for (const node of [this.sfx, this.ui, this.env, this.occlusionFilter, this.master]) {
      try {
        node.disconnect();
      } catch {}
    }
  }
}
