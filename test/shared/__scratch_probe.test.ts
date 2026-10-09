import { it } from 'vitest'
import { getAureliaSurfaceHeight } from '../../packages/shared-contracts/src/spatial/aurelia-terrain'

it('probe: footprint variance around the north region', () => {
  const results: Array<{ x: number; z: number; min: number; max: number; v: number }> = []
  for (let x = -140; x <= 440; x += 40) {
    for (let z = -4050; z <= -3600; z += 25) {
      let min = Infinity
      let max = -Infinity
      for (let dx = -75; dx <= 75; dx += 15) {
        for (let dz = -75; dz <= 75; dz += 15) {
          const h = getAureliaSurfaceHeight(x + dx, z + dz)
          if (h < min) min = h
          if (h > max) max = h
        }
      }
      results.push({ x, z, min: Math.round(min * 10) / 10, max: Math.round(max * 10) / 10, v: Math.round((max - min) * 10) / 10 })
    }
  }
  results.sort((a, b) => a.v - b.v)
  console.log('BEST 14:')
  for (const r of results.slice(0, 14)) console.log(JSON.stringify(r))
  const cur = results.find((r) => r.x === 170 && r.z === -3640)
  console.log('CURRENT (170,-3640):', JSON.stringify(cur))
})
