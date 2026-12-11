// Remote appearance rebuild + death tip-over — live two-client report
// 2026-12-11: "the skeleton isn't shown or synchronized properly… we just see
// the male default model without the actual coloring" and "we don't have a
// death animation when we attacked ourselves to test".
//
// Two distinct breaks, one suite:
//
// 1. SILHOUETTE. A remote player spawns from the snapshot with the DEFAULT
//    appearance (their PLAYER_APPEARANCE broadcast lands after the spawn).
//    `_applyAppearanceToRemoteGroup` only recoloured the existing group — it
//    could never turn the default masculine avatar into the `undead`
//    skeleton (different geometry) or change variant. Structural fields must
//    REBUILD the group; colour-only fields must not.
//    (The server half of the same bug — `undead`/`boneColor` stripped by
//    `sanitizePlayerAppearancePayload` — is pinned in GameSession.test.ts.)
//
// 2. DEATH FALL. Remote death snapped `rotation.z = π/2` in one frame (a
//    teleport, read as "no animation"), and the LOCAL avatar had no death
//    visual at all: nothing told PlayerModelSystem the local dead flag had
//    flipped, so your own body stood idle through your death. The tip is now
//    damped in update() for remotes, and LocalPlayerBootstrapCoordinator
//    emits LOCAL_PLAYER_DEAD_CHANGED for locals.

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { Entity } from '@engine/1-kernel/core/Entity';
import { PlayerModelSystem } from '@engine/2-systems/gameplay/game/PlayerModelSystem';
import { createAvatarGroup } from '@engine/2-systems/gameplay/game/AvatarBuilder';
import { gameBus } from '@engine/1-kernel/core/EventBus';

function makeHarness() {
  const scene = new THREE.Scene();
  const state = new Map<string, unknown>();
  const system = new PlayerModelSystem(
    scene,
    {
      createEntity: (type: string, initialData: unknown) => new Entity(`entity-${type}-${Math.random()}`, type, initialData as never),
      destroyEntity: () => {},
    },
    { syncEntity: () => {} },
    {
      set: (path: string, value: unknown) => { state.set(path, value); },
      get: (path: string) => state.get(path),
      subscribe: () => () => {},
    },
  );

  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);

  return {
    system,
    scene,
    advance(frames = 1) {
      for (let i = 0; i < frames; i += 1) {
        now += 16;
        system.update(1 / 60);
      }
    },
  };
}

const POS = { x: 10, y: 3, z: 20 };
const ROT = { x: 0, y: 0, z: 0 };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PlayerModelSystem — remote appearance rebuild', () => {
  it('rebuilds the group when the silhouette (undead skeleton) arrives after spawn', () => {
    const harness = makeHarness();
    const { system, scene } = harness;
    system.spawnPlayer('remote-1', POS, ROT);
    const before = system.getGroup('remote-1')!;
    expect(before.userData.avatarAppearance.gender).not.toBe('undead');

    (system as any)._applyAppearanceToRemoteGroup('remote-1', {
      gender: 'undead',
      boneColor: 0xf5f0e0,
      bodyColor: 0x111111,
    });

    const after = system.getGroup('remote-1')!;
    expect(after).not.toBe(before);
    expect(after.userData.avatarAppearance.gender).toBe('undead');
    expect(scene.children).toContain(after);
    expect(scene.children).not.toContain(before);
    system.destroy();
  });

  it('does not rebuild for a colour-only change on the same silhouette', () => {
    const harness = makeHarness();
    const { system } = harness;
    system.spawnPlayer('remote-2', POS, ROT);
    const before = system.getGroup('remote-2')!;

    (system as any)._applyAppearanceToRemoteGroup('remote-2', {
      gender: 'masculine',
      modelVariant: 'operator',
      bodyColor: 0x123456,
    });

    expect(system.getGroup('remote-2')).toBe(before);
    system.destroy();
  });
});

describe('PlayerModelSystem — death tip-over', () => {
  it('animates the remote fall over several frames instead of snapping flat', () => {
    const harness = makeHarness();
    const { system } = harness;
    system.spawnPlayer('remote-3', POS, ROT);
    const group = system.getGroup('remote-3')!;

    const record = (system as any).players.get('remote-3');
    record.dead = true;
    (system as any)._applyDeadState('remote-3', true);

    harness.advance(1);
    expect(group.rotation.z).toBeGreaterThan(0);
    expect(group.rotation.z).toBeLessThan(Math.PI / 4); // falling, not fallen

    harness.advance(120);
    expect(group.rotation.z).toBeCloseTo(Math.PI / 2, 2); // flat

    record.dead = false;
    (system as any)._applyDeadState('remote-3', false);
    harness.advance(120);
    expect(group.rotation.z).toBeCloseTo(0, 2); // respawn rights the body via the same damp
    system.destroy();
  });

  it('tips the LOCAL avatar over when LOCAL_PLAYER_DEAD_CHANGED fires', () => {
    const harness = makeHarness();
    const { system, scene } = harness;

    const localGroup = createAvatarGroup({});
    scene.add(localGroup);
    (system as any).localAvatarGroup = localGroup;
    (system as any).localPlayerEntity = {
      getTransform: () => ({ position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0 } }),
    };

    (gameBus as any).emit('LOCAL_PLAYER_DEAD_CHANGED', { dead: true });
    expect((system as any).localAvatarDead).toBe(true);

    harness.advance(120);
    expect(localGroup.rotation.z).toBeCloseTo(Math.PI / 2, 2);

    (gameBus as any).emit('LOCAL_PLAYER_DEAD_CHANGED', { dead: false });
    harness.advance(120);
    expect(localGroup.rotation.z).toBeCloseTo(0, 2);
    system.destroy();
  });
});
