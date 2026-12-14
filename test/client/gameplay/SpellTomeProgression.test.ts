/**
 * SpellTomeProgression bridge + cast-path integration.
 *
 * The behaviours under test are the possession model itself:
 *   - tome held + requirements met → skill castable, tome upgrades bent into
 *     the resolved numbers that reach execution;
 *   - tome removed or stats dropped → locked with a human reason, cast
 *     refused before execution;
 *   - the same tome instance back in the bag → rank/xp/upgrades intact
 *     (access was revoked, progress was not);
 *   - legacy tomes without stored state read as fresh rank-1 books.
 */
import { afterEach, describe, expect, it } from 'vitest'

import {
  SpellTomeProgression,
  castSkill,
  type TomeInventoryItemView,
} from '@engine/2-systems/gameplay/systems/progression'
import {
  resolveSkillDefinition,
  type CastSkillIntent,
  type SkillId,
  type SkillProgress,
  type TomeInstanceState,
  type TomePlayerSnapshot,
} from '../../../packages/shared-contracts/src/index'

const live: SpellTomeProgression[] = []

afterEach(() => {
  for (const bridge of live) bridge.dispose()
  live.length = 0
})

function eligibleSnapshot(overrides: Partial<TomePlayerSnapshot> = {}): TomePlayerSnapshot {
  return {
    level: 5,
    allocation: { strength: 10, dexterity: 10, vitality: 10, energy: 20 },
    archetypeId: 'arcanist',
    ...overrides,
  }
}

function tomeState(overrides: Partial<TomeInstanceState> = {}): TomeInstanceState {
  return { skillId: 'fireball', rank: 1, xp: 0, unspentPoints: 0, upgrades: {}, ...overrides }
}

function heldTome(instanceId: string, state?: TomeInstanceState): TomeInventoryItemView {
  return {
    itemId: 'tome_fireball',
    instanceId,
    metadata: state ? { tomeState: state } : undefined,
  }
}

function makeBridge(items: TomeInventoryItemView[], snapshot: TomePlayerSnapshot) {
  const world = { items, snapshot }
  const bridge = new SpellTomeProgression({
    getInventoryItems: () => world.items,
    getPlayerSnapshot: () => world.snapshot,
  })
  live.push(bridge)
  bridge.sync()
  return { bridge, world }
}

const fireball = 'fireball' as SkillId

