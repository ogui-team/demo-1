/**
 * Q7 of the multiplayer probe: does the server's Y agree with Aurelia's terrain?
 *
 * WHY THIS TEST EXISTS
 * --------------------
 * Two reports arrived that looked unrelated: bots could be added to a session
 * but were never visible in the world, and the local figure "glided gently
 * downward" rather than falling. Reading the code gave both of them ONE cause:
 *
 *   - `createAureliaFrontierSpawnPoints` (server/src/sessionContracts.ts) emits
 *     a hardcoded `y: 1` for every frontier spawn point.
 *   - `resetPlayerRuntimeState` copies that into `player.groundHeight`.
 *   - `buildAureliaFrontierLayout` returns `boxes: []`, so the server has no
 *     colliders and cannot correct a vertical position against anything.
 *   - `applyPlayerMovementStep` therefore clamps `position.y` to `groundHeight`
 *     permanently: the figure never falls and never reaches real ground.
 *
 * Against a heightfield that puts the starting meadow at ~2.9, every replicated
 * figure ends up buried — bots are underground and therefore invisible, and the
 * local figure is dragged down to meet them and then refused horizontal movement
 * by the client's own `TERRAIN_MAX_STEP` cliff test.
 *
 * These tests pin the DIAGNOSTIC, not the fix. They exist so that the answer to
 * "is the server on the terrain?" is a number rather than an opinion, and so
 * that a future run can prove the fix landed by watching the same probe go from
 * `blocker` to `ok`.
 *
 * READ-ONLY BY CONSTRUCTION: every case below builds a surface of plain data and
 * a pure height function. Nothing here moves, spawns or sends anything.
 */

import { describe, expect, it } from 'vitest'
import { runMultiplayerProbe } from '../../client/src/4-runtime/diagnostics/debug/MultiplayerDiagnosticProbe'
import { getAureliaWalkableSurfaceHeightAt } from '../../packages/shared-contracts/src/spatial/aurelia-terrain'

/** The real shared heightfield, so these cases cannot drift from the world. */
const terrain = (x: number, z: number) => getAureliaWalkableSurfaceHeightAt(x, z)

interface Figure { id: string; y: number; x: number; z: number }

function surfaceWith(figures: Figure[], heightAt: (x: number, z: number) => number = terrain) {
  return {
    getTerrainHeightAt: heightAt,
    getMultiplayerClient: () => ({
      playerId: 'player_local',
      connected: true,
      getLastAuthoritativeSnapshot: () => ({
        entities: [
          // The local figure is on the terrain, and is filtered out by id.
          { id: 'player_local', position: { x: 178, y: heightAt(178, 128), z: 128 } },
          ...figures.map((f) => ({ id: f.id, position: { x: f.x, y: f.y, z: f.z } })),
        ],
      }),
    }),
  }
}

function q7(report: ReturnType<typeof runMultiplayerProbe>) {
  const finding = report.findings.find((f) => f.question.startsWith('Q7'))
  if (!finding) throw new Error('Q7 finding missing from the probe report')
  return finding
}

/** A figure standing correctly on the terrain at its own XZ. */
function standingOnTerrain(id: string, x: number, z: number): Figure {
  return { id, x, z, y: terrain(x, z) }
}

