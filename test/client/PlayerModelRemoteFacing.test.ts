// @vitest-environment happy-dom
//
// WHICH WAY A REMOTE PLAYER IS FACING.
//
// WHAT BROKE
// ----------
// `createAvatarGroup` authors its model facing **+Z** — the eyes, nose, brow and
// ears are all at `head[0] / 2 + …` on Z, and the nose cone is rotated `+PI/2`
// on X so its apex points along +Z. A three.js entity's `rotation.y` is a heading
// where yaw 0 faces **-Z**, because that is where `PerspectiveCamera` looks.
//
// The two conventions were reconciled in exactly one place —
// `syncLocalAvatarTransform` drew `transform.rotation.y + Math.PI` — and in none
// of the others: `spawnPlayer`, `handleRespawn`, `syncVisualTransformsNow` and
// the interpolation tick all drew `rotation.y` raw. So every REMOTE avatar faced
// backwards, and the only player who could not see it was the one whose body
// was correct. This is the same shape as `AVATAR_ROOT_OFFSET_Y` above it in
// `AvatarBuilder`: a unit conversion applied at one site and missing at the
// next, invisible from the seat that can check.
//
// THE SECOND HALF, which is the half a naive fix leaves behind: two sites read a
// group's rotation BACK — `_queueTransformUpdate`'s `prevRot`, and a fallback in
// `syncFromPayload` — when a snapshot omits the field. A group's yaw is DRAW
// space, so storing it as wire space is off by PI, and the next interpolation
// starts a half-turn away from the packet. The symptom is not "faces backwards"
// but "spins a half-turn on the first sparse packet", which reads as a netcode
// bug and would be debugged in the wrong layer.
//
// WHY EACH CASE IS SHAPED THE WAY IT IS
// -------------------------------------
// The offset is not asserted as a magic `Math.PI`. Two cases derive it: the
// model's authored face is proven to be +Z from the built geometry, and the
// drawn avatar's face is proven to point along the entity's forward vector. The
// rest pin the sites, because a constant can be right and still be applied at
// three of seven call sites — which is exactly what happened.

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Entity } from '@engine/1-kernel/core/Entity';
import {
  AVATAR_FACING_OFFSET,
  createAvatarGroup,
  normalizeAvatarAppearance,
  toAvatarFacingYaw,
  toEntityYawFromAvatar,
} from '@engine/2-systems/gameplay/game/AvatarBuilder';
import { PlayerModelSystem } from '@engine/2-systems/gameplay/game/PlayerModelSystem';
import type { NetworkPlayerPayload } from '@engine/2-systems/gameplay/game/PlayerModelSystem';

const POSITION = { x: 10, y: 3, z: 20 };
const UP = new THREE.Vector3(0, 1, 0);

interface Harness {
  system: PlayerModelSystem;
  scene: THREE.Scene;
}

function makeHarness(): Harness {
  const scene = new THREE.Scene();
  const system = new PlayerModelSystem(
    scene,
    {
      createEntity: (type, initialData) => new Entity(`entity-${type}-${Math.random()}`, type, initialData as never),
      destroyEntity: () => {},
    },
    { syncEntity: () => {} },
    { set: () => {}, get: () => undefined, subscribe: () => () => {} },
  );
  // The 50 ms snapshot delay holds every queued transform until real wall-clock
  // time passes, which never happens inside a synchronous test. Zero delay
  // applies each update on the next frame — the interpolation, not the buffer.
  system.setSnapshotInterpolationDelayMs(0);
  return { system, scene };
}

function rotationY(yaw: number) {
  return { x: 0, y: yaw, z: 0 };
}

function payload(id: string, yaw: number | undefined): NetworkPlayerPayload {
  return {
    id,
    name: id,
    position: { ...POSITION },
    ...(yaw === undefined ? {} : { rotation: rotationY(yaw) }),
  };
}

/** The heading an entity with this yaw looks along, in three.js space. */
function headingVector(wireYaw: number): THREE.Vector3 {
  return new THREE.Vector3(0, 0, -1).applyAxisAngle(UP, wireYaw).normalize();
}

/** The direction the avatar's own face points, in world space. */
function faceVector(group: THREE.Group): THREE.Vector3 {
  const origin = group.getWorldPosition(new THREE.Vector3());
  // Local +Z is the authored face (see the header, and the provenance case).
  return group.localToWorld(new THREE.Vector3(0, 0, 1)).sub(origin).normalize();
}

