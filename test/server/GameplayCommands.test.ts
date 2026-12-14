import { executeGameplayCommand, mapLegacyGameplayAction, readTradeItems } from '../../server/src/gameplay/GameplayCommands'
// The caravan wire literals come from the shared table, so this suite and the
// client suite assert the SAME strings the server switches on. Two local copies
// (one uppercase, one lowercase) is how the channel was dead while both suites
// were green.
import { CARAVAN_COMMANDS } from '@shared/contracts'

type TestGameplayOptions = Parameters<typeof executeGameplayCommand>[0]

const createDefaultOptions = (): TestGameplayOptions => ({
  actor: {
    id: 'player-1',
    dead: false,
    rotation: { x: 0, y: 0, z: 0 },
    equipment: ['weapon_pistol'],
    mana: 50,
    attackSpeed: 1,
    // `player_shoot` scales mob damage by this, and it did not exist here, so
    // a shooting test in this file was multiplying by `undefined` and asserting
    // against NaN. The `as any` hid it from the type checker, which is exactly
    // what a cast is for.
    damageMultiplier: 1,
  } as any,
  command: 'weapon_equip' as const,
  data: {},
  weaponStates: new Map<string, any>(),
  canUseWeapons: () => true,
  syncPlayerEntity: vi.fn(),
  pushGameplayEvent: vi.fn(),
  dispatchGameplayCommand: vi.fn(),
  sanitizeOrigin: () => ({ x: 0, y: 0, z: 0 }),
  sanitizeDirection: () => ({ x: 0, y: 0, z: 1 }),
  sanitizeTimestamp: () => 1234,
  validateHitscan: () => null,
  resolveAbilityProjectileTarget: () => null,
  applyDamage: vi.fn(),
  validateAbilityUse: () => ({ accepted: true, cooldownSec: 0, manaCost: 0 }),
  buildAbilityMovementIntent: () => undefined,
  applyAbilityMovementStatuses: vi.fn(),
  // Mirrors the production helper exactly (`playerValidationRuntime.readFiniteNumber`):
  // a number AND finite. The weaker `typeof`-only version this used to be made
  // every NaN guard in this file untestable — a stub that under-promises its
  // contract is a docblock that lies.
  readFiniteNumber: (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined),
  clamp01: (value: number) => Math.max(0, Math.min(1, value)),
  allowDebugStatusHooks: false,
})

