import { describe, expect, it, vi } from 'vitest'
import { PartyClient } from '../../../../client/src/3-network/network/PartyClient'
import type { PartyInviteState, PartyState } from '@shared/contracts'

function state(partyId = 'party_1'): PartyState {
  return {
    partyId,
    leaderId: 'p1',
    maxSize: 5,
    members: [
      { playerId: 'p1', name: 'Alice', accountId: 'a1', characterId: null, isLeader: true, joinedAtMs: 1 },
      { playerId: 'p2', name: 'Bob', accountId: 'a2', characterId: null, isLeader: false, joinedAtMs: 2 },
    ],
  }
}

function harness() {
  const send = vi.fn()
  const stateListeners = new Set<(party: PartyState | null) => void>()
  const inviteListeners = new Set<(invite: PartyInviteState) => void>()
  const eventListeners = new Set<(message: string) => void>()
  const errorListeners = new Set<(reason: string, message: string) => void>()

  const client = new PartyClient({
    send,
    subscribeState: (cb) => {
      stateListeners.add(cb)
      return () => stateListeners.delete(cb)
    },
    subscribeInvite: (cb) => {
      inviteListeners.add(cb)
      return () => inviteListeners.delete(cb)
    },
    subscribeEvent: (cb) => {
      eventListeners.add(cb)
      return () => eventListeners.delete(cb)
    },
    subscribeError: (cb) => {
      errorListeners.add(cb)
      return () => errorListeners.delete(cb)
    },
  })

  return {
    client,
    send,
    emitState: (party: PartyState | null) => stateListeners.forEach((cb) => cb(party)),
    emitInvite: (invite: PartyInviteState) => inviteListeners.forEach((cb) => cb(invite)),
    emitEvent: (message: string) => eventListeners.forEach((cb) => cb(message)),
    emitError: (reason: string, message: string) => errorListeners.forEach((cb) => cb(reason, message)),
    listenerCounts: () => ({
      state: stateListeners.size,
      invite: inviteListeners.size,
      event: eventListeners.size,
      error: errorListeners.size,
    }),
  }
}

describe('PartyClient', () => {
  it('sends every command in the wire shape the server switches on', () => {
    const { client, send } = harness()

    client.invite('p2')
    client.accept('party_1', 'p1')
    client.decline('party_1', 'p1')
    client.kick('p2')
    client.leave()
    client.disband()

    expect(send.mock.calls.map(([command]) => command)).toEqual([
      { type: 'PARTY_INVITE', targetPlayerId: 'p2' },
      { type: 'PARTY_ACCEPT', partyId: 'party_1', inviterPlayerId: 'p1' },
      { type: 'PARTY_DECLINE', partyId: 'party_1', inviterPlayerId: 'p1' },
      { type: 'PARTY_KICK', targetPlayerId: 'p2' },
      { type: 'PARTY_LEAVE' },
      { type: 'PARTY_DISBAND' },
    ])
  })

  it('stores the server roster and notifies subscribers', () => {
    const { client, emitState } = harness()
    const listener = vi.fn()
    client.onPartyChange(listener)

    emitState(state())

    expect(client.getParty()?.members).toHaveLength(2)
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ partyId: 'party_1' }))
  })

  it('clears the roster when the server says the party is gone', () => {
    const { client, emitState } = harness()
    emitState(state())

    emitState(null)

    expect(client.getParty()).toBeNull()
  })

  it('fans out invites, events and errors', () => {
    const { client, emitInvite, emitEvent, emitError } = harness()
    const invite = vi.fn()
    const event = vi.fn()
    const error = vi.fn()
    client.onInvite(invite)
    client.onEvent(event)
    client.onError(error)

    const payload: PartyInviteState = {
      partyId: 'party_1',
      inviterPlayerId: 'p1',
      inviterName: 'Alice',
      expiresAtMs: 61_000,
    }
    emitInvite(payload)
    emitEvent('Bob joined the party.')
    emitError('party_full', 'That party is full.')

    expect(invite).toHaveBeenCalledWith(payload)
    expect(event).toHaveBeenCalledWith('Bob joined the party.')
    expect(error).toHaveBeenCalledWith('party_full', 'That party is full.')
  })

  it('unsubscribes everything on dispose', () => {
    const { client, emitState, emitInvite, emitEvent, emitError, listenerCounts } = harness()
    const listener = vi.fn()
    client.onPartyChange(listener)

    client.dispose()
    emitState(state())
    emitInvite({ partyId: 'p', inviterPlayerId: 'p', inviterName: 'A', expiresAtMs: 1 })
    emitEvent('late')
    emitError('not_found', 'late')

    expect(listener).not.toHaveBeenCalled()
    expect(client.getParty()).toBeNull()
    expect(listenerCounts()).toEqual({ state: 0, invite: 0, event: 0, error: 0 })
  })
})