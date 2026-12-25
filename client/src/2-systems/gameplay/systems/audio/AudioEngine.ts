/**
 * AudioEngine  —  Tier 0 Foundation
 * 3D positional audio via Web Audio API.
 *
 * Features
 *   - Spatial (PannerNode) sound sources tied to world positions
 *   - Sound categories: footsteps | ambient | enemy | music | ui
 *   - Reverb / convolution per-category (horror room acoustics)
 *   - Fog-based distance attenuation (denser fog → shorter range)
 *   - Master gain + per-category gain
 *   - PreloadSounds pool, auto-resume on user gesture
 *
 * Usage
 *   const audio = new AudioEngine();
 *   await audio.preload({ pistol_shot: '/sounds/pistol.ogg', ... });
 *   audio.playAt('pistol_shot', { x:2, y:0, z:5 }, { category:'enemy', volume:0.8 });
 *   audio.setListenerPosition(camera.position, camera.rotation);
 *   audio.setFogDensity(0.04);   // affects max hearing range
 */

import * as THREE from 'three';
import {
  registerAudioContext,
  requestAudioUnlock,
  unregisterAudioContext,
} from '@engine/2-systems/gameplay/systems/audio/AudioUnlock';
import { hash32Pair, hashString } from '@engine/2-systems/gameplay/systems/feel/Deterministic';
import { random as engineRandom } from '@engine/0-foundation/foundation/EngineGlobals';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

// ─── Types ────────────────────────────────────────────────────────────────────

export type SoundCategory = 'footstep' | 'ambient' | 'enemy' | 'music' | 'ui' | 'weapon' | string;

export interface SoundOptions {
  category?:  SoundCategory;
  volume?:    number;  // 0..1
  loop?:      boolean;
  pitch?:     number;  // playback rate multiplier, default 1
  /**
   * Deterministic pitch spread, as a multiplier of the full ±6.4% window.
   * 0 disables it (the default, so existing sounds are bit-identical).
   *
   * WHY DETERMINISTIC AND NOT RANDOM
   * --------------------------------
   * Twenty skeletons struck on the same tick would all play the same sample at
   * the same rate and phase-cancel into a single flat thud. Randomising fixes
   * the audio and breaks replay, because the stream is shared with everything
   * else that draws from it. Instead the offset is hashed from
   * (playbackSalt, entityId, sequence), so the same hit always sounds the same
   * and twenty simultaneous hits always differ.
   */
  pitchJitter?: number;
  /** First salt for the jitter hash. Defaults to the engine sequence counter. */
  playbackSalt?: number;
  /** Second salt, typically the entity id. */
  playbackSaltB?: number;
  /** Override rolloff distance. Falls back to category default. */
  maxDist?:   number;
  /** Attach to an entity ID — audio will silence when entity is removed. */
  entityId?:  string;
}

export interface ToneOptions extends SoundOptions {
  waveform?: OscillatorType;
  durationMs?: number;
}

export interface SoundHandle {
  id:         string;
  source:     AudioScheduledSourceNode;
  panner:     PannerNode;
  gainNode:   GainNode;
  category:   SoundCategory;
  entityId?:  string;
  stop():     void;
  setVolume(v: number): void;
  setPosition(pos: { x: number; y: number; z: number }): void;
}

export interface MusicSynthVoice {
  readonly context: AudioContext;
  readonly output: GainNode;
  readonly handle: SoundHandle;
  registerSource(source: AudioScheduledSourceNode): void;
}

interface CategoryConfig {
  gain:    number;   // 0..1
  maxDist: number;   // world units
  reverb:  boolean;  // use convolver
}

/**
 * Voice budget per category, and how much a voice of that category is worth
 * when the budget is full.
 *
 * WHY THIS EXISTS
 * ---------------
 * Every `play*` call created a fresh `AudioBufferSource` + `Panner` + reverb
 * gain pair and left them alive until `onended`. Twenty skeletons hitting at
 * once meant twenty HRTF panners and forty extra gain nodes, all live, for the
 * length of the longest sample — and nothing in the engine counted them, so
 * there was no number to point at when audio got expensive.
 *
 * The budget is what makes that number exist. Two rules keep it from audibly
 * breaking things:
 *
 *  1. A voice is only ever dropped in favour of one that is strictly MORE
 *     important. Loudness and proximity raise importance; a footstep at the far
 *     end of the fog does not outrank a weapon hit next to the player.
 *  2. Looping voices (music, ambience beds) are never stolen and are not counted
 *     against the per-category one-shot budget. A bed that a single gunshot can
 *     evict is not a bed.
 *
 * `priority` is a fixed table rather than a tuning curve because it feeds
 * decisions that must replay identically — see the determinism note on
 * `_voiceImportance`.
 */
interface VoicePolicy {
  /** Concurrent one-shots allowed for this category. Loops are exempt. */
  budget:   number;
  /** Higher wins a contested slot. */
  priority: number;
}

export const VOICE_POLICY: Record<SoundCategory, VoicePolicy> = {
  music:     { budget:  2, priority: 100 },
  ui:        { budget:  6, priority:  80 },
  weapon:    { budget: 12, priority:  70 },
  enemy:     { budget: 14, priority:  50 },
  footstep:  { budget: 10, priority:  30 },
  ambient:   { budget:  6, priority:  20 },
};

