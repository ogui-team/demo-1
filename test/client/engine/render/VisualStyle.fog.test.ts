// @vitest-environment happy-dom
//
// Guard: the editor's fog is one of the ENUMERATED kinds, an unknown kind
// leaves the fog alone and logs, and the scene globals are restored on exit.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

import { VisualStyle, FOG_TYPES } from '@engine/2-systems/gameplay/systems/rendering/VisualStyle';

function makeRenderer() {
  const canvas = document.createElement('canvas');
  const calls: any[] = [];
  const stub = {
    domElement: canvas,
    setSize(w: number, h: number, updateStyle?: boolean) {
      calls.push({ w, h, updateStyle });
    },
  };
  return { renderer: stub as unknown as THREE.WebGLRenderer, calls };
}

function stubResizeObserver() {
  class Stub {
    constructor(_cb: ResizeObserverCallback) {}
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Stub);
}

describe('VisualStyle fog is enumerated, refused when unknown, and restored on exit', () => {
  let scene: THREE.Scene;
  let camera: THREE.PerspectiveCamera;
  let renderer: THREE.WebGLRenderer;

  beforeEach(() => {
    stubResizeObserver();
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
    renderer = makeRenderer().renderer;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('applies an enumerated kind (default → FogExp2)', () => {
    const style = new VisualStyle(scene, camera, renderer, {});
    expect(scene.fog).toBeInstanceOf(THREE.FogExp2);
    expect(FOG_TYPES).toContain(style.getConfig().fog.type);
    style.dispose();
  });

  it('applies the "linear" kind as THREE.Fog', () => {
    const style = new VisualStyle(scene, camera, renderer, {
      fog: { enabled: true, type: 'linear', color: 0x123456, near: 10, far: 100 },
    });
    expect(scene.fog).toBeInstanceOf(THREE.Fog);
    style.dispose();
  });

  it('an unknown kind leaves the fog alone and logs', () => {
    const style = new VisualStyle(scene, camera, renderer, {
      fog: { enabled: true, type: 'linear', color: 0x123456, near: 10, far: 100 },
    });
    const fogBefore = scene.fog;
    const bgBefore = scene.background;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    (style as any).setFog({ type: 'fog_of_war' });

    expect(scene.fog).toBe(fogBefore);
    expect(scene.background).toBe(bgBefore);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    style.dispose();
  });

  it('restores scene.fog and scene.background by reference on dispose', () => {
    const beforeFog = new THREE.FogExp2(0xabcdef, 0.01);
    const beforeBg = new THREE.Color(0x123456);
    scene.fog = beforeFog;
    scene.background = beforeBg;

    const style = new VisualStyle(scene, camera, renderer, {});
    // replaced, not the same instance
    expect(scene.fog).not.toBe(beforeFog);

    style.dispose();
    // restored verbatim
    expect(scene.fog).toBe(beforeFog);
    expect(scene.background).toBe(beforeBg);
  });

  it('stop() restores the globals without disposing', () => {
    const beforeFog = new THREE.FogExp2(0xabcdef, 0.01);
    const beforeBg = new THREE.Color(0x123456);
    scene.fog = beforeFog;
    scene.background = beforeBg;

    const style = new VisualStyle(scene, camera, renderer, {});
    expect(scene.fog).not.toBe(beforeFog);

    style.stop();
    expect(scene.fog).toBe(beforeFog);
    expect(scene.background).toBe(beforeBg);
    style.dispose();
  });
});