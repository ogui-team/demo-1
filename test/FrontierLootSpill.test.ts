/**
 * The loot spill: analytic arc, restitution, and the freeze at rest.
 *
 * Kept in its own file rather than alongside the other game-feel tests on purpose.
 * This is the only one of them that pulls in the object-creation chain, and if
 * that chain fails to load in the test environment it should take down this file
 * alone — not the bullet-time and poise assertions, which share nothing with it.
 */

import { describe, it, expect } from 'vitest';

import {
  FrontierGroundDropSystem,
  type FrontierGroundDropPorts,
} from '@engine/2-systems/gameplay/systems/frontier/FrontierGroundDropSystem';
import type { FrontierLootResult } from '@engine/2-systems/gameplay/systems/frontier/FrontierLootService';

interface Harness {
  system: FrontierGroundDropSystem;
  /** Every transform write, in order. Length is the cost measure. */
  moves: Array<{ id: string; x: number; y: number; z: number }>;
  spawnOrder: Array<{ name: string; x: number; y: number; z: number }>;
  destroyed: string[];
}

function makeHarness(options: {
  terrainHeightAt?: (x: number, z: number) => number;
  withMovePort?: boolean;
} = {}): Harness {
  const moves: Harness['moves'] = [];
  const spawnOrder: Harness['spawnOrder'] = [];
  const destroyed: string[] = [];
  let nextId = 0;

  const ports = {
    spawnObject: (def: { name?: string; transform?: { position?: { x: number; y: number; z: number } } }) => {
      const id = `obj-${nextId++}`;
      const position = def.transform?.position;
      spawnOrder.push({ name: def.name ?? '?', x: position?.x ?? 0, y: position?.y ?? 0, z: position?.z ?? 0 });
      return id;
    },
    destroyObject: (objectId: string) => { destroyed.push(objectId); },
    getPlayerPosition: () => null,
    grantGold: () => 0,
    addItem: () => 0,
    applyAffixes: () => true,
    ...(options.withMovePort === false ? {} : {
      updateTransform: (objectId: string, position: { x: number; y: number; z: number }) => {
        moves.push({ id: objectId, x: position.x, y: position.y, z: position.z });
      },
    }),
    ...(options.terrainHeightAt ? { terrainHeightAt: options.terrainHeightAt } : {}),
  } as unknown as FrontierGroundDropPorts;

  return {
    system: new FrontierGroundDropSystem(ports),
    moves,
    spawnOrder,
    destroyed,
  };
}

/** A result carrying one gold bag and one chest, which is the two-object split. */
function twoHalfResult(): FrontierLootResult {
  return {
    pending: {
      gold: 40,
      itemId: 'war_scythe',
      affixIds: [],
      isElixir: false,
      consumableId: null,
    },
  } as unknown as FrontierLootResult;
}

/** Runs the system long enough for any spill to have come to rest. */
function run(harness: Harness, seconds: number, dt = 1 / 60): void {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) harness.system.update(dt);
}

