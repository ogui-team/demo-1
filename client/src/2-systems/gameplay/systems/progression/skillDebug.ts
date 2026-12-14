/**
 * skillDebug — per-console skill grant for testing the skill-evolution layer.
 *
 * Attached to `window.__skillDebug` so a developer can open the browser console
 * and run, e.g.:
 *
 *   __skillDebug.grantXP('fireball', 10000)   // level up fireball fast
 *   __skillDebug.unlockNode('fireball', 'fb_rapid')
 *   __skillDebug.selectModifier('fireball', 'cast-while-moving')
 *   __skillDebug.getProgress('fireball')
 *
 * Works offline (singleplayer) against the one client-side `SkillProgression`
 * owned by `SkillXPSystem`. Multiplayer progress is server-authoritative; this
 * debug layer only provides a local preview until a confirmed update arrives.
 */

import type { SkillProgression } from './SkillProgression'
import { getSkillProgression } from './SkillXPSystem'
import type { SkillId, EvolutionNodeId, SkillProgress } from '@shared/contracts';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

// ONE gameplay store. A second `new SkillProgression()` here made the debug
// console and SkillPanel observe a different world than PlayController and the
// server bridge — same key, two maps, no error. Debug grants are a local
// preview; server-confirmed progress overwrites it via SkillXPSystem.
const _progression = getSkillProgression()

export interface SkillDebugAPI {
  grantXP: (skillId: SkillId, xp: number) => SkillProgress | null
  unlockNode: (skillId: SkillId, nodeId: EvolutionNodeId) => string | null
  selectModifier: (skillId: SkillId, modifierId: string) => string | null
  deselectModifier: (skillId: SkillId, modifierId: string) => string | null
  respec: (skillId: SkillId) => void
  getProgress: (skillId: SkillId) => SkillProgress | null
  listSkills: () => SkillProgress[]
  setEvolutionGraph: (skillId: SkillId, nodes: unknown[]) => void
  getEvolutionGraph: (skillId: SkillId) => { readonly nodes: unknown[] } | null
  getProgression: () => SkillProgression
}

let _graphLookup: Map<SkillId, { readonly nodes: unknown[] }> = new Map()

/** Expose the raw progression for advanced inspection. */
export function getProgression(): SkillProgression {
  return _progression
}

/** Grant XP to a skill, triggering level-ups and skill-point awards. */
export function grantXP(skillId: SkillId, xp: number): SkillProgress | null {
  const result = _progression.addExperience(skillId, xp)
  const progress = _progression.get(skillId)
  if (!progress) return null
  getEngineLogger().debug('skillDebug', `${skillId}: +${xp} XP → level ${progress.level}, ${progress.allocatedPoints} points`)
  return progress
}

/** Unlock an evolution node on a skill. */
export function unlockNode(skillId: SkillId, nodeId: EvolutionNodeId): string | null {
  const graph = getEvolutionGraph(skillId)
  const nodes = graph?.nodes ?? []
  const err = _progression.unlockNode(skillId, nodeId, nodes as any)
  if (err) {
    getEngineLogger().debug('skillDebug', `${skillId}: unlock ${nodeId} refused — ${err}`)
    return err
  }
  getEngineLogger().debug('skillDebug', `${skillId}: unlocked ${nodeId}`)
  return null
}

/** Select a modifier on a skill (spends one skill point). */
export function selectModifier(skillId: SkillId, modifierId: string): string | null {
  const err = _progression.selectModifier(skillId, modifierId)
  if (err) {
    getEngineLogger().debug('skillDebug', `${skillId}: select ${modifierId} refused — ${err}`)
    return err
  }
  getEngineLogger().debug('skillDebug', `${skillId}: selected ${modifierId}`)
  return null
}

/** Deselect a modifier, refunding the point. */
export function deselectModifier(skillId: SkillId, modifierId: string): string | null {
  const err = _progression.deselectModifier(skillId, modifierId)
  if (err) {
    getEngineLogger().debug('skillDebug', `${skillId}: deselect ${modifierId} refused — ${err}`)
    return err
  }
  getEngineLogger().debug('skillDebug', `${skillId}: deselected ${modifierId}`)
  return null
}

/** Respec a skill: clear all selections and unlocks, refund all points. */
export function respec(skillId: SkillId): void {
  _progression.respec(skillId)
  getEngineLogger().debug('skillDebug', `${skillId}: respec complete`)
}

/** Get the current progress for a skill. */
export function getProgress(skillId: SkillId): SkillProgress | null {
  return _progression.get(skillId) ?? null
}

/** List all skills with their current progress. */
export function listSkills(): SkillProgress[] {
  return Array.from(_progression.all())
}

/** Set the evolution graph lookup for a skill (needed by unlockNode validation). */
export function setEvolutionGraph(skillId: SkillId, nodes: unknown[]): void {
  _graphLookup.set(skillId, { nodes })
}
/** Internal: used by unlockNode. Exposed on window.__skillDebug. */
export function getEvolutionGraph(skillId: SkillId): { readonly nodes: unknown[] } | null {
  return _graphLookup.get(skillId) ?? null
}

/** Install the debug API on window. Safe to call multiple times. */
export function installSkillDebug(): void {
  const win = window as unknown as { __skillDebug?: SkillDebugAPI }
  if (win.__skillDebug) return
  win.__skillDebug = {
    grantXP,
    unlockNode,
    selectModifier,
    deselectModifier,
    respec,
    getProgress,
    listSkills,
    setEvolutionGraph,
    getEvolutionGraph,
    getProgression,
  }
  getEngineLogger().debug('skillDebug', 'installed on window.__skillDebug')
}
