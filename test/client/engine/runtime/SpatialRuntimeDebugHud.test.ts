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

import { describe, expect, it } from 'vitest'
import { SpatialRuntimeDebugHud } from '../../../../client/src/4-runtime/runtime/SpatialRuntimeDebugHud'

describe('SpatialRuntimeDebugHud', () => {
  it('creates a HUD container and updates its contents', () => {
    const snapshot = {
      fps: 60,
      totalEntities: 3,
      visibleCells: 2,
      activeCells: 2,
      sleepingEntities: 1,
      dormantAiEntities: 0,
      renderedMeshes: 5,
      activeAiEntities: 1,
      visibleMeshes: 4,
      culledMeshes: 1,
      migrations: 0,
      cellAllocations: 1,
      loadedChunks: 0,
      activePathJobs: 0,
      streamingQueueSize: 0,
      eventQueueSize: 0,
      asyncJobs: 0,
      activeEncounters: 0,
      simulationTickMs: 2.5,
      renderTickMs: 1.2,
    }

    const hud = new SpatialRuntimeDebugHud({ readSnapshot: () => snapshot, updateIntervalMs: 100 })
    hud.setEnabled(true)
    hud.update(0.2)

    const container = document.getElementById('spatial-runtime-debug-hud')
    expect(container).not.toBeNull()
    expect(container?.innerHTML).toContain('FPS:')
    expect(container?.innerHTML).toContain('Render Tick: 1.20 ms')

    hud.setEnabled(false)
    expect(container?.style.display).toBe('none')

    hud.dispose()
    expect(document.getElementById('spatial-runtime-debug-hud')).toBeNull()
  })
})
