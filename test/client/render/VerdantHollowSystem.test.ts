// @vitest-environment happy-dom
//
// The hollow as a lifecycle, driven through the REAL system with a fake engine.
//
// The failure this suite exists to catch is the one AGENTS.md §3 names: a demo
// that is constructed, wired and even animated, but never actually starts, stops,
// or gives back the global state it took. A test that only builds the world
// cannot see that; a test that drives `start()`/`update()`/`stop()` through the
// injected host can.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { CameraAuthority } from '../../../client/src/1-kernel/core/CameraState';
import type {
  FlythroughEnvironmentSnapshot,
  FlythroughFrameStats,
  FlythroughGpuCounters,
  FlythroughHost,
  FlythroughRenderOrigin,
  GpuTimingSnapshot,
} from '../../../client/src/2-systems/render/cinematic/FlythroughCameraSystemTypes';
import type { PipelinePreset } from '../../../client/src/2-systems/render/cinematic/PipelinePresets';
import type { FlythroughEnvironment } from '../../../client/src/2-systems/render/cinematic/FlythroughShots';
import { VerdantHollowSystem } from '../../../client/src/2-systems/render/cinematic/verdant/VerdantHollowSystem';

const LIGHT_LOAD = {
  trees: 8,
  leaves: 120,
  ferns: 60,
  mushrooms: 4,
  fireflies: 20,
  shafts: 2,
  fallingLeaves: 10,
};

const ENV_SNAPSHOT: FlythroughEnvironmentSnapshot = {
  sunAzimuthDegrees: 10,
  sunElevationDegrees: 50,
  sunColor: 0xffffff,
  sunIntensity: 1,
  ambientColor: 0xffffff,
  ambientIntensity: 1,
  fogColor: 0x000000,
  fogDensity: 0.01,
  sunCastShadow: true,
  sceneBackground: null,
  cameraAuthority: 'menu',
};

const STATS: FlythroughFrameStats = { fps: 60, frameMs: 5, updateMs: 2, renderMs: 3 };

function gpuTiming(gpuMs: number): GpuTimingSnapshot {
  return {
    supported: true,
    reason: '',
    gpuMs,
    sampleCount: 1,
    disjointCount: 0,
    lostCount: 0,
    pending: false,
    impliedFps: gpuMs > 0 ? 1000 / gpuMs : -1,
  };
}

function createFakeHost(camera: THREE.PerspectiveCamera, scene: THREE.Scene): {
  host: FlythroughHost;
  calls: {
    push: number;
    pop: number;
    freeze: number;
    shadows: Array<boolean>;
    authority: Array<CameraAuthority>;
    sync: number;
    beginGpuCapture: number;
    endGpuCapture: number;
    applyEnvironment: number;
    sky: number;
    capture: number;
    restore: number;
  };
  lastEnvironment: () => FlythroughEnvironment | null;
  lastSky: () => { top: number; bottom: number } | null;
  restored: () => FlythroughEnvironmentSnapshot | null;
} {
  const calls = {
    push: 0,
    pop: 0,
    freeze: 0,
    shadows: [] as boolean[],
    authority: [] as CameraAuthority[],
    sync: 0,
    beginGpuCapture: 0,
    endGpuCapture: 0,
    applyEnvironment: 0,
    sky: 0,
    capture: 0,
    restore: 0,
  };
  let lastEnvironment: FlythroughEnvironment | null = null;
  let lastSky: { top: number; bottom: number } | null = null;
  let restored: FlythroughEnvironmentSnapshot | null = null;
  let frozen = false;

  const host: FlythroughHost = {
    getCamera: () => camera,
    getScene: () => scene,
    getRenderer: () => null,
    getFrameStats: () => STATS,
    getGpuCounters: () => ({ drawCalls: 12, triangles: 1000 }) as FlythroughGpuCounters,
    getGpuTiming: () => gpuTiming(6),
    getPipelineConfig: () => null as PipelinePreset | null,
    applyPipelineConfig: () => false,
    setPipelineEnabled: () => true,
    setPipelineLook: () => true,
    getPipelineLook: () => null,
    beginGpuCapture: () => {
      calls.beginGpuCapture += 1;
    },
    endGpuCapture: () => {
      calls.endGpuCapture += 1;
    },
    getRenderOrigin: () => null as FlythroughRenderOrigin | null,
    getEffectiveRenderOrigin: () => null as FlythroughRenderOrigin | null,
    getRenderOriginBandMetres: () => null,
    getRenderOriginRebaseCount: () => 0,
    getGroundHeight: () => 0,
    getWaterLevel: () => null,
    captureEnvironment: () => {
      calls.capture += 1;
      return ENV_SNAPSHOT;
    },
    restoreEnvironment: (snapshot) => {
      calls.restore += 1;
      restored = snapshot;
    },
    applyEnvironment: (environment) => {
      calls.applyEnvironment += 1;
      lastEnvironment = environment;
    },
    setSkyGradient: (top, bottom) => {
      calls.sky += 1;
      lastSky = { top, bottom };
    },
    setWaterTint: () => {},
    setShadowsEnabled: (enabled) => {
      calls.shadows.push(enabled);
    },
    getCameraAuthority: () => 'game',
    setCameraAuthority: (authority) => {
      calls.authority.push(authority);
    },
    syncCameraToState: () => {
      calls.sync += 1;
    },
    pushInputContext: () => {
      calls.push += 1;
    },
    popInputContext: () => {
      calls.pop += 1;
    },
    setSimulationFrozen: (value) => {
      calls.freeze += 1;
      frozen = value;
    },
    hasViewModel: () => false,
    isHotkeyAllowed: () => true,
  };

  return {
    host,
    calls,
    lastEnvironment: () => lastEnvironment,
    lastSky: () => lastSky,
    restored: () => restored,
  };
}

