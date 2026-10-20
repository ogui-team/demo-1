import { describe, expect, it } from 'vitest';

import { run } from './loadHarnessApi';

/**
 * THE VERDICT
 * ============
 *
 * A run that could not happen is a FAILURE, not a measurement of zero. A harness that
 * reports "0 bytes received, 0 CPU" after a run where nothing connected has produced
 * a number nobody observed, and a number nobody observed in a capacity document is
 * worse than no number at all.
 *
 * The case this suite exists for is the IDENTITY COLLAPSE. The server derives a
 * guest identity from the connection's own address, so two headless sockets from one
 * machine land on the same account. The session still simulates them as separate
 * players (the server derives a distinct session id per connection), so a naive
 * harness would report "16 players" while every one of them was writing the same
 * inventory file and the same scoreboard row.
 *
 * The fix is a distinct `guest_id` cookie per client, and the guard is this verdict:
 * the number of distinct ACCOUNTS must equal the number of clients.
 */
describe('load harness verdict', () => {
  const client = (overrides: Record<string, unknown> = {}) => ({
    gameStarted: true,
    stateFrames: 10,
    playerId: 'guest_a',
    sessionPlayerId: 'guest_a',
    ...overrides,
  });

  it('passes when every client got its own account and the world was replicated', () => {
    const perClient = [
      client({ playerId: 'guest_a', sessionPlayerId: 'guest_a' }),
      client({ playerId: 'guest_b', sessionPlayerId: 'guest_b' }),
      client({ playerId: 'guest_c', sessionPlayerId: 'guest_c' }),
    ];
    const verdict = run.assessLoad(perClient, { agreed: true, differences: [] }, []);
    expect(verdict.failures).toEqual([]);
    expect(verdict.distinctAccounts).toBe(3);
    expect(verdict.distinctSessionPlayers).toBe(3);
  });

  it('FAILS when the clients collapsed onto one account', () => {
    const perClient = [
      client({ playerId: 'guest_same', sessionPlayerId: 'guest_same#conn_1' }),
      client({ playerId: 'guest_same', sessionPlayerId: 'guest_same#conn_2' }),
      client({ playerId: 'guest_same', sessionPlayerId: 'guest_same#conn_3' }),
    ];
    const verdict = run.assessLoad(perClient, { agreed: true, differences: [] }, []);
    expect(verdict.failures.join(' ')).toContain('distinct account');
    expect(verdict.distinctAccounts).toBe(1);
    // The session players ARE distinct, which is exactly why the account check has to
    // exist: the session load looked perfect.
    expect(verdict.distinctSessionPlayers).toBe(3);
  });

  it('FAILS when the session never started', () => {
    const verdict = run.assessLoad([client({ gameStarted: false })], { agreed: true, differences: [] }, []);
    expect(verdict.failures.join(' ')).toContain('GAME_START');
  });

  it('FAILS when no world state was replicated', () => {
    const verdict = run.assessLoad([client({ stateFrames: 0 })], { agreed: true, differences: [] }, []);
    expect(verdict.failures.join(' ')).toContain('state frame');
  });

  it('FAILS when the server\'s handshake disagreed with the one sent', () => {
    const verdict = run.assessLoad([client()], { agreed: false, differences: ['checksum'] }, []);
    expect(verdict.failures.join(' ')).toContain('handshake disagreed');
  });

  it('FAILS when the harness\'s own binary header read disagreed with the codec', () => {
    const verdict = run.assessLoad(
      [client()],
      { agreed: true, differences: [] },
      [{ agreed: false, differences: ['tick: header 1, codec 2'] }],
    );
    expect(verdict.failures.join(' ')).toContain('header read disagreed');
  });

  it('FAILS when nothing connected at all', () => {
    const verdict = run.assessLoad([], null, []);
    expect(verdict.failures.join(' ')).toContain('no client connected');
  });
});
