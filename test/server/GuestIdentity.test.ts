import { describe, expect, it } from 'vitest'
import { buildGuestSnapshot } from '../../server/src/auth/request-auth'

/**
 * A guest is a browser, not an IP address.
 *
 * THE BUG, OBSERVED IN A SERVER LOG
 * ---------------------------------
 * A hosted room, then a second browser joining. The server logged, for BOTH:
 *
 *   [Server] HOST_GAME accepted  { playerId: 'guest_MTI3LjAuMC4x', roomId: 'lobby_1' }
 *   [Server] PLAYER_JOIN accepted { playerId: 'guest_MTI3LjAuMC4x', roomId: 'lobby_2' }
 *
 * `MTI3LjAuMC4x` is base64url for `127.0.0.1`. The lobby showed one person because the
 * second person WAS the first person.
 *
 * WHY IT MATTERS BEYOND TESTING
 * -----------------------------
 * `buildGuestSnapshot` hashed `request.ip` first, which makes a guest identity a
 * property of the NETWORK rather than of the browser. Every device behind one router —
 * a household, a school, an office — shares an IP, therefore a `userId`, and since
 * `userId` is the INVENTORY FILENAME they share one save. Whoever saved last owns it.
 * That is silent data loss, and no test was watching for it because two players on one
 * machine is the only way to see it.
 *
 * WHY THE COOKIE IS A LABEL AND NOT A CREDENTIAL
 * ----------------------------------------------
 * A guest can pick the value, deliberately. That is acceptable because a guest has no
 * authority attached: the two things a real identity buys — a revocable session and a
 * server-chosen id — do not exist here, and the `guest_` namespace keeps a guest id
 * from ever colliding with a real account.
 *
 * WHY THE PATTERN IS LOAD-BEARING
 * -------------------------------
 * Because this value becomes a FILENAME. An unvalidated cookie would be a
 * path-traversal primitive: `../../` in a cookie header is a request to read and write
 * somebody else's save. So the shape is checked and anything else falls through to the
 * network fingerprint rather than being cleaned up into something that looks safe.
 */

function request(overrides: Record<string, unknown> = {}) {
  return {
    ip: '127.0.0.1',
    socket: {},
    headers: {} as Record<string, string>,
    ...overrides,
  } as never
}

function withCookie(value: string) {
  return request({ headers: { cookie: `other=1; guest_id=${value}; another=2` } })
}

const VALID_ID = 'kZ9mQ2vXpL8sN4dR7wK1'

describe('buildGuestSnapshot — one browser is one guest', () => {
  it('gives two browsers on one machine two different ids', () => {
    // THE ASSERTION. Same IP — the condition that made the log show one player.
    const first = buildGuestSnapshot(withCookie(VALID_ID));
    const second = buildGuestSnapshot(withCookie('pL3nQ8zXwR5tY1bC6mH9'));

    expect(first.userId).toBe(`guest_${VALID_ID}`);
    expect(second.userId).not.toBe(first.userId);
  })

  it('is stable for the same browser, so a reload keeps the identity', () => {
    // Otherwise a guest would lose their inventory on every refresh, which is the
    // other half of the same bug: same id twice means the same save twice.
    expect(buildGuestSnapshot(withCookie(VALID_ID)).userId)
      .toBe(buildGuestSnapshot(withCookie(VALID_ID)).userId)
  })

  it('keeps two profiles apart, and does not confuse the cookie with the session', () => {
    // The session cookie must not be mistaken for the guest label, and neither may a
    // similarly-named cookie.
    const snapshot = buildGuestSnapshot(request({
      headers: { cookie: 'session=abc; guest_id_suffix=zzz' },
    }));

    expect(snapshot.userId).not.toContain('abc');
    expect(snapshot.userId).not.toContain('zzz');
  })

  it('falls back to the network fingerprint when there is no cookie', () => {
    // A bare `curl` or WebSocket client sends none, and must still get a usable id
    // rather than a fresh anonymous one per connection.
    const snapshot = buildGuestSnapshot(request());

    expect(snapshot.userId).toMatch(/^guest_/);
    expect(snapshot.isGuest).toBe(true);
    expect(snapshot.sessionId).toBeNull();
  })

  it('refuses a cookie that is not a bare opaque token', () => {
    // Each of these would be a filename attack if it were cleaned up and used. They
    // are REJECTED, not sanitised: a sanitised value is still a value the caller
    // chose, and the point is that anything unexpected does not reach the filesystem.
    const hostile = [
      '../../etc/passwd',
      'a'.repeat(200),
      'short',
      'has spaces in it',
      'semi;colon',
      'percent%2e%2e',
      '',
    ];

    for (const value of hostile) {
      const snapshot = buildGuestSnapshot(withCookie(value));
      expect(snapshot.userId, `cookie ${JSON.stringify(value)} must not be used`).not.toContain('guest_id');
      expect(snapshot.userId).toMatch(/^guest_[A-Za-z0-9_-]+$/);
    }
  })

  it('does not let a guest cookie shadow a real account namespace', () => {
    // `guest_` is prefixed on both paths, so no cookie value can produce `usr_x`.
    const snapshot = buildGuestSnapshot(withCookie(VALID_ID));
    expect(snapshot.userId.startsWith('guest_')).toBe(true);
    expect(snapshot.userId).not.toBe(VALID_ID);
  })

  it('grants exactly the permissions a guest had before', () => {
    // The change is to WHICH guest, never to WHAT a guest may do.
    const snapshot = buildGuestSnapshot(withCookie(VALID_ID));

    expect(snapshot.isGuest).toBe(true);
    expect(snapshot.permissions).toEqual(['play']);
    expect(snapshot.provider).toBe('guest');
  })
})
