// @vitest-environment happy-dom

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';

/**
 * Regression cover for the machine POST OAuth callbacks.
 *
 * These routes used to read `providerUserId` / `email` straight out of the
 * request body and mint a session plus a signed `gameApiJwt` from them without
 * ever contacting the provider — a full account-impersonation route that was
 * mounted unconditionally in production. The property under test is that the
 * identity which ends up in a session is always one the PROVIDER returned, and
 * that a caller asserting an identity is rejected outright.
 */
const routerRegistry = vi.hoisted(() => ({
  get: new Map<string, (...args: never[]) => unknown>(),
  post: new Map<string, (...args: never[]) => unknown>(),
}));

vi.mock('express', () => {
  const router = {
    use: vi.fn(),
    get: vi.fn((path: string, ...handlers: never[]) => {
      routerRegistry.get.set(path, handlers[handlers.length - 1]);
      return router;
    }),
    post: vi.fn((path: string, ...handlers: never[]) => {
      routerRegistry.post.set(path, handlers[handlers.length - 1]);
      return router;
    }),
    delete: vi.fn(),
    put: vi.fn(),
  };
  return { default: vi.fn(), Router: vi.fn(() => router) };
});

/**
 * The stand-in for the provider's HTTPS calls, hoisted so the `vi.mock`
 * factories below can close over it.
 *
 * Both providers are reached through ONE surface: the shared `httpsJson` helper
 * makes a single named `node:https.request` call per exchange
 * (server/src/auth/oauth-routes.ts). What differs is the conversation — google
 * exchanges at `/token` and then reads `sub`/`email`; discord exchanges at
 * `/api/oauth2/token` and then reads `id`/`email`. An earlier fixture keyed
 * only on `path === '/token'` and answered everything else with the google
 * identity object, so discord's token exchange read `{ sub, email, name }`,
 * found no `access_token` and failed with "no access_token" → 502 — a mock gap
 * that looked exactly like a route bug.
 *
 * So requests are keyed on method + host + path, and an unrecognised one is
 * recorded and THROWN instead of being answered with a plausible-looking body.
 * That is what stops a half-mocked provider from quietly reaching the live
 * internet, and it reports the offending URL instead of a symptom.
 */
const providerStub = vi.hoisted(() => {
  const RESPONSES: Record<string, Record<string, unknown>> = {
    'POST oauth2.googleapis.com/token': {
      access_token: 'provider-access-token',
      id_token: 'provider-id-token',
    },
    'GET www.googleapis.com/oauth2/v3/userinfo': {
      sub: 'provider-sub-1',
      email: 'verified@example.com',
      name: 'Verified User',
    },
    'POST discord.com/api/oauth2/token': {
      access_token: 'provider-access-token',
      token_type: 'Bearer',
      scope: 'identify email',
    },
    'GET discord.com/api/users/@me': {
      id: 'provider-discord-id',
      email: 'verified@example.com',
      username: 'verified.user',
      global_name: 'Verified User',
    },
  };

  const requests: { method: string; host: string; path: string; body: string | null }[] = [];
  const unmocked: string[] = [];

  interface StubOptions {
    method?: string;
    hostname?: string;
    host?: string;
    path?: string;
  }
  interface StubRequest extends EventEmitter {
    write: (chunk: string) => void;
    end: () => void;
  }

  function request(options: StubOptions | string, callback: (res: unknown) => void): StubRequest {
    const opts = (typeof options === 'string' ? new URL(options) : options) as StubOptions;
    const method = opts.method ?? 'GET';
    const host = opts.hostname ?? opts.host ?? '';
    const path = opts.path ?? '/';
    const entry = { method, host, path, body: null as string | null };
    requests.push(entry);

    const payload = RESPONSES[`${method} ${host}${path}`];
    if (!payload) {
      const call = `${method} ${host}${path}`;
      unmocked.push(call);
      throw new Error(`[oauth-stub] no fixture for "${call}" — refusing to reach the network`);
    }

    const res = new EventEmitter();
    callback(res);
    const body = JSON.stringify(payload);
    const req = new EventEmitter() as StubRequest;
    req.write = (chunk: string) => { entry.body = chunk; };
    // Emit on `end()`, the way Node does, so listeners attached inside the
    // callback are guaranteed to be in place before the body arrives.
    req.end = () => {
      res.emit('data', Buffer.from(body));
      res.emit('end');
    };
    return req;
  }

  return { RESPONSES, requests, unmocked, request };
});

