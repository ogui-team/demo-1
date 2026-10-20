// @vitest-environment happy-dom

﻿
// `client/src/engine/tests` moved to `client/src/4-runtime/tests`. A glob is a
// filesystem pattern, so the old prefix matched nothing rather than failing
// loudly — this gate was covering only the server half.
const modules: Record<string, unknown> = (import.meta as any).glob([
  '../../server/src/diagnostics/**/*.ts',
  '../../client/src/4-runtime/tests/**/*.ts',
], { eager: true })

describe('Import all diagnostics and engine test modules for coverage', () => {
  it('imports safe diagnostics and DOD test modules without throwing', () => {
    const keys = Object.keys(modules)
    expect(keys.length).toBeGreaterThanOrEqual(3)
    for (const [path, module] of Object.entries(modules)) {
      expect(module).toBeDefined()
      expect(path).toMatch(/\.(ts|tsx)$/)
    }
  })
})


