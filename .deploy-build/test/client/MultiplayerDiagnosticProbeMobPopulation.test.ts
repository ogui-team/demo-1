/**
 * The probe must be able to fail.
 *
 * THE BUG
 * -------
 * Q2 of the multiplayer probe asked whether the clients agree on the mob
 * population, and answered:
 *
 *   verdict: dummyCount === null && mapped === undefined ? 'unknown' : 'ok'
 *
 * `dummyCount` is null when the dummy system is UNREACHABLE, and also (via
 * `?? null`) whenever it reports a real `0` that got flattened upstream.
 * `mapped` is undefined when the authority is unreachable. So the exact same
 * null/undefined pair meant two completely different things:
 *
 *   - "I cannot see either system"  → should be `unknown`
 *   - "both systems answered, and there is nothing in them" → should be a
 *     `warn`, because the zone table authors 85 mobs across 10 zones
 *
 * The verdict could not tell them apart, and it resolved both to a non-fail.
 * A frontier with zero server mobs and zero mapped world objects — the single
 * most broken state this question exists to detect — reported `ok`.
 *
 * That is the recurring shape of every bug in this sprint: a guard whose two
 * branches cannot be distinguished, so the failing case falls into the passing
 * one.
 */

import { describe, expect, it } from 'vitest'
import { formatProbeReport, runMultiplayerProbe } from '../../client/src/4-runtime/diagnostics/debug/MultiplayerDiagnosticProbe'
import { AURELIA_SPAWN_ZONES } from '../../packages/shared-contracts/src/world/aurelia-zones'

/** A surface with nothing wired: every dependency is absent. */
function emptySurface() {
  return {}
}

/** A surface where the systems answer, and the answer is "nothing here". */
function reachableButEmptySurface() {
  return {
    getDummyEnemySystem: () => ({ getDummyCount: () => 0 }),
    getWorldObjectAuthorityService: () => ({
      getDiagnostics: () => ({
        mappedWorldObjects: 0,
        serverReplicatedCount: 0,
        locallyOwnedCount: 0,
      }),
    }),
  }
}

/** A healthy frontier: mobs and mapped world objects present. */
function populatedSurface() {
  return {
    getDummyEnemySystem: () => ({ getDummyCount: () => 12 }),
    getWorldObjectAuthorityService: () => ({
      getDiagnostics: () => ({
        mappedWorldObjects: 40,
        serverReplicatedCount: 40,
        locallyOwnedCount: 12,
      }),
    }),
  }
}

function q2(report: ReturnType<typeof runMultiplayerProbe>) {
  const finding = report.findings.find((f) => f.question.startsWith('Q2'))
  if (!finding) throw new Error('Q2 finding missing from the probe report')
  return finding
}

describe('probe Q2 mob population verdict', () => {
  it('reports an empty-but-reachable frontier as a warning, not a pass', () => {
    // THE regression. Both systems answered; every population is zero.
    const finding = q2(runMultiplayerProbe(reachableButEmptySurface()))

    expect(finding.verdict).not.toBe('ok')
    expect(finding.verdict).toBe('warn')
  })

  it('names the authored expectation in the warning', () => {
    // A warning that only says "0" leaves the reader with nothing to compare
    // against, so it quotes the authored mob budget. Computed from the zone
    // table rather than hard-coded: the budget doubled on 2026-09-30, and this
    // test had been matching the stale number through the `|zone table`
    // alternative of the regex, which is how a warning that lies about the
    // world's size keeps passing.
    const authored = AURELIA_SPAWN_ZONES.reduce((sum, zone) => sum + zone.populationCap, 0)
    const finding = q2(runMultiplayerProbe(reachableButEmptySurface()))

    expect(finding.answer).toContain('ALL ZERO')
    expect(finding.next).toBeDefined()
    expect(finding.next).toContain(`${authored} mobs`)
  })

  it('still reports a populated frontier as ok', () => {
    // The fix must not turn a warning into a permanent blocker.
    expect(q2(runMultiplayerProbe(populatedSurface())).verdict).toBe('ok')
  })

  it('still reports a fully unreachable frontier as unknown', () => {
    // Unreachable and empty are genuinely different, and both are non-fail:
    // "I cannot tell" is not "nothing is wrong".
    const finding = q2(runMultiplayerProbe(emptySurface()))

    expect(finding.verdict).toBe('unknown')
  })

  it('treats a zero dummy count with real world objects as ok', () => {
    // Not every map has dummy enemies. What matters is that SOMETHING is
    // present, so a single populated channel is enough.
    const finding = q2(runMultiplayerProbe({
      getDummyEnemySystem: () => ({ getDummyCount: () => 0 }),
      getWorldObjectAuthorityService: () => ({
        getDiagnostics: () => ({ mappedWorldObjects: 7, serverReplicatedCount: 7, locallyOwnedCount: 3 }),
      }),
    }))

    expect(finding.verdict).toBe('ok')
  })
})

describe('probe report formatting', () => {
  it('sorts the empty-frontier warning above the unknowns', () => {
    // A report a reader skims must show the actionable finding first. `warn`
    // outranks `unknown` for exactly this reason.
    const report = runMultiplayerProbe(reachableButEmptySurface())
    const formatted = formatProbeReport(report)

    const q2Index = formatted.indexOf('Q2.')
    expect(q2Index).toBeGreaterThan(-1)
    // The `!` icon is the warn marker in the formatter.
    expect(formatted.slice(q2Index - 4, q2Index)).toContain('!')
  })

  it('counts the empty frontier among the warnings in the summary', () => {
    // The summary is the part a reader actually reads first, so a finding that
    // is only visible by scrolling is effectively hidden.
    const report = runMultiplayerProbe(reachableButEmptySurface())

    expect(report.summary.warnings).toBeGreaterThan(0)
    expect(report.summary.blockers).toBe(0)
  })
})
