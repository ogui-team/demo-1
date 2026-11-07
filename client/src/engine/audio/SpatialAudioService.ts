/**
 * SpatialAudioService — 3D positional audio via Web Audio API `PannerNode`.
 *
 * Every voice is routed source -> gain -> panner -> bus. The listener transform
 * is driven from the 3D camera and updated every frame. Sources are keyed by an
 * arbitrary string id so the game can attach/detach voices to entities without
 * re-allocating the Web Audio graph.
 *
 * Zero assets: voices are oscillators or buffers you supply; no WAV/MP3 needed.
 */

import { SafeAudioContext } from './SafeAudioContext';
import { AudioBusManager } from './AudioBusManager';

export type SpatialBus = 'sfx' | 'ui' | 'env';

export interface SpatialSourceOptions {
  volume?: number;        // 0..1
  loop?: boolean;
  pitch?: number;         // playbackRate multiplier
  maxDistance?: number;   // world units
  refDistance?: number;   // world units
  rolloffFactor?: number;
  bus?: SpatialBus;
  /** Orientation of the source in world space (forward vector). */
  orientation?: { x: number; y: number; z: number };
}

interface SpatialSource {
  id: string;
  gain: GainNode;
  panner: PannerNode;
  source: AudioNode;
  loop: boolean;
  stop(): void;
}

function busFor(bus: SpatialBus | undefined, manager: AudioBusManager): GainNode {
  switch (bus) {
    case 'ui': return manager.getUiGain();
    case 'env': return manager.getEnvGain();
    default: return manager.getSfxGain();
  }
}

export class SpatialAudioService {
  private readonly context: AudioContext;
  private readonly busManager: AudioBusManager;
  private readonly sources = new Map<string, SpatialSource>();

  private listenerPosition = { x: 0, y: 0, z: 0 };
  private listenerForward = { x: 0, y: 0, z: -1 };
  private listenerUp = { x: 0, y: 1, z: 0 };

  constructor(audio: SafeAudioContext, busManager: AudioBusManager) {
    this.context = audio.getContext();
    this.busManager = busManager;
    this.updateListener(this.listenerPosition, this.listenerForward, this.listenerUp);
  }

  /** Update the listener (camera) transform. Call every frame while audio runs. */
  updateListener(
    position: { x: number; y: number; z: number },
    forward: { x: number; y: number; z: number },
    up: { x: number; y: number; z: number },
  ): void {
    this.listenerPosition = { ...position };
    this.listenerForward = { ...forward };
    this.listenerUp = { ...up };

    const l = this.context.listener;
    if (l.positionX) {
      l.positionX.value = position.x;
      l.positionY.value = position.y;
      l.positionZ.value = position.z;
      l.forwardX.value = forward.x;
      l.forwardY.value = forward.y;
      l.forwardZ.value = forward.z;
      l.upX.value = up.x;
      l.upY.value = up.y;
      l.upZ.value = up.z;
    } else {
      l.setPosition(position.x, position.y, position.z);
      l.setOrientation(forward.x, forward.y, forward.z, up.x, up.y, up.z);
    }
  }

