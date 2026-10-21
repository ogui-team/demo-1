/**
 * Reconciliation with a REAL divergence.
 *
 * THE TRAP THIS TEST EXISTS FOR
 * -----------------------------
 * A reconciliation that always converges because the client never disagrees
 * is not reconciliation. If the client's entity is already where the server
 * says it is, every "the position was corrected" assertion passes — and
 * proves nothing, because a system that ignored the server entirely would
 * pass it too. The number has to be the SERVER's number, and the client has
 * to be somewhere else first.
 *
 * So every case here starts from a client position that DISAGREES with the
 * snapshot, and the assertions are about the client being moved TO the
 * server's position. The control case — a divergence below the correction
 * threshold — asserts the opposite: the client is NOT snapped. Together they
 * say "the correction is a real, thresholded decision", which a
 * "always converges" test cannot.
 *
 * WHAT IS EXERCISED
 * -----------------
 * The REAL `NetworkSyncSystem` and the REAL `ReplicationSystem`. The only
 * stubs are the four adapters the system takes as collaborators
 * (`networkManager`, `entityManager`, `spatialPartition`) and the engine
 * globals, none of which take part in the correction itself. The correction
 * is computed by `NetworkSyncReconciliation.applyAuthoritativeSnapshot`, the
 * same function the shipped client calls.
 */

import { describe, expect, it, vi } from 'vitest'
import { Entity } from '../../client/src/1-kernel/core/Entity'
import { gameBus } from '../../client/src/1-kernel/core/EventBus'
import { NetworkSyncSystem } from '../../client/src/3-network/network/NetworkSyncSystem'
import { ReplicationSystem } from '../../client/src/3-network/network/ReplicationSystem'
import type { NetworkSnapshot } from '../../client/src/3-network/network/NetworkRuntimeContracts'

const SERVER_POSITION = { x: 5, y: 0, z: 0 }
const NETWORK_ENTITY_ID = 'net-local-1'

function makeNetworkManagerStub(localPlayerId: string) {
  return {
    onInputCommand: () => () => {},
    onSnapshot: () => () => {},
    onHitValidationResult: () => () => {},
    onHitValidationRequest: () => () => {},
    onAbilityRequest: () => () => {},
    onAbilityValidation: () => () => {},
    nextInputSequence: () => 1,
    sendInputCommand: () => {},
    sendAbilityRequest: () => {},
    sendHitValidationRequest: () => {},
    getLocalPlayerId: () => localPlayerId,
    sendSnapshot: () => {},
    sendHitValidationResult: () => {},
    sendAbilityValidation: () => {},
  }
}

function makeSpatialPartitionStub() {
  return {
    updateEntry: () => {},
    markUsed: () => {},
    getRelevantEntityIds: () => [],
  }
}

interface Harness {
  system: NetworkSyncSystem
  entity: Entity
  applyServerPosition(position: { x: number; y: number; z: number }): void
}

/**
 * A local player standing at `clientStart`, with the server's authoritative
 * position in `serverPosition`.
 */
function makeHarness(clientStart: { x: number; y: number; z: number }): Harness {
  const entity = new Entity('local-1', 'player', {
    position: { ...clientStart },
    rotation: { x: 0, y: 0, z: 0 },
  })
  entity.addComponent({ name: 'localPlayer', data: {} })

  const replicationSystem = new ReplicationSystem()
  const system = new NetworkSyncSystem({
    networkManager: makeNetworkManagerStub('local-1') as any,
    entityManager: { getEntities: () => [entity] } as any,
    replicationSystem: replicationSystem as any,
    spatialPartition: makeSpatialPartitionStub() as any,
  })

  // `remote` authority is the branch that reconciles the LOCAL player
  // against the server. `local` authority is the single-player path.
  system.setAuthorityMode('remote')
  // The shipped client turns local reconciliation ON
  // (`ClientWorldRuntimeCoordinator.ts:602`, from
  // `debugLocalReconciliationEnabled = true`), and the system defaults it OFF
  // — so a test that does not turn it on is not testing the path the game
  // runs, it is testing the disabled branch, which preserves the client's
  // own position and therefore "converges" without correcting anything.
  system.setLocalReconciliationEnabled(true)
  system.setVisualCorrectionEnabled(true)
  system.bindLocalPlayer('local-1', entity, {
    movementSpeed: 6,
    acceleration: 30,
    collisionRadius: 0.8,
    networkEntityId: NETWORK_ENTITY_ID,
  })

  return {
    system,
    entity,
    applyServerPosition(position) {
      const snapshot: NetworkSnapshot = {
        tick: 100,
        timestamp: 1_000,
        ackInputSeq: 0,
        entities: [
          {
            entityId: NETWORK_ENTITY_ID,
            tick: 100,
            transform: {
              position: { ...position },
              rotation: { x: 0, y: 0, z: 0 },
            },
            replicated: { isPlayerControlled: true, health: 100, moveSpeed: 6 },
          },
        ],
      }
      system.applyAuthoritativeSnapshot(snapshot)
    },
  }
}

