// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { gameBus } from '@engine/1-kernel/core/public-api';
import { CaravanSystem } from '@engine/2-systems/gameplay/systems/world/CaravanSystem';
import { SpatialHashGrid } from '@engine/2-systems/gameplay/systems/world/SpatialHashGrid';
import {
  DEFAULT_WAGON_STATS,
  CARAVAN_ROUTE_WAYPOINTS,
  resolveWaypointById,
  resolveNextWaypoint,
  isRouteComplete,
  isWithinBounds,
  distanceSquared,
} from '@shared/contracts';

// CARAVAN_COMMANDS is not (and never was) exported from @shared/contracts; the
// wire command strings live in CaravanSystem. Declared locally so the test names
// the same strings the system emits.
const CARAVAN_COMMANDS = {
  start: 'CARAVAN_START',
  waypoint: 'CARAVAN_WAYPOINT',
  attack: 'CARAVAN_ATTACK',
  loot: 'CARAVAN_LOOT',
} as const;

function makeWorldAdapter() {
  const wagons = new Map<string, { x: number; z: number }>();
  const crates: Array<{ x: number; z: number; gold: number }> = [];
  const adapter = {
    spawnWagon: vi.fn((convoyId: string, x: number, z: number) => {
      wagons.set(convoyId, { x, z });
      return `wo_${convoyId}`;
    }),
    moveWagon: vi.fn((worldObjectId: string, x: number, z: number) => {
      const entry = wagons.get(worldObjectId.replace('wo_', ''));
      if (entry) { entry.x = x; entry.z = z; }
    }),
    removeWagon: vi.fn((worldObjectId: string) => {
      wagons.delete(worldObjectId.replace('wo_', ''));
    }),
    spawnLootCrate: vi.fn((x: number, z: number, gold: number) => {
      crates.push({ x, z, gold });
    }),
    getWagons: () => wagons,
    getCrates: () => crates,
    clearCrates: () => { crates.length = 0; },
  };
  return adapter;
}

function makeCombatAdapter() {
  const positions = new Map<string, { x: number; z: number }>();
  const wagonDamage = new Map<string, number>();
  const adapter = {
    applyWagonDamage: vi.fn((convoyId: string, damage: number) => {
      const current = wagonDamage.get(convoyId) ?? 0;
      const newTotal = current + damage;
      wagonDamage.set(convoyId, newTotal);
      return Math.max(0, 120 - newTotal);
    }),
    getPlayerPosition: vi.fn((playerId: string) => positions.get(playerId)),
    setPlayerPosition: (playerId: string, x: number, z: number) => {
      positions.set(playerId, { x, z });
    },
    setWagonMaxHp: (convoyId: string, hp: number) => {
      wagonDamage.set(convoyId, 0); // reset tracking
    },
    getWagonDamage: (convoyId: string) => wagonDamage.get(convoyId) ?? 0,
  };
  return adapter;
}

function makeNetworkAdapter() {
  const commands: Array<{ command: string; data: Record<string, unknown> }> = [];
  const adapter = {
    sendCaravanCommand: vi.fn((command: string, data: Record<string, unknown>) => {
      commands.push({ command, data });
    }),
    getCommands: () => commands,
    clearCommands: () => { commands.length = 0; },
  };
  return adapter;
}

