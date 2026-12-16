import { describe, expect, it } from 'vitest';
import { InMemoryFeatureFlagStore, drainServer } from '../../server/src/gameplay/ServerFlags';

describe('FeatureFlagStore', () => {
  it('toggles flags and rejects unknown keys', () => {
    const store = new InMemoryFeatureFlagStore();
    const before = store.get('mythic_plus');
    expect(before?.enabled).toBe(true);
    const after = store.set('mythic_plus', false, 'admin');
    expect(after?.enabled).toBe(false);
    expect(store.get('community_events')?.enabled).toBe(true); // untouched
    // unknown key is rejected, not created
    expect(store.set('nope', true, 'admin')).toBeNull();
    expect(store.get('nope')).toBeNull();
  });

  it('audits every toggle with actor/time', () => {
    const store = new InMemoryFeatureFlagStore();
    store.set('pvp_risk_zones', false, 'gm1');
    store.set('pvp_risk_zones', true, 'gm1');
    const audit = store.audit();
    expect(audit.length).toBe(2);
    expect(audit[0]!.id).toBe('pvp_risk_zones');
    expect(audit[0]!.enabled).toBe(false);
    expect(audit[1]!.enabled).toBe(true);
  });

  it('counts enabled flags by scope', () => {
    const store = new InMemoryFeatureFlagStore();
    store.set('new_player_guest_entry', false, 'admin');
    const counts = store.enabledByScope();
    expect(counts.global).toBe(5); // 6 seeded, one off
  });
});

describe('drainServer', () => {
  it('drains fast targets and forces ones that exceed the deadline', async () => {
    const slow = { id: 'slow', close: () => new Promise<void>((r) => setTimeout(r, 120)) };
    const fast = { id: 'fast', close: () => undefined };
    const result = await drainServer([fast, slow], 30);
    expect(result.drained).toContain('fast');
    expect(result.forced).toContain('slow');
    expect(result.elapsedMs).toBeLessThan(200);
  });

  it('drains all when the deadline is generous', async () => {
    const targets = ['a', 'b', 'c'].map((id) => ({ id, close: () => undefined }));
    const result = await drainServer(targets, 1000);
    expect(result.forced).toEqual([]);
    expect(result.drained.sort()).toEqual(['a', 'b', 'c']);
  });
});
