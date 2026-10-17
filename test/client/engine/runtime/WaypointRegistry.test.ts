import { describe, expect, it } from 'vitest';
import { FRONTIER_WAYPOINTS, FRONTIER_WAYPOINT_IDS, isWaypointId, nearestWaypoint } from '@shared/contracts';

describe('Frontier waypoints (M6: world waypoints on Aurelia)', () => {
  it('has more than one waypoint', () => {
    expect(FRONTIER_WAYPOINTS.length).toBeGreaterThan(1);
  });

  it('has unique ids', () => {
    const ids = FRONTIER_WAYPOINTS.map((wp) => wp.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every id is in FRONTIER_WAYPOINT_IDS', () => {
    for (const wp of FRONTIER_WAYPOINTS) {
      expect(FRONTIER_WAYPOINT_IDS.includes(wp.id)).toBe(true);
    }
  });

  it('isWaypointId accepts known ids and rejects unknown ones', () => {
    for (const wp of FRONTIER_WAYPOINTS) {
      expect(isWaypointId(wp.id)).toBe(true);
    }
    expect(isWaypointId('waypoint_does_not_exist')).toBe(false);
  });

  it('every waypoint has a positive radius and a model key', () => {
    for (const wp of FRONTIER_WAYPOINTS) {
      expect(wp.radius).toBeGreaterThan(0);
      expect(wp.modelKey).toBeTruthy();
      expect(wp.modelKey).toMatch(/^model_/);
    }
  });

  it('nearestWaypoint returns null outside all rings', () => {
    expect(nearestWaypoint(99999, 99999)).toBeNull();
  });

  it('nearestWaypoint returns the waypoint at its own coordinates', () => {
    for (const wp of FRONTIER_WAYPOINTS) {
      expect(nearestWaypoint(wp.x, wp.z)?.id).toBe(wp.id);
    }
  });

  it('names the expected settlements', () => {
    const names = FRONTIER_WAYPOINTS.map((wp) => wp.name);
    expect(names).toContain('Crownspire Citadel');
    expect(names).toContain('Willowmere');
    expect(names).toContain('Emberfall');
    expect(names).toContain('Greenford');
    expect(names).toContain('Verdant Hollow');
    expect(names).toContain('Bergkloster');
    expect(names).toContain('Elder Reach');
    expect(names).toContain('Grey Harbour');
    expect(names).toContain('Skyclasp Sunspire');
  });
});
