/**
 * B3 — the `/metrics` route and the server-side wiring behind it.
 *
 * THE CLAIM BEING PROVEN
 * ----------------------
 * That the metrics endpoint EXISTS, that it is reachable, and that the
 * things behind it are WIRED rather than merely CONSTRUCTED:
 *
 *   · the route is registered on the express app;
 *   · the handler emits the Prometheus text exposition, uncached;
 *   · a session that starts is REGISTERED with the metrics registry and its
 *     tick is TIMED — a histogram that is empty because the timer was never
 *     installed is not "a fast tick", and the difference has to be visible.
 *
 * THE MOCKS
 * ---------
 * `express`, `ws` and `http` are mocked, exactly as
 * `test/server/ServerIndexHelpers.test.ts` does, so importing
 * `server/src/index.ts` does not bind a port. NO PORT IS EVER BOUND HERE —
 * the lead runs the live server on 8080 in the main tree, and this suite
 * never listens on anything.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => {
  process.env.SERVER_HTTP_URL = 'https://demo-lzj1.onrender.com/';
  process.env.RENDER_EXTERNAL_URL = '';
  process.env.ALLOWED_ORIGINS = '';
  // The data root, so the file-based store does not create directories in the
  // repository while this suite runs.
  process.env.GAME_DATA_DIR = process.env.GAME_DATA_DIR
    ?? `${process.env.TEMP ?? 'C:/Temp'}/kilo-b3-metrics-test`;
  return null;
});

vi.mock('express', () => {
  const app = {
    use: vi.fn(),
    get: vi.fn(),
    post: vi.fn(),
    set: vi.fn(),
    static: vi.fn(() => app),
  }
  const router = {
    use: vi.fn(),
    get: vi.fn(),
    post: vi.fn(),
    delete: vi.fn(),
    put: vi.fn(),
  }
  // `Object.assign` rather than three separate assignments onto the mock
  // function: assigning a property onto a `vi.fn()` is a type error, because
  // the mock's type is the FUNCTION's type and it has no such member.
  // `Object.assign` returns the intersection, so the mock keeps its call
  // signature AND its statics, with no `any` anywhere.
  const express = Object.assign(vi.fn(() => app), {
    json: vi.fn(() => vi.fn()),
    static: app.static,
    Router: vi.fn(() => router),
  })
  return { default: express, Router: express.Router }
})

vi.mock('ws', () => {
  // A STATIC FIELD, not an assignment after the class body: `WebSocket.OPEN`
  // is a member of the class, and the type says so.
  class WebSocket {
    static OPEN = 1
  }
  class WebSocketServer {
    on = vi.fn()
    constructor(_opts: unknown) {}
  }
  return { WebSocketServer, WebSocket }
})

vi.mock('http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('http')>()
  return {
    ...actual,
    createServer: vi.fn(() => ({ listen: vi.fn() })),
  }
})

/**
 * The state the mocks share.
 *
 * HOISTED, because a `vi.mock` factory runs when the mocked module is first
 * IMPORTED — which happens while the static import of `server/src/index` is
 * being evaluated — and that is BEFORE this module's own body has run. A
 * plain `const` would still be in its temporal dead zone at that point, and
 * the mock factory would throw "Cannot access before initialization". This is
 * exactly the class of bug the wave's rule about "a guard that scans must
 * PROVE IT MATCHED" is about: the failure is loud, but it is loud in a place
 * that has nothing to do with the thing being tested.
 */
const { sessionState, lobbyHooks } = vi.hoisted(() => ({
  sessionState: {
    started: [] as string[],
    ticks: 0,
    diagnostics: {
      sessionId: 'room_1',
      tickRate: 60,
      tick: 7,
      actorRuntime: { trackedActors: 3 },
      frontierPack: { mobCount: 42, zoneCount: 2 },
      frontierPackSender: { bytesPerSecond: 512, snapshotHz: 20 },
      frontierPackAoi: { deliveredRatio: 0.5, estimatedBytes: 100 },
      serverVisibility: { probe: { rayCount: 4 } },
      quests: { active: 1 },
      worldObjectCommands: { accepted: 2, rejected: 0 },
      averageBytesPerSnapshot: 1000,
      snapshotsSent: 10,
      worldObjectCount: 5,
      heldWorldObjectCount: 1,
    } as Record<string, unknown>,
  },
  lobbyHooks: {
    onGameStart: null as null | ((room: unknown) => void),
  },
}));

