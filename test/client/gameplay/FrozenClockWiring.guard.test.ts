/**
 * Guard for the frozen-clock hazard (AGENT_DOCTRINE §6).
 *
 * The mechanism was complete on its own: `DeterministicTimeImpl` is a correct
 * tick-driven clock — but the bootstrap constructed it with NO gameLoop, so
 * `tickIndex` never advanced and `now()` read `anchorMs + 0` forever. Worse,
 * the legacy injection path patched the global `Date.now` onto that frozen
 * value, so EVERY elapsed-time measurement in the live client (ping RTT,
 * TTL/expiry, delta stamps) measured a stopped clock while each consumer's
 * own unit tests stayed green. The wiring — not the clock — is what failed,
 * so the wiring is asserted here: source scans (non-empty regions, ordering)
 * plus the behavioural property the wiring must deliver.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DeterministicTimeImpl } from '@shared/contracts'

const ROOT = resolve(__dirname, '../../..')
const read = (relative: string) => readFileSync(resolve(ROOT, relative), 'utf8')

const BOOTSTRAP = 'client/src/4-runtime/runtime/bootstrapClientRuntime.ts'

function extract(source: string, re: RegExp, label: string): string {
  const match = source.match(re)
  expect(match, `${label} must match a real region`).not.toBeNull()
  const region = match![0]
  expect(region.length, `${label} must not be an empty match`).toBeGreaterThan(8)
  return region
}

describe('frozen clock — deterministic time is tick-backed in the live bootstrap', () => {
  const source = read(BOOTSTRAP)

  it('constructs DeterministicTimeImpl with the live simulation tick source', () => {
    // Before the fix: `new DeterministicTimeImpl(undefined)` — a clock whose
    // tickIndex could never move. Mutation: restoring that line fails here.
    const region = extract(
      source,
      /new DeterministicTimeImpl\(\{[\s\S]{0,200}?getSimulationTick\(\)/,
      'tick-backed DeterministicTimeImpl construction',
    )
    expect(region).toContain('currentTick')
  })

  it('sizes the tick delta to the fixed timestep (not the 16ms default)', () => {
    extract(source, /setTickDelta\(FIXED_TIMESTEP_SECONDS \* 1000\)/, 'fixed-timestep sizing')
  })

  it('anchors at the real epoch BEFORE injection patches Date.now', () => {
    const anchorAt = source.indexOf('anchorTo(Date.now())')
    const injectAt = source.indexOf('injectDeterminismShim({')
    expect(anchorAt).toBeGreaterThan(-1)
    expect(injectAt).toBeGreaterThan(-1)
    expect(anchorAt).toBeLessThan(injectAt)
  })

  it('now() advances exactly with the fed tick count (behavioural core)', () => {
    const loop = { currentTick: 0 }
    const time = new DeterministicTimeImpl(loop)
    time.setTickDelta(1000 / 60)
    time.anchorTo(1_700_000_000_000)
    expect(time.now()).toBe(1_700_000_000_000)
    loop.currentTick = 60
    expect(time.now()).toBeCloseTo(1_700_000_000_000 + 1000, 6)
    loop.currentTick = 600
    expect(time.now()).toBeCloseTo(1_700_000_000_000 + 10_000, 6)
  })

  it('a loop-less impl stays frozen — documenting why the wiring is load-bearing', () => {
    const frozen = new DeterministicTimeImpl(undefined)
    frozen.anchorTo(42)
    expect(frozen.now()).toBe(42)
    expect(frozen.now()).toBe(42)
  })
})