/**
 * Partial, but the default export carries the MOCK — never `actual`. A closed
 * literal (`{ request }` alone) kills the suite at load with `No "default"
 * export is defined on the "node:https" mock`, and `default: actual` is the
 * trap the handover documented: whatever reaches for `https.request` through
 * the default import gets the genuine function and opens a real socket, which
 * then surfaces as "token exchange failed: no access_token" → 502. It looks
 * like a route bug and is a live network call.
 */
vi.mock('node:https', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:https')>();
  return { ...actual, request: providerStub.request, default: { ...actual, request: providerStub.request } };
});

// Same surface, other protocol. Nothing in this graph speaks plain http today;
// mocking it keeps a future provider URL on http from becoming a live call.
vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:http')>();
  return { ...actual, request: providerStub.request, default: { ...actual, request: providerStub.request } };
});

// Backstop: every real socket — http, https, tls, undici — is created through
// node:net. Mocked to throw, so anything the http/https mocks missed fails
// in-process instead of opening a connection to the live internet.
vi.mock('node:net', () => {
  const blocked = (): never => {
    throw new Error('[oauth-stub] node:net is mocked — outbound sockets are disabled in this suite');
  };
  class BlockedSocket {
    constructor() {
      blocked();
    }
  }
  const stub = { Socket: BlockedSocket, TLSSocket: BlockedSocket, createConnection: blocked, connect: blocked };
  return { ...stub, default: stub };
});

// The auth stores are FILE-BACKED singletons: `user-identity-store` persists to
// `server/data/user-identities.json` and `session-store` to
// `server/data/auth-sessions.json`. `IdentityPropagation.test.ts` drives the
// same two singletons through `completeOAuthSignIn`, and vitest runs the two
// files in parallel workers — two `rename` calls onto one path on Windows race
// and surface as `EPERM` inside an unrelated assertion (the suite failed 4
// cases in a full run and passed 15/15 alone). These suites test the callback
// guards, not durability — `DurableIdentity.test.ts` owns that — so a fresh
// in-memory store per module is both the correct scope and the isolation.
vi.mock('../../server/src/auth/user-identity-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/src/auth/user-identity-store')>();
  return { ...actual, userIdentityStore: new actual.InMemoryUserIdentityStore() };
});

vi.mock('../../server/src/auth/session-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/src/auth/session-store')>();
  return { ...actual, sessionStore: new actual.InMemorySessionStore() };
});

import { oauthRouter } from '../../server/src/auth/oauth-routes';

interface FakeResponse {
  statusCode: number;
  payload: Record<string, unknown> | undefined;
  redirectedTo: string | undefined;
  setHeader: (key: string, value: string) => void;
  status: (code: number) => FakeResponse;
  json: (body: Record<string, unknown>) => FakeResponse;
  redirect: (url: string) => FakeResponse;
}

function makeResponse(): FakeResponse {
  const res: FakeResponse = {
    // Express sends 200 for a bare res.json()/res.redirect(); handlers that want
    // another code say so explicitly.
    statusCode: 200,
    payload: undefined,
    redirectedTo: undefined,
    setHeader: () => undefined,
    status(code: number) { res.statusCode = code; return res; },
    json(body: Record<string, unknown>) { res.payload = body; return res; },
    redirect(url: string) { res.redirectedTo = url; return res; },
  };
  return res;
}

type Handler = (req: unknown, res: FakeResponse) => unknown | Promise<unknown>;

