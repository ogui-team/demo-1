import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { WeaponPresentationSystem } from '../../client/src/2-systems/gameplay/game/WeaponPresentationSystem';
import { VFXMaker } from '../../client/src/2-systems/gameplay/systems/rendering/VFXMaker';

describe('toolbar torch presentation', () => {
  it('draws the selected torch and enables a warm world light only while held', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(75, 1.6, 0.1, 500);
    scene.add(camera);
    const vfxMaker = new VFXMaker(scene, camera);
    let activeItemId: string | null = 'torch';
    const system = new WeaponPresentationSystem({
      scene,
      getCamera: () => camera,
      getLocalPlayerId: () => 'player-torch',
      weaponSystem: { getEquipped: () => 'weapon_pistol' },
      playerModels: { getGroup: () => null },
      vfxMaker,
      getToolbarSystem: () => ({
        getActiveSlot: () => ({ itemId: activeItemId, instanceId: 'torch-instance' }),
      }),
    });

    system.update(1 / 60);

    const light = scene.children.find((child) => child instanceof THREE.PointLight) as THREE.PointLight | undefined;
    expect(light).toBeDefined();
    expect(light?.color.getHex()).toBe(0xffbd72);
    expect(light?.castShadow).toBe(false);
    expect(system.getDiagnostics().viewModelVisible).toBe(true);

    activeItemId = 'weapon_pistol';
    system.update(1 / 60);
    expect(scene.children.some((child) => child instanceof THREE.PointLight)).toBe(false);

    system.dispose();
  });
});
