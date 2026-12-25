import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '../../../../..')
const read = (relative: string) => readFileSync(resolve(ROOT, relative), 'utf8')

const BOOTSTRAP = 'client/src/4-runtime/runtime/bootstrapClientRuntime.ts'

describe('AutosaveQueue production wiring guard', () => {
  it('reads the live bootstrap at all, so the scans below mean something', () => {
    const source = read(BOOTSTRAP)
    expect(source.length, 'bootstrapClientRuntime.ts read as empty').toBeGreaterThan(10000)
  })

  it('constructs an AutosaveQueue in production', () => {
    const source = read(BOOTSTRAP)
    expect(
      source,
      'new AutosaveQueue() has no production call site in bootstrapClientRuntime.ts',
    ).toContain('new AutosaveQueue(')
  })

  it('injects the autosave queue into LevelPersistenceService config', () => {
    const source = read(BOOTSTRAP)
    expect(
      source,
      'LevelPersistenceService is constructed without the autosave config field — scheduleAutosave() throws "Autosave queue is not wired" in production',
    ).toContain('autosave:')
  })

  it('passes an IndexedDb-backed default backend to the queue', () => {
    const source = read(BOOTSTRAP)
    expect(
      source,
      'AutosaveQueue constructed without createDefaultAutosaveBackend — memory-only fallback in production would not survive reloads',
    ).toContain('createDefaultAutosaveBackend')
  })

  it('registers levelPersistenceService.dispose on runtime teardown', () => {
    const source = read(BOOTSTRAP)
    expect(
      source,
      'levelPersistenceService.dispose() is not registered on runtimeTeardownRegistry — queued autosaves and the IndexedDB backend are not flushed/closed on teardown',
    ).toContain('runtimeTeardownRegistry.register(() => levelPersistenceService?.dispose())')
  })

  it('flushes autosave on gameModeEnded', () => {
    const source = read(BOOTSTRAP)
    expect(
      source,
      'gameModeEnded does not call levelPersistenceService.flushAutosave() — match-end dirty progress is lost',
    ).toContain('levelPersistenceService?.flushAutosave()')
  })

  it('enqueues autosave on INVENTORY_ITEM_USED', () => {
    const source = read(BOOTSTRAP)
    expect(
      source,
      'INVENTORY_ITEM_USED does not schedule an autosave',
    ).toContain("gameBus.on('INVENTORY_ITEM_USED',")
  })

  it('enqueues autosave on ITEM_DROPPED_FROM_INVENTORY', () => {
    const source = read(BOOTSTRAP)
    expect(
      source,
      'ITEM_DROPPED_FROM_INVENTORY does not schedule an autosave',
    ).toContain("gameBus.on('ITEM_DROPPED_FROM_INVENTORY',")
  })

  it('enqueues autosave on QUEST_STATE', () => {
    const source = read(BOOTSTRAP)
    expect(
      source,
      'QUEST_STATE does not schedule an autosave',
    ).toContain("gameBus.on('QUEST_STATE',")
  })

  it('enqueues autosave on scoreUpdated', () => {
    const source = read(BOOTSTRAP)
    expect(
      source,
      'scoreUpdated does not schedule an autosave',
    ).toContain("gameBus.on('scoreUpdated',")
  })

  it('registers all producer subscriptions on the teardown registry', () => {
    const source = read(BOOTSTRAP)
    expect(
      source,
      'progress-delta producer subscriptions are not registered on runtimeTeardownRegistry — they leak across teardown',
    ).toMatch(/runtimeTeardownRegistry\.register\(gameBus\.on\(['"]INVENTORY_ITEM_USED['"]/
    )
  })
})
