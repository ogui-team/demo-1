
const networkModules = import.meta.glob('../../client/src/3-network/**/*.ts', { eager: true })

describe('network module imports', () => {
  it('imports all engine network modules for coverage', () => {
    const count = Object.keys(networkModules).length
    expect(count).toBeGreaterThanOrEqual(24)
    for (const [path, module] of Object.entries(networkModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('client/src/3-network/')
    }
  })

it('verifies key network exports exist', async () => {
    // The glob above was already right. These three imports were not: `3-network/`
    // holds only `network/` and `public-api.ts`, so the modules sit one level
    // deeper. Every target file existed all along.
    const { LocalNetworkTransport, WebSocketNetworkTransport } = await import('../../client/src/3-network/network/NetworkTransport')
    const { NetworkManager } = await import('../../client/src/3-network/network/NetworkManager')
    const { NetworkSyncSystem } = await import('../../client/src/3-network/network/NetworkSyncSystem')

    expect(typeof LocalNetworkTransport).toBe('function')
    expect(typeof WebSocketNetworkTransport).toBe('function')
    expect(typeof NetworkManager).toBe('function')
    expect(typeof NetworkSyncSystem).toBe('function')
  })
})


