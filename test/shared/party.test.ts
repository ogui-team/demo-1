import { describe, expect, it } from 'vitest'
import {
  MAX_PARTY_SIZE,
  getPartyMember,
  isPartyFull,
  partyAfterRemoval,
  type PartyState,
} from '@shared/contracts'
import { MMO_HETZNER_STARTER_PROFILE } from '@shared/contracts'

function party(members: Array<{ playerId: string; name: string; joinedAtMs: number }>, leaderId: string): PartyState {
  return {
    partyId: 'party_1',
    leaderId,
    maxSize: MAX_PARTY_SIZE,
    members: members.map((member) => ({
      ...member,
      accountId: `acc_${member.playerId}`,
      characterId: null,
      isLeader: member.playerId === leaderId,
    })),
  }
}

describe('party contracts', () => {
  it('derives the party cap from the dungeon instance cap, not a second literal', () => {
    expect(MAX_PARTY_SIZE).toBe(MMO_HETZNER_STARTER_PROFILE.dungeonInstanceMaxPlayersDefault)
  })

  it('treats the cap as inclusive: five is full, four has room for one', () => {
    const members = Array.from({ length: MAX_PARTY_SIZE }, (_, index) => ({
      playerId: `p${index}`,
      name: `P${index}`,
      joinedAtMs: index,
    }))
    const full = party(members, 'p0')
    expect(isPartyFull(full, 1)).toBe(true)
    expect(isPartyFull(full, 0)).toBe(false)

    const oneShort = party(members.slice(0, MAX_PARTY_SIZE - 1), 'p0')
    expect(isPartyFull(oneShort, 1)).toBe(false)
  })

  it('migrates the leader to the next member by join order', () => {
    const before = party(
      [
        { playerId: 'p1', name: 'Alice', joinedAtMs: 1 },
        { playerId: 'p2', name: 'Bob', joinedAtMs: 2 },
        { playerId: 'p3', name: 'Carol', joinedAtMs: 3 },
      ],
      'p1',
    )

    const after = partyAfterRemoval(before, 'p1')

    expect(after?.leaderId).toBe('p2')
    expect(after?.members.find((member) => member.playerId === 'p2')?.isLeader).toBe(true)
    expect(after?.members.find((member) => member.playerId === 'p1')).toBeUndefined()
  })

  it('keeps the current leader when someone else leaves', () => {
    const before = party(
      [
        { playerId: 'p1', name: 'Alice', joinedAtMs: 1 },
        { playerId: 'p2', name: 'Bob', joinedAtMs: 2 },
      ],
      'p1',
    )

    expect(partyAfterRemoval(before, 'p2')?.leaderId).toBe('p1')
  })

  it('returns null when the last member leaves', () => {
    const before = party([{ playerId: 'p1', name: 'Alice', joinedAtMs: 1 }], 'p1')
    expect(partyAfterRemoval(before, 'p1')).toBeNull()
  })

  it('finds a member by id', () => {
    const value = party(
      [
        { playerId: 'p1', name: 'Alice', joinedAtMs: 1 },
        { playerId: 'p2', name: 'Bob', joinedAtMs: 2 },
      ],
      'p1',
    )
    expect(getPartyMember(value, 'p2')?.name).toBe('Bob')
    expect(getPartyMember(value, 'nobody')).toBeNull()
  })
})