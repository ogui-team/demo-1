import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/**
 * Gating for routes that credit items into an arbitrary player's inventory.
 *
 * WHY THIS EXISTS
 * ---------------
 * `POST /inventory/give` and `POST /inventory/give-instance` read a
 * `playerId` out of the request body and write into that player's inventory.
 * The route comments claimed they existed "for the ADMIN console ... already
 * trusted", but nothing enforced that: `sessionMiddleware` resolves every
 * unauthenticated request to a guest identity and unconditionally calls
 * `next()`, and `IdentitySnapshot.permissions` is only ever `['play']`, so
 * there was no authority to check against. Any anonymous caller could grant
 * themselves a +12 enhancement weapon.
 *
 * There is no first-party admin console — the in-game admin panel is entirely
 * client-side and issues no HTTP calls — so a shared-secret token is the
 * smallest mechanism that closes the hole without inventing a role system on
 * top of a permissions array that is never consulted.
 *
 * THE TOKEN IS OPT-IN
 * -------------------
 * If `ADMIN_API_TOKEN` is unset, the routes do not exist for this deployment
 * and answer 404 rather than 403. An operator who never sets the variable
 * cannot accidentally expose an unauthenticated write path, and a 404 does
 * not advertise to a prober that the endpoint is there at all.
 */
export const ADMIN_API_TOKEN_ENV = 'ADMIN_API_TOKEN';

/** Structural request shape, so this stays unit-testable without Express. */
export interface AdminRequestLike {
  headers: Record<string, string | string[] | undefined>;
}

export type AdminGateDecision =
  | { allowed: true }
  | { allowed: false; status: 401 | 404; error: string };

/**
 * The denied arm of the union, as its own type.
 *
 * `rejectAdminRequest` is only ever called on the denied branch, but a
 * parameter typed as the full `AdminGateDecision` cannot be narrowed by the
 * COMPILER — narrowing happens at the call site, and inside the function body
 * nothing re-checks `allowed`, so `decision.status` is "property does not exist
 * on type `{ allowed: true }`". That is a hard compile error, not a lint hint,
 * and it took the whole server down at `ts-node` startup: the process never
 * bound its port, so every client failed with `1006` and the symptom pointed
 * squarely at the network instead of at the build.
 *
 * `Extract` rather than a hand-written copy of the deny shape, so a new status
 * code cannot leave a second definition behind to drift.
 */
export type AdminGateDenial = Extract<AdminGateDecision, { allowed: false }>;

/** The configured admin secret, or null when the admin API is not deployed. */
export function readConfiguredAdminToken(): string | null {
  const raw = process.env[ADMIN_API_TOKEN_ENV];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Length-safe constant-time string comparison.
 *
 * `timingSafeEqual` throws when the two buffers differ in length, and its
 * comparison time scales with length, so a raw call would leak the token
 * length. Hashing both sides to a fixed 32 bytes first removes the length
 * mismatch entirely while keeping the per-byte comparison constant-time.
 */
export function constantTimeEquals(a: string, b: string): boolean {
  const left = createHash('sha256').update(a, 'utf8').digest();
  const right = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(left, right);
}

function readBearerToken(headers: AdminRequestLike['headers']): string | null {
  const raw = headers['authorization'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  if (!value.toLowerCase().startsWith('bearer ')) return null;
  const token = value.slice('bearer '.length).trim();
  return token.length > 0 ? token : null;
}

export function evaluateAdminRequest(req: AdminRequestLike): AdminGateDecision {
  const configured = readConfiguredAdminToken();
  if (!configured) {
    return { allowed: false, status: 404, error: 'admin_api_disabled' };
  }

  const presented = readBearerToken(req.headers);
  if (!presented || !constantTimeEquals(presented, configured)) {
    return { allowed: false, status: 401, error: 'admin_unauthorized' };
  }

  return { allowed: true };
}

/**
 * Writes a denial out. Typed to the DENY arm rather than the whole union: a
 * function that can be handed `{ allowed: true }` and then reads `.status` off
 * it advertises a contract it does not honour.
 */
export function rejectAdminRequest(res: Response, decision: AdminGateDenial): void {
  if (decision.status === 404) {
    // Deliberately indistinguishable from an unrouted path.
    res.status(404).json({ error: 'not found' });
    return;
  }
  res.setHeader('WWW-Authenticate', 'Bearer realm="admin-api"');
  res.status(401).json({ error: 'unauthorized', reason: decision.error });
}

/** Express middleware wrapper. Same shape as `sessionMiddleware`. */
export function requireAdminApi(req: Request, res: Response, next: NextFunction): void {
  const decision = evaluateAdminRequest(req);
  if (decision.allowed) {
    next();
    return;
  }
  rejectAdminRequest(res, decision);
}
