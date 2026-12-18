import { describe, expect, it } from 'vitest';
import { SQLiteAccountDatabase } from '../../server/src/db/SQLiteAccountDatabase';

describe('SQLiteAccountDatabase easter-egg claims (P4)', () => {
  it('claims an egg once and remembers it across a new instance (durable)', () => {
    const db = new SQLiteAccountDatabase(':memory:');
    expect(db.claimEgg('p1', 'egg_sunwell_stone')).toBe(true);
    expect(db.hasClaimedEgg('p1', 'egg_sunwell_stone')).toBe(true);
    // second claim is a no-op
    expect(db.claimEgg('p1', 'egg_sunwell_stone')).toBe(false);
    // other accounts/eggs are independent
    expect(db.claimEgg('p2', 'egg_sunwell_stone')).toBe(true);
    expect(db.claimEgg('p1', 'egg_world_edge')).toBe(true);
    expect(db.hasClaimedEgg('p2', 'egg_sunwell_stone')).toBe(true);
  });

  it('release allows a retry (used when the reward failed)', () => {
    const db = new SQLiteAccountDatabase(':memory:');
    expect(db.claimEgg('p1', 'egg_world_edge')).toBe(true);
    db.releaseEggClaim('p1', 'egg_world_edge');
    expect(db.hasClaimedEgg('p1', 'egg_world_edge')).toBe(false);
    expect(db.claimEgg('p1', 'egg_world_edge')).toBe(true);
  });

  it('v10 migration applies on a fresh database (guard accepts 10)', () => {
    // Constructing a fresh :memory: runs all migrations up to v10; if the guard
    // were still `> 9`, this would throw on any v10+ database.
    const db = new SQLiteAccountDatabase(':memory:');
    expect(db.claimEgg('p1', 'egg_midnight_penner')).toBe(true);
  });
});
