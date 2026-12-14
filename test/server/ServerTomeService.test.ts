/**
 * ServerTomeService — server authority over tome possession/progression.
 *
 * The behaviours that must hold on the server even against a lying client:
 *   - cast validation re-derives possession + level + attributes from the
 *     stored instance and the server snapshot;
 *   - XP/upgrades persist ON the instance, other metadata keys survive, and
 *     removing the tome revokes access without erasing progress;
 *   - upgrades validate points/rank/caps from stored state — the client
 *     names only (instance, axis);
 *   - credit minting gives tomes fresh state and weapons rolled skins, and
 *     never overwrites a deliberate roll.
 */
import { describe, expect, it } from 'vitest'

import {
  TOME_CAST_XP,
  TOME_HIT_XP,
  TOME_KILL_XP,
  ServerTomeService,
  type ServerTomePorts,
} from '../../server/src/gameplay/ServerTomeService'
import type { GridInventory, GridItem } from '../../server/src/system/InventoryManager'
import {
  createFreshTomeState,
  mulberry32,
  type TomeInstanceState,
  type TomePlayerSnapshot,
} from '../../packages/shared-contracts/src/index'

const PLAYER = 'player-1'

function snapshot(overrides: Partial<TomePlayerSnapshot> = {}): TomePlayerSnapshot {
  return {
    level: 10,
    allocation: { strength: 30, dexterity: 30, vitality: 30, energy: 30 },
    archetypeId: 'arcanist',
    ...overrides,
  }
}

function makeInventory(playerId: string, items: GridItem[]): GridInventory {
  return {
    playerId,
    cols: 10,
    rows: 6,
    items,
    equipment: {} as GridInventory['equipment'],
    equippedWeapon: null,
    equippedArmor: null,
    toolbarPins: {} as GridInventory['toolbarPins'],
    version: 1,
  }
}

function makeItem(itemId: string, instanceId: string, metadata?: Record<string, unknown>): GridItem {
  return { instanceId, itemId, gridX: 0, gridY: 0, quantity: 1, equipped: false, metadata }
}

function makeWorld() {
  const inventories = new Map<string, GridInventory>()
  const snapshots = new Map<string, TomePlayerSnapshot>()
  const ports: ServerTomePorts = {
    getInventory: (playerId) => inventories.get(playerId) ?? null,
    setInstanceMetadata: (playerId, instanceId, metadata) => {
      const item = inventories.get(playerId)?.items.find((candidate) => candidate.instanceId === instanceId)
      if (!item) return false
      item.metadata = { ...metadata }
      return true
    },
    getSnapshot: (playerId) => snapshots.get(playerId) ?? snapshot(),
  }
  const service = new ServerTomeService(ports, mulberry32(7))
  const addItem = (item: GridItem, playerId = PLAYER) => {
    const inv = inventories.get(playerId) ?? makeInventory(playerId, [])
    inv.items.push(item)
    inventories.set(playerId, inv)
    return item
  }
  return { service, inventories, snapshots, addItem }
}

describe('validateCast', () => {
  it('passes ungated skills with no tome involved', () => {
    const { service } = makeWorld()
    expect(service.validateCast(PLAYER, 'shield-bash')).toEqual({ ok: true })
  })

  it('refuses a tome-gated skill when no tome is held', () => {
    const { service } = makeWorld()
    expect(service.validateCast(PLAYER, 'fireball')).toEqual({ ok: false, reason: 'Tome missing' })
  })

  it('accepts when the tome is held and requirements are met', () => {
    const { service, addItem } = makeWorld()
    addItem(makeItem('tome_fireball', 'inst-1', { tomeState: createFreshTomeState('fireball') }))
    expect(service.validateCast(PLAYER, 'fireball')).toEqual({ ok: true })
  })

  it('reads a legacy tome without stored state as held (fresh book)', () => {
    const { service, addItem } = makeWorld()
    addItem(makeItem('tome_fireball', 'legacy-1'))
    expect(service.validateCast(PLAYER, 'fireball')).toEqual({ ok: true })
  })

  it('refuses when an attribute requirement is unmet', () => {
    const { service, addItem, snapshots } = makeWorld()
    addItem(makeItem('tome_fireball', 'inst-1', { tomeState: createFreshTomeState('fireball') }))
    snapshots.set(PLAYER, snapshot({ allocation: { strength: 30, dexterity: 30, vitality: 30, energy: 2 } }))
    expect(service.validateCast(PLAYER, 'fireball')).toEqual({ ok: false, reason: 'Requires 8 energy' })
  })

  it('refuses when the character level is too low', () => {
    const { service, addItem, snapshots } = makeWorld()
    addItem(makeItem('tome_laser_bolt', 'inst-1', { tomeState: createFreshTomeState('laser-bolt') }))
    snapshots.set(PLAYER, snapshot({ level: 3 }))
    expect(service.validateCast(PLAYER, 'laser-bolt')).toEqual({ ok: false, reason: 'Requires level 8' })
  })

  it('refuses a tome whose stored state names a different skill', () => {
    const { service, addItem } = makeWorld()
    const mismatched: TomeInstanceState = { ...createFreshTomeState('storm'), rank: 4 }
    addItem(makeItem('tome_fireball', 'inst-1', { tomeState: mismatched }))
    expect(service.validateCast(PLAYER, 'fireball')).toEqual({ ok: false, reason: 'Wrong tome' })
  })
})

