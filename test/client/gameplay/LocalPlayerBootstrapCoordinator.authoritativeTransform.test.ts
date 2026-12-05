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

/**
 * THE STICKY AUTHORITATIVE TRANSFORM.
 *
 * A late join on the shared frontier opens with a constant planar desync:
 *
 *   [INPUT_REPLAY] Correction Applied {correctionDistance: 1.500000000000003,
 *     planar: 1.5, vertical: 9.5e-8, clientY: 3.9}
 *
 * repeating — the same 1.5 to the last decimal place — for every snapshot of the
 * whole world-build window, with `[PERF_WARNING] Physics Desync Detected` firing
 * on its 8-frame streak alongside it. A constant residual is not prediction
 * noise; it is a fixed disagreement between two positions that nothing closes.
 *
 * Where the two positions come from, measured on a live two-process session
 * (server :8081, headless client, current tree):
 *
 *   · the server mints the player on its ring anchor: (181.000, 3.9, 128)
 *   · the client's multiplayer launch derives its own: the meadow zone centre
 *     (178, 3.9, 128), which `nudgeSpawnToWalkableGround` then relocates
 *     because the centre is inside a blocked region —
 *     `[GameLaunch] freeplay: spawn point is inside a blocked region
 *      (x=178.0, z=128.0); relocated to (180.0, 3.9, 128.0)`
 *
 * 1.5 m apart, and the client's own is what the player stands on when the
 * snapshots start flowing.
 *
 * Why does nothing close it? `SNAPSHOT_ENTITY_DELTA` is on by default
 * (`server/src/snapshot/SnapshotBroadcast.ts`, `forceFull` resolved from it), and
 * a delta frame carries only what CHANGED. A player standing still at spawn is
 * therefore NOT in the frame — so the join runs for its entire build window with
 * the server's answer available but not present in "the last snapshot", and every
 * consumer that asks for the local player's position gets a null and falls back
 * to the client's guess. The fix records the last frame that DID carry the player
 * and keeps it sticky; this file pins that record.
 */
import { describe, expect, it } from 'vitest'
import { LocalPlayerBootstrapCoordinator } from '../../../client/src/2-systems/gameplay/game/LocalPlayerBootstrapCoordinator'

const LOCAL_PLAYER_ID = 'guest_late_joiner'
/** The server's ring anchor on Aurelia (measured: the client converges onto it). */
const SERVER_ANCHOR = { x: 181, y: 3.9, z: 128 }
/** The client's own launch guess after the walkability relocation (measured). */
const CLIENT_GUESS = { x: 180, y: 3.9, z: 128 }

type SnapshotEntity = { id: string; type?: string; position?: { x: number; y: number; z: number } }

const makeCoordinator = () => {
  const logDiagnostic: string[] = []
  const coordinator = new LocalPlayerBootstrapCoordinator({
    getMultiplayerState: () => ({ playerId: LOCAL_PLAYER_ID, connected: true, lastSnapshot: null }),
    getActiveRuntimePlayerId: () => LOCAL_PLAYER_ID,
    getLocalBindingStatus: () => ({
      playerId: LOCAL_PLAYER_ID,
      entityId: `entity_${LOCAL_PLAYER_ID}`,
      networkEntityId: LOCAL_PLAYER_ID,
      isBound: true,
    }),
    getLocalPlayerEntity: () => null,
    getLocalTransform: () => ({ position: { ...CLIENT_GUESS }, rotation: { x: 0, y: 0, z: 0 } }),
    logDiagnostic: (message: string) => { logDiagnostic.push(message) },
    emitActualized: () => {},
    authorityCoordinator: { forceAuthoritativeState: () => {} },
    resetPlayController: () => {},
    stopInputSending: () => {},
    actualizationTimeoutMs: 500,
  } as never)

  return { coordinator, logDiagnostic }
}

const snapshot = (tick: number, entities: SnapshotEntity[], ack = tick) =>
  ({ tick, ack, timestamp: tick * 50, entities, events: [] }) as never

