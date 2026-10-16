import { describe, expect, it } from 'vitest'

import {
  BuildModifier,
  EvolutionNode,
  resolveEvolutionGraph,
  resolveSkillDefinition,
  SKILL_DEFINITIONS,
  type ResolvedSkill,
  type SkillDefinition,
  type SkillProgress,
} from '../../../packages/shared-contracts/src/gameplay/skillBuild'
import { resolveBuild } from '@engine/2-systems/gameplay/systems/progression'
import { SkillProgression } from '@engine/2-systems/gameplay/systems/progression'

const fireballDef: SkillDefinition = {
  id: 'fireball' as any,
  tags: ['fire'],
  base: { castTimeMs: 1500, manaCost: 25, cooldownMs: 1200, damage: 60, range: 40 },
  delivery: { type: 'projectile', projectileSpeed: 22, projectileRadius: 0.6, projectileCount: 1 },
  maxLevel: 140,
}

const fireballGraph: readonly EvolutionNode[] = [
  {
    id: 'fb_rapid' as any,
    skillId: 'fireball' as any,
    requiredSkillLevel: 20,
    requiredMastery: 0,
    prerequisites: [],
    exclusiveGroup: 'fb_tier1',
    modifierIds: ['rapid-fire'],
  },
  {
    id: 'fb_homing' as any,
    skillId: 'fireball' as any,
    requiredSkillLevel: 20,
    requiredMastery: 0,
    prerequisites: [],
    exclusiveGroup: 'fb_tier1',
    modifierIds: ['homing'],
  },
  {
    id: 'fb_explosive' as any,
    skillId: 'fireball' as any,
    requiredSkillLevel: 20,
    requiredMastery: 0,
    prerequisites: [],
    exclusiveGroup: 'fb_tier1',
    modifierIds: ['explosive-fireball'],
  },
  {
    id: 'fb_multicast' as any,
    skillId: 'fireball' as any,
    requiredSkillLevel: 50,
    requiredMastery: 25,
    prerequisites: ['fb_rapid' as any],
    exclusiveGroup: 'fb_tier2',
    modifierIds: ['multicast'],
  },
]

function progress(overrides: Partial<SkillProgress> = {}): SkillProgress {
  return {
    skillId: 'fireball' as any,
    level: 1,
    experience: 0,
    mastery: 0,
    allocatedPoints: 0,
    unlockedEvolutionIds: [],
    selectedModifierIds: [],
    ...overrides,
  }
}

describe('SkillBuildResolver', () => {
  it('resolves a base fireball at level 1', () => {
    const { skill, error } = resolveBuild(fireballDef, progress(), fireballGraph)
    expect(error).toBeNull()
    expect(skill.castTimeMs).toBe(1500)
    expect(skill.damage).toBe(60)
    expect(skill.projectileCount).toBe(1)
    expect(skill.behaviorIds).toEqual([])
  })

  it('scales damage with level', () => {
    const lvl1 = resolveBuild(fireballDef, progress({ level: 1 }), fireballGraph).skill.damage
    const lvl100 = resolveBuild(fireballDef, progress({ level: 100 }), fireballGraph).skill.damage
    expect(lvl100).toBeGreaterThan(lvl1)
  })

  it('reduces cast time toward zero at high level', () => {
    const lvl1 = resolveBuild(fireballDef, progress({ level: 1 }), fireballGraph).skill.castTimeMs
    const lvl140 = resolveBuild(fireballDef, progress({ level: 140 }), fireballGraph).skill.castTimeMs
    expect(lvl140).toBeLessThan(lvl1)
    expect(lvl140).toBeGreaterThanOrEqual(50) // sanity floor
  })

  it('applies multicast modifier to increase projectile count', () => {
    const base = resolveBuild(fireballDef, progress(), fireballGraph).skill.projectileCount
    const withMod = resolveBuild(
      fireballDef,
      progress({ selectedModifierIds: ['multicast' as any], unlockedEvolutionIds: ['fb_multicast' as any] }),
      fireballGraph,
    ).skill.projectileCount
    expect(withMod).toBeGreaterThan(base)
  })

  it('rejects selection from a locked node', () => {
    const { error } = resolveBuild(
      fireballDef,
      progress({ selectedModifierIds: ['multicast' as any] }), // not unlocked
      fireballGraph,
    )
    expect(error).not.toBeNull()
  })

  it('rejects two selections from one exclusive group', () => {
    const { error } = resolveBuild(
      fireballDef,
      progress({
        selectedModifierIds: ['rapid-fire' as any, 'homing' as any],
        unlockedEvolutionIds: ['fb_rapid' as any, 'fb_homing' as any],
      }),
      fireballGraph,
    )
    expect(error).toContain('Exclusive group')
  })

  it('resolves an evolution graph for fireball', () => {
    const graph = resolveEvolutionGraph('fireball' as any)
    expect(graph).not.toBeNull()
    expect(graph!.nodes.length).toBeGreaterThan(0)
  })

  it('fireball definition exists in SKILL_DEFINITIONS', () => {
    const def = resolveSkillDefinition('fireball' as any)
    expect(def).not.toBeNull()
    expect(def!.base.damage).toBe(60)
  })

  it('BuildModifier type is importable from shared contracts', () => {
    const mod: BuildModifier = { type: 'cast-while-moving' }
    expect(mod.type).toBe('cast-while-moving')
  })
})

