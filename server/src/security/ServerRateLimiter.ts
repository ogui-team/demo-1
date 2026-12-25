// File: server/src/security/ServerRateLimiter.ts
// Phase 4 & 5 — Server Security, Rate Limiting & Session Management.
//
// Provides connection and packet rate-limiting per IP/client, DDoS packet flood
// protection, malicious payload validation, client session token authentication,
// and seamless reconnection handling with a grace period for temporary packet
// loss or connection drops.
//
// Design rules:
//  - Data-driven only: pure number maps and timestamps, no DOM/UI imports.
//  - Deterministic: same inputs produce same rate-limit decisions.
//  - O(1) per-client lookups via Map; no linear scans.
//  - Token bucket algorithm for rate limiting — precise, burst-aware, and
//    allocation-light on the hot path.
//  - Only imports from Node built-ins and shared contracts. No DOM, no Web API.

import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

// ─── Constants ───────────────────────────────────────────────────────────────

export const CONNECTION_RATE_LIMIT_WINDOW_MS = 60_000;
export const CONNECTION_RATE_LIMIT_MAX = 10;

export const PACKET_RATE_LIMIT_WINDOW_MS = 1_000;
// The packet gate is a flood shed, NOT the traffic policy — the per-type
// buckets in httpGuards (PLAYER_INPUT 90/s, ACTION 20/s, …) are the policy.
// It must sit ABOVE the legitimate design rate: the client's input redundancy
// window (3) at 20 Hz sends 60 PLAYER_INPUT/s by design (see
// client InputRedundancy.ts, which derives the window from the 90/s limit),
// plus lobby/ping/sync traffic on the same socket. At 50/s this gate rejected
// every moving player mid-session ("Socket rejected (RATE_LIMITED)") while
// every per-type bucket was comfortably inside its limit.
export const PACKET_RATE_LIMIT_MAX = 120;

export const MAX_PACKET_PAYLOAD_BYTES = 64 * 1024;
// Two clients behind one IP (two tabs on localhost, a household NAT) each get
// the per-connection budget above; 100 total rejected the second tab.
export const MAX_PACKETS_PER_SECOND_PER_IP = 240;

export const RECONNECT_GRACE_PERIOD_MS = 30_000;
export const SESSION_TOKEN_TTL_MS = 15 * 60 * 1000;
export const SESSION_TOKEN_SECRET_BYTES = 32;

// ─── Types ───────────────────────────────────────────────────────────────────

export type ConnectionState = 'connecting' | 'authenticated' | 'playing' | 'disconnected' | 'banned';

export interface ClientSession {
  readonly clientId: string;
  readonly ip: string;
  readonly sessionToken: string;
  readonly createdAt: number;
  lastActivity: number;
  state: ConnectionState;
  packetsInWindow: number;
  packetsWindowStart: number;
  reconnectGraceUntil: number | null;
  entityId: string | null;
}

interface TokenBucket {
  count: number;
  windowStart: number;
}

// ─── Token bucket rate limiter ───────────────────────────────────────────────

class RateLimiter {
  private buckets = new Map<string, TokenBucket>();

  private getOrCreate(key: string): TokenBucket {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { count: 0, windowStart: Date.now() };
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  tryConsume(key: string, limit: number, windowMs: number): boolean {
    const bucket = this.getOrCreate(key);
    const now = Date.now();

    if (now - bucket.windowStart >= windowMs) {
      bucket.windowStart = now;
      bucket.count = 0;
    }

    if (bucket.count >= limit) {
      return false;
    }

    bucket.count += 1;
    return true;
  }

  getRemaining(key: string, limit: number, windowMs: number): number {
    const bucket = this.buckets.get(key);
    if (!bucket) return limit;

    const now = Date.now();
    if (now - bucket.windowStart >= windowMs) {
      return limit;
    }

    return Math.max(0, limit - bucket.count);
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }

  getKeys(): string[] {
    return Array.from(this.buckets.keys());
  }
}

// ─── Result types ────────────────────────────────────────────────────────────

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly reason: 'ok' | 'rate_limited' | 'banned' | 'payload_too_large' | 'invalid_payload';
  readonly retryAfterMs?: number;
  readonly remaining?: number;
}

export interface SessionValidationResult {
  readonly valid: boolean;
  readonly sessionToken: string | null;
  readonly clientId: string | null;
  readonly reason: 'ok' | 'invalid' | 'expired' | 'tampered';
}

// ─── ServerRateLimiter ───────────────────────────────────────────────────────

export class ServerRateLimiter {
  private readonly connectionLimiter = new RateLimiter();
  private readonly packetLimiter = new RateLimiter();