describe('Q7 — server Y vs Aurelia terrain', () => {
  it('reports ok when every remote figure rests on the terrain', () => {
    // The post-fix expectation. A figure's Y equals the heightfield at its own
    // XZ, which is what "standing on the ground" means for this world.
    const report = runMultiplayerProbe(surfaceWith([
      standingOnTerrain('bot_room_1', 178, 128),
      standingOnTerrain('bot_room_2', 190, -96),
    ]))

    const finding = q7(report)
    expect(finding.verdict).toBe('ok')
    expect(finding.next).toBeUndefined()
    expect(report.summary.blockers).toBe(0)
  })

  it('reports a blocker when the server pins figures at a hardcoded y', () => {
    // The actual failure. `y: 1` at every spawn point, against terrain near 2.9.
    // The sign matters: negative Δ is BURIED, which is exactly the "bot was
    // added but is invisible" report.
    const report = runMultiplayerProbe(surfaceWith([
      { id: 'bot_room_1', x: 178, y: 1, z: 128 },
      { id: 'bot_room_2', x: 190, y: 1, z: -96 },
    ]))

    const finding = q7(report)
    expect(finding.verdict).toBe('blocker')
    expect(finding.answer).toContain('NOT on Aurelia')
    // Buried, not floating — the invisible-bot direction.
    expect(finding.answer).toMatch(/Buried \(Δ<0/)
    expect(report.summary.blockers).toBe(1)
  })

  it('separates buried figures from floating ones by the sign of the delta', () => {
    // The two directions are different bugs with different fixes, and a count
    // that cannot tell them apart cannot choose between them. A positive Δ means
    // the server is holding a figure ABOVE the surface (a hardcoded floor that
    // the terrain has since risen above).
    const report = runMultiplayerProbe(surfaceWith([
      { id: 'buried', x: 178, y: terrain(178, 128) - 1.9, z: 128 },
      { id: 'floating', x: 190, y: terrain(190, -96) + 2.5, z: -96 },
    ]))

    const finding = q7(report)
    expect(finding.verdict).toBe('blocker')
    expect(finding.answer).toContain('Buried (Δ<0, invisible under the surface): 1')
    expect(finding.answer).toContain('Floating (Δ>0): 1')
  })

  it('tolerates a resting figure inside the surface tolerance', () => {
    // 0.35 m is `TERRAIN_SURFACE_TOLERANCE` in the client's CollisionAuthoritySystem
    // — the same slack the client's own cliff test grants. A figure inside it is
    // standing on the ground, and a probe that flagged it would cry wolf on a
    // correct world. Movement is quantised per tick, so a figure legitimately
    // oscillates a little around the surface.
    const report = runMultiplayerProbe(surfaceWith([
      { id: 'bot_room_1', x: 178, y: terrain(178, 128) + 0.2, z: 128 },
      { id: 'bot_room_2', x: 190, y: terrain(190, -96) - 0.3, z: -96 },
    ]))

    expect(q7(report).verdict).toBe('ok')
  })

  it('ignores the local figure, whose Y is not the server placing it', () => {
    // The local figure's Y is produced by client-side prediction and then pulled
    // toward the server's value. Including it would measure the reconciliation
    // loop rather than the server's spawn anchors, and would report a blocker
    // about the very thing the probe is trying to characterise. Q0 already
    // covers the local identity.
    const report = runMultiplayerProbe(surfaceWith([
      standingOnTerrain('bot_room_1', 178, 128),
    ]))

    expect(q7(report).verdict).toBe('ok')
  })

  it('reports unknown, not a pass, when no terrain sampler is wired', () => {
    // The failure mode this probe exists to avoid: unreachable and
    // unreachable-looking-the-same. With no sampler there is nothing to compare
    // against, and answering "ok" would be the same collapse of "I cannot see"
    // into "there is nothing wrong" that Q2 already had to be repaired for.
    const report = runMultiplayerProbe({
      getMultiplayerClient: () => ({
        playerId: 'player_local',
        connected: true,
        getLastAuthoritativeSnapshot: () => ({
          entities: [{ id: 'bot_room_1', position: { x: 178, y: 1, z: 128 } }],
        }),
      }),
    })

    const finding = q7(report)
    expect(finding.verdict).toBe('unknown')
    expect(finding.answer).toContain('No terrain height sampler')
  })

  it('reports unknown when the snapshot carries no positioned remote figure', () => {
    // A lone client cannot answer this question, and an empty figure list must
    // not be read as "all figures agree with the terrain".
    const report = runMultiplayerProbe({
      getTerrainHeightAt: terrain,
      getMultiplayerClient: () => ({
        playerId: 'player_local',
        connected: true,
        getLastAuthoritativeSnapshot: () => ({ entities: [] }),
      }),
    })

    const finding = q7(report)
    expect(finding.verdict).toBe('unknown')
    expect(finding.answer).toContain('no positioned remote figure')
  })

  it('falls back to the legacy `players` snapshot shape', () => {
    // Two shapes exist on the wire. The probe should answer the terrain
    // question rather than reporting its own schema preference, and a shape
    // mismatch must never read as a clean bill of health.
    const report = runMultiplayerProbe({
      getTerrainHeightAt: terrain,
      getMultiplayerClient: () => ({
        playerId: 'player_local',
        connected: true,
        getLastAuthoritativeSnapshot: () => ({
          players: [{ id: 'bot_room_1', position: { x: 178, y: 1, z: 128 } }],
        }),
      }),
    })

    expect(q7(report).verdict).toBe('blocker')
  })

  it('never throws when the heightfield itself does not answer', () => {
    // A diagnostic that crashes is worse than none, because it burns the one
    // moment somebody was actually looking.
    const report = runMultiplayerProbe(surfaceWith(
      [{ id: 'bot_room_1', x: 178, y: 1, z: 128 }],
      () => Number.NaN,
    ))

    const finding = q7(report)
    expect(finding.verdict).toBe('unknown')
    expect(finding.answer).toContain('no finite height')
  })

  it('marks the finding comparable so two tabs can be diffed', () => {
    // The whole method is a cross-tab comparison. A finding without a
    // `comparable` field cannot be diffed, and a diff that is not automatable
    // is a diff that gets eyeballed and misread.
    const buried = q7(runMultiplayerProbe(surfaceWith([{ id: 'b', x: 178, y: 1, z: 128 }])))
    const standing = q7(runMultiplayerProbe(surfaceWith([standingOnTerrain('b', 178, 128)])))

    expect(buried.comparable).toBeDefined()
    expect(standing.comparable).toBeDefined()
    expect(buried.comparable).not.toBe(standing.comparable)
  })
})