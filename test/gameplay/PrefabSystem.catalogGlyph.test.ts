import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { PrefabSystem } from '../../client/src/2-systems/gameplay/systems/spawning/PrefabSystem'

/**
 * The spawn library draws `catalogEntry.glyph` as TEXT in a canvas
 * (`renderThumbnail` → `ctx.fillText` at 35px), so a glyph is a user-visible
 * string, not decoration.
 *
 * The glyphs in `deriveCatalogGlyph` were UTF-8 bytes that had been decoded as
 * CP1252 and re-encoded, so a fern rendered as `ðŸŒ¿` - four garbage characters
 * where an icon belonged. The mapping was reversible and every glyph has been
 * restored to its real code point. This test reads what the CATALOG returns,
 * because that is the string the card actually draws.
 */

const mojibake = /[ÂÃÄÅâð][\u0080-\u00BF\u2013\u2014\u2018\u2019\u201C\u201D\u201A\u201E\u2020\u2021\u2022\u2026\u2030\u2039\u203A\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u2122\u02C6\u02DC\u20AC]/

function buildSystem(): PrefabSystem {
  return new PrefabSystem({
    scene: new THREE.Scene(),
    entityManager: {
      onEntityDestroyed: vi.fn(() => undefined),
      getEntity: vi.fn(() => undefined),
      getEntities: vi.fn(() => []),
      destroyEntity: vi.fn(() => true),
    } as never,
    stateManager: { set: vi.fn() } as never,
    objectFactory: {
      savePrefab: vi.fn(),
      spawn: vi.fn(),
      get: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      attachClient: vi.fn(),
    } as never,
    enableLogging: false,
  })
}

describe('prefab catalog glyphs', () => {
  let system: PrefabSystem

  beforeEach(() => {
    system = buildSystem()
    system.registerPrefab('vegetation_fern', { name: 'Fern', entityType: 'Prefab_Fern', tags: ['foliage'] })
    system.registerPrefab('prop_altar_stone', { name: 'Stone Altar', entityType: 'Prefab_Altar' })
    system.registerPrefab('crate_small', { name: 'Crate', entityType: 'Prefab_Crate' })
    system.registerPrefab('logic_gate', { name: 'Gate', entityType: 'Prefab_Gate' })
  })

  it('draws real icons rather than mojibake', () => {
    for (const entry of system.getSpawnCatalog()) {
      expect(entry.glyph, `${entry.id} has a mojibake glyph`).not.toMatch(mojibake)
      expect(entry.glyph).not.toContain('\uFFFD')
    }
  })

  it('gives each category its own icon', () => {
    const glyphOf = (id: string) => system.getSpawnCatalog().find((entry) => entry.id === id)?.glyph

    expect(glyphOf('vegetation_fern')).toBe('🌿')
    expect(glyphOf('prop_altar_stone')).toBe('⌂')
    // `Props` is the catch-all CATEGORY and has its own mark; `Logic` is one of
    // the categories with no glyph rule and falls through to the last line.
    expect(glyphOf('crate_small')).toBe('☘')
    expect(glyphOf('logic_gate')).toBe('◼')
    // Four categories, four different marks: a shared glyph is how the whole
    // library ends up looking like one folder.
    const glyphs = ['vegetation_fern', 'prop_altar_stone', 'crate_small', 'logic_gate'].map(glyphOf)
    expect(new Set(glyphs).size).toBe(4)
  })
})
