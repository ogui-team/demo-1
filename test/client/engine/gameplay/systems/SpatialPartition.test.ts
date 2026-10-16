import { describe, expect, it } from 'vitest'
import { SpatialPartitionSystem } from '@engine/gameplay/systems/physics/SpatialPartitionSystem'

/** Populate `count` far-away props on a deterministic lattice well outside the query radius. */
function addFarProps(partition: SpatialPartitionSystem, count: number): void {
  for (let index = 0; index < count; index += 1) {
    partition.updateEntry(`far_${index}`, {
      x: 1000 + (index % 100) * 12,
      y: 0,
      z: 1000 + Math.floor(index / 100) * 12,
    }, {
      tags: ['prop'],
    })
  }
}

const NEAR_IDS = ['near_0', 'near_1', 'near_2', 'near_3', 'near_4']
const NEAR_POSITIONS = [
  { x: 1, y: 0, z: 1 },
  { x: 3, y: 0, z: 2 },
  { x: -2, y: 0, z: 1 },
  { x: 2, y: 0, z: -3 },
  { x: -1, y: 0, z: -2 },
]

function addNearProps(partition: SpatialPartitionSystem): void {
  NEAR_POSITIONS.forEach((position, index) => {
    partition.updateEntry(NEAR_IDS[index], position, { tags: ['prop'] })
  })
  partition.updateEntry('player_1', { x: 0, y: 0, z: 0 }, { tags: ['player'] })
}

describe('SpatialPartitionSystem', () => {
  it('returns only nearby entities within the radius', () => {
    const partition = new SpatialPartitionSystem(8)
    addFarProps(partition, 4995)
    addNearProps(partition)

    const results = partition.getEntitiesInRadius({ x: 0, y: 0, z: 0 }, 5, { tags: ['prop'] })

    expect(results.map((entry) => entry.id).sort()).toEqual(NEAR_IDS)
  })

  it('excludes the player by tag, so a query for props does not return the player', () => {
    // The `player_1` entry sits at the exact query centre and would be returned by an
    // untagged query. It is in the partition deliberately — this asserts the tag filter
    // rather than the radius is what kept it out.
    const partition = new SpatialPartitionSystem(8)
    addNearProps(partition)

    const untagged = partition.getEntitiesInRadius({ x: 0, y: 0, z: 0 }, 5)
    expect(untagged.map((entry) => entry.id)).toContain('player_1')

    const props = partition.getEntitiesInRadius({ x: 0, y: 0, z: 0 }, 5, { tags: ['prop'] })
    expect(props.map((entry) => entry.id)).not.toContain('player_1')
  })

  /**
   * THE PERFORMANCE CLAIM, WITHOUT A CLOCK.
   *
   * This used to assert `performance.now()` elapsed under 2 ms. That test was not about
   * the code: it measured the machine and whatever else was running on it, so it failed at
   * random in a full parallel suite and passed on an idle one. A regression test whose
   * result depends on machine load is worse than no test, because it trains people to
   * re-run failures instead of reading them.
   *
   * What is actually worth asserting is that the WORK does not grow with the world — that
   * is what partitioning buys, and `candidatesExamined` counts it deterministically.
   */
  it('does more work as the world grows, but not proportionally', () => {
    const build = (farCount: number) => {
      const partition = new SpatialPartitionSystem(8)
      addFarProps(partition, farCount)
      addNearProps(partition)
      const results = partition.getEntitiesInRadius({ x: 0, y: 0, z: 0 }, 5, { tags: ['prop'] })
      return { partition, results, stats: partition.getLastQueryStats() }
    };

    const small = build(500);
    const large = build(50_000);

    // Same answer either way — the correctness half, which the wall clock was standing in
    // for.
    expect(small.results.map((entry) => entry.id).sort()).toEqual(NEAR_IDS)
    expect(large.results.map((entry) => entry.id).sort()).toEqual(NEAR_IDS)

    // A hundredfold world must not cost anything like a hundredfold work. A linear scan
    // over `entries` would examine ~50,500 candidates here and fail this immediately.
    expect(large.stats.candidatesExamined).toBeLessThan(small.stats.candidatesExamined * 4)
    // And the examined set is bounded by what is actually near the player, not by the
    // total population — five props plus the player is the whole neighbourhood.
    expect(large.stats.candidatesExamined).toBeLessThanOrEqual(NEAR_IDS.length + 1)
  })

  it('resets the work counter on every query rather than accumulating it', () => {
    // A cumulative counter would make the scaling assertion above pass for the wrong
    // reason and then quietly stop testing anything.
    const partition = new SpatialPartitionSystem(8)
    addFarProps(partition, 500)
    addNearProps(partition)

    const options = { tags: ['prop'] };
    partition.getEntitiesInRadius({ x: 0, y: 0, z: 0 }, 5, options);
    const first = partition.getLastQueryStats();
    partition.getEntitiesInRadius({ x: 0, y: 0, z: 0 }, 5, options);
    const second = partition.getLastQueryStats();

    expect(second).toEqual(first);
    expect(second.candidatesExamined).toBeLessThan(partition.getDiagnostics().activeEntries as number + 1);
  })
})