function findLocalAvatar(scene: THREE.Scene): THREE.Group | null {
  let found: THREE.Object3D | null = null;
  scene.traverse((object) => {
    if (!found && object.userData?.isLocalPlayerAvatar === true) found = object;
  });
  return found as THREE.Group | null;
}

describe('avatar facing — the convention, derived rather than assumed', () => {
  it('authors the model facing +Z, which is what the offset is derived from', () => {
    // THE PROVENANCE OF THE CONSTANT. If the avatar is ever re-authored facing
    // -Z, this fails and says so — instead of every player silently walking
    // backwards again. The hitbox is excluded because it is a symmetric box,
    // and a symmetric box cannot tell you which way a face points.
    const group = createAvatarGroup(normalizeAvatarAppearance(), { includeHitbox: false });
    group.updateWorldMatrix(true, true);
    const bounds = new THREE.Box3().setFromObject(group);

    // The nose protrudes past the head's front face; nothing protrudes as far
    // behind the head. So the model is asymmetric in Z and the longer side is
    // the face.
    expect(bounds.max.z).toBeGreaterThan(Math.abs(bounds.min.z));
    expect(AVATAR_FACING_OFFSET).toBe(Math.PI);
    expect(toAvatarFacingYaw(0)).toBeCloseTo(Math.PI, 12);
    expect(toEntityYawFromAvatar(toAvatarFacingYaw(0.37))).toBeCloseTo(0.37, 12);
  });

  it('points a remote avatar\'s face along the heading its entity carries', () => {
    // THE DEFINITION, not the number: whatever the offset is, the drawn face has
    // to agree with the heading the wire means. This fails on a wrong constant
    // AND on a missing application, which is why it is separate from the
    // numeric pin below.
    const harness = makeHarness();
    const wireYaw = 0.9;
    harness.system.spawnPlayer('remote-1', POSITION, rotationY(wireYaw));

    const face = faceVector(harness.system.getGroup('remote-1')!);
    expect(face.dot(headingVector(wireYaw))).toBeCloseTo(1, 6);
  });
});

describe('avatar facing — every site that draws an entity', () => {
  it('spawns a remote avatar a half-turn off the wire yaw', () => {
    // `spawnPlayer`. The bug in its purest form: yaw 0 means "facing -Z" and the
    // model's face is at +Z, so the drawn yaw is exactly PI.
    const harness = makeHarness();
    harness.system.spawnPlayer('remote-1', POSITION, rotationY(0));

    expect(harness.system.getGroup('remote-1')!.rotation.y).toBeCloseTo(Math.PI, 12);
  });

  it('draws a respawned avatar the same way it draws a spawned one', () => {
    // `handleRespawn` — a second copy of the same three lines, which is how the
    // first copy's bug survived. The entity is asserted too: the wire keeps wire
    // space, and only the group is turned.
    const harness = makeHarness();
    harness.system.spawnPlayer('remote-1', POSITION, rotationY(0));
    harness.system.handleRespawn('remote-1', POSITION, rotationY(0.6));

    expect(harness.system.getGroup('remote-1')!.rotation.y).toBeCloseTo(0.6 + Math.PI, 12);
    expect(harness.system.getEntity('remote-1')!.getRotation().y).toBeCloseTo(0.6, 12);
  });

  it('draws the visual snap a half-turn off the entity yaw', () => {
    // `syncVisualTransformsNow` — the "forget the smoothing, put it where the
    // entity is" path used after a teleport or a resync. It reads the entity
    // (wire space) directly and is the fourth independent copy of the conversion.
    const harness = makeHarness();
    harness.system.spawnPlayer('remote-1', POSITION, rotationY(0));
    harness.system.getEntity('remote-1')!.setRotation(rotationY(0.5));

    harness.system.syncVisualTransformsNow();

    expect(harness.system.getGroup('remote-1')!.rotation.y).toBeCloseTo(0.5 + Math.PI, 12);
  });
});

