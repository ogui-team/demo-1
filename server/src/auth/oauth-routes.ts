import { Router, type Request, type Response } from 'express';
import { randomBytes, createHash } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { buildRequestAuthContext, JWT_TTL_SECONDS } from './request-auth';
import {
  characterStore,
  CharacterValidationError,
  toCharacterSnapshot,
} from './character-store';
import { attributePointsUnspent } from '@shared/contracts';
import { userIdentityStore } from './user-identity-store';
import { sessionStore } from './session-store';
import { attachAuthContext, clearSessionCookie, setSessionCookie } from './session-middleware';
import type { AuthProvider, IdentitySnapshot } from './types';

const SESSION_TTL_MS = Number(process.env.AUTH_SESSION_TTL_MS ?? 1000 * 60 * 60 * 24 * 7);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Identity fields a caller must never be able to assert on a sign-in.
 *
 * The POST callbacks below used to read exactly these and hand them straight to
 * `completeOAuthSignIn`, which meant a session and a signed `gameApiJwt` could
 * be minted for any account on earth by posting someone else's id. The real
 * defence is that `completeOAuthSignIn` is now only ever called with an
 * identity the provider returned; this list exists so an attempt is rejected
 * with a readable error instead of being silently ignored.
 */
const CALLER_SUPPLIED_IDENTITY_FIELDS = [
  'providerUserId',
  'id',
  'sub',
  'email',
  'displayName',
  'name',
] as const;

function findCallerSuppliedIdentity(req: Request): string | null {
  const query = (req.query ?? {}) as Record<string, unknown>;
  const body = (req.body ?? {}) as Record<string, unknown>;
  for (const field of CALLER_SUPPLIED_IDENTITY_FIELDS) {
    if (body[field] !== undefined || query[field] !== undefined) {
      return field;
    }
  }
  return null;
}

function serverHttpBase(): string {
  return (process.env.RENDER_EXTERNAL_URL ?? process.env.SERVER_HTTP_URL ?? 'http://localhost:10001').replace(/\/$/, '');
}

function gameClientBase(): string {
  // After OAuth callback we redirect the browser back to the game frontend.
  // In production SERVER_HTTP_URL == client origin (same host on Render).
  return serverHttpBase();
}

/** Simple HTTPS GET/POST helper — no extra deps needed (Node 18+). */
function httpsJson<T>(
  method: 'GET' | 'POST',
  hostname: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const options = {
      hostname,
      path,
      method,
      headers: {
        'Accept': 'application/json',
        ...headers,
        ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {}),
      },
    };
    const req = httpsRequest(options, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as T);
        } catch (err) {
          reject(new Error('Failed to parse JSON response from provider'));
        }
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function buildSnapshot(input: {
  sessionId: string;
  userId: string;
  provider: Exclude<AuthProvider, 'guest'>;
  permissions: string[];
}): IdentitySnapshot {
  return {
    userId: input.userId,
    isGuest: false,
    permissions: [...input.permissions],
    provider: input.provider,
    sessionId: input.sessionId,
  };
}

// ---------------------------------------------------------------------------
// Shared sign-in finalisation (also called from tests)
// ---------------------------------------------------------------------------

export function completeOAuthSignIn(input: {
  provider: Exclude<AuthProvider, 'guest'>;
  providerUserId: string;
  email: string;
  displayName?: string;
}): {
  created: boolean;
  identitySnapshot: IdentitySnapshot;
  gameApiJwt: string;
  sessionId: string;
} {
  const result = userIdentityStore.upsertFromOAuth({
    provider: input.provider,
    providerUserId: input.providerUserId,
    email: input.email,
    displayName: input.displayName,
  });

  const session = sessionStore.create({
    userId: result.record.userId,
    permissions: result.record.permissions,
    provider: input.provider,
    isGuest: false,
    ttlMs: SESSION_TTL_MS,
  });

  const identitySnapshot = buildSnapshot({
    sessionId: session.sessionId,
    userId: result.record.userId,
    provider: input.provider,
    permissions: result.record.permissions,
  });

  return {
    created: result.created,
    identitySnapshot,
    gameApiJwt: buildRequestAuthContext(identitySnapshot).gameApiJwt,
    sessionId: session.sessionId,
  };
}