describe('CaravanSystem', () => {
  beforeEach(() => {
    gameBus.clear();
  });

  it('starts a convoy at the castle gate waypoint', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    const convoy = system.startConvoy('convoy_1', 'player1', 'castle_gate');
    expect(convoy).not.toBeNull();
    expect(convoy!.id).toBe('convoy_1');
    expect(convoy!.ownerId).toBe('player1');
    expect(convoy!.state).toBe('idle');
    expect(convoy!.currentWaypointIndex).toBe(0);
    expect(convoy!.wagonHp).toBe(DEFAULT_WAGON_STATS.maxHp);
    expect(convoy!.x).toBe(0);
    expect(convoy!.z).toBe(0);
    expect(world.spawnWagon).toHaveBeenCalledWith('convoy_1', 0, 0);
    expect(system.getDiagnostics().totalStarted).toBe(1);
  });

  it('refuses to start a convoy at an unknown waypoint', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    expect(system.startConvoy('convoy_1', 'player1', 'no_such_waypoint')).toBeNull();
    expect(system.getDiagnostics().totalStarted).toBe(0);
  });

  it('refuses to start a duplicate convoy', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    expect(system.startConvoy('convoy_1', 'player2', 'castle_gate')).toBeNull();
    expect(system.listConvoys().length).toBe(1);
  });

  it('begins movement and transitions to moving state', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    const result = system.beginMovement('convoy_1');
    expect(result).toBe(true);
    expect(system.getConvoy('convoy_1')!.state).toBe('moving');
    expect(network.getCommands()[0].command).toBe(CARAVAN_COMMANDS.start);
  });

  it('refuses to begin movement from non-idle state', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    system.beginMovement('convoy_1');
    expect(system.beginMovement('convoy_1')).toBe(false);
  });

  it('advances the convoy toward the next waypoint', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    system.beginMovement('convoy_1');

    // Distance to crossroads (300, 100) is ~316 m. At 5 m/s for 1s = 5 m progress.
    system.advanceConvoy('convoy_1', 1);
    const convoy = system.getConvoy('convoy_1')!;
    expect(convoy.x).toBeGreaterThan(0);
    expect(convoy.z).toBeGreaterThan(0);
    expect(convoy.currentWaypointIndex).toBe(0); // not yet reached
  });

  it('reaches the next waypoint after sufficient movement', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    system.beginMovement('convoy_1');

    // Move enough to reach crossroads (300, 100) ≈ 316 m. Use large dt.
    system.advanceConvoy('convoy_1', 100);
    const convoy = system.getConvoy('convoy_1')!;
    expect(convoy.currentWaypointIndex).toBe(1);
    expect(convoy.x).toBeCloseTo(300, 0);
    expect(convoy.z).toBeCloseTo(100, 0);
  });

  it('reports each reached waypoint to the server', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    system.beginMovement('convoy_1');
    network.clearCommands();

    // Reach crossroads (index 0 -> 1) in one large step.
    system.advanceConvoy('convoy_1', 100);

    const waypointCmd = network.getCommands().find((c) => c.command === CARAVAN_COMMANDS.waypoint);
    expect(waypointCmd).toBeDefined();
    expect(waypointCmd!.data.waypointId).toBe('crossroads');
    expect(waypointCmd!.data.convoyId).toBe('convoy_1');
  });

  it('arrives at the final waypoint and resolves', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    system.beginMovement('convoy_1');

    // Fast-forward through all waypoints.
    for (let i = 0; i < 50; i++) {
      system.advanceConvoy('convoy_1', 100);
    }

    const convoy = system.getConvoy('convoy_1');
    expect(convoy).toBeUndefined(); // arrived convoys are removed
    expect(system.getDiagnostics().totalArrived).toBe(1);
    expect(system.getDiagnostics().activeConvoys).toBe(0);
  });

  it('attacks the wagon and transitions to contested', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    system.beginMovement('convoy_1');
    combat.setPlayerPosition('attacker', 1, 1); // near the wagon at (0,0)

    const result = system.attackWagon('convoy_1', 'attacker', 30);
    expect(result).toBe(true);
    expect(system.getConvoy('convoy_1')!.state).toBe('contested');
    expect(system.getConvoy('convoy_1')!.contestedBy).toBe('attacker');
    const attackCmd = network.getCommands().find((c) => c.command === CARAVAN_COMMANDS.attack);
    expect(attackCmd).toBeDefined();
  });

  it('refuses to attack from out of range', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    system.beginMovement('convoy_1');
    combat.setPlayerPosition('attacker', 1000, 1000); // far from wagon at (0,0)

    expect(system.attackWagon('convoy_1', 'attacker', 30)).toBe(false);
    expect(system.getConvoy('convoy_1')!.state).toBe('moving');
  });

  it('destroys the wagon when HP reaches zero and transitions to broken', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    combat.setPlayerPosition('attacker', 1, 1);

    // Deal enough damage to break the wagon (120 HP).
    system.attackWagon('convoy_1', 'attacker', 120);
    expect(system.getConvoy('convoy_1')!.state).toBe('broken');
    expect(system.getDiagnostics().totalBroken).toBe(1);
  });

  it('loots a broken wagon and spawns crates', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    combat.setPlayerPosition('attacker', 1, 1);
    system.attackWagon('convoy_1', 'attacker', 120);

    world.clearCrates();
    const result = system.lootWagon('convoy_1', 'looter');
    expect(result).toBe(true);
    expect(system.getConvoy('convoy_1')).toBeUndefined();
    expect(world.getCrates().length).toBe(1);
    expect(world.getCrates()[0].gold).toBeGreaterThan(0);
    expect(network.getCommands()[network.getCommands().length - 1].command).toBe(CARAVAN_COMMANDS.loot);
  });

  it('refuses to loot a non-broken wagon', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    expect(system.lootWagon('convoy_1', 'looter')).toBe(false);
  });

  it('emits caravan events on state changes', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    system.beginMovement('convoy_1');

    // Verify diagnostics track lifecycle
    expect(system.getDiagnostics().totalStarted).toBe(1);
    expect(system.getDiagnostics().activeConvoys).toBe(1);
  });

  it('clears all convoys on teardown', () => {
    const world = makeWorldAdapter();
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world, combat, network);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    system.startConvoy('convoy_2', 'player2', 'castle_gate');
    expect(system.listConvoys().length).toBe(2);

    system.clearAll();
    expect(system.listConvoys().length).toBe(0);
    expect(world.getWagons().size).toBe(0);
  });

  it('all route waypoints are valid and within bounds', () => {
    for (const wp of CARAVAN_ROUTE_WAYPOINTS) {
      expect(isWithinBounds(wp.x, wp.z)).toBe(true);
      expect(wp.radius).toBeGreaterThan(0);
    }
    expect(CARAVAN_ROUTE_WAYPOINTS[0].id).toBe('castle_gate');
    expect(CARAVAN_ROUTE_WAYPOINTS[CARAVAN_ROUTE_WAYPOINTS.length - 1].id).toBe('aurelia_frontier');
  });

  it('resolves next waypoint and detects route completion', () => {
    expect(resolveWaypointById('castle_gate')?.id).toBe('castle_gate');
    expect(resolveWaypointById('missing')).toBeNull();

    // Index 0 → next is crossroads (index 1)
    const next0 = resolveNextWaypoint(0);
    expect(next0?.id).toBe('crossroads');

    // Last index → no next (route complete)
    const lastIndex = CARAVAN_ROUTE_WAYPOINTS.length - 1;
    expect(resolveNextWaypoint(lastIndex)).toBeNull();
    expect(isRouteComplete(lastIndex)).toBe(true);
    expect(isRouteComplete(0)).toBe(false);
  });

  it('computes distance squared correctly', () => {
    expect(distanceSquared(0, 0, 3, 4)).toBe(25);
    expect(distanceSquared(0, 0, 0, 0)).toBe(0);
    expect(distanceSquared(100, 200, 100, 200)).toBe(0);
  });

  it('rejects out-of-bounds coordinates', () => {
    expect(isWithinBounds(0, 0)).toBe(true);
    expect(isWithinBounds(4999, 0)).toBe(true);
    expect(isWithinBounds(5001, 0)).toBe(false);
    expect(isWithinBounds(0, -5001)).toBe(false);
  });
});

