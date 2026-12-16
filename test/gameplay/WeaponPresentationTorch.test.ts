import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { WeaponPresentationSystem } from '../../client/src/2-systems/gameplay/game/WeaponPresentationSystem';
import { VFXMaker } from '../../client/src/2-systems/gameplay/systems/rendering/VFXMaker';
import { getAtmosphericSkyControl } from '@engine/2-systems/render/sky/AtmosphericSkyControl';

describe('toolbar torch presentation', () => {
  it('draws the selected torch and grows the always-on body light while held', () => {
    // Deterministic daytime so the torch reads its authored (non-night)
    // reach/intensity; the night widening is covered by the shared contract
    // test for isNightTime and by the server's warmth status.
    getAtmosphericSkyControl().setTimeOfDay(0.5);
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

    const lights = scene.children.filter((child) => child instanceof THREE.PointLight) as THREE.PointLight[];
    expect(lights).toHaveLength(1);
    const light = lights[0];
    expect(light.color.getHex()).toBe(0xffbd72);
    expect(light.castShadow).toBe(false);
    // The torch is the large setting: 24 m reach at 20 intensity.
    expect(light.distance).toBe(24);
    expect(light.intensity).toBe(20);
    expect(system.getDiagnostics().viewModelVisible).toBe(true);

    activeItemId = 'weapon_pistol';
    system.update(1 / 60);
    // The body light is deliberately permanent — every held item carries a
    // small one — and switching away only shrinks it back. It must not be
    // removed, and it must not accumulate a second light.
    const afterSwap = scene.children.filter((child) => child instanceof THREE.PointLight) as THREE.PointLight[];
    expect(afterSwap).toHaveLength(1);
    expect(afterSwap[0]).toBe(light);
    expect(light.distance).toBe(6);
    expect(light.intensity).toBe(4);

    system.dispose();
  });
});
