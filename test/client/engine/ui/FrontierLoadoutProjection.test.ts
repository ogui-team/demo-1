import { describe, expect, it } from 'vitest'
import { loadoutSignature } from '@engine/ui/AureliaFrontierRuntimeDirector'

/**
 * Which inventory changes may re-derive a WORN-loadout projection.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * Reported from play: drag one item to another slot in the inventory, and the
 * player's loadout changes. The chain was
 *
 *   move → `grid._notify()` → `syncGrantedAbilities()` → `abilitySystem.syncItemGrants()`
 *        → `ItemInstanceSystem`, documented as a FULL REBUILD keyed on what the GAS
 *          store currently has equipped
 *
 * and the GAS store is the second item model — one the grid and the server do not own
 * (see `docs/INVENTORY_AUTHORITY_PLAN.md`, Phase 3). So every bag rearrangement
 * re-derived the whole ability set from an authority the player never chose.
 *
 * `InventoryGridManager.moveInvariance.test.ts` proves the grid itself is innocent: a
 * move changes nothing but `gridX/gridY`. So the write had to come from a listener,
 * and the listener was `grid.onChange` with no filter at all — sitting directly above
 * a comment that says the GAS side is filtered precisely so it does NOT rebuild "on
 * every pickup, every gold change and every grid edit".
 *
 * MUTE OR FIX?
 * ------------
 * Muting is not the whole answer. `ItemInstanceSystem` must stop being the second
 * reader of "what am I wearing" — that is Phase 3, and it is not this file's job. What
 * this file owes is that a change which cannot alter a worn-loadout projection does
 * not trigger one, so the projection is only wrong when the loadout really changed.
 * Both halves are asserted below, because a filter that only ever fires would pass the
 * first test and leave the player with stale abilities.
 *
 * Exported for the same reason as every other tested seam here: the alternative was a
 * source check, and a source check cannot tell "fires on move" from "fires on equip".
 */

interface Row {
  instanceId: string
  itemId: string
  quantity: number
  equipped: boolean
  metadata?: unknown
}

function inventory(rows: Row[], overrides: Record<string, unknown> = {}) {
  return {
    equipment: { weapon: 'usr_gun' },
    equippedWeapon: 'usr_gun',
    equippedArmor: null,
    items: rows,
    ...overrides,
  }
}

const ROWS: Row[] = [
  { instanceId: 'usr_gun', itemId: 'weapon_pistol', quantity: 1, equipped: true },
  { instanceId: 'usr_tome', itemId: 'tome_fire_imp', quantity: 1, equipped: false },
  { instanceId: 'usr_stack', itemId: 'health_small', quantity: 4, equipped: false },
]

describe('loadoutSignature — a worn-loadout fingerprint', () => {
  it('does not change when an unworn item is merely moved', () => {
    // THE REPORTED BUG. `gridX/gridY` are absent from the signature entirely, so a
    // drag cannot invalidate it.
    const before = loadoutSignature(inventory(ROWS))
    const after = loadoutSignature(inventory(
      ROWS.map((row) => (row.instanceId === 'usr_tome' ? { ...row, gridX: 5, gridY: 2 } : row)),
    ))

    expect(after).toBe(before)
  })

  it('does not change when an unworn stack count changes', () => {
    // Collecting a fourth health potion is not a loadout change, and rebuilding the
    // ability map for it is the same waste with a longer fuse.
    const after = loadoutSignature(inventory(
      ROWS.map((row) => (row.instanceId === 'usr_stack' ? { ...row, quantity: 9 } : row)),
    ))

    expect(after).toBe(loadoutSignature(inventory(ROWS)))
  })

  it('changes when a DIFFERENT item becomes the worn one', () => {
    const after = loadoutSignature(inventory([
      { instanceId: 'usr_tome', itemId: 'tome_fire_imp', quantity: 1, equipped: true },
      ...ROWS.filter((row) => row.instanceId !== 'usr_tome'),
    ]))

    expect(after).not.toBe(loadoutSignature(inventory(ROWS)))
  })

  it('changes when the slot map changes', () => {
    // A swap that fires no re-derivation would leave the PREVIOUS owner's abilities
    // granted, so this direction must not be filtered away.
    const after = loadoutSignature(inventory(ROWS, {
      equipment: { weapon: 'usr_tome' },
      equippedWeapon: 'usr_tome',
    }))

    expect(after).not.toBe(loadoutSignature(inventory(ROWS)))
  })

  it('changes when a worn item\'s own stats change', () => {
    // The half a slot-map-only fingerprint would miss. A plus level, an affix or a
    // corrupt flag can change on the row while `equipment` stays identical, and a
    // projection keyed on the slot map alone would go silently stale — the same
    // defect as rebuilding on every keystroke, wearing a different hat.
    const after = loadoutSignature(inventory(
      ROWS.map((row) => (row.instanceId === 'usr_gun' ? { ...row, metadata: { enhancementLevel: 7 } } : row)),
    ))

    expect(after).not.toBe(loadoutSignature(inventory(ROWS)))
  })

  it('is stable across row order, so a re-ordering is not a change', () => {
    // The signature sorts the worn rows. Without that, the same loadout delivered in a
    // different order would read as changed and rebuild on every sync.
    const forward = loadoutSignature(inventory(ROWS))
    const reversed = loadoutSignature(inventory([...ROWS].reverse()))

    expect(reversed).toBe(forward)
  })

  it('treats a missing grid port as a distinct state rather than the empty one', () => {
    // `none` must not collide with a real inventory, or the first change after the
    // port appears would look like no change.
    expect(loadoutSignature(null)).toBe('none');
    expect(loadoutSignature(inventory(ROWS))).not.toBe('none')
  })

  it('survives a port that promises nothing', () => {
    // The director is handed a narrow grid port. A signature that demanded fields it
    // does not guarantee would be a type error at the call site, and a fingerprint
    // that threw would leave the projection never bound at all.
    expect(() => loadoutSignature({ items: [{ instanceId: 'a', itemId: 'b' }] })).not.toThrow()
    expect(loadoutSignature({ items: [{ instanceId: 'a', itemId: 'b' }] })).toContain('a')
  })
})