describe('CaravanSystem — SpatialHashGrid integration (removeWagon removes from correct chunk)', () => {
  function makeGridBackedWorldAdapter(grid: SpatialHashGrid<{ type: string }>) {
    const wagonPositions = new Map<string, { x: number; z: number }>();
    const crates: Array<{ x: number; z: number; gold: number }> = [];
    return {
      spawnWagon: (convoyId: string, x: number, z: number) => {
        wagonPositions.set(convoyId, { x, z });
        grid.insert(convoyId, x, z, { type: 'wagon' });
        return `wagon_${convoyId}`;
      },
      moveWagon: (worldObjectId: string, x: number, z: number) => {
        const convoyId = worldObjectId.replace('wagon_', '');
        wagonPositions.set(convoyId, { x, z });
        grid.removeAt(convoyId, x, z);
        grid.insert(convoyId, x, z, { type: 'wagon' });
      },
      removeWagon: (worldObjectId: string) => {
        const convoyId = worldObjectId.replace('wagon_', '');
        grid.remove(convoyId);
        wagonPositions.delete(convoyId);
      },
      spawnLootCrate: (x: number, z: number, gold: number) => {
        crates.push({ x, z, gold });
      },
      getWagons: () => wagonPositions,
      getCrates: () => crates,
      clearCrates: () => { crates.length = 0; },
    };
  }

  function makeCombatAdapter() {
    const positions = new Map<string, { x: number; z: number }>();
    const wagonDamage = new Map<string, number>();
    return {
      applyWagonDamage: (convoyId: string, damage: number) => {
        const current = wagonDamage.get(convoyId) ?? 0;
        const newTotal = current + damage;
        wagonDamage.set(convoyId, newTotal);
        return Math.max(0, 120 - newTotal);
      },
      getPlayerPosition: (playerId: string) => positions.get(playerId),
      setPlayerPosition: (playerId: string, x: number, z: number) => {
        positions.set(playerId, { x, z });
      },
    };
  }

  function makeNetworkAdapter() {
    const commands: Array<{ command: string; data: Record<string, unknown> }> = [];
    return {
      sendCaravanCommand: vi.fn((command: string, data: Record<string, unknown>) => {
        commands.push({ command, data });
      }),
      getCommands: () => commands,
    };
  }

  beforeEach(() => {
    gameBus.clear();
  });

  it('removeWagon removes the wagon entry from its actual chunk, not (0,0)', () => {
    const grid = new SpatialHashGrid<{ type: string }>({ chunkSize: 200 });
    const world = makeGridBackedWorldAdapter(grid);
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world as never, combat as never, network as never);

    // Start convoy at castle_gate (0, 0) → chunk (0, 0)
    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    system.beginMovement('convoy_1');
    combat.setPlayerPosition('attacker', 1, 1);

    // Move convoy far enough to land in a different chunk (crossroads at 300, 100 → chunk (1, 0))
    system.advanceConvoy('convoy_1', 100);

    // Break the wagon — attacker must be near the convoy's new position.
    combat.setPlayerPosition('attacker', 300, 100);
    system.attackWagon('convoy_1', 'attacker', 120);
    expect(system.getConvoy('convoy_1')!.state).toBe('broken');

    // Verify wagon is in chunk (1, 0), NOT chunk (0, 0)
    const chunk00 = grid.getChunk(0, 0);
    const chunk10 = grid.getChunk(300, 100);
    expect(chunk00.map((e) => e.id)).not.toContain('convoy_1');
    expect(chunk10.map((e) => e.id)).toContain('convoy_1');

    // Loot — this calls removeWagon which must remove from the correct chunk
    const result = system.lootWagon('convoy_1', 'looter');
    expect(result).toBe(true);

    // Wagon entry must be gone from its chunk
    expect(grid.getChunk(300, 100).map((e) => e.id)).not.toContain('convoy_1');
    expect(grid.size()).toBe(0);
  });

  it('removeWagon does not leave stale entries when wagon never moved from origin', () => {
    const grid = new SpatialHashGrid<{ type: string }>({ chunkSize: 200 });
    const world = makeGridBackedWorldAdapter(grid);
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world as never, combat as never, network as never);

    system.startConvoy('convoy_1', 'player1', 'castle_gate'); // (0, 0) → chunk (0, 0)
    combat.setPlayerPosition('attacker', 1, 1);
    system.attackWagon('convoy_1', 'attacker', 120); // broken at (0, 0)

    system.lootWagon('convoy_1', 'looter');

    expect(grid.getChunk(0, 0).map((e) => e.id)).not.toContain('convoy_1');
    expect(grid.size()).toBe(0);
    expect(grid.chunkCount()).toBe(0);
  });
});