describe('VerdantHollowSystem', () => {
  let camera: THREE.PerspectiveCamera;
  let scene: THREE.Scene;
  let fake: ReturnType<typeof createFakeHost>;
  let system: VerdantHollowSystem;
  let exitHandler: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 500);
    camera.position.set(0, 1.7, 0);
    scene = new THREE.Scene();
    fake = createFakeHost(camera, scene);
    system = new VerdantHollowSystem(fake.host);
    system.applyLoad(LIGHT_LOAD);
    exitHandler = vi.fn();
    system.setExitHandler(() => {
      exitHandler();
    });
  });

  afterEach(() => {
    system.dispose();
    document.body.innerHTML = '';
  });

  it('starts, owns the camera and the global seams, and mounts the HUD', () => {
    expect(system.start()).toBe(true);
    expect(system.isActive()).toBe(true);

    expect(scene.getObjectByName('verdant-hollow')).toBeInstanceOf(THREE.Group);
    expect(camera.near).toBe(0.08);
    expect(camera.far).toBe(280);
    expect(camera.fov).toBe(58);

    expect(fake.calls.push).toBe(1);
    expect(fake.calls.authority).toEqual(['menu']);
    expect(fake.calls.shadows).toEqual([false]);
    expect(fake.calls.applyEnvironment).toBe(1);
    expect(fake.calls.sky).toBe(0);
    expect(fake.lastEnvironment()?.fogDensity).toBeGreaterThan(0);
    expect(document.body.children.length).toBeGreaterThan(0);
  });

  it('walks the character on update, and stops walking while paused', () => {
    system.start();
    const start = camera.position.clone();

    system.update(0.5);
    expect(camera.position.distanceTo(start)).toBe(0);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', key: 'w', bubbles: true }));
    system.update(0.5);
    expect(camera.position.distanceTo(start)).toBeGreaterThan(0.01);
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', key: 'w', bubbles: true }));

    system.togglePause();
    const paused = camera.position.clone();
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', key: 'w', bubbles: true }));
    system.update(1);
    expect(camera.position.distanceTo(paused)).toBe(0);
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', key: 'w', bubbles: true }));
  });

  it('restores every global it took on stop', () => {
    const originalPosition = camera.position.clone();
    const originalQuaternion = camera.quaternion.clone();

    system.start();
    system.update(0.016);

    system.stop();

    expect(system.isActive()).toBe(false);
    expect(scene.getObjectByName('verdant-hollow')).toBeUndefined();
    expect(scene.getObjectByName('verdant-character')).toBeUndefined();
    expect(camera.position.distanceTo(originalPosition)).toBeLessThan(1e-6);
    expect(camera.quaternion.angleTo(originalQuaternion)).toBeLessThan(1e-6);
    expect(camera.near).toBe(0.1);
    expect(camera.far).toBe(500);
    expect(camera.fov).toBe(75);
    expect(fake.calls.pop).toBe(1);
    expect(fake.calls.restore).toBe(1);
    expect(fake.calls.endGpuCapture).toBe(1);
    expect(fake.calls.sync).toBeGreaterThan(0);
    expect(exitHandler).toHaveBeenCalledTimes(1);
    expect(fake.calls.freeze).toBe(2); // freeze on start, unfreeze on stop
  });

  it('steps the population ladder and resets it', () => {
    system.start();
    system.stepLoad(1);
    expect(system.getLoad().trees).toBe(560);
    system.stepLoad(-1);
    expect(system.getLoad().trees).toBe(380);
    system.resetLoad();
    expect(system.getLoad().trees).toBe(380);
  });

  it('runs the benchmark ladder and gives the player their forest back', () => {
    system.start();
    const before = system.getLoad();

    system.toggleBenchmark();
    expect(system.getSweepState().running).toBe(true);
    expect(system.getLoad().trees).toBe(0); // the ladder opens on the bare floor

    system.update(0.016);
    system.toggleBenchmark();
    expect(system.getSweepState().running).toBe(false);
    system.update(0.016);
    expect(system.getLoad()).toEqual(before);
  });

  it('spawns the avatar in the forest and walks it with WASD', () => {
    system.start();
    const character = scene.getObjectByName('verdant-character');
    expect(character).toBeInstanceOf(THREE.Group);
    // The avatar is a child of the level group, not a sibling: the floating
    // origin moves the group, and a sibling would stay behind while the ground
    // moved — the "ground shifts" report.
    const level = scene.getObjectByName('verdant-hollow');
    expect(level?.getObjectByName('verdant-character')).toBe(character);
    const before = character!.position.clone();

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', key: 'w', bubbles: true }));
    system.update(0.5);
    expect(character!.position.distanceTo(before)).toBeGreaterThan(0.01);
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', key: 'w', bubbles: true }));
  });

  it('hands control to the free camera and returns to the walk', () => {
    system.start();
    system.update(0.5);

    expect(system.toggleFreeCamera()).toBe(true);
    expect(system.isFreeCameraActive()).toBe(true);

    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', key: 'w', bubbles: true }));
    const before = camera.position.clone();
    system.update(0.5);
    expect(camera.position.distanceTo(before)).toBeGreaterThan(0);
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', key: 'w', bubbles: true }));

    expect(system.toggleFreeCamera()).toBe(false);
    expect(system.isFreeCameraActive()).toBe(false);
    system.update(0.016);
    expect(Number.isFinite(camera.position.x)).toBe(true);
    expect(Number.isFinite(camera.position.y)).toBe(true);
    expect(Number.isFinite(camera.position.z)).toBe(true);
  });

  it('dispose() removes every window listener the constructor registered', () => {
    // The constructor registers keydown+keyup+mousemove capture handlers on
    // `window`. dispose() used to remove only keydown, leaving the other two
    // closures pinning the disposed instance (and its world) forever.
    const removeSpy = vi.spyOn(window, 'removeEventListener');

    system.dispose();

    const removed = removeSpy.mock.calls.map(([type]) => type);
    expect(removed).toContain('keydown');
    expect(removed).toContain('keyup');
    expect(removed).toContain('mousemove');
    removeSpy.mockRestore();
  });

  it('is idempotent on a second start and on a second stop', () => {
    expect(system.start()).toBe(true);
    expect(system.start()).toBe(true);
    system.stop();
    expect(() => system.stop()).not.toThrow();
    expect(exitHandler).toHaveBeenCalledTimes(1);
  });
});