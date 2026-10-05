/**
 * LightingSystem â€” a light component's `type` must build the light it names.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * `LightComponentType` was `'point' | 'spot'`, but component data is not validated
 * on the way in, and `WorldBuildService` created its baseline sun with
 * `type: 'directional'` â€” a value the union did not contain and nothing rejected.
 *
 * `LightingSystem.createLightEntry` was then:
 *
 *   if (data.type === 'spot') { â€¦ SpotLight â€¦ } else { â€¦ PointLight â€¦ }
 *
 * The `else` looks exhaustive because the TYPE SAYS the union has two members. It
 * did not: the unrecognised string fell into the catch-all and became a
 * `PointLight` with `distance` left undefined (three's default `0`, i.e. infinite)
 * and `castShadow` true. A point-light shadow is SIX cube faces at 1024Â² each with
 * a 500 m far plane, so the misread cost six full-scene depth passes every frame,
 * permanently, for a light the author had asked to be a sun â€” with no error, no
 * warning, and no counter that moved.
 *
 * Two things are asserted, and the second is the one that would have caught it
 * sooner: the sun builds a `DirectionalLight`, and an UNRECOGNISED type produces
 * no light at all plus a console warning. A system that builds something for
 * unknown input is the black-hole classifier from `AGENTS.md` Â§3 â€” the fix is not
 * "return the right thing more often", it is "make the unknown case observable".
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import { EntityManager } from '@engine/1-kernel/core/EntityManager';
import { LightingSystem } from '@engine/2-systems/gameplay/systems/rendering/LightingSystem';
import type { LightComponentData } from '@engine/2-systems/gameplay/systems/components/LightComponent';

interface Harness {
  entityManager: EntityManager;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  lighting: LightingSystem;
  lightsInScene(): THREE.Light[];
}

function makeHarness(): Harness {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 1000);
  camera.position.set(0, 0, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);

  const entityManager = new EntityManager({ enableLogging: false });
  const lighting = new LightingSystem(entityManager, scene, camera, {
    shadowCastDistance: 50,
    visibilityDistance: 100,
  });

  return {
    entityManager,
    scene,
    camera,
    lighting,
    lightsInScene: () => {
      const found: THREE.Light[] = [];
      scene.traverse((object) => {
        if ((object as THREE.Light).isLight === true) found.push(object as THREE.Light);
      });
      return found;
    },
  };
}

/**
 * Add a light component the way production data reaches the system: as an
 * unvalidated record, which is precisely how `'directional'` got in.
 */
function addLight(
  harness: Harness,
  data: Record<string, unknown>,
  position = { x: 0, y: 0, z: 0 },
): void {
  const entity = harness.entityManager.createEntity('LightProbe', { position, rotation: { x: 0, y: 0, z: 0 } });
  entity.addComponent({ name: 'light', data: data as unknown as LightComponentData });
}

