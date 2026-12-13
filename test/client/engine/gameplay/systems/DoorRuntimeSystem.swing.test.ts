// @vitest-environment happy-dom
/**
 * Regression: door swung forever instead of opening once.
 *
 * `bindEntity` runs on every `onEntityUpdated` (physics/transform syncs fire
 * these per frame in play) and used to recapture the panel's rest bases
 * from its CURRENT animated pose (`attachPanels(..., force=true)`), so each
 * sync rebased the swing on the mid-animation pose and the angle
 * accumulated without bound. Bases must be captured only when the panel
 * object identity changes.
 */
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { DoorRuntimeSystem } from '../../../../../client/src/2-systems/gameplay/systems/world/DoorRuntimeSystem';

function makeHarness(openAngle = Math.PI / 2) {
  const panel = new THREE.Group();
  panel.name = 'Arch_Door_bottompivot';
  panel.position.set(0.9, 0, 0);
  const root = new THREE.Group();
  root.name = 'entity_door_1';
  root.add(panel);

  const ic: Record<string, unknown> = {
    interactionType: 'door',
    pickupable: false,
    prompt: 'Open Gate',
    door: {
      mode: 'swing',
      axis: 'y',
      panelName: 'Arch_Door_bottompivot',
      hinge: { x: -0.9, y: 0, z: 0 },
      openAngle,
      open: false,
      toggleCollision: false,
    },
    state: { open: false },
  };
  const entity = {
    id: 'door_1',
    type: 'Prefab_Cc0QArchDoor',
    getComponent: (name: string) => {
      if (name === 'interactable') return { data: ic };
      if (name === 'transform') return { data: { position: { x: 0, y: 0, z: 0 } } };
      return undefined;
    },
    hasComponent: () => false,
  };

  let updatedListener: ((e: unknown) => void) | null = null;
  const entityManager = {
    getEntity: (id: string) => (id === 'door_1' ? entity : undefined),
    getEntities: () => [entity],
    onEntityCreated: () => () => undefined,
    onEntityDestroyed: () => () => undefined,
    onEntityUpdated: (listener: (e: unknown) => void) => {
      updatedListener = listener;
      return () => undefined;
    },
  };
  const entityRenderer = {
    getMeshForEntity: (id: string) => (id === 'door_1' ? root : null),
  };
  const system = new DoorRuntimeSystem({
    entityManager: entityManager as never,
    entityRenderer: entityRenderer as never,
    physicsSystem: null,
    getPlayerPosition: () => null,
  });
  system.init({} as never);
  return {
    system,
    panel,
    ic,
    fireUpdated: () => updatedListener?.(entity),
  };
}

describe('DoorRuntimeSystem swing', () => {
  it('opens exactly to openAngle and settles, even with entityUpdated fired every step', () => {
    const openAngle = Math.PI / 2;
    const { system, panel, ic, fireUpdated } = makeHarness(openAngle);

    // Player interacts: door opens.
    (ic.door as Record<string, unknown>).open = true;
    (ic.state as Record<string, unknown>).open = true;

    for (let step = 0; step < 120; step += 1) {
      system.update(1 / 60);
      // Physics/transform sync fires entityUpdated per frame in play.
      fireUpdated();
    }

    // Expected pose: rest quaternion premultiplied by openAngle about Y.
    const expected = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), openAngle);
    const dot = Math.abs(panel.quaternion.dot(expected));
    expect(dot).toBeCloseTo(1, 3);

    // And it stays settled (no perpetual spin). Odd step count on purpose:
    // a rebasing bug adds ~openAngle per sync, and an even count can land
    // back on the same pose by modulo coincidence.
    const settled = panel.quaternion.clone();
    const settledPos = panel.position.clone();
    for (let step = 0; step < 7; step += 1) {
      system.update(1 / 60);
      fireUpdated();
    }
    expect(panel.quaternion.angleTo(settled)).toBeLessThan(0.001);
    expect(panel.position.distanceTo(settledPos)).toBeLessThan(0.001);
    system.destroy();
  });

  it('closes back to the rest pose after being opened', () => {
    const { system, panel, ic, fireUpdated } = makeHarness(Math.PI / 3);
    (ic.door as Record<string, unknown>).open = true;
    (ic.state as Record<string, unknown>).open = true;
    for (let step = 0; step < 120; step += 1) {
      system.update(1 / 60);
      fireUpdated();
    }
    (ic.door as Record<string, unknown>).open = false;
    (ic.state as Record<string, unknown>).open = false;
    for (let step = 0; step < 120; step += 1) {
      system.update(1 / 60);
      fireUpdated();
    }
    // Rest pose = identity rotation for this harness panel.
    expect(Math.abs(panel.quaternion.w)).toBeCloseTo(1, 3);
    expect(Math.abs(panel.quaternion.y)).toBeLessThan(0.01);
    system.destroy();
  });
});
