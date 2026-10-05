import type { IncomingMessage } from 'http';
import { sessionStore, type SessionRecord } from './session-store';
import { inspectGameApiJwt, signGameApiJwt, type GameApiJwtFailure } from './jwt';
import type { IdentitySnapshot, RequestAuthContext } from './types';

export const SESSION_COOKIE_NAME = process.env.AUTH_SESSION_COOKIE_NAME ?? 'game_session';
export const JWT_SECRET = process.env.GAME_API_JWT_SECRET ?? 'dev-insecure-secret-change-me';
export const JWT_TTL_SECONDS = Number(process.env.GAME_API_JWT_TTL_SECONDS ?? 900);
export const SESSION_TTL_MS = Number(process.env.AUTH_SESSION_TTL_MS ?? 1000 * 60 * 60 * 24 * 7);

export interface RequestLike {
  headers: Record<string, string | string[] | undefined>;
  url?: string;
  ip?: string;
  socket?: {
    remoteAddress?: string;
  };
}

export interface AuthResolutionResult {
  snapshot: IdentitySnapshot;
  context: RequestAuthContext;
  source: 'session' | 'bearer' | 'query' | 'guest';
  /**
   * True when a credential was PRESENT and this server would not accept it.
   *
   * The socket is refused rather than downgraded to a guest, and that is deliberate in both
   * directions. A client holding a rejected credential has an identity the server disagrees
   * with; silently continuing as `guest_<ip|ua>` would hand it a DIFFERENT player id, and
   * since the player id is the inventory filename that is a silent handover of one player's
   * save to another. A loud refusal is the safer of the two failures.
   */
  invalidToken: boolean;
  /**
   * WHICH failure, when there was one. `null` means the credential was fine or absent.
   *
   * This is the field that makes an expired token recoverable. `invalidToken: true` alone
   * cannot distinguish "this token ran out eleven minutes ago, refresh it" from "this token
   * was forged", and the two call for opposite responses — see `socketRejectionFor`.
   */
  tokenFailure: GameApiJwtFailure | null;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) {
    return {};
  }

  const result: Record<string, string> = {};
  const segments = cookieHeader.split(';');
  for (const segment of segments) {
    const separatorIndex = segment.indexOf('=');
    if (separatorIndex <= 0) {
      continue;
    }
    const name = segment.slice(0, separatorIndex).trim();
    const value = segment.slice(separatorIndex + 1).trim();
    if (!name) {
      continue;
    }
    result[name] = decodeURIComponent(value);
  }

  return result;
}

function readHeader(request: RequestLike, name: string): string | undefined {
  const direct = request.headers[name];
  const lowered = request.headers[name.toLowerCase()];
  const value = direct ?? lowered;
  return Array.isArray(value) ? value[0] : value;
}

export function buildGuestSnapshot(request: RequestLike): IdentitySnapshot {
  const fingerprintSource = request.ip
    || request.socket?.remoteAddress
    || readHeader(request, 'x-forwarded-for')
    || readHeader(request, 'user-agent')
    || 'guest';
  const fingerprint = Buffer.from(String(fingerprintSource)).toString('base64url').slice(0, 18);
  return {
    userId: `guest_${fingerprint}`,
    isGuest: true,
    permissions: ['play'],
    provider: 'guest',
    sessionId: null,
  };
}

export function snapshotFromSession(session: SessionRecord): IdentitySnapshot {
  return {
    userId: session.userId,
    isGuest: session.isGuest,
    permissions: [...session.permissions],
    provider: session.provider,
    sessionId: session.sessionId,
  };
}

export function buildRequestAuthContext(snapshot: IdentitySnapshot): RequestAuthContext {
  return {
    authState: snapshot.isGuest ? 'guest' : 'authenticated',
    sessionId: snapshot.sessionId,
    identitySnapshot: snapshot,
    gameApiJwt: signGameApiJwt(snapshot, JWT_SECRET, JWT_TTL_SECONDS),
  };
}

function readQueryToken(urlValue: string | undefined): string | null {
  if (!urlValue) {
    return null;
  }

  try {
    const parsed = new URL(urlValue, 'ws://localhost');
    return parsed.searchParams.get('token');
  } catch {
    return null;
  }
}

