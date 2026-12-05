// Pins the `npm run type-check` script wiring.
//
// The type-check gate was the slowest in the repo (2.6x the next-longest gate).
// The fix has three load-bearing parts, and each can be silently undone by a
// later edit that "simplifies" the script:
//
//   1. the SERVER is checked through `tsc --build` on a composite project
//      (server/tsconfig.build.json) - project-references / incremental build
//      mode, so an up-to-date server project is skipped entirely;
//   2. the CLIENT is still checked (the both-sides guarantee) - it CANNOT use
//      composite because its source is not declaration-emit-clean (TS4058/TS4094)
//      and client/src is off-limits, so it stays on incremental `tsc --noEmit`;
//   3. the two independent checks run in PARALLEL, so wall-clock is the slower
//      of the two rather than their sum.
//
// A regression that drops any one of these (back to sequential, back to a
// non-incremental server, or dropping the client side) passes a type-check but
// restores the wall-clock. This test fails first.
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const repoRoot = path.resolve(__dirname, '..', '..')

function read(rel: string): string {
  return fs.readFileSync(path.join(repoRoot, rel), 'utf8')
}

describe('type-check script wiring', () => {
  const pkg = JSON.parse(read('package.json')) as {
    scripts: Record<string, string>
  }
  const typeCheck: string = pkg.scripts['type-check']

  it('root type-check still checks BOTH server and client', () => {
    expect(typeCheck).toContain('server')
    expect(typeCheck).toContain('client')
  })

  it('server is checked via tsc --build on the composite build config', () => {
    expect(typeCheck).toMatch(/tsc\s+--build\b/)
    expect(typeCheck).toContain('server/tsconfig.build.json')
  })

  it('client is still checked with --noEmit (both-sides, no emit)', () => {
    expect(typeCheck).toMatch(/--noEmit\b/)
    expect(typeCheck).toContain('client/tsconfig.json')
  })

  it('client type-check is incremental (warm runs skip unchanged files)', () => {
    expect(typeCheck).toMatch(/--incremental\b/)
    expect(typeCheck).toContain('client/.tsbuildinfo')
  })

  it('the two independent checks run in parallel', () => {
    expect(typeCheck).toContain('concurrently')
  })

  it('server build config keeps composite + noEmit semantics', () => {
    const cfg = read('server/tsconfig.build.json')
    expect(cfg).toMatch(/"composite"\s*:\s*true/)
    expect(cfg).toMatch(/"noEmit"\s*:\s*true/)
  })

  it('base server and client tsconfigs are intact (build + world/worker/test consumers)', () => {
    expect(fs.existsSync(path.join(repoRoot, 'server/tsconfig.json'))).toBe(true)
    expect(fs.existsSync(path.join(repoRoot, 'client/tsconfig.json'))).toBe(true)
    expect(fs.existsSync(path.join(repoRoot, 'client/tsconfig.world.json'))).toBe(true)
    expect(fs.existsSync(path.join(repoRoot, 'client/tsconfig.worker.json'))).toBe(true)
  })
})