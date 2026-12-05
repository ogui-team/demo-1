// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  VoiceChatSystem,
  type VoiceChatSignalIn,
  type VoiceChatSignalOut,
} from '@engine/gameplay/systems/voice/VoiceChatSystem'
import { getEngineLogger } from '../../client/src/0-foundation/logging/EngineLogger'

// The logger owns the console sink now. Raw console spies cannot assert on
// it: the sink prepends %c styling args, and the one-second dedup window
// collapses identical lines process-wide — a repeat emits nothing, then an
// (xN) line when the window flushes. These helpers read the logger's own
// ring buffer and flush the window first, so a count is a count.
function warnTotal(category: string): number {
  getEngineLogger().flushDedup()
  return getEngineLogger()
    .getRecentLogs(250)
    .filter((line) => line.includes(`] WARN [${category}]`))
    .reduce((sum, line) => {
      const count = Number(/\(x(\d+)\)\s*$/.exec(line)?.[1] ?? 1)
      // A message that repeats inside the dedup window emits its first
      // occurrence live as `(x1)`, then a `(xN)` tally whose N counts that
      // first occurrence too. Add N-1 for a tally line so a repeat adds one,
      // not two — otherwise three identical warns read as four.
      return sum + (count > 1 ? count - 1 : count)
    }, 0)
}

/**
 * VOICE CHAT WO-1 — signaling + first audible remote stream (2D).
 *
 * Five acceptance cases from `docs/VOICE_CHAT_PLAN.md` §2:
 *
 *   1. offer → answer completes the handshake state machine
 *   2. remote stream event → MediaStreamSource + GainNode created
 *      (asserted through fake AudioContext node counters, and NO panner —
 *       WO-1 is non-positional, so a panner here would mean WO-2 leaked in)
 *   3. shutdown() → every pc.close() AND every MediaStreamTrack.stop()
 *      (the visible browser-mic-indicator leak is the failure this pins)
 *   4. malformed signal JSON → warn, no throw, state unchanged
 *   5. server relay unit: only the target socket is reached, self-send is
 *      dropped, a 50-candidate burst under the rule passes, over the rule
 *      yields RATE_LIMITED
 *
 * The client half runs against a fake RTCPeerConnection and a fake
 * getUserMedia port (precedent: `test/gameplay/AudioVoiceBudget.test.ts`
 * fakes AudioContext). The system takes every external dependency as an
 * injected port, so the whole state machine is drivable without a network.
 */

// ── client-side fakes ────────────────────────────────────────────────────────

let pcInstances: FakeRTCPeerConnection[] = []
let audioContexts: FakeAudioContext[] = []

class FakeRTCPeerConnection {
  signalingState = 'stable'
  localDescription: { type: string; sdp?: string } | null = null
  remoteDescription: { type: string; sdp?: string } | null = null
  onicecandidate: ((event: { candidate: unknown }) => void) | null = null
  ontrack: ((event: { streams: unknown[]; track: unknown }) => void) | null = null
  closed = 0
  addedTracks: unknown[] = []
  addedCandidates: unknown[] = []

  constructor(_config: unknown) {
    pcInstances.push(this)
  }

  async createOffer(): Promise<{ type: string; sdp: string }> {
    return { type: 'offer', sdp: 'v=0 fake-offer' }
  }

  async createAnswer(): Promise<{ type: string; sdp: string }> {
    return { type: 'answer', sdp: 'v=0 fake-answer' }
  }

  async setLocalDescription(description: { type: string; sdp?: string }): Promise<void> {
    this.localDescription = description
    this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable'
  }

  async setRemoteDescription(description: { type: string; sdp?: string }): Promise<void> {
    this.remoteDescription = description
    this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable'
  }

  async addIceCandidate(candidate: unknown): Promise<void> {
    this.addedCandidates.push(candidate)
  }

  addTrack(track: unknown): void {
    this.addedTracks.push(track)
  }

