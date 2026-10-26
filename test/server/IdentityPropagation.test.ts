import { describe, expect, it, vi } from 'vitest';

// `completeOAuthSignIn` reads the two FILE-BACKED auth singletons. This suite
// shares them with `OAuthCallbackGuards.test.ts`, which vitest runs in a
// parallel worker; both write `server/data/user-identities.json` and
// `auth-sessions.json`, and concurrent renames on Windows raise `EPERM` in
// whichever test loses the race. Identity propagation is about the signed
// identity reaching the socket, not about what is on disk — `DurableIdentity`
// owns durability — so in-memory stores are the right fixture.
vi.mock('../../server/src/auth/user-identity-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/src/auth/user-identity-store')>();
  return { ...actual, userIdentityStore: new actual.InMemoryUserIdentityStore() };
});

vi.mock('../../server/src/auth/session-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/src/auth/session-store')>();
  return { ...actual, sessionStore: new actual.InMemorySessionStore() };
});

import { completeOAuthSignIn } from '../../server/src/auth/oauth-routes';
import { resolveAuthFromRequest } from '../../server/src/auth/request-auth';
import { resolvePlayerIdForConnection } from '../../server/src/auth/player-id';

describe('identity propagation integration', () => {
  it('resolves an authenticated websocket handshake from oauth-issued jwt', () => {
    const oauthSignIn = completeOAuthSignIn({
      provider: 'google',
      providerUserId: 'google-user-42',
      email: 'user42@example.com',
      displayName: 'User 42',
    });

    const handshake = resolveAuthFromRequest({
      headers: {
        cookie: '',
      },
      url: `/?token=${encodeURIComponent(oauthSignIn.gameApiJwt)}`,
      socket: {
        remoteAddress: '127.0.0.1',
      },
    });

    expect(handshake.invalidToken).toBe(false);
    expect(handshake.context.identitySnapshot.userId).toBe(oauthSignIn.identitySnapshot.userId);
    expect(handshake.context.identitySnapshot.isGuest).toBe(false);

    const resolvedPlayerId = resolvePlayerIdForConnection(handshake.context, 'room_alpha', 'conn_123');
    expect(resolvedPlayerId).toBe(oauthSignIn.identitySnapshot.userId);
  });
});