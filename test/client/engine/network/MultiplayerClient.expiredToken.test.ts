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

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { MultiplayerClient } from '@engine/network/MultiplayerClient'

/**
 * An expired token must not be a lockout.
 *
 * THE BUG
 * -------
 * `/auth/refresh` mints a new token from a 7-day server-side session delivered as an
 * HttpOnly cookie. A GUEST has no session, so that endpoint answers 401 for them by
 * design — handing a `guest_` identity to a caller it cannot authenticate would be a
 * downgrade of the check.
 *
 * Which left guests with a trap: `GAME_API_JWT_TTL_SECONDS` defaults to 900, and when
 * it ran out the client emitted `AUTH_REFRESH_FAILED` and **stopped**. It kept the dead
 * token in `localStorage`, so every later handshake re-presented a credential the
 * server had already refused, and the only way out was clearing localStorage by hand.
 * Fifteen minutes of play, then a lockout, for someone who never signed in.
 *
 * The fix discards the token instead of defending it. An expired token is exactly the
 * thing that proves nothing — it is why `/auth/refresh` refuses to revive one — so
 * re-presenting it can only fail. With none stored, the handshake arrives
 * unauthenticated and `resolveAuthFromRequest` mints a guest, which is what this
 * client already does for a first-time visitor.
 *
 * THE COST, because it is real: a fresh guest id is a fresh player, so the old guest's
 * inventory does not come with it. That is smaller than being locked out of the client,
 * and a signed-in player with a live session never reaches this path.
 */

/** A JWT with the given `exp`, signature irrelevant — expiry is read locally. */
function tokenExpiringIn(seconds: number): string {
  const encode = (value: object) =>
    btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  const payload = encode({ userId: 'usr_guest', exp: Math.floor(Date.now() / 1000) + seconds });
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${payload}.sig`;
}

/**
 * A WebSocket that never opens.
 *
 * This file drives the refresh decision, not the socket. With the real global,
 * the connect the refresh triggers can reach a live dev server on :8080 and
 * the server re-mints a guest token over the one under assertion: the last
 * case passed alone and failed in the full suite, decided purely by timing.
 * An inert socket makes the environment unable to answer.
 */
class InertWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = InertWebSocket.CONNECTING;
  binaryType: BinaryType = 'blob';
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  constructor(readonly url: string) {}
  send(): void {}
  close(): void { this.readyState = InertWebSocket.CLOSED; }
}

describe('MultiplayerClient — an expired token is discarded, not obeyed', () => {
  // Read from the client's own constant would be better, but it is module-private;
  // duplicating it here is only safe because the tests below would FAIL if it drifted,
  // since a token under the wrong key leaves the client with no token at all and no
  // refresh. An earlier version of this file guessed the key and two of its cases
  // passed for the wrong reason.
  const KEY = 'sdk.auth.jwt';
  let client: MultiplayerClient
  let fetchSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    window.localStorage.clear();
    client = new MultiplayerClient();
    // No setServerUrl exists: the URL is assigned inside the private _connect, so it is
    // set the same way here. A blank URL makes _httpOriginFor resolve against the page
    // origin instead, which is a different bug and not what this file is about.
    (client as unknown as { _serverUrl: string })._serverUrl = 'ws://localhost:8080';
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('WebSocket', InertWebSocket);
  })

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.localStorage.clear();
  })

  /**
   * Let the refresh promise chain settle.
   *
   * `fetch` is mocked, so this is only microtasks plus the mocked response's own
   * `await`s � two `Promise.resolve()` turns were not enough in practice, and a test
   * that asserts before the `.then` has run would report a failure that is really just
   * a scheduling accident.
   */
  async function settle(): Promise<void> {
    for (let turn = 0; turn < 8; turn += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  it('drops the expired token when the refresh cannot replace it', async () => {
    // The endpoint answers 401: no cookie, so no session, so no new token.
    fetchSpy.mockResolvedValue({
      ok: false,
      headers: { get: () => 'application/json' },
    });

    const errors: Array<{ code?: string; message?: string }> = [];
    client.on('error', (payload: { code?: string; message?: string }) => errors.push(payload));

    const dead = tokenExpiringIn(-60);
    window.localStorage.setItem(KEY, dead);

    // Drive the same path a real connect takes, without opening a socket: the
    // WebSocket global is happy-dom's and would throw for reasons unrelated to auth.
    const started = (client as unknown as {
      _ensureFreshJwtBeforeConnect(): boolean;
    })._ensureFreshJwtBeforeConnect();
    expect(started, 'a refresh must be started, not skipped').toBe(true);
    await settle();

    // The notice is checked FIRST because it discriminates the two ways this can fail:
    // no notice means the `.then` never ran (a scheduling problem in the test), while a
    // notice with the dead token still present means the branch ran and cleared nothing.
    expect(errors.map((entry) => entry.code)).toContain('AUTH_REFRESH_FAILED');

    // THE ASSERTION THAT MATTERS, and it is deliberately NOT "the token is gone".
    //
    // Clearing it is the mechanism; re-presenting the expired credential is the bug.
    // So the invariant is that whatever sits under the key afterwards is not the dead
    // one � which holds in both worlds this test can run in: with no server the key is
    // empty, and with a server reachable the client reconnects as a guest and the
    // handshake hands it a FRESH token (`AUTH_CONTEXT` re-mints on every accepted
    // connection). An earlier version of this test asserted `toBeNull` and failed
    // against a live server for the right reason at the wrong layer.
    const stored = window.localStorage.getItem(KEY);
    expect(stored).not.toBe(dead);
  })

  it('keeps a token that has not expired, without asking the server anything', () => {
    const live = tokenExpiringIn(600);
    window.localStorage.setItem(KEY, live);
    fetchSpy.mockClear();

    const refreshing = (client as unknown as {
      _ensureFreshJwtBeforeConnect(): boolean;
    })._ensureFreshJwtBeforeConnect();

    // `false` means "do not wait, connect now" — and it must not have called out.
    expect(refreshing).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(KEY)).toBe(live)
  })

  it('connects immediately when there is no token at all, which is a first visit', () => {
    const refreshing = (client as unknown as {
      _ensureFreshJwtBeforeConnect(): boolean;
    })._ensureFreshJwtBeforeConnect();

    expect(refreshing).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  })

  it('leaves the token alone when the refresh succeeds', async () => {
    const fresh = tokenExpiringIn(900);
    fetchSpy.mockResolvedValue({
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => ({ gameApiJwt: fresh }),
    });

    window.localStorage.setItem(KEY, tokenExpiringIn(-60));

    const started = (client as unknown as {
      _ensureFreshJwtBeforeConnect(): boolean;
    })._ensureFreshJwtBeforeConnect();
    expect(started, 'a refresh must be started, not skipped').toBe(true);
    await settle();

    // A signed-in player with a live session must keep their identity. The discard is
    // strictly a fallback, never the first move.
    expect(window.localStorage.getItem(KEY)).toBe(fresh)
  })
})