describe('SpellTomeProgression possession model', () => {
  it('unlocks the skill while its tome is held and requirements pass', () => {
    const { bridge } = makeBridge([heldTome('inst-1', tomeState())], eligibleSnapshot())
    expect(bridge.isUnlocked(fireball)).toBe(true)
    expect(bridge.blockedReason(fireball)).toBeNull()
    expect(bridge.getTomeState(fireball)?.skillId).toBe('fireball')
  })

  it('locks with a reason when the tome leaves the inventory, then restores progress on return', () => {
    const progressed = tomeState({ rank: 7, xp: 640, unspentPoints: 2, upgrades: { damage: 3 } })
    const { bridge, world } = makeBridge([heldTome('inst-1', progressed)], eligibleSnapshot())
    expect(bridge.isUnlocked(fireball)).toBe(true)

    // Tome dropped/traded away: access revoked immediately on sync.
    world.items = []
    bridge.sync()
    expect(bridge.isUnlocked(fireball)).toBe(false)
    expect(bridge.blockedReason(fireball)).toBe('Tome missing')
    expect(bridge.getTomeState(fireball)).toBeNull()

    // The same instance back in the bag: rank/xp/upgrades exactly as left.
    world.items = [heldTome('inst-1', progressed)]
    bridge.sync()
    expect(bridge.isUnlocked(fireball)).toBe(true)
    const restored = bridge.getTomeState(fireball)
    expect(restored?.rank).toBe(7)
    expect(restored?.xp).toBe(640)
    expect(restored?.unspentPoints).toBe(2)
    expect(restored?.upgrades).toEqual({ damage: 3 })
  })

  it('locks when a required attribute drops (respec / gear change)', () => {
    const { bridge, world } = makeBridge([heldTome('inst-1', tomeState())], eligibleSnapshot())
    expect(bridge.isUnlocked(fireball)).toBe(true)

    world.snapshot = eligibleSnapshot({ allocation: { strength: 10, dexterity: 10, vitality: 10, energy: 2 } })
    bridge.sync()
    expect(bridge.isUnlocked(fireball)).toBe(false)
    expect(bridge.blockedReason(fireball)).toBe('Requires 8 energy')

    // Stats restored → castable again, same book.
    world.snapshot = eligibleSnapshot()
    bridge.sync()
    expect(bridge.isUnlocked(fireball)).toBe(true)
  })

  it('reads a legacy tome without stored state as a fresh rank-1 book', () => {
    const { bridge } = makeBridge([heldTome('legacy-1')], eligibleSnapshot())
    expect(bridge.isUnlocked(fireball)).toBe(true)
    expect(bridge.getTomeState(fireball)).toEqual({
      skillId: 'fireball', rank: 1, xp: 0, unspentPoints: 0, upgrades: {},
    })
  })

  it('prefers the highest-ranked copy when two tomes teach the same skill', () => {
    const { bridge } = makeBridge(
      [heldTome('inst-low', tomeState({ rank: 2 })), heldTome('inst-high', tomeState({ rank: 9 }))],
      eligibleSnapshot(),
    )
    expect(bridge.getTomeState(fireball)?.rank).toBe(9)
    expect(bridge.inspect(fireball)?.instanceId).toBe('inst-high')
  })

  it('refuses a tome whose stored state names a different skill', () => {
    const mismatched = tomeState({ skillId: 'storm', rank: 5 })
    const { bridge } = makeBridge([heldTome('inst-1', mismatched)], eligibleSnapshot())
    expect(bridge.isUnlocked(fireball)).toBe(false)
    expect(bridge.blockedReason(fireball)).toBe('Wrong tome')
  })

  it('leaves ungated skills castable with no tome at all', () => {
    const { bridge } = makeBridge([], eligibleSnapshot())
    expect(bridge.isUnlocked('shield-bash' as SkillId)).toBe(true)
    expect(bridge.blockedReason('shield-bash' as SkillId)).toBeNull()
    expect(bridge.lockedReasonForItem('bandage')).toBeNull()
  })

  it('notifies eligibility changes once per transition, not per sync', () => {
    const { bridge, world } = makeBridge([], eligibleSnapshot())
    // The constructor+first sync already published the initial locked state.
    const changes: string[] = []
    const off = bridge.onEligibilityChanged((change) => changes.push(`${change.skillId}:${change.ok}`))

    bridge.sync() // unchanged inputs → no new emission
    expect(changes).toEqual([])

    world.items = [heldTome('inst-1', tomeState())]
    bridge.sync()
    expect(changes).toEqual(['fireball:true'])

    world.items = []
    bridge.sync()
    expect(changes).toEqual(['fireball:true', 'fireball:false'])

    off()
    world.items = [heldTome('inst-1', tomeState())]
    bridge.sync()
    expect(changes).toHaveLength(2)
  })

  it('exposes an inspect view with state, link and eligibility', () => {
    const { bridge } = makeBridge([heldTome('inst-9', tomeState({ rank: 3, xp: 210 }))], eligibleSnapshot())
    const view = bridge.inspect(fireball)
    expect(view?.tomeItemId).toBe('tome_fireball')
    expect(view?.instanceId).toBe('inst-9')
    expect(view?.state.rank).toBe(3)
    expect(view?.link.skillId).toBe(fireball)
    expect(view?.eligibility.ok).toBe(true)
    expect(view?.blockedReason).toBeNull()
  })
})

