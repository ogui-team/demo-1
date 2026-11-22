import { WeaponSystem } from '../../../client/src/2-systems/gameplay/systems/combat/WeaponSystem'
import type { WeaponDefinition } from '../../../client/src/2-systems/gameplay/systems/combat/WeaponContracts'

/**
 * AP-2: the hit-ZONE STATUS must reach the ability pipeline on the LIVING hit
 * path, not only inside the unreferenced `CombatSystemOrchestrator`.
 *
 * The living path is `WeaponSystem.fireHitscan`. It already resolves the zone
 * (head/torso/limb) and multiplies the damage; what it did NOT do was deliver
 * the status the limb row carries. These tests pin the wiring: one call for a
 * limb hit, none for head/torso, none when the resolver is absent, and none for
 * a hit whose damage was fully absorbed (invulnerable target).
 */
describe('HitZoneStatusWiring', () => {
  let weaponSystem: WeaponSystem
  let healthMock: { applyDamage: ReturnType<typeof vi.fn> }

  const rifle: WeaponDefinition = {
    name: 'Test Rifle',
    fireMode: 'hitscan',
    damage: 10,
    fireRate: 2,
    magazineSize: 6,
    reserveAmmoCap: 24,
    autoReload: true,
    reloadTime: 1,
    range: 50,
    damageType: 'bullet',
    animation: { equipClip: 'equip', fireClip: 'fire', reloadClip: 'reload' },
  }

  beforeEach(() => {
    const physicsMock = {
      getBody: vi.fn(() => undefined),
      overlapSphere: vi.fn(() => []),
      raycastFirst: vi.fn(() => null),
      addBody: vi.fn(),
      removeBody: vi.fn(),
    }
    healthMock = { applyDamage: vi.fn(() => 10) }
    weaponSystem = new WeaponSystem(physicsMock, healthMock as any, { set: vi.fn() }, { enableLogging: false })
    weaponSystem.registerWeapon('test_rifle', rifle)
    weaponSystem.giveWeapon('player1', 'test_rifle', 5)
    weaponSystem.setFireContextResolver(() => ({
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 0, z: -1 },
    }))
    weaponSystem.setHitscanResolver(() => ({ entityId: 'target', point: { x: 0, y: 0, z: -10 } }))
  })

  it('delivers exactly one hit_zone_limb_slow for a limb hit', () => {
    const sink = vi.fn()
    weaponSystem.setZoneStatusSink(sink)
    weaponSystem.setHitLocationResolver(() => 'limb')

    expect(weaponSystem.fire('player1')).toBe(true)
    expect(sink).toHaveBeenCalledTimes(1)
    expect(sink).toHaveBeenCalledWith('target', expect.objectContaining({ id: 'hit_zone_limb_slow' }), 'player1')
  })

  it('delivers nothing for a head hit', () => {
    const sink = vi.fn()
    weaponSystem.setZoneStatusSink(sink)
    weaponSystem.setHitLocationResolver(() => 'head')

    expect(weaponSystem.fire('player1')).toBe(true)
    expect(sink).not.toHaveBeenCalled()
    expect(healthMock.applyDamage).toHaveBeenCalledTimes(1)
  })

  it('delivers nothing for a torso hit (default degrade)', () => {
    const sink = vi.fn()
    weaponSystem.setZoneStatusSink(sink)
    weaponSystem.setHitLocationResolver(() => 'torso')

    expect(weaponSystem.fire('player1')).toBe(true)
    expect(sink).not.toHaveBeenCalled()
  })

  it('delivers nothing when no hit-location resolver is installed', () => {
    const sink = vi.fn()
    weaponSystem.setZoneStatusSink(sink)
    // No resolver: every hit is a torso hit, so no status and no throw.
    weaponSystem.setHitLocationResolver(null)

    expect(weaponSystem.fire('player1')).toBe(true)
    expect(sink).not.toHaveBeenCalled()
    expect(healthMock.applyDamage).toHaveBeenCalledTimes(1)
  })

  it('does not deliver a status when the damage was fully absorbed', () => {
    healthMock.applyDamage.mockReturnValue(0)
    const sink = vi.fn()
    weaponSystem.setZoneStatusSink(sink)
    weaponSystem.setHitLocationResolver(() => 'limb')

    expect(weaponSystem.fire('player1')).toBe(true)
    expect(sink).not.toHaveBeenCalled()
  })

  it('is a no-op when the sink is not bound', () => {
    weaponSystem.setZoneStatusSink(null)
    weaponSystem.setHitLocationResolver(() => 'limb')

    expect(() => weaponSystem.fire('player1')).not.toThrow()
    expect(healthMock.applyDamage).toHaveBeenCalledTimes(1)
  })
})