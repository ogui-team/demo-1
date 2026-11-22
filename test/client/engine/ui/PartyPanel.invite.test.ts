// @vitest-environment happy-dom
//
// The invite is the only thing that can create a party, and the panel is the
// only surface that shows it. A text-only notice ("use /party accept …") is a
// working feature behind a command nobody types; these cases prove the buttons
// exist and reach the client.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { PartyPanel } from '../../../../client/src/4-runtime/ui/PartyPanel'
import type { PartyClient } from '../../../../client/src/3-network/network/PartyClient'
import type { PartyInviteState, PartyState } from '@shared/contracts'

type Listener<T> = (value: T) => void

function harness() {
  const listeners: {
    party: Listener<PartyState | null> | null
    invite: Listener<PartyInviteState> | null
    error: Listener<string> | null
  } = { party: null, invite: null, error: null }

  const client = {
    getParty: () => null,
    accept: vi.fn(),
    decline: vi.fn(),
    onPartyChange: (cb: Listener<PartyState | null>) => {
      listeners.party = cb
      return () => {
        listeners.party = null
      }
    },
    onInvite: (cb: Listener<PartyInviteState>) => {
      listeners.invite = cb
      return () => {
        listeners.invite = null
      }
    },
    onEvent: () => () => {},
    onError: (cb: Listener<string>) => {
      listeners.error = cb
      return () => {
        listeners.error = null
      }
    },
  } as unknown as PartyClient

  const host = document.createElement('div')
  document.body.appendChild(host)
  const panel = new PartyPanel(client, host)
  return { client, listeners, host, panel }
}

const INVITE: PartyInviteState = {
  partyId: 'party_1',
  inviterPlayerId: 'p1',
  inviterName: 'Alice',
  expiresAtMs: 61_000,
}

describe('PartyPanel invite dialog', () => {
  let current: ReturnType<typeof harness> | null = null

  afterEach(() => {
    current?.panel.dispose()
    current?.host.remove()
    current = null
    document.body.replaceChildren()
  })

  it('shows Accept and Decline for an invite', () => {
    current = harness()
    current.listeners.invite?.(INVITE)

    const buttons = [...current.host.querySelectorAll('button')].map((button) => button.textContent)
    expect(buttons).toEqual(['Accept', 'Decline'])
  })

  it('Accept sends the accept command and removes the dialog', () => {
    current = harness()
    current.listeners.invite?.(INVITE)

    const [accept] = [...current.host.querySelectorAll('button')]
    ;(accept as HTMLButtonElement).click()

    expect(current.client.accept).toHaveBeenCalledWith('party_1', 'p1')
    expect(current.host.querySelectorAll('button')).toHaveLength(0)
  })

  it('Decline sends the decline command', () => {
    current = harness()
    current.listeners.invite?.(INVITE)

    const [, decline] = [...current.host.querySelectorAll('button')]
    ;(decline as HTMLButtonElement).click()

    expect(current.client.decline).toHaveBeenCalledWith('party_1', 'p1')
    expect(current.host.querySelectorAll('button')).toHaveLength(0)
  })

  it('hides the dialog once a party state arrives', () => {
    current = harness()
    current.listeners.invite?.(INVITE)
    expect(current.host.querySelectorAll('button')).toHaveLength(2)

    current.listeners.party?.({
      partyId: 'party_1',
      leaderId: 'p2',
      maxSize: 5,
      members: [
        { playerId: 'p2', name: 'Bob', accountId: 'a2', characterId: null, isLeader: true, joinedAtMs: 1 },
      ],
    })

    expect(current.host.querySelectorAll('button')).toHaveLength(0)
  })
})