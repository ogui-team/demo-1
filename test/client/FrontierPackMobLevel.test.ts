/**
 * The level carries forward across frames, exactly as health does.
 *
 * WHY THIS DESERVES ITS OWN TEST
 * -----------------------------
 * `lv` is DELIBERATELY absent from most frames: a level cannot change for a
 * living mob, so the server only sends it when a slot changes occupant. That
 * makes it a field the server is allowed to omit, and the failure mode is the
 * one `h` already paid for — a reader that treats "absent" as "no value" makes
 * the number blink on and off between snapshots, and nothing errors. Health has
 * a carry-forward; this pins that the level has one too, and that a recycled
 * slot takes its NEW occupant's level rather than inheriting the old one.
 */

import { describe, expect, it } from 'vitest'
import { PackSnapshotInterpolator } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierPackInterpolator'
import { PackStateBits } from '../../packages/shared-contracts/src/gameplay/frontier-pack'
import type { PackMobSnapshot, PackSnapshotPayload } from '../../packages/shared-contracts/src/gameplay/frontier-pack'

function snap(tick: number, mobs: PackMobSnapshot[], full = false): PackSnapshotPayload {
  return { tick, timestamp: tick * 16, mobs, full }
}

function mob(overrides: Partial<PackMobSnapshot> = {}): PackMobSnapshot {
  return {
    i: 0,
    g: 1,
    a: 'pack_husk_low',
    x: 0,
    y: 0,
    z: 0,
    r: 0,
    s: PackStateBits.Idle,
    ...overrides,
  }
}

describe('pack mob level carry-forward', () => {
  it('reads the level the server sent', () => {
    const interpolator = new PackSnapshotInterpolator(60)
    interpolator.push(snap(1, [mob({ lv: 5 })], true))

    expect(interpolator.getLiveMobs()[0].level).toBe(5)
  })

  it('keeps the level on sampled frames that omit it', () => {
    const interpolator = new PackSnapshotInterpolator(60)
    interpolator.push(snap(1, [mob({ lv: 5, h: 80, x: 0 })], true))
    // A DELTA: new position, new health, and NO level — exactly what the server
    // sends for a mob that has simply kept living. Deltas are not applied at
    // `push`, they are read at `sample`, so this asserts on the sampled frame.
    interpolator.push(snap(2, [mob({ x: 4, h: 60 })]))

    const sampled = interpolator.sample(33)
    expect(sampled[0].level).toBe(5)
    expect(sampled[0].health).toBe(60)
  })

  it('takes the NEW occupant level when a slot is recycled', () => {
    const interpolator = new PackSnapshotInterpolator(60)
    interpolator.push(snap(1, [mob({ lv: 5 })], true))
    // Same slot, bumped generation: a different mob entirely, level 9. Inheriting
    // 5 here would show the player the dead mob's number on its replacement.
    interpolator.push(snap(2, [mob({ g: 2, a: 'pack_husk_high', lv: 9 })], true))

    const live = interpolator.getLiveMobs()[0]
    expect(live.generation).toBe(2)
    expect(live.level).toBe(9)
  })

  it('reports no level rather than a fabricated one when none arrived', () => {
    const interpolator = new PackSnapshotInterpolator(60)
    interpolator.push(snap(1, [mob()], true))

    // `0`, not a guess. There is no level-0 district, and the overlay draws no
    // chip for it — so an absent level is honestly reported as absent rather
    // than rendered as a mob of level zero.
    expect(interpolator.getLiveMobs()[0].level).toBe(0)
  })
})
