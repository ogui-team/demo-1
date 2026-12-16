import { describe, expect, it, vi } from 'vitest';
import { type LobbyRoom } from '../../server/src/sessionContracts';
import { GameSession } from '../../server/src/core/GameSession';
import { type PlayerState } from '../../packages/shared-contracts/src/gameplay/entity'; import type { FrontierArchetypeId } from '../../packages/shared-contracts/src/gameplay/frontier-archetypes'; import type { WebSocket as WS } from 'ws';
import {
  buildStatusMovementModifier,
  type StatusTrackedPlayer,
} from '../../server/src/gameplay/StatusRuntime';
import {
  GALLOP_SPEED_MULT,
  MOUNT_SUMMON_CONFIG,
  getMountVariantStats,
  type MountVariantId,
} from '../../packages/shared-contracts/src/gameplay/frontier-mounts';
import { CARAVAN_ROUTE_WAYPOINTS } from '../../packages/shared-contracts/src/gameplay/caravan';
import { PACK_ARCHETYPES } from '../../packages/shared-contracts/src/gameplay/frontier-pack';
import { sanitizeSpeedMultiplier, MAX_STATUS_SPEED_MULTIPLIER } from '../../server/src/movement/MovementRuntime';

// E4: mounts, gallop stamina and the 2-seat caravan convoy. The session is
// the authority; these tests drive it through the same command handlers the
// clients use, then inspect the authoritative state (through a typed unknown
// cast — no `as any`).

function lobby(): LobbyRoom {
  return {
    id: 'e4-test-session',
    name: 'E4 Test',
    players: new Map(),
    selectedMap: 'aurelia_frontier',
    selectedMode: 'frontier',
    status: 'playing',
    countdown: 0,
    hostId: 'host',
    maxPlayers: 8,
    killLimit: 0,
    roundDurationSec: 0,
    persistent: false,
    social: false,
    spawnPoints: [],
    stagedWorldObjects: new Map(),
    botCount: 0,
    worldSeed: 1,
  } as unknown as LobbyRoom;
}

function makePlayer(id: string, overrides: Partial<PlayerState> = {}): PlayerState {
  return {
    id,
    name: id,
    archetypeId: 'basalt-guardian',
    frontierArchetypeId: 'vanguard' as unknown as FrontierArchetypeId,
    allocation: { strength: 0, dexterity: 0, vitality: 0, energy: 0 },
    archetypeName: 'Vanguard',
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: 0, y: 0, z: 0 },
    velocity: { x: 0, y: 0, z: 0 },
    isCrouching: false,
    isAirborne: false,
    groundHeight: 0,
    jumpHeld: false,
    currentInput: {},
    jumpBufferRemaining: 0,
    coyoteTimeRemaining: 0,
    airJumpsRemaining: 0,
    pendingMovementIntent: null,
    activeMovementStatuses: [],
    statusMovementModifier: null,
    debugStatusOverride: null,
    mountVariantId: null,
    mountGalloping: false,
    health: 100,
    maxHealth: 100,
    armor: 0,
    maxArmor: 0,
    mana: 100,
    maxMana: 100,
    damageReduction: 0,
    damageMultiplier: 1,
    attackSpeed: 1,
    moveSpeed: 5,
    dead: false,
    lastUpdate: 0,
    lastInputSeq: 0,
    lastProcessedInputSeq: 0,
    lastProcessedInputTick: 0,
    lastMoveCommandAt: 0,
    kills: 0,
    deaths: 0,
    level: 1,
    exp: 0,
    ping: 0,
    equipment: [],
    respawnAt: null,
    ...overrides,
  };
}

function wsMock(): { readyState: number; sent: unknown[]; send: ReturnType<typeof vi.fn>; close: () => void; terminate: () => void } {
  const sent: unknown[] = [];
  return {
    readyState: 1,
    sent,
    send: vi.fn((m: unknown) => { sent.push(m); }),
    close: () => undefined,
    terminate: () => undefined,
  } as unknown as { readyState: number; sent: unknown[]; send: ReturnType<typeof vi.fn>; close: () => void; terminate: () => void };
}

function connectPlayer(session: unknown, playerId: string, ws: { sent: unknown[] }): void {
  const players = playersOf(session);
  if (!players.has(playerId)) players.set(playerId, makePlayer(playerId));
  players.get(playerId)!.ws = ws;
  (session as unknown as { wsToId: Map<unknown, string> }).wsToId.set(ws, playerId);
}

function playersOf(session: unknown): Map<string, PlayerState> {
  return (session as unknown as { players: Map<string, PlayerState> }).players;
}

function mountStatesOf(session: unknown): Map<string, unknown> {
  return (session as unknown as { playerMountStates: Map<string, unknown> }).playerMountStates;
}

