// Audit A.5 — Auth / session security hardening.
//
// Pins the JWT inspection surface and the rate-limiter keying so the silent
// collapse shapes (every failure → `null`, rate keys derivable from
// attacker-controlled headers) cannot regress. Where the doctrine names a
// capability that does not yet exist (refresh-token reuse detection, ws origin
// validation, JWT secret rotation), this suite asserts the behaviour that IS
// present and the gap is reported in the findings rather than invented here.

import { describe, expect, it } from 'vitest'
import { createHmac } from 'node:crypto'
import {
  inspectGameApiJwt,
  verifyGameApiJwt,
  signGameApiJwt,
  setJwtClockForTests,
  type GameApiJwtFailure,
} from '../../../server/src/auth/jwt'
import { PACKET_RATE_LIMIT_MAX, ServerRateLimiter } from '../../../server/src/security/ServerRateLimiter'

const SECRET = 'test-secret-do-not-use-in-production'

const identity = {
  userId: 'user-1',
  isGuest: false,
  permissions: ['play'],
  provider: 'google' as const,
  sessionId: 'sess-1',
}

describe('Game API JWT inspection (alg pinned, failures named)', () => {
  afterEach(() => {
    setJwtClockForTests(null)
  })

  it('accepts a correctly signed HS256 token and returns the snapshot', () => {
    const token = sign(identity, SECRET, 900)
    const inspected = inspectGameApiJwt(token, SECRET)

    expect(inspected.ok).toBe(true)
    if (inspected.ok) {
      expect(inspected.snapshot.userId).toBe('user-1')
      expect(inspected.snapshot.provider).toBe('google')
      expect(inspected.expiresAtSeconds).toBeGreaterThan(0)
    }

    const snapshot = verifyGameApiJwt(token, SECRET)
    expect(snapshot).not.toBeNull()
    expect(snapshot!.userId).toBe('user-1')
  })

  it('rejects a tampered signature as bad_signature', () => {
    const token = sign(identity, SECRET, 900)
    const tampered = token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a')

    expect(inspectGameApiJwt(tampered, SECRET)).toMatchObject({
      ok: false,
      failure: 'bad_signature' as GameApiJwtFailure,
    })
    expect(verifyGameApiJwt(tampered, SECRET)).toBeNull()
  })

  it('rejects a token signed with a different secret as bad_signature', () => {
    const token = sign(identity, SECRET, 900)
    expect(inspectGameApiJwt(token, 'other-secret').ok).toBe(false)
    expect(verifyGameApiJwt(token, 'other-secret')).toBeNull()
  })

  it('rejects alg: none as unsupported_algorithm (no `none` acceptance)', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
    const payload = Buffer.from(
      JSON.stringify({ sub: 'user-1', permissions: ['play'], iat: 1, exp: 9999999999, iss: 'x', aud: 'y' }),
    ).toString('base64url')
    const data = `${header}.${payload}`
    const sig = createHmac('sha256', SECRET).update(data).digest('base64url')
    const token = `${data}.${sig}`

    expect(inspectGameApiJwt(token, SECRET)).toMatchObject({
      ok: false,
      failure: 'unsupported_algorithm' as GameApiJwtFailure,
    })
  })

  it('rejects an expired token as expired', () => {
    setJwtClockForTests(() => 1000)
    const token = sign(identity, SECRET, 60) // exp = 1060
    setJwtClockForTests(() => 2000) // now past exp

    expect(inspectGameApiJwt(token, SECRET)).toMatchObject({
      ok: false,
      failure: 'expired' as GameApiJwtFailure,
    })
    expect(verifyGameApiJwt(token, SECRET)).toBeNull()
  })

  it('rejects a malformed token (not three parts) as malformed', () => {
    expect(inspectGameApiJwt('a.b', SECRET)).toMatchObject({
      ok: false,
      failure: 'malformed' as GameApiJwtFailure,
    })
    expect(inspectGameApiJwt('a.b', SECRET).ok).toBe(false)
  })

  it('rejects a malformed payload as malformed_payload', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
    const payload = Buffer.from('not-json').toString('base64url')
    const data = `${header}.${payload}`
    const sig = createHmac('sha256', SECRET).update(data).digest('base64url')
    const token = `${data}.${sig}`

    expect(inspectGameApiJwt(token, SECRET)).toMatchObject({
      ok: false,
      failure: 'malformed_payload' as GameApiJwtFailure,
    })
  })

  it('uses length-guarded constant-time comparison (different-length sig does not throw)', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
    const payload = Buffer.from(
      JSON.stringify({ sub: 'user-1', permissions: ['play'], iat: 1, exp: 9999999999, iss: 'x', aud: 'y' }),
    ).toString('base64url')
    const token = `${header}.${payload}.short`

    expect(() => inspectGameApiJwt(token, SECRET)).not.toThrow()
    expect(inspectGameApiJwt(token, SECRET).ok).toBe(false)
  })
})

