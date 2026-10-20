// @vitest-environment happy-dom

﻿
// `client/src/engine/**` no longer exists — the client was split into the
// numbered layers 0-foundation, 1-kernel, 2-systems, 3-network and 4-runtime.
// A glob is a filesystem pattern, so no alias could redirect it: that one entry
// silently matched nothing and the client half of this coverage gate was
// measuring an empty set.
const modules: Record<string, unknown> = (import.meta as any).glob([
  '../../client/src/0-foundation/**/*.ts',
  '../../client/src/1-kernel/**/*.ts',
  '../../client/src/2-systems/**/*.ts',
  '../../client/src/3-network/**/*.ts',
  '../../client/src/4-runtime/**/*.ts',
  '../../server/src/**/*.ts',
  '../../shared/**/*.ts',
], { eager: true })

describe('source module import coverage', () => {
  it('eagerly loads all client, server, and shared source files', () => {
    const fileCount = Object.keys(modules).length
    expect(fileCount).toBeGreaterThan(100)
    for (const [path, module] of Object.entries(modules)) {
      expect(module).toBeDefined()
      expect(path).toMatch(/\.ts$/)
    }
  })
})