vi.mock('../../server/src/core/GameSession', () => ({
  GameSession: class {
    constructor(public room: { id: string }, public tickRate: number) {}
    getProtocolHandshake() { return { collisionAuthority: { version: 1, checksum: 'ok' }, snapshotSchemaVersion: 1 } }
    start() { sessionState.started.push(this.room.id); }
    addPlayer(_ws: unknown, _id: string, _name: string, _appearance: unknown) {}
    addBots(_count: number) {}
    seedWorldObjects(_objects: unknown[]) { return 0; }
    stop() {}
    isPersistentWorld() { return false }
    getPlayerCount() { return 2 }
    getEntityCount() { return 11 }
    getNetworkDiagnostics() { return sessionState.diagnostics }
    /** The real thing has a private tick; the mock has a public one. */
    _gameTick(this: { ticks: number }) { this.ticks += 1; }
  },
  sanitizePlayerAppearancePayload: vi.fn((value: unknown) => (typeof value === 'object' && value ? value as Record<string, unknown> : null)),
}))

/** The lobby mock keeps the onGameStart callback so the test can fire it. */
vi.mock('../../server/src/system/LobbyManager', () => ({
  LobbyManager: class {
    onGameStart = vi.fn((fn: (room: unknown) => void) => { lobbyHooks.onGameStart = fn; })
    listRooms = vi.fn(() => [])
    getRoom = vi.fn(() => undefined)
    getOrCreateRoom = vi.fn(() => ({ id: 'auto', selectedMap: 'map_default', selectedMode: 'ffa', players: new Map(), maxPlayers: 8, status: 'waiting', killLimit: 10, roundDurationSec: 180 }))
  }
}))

vi.mock('../../server/src/collision/CollisionAuthoritySystem', () => ({
  CollisionAuthoritySystem: class {
    constructor(_mapId: string, _roomId: string) {}
    getHandshake() { return { version: 1, checksum: 'abc' } }
    getDiagnostics() { return { status: 'ok', active: true, metrics: { staticColliderCount: 3 } } }
  },
}))

vi.mock('../../server/src/system/InventoryManager', () => ({
  setInventoryPersistence: vi.fn(),
  inventoryManager: {
    getOrCreate: vi.fn(() => ({})),
    evict: vi.fn(),
    giveItem: vi.fn(() => ({ ok: false, reason: 'unreachable in this test' })),
    giveInstance: vi.fn(() => ({ ok: false, reason: 'unreachable in this test' })),
    getDiagnostics: vi.fn(() => ({
      status: 'ok',
      active: true,
      metrics: { cachedInventories: 2, mutationCount: 7, diskWriteCount: 1 },
    })),
  },
}))

vi.mock('../../server/src/snapshot/SnapshotContract', () => ({ SNAPSHOT_SCHEMA_VERSION: 1 }))
vi.mock('../../server/src/data/itemCatalog', () => ({ ITEM_CATALOG: [] }))

import express from 'express';
import { serverMetrics } from '../../server/src/system/RuntimeMetricsStore';
// The static import is what makes the module's side effects — the express app
// and its routes — exist before the first assertion. Importing it lazily
// inside a test would mean the first case ran against an app that had not
// been built yet.
import { startServerInstrumentation } from '../../server/src/index';
import '../../server/src/index';

interface MockApp {
  get: { mock: { calls: unknown[][] } };
  post: { mock: { calls: unknown[][] } };
}

function app(): MockApp {
  const value = vi.mocked(express).mock.results[0]?.value as unknown as MockApp | undefined;
  expect(value, 'express() was never called while loading server/src/index').toBeTruthy();
  return value!;
}

function routeHandler(path: string): (req: unknown, res: unknown) => void {
  const call = app().get.mock.calls.find((args) => String(args[0]) === path);
  // PROVE IT MATCHED. A lookup that finds nothing must fail HERE, not
  // quietly hand `undefined` to the next line.
  expect(call, `${path} is not registered on the express app`).toBeDefined();
  return call![1] as (req: unknown, res: unknown) => void;
}

function fakeResponse() {
  return {
    setHeader: vi.fn(),
    send: vi.fn(),
    json: vi.fn(),
  };
}

