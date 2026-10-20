// @vitest-environment happy-dom

﻿/**
 * Eagerly import every client source module, for coverage.
 *
 * THE PATH MOVED
 * -------------
 * This globbed the old engine directory and asserted its results contained it.
 * That directory does not exist any more — the client was split into numbered
 * layers:
 *
 *   client/src/0-foundation   engine-agnostic utilities, the global proxy
 *   client/src/1-kernel        Entity, Transform, EventBus, SystemRegistry, …
 *   client/src/2-systems       gameplay, render, camera, interaction, physics
 *   client/src/3-network       MultiplayerClient, NetworkSyncSystem, transports
 *   client/src/4-runtime       bootstrap, coordinators, UI, editor, diagnostics
 *
 * A glob is a FILESYSTEM pattern, not a module specifier, so no Vite alias
 * could rescue it. It matched nothing, returned an empty object, and the test
 * failed as "expected 0 to be greater than 200" — a coverage gate that had been
 * measuring nothing since the restructure, without ever saying so.
 *
 * TWO THINGS THIS FILE MUST NOT DO AGAIN
 * ---------------------------------------
 * 1. No backticks inside this comment. A documentation backtick that closes a
 *    literal early is a parse error in the very next line, and the caret lands
 *    on the backtick rather than on the unterminated string. There is a guard
 *    test for exactly this class in the repo, and it exists because this happened.
 * 2. No variable in a glob call. Vite's import-glob plugin rewrites these at
 *    parse time and accepts ONLY string literals — "Invalid glob import syntax:
 *    Could only use literals". Each glob below is therefore written out by hand,
 *    even though it repeats.
 *
 * Why the count assertion is weaker than the one it replaced: the layers do not
 * sum to a stable number, because files keep moving between them. Pinning a
 * total would make this fail on every refactor for no benefit. What is worth
 * pinning is that each layer actually loads and yields modules — which is
 * precisely what silently broke.
 */

const layerModules = {
  ...import.meta.glob('../../client/src/0-foundation/**/*.ts', { eager: true }),
  ...import.meta.glob('../../client/src/1-kernel/**/*.ts', { eager: true }),
  ...import.meta.glob('../../client/src/2-systems/**/*.ts', { eager: true }),
  ...import.meta.glob('../../client/src/3-network/**/*.ts', { eager: true }),
  ...import.meta.glob('../../client/src/4-runtime/**/*.ts', { eager: true }),
} as Record<string, unknown>

describe('client source module imports', () => {
  it('imports all client source modules for coverage', () => {
    const count = Object.keys(layerModules).length
    expect(count, 'no client layer matched — a glob path is stale again').toBeGreaterThan(200)

    for (const [path, module] of Object.entries(layerModules)) {
      expect(module, `${path} resolved to undefined`).toBeDefined()
    }
  })

  it('reaches every layer, not just one of them', () => {
    // The count above can be satisfied by a single large layer while four stay
    // empty, which is exactly how a renamed directory passes unnoticed. Each
    // layer is asserted on its own so the failure names the one that went dark.
    expect(Object.keys(import.meta.glob('../../client/src/0-foundation/**/*.ts', { eager: true })).length)
      .toBeGreaterThan(0)
    expect(Object.keys(import.meta.glob('../../client/src/1-kernel/**/*.ts', { eager: true })).length)
      .toBeGreaterThan(0)
    expect(Object.keys(import.meta.glob('../../client/src/2-systems/**/*.ts', { eager: true })).length)
      .toBeGreaterThan(0)
    expect(Object.keys(import.meta.glob('../../client/src/3-network/**/*.ts', { eager: true })).length)
      .toBeGreaterThan(0)
    expect(Object.keys(import.meta.glob('../../client/src/4-runtime/**/*.ts', { eager: true })).length)
      .toBeGreaterThan(0)
  })
})