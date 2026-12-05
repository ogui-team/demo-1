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

/**
 * BUG-002: the per-second `[DOD_STATUS]` stream must be OFF by default.
 *
 * `KernelMovementIntegration.tick()` logged `Ammo … Pos …` once per second for
 * the entire session, forever — the console is unreadable inside a minute of
 * play, and the line is exactly what a playtester reads as "hardcoded debug
 * text". The gate is `DiagnosticLogFlags` (default OFF), so the tick path is
 * silent unless a developer asks for it.
 *
 * Mutation-checked: deleting the `isDodStatusLogEnabled()` guard in the tick
 * fails the first case (5 seconds of simulated play produce 5 log lines), and
 * deleting the accumulator reset fails the "cadence" case.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@engine/core/public-api', () => {
  const createEntity = vi.fn(() => 123);
  const entities = {
    createEntity,
    setNetworkId: vi.fn(),
    getHandleByNetworkId: vi.fn(() => null),
    getDenseIndex: vi.fn(() => 0),
    activeCount: 0,
  };

  return {
    initTransactionalKernel: vi.fn(() => ({
      kernel: {
        createEntity: vi.fn(() => 123),
        entities,
        positions: {},
        velocities: {},
        inventories: {
          getAmmo: vi.fn(() => 30),
        },
        healths: {},
        abilities: {},
        addSystem: vi.fn(),
        tickOnce: vi.fn(),
        getEntityKinematics: vi.fn(() => ({
          position: { x: 1, y: 2, z: 3 },
          velocity: { x: 0, y: 0, z: 0 },
          speed: 0,
        })),
      },
      transactional: {},
    })),
    MovementIntegrateSystem: class { constructor(_: any) {} },
    InventorySystem: class { constructor(_: any) {} },
    EntityMigrationSystem: class { constructor(_: any) {} },
    ComponentMapper: class { constructor(_: any) {} },
    SnapshotReader: class { constructor(_: any) {} },
    SnapshotWriter: class { constructor() {} },
    GameplayCommandBridge: class { constructor(_: any, __: any) {} },
    DamageNumberUISystem: class { constructor(_: any) {} },
    DummyEnemySystem: class { constructor(_: any) {} },
    gameBus: { on: vi.fn(), emit: vi.fn() },
  };
});

vi.mock('../../../../client/src/engine/render/MeshBindingTable', () => ({
  MeshBindingTable: class {
    constructor() {}
    rebind = vi.fn(() => true)
    updateHandle = vi.fn()
  },
}));

vi.mock('../../../../client/src/engine/diagnostics/BaselineCapture', () => ({
  exposeBaselineCapture: vi.fn(),
}));

type IntegrationModule = typeof import('../../../../client/src/4-runtime/runtime/bootstrap/KernelMovementIntegration');

const ORIGINAL_DOD = process.env.DOD_STATUS_LOG;

async function loadIntegration(): Promise<IntegrationModule> {
  vi.resetModules();
  return import('../../../../client/src/4-runtime/runtime/bootstrap/KernelMovementIntegration');
}

/** One second of play, at the tick cadence the engine actually runs. */
function playOneSecond(integration: InstanceType<IntegrationModule['KernelMovementIntegration']>): void {
  for (let frame = 0; frame < 60; frame += 1) {
    integration.tick(1 / 60);
  }
}

function dodStatusLines(log: ReturnType<typeof vi.spyOn>): number {
  return log.mock.calls.filter((call: unknown[]) => String(call[0]).includes('[DOD_STATUS]')).length;
}

describe('KernelMovementIntegration — the per-second status line is gated', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.DOD_STATUS_LOG;
    document.body.innerHTML = '<canvas id="canvas"></canvas>';
  });

  afterEach(() => {
    if (ORIGINAL_DOD === undefined) delete process.env.DOD_STATUS_LOG;
    else process.env.DOD_STATUS_LOG = ORIGINAL_DOD;
  });

  it('writes no [DOD_STATUS] line during a five-second session with no flag set', async () => {
    const { KernelMovementIntegration } = await loadIntegration();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const integration = new KernelMovementIntegration();
    integration.ensurePlayerHandle('player1', 1, 2, 3);
    for (let second = 0; second < 5; second += 1) playOneSecond(integration);

    expect(dodStatusLines(log)).toBe(0);
  });

  it('streams the line once per second when DOD_STATUS_LOG=1', async () => {
    process.env.DOD_STATUS_LOG = '1';
    const { KernelMovementIntegration } = await loadIntegration();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const integration = new KernelMovementIntegration();
    integration.ensurePlayerHandle('player1', 1, 2, 3);
    for (let second = 0; second < 5; second += 1) playOneSecond(integration);

    expect(dodStatusLines(log)).toBe(5);
  });

  it('keeps the accumulator bounded while the stream is off', async () => {
    // The gate wraps the LOG, not the accumulator reset: an accumulator that
    // only resets inside the gated branch grows without bound for the whole
    // session and loses precision on floats.
    const { KernelMovementIntegration } = await loadIntegration();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const integration = new KernelMovementIntegration();
    integration.ensurePlayerHandle('player1', 1, 2, 3);
    for (let second = 0; second < 60; second += 1) playOneSecond(integration);

    expect((integration as unknown as { dodStatusAccumulator: number }).dodStatusAccumulator).toBeLessThan(1);
  });
});
