import { describe, expect, it } from 'vitest';
import {
  checkWorldPresence,
  DEFAULT_FRONTIER_HUB_EXPECTATIONS,
  type WorldPresenceSnapshot,
} from '../../client/src/4-runtime/diagnostics/debug/worldPresence';

const full: WorldPresenceSnapshot = {
  cityBuildings: 7, waterBodies: 1, npcs: 12, mountsAvailable: true,
  gliderAvailable: true, mobMeshFactory: true, crossOriginIsolated: true,
};

describe('worldPresence (P6)', () => {
  it('ok when the snapshot meets all frontier-hub expectations', () => {
    const r = checkWorldPresence(full);
    expect(r.ok).toBe(true);
    expect(r.missing).toEqual([]);
  });

  it('names each missing piece instead of failing silently', () => {
    const r = checkWorldPresence({ ...full, cityBuildings: 0, waterBodies: 0, npcs: 0, gliderAvailable: false });
    expect(r.ok).toBe(false);
    expect(r.missing).toContain('cityBuildings(0<1)');
    expect(r.missing).toContain('waterBodies(0<1)');
    expect(r.missing).toContain('npcs(0<1)');
    expect(r.missing).toContain('gliderAvailable');
    expect(r.missing).not.toContain('mountsAvailable'); // still present
  });

  it('honours a relaxed expectation (mount not required)', () => {
    const r = checkWorldPresence({ ...full, mountsAvailable: false }, { ...DEFAULT_FRONTIER_HUB_EXPECTATIONS, requireMount: false });
    expect(r.ok).toBe(true);
    expect(r.missing).toEqual([]);
  });

  it('crossOriginIsolated is reported but not required for ok by default', () => {
    const r = checkWorldPresence({ ...full, crossOriginIsolated: false });
    // presence can be fine even when not isolated; the flag is informational here
    expect(r.ok).toBe(true);
  });
});
