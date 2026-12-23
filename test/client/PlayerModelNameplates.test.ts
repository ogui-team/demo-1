// @vitest-environment happy-dom
//
// The PRODUCER half of the nameplates: `PlayerModelSystem` turning a replicated
// snapshot into "here is a name, here are the feet, this is how tall the body
// is".
//
// WHY THIS HALF HAS ITS OWN SUITE
// -------------------------------
// `PlayerNameplates.spec` proves the billboard draws what it is given. It cannot
// prove anything is ever given to it, and that gap is exactly how this feature
// did not exist: the server has put `name` on every replicated player record
// since the character sheet landed, `NetworkPlayerPayload` declares it, and
// `syncFromPayload` never read it. The wire carried a name that stopped at the
// parse — the same shape as `equipment` before remote weapons were drawn.
//
// The three properties pinned here are the three that were wrong or absent:
//
//   1. the name comes from the snapshot, falls back to the player id, and is
//      not wiped by a sparse snapshot;
//   2. the position handed out is the FEET (the avatar group's world position),
//      not the capsule centre the wire carries;
//   3. the height is MEASURED from the drawn body, not derived from the capsule
//      constant — because a body is not a capsule and the plate must sit over
//      the head the player can see.

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Entity } from '@engine/1-kernel/core/Entity';
import { avatarRootOffsetY } from '@engine/2-systems/gameplay/game/AvatarBuilder';
import { PlayerModelSystem } from '@engine/2-systems/gameplay/game/PlayerModelSystem';
import type { RemoteNameplateTarget } from '@engine/2-systems/gameplay/game/PlayerModelSystem';

interface Harness {
  system: PlayerModelSystem;
  scene: THREE.Scene;
  /** Every target the walker offered, copied so a reused scratch cannot fool us. */
  walk(): RemoteNameplateTarget[];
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

  return {
    system,
    scene,
    walk() {
      const out: RemoteNameplateTarget[] = [];
      system.forEachRemoteNameplateTarget((target) => {
        // The producer reuses one scratch object on purpose; a test that kept
        // the reference would be asserting on the last player twice.
        out.push({ ...target, position: { ...target.position } });
      });
      return out;
    },
  };
}

const CENTRE = { x: 10, y: 3, z: 20 };
const NO_ROTATION = { x: 0, y: 0, z: 0 };

describe('PlayerModelSystem — nameplate targets', () => {
  it('offers nothing before a player exists', () => {
    const harness = makeHarness();
    expect(harness.walk()).toEqual([]);
  });

  it('falls back to the player id, never to a blank name', () => {
    // `spawnPlayer` does not take a name: the snapshot is what carries it, and a
    // player can be spawned a frame before their payload names them. The id is
    // not the name, but it identifies who is standing there, and an empty plate
    // reads as broken.
    const harness = makeHarness();
    harness.system.spawnPlayer('remote-1', CENTRE, NO_ROTATION);

    const offered = harness.walk();
    expect(offered).toHaveLength(1);
    expect(offered[0].name).toBe('remote-1');
  });

  it('takes the name from the replicated snapshot', () => {
    const harness = makeHarness();
    harness.system.spawnPlayer('remote-1', CENTRE, NO_ROTATION);

    harness.system.syncFromPayload([
      { id: 'remote-1', name: 'Alice', position: CENTRE, rotation: NO_ROTATION },
    ]);

    expect(harness.walk()[0].name).toBe('Alice');
    expect(harness.system.getDisplayName('remote-1')).toBe('Alice');
  });

  it('keeps the last known name when a snapshot has none', () => {
    // A sparse snapshot is normal; "no name on this one" is not "this player is
    // now called the empty string".
    const harness = makeHarness();
    harness.system.spawnPlayer('remote-1', CENTRE, NO_ROTATION);
    harness.system.syncFromPayload([
      { id: 'remote-1', name: 'Alice', position: CENTRE, rotation: NO_ROTATION },
    ]);

    harness.system.syncFromPayload([
      { id: 'remote-1', position: CENTRE, rotation: NO_ROTATION },
    ]);
    harness.system.syncFromPayload([
      { id: 'remote-1', name: '   ', position: CENTRE, rotation: NO_ROTATION },
    ]);

    expect(harness.walk()[0].name).toBe('Alice');
  });

  it('hands out the avatar group WORLD position — the feet, not the capsule centre', () => {
    // THE THREE-Y BUG, PINNED. The wire position is the capsule CENTRE. The
    // avatar root is the model's FEET, one half-height below it. The overlay
    // anchors at `feet + headHeight`, so handing it the centre would put every
    // plate 1 m too high — and it would be *correct at spawn* for exactly the
    // reason `AGENTS.md` §4b describes: nobody notices until they look up.
    const harness = makeHarness();
    harness.system.spawnPlayer('remote-1', CENTRE, NO_ROTATION);

    const target = harness.walk()[0];
    const group = harness.system.getGroup('remote-1')!;
    const world = new THREE.Vector3();
    group.getWorldPosition(world);

    expect(target.position.y).toBeCloseTo(world.y, 6);
    expect(target.position.y).toBeCloseTo(CENTRE.y - avatarRootOffsetY(false), 6);
    expect(target.position.y).not.toBeCloseTo(CENTRE.y, 6);
  });

  it('measures the drawn body instead of deriving the height from the capsule', () => {
    // A plate anchored to `PLAYER_STANDING_HALF_HEIGHT * 2` sits at the top of a
    // body nobody drew: the avatar builder's head is well under the capsule's
    // 2 m. The measured value is compared against the group's own bounds here,
    // so the assertion is about the drawn model rather than about a number that
    // happens to be in this file.
    const harness = makeHarness();
    harness.system.spawnPlayer('remote-1', CENTRE, NO_ROTATION);

    const target = harness.walk()[0];
    const group = harness.system.getGroup('remote-1')!;
    group.updateWorldMatrix(true, true);
    const bounds = new THREE.Box3().setFromObject(group);
    const feetY = new THREE.Vector3();
    group.getWorldPosition(feetY);

    expect(target.headHeight).toBeCloseTo(bounds.max.y - feetY.y, 4);
    expect(target.headHeight).toBeGreaterThan(0);
    expect(target.headHeight).toBeLessThan(2.6);
  });

  it('reports the dead flag the plate greys out with', () => {
    // The interpolation delay is a PRESENTATION choice; with it at zero the
    // snapshot lands immediately, which is the only way to assert the flag
    // synchronously. The delay itself is covered by
    // `PlayerModelSystemDelayedFlush.test.ts` — this case is about the flag
    // reaching the nameplate, not about when it arrives.
    const harness = makeHarness();
    harness.system.setSnapshotInterpolationDelayMs(0);
    harness.system.spawnPlayer('remote-1', CENTRE, NO_ROTATION);

    harness.system.syncFromPayload([
      { id: 'remote-1', name: 'Alice', position: CENTRE, rotation: NO_ROTATION, dead: true },
    ]);

    expect(harness.walk()[0].dead).toBe(true);
  });

  it('walks every live player, and none of them is the local player', () => {
    const harness = makeHarness();
    harness.system.setLocalPlayerId('me');
    harness.system.spawnPlayer('remote-1', CENTRE, NO_ROTATION);
    harness.system.spawnPlayer('remote-2', { x: 2, y: 3, z: 2 }, NO_ROTATION);
    // The local player must never get a plate over their own head.
    harness.system.spawnPlayer('me', { x: 0, y: 1, z: 0 }, NO_ROTATION);

    const ids = harness.walk().map((target) => target.playerId);
    expect(ids.sort()).toEqual(['remote-1', 'remote-2']);
  });
});