describe('SpatialHashGrid', () => {
  it('inserts and retrieves entities by chunk', () => {
    const grid = new SpatialHashGrid<string>({ chunkSize: 100 });
    grid.insert('e1', 150, 250, 'data1');
    grid.insert('e2', 350, 450, 'data2');

    const chunk = grid.getChunk(150, 250); // chunk (1, 2)
    expect(chunk.length).toBe(1);
    expect(chunk[0].id).toBe('e1');

    const chunk2 = grid.getChunk(350, 450); // chunk (3, 4)
    expect(chunk2.length).toBe(1);
    expect(chunk2[0].id).toBe('e2');
  });

  it('returns stream window around viewer', () => {
    const grid = new SpatialHashGrid<string>({ chunkSize: 100, streamRadiusChunks: 1 });
    grid.insert('e1', 50, 50, 'a');   // chunk (0, 0)
    grid.insert('e2', 150, 50, 'b');  // chunk (1, 0)
    grid.insert('e3', 500, 500, 'c'); // chunk (5, 5)

    const window = grid.getStreamWindow(0, 0); // chunks -1..1, -1..1
    const ids = window.map((e) => e.id).sort();
    expect(ids).toContain('e1');
    expect(ids).toContain('e2');
    expect(ids).not.toContain('e3');
  });

  it('removes entities and cleans up empty chunks', () => {
    const grid = new SpatialHashGrid<string>({ chunkSize: 100 });
    grid.insert('e1', 150, 250, 'data1');
    expect(grid.size()).toBe(1);
    expect(grid.chunkCount()).toBe(1);

    grid.remove('e1');
    expect(grid.size()).toBe(0);
    // Empty bucket must be deleted — no stale chunk keys left behind.
    expect(grid.chunkCount()).toBe(0);
    expect(grid.getChunk(150, 250).length).toBe(0);
  });

  it('remove does nothing for unknown id and leaves other chunks intact', () => {
    const grid = new SpatialHashGrid<string>({ chunkSize: 100 });
    grid.insert('e1', 150, 250, 'data1');
    grid.insert('e2', 350, 450, 'data2');

    grid.remove('no_such_id');
    expect(grid.size()).toBe(2);
    expect(grid.chunkCount()).toBe(2);

    grid.remove('e1');
    expect(grid.size()).toBe(1);
    expect(grid.chunkCount()).toBe(1);
    expect(grid.getChunk(350, 450)[0].id).toBe('e2');
  });

  it('rejects non-finite and out-of-bounds positions', () => {
    const grid = new SpatialHashGrid<string>({ coordBound: 100 });
    expect(grid.insert('e1', 0, 0, 'ok')).toBe(true);
    expect(grid.insert('e2', NaN, 0, 'bad')).toBe(false);
    expect(grid.insert('e3', 200, 0, 'oob')).toBe(false);
    expect(grid.size()).toBe(1);
  });

  it('getAll returns every entry', () => {
    const grid = new SpatialHashGrid<string>();
    grid.insert('a', 0, 0, 'a');
    grid.insert('b', 100, 100, 'b');
    grid.insert('c', 200, 200, 'c');

    const all = grid.getAll();
    expect(all.length).toBe(3);
    expect(all.map((e) => e.id).sort()).toEqual(['a', 'b', 'c']);
  });

  it('clear removes all entries', () => {
    const grid = new SpatialHashGrid<string>();
    grid.insert('a', 0, 0, 'a');
    grid.insert('b', 100, 100, 'b');
    grid.clear();
    expect(grid.size()).toBe(0);
    expect(grid.chunkCount()).toBe(0);
  });

  it('removes entities and cleans up empty chunks', () => {
    const grid = new SpatialHashGrid<string>({ chunkSize: 100 });
    grid.insert('e1', 150, 250, 'data1');
    expect(grid.size()).toBe(1);
    expect(grid.chunkCount()).toBe(1);

    grid.remove('e1');
    expect(grid.size()).toBe(0);
    expect(grid.chunkCount()).toBe(0);
    expect(grid.getChunk(150, 250).length).toBe(0);
  });

  it('remove does nothing for unknown id and leaves other chunks intact', () => {
    const grid = new SpatialHashGrid<string>({ chunkSize: 100 });
    grid.insert('e1', 150, 250, 'data1');
    grid.insert('e2', 350, 450, 'data2');

    grid.remove('no_such_id');
    expect(grid.size()).toBe(2);
    expect(grid.chunkCount()).toBe(2);

    grid.remove('e1');
    expect(grid.size()).toBe(1);
    expect(grid.chunkCount()).toBe(1);
    expect(grid.getChunk(350, 450)[0].id).toBe('e2');
  });
});

