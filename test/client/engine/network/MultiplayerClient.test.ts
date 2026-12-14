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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MultiplayerClient } from '../../../../client/src/3-network/network/MultiplayerClient'
import { SNAPSHOT_DELTA_MODE, SNAPSHOT_SCHEMA_VERSION } from '../../../../client/src/3-network/network/SnapshotContract'
import { PROTOCOL_VERSION } from '@shared/contracts'
import * as EnginePublicApi from '../../../../client/src/1-kernel/core/public-api'

const mockGameBusEmit = vi.fn()
const mockLogEvent = vi.fn()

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
    ;(FakeWebSocket.instances as FakeWebSocket[]).push(this)
  }

  static instances: FakeWebSocket[] = []
}

describe('MultiplayerClient', () => {
  let client: any

  beforeEach(() => {
    FakeWebSocket.instances = []
    ;(globalThis as Record<string, unknown>).WebSocket = FakeWebSocket
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
      headers: { get: () => 'application/json' },
    })
    vi.spyOn(EnginePublicApi.gameBus, 'emit').mockImplementation(mockGameBusEmit)
    vi.spyOn(EnginePublicApi, 'logEvent').mockImplementation(mockLogEvent)
    mockGameBusEmit.mockClear()
    mockLogEvent.mockClear()
    client = new MultiplayerClient()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete (globalThis as Record<string, unknown>).WebSocket
    delete (globalThis as Record<string, unknown>).fetch
  })

  it('computes server HTTP base URL from a WSS url', () => {
    client['_serverUrl'] = 'wss://example.com:8080/game'

    expect(client.getServerHttpBaseUrl()).toBe('https://example.com:8080')
  })

  it('returns null for invalid server URLs', () => {
    client['_serverUrl'] = 'http://[invalid-url]'

    expect(client.getServerHttpBaseUrl()).toBeNull()
  })

  it('emits network lifecycle events when joinRoom is requested and connected', async () => {
    client.joinRoom('wss://example.com', 'Alice', 'room-1')

    expect(mockGameBusEmit).toHaveBeenCalledWith('networkLifecycle', expect.objectContaining({ state: 'join_requested', detail: 'wss://example.com', roomId: 'room-1' }))
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    const ws = FakeWebSocket.instances[0]

    ws.onopen?.()

    expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('PLAYER_JOIN'))
    expect(mockGameBusEmit).toHaveBeenCalledWith('networkLifecycle', expect.objectContaining({ state: 'connected' }))
  })

  it('emits host_requested and sends HOST_GAME on hostRoom', async () => {
    client.hostRoom('wss://example.com', 'Alice', { name: 'Test', map: 'map_default', mode: 'ffa', killLimit: 10, roundDurationSec: 60, maxPlayers: 4 })
    expect(mockGameBusEmit).toHaveBeenCalledWith('networkLifecycle', expect.objectContaining({ state: 'host_requested' }))

    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    const ws = FakeWebSocket.instances[0]
    ws.onopen?.()

    expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('HOST_GAME'))
  })

  it('receives JOIN_ACK and emits connected listener', () => {
    const connectedFn = vi.fn()
    client.on('connected', connectedFn)

    ;(client as any)._handleMessage(JSON.stringify({
      type: 'JOIN_ACK',
      playerId: 'player-123',
      roomId: 'room-123',
      hosted: true,
      protocol: { snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION },
    }))

    expect(connectedFn).toHaveBeenCalledWith({ playerId: 'player-123', roomId: 'room-123', hosted: true })
    expect(client.playerId).toBe('player-123')
    expect(client.roomId).toBe('room-123')
  })

  it('accepts JOIN_ACK stamped with the matching protocol version', () => {
    const connectedFn = vi.fn()
    client.on('connected', connectedFn)

    ;(client as any)._handleMessage(JSON.stringify({
      type: 'JOIN_ACK',
      playerId: 'player-123',
      sessionPlayerId: 'sess-123',
      accountId: 'player-123',
      protocolVersion: PROTOCOL_VERSION,
      roomId: 'room-123',
      hosted: true,
      protocol: { snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION },
    }))

    expect(connectedFn).toHaveBeenCalledWith({ playerId: 'sess-123', roomId: 'room-123', hosted: true })
    // Account identity and session identity are separate bindings: the
    // session id owns live routing, the account id survives byte-identical.
    expect(client.playerId).toBe('sess-123')
    expect(client.accountPlayerId).toBe('player-123')
  })

  it('tracks PLAYER_LIFE_EVENT transitions and snapshot life fields', () => {
    const lifeFn = vi.fn()
    client.on('player_life_event', lifeFn)

    ;(client as any)._handleMessage(JSON.stringify({
      type: 'PLAYER_LIFE_EVENT',
      playerId: 'sess-9',
      lifeState: 'DOWNED',
      downedUntilMs: 123456,
      reviveProgress: 0,
      revivedByPlayerId: null,
      invulnerableUntilMs: null,
    }))

    expect(client.getLifeState('sess-9')).toBe('DOWNED')
    expect(client.getDownedPlayerIds()).toContain('sess-9')
    expect(lifeFn).toHaveBeenCalledWith(expect.objectContaining({ playerId: 'sess-9', lifeState: 'DOWNED' }))

    ;(client as any)._handleMessage(JSON.stringify({
      type: 'PLAYER_LIFE_EVENT',
      playerId: 'sess-9',
      lifeState: 'ALIVE',
      downedUntilMs: null,
      reviveProgress: 0,
      revivedByPlayerId: 'sess-2',
      invulnerableUntilMs: 999999,
    }))

    expect(client.getLifeState('sess-9')).toBe('ALIVE')
    expect(client.getDownedPlayerIds()).not.toContain('sess-9')
    expect(client.getLifeStateEntry('sess-9')?.revivedByPlayerId).toBe('sess-2')
  })

  it('rejects JOIN_ACK stamped with an incompatible protocol version loudly', () => {
    const connectedFn = vi.fn()
    const errorFn = vi.fn()
    client.on('connected', connectedFn)
    client.on('error', errorFn)
    const ws = new FakeWebSocket('wss://example.com') as any
    client['ws'] = ws

    ;(client as any)._handleMessage(JSON.stringify({
      type: 'JOIN_ACK',
      playerId: 'player-123',
      sessionPlayerId: 'sess-123',
      accountId: 'player-123',
      protocolVersion: PROTOCOL_VERSION + 1,
      roomId: 'room-123',
      hosted: true,
      protocol: { snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION },
    }))

    expect(connectedFn).not.toHaveBeenCalled()
    expect(errorFn).toHaveBeenCalledWith(expect.objectContaining({ code: 'PROTOCOL_MISMATCH' }))
    expect(ws.close).toHaveBeenCalled()
  })

  it('disconnects cleanly and emits disconnected event', () => {
    const ws = new FakeWebSocket('wss://example.com') as any
    client['_connected'] = true
    client['_inGame'] = true
    client['ws'] = ws

    const disconnectedFn = vi.fn()
    client.on('disconnected', disconnectedFn)

    client.disconnect()

    expect(ws.close).toHaveBeenCalled()
    expect(disconnectedFn).toHaveBeenCalledWith({ reason: 'disconnected_by_client' })
    expect(mockGameBusEmit).toHaveBeenCalledWith('networkLifecycle', expect.objectContaining({ state: 'disconnected' }))
    expect(client.connected).toBe(false)
    expect(client.inGame).toBe(false)
  })

  it('severs every handler and timer across 5 connect/disconnect cycles, leaving one live socket', async () => {
    const transports: Array<Record<string, unknown>> = []
    for (let cycle = 0; cycle < 5; cycle++) {
      client.joinRoom('wss://example.com', 'Alice', 'room-1')
      await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBe(cycle + 1))
      const ws = FakeWebSocket.instances[cycle]
      ws.onopen?.()
      transports.push(client['ws'] as Record<string, unknown>)

      client.disconnect()

      // Severed means severed: all four handlers nulled on the transport
      // before close (the wrapper's inner bridges become inert no-ops), so
      // no late frame from this socket can dispatch into the next session.
      const transport = transports[cycle]
      expect(transport['onopen']).toBeNull()
      expect(transport['onmessage']).toBeNull()
      expect(transport['onclose']).toBeNull()
      expect(transport['onerror']).toBeNull()
      expect(ws.close).toHaveBeenCalled()
      expect(client['ws']).toBeNull()
      expect(client['_pingInterval']).toBeNull()
      expect(client['_pongTimeout']).toBeNull()
      expect(client['_reconnectTimer']).toBeNull()
      expect(client.connected).toBe(false)
    }

    client.joinRoom('wss://example.com', 'Alice', 'room-1')
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBe(6))
    const liveInner = FakeWebSocket.instances[5]
    liveInner.onopen?.()
    expect(client['ws']).not.toBeNull()
    expect(client['ws']['onmessage']).not.toBeNull()
    for (const stale of transports) {
      expect(stale['onmessage']).toBeNull()
    }
    for (const staleInner of FakeWebSocket.instances.slice(0, 5)) {
      expect(staleInner.close).toHaveBeenCalled()
    }
    client.disconnect()
  })

  it('returns debug state and uses system context only after init', () => {
    expect(client.getDebugState().metrics.hasSystemContext).toBe(false)

    client.setSystemContext({ systems: { collisionAuthoritySystem: { getHandshake: () => ({ version: 1, checksum: 'abc' }) } } } as any)
    expect(client.getDebugState().metrics.hasSystemContext).toBe(true)
    expect(client.getDebugState().metrics.hasCollisionAuthority).toBe(true)
  })

  it('fetchServers returns server list on successful HTTP response', async () => {
    const fakeResponse = {
      ok: true,
      // `fetchServers` refuses anything that is not JSON before it reads the body
      // (a dev server answers every path with index.html and HTTP 200), so the
      // double has to carry the header the client gates on.
      headers: { get: () => 'application/json' },
      json: vi.fn().mockResolvedValue({ servers: [{ id: 'server-1', name: 'Test' }] }),
    }
    globalThis.fetch = vi.fn().mockResolvedValue(fakeResponse) as any

    const servers = await client.fetchServers('https://example.com')

    expect(servers).toEqual([{ id: 'server-1', name: 'Test' }])
    expect(globalThis.fetch).toHaveBeenCalledWith('https://example.com/servers')
  })

  it('fetchServers returns empty array when fetch fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('network failure')) as any

    const servers = await client.fetchServers('https://example.com')

    expect(servers).toEqual([])
    consoleError.mockRestore()
  })

  it('parses movement intent only when valid', () => {
    expect((client as any).parseMovementIntent({ horizontalImpulse: 1, direction: { x: 0, y: 0, z: 1 } })).toEqual({ horizontalImpulse: 1, direction: { x: 0, y: 0, z: 1 } })
    expect((client as any).parseMovementIntent({ horizontalImpulse: '1', direction: { x: 0, y: 0, z: 1 } })).toBeUndefined()
  })

  it('sends movement commands only when connected and in-game', () => {
    const ws = new FakeWebSocket('wss://example.com') as any
    client['ws'] = ws
    client['_connected'] = true
    client['_inGame'] = true

    client.sendMovementCommand({ seq: 1, ts: 123, input: { forward: true, backward: false, left: false, right: false, yaw: 0 } })

    expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('PLAYER_INPUT'))
  })

  it('sends lobby actions and emits action_sent', () => {
    const ws = new FakeWebSocket('wss://example.com') as any
    client['ws'] = ws
    client['_connected'] = true

    const actionSent = vi.fn()
    client.on('action_sent', actionSent)

    client.sendLobbyAction('LOBBY_MODE', { mode: 'ffa' })

    expect(actionSent).toHaveBeenCalledWith(expect.objectContaining({ action: 'LOBBY_MODE', data: { mode: 'ffa' } }))
    expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('LOBBY_MODE'))
  })

  it('sends appearance actions correctly', () => {
    const ws = new FakeWebSocket('wss://example.com') as any
    client['ws'] = ws
    client['_connected'] = true

    client.sendAppearance({ modelVariant: 'scout', bodyColor: 5 })

    expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('PLAYER_APPEARANCE'))
  })

  it('handles GAME_START with late join and emits connected and game_start', () => {
    const connectedFn = vi.fn()
    const gameStartFn = vi.fn()
    client.on('connected', connectedFn)
    client.on('game_start', gameStartFn)

    ;(client as any)._handleMessage(JSON.stringify({
      type: 'GAME_START',
      protocol: { snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION },
      late: true,
      playerId: 'player-456',
      sessionId: 'session-456',
      map: 'arena',
      mode: 'ffa',
    }))

    expect(client.inGame).toBe(false)
    expect(connectedFn).toHaveBeenCalledWith({ playerId: 'player-456', roomId: 'session-456', hosted: false })
    expect(gameStartFn).toHaveBeenCalledWith({ map: 'arena', mode: 'ffa', sessionId: 'session-456', late: true })
  })

  it('processes FULL_SYNC_DATA and emits full_sync_data events and game bus notifications', () => {
    const fullSyncFn = vi.fn()
    client.on('full_sync_data', fullSyncFn)

    ;(client as any)._handleMessage(JSON.stringify({
      type: 'FULL_SYNC_DATA',
      playerId: 'player-789',
      tick: 10,
      ack: 3,
      entities: [{ id: 'player-789', type: 'player', position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } }],
      timestamp: 1234,
    }))

    expect(fullSyncFn).toHaveBeenCalledWith(expect.objectContaining({ tick: 10, entityCount: 1 }))
    expect(mockGameBusEmit).toHaveBeenCalledWith('FULL_SYNC_READY', expect.objectContaining({ tick: 10, entityCount: 1 }))
    expect(mockGameBusEmit).toHaveBeenCalledWith('FORCE_SNAPSHOT', expect.objectContaining({ timestamp: 1234 }))
  })

  it('processes PONG messages and updates RTT', () => {
    vi.setSystemTime(1000)
    client['_lastPingTs'] = 900
    client['_connected'] = true

    ;(client as any)._handleMessage(JSON.stringify({ type: 'PONG', clientTs: 900 }))

    expect(client.rtt).toBe(100)
    vi.useRealTimers()
  })

  it('processes TICK_SYNC messages and emits tick_sync', () => {
    const tickSyncFn = vi.fn()
    client.on('tick_sync', tickSyncFn)

    ;(client as any)._handleMessage(JSON.stringify({ type: 'TICK_SYNC', tick: 20, timestamp: 5555, targetTickRate: 30 }))

    expect(tickSyncFn).toHaveBeenCalledWith({ tick: 20, timestamp: 5555, tickRate: 30 })
  })

  it('bridges HORDE_START_CONFIRMED onto the canonical lowercase channels only', () => {
    const hordeConfirmedFn = vi.fn()
    client.on('horde_start_confirmed', hordeConfirmedFn)

    ;(client as any)._handleMessage(JSON.stringify({
      type: 'HORDE_START_CONFIRMED',
      playerId: 'player-123',
      timestamp: 777,
    }))

    expect(hordeConfirmedFn).toHaveBeenCalledWith({ playerId: 'player-123', timestamp: 777 })
    expect(mockGameBusEmit).toHaveBeenCalledWith('horde_start_confirmed', { playerId: 'player-123', timestamp: 777 })
    // The duplicate uppercase bus emit was removed 2026-12-14 (two names, one
    // fact; sole subscriber deleted as never-constructed). Guard its absence:
    expect(mockGameBusEmit).not.toHaveBeenCalledWith('HORDE_START_CONFIRMED', expect.anything())
  })

  it('dispatches PARTY_STATE / PARTY_INVITE / PARTY_EVENT / PARTY_ERROR onto the party event map', () => {
    // The EventMap declared party_state/party_invite/party_event/party_error
    // and the server has always sent the messages, but nothing dispatched
    // them — PartyClient's subscriptions could never fire. Mutation guard:
    // deleting any case below fails this test.
    const stateFn = vi.fn()
    const inviteFn = vi.fn()
    const eventFn = vi.fn()
    const errorFn = vi.fn()
    client.on('party_state', stateFn)
    client.on('party_invite', inviteFn)
    client.on('party_event', eventFn)
    client.on('party_error', errorFn)

    const party = {
      partyId: 'party-1',
      leaderId: 'p1',
      maxSize: 5,
      members: [{ playerId: 'p1', name: 'Ada', accountId: 'a1', characterId: null, isLeader: true, joinedAtMs: 1 }],
    }
    ;(client as any)._handleMessage(JSON.stringify({ type: 'PARTY_STATE', party }))
    ;(client as any)._handleMessage(JSON.stringify({
      type: 'PARTY_INVITE',
      invite: { partyId: 'party-1', inviterPlayerId: 'p1', inviterName: 'Ada', expiresAtMs: 9999 },
    }))
    ;(client as any)._handleMessage(JSON.stringify({ type: 'PARTY_EVENT', message: 'Ada invited you' }))
    ;(client as any)._handleMessage(JSON.stringify({ type: 'PARTY_ERROR', reason: 'party_full', message: 'Party is full' }))

    expect(stateFn).toHaveBeenCalledWith({ party })
    expect(inviteFn).toHaveBeenCalledWith({
      invite: { partyId: 'party-1', inviterPlayerId: 'p1', inviterName: 'Ada', expiresAtMs: 9999 },
    })
    expect(eventFn).toHaveBeenCalledWith({ message: 'Ada invited you' })
    expect(errorFn).toHaveBeenCalledWith({ reason: 'party_full', message: 'Party is full' })
  })

  it('sends inventory and ability state sync actions', () => {
    const ws = new FakeWebSocket('wss://example.com') as any
    client['ws'] = ws
    client['_connected'] = true

    client.sendInventoryStateSync({ equipped: ['pistol'], activeSlot: 'primary' })
    client.sendAbilityStateSync({ abilityId: 'dash', cooldown: 2 })

    expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('INVENTORY_STATE_SYNC'))
    expect(ws.send).toHaveBeenCalledWith(expect.stringContaining('ABILITY_STATE_SYNC'))
  })

  it('resolves local player id from FULL_SYNC_DATA when join identity is not yet known', () => {
    const fullSyncFn = vi.fn()
    client.on('full_sync_data', fullSyncFn)

    ;(client as any)._handleMessage(JSON.stringify({
      type: 'FULL_SYNC_DATA',
      playerId: 'player-999',
      tick: 5,
      ack: 2,
      entities: [{ id: 'player-999', type: 'player', position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } }],
      localPlayerId: 'player-999',
      timestamp: 2000,
    }))

    expect(client.playerId).toBe('player-999')
    expect(fullSyncFn).toHaveBeenCalledWith(expect.objectContaining({ playerId: 'player-999' }))
  })

  it('resolves local player id from AUTHORITATIVE_SNAPSHOT payload when join identity arrives late', () => {
    const authoritativeFn = vi.fn()
    client.on('authoritative_snapshot', authoritativeFn)

    const snapshotMessage = {
      type: 'AUTHORITATIVE_SNAPSHOT',
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      deltaMode: SNAPSHOT_DELTA_MODE,
      tick: 1,
      ack: 0,
      localPlayerId: 'player-777',
      entities: [{ id: 'player-777', type: 'player', position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0 } }],
      events: [],
    }

    ;(client as any)._handleMessage(JSON.stringify(snapshotMessage))

    expect(client.playerId).toBe('player-777')
    expect(authoritativeFn).toHaveBeenCalled()
  })

  it('requests a full sync over the websocket', () => {
    const ws = new FakeWebSocket('wss://example.com') as any
    client['ws'] = ws
    client['_connected'] = true

    client.requestFullSync()

    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({ type: 'FULL_SYNC_REQ' }))
  })

  /**
   * THE MOUNT WIRE, ON THE KEY THE SERVER ACTUALLY USES.
   *
   * `GameSession._broadcastAll` sends `{ type: 'MOUNT_STATE', playerId, mount }`
   * and this dispatcher read `msg.snapshot` — a key the server never sends. The
   * event therefore emitted `{ snapshot: undefined }`, and the first thing
   * `MountSystem.handleMountState` does with that is read `snapshot.variantId`,
   * which throws inside `ws.onmessage`, where nothing catches it. The whole
   * mount feature was dead online and both halves looked correct.
   */
  it('emits mount_state from the mount payload key the server sends', () => {
    const mountStateFn = vi.fn()
    client.on('mount_state', mountStateFn)

    ;(client as any)._handleMessage(JSON.stringify({
      type: 'MOUNT_STATE',
      playerId: 'player-1',
      mount: {
        instanceId: 'mount-1',
        variantId: 'frontier-strider',
        position: { x: 0, y: 1, z: 0 },
        rotation: 0,
        stamina: 100,
        isGalloping: false,
        summonCooldownMs: 0,
      },
    }))

    expect(mountStateFn).toHaveBeenCalledWith(expect.objectContaining({
      snapshot: expect.objectContaining({
        instanceId: 'mount-1',
        variantId: 'frontier-strider',
      }),
    }))
  })

  it('emits mount_dismissed, the message that carries no mount state', () => {
    // Dismissal is its own message precisely BECAUSE it changes what the client
    // knows without sending a snapshot. Dropped on the floor, it leaves the
    // mounted flag set for the rest of the session.
    const dismissedFn = vi.fn()
    client.on('mount_dismissed', dismissedFn)

    ;(client as any)._handleMessage(JSON.stringify({
      type: 'MOUNT_DISMISSED',
      playerId: 'player-1',
    }))

    expect(dismissedFn).toHaveBeenCalledWith({ playerId: 'player-1' })
  })
})
