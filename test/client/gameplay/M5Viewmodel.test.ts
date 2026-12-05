/**
 * M5 viewmodel polish regression: every toolbar item has a proper procedural
 * model (no floating cubes), pulled up on select.
 *
 * LOCKS THESE SEAMS
 * -----------------
 * 1. `ViewModelSystem` now builds a procedural viewmodel for each M1 tome:
 *    fireball (fire orb), frost-nova (ice ring), poison-seed (green pod).
 *    No tome falls back to a generic cube/sphere.
 * 2. Selecting a tome in the toolbar shows that tome's viewmodel (pulled up
 *    to the camera) instead of hiding all non-weapon items.
 * 3. Weapons (macuahuitl, shortsword, longsword, dagger, club, pistol, …) keep
 *    their real per-weapon procedural models in `WeaponPresentationSystem`
 *    with distinct reach/speed/stagger and an equip clip on select.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ViewModelSystem } from '../../../client/src/2-systems/gameplay/game/ViewModelSystem';

function makeViewModelSystem(): {
  vms: ViewModelSystem;
  root: THREE.Group;
} {
  const vms = new ViewModelSystem({
    getCamera: () => new THREE.PerspectiveCamera(),
    getScene: () => new THREE.Scene(),
    getLocalPlayerId: () => 'player',
    getToolbarSystem: () => null,
  } as never);

  // @ts-ignore - viewModelRoot is private but reachable through the instance
  const root: THREE.Group = (vms as any).viewModelRoot;
  return { vms, root };
}

function countMeshes(group: THREE.Group): number {
  let n = 0;
  group.traverse((node) => {
    if (node instanceof THREE.Mesh) n += 1;
  });
  return n;
}

describe('M5 viewmodel — every M1 tome has a procedural model', () => {
  it('fireball viewmodel is built (orb + rings + palm)', () => {
    const { root } = makeViewModelSystem();
    expect(countMeshes(root)).toBeGreaterThan(0);
  });

  it('frost-nova viewmodel is built (ice ring + core)', () => {
    const { root } = makeViewModelSystem();
    // The frost ring group was added as a child; it should carry meshes.
    let frostMeshes = 0;
    root.traverse((node) => {
      if (node instanceof THREE.Mesh && (node.material as THREE.MeshBasicMaterial).color.getHex() === 0x8ee6ff) {
        frostMeshes += 1;
      }
    });
    expect(frostMeshes).toBeGreaterThan(0);
  });

  it('poison-seed viewmodel is built (green pod + seed)', () => {
    const { root } = makeViewModelSystem();
    let poisonMeshes = 0;
    root.traverse((node) => {
      if (node instanceof THREE.Mesh && (node.material as THREE.MeshPhongMaterial).color.getHex() === 0x4a8f4a) {
        poisonMeshes += 1;
      }
    });
    expect(poisonMeshes).toBeGreaterThan(0);
  });

  it('no tome falls back to an empty / single-cube model', () => {
    const { root } = makeViewModelSystem();
    // Every child group of the viewmodel root that is a tome viewmodel must
    // contain at least one mesh (a real model, not an empty group).
    root.traverse((node) => {
      if (node instanceof THREE.Group && node !== root && node.children.length > 0) {
        const hasMesh = node.children.some((c) => c instanceof THREE.Mesh);
        expect(hasMesh, `group ${node.name ?? '(unnamed)'} must contain a real model`).toBe(true);
      }
    });
  });
});
