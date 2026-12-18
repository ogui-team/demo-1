import { describe, expect, it, vi, beforeEach } from 'vitest'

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
    set: vi.fn(),
    static: vi.fn(() => app),
  }
  const express: any = vi.fn(() => app)
  express.json = vi.fn(() => vi.fn())
  express.static = app.static
  const router = {
    use: vi.fn(),
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    put: vi.fn(),
  }
  express.Router = vi.fn(() => router)
  return { default: express, Router: express.Router }
})

vi.mock('ws', () => {
  const WebSocket: any = class {}
  WebSocket.OPEN = 1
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
    getOrCreateRoom = vi.fn(() => ({ id: 'auto', selectedMap: 'map_default', selectedMode: 'ffa', players: new Map(), maxPlayers: 8, status: 'waiting', killLimit: 10, roundDurationSec: 180 }))
  }
}))

vi.mock('../../server/src/collision/CollisionAuthoritySystem', () => ({
  CollisionAuthoritySystem: class {
    constructor(_mapId: string, _roomId: string) {}
    getHandshake() { return { version: 1, checksum: 'abc' } }
  },
}))

vi.mock('../../server/src/system/InventoryManager', () => ({
  setInventoryPersistence: vi.fn(),
  // giveItem/giveInstance are the handlers behind the two admin-gated routes, so
  // they must exist for route registration to succeed.
  inventoryManager: {
    getOrCreate: vi.fn(() => ({})),
    evict: vi.fn(),
    giveItem: vi.fn(() => ({ ok: false, reason: 'unreachable in this test' })),
    giveInstance: vi.fn(() => ({ ok: false, reason: 'unreachable in this test' })),
  },
}))

vi.mock('../../server/src/snapshot/SnapshotContract', () => ({ SNAPSHOT_SCHEMA_VERSION: 1 }))
vi.mock('../../server/src/data/itemCatalog', () => ({ ITEM_CATALOG: [] }))
// The file-backed store is stubbed — this suite is about the HTTP helpers, not
// about disk. Everything else in the module is the REAL implementation,
// because `server/src/index.ts` constructs a `BandwidthController` and a
// `serverMetrics` registry at module load: a mock that only listed two
// exports made the module unimportable, and "the mock was incomplete" is a
// much worse failure than "the disk was touched".
vi.mock('../../server/src/system/RuntimeMetricsStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/src/system/RuntimeMetricsStore')>()
  return {
    ...actual,
    getLatestRuntimeMetrics: vi.fn(() => null),
    saveRuntimeMetrics: vi.fn(() => []),
  }
})

import { buildAllowedOrigins, isLoopbackOrigin, isAllowedOrigin, classifyRateLimitKey, consumeRateLimit, validateClientProtocol } from '../../server/src/index'
import { PROTOCOL_VERSION } from '@shared/contracts'
import { requireAdminApi } from '../../server/src/auth/admin-guard'
import express from 'express'