  /**
   * Play a procedural tone at a world position.
   *
   * `frequency` Hz, `waveform` oscillator, `durationMs` until the voice stops
   * (omitted = looping until `removeSource(id)`).
   */
  playToneAt(
    id: string,
    frequency: number,
    position: { x: number; y: number; z: number },
    options: SpatialSourceOptions & {
      waveform?: OscillatorType;
      durationMs?: number;
    } = {},
  ): void {
    if (this.context.state === 'closed') return;
    this.removeSource(id);

    const now = this.context.currentTime;
    const osc = this.context.createOscillator();
    osc.type = options.waveform ?? 'sine';
    osc.frequency.setValueAtTime(frequency, now);
    if (options.pitch) osc.frequency.value *= options.pitch;

    const gain = this.context.createGain();
    gain.gain.value = Math.max(0, Math.min(1, options.volume ?? 0.5));

    const panner = this.context.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = options.refDistance ?? 1;
    panner.maxDistance = options.maxDistance ?? 30;
    panner.rolloffFactor = options.rolloffFactor ?? 2;
    panner.setPosition(position.x, position.y, position.z);
    if (options.orientation) {
      panner.setOrientation(options.orientation.x, options.orientation.y, options.orientation.z);
    }

    const targetBus = busFor(options.bus, this.busManager);
    osc.connect(gain);
    gain.connect(panner);
    panner.connect(targetBus);

    osc.start(now);
    if (!options.loop && options.durationMs) {
      osc.stop(now + Math.max(0.05, options.durationMs / 1000));
    } else if (!options.loop) {
      osc.stop(now + 5);
    }

    const source: SpatialSource = {
      id,
      gain,
      panner,
      source: osc,
      loop: !!options.loop,
      stop: () => {
        try { osc.stop(); } catch {}
        try { osc.disconnect(); } catch {}
        try { gain.disconnect(); } catch {}
        try { panner.disconnect(); } catch {}
        this.sources.delete(id);
      },
    };

    this.sources.set(id, source);
    osc.onended = () => { this.sources.delete(id); };
  }

  /**
   * Play a pre-decoded buffer at a world position.
   */
  playBufferAt(
    id: string,
    buffer: AudioBuffer,
    position: { x: number; y: number; z: number },
    options: SpatialSourceOptions = {},
  ): void {
    if (this.context.state === 'closed') return;
    this.removeSource(id);

    const now = this.context.currentTime;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = options.loop ?? false;
    source.playbackRate.setValueAtTime(options.pitch ?? 1, now);

    const gain = this.context.createGain();
    gain.gain.value = Math.max(0, Math.min(1, options.volume ?? 0.5));

    const panner = this.context.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = options.refDistance ?? 1;
    panner.maxDistance = options.maxDistance ?? 30;
    panner.rolloffFactor = options.rolloffFactor ?? 2;
    panner.setPosition(position.x, position.y, position.z);
    if (options.orientation) {
      panner.setOrientation(options.orientation.x, options.orientation.y, options.orientation.z);
    }

    const targetBus = busFor(options.bus, this.busManager);
    source.connect(gain);
    gain.connect(panner);
    panner.connect(targetBus);

    source.start(now);

    const entry: SpatialSource = {
      id,
      gain,
      panner,
      source,
      loop: !!options.loop,
      stop: () => {
        try { source.stop(); } catch {}
        try { source.disconnect(); } catch {}
        try { gain.disconnect(); } catch {}
        try { panner.disconnect(); } catch {}
        this.sources.delete(id);
      },
    };

    this.sources.set(id, entry);
    source.onended = () => { this.sources.delete(id); };
  }

  /** Move a playing source to a new world position. */
  updateSourcePosition(id: string, position: { x: number; y: number; z: number }): void {
    const entry = this.sources.get(id);
    if (!entry) return;
    entry.panner.setPosition(position.x, position.y, position.z);
  }

  /** Orient a playing source (forward vector). */
  updateSourceOrientation(id: string, orientation: { x: number; y: number; z: number }): void {
    const entry = this.sources.get(id);
    if (!entry) return;
    entry.panner.setOrientation(orientation.x, orientation.y, orientation.z);
  }

  /** Set source volume live. */
  setSourceVolume(id: string, volume: number): void {
    const entry = this.sources.get(id);
    if (!entry) return;
    entry.gain.gain.value = Math.max(0, Math.min(1, volume));
  }

  /** Stop and remove one source. */
  removeSource(id: string): void {
    const entry = this.sources.get(id);
    if (entry) {
      entry.stop();
    }
  }

  /** Stop every spatial source. */
  stopAll(): void {
    for (const id of this.sources.keys()) {
      this.removeSource(id);
    }
  }

  /** Number of live spatial voices (telemetry). */
  get activeSourceCount(): number {
    return this.sources.size;
  }

  /** Tear down the whole service. */
  destroy(): void {
    this.stopAll();
  }
}