/**
 * The code a rejected socket is closed with, and why expiry is not one of them.
 * A FORGED or malformed token gets `AUTH_INVALID` and the client stops. That is the correct
 * response and it is unchanged.
 *
 * An EXPIRED token gets `AUTH_EXPIRED`, which is a recoverable condition, and the client
 * responds by fetching a fresh one from `POST /auth/refresh` and reconnecting once. Before
 * this existed, expiry arrived as `AUTH_INVALID`; the client's reconnect loop then re-sent the
 * same dead token five times with exponential backoff and gave up, so a signed-in player who
 * left the tab open for fifteen minutes could not rejoin at all.
 *
 * Expiry is NOT downgraded to a guest on the server side, deliberately. The server has no way
 * to mint a replacement mid-handshake — that needs the session cookie, which is not on a
 * WebSocket upgrade in every deployment — and guessing a guest identity for a player who
 * signed in would move them to a different `playerId`, which is their inventory filename. The
 * recoverable path has to be one the client drives, or it is not a recovery at all.
 */
export function socketRejectionFor(failure: GameApiJwtFailure | null): { code: string; message: string } {
  if (failure === 'expired') {
    return {
      code: 'AUTH_EXPIRED',
      // "Fetch POST /auth/refresh and reconnect" was advice a GUEST could not follow, and
      // it is the text a player sees when it goes wrong.
      //
      // `/auth/refresh` mints from a server-side session delivered as an HttpOnly cookie.
      // A guest has no session, so the endpoint answers 401 for them by design — which
      // made the instruction a dead end that looked like a fix. It also said nothing
      // about what actually happens next, so a locked-out player had no idea the
      // client was about to drop the dead token and continue as a guest.
      //
      // So: the code stays `AUTH_EXPIRED` (it is the client's cue to fetch a new token,
      // and the forged cases must never reach this path), and the message says what
      // will really happen.
      message: 'Auth token expired. The client will discard it and continue as a guest.',
    };
  }
  return {
    code: 'AUTH_INVALID',
    message: 'Invalid auth token during WebSocket handshake',
  };
}

export function resolveAuthFromRequest(request: RequestLike): AuthResolutionResult {
  const cookies = parseCookies(readHeader(request, 'cookie'));
  const sessionId = cookies[SESSION_COOKIE_NAME];
  if (sessionId) {
    const session = sessionStore.get(sessionId);
    if (session) {
      sessionStore.refresh(sessionId, SESSION_TTL_MS);
      const snapshot = snapshotFromSession(session);
      return {
        snapshot,
        context: buildRequestAuthContext(snapshot),
        source: 'session',
        invalidToken: false,
        tokenFailure: null,
      };
    }
  }

  const authHeader = readHeader(request, 'authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    const inspected = inspectGameApiJwt(token, JWT_SECRET);
    if (inspected.ok) {
      return {
        snapshot: inspected.snapshot,
        context: buildRequestAuthContext(inspected.snapshot),
        source: 'bearer',
        invalidToken: false,
        tokenFailure: null,
      };
    }
    const guestSnapshot = buildGuestSnapshot(request);
    return {
      snapshot: guestSnapshot,
      context: buildRequestAuthContext(guestSnapshot),
      source: 'guest',
      invalidToken: true,
      tokenFailure: inspected.failure,
    };
  }

  const queryToken = readQueryToken(request.url);
  if (queryToken) {
    const inspected = inspectGameApiJwt(queryToken, JWT_SECRET);
    if (inspected.ok) {
      return {
        snapshot: inspected.snapshot,
        context: buildRequestAuthContext(inspected.snapshot),
        source: 'query',
        invalidToken: false,
        tokenFailure: null,
      };
    }
    const guestSnapshot = buildGuestSnapshot(request);
    return {
      snapshot: guestSnapshot,
      context: buildRequestAuthContext(guestSnapshot),
      source: 'guest',
      invalidToken: true,
      tokenFailure: inspected.failure,
    };
  }

  const snapshot = buildGuestSnapshot(request);
  return {
    snapshot,
    context: buildRequestAuthContext(snapshot),
    source: 'guest',
    invalidToken: false,
    tokenFailure: null,
  };
}

export function toRequestLike(request: IncomingMessage): RequestLike {
  return {
    headers: request.headers,
    url: request.url,
    socket: {
      remoteAddress: request.socket.remoteAddress,
    },
  };
}
