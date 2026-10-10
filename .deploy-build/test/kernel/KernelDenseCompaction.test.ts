import { SimulationKernel } from '../../client/src/1-kernel/core/kernel/SimulationKernel'
import { EntityRegistry } from '../../client/src/1-kernel/core/kernel/EntityRegistry'

/**
 * Regression cover for the "killing a mob teleports a nearby mob onto the
 * corpse" bug.
 *
 * `EntityRegistry` keeps dense indices contiguous, so `destroy` is a
 * swap-remove: the entity that held the LAST dense index is moved into the hole.
 * The registry only stores indices — the actual per-entity data lives in
 * Structure-of-Arrays buffers addressed by that same dense number. Before the
 * compaction, the moved entity read whatever the destroyed entity had left
 * behind.
 *
 * The victim is always whoever held the highest dense index, and `create()`
 * assigns `dense = activeCount++`, so that is always the MOST RECENTLY SPAWNED
 * entity. In a horde that is the mob standing nearest the fresh corpse, which
 * is why the report always described a neighbour folding into the body.
 */
describe('kernel dense-index compaction', () => {
  it('moves every SoA row when a middle entity is destroyed', () => {
    const kernel = new SimulationKernel({ maxEntities: 8, commandCapacity: 8 })

    const first = kernel.createEntity(10, 0, 10)!
    const second = kernel.createEntity(20, 0, 20)!
    const third = kernel.createEntity(30, 0, 30)!

    expect(kernel.entities.getDenseIndex(first)).toBe(0)
    expect(kernel.entities.getDenseIndex(second)).toBe(1)
    expect(kernel.entities.getDenseIndex(third)).toBe(2)

    // Distinct vitals per entity, so a crossed row is unambiguous.
    kernel.healths.setMaxHealth(0, 111)
    kernel.healths.setHealth(0, 11)
    kernel.healths.setMaxHealth(1, 222)
    kernel.healths.setHealth(1, 22)
    kernel.healths.setMaxHealth(2, 333)
    kernel.healths.setHealth(2, 33)
    kernel.velocities.setXYZ(0, 1, 0, 1)
    kernel.velocities.setXYZ(1, 2, 0, 2)
    kernel.velocities.setXYZ(2, 3, 0, 3)

    // Kill the FIRST entity. The registry compacts: the last dense (the third
    // entity) moves into dense 0.
    expect(kernel.destroyEntity(first)).toBe(true)
    expect(kernel.entities.getDenseIndex(third)).toBe(0)
    expect(kernel.entities.getDenseIndex(second)).toBe(1)

    // The survivor must be carrying ITS OWN data, not the corpse's.
    const positions = kernel.positions.getReadBuffer()
    expect(positions[0]).toBe(30)
    expect(positions[1]).toBe(0)
    expect(positions[2]).toBe(30)
    expect(positions[3]).toBe(20)

    const velocities = kernel.velocities.getBuffer()
    expect(velocities[0]).toBe(3)
    expect(velocities[3]).toBe(2)

    expect(kernel.healths.getMaxHealth(0)).toBe(333)
    expect(kernel.healths.getHealth(0)).toBe(33)
    expect(kernel.healths.getMaxHealth(1)).toBe(222)
    expect(kernel.healths.getHealth(1)).toBe(22)
  })

  it('does not move any row when the last dense entity is destroyed', () => {
    const kernel = new SimulationKernel({ maxEntities: 8, commandCapacity: 8 })

    const first = kernel.createEntity(10, 0, 10)!
    const second = kernel.createEntity(20, 0, 20)!

    kernel.healths.setHealth(0, 11)
    kernel.healths.setHealth(1, 22)

    expect(kernel.entities.destroyWithSwap(second)).toEqual({
      vacatedDense: 1,
      movedFromDense: -1,
    })
    expect(kernel.healths.getHealth(0)).toBe(11)
  })

  it('keeps inventory grids with their owner across a compaction', () => {
    const kernel = new SimulationKernel({ maxEntities: 8, commandCapacity: 8 })

    const first = kernel.createEntity(0, 0, 0)!
    const second = kernel.createEntity(1, 0, 1)!

    kernel.inventories.setItemId(0, 4242)
    kernel.inventories.setGridItem(0, 7, 999)

    kernel.destroyEntity(first)

    const moved = kernel.entities.getDenseIndex(second)
    expect(moved).toBe(0)
    // A per-element copy here would hand the survivor the wrong inventory.
    expect(kernel.inventories.getItemId(moved)).toBe(1)
    expect(kernel.inventories.getGridItem(moved, 7)).toBe(0)
  })

  it('reports the same swap through destroy and destroyWithSwap', () => {
    const registry = new EntityRegistry(4)
    const first = registry.create()!
    const second = registry.create()!

    expect(registry.destroyWithSwap(first)).toEqual({ vacatedDense: 0, movedFromDense: 1 })
    expect(registry.activeCount).toBe(1)
    expect(registry.getDenseIndex(second)).toBe(0)

    // The boolean wrapper stays a wrapper: dead handles still report false.
    expect(registry.destroyWithSwap(first)).toBeNull()
    expect(registry.destroy(first)).toBe(false)
  })
})
