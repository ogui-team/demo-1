import { describe, it } from 'vitest';
import { writeFileSync } from 'node:fs';
import { CollisionAuthoritySystem } from '../../server/src/collision/CollisionAuthoritySystem';
import { getDefaultSpawnPointsForMap } from '../../server/src/sessionContracts';
import { CollisionHelpers } from '../../server/src/session/CollisionHelpers';
import { PHYSICS_CONSTANTS } from '../../server/src/PhysicsConstants';

const MAPS = ['forest_arena', 'map_default', 'aurelia_frontier'] as const;
const R = PHYSICS_CONSTANTS.PLAYER_COLLISION_RADIUS;
const HALF = PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT;

describe('PROBE spawn walkability', () => {
  it('dumps', () => {
    const out: string[] = [];
    const anyAuthority = new CollisionAuthoritySystem('forest_arena', 'probe_room') as unknown as {
      staticLayout: { bounds?: { halfWidth: number; halfDepth: number }; blocksMovement: boolean; boxes: unknown[] };
      getMovementBlockingBoxes(frame?: unknown): { position: { x: number; y: number; z: number }; halfExtents: { x: number; y: number; z: number }; id?: string }[];
      isPositionValid(position: { x: number; y: number; z: number }, radius: number, frame?: unknown, playerHalfHeight?: number): boolean;
    };
    for (const map of MAPS) {
      const authority = new CollisionAuthoritySystem(map, 'probe_room') as unknown as typeof anyAuthority;
      out.push(`\n### ${map}`);
      out.push(`  bounds=${JSON.stringify(authority.staticLayout.bounds)} blocksMovement=${authority.staticLayout.blocksMovement} boxes=${authority.staticLayout.boxes.length}`);
      const blockers = authority.getMovementBlockingBoxes(undefined);
      out.push(`  movementBlockingBoxes=${blockers.length}`);
      const spawns = getDefaultSpawnPointsForMap(map);
      for (let i = 0; i < spawns.length; i++) {
        const p = spawns[i] as { x: number; y: number; z: number };
        const bounds = authority.staticLayout.bounds;
        const outOfBounds = !!bounds && (Math.abs(p.x) > bounds.halfWidth - R || Math.abs(p.z) > bounds.halfDepth - R);
        // Replicate the box overlap test to name WHICH box refuses, if any.
        const verticalSkin = 0.02;
        const hits = blockers.filter((box) => {
          const dx = Math.max(Math.abs(p.x - box.position.x) - box.halfExtents.x, 0);
          const dz = Math.max(Math.abs(p.z - box.position.z) - box.halfExtents.z, 0);
          const dy = Math.abs(p.y - box.position.y);
          if (dy > box.halfExtents.y + HALF - verticalSkin) return false;
          return dx * dx + dz * dz < R * R;
        });
        const step = CollisionHelpers.resolveMovement('probe', p, { x: 0, y: 0, z: -0.1 }, R, authority as never, HALF);
        const moved = Math.hypot(step.x - p.x, step.z - p.z);
        out.push(`  spawn[${i}] ${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)} valid=${authority.isPositionValid(p, R, undefined, HALF)} outOfBounds=${outOfBounds} blockingBoxes=${hits.length}${hits.length ? ` first=${JSON.stringify(hits[0].id ?? hits[0].position)}/${JSON.stringify(hits[0].halfExtents)}` : ''} moved=${moved.toFixed(3)}`);
      }
    }
    writeFileSync(process.env.KILO_PROBE_OUT ?? 'C:/Users/OGUI-U~1/AppData/Local/Temp/kilo/probe2.txt', out.join('\n'));
  }, 60_000);
});