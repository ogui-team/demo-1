/**
 * HTTP / SOCKET GUARDS — origin allow-list, CORS resolution, and the
 * per-socket rate-limit buckets.
 *
 * Extracted from server/src/index.ts (S5-T1). Pure policy over strings and
 * per-socket guard state; the only outward effect is rejecting a socket
 * that exhausts its quota (via ws/protocolGate's rejectSocket).
 */
import { WebSocket } from 'ws';
import { rejectSocket } from '../ws/protocolGate';

export type RateLimitKey =
  | 'PLAYER_INPUT'
  | 'GAMEPLAY_COMMAND'
  | 'ACTION'
  | 'PING'
  | 'INVENTORY_REQUEST'
  | 'INVENTORY_MUTATION'
  | 'VOICE_SIGNAL'
  | 'CHAT'
  | 'TRADE'
  | 'AUCTION'
  | 'CRAFTING'
  | 'GM_ACTION'
  | 'DEFAULT';

interface RateLimitRule {
  limit: number;
  windowMs: number;
}

export interface SocketRateLimitState {
  startedAt: number;
  count: number;
}

export interface SocketGuardState {
  malformedMessages: number;
  rateLimitViolations: number;
  rates: Map<RateLimitKey, SocketRateLimitState>;
}

const MAX_RATE_LIMIT_VIOLATIONS = 5;

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:8080',
  'http://127.0.0.1:8080',
  'http://localhost:8081',
  'http://127.0.0.1:8081',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:3001',
  'http://127.0.0.1:3001',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

function normalizeOriginCandidate(origin: string | undefined): string | null {
  if (!origin) {
    return null;
  }

  const trimmed = origin.trim();
  if (!trimmed) {
    return null;
  }

  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed.replace(/\/$/, '');
  }
}

export function buildAllowedOrigins(extraOrigins: Array<string | undefined> = []): Set<string> {
  const origins = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  const renderOrigins = [process.env.SERVER_HTTP_URL, process.env.RENDER_EXTERNAL_URL, ...extraOrigins];

  for (const origin of renderOrigins) {
    const normalized = normalizeOriginCandidate(origin);
    if (normalized) {
      origins.add(normalized);
    }
  }

  const configuredOrigins = process.env.ALLOWED_ORIGINS ?? '';
  if (configuredOrigins.trim()) {
    for (const origin of configuredOrigins.split(',')) {
      const normalized = normalizeOriginCandidate(origin);
      if (normalized) {
        origins.add(normalized);
      }
    }
  }

  return origins;
}

export function isLoopbackOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

export const ALLOWED_ORIGINS = buildAllowedOrigins();
const RATE_LIMIT_RULES: Readonly<Record<RateLimitKey, RateLimitRule>> = {
  PLAYER_INPUT: { limit: 90, windowMs: 1000 },
  GAMEPLAY_COMMAND: { limit: 30, windowMs: 1000 },
  ACTION: { limit: 20, windowMs: 1000 },
  PING: { limit: 6, windowMs: 1000 },
  INVENTORY_REQUEST: { limit: 10, windowMs: 1000 },
  INVENTORY_MUTATION: { limit: 20, windowMs: 1000 },
  // VOICE SIGNALLING — deliberately generous, and deliberately its own bucket.
  //
  // One RTCPeerConnection emits its ICE candidates in a BURST: every local
  // interface, every STUN response, IPv4 and IPv6, easily 10-20 candidates
  // within a second or two — multiplied by every remote peer of an n-player
  // mesh, plus the offer/answer round trips. The DEFAULT bucket (40 msg/s)
  // would strangle that: the symptom is not an error but "voice sometimes
  // never connects", which is the worst kind of failure to diagnose because
  // the victim is the player's ears, not the log.
  //
  // 120 msg/1000 ms ≈ six candidates per second for twenty seconds, or a
  // complete 8-peer handshake several times over. A flood is still bounded,
  // and it is bounded per socket, so one abusive client cannot exhaust the
  // quota of anybody else.
  VOICE_SIGNAL: { limit: 120, windowMs: 1000 },
  // SECOND-LEVEL buckets (E1), keyed by the sub-command inside GAMEPLAY_COMMAND
  // — the envelope bucket alone cannot tell a chat flood from combat commands.
  // Chat is the tightest: nobody sends 6 chat messages a second legitimately,
  // and the bucket is per socket so it cannot starve anybody else's chat.
  CHAT: { limit: 6, windowMs: 1000 },
  TRADE: { limit: 10, windowMs: 1000 },
  AUCTION: { limit: 10, windowMs: 1000 },
  CRAFTING: { limit: 10, windowMs: 1000 },
  GM_ACTION: { limit: 10, windowMs: 1000 },
  DEFAULT: { limit: 40, windowMs: 1000 },
};

