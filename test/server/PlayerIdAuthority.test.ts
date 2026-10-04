// File: test/server/PlayerIdAuthority.test.ts
//
// THE PLAYER ID IS A FILENAME, SO IT IS NOT THE CLIENT'S TO CHOOSE
// ================================================================
// `InventoryManager.inventoryPath` is `` `${safeName(playerId)}_inventory.json` `` and the
// scoreboard is keyed on the same string. `resolvePlayerIdForConnection` used to return the
// raw `msg.playerId` from the browser for guests, unvalidated — so a guest could send the
// id of a signed-in player and be handed that player's save file, read and writable.
//
// These cases pin the closed behaviour. The authenticated case was already correct and is
// pinned here too, because the interesting failure mode of a fix like this is a regression
// in the arm that used to work.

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
  it('uses the authenticated user id, ignoring whatever the client asked for', () => {
    const resolved = resolvePlayerIdForConnection(
      context('usr_9f2c4a1b8e', false),
      'room_alpha',
      'conn_1',
      'player_totally_different',
    )
    expect(resolved).toBe('usr_9f2c4a1b8e')
  })

  it('ignores a client-supplied id for a GUEST', () => {
    // The vulnerability. A guest claiming a real user's id must not receive it, because
    // that id is a save-file path.
    const resolved = resolvePlayerIdForConnection(
      context('guest_k3n8x2m1p9q', true),
      'room_alpha',
      'conn_1',
      'usr_9f2c4a1b8e',
    )
    expect(resolved).not.toBe('usr_9f2c4a1b8e')
    expect(resolved).toBe('guest_k3n8x2m1p9q')
  })

  it('cannot be pushed into another guest namespace collision by a chosen string', () => {
    // Whatever the client sends, the result is the server's guest fingerprint. Two guests
    // behind one NAT sharing an id is a documented limit of guest access; a client
    // CHOOSING its id is not.
    const first = resolvePlayerIdForConnection(
      context('guest_aaaa', true), 'room', 'conn_1', 'guest_bbbb')
    const second = resolvePlayerIdForConnection(
      context('guest_aaaa', true), 'room', 'conn_1', 'guest_cccc')
    expect(first).toBe(second)
    expect(first).toBe('guest_aaaa')
  })

  it('is stable for a guest across reconnects, so their inventory survives', () => {
    // The reason this is not simply "mint a random id per connection": a demo with friends
    // must not have everyone's save vanish on a reconnect.
    const guest = context('guest_stable99', true)
    const first = resolvePlayerIdForConnection(guest, 'room', 'conn_1', 'whatever')
    const second = resolvePlayerIdForConnection(guest, 'room', 'conn_2', 'something-else')
    expect(first).toBe(second)
  })

  it('gives guests and signed-in players disjoint id spaces', () => {
    // The prefixes make the namespaces disjoint by construction, so no guest id can ever
    // equal a server-minted account id even if the fingerprints collide.
    const guest = resolvePlayerIdForConnection(context('guest_x', true), 'room', 'conn_1')
    const user = resolvePlayerIdForConnection(context('usr_x', false), 'room', 'conn_1')
    expect(guest.startsWith('guest_')).toBe(true)
    expect(user.startsWith('usr_')).toBe(true)
  })

  it('falls back to a derived id, never to the caller, when the context has no userId', () => {
    // A malformed handshake must not become a hole. The answer is still server-derived.
    const warn = console.warn
    console.warn = () => {}
    try {
      const resolved = resolvePlayerIdForConnection(
        { identitySnapshot: {} } as unknown as RequestAuthContext,
        'room_alpha',
        'conn_9',
        'usr_somebody_elses_id',
      )
      expect(resolved).not.toBe('usr_somebody_elses_id')
      expect(resolved.startsWith('p_')).toBe(true)
    } finally {
      console.warn = warn
    }
  })

  it('is unchanged when no client id is supplied at all', () => {
    // The pre-existing authenticated behaviour, which the existing IdentityPropagation
    // test covers. Asserted here so the two files cannot drift.
    const ctx = context('usr_abc123', false)
    expect(resolvePlayerIdForConnection(ctx, 'room', 'conn_1')).toBe('usr_abc123')
  })
})