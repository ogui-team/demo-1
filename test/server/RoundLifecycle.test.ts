import { activateRoundState, advanceActiveRoundClock, buildPlayerScoreSummary, completeRoundState, createScheduledRoundState, hasReachedKillLimit, selectRoundWinner } from '../../server/src/session/roundLifecycle'

describe('RoundLifecycle', () => {
  const room = { selectedMode: 'ffa' as const, killLimit: 10, roundDurationSec: 120, persistent: false }

  it('creates scheduled round state with warmup', () => {
    const now = 1000
    const round = createScheduledRoundState(room, 0, now, 500)

    expect(round.status).toBe('warmup')
    expect(round.phase).toBe('starting')
    expect(round.roundNumber).toBe(1)
    expect(round.endsAt).toBe(round.startedAt + 120000)
  })

  it('activates round state correctly', () => {
    const scheduled = createScheduledRoundState(room, 1, 0, 100)
    const active = activateRoundState(scheduled, 1000, 120000)

    expect(active.status).toBe('active')
    expect(active.phase).toBe('in_round')
    expect(active.timeRemainingMs).toBe(120000)
  })

  it('advances round clock and detects timeout', () => {
    const state = activateRoundState(createScheduledRoundState(room, 2, 0, 100), 50, 120000)
    const result = advanceActiveRoundClock(state, state.endsAt + 1)

    expect(result.timedOut).toBe(true)
    expect(result.roundState.timeRemainingMs).toBe(0)
  })

  it('completes round state and assigns winner data', () => {
    const state = activateRoundState(createScheduledRoundState(room, 3, 0, 100), 50, 120000)
    const completed = completeRoundState(state, 'p1', 'timer')

    expect(completed.status).toBe('ended')
    expect(completed.phase).toBe('round_end')
    expect(completed.winnerId).toBe('p1')
    expect(completed.reason).toBe('timer')
  })

  it('builds player score summary with required keys', () => {
    const player = {
      id: 'p1',
      name: 'Alice',
      health: 50,
      armor: 10,
      kills: 3,
      deaths: 1,
      level: 2,
      exp: 150,
      ping: 60,
      equipment: ['pistol'],
      position: { x: 1, y: 2, z: 3 },
      rotation: { x: 0, y: 0, z: 0 },
      dead: false,
    }
    const summary = buildPlayerScoreSummary(player as any)

    expect(summary.id).toBe('p1')
    expect(summary.kills).toBe(3)
    expect(summary.position).toEqual({ x: 1, y: 2, z: 3 })
  })

  it('selects the player with highest kills and lowest deaths', () => {
    const winner = selectRoundWinner([
      { id: 'a', kills: 1, deaths: 0, name: 'A' },
      { id: 'b', kills: 2, deaths: 1, name: 'B' },
      { id: 'c', kills: 2, deaths: 0, name: 'C' },
    ])

    expect(winner?.id).toBe('c')
  })
})

// A frontier is a WORLD, not a match: no clock, no kill limit, no round to end. Every
// case below is a place where the round-based default would have silently ended one.
describe('RoundLifecycle — persistent worlds', () => {
  // The round-based room, redeclared: it lives inside the describe above, and a
  // persistent test that reaches out of its own block is a test whose meaning depends on
  // where it was pasted.
  const roundRoom = { selectedMode: 'ffa' as const, killLimit: 10, roundDurationSec: 120, persistent: false }

  // Deliberately hostile numbers: a persistent room's limits are ignored, so whatever the
  // host happened to send must not matter. The old sentinel encoding passed 0 here and
  // the room builder turned it into 1 kill / 30 seconds.
  const persistentRoom = {
    selectedMode: 'ffa' as const,
    killLimit: 1,
    roundDurationSec: 30,
    persistent: true,
  }

  it('never arms a deadline', () => {
    const scheduled = createScheduledRoundState(persistentRoom, 0, 1_000, 500)
    expect(scheduled.endsAt).toBe(0)
    expect(scheduled.timeRemainingMs).toBe(0)
    expect(scheduled.persistent).toBe(true)

    const active = activateRoundState(scheduled, 5_000, 30_000)
    // Not `5000 + 30000`. The caller still passes the room's duration; it must not
    // resurrect a deadline for a round that does not have one.
    expect(active.endsAt).toBe(0)
    expect(active.timeRemainingMs).toBe(0)
  })

  it('never times out, however far the clock is advanced', () => {
    // The regression this guards: `Math.max(0, 0 - now)` is 0, so without the
    // `persistent` check every persistent room ended the instant its clock was read —
    // which is the very first tick.
    const state = activateRoundState(createScheduledRoundState(persistentRoom, 1, 0, 100), 1_000, 30_000)
    for (const now of [1_000, 60_000, 86_400_000, Number.MAX_SAFE_INTEGER]) {
      const result = advanceActiveRoundClock(state, now)
      expect(result.timedOut).toBe(false)
      // Also returns the state untouched, rather than rewriting `timeRemainingMs` to 0.
      expect(result.roundState).toBe(state)
    }
  })

  it('never reaches a kill limit, however many kills are scored', () => {
    for (const kills of [1, 2, 10, 1_000, 1_000_000]) {
      expect(hasReachedKillLimit(kills, { killLimit: 1, persistent: true })).toBe(false)
    }
  })

  it('keeps the round-based behaviour when the flag is absent', () => {
    // Optional on the wire, so absent must mean "a normal round" — not "no limit".
    // Getting this backwards would make every existing arena infinite.
    const scheduled = createScheduledRoundState({ ...roundRoom, persistent: undefined as never }, 0, 1_000, 500)
    expect(scheduled.persistent).toBe(false)
    expect(scheduled.endsAt).toBe(scheduled.startedAt + 120_000)

    const state = activateRoundState(scheduled, 1_000, 120_000)
    expect(advanceActiveRoundClock(state, state.endsAt + 1).timedOut).toBe(true)
    expect(hasReachedKillLimit(10, { killLimit: 10, persistent: undefined })).toBe(true)
    expect(hasReachedKillLimit(9, { killLimit: 10, persistent: undefined })).toBe(false)
  })
})