describe('the local player\'s last authoritative transform is sticky', () => {
  it('is null before any snapshot has carried the local player', () => {
    // The documented "no answer yet" state — every consumer must treat it as
    // unknown rather than as zero, because zero is the world origin and on
    // Aurelia the origin is inside the Crownspire keep.
    const { coordinator } = makeCoordinator()

    expect(coordinator.getLastAuthoritativeLocalPlayerTransform()).toBeNull()
  })

  it('records the transform the server sent', () => {
    const { coordinator } = makeCoordinator()

    coordinator.updateAuthoritativeSnapshotTracking(
      snapshot(7, [{ id: LOCAL_PLAYER_ID, type: 'player', position: { ...SERVER_ANCHOR } }]),
    )

    expect(coordinator.getLastAuthoritativeLocalPlayerTransform()).toEqual({
      position: { ...SERVER_ANCHOR },
      rotation: { x: 0, y: 0, z: 0 },
      tick: 7,
    })
  })

  it('SURVIVES a delta frame that omits the standing local player', () => {
    // THE case. A player standing still at spawn is not in the frame, so the
    // whole build window is spent with "the last snapshot has no local player"
    // while the server's answer sits one frame behind, unread.
    const { coordinator } = makeCoordinator()

    coordinator.updateAuthoritativeSnapshotTracking(
      snapshot(7, [{ id: LOCAL_PLAYER_ID, type: 'player', position: { ...SERVER_ANCHOR } }]),
    )
    // A delta carrying only a wolf that moved.
    coordinator.updateAuthoritativeSnapshotTracking(
      snapshot(8, [{ id: 'wolf_1', type: 'enemy', position: { x: 12, y: 4, z: 90 } }]),
    )
    coordinator.updateAuthoritativeSnapshotTracking(
      snapshot(9, [{ id: 'wolf_1', type: 'enemy', position: { x: 13, y: 4, z: 91 } }]),
    )

    const sticky = coordinator.getLastAuthoritativeLocalPlayerTransform()
    expect(sticky?.position).toEqual(SERVER_ANCHOR)
    // The recorded tick is the frame the position came from, not the latest
    // frame seen — an age that cannot be computed is an age nobody checks.
    expect(sticky?.tick).toBe(7)
  })

  it('forgets the transform when a newer frame carries a different one', () => {
    const { coordinator } = makeCoordinator()

    coordinator.updateAuthoritativeSnapshotTracking(
      snapshot(7, [{ id: LOCAL_PLAYER_ID, type: 'player', position: { ...SERVER_ANCHOR } }]),
    )
    coordinator.updateAuthoritativeSnapshotTracking(
      snapshot(9, [{ id: LOCAL_PLAYER_ID, type: 'player', position: { x: 182, y: 3.9, z: 129 } }]),
    )

    expect(coordinator.getLastAuthoritativeLocalPlayerTransform()?.position).toEqual({ x: 182, y: 3.9, z: 129 })
    expect(coordinator.getLastAuthoritativeLocalPlayerTransform()?.tick).toBe(9)
  })

  it('hands out a copy, not the live record', () => {
    // A caller that mutates what it was handed would corrupt the record for
    // every later reader, and the launch is exactly such a caller: it hands the
    // position to `forceAuthoritativeState`, which writes it into stores.
    const { coordinator } = makeCoordinator()

    coordinator.updateAuthoritativeSnapshotTracking(
      snapshot(7, [{ id: LOCAL_PLAYER_ID, type: 'player', position: { ...SERVER_ANCHOR } }]),
    )
    const first = coordinator.getLastAuthoritativeLocalPlayerTransform()
    expect(first).not.toBeNull()
    first!.position.x = 999

    expect(coordinator.getLastAuthoritativeLocalPlayerTransform()?.position.x).toBe(SERVER_ANCHOR.x)
  })

  it('clears the record on reset', () => {
    // A reset is a new session: the previous session's anchor is not this
    // player's spawn, and keeping it would seed the next match in the last one.
    const { coordinator } = makeCoordinator()

    coordinator.updateAuthoritativeSnapshotTracking(
      snapshot(7, [{ id: LOCAL_PLAYER_ID, type: 'player', position: { ...SERVER_ANCHOR } }]),
    )
    coordinator.reset()

    expect(coordinator.getLastAuthoritativeLocalPlayerTransform()).toBeNull()
  })
})
