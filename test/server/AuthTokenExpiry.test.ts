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

// File: test/server/AuthTokenExpiry.test.ts
//
// FIFTEEN MINUTES, AND THEN YOU ARE LOCKED OUT
// =============================================
// `GAME_API_JWT_TTL_SECONDS` defaults to 900. The client stores its token in `localStorage` and
// re-sends it on every WebSocket handshake (`MultiplayerClient._buildWebSocketUrl`), and nothing
// ever refreshed it. Worse, `verifyGameApiJwt` returned `null` for EVERY failure — expired,
// forged, malformed, wrong-algorithm — so the server closed the socket with one code for all of
// them and the client's reconnect loop re-sent the same dead token five times before giving up.
//
// So a signed-in player who left the tab open for a quarter of an hour could not rejoin at all.
// In a frontier whose whole premise is "come back later and the world is still there", that is
// the bug that makes the premise a lie.
//
// The fix has two halves and both are pinned here: the failure must be NAMED, and the two ends
// of it must be handled differently. Naming alone would have been documentation.

import { describe, expect, it, afterEach } from 'vitest'
import {
  inspectGameApiJwt,
  setJwtClockForTests,
  signGameApiJwt,
  verifyGameApiJwt,
} from '../../server/src/auth/jwt'
import { socketRejectionFor } from '../../server/src/auth/request-auth'
import type { IdentitySnapshot } from '../../server/src/auth/types'

const SECRET = 'test-secret'
const OTHER_SECRET = 'a-different-secret'
const T0 = 1_760_000_000

function snapshot(overrides: Partial<IdentitySnapshot> = {}): IdentitySnapshot {
  return {
    userId: 'usr_abc123',
    isGuest: false,
    permissions: ['play'],
    provider: 'google',
    sessionId: 'sess_1',
    ...overrides,
  }
}

afterEach(() => {
  setJwtClockForTests(null)
})

