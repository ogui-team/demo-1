// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * FrontierPackInterpolator — the two failure modes that are invisible in code
 * review and very visible in play: a mob pirouetting when it turns, and a new
 * mob sliding in from the world origin.
 */

import { describe, expect, it } from 'vitest'
import { PackSnapshotInterpolator } from '../../client/src/2-systems/gameplay/systems/frontier/FrontierPackInterpolator'
import { PackStateBits, type PackSnapshotPayload } from '../../packages/shared-contracts/src/gameplay/frontier-pack'

describe('PackSnapshotInterpolator', () => {
  const SNAPSHOT_HZ = 20
  const INTERVAL = 1000 / SNAPSHOT_HZ

  function payload(
    tick: number,
    timestamp: number,
    mobs: Array<{ i: number; x: number; z: number; r?: number; g?: number }>,
    full = true,
  ): PackSnapshotPayload {
    return {
      tick,
      timestamp,
      full,
      mobs: mobs.map((mob) => ({
        i: mob.i,
        // Not optional and not defaulted away: a missing `g` would arrive as
        // `undefined`, and `undefined === undefined` makes every generation
        // guard in the interpolator pass vacuously. A constant is enough for
        // the existing cases; the recycling cases below set it explicitly.
        g: mob.g ?? 1,
        a: 'pack_common_low',
        x: mob.x,
        y: 0,
        z: mob.z,
        r: mob.r ?? 0,
        s: PackStateBits.Wander,
      })),
    }
  }

  it('returns nothing before the first snapshot', () => {
    const interpolator = new PackSnapshotInterpolator(SNAPSHOT_HZ)
    expect(interpolator.sample(10_000)).toEqual([])
  })

  it('draws a new mob at the server position, not at the world origin', () => {
    // Interpolating from (0,0,0) for a mob that has no previous frame sends
    // every new mob sliding in from the world origin. Memorable if seen once.
    const interpolator = new PackSnapshotInterpolator(SNAPSHOT_HZ)
    interpolator.push(payload(1, 0, [{ i: 0, x: 500, z: 500 }]))
    const mobs = interpolator.sample(INTERVAL + 1)

    expect(mobs[0].position.x).toBe(500)
    expect(mobs[0].position.z).toBe(500)
  })

  it('interpolates between two frames', () => {
    const interpolator = new PackSnapshotInterpolator(SNAPSHOT_HZ)
    interpolator.push(payload(1, 0, [{ i: 0, x: 0, z: 0 }]))
    interpolator.push(payload(2, INTERVAL, [{ i: 0, x: 10, z: 0 }], false))

    // Render at the midpoint of the second frame minus one interval of delay.
    const mobs = interpolator.sample(INTERVAL + INTERVAL / 2)
    expect(mobs[0].position.x).toBeGreaterThan(0)
    expect(mobs[0].position.x).toBeLessThan(10)
  })

  it('takes the short way round when a mob turns', () => {
    // A plain lerp from 179 degrees to -179 degrees takes the full circle: the
    // mob spins instead of turning two degrees. This is the difference between
    // a mob that turns and one that pirouettes.
    const near = Math.PI - 0.01
    const far = -Math.PI + 0.01
    const interpolator = new PackSnapshotInterpolator(SNAPSHOT_HZ)
    interpolator.push(payload(1, 0, [{ i: 0, x: 0, z: 0, r: near }]))
    interpolator.push(payload(2, INTERVAL, [{ i: 0, x: 0, z: 0, r: far }], false))

    const mobs = interpolator.sample(INTERVAL + INTERVAL / 2)
    // Halfway between 179 and -179 the short way is straight ahead (about 180).
    const delta = Math.abs(Math.atan2(Math.sin(mobs[0].yaw - near), Math.cos(mobs[0].yaw - near)))
    expect(delta).toBeLessThan(0.05)
  })

  it('extrapolates when it is ahead of the newest frame', () => {
    // A dropped packet or a backgrounded tab leaves the client ahead of the
    // server. Freezing reads as a server hitch; extrapolating a little looks
    // like a mob that kept walking, which is what actually happened.
    const interpolator = new PackSnapshotInterpolator(SNAPSHOT_HZ)
    interpolator.push(payload(1, 0, [{ i: 0, x: 0, z: 0 }]))

    const mobs = interpolator.sample(INTERVAL * 5)
    expect(mobs[0].extrapolating).toBe(true)
  })

  it('drops a snapshot older than the newest buffered one', () => {
    // Packets can arrive out of order over a real socket, and inserting a late
    // frame would make the render position jump backwards for one frame.
    const interpolator = new PackSnapshotInterpolator(SNAPSHOT_HZ)
    interpolator.push(payload(2, INTERVAL, [{ i: 0, x: 10, z: 0 }]))
    interpolator.push(payload(1, 0, [{ i: 0, x: 999, z: 999 }]))

    const mobs = interpolator.sample(INTERVAL + 1)
    expect(mobs[0].position.x).toBe(10)
  })

  it('removes a mob on a full snapshot that no longer lists it', () => {
    // A delta snapshot cannot express a despawn - absence is not a field - so
    // without this a mob killed on the server walks forever on the client.
    const interpolator = new PackSnapshotInterpolator(SNAPSHOT_HZ)
    interpolator.push(payload(1, 0, [{ i: 0, x: 0, z: 0 }, { i: 1, x: 5, z: 0 }]))
    expect(interpolator.getLiveCount()).toBe(2)

    interpolator.push(payload(2, INTERVAL, [{ i: 0, x: 1, z: 0 }]))
    interpolator.sample(INTERVAL + 1)
    expect(interpolator.getLiveCount()).toBe(1)
  })

  it('replaces a recycled slot on a full snapshot rather than merging it', () => {
    // The membership reconcile is keyed by slot AND generation, so a full
    // snapshot that hands slot 0 to a new mob retires the old one instead of
    // leaving a dead mob in the live set alongside its replacement.
    const interpolator = new PackSnapshotInterpolator(SNAPSHOT_HZ)
    interpolator.push(payload(1, 0, [{ i: 0, x: 0, z: 0, g: 1 }]))
    interpolator.sample(INTERVAL + 1)

    interpolator.push(payload(2, INTERVAL, [{ i: 0, x: 100, z: 100, g: 2 }]))
    const mobs = interpolator.sample(INTERVAL * 2 + 1)

    expect(interpolator.getLiveCount()).toBe(1)
    expect(mobs[0].generation).toBe(2)
    expect(mobs[0].position.x).toBe(100)
  })

  it('carries health forward when a delta omits it', () => {
    // `h` is only sent when HP changed, so a mob at rest arrives with no health
    // field at all. Falling back to 0 would make every undamaged mob read as
    // freshly hit on every frame that omitted the field.
    const withHealth: PackSnapshotPayload = {
      tick: 1,
      timestamp: 0,
      full: true,
      mobs: [{ i: 0, g: 1, a: 'pack_common_low', x: 0, y: 0, z: 0, r: 0, s: PackStateBits.Wander, h: 42 }],
    }
    const withoutHealth: PackSnapshotPayload = {
      tick: 2,
      timestamp: INTERVAL,
      full: false,
      mobs: [{ i: 0, g: 1, a: 'pack_common_low', x: 1, y: 0, z: 0, r: 0, s: PackStateBits.Wander }],
    }

    const interpolator = new PackSnapshotInterpolator(SNAPSHOT_HZ)
    interpolator.push(withHealth)
    interpolator.sample(INTERVAL + 1)
    interpolator.push(withoutHealth)
    const mobs = interpolator.sample(INTERVAL * 2 + 1)

    expect(mobs[0].health).toBe(42)
  })

  it('bounds its buffer', () => {
    const interpolator = new PackSnapshotInterpolator(SNAPSHOT_HZ)
    for (let tick = 0; tick < 50; tick += 1) {
      interpolator.push(payload(tick, tick * INTERVAL, [{ i: 0, x: tick, z: 0 }], tick === 0))
    }
    // Unbounded would grow for the life of the session, and the frames past the
    // render point are never read.
    expect(interpolator.getBufferedCount()).toBeLessThanOrEqual(4)
    expect(interpolator.sample(50 * INTERVAL)).toHaveLength(1)
  })

  // ── Recycled slots ────────────────────────────────────────────────────────
  //
  // The server frees a mob's slot when it dies and hands the slot to the next
  // spawn, so "slot 0" is a place, not a mob. Everything below is about the
  // client not confusing the mob that left with the mob that arrived.

  it('does not carry the health of a dead mob onto the mob that takes its slot', () => {
    const dead: PackSnapshotPayload = {
      tick: 1,
      timestamp: 0,
      full: true,
      mobs: [{ i: 0, g: 1, a: 'pack_common_low', x: 0, y: 0, z: 0, r: 0, s: PackStateBits.Wander, h: 5 }],
    }
    // Same slot, next generation, and the server omits `h` because the new mob
    // has taken no damage. Reading the slot alone would show it at 5 HP.
    const successor: PackSnapshotPayload = {
      tick: 2,
      timestamp: INTERVAL,
      full: false,
      mobs: [{ i: 0, g: 2, a: 'pack_common_low', x: 1, y: 0, z: 0, r: 0, s: PackStateBits.Wander }],
    }

    const interpolator = new PackSnapshotInterpolator(SNAPSHOT_HZ)
    interpolator.push(dead)
    interpolator.sample(INTERVAL + 1)
    interpolator.push(successor)
    const mobs = interpolator.sample(INTERVAL * 2 + 1)

    expect(mobs[0].health).toBe(0)
    expect(mobs[0].generation).toBe(2)
  })

  it('does not lerp a new mob from the corpse that used to hold its slot', () => {
    // Without the generation check the interpolator would treat the two records
    // as one mob moving, and a corpse would visibly slide across the
    // interpolation window to where its replacement spawned.
    const interpolator = new PackSnapshotInterpolator(SNAPSHOT_HZ)
    interpolator.push(payload(1, 0, [{ i: 0, x: 0, z: 0, g: 1 }]))
    interpolator.push(payload(2, INTERVAL, [{ i: 0, x: 500, z: 500, g: 2 }], false))

    const mobs = interpolator.sample(INTERVAL + INTERVAL / 2)
    expect(mobs[0].position.x).toBe(500)
    expect(mobs[0].position.z).toBe(500)
  })

  it('still interpolates when the generation matches', () => {
    // The counterpart to the test above, so a broken guard cannot be mistaken
    // for working interpolation: same slot, same generation, must lerp.
    const interpolator = new PackSnapshotInterpolator(SNAPSHOT_HZ)
    interpolator.push(payload(1, 0, [{ i: 0, x: 0, z: 0, g: 1 }]))
    interpolator.push(payload(2, INTERVAL, [{ i: 0, x: 10, z: 0, g: 1 }], false))

    const mobs = interpolator.sample(INTERVAL + INTERVAL / 2)
    expect(mobs[0].position.x).toBeGreaterThan(0)
    expect(mobs[0].position.x).toBeLessThan(10)
  })
})