function handlerFor(method: 'get' | 'post', path: string): Handler {
  const found = routerRegistry[method].get(path as never);
  if (!found) throw new Error(`no ${method.toUpperCase()} handler registered for ${path}`);
  return found as unknown as Handler;
}

/** Walk the real OAuth initiation to obtain a state the server will accept. */
function issueGoogleState(): string {
  const res = makeResponse();
  handlerFor('get', '/google')(makeRequest(), res);
  if (!res.redirectedTo) throw new Error('GET /auth/google did not redirect');
  const state = new URL(res.redirectedTo).searchParams.get('state');
  if (!state) throw new Error('GET /auth/google redirect carried no state');
  return state;
}

function issueDiscordState(): string {
  const res = makeResponse();
  handlerFor('get', '/discord')(makeRequest(), res);
  if (!res.redirectedTo) throw new Error('GET /auth/discord did not redirect');
  const state = new URL(res.redirectedTo).searchParams.get('state');
  if (!state) throw new Error('GET /auth/discord redirect carried no state');
  return state;
}

function makeRequest(overrides: { query?: Record<string, unknown>; body?: Record<string, unknown> } = {}): unknown {
  return { query: overrides.query ?? {}, body: overrides.body ?? {}, headers: {} };
}

/**
 * The provider id is asserted by NAME, not derived from the callback path: the
 * path is a URL (`/google/callback`), the provider id is an auth identity
 * (`google`). Slicing `'/callback'` off the path used to yield `/auth/google`
 * and compare a URL fragment against a provider id.
 */
const OAUTH_CASES = [
  { label: 'google', provider: 'google', path: '/google/callback', stateOf: issueGoogleState },
  { label: 'discord', provider: 'discord', path: '/discord/callback', stateOf: issueDiscordState },
] as const;

