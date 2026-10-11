/**
 * The SNAPSHOT_ENTITY_DELTA / SNAPSHOT_BINARY defaults, pinned.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Both flags shipped "opt-in, default off, until the team flip". On 2026-10-11
 * the flip happened: the two-client measurement that the flag's own docblock
 * said was outstanding was taken against the default-port server, and it cleared
 * the bar the docblock had set — WORLD_DELTA 46.18 KB/s off, 19.13 KB/s with
 * delta, 11.77 KB/s with delta + binary (see the flip note in
 * SnapshotBroadcast.ts).
 *
 * Flipping a default with nothing that asserts it is the cheapest possible way
 * to lose it. Nothing in the encoding path notices, no pre-existing test failed
 * when the defaults changed, and the next reader of `process.env` would
 * reasonably assume the flags still opt IN.
 *
 * THREE THINGS THE FIRST DRAFTS OF THIS TEST GOT WRONG
 * ---------------------------------------------------
 * 1. It asserted the FIRST frame is binary. It is not and cannot be: the
 *    snapshot store starts empty, every record is a full record, and the codec's
 *    completeness guard falls back to JSON for anything it cannot encode. That is
 *    the documented behaviour the audit recorded ("binary-alone 0 % binary") and
 *    the reason the two switches only pay together.
 * 2. It managed the two env vars from two separate `describe` blocks with
 *    inherited `beforeEach` state, and the suite came out ORDER-DEPENDENT: red on
 *    its first run, green on the next three, with only a `console.log` added in
 *    between. A default-pinning test that is sometimes red is worse than none,
 *    because it teaches everyone to re-run rather than to read. Every case below
 *    now sets BOTH variables explicitly.
 * 3. It treated the payload as a string and called `.startsWith` on it. The
 *    binary branch hands `sendToPlayer` a `Buffer`, not a string, so the
 *    assertion threw `TypeError: second.startsWith is not a function` — a test
 *    failing for a reason that had nothing to do with the flag. Everything below
 *    is byte-level, so it cannot be fooled by which JS type the payload arrived
 *    as. That the two branches deliver different types is itself pinned.
 *
 * The flags are read once at module load, so each case calls `vi.resetModules()`
 * and re-imports after setting the environment.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { decodeSnapshotBinary, SNAPSHOT_MAGIC } from '@shared/contracts'

const DELTA = 'SNAPSHOT_ENTITY_DELTA'
const BINARY = 'SNAPSHOT_BINARY'

const ORIGINAL_DELTA = process.env[DELTA]
const ORIGINAL_BINARY = process.env[BINARY]

type BroadcastModule = typeof import('../../server/src/snapshot/SnapshotBroadcast')

/** Payload as whatever `sendToPlayer` received it: a Buffer or a string. */
type Payload = string | Buffer

async function loadBroadcast(): Promise<BroadcastModule> {
  vi.resetModules()
  return import('../../server/src/snapshot/SnapshotBroadcast')
}

const A_PLAYER = {
  id: 'player-1',
  type: 'player',
  position: { x: 1, y: 0, z: 2 },
  rotation: { x: 0, y: 0, z: 0 },
  health: 80,
  name: 'Hero',
}

/** Sends N frames for one player against one store; frame 1 is a full record. */
function sendFrames(mod: BroadcastModule, frames: number): Payload[] {
  const sent: Payload[] = []
  const snapshots = new Map<string, Map<string, Record<string, unknown>>>()
  const player = { id: 'player-1', position: { x: 0, y: 0, z: 0 } }
  for (let tick = 1; tick <= frames; tick++) {
    mod.broadcastWorldDelta({
      tick,
      timestamp: 1000 * tick,
      round: null,
      events: [],
      players: [player],
      entities: [A_PLAYER] as never,
      snapshots,
      snapshotDiagnostics: mod.createInitialSnapshotDiagnostics(),
      relevanceRadius: 0,
      canSendToPlayer: () => true,
      sendToPlayer: (_p, payload) => sent.push(payload as Payload),
      lastProcessedInputSeqForPlayer: () => 0,
      lastProcessedInputTickForPlayer: () => 0,
      cloneStatusMovementModifier: (m) => m,
      statusMovementModifiersEqual: () => true,
    })
  }
  return sent
}

/** Byte view, independent of whether the branch produced a Buffer or a string. */
function bytes(payload: Payload): Buffer {
  return Buffer.isBuffer(payload) ? payload : Buffer.from(payload as string, 'binary')
}

/** The JSON branch and the binary branch deliver DIFFERENT JS TYPES. */
const asText = (payload: Payload): string =>
  typeof payload === 'string' ? payload : payload.toString('binary')

/**
 * Sets both flags and returns two payloads.
 *
 * `'unset'` deletes the variable — the default under test — and anything else
 * sets it. Spelling the environment at the call site is what makes these cases
 * independent of each other's order.
 */