function convoysOf(session: unknown): Map<string, unknown> {
  return (session as unknown as { caravans: Map<string, unknown> }).caravans;
}

function tickStatus(session: unknown, now: number): void {
  (session as unknown as { _updatePlayerStatusMovementModifiers: (n: number) => void })._updatePlayerStatusMovementModifiers(now);
}

function tickCaravans(session: unknown, now: number): void {
  (session as unknown as { _tickCaravans: (n: number) => void })._tickCaravans(now);
}

describe('E4 mount cast (2s, interrupted by damage)', () => {
  it('summons into casting state, becomes active after the cast, and aborts on damage', () => {
    const session = new GameSession(lobby());
    const p1ws = wsMock();
    connectPlayer(session, 'p1', p1ws);

    const summon = (session as unknown as { _handleMountSummon: (pid: string, vid: string, pos: { x: number; y: number; z: number }) => { ok: boolean; castUntilMs?: number } })._handleMountSummon('p1', 'frontier-strider', { x: 0, y: 0, z: 0 });
    expect(summon.ok).toBe(true);
    expect(summon.castUntilMs).toBeGreaterThan(Date.now());

    const state = mountStatesOf(session).get('p1')!;
    expect((state as { status: string }).status).toBe('casting');

    // Damage during the cast aborts it (before the 2s cast time elapses).
    session.applyDamage('p1', 40, 'p2');
    expect(mountStatesOf(session).has('p1')).toBe(false);

    // A fresh summon during the forced-dismount cooldown is refused.
    session.handleGameplayCommand(p1ws as unknown as WS, 'mount_summon', {
      variantId: 'frontier-strider',
      x: 0,
      y: 0,
      z: 0,
    });
    expect(mountStatesOf(session).has('p1')).toBe(false);

    // After the cooldown window the cast can start again. The cooldowns are
    // wall-clock based, so wind both stored timestamps into the past directly.
    const cooldowns = (session as unknown as { playerMountCooldowns: Map<string, number> }).playerMountCooldowns;
    cooldowns.set('mount_forced_p1', Date.now() - MOUNT_SUMMON_CONFIG.forcedDismountCooldownSeconds * 1000 - 1000);
    cooldowns.set('mount_summon_p1', Date.now() - MOUNT_SUMMON_CONFIG.dismissCooldownSeconds * 1000 - 1000);
    // The damage that interrupted the cast has worn off; the player is no longer in combat.
    playersOf(session).get('p1')!.health = 100;
    const summon2 = (session as unknown as { _handleMountSummon: (pid: string, vid: string, pos: { x: number; y: number; z: number }) => { ok: boolean; castUntilMs?: number } })._handleMountSummon('p1', 'frontier-strider', { x: 0, y: 0, z: 0 });
    expect(summon2.ok).toBe(true);
    expect(mountStatesOf(session).has('p1')).toBe(true);
    expect((mountStatesOf(session).get('p1')! as { status: string }).status).toBe('casting');
  });
});

describe('E4 mount gallop and stamina', () => {
  it('toggles gallop, drains stamina while galloping and applies the gallop multiplier', () => {
    const session = new GameSession(lobby());
    const p1ws = wsMock();
    connectPlayer(session, 'p1', p1ws);

    session.handleGameplayCommand(p1ws as unknown as WS, 'mount_summon', { variantId: 'frontier-strider', x: 0, y: 0, z: 0 });
    tickStatus(session, Date.now() + 3000);

    session.handleAction(p1ws as unknown as WS, 'mount_gallop', { action: 'mount_gallop' });
    const stateAfterGallop = mountStatesOf(session).get('p1')!;
    expect((stateAfterGallop as { isGalloping: boolean }).isGalloping).toBe(true);

    // 30s of galloping at 20/s: stamina 100 -> 0, gallop forced off.
    tickStatus(session, Date.now() + 30_000);
    const drained = mountStatesOf(session).get('p1')!;
    expect((drained as { stamina: number }).stamina).toBe(0);
    expect((drained as { isGalloping: boolean }).isGalloping).toBe(false);

    // The composed multiplier: strider 2.5 x gallop 1.5 = 3.75 (above 1,
    // below the new 5.0 anti-cheat ceiling).
    const modifier = buildStatusMovementModifier({
      activeMovementStatuses: [],
      debugStatusOverride: null,
      rotation: { x: 0, y: 0, z: 0 },
      mountVariantId: 'frontier-strider' as MountVariantId,
      mountGalloping: true,
    } as unknown as StatusTrackedPlayer);
    expect(modifier!.speedMultiplier).toBeCloseTo(2.5 * GALLOP_SPEED_MULT, 6);
  });
});

