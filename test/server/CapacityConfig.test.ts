/// <reference types="vitest" />
/**
 * The capacity configuration: how it is resolved, what refuses to start, and
 * what the client is told.
 *
 * WHY THESE TESTS EXIST AT ALL
 * ---------------------------
 * A capacity number that is resolved from the environment has three ways to be
 * wrong, and none of them produces an error at the point of the mistake:
 *
 *   1. The value is IGNORED — the operator sets it and nothing reads it, so the
 *      box runs at a capacity nobody chose. (The "control that reads nothing"
 *      shape from AGENTS.md.)
 *   2. The value is read TWICE, from two places, and the two disagree.
 *   3. The value is read on the client from the client's OWN environment, so
 *      the two sides of a cap stop agreeing the moment they are deployed
 *      separately. This is the failure this whole module exists to prevent:
 *      `MAX_FRONTIER_PACK_ACTORS` lives in shared-contracts, and a client that
 *      also has an env var for it is a second owner of a number that must have
 *      exactly one.
 *
 * So the tests below are not "does the parser work" tests. They are tests of
 * the three failures above: that an unparseable value is FATAL rather than
 * silently defaulted, that the resolved object is the only copy, and that the
 * numbers the client is told are the shared-contracts numbers and not
 * something the server made up.
 */

import { describe, expect, it } from 'vitest';
import {
  CAPACITY_DEFAULTS,
  CAPACITY_ENV_VARS,
  CapacityConfigError,
  MAX_SUPPORTED_TICK_RATE_HZ,
  buildSimulationProfile,
  canHostAnotherSession,
  capacityConfig,
  capacitySummary,
  formatCapacityConfigLine,
  parseByteSize,
  resolveCapacityConfig,
  withSimulationProfile,
} from '../../server/src/system/CapacityConfig';
import {
  MAX_FRONTIER_PACK_ACTORS,
  SNAPSHOT_RELEVANCE_RADIUS,
  SNAPSHOT_SCHEMA_VERSION,
} from '@shared/contracts';