describe('GameplayCommands', () => {
  it('maps legacy gameplay actions to modern command identifiers', () => {
    expect(mapLegacyGameplayAction('WEAPON_EQUIP')).toBe('weapon_equip')
    expect(mapLegacyGameplayAction('USE_ABILITY')).toBe('use_ability')
    expect(mapLegacyGameplayAction('UNKNOWN_ACTION')).toBeNull()
  })

  it('routes quest_reach_zone to the reachZone port with the actor id, never a client-named one', () => {
    const options = createDefaultOptions()
    options.command = 'quest_reach_zone'
    options.data = { zoneId: 'willowmere', playerId: 'someone-else' }
    options.reachZone = vi.fn()

    executeGameplayCommand(options)

    // The port receives the ACTOR's id (from the authenticated session), so a
    // client cannot credit a reach-zone objective to another player by naming
    // them in the payload.
    expect(options.reachZone).toHaveBeenCalledWith('player-1', 'willowmere')
  })

  it('drops quest_reach_zone with a blank or non-string zone id', () => {
    const options = createDefaultOptions()
    options.command = 'quest_reach_zone'
    options.reachZone = vi.fn()

    options.data = { zoneId: '   ' }
    executeGameplayCommand(options)
    options.data = { zoneId: 42 }
    executeGameplayCommand(options)

    expect(options.reachZone).not.toHaveBeenCalled()
  })

  it('still routes quest_reach_zone for a dead actor (the arrival already happened)', () => {
    const options = createDefaultOptions()
    options.command = 'quest_reach_zone'
    options.data = { zoneId: 'willowmere' }
    ;(options.actor as any).dead = true
    options.reachZone = vi.fn()

    executeGameplayCommand(options)

    expect(options.reachZone).toHaveBeenCalledWith('player-1', 'willowmere')
  })

  it('equips a new weapon and emits a gameplay event', () => {
    const options = createDefaultOptions()
    options.command = 'weapon_equip'
    options.data = { weaponId: 'shotgun' }

    executeGameplayCommand(options)

    expect(options.actor.equipment[0]).toBe('shotgun')
    expect(options.syncPlayerEntity).toHaveBeenCalledWith('player-1')
    expect(options.pushGameplayEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'weapon_equip', playerId: 'player-1', weaponId: 'shotgun' }),
    )
  })

  it('uses an ability, deducts mana, and dispatches an ability event', () => {
    const options = createDefaultOptions()
    options.command = 'use_ability'
    options.data = { abilityId: 'ability_arcane_burst' }
    options.validateAbilityUse = () => ({ accepted: true, cooldownSec: 2, manaCost: 10 })
    options.buildAbilityMovementIntent = () => ({ direction: { x: 1, y: 0, z: 0 }, speed: 1 }) as never

    executeGameplayCommand(options)

    expect(options.actor.mana).toBe(40)
    expect(options.actor.pendingMovementIntent).toEqual({ direction: { x: 1, y: 0, z: 0 }, speed: 1 })
    expect(options.applyAbilityMovementStatuses).toHaveBeenCalledWith(options.actor, 'ability_arcane_burst', options.data, expect.any(Number))
    expect(options.syncPlayerEntity).toHaveBeenCalledWith('player-1')
    expect(options.pushGameplayEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'use_ability', playerId: 'player-1', abilityId: 'ability_arcane_burst' }),
    )
  })

  it('uses a projectile ability and applies damage to the first visible target', () => {
    const options = createDefaultOptions()
    options.command = 'use_ability'
    options.data = {
      abilityId: 'ability_fireball',
      origin: { x: 0, y: 1.65, z: 0 },
      direction: { x: 0, y: 0, z: -1 },
    }
    options.validateAbilityUse = () => ({ accepted: true, cooldownSec: 2, manaCost: 0 })
    options.resolveAbilityProjectileTarget = () => 'target-1'
    options.applyDamage = vi.fn()

    executeGameplayCommand(options)

    // 56, the fireball's OWN template damage — not the literal 25 this assertion
    // used to require. `test/server/AbilityProjectileDamage.test.ts` pins the
    // profile-to-registry parity this number comes from.
    expect(options.applyDamage).toHaveBeenCalledWith('target-1', 56, 'player-1')
    expect(options.pushGameplayEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'use_ability', playerId: 'player-1', abilityId: 'ability_fireball', hitId: 'target-1' }),
    )
  })

  it('uses a projectile ability without applying damage when no target is visible', () => {
    const options = createDefaultOptions()
    options.command = 'use_ability'
    options.data = {
      abilityId: 'ability_fireball',
      origin: { x: 0, y: 1.65, z: 0 },
      direction: { x: 0, y: 0, z: -1 },
    }
    options.validateAbilityUse = () => ({ accepted: true, cooldownSec: 2, manaCost: 0 })
    options.resolveAbilityProjectileTarget = () => null
    options.applyDamage = vi.fn()

    executeGameplayCommand(options)

    expect(options.applyDamage).not.toHaveBeenCalled()
    expect(options.pushGameplayEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'use_ability', playerId: 'player-1', abilityId: 'ability_fireball', hitId: null }),
    )
  })

  it('shoots a weapon and applies damage when hitscan returns a target', () => {
    const options = createDefaultOptions()
    options.command = 'player_shoot'
    options.data = {
      weapon: 'pistol',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 1, y: 0, z: 0 },
      timestamp: 1000,
      shotId: 'test-shot',
    }
    options.validateHitscan = () => 'target-1'
    options.applyDamage = vi.fn()

    executeGameplayCommand(options)

    // AP-6: the damage context (zone + physical split) travels with the call.
    // The zone is undefined here because no `resolveHitLocation` port is wired
    // in this fixture; the split is the pistol's authored pierce packet.
    expect(options.applyDamage).toHaveBeenCalledWith('target-1', expect.any(Number), 'player-1', {
      hitLocation: undefined,
      physical: { blunt: 0, pierce: 25, slash: 0 },
    })
    expect(options.syncPlayerEntity).toHaveBeenCalledWith('player-1')
    expect(options.pushGameplayEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'player_shoot', shooterId: 'player-1', hitId: 'target-1' }),
    )
  })

  it('applies a debug status movement override when hooks are allowed', () => {
    const options = createDefaultOptions()
    options.command = 'debug_set_status_movement'
    options.data = { rooted: true, speedMultiplier: 0.2 }
    options.allowDebugStatusHooks = true

    executeGameplayCommand(options)

    expect(options.actor.debugStatusOverride).toEqual(
      expect.objectContaining({ rooted: true, chilled: false, electrocuted: false }),
    )
    expect(options.syncPlayerEntity).toHaveBeenCalledWith('player-1')
  })

  it('rejects ability use when validation fails and does not sync', () => {
    const options = createDefaultOptions()
    options.command = 'use_ability'
    options.data = { abilityId: 'ability_arcane_burst' }
    options.validateAbilityUse = () => ({ accepted: false, cooldownSec: 0, manaCost: 0 })

    executeGameplayCommand(options)

    expect(options.actor.mana).toBe(50)
    expect(options.syncPlayerEntity).not.toHaveBeenCalled()
    expect(options.pushGameplayEvent).not.toHaveBeenCalled()
  })

  it('reloads when shooting with no ammo and reserve ammo available', () => {
    const options = createDefaultOptions()
    options.command = 'player_shoot'
    options.data = {
      weapon: 'pistol',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 1, y: 0, z: 0 },
      timestamp: 1000,
      shotId: 'test-shot',
    }
    options.validateHitscan = () => null
    options.applyDamage = vi.fn()
    options.dispatchGameplayCommand = vi.fn()
    options.weaponStates.set('player-1', {
      equippedWeaponId: 'pistol',
      currentAmmo: 0,
      reserveAmmo: 5,
      lastShotAt: 0,
      isReloading: false,
      reloadEndsAt: 0,
    })

    executeGameplayCommand(options)

    expect(options.applyDamage).not.toHaveBeenCalled()
    expect(options.dispatchGameplayCommand).toHaveBeenCalledWith('weapon_reload', expect.objectContaining({ weaponId: 'pistol' }))
  })

  it('performs a successful weapon reload and emits an event', () => {
    const options = createDefaultOptions()
    options.command = 'weapon_reload'
    options.data = { weaponId: 'pistol' }
    options.weaponStates.set('player-1', {
      equippedWeaponId: 'pistol',
      currentAmmo: 0,
      reserveAmmo: 2,
      lastShotAt: 0,
      isReloading: false,
      reloadEndsAt: 0,
    })

    executeGameplayCommand(options)

    const weaponState = options.weaponStates.get('player-1')!
    expect(weaponState.isReloading).toBe(true)
    expect(weaponState.reloadEndsAt).toBeGreaterThan(0)
    expect(options.syncPlayerEntity).toHaveBeenCalledWith('player-1')
    expect(options.pushGameplayEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'weapon_reload', playerId: 'player-1', weaponId: 'pistol' }),
    )
  })

  it('does not reload when weapon use is disallowed', () => {
    const options = createDefaultOptions()
    options.command = 'weapon_reload'
    options.data = { weaponId: 'pistol' }
    options.canUseWeapons = () => false
    options.weaponStates.set('player-1', {
      equippedWeaponId: 'pistol',
      currentAmmo: 0,
      reserveAmmo: 2,
      lastShotAt: 0,
      isReloading: false,
      reloadEndsAt: 0,
    })

    executeGameplayCommand(options)

    expect(options.syncPlayerEntity).not.toHaveBeenCalled()
    expect(options.pushGameplayEvent).not.toHaveBeenCalled()
  })

  it('shoots a weapon and emits a player_shoot event without a hit', () => {
    const options = createDefaultOptions()
    options.command = 'player_shoot'
    options.data = {
      weapon: 'pistol',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 1, y: 0, z: 0 },
      timestamp: 1000,
      shotId: 'test-shot',
    }
    options.validateHitscan = () => null
    options.applyDamage = vi.fn()
    options.weaponStates.set('player-1', {
      equippedWeaponId: 'pistol',
      currentAmmo: 2,
      reserveAmmo: 3,
      lastShotAt: 0,
      isReloading: false,
      reloadEndsAt: 0,
    })

    executeGameplayCommand(options)

    expect(options.applyDamage).not.toHaveBeenCalled()
    expect(options.syncPlayerEntity).toHaveBeenCalledWith('player-1')
    expect(options.pushGameplayEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'player_shoot', shooterId: 'player-1', hitId: null }),
    )
  })

  it('skips use_ability when abilityId is missing', () => {
    const options = createDefaultOptions()
    options.command = 'use_ability'
    options.data = { abilityId: '' }
    options.validateAbilityUse = () => ({ accepted: true, cooldownSec: 0, manaCost: 0 })

    executeGameplayCommand(options)

    expect(options.actor.mana).toBe(50)
    expect(options.pushGameplayEvent).not.toHaveBeenCalled()
    expect(options.syncPlayerEntity).not.toHaveBeenCalled()
  })

  it('does not reload when reserve ammo is empty', () => {
    const options = createDefaultOptions()
    options.command = 'player_shoot'
    options.data = {
      weapon: 'pistol',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 1, y: 0, z: 0 },
      timestamp: 1000,
      shotId: 'test-shot',
    }
    options.validateHitscan = () => null
    options.applyDamage = vi.fn()
    options.dispatchGameplayCommand = vi.fn()
    options.weaponStates.set('player-1', {
      equippedWeaponId: 'pistol',
      currentAmmo: 0,
      reserveAmmo: 0,
      lastShotAt: 0,
      isReloading: false,
      reloadEndsAt: 0,
    })

    executeGameplayCommand(options)

    expect(options.applyDamage).not.toHaveBeenCalled()
    expect(options.dispatchGameplayCommand).not.toHaveBeenCalled()
  })

  it('does not shoot while weapon is reloading', () => {
    const options = createDefaultOptions()
    options.command = 'player_shoot'
    options.data = {
      weapon: 'pistol',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 1, y: 0, z: 0 },
      timestamp: 1000,
      shotId: 'test-shot',
    }
    options.validateHitscan = () => 'target-1'
    options.applyDamage = vi.fn()
    options.dispatchGameplayCommand = vi.fn()
    options.weaponStates.set('player-1', {
      equippedWeaponId: 'pistol',
      currentAmmo: 5,
      reserveAmmo: 10,
      lastShotAt: 0,
      isReloading: true,
      reloadEndsAt: Date.now() + 10000,
    })

    executeGameplayCommand(options)

    expect(options.applyDamage).not.toHaveBeenCalled()
    expect(options.dispatchGameplayCommand).not.toHaveBeenCalled()
  })

  it('equip switches to the melee sentinel -1/-1 instead of relabelling the shared magazine', () => {
    const options = createDefaultOptions()
    options.weaponStates.set('player-1', {
      equippedWeaponId: 'pistol',
      currentAmmo: 12,
      reserveAmmo: 96,
      lastShotAt: 0,
      isReloading: false,
      reloadEndsAt: 0,
    })
    options.command = 'weapon_equip'
    options.data = { weaponId: 'shortsword' }

    executeGameplayCommand(options)

    const state = options.weaponStates.get('player-1')!
    expect(state.equippedWeaponId).toBe('shortsword')
    expect(state.currentAmmo).toBe(-1)
    expect(state.reserveAmmo).toBe(-1)
  })

  it('restores the outgoing weapon ammo when switching back', () => {
    const options = createDefaultOptions()
    options.weaponStates.set('player-1', {
      equippedWeaponId: 'pistol',
      currentAmmo: 5,
      reserveAmmo: 41,
      lastShotAt: 0,
      isReloading: false,
      reloadEndsAt: 0,
    })

    options.command = 'weapon_equip'
    options.data = { weaponId: 'shortsword' }
    executeGameplayCommand(options)
    expect(options.weaponStates.get('player-1')!.currentAmmo).toBe(-1)

    options.command = 'weapon_equip'
    options.data = { weaponId: 'pistol' }
    executeGameplayCommand(options)

    const state = options.weaponStates.get('player-1')!
    expect(state.equippedWeaponId).toBe('pistol')
    expect(state.currentAmmo).toBe(5)
    expect(state.reserveAmmo).toBe(41)
  })

  it('melee attacks fire with -1 ammo and drain nothing', () => {
    const options = createDefaultOptions()
    options.weaponStates.set('player-1', {
      equippedWeaponId: 'pistol',
      currentAmmo: 12,
      reserveAmmo: 96,
      lastShotAt: 0,
      isReloading: false,
      reloadEndsAt: 0,
    })
    options.command = 'weapon_equip'
    options.data = { weaponId: 'shortsword' }
    executeGameplayCommand(options)

    options.command = 'player_shoot'
    options.data = {
      weapon: 'shortsword',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 1, y: 0, z: 0 },
      timestamp: 1000,
      shotId: 'sword-swing',
    }
    options.validateHitscan = () => 'target-1'
    options.applyDamage = vi.fn()

    executeGameplayCommand(options)

    const state = options.weaponStates.get('player-1')!
    expect(options.pushGameplayEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'player_shoot', shooterId: 'player-1' }),
    )
    expect(state.currentAmmo).toBe(-1)
    // The pistol's magazine survived the swing — melee used to decrement it.
    expect(state.ammoByWeapon!.get('pistol')!.currentAmmo).toBe(12)
  })

  it('a melee-first spawn does not poison the pistol with -1/-1', () => {
    // Vanguard spawns holding only a sword: the state is seeded -1/-1 from
    // the melee rule. Equipping the pistol must give it its OWN magazine —
    // with the old shared block the -1 leaked into the shoot gate
    // (`currentAmmo <= 0`) and every pistol shot was silently dropped.
    const options = createDefaultOptions()
    options.weaponStates.set('player-1', {
      equippedWeaponId: 'shortsword',
      currentAmmo: -1,
      reserveAmmo: -1,
      lastShotAt: 0,
      isReloading: false,
      reloadEndsAt: 0,
    })

    options.command = 'weapon_equip'
    options.data = { weaponId: 'pistol' }
    executeGameplayCommand(options)

    const pistolRule = { magazineSize: 12 }
    options.command = 'player_shoot'
    options.data = {
      weapon: 'pistol',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 1, y: 0, z: 0 },
      timestamp: 1000,
      shotId: 'test-shot',
    }
    options.validateHitscan = () => null
    options.applyDamage = vi.fn()

    executeGameplayCommand(options)

    const state = options.weaponStates.get('player-1')!
    expect(state.currentAmmo).toBe(pistolRule.magazineSize - 1)
    expect(options.pushGameplayEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'player_shoot', shooterId: 'player-1' }),
    )
  })

  it('refuses to start a reload for a melee weapon', () => {
    const options = createDefaultOptions()
    options.weaponStates.set('player-1', {
      equippedWeaponId: 'shortsword',
      currentAmmo: -1,
      reserveAmmo: -1,
      lastShotAt: 0,
      isReloading: false,
      reloadEndsAt: 0,
    })
    options.command = 'weapon_reload'
    options.data = { weaponId: 'shortsword' }

    executeGameplayCommand(options)

    expect(options.weaponStates.get('player-1')!.isReloading).toBe(false)
    expect(options.pushGameplayEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'weapon_reload' }),
    )
  })
})

