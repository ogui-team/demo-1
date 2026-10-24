/**
 * ANIMATION CLIP REGISTRY — runtime-authored clips keyed by model key.
 *
 * The registry is the single owner of runtime-registered authored clips.
 * This suite pins: registration replaces per key, malformed clips are
 * rejected (not silently dropped), lookups return real playable clips, and
 * clear/unregister behave as documented.
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  registerClipsForKey,
  getClipsForKey,
  getClipDefinitionsForKey,
  hasClipsForKey,
  unregisterClipsForKey,
  listClipKeys,
  getClipRegistryStats,
  clearClipRegistry,
} from '../../../../../../client/src/2-systems/gameplay/systems/animation/AnimationClipRegistry';
import type { AnimationSuiteClipDefinition } from '@shared/contracts';

/** A minimal valid clip: one rotation track on `LeftArm.rotation`. */
function makeClipDef(
  name = 'anim_idle',
  duration = 1,
  overrides: Partial<AnimationSuiteClipDefinition> = {},
): AnimationSuiteClipDefinition {
  return {
    name,
    duration,
    loop: true,
    speed: 1,
    tracks: [
      {
        target: 'LeftArm.rotation',
        times: new Float32Array([0, duration]).slice() as unknown as number[],
        values: new Float32Array([0, 0, 0, 1, 0, 0.7071, 0, 0.7071]).slice() as unknown as number[],
        valueSize: 4,
      },
    ],
    ...overrides,
  };
}

function makeRotationTrack(
  target = 'LeftArm.rotation',
  times = [0, 1] as number[],
  values = [0, 0, 0, 1, 0, 0.7071, 0, 0.7071] as number[],
): ReturnType<typeof makeClipDef>['tracks'][number] {
  return { target, times, values, valueSize: 4 };
}

describe('AnimationClipRegistry', () => {
  afterEach(() => {
    clearClipRegistry();
  });

  it('registers playable clips for a model key', () => {
    const result = registerClipsForKey('model_enemy_stalker', [makeClipDef('anim_idle')]);

    expect(result.accepted).toBe(true);
    expect(result.registered).toBe(1);
    expect(result.rejected).toEqual([]);
    expect(result.errors).toEqual([]);

    const clips = getClipsForKey('model_enemy_stalker');
    expect(clips).toHaveLength(1);
    expect(clips[0].name).toBe('anim_idle');
    expect(clips[0].duration).toBe(1);
    expect(clips[0].tracks.length).toBeGreaterThan(0);

    // The clip really plays through a mixer bound to a hierarchy with that node.
    const root = new THREE.Group();
    const arm = new THREE.Object3D();
    arm.name = 'LeftArm';
    root.add(arm);
    const mixer = new THREE.AnimationMixer(root);
    const action = mixer.clipAction(clips[0]);
    action.play();
    expect(() => mixer.update(0.5)).not.toThrow();
  });

  it('registers multiple clips under one key', () => {
    const result = registerClipsForKey('model_enemy_stalker', [
      makeClipDef('anim_idle'),
      makeClipDef('anim_walk'),
      makeClipDef('anim_attack'),
    ]);

    expect(result.accepted).toBe(true);
    expect(result.registered).toBe(3);
    expect(getClipsForKey('model_enemy_stalker').map((c) => c.name).sort()).toEqual([
      'anim_attack',
      'anim_idle',
      'anim_walk',
    ]);
    expect(hasClipsForKey('model_enemy_stalker')).toBe(true);
  });

  it('re-registering a key replaces prior clips (no drift / duplicate owner)', () => {
    registerClipsForKey('model_enemy_stalker', [makeClipDef('anim_idle')]);
    const second = registerClipsForKey('model_enemy_stalker', [makeClipDef('anim_walk')]);

    expect(second.accepted).toBe(true);
    expect(second.registered).toBe(1);
    expect(getClipsForKey('model_enemy_stalker').map((c) => c.name)).toEqual(['anim_walk']);
  });

  it('rejects malformed clip definitions without registering anything', () => {
    const result = registerClipsForKey('model_enemy_stalker', [
      makeClipDef('anim_idle'),
      { ...makeClipDef('bad_no_tracks'), tracks: [] },
      { ...makeClipDef('bad_duration'), duration: -1 },
      { ...makeClipDef('bad_track'), tracks: [{ ...makeRotationTrack(), values: [0, 0, 0, 1] }] },
    ]);

    expect(result.accepted).toBe(true); // partial success: one valid, three rejected
    expect(result.registered).toBe(1); // only the valid one
    expect(result.rejected.length).toBe(3);
    expect(result.rejected.map((r) => r.clipName).sort()).toEqual([
      'bad_duration',
      'bad_no_tracks',
      'bad_track',
    ]);
    // The bad clips did not register at all.
    expect(getClipsForKey('model_enemy_stalker').map((c) => c.name)).toEqual(['anim_idle']);
  });

  it('rejects an empty key', () => {
    const result = registerClipsForKey('', [makeClipDef('anim_idle')]);
    expect(result.accepted).toBe(false);
    expect(result.registered).toBe(0);
    expect(getClipsForKey('')).toEqual([]);
  });

  it('returns empty and false for unknown keys', () => {
    expect(getClipsForKey('model_never_registered')).toEqual([]);
    expect(getClipDefinitionsForKey('model_never_registered')).toEqual([]);
    expect(hasClipsForKey('model_never_registered')).toBe(false);
  });

  it('unregisterClipsForKey removes a key entirely', () => {
    registerClipsForKey('model_a', [makeClipDef('anim_idle')]);
    registerClipsForKey('model_b', [makeClipDef('anim_idle')]);

    unregisterClipsForKey('model_a');

    expect(getClipsForKey('model_a')).toEqual([]);
    expect(hasClipsForKey('model_a')).toBe(false);
    expect(getClipsForKey('model_b')).toHaveLength(1);
    expect(listClipKeys()).toEqual(['model_b']);
  });

  it('clearClipRegistry removes every key', () => {
    registerClipsForKey('model_a', [makeClipDef('anim_idle')]);
    registerClipsForKey('model_b', [makeClipDef('anim_walk')]);

    clearClipRegistry();

    expect(getClipsForKey('model_a')).toEqual([]);
    expect(getClipsForKey('model_b')).toEqual([]);
    expect(listClipKeys()).toEqual([]);
    expect(getClipRegistryStats()).toEqual({ keys: 0, clips: 0 });
  });

  it('stats report key and clip counts', () => {
    registerClipsForKey('model_a', [makeClipDef('idle'), makeClipDef('walk')]);
    registerClipsForKey('model_b', [makeClipDef('idle')]);

    expect(getClipRegistryStats()).toEqual({ keys: 2, clips: 3 });
  });
});
