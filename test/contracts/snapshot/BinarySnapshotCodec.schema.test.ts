// Audit A.4 — Snapshot binary schema evolution & round-trip integrity.
//
// Pins the binary WORLD_DELTA codec as a complete-or-fallback format: every
// encodable key round-trips with its exact key set, an unknown entity key
// forces `encodeSnapshotBinary` to return null (caller falls back to JSON,
// never silent drop), and float32 position round-trip error is bounded.
//
// The codec already exposes ENCODABLE_ENTITY_KEYS as its single source of
// truth; this suite pins that contract. A formal versioned schema manifest
// (field → version → codec bit) is product-source work flagged in the
// findings — it is NOT added here, per the plan's test-only rule.

import { describe, expect, it } from 'vitest'
import {
  SNAPSHOT_VERSION,
  decodeSnapshotBinary,
  encodeSnapshotBinary,
  isBinarySnapshot,
} from '@shared/contracts'

function positionHashlessMessage(overrides: {
  entities?: Array<Record<string, unknown>>
  tick?: number
  timestamp?: number
} = {}): Parameters<typeof encodeSnapshotBinary>[0] {
  return {
    type: 'WORLD_DELTA',
    schemaVersion: SNAPSHOT_VERSION,
    deltaMode: 'full',
    tick: overrides.tick ?? 100,
    localPlayerId: 'player-1',
    ack: 0,
    lastProcessedInput: 0,
    lastProcessedInputTick: 0,
    timestamp: overrides.timestamp ?? Date.now(),
    entities: overrides.entities ?? [
      { id: 'player-1', position: { x: 100.5, y: 50.25, z: -12.0 } },
    ],
    round: {},
    events: [],
  }
}

