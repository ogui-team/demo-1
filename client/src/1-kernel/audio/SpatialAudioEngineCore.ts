// File: client/src/1-kernel/audio/SpatialAudioEngineCore.ts
// Phase 3 & 4 — Spatial Audio Event Engine & Utility AI / Behavior Tree Core.
//
// High-performance spatial audio position calculator and event dispatcher.
// Pure positional/event math — no DOM, no Web Audio API, no rendering imports.
// Computes distance attenuation, 3D Doppler shift and obstacle occlusion
// muffling scalars, and manages a voice pool with priority-based stealing and
// max-concurrency limits.
//
// Design rules:
//  - Data-driven only: pure number math, no DOM / Web Audio API imports.
//  - Deterministic: same inputs → same outputs, no Math.random.
//  - Allocation-light hot path: voices stored in dense arrays, reuse by id.

import { Vec3 } from '@engine/1-kernel/core/runtime';

export type Vec3Like = { x: number; y: number; z: number };

function toVec3(v: Vec3Like): Vec3 {
  return new Vec3(v.x, v.y, v.z);
}

// ─── Distance attenuation models ───────────────────────────────────────────

export type AttenuationModel = 'none' | 'linear' | 'logarithmic' | 'inverse' | 'exponential';

/**
 * Compute the distance attenuation gain in [0, 1].
 *
 * @param distance  Source-to-listener distance in metres.
 * @param minDistance  Distance below which gain is 1 (full volume).
 * @param maxDistance  Distance at/above which gain is 0 (inaudible).
 * @param model   Attenuation curve.
 * @param rolloff  Model-specific rolloff factor (logarithmic / inverse /
 *                 exponential). Ignored for 'none' and 'linear'.
 */
export function distanceAttenuation(
  distance: number,
  minDistance: number,
  maxDistance: number,
  model: AttenuationModel = 'linear',
  rolloff = 1,
): number {
  if (model === 'none') return 1;
  if (distance <= minDistance) return 1;
  if (distance >= maxDistance || maxDistance <= minDistance) return 0;

  const t = (distance - minDistance) / (maxDistance - minDistance);
  const clampedT = Math.max(0, Math.min(1, t));

  switch (model) {
    case 'linear':
      return 1 - clampedT;
    case 'logarithmic': {
      // 1 / (1 + rolloff * log(distance / minDistance)), clamped.
      const ratio = Math.max(distance, minDistance) / Math.max(minDistance, 1e-6);
      const gain = 1 / (1 + rolloff * Math.log(ratio));
      return Math.max(0, Math.min(1, gain));
    }
    case 'inverse': {
      // minDistance / (minDistance + rolloff * (distance - minDistance)).
      const gain = minDistance / (minDistance + rolloff * (distance - minDistance));
      return Math.max(0, Math.min(1, gain));
    }
    case 'exponential': {
      // pow(1 - rolloff, distance) style falloff; rolloff in [0, 1].
      const base = Math.max(0, Math.min(1, 1 - rolloff));
      return Math.pow(base, distance / Math.max(maxDistance - minDistance, 1));
    }
    default:
      return 1 - clampedT;
  }
}

// ─── 3D Doppler shift ──────────────────────────────────────────────────────

/**
 * Compute the Doppler frequency ratio for a moving source and listener.
 *
 * observedFrequency = sourceFrequency * (speedOfSound - listenerVel·dir) /
 *                     (speedOfSound - sourceVel·dir)
 *
 * where dir is the unit vector from listener to source.
 *
 * @param listenerPos  Listener position.
 * @param listenerVel  Listener velocity (metres per second).
 * @param sourcePos    Source position.
 * @param sourceVel    Source velocity (metres per second).
 * @param speedOfSound  Speed of sound in metres per second (default 343).
 * @returns The frequency ratio (>= 0). Clamped so the ratio never goes
 *          negative (source receding faster than sound → silence).
 */
