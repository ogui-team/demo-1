/**
 * The server's tick rate travels in the HANDSHAKE, once.
 *
 * WHAT THIS PINS
 * --------------
 * The server used to broadcast `TICK_SYNC` to every client on every tick,
 * carrying a number that cannot change for the life of the session. The wave's
 * claim was that the handshake's `simulation` block replaces it — and when the
 * merge pass checked, the claim was FALSE in the merged tree:
 *
 *   - the client still fell back to a LITERAL 60 (`msg.targetTickRate ?? 60`);
 *   - `NetworkManager.applyServerHandshake` was complete, tested, and had
 *     **no call site anywhere** — the "constructed but not wired" shape this
 *     repo keeps paying for;
 *   - the server still broadcast the message every tick.
 *
 * So a client against a 20 Hz server would have had every interpolation
 * window and every state-send cadence wrong by a factor of three, and
 * nothing would have said so.
 *
 * A 20 Hz server tick is the single biggest saving available on a small box
 * (2-3x cheaper), so this is not a detail.
 *
 * WHAT EACH CASE IS FOR
 * ---------------------
 * A. The client READS the rate from the handshake.
 * B. The client PUBLISHES it, so every consumer reads the same value.
 * C. The per-tick message path uses the LEARNED rate, not a literal 60.
 * D. A handshake with no rate is a REPORTED fallback, not a silent one.
 * E. The composition wires the transport — the guard against the reader
 *    being built and never called.
 * F. The server no longer broadcasts the message.
 * G. The server's handshake carries the block.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

import { MultiplayerClient } from '../../client/src/3-network/network/MultiplayerClient';
import { SNAPSHOT_SCHEMA_VERSION } from '@shared/contracts';
import {
  DEFAULT_SERVER_TICK_RATE_HZ,
  NetworkManager,
  readSimulationProfile,
} from '../../client/src/3-network/network/NetworkManager';
import { createSystemContext } from '../../client/src/4-runtime/runtime/foundation/EngineBootstrapCore';
import { Entity } from '../../client/src/1-kernel/core/Entity';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function protocolWithRate(tickRateHz: number): Record<string, unknown> {
  return {
    snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
    simulation: {
      tickRateHz,
      maxPackActors: 512,
      relevanceRadiusM: 72,
      snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
    },
  };
}

function makeClient(): MultiplayerClient {
  const client = new MultiplayerClient();
  // The engine's public API touches the DOM and the game bus in ways a unit
  // test does not need. The handshake path under test does not use either.
  return client;
}

describe('the server tick rate travels in the handshake', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('A. the client READS the rate from the handshake', () => {
    const client = makeClient();
    expect(client.getServerTickRateHz()).toBe(DEFAULT_SERVER_TICK_RATE_HZ);

    (client as any)['_handleMessage'](
      JSON.stringify({
        type: 'JOIN_ACK',
        playerId: 'player-1',
        roomId: 'room-1',
        hosted: true,
        protocol: protocolWithRate(20),
      }),
    );

    expect(client.getServerTickRateHz()).toBe(20);
  });

  it('B. the client PUBLISHES the rate, so every consumer reads one value', () => {
    const client = makeClient();
    const seen: number[] = [];
    client.on('server_handshake', (data) => {
      seen.push(data.tickRateHz);
    });

    (client as any)['_handleMessage'](
      JSON.stringify({
        type: 'JOIN_ACK',
        playerId: 'player-1',
        roomId: 'room-1',
        hosted: true,
        protocol: protocolWithRate(20),
      }),
    );

    expect(seen).toEqual([20]);
  });

  it('C. the per-tick message path uses the LEARNED rate, not a literal 60', () => {
    const client = makeClient();
    const tickSyncs: number[] = [];
    client.on('tick_sync', (data) => {
      tickSyncs.push(data.tickRate);
    });

    (client as any)['_handleMessage'](
      JSON.stringify({
        type: 'JOIN_ACK',
        playerId: 'player-1',
        roomId: 'room-1',
        hosted: true,
        protocol: protocolWithRate(20),
      }),
    );

    // A legacy server may still broadcast TICK_SYNC. When it does, the rate
    // in the event must be the HANDSHAKE's rate, not a hardcoded 60.
    (client as any)['_handleMessage'](
      JSON.stringify({
        type: 'TICK_SYNC',
        tick: 7,
        timestamp: 1700000000000,
        targetTickRate: 60,
      }),
    );

    expect(tickSyncs).toEqual([20]);
  });

  it('D. a handshake with no rate is a REPORTED fallback, not a silent one', () => {
    const client = makeClient();
    const info = vi.spyOn(console, 'info');

    (client as any)['_handleMessage'](
      JSON.stringify({
        type: 'JOIN_ACK',
        playerId: 'player-1',
        roomId: 'room-1',
        hosted: true,
        protocol: { snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION },
      }),
    );

    expect(client.getServerTickRateHz()).toBe(DEFAULT_SERVER_TICK_RATE_HZ);
    // A client quietly assuming 60 against a 20 Hz server is
    // indistinguishable from "the tick rate change did not work".
    expect(info.mock.calls.some((call) => String(call[0]).includes('no simulation.tickRateHz'))).toBe(true);
  });

  it('E. the composition wires the transport — the reader is not left uncalled', () => {
    // A FakeTransport, exactly as `NetworkManager.tickRate.test.ts` does it.
    const transport = {
      sendState: vi.fn(),
      onStateReceived: vi.fn(),
      disconnect: vi.fn(),
    };
    const localEntity = new Entity('local-1', 'player', {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
    });
    localEntity.addComponent({ name: 'localPlayer', data: {} });
    const entityManager = {
      getEntities: vi.fn(() => [localEntity]),
      createEntity: vi.fn(),
      destroyEntity: vi.fn(),
    };
    const networkManager = new NetworkManager(entityManager as any, transport as any, 'local-1', false);
    const client = makeClient();

    createSystemContext({
      eventBus: { on: vi.fn(), emit: vi.fn(), off: vi.fn(), once: vi.fn(), clear: vi.fn() } as never,
      entityManager: null,
      networkManager,
      networkSyncSystem: null,
      replicationSystem: null,
      multiplayerClient: client,
      resourceManager: null,
      resolveSystem: () => null,
    });

    (client as any)['_handleMessage'](
      JSON.stringify({
        type: 'JOIN_ACK',
        playerId: 'player-1',
        roomId: 'room-1',
        hosted: true,
        protocol: protocolWithRate(20),
      }),
    );

    // The transport's rate is the handshake's rate — one handshake, one
    // number, and the transport asks the client rather than reading the
    // envelope a second time.
    expect(networkManager.getServerTickRateHz()).toBe(20);
  });

  it('F. the server no longer broadcasts TICK_SYNC on every tick', () => {
    const source = readFileSync(
      path.join(REPO_ROOT, 'server', 'src', 'core', 'GameSession.ts'),
      'utf8',
    );

    // PROVE THE SCAN MATCHED. A guard whose region extraction silently
    // matched nothing passes on any input whatsoever — including the bug.
    const tickBody = source.slice(source.indexOf('private _gameTick()'));
    expect(tickBody.length).toBeGreaterThan(0);
    expect(source).toContain('private _gameTick()');

    // And the message itself is gone from the file: the rate is stated once,
    // in the handshake.
    expect(source).not.toContain("type: 'TICK_SYNC'");
  });

  it('G. the server handshake carries the simulation block', () => {
    // The pure builder, and the envelope helper that is the ONLY way an
    // envelope acquires the block.
    const profile = readSimulationProfile(protocolWithRate(20));
    expect(profile.tickRateHz).toBe(20);

    const source = readFileSync(
      path.join(REPO_ROOT, 'server', 'src', 'core', 'GameSession.ts'),
      'utf8',
    );
    // PROVE THE SCAN MATCHED, again.
    expect(source).toContain('getProtocolHandshake(');
    expect(source).toContain('withSimulationProfile(');
  });
});
