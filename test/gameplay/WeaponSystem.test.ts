import { gameBus } from '../../client/src/1-kernel/core/EventBus'
import { WeaponSystem } from '../../client/src/2-systems/gameplay/systems/combat/WeaponSystem'
import type { WeaponDefinition } from '../../client/src/2-systems/gameplay/systems/combat/WeaponContracts'

describe('WeaponSystem', () => {
  let weaponSystem: WeaponSystem
  let stateStore: Record<string, any>
  let physicsMock: any
  let healthMock: any
  let entityManagerMock: any
  let prefabSystemMock: any
  let multiplayerMock: any

  const pistolDefinition: WeaponDefinition = {
    name: 'Test Pistol',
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
    stateStore = {}
    physicsMock = {
      getBody: vi.fn(() => undefined),
      overlapSphere: vi.fn(() => []),
      raycastFirst: vi.fn(() => null),
      addBody: vi.fn(),
      removeBody: vi.fn(),
    }
    healthMock = {
      applyDamage: vi.fn(() => 10),
    }
    entityManagerMock = {
      createEntity: vi.fn(() => ({ id: 'proj-1', addComponent: vi.fn() })),
      getEntity: vi.fn(() => ({ setPosition: vi.fn() })),
      destroyEntity: vi.fn(),
    }
    prefabSystemMock = {
      create: vi.fn(() => ({ id: 'visual-1' })),
    }
    multiplayerMock = {
      connected: true,
      sendGameplayCommand: vi.fn(),
    }
    gameBus.clear()
    weaponSystem = new WeaponSystem(physicsMock, healthMock, {
      set(path: string, value: unknown) {
        stateStore[path] = value
      },
    }, {
      entityManager: entityManagerMock,
      prefabSystem: prefabSystemMock,
      multiplayer: multiplayerMock,
      enableLogging: false,
    })
  })

  it('registers weapons and lists them', () => {
    weaponSystem.registerWeapon('test_pistol', pistolDefinition)
    expect(weaponSystem.getDefinition('test_pistol')).toEqual(expect.objectContaining({ name: 'Test Pistol' }))
    expect(weaponSystem.listWeapons()).toContain('test_pistol')
    const summary = weaponSystem.logWeapons()
    expect(summary).toContain('test_pistol')
  })

  it('gives a weapon and equips it automatically', () => {
    weaponSystem.registerWeapon('test_pistol', pistolDefinition)
    const result = weaponSystem.giveWeapon('player1', 'test_pistol', 12)
    expect(result).toBe(true)
    expect(weaponSystem.getEquipped('player1')).toBe('test_pistol')
    expect(weaponSystem.getCurrentAmmo('player1')).toBe(6)
    expect(weaponSystem.getReserveAmmo('player1')).toBe(12)
  })

  it('adds reserve ammo with cap enforcement', () => {
    weaponSystem.registerWeapon('test_pistol', pistolDefinition)
    weaponSystem.giveWeapon('player1', 'test_pistol', 5)
    const added = weaponSystem.addAmmo('player1', 'test_pistol', 10)
    expect(added).toBe(true)
    expect(weaponSystem.getReserveAmmo('player1')).toBe(15)
  })

  it('exports and imports weapon state correctly', () => {
    weaponSystem.registerWeapon('test_pistol', pistolDefinition)
    weaponSystem.giveWeapon('player1', 'test_pistol', 5)
    const snapshot = weaponSystem.exportState()
    const newSystem = new WeaponSystem(physicsMock, healthMock, { set: vi.fn() }, { enableLogging: false })
    // The definition must be registered on the IMPORTING system too.
    //
    // `importState` resolves every saved weapon against `this.definitions` and
    // skips anything it cannot find (`WeaponSystem.ts:1533`), deliberately: a
    // save entry with no matching definition would otherwise produce a state
    // object whose `itemDefId` matches nothing and whose every later comparison
    // fails silently. Weapon definitions are ENGINE data, not save data, so
    // loading a save into a session that has not registered them is not a state
    // this system promises to support.
    //
    // This test asserted `getEquipped()` without doing that, so it failed for a
    // reason that had nothing to do with export or import.
    newSystem.registerWeapon('test_pistol', pistolDefinition)
    newSystem.importState(snapshot)
    expect(newSystem.getEquipped('player1')).toBe('test_pistol')
    expect(newSystem.getCurrentAmmo('player1')).toBe(6)
  })

  it('fires hitscan weapon and triggers hit callback', () => {
    const hitSpy = vi.fn()
    weaponSystem.setFireContextResolver(() => ({ origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } }))
    weaponSystem.onHit(hitSpy)
    weaponSystem.registerWeapon('test_pistol', pistolDefinition)
    weaponSystem.giveWeapon('player1', 'test_pistol', 5)

    // Provide resolver for the hitscan path
    weaponSystem.setHitscanResolver(() => ({ entityId: 'target', point: { x: 0, y: 0, z: -10 } }))

    const fired = weaponSystem.fire('player1')
    expect(fired).toBe(true)
    expect(healthMock.applyDamage).toHaveBeenCalledWith('target', expect.objectContaining({ amount: 10, sourceId: 'player1' }))
    expect(hitSpy).toHaveBeenCalledOnce()
  })

  it('reloads weapon when auto-reload is triggered after empty magazine', () => {
    weaponSystem.registerWeapon('test_pistol', pistolDefinition)
    weaponSystem.giveWeapon('player1', 'test_pistol', 2)
    weaponSystem.onReload(vi.fn())
    weaponSystem.setFireContextResolver(() => ({ origin: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: -1 } }))
    weaponSystem.setHitscanResolver(() => ({ entityId: 'target', point: { x: 0, y: 0, z: -10 } }))

    const entry = weaponSystem.getInventoryEntry('player1', 'test_pistol')!
    entry.currentAmmo = 0
    entry.fireCooldown = 0

    const fired = weaponSystem.fire('player1')
    expect(fired).toBe(false)
    expect(weaponSystem.isReloading('player1')).toBe(true)
  })

  it('applies remote reload and sets reloading flag', () => {
    weaponSystem.registerWeapon('test_pistol', pistolDefinition)
    weaponSystem.giveWeapon('player1', 'test_pistol', 2)
    const entry = weaponSystem.getInventoryEntry('player1', 'test_pistol')!
    entry.currentAmmo = 0

    const result = weaponSystem.applyRemoteReload('player1', 'test_pistol')
    expect(result).toBe(true)
    expect(weaponSystem.isReloading('player1')).toBe(true)
  })

  it('records remote shot and emits weaponFired event', () => {
    const fireSpy = vi.fn()
    weaponSystem.onFire(fireSpy)
    weaponSystem.registerWeapon('test_pistol', pistolDefinition)
    const result = weaponSystem.recordRemoteShot('player1', 'test_pistol', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 })
    expect(result).toBe(true)
    expect(fireSpy).toHaveBeenCalledOnce()
  })

  it('uses sync ammo state to emit ammo changed events', () => {
    const ammoSpy = vi.fn()
    weaponSystem.onAmmoChange(ammoSpy)
    weaponSystem.registerWeapon('test_pistol', pistolDefinition)
    weaponSystem.giveWeapon('player1', 'test_pistol', 3)
    weaponSystem.addAmmo('player1', 'test_pistol', 2)
    expect(ammoSpy).toHaveBeenCalled()
  })

  it('clears all player state and resets projectiles', () => {
    weaponSystem.registerWeapon('test_pistol', pistolDefinition)
    weaponSystem.giveWeapon('player1', 'test_pistol', 5)
    weaponSystem.clearAll()
    expect(weaponSystem.getEquipped('player1')).toBeUndefined()
    expect(weaponSystem.getDiagnostics().trackedPlayers).toBe(0)
  })

  it('refuses authoritative ammo that contradicts a melee weapon -1 sentinel', () => {
    // The live bug: the server kept ONE ammo block per player, so equipping
    // the Frontier Shortsword after the pistol pushed `{currentAmmo: 12,
    // reserveAmmo: 96}` under the sword's id — and the HUD, whose only melee
    // branch is `=== -1`, rendered "12 of 96 reserve" for a blade. The server
    // now sends `-1/-1`; this guards the import boundary itself so a payload
    // that still claims a magazine cannot arm the display path.
    const meleeDefinition: WeaponDefinition = {
      ...pistolDefinition,
      name: 'Frontier Shortsword',
      magazineSize: -1,
      reserveAmmoCap: -1,
      autoReload: false,
      reloadTime: 0,
    }
    weaponSystem.registerWeapon('shortsword', meleeDefinition)

    const accepted = weaponSystem.syncAuthoritativeAmmoState('player1', 'shortsword', {
      currentAmmo: 12,
      reserveAmmo: 96,
    })

    expect(accepted).toBe(true)
    expect(weaponSystem.getCurrentAmmo('player1')).toBe(-1)
    expect(weaponSystem.getReserveAmmo('player1')).toBe(-1)
  })

  it('imports authoritative ammo unchanged for a magazine weapon', () => {
    weaponSystem.registerWeapon('test_pistol', pistolDefinition)

    const accepted = weaponSystem.syncAuthoritativeAmmoState('player1', 'test_pistol', {
      currentAmmo: 3,
      reserveAmmo: 9,
      isReloading: false,
    })

    expect(accepted).toBe(true)
    expect(weaponSystem.getCurrentAmmo('player1')).toBe(3)
    expect(weaponSystem.getReserveAmmo('player1')).toBe(9)
  })
})

