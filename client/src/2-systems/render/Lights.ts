import * as THREE from 'three';
import { addToScene } from './Scene';
import { getAtmosphericSkyControl } from './sky/AtmosphericSkyControl';

/**
 * Lights module
 * Handles ambient and directional lighting
 */

interface Lights {
  ambient: THREE.AmbientLight | null;
  directional: THREE.DirectionalLight | null;
}

const lights: Lights = {
  ambient: null,
  directional: null,
};

const SHADOW_CAMERA_RANGE = 48;
const SUN_DISTANCE = 28;
let sunAzimuthDegrees = 45;
let sunElevationDegrees = 55;

/**
 * Has a level claimed the world's shadows?
 *
 * Read by the docblocks below and by nothing else; the actual claim is the
 * `castShadow` flag on the global sun. It exists so a test can assert the claim
 * happened without reaching into three.js internals, and so the flag has a name
 * that says what it means — `castShadow === false` on a light reads as "someone
 * switched it off", not "this level owns the shadows now".
 */
let globalSunShadowClaimed = false;

/**
 * Hand the world's shadows to a level, and stop the global sun casting them.
 *
 * WHY THIS IS A SEPARATE, EXPLICIT STEP
 * -------------------------------------
 * Every level that authored a sun also set `castShadow = true` on it, and
 * `initLights()` sets it on the global sun — so a loaded level had THREE
 * shadow-casting directional lights stacked: the level's sun, the global
 * camera-following sun, and the editor-baseline `Skylight` entity. Three overlapping
 * shadow maps is not three times the shadows, it is three times the DARKNESS in
 * every shadowed area, which is what made the benchmark arenas read as unlit.
 *
 * And the level suns were not even earning their pass. `DirectionalLightShadow`
 * ships an `OrthographicCamera(-5, 5, 5, -5, …)`, so an unsized level sun shadows a
 * TEN METRE box at the world origin — while still costing a full-scene depth render
 * every frame. The global sun's camera is the only one that was actually covering
 * anything (`±48`, re-centred on the player each frame).
 *
 * So "the level owns its shadows" needs two halves: the level's sun has to be given
 * a shadow volume worth having (see {@link createLevelSun}), and the global sun has
 * to stand down (this function).
 *
 * THE FALLBACK IS DELIBERATE. A level that authors no sun — four of the seven do
 * not — never calls this, and keeps the global sun's camera-following shadows. That
 * is the right way round: a shadow that follows the player is worth more than a
 * fixed one, so the fallback is the better instrument, and "no level sun" should
 * degrade to it rather than to flat lighting.
 */
export function releaseGlobalSunShadow(): void {
  globalSunShadowClaimed = true;
  if (lights.directional) {
    lights.directional.castShadow = false;
  }
}

/** Has {@link releaseGlobalSunShadow} been called? */
export function isGlobalSunShadowClaimed(): boolean {
  return globalSunShadowClaimed;
}

export interface LevelSunOptions {
  color: number;
  intensity: number;
  position: { x: number; y: number; z: number };
  /**
   * Half-width of the square region this sun shadows, in world units.
   *
   * THE number that decides whether the sun does anything. Left at three.js's default
   * it is 5 — a 10 m box at the origin — and the level pays a full-scene shadow pass
   * to render a postage stamp. Size it to the level: `FOREST_HALF_EXTENT` for the
   * forest, `AURELIA_PLAYABLE_HALF` for Aurelia, the arena half-width for a test map.
   */
  extent: number;
  /** Where the sun looks. Defaults to the origin. */
  target?: { x: number; y: number; z: number };
  /** Shadow map resolution. Defaults to 1024. */
  mapSize?: number;
  /** Beyond this distance from the target nothing needs to cast. */
  far?: number;
}

