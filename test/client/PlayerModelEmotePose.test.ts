// W1.3 — the CLIENT half of the emote pose channel: `PlayerModelSystem`
// blending `playEmote` poses.
//
// WHY THIS HALF HAS ITS OWN SUITE
// -------------------------------
// The server suite proves the pose is ROUTED. This one proves it is DRAWN:
// that `playEmote` moves the actual rig, that an expired or interrupted emote
// DECAYS back to the rest pose instead of freezing mid-wave, and that
// movement cancels the pose on the spot — the property that stops a player
// from sliding around the square frozen in a salute.
//
// Time is a controllable spy, not a sleep: the blend and the expiry are
// wall-clock driven (`performance.now`), and a test that waited real seconds
// would be slow and flaky instead of exact.

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { Entity } from '@engine/1-kernel/core/Entity';
import { PlayerModelSystem } from '@engine/2-systems/gameplay/game/PlayerModelSystem';
import { AvatarRig } from '@engine/2-systems/gameplay/game/AvatarBuilder';

interface Harness {
  system: PlayerModelSystem;
  scene: THREE.Scene;
  advance(ms: number): void;
}

function makeHarness(): Harness {
  const scene = new THREE.Scene();
  const state = new Map<string, unknown>();
  const system = new PlayerModelSystem(
    scene,
    {
      createEntity: (type, initialData) => new Entity(`entity-${type}`, type, initialData as never),
      destroyEntity: () => {},
    },
    { syncEntity: () => {} },
    {
      set: (path, value) => { state.set(path, value); },
      get: (path) => state.get(path),
      subscribe: () => () => {},
    },
  );

  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);

  return {
    system,
    scene,
    advance(ms: number) {
      now += ms;
      system.update(1 / 60);
    },
  };
}

const CENTRE = { x: 10, y: 3, z: 20 };
const NO_ROTATION = { x: 0, y: 0, z: 0 };

function rigOf(harness: Harness, playerId: string): AvatarRig {
  const group = harness.system.getGroup(playerId)!;
  return group.userData.avatarRig as AvatarRig;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PlayerModelSystem — emote poses', () => {
  it('blends a wave in over several frames instead of snapping', () => {
    const harness = makeHarness();
    harness.system.spawnPlayer('remote-1', CENTRE, NO_ROTATION);
    harness.system.playEmote('remote-1', 'wave', 4_000);

    const rig = rigOf(harness, 'remote-1');
    const restZ = rig.rightArm.rotation.z;
    harness.advance(16);
    const early = rig.rightArm.rotation.z;
    expect(early).toBeGreaterThan(restZ); // part-way in

    for (let i = 0; i < 60; i += 1) harness.advance(16);
    const full = rig.rightArm.rotation.z;
    expect(full).toBeGreaterThan(2.0); // essentially raised
    expect(full).toBeGreaterThan(early);
  });

  it('decays back to the rest pose after the emote expires', () => {
    // The property a snap-based implementation cannot fake: the body settles.
    // A long duration keeps the "seated" window open while the blend ramps;
    // the clock is then jumped past the expiry and the blend decays over the
    // following frames.
    const harness = makeHarness();
    harness.system.spawnPlayer('remote-1', CENTRE, NO_ROTATION);
    harness.system.playEmote('remote-1', 'sit', 60_000);
    const rig = rigOf(harness, 'remote-1');

    for (let i = 0; i < 40; i += 1) harness.advance(16);
    expect(rig.leftLeg.rotation.x).toBeLessThan(-0.8); // seated

    // Jump the clock past the expiry (60 s + margin), then let the decay run.
    harness.advance(61_000);
    for (let i = 0; i < 60; i += 1) harness.advance(16);
    expect(rig.leftLeg.rotation.x).toBeCloseTo(0, 2); // standing again
  });

  it('cancels the pose the moment the player moves — on every client', () => {
    // The planar speed is REPLICATED, so the gate runs on observers too: a
    // player who walks out of a wave reads as walking on every screen. The
    // state is cleared, so stopping again does not resume the wave.
    const harness = makeHarness();
    harness.system.setSnapshotInterpolationDelayMs(0);
    harness.system.spawnPlayer('remote-1', CENTRE, NO_ROTATION);
    harness.system.playEmote('remote-1', 'salute', 60_000);
    const rig = rigOf(harness, 'remote-1');

    for (let i = 0; i < 10; i += 1) harness.advance(16);
    expect(rig.rightArm.rotation.x).toBeLessThan(-1.0); // saluting

    // Move 2 m in one frame. The snapshot lands immediately (delay 0), but
    // the position INTERPOLATES toward it — the planar speed crosses the
    // threshold within a few frames, so the gate gets its frames.
    harness.system.syncFromPayload([
      { id: 'remote-1', position: { x: CENTRE.x + 2, y: CENTRE.y, z: CENTRE.z }, rotation: NO_ROTATION },
    ]);
    for (let i = 0; i < 30; i += 1) harness.advance(16);

    const group = harness.system.getGroup('remote-1')!;
    expect(group.userData.emoteId ?? null).toBeNull();
    expect(rig.rightArm.rotation.x).toBeCloseTo(0, 1); // arm back down (decayed)
  });

  it('ignores an unknown emote id instead of freezing on a half-pose', () => {
    // The wire is untyped JSON; playEmote is the last guard before the rig.
    const harness = makeHarness();
    harness.system.spawnPlayer('remote-1', CENTRE, NO_ROTATION);
    const rig = rigOf(harness, 'remote-1');

    harness.system.playEmote('remote-1', 'dance' as never, 4_000);
    harness.advance(16);
    harness.advance(16);
    // 'dance' IS valid — the invalid one must be a no-op:
    harness.system.playEmote('remote-1', 'fly' as never, 4_000);
    for (let i = 0; i < 10; i += 1) harness.advance(16);

    const group = harness.system.getGroup('remote-1')!;
    expect(group.userData.emoteId).toBe('dance');
    expect(group.userData.emoteUntil).toBeGreaterThan(0);
    expect(rig.leftArm.rotation.z).toBeLessThan(-1.5); // the dance pose, unaffected by 'fly'
  });

  it('is a no-op for a player with no drawn avatar', () => {
    const harness = makeHarness();
    expect(() => harness.system.playEmote('ghost', 'wave', 4_000)).not.toThrow();
  });

  it('plays on the local avatar too, because the server includes the sender', () => {
    const harness = makeHarness();
    harness.system.setLocalPlayerId('me');
    harness.system.spawnPlayer('me', CENTRE, NO_ROTATION);

    // The local avatar is built from the local entity, not from `players`;
    // playEmote must still find it. No throw and no crash is the contract
    // here — the pose itself is shared with the remote path above.
    expect(() => harness.system.playEmote('me', 'wave', 4_000)).not.toThrow();
    harness.advance(16);
  });
});