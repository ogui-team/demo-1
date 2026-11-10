import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IdentitySnapshot } from './types';

interface GameApiJwtPayload {
  sub: string;
  sid: string | null;
  guest: boolean;
  permissions: string[];
  provider: IdentitySnapshot['provider'];
  iat: number;
  exp: number;
  iss: string;
  aud: string;
}

function base64UrlEncode(raw: string): string {
  return Buffer.from(raw, 'utf8').toString('base64url');
}

function base64UrlDecode(raw: string): string {
  return Buffer.from(raw, 'base64url').toString('utf8');
}

function parseJsonSafely<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/**
 * Clock seam.
 *
 * The only reason a test needs to fake the clock is to test expiry, and expiry is the
 * failure this file exists to distinguish — so it is a parameter rather than a
 * `vi.useFakeTimers()` dance that would also have to fake `createHmac`.
 *
 * `signGameApiJwt` reads it too. A test that signed with the real clock and verified with a
 * faked one would be testing a token that was never issued, which is how a "refresh works"
 * test passes for the wrong reason.
 */
let jwtClockSeconds: (() => number) | null = null;

/** Test seam. Pass `null` to restore `Date.now`. */
export function setJwtClockForTests(clockSeconds: (() => number) | null): void {
  jwtClockSeconds = clockSeconds;
}

function nowSeconds(): number {
  return jwtClockSeconds ? jwtClockSeconds() : Math.floor(Date.now() / 1000);
}