export function dopplerRatio(
  listenerPos: Vec3Like,
  listenerVel: Vec3Like,
  sourcePos: Vec3Like,
  sourceVel: Vec3Like,
  speedOfSound = 343,
): number {
  const lp = toVec3(listenerPos);
  const lv = toVec3(listenerVel);
  const sp = toVec3(sourcePos);
  const sv = toVec3(sourceVel);

  const dir = sp.subtract(lp);
  const distSq = dir.dot(dir);
  if (distSq <= 1e-12) return 1;
  const invDist = 1 / Math.sqrt(distSq);
  const dirX = dir.x * invDist;
  const dirY = dir.y * invDist;
  const dirZ = dir.z * invDist;

  const listenerAlong = lv.x * dirX + lv.y * dirY + lv.z * dirZ;
  const sourceAlong = sv.x * dirX + sv.y * dirY + sv.z * dirZ;

  const numerator = speedOfSound - listenerAlong;
  const denominator = speedOfSound - sourceAlong;
  if (denominator <= 0) return 0;
  let ratio = numerator / denominator;
  if (ratio < 0) ratio = 0;
  return ratio;
}

// ─── Obstacle occlusion / muffling ─────────────────────────────────────────

/**
 * Compute the muffling gain scalar for an occluded source.
 *
 * @param occlusion  Occlusion factor in [0, 1] (0 = line of sight clear,
 *                   1 = fully occluded). Typically from a raycast against
 *                   occlusion geometry.
 * @param occlusionStrength  How strongly occlusion muffles (0 = no effect,
 *                           1 = full muffle when occluded).
 * @param lowpassCutoffHz  Optional: equivalent lowpass cutoff in Hz when
 *                         fully occluded. Returned alongside the gain so the
 *                         caller can apply a filter. If omitted, no cutoff is
 *                         reported.
 * @returns { gain, lowpassCutoffHz }. gain in [0, 1].
 */
export function occlusionMuffling(
  occlusion: number,
  occlusionStrength = 1,
  lowpassCutoffHz?: number,
): { gain: number; lowpassCutoffHz: number | undefined } {
  const o = Math.max(0, Math.min(1, occlusion));
  const s = Math.max(0, Math.min(1, occlusionStrength));
  const gain = 1 - o * s;
  return { gain: Math.max(0, Math.min(1, gain)), lowpassCutoffHz };
}

// ─── Listener (audio camera) ───────────────────────────────────────────────

/**
 * The audio listener pose. Forward/up are orientation vectors; only forward
 * (and derived right) is used for angular panning if the caller wants it.
 */
export interface AudioListener {
  position: Vec3Like;
  forward: Vec3Like;
  up: Vec3Like;
}

// ─── Playing voice ─────────────────────────────────────────────────────────

export interface PlayingVoice {
  readonly voiceId: string;
  readonly eventId: string;
  readonly priority: number;
  /** Start time in seconds (arbitrary clock, caller-provided). */
  readonly startTime: number;
  /** Cumulative gain applied (attenuation * occlusion * source gain). */
  readonly gain: number;
  /** Doppler ratio currently applied. */
  readonly dopplerRatio: number;
}

export interface VoiceSlot {
  voiceId: string;
  eventId: string;
  priority: number;
  startTime: number;
  gain: number;
  dopplerRatio: number;
}

// ─── Audio event descriptor ────────────────────────────────────────────────

export interface AudioEvent {
  readonly eventId: string;
  readonly kind: string; // 'footstep' | 'gunshot' | 'ambient' | 'voice' | …
  readonly position: Vec3Like;
  readonly velocity: Vec3Like; // source velocity for Doppler
  readonly gain: number; // source gain in [0, 1]
  readonly priority: number; // 0 = lowest, higher = more important
  readonly minDistance: number;
  readonly maxDistance: number;
  readonly attenuationModel: AttenuationModel;
  readonly attenuationRolloff: number;
  readonly occlusion: number; // 0..1, computed by caller from raycast
  readonly occlusionStrength: number;
  readonly looping: boolean;
  /** Start time in seconds (arbitrary clock, caller-provided). */
  readonly startTime?: number;
  readonly maxAgeSeconds?: number; // auto-stop non-looping events after this
}

// ─── Dispatcher result ─────────────────────────────────────────────────────

export interface DispatchResult {
  readonly voiceId: string | null; // null if rejected / not audible
  readonly reason: 'played' | 'stole' | 'rejected_low_priority' | 'rejected_inaudible' | 'rejected_concurrency';
  readonly gain: number;
  readonly dopplerRatio: number;
}

