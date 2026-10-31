import { describe, expect, it } from 'vitest';
import { terrainVertexColor, shoreBlendFactor, SHORE_COLOR } from '@engine/2-systems/terrain/terrainVertexColoring';

describe('terrain shore blending', () => {
  it('shifts to shore palette near water surface', () => {
    const near = terrainVertexColor({ height: 0.2, seaLevel: 0, verticalDelta: 2 });
    const far = terrainVertexColor({ height: 10, seaLevel: 0, verticalDelta: 2 });
    // near should be closer to SHORE_COLOR than far
    const dNear = Math.hypot(near[0]-SHORE_COLOR[0], near[1]-SHORE_COLOR[1], near[2]-SHORE_COLOR[2]);
    const dFar = Math.hypot(far[0]-SHORE_COLOR[0], far[1]-SHORE_COLOR[1], far[2]-SHORE_COLOR[2]);
    expect(dNear).toBeLessThan(dFar);
  });

  it('shoreBlendFactor is 1 at water surface', () => {
    expect(shoreBlendFactor({ height: 0, seaLevel: 0 })).toBe(1);
  });
});
