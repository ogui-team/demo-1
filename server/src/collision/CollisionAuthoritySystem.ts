import {
  CollisionBox,
  CollisionConfigMetadata,
  CollisionVector3,
  getCollisionConfigMetadata,
  getMapCollisionLayout,
  hasMapCollisionLayout,
  MapCollisionLayout,
} from './MapCollisionData';
// The same FNV-1a the client uses, from the one package both sides can read. Two
// different hashes over two halves of one layout would mean learning two comparison
// rules to answer one question.
import { computeGeometryChecksum } from '@shared/contracts';
import { EventEmitter } from 'events';

export interface CollisionAuthorityHandshake {
  version: number;
  /** Fingerprint of `mapColliders.json`. Covers the ARENA maps only. */
  checksum: string;
  /**
   * Fingerprint of the boxes this authority is actually using, as FNV-1a.
   *
   * `checksum` above hashes a JSON file. That file does not contain Aurelia's
   * buildings — those are computed from `aurelia-terrain.ts` and a table of
   * literals — so `checksum` reports the SAME value for two builds whose frontier
   * layouts disagree, and a client that trusted it would proceed into a session
   * where the two sides block shots at different walls. Every symptom of that
   * reads as netcode.
   *
   * This field hashes the boxes themselves, so it is the one number that describes
   * what the authority will actually do. Present for every map: the arenas get the
   * hash of their authored boxes, which makes the two fields comparable rather
   * than one being a subset of the other.
   *
   * On the client the equivalent is computed over the boxes the WORLD BUILDER
   * registered — a different list, produced independently. That is the entire point:
   * comparing the two is the check that the shared layout table and the client
   * builder still agree, which is the one property of `aurelia-structures.ts` that
   * cannot be proven inside one build.
   */
  colliderChecksum: string;
}

export interface CollisionHistoryFrame {
  tick: number;
  timestamp: number;
  dynamicBoxes: CollisionBox[];
}

function cloneBox(box: CollisionBox): CollisionBox {
  return {
    id: box.id,
    position: { ...box.position },
    halfExtents: { ...box.halfExtents },
  };
}

export class CollisionAuthoritySystem {
  private readonly metadata: CollisionConfigMetadata;
  private staticLayout: MapCollisionLayout;
  private hasStaticLayout = true;
  private readonly dynamicColliders = new Map<string, CollisionBox>();
  private readonly events = new EventEmitter();
  private mutationCount = 0;

  constructor(mapId: string, sessionId: string) {
    this.metadata = getCollisionConfigMetadata();
    this.hasStaticLayout = hasMapCollisionLayout(mapId);
    this.staticLayout = getMapCollisionLayout(mapId, sessionId);
  }

  getHandshake(): CollisionAuthorityHandshake {
    return {
      version: this.metadata.version,
      checksum: this.metadata.checksum,
      colliderChecksum: this.getColliderChecksum(),
    };
  }

  /**
   * Fingerprint of the static boxes this authority validates and raycasts against.
   *
   * Over the boxes and NOT over the layout record: `blocksMovement` and `bounds`
   * are policy, and a policy change must not read as a geometry desync — or every
   * future tuning decision would look like a version mismatch.
   *
   * Over GEOMETRY only, with ids and order discarded. The client's list is built by
   * the world builder, which names its boxes positionally and in a different order,
   * and those labels are each side's own business — a hash that included them would
   * report a mismatch on two builds whose walls agree exactly. See
   * `computeGeometryChecksum`.
   */
  getColliderChecksum(): string {
    return computeGeometryChecksum(this.staticLayout.boxes);
  }

  getBounds(): { halfWidth: number; halfDepth: number } | null {
    return this.staticLayout.bounds ? { ...this.staticLayout.bounds } : null;
  }

  hasDeterministicStaticLayout(): boolean {
    return this.hasStaticLayout;
  }

  getStaticLayout(): MapCollisionLayout {
    return { ...this.staticLayout, boxes: this.staticLayout.boxes.map(cloneBox) };
  }

  /**
   * How many static boxes the raycast walks per probe.
   *
   * Exists because `getStaticLayout()` CLONES every box, and the point-17
   * diagnostics block wants this number on `/status` — an unauthenticated
   * endpoint an operator may well poll. Three hundred object allocations per
   * request to report a count is a cost with no reading.
   */
  getStaticBoxCount(): number {
    return this.staticLayout.boxes.length;
  }

  upsertDynamicCollider(id: string, position: CollisionVector3, halfExtents: CollisionVector3): void {
    this.dynamicColliders.set(id, {
      id,
      position: { ...position },
      halfExtents: { ...halfExtents },
    });
    this.mutationCount += 1;
    this.events.emit('changed', { action: 'upsert', id });
  }

  removeDynamicCollider(id: string): void {
    this.dynamicColliders.delete(id);
    this.mutationCount += 1;
    this.events.emit('changed', { action: 'remove', id });
  }

  clearDynamicColliders(): void {
    this.dynamicColliders.clear();
    this.mutationCount += 1;
    this.events.emit('changed', { action: 'clear' });
  }

