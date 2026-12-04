/**
 * The per-tick snapshot audit streams must be SILENT by default — the
 * unconditional versions filled a 19 GB disk in two days on a persistent
 * frontier that ticks forever, and took the production server down with it.
 *
 * The flag is read at module load, so each case resets the module registry
 * and imports fresh — the same discipline the `SNAPSHOT_ENTITY_DELTA` switch
 * documents.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiagnosticsHelper as DiagnosticsHelperType } from '../../server/src/session/DiagnosticsHelper';

const ORIGINAL = process.env.SNAPSHOT_AUDIT;

async function loadHelper(): Promise<typeof DiagnosticsHelperType> {
  vi.resetModules();
  const module = await import('../../server/src/session/DiagnosticsHelper');
  return module.DiagnosticsHelper;
}

function calls(name: string, spy: ReturnType<typeof vi.spyOn>): number {
  return spy.mock.calls.filter((call: unknown[]) => String(call[0]).includes(name)).length;
}

describe('DiagnosticsHelper — the per-tick audit is off by default', () => {
  beforeEach(() => {
    delete process.env.SNAPSHOT_AUDIT;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (ORIGINAL === undefined) delete process.env.SNAPSHOT_AUDIT;
    else process.env.SNAPSHOT_AUDIT = ORIGINAL;
  });

  it('logs nothing per tick when the flag is unset', async () => {
    const helper = await loadHelper();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    const entities = new Map([['mob_1', { id: 'mob_1', type: 'mob' } as never]]);
    helper.dumpWorldState(100, entities, new Map(), new Map(), 'PRE_BROADCAST');
    helper.logSnapshotAudit('world_delta', 100, [{ id: 'mob_1', type: 'mob' } as never], []);

    expect(log).not.toHaveBeenCalled();
  });

  it('streams the full audit when SNAPSHOT_AUDIT=1', async () => {
    process.env.SNAPSHOT_AUDIT = '1';
    const helper = await loadHelper();
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    helper.dumpWorldState(100, new Map([['mob_1', { id: 'mob_1', type: 'mob' } as never]]), new Map(), new Map(), 'PRE_BROADCAST');
    expect(calls('SERVER_STATE_DUMP', log)).toBe(1);

    helper.logSnapshotAudit('world_delta', 101, [{ id: 'mob_1', type: 'mob' } as never], []);
    expect(calls('ServerSnapshotAudit', log)).toBe(1);
  });

  it('reports an empty world once, not every tick, with the audit off', async () => {
    const helper = await loadHelper();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    // 600 ticks' worth of empty snapshots — the shape that produced 16 GB.
    for (let tick = 0; tick < 600; tick += 1) {
      helper.logSnapshotAudit('world_delta', tick, [], []);
    }

    expect(calls('WorldState is empty', error)).toBe(1);
    expect(error.mock.calls[0]?.[1]).toMatchObject({ note: expect.stringContaining('throttled') });
  });
});