  close(): void {
    this.closed += 1
    this.signalingState = 'closed'
  }
}

class FakeAudioContext {
  state = 'suspended'
  destination: Record<string, unknown> = {}
  sources: Array<{ stream: unknown; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = []
  gains: Array<{ gain: { value: number }; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = []
  panners: unknown[] = []
  closeCalls = 0

  constructor() {
    audioContexts.push(this)
  }

  createMediaStreamSource(stream: unknown): FakeAudioContext['sources'][number] {
    const node = { stream, connect: vi.fn(), disconnect: vi.fn() }
    this.sources.push(node)
    return node
  }

  createGain(): FakeAudioContext['gains'][number] {
    const node = { gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }
    this.gains.push(node)
    return node
  }

  createPanner(): unknown {
    const node = {}
    this.panners.push(node)
    return node
  }

  async resume(): Promise<void> {
    this.state = 'running'
  }

  async close(): Promise<void> {
    this.closeCalls += 1
    this.state = 'closed'
  }
}

interface FakeTrack {
  kind: string
  stop: ReturnType<typeof vi.fn>
}

interface FakeStream {
  getTracks: () => FakeTrack[]
}

function fakeStream(): FakeStream {
  const tracks: FakeTrack[] = [
    { kind: 'audio', stop: vi.fn() },
    { kind: 'audio', stop: vi.fn() },
  ]
  return { getTracks: () => tracks }
}

/** One client node: a system plus the harness that stands in for its peer. */
interface VoiceNode {
  id: string
  sys: VoiceChatSystem
  sent: VoiceChatSignalOut[]
  handler: ((signal: VoiceChatSignalIn) => void) | null
  stream: FakeStream
  remote: Array<{ peerId: string; stream: unknown }>
  deliverTo: VoiceNode | null
  getLocalStream: Mock<() => Promise<MediaStream>>
}

function makeNode(id: string): VoiceNode {
  const node = {
    id,
    sent: [] as VoiceChatSignalOut[],
    handler: null,
    stream: fakeStream(),
    remote: [] as VoiceNode['remote'],
    deliverTo: null as VoiceNode | null,
  } as unknown as VoiceNode

  node.getLocalStream = vi.fn(async () => node.stream as unknown as MediaStream)

  node.sys = new VoiceChatSystem({
    sendSignal: (signal) => {
      node.sent.push(signal)
      // Cross-wired delivery: exactly what the server relay does, minus the
      // network. The `from` stamp is the SENDER's id, server-side semantics.
      const target = node.deliverTo
      if (!target?.handler) return
      void target.handler({ kind: signal.kind, from: node.id, payload: signal.payload })
    },
    onSignal: (handler) => {
      node.handler = handler as VoiceNode['handler']
      return () => {
        node.handler = null
      }
    },
    getLocalStream: () => node.getLocalStream() as Promise<MediaStream>,
    getLocalPeerId: () => node.id,
    onRemoteStream: (peerId, stream) => {
      node.remote.push({ peerId, stream })
    },
  })
  node.sys.start()
  return node
}

function wire(a: VoiceNode, b: VoiceNode): void {
  a.deliverTo = b
  b.deliverTo = a
}

/** Let the fire-and-forget `void handleSignal(...)` chains settle. */
async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

/** The one real user gesture the mic gate waits for. */
async function grantGesture(): Promise<void> {
  window.dispatchEvent(new Event('pointerdown'))
  await tick()
}

async function handshake(): Promise<[VoiceNode, VoiceNode, FakeRTCPeerConnection, FakeRTCPeerConnection]> {
  // ids chosen so the smaller id (`a`) is the deterministic offerer.
  const a = makeNode('peer_aaa')
  const b = makeNode('peer_bbb')
  wire(a, b)
  await grantGesture()
  a.sys.connectTo('peer_bbb')
  await tick()
  return [a, b, pcInstances[pcInstances.length - 2], pcInstances[pcInstances.length - 1]]
}

// ── mocks required to import the real server module ─────────────────────────

vi.hoisted(() => {
  process.env.SERVER_HTTP_URL = 'https://demo-lzj1.onrender.com/'
  process.env.RENDER_EXTERNAL_URL = ''
  process.env.ALLOWED_ORIGINS = ''
  return null
})

vi.mock('express', () => {
  const app = {
    use: vi.fn(),
    get: vi.fn(),
    post: vi.fn(),
    static: vi.fn(() => app),
  }
  const router = {
    use: vi.fn(),
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    put: vi.fn(),
  }
  const express = Object.assign(vi.fn(() => app), {
    json: vi.fn(() => vi.fn()),
    static: app.static,
    Router: vi.fn(() => router),
  })
  return { default: express, Router: express.Router }
})

vi.mock('ws', () => {
  class WebSocket {
    static OPEN = 1
  }
  class WebSocketServer {
    on = vi.fn()
    constructor(_opts: unknown) {}
  }
  return { WebSocketServer, WebSocket }
})

vi.mock('http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('http')>()
  return {
    ...actual,
    createServer: vi.fn(() => ({ listen: vi.fn() })),
  }
})

vi.mock('../../server/src/core/GameSession', () => ({
  GameSession: class {
    constructor(_room: any, _tick: number) {}
    getProtocolHandshake() { return { collisionAuthority: { version: 1, checksum: 'ok' }, snapshotSchemaVersion: 1 } }
    start() {}
    addPlayer(_ws: any, _id: string, _name: string, _appearance: unknown) {}
  },
  sanitizePlayerAppearancePayload: vi.fn((value: unknown) => (typeof value === 'object' && value ? value as Record<string, unknown> : null)),
}))

vi.mock('../../server/src/system/LobbyManager', () => ({
  LobbyManager: class {
    onGameStart = vi.fn()
    listRooms = vi.fn(() => [])
    getRoom = vi.fn(() => undefined)
    getRoomForWs = vi.fn(() => undefined)
    getOrCreateRoom = vi.fn(() => ({ id: 'auto', selectedMap: 'map_default', selectedMode: 'ffa', players: new Map(), maxPlayers: 8, status: 'waiting', killLimit: 10, roundDurationSec: 180 }))
  },
}))

vi.mock('../../server/src/collision/CollisionAuthoritySystem', () => ({
  CollisionAuthoritySystem: class {
    constructor(_mapId: string, _roomId: string) {}
    getHandshake() { return { version: 1, checksum: 'abc' } }
  },
}))

vi.mock('../../server/src/system/InventoryManager', () => ({
  inventoryManager: {
    getOrCreate: vi.fn(() => ({})),
    evict: vi.fn(),
    giveItem: vi.fn(() => ({ ok: false, reason: 'unreachable in this test' })),
    giveInstance: vi.fn(() => ({ ok: false, reason: 'unreachable in this test' })),
  },
  // The module gained this export after the mock was written; a mock that
  // misses an export the imported graph reads fails at load, not at use.
  setInventoryPersistence: vi.fn(),
}))

vi.mock('../../server/src/snapshot/SnapshotContract', () => ({ SNAPSHOT_SCHEMA_VERSION: 1 }))
vi.mock('../../server/src/data/itemCatalog', () => ({ ITEM_CATALOG: [] }))
vi.mock('../../server/src/system/RuntimeMetricsStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/src/system/RuntimeMetricsStore')>()
  return {
    ...actual,
    getLatestRuntimeMetrics: vi.fn(() => null),
    saveRuntimeMetrics: vi.fn(() => []),
  }
})

