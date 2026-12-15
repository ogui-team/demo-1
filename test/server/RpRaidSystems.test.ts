/**
 * RP + raid systems: raid lifecycle, overworld interest management
 * (radius/cap/enter-leave), RP chat ranges, begging donations, constable
 * arrest and shared group dungeon allocation.
 *
 * The load-bearing cases are the NEGATIVES a permissive implementation
 * would miss: a far stranger must NOT replicate, the 33rd stranger must
 * NOT arrive, a non-begging target must NOT be paid, and a second arrest
 * inside the cooldown must NOT cuff.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'

vi.mock('../../server/src/collision/CollisionAuthoritySystem', () => ({
  CollisionAuthoritySystem: class {
    constructor(public mapId: string, public sessionId: string) {}
    getHandshake() { return { version: 1, checksum: 'mock' } }
    getStaticLayout() { return { boxes: [] } }
    getStaticBoxCount() { return 0 }
    raycast() { return null }
    upsertDynamicCollider() { return undefined }
    removeDynamicCollider() { return undefined }
    clearDynamicColliders() { return undefined }
    captureCollisionHistoryFrame(tick: number, timestamp: number) { return { tick, timestamp, dynamicBoxes: [] } }
    isPositionValid() { return true }
    getDiagnostics() { return { status: 'ok' } }
  },
}))

import { RaidService } from '../../server/src/match/RaidService'
import { DungeonInstanceService } from '../../server/src/match/DungeonInstanceService'
import { broadcastWorldDelta, createInitialSnapshotDiagnostics } from '../../server/src/snapshot/SnapshotBroadcast'
import { ChatSystem } from '../../server/src/gameplay/ChatSystem'
import { GameSession } from '../../server/src/core/GameSession'
import { inventoryManager } from '../../server/src/system/InventoryManager'
import { AURELIA_VENDORS } from '@shared/contracts'
import type { PartyState, PlayerState } from '@shared/contracts'

const fakeWs = () => {
  const ws = { readyState: WebSocket.OPEN, send: vi.fn() }
  return ws as unknown as WebSocket & { send: ReturnType<typeof vi.fn> }
}

const profile = (n: number) => ({
  playerId: `p${n}`,
  name: `Player${n}`,
  accountId: `usr_${n}`,
  characterId: `char_${n}`,
})

// ── RaidService ────────────────────────────────────────────────────────────

describe('RaidService lifecycle', () => {
  function setup(partySize = 6) {
    let now = 1_000_000
    const service = new RaidService({ now: () => now })
    const sockets = new Map<string, ReturnType<typeof fakeWs>>()
    const resolve = (id: string) => {
      const n = Number(id.slice(1))
      if (!Number.isFinite(n)) return null
      const ws = sockets.get(id) ?? fakeWs()
      sockets.set(id, ws)
      return { profile: profile(n), ws }
    }
    const members = Array.from({ length: partySize }, (_, i) => ({
      playerId: `p${i + 1}`,
      name: `Player${i + 1}`,
      accountId: `usr_${i + 1}`,
      characterId: `char_${i + 1}`,
      isLeader: i === 0,
      joinedAtMs: now + i,
    }))
    const party: PartyState = { partyId: 'party_1', leaderId: 'p1', maxSize: 5, members: members.slice(0, 5) } as PartyState
    const disband = vi.fn()
    const actorWs = sockets.get('p1') ?? fakeWs()
    sockets.set('p1', actorWs)
    const converted = service.convertFromParty(
      { ws: actorWs, profile: profile(1) },
      resolve,
      { getPartyOf: () => party, disband },
    )
    return { service, sockets, resolve, disband, converted, advance: (ms: number) => { now += ms } }
  }

  it('converts a party into a raid and disbands the party', () => {
    const { service, disband, converted } = setup()
    expect(converted.ok).toBe(true)
    expect(disband).toHaveBeenCalledWith('p1')
    const raid = service.getRaidOf('p1')
    expect(raid?.members).toHaveLength(5)
    expect(raid?.leaderId).toBe('p1')
  })

  it('refuses role changes from non-managers, subgroup overflow, and starts below 6', () => {
    const { service } = setup()
    expect(service.setRole('p2', 'p3', 'tank').ok).toBe(false)
    expect(service.setRole('p1', 'p3', 'tank').ok).toBe(true)
    expect(service.getRaidOf('p3')?.members.find((m) => m.playerId === 'p3')?.role).toBe('tank')
    expect(service.moveSubgroup('p1', 'p2', 9).ok).toBe(false)
    const start = service.startInstance('p1', 'sunwell_depit')
    expect(start.ok).toBe(false)
  })

  it('runs a ready check with live answers and expiry', () => {
    const { service, advance } = setup()
    expect(service.readyCheckRespond('p2', true).ok).toBe(false)
    expect(service.readyCheckStart('p1').ok).toBe(true)
    expect(service.readyCheckRespond('p2', true).ok).toBe(true)
    expect(service.readyCheckRespond('p3', false).ok).toBe(true)
    advance(21_000)
    expect(service.readyCheckRespond('p4', true).ok).toBe(false)
  })

  it('starts an instance at 6+ with a group allocation, and migrates leadership on leave', () => {
    const { service, sockets, resolve } = setup()
    // 5 from the party + 1 invited = 6.
    const invite = service.invite({ ws: sockets.get('p1')!, profile: profile(1) }, 'p6', resolve)
    expect(invite.ok).toBe(true)
    expect(service.accept(sockets.get('p6')!, profile(6), service.getRaidOf('p1')!.raidId, 'p1').ok).toBe(true)

    const start = service.startInstance('p1', 'sunwell_depit')
    expect(start.ok).toBe(true)
    expect(start.startAllocation?.groupKey).toBe(service.getRaidOf('p1')!.raidId)
    expect(start.startAllocation?.members).toHaveLength(6)

    expect(service.leave(sockets.get('p1')!, 'p1').ok).toBe(true)
    expect(service.getRaidOf('p2')?.leaderId).toBe('p2')
  })
})

// ── Group dungeon allocation ───────────────────────────────────────────────

describe('DungeonInstanceService group allocation', () => {
  it('hands one shared room to a raid group while individuals stay separate', () => {
    interface RoomLike { id: string; maxPlayers: number; players: Map<string, unknown> }
    const rooms = new Map<string, RoomLike>()
    const service = new DungeonInstanceService({
      getRoom: (id) => rooms.get(id),
      listRooms: () => [...rooms.values()],
    })
    const mkRoom = (id: string): RoomLike => ({ id, maxPlayers: 16, players: new Map() })
    const roomA = mkRoom('room-a')
    const roomB = mkRoom('room-b')
    rooms.set('room-a', roomA)
    rooms.set('room-b', roomB)

    service.registerGroup('room-a', 'sunwell_depit', 'raid_1')
    service.register('room-b', 'sunwell_depit', 'usr_solo')

    expect(service.findReusableForGroup({ dungeonId: 'sunwell_depit', groupKey: 'raid_1', maxPlayers: 16 })?.id).toBe('room-a')
    expect(service.findReusableForGroup({ dungeonId: 'sunwell_depit', groupKey: 'raid_2', maxPlayers: 16 })).toBeNull()
    expect(service.findReusable({ dungeonId: 'sunwell_depit', playerId: 'usr_solo', maxPlayers: 5 })?.id).toBe('room-b')

    service.release('room-a')
    expect(service.findReusableForGroup({ dungeonId: 'sunwell_depit', groupKey: 'raid_1', maxPlayers: 16 })).toBeNull()
  })
})

// ── Overworld interest management (broadcast) ──────────────────────────────

describe('player interest radius + cap + ENTER/LEAVE', () => {
  const viewer = { id: 'viewer', position: { x: 0, y: 0, z: 0 } }
  const remote = (id: string, x: number) => ({
    id,
    type: 'player',
    position: { x, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    health: 100,
    name: id,
    equipment: ['pistol'],
    raceId: 'human_male',
    vocationId: 'vagabond',
    appearance: { raceId: 'human_male' },
  })
  const selfEntity = () => ({
    id: 'viewer',
    type: 'player',
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    health: 100,
    name: 'Viewer',
    equipment: [],
  })

  function broadcast(entities: ReturnType<typeof remote>[], opts: { priority?: Set<string>; known?: Map<string, Set<string>> } = {}) {
    const sent: string[] = []
    const allIds = entities.map((e) => e.id)
    broadcastWorldDelta({
      tick: 1,
      timestamp: 1000,
      round: null,
      events: [],
      players: [viewer] as never,
      entities: entities as never,
      snapshots: new Map() as never,
      snapshotDiagnostics: createInitialSnapshotDiagnostics(),
      relevanceRadius: 72,
      aoi: {
        collectCandidateEntityIds: (_p: unknown, _r: number, out: string[]) => {
          out.length = 0
          for (const id of allIds) out.push(id)
          return allIds.length
        },
      },
      playerInterestRadiusM: 160,
      maxReplicatedRemotePlayers: 32,
      priorityPlayerIdsFor: () => opts.priority ?? null,
      aoiKnownByPlayer: opts.known ?? new Map(),
      canSendToPlayer: () => true,
      sendToPlayer: (_p: unknown, payload: string | Buffer) => { sent.push(typeof payload === 'string' ? payload : payload.toString('binary')) },
      lastProcessedInputSeqForPlayer: () => 0,
      lastProcessedInputTickForPlayer: () => 0,
      cloneStatusMovementModifier: (m: unknown) => m,
      statusMovementModifiersEqual: () => true,
    } as never)
    return sent
  }

  function snapshotIds(sent: string[]): string[] {
    const frame = sent.find((s) => s.includes('WORLD_DELTA'))
    if (!frame) return []
    const msg = JSON.parse(frame) as { entities: Array<{ id: string }> }
    return msg.entities.map((e) => e.id)
  }

  it('replicates a near stranger but not one beyond 160 m', () => {
    const sent = broadcast([selfEntity() as never, remote('near', 100), remote('far', 500)])
    const ids = snapshotIds(sent)
    expect(ids).toContain('near')
    expect(ids).not.toContain('far')
  })

  it('always replicates priority (party/raid) members at any distance', () => {
    const sent = broadcast(
      [selfEntity() as never, remote('farfriend', 900)],
      { priority: new Set(['farfriend']) },
    )
    expect(snapshotIds(sent)).toContain('farfriend')
  })

  it('caps strangers at the 32 nearest', () => {
    const crowd = Array.from({ length: 40 }, (_, i) => remote(`c${i}`, 10 + i))
    const sent = broadcast([selfEntity() as never, ...crowd])
    const ids = snapshotIds(sent).filter((id) => id !== 'viewer')
    expect(ids).toHaveLength(32)
    expect(ids).toContain('c0')
    expect(ids).not.toContain('c39')
  })

  it('emits ENTER_AOI on entry and LEAVE_AOI on exit, exactly once each', () => {
    const known = new Map<string, Set<string>>()
    const first = broadcast([selfEntity() as never, remote('walker', 100)], { known })
    const enters1 = first.filter((s) => s.includes('PLAYER_ENTER_AOI'))
    expect(enters1).toHaveLength(1)
    expect(enters1[0]).toContain('"playerId":"walker"')
    expect(enters1[0]).toContain('"raceId":"human_male"')

    // Still inside: no second enter.
    const second = broadcast([selfEntity() as never, remote('walker', 120)], { known })
    expect(second.filter((s) => s.includes('PLAYER_ENTER_AOI'))).toHaveLength(0)

    // Left the radius: one leave.
    const third = broadcast([selfEntity() as never, remote('walker', 500)], { known })
    const leaves = third.filter((s) => s.includes('PLAYER_LEAVE_AOI'))
    expect(leaves).toHaveLength(1)
    expect(leaves[0]).toContain('"playerId":"walker"')
  })
})

// ── RP chat ranges ─────────────────────────────────────────────────────────

describe('ChatSystem RP ranges', () => {
  function setup() {
    const sentTo = new Map<string, string[]>()
    const mkPlayer = (id: string, x: number) => {
      const ws = { readyState: WebSocket.OPEN, send: (raw: string) => { sentTo.set(id, [...(sentTo.get(id) ?? []), raw]) } }
      const player = { id, name: id, ws, position: { x, y: 0, z: 0 } }
      return player
    }
    const players = new Map<string, PlayerState>()
    for (const p of [mkPlayer('sender', 0), mkPlayer('near24', 24), mkPlayer('far35', 35), mkPlayer('beside', 3)]) {
      players.set(p.id, p as unknown as PlayerState)
    }
    const chat = new ChatSystem({
      players,
      broadcastAll: () => {},
      sendTo: () => {},
      broadcastOthers: () => {},
      getPlayerPosition: (id) => players.get(id)?.position,
    })
    return { chat, sentTo, senderWs: players.get('sender')!.ws }
  }

  it('say reaches 24 m but not 35 m', () => {
    const { chat, sentTo, senderWs } = setup()
    expect(chat.handleChatSend('sender', 'local', 'hello', senderWs as never, 'say')).toBe(true)
    expect(sentTo.get('near24')?.some((s) => s.includes('hello'))).toBe(true)
    expect(sentTo.get('far35')?.some((s) => s.includes('hello')) ?? false).toBe(false)
  })

  it('whisper reaches only beside-you range', () => {
    const { chat, sentTo, senderWs } = setup()
    expect(chat.handleChatSend('sender', 'local', 'psst', senderWs as never, 'whisper')).toBe(true)
    expect(sentTo.get('beside')?.some((s) => s.includes('psst'))).toBe(true)
    expect(sentTo.get('near24')?.some((s) => s.includes('psst')) ?? false).toBe(false)
  })
})

// ── GameSession RP flows (donate / arrest) ─────────────────────────────────

describe('GameSession RP flows', () => {
  const createRoom = () => ({
    id: 'room-rp',
    name: 'Test Room',
    players: new Map(),
    selectedMap: 'aurelia_frontier',
    selectedMode: 'ffa',
    status: 'waiting',
    countdown: 0,
    hostId: 'host-1',
    maxPlayers: 16,
    killLimit: 10,
    roundDurationSec: 60,
    spawnPoints: [{ x: 0, y: 1, z: 0 }],
  })

  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

  function goldOf(session: GameSession, playerId: string): number {
    const invId = (session as unknown as { inventoryIdFor: (id: string) => string }).inventoryIdFor(playerId)
    const inv = inventoryManager.get(invId) as unknown as { items: Array<{ itemId: string; quantity: number }> } | null
    if (!inv) return 0
    return inv.items.filter((i) => i.itemId === 'gold_coin').reduce((sum, i) => sum + i.quantity, 0)
  }

  it('moves exactly 5 gold from donor to a begging player, and refuses a non-begging target', () => {
    const session = new GameSession(createRoom() as never, 60)
    const donorWs = fakeWs()
    const beggarWs = fakeWs()
    // Inventories persist across runs/workers (SQLite sink): evict first so
    // the kit-seed gold from an earlier run cannot skew the deltas. The
    // assertions are DELTAS from the seeded baseline, not absolutes.
    const invOf = (pid: string) => (session as unknown as { inventoryIdFor: (id: string) => string }).inventoryIdFor(pid)
    inventoryManager.evict(invOf('donor-1'))
    inventoryManager.evict(invOf('beggar-1'))
    try {
      session.addPlayer(donorWs, 'donor-1', 'Donor', { vocationId: 'vagabond' } as never)
      session.addPlayer(beggarWs, 'beggar-1', 'Beggar', { vocationId: 'beggar' } as never)
      inventoryManager.giveItem(invOf('donor-1'), 'gold_coin', 20)
      const donor0 = goldOf(session, 'donor-1')
      const beggar0 = goldOf(session, 'beggar-1')
      expect(donor0).toBeGreaterThanOrEqual(20)

      // Not begging yet: refused, no gold moves.
      session.handleGameplayCommand(donorWs, 'rp_beg_donate', { targetSessionPlayerId: 'beggar-1', amountGold: 5 })
      expect(goldOf(session, 'donor-1')).toBe(donor0)
      expect(goldOf(session, 'beggar-1')).toBe(beggar0)

      session.handleGameplayCommand(beggarWs, 'rp_emote_set', { emoteId: 'beg' })
      session.handleGameplayCommand(donorWs, 'rp_beg_donate', { targetSessionPlayerId: 'beggar-1', amountGold: 5 })
      expect(goldOf(session, 'donor-1')).toBe(donor0 - 5)
      expect(goldOf(session, 'beggar-1')).toBe(beggar0 + 5)

      // Immediate re-donation is cooldown-refused (no dupe by spam).
      session.handleGameplayCommand(donorWs, 'rp_beg_donate', { targetSessionPlayerId: 'beggar-1', amountGold: 5 })
      expect(goldOf(session, 'donor-1')).toBe(donor0 - 5)
      expect(goldOf(session, 'beggar-1')).toBe(beggar0 + 5)
    } finally {
      session.stop()
      inventoryManager.evict(invOf('donor-1'))
      inventoryManager.evict(invOf('beggar-1'))
    }
  })

  it('humans pay the merchant-bonus price at vendors; automatons pay full', () => {
    const session = new GameSession(createRoom() as never, 60)
    const humanWs = fakeWs()
    const botWs = fakeWs()
    session.addPlayer(humanWs, 'human-1', 'Human', { raceId: 'human_male' } as never)
    session.addPlayer(botWs, 'bot-1', 'Automaton', { raceId: 'automaton' } as never)
    const invOf = (pid: string) => (session as unknown as { inventoryIdFor: (id: string) => string }).inventoryIdFor(pid)
    inventoryManager.evict(invOf('human-1'))
    inventoryManager.evict(invOf('bot-1'))
    try {
      // buyVendorItem reads AURELIA_VENDORS (shared); drive the real first
      // vendored entry instead of a fixture vendor.
      const realVendor = AURELIA_VENDORS.find((v) => v.inventory.some((e) => e.kind === 'item' && e.price >= 20))!
      const entry = realVendor.inventory.find((e) => e.kind === 'item' && e.price >= 20)!
      inventoryManager.giveItem(invOf('human-1'), 'gold_coin', 500)
      inventoryManager.giveItem(invOf('bot-1'), 'gold_coin', 500)
      const humanBefore = goldOf(session, 'human-1')
      const botBefore = goldOf(session, 'bot-1')
      expect(session.buyVendorItem('human-1', realVendor.id, entry.id).ok).toBe(true)
      expect(session.buyVendorItem('bot-1', realVendor.id, entry.id).ok).toBe(true)
      const humanPaid = humanBefore - goldOf(session, 'human-1')
      const botPaid = botBefore - goldOf(session, 'bot-1')
      expect(botPaid).toBe(entry.price)
      expect(humanPaid).toBe(Math.max(1, Math.ceil(entry.price * 0.95)))
    } finally {
      session.stop()
      inventoryManager.evict(invOf('human-1'))
      inventoryManager.evict(invOf('bot-1'))
    }
  })

  it('automatons take no poison damage; bullets still land', () => {
    const session = new GameSession(createRoom() as never, 60)
    const botWs = fakeWs()
    const srcWs = fakeWs()
    session.addPlayer(botWs, 'bot-2', 'Automaton', { raceId: 'automaton' } as never)
    session.addPlayer(srcWs, 'src-2', 'Shooter', { raceId: 'human_male' } as never)
    const players = (session as unknown as { players: Map<string, PlayerState> }).players
    const bot = players.get('bot-2')!
    const hp0 = bot.health
    session.applyDamage('bot-2', 25, 'src-2', { damageType: 'poison' })
    expect(bot.health).toBe(hp0)
    session.applyDamage('bot-2', 25, 'src-2', { damageType: 'bullet' })
    expect(bot.health).toBeLessThan(hp0)
    session.stop()
  })

  it('constable arrest cuffs a wanted player once, then the cooldown refuses', () => {
    const session = new GameSession(createRoom() as never, 60)
    const copWs = fakeWs()
    const crookWs = fakeWs()
    session.addPlayer(copWs, 'cop-1', 'Constable', { vocationId: 'constable' } as never)
    session.addPlayer(crookWs, 'crook-1', 'Crook', { vocationId: 'vagabond' } as never)
    const players = (session as unknown as { players: Map<string, PlayerState> }).players
    players.get('crook-1')!.wantedLevel = 2

    session.handleGameplayCommand(copWs, 'rp_wanted_action', { targetSessionPlayerId: 'crook-1', action: 'arrest' })
    const crook = players.get('crook-1')!
    expect(crook.wantedLevel).toBe(0)
    expect(crook.cuffedUntilMs ?? 0).toBeGreaterThan(Date.now())

    // Wanted again immediately: the per-constable cooldown refuses a re-cuff.
    crook.wantedLevel = 1
    session.handleGameplayCommand(copWs, 'rp_wanted_action', { targetSessionPlayerId: 'crook-1', action: 'arrest' })
    expect(crook.wantedLevel).toBe(1)
    session.stop()
  })
})