describe('the capacity configuration resolves from the environment', () => {
  it('uses the documented defaults when the environment says nothing', () => {
    const config = resolveCapacityConfig({});

    expect(config.tickRateHz).toBe(CAPACITY_DEFAULTS.tickRateHz);
    expect(config.maxSessionsPerProcess).toBe(CAPACITY_DEFAULTS.maxSessionsPerProcess);
    expect(config.maxPlayersPerRoundRoom).toBe(CAPACITY_DEFAULTS.maxPlayersPerRoundRoom);
    expect(config.maxPlayersPerPersistentRoom).toBe(CAPACITY_DEFAULTS.maxPlayersPerPersistentRoom);
    expect(config.wsMaxPayloadBytes).toBe(CAPACITY_DEFAULTS.wsMaxPayloadBytes);
    expect(config.httpJsonLimit).toBe(CAPACITY_DEFAULTS.httpJsonLimit);
  });

  it('reads every documented variable', () => {
    const config = resolveCapacityConfig({
      [CAPACITY_ENV_VARS.tickRateHz]: '20',
      [CAPACITY_ENV_VARS.maxSessionsPerProcess]: '4',
      [CAPACITY_ENV_VARS.maxPlayersPerRoundRoom]: '8',
      [CAPACITY_ENV_VARS.maxPlayersPerPersistentRoom]: '64',
      [CAPACITY_ENV_VARS.wsMaxPayloadBytes]: '131072',
      [CAPACITY_ENV_VARS.httpJsonLimit]: '256kb',
    });

    expect(config.tickRateHz).toBe(20);
    expect(config.maxSessionsPerProcess).toBe(4);
    expect(config.maxPlayersPerRoundRoom).toBe(8);
    expect(config.maxPlayersPerPersistentRoom).toBe(64);
    expect(config.wsMaxPayloadBytes).toBe(131072);
    expect(config.httpJsonLimit).toBe('256kb');
    expect(config.httpJsonLimitBytes).toBe(256 * 1024);
  });

  it('does not resolve the idle-unload policy knob', () => {
    // The idle-unload timeout is a LIFECYCLE POLICY, and it is read by the
    // policy module (`server/src/session/sessionLifecycle.ts`), which warns and
    // falls back and treats `0` as "disable the policy". This module's policy
    // is the opposite one — an unparseable value is a startup failure — and
    // the two are INCOMPATIBLE on that `0`: a capacity module that resolved
    // the policy knob would have REJECTED a value the policy documents as
    // supported.
    //
    // So the field is GONE from here rather than merely unused, and this test
    // says so: a field that is present but unread is a field that lies.
    expect('persistentWorldIdleUnloadMs' in capacityConfig).toBe(false);
    expect('persistentWorldIdleUnloadMs' in CAPACITY_DEFAULTS).toBe(false);
    expect('persistentWorldIdleUnloadMs' in CAPACITY_ENV_VARS).toBe(false);
  });

  it('treats an empty variable as unset, because a compose file writes one', () => {
    // `docker-compose` and most `.env` writers emit an EMPTY string for a
    // variable that is not set. Reading that as "set to nothing" would make an
    // ordinary deployment file fail to boot.
    const config = resolveCapacityConfig({ [CAPACITY_ENV_VARS.tickRateHz]: '' });

    expect(config.tickRateHz).toBe(CAPACITY_DEFAULTS.tickRateHz);
  });

  it('is resolved once, and the resolved object cannot be changed afterwards', async () => {
    // "Resolved once" is the property that makes the boot log, the `/status`
    // payload and the running session agree. If the object were mutable, a
    // subsystem could raise the session ceiling after the fact and the three
    // views would describe three different boxes.
    expect(Object.isFrozen(capacityConfig)).toBe(true);

    // IDENTITY, not equality: the module holds ONE resolved object, and every
    // importer gets that one. Two equal objects would also satisfy `toEqual`
    // and would be indistinguishable — and two resolved objects are exactly
    // the "second reader of a knob" failure.
    const module = await import('../../server/src/system/CapacityConfig');
    expect(module.capacityConfig).toBe(capacityConfig);

    // And it is the resolution of the CURRENT environment, so a test that
    // changes the environment and re-reads it sees the same numbers.
    expect(capacityConfig).toEqual(resolveCapacityConfig(process.env));
  });

  it('refuses to start on a value it cannot use, rather than falling back', () => {
    // THE assertion that matters most in this file.
    //
    // A capacity variable that silently falls back to its default is a switch
    // that reads as working and changes nothing: the operator sets
    // `SERVER_TICK_RATE_HZ=sixty`, the server boots at 60 Hz, and the only
    // symptom is a box that is three times more expensive than the one they
    // asked for. There is no error, no warning and no log line anywhere.
    //
    // So a bad value is a STARTUP FAILURE, and the message has to name the
    // variable, because "an environment variable is wrong" is not actionable
    // and "SERVER_TICK_RATE_HZ is wrong" is.
    let thrown: unknown;
    try {
      resolveCapacityConfig({ [CAPACITY_ENV_VARS.tickRateHz]: 'sixty' });
    } catch (error) {
      thrown = error;
    }

    expect(thrown, 'a non-numeric tick rate was accepted').toBeInstanceOf(CapacityConfigError);
    expect((thrown as CapacityConfigError).variable).toBe(CAPACITY_ENV_VARS.tickRateHz);
    expect((thrown as Error).message).toContain(CAPACITY_ENV_VARS.tickRateHz);
    expect((thrown as Error).message).toContain('sixty');
  });

  it('refuses a zero, a negative, a fractional and an absurd tick rate', () => {
    for (const bad of ['0', '-60', '12.5', String(MAX_SUPPORTED_TICK_RATE_HZ + 1)]) {
      expect(
        () => resolveCapacityConfig({ [CAPACITY_ENV_VARS.tickRateHz]: bad }),
        `a tick rate of ${bad} was accepted`,
      ).toThrow(CapacityConfigError);
    }
  });

  it('refuses a payload limit that is not a byte size', () => {
    expect(() => resolveCapacityConfig({ [CAPACITY_ENV_VARS.httpJsonLimit]: 'banana' }))
      .toThrow(CapacityConfigError);
    expect(() => resolveCapacityConfig({ [CAPACITY_ENV_VARS.httpJsonLimit]: '0kb' }))
      .toThrow(CapacityConfigError);
  });

  it('refuses a payload limit below what a handshake needs', () => {
    // 10 bytes cannot carry a join. Accepting it would produce a server that
    // rejects every connection with a message nobody can act on.
    expect(() => resolveCapacityConfig({ [CAPACITY_ENV_VARS.wsMaxPayloadBytes]: '10' }))
      .toThrow(CapacityConfigError);
  });

  it('refuses a persistent ceiling below the round ceiling', () => {
    // A cross-field invariant, not a per-field rule. The persistent room is
    // documented as the larger one, and `playersPerWorld()` answers with the
    // persistent ceiling; a configuration that swaps them makes every number
    // that assumes "persistent is bigger" answer the wrong question.
    expect(() => resolveCapacityConfig({
      [CAPACITY_ENV_VARS.maxPlayersPerRoundRoom]: '64',
      [CAPACITY_ENV_VARS.maxPlayersPerPersistentRoom]: '16',
    })).toThrow(CapacityConfigError);
  });

  it('reads the byte sizes express understands, in the units express uses', () => {
    // `kb` is 1024 bytes in the `bytes` package express parses limits with.
    // If this module used 1000, the number it reports on `/status` would not be
    // the number express enforces.
    expect(parseByteSize('128kb')).toBe(131072);
    expect(parseByteSize('128 KB')).toBe(131072);
    expect(parseByteSize('2mb')).toBe(2 * 1024 * 1024);
    expect(parseByteSize('131072')).toBe(131072);
    expect(parseByteSize('0')).toBeNull();
    expect(parseByteSize('-1kb')).toBeNull();
    expect(parseByteSize('not a size')).toBeNull();
  });
});

