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

interface CategoryConfig {
  gain:    number;   // 0..1
  maxDist: number;   // world units
  reverb:  boolean;  // use convolver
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
  private handleCounter = 0;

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
        console.warn(`[AudioEngine] Failed to load "${key}" from ${url}:`, err);
      }
    });
    await Promise.all(tasks);
    console.log(`[AudioEngine] Preloaded ${this.buffers.size} sounds`);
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

  stopAll(category?: SoundCategory): void {
    for (const [id, handle] of this.activeSounds) {
      if (!category || handle.category === category) {
        handle.stop();
        this.activeSounds.delete(id);
      }
    }
  }

  stopEntity(entityId: string): void {
    for (const [id, handle] of this.activeSounds) {
      if (handle.entityId === entityId) {
        handle.stop();
        this.activeSounds.delete(id);
      }
    }
  }

  // ─── Listener (Camera) ─────────────────────────────────────────────────────

  setListenerPosition(position: { x: number; y: number; z: number }, rotation?: THREE.Euler): void {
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

  setMasterVolume(v: number): void { this.masterGain.gain.value = Math.max(0, Math.min(1, v)); }

  setCategoryVolume(cat: SoundCategory, v: number): void {
    const gain = this.categoryGains.get(cat);
    const clamped = Math.max(0, Math.min(1, v));
    this.categoryRestingGain.set(cat, clamped);
    if (gain) gain.gain.value = clamped;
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
    if (h) { h.stop(); this.activeSounds.delete(handleId); }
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
      console.warn(`[AudioEngine] Sound "${soundKey}" not loaded`);
      return null;
    }

    if (this.ctx.state === 'suspended') {
      requestAudioUnlock();
    }

    const cat   = opts.category ?? 'ui';
    const catCfg = CATEGORY_DEFAULTS[cat] ?? { gain: 1, maxDist: 30, reverb: false };

    // Graph: source → gainNode → panner → categoryGain → masterGain
    const source   = this.ctx.createBufferSource();
    const gainNode = this.ctx.createGain();
    const panner   = this.ctx.createPanner();

    source.buffer             = buffer;
    source.loop               = opts.loop ?? false;
    source.playbackRate.value = this._resolvePitch(opts);

    gainNode.gain.value = opts.volume ?? 1.0;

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
      },
      setVolume: (v) => { gainNode.gain.value = Math.max(0, Math.min(1, v)); },
      setPosition: (pos) => { panner.setPosition(pos.x, pos.y, pos.z); },
    };

    this.activeSounds.set(id, handle);

    source.onended = () => { this.activeSounds.delete(id); };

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
    const source = this.ctx.createOscillator();
    const gainNode = this.ctx.createGain();
    const panner = this.ctx.createPanner();

    source.type = opts.waveform ?? 'triangle';
    source.frequency.value = frequency;
    gainNode.gain.value = opts.volume ?? 1.0;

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

    source.start(0);
    if (!opts.loop) {
      const durationSeconds = Math.max(0.05, (opts.durationMs ?? 180) / 1000);
      source.stop(this.ctx.currentTime + durationSeconds);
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
      },
      setVolume: (v) => { gainNode.gain.value = Math.max(0, Math.min(1, v)); },
      setPosition: (pos) => { panner.setPosition(pos.x, pos.y, pos.z); },
    };

    this.activeSounds.set(id, handle);
    source.onended = () => { this.activeSounds.delete(id); };
    return handle;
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
