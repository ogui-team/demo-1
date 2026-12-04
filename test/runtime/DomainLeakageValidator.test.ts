import { describe, expect, it } from 'vitest'
import {
  collectDomainTokenMatches,
  compareToBaseline,
  countTokens,
// @ts-ignore -- the validator is plain ESM JavaScript with no declarations.
} from '../../scripts/validate-domain-leakage.mjs'

describe('validate-domain-leakage', () => {
  describe('token detection', () => {
    it('counts the PascalCase identifier form', () => {
      expect(countTokens("import { AureliaZoneRegistry } from './x';")).toBe(1)
    })

    it('matches the SCREAMING_CASE constant namespace', () => {
      // The load-bearing case a single-case guard would miss entirely: this is
      // what shared-contracts and the server read.
      expect(countTokens('AURELIA_SPAWN_ZONES')).toBe(1)
      expect(countTokens('AURELIA_STARTING_SPAWN')).toBe(1)
    })

    it('matches the lowercase id string and serialized field', () => {
      // `aurelia_frontier` is the mode + map id. `aureliaZoneId` is a
      // serialized spawner component field. Both are real coupling.
      expect(countTokens("const modes = ['aurelia_frontier'];")).toBe(1)
      expect(countTokens('const zoneId = typeof spawner.aureliaZoneId === "string";')).toBe(1)
    })

    it('counts comments, because the coupling markers live there', () => {
      // Almost all current debt IS explanatory comments. Ignoring comments
      // would leave the guard green while the markers stay in place.
      expect(countTokens(' * Aurelia Frontier spans 1024 m across.')).toBe(1)
      expect(countTokens('// see docs/AURELIA_MP_SPRINT_MARATHON.md')).toBe(1)
    })

    it('counts every occurrence on a line, not one per line', () => {
      expect(countTokens('AURELIA_WORLD_HALF AURELIA_SEA_LEVEL AURELIA_OCEAN_EDGE')).toBe(3)
    })

    it('matches any word STARTING with the token, so new names are caught', () => {
      // `Aurelia*` / `AURELIA_*` / `aurelia*` — the pattern is a PREFIX match,
      // which is what stops a future `AureliaZoneRegistryV2` or
      // `aurelia_terrain_v2` from walking past the guard.
      expect(countTokens('AURELIAX')).toBe(1)
      expect(countTokens('aureliaLike')).toBe(1)
      expect(countTokens('class AureliaFrontierMode {}')).toBe(1)
    })

    it('does not match a near-miss word', () => {
      // Euralia / Neuralia — the leading \b plus the literal prefix rules
      // these out, so unrelated engine code is not falsely frozen.
      expect(countTokens('// Euralia is not a token')).toBe(0)
      expect(countTokens('// Neuralia shares no boundary')).toBe(0)
      expect(countTokens("const modeId = 'forest_arena';")).toBe(0)
    })

    it('returns an empty match list for clean content', () => {
      expect(collectDomainTokenMatches('const mapId = "forest_arena";')).toEqual([])
    })
  })

  describe('ratchet semantics', () => {
    it('passes when current matches the baseline exactly', () => {
      const current = new Map([['client/src/4-runtime/ui/AureliaVendorHUD.ts', 12]])
      const result = compareToBaseline(current, { 'client/src/4-runtime/ui/AureliaVendorHUD.ts': 12 }, 12)

      expect(result.unapproved).toHaveLength(0)
      expect(result.grown).toHaveLength(0)
      expect(result.totalExceeded).toBe(false)
      expect(result.improved).toHaveLength(0)
    })

    it('fails when a NEW file carries tokens not in the baseline', () => {
      // This is the guard's main job: new leakage into a new file.
      const current = new Map([
        ['client/src/4-runtime/ui/AureliaVendorHUD.ts', 12],
        ['client/src/4-runtime/ui/BrandNewAureliaThing.ts', 3],
      ])
      const result = compareToBaseline(
        current,
        { 'client/src/4-runtime/ui/AureliaVendorHUD.ts': 12 },
        12,
      )

      expect(result.unapproved).toHaveLength(1)
      expect(result.unapproved[0]).toEqual(['client/src/4-runtime/ui/BrandNewAureliaThing.ts', 3])
      expect(result.totalExceeded).toBe(true)
    })

    it('fails when a known file grows past its own allowance', () => {
      const result = compareToBaseline(
        new Map([['client/src/2-systems/gameplay/systems/spawning/DummyEnemySystem.ts', 30]]),
        { 'client/src/2-systems/gameplay/systems/spawning/DummyEnemySystem.ts': 20 },
        20,
      )

      expect(result.grown).toHaveLength(1)
      expect(result.grown[0]).toMatchObject({ count: 30, allowed: 20 })
      expect(result.totalExceeded).toBe(true)
    })

    it('fails on total growth even when every per-file count is within budget', () => {
      // The ratchet also has a global ceiling, so debt cannot be moved between
      // files to hide a growth that the per-file rule misses.
      //
      // Both allowances are 10 and both counts are 10, so NOTHING here is a
      // per-file violation — the 20 > 15 ceiling is the only thing that can
      // catch it, which is exactly the case this test is named after. The
      // fixture used to read `{ 'b.ts': 5 }`, which put b.ts over its own
      // allowance and made `grown` non-empty: the assertion below was then
      // failing for the per-file rule, not for the global one it documents.
      const current = new Map([
        ['a.ts', 10],
        ['b.ts', 10],
      ])
      const result = compareToBaseline(current, { 'a.ts': 10, 'b.ts': 10 }, 15)

      expect(result.grown).toHaveLength(0)
      expect(result.totalExceeded).toBe(true)
      expect(result.currentTotal).toBe(20)
    })

    it('reports improvement and stays green when debt shrinks', () => {
      // Shrinking must NOT fail the build — that is the incentive to refactor.
      // It only prompts a ratchet-down.
      const result = compareToBaseline(
        new Map([['client/src/4-runtime/ui/AureliaVendorHUD.ts', 4]]),
        { 'client/src/4-runtime/ui/AureliaVendorHUD.ts': 12, 'client/src/4-runtime/gone.ts': 3 },
        15,
      )

      expect(result.unapproved).toHaveLength(0)
      expect(result.grown).toHaveLength(0)
      expect(result.totalExceeded).toBe(false)
      expect(result.improved).toHaveLength(2)
      expect(result.improved).toContainEqual({
        file: 'client/src/4-runtime/ui/AureliaVendorHUD.ts',
        allowed: 12,
        actual: 4,
      })
    })

    it('treats a deleted file as full improvement', () => {
      const result = compareToBaseline(new Map(), { 'client/src/4-runtime/gone.ts': 7 }, 7)

      expect(result.improved).toHaveLength(1)
      expect(result.improved[0]).toMatchObject({ allowed: 7, actual: 0 })
    })
  })
})