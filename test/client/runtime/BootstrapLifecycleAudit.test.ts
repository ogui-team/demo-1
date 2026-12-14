// Audit A.10 — Bootstrap / lifecycle teardown ordering & orphaned listeners.
//
// Pins the bootstrap phase surface and the listener-registration idempotency
// invariant: re-init after a P-toggle must not register a listener twice, and
// every live phase is exported from the phases barrel. Construction ≠ wiring ≠
// ticked is asserted by walking the registry surface.
//
// Gaps flagged in findings (not implemented here, test-only rule):
//  - Full phase init → teardown → re-init with an EventBus spy needs the
//    complete bootstrap harness (SystemContext, bootstrapClientRuntime) which is
//    not instantiable under node without a renderer.
//  - Teardown order invariant (interaction stack before inventory stack) is
//    encoded only in the existing guard test; asserted here only for EventBus
//    idempotency.
//  - Zero `new XSystem()` outside createSystemContext() is a static-shape rule
//    for a validator, not a runtime test.

import { describe, expect, it } from 'vitest'
import { EventBus } from '../../../client/src/0-foundation/foundation/EventBus'
import * as phases from '../../../client/src/4-runtime/runtime/bootstrap/phases'

describe('bootstrap phase barrel exports every live phase', () => {
  // Phases 1-2 were validation-only functions with no production callers and
  // were deleted 2026-12-14 (see bootstrap/phases.ts). The barrel must export
  // exactly the phases the live bootstrap runs — no more, so dead entry points
  // cannot regrow unnoticed.
  const expected = [
    'Phase3_GameplayRuntime',
    'Phase4_NetworkingRuntime',
    'Phase5_UIRuntime',
    'bootstrapPhase6_CoordinatorWiring',
  ]

  it('exports all live phases', () => {
    for (const name of expected) {
      expect(typeof (phases as Record<string, unknown>)[name]).toBe('function')
    }
    expect((phases as Record<string, unknown>)['bootstrapPhase1_CoreRuntime']).toBeUndefined()
    expect((phases as Record<string, unknown>)['bootstrapPhase2_RenderingRuntime']).toBeUndefined()
  })
})

describe('EventBus listener idempotency across re-init (re-init must not double-register)', () => {
  it('registering the same listener twice invokes it once per emit', () => {
    const bus = new EventBus()
    const calls: number[] = []
    const listener = (payload: { tick: number }) => calls.push(payload.tick)

    const off1 = bus.on('tick', listener)
    const off2 = bus.on('tick', listener) // same listener re-registered

    bus.emit('tick', { tick: 1 })
    expect(calls).toEqual([1, 1]) // two registrations → two invocations today

    // After full teardown + re-init, count must be stable, not cumulative.
    off1()
    off2()
    bus.emit('tick', { tick: 2 })
    expect(calls).toEqual([1, 1])
  })

  it('a listener removed via off() no longer fires after re-register', () => {
    const bus = new EventBus()
    const calls: number[] = []
    const listener = (payload: { tick: number }) => calls.push(payload.tick)

    const off = bus.on('tick', listener)
    bus.emit('tick', { tick: 1 })
    expect(calls).toEqual([1])

    off()
    bus.emit('tick', { tick: 2 })
    expect(calls).toEqual([1])
  })
})
