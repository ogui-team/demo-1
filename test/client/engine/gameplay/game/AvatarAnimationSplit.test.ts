// @vitest-environment happy-dom
//
// Regression test for the upper/lower body animation split in PlayerModelSystem.
//
// The ALT aim offset must rotate the upper torso in local bone space while the
// lower body keeps walking and the root capsule position never moves because of
// aiming. Zeroing the aim offset must return the torso to neutral and must make
// this test fail (mutation guard).

import { describe, it, expect, beforeEach } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Entity } from '../../../../../client/src/1-kernel/core/Entity';
import { PlayerModelSystem } from '../../../../../client/src/2-systems/gameplay/game/PlayerModelSystem';

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

const stripComments = (source: string): string =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (line) => line.replace(/./g, ' '));

const methodBody = (source: string, signature: string): string => {
  const start = source.indexOf(signature);
  expect(start, `method not found: ${signature}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces after ${signature}`);
};

const PLAYER_MODEL_SYSTEM =
  '../../../../../client/src/2-systems/gameplay/game/PlayerModelSystem.ts';

function makeSystem(): PlayerModelSystem {
  const scene = new THREE.Scene();
  const entity = new Entity('local-1', 'player', {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
  });

  const system = new PlayerModelSystem(
    scene,
    { createEntity: () => entity, destroyEntity: () => {} },
    { syncEntity: () => {} },
    { set: () => {}, get: () => undefined, subscribe: () => () => {} },
  );

  // Force the local avatar to exist so the animation path runs.
  (system as any).localPlayerId = 'local-1';
  (system as any).localPlayerEntity = entity;
  (system as any).localAvatarVisible = true;
  (system as any).rebuildLocalAvatarGroup();

  return system;
}

function getTorso(system: PlayerModelSystem): THREE.Mesh | null {
  const group = (system as any).localAvatarGroup;
  if (!group) return null;
  const rig = group.userData.avatarRig;
  return rig?.torso ?? null;
}

function getRootPosition(system: PlayerModelSystem): THREE.Vector3 {
  const group = (system as any).localAvatarGroup;
  return group ? group.position.clone() : new THREE.Vector3();
}

function getLegRotations(system: PlayerModelSystem): { left: number; right: number } {
  const group = (system as any).localAvatarGroup;
  if (!group) return { left: 0, right: 0 };
  const rig = group.userData.avatarRig;
  return {
    left: rig.leftLeg.rotation.x,
    right: rig.rightLeg.rotation.x,
  };
}

describe('Avatar upper/lower body animation split', () => {
  let system: PlayerModelSystem;

  beforeEach(() => {
    system = makeSystem();
  });

  it('applies aim pitch/yaw to the torso without moving the root capsule', () => {
    const torso = getTorso(system)!;
    expect(torso).not.toBeNull();

    const rootBefore = getRootPosition(system);

    system.setLocalAimOffset(0.5, 0.3, 1.0);
    system['applyLocalAvatarAnimation'](0, 1 / 60);

    const torsoAfter = getTorso(system)!;
    const rootAfter = getRootPosition(system);

    // Torso rotated in local bone space.
    expect(torsoAfter.rotation.x).toBeCloseTo(0.5, 4);
    expect(torsoAfter.rotation.y).toBeCloseTo(0.3, 4);

    // Root capsule position unchanged by aiming.
    expect(rootAfter.x).toBeCloseTo(rootBefore.x, 4);
    expect(rootAfter.y).toBeCloseTo(rootBefore.y, 4);
    expect(rootAfter.z).toBeCloseTo(rootBefore.z, 4);
  });

  it('keeps the lower body walk cycle independent of aim', () => {
    const torso = getTorso(system)!;
    expect(torso).not.toBeNull();

    system.setLocalAimOffset(0.8, 0.4, 1.0);
    system['applyLocalAvatarAnimation'](0.5, 1 / 60);

    const legs = getLegRotations(system);
    // Legs still swing (non-zero when moving) — aim does not freeze them.
    expect(Math.abs(legs.left) + Math.abs(legs.right)).toBeGreaterThan(0);

    // Torso still aims.
    expect(torso.rotation.x).toBeCloseTo(0.8, 4);
    expect(torso.rotation.y).toBeCloseTo(0.4, 4);
  });

  it('blends aim offset by weight', () => {
    const torso = getTorso(system)!;
    expect(torso).not.toBeNull();

    system.setLocalAimOffset(1.0, 0.0, 0.0);
    system['applyLocalAvatarAnimation'](0, 1 / 60);
    expect(torso.rotation.x).toBeCloseTo(0, 4);
    expect(torso.rotation.y).toBeCloseTo(0, 4);

    system.setLocalAimOffset(1.0, 0.0, 1.0);
    system['applyLocalAvatarAnimation'](0, 1 / 60);
    expect(torso.rotation.x).toBeCloseTo(1.0, 4);
    expect(torso.rotation.y).toBeCloseTo(0, 4);
  });

  it('zeroing the aim offset returns the torso to neutral', () => {
    const torso = getTorso(system)!;
    expect(torso).not.toBeNull();

    system.setLocalAimOffset(0.7, 0.2, 1.0);
    system['applyLocalAvatarAnimation'](0, 1 / 60);
    expect(torso.rotation.x).toBeCloseTo(0.7, 4);
    expect(torso.rotation.y).toBeCloseTo(0.2, 4);

    system.setLocalAimOffset(0, 0, 0);
    system['applyLocalAvatarAnimation'](0, 1 / 60);
    expect(torso.rotation.x).toBeCloseTo(0, 4);
    expect(torso.rotation.y).toBeCloseTo(0, 4);
  });

  it('mutation guard: zeroing aim offset must change torso rotation', () => {
    const source = stripComments(read(PLAYER_MODEL_SYSTEM));
    const body = methodBody(source, 'private applyAimPose(');

    // The real implementation must read localAimPitch/localAimYaw and apply
    // them to rig.torso.rotation. If the body no longer references those
    // fields, the aim split is broken and this test must fail.
    expect(body).toMatch(/localAimPitch/);
    expect(body).toMatch(/localAimYaw/);
    expect(body).toMatch(/rig\.torso\.rotation/);
  });
});