describe('the /metrics endpoint', () => {
  beforeEach(() => {
    serverMetrics.reset();
  });

  it('is registered on the express app', () => {
    const paths = app().get.mock.calls.map((args) => String(args[0]));
    expect(paths).toContain('/metrics');
  });

  it('answers with the Prometheus text exposition, and never from a cache', () => {
    const handler = routeHandler('/metrics');
    const res = fakeResponse();

    handler({}, res);

    // A scrape that can be served from a cache is a scrape of a world that
    // no longer exists.
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');

    expect(res.send).toHaveBeenCalledTimes(1);
    const body = res.send.mock.calls[0]?.[0] as string;
    expect(typeof body).toBe('string');
    expect(body.length).toBeGreaterThan(0);
    // The families B4's harness scrapes.
    expect(body).toContain('# TYPE game_server_tick_duration_ms summary');
    expect(body).toContain('game_server_sessions');
    expect(body).toContain('game_server_process_resident_memory_bytes');
    expect(body).toContain('game_server_event_loop_lag_ms');
  });

  it('publishes the diagnostics collectors', () => {
    const handler = routeHandler('/metrics');
    const res = fakeResponse();
    handler({}, res);

    const body = res.send.mock.calls[0]?.[0] as string;
    // The process-wide collector, and the per-session ones.
    expect(body).toContain('collector="inventory"');
    expect(body).toContain('path="metrics.cachedInventories"');
  });
});

describe('the /status endpoint publishes the collectors too', () => {
  it('carries the inventory collector and the instrumentation state', () => {
    const handler = routeHandler('/status');
    const res = fakeResponse();
    handler({}, res);

    const payload = res.json.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload).toBeTruthy();
    const diagnostics = payload.diagnostics as Record<string, unknown>;
    expect(diagnostics.inventory).toBeTruthy();
    expect((diagnostics.inventory as { metrics: { cachedInventories: number } }).metrics.cachedInventories).toBe(2);

    const instrumentation = payload.instrumentation as Record<string, unknown>;
    expect(instrumentation).toBeTruthy();
    expect(instrumentation.bandwidth).toBeTruthy();
  });
});

describe('a started session is WIRED into the metrics, not merely constructed', () => {
  afterEach(() => {
    serverMetrics.reset();
  });

  it('registers the session and TIMES its tick', () => {
    // The lobby's start callback is what actually creates a session.
    expect(lobbyHooks.onGameStart, 'the lobby never registered its start callback').toBeTruthy();

    lobbyHooks.onGameStart!({
      id: 'room_wired',
      selectedMap: 'aurelia_frontier',
      selectedMode: 'ffa',
      players: new Map(),
      botCount: 0,
      persistent: false,
      stagedWorldObjects: new Map(),
    });

    const metrics = serverMetrics.getSessionMetrics().find((entry) => entry.sessionId === 'room_wired');
    expect(metrics, 'the session was never registered with the metrics registry').toBeTruthy();
    // The timer MATCHED the session's tick method.
    expect(metrics!.tickInstrumented).toBe(true);
    expect(metrics!.tickInstrumentationReason).toContain('tick timing installed');
  });
});

describe('the collector is TICKED, not merely constructed', () => {
  it('runs on its own timer once it is started', async () => {
    serverMetrics.reset();
    const handle = startServerInstrumentation();
    try {
      // The collection interval is one second; wait long enough for at least
      // one tick of it. A collector that was BUILT and never TICKED would
      // leave the count at zero, and the difference between "the server has
      // no metrics" and "the metrics have not been collected yet" is exactly
      // what this count is for.
      await new Promise((resolve) => setTimeout(resolve, 1400));
      expect(serverMetrics.getCollectionCount()).toBeGreaterThan(0);
      // And the event-loop sampler, started by the same call, is feeding it.
      expect(serverMetrics.getEventLoopLag().count).toBeGreaterThan(0);
    } finally {
      handle.stop();
    }
  });

  it('collects synchronously when asked, and reports the collection', () => {
    serverMetrics.reset();
    const handle = startServerInstrumentation();
    try {
      handle.collect();
      expect(serverMetrics.getCollectionCount()).toBe(1);
    } finally {
      handle.stop();
    }
  });

  it('puts the console back when it is stopped', () => {
    const before = console.log;
    const handle = startServerInstrumentation();
    expect(console.log, 'the governor was never installed').not.toBe(before);
    handle.stop();
    expect(console.log).toBe(before);
  });
});