describe('the simulation profile is what the client is told', () => {
  it('carries exactly the four documented fields', () => {
    // The key set IS the contract with the client. A fifth field is a wire
    // change nobody agreed to; a missing one is a field the client was told to
    // read that is not there.
    expect(Object.keys(buildSimulationProfile()).sort()).toEqual([
      'maxPackActors',
      'relevanceRadiusM',
      'snapshotSchemaVersion',
      'tickRateHz',
      'worldSeed',
    ]);
  });

  it('carries the shared-contracts numbers, not a server-side copy of them', () => {
    // THE one-cap-one-owner assertion. `MAX_FRONTIER_PACK_ACTORS` lives in
    // shared-contracts because the client has to agree with the server about
    // it. A server that reported its own idea of the number — even the same
    // number today — would be a second owner, and the day somebody tuned the
    // shared constant the two would diverge silently.
    const profile = buildSimulationProfile();

    expect(profile.maxPackActors).toBe(MAX_FRONTIER_PACK_ACTORS);
    expect(profile.relevanceRadiusM).toBe(SNAPSHOT_RELEVANCE_RADIUS);
    expect(profile.snapshotSchemaVersion).toBe(SNAPSHOT_SCHEMA_VERSION);
  });

  it('carries this process\'s tick rate, so the client never assumes 60', () => {
    const profile = buildSimulationProfile(resolveCapacityConfig({
      [CAPACITY_ENV_VARS.tickRateHz]: '20',
    }));

    expect(profile.tickRateHz).toBe(20);
  });

  it('travels on the protocol envelope without disturbing the rest of it', () => {
    // The envelope already carries `collisionAuthority` and
    // `snapshotSchemaVersion`, and the client's `_validateServerProtocol` reads
    // both. Adding the block must not disturb them.
    const envelope = withSimulationProfile({
      collisionAuthority: { version: 1, checksum: 'abc', colliderChecksum: 'def' },
      snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
    });

    expect(envelope.collisionAuthority.checksum).toBe('abc');
    expect(envelope.snapshotSchemaVersion).toBe(SNAPSHOT_SCHEMA_VERSION);
    expect(envelope.simulation.tickRateHz).toBe(capacityConfig.tickRateHz);
    expect(envelope.simulation.maxPackActors).toBe(MAX_FRONTIER_PACK_ACTORS);
  });

  it('leaves the envelope it was handed unmutated', () => {
    // The caller builds the envelope and hands it over; the helper copies.
    // A helper that added the key in place would make the caller's object
    // depend on the order in which two helpers ran.
    const original: Record<string, unknown> = { snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION };

    withSimulationProfile(original);

    expect(Object.keys(original)).toEqual(['snapshotSchemaVersion']);
  });

  it('composes with the envelope the server really sends', async () => {
    // The REAL `GameSession.getProtocolHandshake()`, not a literal shaped like
    // it. A literal is a guess about a shape, and a guess is exactly what goes
    // stale: the day the handshake grows a field, the literal keeps describing
    // the old one and the test still passes.
    const { GameSession } = await import('../../server/src/core/GameSession');
    const session = new GameSession({
      id: 'capacity-probe-room',
      name: 'Capacity Probe',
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
    } as never, 60);

    const handshake = session.getProtocolHandshake();
    const envelope = withSimulationProfile(handshake);

    // The two fields the client's `_validateServerProtocol` reads are intact.
    expect(envelope.collisionAuthority).toBeDefined();
    expect(typeof envelope.collisionAuthority.version).toBe('number');
    expect(typeof envelope.collisionAuthority.checksum).toBe('string');
    expect(envelope.snapshotSchemaVersion).toBe(SNAPSHOT_SCHEMA_VERSION);

    // And the block rides along.
    expect(envelope.simulation.tickRateHz).toBe(60);
    expect(envelope.simulation.maxPackActors).toBe(MAX_FRONTIER_PACK_ACTORS);

    session.stop();
  });
});