  onChanged(listener: (payload: { action: string; id?: string }) => void): () => void {
    this.events.on('changed', listener);
    return () => {
      this.events.off('changed', listener);
    };
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      status: 'ok',
      active: true,
      metrics: {
        version: this.metadata.version,
        checksum: this.metadata.checksum,
        hasStaticLayout: this.hasStaticLayout,
        staticColliderCount: this.staticLayout.boxes.length,
        // Reported separately from `staticColliderCount` because the two answer
        // different questions and conflating them is how a map ends up reporting a
        // healthy geometry count while every step into it is refused.
        staticBoxesBlockMovement: this.staticLayout.blocksMovement,
        dynamicColliderCount: this.dynamicColliders.size,
        mutationCount: this.mutationCount,
      },
    };
  }

  captureCollisionHistoryFrame(tick: number, timestamp: number): CollisionHistoryFrame {
    return {
      tick,
      timestamp,
      dynamicBoxes: Array.from(this.dynamicColliders.values()).map(cloneBox),
    };
  }

  getCombinedCollisionBoxes(frame?: CollisionHistoryFrame): CollisionBox[] {
    const boxes = this.staticLayout.boxes.map(cloneBox);
    const dynamicBoxes = frame?.dynamicBoxes ?? Array.from(this.dynamicColliders.values());
    for (const box of dynamicBoxes) {
      boxes.push(cloneBox(box));
    }
    return boxes;
  }

  /**
 * Boxes a movement step may be blocked BY.
 *
 * Dynamic colliders always. Static ones only when the layout declares itself
 * trustworthy for movement (`MapCollisionLayout.blocksMovement`) — see that field's
 * comment for why unverified static geometry must not get a veto.
 *
 * A private helper rather than a filter inside `isPositionValid` because the two
 * consumers want OPPOSITE answers from the same list: `raycast` always wants the
 * walls, because a wall 30 cm out of place still blocks a shot at a player behind
 * it, while a movement step wants certainty it does not have.
 */
private getMovementBlockingBoxes(frame?: CollisionHistoryFrame): CollisionBox[] {
  const dynamicBoxes = frame?.dynamicBoxes ?? Array.from(this.dynamicColliders.values());
  if (this.staticLayout.blocksMovement) {
    return this.getCombinedCollisionBoxes(frame);
  }
  return dynamicBoxes.map(cloneBox);
}

isPositionValid(position: CollisionVector3, radius: number, frame?: CollisionHistoryFrame, playerHalfHeight = 1): boolean {
    const bounds = this.staticLayout.bounds;
    if (bounds) {
      if (Math.abs(position.x) > bounds.halfWidth - radius || Math.abs(position.z) > bounds.halfDepth - radius) {
        return false;
      }
    }

    // Vertical skin: a capsule whose feet rest exactly on a box top is NOT
    // colliding with that box (it is standing on it). The previous strict
    // inequality treated feet-touching-floor as vertical overlap, rejecting
    // every grounded position and freezing server-authoritative ground movement.
    const verticalSkin = 0.02;

    return !this.getMovementBlockingBoxes(frame).some((box) => {
      const dx = Math.max(Math.abs(position.x - box.position.x) - box.halfExtents.x, 0);
      const dz = Math.max(Math.abs(position.z - box.position.z) - box.halfExtents.z, 0);
      const dy = Math.abs(position.y - box.position.y);
      if (dy > box.halfExtents.y + playerHalfHeight - verticalSkin) return false;
      return dx * dx + dz * dz < radius * radius;
    });
  }

  raycast(origin: CollisionVector3, direction: CollisionVector3, maxDistance: number, frame?: CollisionHistoryFrame): { colliderId: string; distance: number } | null {
    let nearestHit: { colliderId: string; distance: number } | null = null;
    for (const box of this.getCombinedCollisionBoxes(frame)) {
      const hitDistance = this.rayIntersectsAabb(origin, direction, maxDistance, box.position, box.halfExtents);
      if (hitDistance === null) continue;
      if (!nearestHit || hitDistance < nearestHit.distance) {
        nearestHit = { colliderId: box.id, distance: hitDistance };
      }
    }
    return nearestHit;
  }

  simulateProjectile(origin: CollisionVector3, direction: CollisionVector3, speed: number, lifetimeSeconds: number, stepSeconds = 0.05, frame?: CollisionHistoryFrame): { hit: boolean; distance: number } {
    const maxDistance = speed * lifetimeSeconds;
    const hit = this.raycast(origin, direction, maxDistance, frame);
    if (hit) {
      return { hit: true, distance: hit.distance };
    }
    return { hit: false, distance: maxDistance };
  }

  private rayIntersectsAabb(origin: CollisionVector3, direction: CollisionVector3, maxDistance: number, center: CollisionVector3, halfExtents: CollisionVector3): number | null {
    let tMin = 0;
    let tMax = maxDistance;
    const axes: Array<keyof CollisionVector3> = ['x', 'y', 'z'];

    for (const axis of axes) {
      const min = center[axis] - halfExtents[axis];
      const max = center[axis] + halfExtents[axis];
      const dir = direction[axis];
      const ori = origin[axis];

      if (Math.abs(dir) < 0.00001) {
        if (ori < min || ori > max) return null;
        continue;
      }

      let t1 = (min - ori) / dir;
      let t2 = (max - ori) / dir;
      if (t1 > t2) {
        const swap = t1;
        t1 = t2;
        t2 = swap;
      }
      tMin = Math.max(tMin, t1);
      tMax = Math.min(tMax, t2);
      if (tMin > tMax) return null;
    }

    return tMin <= maxDistance ? tMin : null;
  }
}