import { classifyRateLimitKey, consumeRateLimit, relayVoiceSignal } from '../../server/src/index'

// ── lifecycle ────────────────────────────────────────────────────────────────

let warnSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  pcInstances = []
  audioContexts = []
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  ;(globalThis as Record<string, unknown>).RTCPeerConnection = FakeRTCPeerConnection
  ;(globalThis as Record<string, unknown>).AudioContext = FakeAudioContext
})

afterEach(() => {
  vi.restoreAllMocks()
  delete (globalThis as Record<string, unknown>).RTCPeerConnection
  delete (globalThis as Record<string, unknown>).AudioContext
})

// ── 1. handshake ─────────────────────────────────────────────────────────────

describe('voice chat WO-1: signaling handshake', () => {
  it('completes offer → answer with exactly one offerer per pair', async () => {
    const [a, b, pcA, pcB] = await handshake()

    // The smaller session id offers; the other answers and never offers.
    expect(a.sent.map((s) => s.kind)).toEqual(['offer'])
    expect(b.sent.map((s) => s.kind)).toEqual(['answer'])
    expect(a.sent[0].to).toBe('peer_bbb')
    expect(b.sent[0].to).toBe('peer_aaa')

    // Both sides of the state machine landed on a stable, fully-described
    // connection — that is what "handshake completes" means here.
    expect(pcA.localDescription?.type).toBe('offer')
    expect(pcA.remoteDescription?.type).toBe('answer')
    expect(pcA.signalingState).toBe('stable')
    expect(pcB.remoteDescription?.type).toBe('offer')
    expect(pcB.localDescription?.type).toBe('answer')
    expect(pcB.signalingState).toBe('stable')

    // Each side published its local tracks into its own connection.
    expect(pcA.addedTracks.length).toBe(a.stream.getTracks().length)
    expect(pcB.addedTracks.length).toBe(b.stream.getTracks().length)
    expect(a.sys.hasLocalMic()).toBe(true)
    expect(b.sys.hasLocalMic()).toBe(true)

    a.sys.shutdown()
    b.sys.shutdown()
  })

  it('does not call getUserMedia before the user gesture', async () => {
    const a = makeNode('peer_aaa')
    const b = makeNode('peer_bbb')
    wire(a, b)

    await tick()
    expect(a.getLocalStream).not.toHaveBeenCalled()
    expect(a.sys.hasLocalMic()).toBe(false)

    await grantGesture()
    expect(a.getLocalStream).toHaveBeenCalledTimes(1)
    expect(b.getLocalStream).toHaveBeenCalledTimes(1)

    a.sys.shutdown()
    b.sys.shutdown()
  })

  it('queues an offer that arrives before the local mic is ready and answers it after', async () => {
    // a FIRST, and its gesture before b exists: b's gate is still armed when
    // the offer lands, which is exactly the "offer before mic" ordering.
    const a = makeNode('peer_aaa')
    window.dispatchEvent(new Event('pointerdown'))
    await tick()
    expect(a.sys.hasLocalMic()).toBe(true)

    const b = makeNode('peer_bbb')
    wire(a, b)
    expect(b.sys.hasLocalMic()).toBe(false)

    a.sys.connectTo('peer_bbb')
    await tick()
    expect(a.sent.map((s) => s.kind)).toEqual(['offer'])
    expect(b.sent).toEqual([])

    // b's gesture lands → the pending offer drains and the answer goes out.
    window.dispatchEvent(new Event('keydown'))
    await tick()
    expect(b.sys.hasLocalMic()).toBe(true)
    expect(b.sent.map((s) => s.kind)).toEqual(['answer'])
    expect(pcInstances).toHaveLength(2)

    a.sys.shutdown()
    b.sys.shutdown()
  })
})