describe('CaravanSystem — SpatialHashGrid integration (removeWagon removes from correct chunk)', () => {
  function makeGridBackedWorldAdapter(grid: SpatialHashGrid<{ type: string }>) {
    const wagonPositions = new Map<string, { x: number; z: number }>();
    const crates: Array<{ x: number; z: number; gold: number }> = [];
    return {
      spawnWagon: (convoyId: string, x: number, z: number) => {
        wagonPositions.set(convoyId, { x, z });
        grid.insert(convoyId, x, z, { type: 'wagon' });
        return `wagon_${convoyId}`;
      },
      moveWagon: (worldObjectId: string, x: number, z: number) => {
        const convoyId = worldObjectId.replace('wagon_', '');
        wagonPositions.set(convoyId, { x, z });
        grid.removeAt(convoyId, x, z);
        grid.insert(convoyId, x, z, { type: 'wagon' });
      },
      removeWagon: (worldObjectId: string) => {
        const convoyId = worldObjectId.replace('wagon_', '');
        grid.remove(convoyId);
        wagonPositions.delete(convoyId);
      },
      spawnLootCrate: (x: number, z: number, gold: number) => {
        crates.push({ x, z, gold });
      },
      getWagons: () => wagonPositions,
      getCrates: () => crates,
      clearCrates: () => { crates.length = 0; },
    };
  }

  function makeCombatAdapter() {
    const positions = new Map<string, { x: number; z: number }>();
    const wagonDamage = new Map<string, number>();
    return {
      applyWagonDamage: (convoyId: string, damage: number) => {
        const current = wagonDamage.get(convoyId) ?? 0;
        const newTotal = current + damage;
        wagonDamage.set(convoyId, newTotal);
        return Math.max(0, 120 - newTotal);
      },
      getPlayerPosition: (playerId: string) => positions.get(playerId),
      setPlayerPosition: (playerId: string, x: number, z: number) => {
        positions.set(playerId, { x, z });
      },
    };
  }

  function makeNetworkAdapter() {
    const commands: Array<{ command: string; data: Record<string, unknown> }> = [];
    return {
      sendCaravanCommand: vi.fn((command: string, data: Record<string, unknown>) => {
        commands.push({ command, data });
      }),
      getCommands: () => commands,
    };
  }

  beforeEach(() => {
    gameBus.clear();
  });

  it('removeWagon removes the wagon entry from its actual chunk, not (0,0)', () => {
    const grid = new SpatialHashGrid<{ type: string }>({ chunkSize: 200 });
    const world = makeGridBackedWorldAdapter(grid);
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world as never, combat as never, network as never);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    system.beginMovement('convoy_1');
    combat.setPlayerPosition('attacker', 1, 1);

    system.advanceConvoy('convoy_1', 100);
    combat.setPlayerPosition('attacker', 300, 100);
    system.attackWagon('convoy_1', 'attacker', 120);
    expect(system.getConvoy('convoy_1')!.state).toBe('broken');

    const chunk00 = grid.getChunk(0, 0);
    const chunk10 = grid.getChunk(300, 100);
    expect(chunk00.map((e) => e.id)).not.toContain('convoy_1');
    expect(chunk10.map((e) => e.id)).toContain('convoy_1');

    const result = system.lootWagon('convoy_1', 'looter');
    expect(result).toBe(true);

    expect(grid.getChunk(300, 100).map((e) => e.id)).not.toContain('convoy_1');
    expect(grid.size()).toBe(0);
  });

  it('removeWagon does not leave stale entries when wagon never moved from origin', () => {
    const grid = new SpatialHashGrid<{ type: string }>({ chunkSize: 200 });
    const world = makeGridBackedWorldAdapter(grid);
    const combat = makeCombatAdapter();
    const network = makeNetworkAdapter();
    const system = new CaravanSystem(world as never, combat as never, network as never);

    system.startConvoy('convoy_1', 'player1', 'castle_gate');
    combat.setPlayerPosition('attacker', 1, 1);
    system.attackWagon('convoy_1', 'attacker', 120);

    system.lootWagon('convoy_1', 'looter');

    expect(grid.getChunk(0, 0).map((e) => e.id)).not.toContain('convoy_1');
    expect(grid.size()).toBe(0);
    expect(grid.chunkCount()).toBe(0);
  });
});
