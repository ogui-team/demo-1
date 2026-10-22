/**
 * AtmosphereControl — the developer box's single owner of the time of day.
 *
 * WHAT THIS SUITE IS FOR
 * ----------------------
 * The playtest said the Aurelia hub's trees were "completely black", and the
 * hub starts its sky at `clear_night` + midnight. There was no way to change
 * that at runtime: the time-of-day was a `const` captured at start-up, copied
 * into the dome once and into the world-lighting tandem as a captured option.
 *
 * The obvious fix does not work, and THAT is what this suite pins:
 *
 *   **A control that changes something a later frame undoes is a control that
 *   does nothing.**
 *
 * The world-lighting tandem re-derives the whole scene lighting from its time
 * EVERY FRAME. So a control that writes the time once — or writes it into a
 * captured snapshot — is undone on the very next frame. The control has to
 * write through ONE owner that both halves read LIVE.
 *
 * THE CASES
 * ---------
 *  1. the owner exists and is the only place the time lives;
 *  2. THE TRAP: the light follows the time AND STAYS there across frames,
 *     driven through the REAL `startWorldAtmosphere`;
 *  3. the light really follows the time — direction, intensity, ambient;
 *  4. a preset applies a WHOLE preset, not one field of it;
 *  5. the dome's half follows the same number (stars fade at noon);
 *  6. the admin panel writes THROUGH the owner, not into a second copy.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';

/**
 * The two module-level dependencies the sky runtime reaches for. Both are
 * replaced — the real `Engine` module boots the engine, and the real game loop
 * owns a frame clock — but everything under test (the control, the dome, the
 * world-lighting tandem) is the REAL code.
 */
const harness = vi.hoisted(() => ({
  frameCallbacks: [] as Array<(deltaTime: number) => void>,
  scene: null as unknown,
  camera: null as unknown,
}));

vi.mock('@engine/4-runtime/runtime/foundation/GameLoop', () => ({
  onUpdate: (callback: (deltaTime: number) => void) => {
    harness.frameCallbacks.push(callback);
    return () => {
      const index = harness.frameCallbacks.indexOf(callback);
      if (index >= 0) harness.frameCallbacks.splice(index, 1);
    };
  },
}));

vi.mock('@engine/4-runtime/runtime/foundation/Engine', () => ({
  getEngineScene: () => harness.scene,
  getEngineCamera: () => harness.camera,
}));

import { startWorldAtmosphere } from '@engine/4-runtime/runtime/coordinators/AtmosphericSkyRuntime';
import { AtmosphericSkyCoordinator } from '@engine/2-systems/render/sky/AtmosphericSkyCoordinator';
import { ATMOSPHERIC_WEATHER_PRESETS } from '@engine/2-systems/render/sky/AtmosphericSkyContract';
import {
  ATMOSPHERE_WEATHER_IDS,
  AtmosphericSkyControl,
  createLiveAtmosphereOptions,
  formatTimeOfDay,
} from '@engine/2-systems/render/sky/AtmosphericSkyControl';
import { computeSunMoonDirections, sampleDayNight } from '@engine/2-systems/render/DayNightCycle';
import {
  AdminPanelController,
  type AdminPanelDependencies,
} from '@engine/2-systems/editor/admin/AdminPanelController';

/** A world with the three lights the day/night tandem is allowed to write. */
function makeWorld(): {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  sun: THREE.DirectionalLight;
  ambient: THREE.AmbientLight;
  hemisphere: THREE.HemisphereLight;
} {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 1.6, 0.1, 1000);
  camera.position.set(4, 12, -6);

  const sun = new THREE.DirectionalLight(0xffffff, 1);
  sun.position.set(0, 100, 0);
  scene.add(sun);
  scene.add(sun.target);

  const ambient = new THREE.AmbientLight(0xffffff, 0.1);
  scene.add(ambient);

  const hemisphere = new THREE.HemisphereLight(0xbfd8ff, 0x404040, 0.5);
  scene.add(hemisphere);

  scene.background = new THREE.Color(0x0a0a0a);
  scene.fog = new THREE.FogExp2(0x0a0a0a, 0.008);
  return { scene, camera, sun, ambient, hemisphere };
}

/** Run the game-loop callbacks the tandem registered — one game frame each. */
function pumpFrames(frames = 1): void {
  for (let frame = 0; frame < frames; frame++) {
    for (const callback of [...harness.frameCallbacks]) callback(0.016);
  }
}