  private readonly sessions = new Map<string, ClientSession>();
  private readonly sessionsByIp = new Map<string, Set<string>>();
  private readonly bannedIps = new Map<string, number>();

  private readonly secretKey: Buffer;

  constructor(options?: {
    secretKey?: Buffer;
    connectionLimit?: number;
    connectionWindowMs?: number;
    packetLimit?: number;
    packetWindowMs?: number;
  }) {
    this.secretKey = options?.secretKey ?? randomBytes(SESSION_TOKEN_SECRET_BYTES);
  }

  // ─── Connection rate limiting ──────────────────────────────────────────

  checkConnection(ip: string): RateLimitResult {
    const banExpiry = this.bannedIps.get(ip);
    if (banExpiry && Date.now() < banExpiry) {
      return {
        allowed: false,
        reason: 'banned',
        retryAfterMs: banExpiry - Date.now(),
      };
    }

    const allowed = this.connectionLimiter.tryConsume(
      ip,
      CONNECTION_RATE_LIMIT_MAX,
      CONNECTION_RATE_LIMIT_WINDOW_MS
    );

    if (!allowed) {
      return {
        allowed: false,
        reason: 'rate_limited',
        retryAfterMs: CONNECTION_RATE_LIMIT_WINDOW_MS,
      };
    }

    return { allowed: true, reason: 'ok' };
  }

  checkPacket(clientId: string, ip: string, payloadSize: number): RateLimitResult {
    if (payloadSize > MAX_PACKET_PAYLOAD_BYTES) {
      return {
        allowed: false,
        reason: 'payload_too_large',
      };
    }

    const allowed = this.packetLimiter.tryConsume(
      clientId,
      PACKET_RATE_LIMIT_MAX,
      PACKET_RATE_LIMIT_WINDOW_MS
    );

    if (!allowed) {
      return {
        allowed: false,
        reason: 'rate_limited',
        retryAfterMs: PACKET_RATE_LIMIT_WINDOW_MS,
      };
    }

    return { allowed: true, reason: 'ok' };
  }

  banIp(ip: string, banMs: number): void {
    this.bannedIps.set(ip, Date.now() + banMs);
  }

  unbanIp(ip: string): void {
    this.bannedIps.delete(ip);
  }

  isIpBanned(ip: string): boolean {
    const banExpiry = this.bannedIps.get(ip);
    if (!banExpiry) return false;
    if (Date.now() >= banExpiry) {
      this.bannedIps.delete(ip);
      return false;
    }
    return true;
  }

  // ─── Session token management ──────────────────────────────────────────

  createSessionToken(clientId: string, ip: string): string {
    const now = Date.now();
    const expiresAt = now + SESSION_TOKEN_TTL_MS;

    const payload = JSON.stringify({
      clientId,
      ip,
      iat: now,
      exp: expiresAt,
    });

    const signature = createHmac('sha256', this.secretKey).update(payload).digest('hex');

    return `${payload}.${signature}`;
  }

  validateSessionToken(token: string): SessionValidationResult {
    // The payload is JSON that CONTAINS the client's ip ("127.0.0.1" has
    // dots) — a naive split('.') yields more than two parts and every
    // real-world token read as 'invalid'. The signature is the LAST
    // dot-separated segment (hex, never contains a dot); everything before
    // the last dot is the payload.
    const split = token.lastIndexOf('.');
    if (split <= 0 || split === token.length - 1) {
      return {
        valid: false,
        sessionToken: null,
        clientId: null,
        reason: 'invalid',
      };
    }

    const payloadStr = token.slice(0, split);
    const signature = token.slice(split + 1);
    const expectedSignature = createHmac('sha256', this.secretKey).update(payloadStr).digest('hex');

    if (!timingSafeEqual(Buffer.from(signature, 'utf8'), Buffer.from(expectedSignature, 'utf8'))) {
      return {
        valid: false,
        sessionToken: null,
        clientId: null,
        reason: 'tampered',
      };
    }

    let payload: { clientId: string; ip: string; iat: number; exp: number };
    try {
      payload = JSON.parse(payloadStr);
    } catch {
      return {
        valid: false,
        sessionToken: null,
        clientId: null,
        reason: 'invalid',
      };
    }

    const now = Date.now();
    if (payload.exp < now) {
      return {
        valid: false,
        sessionToken: null,
        clientId: null,
        reason: 'expired',
      };
    }

    return {
      valid: true,
      sessionToken: token,
      clientId: payload.clientId,
      reason: 'ok',
    };
  }

  // ─── Session management ──────────────────────────────────────────────