describe('GameplayCommands — mount summon wire shape', () => {
  /**
   * `MultiplayerClient.sendMountSummon` posts
   * `{ type: 'GAMEPLAY_COMMAND', command: 'mount_summon', data: { variantId, x, y, z } }`
   * — flat coordinates, the same shape `waypoint_teleport` reads. The handler
   * used to read a nested `data.position`, which the client never sends, so
   * every summon was refused at the guard and the client waited forever for a
   * MOUNT_STATE. Mounts appeared dead in multiplayer only, which is the kind of
   * mismatch a unit test on either half alone cannot see: both halves are
   * correct against their own expectation.
   */
  const mountOptions = () => {
    const options = createDefaultOptions()
    options.command = 'mount_summon'
    options.summonMount = vi.fn(() => ({ ok: true }))
    return options
  }

  it('routes the flat payload the client actually sends', () => {
    const options = mountOptions()
    options.data = { variantId: 'frontier-strider', x: 12.5, y: 1.75, z: -8.25 }

    executeGameplayCommand(options)

    expect(options.summonMount).toHaveBeenCalledWith('player-1', 'frontier-strider', {
      x: 12.5,
      y: 1.75,
      z: -8.25,
    })
  })

  it('refuses a summon whose coordinates are missing or non-finite', () => {
    for (const data of [
      { variantId: 'frontier-strider' },
      { variantId: 'frontier-strider', x: Number.NaN, y: 1, z: 1 },
      { variantId: 'frontier-strider', x: 1, y: 'two' as unknown as number, z: 1 },
      { variantId: '', x: 1, y: 1, z: 1 },
    ]) {
      const options = mountOptions()
      options.data = data
      executeGameplayCommand(options)
      expect(options.summonMount, JSON.stringify(data)).not.toHaveBeenCalled()
    }
  })

  it('does not resurrect the nested shape — a claim-only payload reaches nothing', () => {
    // Documents the bug's shape as a REJECTED one: if someone reintroduces a
    // nested reader, the flat test above fails; this one pins that the nested
    // payload alone is not a contract anyone promised.
    const options = mountOptions()
    options.data = { variantId: 'frontier-strider', position: { x: 1, y: 2, z: 3 } }

    executeGameplayCommand(options)

    expect(options.summonMount).not.toHaveBeenCalled()
  })
})


