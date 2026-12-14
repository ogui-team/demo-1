import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { FoliageSystem } from '@engine/2-systems/gameplay/systems/2d/FoliageSystem'

/**
 * `FoliageSystem` was constructed in phase 3, registered in the corridor
 * manifest, and fed pending instances by its bridge — then never ticked. Its
 * render passes stayed empty while every sibling 2D system advanced. A unit
 * test on FoliageSystem.update() would have passed the whole time, so this
 * guard asserts the one thing a unit test cannot see: that the live bootstrap
 * includes it in the per-frame tick list.
 */

const ROOT = resolve(__dirname, '../../..')
const read = (relative: string) => readFileSync(resolve(ROOT, relative), 'utf8')
const BOOTSTRAP = 'client/src/4-runtime/runtime/bootstrapClientRuntime.ts'

describe('FoliageSystem tick wiring', () => {
  it('has an update() that promotes pending instances', () => {
    expect(typeof FoliageSystem.prototype.update).toBe('function')
  })

  it('is present in the live spriteSystems tick set', () => {
    const source = read(BOOTSTRAP)
    const start = source.indexOf('spriteSystems: {')
    expect(start, 'spriteSystems tick set must exist').toBeGreaterThan(-1)
    // Bound the region: from the opening brace to the matching close of the
    // bootstrap config. An unbounded scan would pass on a rename elsewhere.
    const end = source.indexOf('\n    },', start)
    expect(end, 'spriteSystems tick set must have a close').toBeGreaterThan(start)
    const region = source.slice(start, end)
    expect(region.length, 'region must not be empty').toBeGreaterThan(40)
    expect(region).toContain('foliageSystem:')
    expect(region).toContain('gateUpdatable(foliageSystem')
  })
})