describe('oauth machine POST callbacks', () => {
  beforeEach(() => {
    process.env.GOOGLE_CLIENT_ID = 'google-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'google-client-secret';
    process.env.DISCORD_CLIENT_ID = 'discord-client-id';
    process.env.DISCORD_CLIENT_SECRET = 'discord-client-secret';
    process.env.SERVER_HTTP_URL = 'https://example.test';
    process.env.RENDER_EXTERNAL_URL = '';
    providerStub.requests.length = 0;
    providerStub.unmocked.length = 0;
    // Last backstop, different surface: happy-dom installs a real fetch. Nothing
    // here should call it, and if something ever does it must fail here.
    vi.stubGlobal('fetch', () => {
      throw new Error('[oauth-stub] fetch is disabled in this suite');
    });
    expect(oauthRouter).toBeTruthy();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    // Surface an unanswered request as itself instead of letting it show up
    // later as a 502 and be mistaken for a route bug.
    expect(providerStub.unmocked, 'outbound requests the fixture did not answer').toEqual([]);
  });

  describe.each(OAUTH_CASES)('$label', ({ path, provider, stateOf }) => {
    it('rejects a caller-supplied providerUserId', async () => {
      const res = makeResponse();
      await handlerFor('post', path)(
        makeRequest({ body: { providerUserId: 'victim-sub', email: 'victim@example.com' } }),
        res,
      );
      expect(res.statusCode).toBe(400);
      expect(res.payload?.ok).toBe(false);
      expect(String(res.payload?.error)).toMatch(/caller-supplied identity/i);
      expect(res.payload).not.toHaveProperty('sessionId');
      expect(res.payload).not.toHaveProperty('gameApiJwt');
    });

    it('rejects a caller-supplied id / sub / email in either body or query', async () => {
      for (const asserted of [
        { body: { id: 'victim' } },
        { body: { sub: 'victim' } },
        { body: { email: 'victim@example.com' } },
        { body: { displayName: 'victim' } },
        { query: { sub: 'victim' } },
        { query: { email: 'victim@example.com' } },
      ]) {
        const res = makeResponse();
        await handlerFor('post', path)(makeRequest(asserted), res);
        expect(res.statusCode, JSON.stringify(asserted)).toBe(400);
        expect(res.payload).not.toHaveProperty('sessionId');
      }
    });

    it('rejects a request that carries no authorization code', async () => {
      const res = makeResponse();
      await handlerFor('post', path)(makeRequest({}), res);
      expect(res.statusCode).toBe(400);
      expect(res.payload?.error).toBe('Missing authorization code');
    });

    it('rejects a code without a valid state', async () => {
      for (const body of [{ code: 'provider-code' }, { code: 'provider-code', state: 'forged' }]) {
        const res = makeResponse();
        await handlerFor('post', path)(makeRequest({ body }), res);
        expect(res.statusCode, JSON.stringify(body)).toBe(400);
        expect(res.payload?.error).toBe('Invalid or expired OAuth state');
        expect(res.payload).not.toHaveProperty('sessionId');
      }
    });

    it('derives the session identity from the provider, not from the request', async () => {
      const state = stateOf();
      const res = makeResponse();
      await handlerFor('post', path)(
        makeRequest({ body: { code: 'provider-code', state } }),
        res,
      );

      expect(res.statusCode).toBe(200);
      expect(res.payload?.ok).toBe(true);
      expect(res.payload?.provider).toBe(provider);
      const snapshot = res.payload?.identitySnapshot as { provider: string; isGuest: boolean; sessionId: string | null };
      expect(snapshot.provider).toBe(provider);
      expect(snapshot.isGuest).toBe(false);
      expect(snapshot.sessionId).toBeTruthy();
      expect(typeof res.payload?.gameApiJwt).toBe('string');
    });

    it('will not accept a state that was already consumed', async () => {
      const state = stateOf();
      const first = makeResponse();
      await handlerFor('post', path)(makeRequest({ body: { code: 'provider-code', state } }), first);
      expect(first.statusCode).toBe(200);

      const replay = makeResponse();
      await handlerFor('post', path)(makeRequest({ body: { code: 'provider-code', state } }), replay);
      expect(replay.statusCode).toBe(400);
      expect(replay.payload).not.toHaveProperty('sessionId');
    });
  });

  it('answers both provider exchanges from the fixture instead of the network', async () => {
    for (const { path, stateOf } of OAUTH_CASES) {
      const res = makeResponse();
      await handlerFor('post', path)(
        makeRequest({ body: { code: 'provider-code', state: stateOf() } }),
        res,
      );
      expect(res.statusCode, path).toBe(200);
    }

    // Both providers must be intercepted; this is the assertion that turns the
    // discord 502 of the old partial fixture into a named, fixable failure.
    expect(providerStub.unmocked).toEqual([]);
    expect(providerStub.requests.map((r) => `${r.method} ${r.host}${r.path}`)).toEqual([
      'POST oauth2.googleapis.com/token',
      'GET www.googleapis.com/oauth2/v3/userinfo',
      'POST discord.com/api/oauth2/token',
      'GET discord.com/api/users/@me',
    ]);
  });

  it('does not run the flow when the provider client secret is unconfigured', async () => {
    const originalGoogle = process.env.GOOGLE_CLIENT_SECRET;
    const originalDiscord = process.env.DISCORD_CLIENT_SECRET;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.DISCORD_CLIENT_SECRET;

    for (const path of ['/google/callback', '/discord/callback']) {
      const res = makeResponse();
      await handlerFor('post', path)(
        makeRequest({ body: { providerUserId: 'victim-sub', email: 'victim@example.com' } }),
        res,
      );
      expect(res.statusCode, path).toBe(503);
    }

    process.env.GOOGLE_CLIENT_SECRET = originalGoogle;
    process.env.DISCORD_CLIENT_SECRET = originalDiscord;
  });

  it('still exposes the browser GET callbacks', () => {
    // The machine POST handlers replaced the permissive ones, not the browser flow.
    expect(routerRegistry.get.has('/google/callback')).toBe(true);
    expect(routerRegistry.get.has('/discord/callback')).toBe(true);
  });
});