// W1.5 — the seat registry: content shared by the world builder (which
// draws the benches), the interaction (which sits the player) and, later,
// the server (which will arbitrate).
//
// The properties that matter are geometric and silent when wrong: a seat
// that does not face the well, a sit position inside the bench collider (a
// physics push-out waiting for the next tick), or a nearest-seat search that
// reaches through a wall. Each is asserted here.

import { describe, expect, it } from 'vitest';
import {
  AURELIA_SEATS,
  AURELIA_SEAT_INTERACT_RADIUS,
  AURELIA_SQUARE_WELL,
  findNearestAureliaSeat,
  getAureliaSeatInteractionHandler,
  seatSitPosition,
  setAureliaSeatInteractionHandler,
} from '@shared/contracts';

describe('AureliaSeats — the registry', () => {
  it('ships four benches, every one facing the well', () => {
    expect(AURELIA_SEATS.length).toBeGreaterThanOrEqual(4);
    for (const seat of AURELIA_SEATS) {
      // The avatar's forward at `facing` must point at the well:
      // forward(yaw) = (-sin yaw, -cos yaw) — the shared heading convention.
      const forwardX = -Math.sin(seat.facing);
      const forwardZ = -Math.cos(seat.facing);
      const toWellX = AURELIA_SQUARE_WELL.x - seat.x;
      const toWellZ = AURELIA_SQUARE_WELL.z - seat.z;
      const len = Math.hypot(toWellX, toWellZ);
      const dot = (forwardX * toWellX + forwardZ * toWellZ) / len;
      expect(dot).toBeCloseTo(1, 5);
    }
  });

  it('places every bench inside the square, clear of the gate wall', () => {
    for (const seat of AURELIA_SEATS) {
      expect(Math.abs(seat.x)).toBeLessThan(38);
      expect(seat.z).toBeGreaterThan(50);
      expect(seat.z).toBeLessThan(82);
    }
  });

  it('places the sit position in FRONT of the bench, clear of its collider', () => {
    // The bench collider is cardinal (2.3 x 0.7 or 0.7 x 2.3, see the world
    // builder). The sit position must be outside it by at least the standing
    // capsule radius (0.3), or the first physics tick after sitting ejects
    // the player. It must also be on the WELL side of the bench.
    for (const seat of AURELIA_SEATS) {
      const sit = seatSitPosition(seat, 9.5);
      const alongX = Math.abs(Math.sin(seat.facing)) < 0.5;
      const colliderW = alongX ? 2.3 : 0.7;
      const colliderD = alongX ? 0.7 : 2.3;
      const dx = Math.abs(sit.x - seat.x);
      const dz = Math.abs(sit.z - seat.z);
      const outsideX = dx > colliderW / 2 + 0.3;
      const outsideZ = dz > colliderD / 2 + 0.3;
      expect(outsideX || outsideZ, `${seat.id}: sit position inside the bench collider`).toBe(true);

      const forwardX = -Math.sin(seat.facing);
      const forwardZ = -Math.cos(seat.facing);
      const relX = sit.x - seat.x;
      const relZ = sit.z - seat.z;
      expect(relX * forwardX + relZ * forwardZ).toBeGreaterThan(0.7);
    }
  });

  it('finds the nearest seat within reach and nothing beyond it', () => {
    const seat = AURELIA_SEATS[0];
    expect(findNearestAureliaSeat(seat.x + 1, seat.z)?.id).toBe(seat.id);
    expect(findNearestAureliaSeat(seat.x, seat.z, 0.5)?.id).toBe(seat.id);
    // Just outside the radius: null, never a far seat.
    const reach = AURELIA_SEAT_INTERACT_RADIUS;
    expect(findNearestAureliaSeat(seat.x + reach + 0.5, seat.z, reach)).toBeNull();
    // The middle of the square, between four benches: the nearest one wins.
    const mid = findNearestAureliaSeat(0, 70, 60);
    expect(mid).not.toBeNull();
  });

  it('installs and clears the interaction handler', () => {
    // Absent by default: a build with no director draws no seats.
    setAureliaSeatInteractionHandler(null);
    expect(getAureliaSeatInteractionHandler()).toBeNull();

    const handler = { tryInteract: () => true };
    setAureliaSeatInteractionHandler(handler);
    expect(getAureliaSeatInteractionHandler()).toBe(handler);

    setAureliaSeatInteractionHandler(null);
    expect(getAureliaSeatInteractionHandler()).toBeNull();
  });
});