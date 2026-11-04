// File: test/deploy/ServerBuildBundle.test.ts
//
// THE SERVER BUNDLE IS MINIFIED
// =============================
// `server/scripts/build.ts` is the ONE definition of the production server
// bundle. This suite runs it — the real file, byte for byte — against a fake
// `esbuild`, and asserts on the OPTIONS it was actually called with.
//
// It runs the real file rather than importing it, because the file is a
// CommonJS script run by `node` directly, and importing it would answer a
// different question ("can a bundler load it") than the one that matters
// ("what does the production build ask esbuild for").
//
// The fake esbuild RECORDS what it was asked for. The assertion is on the
// recorded options, and the test asserts that the recording is a real
// esbuild call before it asserts anything about it — a recording that
// captured nothing would otherwise make every assertion below vacuous.

import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'

import { REPO_ROOT, makeTempDir } from './deployHarness'

const BUILD_SCRIPT = path.join(REPO_ROOT, 'server', 'scripts', 'build.ts')

/**
 * A node that can run a TypeScript file directly.
 *
 * `server/package.json`'s `build:prod` is `node scripts/build.ts`, and node
 * only learned to run a .ts file directly when type stripping landed (22.6,
 * unflagged in 22.18 and 23.6). The repository's `.nvmrc` says 20.19, which
 * cannot — and that mismatch is a finding, not a hypothetical.
 */
function nodeSupportsTypeStripping(): boolean {
  const version = spawnSync(process.execPath, ['-p', 'process.versions.node'], { encoding: 'utf8' })
  if (version.status !== 0) return false
  const parts = (version.stdout ?? '').trim().split('.').map((part) => Number(part))
  const [major, minor] = parts
  if (major > 22) return true
  if (major === 22 && minor >= 18) return true
  return false
}

interface CapturedOptions {
  entryPoints?: string[]
  outfile?: string
  bundle?: boolean
  platform?: string
  format?: string
  minify?: boolean
  sourcemap?: boolean
  external?: string[]
}

function runBuildScript(): { status: number; stdout: string; stderr: string; options: CapturedOptions | null } {
  const root = makeTempDir()
  const fakeModules = path.join(root, 'fake_modules')
  const recordPath = path.join(root, 'esbuild-options.json')

  // The script under test, copied byte for byte. Copying it is what lets the
  // fake `esbuild` be found: `require('esbuild')` resolves through NODE_PATH
  // only when the node_modules walk finds nothing, and the walk from the
  // repository would find the REAL esbuild.
  fs.mkdirSync(path.join(fakeModules, 'esbuild'), { recursive: true })
  fs.copyFileSync(BUILD_SCRIPT, path.join(root, 'build.ts'))
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"commonjs"}\n', 'utf8')
  fs.writeFileSync(
    path.join(fakeModules, 'esbuild', 'index.js'),
    [
      "const fs = require('node:fs');",
      'exports.buildSync = (options) => {',
      '  fs.writeFileSync(process.env.FAKE_ESBUILD_RECORD, JSON.stringify(options, null, 2));',
      '  return { errors: [] };',
      '};',
      '',
    ].join('\n'),
    'utf8',
  )

  const result = spawnSync(process.execPath, [path.join(root, 'build.ts')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      NODE_PATH: fakeModules,
      FAKE_ESBUILD_RECORD: recordPath,
    },
    timeout: 60_000,
  })

  let options: CapturedOptions | null = null
  if (fs.existsSync(recordPath)) {
    options = JSON.parse(fs.readFileSync(recordPath, 'utf8')) as CapturedOptions
  }
  return {
    status: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    options,
  }
}

const canRun = nodeSupportsTypeStripping()
const describeBuild = canRun ? describe : describe.skip

if (!canRun) {
  // eslint-disable-next-line no-console
  console.warn(
    `[deploy] node ${process.version} cannot run a .ts file directly — the build options guard did not run`,
  )
}

describeBuild('server/scripts/build.ts', () => {
  it('asks esbuild for a real production bundle — the recording is not empty', () => {
    // THE PROOF THAT THE SCAN MATCHED. Every assertion below reads the
    // recorded options; a recording that captured nothing would make them
    // all vacuously true.
    const result = runBuildScript()
    expect(result.status).toBe(0)
    expect(result.options).not.toBeNull()
    const options = result.options as CapturedOptions
    expect(options.bundle).toBe(true)
    expect(options.platform).toBe('node')
    expect(options.format).toBe('cjs')
    expect(Array.isArray(options.entryPoints)).toBe(true)
    expect(String(options.outfile ?? '')).toContain('server.js')
  })

  it('MINIFIES the production bundle', () => {
    // The bundle was shipped unminified: every byte of it is bytes V8 has to
    // parse before the server accepts its first connection, on a 2 GB box.
    // The client bundle has been minified by webpack's production mode for
    // years; the server bundle was the one that was not.
    const result = runBuildScript()
    expect(result.status).toBe(0)
    expect(result.options).not.toBeNull()
    expect((result.options as CapturedOptions).minify).toBe(true)
  })

  it('keeps the native SQLite addon external for target-platform installation', () => {
    const result = runBuildScript()
    expect(result.status).toBe(0)
    expect(result.options).not.toBeNull()
    expect((result.options as CapturedOptions).external).toContain('better-sqlite3')
  })
})