// ── 2. remote stream → audio nodes ───────────────────────────────────────────

describe('voice chat WO-1: remote stream playback (2D)', () => {
  it('turns a remote track into one source + one gain wired to the destination, and no panner', async () => {
    const [a, b, , pcB] = await handshake()

    const remoteStream = fakeStream()
    pcB.ontrack?.({ streams: [remoteStream], track: { kind: 'audio' } })
    await tick()

    // Both nodes built a context when their mic landed; the one that RECEIVED
    // the track is the one that must now carry the source + gain.
    const ctx = audioContexts.find((candidate) => candidate.sources.length > 0)
    expect(ctx, 'no source node was created for the remote track').toBeTruthy()
    expect(ctx!.sources).toHaveLength(1)
    expect(ctx!.gains).toHaveLength(1)
    // 2D: a PannerNode here would mean WO-2's positional audio leaked backwards
    // into WO-1's non-positional stage.
    expect(ctx!.panners).toHaveLength(0)

    expect(ctx!.sources[0].connect).toHaveBeenCalledWith(ctx!.gains[0])
    expect(ctx!.gains[0].connect).toHaveBeenCalledWith(ctx!.destination)

    // The observability port fired on the RECEIVING side with the peer id the
    // relay would stamp (`from`), not a client-invented one.
    expect(b.remote).toEqual([{ peerId: 'peer_aaa', stream: remoteStream }])
    expect(a.remote).toHaveLength(0)

    a.sys.shutdown()
    b.sys.shutdown()
    // The playback context is released with the system, not left parked.
    expect(ctx!.closeCalls).toBe(1)
  })
})

