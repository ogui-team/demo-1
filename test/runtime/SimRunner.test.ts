import { describe, expect, it } from 'vitest'
// @ts-ignore -- the sim runner is plain ESM JavaScript with no declarations.
import { createSimWorld } from '../../scripts/sim-runner.mjs'

describe('SimRunner', () => {
  it('runs a 60-tick mount scenario and asserts position equality', () => {
    const world = createSimWorld()
    const mount = world.spawn({ position: { x: 10, y: 0, z: 5 } })
    const player = world.spawn({ position: { x: 0, y: 0, z: 0 } })
    world.mountPlayer(player, mount)
    world.step(60)
    const p = world.getEntityPosition(player)
    const m = world.getEntityPosition(mount)
    expect(p.x).toBeCloseTo(m.x + 0, 5)
    expect(p.z).toBeCloseTo(m.z, 5)
  })
})
