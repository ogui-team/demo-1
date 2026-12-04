import { describe, expect, it } from 'vitest';
import { EntityReplicationBuffer, type ReplicationFrame } from '../../../client/src/1-kernel/netcode/EntityReplicationBuffer';
import { Vec3 } from '../../../client/src/1-kernel/core/runtime';

function frame(tick: number, x: number, y = 0, z = 0, yaw = 0, receivedAtMs = 0): ReplicationFrame {
  return {
    tick,
    position: new Vec3(x, y, z),
    velocity: new Vec3(0, 0, 0),
    yaw,
    receivedAtMs,
  };
}

describe('EntityReplicationEntry / EntityReplicationBuffer', () => {
  const buf = new EntityReplicationBuffer(8);

  beforeEach(() => {
    buf.clear();
  });

  it('starts with no entities', () => {
    expect(buf.entityCount).toBe(0);
  });

  it('insert + interpolate returns the frame when target equals a tick', () => {
    buf.insert('ent_a', frame(10, 100, 0, 0, 0));
    const state = buf.interpolate('ent_a', 10, 0.5);
    expect(state).not.toBeNull();
    expect(state!.position).toEqual({ x: 100, y: 0, z: 0 });
    expect(state!.yaw).toBe(0);
    expect(state!.tick).toBe(10);
  });

  it('interpolates between two snapshots by alpha', () => {
    buf.insert('ent_a', frame(10, 0, 0, 0, 0));
    buf.insert('ent_a', frame(20, 100, 0, 0, 0));
    // alpha 0.5 halfway between tick 10 and 20 at target tick 15.
    const state = buf.interpolate('ent_a', 15, 0.5);
    expect(state).not.toBeNull();
    expect(state!.position.x).toBeCloseTo(50, 4);
    expect(state!.tick).toBe(20);
  });

  it('alpha 0 returns prev, alpha 1 returns next', () => {
    buf.insert('ent_a', frame(10, 0, 0, 0, 0));
    buf.insert('ent_a', frame(20, 100, 0, 0, 0));
    const s0 = buf.interpolate('ent_a', 15, 0)!;
    const s1 = buf.interpolate('ent_a', 15, 1)!;
    expect(s0.position.x).toBeCloseTo(0, 4);
    expect(s1.position.x).toBeCloseTo(100, 4);
  });

  it('returns null for unknown entity', () => {
    expect(buf.interpolate('nope', 10, 0.5)).toBeNull();
  });

  it('clamps target into the available range', () => {
    buf.insert('ent_a', frame(10, 0, 0, 0, 0));
    buf.insert('ent_a', frame(20, 100, 0, 0, 0));
    // Target below first tick: clamped to tick 10; alpha 0 → prev (tick 10).
    const below = buf.interpolate('ent_a', 0, 0)!;
    expect(below.position.x).toBeCloseTo(0, 4);
    // Target above last tick: clamped to tick 20; alpha 1 → next (tick 20).
    const above = buf.interpolate('ent_a', 100, 1)!;
    expect(above.position.x).toBeCloseTo(100, 4);
  });

  it('interpolates yaw correctly', () => {
    buf.insert('ent_a', frame(10, 0, 0, 0, 0));
    buf.insert('ent_a', frame(20, 0, 0, 0, Math.PI));
    const s = buf.interpolate('ent_a', 15, 0.5)!;
    expect(s.yaw).toBeCloseTo(Math.PI / 2, 4);
  });

  it('tracks multiple entities independently', () => {
    buf.insert('a', frame(10, 0, 0, 0, 0));
    buf.insert('b', frame(10, 500, 0, 0, 0));
    expect(buf.entityCount).toBe(2);
    expect(buf.interpolate('a', 10, 0)!.position.x).toBeCloseTo(0, 4);
    expect(buf.interpolate('b', 10, 0)!.position.x).toBeCloseTo(500, 4);
  });

  it('latest returns the most recent frame', () => {
    buf.insert('ent_a', frame(10, 0, 0, 0, 0, 100));
    buf.insert('ent_a', frame(20, 100, 0, 0, 0, 200));
    const lat = buf.latest('ent_a');
    expect(lat).not.toBeNull();
    expect(lat!.tick).toBe(20);
    expect(buf.latest('nope')).toBeNull();
  });

  it('evictStale drops entities with no recent snapshot', () => {
    buf.insert('ent_a', frame(10, 0, 0, 0, 0, 100));
    buf.insert('ent_b', frame(10, 0, 0, 0, 0, 1000));
    expect(buf.entityCount).toBe(2);
    const dropped = buf.evictStale(500, 200); // ent_a is 400ms old (>200), ent_b not
    expect(dropped).toBe(1);
    expect(buf.entityCount).toBe(1);
    expect(buf.interpolate('ent_b', 10, 0)).not.toBeNull();
    expect(buf.interpolate('ent_a', 10, 0)).toBeNull();
  });

  it('evictStale keeps entities within maxAgeMs', () => {
    buf.insert('ent_a', frame(10, 0, 0, 0, 0, 100));
    const dropped = buf.evictStale(200, 200); // exactly 100ms old, within 200
    expect(dropped).toBe(0);
    expect(buf.entityCount).toBe(1);
  });

  it('clear removes all entities', () => {
    buf.insert('ent_a', frame(10, 0, 0, 0, 0));
    buf.insert('ent_b', frame(10, 0, 0, 0, 0));
    buf.clear();
    expect(buf.entityCount).toBe(0);
  });
});