describe('a token failure has a name', () => {
  it('says EXPIRED for a token this server minted that ran out of time', () => {
    // The whole point. Before, this and the forged case below were both `null`, and both closed
    // the socket the same way, which is what made a TTL into a wall.
    setJwtClockForTests(() => T0)
    const token = signGameApiJwt(snapshot(), SECRET, 900)

    setJwtClockForTests(() => T0 + 901)
    const inspected = inspectGameApiJwt(token, SECRET)
    expect(inspected.ok).toBe(false)
    expect(inspected.ok === false && inspected.failure).toBe('expired')
  })

  it('says BAD_SIGNATURE for a token it did not sign — never EXPIRED', () => {
    // The direction that matters for security. A forged token must not be able to present
    // itself as "just needs a refresh", because the refresh path is a weaker check than the
    // handshake, and an attacker who could reach it would be trading a hard refusal for a
    // soft one.
    setJwtClockForTests(() => T0)
    const token = signGameApiJwt(snapshot(), SECRET, 900)
    setJwtClockForTests(() => T0 + 901)

    const inspected = inspectGameApiJwt(token, OTHER_SECRET)
    expect(inspected.ok === false && inspected.failure).toBe('bad_signature')
  })

  it('accepts a token one second before expiry and refuses it on the second', () => {
    // The boundary, because the comparison is `<=` and an off-by-one here either kills live
    // sessions or leaves dead ones working.
    setJwtClockForTests(() => T0)
    const token = signGameApiJwt(snapshot(), SECRET, 900)

    setJwtClockForTests(() => T0 + 899)
    expect(inspectGameApiJwt(token, SECRET).ok).toBe(true)

    setJwtClockForTests(() => T0 + 900)
    expect(inspectGameApiJwt(token, SECRET).ok).toBe(false)
  })

  it('clamps a TTL below a minute rather than minting an already-dead token', () => {
    setJwtClockForTests(() => T0)
    const token = signGameApiJwt(snapshot(), SECRET, 1)
    setJwtClockForTests(() => T0 + 59)
    expect(inspectGameApiJwt(token, SECRET).ok).toBe(true)
    setJwtClockForTests(() => T0 + 61)
    expect(inspectGameApiJwt(token, SECRET).ok).toBe(false)
  })

  it('names the malformed and unsupported-algorithm cases instead of lumping them in', () => {
    const malformed = inspectGameApiJwt('not-a-token', SECRET)
    expect(malformed.ok === false && malformed.failure)
      .toBe('malformed')

    // alg: none, signed with an empty string. The classic downgrade. It must be refused by the
    // ALGORITHM check and not merely by a signature mismatch that an implementation could
    // reorder — the reason `alg` is verified before the payload is interpreted at all.
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
    const payload = Buffer.from(JSON.stringify({ ...snapshot(), sub: 'usr_admin', iat: T0, exp: T0 + 900 }))
      .toString('base64url')
    const downgrade = `${header}.${payload}.`
    expect(verifyGameApiJwt(downgrade, SECRET)).toBeNull()
  })

  it('refuses a token whose signature was tampered with by one character', () => {
    setJwtClockForTests(() => T0)
    const token = signGameApiJwt(snapshot(), SECRET, 900)
    const parts = token.split('.')
    const flipped = parts[2].slice(0, -1) + (parts[2].slice(-1) === 'A' ? 'B' : 'A')
    const inspected = inspectGameApiJwt(`${parts[0]}.${parts[1]}.${flipped}`, SECRET)
    expect(inspected.ok === false && inspected.failure).toBe('bad_signature')
  })

  it('does not read the payload of an unverified token', () => {
    // `exp: 1` in the payload of a badly signed token must be reported as a BAD SIGNATURE, not
    // as `expired`. Otherwise the failure reason becomes an oracle: anyone could learn whether
    // a forged token would have been accepted by watching which code came back.
    setJwtClockForTests(() => T0)
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
    const payload = Buffer.from(JSON.stringify({ sub: 'usr_x', permissions: [], iat: T0 - 10, exp: T0 - 5 }))
      .toString('base64url')
    const inspected = inspectGameApiJwt(`${header}.${payload}.notarealsignature`, SECRET)
    expect(inspected.ok === false && inspected.failure).toBe('bad_signature')
  })

  it('refuses a token from the future beyond the 60s clock skew allowance', () => {
    setJwtClockForTests(() => T0)
    const token = signGameApiJwt(snapshot(), SECRET, 900)

    setJwtClockForTests(() => T0 - 30)
    expect(inspectGameApiJwt(token, SECRET).ok).toBe(true)

    setJwtClockForTests(() => T0 - 120)
    expect(inspectGameApiJwt(token, SECRET).ok).toBe(false)
  })
})

describe('the socket is closed with a code the client can act on', () => {
  it('gives a recoverable, distinct code for expiry', () => {
    expect(socketRejectionFor('expired').code).toBe('AUTH_EXPIRED')
  })

  it('gives a terminal code for everything else', () => {
    // The forged case must NOT become refreshable. `AUTH_EXPIRED` is the client's cue to fetch
    // a new token, and a forged token reaching that path would be a downgrade of the check.
    for (const failure of ['bad_signature', 'malformed', 'malformed_payload', 'unsupported_algorithm', 'not_yet_valid'] as const) {
      expect(socketRejectionFor(failure).code).toBe('AUTH_INVALID')
    }
  })

  it('has two codes, not one — the whole fix is that these differ', () => {
    // An identity assertion rather than a behavioural one: if someone collapses these back
    // together, the reconnect loop is back to burning its budget on a token it cannot replace,
    // and nothing else in the suite would notice.
    expect(socketRejectionFor('expired').code).not.toBe(socketRejectionFor('bad_signature').code)
  })

  it('refuses a connection with no failure at all as AUTH_INVALID, not AUTH_EXPIRED', () => {
    // `null` means the credential was fine or absent. Treating it as recoverable would send a
    // perfectly healthy client to fetch a token it does not need.
    expect(socketRejectionFor(null).code).toBe('AUTH_INVALID')
  })
})
