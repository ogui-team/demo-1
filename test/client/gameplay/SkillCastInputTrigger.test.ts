import { describe, expect, it, vi } from 'vitest'

import { SkillCastInputTrigger } from '@engine/2-systems/gameplay/systems/progression'
import type { EvolutionNodeId, ResolvedSkill, SkillId } from '@shared/contracts/gameplay/skillBuild'
import { resolveBuild } from '@engine/2-systems/gameplay/systems/progression'

function makeResolved(skillId: SkillId, damage: number): ResolvedSkill {
  return {
    skillId,
    revision: 0,
    deliveryType: 'projectile',
    castTimeMs: 1000,
    manaCost: 25,
    cooldownMs: 1200,
    damage,
    range: 40,
    projectileSpeed: 22,
    projectileRadius: 0.6,
    projectileCount: 1,
    areaRadius: 0,
    durationMs: 0,
    behaviorIds: [],
  }
}

describe('SkillCastInputTrigger', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('casts fireball when tome_fireball is active toolbar slot', () => {
    let activatedSkill: ResolvedSkill | null = null
    let activatedCasterId: string | null = null
    let sentIntent: { skillId: SkillId } | null = null
    const readActivatedSkill = (): ResolvedSkill | null => activatedSkill
    const readSentIntent = (): { skillId: SkillId } | null => sentIntent

    const trigger = new SkillCastInputTrigger({
      getCasterId: () => 'player_1',
      getSkillProgress: () => ({
        skillId: 'fireball' as SkillId,
        level: 1,
        experience: 0,
        mastery: 0,
        allocatedPoints: 0,
        unlockedEvolutionIds: [],
        selectedModifierIds: [],
      }),
      getSkillDefinition: () => ({
        id: 'fireball' as SkillId,
        tags: ['fire', 'projectile'],
        requiredTomeTag: 'tome_fireball',
        base: { castTimeMs: 1500, manaCost: 25, cooldownMs: 1200, damage: 60, range: 40 },
        delivery: { type: 'projectile', projectileSpeed: 22, projectileRadius: 0.6, projectileCount: 1 },
        maxLevel: 140,
      }),
      getEvolutionGraph: () => null,
      activateResolvedSkill: (casterId, resolved) => {
        activatedCasterId = casterId
        activatedSkill = resolved
        return true
      },
      sendIntent: (intent) => { sentIntent = intent },
      setMovementInputLock: () => {},
      onCastChannelStart: () => {},
      onCastChannelEnd: () => {},
      getActiveToolbarSlot: () => ({ itemId: 'tome_fireball' }),
      getOrigin: () => ({ x: 0, y: 1, z: 0 }),
      getDirection: () => ({ x: 0, y: 0, z: 1 }),
    })

    const result = trigger.tryCastFromPointer()
    vi.runAllTimers()

    expect(result).toBe(true)
    expect(activatedCasterId).toBe('player_1')
    expect(readActivatedSkill()?.skillId).toBe('fireball')
    expect(readActivatedSkill()?.damage).toBe(60)
    expect(readSentIntent()?.skillId).toBe('fireball')
  })

  it('does nothing when no tome in active slot', () => {
    let activated = false
    const trigger = new SkillCastInputTrigger({
      getCasterId: () => 'player_1',
      getSkillProgress: () => undefined,
      getSkillDefinition: () => null,
      getEvolutionGraph: () => null,
      activateResolvedSkill: () => { activated = true; return true },
      setMovementInputLock: () => {},
      onCastChannelStart: () => {},
      onCastChannelEnd: () => {},
      getActiveToolbarSlot: () => ({ itemId: 'shortsword' }),
      getOrigin: () => ({ x: 0, y: 1, z: 0 }),
      getDirection: () => ({ x: 0, y: 0, z: 1 }),
    })

    const result = trigger.tryCastFromPointer()

    expect(result).toBe(false)
    expect(activated).toBe(false)
  })

  it('does nothing when active slot is empty', () => {
    let activated = false
    const trigger = new SkillCastInputTrigger({
      getCasterId: () => 'player_1',
      getSkillProgress: () => undefined,
      getSkillDefinition: () => null,
      getEvolutionGraph: () => null,
      activateResolvedSkill: () => { activated = true; return true },
      setMovementInputLock: () => {},
      onCastChannelStart: () => {},
      onCastChannelEnd: () => {},
      getActiveToolbarSlot: () => null,
      getOrigin: () => ({ x: 0, y: 1, z: 0 }),
      getDirection: () => ({ x: 0, y: 0, z: 1 }),
    })

    const result = trigger.tryCastFromPointer()

    expect(result).toBe(false)
    expect(activated).toBe(false)
  })

  it('refuses cast when local ability system refuses', () => {
    let activated = false
    const trigger = new SkillCastInputTrigger({
      getCasterId: () => 'player_1',
      getSkillProgress: () => ({
        skillId: 'fireball' as SkillId,
        level: 1,
        experience: 0,
        mastery: 0,
        allocatedPoints: 0,
        unlockedEvolutionIds: [],
        selectedModifierIds: [],
      }),
      getSkillDefinition: () => ({
        id: 'fireball' as SkillId,
        tags: ['fire', 'projectile'],
        requiredTomeTag: 'tome_fireball',
        base: { castTimeMs: 1500, manaCost: 25, cooldownMs: 1200, damage: 60, range: 40 },
        delivery: { type: 'projectile', projectileSpeed: 22, projectileRadius: 0.6, projectileCount: 1 },
        maxLevel: 140,
      }),
      getEvolutionGraph: () => null,
      activateResolvedSkill: () => { activated = true; return false },
      setMovementInputLock: () => {},
      onCastChannelStart: () => {},
      onCastChannelEnd: () => {},
      getActiveToolbarSlot: () => ({ itemId: 'tome_fireball' }),
      getOrigin: () => ({ x: 0, y: 1, z: 0 }),
      getDirection: () => ({ x: 0, y: 0, z: 1 }),
    })

    const result = trigger.tryCastFromPointer()
    vi.runAllTimers()

    expect(result).toBe(true)
    expect(activated).toBe(true)
  })

  it('applies multicast modifier to increase projectile count', () => {
    let activatedSkill: ResolvedSkill | null = null
    const readActivatedSkill = (): ResolvedSkill | null => activatedSkill
    const trigger = new SkillCastInputTrigger({
      getCasterId: () => 'player_1',
      getSkillProgress: () => ({
        skillId: 'fireball' as SkillId,
        level: 50,
        experience: 2500,
        mastery: 50,
        allocatedPoints: 1,
        unlockedEvolutionIds: ['fb_multicast' as EvolutionNodeId],
        selectedModifierIds: ['multicast'],
      }),
      getSkillDefinition: () => ({
        id: 'fireball' as SkillId,
        tags: ['fire', 'projectile'],
        requiredTomeTag: 'tome_fireball',
        base: { castTimeMs: 1500, manaCost: 25, cooldownMs: 1200, damage: 60, range: 40 },
        delivery: { type: 'projectile', projectileSpeed: 22, projectileRadius: 0.6, projectileCount: 1 },
        maxLevel: 140,
      }),
      getEvolutionGraph: () => ({
        skillId: 'fireball' as SkillId,
        nodes: [
          {
            id: 'fb_multicast' as EvolutionNodeId,
            skillId: 'fireball' as SkillId,
            requiredSkillLevel: 50,
            requiredMastery: 25,
            prerequisites: [],
            exclusiveGroup: 'fb_tier2',
            modifierIds: ['multicast'],
          },
        ],
        milestones: [],
      }),
      activateResolvedSkill: (casterId, resolved) => {
        activatedSkill = resolved
        return true
      },
      setMovementInputLock: () => {},
      onCastChannelStart: () => {},
      onCastChannelEnd: () => {},
      getActiveToolbarSlot: () => ({ itemId: 'tome_fireball' }),
      getOrigin: () => ({ x: 0, y: 1, z: 0 }),
      getDirection: () => ({ x: 0, y: 0, z: 1 }),
    })

    const result = trigger.tryCastFromPointer()
    vi.runAllTimers()

    expect(result).toBe(true)
    expect(readActivatedSkill()?.projectileCount).toBeGreaterThan(1)
  })
})