export function signGameApiJwt(snapshot: IdentitySnapshot, secret: string, ttlSeconds: number): string {
  const issuedAt = nowSeconds();
  const payload: GameApiJwtPayload = {
    sub: snapshot.userId,
    sid: snapshot.sessionId,
    guest: snapshot.isGuest,
    permissions: [...snapshot.permissions],
    provider: snapshot.provider,
    iat: issuedAt,
    exp: issuedAt + Math.max(60, ttlSeconds),
    iss: 'demo-game-server',
    aud: 'demo-game-api',
  };

  const header = {
    alg: 'HS256',
    typ: 'JWT',
  };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(payload));
  const data = `${encodedHeader}.${encodedPayload}`;
  const signature = createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${signature}`;
}

/**
 * WHY A TOKEN FAILURE HAS A NAME
 * ------------------------------
 * Every rejection used to be `null`, which collapsed six different failures into one
 * answer, and the caller then HARD-REJECTED the socket. The two that matter are not the
 * same event:
 *
 *   · `expired`  — a credential this server minted, for an identity it still knows, that
 *                  ran out of time. Nothing hostile. The player signed in, played, and
 *                  came back later.
 *   · `bad_signature` — somebody presenting a token this server did not sign. Hostile, or
 *                  a client holding a token from a different `GAME_API_JWT_SECRET`.
 *
 * Treating them identically is what made the TTL a wall rather than a detail. The client
 * stores its token in `localStorage` and re-sends it on every handshake
 * (`MultiplayerClient._buildWebSocketUrl`); nothing ever refreshed it, so with a 900s
 * default every signed-in player was rejected at fifteen minutes and could not get back
 * in without repeating the whole OAuth round trip. The reconnect loop then re-sent the
 * same dead token five times before giving up.
 *
 * So the failure is now REPORTED rather than erased, and the two ends of it are handled
 * differently — see `resolveAuthFromRequest` for the accept/reject decision and
 * `AUTH_CONTEXT` for the refresh. Naming the failure is what makes either possible.
 *
 * ORDER IS SIGNIFICIFICANT: signature before structure before time. An unsigned token must
 * not be able to learn whether it would have been accepted, so nothing about the payload
 * is interpreted until the HMAC has verified.
 */
export type GameApiJwtSecret = string | readonly string[];

export type GameApiJwtFailure =
  | 'malformed'
  | 'bad_signature'
  | 'unsupported_algorithm'
  | 'malformed_payload'
  | 'expired'
  | 'not_yet_valid';

export type GameApiJwtInspection =
  | { ok: true; snapshot: IdentitySnapshot; expiresAtSeconds: number }
  | { ok: false; failure: GameApiJwtFailure };

export function inspectGameApiJwt(token: string, secrets: GameApiJwtSecret): GameApiJwtInspection {
  const secretList = Array.isArray(secrets) ? secrets : [secrets];

  // Try each secret in order; the first one that verifies the signature wins.
  // This supports secret rotation: a token signed with the previous secret is
  // still accepted during the rollover window, while new tokens are signed with
  // the current (first) secret only. Time- and structure-level failures are
  // reported from the secret that verified the signature, so `expired` keeps its
  // meaning even when an old secret could not.
  for (const secret of secretList) {
    const result = inspectGameApiJwtWithSecret(token, secret);
    if (result.ok || result.failure === 'expired' || result.failure === 'not_yet_valid' || result.failure === 'malformed_payload') {
      return result;
    }
    // `bad_signature` / `unsupported_algorithm` / `malformed` on this secret:
    // try the next secret before giving up.
  }

  // All secrets failed — report the failure from the first (current) secret,
  // which is the most meaningful one for the caller.
  return inspectGameApiJwtWithSecret(token, secretList[0]);
}

function inspectGameApiJwtWithSecret(token: string, secret: string): GameApiJwtInspection {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, failure: 'malformed' };
  }

  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const data = `${encodedHeader}.${encodedPayload}`;
  const expectedSignature = createHmac('sha256', secret).update(data).digest('base64url');

  // Constant-time compare. `timingSafeEqual` THROWS on a length mismatch, so the lengths
  // are compared first and only equal-length inputs reach it. The original `!==` compared
  // two strings and returned at the first differing character, which leaks the correct
  // signature's prefix to anyone who can time the rejection.
  if (!signaturesMatch(encodedSignature, expectedSignature)) {
    return { ok: false, failure: 'bad_signature' };
  }

  const header = parseJsonSafely<{ alg?: string; typ?: string }>(base64UrlDecode(encodedHeader));
  if (!header || header.alg !== 'HS256' || header.typ !== 'JWT') {
    return { ok: false, failure: 'unsupported_algorithm' };
  }

  const payload = parseJsonSafely<GameApiJwtPayload>(base64UrlDecode(encodedPayload));
  if (!payload || !payload.sub || !Array.isArray(payload.permissions)) {
    return { ok: false, failure: 'malformed_payload' };
  }

  const now = nowSeconds();
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
    return { ok: false, failure: 'malformed_payload' };
  }
  if (payload.exp <= now) {
    return { ok: false, failure: 'expired' };
  }
  if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat) || payload.iat > now + 60) {
    return { ok: false, failure: 'not_yet_valid' };
  }

  const provider = payload.provider === 'google' || payload.provider === 'discord' ? payload.provider : 'guest';
  return {
    ok: true,
    expiresAtSeconds: payload.exp,
    snapshot: {
      userId: payload.sub,
      isGuest: Boolean(payload.guest),
      permissions: payload.permissions.filter((permission): permission is string => typeof permission === 'string'),
      provider,
      sessionId: typeof payload.sid === 'string' ? payload.sid : null,
    },
  };
}

/**
 * Length-guarded constant-time string comparison.
 *
 * The length check in front is not an optimisation, it is what makes `timingSafeEqual`
 * usable here: that function throws when the two buffers differ in length, and a
 * base64url signature's length is itself a function of the digest.
 */
function signaturesMatch(provided: string, expected: string): boolean {
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expected, 'utf8'));
}

/**
 * The boolean form, kept as the public entry point.
 *
 * A THIN WRAPPER over `inspectGameApiJwt`, not a second implementation: the two used to be
 * able to disagree about what a valid token is, and a caller that got the lenient one
 * would authenticate something the strict one rejected.
 */
export function verifyGameApiJwt(token: string, secrets: GameApiJwtSecret): IdentitySnapshot | null {
  const inspected = inspectGameApiJwt(token, secrets);
  return inspected.ok ? inspected.snapshot : null;
}
