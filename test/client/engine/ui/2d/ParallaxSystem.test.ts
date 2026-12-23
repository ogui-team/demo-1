// @vitest-environment happy-dom
//
// The parallax layer is a full-screen 2D background. In the hub/frontier the
// authored backdrop is a static clip-space 3D quad, so the parallax must not
// also paint a background pass (it would overlay and parallax under the quad).

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { ParallaxSystem } from '@engine/gameplay/systems/2d/ParallaxSystem';

function makeContext() {
  const camera2D = {
    getBounds: () => ({ left: -100, right: 100, top: 50, bottom: -50 }),
    getWorldCamera: () => new THREE.OrthographicCamera(),
  };
  const atlasSystem = { getAtlas: () => null, noteUsage: () => {} };
  return {
    systems: { spriteAtlasSystem: atlasSystem, camera2DSystem: camera2D },
  } as unknown as Parameters<ParallaxSystem['init']>[0];
}

describe('ParallaxSystem hub gating', () => {
  it('returns no background pass in the hub', () => {
    const system = new ParallaxSystem({ isHub: () => true });
    system.init(makeContext());
    expect(system.getRenderPasses()).toEqual([]);
  });

  it('returns the background pass outside the hub', () => {
    const system = new ParallaxSystem();
    system.init(makeContext());
    expect(system.getRenderPasses()).toHaveLength(1);
  });

  it('does not tick in the hub', () => {
    const system = new ParallaxSystem({ isHub: () => true });
    system.init(makeContext());
    expect(() => system.update()).not.toThrow();
    expect(system.getDebugState().active).toBe(false);
    expect(system.getDebugState().hub).toBe(true);
  });
});