/** Ceiling across all categories, so a burst of everything still bounds the graph. */
const GLOBAL_VOICE_LIMIT = 32;

/** Categories not in the table above get this, and are counted by category name. */
const DEFAULT_VOICE_POLICY: VoicePolicy = { budget: 8, priority: 40 };

export interface VoiceStats {
  /** Live voices right now (loops included). */
  active:      number;
  /** Global ceiling. */
  limit:       number;
  /** Highest `active` seen since construction or the last `resetVoiceStats`. */
  peakActive:  number;
  /** One-shots refused because every slot was held by something as important. */
  dropped:     number;
  /** Voices cut short to make room for a more important one. */
  stolen:      number;
  /** Live voices per category. */
  byCategory:  Record<string, number>;
}

const CATEGORY_DEFAULTS: Record<SoundCategory, CategoryConfig> = {
  footstep: { gain: 0.6,  maxDist: 14,  reverb: true  },
  ambient:  { gain: 0.4,  maxDist: 40,  reverb: true  },
  enemy:    { gain: 0.9,  maxDist: 30,  reverb: true  },
  music:    { gain: 0.35, maxDist: 999, reverb: false },
  ui:       { gain: 0.8,  maxDist: 999, reverb: false },
  weapon:   { gain: 1.0,  maxDist: 35,  reverb: true  },
};

// ─── AudioEngine ──────────────────────────────────────────────────────────────

export class AudioEngine {
  private ctx:          AudioContext;
  private masterGain:   GainNode;
  private categoryGains: Map<SoundCategory, GainNode> = new Map();
  private reverbNode:   ConvolverNode | null = null;
  private reverbGain:   GainNode;

  /**
   * The gain each category should return to once a duck has released. Ducking
   * ramps the live `GainNode` down; without a separate record of the resting
   * value there is nothing correct to restore to, and the obvious alternatives
   * are both wrong — re-reading `gain.value` mid-duck restores to the ducked
   * value and the duck never releases, and a hardcoded constant discards every
   * `setCategoryVolume` the game has ever made.
   */
  private categoryRestingGain: Map<SoundCategory, number> = new Map();
  private duckState: Map<SoundCategory, { factor: number; releaseAt: number }> = new Map();
  private jitterSequence = 0;

  private buffers:      Map<string, AudioBuffer> = new Map();
  private activeSounds: Map<string, SoundHandle> = new Map();
  /**
   * Importance and loop flag per live voice. Kept beside `activeSounds` rather
   * *on* the handle so the public `SoundHandle` contract stays exactly what
   * callers already destructure — this is engine bookkeeping, not caller data.
   */
  private voiceMeta:    Map<string, { importance: number; loop: boolean; category: SoundCategory }> = new Map();
  /** Listener position, recorded for proximity ranking (see `_voiceImportance`). */
  private listenerPosition = { x: 0, y: 0, z: 0 };
  private droppedVoices   = 0;
  private stolenVoices    = 0;
  private peakActiveVoices = 0;
  private handleCounter = 0;
  private _lastToneDiagAt = 0;
  private _lastSampleDiagAt = 0;

  /** World-unit fog density — affects hearing range scaling. */
  private fogDensity = 0;

  constructor() {
    this.ctx        = new AudioContext();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = 1.0;
    this.masterGain.connect(this.ctx.destination);

    this.reverbGain = this.ctx.createGain();
    this.reverbGain.gain.value = 0.25;
    this.reverbGain.connect(this.masterGain);

    this._buildCategoryGains();
    this._buildReverb();
    // The context is deliberately NOT resumed here. It stays `suspended` until
    // the first user gesture, which the shared gate handles for every engine in
    // the process. Resuming from a constructor is what Chrome flags as a
    // blocked AudioContext.
    registerAudioContext(this.ctx);
  }

  // ─── Preloading ────────────────────────────────────────────────────────────

  async preload(manifest: Record<string, string>): Promise<void> {
    const tasks = Object.entries(manifest).map(async ([key, url]) => {
      try {
        const response  = await fetch(url);
        const arrayBuf  = await response.arrayBuffer();
        const audioBuf  = await this.ctx.decodeAudioData(arrayBuf);
        this.buffers.set(key, audioBuf);
      } catch (err) {
        getEngineLogger().warn('AudioEngine', `Failed to load "${key}" from ${url}:`, err);
      }
    });
    await Promise.all(tasks);
    getEngineLogger().debug('AudioEngine', `Preloaded ${this.buffers.size} sounds`);
  }

  /** Register an already-decoded buffer directly. */
  registerBuffer(key: string, buffer: AudioBuffer): void {
    this.buffers.set(key, buffer);
  }

  // ─── Playback ──────────────────────────────────────────────────────────────

  /**
   * Play a 2D (non-positional) sound — music, UI clicks.
   */
  play(soundKey: string, opts: SoundOptions = {}): SoundHandle | null {
    return this._playInternal(soundKey, null, opts);
  }

  /**
   * Play a 3D positional sound attached to a world position.
   */
  playAt(
    soundKey: string,
    position: { x: number; y: number; z: number },
    opts:     SoundOptions = {}
  ): SoundHandle | null {
    return this._playInternal(soundKey, position, opts);
  }

