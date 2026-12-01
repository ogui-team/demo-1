import { EngineDiagnostics } from '../../client/src/1-kernel/core/EngineDiagnostics'

describe('EngineDiagnostics', () => {
  it('computes diagnostics from renderer and entity manager', () => {
    const renderer = { info: { render: { calls: 12 } } } as any
    const entityManager = { getEntityCount: () => 7 } as any
    const diagnostics = new EngineDiagnostics(renderer, entityManager)

    // Draw calls are fed from the render path as a whole-frame accumulated
    // total; renderer.info is reset per render() pass and must not be read here.
    diagnostics.recordFrameDrawCalls(12)
    // Frame timing is fed from the render path too; the loop owns the number.
    diagnostics.recordFrameTiming(120, 8.3)
    diagnostics.update(0.6)
    const stats = diagnostics.getDiagnostics()

    expect(stats.fps).toBe(120)
    expect(stats.frameTimeMs).toBe(8.3)
    expect(stats.entityCount).toBe(7)
    expect(stats.drawCalls).toBe(12)
    expect(stats.activeSystems).toEqual(expect.any(Array))
  })

  // The bug this locks: fps used to be accumulated from the UPDATE delta, so it
  // read a constant ~60 while stepping and drifted by 1/timeScale under slow
  // motion. Feeding the update path must never move the counter — only
  // recordFrameTiming may.
  it('does not derive fps from the update delta', () => {
    const diagnostics = new EngineDiagnostics({} as any, { getEntityCount: () => 0 } as any)
    for (let i = 0; i < 120; i += 1) diagnostics.update(1 / 60)

    expect(diagnostics.getDiagnostics().fps).toBe(0)
    expect(diagnostics.getDiagnostics().frameTimeMs).toBe(0)
  })

  it('clamps invalid frame timing to zero', () => {
    const diagnostics = new EngineDiagnostics({} as any, { getEntityCount: () => 0 } as any)
    diagnostics.recordFrameTiming(Number.NaN, -5)
    diagnostics.update(0.016)

    expect(diagnostics.getDiagnostics().fps).toBe(0)
    expect(diagnostics.getDiagnostics().frameTimeMs).toBe(0)
  })
})