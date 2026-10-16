import {
  getMapCollisionLayout,
  hasMapCollisionLayout,
  getCollisionConfigMetadata,
} from '../../client/src/3-network/network/MapCollisionData'

describe('MapCollisionData', () => {
  it('detects known and unknown map layouts correctly', () => {
    expect(hasMapCollisionLayout('map_default')).toBe(true)
    expect(hasMapCollisionLayout('forest_arena')).toBe(true)
    expect(hasMapCollisionLayout('missing_map')).toBe(false)
  })

  it('floors an unknown map instead of serving an empty world', () => {
    // This asserted `boxes: []` and `bounds: null`, and both were the bug rather
    // than the contract. An empty layout has no box top for a player to stand on,
    // so the player falls out of the world — totally, and silently, on a branch
    // the lobby can reach with any map id it likes. `drift_bomb_debug_map` served
    // an empty layout here permanently while its builder drew visible ground.
    //
    // `bounds` deliberately stays null: the floor's footprint is the documented
    // fallback, not a claim that this map has the authored extent of an arena.
    const layout = getMapCollisionLayout('missing_map', 'session-x')
    expect(layout.mapId).toBe('missing_map')
    expect(layout.sessionId).toBe('session-x')
    expect(layout.bounds).toBeNull()

    const floors = layout.boxes.filter(box => box.id === 'ground_floor')
    expect(floors).toHaveLength(1)
    // Top surface at the walking plane, which is what makes it a floor.
    expect(floors[0].position.y + floors[0].halfExtents.y).toBe(0)
  })

  it('generates seeded boxes for default arena and forest arena', () => {
    const defaultLayout = getMapCollisionLayout('map_default', 'seed-1')
    expect(defaultLayout.mapId).toBe('map_default')
    expect(defaultLayout.boxes.length).toBeGreaterThan(0)

    const forestLayout = getMapCollisionLayout('forest_arena', 'seed-2')
    expect(forestLayout.mapId).toBe('forest_arena')
    expect(forestLayout.boxes.length).toBeGreaterThan(0)
    expect(defaultLayout.boxes).not.toEqual(forestLayout.boxes)
  })

  it('returns collision metadata checksum and version', () => {
    const meta = getCollisionConfigMetadata()
    expect(meta.version).toBeGreaterThan(0)
    expect(meta.checksum).toMatch(/^[0-9a-f]{8}$/)
  })
})