  /**
   * Play a footstep for an entity (slightly randomised pitch).
   *
   * The salt is the entity id hashed to an integer, so a given footstep always
   * sounds the same — the previous `Engine.random.next()` version meant the same
   * walk cycle produced a different result on every replay, which is the kind of
   * thing that makes a determinism trace useless for bisecting an audio bug.
   */
  playFootstep(soundKey: string, position: { x: number; y: number; z: number }, entityId?: string): SoundHandle | null {
    return this.playAt(soundKey, position, {
      category: 'footstep',
      pitch: 1,
      pitchJitter: 1.4,
      playbackSalt: hashString(entityId ?? ''),
      playbackSaltB: this.jitterSequence++,
      entityId,
    });
  }

  /**
   * Wind and lightning are NOISE events, not tones. These used to be a
   * 60–120 Hz sawtooth sustained for seconds ("wind") and a square blip
   * ("lightning") — a mains buzz and a beep, and the loudest thing in the
   * hub whenever the Effects slider (ambient category) was raised. Both are
   * now filtered noise bursts through the same voice/graph machinery as
   * `playToneAt`: band-passed noise with a slow swell for wind, a short
   * bright crack for lightning.
   */
  playWind(position: { x: number; y: number; z: number }, opts: { intensity?: number; durationMs?: number } = {}): SoundHandle | null {
    const intensity = Math.max(0, Math.min(1, opts.intensity ?? 0.5));
    const durationMs = Math.max(100, Math.min(5000, opts.durationMs ?? 2000));
    return this._playNoiseBurst(position, {
      category: 'ambient',
      volume: 0.1 + intensity * 0.3,
      durationMs,
      filterType: 'bandpass',
      filterFrequency: 350 + intensity * 650,
      filterQ: 0.6,
      maxDist: 80,
      attackMs: Math.min(600, durationMs * 0.35),
    });
  }

  playLightning(position: { x: number; y: number; z: number }, opts: { intensity?: number } = {}): SoundHandle | null {
    const intensity = Math.max(0, Math.min(1, opts.intensity ?? 0.7));
    return this._playNoiseBurst(position, {
      category: 'weapon',
      volume: 0.35 + intensity * 0.4,
      durationMs: 120 + intensity * 180,
      filterType: 'highpass',
      filterFrequency: 1200,
      filterQ: 0.7,
      maxDist: 120,
      attackMs: 5,
    });
  }

  private noiseBufferCache: AudioBuffer | null = null;

  private _getNoiseBuffer(): AudioBuffer {
    if (this.noiseBufferCache) return this.noiseBufferCache;
    const length = Math.max(1, Math.floor(this.ctx.sampleRate * 2));
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const channel = buffer.getChannelData(0);
    // Deterministic LCG (same family as the sequencer's noise buffer) so a
    // replayed gust is the same gust; Math.random has no place near audio
    // scheduling paths that tests replay.
    let seed = 0x41555245;
    for (let i = 0; i < channel.length; i += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      channel[i] = (seed / 0xffffffff) * 2 - 1;
    }
    this.noiseBufferCache = buffer;
    return buffer;
  }

  private _playNoiseBurst(
    position: { x: number; y: number; z: number },
    opts: {
      category: SoundCategory;
      volume: number;
      durationMs: number;
      filterType: BiquadFilterType;
      filterFrequency: number;
      filterQ: number;
      maxDist: number;
      attackMs: number;
    },
  ): SoundHandle | null {
    if (this.ctx.state === 'suspended') {
      requestAudioUnlock();
    }
    const cat = opts.category;
    const catCfg = CATEGORY_DEFAULTS[cat] ?? { gain: 1, maxDist: 30, reverb: false };
    if (!this._reserveVoice(cat, position, opts.volume, false)) return null;

    const source = this.ctx.createBufferSource();
    source.buffer = this._getNoiseBuffer();
    source.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = opts.filterType;
    filter.frequency.value = opts.filterFrequency;
    filter.Q.value = opts.filterQ;
    const gainNode = this.ctx.createGain();
    const panner = this.ctx.createPanner();

    const now = this.ctx.currentTime;
    const durationSeconds = Math.max(0.06, opts.durationMs / 1000);
    const attackSeconds = Math.max(0.005, Math.min(opts.attackMs / 1000, durationSeconds * 0.5));
    const targetVol = Math.max(0.0001, opts.volume);
    gainNode.gain.setValueAtTime(0.0001, now);
    gainNode.gain.linearRampToValueAtTime(targetVol, now + attackSeconds);
    const fadeStart = now + Math.max(attackSeconds, durationSeconds - 0.08);
    gainNode.gain.setValueAtTime(targetVol, fadeStart);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, now + durationSeconds);

    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 1;
    panner.maxDistance = opts.maxDist;
    panner.rolloffFactor = 2;
    panner.setPosition(position.x, position.y, position.z);