describe('GameplayCommands � world map intents', () => {
  const makeOpts = () => {
    const o: any = {
      actor: { id: 'player-1', dead: false },
      command: 'worldmap_walk_connection',
      data: {},
      walkWorldConnection: vi.fn(),
      completeWorldAct: vi.fn(),
      unlockWorldGate: vi.fn(),
      readFiniteNumber: (v: any) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined),
    }
    return o
  }

  it('dispatches walk connection', () => {
    const o = makeOpts()
    o.command = 'worldmap_walk_connection'
    o.data = { connectionId: 'conn_sunwell_to_willowmere' }
    executeGameplayCommand(o)
    expect(o.walkWorldConnection).toHaveBeenCalledWith('player-1', 'conn_sunwell_to_willowmere')
  })

  it('dispatches complete act', () => {
    const o = makeOpts()
    o.command = 'worldmap_complete_act'
    o.data = { actId: 'act_prologue' }
    executeGameplayCommand(o)
    expect(o.completeWorldAct).toHaveBeenCalledWith('player-1', 'act_prologue')
  })

  it('dispatches unlock gate', () => {
    const o = makeOpts()
    o.command = 'worldmap_unlock_gate'
    o.data = { gateId: 'gate_a' }
    executeGameplayCommand(o)
    expect(o.unlockWorldGate).toHaveBeenCalledWith('player-1', 'gate_a')
  })

  it('skips on empty payload', () => {
    const o = makeOpts()
    o.command = 'worldmap_walk_connection'
    o.data = {}
    executeGameplayCommand(o)
    expect(o.walkWorldConnection).not.toHaveBeenCalled()
  })

it('maps legacy actions', () => {
    expect(mapLegacyGameplayAction('WORLD_MAP_WALK_CONNECTION')).toBe('worldmap_walk_connection')
    expect(mapLegacyGameplayAction('WORLD_MAP_COMPLETE_ACT')).toBe('worldmap_complete_act')
    expect(mapLegacyGameplayAction('WORLD_MAP_UNLOCK_GATE')).toBe('worldmap_unlock_gate')
  })
})