describe('LightingSystem light type', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = makeHarness();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds a DirectionalLight for type "directional" â€” not a PointLight', () => {
    // The authored sun from `WorldBuildService`: positioned at y=40 so no player
    // ever stands near it.
    addLight(harness, { type: 'directional', color: 0xb8d7ff, intensity: 1.1, castShadow: true },
      { x: 0, y: 40, z: 0 });

    harness.lighting.start();

    const lights = harness.lightsInScene();
    expect(lights).toHaveLength(1);
    // The specific assertion that would have caught this: a PointLight here means
    // six cube shadow faces for a light authored as a sun.
    expect(lights[0]).not.toBeInstanceOf(THREE.PointLight);
    expect(lights[0]).toBeInstanceOf(THREE.DirectionalLight);
    expect((lights[0] as THREE.DirectionalLight).castShadow).toBe(true);
  });

  it('gives a directional light a target, because its direction is otherwise the default', () => {
    addLight(harness, { type: 'directional', color: 0xffffff, intensity: 1 });
    harness.lighting.start();

    const light = harness.lightsInScene()[0] as THREE.DirectionalLight;
    // A DirectionalLight with the default target aims (0,0,0)â†’(0,1,0). Without a
    // target node, EVERY surface faces the same way â€” a lit-but-flat world.
    expect(light.target).toBeDefined();
    expect(light.target).not.toBe(light);
    expect(light.target.parent).toBe(harness.scene);
  });

  it('does not give a point light a target it cannot use', () => {
    addLight(harness, { type: 'point', color: 0xffffff, intensity: 1 });
    harness.lighting.start();

    const light = harness.lightsInScene()[0];
    expect(light).toBeInstanceOf(THREE.PointLight);
    // `THREE.Light` has no `target` member at all; this asserts the entry did not
    // manufacture one, which is what the old `as THREE.SpotLight` cast hid.
    expect((light as unknown as { target?: THREE.Object3D }).target).toBeUndefined();
  });

  it('still builds spot and point lights correctly', () => {
    addLight(harness, { type: 'spot', color: 0xffd8b4, intensity: 2.4, castShadow: false });
    addLight(harness, { type: 'point', color: 0xffffff, intensity: 1.4, castShadow: false });

    harness.lighting.start();

    const lights = harness.lightsInScene();
    expect(lights).toHaveLength(2);
    expect(lights.some((light) => light instanceof THREE.SpotLight)).toBe(true);
    expect(lights.some((light) => light instanceof THREE.PointLight)).toBe(true);
  });

  it('makes an unrecognised type observable instead of building a substitute', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // A value that is neither point, spot nor directional â€” exactly the situation
    // that produced the original six-face cube shadow map.
    addLight(harness, { type: 'sun', color: 0xffffff, intensity: 1, castShadow: true });

    harness.lighting.start();

    expect(harness.lightsInScene()).toHaveLength(0);
    expect(warn).toHaveBeenCalled();
    expect(String(warn.mock.calls[0]?.[0])).toContain('sun');
  });

  it('does not choke on the unknown type across a frame â€” the entry is never registered', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    addLight(harness, { type: 'nonsense', color: 0xffffff, intensity: 1 });

    harness.lighting.start();
    expect(() => harness.lighting.update(0.016)).not.toThrow();
    expect(() => harness.lighting.update(0.016)).not.toThrow();

    expect(harness.lightsInScene()).toHaveLength(0);
    // One warning at construction, not one per frame â€” the point of bailing before
    // registration rather than warning inside `update()`.
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('exempts a directional light from distance culling', () => {
    addLight(harness, { type: 'directional', color: 0xffffff, intensity: 1, castShadow: true },
      { x: 900, y: 900, z: 900 });
    harness.lighting.start();

    const light = harness.lightsInScene()[0];

    // 1500 m away: far past both `shadowCastDistance` and `visibilityDistance`.
    harness.lighting.update(0.016);

    // A directional light's POSITION is only the anchor its direction is measured
    // from. Distance from the camera says nothing about whether it is relevant, so
    // distance-culling it switches the world's only sun off at the map edge â€” which
    // is precisely what the original `PointLight` misread prevented from happening
    // but for the wrong reason.
    expect(light.visible).toBe(true);
    expect(light.castShadow).toBe(true);
  });

  it('still distance-culls a point light, so the exemption above is narrow', () => {
    addLight(harness, { type: 'point', color: 0xffffff, intensity: 1, castShadow: true },
      { x: 300, y: 0, z: 0 });
    harness.lighting.start();

    const light = harness.lightsInScene()[0];
    harness.lighting.update(0.016);

    // 300 m > visibilityDistance (100). The directional case must not have made
    // every light immortal.
    expect(light.visible).toBe(false);
    expect(light.castShadow).toBe(false);
  });

  it('keeps a nearby point light shadowing', () => {
    addLight(harness, { type: 'point', color: 0xffffff, intensity: 1, castShadow: true },
      { x: 10, y: 0, z: 0 });
    harness.lighting.start();

    const light = harness.lightsInScene()[0];
    harness.lighting.update(0.016);

    expect(light.visible).toBe(true);
    expect(light.castShadow).toBe(true);
  });

  it('applies an edit to the existing light in place, without building a second one', () => {
    addLight(harness, { type: 'directional', color: 0xffffff, intensity: 1 });
    harness.lighting.start();

    const first = harness.lightsInScene()[0];
    const entity = harness.entityManager.getEntitiesWithComponent('light')[0];
    entity.addComponent({
      name: 'light',
      data: { type: 'directional', color: 0xff0000, intensity: 3, castShadow: false } as unknown as LightComponentData,
    });

    // A component ADD does not notify `onEntityUpdated` â€” `Entity.touch()` only
    // bumps a version counter, and the listener is fired from
    // `EntityManager.update`/`setEntityActive` rather than from
    // `Entity.addComponent`. So the edit lands on the next TRANSFORM update, which
    // is the only trigger `ensureLight`'s existing-entry branch actually has.
    //
    // That gap is pre-existing and is NOT what this suite is locking; it is stated
    // here so the assertion below is not mistaken for a guarantee about runtime
    // component editing. Asserting the edit applies immediately would be a green
    // test for a capability that does not exist â€” the exact failure `AGENTS.md` Â§3
    // records in `PlayerIdAuthority.test.ts`.
    harness.lighting.update(0.016);
    expect(harness.lightsInScene()[0]).toBe(first);

    harness.entityManager.update(0.016);

    const second = harness.lightsInScene()[0];
    // Same light object: the entry already existed, so the edit is applied in place
    // rather than by constructing a second sun into the scene.
    expect(second).toBe(first);
    expect(second.intensity).toBe(3);
    expect((second.color as THREE.Color).getHex()).toBe(0xff0000);
    expect(second.castShadow).toBe(false);
  });

  it('does not rebuild the light when the component type changes', () => {
    // `ensureLight` finds an existing entry by ENTITY ID and applies settings to it
    // whatever the new type says â€” the light object is not rebuilt. Pinned because
    // the entry's `type` is now the field that narrows `light` to something with a
    // `target`: if a type change ever started rebuilding, that narrowing and the
    // `target` wiring would both have to move together.
    addLight(harness, { type: 'point', color: 0xffffff, intensity: 1 });
    harness.lighting.start();
    const first = harness.lightsInScene()[0];
    expect(first).toBeInstanceOf(THREE.PointLight);

    const entity = harness.entityManager.getEntitiesWithComponent('light')[0];
    entity.addComponent({
      name: 'light',
      data: { type: 'directional', color: 0xffffff, intensity: 1 } as unknown as LightComponentData,
    });
    harness.entityManager.update(0.016);

    const after = harness.lightsInScene();
    expect(after).toHaveLength(1);
    expect(after[0]).toBe(first);
    // Still the point light it was built as, now holding the directional entry's
    // type. Documented as the current behaviour, not endorsed.
    expect(after[0]).toBeInstanceOf(THREE.PointLight);
  });

  it('removes a light from the scene when the component goes away', () => {
    addLight(harness, { type: 'directional', color: 0xffffff, intensity: 1 });
    harness.lighting.start();
    expect(harness.lightsInScene()).toHaveLength(1);

    const entity = harness.entityManager.getEntitiesWithComponent('light')[0];
    entity.removeComponent('light');
    harness.lighting.update(0.016);

    expect(harness.lightsInScene()).toHaveLength(0);
  });
});