/**
 * Build a level-owned shadow-casting sun, correctly sized, and claim the shadows.
 *
 * Returns the light AND its target, because a `DirectionalLight`'s `target` is a
 * separate `Object3D` that has to be in the scene graph — a target left out of the
 * scene silently points at the last position it happened to have, which for a fresh
 * object is `(0, 0, 0)` and therefore looks correct in the editor while aiming
 * somewhere else entirely once the level is moved.
 *
 * SIDE EFFECT: calls {@link releaseGlobalSunShadow}. That is not an accident of
 * implementation, it is the invariant — a level that authors a sun owns the world's
 * shadows — and burying it here is what stops one of the call sites from forgetting
 * it and reintroducing the stacked-darkness bug. It is also why the function is not
 * named `makeSun`: read the call site and you should see the claim.
 */
export function createLevelSun(options: LevelSunOptions): {
  light: THREE.DirectionalLight;
  target: THREE.Object3D;
} {
  const light = new THREE.DirectionalLight(options.color, options.intensity);
  light.position.set(options.position.x, options.position.y, options.position.z);
  light.castShadow = true;

  const shadow = light.shadow;
  shadow.mapSize.setScalar(options.mapSize ?? 1024);
  shadow.bias = -0.0006;
  shadow.camera.near = 1;
  // The default 500 reaches far past any level and makes the depth range — and so
  // the precision of `bias` — much worse than it needs to be.
  shadow.camera.far = options.far ?? Math.max(120, options.extent * 2.5);

  const cam = shadow.camera as THREE.OrthographicCamera;
  cam.left = -options.extent;
  cam.right = options.extent;
  cam.top = options.extent;
  cam.bottom = -options.extent;
  // Without this the projection stays at three's ±5 default and every other line
  // above is decorative. It is the one line that makes `extent` mean anything.
  cam.updateProjectionMatrix();

  const target = new THREE.Object3D();
  const look = options.target ?? { x: 0, y: 0, z: 0 };
  target.position.set(look.x, look.y, look.z);
  light.target = target;

  releaseGlobalSunShadow();
  return { light, target };
}

/**
 * Scratch for the camera position in {@link updateGlobalSunlight}.
 *
 * Module-level and reused because that function is the one place the sun's anchor
 * is copied, it runs on every `onUpdate`, and nothing outside it ever holds a
 * reference. Written into rather than allocated so the value cannot escape: a
 * returned `Vector3` here would be a shared buffer handed to every caller.
 */
const sunScratch = new THREE.Vector3();

export function initLights(): Lights {
  // The claim belongs to the LIGHTS, so rebuilding them resets it. Without this the
  // new global sun casts shadows (it is constructed with `castShadow = true`) while
  // `isGlobalSunShadowClaimed()` still answers `true` from the previous world — a
  // field asserting a state the object no longer has, which is worse than no field:
  // a test reading it would be asserting on the previous session.
  globalSunShadowClaimed = false;

  lights.ambient = new THREE.AmbientLight(0xd8e8ff, 0.35);
  addToScene(lights.ambient);

  lights.directional = new THREE.DirectionalLight(0xf6f4eb, 1.0);
  lights.directional.position.set(5, 10, 7);
  lights.directional.castShadow = true;

  const shadow = lights.directional.shadow;
  shadow.mapSize.set(2048, 2048);
  shadow.radius = 4;
  shadow.bias = -0.0006;
  shadow.camera.near = 1;
  shadow.camera.far = 120;

  const cam = shadow.camera as THREE.OrthographicCamera;
  cam.left = -SHADOW_CAMERA_RANGE;
  cam.right = SHADOW_CAMERA_RANGE;
  cam.top = SHADOW_CAMERA_RANGE;
  cam.bottom = -SHADOW_CAMERA_RANGE;
  cam.updateProjectionMatrix();

  addToScene(lights.directional);
  addToScene(lights.directional.target);
  lights.directional.target.position.set(0, 0, 0);

  return lights;
}

export function getAmbientLight(): THREE.AmbientLight | null {
  return lights.ambient;
}

export function getDirectionalLight(): THREE.DirectionalLight | null {
  return lights.directional;
}