/**
 * W3 caravan authority.
 *
 * These exist because the client used to send `CARAVAN_START` (uppercase) while
 * the server's command union is lowercase snake_case. `handleGameplayCommand`
 * casts the incoming string to `GameplayCommand` and the switch matched nothing,
 * so every caravan command was a SILENT no-op. The fix routes both sides through
 * `CARAVAN_COMMANDS`; these cases fail if a case is ever removed from the switch
 * or the shared literal drifts away from it.
 */
describe('GameplayCommands � caravan (W3)', () => {
  const makeCaravanOpts = () => ({
    actor: { id: 'player-1', dead: false, rotation: { x: 0, y: 0, z: 0 }, equipment: ['weapon_pistol'], mana: 50, attackSpeed: 1, damageMultiplier: 1 } as any,
    command: 'caravan_start' as const,
    data: {} as Record<string, unknown>,
    weaponStates: new Map<string, any>(),
    canUseWeapons: () => true,
    syncPlayerEntity: vi.fn(),
    pushGameplayEvent: vi.fn(),
    dispatchGameplayCommand: vi.fn(),
    sanitizeOrigin: () => ({ x: 0, y: 0, z: 0 }),
    sanitizeDirection: () => ({ x: 0, y: 0, z: 1 }),
    sanitizeTimestamp: () => 1234,
    validateHitscan: () => null,
    resolveAbilityProjectileTarget: () => null,
    applyDamage: vi.fn(),
    validateAbilityUse: () => ({ accepted: true, cooldownSec: 0, manaCost: 0 }),
    buildAbilityMovementIntent: () => undefined,
    applyAbilityMovementStatuses: vi.fn(),
    readFiniteNumber: (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined),
    clamp01: (v: number) => Math.max(0, Math.min(1, v)),
    allowDebugStatusHooks: false,
    caravanStart: vi.fn(),
    caravanWaypoint: vi.fn(),
    caravanAttack: vi.fn(),
    caravanLoot: vi.fn(),
    caravanArrived: vi.fn(),
  })

  it('dispatches caravan_start with convoy id and waypoint', () => {
    const o = makeCaravanOpts()
    o.command = CARAVAN_COMMANDS.start as never
    o.data = { convoyId: 'convoy_1', waypointId: 'castle_gate' }
    executeGameplayCommand(o as never)
    expect(o.caravanStart).toHaveBeenCalledWith('player-1', 'convoy_1', 'castle_gate')
  })

  it('dispatches caravan_waypoint', () => {
    const o = makeCaravanOpts()
    o.command = CARAVAN_COMMANDS.waypoint as never
    o.data = { convoyId: 'convoy_1', waypointId: 'crossroads' }
    executeGameplayCommand(o as never)
    expect(o.caravanWaypoint).toHaveBeenCalledWith('player-1', 'convoy_1', 'crossroads')
  })

  it('dispatches every member of the shared command table', () => {
    // Exhaustiveness, not a spot check. `executeGameplayCommand` ends in
    // `default: break`, so an unrecognised command is indistinguishable from a
    // handled one: adding a member to CARAVAN_COMMANDS without a switch case
    // would ship a command nobody answers, silently. The key-set comparison
    // fails first on a new member; the loop then proves each one reaches its
    // handler.
    const handlers = {
      start: 'caravanStart',
      waypoint: 'caravanWaypoint',
      attack: 'caravanAttack',
      loot: 'caravanLoot',
      arrived: 'caravanArrived',
    } as const
    const payloads = {
      start: { convoyId: 'convoy_1', waypointId: 'castle_gate' },
      waypoint: { convoyId: 'convoy_1', waypointId: 'crossroads' },
      attack: { convoyId: 'convoy_1', damage: 12 },
      loot: { convoyId: 'convoy_1' },
      arrived: { convoyId: 'convoy_1' },
    } as const

    expect(Object.keys(handlers).sort()).toEqual(Object.keys(CARAVAN_COMMANDS).sort())

    for (const key of Object.keys(handlers) as Array<keyof typeof handlers>) {
      const o = makeCaravanOpts()
      o.command = CARAVAN_COMMANDS[key] as never
      o.data = payloads[key]
      executeGameplayCommand(o as never)
      const handler = (o as unknown as Record<string, ReturnType<typeof vi.fn>>)[handlers[key]]
      expect(handler.mock.calls.length, `${key} is a silent no-op`).toBeGreaterThan(0)
    }
  })

  it('dispatches caravan_attack with an integer damage', () => {
    const o = makeCaravanOpts()
    o.command = CARAVAN_COMMANDS.attack as never
    o.data = { convoyId: 'convoy_1', damage: 30.9 }
    executeGameplayCommand(o as never)
    expect(o.caravanAttack).toHaveBeenCalledWith('player-1', 'convoy_1', 30)
  })

  it('dispatches caravan_loot', () => {
    const o = makeCaravanOpts()
    o.command = CARAVAN_COMMANDS.loot as never
    o.data = { convoyId: 'convoy_1' }
    executeGameplayCommand(o as never)
    expect(o.caravanLoot).toHaveBeenCalledWith('player-1', 'convoy_1')
  })

  it('dispatches caravan_arrived', () => {
    const o = makeCaravanOpts()
    o.command = CARAVAN_COMMANDS.arrived as never
    o.data = { convoyId: 'convoy_1' }
    executeGameplayCommand(o as never)
    expect(o.caravanArrived).toHaveBeenCalledWith('player-1', 'convoy_1')
  })

  it('ignores a caravan command with no convoy id', () => {
    const o = makeCaravanOpts()
    o.command = CARAVAN_COMMANDS.start as never
    o.data = {}
    executeGameplayCommand(o as never)
    expect(o.caravanStart).not.toHaveBeenCalled()
  })
})

