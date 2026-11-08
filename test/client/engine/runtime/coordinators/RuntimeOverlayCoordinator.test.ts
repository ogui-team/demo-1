// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { describe, expect, it, vi } from 'vitest'
import { RuntimeOverlayCoordinator } from '../../../../../client/src/4-runtime/runtime/coordinators/RuntimeOverlayCoordinator'

describe('RuntimeOverlayCoordinator', () => {
  const makeCoordinator = () => {
    const config = {
      debugManager: {},
      engineController: { registerSystems: vi.fn(), is: vi.fn(() => false) },
      modeManager: null,
      mpClient: { getDebugStats: vi.fn(() => ({ ping: 0 })) },
      runtimeDiagnosticsCoordinator: {},
      liveCullingSystem: { getDiagnostics: vi.fn(() => ({})), isEnabled: vi.fn(() => false), setEnabled: vi.fn() },
      gameHUD: {},
      audioManager: {},
      gameModeManager: { on: vi.fn(), off: vi.fn() },
      engineGameModes: {},
      runtimeMetricsReporterRef: vi.fn(() => null),
      buildRuntimeIssueSnapshot: vi.fn(() => ({ issue: 'snapshot' })),
      physicsSystem: { getBodyIds: vi.fn(() => []) },
      getActiveRuntimePlayerId: vi.fn(() => null),
      syncLocalPlayerToAuthoritativeSpawn: vi.fn(),
      worldObjectAuthorityService: {},
      spawnSystem: {},
      inventorySystem: {},
      weaponSystem: {},
      undoRedoSystem: {},
      prefabSystem: {},
      saveLoadManager: null,
      replaySystem: {},
      editorMenu: null,
      syncEditorPrefabLibrary: vi.fn(),
      setLastEditorSnapshot: vi.fn(),
      search: '',
      serverHttpUrl: 'http://localhost',
      serverWsUrl: 'ws://localhost',
      launchActions: {
        startLocalFreeplay: vi.fn(),
        startEngineShowcase: vi.fn(),
        startScriptedLevel: vi.fn(),
        hostMultiplayer: vi.fn(),
        joinMultiplayer: vi.fn(),
      },
      createUiCompositionCoordinator: vi.fn(async () => ({
        setInGameMode: vi.fn(),
        attachInGameModePanelClient: vi.fn(),
        showServerBrowser: vi.fn(),
        reopenServerBrowserToList: vi.fn(),
        prewarmPersistedServerBrowser: vi.fn(),
        startRuntimeUi: vi.fn(),
      })),
      auxiliaryAssemblyRef: vi.fn(() => ({
        getAutoHealthChannelSync: vi.fn(),
        setAutoHealthChannelSync: vi.fn(),
        syncHealthChannels: vi.fn(),
        getStatusMovementDebugState: vi.fn(),
        setStatusMovementDebugConfig: vi.fn(),
        resetStatusMovementDebugConfig: vi.fn(),
      })),
      worldRuntime: {
        getHealthChannelHpSummary: vi.fn(),
        getHealthChannelShieldSummary: vi.fn(),
        getHealthChannelGasSummary: vi.fn(),
      },
    }
    return new RuntimeOverlayCoordinator(config as any)
  }

  it('builds runtime issue snapshots using config callback', () => {
    const coordinator = makeCoordinator()
    expect(coordinator.buildRuntimeIssueSnapshot()).toEqual({ issue: 'snapshot' })
  })

  it('routes UI actions through the UI composition coordinator', async () => {
    const coordinator = makeCoordinator()
    const ui = {
      setInGameMode: vi.fn(),
      attachInGameModePanelClient: vi.fn(),
      showServerBrowser: vi.fn(),
      reopenServerBrowserToList: vi.fn(),
      prewarmPersistedServerBrowser: vi.fn(),
      startRuntimeUi: vi.fn(),
    }

    ;(coordinator as any).ensureUiCompositionCoordinator = vi.fn(async () => ui)
    ;(coordinator as any).ensureScoreboard = vi.fn(async () => ({ hide: vi.fn() }))

    coordinator.setInGameMode('play')
    coordinator.attachInGameModePanelClient(true)
    coordinator.showServerBrowser()
    coordinator.reopenServerBrowserToList('list')
    coordinator.prewarmPersistedServerBrowser()
    await coordinator.startRuntimeUi()

    expect(ui.setInGameMode).toHaveBeenCalledWith('play')
    expect(ui.attachInGameModePanelClient).toHaveBeenCalledWith(true)
    expect(ui.showServerBrowser).toHaveBeenCalled()
    expect(ui.reopenServerBrowserToList).toHaveBeenCalledWith('list')
    expect(ui.prewarmPersistedServerBrowser).toHaveBeenCalled()
    expect(ui.startRuntimeUi).toHaveBeenCalledWith('', {
      ...(coordinator as any).config.launchActions,
      openEditor: expect.any(Function),
    })
  })

  describe('INIT-001: no automatic startup fullscreen', () => {
    it('never calls requestFullscreen when the runtime UI starts', async () => {
      const coordinator = makeCoordinator()
      ;(coordinator as any).ensureScoreboard = vi.fn(async () => ({ hide: vi.fn() }))
      ;(coordinator as any).ensureUiCompositionCoordinator = vi.fn(async () => ({
        startRuntimeUi: vi.fn(),
        show: vi.fn(),
      }))

      const requestFullscreen = vi.fn().mockResolvedValue(undefined)
      ;(document.documentElement as unknown as { requestFullscreen?: unknown }).requestFullscreen = requestFullscreen

      await coordinator.startRuntimeUi()
      // Let the withUiCompositionCoordinator microtask drain before asserting.
      await Promise.resolve()

      expect(requestFullscreen).not.toHaveBeenCalled()
    })
  })

  describe('phase-1 menu handoff: the runtime boot auto-show', () => {
    // The lazy boot auto-shows the runtime's own MainMenu so a direct game boot
    // still lands on the front end. But the phase-1 bootloader menu hands off
    // into this boot already hidden — for the editor entry, `openEditor()` has
    // finished seconds before this deferred show() fires, and forcing the
    // menu open then sat it OVER the editor with the whole screen in 'ui'
    // context (the player read it as "stuck behind a menu I cannot close").
    // The setter lives in bootloader.menu.ts (`__phase1MenuHandoff`), the
    // consumption site is `startRuntimeUi` below.
    const handoffKey = '__phase1MenuHandoff'

    const runStart = async () => {
      const coordinator = makeCoordinator()
      const ui = { startRuntimeUi: vi.fn(), show: vi.fn() }
      ;(coordinator as any).ensureScoreboard = vi.fn(async () => ({ hide: vi.fn() }))
      ;(coordinator as any).ensureUiCompositionCoordinator = vi.fn(async () => ui)
      await coordinator.startRuntimeUi()
      await Promise.resolve()
      await Promise.resolve()
      return { ui }
    }

    it('auto-shows the menu on a plain (non-handoff) boot', async () => {
      delete (window as any)[handoffKey]
      const { ui } = await runStart()
      expect(ui.show).toHaveBeenCalledTimes(1)
    })

    it('does not show the menu over a phase-1 handoff and consumes the flag', async () => {
      (window as any)[handoffKey] = true
      const { ui } = await runStart()
      expect(ui.show).not.toHaveBeenCalled()
      // Consumed, not left set: a stale flag must not suppress a later,
      // legitimate auto-show for the rest of the session.
      expect((window as any)[handoffKey]).toBeUndefined()
    })
  })

  describe('round phase banner', () => {
    // Fires the REAL handler that production registers on the game mode
    // manager, so these cases exercise `installRoundPhaseBanner` end to end
    // rather than a copy of its condition.
    const fireRoundPhase = (coordinator: ReturnType<typeof makeCoordinator>, payload: unknown) => {
      const gmm = (coordinator as any).config.gameModeManager as { on: ReturnType<typeof vi.fn> }
      ;(coordinator as any).installRoundPhaseBanner()
      const call = gmm.on.mock.calls.find((args: unknown[]) => args[0] === 'round_phase_changed')
      expect(call, 'round_phase_changed handler must be registered').toBeDefined()
      ;(call![1] as (p: unknown) => void)(payload)
      return (coordinator as any).roundPhaseBannerEl as HTMLDivElement
    }

    it('stays hidden when a persistent world starts its inert round', () => {
      const banner = fireRoundPhase(makeCoordinator(), {
        round: { persistent: true, phase: 'starting', roundNumber: 1 },
        previousPhase: 'waiting',
        nextPhase: 'starting',
      })
      // Hosting an Aurelia Frontier session must not flash "GAME START" at the
      // player: the server runs a round there only as lifecycle scaffolding.
      expect(banner.textContent).toBe('')
      expect(banner.style.opacity).toBe('0')
    })

    it('stays hidden when a persistent round reports its end', () => {
      const banner = fireRoundPhase(makeCoordinator(), {
        round: { persistent: true, phase: 'round_end', roundNumber: 1 },
        previousPhase: 'in_round',
        nextPhase: 'round_end',
      })
      expect(banner.textContent).toBe('')
      expect(banner.style.opacity).toBe('0')
    })

    it('announces GAME START for a real arena round', () => {
      const banner = fireRoundPhase(makeCoordinator(), {
        round: { phase: 'starting', roundNumber: 1 },
        previousPhase: 'waiting',
        nextPhase: 'starting',
      })
      expect(banner.textContent).toBe('GAME START')
      expect(banner.style.opacity).toBe('1')
    })

    it('announces ROUND OVER when a real arena round ends', () => {
      const banner = fireRoundPhase(makeCoordinator(), {
        round: { phase: 'round_end', roundNumber: 1 },
        previousPhase: 'in_round',
        nextPhase: 'round_end',
      })
      expect(banner.textContent).toBe('ROUND OVER')
      expect(banner.style.opacity).toBe('1')
    })
  })
})