// ── 3. disposal ──────────────────────────────────────────────────────────────

describe('voice chat WO-1: shutdown disposal', () => {
  it('closes every RTCPeerConnection and stops every local track', async () => {
    const [a, b, pcA, pcB] = await handshake()
    pcB.ontrack?.({ streams: [fakeStream()], track: { kind: 'audio' } })
    await tick()

    expect(pcInstances).toHaveLength(2)

    const warnBaseline = warnTotal('VoiceChat')
    a.sys.shutdown()

    // pc.close() — both connections, one shutdown each.
    expect(pcA.closed).toBe(1)
    // Every track of the local stream, not just the first.
    for (const track of a.stream.getTracks()) {
      expect(track.stop).toHaveBeenCalledTimes(1)
    }
    // The signal listener is off: a late inbound message cannot resurrect it.
    expect(a.handler).toBeNull()

    // Idempotent — a second shutdown must not re-close or throw.
    a.sys.shutdown()
    expect(pcA.closed).toBe(1)
    expect(warnTotal('VoiceChat')).toBe(warnBaseline)

    b.sys.shutdown()
    expect(pcB.closed).toBe(1)
    for (const track of b.stream.getTracks()) {
      expect(track.stop).toHaveBeenCalledTimes(1)
    }
    expect(b.handler).toBeNull()
  })

  it('ignores a signal that arrives after shutdown (state cannot move again)', async () => {
    const [a, b] = await handshake()
    const pcCount = pcInstances.length
    const warnBaseline = warnTotal('VoiceChat')
    a.sys.shutdown()
    b.sys.shutdown()

    await a.sys.handleSignal({
      kind: 'offer',
      from: 'peer_bbb',
      payload: JSON.stringify({ type: 'offer', sdp: 'late' }),
    })
    await tick()

    expect(pcInstances).toHaveLength(pcCount)
    expect(a.sys.getConnectedPeerIds()).toEqual([])
    expect(warnTotal('VoiceChat')).toBe(warnBaseline)
  })
})

// ── 4. malformed input ───────────────────────────────────────────────────────