    const catGain = this.categoryGains.get(cat) ?? this.masterGain;
    source.connect(filter);
    filter.connect(gainNode);
    gainNode.connect(panner);
    if (catCfg.reverb && this.reverbNode) {
      panner.connect(catGain);
      const dryGain = this.ctx.createGain(); dryGain.gain.value = 0.7;
      const wetGain = this.ctx.createGain(); wetGain.gain.value = 0.3;
      panner.connect(dryGain); dryGain.connect(catGain);
      panner.connect(wetGain); wetGain.connect(this.reverbNode);
    } else {
      panner.connect(catGain);
    }

    source.start(now);
    source.stop(now + durationSeconds + 0.05);

    const id = `snd_${++this.handleCounter}`;
    const handle: SoundHandle = {
      id,
      source,
      panner,
      gainNode,
      category: cat,
      stop: () => {
        try { source.stop(); } catch (_) {}
        source.disconnect();
        filter.disconnect();
        gainNode.disconnect();
        panner.disconnect();
        this._releaseVoice(id);
      },
      setVolume: (v) => { gainNode.gain.value = Math.max(0, Math.min(1, v)); },
      setPosition: (pos) => { panner.setPosition(pos.x, pos.y, pos.z); },
    };
    this._registerVoice(id, handle, this._voiceImportance(cat, position, opts.volume), false);
    source.onended = () => { this._releaseVoice(id); };
    return handle;
  }

  stopAll(category?: SoundCategory): void {
    for (const [id, handle] of this.activeSounds) {
      if (!category || handle.category === category) {
        handle.stop();
        this._releaseVoice(id);
      }
    }
  }

  stopEntity(entityId: string): void {
    for (const [id, handle] of this.activeSounds) {
      if (handle.entityId === entityId) {
        handle.stop();
        this._releaseVoice(id);
      }
    }
  }

  // ─── Voice budget ──────────────────────────────────────────────────────────

  /**
   * How much this voice is worth. Higher wins a contested slot.
   *
   * Deliberately a pure function of its arguments — category priority, requested
   * volume, and distance to the listener. No wall-clock, no `Math.random`: two
   * replays of the same tick must drop the same voices, or a determinism trace
   * is worthless for bisecting an audio bug (same rule as `playFootstep`'s
   * hashed jitter).
   */
  private _voiceImportance(
    cat: SoundCategory,
    position: { x: number; y: number; z: number } | null,
    volume: number,
  ): number {
    const policy = VOICE_POLICY[cat] ?? DEFAULT_VOICE_POLICY;
    const loudness = volume <= 0 ? 0 : 1 + (volume - 1) * 0.5;
    if (!position) return policy.priority * loudness;

    const dx = position.x - this.listenerPosition.x;
    const dy = position.y - this.listenerPosition.y;
    const dz = position.z - this.listenerPosition.z;
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (!Number.isFinite(distance) || distance <= 0) return policy.priority * loudness;

    // Inverse rolloff, matching the panner's `distanceModel: 'inverse'`, floored
    // at 0.15 so a distant voice is deprioritised but never worthless.
    const proximity = Math.max(0.15, 1 / (1 + distance));
    return policy.priority * loudness * proximity;
  }

  /**
   * Decide whether a voice may start, and make room for it if it may.
   * Returns false when the caller must refuse before allocating any node.
   *
   * Order matters: this runs BEFORE `createBufferSource`, because the cost being
   * bounded is the node graph, not the bookkeeping.
   */
  private _reserveVoice(
    cat: SoundCategory,
    position: { x: number; y: number; z: number } | null,
    volume: number,
    loop: boolean,
  ): boolean {
    const importance = this._voiceImportance(cat, position, volume);

    const categoryFull = () => {
      const policy = VOICE_POLICY[cat] ?? DEFAULT_VOICE_POLICY;
      let live = 0;
      for (const meta of this.voiceMeta.values()) {
        if (!meta.loop && meta.category === cat) live += 1;
      }
      return live >= policy.budget;
    };

    // Loops are protected beds: they are exempt from the per-category budget and
    // are never stolen, so they only have to fit under the global ceiling.
    if (loop) {
      if (this.activeSounds.size >= GLOBAL_VOICE_LIMIT) {
        this.droppedVoices += 1;
        return false;
      }
      return true;
    }

    if (this.activeSounds.size < GLOBAL_VOICE_LIMIT && !categoryFull()) return true;

    // Contested. Replace the weakest voice OF THIS CATEGORY, and only if it is
    // strictly less important than the newcomer — a new voice never buys a slot
    // by being merely newer.
    //
    // Scoped to the category on purpose. Cross-category eviction was tried and
    // is worse than useless: every category has its own slots, so a category with
    // room never contests, and once several are full the rule degenerates into
    // "whoever shouts loudest across the whole mix wins" — not a defensible audio
    // policy, and impossible to reason about when a sound disappears. The global
    // ceiling is the backstop for the case where every category is full at once.
    let victimId: string | null = null;
    let victimImportance = importance;
    for (const [id, meta] of this.voiceMeta) {
      if (meta.loop || meta.category !== cat) continue;
      if (meta.importance >= victimImportance) continue;
      victimImportance = meta.importance;
      victimId = id;
    }

    if (victimId === null) {
      this.droppedVoices += 1;
      return false;
    }

    const victim = this.activeSounds.get(victimId);
    this._releaseVoice(victimId);
    victim?.stop();
    this.stolenVoices += 1;
    return true;
  }

  private _registerVoice(id: string, handle: SoundHandle, importance: number, loop: boolean): void {
    this.activeSounds.set(id, handle);
    this.voiceMeta.set(id, { importance, loop, category: handle.category });
    if (this.activeSounds.size > this.peakActiveVoices) {
      this.peakActiveVoices = this.activeSounds.size;
    }
  }

  /** Drop every trace of a voice. Called from stop, steal, natural end and destroy. */
  private _releaseVoice(id: string): void {
    this.activeSounds.delete(id);
    this.voiceMeta.delete(id);
  }

  /**
   * Voice budget telemetry. This is the number the audit asked for and the one
   * worth putting in `/status`: without it, "audio got expensive" is a story.
   */
  getVoiceStats(): VoiceStats {
    const byCategory: Record<string, number> = {};
    for (const meta of this.voiceMeta.values()) {
      byCategory[meta.category] = (byCategory[meta.category] ?? 0) + 1;
    }
    return {
      active:     this.activeSounds.size,
      limit:      GLOBAL_VOICE_LIMIT,
      peakActive: this.peakActiveVoices,
      dropped:    this.droppedVoices,
      stolen:     this.stolenVoices,
      byCategory,
    };
  }

  /** Zero the counters, keeping the live voices. For a measurement window. */
  resetVoiceStats(): void {
    this.droppedVoices = 0;
    this.stolenVoices = 0;
    this.peakActiveVoices = this.activeSounds.size;
  }

  // ─── Listener (Camera) ─────────────────────────────────────────────────────

  setListenerPosition(position: { x: number; y: number; z: number }, rotation?: THREE.Euler): void {
    // Recorded BEFORE the suspended-context guard: voice ranking has to work
    // before the first gesture unlocks audio, otherwise the first burst after
    // unlock is ranked as if every sound were at the listener's own position.
    this.listenerPosition = { x: position.x, y: position.y, z: position.z };
    if (this.ctx.state === 'suspended') return;
    const l = this.ctx.listener;
    if (l.positionX) {
      l.positionX.value = position.x;
      l.positionY.value = position.y;
      l.positionZ.value = position.z;
    } else {
      l.setPosition(position.x, position.y, position.z);
    }

    if (rotation) {
      // Forward vector from Euler
      const fwd = new THREE.Vector3(0, 0, -1).applyEuler(rotation);
      const up  = new THREE.Vector3(0, 1,  0).applyEuler(rotation);
      if (l.forwardX) {
        l.forwardX.value = fwd.x; l.forwardY.value = fwd.y; l.forwardZ.value = fwd.z;
        l.upX.value = up.x;       l.upY.value = up.y;       l.upZ.value = up.z;
      } else {
        l.setOrientation(fwd.x, fwd.y, fwd.z, up.x, up.y, up.z);
      }
    }
  }

  // ─── Config ────────────────────────────────────────────────────────────────

  setMasterVolume(v: number): void {
    this._smoothGain(this.masterGain.gain, Math.max(0, Math.min(1, v)));
  }

  setCategoryVolume(cat: SoundCategory, v: number): void {
    const gain = this.categoryGains.get(cat);
    const clamped = Math.max(0, Math.min(1, v));
    this.categoryRestingGain.set(cat, clamped);
    if (gain) this._smoothGain(gain.gain, clamped);
  }

  /**
   * Write a gain through a short time-constant ramp instead of an instant
   * `.value` assignment. Mixer sliders fire `input` continuously while
   * dragged; assigning `.value` per event steps the gain dozens of times a
   * second, which is audible as zipper crackle on anything playing through
   * the category. `setTargetAtTime` slews to the target audibly smoothly
   * while still landing on the requested value. Fakes without the method
   * keep the direct assignment.
   */
  private _smoothGain(param: AudioParam, value: number): void {
    if (typeof param.setTargetAtTime === 'function') {
      param.setTargetAtTime(value, this.ctx.currentTime, 0.03);
    } else {
      param.value = value;
    }
  }

  getCategoryVolume(cat: SoundCategory): number {
    return this.categoryRestingGain.get(cat) ?? 1;
  }

  // ─── Combat-feel: ducking and transients ───────────────────────────────────

  /**
   * Sidechain duck. Ramps the named categories down by `depthDb` and holds, then
   * releases. Called on a crit so the ambient bed and the ordinary weapon swings
   * get out of the way of the impact for a few tens of milliseconds.
   *
   * `depthDb` is NEGATIVE for a reduction (-6 is 6 dB down). The release is
   * driven from `update()` rather than scheduled, because a crit-heavy fight
   * retriggers faster than a scheduled ramp can be cancelled cleanly, and the
   * audible artefact of getting this wrong is a stuck-muted ambient bed.
   */
  duck(categories: SoundCategory[], depthDb: number, holdMs: number): void {
    if (this.ctx.state === 'suspended') return;
    const now = this.ctx.currentTime;
    const factor = Math.pow(10, Math.min(0, depthDb) / 20);
    const holdSeconds = Math.max(0, holdMs) / 1000;

    for (const cat of categories) {
      const gain = this.categoryGains.get(cat);
      if (!gain) continue;
      const resting = this.categoryRestingGain.get(cat) ?? gain.gain.value;
      const param = gain.gain;
      // cancelScheduledValues alone leaves the param at its last scheduled
      // value, which may be a ramp target rather than the current value —
      // setValueAtTime pins it before ramping.
      param.cancelScheduledValues(now);
      param.setValueAtTime(param.value, now);
      param.linearRampToValueAtTime(resting * factor, now + 0.005);
      this.duckState.set(cat, { factor, releaseAt: now + holdSeconds + 0.005 });
    }
  }

  isDucking(cat: SoundCategory): boolean {
    return this.duckState.has(cat);
  }

  /**
   * A synthetic micro-transient: a 10–20 ms sine in the 80–120 Hz band, placed
   * just ahead of a heavy impact sound.
   *
   * The reason this exists: recorded impact samples are usually mastered to be
   * pleasant at listening level, which means their low end is rolled off to
   * survive small speakers. The punch is not in the sample, it is in the 100 Hz
   * body, and synthesising it guarantees it is there regardless of the asset.
   */
  injectTransient(options: {
    frequency?: number;
    durationMs?: number;
    gain?: number;
    category?: SoundCategory;
    position?: { x: number; y: number; z: number };
  } = {}): void {
    if (this.ctx.state === 'suspended') return;
    const now = this.ctx.currentTime;
    const frequency = options.frequency ?? 100;
    const duration = Math.max(0.005, Math.min(0.05, (options.durationMs ?? 15) / 1000));
    const peak = Math.max(0, Math.min(1, options.gain ?? 0.5));
    if (peak <= 0) return;

    const osc = this.ctx.createOscillator();
    const env = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = frequency;

    // 2 ms attack is below the ear's ability to localise as a click, and the
    // fast decay is what makes it read as impact rather than as a beep.
    env.gain.setValueAtTime(0.0001, now);
    env.gain.exponentialRampToValueAtTime(peak, now + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    const dest = this.categoryGains.get(options.category ?? 'weapon') ?? this.masterGain;

    if (options.position) {
      const panner = this.ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 1;
      panner.maxDistance = 40;
      panner.rolloffFactor = 2;
      panner.setPosition(options.position.x, options.position.y, options.position.z);
      osc.connect(env);
      env.connect(panner);
      panner.connect(dest);
      osc.onended = () => { try { panner.disconnect(); } catch (_) {} };
    } else {
      osc.connect(env);
      env.connect(dest);
    }

    osc.start(now);
    osc.stop(now + duration + 0.01);
  }

  /** Denser fog shortens hearing range. density ~0..0.1 */
  setFogDensity(density: number): void { this.fogDensity = density; }

  /** Reverb wet mix 0..1 */
  setReverbMix(mix: number): void { this.reverbGain.gain.value = Math.max(0, Math.min(1, mix)); }

  // ─── Ambient loops ─────────────────────────────────────────────────────────

  /** Start a looping ambient sound (no position). Returns handle key. */
  startAmbient(soundKey: string, volume = 0.4): string | null {
    const handle = this.play(soundKey, { category: 'ambient', loop: true, volume });
    return handle ? handle.id : null;
  }

  stopAmbient(handleId: string): void {
    const h = this.activeSounds.get(handleId);
    if (h) { h.stop(); this._releaseVoice(handleId); }
  }

  // ─── Per-frame ─────────────────────────────────────────────────────────────

  /**
   * Call each frame to clean up finished sounds and update entity-attached sources.
   * entityPositions: map of entityId → current world position.
   */
  update(entityPositions?: Map<string, { x: number; y: number; z: number }>): void {
    for (const [id, handle] of this.activeSounds) {
      // Update position for entity-attached sounds
      if (handle.entityId && entityPositions) {
        const pos = entityPositions.get(handle.entityId);
        if (pos) handle.setPosition(pos);
        else {
          // Entity no longer exists — fade & remove
          handle.stop();
          this.activeSounds.delete(id);
        }
      }
    }

    this._releaseElapsedDucks();
  }

  private _releaseElapsedDucks(): void {
    if (this.duckState.size === 0) return;
    if (this.ctx.state === 'suspended') return;
    const now = this.ctx.currentTime;

    for (const [cat, state] of this.duckState) {
      if (now < state.releaseAt) continue;
      const gain = this.categoryGains.get(cat);
      if (gain) {
        const resting = this.categoryRestingGain.get(cat) ?? 1;
        const param = gain.gain;
        param.cancelScheduledValues(now);
        param.setValueAtTime(param.value, now);
        param.linearRampToValueAtTime(resting, now + 0.03);
      }
      this.duckState.delete(cat);
    }
  }

  destroy(): void {
    this.stopAll();
    this.voiceMeta.clear();
    this.duckState.clear();
    this.categoryGains.clear();
    this.categoryRestingGain.clear();
    // Leave the gate before closing, or the closed context stays parked and
    // gets a resume() attempt on the next gesture.
    unregisterAudioContext(this.ctx);
    this.ctx.close();
  }

  // ─── Internal ──────────────────────────────────────────────────────────────

  private _playInternal(
    soundKey: string,
    position: { x: number; y: number; z: number } | null,
    opts:     SoundOptions
  ): SoundHandle | null {
    const buffer = this.buffers.get(soundKey);
    if (!buffer) {
      getEngineLogger().warn('AudioEngine', `Sound "${soundKey}" not loaded`);
      return null;
    }

    if (this.ctx.state === 'suspended') {
      requestAudioUnlock();
    }

    const cat   = opts.category ?? 'ui';
    const catCfg = CATEGORY_DEFAULTS[cat] ?? { gain: 1, maxDist: 30, reverb: false };
    const loop   = opts.loop ?? false;
    const volume = opts.volume ?? 1.0;

    // Budget first, nodes second. A refused voice must not allocate.
    if (!this._reserveVoice(cat, position, volume, loop)) return null;

    if (performance.now() - this._lastSampleDiagAt > 3000) {
      this._lastSampleDiagAt = performance.now();
      getEngineLogger().debug('AudioEngine', '[AUDIO-DIAG] Sample:', { soundKey, cat, loop });
    }
    const source   = this.ctx.createBufferSource();
    const gainNode = this.ctx.createGain();
    const panner   = this.ctx.createPanner();

    source.buffer             = buffer;
    source.loop               = loop;
    source.playbackRate.value = this._resolvePitch(opts);

    gainNode.gain.value = volume;

    const maxDist = this._adjustedMaxDist(opts.maxDist ?? catCfg.maxDist);
    panner.panningModel    = 'HRTF';
    panner.distanceModel   = 'inverse';
    panner.refDistance     = 1;
    panner.maxDistance     = maxDist;
    panner.rolloffFactor   = 2;

    if (position) {
      panner.setPosition(position.x, position.y, position.z);
    }

    const catGain = this.categoryGains.get(cat) ?? this.masterGain;

    source.connect(gainNode);
    gainNode.connect(panner);

    if (catCfg.reverb && this.reverbNode) {
      // Dry path
      panner.connect(catGain);
      // Wet (reverb) path
      const dryGain = this.ctx.createGain(); dryGain.gain.value = 0.7;
      const wetGain = this.ctx.createGain(); wetGain.gain.value = 0.3;
      panner.connect(dryGain); dryGain.connect(catGain);
      panner.connect(wetGain); wetGain.connect(this.reverbNode);
    } else {
      panner.connect(catGain);
    }

    source.start(0);

    const id = `snd_${++this.handleCounter}`;

    const handle: SoundHandle = {
      id, source, panner, gainNode, category: cat, entityId: opts.entityId,
      stop: () => {
        try { source.stop(); } catch (_) {}
        source.disconnect();
        gainNode.disconnect();
        panner.disconnect();
        this._releaseVoice(id);
      },
      setVolume: (v) => { gainNode.gain.value = Math.max(0, Math.min(1, v)); },
      setPosition: (pos) => { panner.setPosition(pos.x, pos.y, pos.z); },
    };

    this._registerVoice(id, handle, this._voiceImportance(cat, position, volume), loop);

    source.onended = () => { this._releaseVoice(id); };

    return handle;
  }

  playToneAt(
    frequency: number,
    position: { x: number; y: number; z: number },
    opts: ToneOptions = {},
  ): SoundHandle | null {
    if (!Number.isFinite(frequency) || frequency <= 0) {
      return null;
    }

    if (this.ctx.state === 'suspended') {
      requestAudioUnlock();
    }

    const cat = opts.category ?? 'ui';
    const catCfg = CATEGORY_DEFAULTS[cat] ?? { gain: 1, maxDist: 30, reverb: false };
    const loop = opts.loop ?? false;
    const volume = opts.volume ?? 1.0;
    if (!this._reserveVoice(cat, position, volume, loop)) return null;
    const source = this.ctx.createOscillator();
    const gainNode = this.ctx.createGain();
    const panner = this.ctx.createPanner();

    const now = this.ctx.currentTime;
    if (now - this._lastToneDiagAt > 3) {
      this._lastToneDiagAt = now;
      getEngineLogger().debug('AudioEngine', '[AUDIO-DIAG] Tone:', { cat, frequency: Math.round(frequency), loop, waveform: opts.waveform ?? 'triangle' });
    }

    const targetVol = Math.max(0.0001, opts.volume ?? 1.0);
    source.type = opts.waveform ?? 'triangle';
    source.frequency.value = frequency;
    gainNode.gain.setValueAtTime(0.0001, now);
    gainNode.gain.linearRampToValueAtTime(targetVol, now + 0.018);

    const maxDist = this._adjustedMaxDist(opts.maxDist ?? catCfg.maxDist);
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 1;
    panner.maxDistance = maxDist;
    panner.rolloffFactor = 2;
    panner.setPosition(position.x, position.y, position.z);

    const catGain = this.categoryGains.get(cat) ?? this.masterGain;

    source.connect(gainNode);
    gainNode.connect(panner);

    if (catCfg.reverb && this.reverbNode) {
      panner.connect(catGain);
      const dryGain = this.ctx.createGain(); dryGain.gain.value = 0.7;
      const wetGain = this.ctx.createGain(); wetGain.gain.value = 0.3;
      panner.connect(dryGain); dryGain.connect(catGain);
      panner.connect(wetGain); wetGain.connect(this.reverbNode);
    } else {
      panner.connect(catGain);
    }

    source.start(now);
    if (!loop) {
      const durationSeconds = Math.max(0.06, (opts.durationMs ?? 180) / 1000);
      const fadeStart = now + Math.max(0.02, durationSeconds - 0.03);
      gainNode.gain.setValueAtTime(targetVol, fadeStart);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, now + durationSeconds);
      source.stop(now + durationSeconds + 0.01);
    }

    const id = `snd_${++this.handleCounter}`;
    const handle: SoundHandle = {
      id,
      source,
      panner,
      gainNode,
      category: cat,
      entityId: opts.entityId,
      stop: () => {
        try { source.stop(); } catch (_) {}
        source.disconnect();
        gainNode.disconnect();
        panner.disconnect();
        this._releaseVoice(id);
      },
      setVolume: (v) => { gainNode.gain.value = Math.max(0, Math.min(1, v)); },
      setPosition: (pos) => { panner.setPosition(pos.x, pos.y, pos.z); },
    };

    this._registerVoice(id, handle, this._voiceImportance(cat, position, volume), loop);
    source.onended = () => { this._releaseVoice(id); };
    return handle;
  }

  /**
   * Reserve one protected music voice and provide a bounded output bus for a
   * synthesized score. The score may use several fixed channels internally,
   * but they share one loop voice in VOICE_POLICY and are all stopped with it.
   */
  startMusicSynth(volume = 1): MusicSynthVoice | null {
    if (this.ctx.state === 'suspended') requestAudioUnlock();
    const initialVolume = Math.max(0, Math.min(1, volume));
    if (!this._reserveVoice('music', null, initialVolume, true)) return null;

    const output = this.ctx.createGain();
    output.gain.value = initialVolume;
    output.connect(this.categoryGains.get('music') ?? this.masterGain);

    const panner = this.ctx.createPanner();
    panner.panningModel = 'equalpower';
    panner.setPosition(0, 0, 0);

    const carrier = this.ctx.createOscillator();
    const carrierGain = this.ctx.createGain();
    carrier.type = 'sine';
    carrier.frequency.value = 1;
    carrierGain.gain.value = 0;
    carrier.connect(carrierGain);
    carrierGain.connect(output);
    carrier.start(0);

    const id = `snd_${++this.handleCounter}`;
    const sources = new Set<AudioScheduledSourceNode>([carrier]);
    let stopped = false;
    const handle: SoundHandle = {
      id,
      source: carrier,
      panner,
      gainNode: output,
      category: 'music',
      stop: () => {
        if (stopped) return;
        stopped = true;
        for (const source of sources) {
          try { source.stop(); } catch (_) {}
          source.disconnect();
        }
        output.disconnect();
        panner.disconnect();
        this._releaseVoice(id);
      },
      setVolume: (value) => { output.gain.value = Math.max(0, Math.min(1, value)); },
      setPosition: () => {},
    };

    this._registerVoice(id, handle, this._voiceImportance('music', null, initialVolume), true);
    carrier.onended = () => this._releaseVoice(id);

    return {
      context: this.ctx,
      output,
      handle,
      registerSource: (source) => { sources.add(source); },
    };
  }

  private _buildCategoryGains(): void {
    for (const [cat, cfg] of Object.entries(CATEGORY_DEFAULTS)) {
      const g = this.ctx.createGain();
      g.gain.value = cfg.gain;
      g.connect(this.masterGain);
      this.categoryGains.set(cat as SoundCategory, g);
      this.categoryRestingGain.set(cat as SoundCategory, cfg.gain);
    }
  }

  private _buildReverb(): void {
    // Synthesise a basic impulse response (exponential decay noise)
    const sr       = this.ctx.sampleRate;
    const length   = sr * 1.5; // 1.5 second reverb tail
    const impulse  = this.ctx.createBuffer(2, length, sr);

    for (let c = 0; c < 2; c++) {
      const channel = impulse.getChannelData(c);
      for (let i = 0; i < length; i++) {
        channel[i] = (engineRandom.next() * 2 - 1) * Math.pow(1 - i / length, 2);
      }
    }

    this.reverbNode = this.ctx.createConvolver();
    this.reverbNode.buffer = impulse;
    this.reverbNode.connect(this.reverbGain);
  }

  private _adjustedMaxDist(base: number): number {
    // Fog density 0.04 → halve range; linear interpolation
    const fogScale = Math.max(0.2, 1 - this.fogDensity * 25);
    return base * fogScale;
  }

  /**
   * Full ±6.4% deterministic pitch window, scaled by `opts.pitchJitter`.
   *
   * The window comes from hashing two salts to a byte and mapping it onto
   * [-128, 127] * 0.0005. It is a pure function, so it allocates nothing and
   * costs one multiply — cheap enough to run on every pellet of a shotgun
   * blast without thinking about it.
   */
  private _resolvePitch(opts: SoundOptions): number {
    const base = opts.pitch ?? 1;
    const spread = opts.pitchJitter ?? 0;
    if (spread <= 0) return base;

    const saltA = opts.playbackSalt ?? this.jitterSequence++;
    const saltB = opts.playbackSaltB ?? 0;
    const byte = hash32Pair(saltA, saltB) & 0xff;
    return base * (1 + (byte - 128) * 0.0005 * spread);
  }
}
