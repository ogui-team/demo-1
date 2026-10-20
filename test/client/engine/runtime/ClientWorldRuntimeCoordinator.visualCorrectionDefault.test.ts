// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * THE PAIRING GUARD — TWO FIELDS THAT ARE ONE SWITCH
 * ═══════════════════════════════════════════════════
 *
 * A two-client playtest on `aurelia_frontier` produced, for the whole session,
 * `[PERF_WARNING] Physics Desync Detected` with `correctionDistance ≈ 2.200`
 * against a threshold of 0.05. Nothing ever moved.
 *
 * The cause was not inside reconciliation, prediction or collision — all three
 * are exercised and shown to converge by
 * `test/network/VisualCorrectionConvergence.test.ts`. It was that two adjacent
 * booleans on `ClientWorldRuntimeCoordinator` were split apart and only one of
 * them was ever turned on:
 *
 *   - `debugLocalReconciliationEnabled = true` makes `applyAuthoritativeSnapshot`
 *     ARM `runtime.positionError` and warn about the drift.
 *   - `debugVisualCorrectionEnabled` gates `applyPositionErrorDecay`, which is
 *     the ONLY code that applies that error to the entity. Its first statement
 *     is `if (!context.visualCorrectionEnabled) return`.
 *
 * With the second `false`, the arming half runs forever and the applying half
 * never starts: the decay timer is never decremented, the entity never moves,
 * and the warning fires on its 8-frame streak against a frozen entity. The log
 * read as a system trying and failing, when no attempt was being made.
 *
 * `debugVisualCorrectionEnabled = false` was committed in c3a7d3f (2026-05-20,
 * a documentation commit) and never deliberately toggled. The sibling was
 * flipped to `true` in c5d1ca7 (2026-09-13) alongside a comment asserting
 * "Default ON … without it, the local player's position is never corrected from
 * server snapshots" — a description of exactly what the OTHER flag being false
 * produces.
 *
 * WHY THIS IS A SOURCE SCAN. The bug is not in any function's behaviour; it is
 * in a default on a class whose construction needs a full SystemContext. So
 * like `test/client/gameplay/InteractionWiring.guard.test.ts`, every extraction
 * below asserts it matched something — a regex that quietly stopped matching
 * after a rename would make this suite pass on any input, including the
 * original bug, which §3 of AGENTS.md calls out by name.
 */

// `__dirname` is `test/client/engine/runtime`, so the repo root is four up.
const ROOT = resolve(__dirname, '../../../..')
const read = (relative: string) => readFileSync(resolve(ROOT, relative), 'utf8')

const COORDINATOR = 'client/src/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator.ts'
const DECAY = 'client/src/3-network/network/NetworkSyncVisualCorrection.ts'
const TICK = 'client/src/3-network/network/NetworkSyncSystemRuntime.ts'
const RECONCILE = 'client/src/3-network/network/NetworkSyncReconciliation.ts'

const readFlag = (source: string, name: string): boolean => {
  const match = source.match(new RegExp(`private\\s+${name}\\s*=\\s*(true|false)\\s*;`))
  // The extraction is the test. Without this, a rename turns the whole file
  // into a suite that cannot fail.
  expect(match, `could not locate \`private ${name} = <bool>;\` in ${COORDINATOR}`).not.toBeNull()
  return match![1] === 'true'
}

describe('visual correction is wired to the reconciliation it warns about', () => {
  const coordinator = read(COORDINATOR)

  it('defaults the arming flag ON — otherwise reconciliation never starts', () => {
    expect(readFlag(coordinator, 'debugLocalReconciliationEnabled')).toBe(true)
  })

  it('defaults the applying flag ON — otherwise arming is undone by its own gate', () => {
    expect(readFlag(coordinator, 'debugVisualCorrectionEnabled')).toBe(true)
  })

  it('forwards that default into the system, so the field is not dead', () => {
    // A default nobody reads would keep this file green while the system ran on
    // its own constructor default of `false`.
    const wiring = coordinator.match(
      /this\.networkSyncSystem\.setVisualCorrectionEnabled\(this\.debugVisualCorrectionEnabled\)/,
    )
    expect(wiring, `${COORDINATOR} no longer forwards the flag into the system`).not.toBeNull()
  })

  it('the flag it forwards really is the guard that skips the decay', () => {
    // This is the other half of the pair. If the guard moved to a different
    // flag, the coordinator could be set correctly and still mean nothing.
    const guard = read(DECAY).match(/if\s*\(\s*!context\.visualCorrectionEnabled\s*\)\s*\{?\s*\n?\s*return/)
    expect(guard, `${DECAY} no longer gates the decay on visualCorrectionEnabled`).not.toBeNull()
  })

  it('the decay is still reached from the per-frame tick', () => {
    const tick = read(TICK)
    expect(tick.match(/context\.applyPositionErrorDecay\(dt\)/), `${TICK} no longer ticks the decay`).not.toBeNull()
    // …and it is ticked before prediction, which is what makes the decay the
    // writer the collision resolver then reads. Reordering changes who wins.
    // The `context.` prefix matters: bare `indexOf('applyPositionErrorDecay')`
    // lands on the import at the top of the file and compares two character
    // offsets that have nothing to do with execution order.
    const decayAt = tick.indexOf('context.applyPositionErrorDecay(')
    const predictAt = tick.indexOf('context.applyLiveLocalInput(')
    expect(decayAt, `${TICK} no longer calls applyPositionErrorDecay through the context`).toBeGreaterThan(-1)
    expect(predictAt, `${TICK} no longer calls applyLiveLocalInput through the context`).toBeGreaterThan(-1)
    expect(decayAt).toBeLessThan(predictAt)
  })

  it('the snapshot clears the decay window — corrections are applied directly, not decayed', () => {
    // With the server-position replay base, the re-simulation places the body on
    // the truth immediately. There is no residual to decay — positionError is
    // zeroed and the decay window stays closed. The visual-correction flag
    // gates applyPositionErrorDecay, but nothing arms it: corrections are
    // applied directly by the re-simulation, not scheduled for later.
    const arm = read(RECONCILE).match(/runtime\.positionErrorDecayRemaining\s*=\s*0/g)
    expect(arm, `${RECONCILE} should clear the decay window, not arm it`).not.toBeNull()
    // And every arming site clears to zero (never POSITION_ERROR_DECAY_MS):
    const armed = read(RECONCILE).match(/runtime\.positionErrorDecayRemaining\s*=\s*POSITION_ERROR_DECAY_MS/)
    expect(armed, `${RECONCILE} should never arm the decay window`).toBeNull()
  })

  it('rejects the exact split that caused the outage', () => {
    // Arming on + applying off is not two independent experiments, it is a
    // warning about work that can never happen. Both must be true.
    const arming = readFlag(coordinator, 'debugLocalReconciliationEnabled')
    const applying = readFlag(coordinator, 'debugVisualCorrectionEnabled')
    expect({ arming, applying }).toEqual({ arming: true, applying: true })
  })
})