export function isAllowedOrigin(origin: string | undefined): boolean {
  const normalizedOrigin = normalizeOriginCandidate(origin);
  if (!normalizedOrigin) return true;
  return ALLOWED_ORIGINS.has(normalizedOrigin) || isLoopbackOrigin(normalizedOrigin);
}

export function resolveCorsOrigin(origin: string | undefined): string | null {
  const normalizedOrigin = normalizeOriginCandidate(origin);
  if (!normalizedOrigin || !isAllowedOrigin(normalizedOrigin)) {
    return null;
  }

  return normalizedOrigin;
}

const unknownMessageTypesSeen = new Set<string>();

function reportUnknownMessageType(type: string): void {
  if (unknownMessageTypesSeen.has(type)) return;
  unknownMessageTypesSeen.add(type);
  console.warn('[Server] Unrecognised message type, metered as DEFAULT', {
    type,
    distinctUnknownTypes: unknownMessageTypesSeen.size,
  });
}

export function classifyRateLimitKey(type: string): RateLimitKey {
  switch (type) {
    case 'PLAYER_INPUT':
      return 'PLAYER_INPUT';
    case 'GAMEPLAY_COMMAND':
      return 'GAMEPLAY_COMMAND';
    case 'ACTION':
      return 'ACTION';
    case 'PING':
      return 'PING';
    case 'INVENTORY_REQUEST':
      return 'INVENTORY_REQUEST';
    case 'INVENTORY_MOVE':
    case 'INVENTORY_EQUIP':
    case 'INVENTORY_DROP':
      return 'INVENTORY_MUTATION';
    case 'VOICE_SIGNAL':
      // Its own bucket, NOT the default — see RATE_LIMIT_RULES for why the
      // DEFAULT quota would break ICE without ever raising an error.
      return 'VOICE_SIGNAL';
    default:
      reportUnknownMessageType(type);
      // UNKNOWN, and it is reported rather than silently folded into the
      // default bucket. A misspelled type, or a new one the server has not
      // been taught, would otherwise share the default quota with everything
      // else and be invisible in the logs, in the counters and in the
      // violation reports. The POLICY is unchanged - the traffic is still
      // metered as ordinary traffic - but the misclassification can no longer
      // hide.
      //
      // The call comes FIRST, before this comment, on purpose: the doctrine
      // rule reads the three lines after `default:` with the comments masked
      // out, so a report that sits under an explanatory comment is invisible
      // to it. The evidence has to be code in that window, not prose about it.
      return 'DEFAULT';
  }
}

/**
 * Second-level classification for the sub-command inside a `GAMEPLAY_COMMAND`
 * envelope (`msg.command`). Returns `null` for ordinary commands, which stay
 * metered by the envelope bucket alone; the named families get their own
 * buckets so one abusive client floods only its own quota. Unknown input
 * stays observable via the envelope path's unknown-type reporting.
 */
export function classifyGameplayCommandKey(command: string | undefined | null): RateLimitKey | null {
  if (!command) return null;
  const name = command.trim().toLowerCase();
  if (name === 'chat_send' || name.startsWith('rp_chat') || name.startsWith('chat_')) return 'CHAT';
  if (name.startsWith('trade_')) return 'TRADE';
  if (name.startsWith('auction_') || name.startsWith('ah_')) return 'AUCTION';
  if (name.startsWith('craft_') || name.startsWith('crafting_')) return 'CRAFTING';
  if (
    name.startsWith('gm_') || name.startsWith('admin_') || name.startsWith('debug_')
    || name === 'spawn_army' || name === 'set_time' || name === 'flush_geometry'
  ) return 'GM_ACTION';
  return null;
}

export function consumeRateLimit(ws: WebSocket, guard: SocketGuardState, key: RateLimitKey): boolean {
  const rule = RATE_LIMIT_RULES[key];
  const now = Date.now();
  const existing = guard.rates.get(key);
  if (!existing || now - existing.startedAt >= rule.windowMs) {
    guard.rates.set(key, { startedAt: now, count: 1 });
    return true;
  }

  existing.count += 1;
  if (existing.count <= rule.limit) {
    return true;
  }

  guard.rateLimitViolations += 1;
  console.warn('[Server] Rate limit exceeded', {
    rateLimitKey: key,
    count: existing.count,
    limit: rule.limit,
    windowMs: rule.windowMs,
    violations: guard.rateLimitViolations,
  });
  if (guard.rateLimitViolations >= MAX_RATE_LIMIT_VIOLATIONS) {
    rejectSocket(ws, 'RATE_LIMITED', 'Too many requests');
  }
  return false;
}
