/**
 * Exactly one shadow-casting directional light, and it belongs to the level.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * A loaded level had THREE shadow-casting directional lights stacked on it:
 *
 *   1. the level's own sun (`castShadow = true` in the builder)
 *   2. the global camera-following sun (`initLights`, unconditional on every boot)
 *   3. the editor-baseline `Skylight` entity, which `ensureEditorEnvironment()`
 *      creates from `LevelPersistenceService` on EVERY level load
 *
 * Three overlapping shadow maps is not three times the shadows — it is three times
 * the DARKNESS in every shadowed area. That is what made the benchmark arenas read
 * as unlit rather than as lit.
 *
 * And two of the three were not earning their pass. `DirectionalLightShadow` ships
 * an `OrthographicCamera(-5, 5, 5, -5, …)`, so an unsized sun shadows a TEN METRE
 * box at the world origin while still costing a full-scene depth render every frame.
 * Only the global sun's camera (`±48`, re-centred on the player) covered anything.
 *
 * THE INVARIANT, STATED AS A RULE
 * -------------------------------
 * A level either authors a shadow-casting sun of its own — sized to the level — or
 * inherits the global camera-following one. Never both, never neither.
 *
 * The first half is asserted here. The second half is asserted by
 * `test/client/gameplay/LevelSunOwnership.test.ts`, which builds the real levels.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import {
  initLights,
  getDirectionalLight,
  createLevelSun,
  releaseGlobalSunShadow,
  isGlobalSunShadowClaimed,
} from '@engine/2-systems/render/Lights';
import { initScene, clearScene } from '@engine/2-systems/render/Scene';
import { mountEngineGlobalProxy } from '@engine/0-foundation/foundation/EngineGlobals';

describe('level sun shadow ownership', () => {
  beforeEach(() => {
    mountEngineGlobalProxy();
    initScene();
    initLights();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearScene();
  });

  it('the global sun casts shadows until a level claims them', () => {
    // The fallback. Four of the seven level builders author no sun, and they must not
    // degrade to flat lighting — they inherit this.
    expect(getDirectionalLight()!.castShadow).toBe(true);
    expect(isGlobalSunShadowClaimed()).toBe(false);
  });

  it('resets the claim when the lights are rebuilt', () => {
    // The claim describes the CURRENT lights. A hot reload runs `initLights()`
    // against the same scene, producing a new global sun that casts shadows again —
    // so a stale `true` here would report a state the object no longer has, and any
    // test reading it would be asserting on the previous session.
    createLevelSun({ color: 0xffffff, intensity: 1, position: { x: 1, y: 2, z: 3 }, extent: 20 });
    expect(isGlobalSunShadowClaimed()).toBe(true);
    expect(getDirectionalLight()!.castShadow).toBe(false);

    initLights();

    expect(isGlobalSunShadowClaimed()).toBe(false);
    expect(getDirectionalLight()!.castShadow).toBe(true);
  });

  it('createLevelSun claims the shadows and stands the global sun down', () => {
    const { light, target } = createLevelSun({
      color: 0xffffff,
      intensity: 1,
      position: { x: 40, y: 70, z: 30 },
      extent: 60,
    });

    expect(isGlobalSunShadowClaimed()).toBe(true);
    expect(getDirectionalLight()!.castShadow).toBe(false);
    // The whole point: the level's sun is the one that casts.
    expect(light.castShadow).toBe(true);
    expect(target).toBe(light.target);
  });

  it('sizes the shadow volume to the level instead of three.js\'s ±5 default', () => {
    const { light } = createLevelSun({
      color: 0xffffff,
      intensity: 1,
      position: { x: 40, y: 70, z: 30 },
      extent: 60,
    });
    const cam = light.shadow.camera as THREE.OrthographicCamera;

    expect(cam.left).toBe(-60);
    expect(cam.right).toBe(60);
    expect(cam.top).toBe(60);
    expect(cam.bottom).toBe(-60);
    // Without `updateProjectionMatrix()` the projection stays at three's default
    // and every one of the four assertions above is decorative. This is the one
    // that makes `extent` mean anything, so it is asserted directly.
    const expected = new THREE.OrthographicCamera(-60, 60, 60, -60, cam.near, cam.far);
    expected.updateProjectionMatrix();
    expect(cam.projectionMatrix.elements).toEqual(expected.projectionMatrix.elements);
  });

  it('places the target in the scene graph rather than leaving it orphaned', () => {
    // A DirectionalLight whose target was never added to the scene points at the
    // target's last world position — which for a fresh Object3D is (0,0,0). That
    // looks right in the editor and aims somewhere else once the level is moved,
    // so the caller must be able to see the target it has to add.
    const { light, target } = createLevelSun({
      color: 0xffffff,
      intensity: 1,
      position: { x: 40, y: 70, z: 30 },
      extent: 60,
      target: { x: 5, y: 0, z: -3 },
    });

    expect(light.target).toBe(target);
    expect(target.position.x).toBe(5);
    expect(target.position.z).toBe(-3);
    // Distinct object, not the light itself.
    expect(target).not.toBe(light);
  });

  it('pulls the shadow far plane in to the level instead of three\'s 500', () => {
    const { light } = createLevelSun({
      color: 0xffffff,
      intensity: 1,
      position: { x: 40, y: 70, z: 30 },
      extent: 60,
    });
    const cam = light.shadow.camera as THREE.OrthographicCamera;

    // 500 reaches far past a 120 m arena and stretches the depth range, which is
    // what `bias` has to fight. This must still clear the light's own distance
    // from the target (70 m here) or the level shadows itself away.
    expect(cam.far).toBeLessThan(500);
    expect(cam.far).toBeGreaterThan(70);
  });

  it('leaves the claim idempotent — two level suns do not toggle the global back on', () => {
    releaseGlobalSunShadow();
    createLevelSun({ color: 0xffffff, intensity: 1, position: { x: 1, y: 2, z: 3 }, extent: 20 });
    expect(getDirectionalLight()!.castShadow).toBe(false);

    releaseGlobalSunShadow();
    expect(getDirectionalLight()!.castShadow).toBe(false);
  });

  it('never lets a level sun be a point light wearing a directional name', () => {
    // The regression that started all of this: `LightComponentType` had no
    // 'directional' member, `createLightEntry` fell through to `else { PointLight }`,
    // and a shadow-casting PointLight is SIX cube faces. A factory that names a
    // directional light must not be able to build anything else.
    const { light } = createLevelSun({
      color: 0xffffff,
      intensity: 1,
      position: { x: 1, y: 2, z: 3 },
      extent: 20,
    });

    expect(light).toBeInstanceOf(THREE.DirectionalLight);
    expect(light).not.toBeInstanceOf(THREE.PointLight);
    // The cube-face multiplier, stated as the thing that must never happen here.
    expect((light as unknown as { isPointLight?: boolean }).isPointLight).not.toBe(true);
  });
});