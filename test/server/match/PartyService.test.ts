import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_PARTY_SIZE, type PartyServerMessage } from '@shared/contracts'
import {
  PartyService,
  type PartyMemberProfile,
  type PartyResolvablePlayer,
} from '../../../server/src/match/PartyService'

interface FakeSocket {
  readyState: number
  sent: PartyServerMessage[]
  send: ReturnType<typeof vi.fn>
}

function socket(): FakeSocket {
  const sent: PartyServerMessage[] = []
  return {
    readyState: 1,
    sent,
    send: vi.fn((message: string) => {
      sent.push(JSON.parse(message) as PartyServerMessage)
    }),
  } as unknown as FakeSocket
}

function profile(playerId: string, name: string): PartyMemberProfile {
  return { playerId, name, accountId: `acc_${playerId}` }
}

let clock = 1_000

function service() {
  let partyCounter = 0
  return new PartyService({
    send: (ws, message) => {
      const fake = ws as unknown as FakeSocket
      fake.sent.push(message)
    },
    now: () => clock,
    newPartyId: () => `party_${++partyCounter}`,
  })
}

describe('PartyService', () => {
  beforeEach(() => {
    clock = 1_000
  })
  it('creates a party on the first invite and delivers the invite to the target', () => {
    const party = service()
    const alice = socket()
    const bob = socket()

    const result = party.invite(
      { ws: alice as never, profile: profile('p1', 'Alice') },
      'p2',
      () => ({ profile: profile('p2', 'Bob'), ws: bob as never }),
    )

    expect(result.ok).toBe(true)
    expect(bob.sent).toContainEqual(
      expect.objectContaining({ type: 'PARTY_INVITE', invite: expect.objectContaining({ partyId: 'party_1' }) }),
    )
  })

  it('accepts an invite, adds the member and broadcasts the roster to both', () => {
    const party = service()
    const alice = socket()
    const bob = socket()

    party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, 'p2', () => ({
      profile: profile('p2', 'Bob'),
      ws: bob as never,
    }))
    const accepted = party.accept(bob as never, profile('p2', 'Bob'), 'party_1', 'p1')

    expect(accepted.ok).toBe(true)
    const state = party.getPartyOf('p2')
    expect(state?.members.map((member) => member.playerId)).toEqual(['p1', 'p2'])
    expect(state?.leaderId).toBe('p1')
    expect(alice.sent).toContainEqual(expect.objectContaining({ type: 'PARTY_STATE' }))
    expect(bob.sent).toContainEqual(expect.objectContaining({ type: 'PARTY_STATE' }))
  })

  it('refuses an invite when the party is already at the shared cap', () => {
    const party = service()
    const alice = socket()
    const targets = new Map<string, FakeSocket>()
    for (let i = 2; i <= MAX_PARTY_SIZE; i += 1) {
      targets.set(`p${i}`, socket())
    }

    const resolve = (id: string): PartyResolvablePlayer | null => {
      const ws = targets.get(id)
      return ws ? { profile: profile(id, id), ws: ws as never } : null
    }

    for (let i = 2; i <= MAX_PARTY_SIZE; i += 1) {
      const invited = party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, `p${i}`, resolve)
      expect(invited.ok).toBe(true)
      party.accept(targets.get(`p${i}`) as never, profile(`p${i}`, `p${i}`), 'party_1', 'p1')
    }

    const extra = socket()
    const result = party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, 'p9', () => ({
      profile: profile('p9', 'Extra'),
      ws: extra as never,
    }))

    expect(result).toMatchObject({ ok: false, reason: 'party_full' })
  })

  it('migrates the leader to the next member by join order when the leader leaves', () => {
    const party = service()
    const alice = socket()
    const bob = socket()
    const carol = socket()

    party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, 'p2', () => ({
      profile: profile('p2', 'Bob'),
      ws: bob as never,
    }))
    party.accept(bob as never, profile('p2', 'Bob'), 'party_1', 'p1')
    party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, 'p3', () => ({
      profile: profile('p3', 'Carol'),
      ws: carol as never,
    }))
    party.accept(carol as never, profile('p3', 'Carol'), 'party_1', 'p1')

    const left = party.leave(alice as never, 'p1')

    expect(left.ok).toBe(true)
    expect(party.getPartyOf('p2')?.leaderId).toBe('p2')
    expect(alice.sent).toContainEqual({ type: 'PARTY_STATE', party: null })
  })

  it('only lets the leader kick, and the kicked player is told the party is gone', () => {
    const party = service()
    const alice = socket()
    const bob = socket()
    const carol = socket()

    party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, 'p2', () => ({
      profile: profile('p2', 'Bob'),
      ws: bob as never,
    }))
    party.accept(bob as never, profile('p2', 'Bob'), 'party_1', 'p1')
    party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, 'p3', () => ({
      profile: profile('p3', 'Carol'),
      ws: carol as never,
    }))
    party.accept(carol as never, profile('p3', 'Carol'), 'party_1', 'p1')

    expect(party.kick('p2', 'p3')).toMatchObject({ ok: false, reason: 'not_leader' })
    expect(party.kick('p1', 'p3').ok).toBe(true)
    expect(party.getPartyOf('p3')).toBeNull()
    expect(carol.sent).toContainEqual({ type: 'PARTY_STATE', party: null })
  })

  it('disbands for the leader and tells every member', () => {
    const party = service()
    const alice = socket()
    const bob = socket()

    party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, 'p2', () => ({
      profile: profile('p2', 'Bob'),
      ws: bob as never,
    }))
    party.accept(bob as never, profile('p2', 'Bob'), 'party_1', 'p1')

    expect(party.disband('p2')).toMatchObject({ ok: false, reason: 'not_leader' })
    expect(party.disband('p1').ok).toBe(true)
    expect(party.getPartyOf('p1')).toBeNull()
    expect(alice.sent).toContainEqual({ type: 'PARTY_STATE', party: null })
    expect(bob.sent).toContainEqual({ type: 'PARTY_STATE', party: null })
  })

  it('removes a member when their socket disconnects', () => {
    const party = service()
    const alice = socket()
    const bob = socket()

    party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, 'p2', () => ({
      profile: profile('p2', 'Bob'),
      ws: bob as never,
    }))
    party.accept(bob as never, profile('p2', 'Bob'), 'party_1', 'p1')

    party.handleDisconnect(bob as never)

    expect(party.getPartyOf('p2')).toBeNull()
    expect(party.getPartyOf('p1')?.members.map((member) => member.playerId)).toEqual(['p1'])
  })

  it('refuses an invitation after its TTL has elapsed', () => {
    const party = service()
    const alice = socket()
    const bob = socket()

    party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, 'p2', () => ({
      profile: profile('p2', 'Bob'),
      ws: bob as never,
    }))

    clock = 1_000 + 60_001
    const accepted = party.accept(bob as never, profile('p2', 'Bob'), 'party_1', 'p1')

    expect(accepted).toMatchObject({ ok: false, reason: 'invite_expired' })
    expect(party.getPartyOf('p2')).toBeNull()
  })

  it('refuses self-invites, unknown players and players already in a party', () => {
    const party = service()
    const alice = socket()
    const bob = socket()
    const carol = socket()

    const resolve = (id: string): PartyResolvablePlayer | null => {
      if (id === 'p1') return { profile: profile('p1', 'Alice'), ws: alice as never }
      if (id === 'p2') return { profile: profile('p2', 'Bob'), ws: bob as never }
      if (id === 'p3') return { profile: profile('p3', 'Carol'), ws: carol as never }
      return null
    }

    expect(party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, 'p1', resolve)).toMatchObject({
      ok: false,
      reason: 'self_target',
    })
    expect(party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, 'nobody', resolve)).toMatchObject({
      ok: false,
      reason: 'not_found',
    })

    party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, 'p2', resolve)
    party.accept(bob as never, profile('p2', 'Bob'), 'party_1', 'p1')
    expect(party.invite({ ws: alice as never, profile: profile('p1', 'Alice') }, 'p2', resolve)).toMatchObject({
      ok: false,
      reason: 'already_in_party',
    })
  })
})