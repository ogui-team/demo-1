/**
 * ANIMATION CLIP REGISTRY — runtime-authored clips keyed by model key.
 *
 * The external animation suite ("aistudio") authors clips against model keys
 * (e.g. `model_enemy_jungle_stalker`) and registers them here. The engine's
 * `AnimationSystem` then resolves them through `getAuthoredAnimationClips`,
 * so an imported `idle: 'anim_idle'` assignment actually has a clip to play.
 *
 * This is the SINGLE owner of runtime-registered authored clips. A second
 * registry of the same mapping is the second-owner drift shape from AGENTS.md
 * §3 — everything that wants to register or read clips comes here.
 *
 * Layering: this module lives in `2-systems/gameplay/systems/animation`, the
 * same layer as `GltfModelCache`. `GltfModelCache.getAuthoredAnimationClips`
 * consults this registry by `object.userData.assetRegistryKey`, so the
 * AnimationSystem's existing clip source needs no new wiring — clips appear
 * wherever authored-model clips already appear.
 */

import * as THREE from 'three';
import type {
  AnimationSuiteClipDefinition,
  AnimationSuiteClipRegistrationResult,
  AnimationSuiteTrackDefinition,
} from '@shared/contracts';

/** One registered clip, keyed by name within a model key. */
interface RegisteredClip {
  readonly clip: THREE.AnimationClip;
  readonly definition: AnimationSuiteClipDefinition;
}

/** Per-model-key bucket of registered clips. */
interface KeyClipBucket {
  readonly key: string;
  readonly clips: Map<string, RegisteredClip>;
}

const buckets = new Map<string, KeyClipBucket>();

function bucketFor(key: string): KeyClipBucket {
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = { key, clips: new Map() };
    buckets.set(key, bucket);
  }
  return bucket;
}

function buildTrack(def: AnimationSuiteTrackDefinition): THREE.KeyframeTrack {
  let interpolation: THREE.InterpolationModes = THREE.InterpolateLinear;
  if (def.valueSize === 4) interpolation = THREE.InterpolateLinear;
  return new THREE.KeyframeTrack(def.target, def.times, def.values, interpolation);
}

function buildClip(clipDef: AnimationSuiteClipDefinition): THREE.AnimationClip {
  const tracks = clipDef.tracks.map(buildTrack);
  return new THREE.AnimationClip(clipDef.name, clipDef.duration, tracks);
}

/**
 * Register authored clips against a model key, replacing any previously
 * registered clips for that key.
 *
 * Returns a `AnimationSuiteClipRegistrationResult` the suite (or the UI
 * reflecting it) can read: which clips were registered, which were rejected
 * and why, and any schema errors. Unknown input stays observable.
 */
export function registerClipsForKey(
  key: string,
  clipDefs: readonly AnimationSuiteClipDefinition[],
): AnimationSuiteClipRegistrationResult {
  const result: AnimationSuiteClipRegistrationResult = {
    accepted: true,
    key,
    registered: 0,
    rejected: [],
    errors: [],
  };

  if (typeof key !== 'string' || key.length === 0) {
    result.accepted = false;
    result.errors.push('model key is required');
    return result;
  }

  if (!Array.isArray(clipDefs)) {
    result.accepted = false;
    result.errors.push('clips must be an array');
    return result;
  }

  const bucket = bucketFor(key);
  bucket.clips.clear();

  for (const clipDef of clipDefs) {
    if (!clipDef || typeof clipDef !== 'object' || Array.isArray(clipDef)) {
      result.rejected.push({ clipName: String(clipDef ?? '<unknown>'), reason: 'not a clip definition' });
      continue;
    }

    if (typeof clipDef.name !== 'string' || clipDef.name.length === 0) {
      result.rejected.push({ clipName: '<unknown>', reason: 'clip name is required' });
      continue;
    }

    if (typeof clipDef.duration !== 'number' || !Number.isFinite(clipDef.duration) || clipDef.duration <= 0) {
      result.rejected.push({ clipName: clipDef.name, reason: 'duration must be a positive number' });
      continue;
    }

    if (!Array.isArray(clipDef.tracks) || clipDef.tracks.length === 0) {
      result.rejected.push({ clipName: clipDef.name, reason: 'clip must have at least one track' });
      continue;
    }

    let tracksValid = true;
    for (const track of clipDef.tracks) {
      const times = track.times;
      const values = track.values;
      const isArrayLike = (v: unknown) =>
        v != null && typeof v === 'object' && typeof (v as { length?: unknown }).length === 'number';
      if (
        typeof track.target !== 'string' ||
        track.target.length === 0 ||
        !isArrayLike(times) ||
        !isArrayLike(values) ||
        times.length === 0 ||
        values.length === 0 ||
        (track.valueSize !== 1 && track.valueSize !== 3 && track.valueSize !== 4) ||
        values.length !== times.length * track.valueSize
      ) {
        tracksValid = false;
        break;
      }
    }
    if (!tracksValid) {
      result.rejected.push({ clipName: clipDef.name, reason: 'track targets, times and values are malformed' });
      continue;
    }

    try {
      const clip = buildClip(clipDef);
      bucket.clips.set(clipDef.name, { clip, definition: clipDef });
      result.registered += 1;
    } catch (error) {
      result.rejected.push({
        clipName: clipDef.name,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (result.registered === 0 && result.rejected.length > 0) {
    result.accepted = false;
  }

  return result;
}

/** The registered clips for a model key, or empty when none are registered. */
export function getClipsForKey(key: string): readonly THREE.AnimationClip[] {
  const bucket = buckets.get(key);
  if (!bucket) return [];
  return [...bucket.clips.values()].map((entry) => entry.clip);
}

/** The clip definitions for a model key, or empty when none are registered. */
export function getClipDefinitionsForKey(key: string): readonly AnimationSuiteClipDefinition[] {
  const bucket = buckets.get(key);
  if (!bucket) return [];
  return [...bucket.clips.values()].map((entry) => entry.definition);
}

/** True when any clips are registered for a model key. */
export function hasClipsForKey(key: string): boolean {
  const bucket = buckets.get(key);
  return Boolean(bucket && bucket.clips.size > 0);
}

/** Remove all registered clips for a model key. */
export function unregisterClipsForKey(key: string): void {
  buckets.delete(key);
}

/** Every model key that has registered clips. */
export function listClipKeys(): string[] {
  return [...buckets.keys()].sort();
}

/** The number of model keys with registered clips — diagnostic surface. */
export function getClipRegistryStats(): { keys: number; clips: number } {
  let clips = 0;
  for (const bucket of buckets.values()) clips += bucket.clips.size;
  return { keys: buckets.size, clips };
}

/** Release every registered clip. Called at teardown. */
export function clearClipRegistry(): void {
  buckets.clear();
}