describe('BinarySnapshotCodec schema round-trip', () => {
  it('round-trips a full entity record with its exact key set', () => {
    const entity = {
      id: 'mob-7',
      position: { x: 10, y: 1, z: 20 },
      type: 'enemy',
      name: 'stalker',
      velocity: { x: 0.1, y: 0, z: 0.2 },
      rotation: { x: 0, y: 0.5, z: 0 },
      health: 100,
      maxHealth: 100,
      shield: 20,
      maxShield: 50,
      mana: 30,
      maxMana: 30,
      state: 'combat',
      kills: 3,
      deaths: 1,
      level: 5,
      exp: 1250,
      skillCredits: 2,
      skills: { sword: 3 },
      dead: true,
      isCrouching: true,
      isAirborne: true,
      isGrounded: true,
    }

    const encoded = encodeSnapshotBinary(positionHashlessMessage({ entities: [entity] }))
    expect(encoded).not.toBeNull()
    expect(isBinarySnapshot(encoded as Uint8Array)).toBe(true)

    const decoded = decodeSnapshotBinary(encoded as Uint8Array)
    expect(decoded).not.toBeNull()
    expect(decoded!.entities).toHaveLength(1)

    const got = decoded!.entities[0]
    const wantKeys = Object.keys(entity).sort()
    const gotKeys = Object.keys(got).sort()
    // Exact key-set round-trip: nothing added, nothing dropped.
    expect(gotKeys).toEqual(wantKeys)
    expect(got.id).toBe(entity.id)
    expect(got.position).toEqual(entity.position)
    expect(got.health).toBe(entity.health)
    expect(got.skills).toEqual(entity.skills)
  })

  it('round-trips a sparse {id, position} record to exactly those keys', () => {
    const encoded = encodeSnapshotBinary(
      positionHashlessMessage({
        entities: [{ id: 'prop-1', position: { x: 40, y: 0, z: 40 } }],
      }),
    )
    expect(encoded).not.toBeNull()

    const got = decodeSnapshotBinary(encoded as Uint8Array)!.entities[0]
    expect(Object.keys(got).sort()).toEqual(['id', 'position'])
    expect(got.position).toEqual({ x: 40, y: 0, z: 40 })
  })

  it('an unknown entity key forces the encoder to return null (no silent drop)', () => {
    const poisoned = {
      id: 'mob-7',
      position: { x: 10, y: 1, z: 20 },
      equipment: { sword: 'iron' }, // not in ENCODABLE_ENTITY_KEYS
    }

    const encoded = encodeSnapshotBinary(
      positionHashlessMessage({ entities: [poisoned] }),
    )
    expect(encoded).toBeNull()
  })

  it('an entity without position is malformed and returns null', () => {
    const encoded = encodeSnapshotBinary(
      positionHashlessMessage({ entities: [{ id: 'mob-7', type: 'enemy' }] }),
    )
    expect(encoded).toBeNull()
  })

  it('each encodable field combination round-trips exactly (property test)', () => {
    const fields: Array<Record<string, unknown>> = [
      { id: 'a', position: { x: 0, y: 0, z: 0 } },
      { id: 'b', position: { x: 1, y: 2, z: 3 }, health: 7 },
      { id: 'c', position: { x: -5, y: 0.5, z: 9 }, type: 'npc', name: 'guard' },
      { id: 'd', position: { x: 1000, y: 1000, z: 1000 }, velocity: { x: 1, y: 1, z: 1 } },
      { id: 'e', position: { x: 3.14159, y: 2.71828, z: 1.61803 }, rotation: { x: 0, y: 3.14159, z: 0 } },
      { id: 'f', position: { x: 0, y: 0, z: 0 }, exp: 4294967295, skills: { a: 1 } },
    ]

    for (const entity of fields) {
      const encoded = encodeSnapshotBinary(positionHashlessMessage({ entities: [entity] }))
      expect(encoded, `encode failed for ${JSON.stringify(entity)}`).not.toBeNull()

      const decoded = decodeSnapshotBinary(encoded as Uint8Array)!
      const got = decoded.entities[0]
      const wantKeys = Object.keys(entity).sort()
      const gotKeys = Object.keys(got).sort()
      expect(gotKeys).toEqual(wantKeys)
      expect(got.id).toBe(entity.id)
      const gotPos = got.position as { x: number; y: number; z: number }
      const wantPos = entity.position as { x: number; y: number; z: number }
      expect(Math.abs(gotPos.x - wantPos.x)).toBeLessThan(1e-4)
      expect(Math.abs(gotPos.y - wantPos.y)).toBeLessThan(1e-4)
      expect(Math.abs(gotPos.z - wantPos.z)).toBeLessThan(1e-4)
    }
  })

  it('float32 position round-trip error stays below 1e-4 m in gameplay range', () => {
    const positions = [
      { x: 0, y: 0, z: 0 },
      { x: 100.5, y: 50.25, z: -12.0 },
      { x: -999.999, y: 0.001, z: 999.999 },
      { x: 0.0001, y: 0.0002, z: 0.0003 },
      { x: 123.456, y: 78.9, z: 0.123 },
    ]

    for (const position of positions) {
      const encoded = encodeSnapshotBinary(
        positionHashlessMessage({ entities: [{ id: 'p', position }] }),
      )
      expect(encoded).not.toBeNull()

      const got = decodeSnapshotBinary(encoded as Uint8Array)!.entities[0].position as {
        x: number; y: number; z: number
      }
      const error = Math.max(
        Math.abs(got.x - position.x),
        Math.abs(got.y - position.y),
        Math.abs(got.z - position.z),
      )
      expect(error).toBeLessThan(1e-4)
    }
  })

  it('decodes the schema version byte and rejects a foreign version', () => {
    const encoded = encodeSnapshotBinary(positionHashlessMessage())
    expect(encoded).not.toBeNull()

    const decoded = decodeSnapshotBinary(encoded as Uint8Array)!
    expect(decoded.schemaVersion).toBe(SNAPSHOT_VERSION)

    // Tamper the version byte (offset 2 in the fixed header).
    const tampered = new Uint8Array(encoded as Uint8Array)
    tampered[2] = SNAPSHOT_VERSION + 1
    expect(decodeSnapshotBinary(tampered)).toBeNull()
  })

  it('round-trips the v3 life-state fields (code, permille progress, remaining seconds)', () => {
    const entity = {
      id: 'player-9',
      position: { x: 1, y: 2, z: 3 },
      dead: true,
      lifeState: 'DOWNED',
      reviveProgress: 0.5,
      downedRemainingSec: 287,
    }

    const encoded = encodeSnapshotBinary(positionHashlessMessage({ entities: [entity] }))
    expect(encoded).not.toBeNull()

    const got = decodeSnapshotBinary(encoded as Uint8Array)!.entities[0]
    expect(got.lifeState).toBe('DOWNED')
    expect(got.reviveProgress).toBeCloseTo(0.5, 3)
    expect(got.downedRemainingSec).toBe(287)
    expect(got.dead).toBe(true)
  })

  it('omits life-state fields entirely when absent (sparse record stays sparse)', () => {
    const encoded = encodeSnapshotBinary(positionHashlessMessage({
      entities: [{ id: 'player-2', position: { x: 0, y: 1, z: 0 } }],
    }))
    expect(encoded).not.toBeNull()
    const got = decodeSnapshotBinary(encoded as Uint8Array)!.entities[0]
    expect('lifeState' in got).toBe(false)
    expect('reviveProgress' in got).toBe(false)
    expect('downedRemainingSec' in got).toBe(false)
  })

  it('a truncated buffer decodes to null rather than throwing', () => {
    const encoded = encodeSnapshotBinary(positionHashlessMessage()) as Uint8Array
    expect(decodeSnapshotBinary(encoded.subarray(0, 10))).toBeNull()
    expect(decodeSnapshotBinary(new Uint8Array(0))).toBeNull()
  })
})
