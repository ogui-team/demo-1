// @vitest-environment happy-dom
//
// The engine/ services wired into MinigameStage (ambient/voice/reverb/spatial
// audio, GPU particles, melee ribbon trails, ground decals), driven through
// the REAL stage with a fake scene singleton and a fake AudioContext.
//
// What this pins beyond "constructed":
// - every service is actually constructed at mount (diagnostics), and torn
//   down at unmount;
// - service meshes land on the scene root on the DEFAULT layer, which the
//   stage camera (stage-layer only) cannot see — the facades must stamp each
//   spawn's additions onto the stage layer, or the effect is invisible while
//   every diagnostic reads healthy.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { getScene } from '@engine/2-systems/render/Scene';
import { MinigameStage, MINIGAME_STAGE_LAYER } from '../../../../client/src/4-runtime/ui/MinigameStage';
import { installAudioContextStub } from '../../minigames/audioContextStub';

vi.mock('@engine/2-systems/render/Scene', () => ({
  getScene: vi.fn(),
  initScene: vi.fn(),
  snapshotSceneRoot: vi.fn(),
  replaceSceneRoot: vi.fn(),
  addToScene: vi.fn(),
  removeFromScene: vi.fn(),
  clearScene: vi.fn(),
}));

/**
 * The shared stub's oscillator/filter params lack setValueAtTime and the
 * context has no listener/currentTime — the engine/ audio services need all
 * three. Patch a subclass in for these suites only.
 */
function installPatchedAudioStub(): void {
  installAudioContextStub();
  const OrigCtor = (globalThis as unknown as { AudioContext: new () => Record<string, unknown> }).AudioContext;
  const param = () => ({
    value: 0,
    setValueAtTime: () => {},
    linearRampToValueAtTime: () => {},
    exponentialRampToValueAtTime: () => {},
    cancelScheduledValues: () => {},
    setTargetAtTime: () => {},
  });
  class Patched extends OrigCtor {
    currentTime = 0;
    sampleRate = 44100;
    state = 'running';
    listener = {
      positionX: { value: 0 },
      positionY: { value: 0 },
      positionZ: { value: 0 },
      forwardX: { value: 0 },
      forwardY: { value: 0 },
      forwardZ: { value: 1 },
      upX: { value: 0 },
      upY: { value: 1 },
      upZ: { value: 0 },
      setPosition: () => {},
      setOrientation: () => {},
    };
    createOscillator() {
      return {
        frequency: param(),
        type: 'sine',
        detune: param(),
        connect: () => {},
        disconnect: () => {},
        start: () => {},
        stop: () => {},
      };
    }
    createBiquadFilter() {
      return {
        type: 'lowpass',
        Q: param(),
        frequency: param(),
        gain: param(),
        connect: () => {},
        disconnect: () => {},
      };
    }
  }
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = Patched as unknown as new () => Record<string, unknown>;
}

function makeGameGroup(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'minigame_stage';
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(30, 30),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.3 }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.5;
  group.add(floor);
  const prop = new THREE.Mesh(
    new THREE.SphereGeometry(0.7, 8, 8),
    new THREE.MeshLambertMaterial({ color: 0xff6b1a }),
  );
  prop.position.set(-5, 1.2, 0);
  group.add(prop);
  return group;
}

describe('MinigameStage engine/ services', () => {
  let scene: THREE.Scene;
  let camera: THREE.PerspectiveCamera;
  let group: THREE.Group;
  let stage: MinigameStage;

  beforeEach(() => {
    installPatchedAudioStub();
    scene = new THREE.Scene();
    vi.mocked(getScene).mockReturnValue(scene);
    camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 5000);
    camera.position.set(3, 4, 5);
    camera.updateMatrixWorld();
    group = makeGameGroup();
    scene.add(group);
    stage = new MinigameStage(scene, camera);
  });

  afterEach(() => {
    stage.unmount();
    vi.mocked(getScene).mockReturnValue(null as never);
  });

  it('constructs every wired service at mount and reports them in diagnostics', () => {
    stage.mount(group);
    const diag = stage.getDiagnostics();
    expect(diag.ambientAudio).toBe(true);
    expect(diag.voiceAudio).toBe(true);
    expect(diag.reverb).toBe(true);
    expect(diag.spatialAudio).toBe(true);
    expect(diag.particles).toBe(true);
    expect(diag.ribbonTrails).toBe(true);
    expect(diag.decals).toBe(true);
    // No renderer singleton in tests: prewarming is skipped, honestly reported.
    expect(diag.prewarmedShaders).toBe(0);
  });

  it('stamps spawned particle meshes onto the stage layer so the camera sees them', () => {
    stage.mount(group);
    const before = new Set(scene.children);
    stage.emitParticles({ x: 0, y: 1, z: 0 }, 'fire', 8);
    const added = scene.children.filter((c) => !before.has(c));
    expect(added.length).toBeGreaterThan(0);
    for (const child of added) {
      expect(child.layers.mask & (1 << MINIGAME_STAGE_LAYER)).not.toBe(0);
    }
  });

  it('runs the audio facades without throwing (babble, spatial tone, reverb zone)', () => {
    stage.mount(group);
    expect(() => stage.babble(300)).not.toThrow();
    expect(() => stage.setReverbZone('cave')).not.toThrow();
    const id = stage.playSpatialTone({ x: 1, y: 1, z: 1 }, 880, 200);
    expect(id).not.toBeNull();
    expect(() => stage.stopSpatialTone(id as string)).not.toThrow();
    expect(() => stage.playAmbientWind(0.6)).not.toThrow();
  });

  it('drives a melee trail end to end', () => {
    stage.mount(group);
    const id = stage.beginMeleeTrail(2);
    expect(id).toBeGreaterThanOrEqual(0);
    expect(() =>
      stage.pushMeleeTrail(id, new THREE.Vector3(0, 1, 0), new THREE.Vector3(0.4, 1, 0)),
    ).not.toThrow();
    expect(() => stage.endMeleeTrail(id)).not.toThrow();
  });

  it('projects a ground decal and stamps it visible', () => {
    stage.mount(group);
    const before = new Set(scene.children);
    expect(() => stage.projectDecal({ x: 0, y: 0.1, z: 0 }, 1.5)).not.toThrow();
    const added = scene.children.filter((c) => !before.has(c));
    for (const child of added) {
      expect(child.layers.mask & (1 << MINIGAME_STAGE_LAYER)).not.toBe(0);
    }
  });

  it('tears every service down at unmount', () => {
    stage.mount(group);
    stage.unmount();
    const diag = stage.getDiagnostics();
    expect(diag.ambientAudio).toBe(false);
    expect(diag.voiceAudio).toBe(false);
    expect(diag.reverb).toBe(false);
    expect(diag.spatialAudio).toBe(false);
    expect(diag.particles).toBe(false);
    expect(diag.ribbonTrails).toBe(false);
    expect(diag.decals).toBe(false);
    expect(diag.layer).toBe(MINIGAME_STAGE_LAYER);
  });
});