/** Minimal controller deps: nothing in this suite reads a system. */
function makeControllerDeps(
  overrides: Partial<AdminPanelDependencies> = {},
): AdminPanelDependencies {
  return {
    registry: { getSystem: <T = unknown>(_id: string): T | null => null },
    now: () => 0,
    getLocalPlayerId: () => null,
    getLocalPlayerPosition: () => null,
    getCamera: () => null,
    getScene: () => null,
    getConsole: () => null,
    getPlayController: () => null,
    setTimeScale: () => {},
    requestFrameStep: () => {},
    setFogDensity: () => {},
    getFogDensity: () => 0.08,
    setSunAngles: () => {},
    setSunIntensity: () => {},
    setAmbientIntensity: () => {},
    teleport: () => {},
    notify: () => {},
    ...overrides,
  };
}

beforeEach(() => {
  harness.frameCallbacks.length = 0;
  harness.scene = null;
  harness.camera = null;
});

afterEach(() => {
  harness.frameCallbacks.length = 0;
});

describe('the atmosphere owner', () => {
  it('holds the time of day, and a sink is told about every change', () => {
    const control = new AtmosphericSkyControl();
    const seen: number[] = [];
    control.attach({
      applyTimeOfDay: (value) => seen.push(value),
      applyWeather: () => {},
    });

    expect(control.getTimeOfDay()).toBe(0);
    control.setTimeOfDay(0.5);
    expect(control.getTimeOfDay()).toBe(0.5);
    // The sink is told about the change. It was ALSO given the current value
    // when it attached, so a consumer that attaches late is never left
    // showing the previous world's sky.
    expect(seen).toEqual([0, 0.5]);
  });

  it('reads the CURRENT time through the live source, not a snapshot', () => {
    const control = new AtmosphericSkyControl();
    const source = control.timeSource();
    expect(source()).toBe(0);
    control.setTimeOfDay(0.75);
    expect(source()).toBe(0.75);
  });

  it('builds options whose timeOfDay is a LIVE read', () => {
    const control = new AtmosphericSkyControl();
    const options = createLiveAtmosphereOptions(control);
    expect(options.timeOfDay).toBe(0);
    control.setTimeOfDay(0.25);
    // A captured value would still read 0 here — that is the whole defect.
    expect(options.timeOfDay).toBe(0.25);
  });

  it('formats the time of day as a clock the panel can show', () => {
    expect(formatTimeOfDay(0)).toBe('00:00');
    expect(formatTimeOfDay(0.25)).toBe('06:00');
    expect(formatTimeOfDay(0.5)).toBe('12:00');
    expect(formatTimeOfDay(0.75)).toBe('18:00');
  });
});

describe('the trap: a control a later frame undoes does nothing', () => {
  it('moves the world light with the time and KEEPS it there across frames', () => {
    const control = new AtmosphericSkyControl();
    const world = makeWorld();
    harness.scene = world.scene;
    harness.camera = world.camera;

    const stop = startWorldAtmosphere(createLiveAtmosphereOptions(control));
    expect(stop).toBeTypeOf('function');

    // Midnight: no sun, a thin moonlight, a dim ambient.
    control.setTimeOfDay(0);
    pumpFrames(1);
    const midnightAmbient = world.ambient.intensity;
    const midnightSun = world.sun.intensity;
    expect(midnightAmbient).toBeCloseTo(0.24, 5);
    expect(midnightSun).toBeLessThan(1);

    // The operator drags the time slider to noon.
    control.setTimeOfDay(0.5);
    pumpFrames(1);
    expect(world.ambient.intensity).toBeGreaterThan(midnightAmbient * 3);
    expect(world.sun.intensity).toBeGreaterThan(midnightSun * 4);

    // THE TRAP. The tandem re-derives the scene lighting from its time on
    // EVERY frame, so a control whose value was captured (or written once)
    // would be undone right here. Several frames, not one: the bug is
    // invisible in the frame the control was set.
    for (let frame = 0; frame < 8; frame++) {
      pumpFrames(1);
      expect(world.ambient.intensity).toBeGreaterThan(midnightAmbient * 3);
      expect(world.sun.intensity).toBeGreaterThan(midnightSun * 4);
    }
  });

  it('restores the world when the sky is stood down', () => {
    const control = new AtmosphericSkyControl();
    const world = makeWorld();
    harness.scene = world.scene;
    harness.camera = world.camera;

    const stop = startWorldAtmosphere(createLiveAtmosphereOptions(control));
    control.setTimeOfDay(0);
    pumpFrames(2);
    expect(world.ambient.intensity).toBeCloseTo(0.24, 5);

    stop?.();
    // The teardown must stop writing the scene at all.
    control.setTimeOfDay(0.5);
    pumpFrames(2);
    expect(world.ambient.intensity).toBeCloseTo(0.24, 5);
  });
});