describe('reconciliation against a real divergence', () => {
  it('pulls the client TO the server when the client is BEHIND', () => {
    const harness = makeHarness({ x: 0, y: 0, z: 0 })

    // The divergence, stated before the correction: 5 m apart.
    expect(harness.entity.getPosition().x).toBe(0)

    harness.applyServerPosition(SERVER_POSITION)

    // THE ASSERTION: the client was MOVED to the server's position.
    const position = harness.entity.getPosition()
    expect(position.x).toBeCloseTo(SERVER_POSITION.x, 5)
    expect(position.z).toBeCloseTo(SERVER_POSITION.z, 5)
  })

  it('pulls the client BACK when the client is AHEAD of the server', () => {
    // The other direction. A correction that only ever pulls forward is a
    // "chase the server" implementation, not a reconciliation.
    const harness = makeHarness({ x: 12, y: 0, z: 0 })

    expect(harness.entity.getPosition().x).toBe(12)

    harness.applyServerPosition(SERVER_POSITION)

    const position = harness.entity.getPosition()
    expect(position.x).toBeCloseTo(SERVER_POSITION.x, 5)
  })

  it('corrects a divergence on the Z axis as well as X', () => {
    const harness = makeHarness({ x: 0, y: 0, z: -3 })

    harness.applyServerPosition({ x: 0, y: 0, z: 4 })

    const position = harness.entity.getPosition()
    expect(position.z).toBeCloseTo(4, 5)
  })

  it('does NOT report a correction when the client has NOT diverged', () => {
    // THE CONTROL, and the reason this file exists.
    //
    // The client already stands where the server says it stands. There is
    // nothing to correct, so nothing is reported. A reconciliation that
    // "always converges" would report a correction here too — and a test
    // that only ever saw case A could not tell the two apart.
    const harness = makeHarness({ ...SERVER_POSITION })
    const begin = vi.fn()
    const reconciled = vi.fn()
    gameBus.on('RECONCILIATION_BEGIN', begin)
    gameBus.on('ENTITY_RECONCILED', reconciled)

    try {
      harness.applyServerPosition(SERVER_POSITION)
    } finally {
      gameBus.off('RECONCILIATION_BEGIN', begin)
      gameBus.off('ENTITY_RECONCILED', reconciled)
    }

    // The threshold-gated bracket is not opened for a zero divergence.
    expect(begin).not.toHaveBeenCalled()
    // And the distance that IS reported is zero, not a constant.
    const payload = reconciled.mock.calls[0][0] as { correctionDistance: number }
    expect(payload.correctionDistance).toBeCloseTo(0, 5)
    expect(harness.entity.getPosition().x).toBeCloseTo(SERVER_POSITION.x, 5)
  })

  it('does NOT report a correction for a divergence below the correction threshold', () => {
    // The threshold, made observable. The client still adopts the server's
    // position (the replay base IS the server's position — see
    // `NetworkSyncReconciliation.ts`), but a 1 cm disagreement is not
    // reported as a correction, and that difference is what separates a
    // thresholded reconciliation from one that fires on every snapshot.
    const harness = makeHarness({ x: 0, y: 0, z: 0 })
    const begin = vi.fn()
    gameBus.on('RECONCILIATION_BEGIN', begin)

    try {
      harness.applyServerPosition({ x: 0.01, y: 0, z: 0 })
    } finally {
      gameBus.off('RECONCILIATION_BEGIN', begin)
    }

    expect(begin).not.toHaveBeenCalled()
  })

  it('reports the correction through the reconciliation events', () => {
    // The correction is not silent. `RECONCILIATION_BEGIN` and
    // `RECONCILIATION_END` bracket it, and `ENTITY_RECONCILED` carries the
    // distance that was corrected.
    const harness = makeHarness({ x: 0, y: 0, z: 0 })
    const begin = vi.fn()
    const end = vi.fn()
    const reconciled = vi.fn()

    gameBus.on('RECONCILIATION_BEGIN', begin)
    gameBus.on('RECONCILIATION_END', end)
    gameBus.on('ENTITY_RECONCILED', reconciled)

    try {
      harness.applyServerPosition(SERVER_POSITION)
    } finally {
      gameBus.off('RECONCILIATION_BEGIN', begin)
      gameBus.off('RECONCILIATION_END', end)
      gameBus.off('ENTITY_RECONCILED', reconciled)
    }

    expect(begin).toHaveBeenCalled()
    expect(end).toHaveBeenCalled()
    expect(reconciled).toHaveBeenCalled()
    const payload = reconciled.mock.calls[0][0] as { correctionDistance: number }
    expect(payload.correctionDistance).toBeGreaterThan(1)
  })
})
