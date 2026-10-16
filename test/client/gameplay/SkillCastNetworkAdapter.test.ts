import { describe, expect, it } from 'vitest'

import type {
  CastSkillIntent,
  EvolutionNode,
  ResolvedSkill,
  SkillDefinition,
  SkillId,
  SkillProgress,
} from '../../../packages/shared-contracts/src/gameplay/skillBuild'
import {
  resolveEvolutionGraph,
  resolveSkillDefinition,
  SKILL_DEFINITIONS,
} from '../../../packages/shared-contracts/src/gameplay/skillBuild'
import { castSkill, type SkillCastNetworkAdapterDeps } from '@engine/2-systems/gameplay/systems/progression'
import { resolveBuild } from '@engine/2-systems/gameplay/systems/progression'

function makeDef(overrides: Partial<SkillDefinition> = {}): SkillDefinition {
  return {
    id: 'fireball' as SkillId,
    tags: ['fire'],
    base: { castTimeMs: 1500, manaCost: 25, cooldownMs: 1200, damage: 60, range: 40 },
    delivery: { type: 'projectile', projectileSpeed: 22, projectileRadius: 0.6, projectileCount: 1 },
    progression: { maxLevel: 140, evolutionGraphId: 'fireball' },
    ...overrides,
  }
}

function makeProgress(overrides: Partial<SkillProgress> = {}): SkillProgress {
  return {
    skillId: 'fireball' as SkillId,
    level: 1,
    experience: 0,
    mastery: 0,
    allocatedPoints: 0,
    unlockedEvolutionIds: [],
    selectedModifierIds: [],
    ...overrides,
  }
}

function makeDeps(overrides: Partial<SkillCastNetworkAdapterDeps> = {}): SkillCastNetworkAdapterDeps {
  const def = makeDef()
  const prog = makeProgress()
  return {
    casterId: 'player_1',
    getSkillDefinition: () => def,
    getSkillProgress: () => prog,
    getEvolutionGraph: () => null,
    activateResolvedSkill: () => true,
    sendIntent: undefined,
    ...overrides,
  }
}

const origin = { x: 0, y: 1, z: 0 }
const direction = { x: 0, y: 0, z: 1 }
const intent: CastSkillIntent = { skillId: 'fireball' as SkillId }

const multicastGraph: readonly EvolutionNode[] = [
  {
    id: 'fb_multicast' as any,
    skillId: 'fireball' as any,
    requiredSkillLevel: 50,
    requiredMastery: 25,
    prerequisites: [],
    exclusiveGroup: 'fb_tier2',
    modifierIds: ['multicast' as any],
  },
]

describe('SkillCastNetworkAdapter', () => {
  it('successfully casts a resolved skill', () => {
    const deps = makeDeps()
    const outcome = castSkill(deps, intent, origin, direction)
    expect(outcome.locallyFired).toBe(true)
    expect(outcome.result.success).toBe(true)
  })

  it('rejects unknown skill', () => {
    const deps = makeDeps({
      getSkillDefinition: () => null,
    })
    const outcome = castSkill(deps, { ...intent, skillId: 'nope' as SkillId }, origin, direction)
    expect(outcome.locallyFired).toBe(false)
    expect(outcome.result.success).toBe(false)
    expect(outcome.result.reason).toContain('Unknown')
  })

  it('rejects when no progress exists', () => {
    const deps = makeDeps({
      getSkillProgress: () => undefined,
    })
    const outcome = castSkill(deps, intent, origin, direction)
    expect(outcome.locallyFired).toBe(false)
    expect(outcome.result.success).toBe(false)
  })

  it('rejects when local cast is refused', () => {
    const deps = makeDeps({
      activateResolvedSkill: () => false,
    })
    const outcome = castSkill(deps, intent, origin, direction)
    expect(outcome.locallyFired).toBe(false)
    expect(outcome.result.success).toBe(false)
    expect(outcome.result.reason).toContain('refused')
  })

  it('calls sendIntent when provided', () => {
    let sent: CastSkillIntent | null = null
    const deps = makeDeps({
      sendIntent: (i) => { sent = i },
    })
    castSkill(deps, intent, origin, direction)
    expect(sent).toEqual(intent)
  })

  it('applies multicast modifier to increase projectile count', () => {
    const deps = makeDeps({
      getSkillProgress: () =>
        makeProgress({
          level: 50,
          mastery: 25,
          allocatedPoints: 1,
          selectedModifierIds: ['multicast' as any],
          unlockedEvolutionIds: ['fb_multicast' as any],
        }),
      getEvolutionGraph: () => ({
        nodes: multicastGraph,
        milestones: [],
      }),
    })
    const { skill, error } = resolveBuild(makeDef(), deps.getSkillProgress('fireball' as any)!, multicastGraph)
    expect(error).toBeNull()
    expect(skill.projectileCount).toBeGreaterThan(1)
  })

  it('shared contracts exports resolveEvolutionGraph and resolveSkillDefinition', () => {
    const graph = resolveEvolutionGraph('fireball' as any)
    expect(graph).not.toBeNull()
    const def = resolveSkillDefinition('fireball' as any)
    expect(def).not.toBeNull()
    expect(def!.base.damage).toBe(60)
  })

  it('SKILL_DEFINITIONS contains fireball, storm, shadow-clone', () => {
    const ids = SKILL_DEFINITIONS.map((d) => d.id)
    expect(ids).toContain('fireball' as any)
    expect(ids).toContain('storm' as any)
    expect(ids).toContain('shadow-clone' as any)
  })
})
