import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { DoorRuntimeSystem } from '@engine/2-systems/gameplay/systems/world/DoorRuntimeSystem';

function makeRoot(): { root: THREE.Group; panel: THREE.Mesh } {
  const root = new THREE.Group();
  root.name = 'entityRoot';
  const panel = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.1), new THREE.MeshLambertMaterial());
  panel.name = 'door_panel';
  panel.position.set(0, 1, 0);
  root.add(panel);
  root.updateWorldMatrix(true, true);
  return { root, panel };
}

function makeSystem(root: THREE.Group, frame: unknown): DoorRuntimeSystem {
  const entity = {
    id: 'e1',
    getComponent: (name: string) =>
      name === 'interactable'
        ? { data: { type: 'interactable', interactionType: 'door', door: { panelName: 'door_panel', open: false, frame } } }
        : undefined,
  };
  const entityManager = {
    getEntity: () => entity,
    getEntities: () => [entity],
    onEntityCreated: () => () => {},
    onEntityUpdated: () => () => {},
    onEntityDestroyed: () => () => {},
  };
  const entityRenderer = { getMeshForEntity: () => root };
  const system = new DoorRuntimeSystem({ entityManager: entityManager as never, entityRenderer: entityRenderer as never });
  system.init({} as never);
  return system;
}

describe('DoorRuntimeSystem — procedural frame', () => {
  it('builds a static frame (2 posts + lintel) as a sibling of the panel', () => {
    const { root, panel } = makeRoot();
    makeSystem(root, { enabled: true, thickness: 0.15, margin: 0.05, color: 0x6b6b6b });

    const frame = root.getObjectByName('door_frame');
    expect(frame, 'no door_frame group was built').toBeTruthy();
    expect(frame!.children.length).toBe(3);
    // Sibling of the panel, not a child — so it never swings with the door.
    expect(frame!.parent).toBe(root);
    expect(panel.parent).toBe(root);
    expect(frame!.userData.doorFrame).toBe(true);
  });

  it('does not build a frame when the door does not ask for one', () => {
    const { root } = makeRoot();
    makeSystem(root, { enabled: false });
    expect(root.getObjectByName('door_frame')).toBeUndefined();
  });

  it('is idempotent: a second bind does not stack a second frame', () => {
    const { root } = makeRoot();
    const system = makeSystem(root, { enabled: true });
    // Re-bind (as an entity update would).
    (system as unknown as { bindEntity: (e: unknown) => void }).bindEntity({
      id: 'e1',
      getComponent: (name: string) =>
        name === 'interactable'
          ? { data: { type: 'interactable', interactionType: 'door', door: { panelName: 'door_panel', open: false, frame: { enabled: true } } } }
          : undefined,
    });
    const frames = root.children.filter((c) => c.name === 'door_frame');
    expect(frames.length).toBe(1);
  });
});

describe('DoorRuntimeSystem — directional (push) door', () => {
  function makeDirectional(player: { x: number; y: number; z: number }) {
    const root = new THREE.Group();
    const panel = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.1), new THREE.MeshLambertMaterial());
    panel.name = 'door_panel';
    panel.position.set(0, 1, 0);
    root.add(panel);
    root.updateWorldMatrix(true, true);
    const ic = {
      type: 'interactable', interactionType: 'door',
      door: { panelName: 'door_panel', open: false, directional: true, maxAngle: Math.PI / 2, openAngle: -Math.PI / 3, hinge: { x: -0.9, y: 1.3, z: 0 } },
    };
    const entity = { id: 'd1', getComponent: (n: string) => (n === 'interactable' ? { data: ic } : undefined) };
    const system = new DoorRuntimeSystem({
      entityManager: { getEntity: () => entity, getEntities: () => [entity], onEntityCreated: () => () => {}, onEntityUpdated: () => () => {}, onEntityDestroyed: () => () => {} } as never,
      entityRenderer: { getMeshForEntity: () => root } as never,
      getPlayerPosition: () => player,
    });
    system.init({} as never);
    const record = () => (system as unknown as { records: Map<string, { openAngle: number }> }).records.get('d1')!;
    return { system, ic, record };
  }

  it('opens away from the player at the maximal angle, and flips with the side', () => {
    const player = { x: 0, y: 0, z: 5 };
    const { system, ic, record } = makeDirectional(player);
    ic.door.open = true;
    system.update(0.1);
    expect(record().openAngle).toBeCloseTo(Math.PI / 2); // player +Z -> swing to -Z (+angle)

    player.z = -5;
    ic.door.open = false;
    system.update(0.1);
    ic.door.open = true;
    system.update(0.1);
    expect(record().openAngle).toBeCloseTo(-Math.PI / 2); // player -Z -> +Z (-angle)
  });
});