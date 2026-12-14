import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { SkillId } from '@shared/contracts'
import {
  applyServerSkillProgress,
  getSkillProgression,
} from '@engine/2-systems/gameplay/systems/progression/SkillXPSystem'
import { getProgression } from '@engine/2-systems/gameplay/systems/progression/skillDebug'

/**
 * Guard for the 2026-12-14 "dead skill bridge" finding.
 *
 * Every one of these mechanisms was complete on its own: the server granted
 * XP, the client had a listener, the UI had a tree. What failed was the wiring
 * between them — a dropped event field, a listener with no start call site,
 * and TWO SkillProgression singletons. Behavioural unit tests on either store
 * stay green no matter which one the live route reads, so the wiring itself
 * has to be asserted. Source scans below assert their region is non-empty so a
 * rename cannot turn them into vacuous passes.
 */

const ROOT = resolve(__dirname, '../../..')
const read = (relative: string) => readFileSync(resolve(ROOT, relative), 'utf8')

const MULTIPLAYER_CLIENT = 'client/src/3-network/network/MultiplayerClient.ts'
const COORDINATOR = 'client/src/4-runtime/runtime/coordinators/MultiplayerRuntimeCoordinator.ts'
const BOOTSTRAP = 'client/src/4-runtime/runtime/bootstrapClientRuntime.ts'
const PLAY_CONTROLLER = 'client/src/4-runtime/runtime/foundation/PlayController.ts'

function extract(source: string, re: RegExp, label: string): string {
  const match = source.match(re)
  expect(match, `${label} must match a real region`).not.toBeNull()
  const region = match![0]
  expect(region.length, `${label} must not be an empty match`).toBeGreaterThan(8)
  return region
}

describe('skill bridge — one progression store', () => {
  it('the debug store and the gameplay store are the SAME instance', () => {
    // Before the fix these were two `new SkillProgression()` objects: the
    // panel and console wrote one, PlayController and the server bridge read
    // the other. This assertion is the whole point of the guard.
    expect(getProgression()).toBe(getSkillProgression())
  })

  it('a malformed or absent server delta is ignored without touching progress', () => {
    const id = 'bridge_guard_invalid' as SkillId
    const before = getSkillProgression().get(id)
    expect(applyServerSkillProgress(null)).toBe(false)
    expect(applyServerSkillProgress(undefined)).toBe(false)
    expect(applyServerSkillProgress({ skillId: '' })).toBe(false)
    expect(getSkillProgression().get(id)).toBe(before)
  })

  it('a server delta seeds and overwrites the gameplay store', () => {
    const id = 'bridge_guard_alpha' as SkillId
    expect(applyServerSkillProgress({ skillId: id, newLevel: 7, newPoints: 4, newXp: 650 })).toBe(true)
    const progress = getSkillProgression().get(id)
    expect(progress).toBeDefined()
    expect(progress!.level).toBe(7)
    expect(progress!.allocatedPoints).toBe(4)
    expect(progress!.experience).toBe(650)
  })

  it('redelivery of the same delta is idempotent', () => {
    const id = 'bridge_guard_beta' as SkillId
    const delta = { skillId: id, newLevel: 3, newPoints: 2, newXp: 250 }
    applyServerSkillProgress(delta)
    const first = getSkillProgression().get(id)
    applyServerSkillProgress(delta)
    expect(getSkillProgression().get(id)).toEqual(first)
  })

  it('a partial delta keeps fields the server did not name', () => {
    const id = 'bridge_guard_gamma' as SkillId
    applyServerSkillProgress({ skillId: id, newLevel: 5, newPoints: 1, newXp: 400 })
    applyServerSkillProgress({ skillId: id, newXp: 900 })
    const progress = getSkillProgression().get(id)!
    expect(progress.level).toBe(5)
    expect(progress.allocatedPoints).toBe(1)
    expect(progress.experience).toBe(900)
  })
})

describe('skill bridge — the fields and call sites on the live route', () => {
  it('MultiplayerClient declares and forwards skillProgress on ability_state_sync', () => {
    const source = read(MULTIPLAYER_CLIENT)
    const eventType = extract(source, /ability_state_sync:\s*\{[\s\S]*?\n  \};/, 'ability_state_sync event type')
    expect(eventType).toContain('skillProgress?:')

    // End at the NEXT case label, not the first `break` — the block opens with
    // a guard `break` that would otherwise truncate the region before the emit.
    const useAbility = extract(source, /case 'use_ability':[\s\S]*?(?=\n      case |\n      default:)/, 'use_ability emit block')
    expect(useAbility).toContain("this.emit('ability_state_sync'")
    expect(useAbility).toContain('skillProgress: event.skillProgress')
  })

  it('the live multiplayer coordinator applies the delta it receives', () => {
    const source = read(COORDINATOR)
    const handler = extract(source, /this\.onMpClient\('ability_state_sync'[\s\S]*?\n    \}\);/, 'ability_state_sync handler')
    expect(handler).toContain('applyServerSkillProgress(payload.skillProgress)')
  })

  it('the bootstrap actually starts the listener', () => {
    // A listener nobody starts is indistinguishable from no listener at all.
    const source = read(BOOTSTRAP)
    expect(source).toContain('startSkillXPSystem()')
  })

  it('the cast trigger seeds level-1 progress instead of bailing on absence', () => {
    const source = read(PLAY_CONTROLLER)
    expect(source).toContain('getSkillProgression().getOrCreate(skillId)')
  })
})
