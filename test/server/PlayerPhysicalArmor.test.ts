import { describe, expect, it } from 'vitest'
import { FRONTIER_ARCHETYPE_IDS, FRONTIER_PHYSICAL_ARMOR } from '@shared/contracts'
import { applyPlayerArchetypeState, resetPlayerRuntimeState } from '../../server/src/session/playerSessionRuntime'

/**
 * The server producer for the per-class physical armour profile.
 *
 * `applyPlayerArchetypeState` is the ONE place that turns an archetype into a
 * player's runtime stats. The profile is set there, next to the scalar
 * `damageReduction`, so the split and the legacy fraction cannot describe
 * different characters — and `resetPlayerRuntimeState` calls it, so a respawn
 * re-applies it instead of leaving a stale profile behind.
 */
describe('player physical armour producer', () => {
  function makePlayer(frontierArchetypeId: string): any {
    return {
      archetypeId: null,
      equipment: [],
      frontierArchetypeId,
      allocation: undefined,
      physicalArmor: null,
    }
  }

  it('applies the archetype profile to every class', () => {
    for (const id of FRONTIER_ARCHETYPE_IDS) {
      const player = makePlayer(id)
      applyPlayerArchetypeState(player, null, [], id, undefined)
      expect(player.physicalArmor, id).toEqual(FRONTIER_PHYSICAL_ARMOR[id])
    }
  })

  it('re-applies the profile on respawn, replacing a stale one', () => {
    const player = makePlayer('vanguard')
    applyPlayerArchetypeState(player, null, [], 'vanguard', undefined)
    // A stale or tampered profile from an earlier life must not survive.
    player.physicalArmor = {
      flat: { blunt: 99, pierce: 99, slash: 99 },
      percent: { blunt: 0.9, pierce: 0.9, slash: 0.9 },
    }

    resetPlayerRuntimeState(player, { x: 0, y: 1, z: 0 })

    expect(player.physicalArmor).toEqual(FRONTIER_PHYSICAL_ARMOR.vanguard)
  })
})