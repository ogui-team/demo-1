// File: test/server/PlayerIdAuthority.test.ts
//
// THE PLAYER ID IS A FILENAME, SO IT IS NOT THE CLIENT'S TO CHOOSE
// ================================================================
// `InventoryManager.inventoryPath` is `` `${safeName(playerId)}_inventory.json` `` and the
// scoreboard is keyed on the same string. `resolvePlayerIdForConnection` used to return the
// raw `msg.playerId` from the browser for guests, unvalidated — so a guest could send the
// id of a signed-in player and be handed that player's save file, read and writable.
//
// THE FOURTH PARAMETER IS GONE, AND THESE CASES WERE VACUOUS AFTERWARDS
// --------------------------------------------------------------------
// The fix stopped trusting `msg.playerId` but kept it in the signature — "retained so the
// change is visible in the diff". Every case below passed a fourth argument, and when the
// parameter was finally removed the assertions kept passing for the WRONG reason: vitest does
// not type-check, the extra argument was silently discarded, and a test titled "ignores a
// client-supplied id" was asserting that a function which cannot see one ignores it.
//
// A green test that proves nothing is worse than no test, because it occupies the slot where
// the real regression test belongs. So these are rewritten against what is now actually
// load-bearing: the identity in the handshake wins, and the parameter that made spoofing
// expressible is not in the signature at all.

import { describe, expect, it } from 'vitest'
import { resolvePlayerIdForConnection } from '../../server/src/auth/player-id'
import type { RequestAuthContext } from '../../server/src/auth/types'

function context(userId: string, isGuest: boolean): RequestAuthContext {
  return {
    authState: 'anonymous',
    sessionId: null,
    identitySnapshot: {
      userId,
      isGuest,
      permissions: ['play'],
      provider: isGuest ? 'guest' : 'google',
      sessionId: null,
    },
    gameApiJwt: null,
  } as unknown as RequestAuthContext
}

describe('resolvePlayerIdForConnection', () => {
  it('takes three arguments, so a client-supplied id cannot even be expressed', () => {
    // The regression lock, as an identity assertion rather than a behavioural one. The
    // spoofing cases below are now structural — there is no parameter to fill — so this is the
    // thing that fails if somebody re-adds it. `Function.length` counts parameters before the
    // first with a default; all three here are required, so it is exactly the arity.
    expect(resolvePlayerIdForConnection.length).toBe(3)
  })

  it('uses the authenticated user id', () => {
    expect(resolvePlayerIdForConnection(context('usr_9f2c4a1b8e', false), 'room_alpha', 'conn_1'))
      .toBe('usr_9f2c4a1b8e')
  })

  it('returns the server-derived GUEST fingerprint, which is a filename', () => {
    // The vulnerability's consequence. A guest gets the fingerprint `buildGuestSnapshot`
    // computed from its IP and user agent, and only that — because the id is an inventory path.
    const resolved = resolvePlayerIdForConnection(context('guest_k3n8x2m1p9q', true), 'room_alpha', 'conn_1')
    expect(resolved).toBe('guest_k3n8x2m1p9q')
  })

  it('gives every guest from the same fingerprint the same id, so their inventory survives', () => {
    // Two guests behind one NAT sharing an id is a documented limit of guest access. A client
    // CHOOSING its id was not, and is now not expressible — the fingerprint in the context is
    // the only input.
    const guest = context('guest_aaaa', true)
    expect(resolvePlayerIdForConnection(guest, 'room', 'conn_1'))
      .toBe(resolvePlayerIdForConnection(guest, 'room', 'conn_2'))
    expect(resolvePlayerIdForConnection(guest, 'room', 'conn_1')).toBe('guest_aaaa')
  })

  it('is stable for a guest across reconnects', () => {
    // The reason this is not "mint a random id per connection": a demo with friends must not
    // have everyone's save vanish on a reconnect.
    const guest = context('guest_stable99', true)
    const first = resolvePlayerIdForConnection(guest, 'room', 'conn_1')
    const second = resolvePlayerIdForConnection(guest, 'room', 'conn_2')
    expect(first).toBe(second)
  })

  it('gives guests and signed-in players disjoint id spaces', () => {
    // The prefixes make the namespaces disjoint by construction, so no guest id can ever equal
    // a server-minted account id even if the fingerprints collide — which is also what keeps a
    // guest from claiming an inventory filename.
    expect(resolvePlayerIdForConnection(context('guest_x', true), 'room', 'conn_1').startsWith('guest_')).toBe(true)
    expect(resolvePlayerIdForConnection(context('usr_x', false), 'room', 'conn_1').startsWith('usr_')).toBe(true)
  })

  it('falls back to a DERIVED id, not the caller, when the context has no userId', () => {
    // A malformed handshake must not become a hole. The answer is still server-derived from the
    // connection, and it is logged — which means this shape indicates a broken handshake rather
    // than a guest.
    const warn = console.warn
    console.warn = () => {}
    try {
      const resolved = resolvePlayerIdForConnection(
        { identitySnapshot: {} } as unknown as RequestAuthContext,
        'room_alpha',
        'conn_9',
      )
      expect(resolved.startsWith('p_')).toBe(true)
    } finally {
      console.warn = warn
    }
  })
})