describe('the light follows the time', () => {
  it('aims the world light where the shared direction model says, and lights the world by the same sample', () => {
    const control = new AtmosphericSkyControl();
    const world = makeWorld();
    harness.scene = world.scene;
    harness.camera = world.camera;

    startWorldAtmosphere(createLiveAtmosphereOptions(control));

    // An afternoon hour: the sun is well up, so the moon does NOT take the
    // world light over and the light points along the shared sun direction.
    const afternoon = 0.6;
    control.setTimeOfDay(afternoon);
    pumpFrames(1);

    const dirs = { sunDirection: new THREE.Vector3(), moonDirection: new THREE.Vector3() };
    computeSunMoonDirections(afternoon, dirs);
    const travelled = world.sun.position.clone().sub(world.camera.position).normalize();
    expect(travelled.dot(dirs.sunDirection)).toBeCloseTo(1, 4);

    // And the ambient/intensity are the shared sample's, not a private copy.
    const sample = sampleDayNight(afternoon);
    expect(world.ambient.intensity).toBeCloseTo(sample.ambientIntensity, 5);
    expect(world.sun.intensity).toBeCloseTo(sample.sunIntensity, 5);
  });

  it('moves the ambient from night to day, and the background with it', () => {
    const control = new AtmosphericSkyControl();
    const world = makeWorld();
    harness.scene = world.scene;
    harness.camera = world.camera;

    startWorldAtmosphere(createLiveAtmosphereOptions(control));

    control.setTimeOfDay(0);
    pumpFrames(1);
    const nightAmbient = world.ambient.intensity;
    const nightBackground = (world.scene.background as THREE.Color).getHex();

    control.setTimeOfDay(0.5);
    pumpFrames(1);
    expect(world.ambient.intensity).toBeGreaterThan(nightAmbient * 3);
    expect((world.scene.background as THREE.Color).getHex()).not.toBe(nightBackground);
  });
});

describe('a preset applies a WHOLE preset', () => {
  it('every field of every weather preset reaches the dome', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 1.6, 0.1, 1000);
    const coordinator = new AtmosphericSkyCoordinator({
      getScene: () => scene,
      getCamera: () => camera,
    });
    coordinator.attach(() => () => {});

    const control = new AtmosphericSkyControl();
    control.attach({
      applyTimeOfDay: (value) => coordinator.setTimeOfDay(value),
      applyWeather: (preset) => coordinator.setWeather(preset),
    });
    // Midnight, so the dome's daylight gate is open and the preset's own
    // star/moon visibility is what the uniforms show.
    control.setTimeOfDay(0);

    const mesh = scene.children.find((child) => child.name === 'atmospheric_sky') as THREE.Mesh;
    expect(mesh).toBeTruthy();
    const uniforms = (mesh.material as THREE.ShaderMaterial).uniforms;

    for (const id of ATMOSPHERE_WEATHER_IDS) {
      control.setWeather(id);
      const preset = ATMOSPHERIC_WEATHER_PRESETS[id]();
      expect(uniforms.uCoverage.value).toBeCloseTo(preset.cloudCoverage, 6);
      expect(uniforms.uDensity.value).toBeCloseTo(preset.cloudDensity, 6);
      expect(uniforms.uCirrus.value).toBeCloseTo(preset.cirrusAmount, 6);
      expect(uniforms.uPrecipitation.value).toBeCloseTo(preset.precipitation, 6);
      expect(uniforms.uStarVisibility.value).toBeCloseTo(preset.starVisibility, 6);
      expect(uniforms.uMoonVisibility.value).toBeCloseTo(preset.moonVisibility, 6);
      expect(uniforms.uNightAmbient.value).toBeCloseTo(preset.nightAmbient, 6);
      expect((uniforms.uSkyTop.value as THREE.Color).getHex()).toBe(preset.skyTop.getHex());
      expect((uniforms.uSkyHorizon.value as THREE.Color).getHex()).toBe(preset.skyHorizon.getHex());
      expect((uniforms.uFogColor.value as THREE.Color).getHex()).toBe(preset.fogColor.getHex());
    }

    coordinator.dispose();
  });

  it('a preset really changes MORE than one field', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 1.6, 0.1, 1000);
    const coordinator = new AtmosphericSkyCoordinator({
      getScene: () => scene,
      getCamera: () => camera,
    });
    coordinator.attach(() => () => {});
    const control = new AtmosphericSkyControl();
    control.attach({
      applyTimeOfDay: (value) => coordinator.setTimeOfDay(value),
      applyWeather: (preset) => coordinator.setWeather(preset),
    });
    control.setTimeOfDay(0);

    const mesh = scene.children.find((child) => child.name === 'atmospheric_sky') as THREE.Mesh;
    const uniforms = (mesh.material as THREE.ShaderMaterial).uniforms;
    const snapshot = (): Record<string, unknown> => ({
      coverage: uniforms.uCoverage.value,
      density: uniforms.uDensity.value,
      cirrus: uniforms.uCirrus.value,
      precipitation: uniforms.uPrecipitation.value,
      stars: uniforms.uStarVisibility.value,
      moon: uniforms.uMoonVisibility.value,
      nightAmbient: uniforms.uNightAmbient.value,
      skyTop: (uniforms.uSkyTop.value as THREE.Color).getHex(),
      skyHorizon: (uniforms.uSkyHorizon.value as THREE.Color).getHex(),
      fog: (uniforms.uFogColor.value as THREE.Color).getHex(),
    });

    control.setWeather('clear_day');
    const day = snapshot();
    control.setWeather('storm_front');
    const storm = snapshot();

    const changed = Object.keys(day).filter((key) => day[key] !== storm[key]);
    // A preset that applied ONE field would leave nine untouched.
    expect(changed.length).toBeGreaterThanOrEqual(6);

    coordinator.dispose();
  });
});