describe('FrontierGroundDropSystem loot spill', () => {
  it('spawns the item at the corpse and does not spawn its beam yet', () => {
    const h = makeHarness();
    h.system.spawnFrom(twoHalfResult(), { x: 12, y: 4, z: -3 });

    // Two objects, no columns: the beam belongs at the resting position, and a
    // 300 m shaft standing over a corpse while the loot is still arcing away from
    // it points at nothing.
    expect(h.spawnOrder.length).toBe(2);
    expect(h.spawnOrder.every((s) => s.name !== 'LootBeam')).toBe(true);
  });

  it('erupts upward rather than appearing at the landing point', () => {
    const h = makeHarness();
    h.system.spawnFrom(twoHalfResult(), { x: 0, y: 0, z: 0 });

    h.system.update(1 / 60);
    expect(h.moves.length).toBeGreaterThan(0);
    // Semi-implicit Euler: the first step's height is already above the launch
    // height even though gravity has been applied, because the position uses the
    // NEW velocity.
    expect(h.moves[0].y).toBeGreaterThan(0);
  });

  it('moves the item horizontally too, so the bag and the chest separate', () => {
    const h = makeHarness();
    h.system.spawnFrom(twoHalfResult(), { x: 0, y: 0, z: 0 });
    run(h, 0.4);

    const firsts = h.moves.filter((m) => m.id === 'obj-0').slice(-1)[0];
    const seconds = h.moves.filter((m) => m.id === 'obj-1').slice(-1)[0];
    const planarFirst = Math.hypot(firsts.x, firsts.z);
    const planarSecond = Math.hypot(seconds.x, seconds.z);
    // Deterministic but not identical: a fight that drops six bags must not
    // produce six parallel hops off the same corpse.
    expect(planarFirst).toBeGreaterThan(0.05);
    expect(Math.abs(planarFirst - planarSecond)).toBeGreaterThan(0.01);
  });

  it('comes to rest and then costs nothing at all', () => {
    const h = makeHarness();
    h.system.spawnFrom(twoHalfResult(), { x: 0, y: 0, z: 0 });

    run(h, 2);
    const afterSettling = h.moves.length;

    // This is the entire point of the bounce limit: a drop can sit on the ground
    // for five minutes, and five minutes of integration per corpse is not a cost
    // anyone should pay for an animation nobody is watching.
    run(h, 5);
    expect(h.moves.length).toBe(afterSettling);

    const debug = h.system.getDebugState() as {
      metrics: Record<string, unknown>;
      spill: Record<string, unknown>;
    };
    expect(debug.spill.rested).toBe(2);
    expect(debug.spill.inFlight).toBe(0);
  });

  it('spawns the beam once the item is down', () => {
    const h = makeHarness();
    h.system.spawnFrom(twoHalfResult(), { x: 0, y: 0, z: 0 });
    run(h, 2);

    const beams = h.spawnOrder.filter((s) => s.name === 'LootBeam');
    expect(beams.length).toBe(2);
  });

  it('bounces rather than passing through the ground', () => {
    // Every height the item was ever written at, one per frame while airborne.
    const heights: number[] = [];
    const h = makeHarness({ terrainHeightAt: () => 0 });
    const originalUpdate = h.system.update.bind(h.system);
    h.system.update = (dt: number) => {
      originalUpdate(dt);
      if (h.moves.length > 0) heights.push(h.moves[h.moves.length - 1].y);
    };

    h.system.spawnFrom(
      { pending: { gold: 10, itemId: null, affixIds: [], isElixir: false, consumableId: null } } as unknown as FrontierLootResult,
      { x: 0, y: 1.5, z: 0 },
    );
    run(h, 2);

    // Never below the ground, on any frame — including the impact frame, where the
    // item is written at exactly the terrain height and then bounces.
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(0);

    // And it comes to rest just clear of it, rather than half-buried.
    expect(heights[heights.length - 1]).toBeGreaterThan(0);
    expect(heights[heights.length - 1]).toBeLessThan(0.2);

    // It fell, and then it went back UP at least once. Without a bounce the height
    // sequence is monotonic and the "second impact" this asserts does not exist —
    // and a restitution of 0.35 with no bounce is a thud, not a spill.
    const rises = heights.filter((y, i) => i > 0 && y > heights[i - 1]).length;
    expect(rises).toBeGreaterThanOrEqual(1);

    // The first frame is already above the launch height, which is the signature
    // of semi-implicit Euler: the position uses the NEW velocity, so the very
    // first step does not lose a frame to gravity the way explicit Euler would.
    expect(heights[0]).toBeGreaterThan(1.5);
  });

  it('rests on the terrain the height provider reports, not on the corpse altitude', () => {
    const h = makeHarness({ terrainHeightAt: (_x, z) => z * 0.5 });
    h.system.spawnFrom(
      { pending: { gold: 10, itemId: null, affixIds: [], isElixir: false, consumableId: null } } as unknown as FrontierLootResult,
      { x: 0, y: 40, z: 0 },
    );
    run(h, 3);

    const last = h.moves[h.moves.length - 1];
    // The corpse was at y=40; the ground at its landing point is nowhere near
    // that, and the item has to end up on the ground rather than in the sky.
    expect(last.y).toBeLessThan(40);
    expect(last.y).toBeGreaterThanOrEqual(last.z * 0.5);
  });

  it('falls back to a flat plane at the corpse altitude when no provider is wired', () => {
    const h = makeHarness();
    h.system.spawnFrom(
      { pending: { gold: 10, itemId: null, affixIds: [], isElixir: false, consumableId: null } } as unknown as FrontierLootResult,
      { x: 5, y: 7, z: 5 },
    );
    run(h, 2);

    const last = h.moves[h.moves.length - 1];
    expect(last.y).toBeGreaterThan(7);
    expect(last.y).toBeLessThan(7.2);
  });

  it('places the item directly, with no spill, when it cannot be moved at all', () => {
    const h = makeHarness({ withMovePort: false });
    h.system.spawnFrom(twoHalfResult(), { x: 1, y: 2, z: 3 });

    // An object that cannot be moved would erupt out of the corpse and then stay
    // there, which is strictly worse than appearing.
    expect(h.moves.length).toBe(0);
    const beams = h.spawnOrder.filter((s) => s.name === 'LootBeam');
    expect(beams.length).toBe(2);
    expect(beams[0].y).toBeGreaterThan(3);

    const debug = h.system.getDebugState() as { spill: Record<string, unknown> };
    expect(debug.spill.launched).toBe(0);
    expect(debug.spill.hasMovePort).toBe(false);
  });

  it('survives a height function that answers with NaN', () => {
    const h = makeHarness({ terrainHeightAt: () => Number.NaN });
    h.system.spawnFrom(
      { pending: { gold: 10, itemId: null, affixIds: [], isElixir: false, consumableId: null } } as unknown as FrontierLootResult,
      { x: 0, y: 0, z: 0 },
    );
    run(h, 2);

    // NaN <= anything is false, so a naive contact test would never settle and the
    // drop would integrate forever.
    const debug = h.system.getDebugState() as { spill: Record<string, unknown> };
    expect(debug.spill.inFlight).toBe(0);
  });

  it('does not let a player collect a bag that is still in the air, and does collect one that landed', () => {
    let goldGranted = 0;
    // The player starts at the origin, which is where the CORPSE was — not where
    // the bag lands. The spill throws it a couple of metres away on purpose, and
    // `GOLD_PICKUP_RADIUS` is 2.2 m, so a player frozen at the spawn point never
    // collects it at all. That is the feature working; the test has to walk to the
    // loot the way a player does.
    let player = { x: 0, y: 0, z: 0 };
    let nextObject = 0;
    const positions = new Map<string, { x: number; y: number; z: number }>();

    const system = new FrontierGroundDropSystem({
      spawnObject: () => `obj-${nextObject++}`,
      destroyObject: () => {},
      getPlayerPosition: () => player,
      grantGold: (amount: number) => { goldGranted += amount; return amount; },
      addItem: () => 0,
      applyAffixes: () => true,
      updateTransform: (objectId: string, position: { x: number; y: number; z: number }) => {
        positions.set(objectId, position);
      },
      terrainHeightAt: () => 0,
    } as unknown as FrontierGroundDropPorts);

    system.spawnFrom(
      { pending: { gold: 99, itemId: null, affixIds: [], isElixir: false, consumableId: null } } as unknown as FrontierLootResult,
      { x: 0, y: 0, z: 0 },
    );

    system.update(1 / 60);
    // Standing directly on top of it, one frame in. The bag has to be WATCHED
    // landing — a bag that vanishes in mid-air tells the player nothing about where
    // it went.
    expect(goldGranted).toBe(0);

    // Let it come to rest, then walk to where it actually stopped. The first object
    // is the coin bag: with no item and no consumable, `spawnFrom` skips the chest.
    for (let i = 0; i < 240 && goldGranted === 0; i++) system.update(1 / 60);
    expect(goldGranted).toBe(0);
    const bag = positions.get('obj-0');
    expect(bag).toBeDefined();

    player = { x: bag!.x, y: bag!.y, z: bag!.z };
    system.update(1 / 60);
    expect(goldGranted).toBe(99);
  });
});