/**
 * `readTradeItems` is the guard that replaced `data.offeredItems as any`.
 * These pin the three things the old cast got wrong: a non-array, a malformed
 * row and a fractional count all have to be dropped rather than trusted.
 */
describe('readTradeItems', () => {
  it('keeps well-formed rows', () => {
    expect(readTradeItems([{ itemId: 'health_small', count: 3 }])).toEqual([
      { itemId: 'health_small', count: 3 },
    ])
  })

  it('drops non-arrays, non-objects and bad ids', () => {
    expect(readTradeItems(null)).toEqual([])
    expect(readTradeItems('nope')).toEqual([])
    expect(readTradeItems([null, 42, { itemId: '', count: 1 }, { count: 2 }])).toEqual([])
  })

  it('floors first, so a 0.5 stack is dropped rather than becoming zero', () => {
    expect(readTradeItems([{ itemId: 'ammo_9mm', count: 0.5 }])).toEqual([])
    expect(readTradeItems([{ itemId: 'ammo_9mm', count: 2.9 }])).toEqual([
      { itemId: 'ammo_9mm', count: 2 },
    ])
  })

  it('drops non-finite counts', () => {
    expect(readTradeItems([{ itemId: 'x', count: Number.POSITIVE_INFINITY }])).toEqual([])
    expect(readTradeItems([{ itemId: 'x', count: Number.NaN }])).toEqual([])
  })

  it('awards tome kill XP instead of hit XP when the damage port reports a kill', () => {
    const options = createDefaultOptions()
    options.command = 'use_ability'
    options.data = { abilityId: 'fireball' }
    options.resolveAbilityProjectileTarget = () => 'mob-1'
    options.applyDamage = vi.fn(() => true)
    const awardTomeXp = vi.fn(() => ({ skillId: 'fireball', rank: 2, xp: 40, rankedUp: false, unspentPoints: 0 }))
    options.awardTomeXp = awardTomeXp

    executeGameplayCommand(options)

    // The lethal hit awards the kill grant INSTEAD of the hit grant (one
    // projectile, one reward), plus the cast grant for the swing itself.
    expect(awardTomeXp).toHaveBeenCalledWith('player-1', 'fireball', 'kill')
    expect(awardTomeXp).not.toHaveBeenCalledWith('player-1', 'fireball', 'hit')
    const event = (options.pushGameplayEvent as ReturnType<typeof vi.fn>).mock.calls[0][0]
    expect(event.tomeProgress).toEqual({ skillId: 'fireball', rank: 2, xp: 40, rankedUp: false, unspentPoints: 0 })
  })

  it('awards tome hit XP (not kill) when the damage port reports no kill', () => {
    const options = createDefaultOptions()
    options.command = 'use_ability'
    options.data = { abilityId: 'fireball' }
    options.resolveAbilityProjectileTarget = () => 'mob-1'
    options.applyDamage = vi.fn(() => undefined)
    const awardTomeXp = vi.fn(() => ({ skillId: 'fireball', rank: 1, xp: 15, rankedUp: false, unspentPoints: 0 }))
    options.awardTomeXp = awardTomeXp

    executeGameplayCommand(options)

    expect(awardTomeXp).toHaveBeenCalledWith('player-1', 'fireball', 'hit')
    expect(awardTomeXp).not.toHaveBeenCalledWith('player-1', 'fireball', 'kill')
  })
})