describe('the dome follows the same number the world does', () => {
  it('the stars fade out as the sun comes up', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 1.6, 0.1, 1000);
    const coordinator = new AtmosphericSkyCoordinator({
      getScene: () => scene,
      getCamera: () => camera,
    });
    coordinator.attach(() => () => {});

    const control = new AtmosphericSkyControl();
    control.attach({
      applyTimeOfDay: (value) => coordinator.setTimeOfDay(value),
      applyWeather: (preset) => coordinator.setWeather(preset),
    });
    control.setWeather('clear_night');

    const mesh = scene.children.find((child) => child.name === 'atmospheric_sky') as THREE.Mesh;
    const uniforms = (mesh.material as THREE.ShaderMaterial).uniforms;

    control.setTimeOfDay(0);
    coordinator.update(0);
    const midnightStars = uniforms.uStarVisibility.value as number;
    expect(midnightStars).toBeCloseTo(1, 5);

    control.setTimeOfDay(0.5);
    coordinator.update(0);
    const noonStars = uniforms.uStarVisibility.value as number;
    expect(noonStars).toBeCloseTo(0, 5);

    coordinator.dispose();
  });
});

describe('the admin panel writes THROUGH the owner', () => {
  it('the panel moves the time the sky reads, and reports the truth back', () => {
    const control = new AtmosphericSkyControl();
    const controller = new AdminPanelController(makeControllerDeps({ atmosphere: control }));

    expect(controller.getAtmosphereState().timeOfDay).toBe(0);

    controller.setAtmosphereTimeOfDay(0.5);
    expect(control.getTimeOfDay()).toBe(0.5);
    expect(controller.getAtmosphereState().timeOfDay).toBe(0.5);

    controller.setAtmosphereWeather('storm_front');
    expect(control.getWeather()).toBe('storm_front');
    expect(controller.getAtmosphereState().weather).toBe('storm_front');
  });

  it('the panel moves the WORLD, not just its own mirror', () => {
    const control = new AtmosphericSkyControl();
    const world = makeWorld();
    harness.scene = world.scene;
    harness.camera = world.camera;
    startWorldAtmosphere(createLiveAtmosphereOptions(control));

    const controller = new AdminPanelController(makeControllerDeps({ atmosphere: control }));
    controller.setAtmosphereTimeOfDay(0.5);
    pumpFrames(1);

    expect(world.ambient.intensity).toBeCloseTo(sampleDayNight(0.5).ambientIntensity, 5);
  });

  it('says so when nothing is reading the control', () => {
    const control = new AtmosphericSkyControl();
    const controller = new AdminPanelController(makeControllerDeps({ atmosphere: control }));
    // No sky is up, so nothing would read the value: the panel must not offer
    // a slider that does nothing (a control that reads nothing is a field that
    // lies).
    expect(controller.getAtmosphereState().active).toBe(false);

    const live = new AtmosphericSkyControl();
    live.attach({ applyTimeOfDay: () => {}, applyWeather: () => {} });
    const liveController = new AdminPanelController(makeControllerDeps({ atmosphere: live }));
    expect(liveController.getAtmosphereState().active).toBe(true);
  });
});
