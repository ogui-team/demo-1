// File: test/server/sessionIdentity.test.ts
//
// THE SESSION ID IS NOT THE ACCOUNT ID, AND THE SHAPE IS THE WHOLE GUARANTEE
// =========================================================================
// NET-001's fix is a one-line decision — `mintSessionPlayerId` — plus the
// discipline of never parsing the result anywhere else. These cases pin the
// decision and its inverse, because a collision id that cannot be recognised
// is a collision id that cannot be checked for:
//
//   · when the account id is free, the session id IS the account id, so every
//     existing single-connection flow is byte-identical on the wire;
//   · when it is taken, the suffix makes the id unique per connection while
//     keeping the account prefix readable in rosters and kill feeds;
//   · the parse-back is exact, so `hasConnectedAccount` can ask "is THIS
//     ACCOUNT seated" even when the seated player sits under a derived id —
//     without it, a third socket would compare against the plain account id
//     and collide with the first one all over again.

import { describe, expect, it } from 'vitest'
import {
  SESSION_ID_SEPARATOR,
  accountIdOfSessionPlayerId,
  isDerivedSessionPlayerId,
  mintSessionPlayerId,
} from '../../server/src/session/sessionIdentity'

describe('mintSessionPlayerId', () => {
  it('is the account id when the account is free', () => {
    // The normal case, unchanged on purpose: one connection per account is
    // every flow that ever worked, and renaming those entities would be a
    // wire change for everybody to fix a case that only exists on collision.
    expect(mintSessionPlayerId('guest_k3n8x2m1p9q', 'conn_1_abc', false)).toBe('guest_k3n8x2m1p9q')
    expect(mintSessionPlayerId('usr_9f2c4a1b8e', 'conn_2_def', false)).toBe('usr_9f2c4a1b8e')
  })

  it('derives a connection-scoped id when the account is already seated', () => {
    // Two tabs of one profile, two browsers behind one fingerprint, one
    // account signed in twice — all of them get their OWN entity, and the
    // suffix is the per-socket connectionId, which is immutable for the
    // socket's life.
    const first = mintSessionPlayerId('guest_x', 'conn_1_abc', false)
    const second = mintSessionPlayerId('guest_x', 'conn_2_def', true)
    expect(first).toBe('guest_x')
    expect(second).toBe(`guest_x${SESSION_ID_SEPARATOR}conn_2_def`)
    expect(second).not.toBe(first)
  })

  it('gives every connection its own id, so three sockets are three players', () => {
    // The invariant the reproduction actually measures: N connections holding
    // one account id produce N distinct session ids, never N-1.
    const ids = new Set([
      mintSessionPlayerId('guest_x', 'conn_1', false),
      mintSessionPlayerId('guest_x', 'conn_2', true),
      mintSessionPlayerId('guest_x', 'conn_3', true),
    ])
    expect(ids.size).toBe(3)
  })
})

describe('accountIdOfSessionPlayerId', () => {
  it('round-trips a free id unchanged', () => {
    expect(accountIdOfSessionPlayerId('usr_9f2c4a1b8e')).toBe('usr_9f2c4a1b8e')
  })

  it('recovers the account from a derived id', () => {
    // This is what `GameSession.hasConnectedAccount` reads. Without it, the
    // third connection of one account would ask "is guest_x seated", find
    // `guest_x#conn_2`, compare ids, answer no — and take the plain id,
    // colliding with the first connection.
    const derived = mintSessionPlayerId('guest_x', 'conn_2_def', true)
    expect(accountIdOfSessionPlayerId(derived)).toBe('guest_x')
  })

  it('cannot be fooled by an account id that contains the separator', () => {
    // The separator is outside the alphabet every account id is minted from
    // (base64url fingerprints, `usr_`/`guest_` prefixes, the deterministic
    // fallback), but a HAND-BUILT id in a test or a future generator is not
    // bound by that — so the parse takes the FIRST separator only, and the
    // prefix before it is the account claim.
    expect(accountIdOfSessionPlayerId('weird#id#conn_9')).toBe('weird')
    expect(isDerivedSessionPlayerId('weird#id#conn_9')).toBe(true)
  })
})

describe('isDerivedSessionPlayerId', () => {
  it('distinguishes a collision id from a plain account id', () => {
    expect(isDerivedSessionPlayerId('guest_x')).toBe(false)
    expect(isDerivedSessionPlayerId('guest_x#conn_1')).toBe(true)
  })
})
