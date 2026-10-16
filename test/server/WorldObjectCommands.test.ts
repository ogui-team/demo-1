/**
 * WorldObjectCommands — the transport layer, tested with recording doubles.
 *
 * The rules live in `WorldObjectStore` and are tested there. What is verified
 * here is that this file *delegates* correctly and, above all, that it
 * broadcasts: a move that only reached the sender would look like a crate
 * that moves for one player and stands still for everyone else, which is the
 * exact bug the sprint set out to fix.
 */

import { describe, expect, it, vi } from 'vitest'
import { executeWorldObjectCommand, toReplicated, type ReplicatedWorldObject } from '../../server/src/gameplay/WorldObjectCommands'
import { WorldObjectStore, type WorldObjectIntentPorts } from '../../server/src/world/WorldObjectStore'
import type { WorldObjectState } from '../../server/src/world/WorldObjects'

function makeObject(overrides: Partial<WorldObjectState> = {}): WorldObjectState {
  return {
    id: 'crate_1',
    entityType: 'prop',
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    renderData: { meshType: 'box', color: 0xffffff, geometry: { width: 1, height: 1, depth: 1 } },
    ...overrides,
  }
}

const ports: WorldObjectIntentPorts = {
  distanceBetween: (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z),
  isPositionValid: () => true,
  readVector: (raw) => {
    if (!raw || typeof raw !== 'object') return null
    const { x, y, z } = raw as { x?: unknown; y?: unknown; z?: unknown }
    if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return null
    return { x, y, z }
  },
}

function harness(objects: WorldObjectState[] = [makeObject()]) {
  const store = new WorldObjectStore({ now: () => 1_000 })
  for (const object of objects) store.upsert(object)
  const broadcastAll = vi.fn()
  const syncCollider = vi.fn()
  const onRejected = vi.fn()
  return { store, broadcastAll, syncCollider, onRejected }
}

describe('executeWorldObjectCommand', () => {
  it('replicates a granted grab to everyone, with the holder in the payload', () => {
    const { store, broadcastAll, syncCollider } = harness()

    const accepted = executeWorldObjectCommand({
      store,
      actor: { id: 'player_a', position: { x: 1, y: 0, z: 0 }, dead: false },
      command: 'world_object_grab',
      data: { id: 'crate_1' },
      now: 1_000,
      ports,
      broadcastAll,
      syncCollider,
    })

    expect(accepted).toBe(true)
    expect(syncCollider).toHaveBeenCalledTimes(1)
    expect(broadcastAll).toHaveBeenCalledTimes(1)

    const message = broadcastAll.mock.calls[0][0] as { type: string; object: ReplicatedWorldObject }
    // The holder id is what lets a receiving client know the transform is no
    // longer its own to write.
    expect(message.type).toBe('WORLD_OBJECT_UPDATE')
    expect(message.object.holderPlayerId).toBe('player_a')
  })

  it('replicates a move to everyone', () => {
    const { store, broadcastAll, syncCollider } = harness()
    store.claim('crate_1', 'player_a', { x: 0, y: 0, z: 0 })

    executeWorldObjectCommand({
      store,
      actor: { id: 'player_a', position: { x: 0, y: 0, z: 0 }, dead: false },
      command: 'world_object_move',
      data: { id: 'crate_1', position: { x: 1, y: 0, z: 0 } },
      now: 1_000,
      ports,
      broadcastAll,
      syncCollider,
    })

    expect(broadcastAll).toHaveBeenCalledTimes(1)
    const message = broadcastAll.mock.calls[0][0] as { object: ReplicatedWorldObject }
    expect(message.object.position.x).toBeCloseTo(1, 5)
  })

  it('does not broadcast anything for a rejected intent', () => {
    const { store, broadcastAll, onRejected } = harness()
    store.claim('crate_1', 'player_a', { x: 0, y: 0, z: 0 })

    const accepted = executeWorldObjectCommand({
      store,
      actor: { id: 'player_b', position: { x: 0, y: 0, z: 0 }, dead: false },
      command: 'world_object_move',
      data: { id: 'crate_1', position: { x: 5, y: 0, z: 0 } },
      now: 1_000,
      ports,
      broadcastAll: broadcastAll,
      syncCollider: vi.fn(),
      onRejected,
    })

    expect(accepted).toBe(false)
    // Broadcasting a rejected move would tell every client to render a position
    // the server never accepted.
    expect(broadcastAll).not.toHaveBeenCalled()
    expect(onRejected).toHaveBeenCalledWith('held_by_other')
  })

  it('lets a dead player release but not grab', () => {
    const { store, broadcastAll, onRejected, syncCollider } = harness()
    store.claim('crate_1', 'player_a', { x: 0, y: 0, z: 0 })

    const grabbed = executeWorldObjectCommand({
      store,
      actor: { id: 'player_a', position: { x: 0, y: 0, z: 0 }, dead: true },
      command: 'world_object_grab',
      data: { id: 'crate_1' },
      now: 1_000,
      ports,
      broadcastAll,
      syncCollider,
      onRejected,
    })
    expect(grabbed).toBe(false)
    expect(onRejected).toHaveBeenCalledWith('actor_dead')

    const released = executeWorldObjectCommand({
      store,
      actor: { id: 'player_a', position: { x: 0, y: 0, z: 0 }, dead: true },
      command: 'world_object_release',
      data: { id: 'crate_1' },
      now: 1_000,
      ports,
      broadcastAll,
      syncCollider,
    })
    // A corpse that could not let go would leave the crate locked for the rest
    // of the round.
    expect(released).toBe(true)
    expect(store.get('crate_1')?.holderPlayerId).toBeNull()
  })

  it('rejects a command with no object id', () => {
    const { store, onRejected, broadcastAll, syncCollider } = harness()

    const accepted = executeWorldObjectCommand({
      store,
      actor: { id: 'player_a', position: { x: 0, y: 0, z: 0 }, dead: false },
      command: 'world_object_grab',
      data: {},
      now: 1_000,
      ports,
      broadcastAll,
      syncCollider,
      onRejected,
    })

    expect(accepted).toBe(false)
    expect(onRejected).toHaveBeenCalledWith('missing_id')
  })
})

describe('toReplicated', () => {
  it('omits server-only bookkeeping from the wire shape', () => {
    const store = new WorldObjectStore({ now: () => 5_000 })
    store.upsert(makeObject(), { ownerPlayerId: 'player_a' })
    store.claim('crate_1', 'player_a', { x: 0, y: 0, z: 0 })

    const wire = toReplicated(store.get('crate_1')!)
    expect(wire.holderPlayerId).toBe('player_a')
    expect('placementOwnerPlayerId' in wire).toBe(false)
    expect('lastMoveAt' in wire).toBe(false)
    expect('serverAuthoritative' in wire).toBe(false)
  })
})