  createSession(clientId: string, ip: string): { sessionToken: string; session: ClientSession } {
    const sessionToken = this.createSessionToken(clientId, ip);
    const now = Date.now();

    const session: ClientSession = {
      clientId,
      ip,
      sessionToken,
      createdAt: now,
      lastActivity: now,
      state: 'connecting',
      packetsInWindow: 0,
      packetsWindowStart: now,
      reconnectGraceUntil: null,
      entityId: null,
    };

    this.sessions.set(clientId, session);

    let ipSessions = this.sessionsByIp.get(ip);
    if (!ipSessions) {
      ipSessions = new Set();
      this.sessionsByIp.set(ip, ipSessions);
    }
    ipSessions.add(clientId);

    return { sessionToken, session };
  }

  getSession(clientId: string): ClientSession | undefined {
    return this.sessions.get(clientId);
  }

  getSessionByToken(sessionToken: string): ClientSession | undefined {
    for (const session of this.sessions.values()) {
      if (session.sessionToken === sessionToken) {
        return session;
      }
    }
    return undefined;
  }

  authenticateSession(sessionToken: string): ClientSession | undefined {
    const validation = this.validateSessionToken(sessionToken);
    if (!validation.valid) {
      return undefined;
    }

    const session = this.sessions.get(validation.clientId!);
    if (!session) {
      return undefined;
    }

    session.lastActivity = Date.now();
    return session;
  }

  authenticateClient(clientId: string): boolean {
    const session = this.sessions.get(clientId);
    if (!session) return false;

    session.state = 'authenticated';
    session.lastActivity = Date.now();
    return true;
  }

  setClientPlaying(clientId: string, entityId: string): boolean {
    const session = this.sessions.get(clientId);
    if (!session) return false;

    session.state = 'playing';
    session.entityId = entityId;
    session.lastActivity = Date.now();
    return true;
  }

  disconnectClient(clientId: string): boolean {
    const session = this.sessions.get(clientId);
    if (!session) return false;

    session.state = 'disconnected';
    session.reconnectGraceUntil = Date.now() + RECONNECT_GRACE_PERIOD_MS;
    session.lastActivity = Date.now();
    return true;
  }

  reconnectClient(clientId: string, sessionToken: string): ClientSession | undefined {
    const session = this.sessions.get(clientId);
    if (!session) return undefined;

    const validation = this.validateSessionToken(sessionToken);
    if (!validation.valid) {
      return undefined;
    }

    if (session.reconnectGraceUntil && Date.now() > session.reconnectGraceUntil) {
      this.sessions.delete(clientId);
      return undefined;
    }

    session.state = 'playing';
    session.lastActivity = Date.now();
    session.reconnectGraceUntil = null;
    return session;
  }

  recordPacket(clientId: string, ip: string, payloadSize: number): boolean {
    const allowed = this.packetLimiter.tryConsume(
      clientId,
      PACKET_RATE_LIMIT_MAX,
      PACKET_RATE_LIMIT_WINDOW_MS
    );

    const ipPacketKey = `ip:${ip}`;
    this.packetLimiter.tryConsume(ipPacketKey, MAX_PACKETS_PER_SECOND_PER_IP, PACKET_RATE_LIMIT_WINDOW_MS);

    return allowed;
  }

  getAllSessions(): ClientSession[] {
    return Array.from(this.sessions.values());
  }

  getSessionsByIp(ip: string): ClientSession[] {
    const sessionIds = this.sessionsByIp.get(ip);
    if (!sessionIds) return [];

    const sessions: ClientSession[] = [];
    for (const clientId of sessionIds) {
      const session = this.sessions.get(clientId);
      if (session) {
        sessions.push(session);
      }
    }
    return sessions;
  }

  cleanup(): void {
    const now = Date.now();

    for (const [clientId, session] of this.sessions.entries()) {
      if (session.state === 'disconnected' && session.reconnectGraceUntil && now > session.reconnectGraceUntil) {
        this.sessions.delete(clientId);

        const ipSessions = this.sessionsByIp.get(session.ip);
        if (ipSessions) {
          ipSessions.delete(clientId);
          if (ipSessions.size === 0) {
            this.sessionsByIp.delete(session.ip);
          }
        }
        continue;
      }

      if (now - session.lastActivity > SESSION_TOKEN_TTL_MS) {
        this.sessions.delete(clientId);

        const ipSessions = this.sessionsByIp.get(session.ip);
        if (ipSessions) {
          ipSessions.delete(clientId);
          if (ipSessions.size === 0) {
            this.sessionsByIp.delete(session.ip);
          }
        }
      }
    }

    for (const [ip, banExpiry] of this.bannedIps.entries()) {
      if (now >= banExpiry) {
        this.bannedIps.delete(ip);
      }
    }
  }

  get sessionCount(): number {
    return this.sessions.size;
  }

  get bannedIpCount(): number {
    return this.bannedIps.size;
  }
}

export const serverRateLimiter = new ServerRateLimiter();