describe('voice chat WO-1: malformed signals', () => {
  it('warns on unparseable / structurally invalid payloads without throwing or moving state', async () => {
    const a = makeNode('peer_aaa')
    const b = makeNode('peer_bbb')
    wire(a, b)
    await grantGesture()

    const pcCount = pcInstances.length
    const sentCount = a.sent.length
    const warnBaseline = warnTotal('VoiceChat')

    await expect(
      a.sys.handleSignal({ kind: 'offer', from: 'peer_bbb', payload: '{not json' }),
    ).resolves.toBeUndefined()
    await expect(
      a.sys.handleSignal({ kind: 'bogus' as never, from: 'peer_bbb', payload: '{}' }),
    ).resolves.toBeUndefined()
    await expect(
      a.sys.handleSignal({ kind: 'offer', from: '', payload: '{}' }),
    ).resolves.toBeUndefined()
    await expect(
      a.sys.handleSignal({ kind: 'offer', from: 'peer_bbb', payload: 42 as never }),
    ).resolves.toBeUndefined()

    expect(warnTotal('VoiceChat')).toBe(warnBaseline + 4)
    expect(pcInstances).toHaveLength(pcCount)
    expect(a.sys.getConnectedPeerIds()).toEqual([])
    expect(a.sent).toHaveLength(sentCount)

    // The system is not poisoned: a well-formed signal right after the bad
    // ones still completes the handshake.
    await a.sys.handleSignal({
      kind: 'offer',
      from: 'peer_bbb',
      payload: JSON.stringify({ type: 'offer', sdp: 'v=0' }),
    })
    await tick()
    expect(a.sent.filter((s) => s.kind === 'answer')).toHaveLength(1)

    a.sys.shutdown()
    b.sys.shutdown()
  })
})

// ── 5. server relay + rate limit ─────────────────────────────────────────────