describe('SkillProgression', () => {
  it('creates progress for a new skill on first access', () => {
    const sp = new SkillProgression()
    const p = sp.getOrCreate('fireball' as any)
    expect(p.level).toBe(1)
    expect(p.allocatedPoints).toBe(0)
  })

  it('awards XP and levels up, granting skill points', () => {
    const sp = new SkillProgression({ pointsPerLevel: 1 })
    const result = sp.addExperience('fireball' as any, 250) // level 3 (1 + floor(250/100))
    expect(result.newLevel).toBe(3)
    const p = sp.get('fireball' as any)!
    expect(p.level).toBe(3)
    expect(p.allocatedPoints).toBe(2) // 2 levels * 1 point
  })

  it('unlocks a node when level and mastery are sufficient', () => {
    const sp = new SkillProgression()
    sp.addExperience('fireball' as any, 2000) // level 21, mastery 210
    const err = sp.unlockNode(
      'fireball' as any,
      'fb_rapid' as any,
      fireballGraph as any,
    )
    expect(err).toBeNull()
    const p = sp.get('fireball' as any)!
    expect(p.unlockedEvolutionIds).toContain('fb_rapid' as any)
  })

  it('refuses to unlock a node below required skill level', () => {
    const sp = new SkillProgression()
    sp.addExperience('fireball' as any, 500) // level 6
    const err = sp.unlockNode(
      'fireball' as any,
      'fb_rapid' as any,
      fireballGraph as any,
    )
    expect(err).toContain('skill level')
  })

  it('selects a modifier and spends a point', () => {
    const sp = new SkillProgression()
    sp.addExperience('fireball' as any, 200) // level 3, 2 points
    const err = sp.selectModifier('fireball' as any, 'cast-while-moving' as any)
    expect(err).toBeNull()
    const p = sp.get('fireball' as any)!
    expect(p.selectedModifierIds).toContain('cast-while-moving' as any)
    expect(p.allocatedPoints).toBe(1)
  })

  it('refuses to select without points', () => {
    const sp = new SkillProgression()
    const err = sp.selectModifier('fireball' as any, 'cast-while-moving' as any)
    expect(err).toContain('points')
  })

  it('deselecting refunds a point', () => {
    const sp = new SkillProgression({ pointsPerLevel: 1 })
    sp.addExperience('fireball' as any, 200) // 2 points
    sp.selectModifier('fireball' as any, 'cast-while-moving' as any) // 1 left
    sp.deselectModifier('fireball' as any, 'cast-while-moving' as any)
    const p = sp.get('fireball' as any)!
    expect(p.allocatedPoints).toBe(2)
    expect(p.selectedModifierIds).toEqual([])
  })

  it('respec clears selections and refunds all points', () => {
    const sp = new SkillProgression({ pointsPerLevel: 1 })
    sp.addExperience('fireball' as any, 500) // level 6, 5 points
    sp.selectModifier('fireball' as any, 'cast-while-moving' as any)
    sp.respec('fireball' as any)
    const p = sp.get('fireball' as any)!
    expect(p.allocatedPoints).toBe(5)
    expect(p.selectedModifierIds).toEqual([])
    expect(p.unlockedEvolutionIds).toEqual([])
  })

  it('export/import round-trips progress', () => {
    const sp = new SkillProgression()
    sp.addExperience('fireball' as any, 2000)
    sp.unlockNode('fireball' as any, 'fb_rapid' as any, fireballGraph as any)
    const exported = sp.export()
    const sp2 = new SkillProgression()
    sp2.import(exported)
    const p2 = sp2.get('fireball' as any)!
    expect(p2.level).toBe(21)
    expect(p2.unlockedEvolutionIds).toContain('fb_rapid' as any)
  })
})
