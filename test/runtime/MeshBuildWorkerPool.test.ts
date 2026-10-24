import { describe, expect, it } from 'vitest'
import { MeshBuildWorkerPool } from '../../client/src/1-kernel/core/workers/MeshBuildWorkerPool'

describe('MeshBuildWorkerPool', () => {
  it('builds a transferable buffer sync', () => {
    const pool = new MeshBuildWorkerPool(2)
    const buf = pool.buildSync({ vertexCount: 4 })
    expect(buf.byteLength).toBe(4 * 3 * 4)
    pool.dispose()
  })

  it('builds a transferable buffer async via worker', async () => {
    const pool = new MeshBuildWorkerPool(2)
    const buf = await pool.build({ vertexCount: 4 })
    expect(buf.byteLength).toBe(4 * 3 * 4)
    pool.dispose()
  })
})
