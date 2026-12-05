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

// Partial: the closed eight-getter literal this replaces did not cover
// `phase6CoordinatorWiring.ts:2`, which imports `markBootstrapComplete` from the
// public-api barrel.
vi.mock('../../../../../client/src/4-runtime/runtime/foundation/Engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../client/src/4-runtime/runtime/foundation/Engine')>()),
  getStateManagerInstance: vi.fn(),
  getEngineController: vi.fn(),
  getSystemContext: vi.fn(),
  getNetworkSyncSystem: vi.fn(),
  getEngineScene: vi.fn(),
  getEngineCamera: vi.fn(),
  getEngineRenderer: vi.fn(),
  getCullingSystem: vi.fn(),
}))

import * as Engine from '../../../../../client/src/4-runtime/runtime/foundation/Engine'
import {
  bootstrapPhase1_CoreRuntime,
  bootstrapPhase2_RenderingRuntime,
} from '../../../../../client/src/4-runtime/runtime/bootstrap/phases'
import type * as THREE from 'three'
import type { StateManager } from '../../../../../client/src/4-runtime/runtime/foundation/state/StateManager'
import type { EngineController, SystemContext } from '@engine/1-kernel/core/public-api'
import type { NetworkSyncSystem } from '@engine/3-network/network/NetworkSyncSystem'
import type { CullingSystem } from '@engine/2-systems/gameplay/systems/rendering/CullingSystem'

describe('bootstrap phases', () => {
  // Each stub is the narrow shape the phase reads, crossed at the boundary
  // through `unknown` so the production signatures stay authoritative.
  const fakeScene = { id: 'scene' } as unknown as THREE.Scene
  const fakeCamera = { id: 'camera' } as unknown as THREE.PerspectiveCamera
  const fakeRenderer = { id: 'renderer' } as unknown as THREE.WebGLRenderer
  const fakeCulling = { id: 'culling' } as unknown as CullingSystem
  const fakeStateManager = { name: 'stateManager' } as unknown as StateManager
  const fakeEngineController = { name: 'engineController' } as unknown as EngineController
  const fakeSystemContext = { name: 'systemContext' } as unknown as SystemContext
  const fakeNetworkSyncSystem = { name: 'networkSyncSystem' } as unknown as NetworkSyncSystem

  beforeEach(() => {
    vi.mocked(Engine.getStateManagerInstance).mockReturnValue(fakeStateManager)
    vi.mocked(Engine.getEngineController).mockReturnValue(fakeEngineController)
    vi.mocked(Engine.getSystemContext).mockReturnValue(fakeSystemContext)
    vi.mocked(Engine.getNetworkSyncSystem).mockReturnValue(fakeNetworkSyncSystem)
    vi.mocked(Engine.getEngineScene).mockReturnValue(fakeScene)
    vi.mocked(Engine.getEngineCamera).mockReturnValue(fakeCamera)
    vi.mocked(Engine.getEngineRenderer).mockReturnValue(fakeRenderer)
    vi.mocked(Engine.getCullingSystem).mockReturnValue(fakeCulling)
  })

  it('validates phase 1 core runtime context successfully', () => {
    const ctx = bootstrapPhase1_CoreRuntime()

    expect(ctx.stateManager).toBe(fakeStateManager)
    expect(ctx.engineController).toBe(fakeEngineController)
    expect(ctx.systemContext).toBe(fakeSystemContext)
    expect(ctx.listenerRegistry).toBeDefined()
  })

  it('throws when core runtime is missing the state manager', () => {
    vi.mocked(Engine.getStateManagerInstance).mockReturnValue(null)

    expect(() => bootstrapPhase1_CoreRuntime()).toThrow('[Phase 1] State manager not initialized - kernel may not be initialized')
  })

  it('validates phase 2 rendering runtime after phase 1 setup', () => {
    const ctx = bootstrapPhase1_CoreRuntime()

    expect(() => bootstrapPhase2_RenderingRuntime(ctx)).not.toThrow()
  })

  it('throws when rendering runtime scene is missing', () => {
    const ctx = bootstrapPhase1_CoreRuntime()
    vi.mocked(Engine.getEngineScene).mockReturnValue(null)

    expect(() => bootstrapPhase2_RenderingRuntime(ctx)).toThrow('[Phase 2] Engine scene not initialized')
  })

  // There is deliberately NO "runs all six phases in order" test here.
  //
  // One used to exist and called `executeBootstrapPhases()`, which has never been
  // exported — `bootstrap/phases.ts` is a 21-line re-export barrel and nothing
  // else. So the test asserted a function that does not exist, and its failure
  // named that phantom rather than any product code.
  //
  // The real orchestrator is `bootstrapRuntime` in bootstrapClientRuntime.ts, and
  // a test of IT is not worth writing — it fails the same "no theatre" standard
  // for concrete reasons:
  //   - the body is 2620 lines with NO injection point: its one parameter is
  //     `Record<string, unknown>` and is never read, so nothing can be injected;
  //   - it pulls ~40 getters off the Engine facade and feeds them into
  //     constructors as non-null assertions, so the mock would have to be the
  //     engine;
  //   - it calls `Engine.start()`, allocates a 512x512 navigation grid, requests
  //     Web Audio and writes ~20 window globals;
  //   - its `isRuntimeInitialized` latch has no reset, so one file gets one run.
  //
  // And the coverage would be worthless even if it ran: Phase 1 and Phase 2 are
  // NEVER called by that function. It runs 4 -> 3 -> 5 -> 6, inlining what is
  // left of 1 and 2 by hand. A test pinning "the order" would pin an order the
  // product does not have.
  //
  // The phases are tested individually instead, which is what the split is for:
  // 1 and 2 here, 3/4/5/6 in BootstrapPhaseContracts.test.ts.
})