describe('avatar facing — the interpolation tick', () => {
  it('converts at the draw, so the entity and the group hold different spaces', () => {
    // THE ONE CASE THAT PINS WHERE THE CONVERSION LIVES. A tempting "fix" is to
    // add PI to the interpolated value once and assign it to both the entity and
    // the group; that turns the authority-facing transform into draw space and
    // compounds on the next snapshot. After settling, the two readers of the
    // same interpolation must disagree by exactly the offset.
    const harness = makeHarness();
    const wireYaw = 1.2;
    harness.system.spawnPlayer('remote-1', POSITION, rotationY(0));
    harness.system.syncFromPayload([payload('remote-1', wireYaw)]);

    for (let frame = 0; frame < 20; frame += 1) harness.system.update(1 / 60);

    expect(harness.system.getGroup('remote-1')!.rotation.y).toBeCloseTo(wireYaw + Math.PI, 6);
    expect(harness.system.getEntity('remote-1')!.getRotation().y).toBeCloseTo(wireYaw, 6);
  });
});

describe('avatar facing — the half a draw-site fix leaves behind', () => {
  it('does not turn the avatar when a snapshot repeats the heading it is already at', () => {
    // THE READ-BACK. `_queueTransformUpdate` seeds `prevRot` from the group, and
    // the group is in DRAW space. Storing that as wire space puts the start of
    // the interpolation a half-turn from the end, so a player standing
    // perfectly still visibly snaps around on the first sparse packet and then
    // creeps back — a netcode-looking symptom with a render-space cause.
    const harness = makeHarness();
    const wireYaw = 0.9;
    harness.system.spawnPlayer('remote-1', POSITION, rotationY(wireYaw));

    harness.system.syncFromPayload([payload('remote-1', wireYaw)]);
    harness.system.update(1 / 60);

    expect(harness.system.getGroup('remote-1')!.rotation.y).toBeCloseTo(wireYaw + Math.PI, 6);
  });

  it('starts from the last drawn heading when a snapshot carries no rotation', () => {
    // Same read-back, reached through the sparse-snapshot path: no `rotation` on
    // the wire means "unchanged", and unchanged has to survive the round trip
    // through a draw-space group without gaining or losing a half-turn.
    //
    // ASSERTED ON THE FIRST FRAME ON PURPOSE. Settling hides this bug: once
    // `alpha` reaches 1 the drawn yaw comes from `targetRot` alone, so a case
    // that only checks the settled position passes against the defect and buys
    // the reading of a guard. A snapshot that says nothing about rotation must
    // not move the avatar AT ALL — not by a half-turn on the first frame, and
    // not by a sliver per packet afterwards.
    const harness = makeHarness();
    const wireYaw = -2.1;
    harness.system.spawnPlayer('remote-1', POSITION, rotationY(wireYaw));

    const before = harness.system.getGroup('remote-1')!.rotation.y;
    harness.system.syncFromPayload([payload('remote-1', undefined)]);
    harness.system.update(1 / 60);

    expect(harness.system.getGroup('remote-1')!.rotation.y).toBeCloseTo(before, 6);

    // And it must still be there after the interpolation finishes, so a
    // per-packet accumulation cannot hide behind a correct first frame.
    for (let frame = 0; frame < 20; frame += 1) harness.system.update(1 / 60);

    expect(harness.system.getGroup('remote-1')!.rotation.y).toBeCloseTo(wireYaw + Math.PI, 6);
  });
});

describe('avatar facing — local and remote are one rule', () => {
  it('draws the local avatar and a remote avatar at the same yaw identically', () => {
    // The local path was the ONE site that was right. It is now a caller like
    // any other, so the two cannot drift apart again — and a regression on
    // either side fails this, not just the remote one.
    const harness = makeHarness();
    const wireYaw = 0.42;
    const localEntity = new Entity('local-entity', 'player', {
      position: { x: 0, y: 1, z: 0 },
      rotation: rotationY(wireYaw),
    });

    harness.system.setLocalPlayerId('me');
    harness.system.bindLocalPlayerEntity(localEntity);
    harness.system.spawnPlayer('remote-1', POSITION, rotationY(wireYaw));

    const local = findLocalAvatar(harness.scene);
    expect(local).not.toBeNull();

    const remote = harness.system.getGroup('remote-1')!;
    expect(local!.rotation.y).toBeCloseTo(toAvatarFacingYaw(wireYaw), 12);
    expect(remote.rotation.y).toBeCloseTo(local!.rotation.y, 12);
    expect(faceVector(local!).dot(faceVector(remote))).toBeCloseTo(1, 6);
  });
});