describe('voice chat WO-1: server relay + rate limit', () => {
  function fakeWs(): { readyState: number; send: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> } {
    return { readyState: 1, send: vi.fn(), close: vi.fn() }
  }

  function fakeRoom() {
    const ws1 = fakeWs()
    const ws2 = fakeWs()
    const ws3 = fakeWs()
    const players = new Map<string, { ws: ReturnType<typeof fakeWs>; accountId?: string }>([
      ['p1', { ws: ws1, accountId: 'acct_1' }],
      ['p2', { ws: ws2, accountId: 'acct_2' }],
      ['p3', { ws: ws3 }],
    ])
    return { room: { players }, ws1, ws2, ws3 }
  }

  const candidate = (n: number) => JSON.stringify({ candidate: `cand-${n}`, sdpMid: '0' })

  it('forwards ONLY to the addressed socket — no echo to the sender, no broadcast', () => {
    const { room, ws1, ws2, ws3 } = fakeRoom()

    const forwarded = relayVoiceSignal(room as never, ws1 as never, {
      to: 'p2',
      kind: 'candidate',
      payload: candidate(1),
    })

    expect(forwarded).toBe(true)
    expect(ws1.send).not.toHaveBeenCalled()
    expect(ws3.send).not.toHaveBeenCalled()
    expect(ws2.send).toHaveBeenCalledTimes(1)

    const message = JSON.parse(ws2.send.mock.calls[0][0] as string)
    expect(message.type).toBe('VOICE_SIGNAL')
    expect(message.kind).toBe('candidate')
    expect(message.payload).toBe(candidate(1))
    // `from` is STAMPED from the sender's seat — the client cannot supply it,
    // and a spoofed field in the inbound message must not survive.
    expect(message.from).toBe('p1')
    expect('to' in message).toBe(false)
  })

  it('resolves the target by account id when the peer is addressed in that space', () => {
    const { room, ws1, ws2 } = fakeRoom()
    const forwarded = relayVoiceSignal(room as never, ws1 as never, {
      to: 'acct_2',
      kind: 'offer',
      payload: JSON.stringify({ type: 'offer', sdp: 'x' }),
    })
    expect(forwarded).toBe(true)
    expect(ws2.send).toHaveBeenCalledTimes(1)
    expect(ws1.send).not.toHaveBeenCalled()
  })

  it('drops a self-addressed signal instead of echoing the offer back to its author', () => {
    const { room, ws1, ws2, ws3 } = fakeRoom()
    const forwarded = relayVoiceSignal(room as never, ws1 as never, {
      to: 'p1',
      kind: 'offer',
      payload: JSON.stringify({ type: 'offer', sdp: 'x' }),
    })
    expect(forwarded).toBe(false)
    expect(ws1.send).not.toHaveBeenCalled()
    expect(ws2.send).not.toHaveBeenCalled()
    expect(ws3.send).not.toHaveBeenCalled()
  })

  it('drops malformed and unknown-target signals with a warning and never throws', () => {
    const { room, ws1, ws2, ws3 } = fakeRoom()
    const cases: Array<Record<string, unknown>> = [
      { to: 'p2', kind: 'not-a-kind', payload: candidate(1) },
      { to: 'p2', kind: 'candidate', payload: 42 },
      { to: '', kind: 'candidate', payload: candidate(1) },
      { kind: 'candidate', payload: candidate(1) },
      { to: 'nobody', kind: 'candidate', payload: candidate(1) },
      // A forged `from` must never outrank the server's own seat stamp.
      { to: 'p2', from: 'p3', kind: 'candidate', payload: candidate(1) },
    ]

    for (const message of cases) {
      expect(() => relayVoiceSignal(room as never, ws1 as never, message)).not.toThrow()
    }

    // Only the forged-from case forwards (routing is fine; `from` is ignored
    // and re-stamped) — the other five are dropped.
    expect(ws2.send).toHaveBeenCalledTimes(1)
    const forwarded = JSON.parse(ws2.send.mock.calls[0][0] as string)
    expect(forwarded.from).toBe('p1')
    expect(ws3.send).not.toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalled()
  })

  it('classifies VOICE_SIGNAL into its own bucket, not DEFAULT', () => {
    expect(classifyRateLimitKey('VOICE_SIGNAL')).toBe('VOICE_SIGNAL')
    expect(classifyRateLimitKey('VOICE_SIGNAL')).not.toBe('DEFAULT')
  })

  it('lets a 50-candidate burst pass and reports RATE_LIMITED once the rule is exceeded', () => {
    const ws = fakeWs()
    const guard = { malformedMessages: 0, rateLimitViolations: 0, rates: new Map() }
    const key = classifyRateLimitKey('VOICE_SIGNAL')

    // A realistic ICE burst, each one relayed: nothing is throttled under the
    // rule. (Under the DEFAULT 40/s bucket the 41st would already fail.)
    for (let i = 0; i < 50; i += 1) {
      expect(consumeRateLimit(ws as never, guard as never, key)).toBe(true)
    }
    expect(guard.rateLimitViolations).toBe(0)
    expect(ws.send).not.toHaveBeenCalled()

    // Seed the window at the rule's ceiling, then push past it — the 121st
    // message in one second violates { limit: 120, windowMs: 1000 }, and with
    // four prior violations already on the guard this is the one that trips
    // MAX_RATE_LIMIT_VIOLATIONS.
    guard.rates.set('VOICE_SIGNAL', { startedAt: Date.now(), count: 120 })
    guard.rateLimitViolations = 4
    expect(consumeRateLimit(ws as never, guard as never, key)).toBe(false)
    expect(guard.rateLimitViolations).toBe(5)
    expect(ws.send).toHaveBeenCalledTimes(1)
    expect(ws.send.mock.calls[0][0]).toContain('RATE_LIMITED')
    expect(ws.close).toHaveBeenCalledTimes(1)
  })

  it('is bounded per socket: a second guard is untouched by the first one’s traffic', () => {
    const wsA = fakeWs()
    const wsB = fakeWs()
    const guardA = { malformedMessages: 0, rateLimitViolations: 0, rates: new Map() }
    const guardB = { malformedMessages: 0, rateLimitViolations: 0, rates: new Map() }
    const key = classifyRateLimitKey('VOICE_SIGNAL')

    guardA.rates.set(key, { startedAt: Date.now(), count: 120 })
    expect(consumeRateLimit(wsA as never, guardA as never, key)).toBe(false)
    expect(consumeRateLimit(wsB as never, guardB as never, key)).toBe(true)
    expect(guardB.rateLimitViolations).toBe(0)
    expect(wsB.send).not.toHaveBeenCalled()
  })
})