describe('E4 anti-cheat ceiling admits a galloping mount', () => {
  it('does not clamp a mounted galloping strider into a rubber-band', () => {
    const strider = getMountVariantStats('frontier-strider')!;
    const effective = strider.baseSpeedMult * GALLOP_SPEED_MULT;
    expect(effective).toBeLessThanOrEqual(MAX_STATUS_SPEED_MULTIPLIER);
    expect(sanitizeSpeedMultiplier(effective)).toBe(effective);
  });
});

describe('E4 caravan: seats, boarding, ambush and arrival reward', () => {
  it('lets a driver start, passengers board/alight, ambushes the moving convoy and pays everyone on arrival', () => {
    const session = new GameSession(lobby());
    const players = playersOf(session);
    const ownerWs = wsMock();
    const p2ws = wsMock();
    const p3ws = wsMock();
    connectPlayer(session, 'owner', ownerWs);
    connectPlayer(session, 'p2', p2ws);
    connectPlayer(session, 'p3', p3ws);
    playersOf(session).get('owner')!.position = { x: 0, y: 0, z: 0 };
    playersOf(session).get('p2')!.position = { x: 1, y: 0, z: 1 };
    playersOf(session).get('p3')!.position = { x: 2, y: 0, z: 2 };

    // Driver starts the convoy at Castle Gate.
    (session as unknown as { _handleCaravanStart: (pid: string, cid: string, wid: string) => void })._handleCaravanStart('owner', 'convoy-1', 'castle_gate');
    const convoy = convoysOf(session).get('convoy-1');
    expect(convoy).toBeDefined();
    expect((convoy as { state: string }).state).toBe('idle');
    expect((convoy as { seats: Record<number, string | null> }).seats).toEqual({ 0: 'owner' });

    // p2 boards seat 1.
    session.handleAction(p2ws as unknown as WS, 'caravan_board', { action: 'caravan_board', convoyId: 'convoy-1', seatIndex: 1 });
    expect((convoy as { seats: Record<number, string | null> }).seats).toEqual({ 0: 'owner', 1: 'p2' });

    // p3 cannot take the same seat.
    session.handleAction(p3ws as unknown as WS, 'caravan_board', { action: 'caravan_board', convoyId: 'convoy-1', seatIndex: 1 });
    expect((convoy as { seats: Record<number, string | null> }).seats).toEqual({ 0: 'owner', 1: 'p2' });

    // p3 boards seat 2.
    session.handleAction(p3ws as unknown as WS, 'caravan_board', { action: 'caravan_board', convoyId: 'convoy-1', seatIndex: 2 });
    expect((convoy as { seats: Record<number, string | null> }).seats).toEqual({ 0: 'owner', 1: 'p2', 2: 'p3' });

    // p2 alights.
    session.handleAction(p2ws as unknown as WS, 'caravan_alight', { action: 'caravan_alight', convoyId: 'convoy-1' });
    expect((convoy as { seats: Record<number, string | null> }).seats).toEqual({ 0: 'owner', 2: 'p3' });

    // Advance waypoint by waypoint (the server refuses skipped waypoints). The
    // first one puts the convoy into `moving` at a non-settlement waypoint.
    for (let i = 1; i < CARAVAN_ROUTE_WAYPOINTS.length; i += 1) {
      (session as unknown as { _handleCaravanWaypoint: (pid: string, cid: string, wid: string) => void })._handleCaravanWaypoint('owner', 'convoy-1', CARAVAN_ROUTE_WAYPOINTS[i].id);
      if (i === 1) expect((convoy as { state: string }).state).toBe('moving');
    }

    // E4 ambush: move the ambush clock into the past and tick -> bandits spawn
    // at the current (non-settlement) waypoint.
    (session as unknown as { caravanAmbushAt: Map<string, number> }).caravanAmbushAt.set('convoy-1', 0);
    tickCaravans(session, Date.now() + 100_000);
    const nextAmbush = (session as unknown as { caravanAmbushAt: Map<string, number> }).caravanAmbushAt.get('convoy-1')!;
    expect(nextAmbush).toBeGreaterThan(Date.now() + 100_000);

    // Arrival: convoy is deleted and everyone aboard is paid + reputation.
    (session as unknown as { _handleCaravanArrived: (pid: string, cid: string) => void })._handleCaravanArrived('owner', 'convoy-1');
    expect(convoysOf(session).has('convoy-1')).toBe(false);

    const rep = (session as unknown as { convoyReputation: Map<string, number> }).convoyReputation;
    expect(rep.get('convoy_rep_owner')).toBe(200);
    expect(rep.get('convoy_rep_p3')).toBe(100);
    expect(rep.get('convoy_rep_p2')).toBeUndefined();
  });
});
