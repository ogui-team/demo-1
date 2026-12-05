import { beforeEach, describe, expect, it, vi } from 'vitest'

// PARTIAL mock, via `importOriginal` — not a closed factory.
//
// This used to enumerate ten exports by hand. That is a maintenance trap with a
// live failure mode: anything the module under test pulls in that the list
// forgot is simply ABSENT from the module namespace, and Vite fails the whole
// suite with `No "EventBus" export is defined on the "@engine/core/public-api"
// mock` — pointing at a mock, not at the code that broke. It failed here four
// times over for the same reason, in four different suites.
//
// `importOriginal` spreads the real module first, so the overrides below remain
// explicit and anything unlisted stays real. Which is the point of mocking:
// control the collaborators you mean to control, not reconstruct the module.
vi.mock('@engine/core/public-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/core/public-api')>()
  return {
    ...actual,
    getSystem: vi.fn(() => null),
    getSystemStateSnapshot: vi.fn((id: string) => ({ snapshotId: id })),
    listSystems: vi.fn(() => []),
    markSystemError: vi.fn(),
    registerSystem: vi.fn(),
    bindSystemContext: vi.fn(),
    createNetworkFacade: vi.fn(() => ({})),
    createReplicationFacade: vi.fn(() => ({})),
    createSystemAccessProxy: vi.fn(() => ({})),
  }
})

vi.mock('../../../../client/src/4-runtime/diagnostics/debug/SystemValidator', () => ({
  validateEngineRuntime: vi.fn((deps: any) => ({ status: 'ok', checked: Object.keys(deps) })),
}))

vi.mock('../../../../client/src/4-runtime/audit/RuntimeCapabilityAudit', () => ({
  runRuntimeCapabilityAuditHook: vi.fn(),
}))

describe('CorridorOrchestrator', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  it('creates an audit aligned manifest and applies overrides', async () => {
    const { createAuditAlignedManifest } = await import('../../../../client/src/4-runtime/runtime/foundation/CorridorOrchestrator')

    const entries = createAuditAlignedManifest({
      engine: {},
      entityManager: {},
    }, {
      engine: { enabled: true, order: 5 },
      entityManager: { enabled: false },
    })

    const engineEntry = entries.find((entry) => entry.id === 'engine')
    const entityEntry = entries.find((entry) => entry.id === 'entityManager')

    expect(engineEntry?.enabled).toBe(true)
    expect(engineEntry?.order).toBe(5)
    expect(entityEntry?.enabled).toBe(false)
    expect(entries).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'engine' })]))
    // The first dynamic import of the 4-runtime orchestrator pulls in a large
    // module graph; under the full parallel suite it exceeded the default 30 s.
  }, 120_000)

  it('orchestrates a manifest and records missing dependencies without strict mode', async () => {
    const { orchestrateCorridorManifest } = await import('../../../../client/src/4-runtime/runtime/foundation/CorridorOrchestrator')
    const publicApi = await import('@engine/core/public-api')
    const mockedGetSystem = vi.mocked(publicApi.getSystem)
    const mockedListSystems = vi.mocked(publicApi.listSystems)
    const mockedRegisterSystem = vi.mocked(publicApi.registerSystem)

    mockedGetSystem.mockImplementation((name: string) => (name === 'dependencyA' ? {} : null))
    mockedListSystems.mockReturnValue([])

    const manifest = [
      {
        id: 'testSystem',
        system: { init: vi.fn() },
        order: 1,
        dependencies: ['dependencyA', 'dependencyB'],
      },
    ]

    const result = orchestrateCorridorManifest({
      manifest,
      contextDeps: {
        eventBus: {} as never,
        entityManager: null,
        networkManager: null,
        networkSyncSystem: null,
        replicationSystem: null,
        multiplayerClient: null,
        resourceManager: null,
        resolveSystem: mockedGetSystem,
      },
      systemContext: {} as never,
      strictDependencies: false,
    })

    expect(mockedRegisterSystem).toHaveBeenCalledWith('testSystem', manifest[0].system, expect.any(Object))
    expect(result.missingDependencies).toEqual({ testSystem: ['dependencyB'] })
    expect(result.failedIds).toEqual([])
    expect(result.skippedIds).toEqual([])
    expect(result.registrySnapshots).toEqual({ testSystem: { snapshotId: 'testSystem' } })
  })

  it('fails strict dependency validation and skips init for missing dependencies', async () => {
    const { orchestrateCorridorManifest } = await import('../../../../client/src/4-runtime/runtime/foundation/CorridorOrchestrator')
    const publicApi = await import('@engine/core/public-api')
    const mockedGetSystem = vi.mocked(publicApi.getSystem)
    const mockedListSystems = vi.mocked(publicApi.listSystems)
    const mockedMarkSystemError = vi.mocked(publicApi.markSystemError)

    mockedGetSystem.mockReturnValue(null)
    mockedListSystems.mockReturnValue([])

    const manifest = [
      {
        id: 'strictSystem',
        system: { init: vi.fn() },
        order: 1,
        dependencies: ['absentDependency'],
      },
    ]

    const result = orchestrateCorridorManifest({
      manifest,
      contextDeps: {
        eventBus: {} as never,
        entityManager: null,
        networkManager: null,
        networkSyncSystem: null,
        replicationSystem: null,
        multiplayerClient: null,
        resourceManager: null,
        resolveSystem: mockedGetSystem,
      },
      systemContext: {} as never,
      strictDependencies: true,
    })

    expect(result.failedIds).toContain('strictSystem')
    expect(mockedMarkSystemError).toHaveBeenCalled()
    expect(result.skippedIds).toEqual([])
  })

  it('runs engine audit placeholder and runtime hook correctly', async () => {
    const { runEngineAuditPlaceholder } = await import('../../../../client/src/4-runtime/runtime/foundation/CorridorOrchestrator')
    const mockedRunRuntimeCapabilityAuditHook = vi.mocked((await import('../../../../client/src/4-runtime/audit/RuntimeCapabilityAudit')).runRuntimeCapabilityAuditHook)
    const consoleInfo = vi.spyOn(console, 'info').mockImplementation(() => undefined)

    runEngineAuditPlaceholder({ enableRuntimeHook: true })
    expect(mockedRunRuntimeCapabilityAuditHook).toHaveBeenCalled()

    runEngineAuditPlaceholder({ command: 'custom', reportPath: 'customPath' })
    expect(consoleInfo).toHaveBeenCalledWith(
      '[CorridorOrchestrator] Audit placeholder: run "custom" and inspect "customPath" for the latest capability snapshot.',
    )
  })
})