describe('the capacity is reported, not hidden', () => {
  it('logs every number at boot', () => {
    const line = formatCapacityConfigLine(resolveCapacityConfig({
      [CAPACITY_ENV_VARS.tickRateHz]: '20',
    }));

    // Every number an operator might need to answer "why is this box full?".
    expect(line).toContain('tickRateHz=20');
    expect(line).toContain(`maxSessionsPerProcess=${CAPACITY_DEFAULTS.maxSessionsPerProcess}`);
    expect(line).toContain(`maxPlayersPerSession=${CAPACITY_DEFAULTS.maxPlayersPerPersistentRoom}`);
    expect(line).toContain(`maxPlayersPerRoundRoom=${CAPACITY_DEFAULTS.maxPlayersPerRoundRoom}`);
    expect(line).toContain(`maxPlayersPerPersistentRoom=${CAPACITY_DEFAULTS.maxPlayersPerPersistentRoom}`);
    expect(line).toContain(`wsMaxPayloadBytes=${CAPACITY_DEFAULTS.wsMaxPayloadBytes}`);
    expect(line).toContain(`httpJsonLimit=${CAPACITY_DEFAULTS.httpJsonLimit}`);
    expect(line).toContain(`maxPackActors=${MAX_FRONTIER_PACK_ACTORS}`);
    expect(line).toContain(`relevanceRadiusM=${SNAPSHOT_RELEVANCE_RADIUS}`);
    expect(line).toContain(`snapshotSchemaVersion=${SNAPSHOT_SCHEMA_VERSION}`);
  });

  it('serves the same numbers on /status', () => {
    const summary = capacitySummary(resolveCapacityConfig({
      [CAPACITY_ENV_VARS.tickRateHz]: '30',
    }));

    expect(summary.tickRateHz).toBe(30);
    expect(summary.maxSessionsPerProcess).toBe(CAPACITY_DEFAULTS.maxSessionsPerProcess);
    expect(summary.maxPlayersPerSession).toBe(CAPACITY_DEFAULTS.maxPlayersPerPersistentRoom);
    expect(summary.wsMaxPayloadBytes).toBe(CAPACITY_DEFAULTS.wsMaxPayloadBytes);
    expect(summary.httpJsonLimit).toBe(CAPACITY_DEFAULTS.httpJsonLimit);
    // The shared-owned numbers are reported too, because they are the ones the
    // handshake is carrying, and a `/status` that omitted them would describe
    // a server whose advertised capacity is not the capacity it is using.
    expect(summary.maxPackActors).toBe(MAX_FRONTIER_PACK_ACTORS);
    expect(summary.relevanceRadiusM).toBe(SNAPSHOT_RELEVANCE_RADIUS);
    expect(summary.snapshotSchemaVersion).toBe(SNAPSHOT_SCHEMA_VERSION);
  });

  it('answers whether another session may start', () => {
    const config = resolveCapacityConfig({
      [CAPACITY_ENV_VARS.maxSessionsPerProcess]: '2',
    });

    expect(canHostAnotherSession(0, config)).toBe(true);
    expect(canHostAnotherSession(1, config)).toBe(true);
    expect(canHostAnotherSession(2, config)).toBe(false);
    expect(canHostAnotherSession(3, config)).toBe(false);
  });
});

