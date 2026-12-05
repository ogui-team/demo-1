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

import { runDOD_HealthBufferTest } from '../../../../client/src/4-runtime/tests/DOD_HealthBufferTest'

describe('DOD Health Buffer Test helper', () => {
  it('executes without a transactional system', () => {
    const kernel = {
      createEntity: vi.fn(() => 1),
      entities: { getDenseIndex: vi.fn(() => 0) },
      healths: {
        setMaxHealth: vi.fn(),
        setHealth: vi.fn(),
        getHealth: vi.fn(() => 100),
        getMaxHealth: vi.fn(() => 100),
      },
      positions: {
        getReadBuffer: vi.fn(() => new Float32Array([0, 0, 0])),
        setWriteXYZ: vi.fn(),
        publish: vi.fn(),
      },
      commands: {
        enqueue: vi.fn(() => true),
        length: 1,
      },
    } as any

    expect(() => runDOD_HealthBufferTest(kernel)).not.toThrow()
    expect(kernel.createEntity).toHaveBeenCalled()
    expect(kernel.entities.getDenseIndex).toHaveBeenCalledWith(1)
  })

  it('executes with a transactional system and logs the result', () => {
    const kernel = {
      createEntity: vi.fn(() => 1),
      entities: { getDenseIndex: vi.fn(() => 0) },
      healths: {
        setMaxHealth: vi.fn(),
        setHealth: vi.fn(),
        getHealth: vi.fn(() => 100),
        getMaxHealth: vi.fn(() => 100),
      },
      positions: {
        getReadBuffer: vi.fn(() => new Float32Array([0, 0, 0])),
        setWriteXYZ: vi.fn(),
        publish: vi.fn(),
      },
      commands: {
        enqueue: vi.fn(() => true),
        length: 1,
      },
    } as any

    const transactional = {
      executeTransactionalTick: vi.fn(() => ({ stateHash: 0x1234 })),
    }

    expect(() => runDOD_HealthBufferTest(kernel, transactional)).not.toThrow()
    expect(transactional.executeTransactionalTick).toHaveBeenCalled()
  })
})