describe('awardTomeXp', () => {
  it('awards cast/hit/kill amounts onto the held instance', () => {
    const { service, addItem, inventories } = makeWorld()
    addItem(makeItem('tome_fireball', 'inst-1', { tomeState: createFreshTomeState('fireball') }))

    expect(service.awardTomeXp(PLAYER, 'fireball', 'cast')?.xp).toBe(TOME_CAST_XP)
    expect(service.awardTomeXp(PLAYER, 'fireball', 'hit')?.xp).toBe(TOME_CAST_XP + TOME_HIT_XP)
    expect(service.awardTomeXp(PLAYER, 'fireball', 'kill')?.xp).toBe(TOME_CAST_XP + TOME_HIT_XP + TOME_KILL_XP)

    const stored = inventories.get(PLAYER)!.items[0]!.metadata?.tomeState as TomeInstanceState
    expect(stored.xp).toBe(TOME_CAST_XP + TOME_HIT_XP + TOME_KILL_XP)
  })

  it('grants a point and ranks up across the boundary', () => {
    const { service, addItem } = makeWorld()
    const state: TomeInstanceState = { ...createFreshTomeState('fireball'), xp: 90 }
    addItem(makeItem('tome_fireball', 'inst-1', { tomeState: state }))
    const award = service.awardTomeXp(PLAYER, 'fireball', 'hit') // +15 → 105xp → rank 2
    expect(award?.rank).toBe(2)
    expect(award?.rankedUp).toBe(true)
    expect(award?.pointsGranted).toBe(1)
    expect(award?.unspentPoints).toBe(1)
  })

  it('preserves other metadata keys when persisting (replace-bag discipline)', () => {
    const { service, addItem, inventories } = makeWorld()
    addItem(makeItem('tome_fireball', 'inst-1', {
      enhancementLevel: 5,
      tomeState: createFreshTomeState('fireball'),
    }))
    service.awardTomeXp(PLAYER, 'fireball', 'cast')
    const metadata = inventories.get(PLAYER)!.items[0]!.metadata!
    expect(metadata.enhancementLevel).toBe(5)
    expect((metadata.tomeState as TomeInstanceState).xp).toBe(TOME_CAST_XP)
  })

  it('returns null without a held tome or for ungated skills', () => {
    const { service } = makeWorld()
    expect(service.awardTomeXp(PLAYER, 'fireball', 'cast')).toBeNull()
    expect(service.awardTomeXp(PLAYER, 'shield-bash', 'cast')).toBeNull()
  })

  it('revocation preserves progress: drop the tome, lose access, keep rank/xp', () => {
    const { service, addItem, inventories } = makeWorld()
    const progressed: TomeInstanceState = {
      skillId: 'fireball', rank: 7, xp: 640, unspentPoints: 2, upgrades: { damage: 3 },
    }
    const item = addItem(makeItem('tome_fireball', 'inst-1', { tomeState: progressed }))
    expect(service.validateCast(PLAYER, 'fireball').ok).toBe(true)

    // Tome leaves the inventory (drop/trade/trunk): access gone.
    inventories.get(PLAYER)!.items = inventories.get(PLAYER)!.items.filter((i) => i.instanceId !== 'inst-1')
    expect(service.validateCast(PLAYER, 'fireball')).toEqual({ ok: false, reason: 'Tome missing' })
    expect(service.awardTomeXp(PLAYER, 'fireball', 'hit')).toBeNull()

    // Same instance back: progress intact, XP continues from 640.
    inventories.get(PLAYER)!.items.push(item)
    const award = service.awardTomeXp(PLAYER, 'fireball', 'hit')
    expect(award?.rank).toBe(7)
    expect(award?.xp).toBe(640 + TOME_HIT_XP)
    const stored = item.metadata?.tomeState as TomeInstanceState
    expect(stored.upgrades).toEqual({ damage: 3 })
    expect(stored.unspentPoints).toBe(2)
  })
})