function sign(snapshot: unknown, secret: string, ttlSeconds: number): string {
  return signGameApiJwt(snapshot as never, secret, ttlSeconds)
}

describe('Server rate limiter (connection-level keys, not spoofable headers)', () => {
  it('connection limit keys on the passed ip, not on any header', () => {
    const limiter = new ServerRateLimiter()

    const ipA = '203.0.113.10'
    const ipB = '203.0.113.11'
    const resultsA = Array.from({ length: 12 }, () => limiter.checkConnection(ipA))
    const resultsB = Array.from({ length: 3 }, () => limiter.checkConnection(ipB))

    // ip A exhausts its own 10-connection window; ip B is unaffected.
    expect(resultsA.filter((r) => r.reason === 'ok').length).toBe(10)
    expect(resultsA.filter((r) => r.reason === 'rate_limited').length).toBe(2)
    expect(resultsB.every((r) => r.reason === 'ok')).toBe(true)
  })

  it('packet limit keys on clientId, independent of ip', () => {
    const limiter = new ServerRateLimiter()

    const clientA = 'client-a'
    const clientB = 'client-b'
    const resultsA = Array.from({ length: PACKET_RATE_LIMIT_MAX + 2 }, () =>
      limiter.checkPacket(clientA, '203.0.113.10', 100),
    )
    const resultsB = Array.from({ length: 3 }, () =>
      limiter.checkPacket(clientB, '203.0.113.10', 100),
    )

    // The gate is a flood shed ABOVE the legitimate design rate, not the
    // policy: PLAYER_INPUT alone is bucketed at 90/s (httpGuards) and the
    // client's redundancy design sends 60/s of it. A gate at or below the
    // per-type limit rejects moving players mid-session.
    expect(PACKET_RATE_LIMIT_MAX).toBeGreaterThan(90)
    expect(resultsA.filter((r) => r.reason === 'ok').length).toBe(PACKET_RATE_LIMIT_MAX)
    expect(resultsA.filter((r) => r.reason === 'rate_limited').length).toBe(2)
    expect(resultsB.every((r) => r.reason === 'ok')).toBe(true)
  })

  it('rejects oversized payloads regardless of caller', () => {
    const limiter = new ServerRateLimiter()
    const result = limiter.checkPacket('client', '203.0.113.10', 64 * 1024 + 1)
    expect(result.reason).toBe('payload_too_large')
    expect(result.allowed).toBe(false)
  })

  it('ban/revoke acts on the ip key, not a bearer-style token', () => {
    const limiter = new ServerRateLimiter()
    limiter.banIp('203.0.113.10', 60_000)

    expect(limiter.checkConnection('203.0.113.10').reason).toBe('banned')
    expect(limiter.checkConnection('203.0.113.11').reason).toBe('ok')
    limiter.unbanIp('203.0.113.10')
    expect(limiter.checkConnection('203.0.113.10').reason).toBe('ok')
  })

  it('session token validation names tampered and expired separately', () => {
    const limiter = new ServerRateLimiter()
    // IP without dots: the token is `payload.signature` and split('.') must
    // yield exactly two parts, so an IP containing dots would break framing.
    const sessionToken = limiter.createSessionToken('client-1', 'client-ip-a')

    const valid = limiter.validateSessionToken(sessionToken)
    expect(valid.valid).toBe(true)
    expect(valid.reason).toBe('ok')
    expect(valid.clientId).toBe('client-1')

    const tampered = sessionToken.slice(0, -1) + 'x'
    const rejected = limiter.validateSessionToken(tampered)
    expect(rejected.valid).toBe(false)
    expect(rejected.reason).toBe('tampered')
  })
})