export function setAmbientIntensity(intensity: number): void {
  if (lights.ambient) {
    lights.ambient.intensity = intensity;
  }
}

export function setDirectionalIntensity(intensity: number): void {
  if (lights.directional) {
    lights.directional.intensity = intensity;
  }
}

export function setDirectionalPosition(x: number, y: number, z: number): void {
  if (lights.directional) {
    lights.directional.position.set(x, y, z);
  }
}

/**
 * The sun angles this module last applied.
 *
 * Exists because `sunAzimuthDegrees` / `sunElevationDegrees` are module-private
 * and otherwise unreadable: anything that changes the sun — the admin panel, a
 * world builder, the cinematic fly-through — had no way to put them back. A
 * system that cannot restore what it overwrites is a leak with better manners.
 */
export function getSunAngles(): { azimuthDegrees: number; elevationDegrees: number } {
  return { azimuthDegrees: sunAzimuthDegrees, elevationDegrees: sunElevationDegrees };
}

export function setDirectionalColor(color: number): void {
  if (lights.directional) {
    lights.directional.color.set(color);
  }
}

export function setSunAngles(azimuthDegrees: number, elevationDegrees: number, distance = SUN_DISTANCE): void {
  if (!lights.directional) return;
  sunAzimuthDegrees = THREE.MathUtils.euclideanModulo(azimuthDegrees, 360);
  sunElevationDegrees = THREE.MathUtils.clamp(elevationDegrees, 10, 85);
  const azimuth = THREE.MathUtils.degToRad(sunAzimuthDegrees);
  const elevation = THREE.MathUtils.degToRad(sunElevationDegrees);
  const horizontalDistance = Math.cos(elevation) * distance;
  lights.directional.position.set(
    Math.sin(azimuth) * horizontalDistance,
    Math.sin(elevation) * distance,
    Math.cos(azimuth) * horizontalDistance,
  );
  lights.directional.target.position.set(0, 0, 0);
  lights.directional.target.updateMatrixWorld();
}

/**
 * Re-anchor the sun on the camera, once per frame.
 *
 * Both allocations and calls below were removed.
 *
 * 1. `new THREE.Vector3().copy(playerPosition)`. One heap object per frame, read
 *    four lines later and by nothing else. It is a module-level scratch now. This is
 *    the smallest possible version of the recurring shape in `AGENTS.md`: the code
 *    is correct, it just pays GC for a value it already had.
 *
 * 2. The four `shadowCamera.{left,right,top,bottom}` writes plus
 *    `updateProjectionMatrix()`. `SHADOW_CAMERA_RANGE` is a module constant and
 *    nothing on any path writes those four fields again — `initLights` sets them once
 *    and calls `updateProjectionMatrix()` itself. So this was rebuilding an identical
 *    96x96 orthographic projection on every frame of every session, to produce the
 *    exact same matrix, for a sun that moves but whose shadow volume does not.
 */
export function updateGlobalSunlight(playerPosition: THREE.Vector3): void {
  if (!lights.directional) {
    return;
  }

  // The atmospheric sky owns the sun when it is active. Standing down here
  // keeps `startWorldAtmosphere` as the single writer of the sun's position,
  // so changing the simulation time actually moves the light instead of being
  // overwritten on the next frame by this function's hardcoded angles.
  if (getAtmosphericSkyControl().isActive()) return;

  sunScratch.copy(playerPosition);
  const azimuth = THREE.MathUtils.degToRad(sunAzimuthDegrees);
  const elevation = THREE.MathUtils.degToRad(sunElevationDegrees);
  const horizontalDistance = Math.cos(elevation) * SUN_DISTANCE;
  lights.directional.position.set(
    sunScratch.x + Math.sin(azimuth) * horizontalDistance,
    sunScratch.y + Math.sin(elevation) * SUN_DISTANCE,
    sunScratch.z + Math.cos(azimuth) * horizontalDistance,
  );
  lights.directional.target.position.copy(sunScratch);
  lights.directional.target.updateMatrixWorld();
}
