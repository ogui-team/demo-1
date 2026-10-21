// @vitest-environment happy-dom
//
// The client reaches `window` through the kernel's public API, so this suite
// needs a browser environment. The marker is the same one the existing
// MultiplayerClient suite carries.

import { describe, expect, it, vi } from 'vitest'
import { MultiplayerClient } from '../../client/src/3-network/network/MultiplayerClient'
import { SNAPSHOT_DELTA_MODE, SNAPSHOT_SCHEMA_VERSION } from '../../client/src/3-network/network/SnapshotContract'
import { calculateSnapshotPositionHash } from '../../client/src/3-network/network/SnapshotHashValidator'

class FakeWebSocket {
  static OPEN = 1
  public readyState = FakeWebSocket.OPEN
  public onopen: (() => void) | null = null
  public onmessage: ((event: { data: string }) => void) | null = null
  public onclose: (() => void) | null = null
  public onerror: (() => void) | null = null
  public send = vi.fn()
  public close = vi.fn()
  public url: string

  constructor(url: string) {
    this.url = url
  }
}

declare global {
  // eslint-disable-next-line no-var
  var WebSocket: typeof FakeWebSocket
}

const PLAYER_POSITION = { x: 1, y: 2, z: 3 }

function makeClient() {
  const client = new MultiplayerClient()
  const ws = new FakeWebSocket('wss://example.com') as any
  client['ws'] = ws
  client['_connected'] = true
  client['_inGame'] = true
  return { client, ws }
}

function snapshotMessage(options: { positionHash?: string; position?: { x: number; y: number; z: number } }) {
  const position = options.position ?? PLAYER_POSITION
  return {
    type: 'AUTHORITATIVE_SNAPSHOT',
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    deltaMode: SNAPSHOT_DELTA_MODE,
    tick: 100,
    ack: 0,
    localPlayerId: 'player-1',
    entities: [
      { id: 'player-1', type: 'player', position, rotation: { x: 0, y: 0, z: 0 } },
      { id: 'prop-1', type: 'prop', position: { x: 40, y: 0, z: 40 }, rotation: { x: 0, y: 0, z: 0 } },
    ],
    events: [],
    ...(options.positionHash ? { positionHash: options.positionHash } : {}),
  }
}

function hashOf(position: { x: number; y: number; z: number }): string {
  // The fingerprint covers EVERY entity the frame carries — the prop as well
  // as the player — so the client's copy has to be over the same set.
  return calculateSnapshotPositionHash([
    { playerId: 'player-1', x: position.x, y: position.y, z: position.z },
    { playerId: 'prop-1', x: 40, y: 0, z: 40 },
  ])
}

describe('the client checks the server determinism hash', () => {
  it('accepts a snapshot whose hash describes it', () => {
    const { client } = makeClient()
    const mismatch = vi.fn()
    client.on('snapshot_hash_mismatch', mismatch)

    ;(client as any)._handleMessage(JSON.stringify(snapshotMessage({ positionHash: hashOf(PLAYER_POSITION) })))

    expect(mismatch).not.toHaveBeenCalled()
    expect(client.getDebugStats().snapshotHashMismatches).toBe(0)
  })

  /**
   * A REAL DIVERGENCE, AND THE CORRECTION.
   *
   * The server's fingerprint does not describe the payload it arrived with.
   * That is not a hypothetical: the hash used to be computed over an empty
   * set, so the number on the wire described nothing at all.
   *
   * The client cannot check a world it cannot verify, so it throws away the
   * state it accumulated and asks the server for a fresh one. The correction
   * is ASSERTED — the cache is empty and a FULL_SYNC_REQ is on the wire — so
   * this case cannot pass on a console line.
   */
  it('detects a hash that does not describe the snapshot and corrects the client', () => {
    const { client, ws } = makeClient()
    const mismatch = vi.fn()
    client.on('snapshot_hash_mismatch', mismatch)

    ;(client as any)._handleMessage(JSON.stringify(snapshotMessage({
      positionHash: hashOf({ x: 900, y: 900, z: 900 }),
    })))

    expect(mismatch).toHaveBeenCalledTimes(1)
    expect(mismatch).toHaveBeenCalledWith(expect.objectContaining({ tick: 100 }))
    expect(client.getDebugStats().snapshotHashMismatches).toBe(1)
    // THE CORRECTION: the accumulated view is gone…
    expect((client as any)._entitySyncCache.size).toBe(0)
    // …and a fresh one was asked for, on the wire.
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'FULL_SYNC_REQ' }))
  })

  /**
   * THE CLIENT'S OWN STATE DISAGREING WITH THE SERVER.
   *
   * This is the divergence that matters, and it is the one the dead
   * `NetworkSnapshotReconciler` could never have caught: the hash is
   * compared against the state the CLIENT has accumulated, not against the
   * numbers that arrived in the frame. A frame can be perfectly consistent
   * and still be wrong for this client, when the client's own view of a
   * player is behind the server's.
   *
   * The divergence injected here is the ordinary one: the client never
   * received the position update for a player, so its merge kept the old
   * one — and the server's fingerprint, which is over the position the
   * server has, does not match. The client finds out from the fingerprint
   * instead of from a player standing in the wrong place.
   */
  it('detects its own state diverging from the server fingerprint', () => {
    const { client, ws } = makeClient()
    const mismatch = vi.fn()
    client.on('snapshot_hash_mismatch', mismatch)

    // The client's accumulated view says the player is somewhere else.
    ;(client as any)._entitySyncCache.set('player-1', {
      id: 'player-1',
      type: 'player',
      position: { x: 500, y: 500, z: 500 },
    })

    // The frame carries no position for that player, so the merge keeps the
    // client's stale one — the state the client would go on believing.
    const message = snapshotMessage({ positionHash: hashOf(PLAYER_POSITION) })
    message.entities[0] = { id: 'player-1', type: 'player', rotation: { x: 0, y: 0, z: 0 } }
    ;(client as any)._handleMessage(JSON.stringify(message))

    expect(mismatch).toHaveBeenCalledTimes(1)
    expect(client.getDebugStats().snapshotHashMismatches).toBe(1)
    expect((client as any)._entitySyncCache.size).toBe(0)
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'FULL_SYNC_REQ' }))
  })

  it('does not fire on a frame that carries no hash', () => {
    const { client, ws } = makeClient()
    const mismatch = vi.fn()
    client.on('snapshot_hash_mismatch', mismatch)

    ;(client as any)._handleMessage(JSON.stringify(snapshotMessage({})))

    // The server sends the hash every hundredth tick. The other ninety-nine
    // frames are not supposed to carry one, and their absence is not a
    // failure.
    expect(mismatch).not.toHaveBeenCalled()
    expect(client.getDebugStats().snapshotHashMismatches).toBe(0)
    expect(ws.send).not.toHaveBeenCalledWith(JSON.stringify({ type: 'FULL_SYNC_REQ' }))
  })
})
