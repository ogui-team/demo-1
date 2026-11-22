import { getAureliaClimateAt } from '@shared/contracts'
import { resolveBiomeWeights } from '@engine/1-kernel/procedural/BiomeInterpolation'
import { computeTerrainVertexColor } from '../../../client/src/workers/terrainColor'

/**
 * AP-5: the live terrain colour responds to temperature and moisture.
 *
 * The worker used to colour purely from height / slope / forest / road. A cold
 * coast and a warm inland basin at the same elevation got the same ground
 * colour. `getAureliaClimateAt` + `resolveBiomeWeights` now drive a four-way
 * palette blend on top of the existing overlays.
 *
 * These tests pin the parts that can silently regress:
 *   1. Two locations with the same height but different climate produce
 *      different colours.
 *   2. The climate weights themselves move monotonically with temperature.
 *   3. The colour function is deterministic (same input → same output).
 */

const SEA_LEVEL = -1.6
const FLAT_INPUT = {
  height: 10,
  slope: 0.1,
  forest: 0,
  nx: 0,
  nz: 0,
  roadDist: 100,
  seaLevel: SEA_LEVEL,
}

function findClimateContrast(): { cold: { x: number; z: number }; warm: { x: number; z: number } } {
  let cold = { x: 0, z: 0, t: Number.POSITIVE_INFINITY }
  let warm = { x: 0, z: 0, t: Number.NEGATIVE_INFINITY }
  for (let x = -4000; x <= 4000; x += 250) {
    for (let z = -4000; z <= 4000; z += 250) {
      const { temperature } = getAureliaClimateAt(x, z)
      if (temperature < cold.t) cold = { x, z, t: temperature }
      if (temperature > warm.t) warm = { x, z, t: temperature }
    }
  }
  return { cold, warm }
}

describe('Terrain climate colour (AP-5)', () => {
  it('gives different colours to two places at the same height but different climate', () => {
    const { cold, warm } = findClimateContrast()
    expect(warm.t - cold.t).toBeGreaterThan(0.2)

    const coldColor = computeTerrainVertexColor({ ...FLAT_INPUT, x: cold.x, z: cold.z })
    const warmColor = computeTerrainVertexColor({ ...FLAT_INPUT, x: warm.x, z: warm.z })

    expect(coldColor).not.toEqual(warmColor)
  })

  it('moves the palette monotonically with temperature', () => {
    const weights = [0, 0.25, 0.5, 0.75, 1].map((temperature) =>
      resolveBiomeWeights({ temperature, moisture: 0.5 }),
    )

    for (let i = 1; i < weights.length; i += 1) {
      // Cold → snow/rock; warm → grass. Dirt is moisture-driven, so it is
      // deliberately not asserted here.
      expect(weights[i].snow).toBeLessThanOrEqual(weights[i - 1].snow)
      expect(weights[i].rock).toBeLessThanOrEqual(weights[i - 1].rock)
      expect(weights[i].grass).toBeGreaterThanOrEqual(weights[i - 1].grass)
    }
    expect(weights[0].snow).toBeGreaterThan(weights[4].snow)
  })

  it('is deterministic', () => {
    const input = { ...FLAT_INPUT, x: 321, z: -654 }
    expect(computeTerrainVertexColor(input)).toEqual(computeTerrainVertexColor(input))
  })

  it('makes a cold column lighter than a warm one at the same height', () => {
    const { cold, warm } = findClimateContrast()
    const coldColor = computeTerrainVertexColor({ ...FLAT_INPUT, x: cold.x, z: cold.z })
    const warmColor = computeTerrainVertexColor({ ...FLAT_INPUT, x: warm.x, z: warm.z })

    const coldSum = coldColor[0] + coldColor[1] + coldColor[2]
    const warmSum = warmColor[0] + warmColor[1] + warmColor[2]
    expect(coldSum).toBeGreaterThan(warmSum)
  })
})