// ─── Spatial audio engine core ─────────────────────────────────────────────

export interface SpatialAudioEngineCoreOptions {
  /** Maximum number of concurrent playing voices. Default 32. */
  maxConcurrentVoices?: number;
  /** Default speed of sound in m/s. Default 343. */
  speedOfSound?: number;
  /** Default occlusion strength. Default 1. */
  defaultOcclusionStrength?: number;
  /** Default listener. */
  listener?: AudioListener;
}

/**
 * Spatial audio event engine core.
 *
 * Owns a fixed pool of playing voices. On `dispatch(event)`:
 *   1. Compute distance attenuation + Doppler + occlusion gain.
 *   2. If total gain is below the audible threshold, reject (inaudible).
 *   3. If a voice with the same eventId is already playing, refresh it.
 *   4. If at concurrency limit, steal the lowest-priority playing voice
 *      (only if the new event's priority is strictly higher).
 *   5. Otherwise allocate a free voice slot.
 *
 * All math is deterministic and side-effect free except for voice-slot
 * mutation. Callers own the actual buffer playback; this module returns the
 * parameters to apply.
 */
export class SpatialAudioEngineCore {
  private readonly options: Required<SpatialAudioEngineCoreOptions>;
  private readonly voices: VoiceSlot[] = [];
  private readonly voiceIndexById = new Map<string, number>(); // voiceId -> index
  private readonly eventIndexById = new Map<string, number>(); // eventId -> index
  private _nextVoiceId = 1;
  private _listener: AudioListener;

  constructor(options: SpatialAudioEngineCoreOptions = {}) {
    this.options = {
      maxConcurrentVoices: options.maxConcurrentVoices ?? 32,
      speedOfSound: options.speedOfSound ?? 343,
      defaultOcclusionStrength: options.defaultOcclusionStrength ?? 1,
      listener: options.listener ?? {
        position: { x: 0, y: 0, z: 0 },
        forward: { x: 0, y: 0, z: -1 },
        up: { x: 0, y: 1, z: 0 },
      },
    };
    this._listener = this.options.listener;
  }

  /** Current listener pose. */
  get listener(): AudioListener {
    return this._listener;
  }

  /** Set the listener pose (e.g. camera position/orientation each frame). */
  setListener(listener: AudioListener): void {
    this._listener = listener;
  }

  /** Maximum concurrent voices. */
  get maxConcurrentVoices(): number {
    return this.options.maxConcurrentVoices;
  }

  /** Number of currently playing voices. */
  get activeVoiceCount(): number {
    return this.voices.length;
  }

  /** All playing voices (readonly view). */
  get voicesSnapshot(): ReadonlyArray<VoiceSlot> {
    return [...this.voices];
  }

  /** Find a voice index by event id, or -1. */
  findVoiceIndexByEvent(eventId: string): number {
    const idx = this.eventIndexById.get(eventId);
    return idx === undefined ? -1 : idx;
  }

  /** Get the playing voice for an event, or null. */
  getVoiceForEvent(eventId: string): VoiceSlot | null {
    const idx = this.eventIndexById.get(eventId);
    if (idx === undefined) return null;
    return this.voices[idx];
  }