async function twoFramesWith(values: {
  delta?: 'unset' | '0' | 'false'
  binary?: 'unset' | '0' | 'false'
}): Promise<Payload[]> {
  if (values.delta === 'unset') delete process.env[DELTA]
  else if (values.delta !== undefined) process.env[DELTA] = values.delta

  if (values.binary === 'unset') delete process.env[BINARY]
  else if (values.binary !== undefined) process.env[BINARY] = values.binary

  const mod = await loadBroadcast()
  return sendFrames(mod, 2)
}

const restore = (key: string, value: string | undefined): void => {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}

afterAll(() => {
  restore(DELTA, ORIGINAL_DELTA)
  restore(BINARY, ORIGINAL_BINARY)
})

afterEach(() => {
  vi.resetModules()
  restore(DELTA, ORIGINAL_DELTA)
  restore(BINARY, ORIGINAL_BINARY)
})

describe('snapshot flags: DELTA is on by default', () => {
  it('sends a delta record on the second frame when the variable is unset', async () => {
    // binary forced off so the delta SHAPE is observable. This case is about the
    // delta flag, not about the codec.
    const [, second] = await twoFramesWith({ delta: 'unset', binary: '0' })
    const entities = JSON.parse(asText(second!)).entities as Array<Record<string, unknown>>
    // An unchanged entity ships as id + position; the stripped fields are the
    // evidence, so their absence is the assertion.
    expect(Object.keys(entities[0]!).sort()).toEqual(['id', 'position'])
  })

  it('restores the full record with SNAPSHOT_ENTITY_DELTA=0', async () => {
    const [, second] = await twoFramesWith({ delta: '0', binary: '0' })
    const entities = JSON.parse(asText(second!)).entities as Array<Record<string, unknown>>
    // The same fields the case above proves are stripped, so the two cases
    // cannot both pass against one code path.
    expect(Object.keys(entities[0]!)).toContain('health')
    expect(Object.keys(entities[0]!)).toContain('name')
  })
})

describe('snapshot flags: BINARY is on by default', () => {
  it('sends the second frame as a binary frame when the variable is unset', async () => {
    const [, second] = await twoFramesWith({ delta: 'unset', binary: 'unset' })
    expect(bytes(second!)[0]).not.toBe(0x7b) // '{'
    // The codec's own magic, read out of the payload rather than assumed.
    expect(bytes(second!).readUInt16LE(0)).toBe(SNAPSHOT_MAGIC)
  })

  it('delivers the binary branch as a Buffer, not a string', async () => {
    // Pinned because the JSON branch hands over a string, and a consumer that
    // assumed one shape for both is exactly the bug this file's third draft hit.
    const [, second] = await twoFramesWith({ delta: 'unset', binary: 'unset' })
    expect(Buffer.isBuffer(second)).toBe(true)
  })

  it('emits a binary frame the client codec can decode, delta intact', async () => {
    const [, second] = await twoFramesWith({ delta: 'unset', binary: 'unset' })
    const decoded = decodeSnapshotBinary(bytes(second!))
    expect(decoded).not.toBeNull()
    expect(decoded!.entities).toHaveLength(1)
    // The client's view of the server's delta record: id and position, not the
    // stripped fields.
    const entity = decoded!.entities[0] as Record<string, unknown>
    expect(Object.keys(entity).sort()).toEqual(['id', 'position'])
  })

  it('restores JSON with SNAPSHOT_BINARY=0', async () => {
    const [, second] = await twoFramesWith({ delta: 'unset', binary: '0' })
    expect(typeof second).toBe('string')
    expect(asText(second!).startsWith('{')).toBe(true)
  })

  it('falls back to JSON on the FIRST frame, by the completeness guard', async () => {
    // Frame 1 is a full record, which the codec cannot encode. That is the
    // documented reason the binary path earns nothing until delta is on — and the
    // reason the two switches were flipped together. Pinned so nobody "fixes" the
    // guard later and silently breaks the fallback contract.
    const [first] = await twoFramesWith({ delta: 'unset', binary: 'unset' })
    expect(typeof first).toBe('string')
    expect(asText(first!).startsWith('{')).toBe(true)
  })
})

describe('snapshot flags: the spellings an operator actually types', () => {
  it('treats "false" as off on the DELTA flag, not as a truthy string', async () => {
    const [, second] = await twoFramesWith({ delta: 'false', binary: '0' })
    const entities = JSON.parse(asText(second!)).entities as Array<Record<string, unknown>>
    expect(Object.keys(entities[0]!)).toContain('health')
  })

  it('treats "false" as off on the BINARY flag', async () => {
    const [, second] = await twoFramesWith({ delta: 'unset', binary: 'false' })
    expect(typeof second).toBe('string')
    expect(asText(second!).startsWith('{')).toBe(true)
  })
})
