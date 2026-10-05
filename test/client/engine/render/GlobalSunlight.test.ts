/**
 * `Lights.updateGlobalSunlight` runs on every `onUpdate`, so anything in it is
 * multiplied by the frame rate for the length of a session.
 *
 * TWO THINGS WERE BEING PAID FOR EVERY FRAME
 * -------------------------------------------
 * 1. `new THREE.Vector3().copy(playerPosition)` — a heap object whose value is read
 *    four lines later and by nothing else.
 *
 * 2. Four `shadowCamera.{left,right,top,bottom}` writes followed by
 *    `updateProjectionMatrix()`. `SHADOW_CAMERA_RANGE` is a module constant; nothing
 *    on any path writes those four fields after `initLights`. So this rebuilt an
 *    identical 96x96 orthographic projection every frame, to produce a bit-identical
 *    matrix, for a sun that moves but whose shadow volume does not.
 *
 * The second one is the shape `AGENTS.md` §3 keeps warning about, wearing a maths
 * costume: an expensive call sitting next to correct code, with nothing to indicate
 * it is a no-op. Nothing looks wrong. It is just work whose output is discarded.
 *
 * The assertions are on OBSERVABLE STATE — matrix contents and call counts on a
 * spy — rather than on the implementation, because "did you stop allocating" is only
 * answerable by reading the source, and a test that reads the source is a comment.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import {
  initLights,
  updateGlobalSunlight,
  setSunAngles,
  getDirectionalLight,
} from '@engine/2-systems/render/Lights';
import { initScene, clearScene } from '@engine/2-systems/render/Scene';
import { mountEngineGlobalProxy } from '@engine/0-foundation/foundation/EngineGlobals';

describe('updateGlobalSunlight', () => {
  beforeEach(() => {
    mountEngineGlobalProxy();
    initScene();
    initLights();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    // `Lights` has no `dispose` of its own — its lights live in the scene, so the
    // scene is what has to be emptied. Calling a non-existent disposer here would
    // have failed the whole suite for a reason that has nothing to do with lighting.
    clearScene();
  });

  it('still re-anchors the sun on the camera every frame', () => {
    const light = getDirectionalLight();
    expect(light).not.toBeNull();

    updateGlobalSunlight(new THREE.Vector3(0, 0, 0));
    const atOrigin = light!.position.clone();
    updateGlobalSunlight(new THREE.Vector3(100, 0, 0));
    const moved = light!.position.clone();

    // The whole reason this function exists: the sun follows, so its ±48 shadow box
    // covers wherever the player is standing. A "fix" that stopped calling it would
    // leave the shadow volume parked at the origin.
    expect(moved.x - atOrigin.x).toBeCloseTo(100, 4);
    expect(moved.y).toBeCloseTo(atOrigin.y, 4);
    expect(moved.z).toBeCloseTo(atOrigin.z, 4);
  });

  it('moves the shadow target with the camera too', () => {
    const light = getDirectionalLight()!;
    updateGlobalSunlight(new THREE.Vector3(5, 0, 7));
    expect(light.target.position.x).toBeCloseTo(5, 5);
    expect(light.target.position.z).toBeCloseTo(7, 5);
  });

  it('does not rebuild the shadow projection matrix per frame', () => {
    const light = getDirectionalLight()!;
    const shadowCamera = light.shadow.camera as THREE.OrthographicCamera;
    const spy = vi.spyOn(shadowCamera, 'updateProjectionMatrix');

    for (let frame = 0; frame < 120; frame += 1) {
      updateGlobalSunlight(new THREE.Vector3(frame, 0, 0));
    }

    expect(spy).not.toHaveBeenCalled();
  });

  it('leaves the shadow volume at the extent initLights configured', () => {
    const light = getDirectionalLight()!;
    const shadowCamera = light.shadow.camera as THREE.OrthographicCamera;

    // Recorded BEFORE any frame, then compared after 60 frames. If the removed code
    // were reinstated this would still pass on values — so the assertion above (the
    // call count) is the one that actually pins the behaviour. This one exists so a
    // future edit that changes SHADOW_CAMERA_RANGE has to change it on purpose.
    const before = {
      left: shadowCamera.left,
      right: shadowCamera.right,
      top: shadowCamera.top,
      bottom: shadowCamera.bottom,
    };

    for (let frame = 0; frame < 60; frame += 1) {
      updateGlobalSunlight(new THREE.Vector3(frame * 3, 2, -frame));
    }

    expect({
      left: shadowCamera.left,
      right: shadowCamera.right,
      top: shadowCamera.top,
      bottom: shadowCamera.bottom,
    }).toEqual(before);
    expect(before.left).toBe(-48);
    expect(before.right).toBe(48);
  });

  it('keeps the projection matrix consistent with the configured extent', () => {
    // The removed `updateProjectionMatrix()` call is harmless only because
    // `initLights()` already applied it. Assert the matrix is actually correct, so
    // "we stopped calling it" cannot degrade into "the volume was never set up".
    const light = getDirectionalLight()!;
    const shadowCamera = light.shadow.camera as THREE.OrthographicCamera;

    updateGlobalSunlight(new THREE.Vector3(1, 2, 3));

    const expected = new THREE.OrthographicCamera(
      shadowCamera.left,
      shadowCamera.right,
      shadowCamera.top,
      shadowCamera.bottom,
      shadowCamera.near,
      shadowCamera.far,
    );
    expected.updateProjectionMatrix();

    expect(shadowCamera.projectionMatrix.elements).toEqual(expected.projectionMatrix.elements);
  });

  it('still moves the sun when the authored angle changes', () => {
    // The removed code was unrelated to sun angles, but it sat in the same function
    // — so this guards against "optimising" by dropping a line that turned out to be
    // load-bearing.
    const light = getDirectionalLight()!;
    setSunAngles(10, 20);
    updateGlobalSunlight(new THREE.Vector3(0, 0, 0));
    const lowSun = light.position.clone();

    setSunAngles(10, 80);
    updateGlobalSunlight(new THREE.Vector3(0, 0, 0));

    expect(light.position.y).toBeGreaterThan(lowSun.y);
  });
});