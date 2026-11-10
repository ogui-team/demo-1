import { EngineDiagnostics } from '../../client/src/1-kernel/core/EngineDiagnostics'

describe('EngineDiagnostics', () => {
  it('computes diagnostics from renderer and entity manager', () => {
    const renderer = { info: { render: { calls: 12 } } } as any
    const entityManager = { getEntityCount: () => 7 } as any
    const diagnostics = new EngineDiagnostics(renderer, entityManager)

    // Draw calls are fed from the render path as a whole-frame accumulated
    // total; renderer.info is reset per render() pass and must not be read here.
    diagnostics.recordFrameDrawCalls(12)
    diagnostics.update(0.6)
    const stats = diagnostics.getDiagnostics()

    expect(stats.fps).toBeGreaterThanOrEqual(0)
    expect(stats.entityCount).toBe(7)
    expect(stats.drawCalls).toBe(12)
    expect(stats.activeSystems).toEqual(expect.any(Array))
  })
})