// ---------------------------------------------------------------------------
// State map — CSRF protection for OAuth flow (in-memory, enough for single node)
// ---------------------------------------------------------------------------

const pendingStates = new Map<string, { provider: AuthProvider; createdAt: number }>();
const STATE_TTL_MS = 10 * 60 * 1000; // 10 min

function generateState(provider: AuthProvider): string {
  const state = randomBytes(24).toString('base64url');
  pendingStates.set(state, { provider, createdAt: Date.now() });
  // Prune stale states
  for (const [k, v] of pendingStates.entries()) {
    if (Date.now() - v.createdAt > STATE_TTL_MS) pendingStates.delete(k);
  }
  return state;
}

function consumeState(state: string): AuthProvider | null {
  const entry = pendingStates.get(state);
  if (!entry) return null;
  pendingStates.delete(state);
  if (Date.now() - entry.createdAt > STATE_TTL_MS) return null;
  return entry.provider;
}

// ---------------------------------------------------------------------------
// Redirect to provider
// ---------------------------------------------------------------------------

function buildGoogleAuthorizeUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID ?? '',
    redirect_uri: `${serverHttpBase()}/auth/google/callback`,
    response_type: 'code',
    scope: 'openid email profile',
    access_type: 'online',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

function buildDiscordAuthorizeUrl(state: string): string {
  const params = new URLSearchParams({
    client_id: process.env.DISCORD_CLIENT_ID ?? '',
    redirect_uri: `${serverHttpBase()}/auth/discord/callback`,
    response_type: 'code',
    scope: 'identify email',
    state,
  });
  return `https://discord.com/api/oauth2/authorize?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// Code exchange
// ---------------------------------------------------------------------------

interface GoogleTokenResponse {
  access_token?: string;
  id_token?: string;
  error?: string;
}

interface GoogleUserInfo {
  sub?: string;
  email?: string;
  name?: string;
  error?: { message?: string } | string;
}

interface DiscordTokenResponse {
  access_token?: string;
  error?: string;
}

interface DiscordUserInfo {
  id?: string;
  email?: string;
  username?: string;
  global_name?: string;
  error?: string;
}

async function exchangeGoogleCode(code: string): Promise<{ providerUserId: string; email: string; displayName?: string }> {
  const body = new URLSearchParams({
    code,
    client_id: process.env.GOOGLE_CLIENT_ID ?? '',
    client_secret: process.env.GOOGLE_CLIENT_SECRET ?? '',
    redirect_uri: `${serverHttpBase()}/auth/google/callback`,
    grant_type: 'authorization_code',
  }).toString();

  const tokens = await httpsJson<GoogleTokenResponse>(
    'POST',
    'oauth2.googleapis.com',
    '/token',
    { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  );

  if (!tokens.access_token) {
    throw new Error(`Google token exchange failed: ${tokens.error ?? 'no access_token'}`);
  }

  const userInfo = await httpsJson<GoogleUserInfo>(
    'GET',
    'www.googleapis.com',
    '/oauth2/v3/userinfo',
    { 'Authorization': `Bearer ${tokens.access_token}` },
  );

  if (!userInfo.sub || !userInfo.email) {
    throw new Error('Google userinfo missing sub or email');
  }

  return {
    providerUserId: userInfo.sub,
    email: userInfo.email,
    displayName: userInfo.name,
  };
}

async function exchangeDiscordCode(code: string): Promise<{ providerUserId: string; email: string; displayName?: string }> {
  const body = new URLSearchParams({
    code,
    client_id: process.env.DISCORD_CLIENT_ID ?? '',
    client_secret: process.env.DISCORD_CLIENT_SECRET ?? '',
    redirect_uri: `${serverHttpBase()}/auth/discord/callback`,
    grant_type: 'authorization_code',
  }).toString();

  const tokens = await httpsJson<DiscordTokenResponse>(
    'POST',
    'discord.com',
    '/api/oauth2/token',
    { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  );

  if (!tokens.access_token) {
    throw new Error(`Discord token exchange failed: ${tokens.error ?? 'no access_token'}`);
  }

  const user = await httpsJson<DiscordUserInfo>(
    'GET',
    'discord.com',
    '/api/users/@me',
    { 'Authorization': `Bearer ${tokens.access_token}` },
  );

  if (!user.id || !user.email) {
    throw new Error('Discord user info missing id or email');
  }

  const displayName = user.global_name ?? user.username;

  return {
    providerUserId: user.id,
    email: user.email,
    displayName,
  };
}

// ---------------------------------------------------------------------------
// Redirect-back helper
// ---------------------------------------------------------------------------

function redirectToGame(res: Response, jwt: string, error?: string): void {
  const base = gameClientBase();
  if (error) {
    const params = new URLSearchParams({ auth_error: error });
    res.redirect(`${base}/?${params.toString()}`);
    return;
  }
  const params = new URLSearchParams({ auth_jwt: jwt });
  res.redirect(`${base}/?${params.toString()}`);
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

const router = Router();

// ── Initiate OAuth ────────────────────────────────────────────────────────

router.get('/google', (req: Request, res: Response): void => {
  if (!process.env.GOOGLE_CLIENT_ID) {
    res.status(503).send('GOOGLE_CLIENT_ID not configured');
    return;
  }
  const state = generateState('google');
  res.redirect(buildGoogleAuthorizeUrl(state));
});

router.get('/discord', (req: Request, res: Response): void => {
  if (!process.env.DISCORD_CLIENT_ID) {
    res.status(503).send('DISCORD_CLIENT_ID not configured');
    return;
  }
  const state = generateState('discord');
  res.redirect(buildDiscordAuthorizeUrl(state));
});

// ── Real callbacks from provider (Authorization Code flow) ────────────────

router.get('/google/callback', async (req: Request, res: Response): Promise<void> => {
  const code = parseString(req.query['code']);
  const state = parseString(req.query['state']);

  if (!code) {
    redirectToGame(res, '', 'Google sign-in cancelled or denied.');
    return;
  }

  if (!state || consumeState(state) !== 'google') {
    redirectToGame(res, '', 'Invalid OAuth state. Please try again.');
    return;
  }

  try {
    const userInfo = await exchangeGoogleCode(code);
    const { gameApiJwt, sessionId } = completeOAuthSignIn({ provider: 'google', ...userInfo });
    setSessionCookie(res, sessionId);
    redirectToGame(res, gameApiJwt);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[auth/google/callback]', message);
    redirectToGame(res, '', `Google sign-in failed: ${message}`);
  }
});

router.get('/discord/callback', async (req: Request, res: Response): Promise<void> => {
  const code = parseString(req.query['code']);
  const state = parseString(req.query['state']);

  if (!code) {
    redirectToGame(res, '', 'Discord sign-in cancelled or denied.');
    return;
  }

  if (!state || consumeState(state) !== 'discord') {
    redirectToGame(res, '', 'Invalid OAuth state. Please try again.');
    return;
  }

  try {
    const userInfo = await exchangeDiscordCode(code);
    const { gameApiJwt, sessionId } = completeOAuthSignIn({ provider: 'discord', ...userInfo });
    setSessionCookie(res, sessionId);
    redirectToGame(res, gameApiJwt);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[auth/discord/callback]', message);
    redirectToGame(res, '', `Discord sign-in failed: ${message}`);
  }
});

// ── Machine POST callbacks ─────────────────────────────────────────────────
//
// Same Authorization Code flow as the GET callbacks, but answering JSON
// instead of a redirect, for sandbox and integration use.
//
// These used to accept `providerUserId` / `email` straight from the body and
// mint a session from them without ever talking to the provider — an open
// account-impersonation route, mounted unconditionally in production. They now
// require the same `code` + `state` as the browser flow, so the identity is
// always one the provider verified. To drive them, first `GET /auth/google`
// and lift the `state` out of the redirect URL, then exchange the provider's
// `code` against it.

const CALLER_IDENTITY_REJECTION =
  'caller-supplied identity is not accepted; send { code, state } so the identity can be verified with the provider';

router.post('/google/callback', async (req: Request, res: Response): Promise<void> => {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    res.status(503).json({ ok: false, error: 'Missing GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET' });
    return;
  }

  const assertedField = findCallerSuppliedIdentity(req);
  if (assertedField) {
    res.status(400).json({ ok: false, error: CALLER_IDENTITY_REJECTION, field: assertedField });
    return;
  }

  const query = req.query as Record<string, unknown>;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const code = parseString(body.code) ?? parseString(query.code);
  const state = parseString(body.state) ?? parseString(query.state);

  if (!code) {
    res.status(400).json({ ok: false, error: 'Missing authorization code' });
    return;
  }
  if (!state || consumeState(state) !== 'google') {
    res.status(400).json({ ok: false, error: 'Invalid or expired OAuth state' });
    return;
  }

  try {
    const userInfo = await exchangeGoogleCode(code);
    const { identitySnapshot, gameApiJwt, sessionId, created } = completeOAuthSignIn({ provider: 'google', ...userInfo });
    setSessionCookie(res, sessionId);
    res.json({ ok: true, provider: 'google', created, identitySnapshot, gameApiJwt, sessionId });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[auth/google/callback]', message);
    res.status(502).json({ ok: false, error: message });
  }
});

router.post('/discord/callback', async (req: Request, res: Response): Promise<void> => {
  if (!process.env.DISCORD_CLIENT_ID || !process.env.DISCORD_CLIENT_SECRET) {
    res.status(503).json({ ok: false, error: 'Missing DISCORD_CLIENT_ID/DISCORD_CLIENT_SECRET' });
    return;
  }

  const assertedField = findCallerSuppliedIdentity(req);
  if (assertedField) {
    res.status(400).json({ ok: false, error: CALLER_IDENTITY_REJECTION, field: assertedField });
    return;
  }

  const query = req.query as Record<string, unknown>;
  const body = (req.body ?? {}) as Record<string, unknown>;
  const code = parseString(body.code) ?? parseString(query.code);
  const state = parseString(body.state) ?? parseString(query.state);

  if (!code) {
    res.status(400).json({ ok: false, error: 'Missing authorization code' });
    return;
  }
  if (!state || consumeState(state) !== 'discord') {
    res.status(400).json({ ok: false, error: 'Invalid or expired OAuth state' });
    return;
  }

  try {
    const userInfo = await exchangeDiscordCode(code);
    const { identitySnapshot, gameApiJwt, sessionId, created } = completeOAuthSignIn({ provider: 'discord', ...userInfo });
    setSessionCookie(res, sessionId);
    res.json({ ok: true, provider: 'discord', created, identitySnapshot, gameApiJwt, sessionId });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[auth/discord/callback]', message);
    res.status(502).json({ ok: false, error: message });
  }
});

// ── Token refresh ───────────────────────────────────────────────────────────
//
// WHY THIS ENDPOINT EXISTS
// -----------------------
// The client keeps its JWT in `localStorage` and re-sends it on every WebSocket handshake.
// `GAME_API_JWT_TTL_SECONDS` defaults to 900. Nothing refreshed it, and an expired token
// arrived at the server as the same hard refusal as a forged one, so the client's reconnect
// loop re-sent the same dead token five times and gave up. A signed-in player who left the
// tab open for a quarter of an hour could not rejoin without repeating the whole OAuth round
// trip — in a frontier whose entire premise is "come back later and the world is still there".
//
// WHAT IT WILL AND WILL NOT DO
// ----------------------------
// It mints a new token from a SESSION, and a session is a 7-day server-side credential
// delivered as an HttpOnly cookie. It will not revive an expired token: an expired token is
// exactly the thing that proves nothing, so accepting one here would make `exp` decorative.
// That is why the session store has to be durable — an in-memory session dies with the
// process, and then this endpoint is as dead as the token it replaces.
//
// 401 rather than a guest snapshot. A caller with no session is not a guest here, they are a
// caller who cannot be authenticated, and handing them a `guest_` identity would quietly move
// them to a different player id — which is their inventory filename.

router.post('/refresh', (req: Request, res: Response) => {
  const authContext = req.authContext;
  // `authState === 'guest'` is the honest signal: `resolveAuthFromRequest` only produces it
  // when there was neither a session nor a usable token. Checking the session id instead
  // would be checking for a cookie that `buildGuestSnapshot` never sets — and a guest token
  // that IS valid would pass that check while having nothing behind it.
  if (!authContext || authContext.authState === 'guest') {
    res.status(401).json({ ok: false, error: 'No refreshable session. Sign in again.' });
    return;
  }

  const snapshot = authContext.identitySnapshot;
  res.json({
    ok: true,
    gameApiJwt: buildRequestAuthContext(snapshot).gameApiJwt,
    identitySnapshot: snapshot,
    expiresInSeconds: JWT_TTL_SECONDS,
  });
});

// ── Characters ──────────────────────────────────────────────────────────────
//
// WHERE A CHARACTER SHEET LIVES
// ------------------------------
// It used to be `localStorage`, sent as `frontierArchetypeId` + `allocation` on every join.
// The server re-derived the stats and ignored the client's numbers, so it was never a cheat —
// but it was per-BROWSER, the server stored nothing, and a restart lost both the sheet and the
// id it was filed under. `POST /characters` create-or-fetches it against the caller's identity.
//
// CREATE-OR-FETCH, scoped by `characterId`
// ----------------------------------------
// Many characters per identity. A request that names one the caller owns targets it
// (updated when unplayed, returned locked when played); a request that names nothing new
// creates — unless the caller already holds that exact sheet unplayed, in which case the
// existing one comes back instead of a duplicate. See `InMemoryCharacterStore`
// .createOrFetch for why that is the rule rather than "never editable" (which produced a silent
// no-op) or "always editable" (which is a free stat re-roll).
//
// If it merged unconditionally it would be an unrestricted respec endpoint, and respec has rules
// — a recruiter, a cost, a cooldown — that do not exist yet. So `created`, `updated` and `locked`
// are all in the response and the client decides what to do about them; it is told, rather than
// having to detect the difference.
//
// GUESTS ARE ALLOWED, DELIBERATELY
// -------------------------------
// A guest's owner id is the server's own `guest_<ip|ua>` fingerprint, the same one that files
// their inventory, so guests get exactly the continuity the player-id work gave them and cannot
// name themselves `usr_…`. Refusing guests here would mean every guest plays a default Vanguard
// forever, which is a worse product than a per-fingerprint sheet.
//
// The identity comes from `authContext`, never from the body — `req.body.ownerUserId` is not
// read at all, which is the same mistake `oauth-routes`' machine callbacks used to make.

router.post('/characters', (req: Request, res: Response) => {
  const snapshot = req.authContext?.identitySnapshot;
  if (!snapshot) {
    res.status(401).json({ ok: false, error: 'No identity to bind a character to.' });
    return;
  }

  try {
    const { character, created, locked, updated } = characterStore.createOrFetch(snapshot.userId, req.body);
    // `locked` is in the response because a refusal the client cannot report is
    // indistinguishable from a refusal that did not happen — which is exactly what the previous
    // behaviour was. The client writes the returned sheet back over its local copy, so a player
    // whose edit was refused sees their own character again instead of an edit that never
    // happened and never will.
    res.status(created ? 201 : 200).json({
      ok: true,
      created,
      locked,
      updated,
      character: toCharacterSnapshot(character),
    });
  } catch (error) {
    if (error instanceof CharacterValidationError) {
      // 400 with the FIELD named. "Invalid character" with no field is the least useful thing
      // this endpoint can say: the caller cannot tell a typo'd class from an over-budget
      // allocation, and those have completely different fixes.
      res.status(400).json({ ok: false, error: error.message, field: error.field });
      return;
    }
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[auth/characters]', message);
    res.status(500).json({ ok: false, error: 'Could not store the character.' });
  }
});

router.get('/characters', (req: Request, res: Response) => {
  const snapshot = req.authContext?.identitySnapshot;
  if (!snapshot) {
    res.status(401).json({ ok: false, error: 'No identity.' });
    return;
  }

  const characters = characterStore.listByOwner(snapshot.userId).map(toCharacterSnapshot);
  // The list, most recently updated first — and the single most recent ALSO under the old
  // `character` key, so a client written against the one-character API keeps working.
  // `character: null` with an empty list is "never created", which the client must tell
  // apart from "here is the one I created".
  res.json({ ok: true, characters, character: characters[0] ?? null });
});

router.delete('/characters/:id', (req: Request, res: Response) => {
  const snapshot = req.authContext?.identitySnapshot;
  if (!snapshot) {
    res.status(401).json({ ok: false, error: 'No identity.' });
    return;
  }

  const id = typeof req.params.id === 'string' ? req.params.id : '';
  console.log('[auth/characters/delete] userId=%s id=%s', snapshot.userId, id);
  const deleted = characterStore.deleteOwned(snapshot.userId, id);
  console.log('[auth/characters/delete] result=%s', deleted);
  if (deleted) {
    res.json({ ok: true, deleted: id });
    return;
  }
  // Do not reveal whether an id exists or belongs to another identity.
  res.status(404).json({ ok: false, error: 'No such character.' });
});

router.post('/characters/:id/spend', (req: Request, res: Response) => {
  const snapshot = req.authContext?.identitySnapshot;
  if (!snapshot) {
    res.status(401).json({ ok: false, error: 'No identity.' });
    return;
  }

  const id = typeof req.params.id === 'string' ? req.params.id : '';
  const nodeId = (req.body as Record<string, unknown> | null)?.nodeId;
  if (typeof nodeId !== 'string' || nodeId.length === 0) {
    res.status(400).json({ ok: false, error: 'A skill node id is required.', field: 'nodeId' });
    return;
  }

  try {
    const result = characterStore.spendSkillPoint(snapshot.userId, id, nodeId);
    if ('refused' in result) {
      // 200-with-reason, not 4xx: the request was well-formed and authenticated, the GAME
      // refused it (no credits, missing prereq). The client displays the reason on the node.
      res.json({ ok: false, refused: result.refused });
      return;
    }
    res.json({ ok: true, character: toCharacterSnapshot(result.character) });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[auth/characters/spend]', message);
    res.status(500).json({ ok: false, error: 'Could not spend the skill point.' });
  }
});

/**
 * Spend one EARNED attribute point on a primary (STR/DEX/VIT/ENE).
 *
 * Mirrors `POST /characters/:id/spend` exactly — route shape, auth guard,
 * 200-with-reason contract and error mapping — so the two progression spends
 * cannot drift into different error cultures. The stat name is that method's
 * unit, and the reason the refusals carry is what the stats screen shows in
 * its sheet line.
 */
router.post('/characters/:id/attributes', (req: Request, res: Response) => {
  const snapshot = req.authContext?.identitySnapshot;
  if (!snapshot) {
    res.status(401).json({ ok: false, error: 'No identity.' });
    return;
  }

  const id = typeof req.params.id === 'string' ? req.params.id : '';
  const stat = (req.body as Record<string, unknown> | null)?.stat;
  if (typeof stat !== 'string' || stat.length === 0) {
    res.status(400).json({ ok: false, error: 'An attribute name is required.', field: 'stat' });
    return;
  }

  try {
    const result = characterStore.spendAttributePoint(snapshot.userId, id, stat);
    if ('refused' in result) {
      res.json({ ok: false, refused: result.refused });
      return;
    }
    res.json({
      ok: true,
      character: toCharacterSnapshot(result.character),
      // The server-truth balance alongside the sheet: the screen re-renders
      // its spend buttons from THIS number, not from its own arithmetic on a
      // level it may have cached.
      pointsRemaining: attributePointsUnspent(
        result.character.archetypeId,
        result.character.allocation,
        result.character.level,
      ),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    console.error('[auth/characters/attributes]', message);
    res.status(500).json({ ok: false, error: 'Could not spend the attribute point.' });
  }
});

// ── Logout ────────────────────────────────────────────────────────────────

router.post('/logout', (req: Request, res: Response) => {
  const sessionId = req.authContext?.sessionId;
  if (sessionId) sessionStore.delete(sessionId);
  clearSessionCookie(res);
  res.json({ ok: true });
});

// ── Snapshot ──────────────────────────────────────────────────────────────

router.get('/snapshot', (req: Request, res: Response) => {
  res.json({ ok: true, identitySnapshot: req.authContext?.identitySnapshot ?? null });
});

export const oauthRouter = router;
