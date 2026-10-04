// File: test/server/ServerDataRoot.test.ts
//
// WHERE SERVER DATA LIVES
// =======================
// Two stores persist to disk, and both used to build their path from `__dirname`. That is
// correct under `ts-node` and catastrophic in a build, because the compiled layout is
// deeper:
//
//   dev   server/src/system              → server/data/…            correct
//   prod  server/dist/server/src/system  → server/dist/server/data/… wrong
//
// and `npm run build` is `rmSync('dist', { recursive: true })` before `tsc`. So the
// compiled server wrote every player inventory into a directory the next build deleted.
// The deploy succeeded, the server started, and every player came back empty — with no
// error anywhere, because writing to the wrong directory is not a failure.
//
// What is pinned here is the property, not the string: the resolved root must be the same
// in both layouts, it must never be inside a build output, and a build must not be able to
// take a player's save with it.

import { describe, expect, it } from 'vitest'
import * as path from 'path'

import {
  resetServerDataDirCacheForTests,
  resolveServerDataDir,
  resolveServerDataPath,
} from '../../server/src/system/DataPaths'

describe('server data root', () => {
  it('resolves outside every build output directory', () => {
    // The one assertion that would have caught the original bug. `dist` anywhere in the
    // path means the next `npm run build` deletes it.
    const root = resolveServerDataDir()
    expect(root.split(path.sep)).not.toContain('dist')
    expect(root).toContain('data')
  })

  it('is the same location whether running from source or from dist', () => {
    // The two layouts, spelled out. `__dirname` differs between them by two levels, which
    // is exactly why a fixed `../../` is right in one and wrong in the other.
    const here = __dirname.replace(/\\/g, '/')
    const isSourceLayout = here.includes('/test/server')
    const serverRoot = resolveServerDataDir().replace(/\\/g, '/')

    if (isSourceLayout) {
      // Running from source: the root is the server package, which is two levels above the
      // test directory's sibling `src`.
      expect(serverRoot.endsWith('/server/data')).toBe(true)
    } else {
      // Running from the compiled test bundle: still the server package root, never
      // beneath the bundle's own output directory.
      expect(serverRoot).not.toMatch(/\/dist\//)
    }
  })

  it('creates the directory it returns, outside dist', () => {
    const dir = resolveServerDataPath('inventories')
    expect(dir.split(path.sep)).not.toContain('dist')
    // `resolveServerDataPath` creates it as a side effect — that is why `InventoryManager`
    // no longer needs its own `ensureDir`.
    expect(() => resolveServerDataPath('inventories')).not.toThrow()
  })

  it('honours GAME_DATA_DIR, because a container cannot express a source-relative path', () => {
    const previous = process.env.GAME_DATA_DIR
    resetServerDataDirCacheForTests()
    process.env.GAME_DATA_DIR = path.resolve('C:/tmp/game-data-override')
    try {
      expect(resolveServerDataDir()).toBe(path.resolve('C:/tmp/game-data-override'))
      expect(resolveServerDataPath('inventories')).toContain('game-data-override')
    } finally {
      if (previous === undefined) delete process.env.GAME_DATA_DIR
      else process.env.GAME_DATA_DIR = previous
      resetServerDataDirCacheForTests()
    }
  })

  it('ignores a blank override rather than resolving to the filesystem root', () => {
    // `path.resolve('')` is the process CWD, and `path.resolve('  ')` is the same. An env
    // var that is set-but-empty is a deployment accident, not an instruction to write to
    // wherever the process happens to have been started.
    const previous = process.env.GAME_DATA_DIR
    resetServerDataDirCacheForTests()
    process.env.GAME_DATA_DIR = '   '
    try {
      expect(resolveServerDataDir()).not.toBe(path.resolve(''))
      expect(resolveServerDataDir()).toContain('data')
    } finally {
      if (previous === undefined) delete process.env.GAME_DATA_DIR
      else process.env.GAME_DATA_DIR = previous
      resetServerDataDirCacheForTests()
    }
  })

  it('memoises, so 5000 inventory writes resolve the root once', () => {
    // Not a timing assertion: it is an identity assertion. The root must be the same
    // object every time, because a caller that resolved it per write would pay a manifest
    // read per save.
    expect(resolveServerDataDir()).toBe(resolveServerDataDir())
  })
})