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

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EditorSelectionStore } from '../../../../client/src/4-runtime/ui/docking/EditorSelectionStore'
import { TopActionBar } from '../../../../client/src/4-runtime/ui/docking/TopActionBar'

describe('TopActionBar PIE exit controls', () => {
  let policy: 'discard' | 'keep'
  let onToggleEditorPlay: ReturnType<typeof vi.fn>
  let setPlayExitPolicy: ReturnType<typeof vi.fn>
  let onImportFile: ReturnType<typeof vi.fn>
  let bar: TopActionBar

  beforeEach(() => {
    document.body.innerHTML = ''
    policy = 'discard'
    onToggleEditorPlay = vi.fn()
    onImportFile = vi.fn()
    setPlayExitPolicy = vi.fn((next: 'discard' | 'keep') => {
      policy = next
    })

    bar = new TopActionBar({
      selectionStore: new EditorSelectionStore(),
      onSelectTool: vi.fn(),
      getGameModes: () => [{ id: 'freeplay', label: 'Freeplay' }],
      getCurrentGameMode: () => 'freeplay',
      onGameModeChange: vi.fn(),
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      onSetGizmoMode: vi.fn(),
      onToggleGizmoOrientation: vi.fn(),
      onToggleGizmoSnap: vi.fn(),
      onSetGridSnap: vi.fn(),
      onSetAngleSnap: vi.fn(),
      onSetScaleSnap: vi.fn(),
      getGizmoState: () => ({
        mode: 'translate',
        orientation: 'world',
        snapEnabled: false,
        translateSnap: 0,
        rotateSnap: 0,
        scaleSnap: 0,
      }),
      onBuildWorld: vi.fn(),
      onSave: vi.fn(),
      onLoad: vi.fn(),
      onNewLevel: vi.fn(),
      onExport: vi.fn(),
      onImport: vi.fn(),
      onImportFile: onImportFile as never,
      onToggleWallDraftingMode: vi.fn(),
      onGetEditorMode: () => 'OBJECT_SELECT',
      onClearDraft: vi.fn(),
      onCommitDraftRoom: vi.fn(),
      onToggleEditorPlay: onToggleEditorPlay as never,
      getPlayExitPolicy: () => policy,
      setPlayExitPolicy: setPlayExitPolicy as never,
    })
  })

  it('exposes discard as the default and routes both visible stop actions', () => {
    bar.setPlayControlsVisible(true)
    const discardButton = document.querySelector<HTMLButtonElement>('[data-play-action="discard"]')
    const keepButton = document.querySelector<HTMLButtonElement>('[data-play-action="keep"]')

    // The label states the policy that will actually run, in the same mixed-case
    // style as the rest of the suite — `Stop · Discard changes` under the default
    // `discard` policy, not `Stop & Discard`. Asserting the full label (not a
    // loose fragment) so a button that lost its label cannot pass.
    expect(discardButton?.textContent).toBe('Stop · Discard changes')
    expect(keepButton?.textContent).toBe('Stop & Keep Simulation Changes')

    discardButton?.click()
    expect(setPlayExitPolicy).toHaveBeenLastCalledWith('discard')
    expect(onToggleEditorPlay).toHaveBeenCalledTimes(1)

    keepButton?.click()
    expect(setPlayExitPolicy).toHaveBeenLastCalledWith('keep')
    expect(onToggleEditorPlay).toHaveBeenCalledTimes(2)
  })

  it('accepts level JSON files dropped on the toolbar', () => {
    const file = new File(['{}'], 'dropped-level.json', { type: 'application/json' });
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', {
      value: {
        items: [{ kind: 'file' }],
        files: [file],
        dropEffect: 'none',
      },
    });
    bar.getElement().dispatchEvent(drop);
    expect(onImportFile).toHaveBeenCalledWith(file);
  })

  it('hides play controls outside PIE and reflects the keep policy', () => {
    const host = document.querySelector<HTMLElement>('[data-ui-interactive="true"][style*="position: fixed"]')
    bar.setPlayControlsVisible(false)
    expect(host?.style.display).toBe('none')

    policy = 'keep'
    bar.setPlayControlsVisible(true)
    const keepButton = document.querySelector<HTMLButtonElement>('[data-play-action="keep"]')
    expect(host?.style.display).toBe('flex')
    expect(keepButton?.getAttribute('aria-pressed')).toBe('true')
  })
})