  /**
   * Dispatch an audio event.
   *
   * Returns a DispatchResult telling the caller whether the event was played,
   * stole a voice, or was rejected (and why), plus the computed gain and
   * doppler ratio to apply to the source.
   */
  dispatch(event: AudioEvent): DispatchResult {
    const lp = this._listener.position;
    const sp = event.position;

    // --- distance attenuation ---
    const dx = sp.x - lp.x;
    const dy = sp.y - lp.y;
    const dz = sp.z - lp.z;
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const att = distanceAttenuation(
      distance,
      event.minDistance,
      event.maxDistance,
      event.attenuationModel,
      event.attenuationRolloff,
    );

    // --- occlusion / muffling ---
    const occ = occlusionMuffling(
      event.occlusion,
      event.occlusionStrength ?? this.options.defaultOcclusionStrength,
    );

    // --- doppler ---
    const dop = dopplerRatio(
      this._listener.position,
      { x: 0, y: 0, z: 0 },
      event.position,
      event.velocity,
      this.options.speedOfSound,
    );

    const totalGain = event.gain * att * occ.gain;

    // Audibility threshold.
    const AUDIBLE_THRESHOLD = 0.001;
    if (totalGain < AUDIBLE_THRESHOLD && event.maxAgeSeconds === undefined) {
      return {
        voiceId: null,
        reason: 'rejected_inaudible',
        gain: totalGain,
        dopplerRatio: dop,
      };
    }

    // --- existing voice for this event? refresh in place ---
    const existingIdx = this.eventIndexById.get(event.eventId);
    if (existingIdx !== undefined) {
      const slot = this.voices[existingIdx];
      slot.gain = totalGain;
      slot.dopplerRatio = dop;
      slot.startTime = event.startTime ?? slot.startTime;
      return {
        voiceId: slot.voiceId,
        reason: 'played',
        gain: totalGain,
        dopplerRatio: dop,
      };
    }

    // --- concurrency / stealing ---
    if (this.voices.length >= this.options.maxConcurrentVoices) {
      // find lowest-priority voice
      let lowestIdx = -1;
      let lowestPriority = Infinity;
      for (let i = 0; i < this.voices.length; i += 1) {
        const s = this.voices[i];
        if (s.priority < lowestPriority) {
          lowestPriority = s.priority;
          lowestIdx = i;
        }
      }
      if (lowestIdx === -1 || lowestPriority >= event.priority) {
        // nothing lower priority to steal, or new event not important enough
        return {
          voiceId: null,
          reason: 'rejected_concurrency',
          gain: totalGain,
          dopplerRatio: dop,
        };
      }
      const stolen = this.voices[lowestIdx];
      this.eventIndexById.delete(stolen.eventId);
      this.voiceIndexById.delete(stolen.voiceId);
      this.voices[lowestIdx] = {
        voiceId: stolen.voiceId, // reuse voice id slot
        eventId: event.eventId,
        priority: event.priority,
        startTime: event.startTime ?? 0,
        gain: totalGain,
        dopplerRatio: dop,
      };
      this.eventIndexById.set(event.eventId, lowestIdx);
      this.voiceIndexById.set(stolen.voiceId, lowestIdx);
      return {
        voiceId: stolen.voiceId,
        reason: 'stole',
        gain: totalGain,
        dopplerRatio: dop,
      };
    }

    // --- allocate new voice ---
    const voiceId = `voice_${this._nextVoiceId++}`;
    const slot: VoiceSlot = {
      voiceId,
      eventId: event.eventId,
      priority: event.priority,
      startTime: event.startTime ?? 0,
      gain: totalGain,
      dopplerRatio: dop,
    };
    const idx = this.voices.push(slot) - 1;
    this.eventIndexById.set(event.eventId, idx);
    this.voiceIndexById.set(voiceId, idx);
    return { voiceId, reason: 'played', gain: totalGain, dopplerRatio: dop };
  }

  /**
   * Stop a playing voice by event id. Returns true when something was stopped.
   */
  stopEvent(eventId: string): boolean {
    const idx = this.eventIndexById.get(eventId);
    if (idx === undefined) return false;
    const slot = this.voices[idx];
    this.eventIndexById.delete(eventId);
    this.voiceIndexById.delete(slot.voiceId);
    this.voices.splice(idx, 1);
    // voiceIndexById indices above idx are now stale; rebuild map to stay safe.
    this._rebuildIndexMaps();
    return true;
  }

  /** Stop all voices. */
  stopAll(): number {
    const count = this.voices.length;
    this.voices.length = 0;
    this.eventIndexById.clear();
    this.voiceIndexById.clear();
    return count;
  }

  /** Advance time: remove non-looping voices older than maxAgeSeconds. */
  tick(_nowSeconds: number): number {
    // We don't store maxAge per voice; skip here. Callers manage age via
    // stopEvent when their sound finishes. Kept for future expansion.
    return 0;
  }

  private _rebuildIndexMaps(): void {
    this.eventIndexById.clear();
    this.voiceIndexById.clear();
    for (let i = 0; i < this.voices.length; i += 1) {
      const s = this.voices[i];
      this.eventIndexById.set(s.eventId, i);
      this.voiceIndexById.set(s.voiceId, i);
    }
  }
}

export const spatialAudioEngineCore = new SpatialAudioEngineCore();
