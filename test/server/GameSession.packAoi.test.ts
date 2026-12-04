import { expect, type Mock, vi } from 'vitest'
import { WebSocket } from 'ws'

// The router is real; only the collision authority is stubbed, exactly as the
// existing GameSession.test.ts does. The point of these tests is to exercise
// the packAoiEnabled branch in GameSession itself, which no test has done.
vi.mock('../../server/src/collision/CollisionAuthoritySystem', () => ({
  CollisionAuthoritySystem: class {
    mapId: string
    sessionId: string

    constructor(mapId: string, sessionId: string) {
      this.mapId = mapId
      this.sessionId = sessionId
    }

    getHandshake() {
      return { version: 1, checksum: 'mock-checksum' }
    }

    getStaticLayout() {
      return { boxes: [] }
    }

    getStaticBoxCount() {
      return 0
    }

    raycast() {
      return null
    }

    upsertDynamicCollider() {
      return undefined
    }

    removeDynamicCollider() {
      return undefined
    }

    clearDynamicColliders() {
      return undefined
    }

    captureCollisionHistoryFrame(tick: number, timestamp: number) {
      return { tick, timestamp, dynamicBoxes: [] }
    }

    isPositionValid() {
      return true
    }

    getDiagnostics() {
      return { status: 'ok' }
    }
  },
}))

import * as broadcastRuntime from '../../server/src/session/broadcastRuntime'
import { GameSession } from '../../server/src/core/GameSession'

const createRoom = (): any => ({
  id: 'room-1',
  name: 'Test Room',
  players: new Map(),
  selectedMap: 'map_default',
  selectedMode: 'ffa',
  status: 'waiting',
  countdown: 0,
  hostId: 'host-1',
  maxPlayers: 4,
  killLimit: 10,
  roundDurationSec: 60,
  spawnPoints: [{ x: 0, y: 1, z: 0 }],
})

const createMockWs = () => ({
  readyState: WebSocket.OPEN,
  send: vi.fn(),
}) as unknown as WebSocket

describe('GameSession pack AoI routing', () => {
  let broadcastAllSpy: Mock
  let sendToSpy: Mock

  beforeEach(() => {
    vi.useFakeTimers()
    broadcastAllSpy = vi.spyOn(broadcastRuntime, 'broadcastAll')
    sendToSpy = vi.spyOn(broadcastRuntime, 'sendTo')
    broadcastAllSpy.mockClear()
    sendToSpy.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('routes each player individually when FRONTIER_PACK_AOI=1', async () => {
    process.env.FRONTIER_PACK_AOI = '1'
    const gameSession = new GameSession(createRoom(), 60)

    const wsAlice = createMockWs()
    const wsBob = createMockWs()
    gameSession.addPlayer(wsAlice, 'alice', 'Alice')
    gameSession.addPlayer(wsBob, 'bob', 'Bob')
    vi.runAllTimers()

    // Place them far apart so the router's radius filter has something to do.
    ;(gameSession as any).players.get('alice').position = { x: 0, y: 1, z: 0 }
    ;(gameSession as any).players.get('bob').position = { x: 700, y: 1, z: 0 }

    // Force a full pack snapshot so the router delivers.
    ;(gameSession as any).packSnapshotNeedsFull = true

    broadcastAllSpy.mockClear()
    sendToSpy.mockClear()

    ;(gameSession as any)._broadcastPackSnapshot(Date.now())

    // The per-player path uses sendTo, never broadcastAll.
    expect(sendToSpy).toHaveBeenCalled()
    expect(broadcastAllSpy).not.toHaveBeenCalled()

    // Two deliveries, one per connected player.
    expect(sendToSpy).toHaveBeenCalledTimes(2)
    const messages = sendToSpy.mock.calls.map((c) => c[1])
    expect(messages.every((m) => m.type === 'FRONTIER_PACK_SNAPSHOT')).toBe(true)

    delete process.env.FRONTIER_PACK_AOI
  })

  it('falls back to broadcastAll when FRONTIER_PACK_AOI=0', async () => {
    process.env.FRONTIER_PACK_AOI = '0'
    const gameSession = new GameSession(createRoom(), 60)

    const wsAlice = createMockWs()
    gameSession.addPlayer(wsAlice, 'alice', 'Alice')
    vi.runAllTimers()

    ;(gameSession as any).packSnapshotNeedsFull = true
    broadcastAllSpy.mockClear()
    sendToSpy.mockClear()

    ;(gameSession as any)._broadcastPackSnapshot(Date.now())

    expect(broadcastAllSpy).toHaveBeenCalled()
    expect(sendToSpy).not.toHaveBeenCalled()
    const message = broadcastAllSpy.mock.calls[0][0]
    expect(message.type).toBe('FRONTIER_PACK_SNAPSHOT')

    delete process.env.FRONTIER_PACK_AOI
  })

  it('reports frontierPackAoi.enabled matching the env var', async () => {
    process.env.FRONTIER_PACK_AOI = '0'
    const gameSession = new GameSession(createRoom(), 60)
    const diag = gameSession.getNetworkDiagnostics()
    const packAoi = diag.frontierPackAoi as { enabled: boolean; radiusMetres: number }
    expect(packAoi.enabled).toBe(false)
    expect(packAoi.radiusMetres).toBe(120)

    delete process.env.FRONTIER_PACK_AOI
    const enabled = new GameSession(createRoom(), 60)
    expect((enabled.getNetworkDiagnostics().frontierPackAoi as { enabled: boolean }).enabled).toBe(true)
  })
})