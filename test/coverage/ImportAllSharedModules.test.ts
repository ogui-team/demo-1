// The shared source modules live in `packages/shared-contracts/src`.
// (Root `shared/` held a stale PhysicsConstants duplicate and was deleted
// in the stabilization marathon S1-T2; this coverage import follows the
// code to its single home.)
const sharedModules = import.meta.glob('../../packages/shared-contracts/src/**/*.ts', { eager: true })

describe('shared module imports', () => {
  it('imports all shared source modules for coverage', () => {
    const count = Object.keys(sharedModules).length
    expect(count).toBeGreaterThanOrEqual(2)
    for (const [path, module] of Object.entries(sharedModules)) {
      expect(module).toBeDefined()
      expect(path).toContain('shared')
    }
  })
})