describe('upgradeTome', () => {
  const richState: TomeInstanceState = {
    skillId: 'fireball', rank: 3, xp: 210, unspentPoints: 2, upgrades: {},
  }

  it('spends a point and persists the purchase', () => {
    const { service, addItem, inventories } = makeWorld()
    addItem(makeItem('tome_fireball', 'inst-1', { tomeState: richState }))
    const result = service.upgradeTome(PLAYER, 'inst-1', 'damage')
    expect(result.ok).toBe(true)
    expect(result.state?.upgrades).toEqual({ damage: 1 })
    expect(result.state?.unspentPoints).toBe(1)
    const stored = inventories.get(PLAYER)!.items[0]!.metadata?.tomeState as TomeInstanceState
    expect(stored.upgrades).toEqual({ damage: 1 })
  })

  it('refuses without unspent points and mutates nothing', () => {
    const { service, addItem } = makeWorld()
    const broke: TomeInstanceState = { ...richState, unspentPoints: 0 }
    const item = addItem(makeItem('tome_fireball', 'inst-1', { tomeState: broke }))
    expect(service.upgradeTome(PLAYER, 'inst-1', 'damage'))
      .toEqual({ ok: false, reason: 'No unspent tome points.' })
    expect((item.metadata?.tomeState as TomeInstanceState).upgrades).toEqual({})
  })

  it('refuses below the node rank gate', () => {
    const { service, addItem } = makeWorld()
    const rankOne: TomeInstanceState = { ...createFreshTomeState('fireball'), unspentPoints: 1 }
    addItem(makeItem('tome_fireball', 'inst-1', { tomeState: rankOne }))
    // 'cooldown' unlocks at tome rank 2.
    expect(service.upgradeTome(PLAYER, 'inst-1', 'cooldown'))
      .toEqual({ ok: false, reason: 'Requires tome rank 2.' })
  })

  it('refuses past the node maximum', () => {
    const { service, addItem } = makeWorld()
    const maxed: TomeInstanceState = { ...richState, upgrades: { damage: 10 } }
    addItem(makeItem('tome_fireball', 'inst-1', { tomeState: maxed }))
    expect(service.upgradeTome(PLAYER, 'inst-1', 'damage'))
      .toEqual({ ok: false, reason: 'Upgrade maxed.' })
  })

  it('refuses unknown axes, non-tomes, and instances the caller does not own', () => {
    const { service, addItem } = makeWorld()
    addItem(makeItem('tome_fireball', 'inst-1', { tomeState: richState }))
    addItem(makeItem('bandage', 'inst-2'), PLAYER)
    expect(service.upgradeTome(PLAYER, 'inst-1', 'speed')).toEqual({ ok: false, reason: 'Unknown upgrade.' })
    expect(service.upgradeTome(PLAYER, 'inst-2', 'damage')).toEqual({ ok: false, reason: 'Not a spell tome.' })
    expect(service.upgradeTome(PLAYER, 'inst-missing', 'damage')).toEqual({ ok: false, reason: 'Item not found.' })
    // Another player's instance id resolves in THEIR inventory only.
    expect(service.upgradeTome('player-2', 'inst-1', 'damage')).toEqual({ ok: false, reason: 'Item not found.' })
  })
})

describe('prepareCreditMetadata (minting)', () => {
  it('mints fresh tome state for tome drops', () => {
    const { service } = makeWorld()
    const minted = service.prepareCreditMetadata('tome_fireball', undefined)
    expect(minted?.tomeState?.skillId).toBe('fireball')
    expect(minted?.tomeState?.rank).toBe(1)
    expect(typeof minted?.tomeState?.tomeSeed).toBe('number')
  })

  it('rolls a weapon appearance for weapon drops', () => {
    const { service } = makeWorld()
    const minted = service.prepareCreditMetadata('weapon_shortsword', undefined)
    const appearance = minted?.weaponAppearance
    expect(appearance).toBeDefined()
    expect(Number.isInteger(appearance!.skinSeed)).toBe(true)
    expect(appearance!.skinSeed).toBeGreaterThanOrEqual(0)
    expect(appearance!.wear).toBeGreaterThanOrEqual(0)
    expect(appearance!.wear).toBeLessThanOrEqual(1)
    expect(['standard', 'etched', 'gilded', 'void_prismatic']).toContain(appearance!.finishTier)
  })

  it('leaves plain items on the plain path (unchanged reference)', () => {
    const { service } = makeWorld()
    expect(service.prepareCreditMetadata('bandage', undefined)).toBeUndefined()
    const empty = {}
    expect(service.prepareCreditMetadata('bandage', empty)).toBe(empty)
  })

  it('never overwrites a deliberate roll', () => {
    const { service } = makeWorld()
    const tomeIn: TomeInstanceState = { skillId: 'fireball', rank: 5, xp: 410, unspentPoints: 1, upgrades: { aoe: 2 } }
    expect(service.prepareCreditMetadata('tome_fireball', { tomeState: tomeIn })?.tomeState).toEqual(tomeIn)
    const skinIn = { skinSeed: 9, wear: 0.2, finishTier: 'gilded' as const }
    expect(service.prepareCreditMetadata('weapon_shortsword', { weaponAppearance: skinIn })?.weaponAppearance).toEqual(skinIn)
  })

  it('preserves caller metadata keys while minting', () => {
    const { service } = makeWorld()
    const minted = service.prepareCreditMetadata('tome_fireball', { enhancementLevel: 3 })
    expect(minted?.enhancementLevel).toBe(3)
    expect(minted?.tomeState?.skillId).toBe('fireball')
  })

  it('mints deterministically for a sunk-seed RNG', () => {
    const a = makeWorld().service.prepareCreditMetadata('weapon_shortsword', undefined)
    const b = makeWorld().service.prepareCreditMetadata('weapon_shortsword', undefined)
    expect(a?.weaponAppearance).toEqual(b?.weaponAppearance)
  })
})