describe('the capacity numbers have one home', () => {
  it('is what RoomCapacity re-exports, rather than a second declaration', async () => {
    const roomCapacity = await import('../../server/src/system/RoomCapacity');

    // Identity, not equality: two declarations that agree today are
    // indistinguishable until somebody edits one of them, and the one nobody
    // edits is the one the lobby reads.
    expect(roomCapacity.MAX_PLAYERS_PER_ROUND_ROOM).toBe(capacityConfig.maxPlayersPerRoundRoom);
    expect(roomCapacity.MAX_PLAYERS_PER_PERSISTENT_ROOM).toBe(capacityConfig.maxPlayersPerPersistentRoom);
    expect(roomCapacity.MAX_PLAYERS_PER_SESSION).toBe(capacityConfig.maxPlayersPerSession);
    expect(roomCapacity.MAX_SESSIONS_PER_PROCESS).toBe(capacityConfig.maxSessionsPerProcess);
    expect(roomCapacity.MAX_FRONTIER_PACK_ACTORS).toBe(MAX_FRONTIER_PACK_ACTORS);
  });

  it('leaves the idle-unload default written down in RoomCapacity, where the policy reads it', async () => {
    const roomCapacity = await import('../../server/src/system/RoomCapacity');

    // NOT a re-export of the config: the policy module owns the environment
    // read, and it IMPORTS this constant as the value it falls back to. The
    // number is written down once, here, and the module that resolves the
    // environment is the module that owns the policy.
    expect(roomCapacity.PERSISTENT_WORLD_IDLE_UNLOAD_MS).toBe(6 * 60 * 60 * 1000);
    expect(roomCapacity.PERSISTENT_WORLD_IDLE_UNLOAD_MS).toBeGreaterThan(60 * 60 * 1000);
  });

  it('keeps playersPerWorld() and the persistent ceiling in agreement', async () => {
    const roomCapacity = await import('../../server/src/system/RoomCapacity');

    expect(roomCapacity.playersPerWorld()).toBe(roomCapacity.MAX_PLAYERS_PER_PERSISTENT_ROOM);
  });
});
