import { describe, expect, it } from 'vitest';
import { CommunityEventDirector } from '../../server/src/gameplay/CommunityEventDirector';
import {
  AURELIA_EVENT_TEMPLATES,
  MAX_EVENT_MOBS,
  type CommunityEventScript,
} from '../../packages/shared-contracts/src/social/communityEvents';

function fakeWorld(role: string | null) {
  const ports = {
    getRole: () => role,
    isInRaidOrDungeon: () => false,
    teleportPlayers: () => true,
    spawnWave: () => true,
    spawnBoss: () => true,
    setEnvironment: () => true,
    setWorldModifier: () => true,
    grantRewards: () => true,
    restoreWorld: () => true,
    panicReset: () => true,
    now: () => Date.now(),
    newId: () => 'id',
  };
  return new CommunityEventDirector(ports);
}

const validScript = (overrides: Partial<CommunityEventScript> = {}): CommunityEventScript => ({
  id: 'evt_test',
  name: 'Test Event',
  scope: 'overworld',
  maxDurationSeconds: 100,
  steps: [{ type: 'announce', title: 'Hi' }],
  ...overrides,
});

describe('CommunityEventDirector validation', () => {
  it('rejects mob counts above the cap', () => {
    const d = fakeWorld('gm');
    const bad = validScript({ steps: [{ type: 'spawn_wave', enemyArchetype: 'x', count: MAX_EVENT_MOBS + 1, centerPos: [0, 0, 0], radiusM: 10 }] });
    expect(d.validate(bad).ok).toBe(false);
    expect(d.validate(bad).reason).toBe('too_many_mobs');
  });

  it('rejects out-of-bounds coordinates', () => {
    const d = fakeWorld('gm');
    const bad = validScript({ steps: [{ type: 'teleport_players', targetPos: [99999, 0, 0], spreadRadiusM: 10, mode: 'immediate_overworld', saveReturnAnchor: false }] });
    expect(d.validate(bad).ok).toBe(false);
    expect(d.validate(bad).reason).toBe('out_of_bounds');
  });

  it('rejects negative timers and unknown scopes', () => {
    const d = fakeWorld('gm');
    expect(d.validate(validScript({ maxDurationSeconds: -1 })).reason).toBe('invalid_timer');
    expect(d.validate(validScript({ scope: 'nope' as never })).ok).toBe(false);
  });

  it('refuses non-GM starts and accepts GM starts', () => {
    const d = fakeWorld(null);
    expect(d.start('u1', validScript()).ok).toBe(false);
    expect(d.start('u1', validScript()).reason).toBe('not_gm');
    const gm = fakeWorld('gm');
    expect(gm.validate(validScript()).ok).toBe(true);
    expect(gm.start('gm1', validScript()).ok).toBe(true);
  });
});

describe('CommunityEventDirector polls', () => {
  it('counts one vote per account and starts the winner', () => {
    const d = fakeWorld('gm');
    const poll = {
      pollId: 'p1',
      candidates: [validScript({ id: 'a' }), validScript({ id: 'b' }), validScript({ id: 'c' })],
      votes: new Map<string, number>(),
      startsOnTie: false,
    };
    expect(d.castVote('p1', 'u1', 0, poll).ok).toBe(true);
    // duplicate vote for the same account is refused (against the updated poll)
    const after = { ...poll, votes: new Map([['u1', 0]]) };
    expect(d.castVote('p1', 'u1', 1, after).reason).toBe('duplicate_vote');
    // two votes for a -> winner index 0
    const poll2 = { ...poll, votes: new Map([['u2', 0]]) };
    const r = d.castVote('p1', 'u1', 0, poll2);
    expect(r.ok).toBe(true);
    expect(r.winnerIndex).toBe(0);
  });

  it('refuses a poll with too few candidates', () => {
    const d = fakeWorld('gm');
    const poll = { pollId: 'p', candidates: [validScript()], votes: new Map(), startsOnTie: false };
    expect(d.castVote('p', 'u1', 0, poll).reason).toBe('poll_too_few');
  });
});

describe('Aurelia templates', () => {
  it('ships five templates that all validate', () => {
    expect(AURELIA_EVENT_TEMPLATES.length).toBe(5);
    const d = fakeWorld('gm');
    for (const t of AURELIA_EVENT_TEMPLATES) {
      expect(d.validate(t).ok, t.id).toBe(true);
      expect(d.validate(t).ok).toBe(true);
    }
  });
});