describe('server index helpers', () => {
  it('detects loopback origins and allows origin values', () => {
    expect(isLoopbackOrigin('http://localhost:8080')).toBe(true)
    expect(isLoopbackOrigin('https://127.0.0.1:3000')).toBe(true)
    expect(isLoopbackOrigin('http://example.com')).toBe(false)
    expect(isLoopbackOrigin('not-a-url')).toBe(false)
    expect(isAllowedOrigin(undefined)).toBe(true)
    expect(isAllowedOrigin('http://localhost:8080')).toBe(true)
    expect(isAllowedOrigin('https://demo-lzj1.onrender.com')).toBe(true)
    expect(buildAllowedOrigins().has('https://demo-lzj1.onrender.com')).toBe(true)
  })

  it('classifies rate limit keys correctly', () => {
    expect(classifyRateLimitKey('PLAYER_INPUT')).toBe('PLAYER_INPUT')
    expect(classifyRateLimitKey('INVENTORY_EQUIP')).toBe('INVENTORY_MUTATION')
    expect(classifyRateLimitKey('UNKNOWN')).toBe('DEFAULT')
  })

  it('consumes rate limit and rejects when threshold exceeded', () => {
    const ws = { readyState: 1, send: vi.fn(), close: vi.fn() }
    const guard = { malformedMessages: 0, rateLimitViolations: 4, rates: new Map() }

    expect(consumeRateLimit(ws as any, guard as any, 'PLAYER_INPUT')).toBe(true)
    expect(guard.rates.get('PLAYER_INPUT')?.count).toBe(1)

    const startedAt = Date.now()
    guard.rates.set('PLAYER_INPUT', { startedAt, count: 90 })
    const result = consumeRateLimit(ws as any, guard as any, 'PLAYER_INPUT')
    expect(result).toBe(false)
    expect(guard.rateLimitViolations).toBe(5)
    expect(ws.send).toHaveBeenCalled()
  })

  it('validates client protocol handshake success and failure', () => {
    const ws = { readyState: 1, send: vi.fn(), close: vi.fn() }
    const expected = { collisionAuthority: { version: 1, checksum: 'abc' }, snapshotSchemaVersion: 1 }

    expect(validateClientProtocol(ws as any, { collisionAuthority: { version: 1, checksum: 'abc' }, snapshotSchemaVersion: 1 }, expected)).toBe(true)
    expect(validateClientProtocol(ws as any, { collisionAuthority: { version: 2, checksum: 'bad' }, snapshotSchemaVersion: 1 }, expected)).toBe(false)
    expect(validateClientProtocol(ws as any, { collisionAuthority: { version: 1, checksum: 'abc' }, snapshotSchemaVersion: 2 }, expected)).toBe(false)
  })

  it('rejects a present-but-incompatible wire protocol version loudly', () => {
    const expected = { collisionAuthority: { version: 1, checksum: 'abc' }, snapshotSchemaVersion: 1 }
    const handshake = { collisionAuthority: { version: 1, checksum: 'abc' }, snapshotSchemaVersion: 1 }

    // Matching version passes; same-major minor passes; absent passes
    // (pre-field clients are still gated by the handshake checks below).
    expect(validateClientProtocol({ readyState: 1, send: vi.fn(), close: vi.fn() } as any, handshake, expected, PROTOCOL_VERSION)).toBe(true)
    expect(validateClientProtocol({ readyState: 1, send: vi.fn(), close: vi.fn() } as any, handshake, expected, PROTOCOL_VERSION + 0.5)).toBe(true)
    expect(validateClientProtocol({ readyState: 1, send: vi.fn(), close: vi.fn() } as any, handshake, expected, undefined)).toBe(true)

    // Incompatible major: rejected, and the rejection is OBSERVABLE — a
    // PROTOCOL_MISMATCH error frame goes out and the socket is closed.
    const ws = { readyState: 1, send: vi.fn(), close: vi.fn() }
    expect(validateClientProtocol(ws as any, handshake, expected, PROTOCOL_VERSION + 1)).toBe(false)
    expect(ws.close).toHaveBeenCalled()
    const sent = (ws.send.mock.calls[0]?.[0] as string) ?? ''
    expect(sent).toContain('PROTOCOL_MISMATCH')
    expect(sent).toContain('Protocol version mismatch')
  })
})

describe('inventory credit route gating', () => {
  it('mounts the admin guard in front of both inventory credit routes', () => {
    // These two routes credit an arbitrary playerId taken from the request body.
    // They were reachable by anyone; the route comment claimed admin trust that
    // no code enforced. Assert the gate is present AND is the admin guard.
    const app = vi.mocked(express).mock.results[0]?.value as unknown as
      { post: { mock: { calls: unknown[][] } } } | undefined
    expect(app, 'express() was never called while loading server/src/index').toBeTruthy()

    for (const path of ['/inventory/give', '/inventory/give-instance']) {
      const call = app?.post.mock.calls.find((args) => String(args[0]) === path)
      expect(call, `${path} is not registered`).toBeDefined()
      expect(call?.[1], `${path} has no guard middleware in front of its handler`).toBe(requireAdminApi)
      expect(call?.length, `${path} should be registered as (path, guard, handler)`).toBe(3)
    }
  })

  it('leaves the player-scoped inventory routes ungated by the admin guard', () => {
    // move/equip/drop are driven by the client for the signed-in player and are
    // guarded by ownership, not by the admin token. If one of them ever grows the
    // admin guard, this test is the reminder to re-check its ownership model.
    //
    // NOTE the honest caveat: those three routes are NOT actually ownership-
    // checked today. `sessionMiddleware` resolves every caller to a guest
    // identity and never rejects, and the playerId comes from the URL, so any
    // caller can move, equip or drop in another player's inventory. That is a
    // separate, still-open IDOR, listed in the security writeup — this
    // assertion only records that the admin token is not what is (not) doing the
    // protecting, so a future fix is not mistaken for a change of gate.
    const app = vi.mocked(express).mock.results[0]?.value as unknown as
      { post: { mock: { calls: unknown[][] } } } | undefined

    for (const path of ['/inventory/:playerId/move', '/inventory/:playerId/equip', '/inventory/:playerId/drop']) {
      const call = app?.post.mock.calls.find((args) => String(args[0]) === path)
      expect(call, `${path} is not registered`).toBeDefined()
      expect(call?.[1], `${path} must not require the admin token`).not.toBe(requireAdminApi)
    }
  })
})