describe('cast path integration (adapter gate + bend)', () => {
  const progress: SkillProgress = {
    skillId: fireball,
    level: 1,
    experience: 0,
    mastery: 0,
    allocatedPoints: 0,
    unlockedEvolutionIds: [],
    selectedModifierIds: [],
  }
  const intent: CastSkillIntent = { skillId: fireball }
  const origin = { x: 0, y: 1, z: 0 }
  const direction = { x: 0, y: 0, z: 1 }

  function castDeps(bridge: SpellTomeProgression, activated: Array<{ damage: number; cooldownMs: number; manaCost: number }>) {
    return {
      casterId: 'player_1',
      getSkillDefinition: () => resolveSkillDefinition('fireball' as SkillId),
      getSkillProgress: () => progress,
      getEvolutionGraph: () => null,
      activateResolvedSkill: (_caster: string, skill: { damage: number; cooldownMs: number; manaCost: number }) => {
        activated.push(skill)
        return true
      },
      sendIntent: undefined,
      getTomeEligibility: (skillId: SkillId) => bridge.getEligibility(skillId),
      applyTomeModifiers: (skillId: SkillId, resolved: never) => bridge.applyToResolved(skillId, resolved),
    }
  }

  it('refuses the cast before execution when the tome is missing', () => {
    const { bridge } = makeBridge([], eligibleSnapshot())
    const activated: Array<{ damage: number; cooldownMs: number; manaCost: number }> = []
    const outcome = castSkill(castDeps(bridge, activated) as never, intent, origin, direction)
    expect(outcome.result.success).toBe(false)
    expect(outcome.result.reason).toBe('Tome missing')
    expect(outcome.locallyFired).toBe(false)
    expect(activated).toEqual([])
  })

  it('refuses the cast when the attribute requirement is unmet', () => {
    const { bridge } = makeBridge(
      [heldTome('inst-1', tomeState())],
      eligibleSnapshot({ allocation: { strength: 10, dexterity: 10, vitality: 10, energy: 0 } }),
    )
    const activated: Array<{ damage: number; cooldownMs: number; manaCost: number }> = []
    const outcome = castSkill(castDeps(bridge, activated) as never, intent, origin, direction)
    expect(outcome.result.success).toBe(false)
    expect(outcome.result.reason).toBe('Requires 8 energy')
    expect(activated).toEqual([])
  })

  it('bends the executed numbers by tome rank + upgrades', () => {
    const { bridge } = makeBridge(
      [heldTome('inst-1', tomeState({ rank: 11, upgrades: { damage: 5 } }))],
      eligibleSnapshot(),
    )
    const activated: Array<{ damage: number; cooldownMs: number; manaCost: number }> = []
    const outcome = castSkill(castDeps(bridge, activated) as never, intent, origin, direction)
    expect(outcome.result.success).toBe(true)
    expect(outcome.locallyFired).toBe(true)
    expect(activated).toHaveLength(1)
    // Level-1 build resolves to base (60 / 1200 / 25); tome rank 11 bends to
    // ×1.6 damage/×0.88 cooldown/×0.92 mana, damage upgrades ×1.4 more.
    expect(activated[0]!.damage).toBeCloseTo(134.4)
    expect(activated[0]!.cooldownMs).toBeCloseTo(1056)
    expect(activated[0]!.manaCost).toBeCloseTo(23)
  })

  it('casts at base numbers with a fresh tome (no silent buff)', () => {
    const { bridge } = makeBridge([heldTome('inst-1', tomeState())], eligibleSnapshot())
    const activated: Array<{ damage: number; cooldownMs: number; manaCost: number }> = []
    const outcome = castSkill(castDeps(bridge, activated) as never, intent, origin, direction)
    expect(outcome.result.success).toBe(true)
    expect(activated[0]!.damage).toBeCloseTo(60)
    expect(activated[0]!.cooldownMs).toBeCloseTo(1200)
  })
})
