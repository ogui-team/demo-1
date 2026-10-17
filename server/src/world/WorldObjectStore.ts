/**
 * WorldObjectStore — the server's single answer to "what is a world object and
 * who is allowed to write to it".
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Before this module the server held a bare `Map<string, WorldObjectState>`.
 * That map could describe where a crate *is*, but nothing on the server knew
 * *who is carrying it*. Ownership was decided entirely by the client in
 * `WorldObjectAuthorityService.getOwnedAuthorityId()`, so when player B pushed
 * a crate player A had placed, B's client sent nothing at all — the crate
 * moved only on B's screen and snapped back on A's next update. That is not a
 * bug you can debug, it is a missing piece of the model.
 *
 * THE RULE THIS FILE ENFORCES
 * ---------------------------
 * > A world object has exactly one writer. Either the server (a holder is
 * > active) or the placing client (nobody is holding it). Never both.
 *
 * `holderPlayerId` is the whole mechanism. While it is non-null the legacy
 * client channels (`WORLD_OBJECT_UPDATE` / `WORLD_OBJECT_REMOVE`) are refused
 * for that object, and every transform on the wire comes from the server.
 *
 * WHAT THIS IS NOT
 * ----------------
 * A physics simulator. `resolveWorldObjectIntent` is a *validator*: it answers
 * "is this position legal, and is this player allowed to put it there". It has
 * no momentum, no friction, no stacking and no throwing. See
 * docs/AURELIA_MULTIPLAYER_ARCHITECTURE.md §4 Säule B for what a simulator
 * would additionally cost, and why that is a later phase.
 */

import { type Vec3 } from '../sessionContracts';
import { type WorldObjectState } from './WorldObjects';

/**
 * How close a player must stand to take something, in meters.
 *
 * Matches the client's grab affordance closely enough that "I clicked it and
 * nothing happened" cannot be blamed on a hidden server radius, while staying
 * far below the client's 34 m raycast reach so a long-range click cannot drag
 * a crate across the map from somewhere the holder could never have walked.
 */
export const WORLD_OBJECT_GRAB_RANGE_METERS = 8;

/**
 * How far a held object may sit from its holder, in meters.
 *
 * The client physgun lets you hold up to 22 m out. The server is deliberately
 * tighter: a crate 22 m away is a projectile with a grudge, and 12 m is still
 * far enough that nobody notices the difference in normal play.
 */
export const WORLD_OBJECT_HOLD_RANGE_METERS = 12;

/**
 * Upper bound on how fast a held object may travel, meters per second.
 *
 * Anything above this is treated as a teleport attempt. The excess is CLAMPED
 * rather than rejected — see `resolveWorldObjectIntent` for why rejecting is
 * the worse failure mode.
 */
export const WORLD_OBJECT_MAX_HOLD_SPEED_METERS_PER_SEC = 25;

/**
 * Floor on the elapsed time used to derive a speed, in seconds.
 *
 * Two intents in the same server tick would otherwise divide by ~0 and turn a
 * two-centimetre nudge into an infinite velocity. 50 ms also happens to be the
 * client's intent rate, so a well-behaved client never hits this floor.
 */
const MIN_MOVE_INTERVAL_SECONDS = 0.05;

/**
 * Ceiling on the elapsed time used to derive a speed, in seconds.
 *
 * Without it, a client that was backgrounded for a minute could claim a full
 * minute of travel budget and walk a crate across the whole map in one packet.
 */
const MAX_MOVE_INTERVAL_SECONDS = 2;

/** A world object plus everything only the server is allowed to know about it. */
export interface ManagedWorldObject extends WorldObjectState {
  /**
   * Who originally placed this object, or null when the server created it.
   *
   * Kept separate from `holderPlayerId` on purpose: ownership of a prop
   * survives handing it around. Dropping a crate does not hand the crate to
   * whoever dropped it.
   */
  placementOwnerPlayerId: string | null;
  /** Who is carrying it right now, or null when it is at rest. */
  holderPlayerId: string | null;
  /**
   * True when the server is the permanent writer — actor-driven props and
   * seeded level geometry. Such objects may be held, but when released they
   * return to the server rather than to a client writer.
   */
  serverAuthoritative: boolean;
  /** Wall-clock of the last accepted transform, for staleness diagnostics. */
  updatedAt: number;
  /** Wall-clock of the last accepted *move* intent; the speed budget derives from it. */
  lastMoveAt: number;
  /**
   * Last derived velocity, meters per second.
   *
   * Derived from accepted intents, never trusted from a client packet. It is
   * replicated so a receiving client can extrapolate a thrown-or-dropped prop
   * instead of watching it freeze until the next packet.
   */
  velocity: Vec3;
}

/** Why an intent was refused. Surfaced to diagnostics, never to gameplay. */
export type WorldObjectRejectReason =
  | 'not_found'
  | 'held_by_other'
  | 'not_held_by_you'
  | 'already_held_by_you'
  | 'out_of_range'
  | 'invalid_position'
  /**
   * The object is server-owned and carries no player contents: a loot drop, or a
   * static collider the client asked for.
   *
   * Its own reason rather than a reuse of `invalid_position`, because "you may not
   * pick this up" and "that move was nonsense" call for different client reactions
   * — the first must not be retried, the second should be.
   */
  | 'not_grabbable';

export type WorldObjectIntentResult =
  | { accepted: true; object: ManagedWorldObject; clamped: boolean }
  | { accepted: false; reason: WorldObjectRejectReason };

export interface WorldObjectStoreOptions {
  /** Injected clock so tests do not depend on wall time. */
  now?: () => number;
}

/**
 * The authoritative set of world objects and their ownership.
 *
 * Deliberately free of any WebSocket or broadcast knowledge. `GameSession`
 * decides what to replicate; the store only decides what is *true*. That split
 * is what makes the ownership rules testable without spinning up a session.
 */
export class WorldObjectStore {
  private readonly objects = new Map<string, ManagedWorldObject>();
  private readonly now: () => number;

  constructor(options: WorldObjectStoreOptions = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  get size(): number {
    return this.objects.size;
  }

  get(id: string): ManagedWorldObject | undefined {
    return this.objects.get(id);
  }

  keys(): IterableIterator<string> {
    return this.objects.keys();
  }

  values(): IterableIterator<ManagedWorldObject> {
    return this.objects.values();
  }

  entries(): IterableIterator<[string, ManagedWorldObject]> {
    return this.objects.entries();
  }

  /**
   * Insert or replace an object while PRESERVING its ownership.
   *
   * The actor runtime re-upserts its world object on every spawn, and the
   * legacy place channel re-sends whole payloads. Neither of those is a
   * statement about ownership, so a replace must not silently drop a live
   * holder — that would strand the holder mid-carry with an object the server
   * now believes is at rest.
   */
  upsert(object: WorldObjectState, meta: { ownerPlayerId?: string | null; serverAuthoritative?: boolean } = {}): ManagedWorldObject {
    const existing = this.objects.get(object.id);
    const timestamp = this.now();
    const merged: ManagedWorldObject = {
      ...object,
      placementOwnerPlayerId: existing?.placementOwnerPlayerId ?? meta.ownerPlayerId ?? null,
      holderPlayerId: existing?.holderPlayerId ?? null,
      serverAuthoritative: existing?.serverAuthoritative ?? meta.serverAuthoritative ?? false,
      updatedAt: timestamp,
      lastMoveAt: existing?.lastMoveAt ?? 0,
      velocity: existing?.velocity ?? { x: 0, y: 0, z: 0 },
    };
    this.objects.set(merged.id, merged);
    return merged;
  }

  delete(id: string): boolean {
    return this.objects.delete(id);
  }

  clear(): void {
    this.objects.clear();
  }

  /**
   * Every object currently carried by `playerId`.
   *
   * Used on disconnect: a crate held by a player who vanished must not stay
   * locked forever, or the whole session loses that prop.
   */
  heldBy(playerId: string): ManagedWorldObject[] {
    const held: ManagedWorldObject[] = [];
    for (const object of this.objects.values()) {
      if (object.holderPlayerId === playerId) held.push(object);
    }
    return held;
  }

  /** True while a holder is active, meaning no client may write the transform. */
  isLocked(id: string): boolean {
    return this.objects.get(id)?.holderPlayerId != null;
  }

  /**
   * Take ownership of an object for `playerId`.
   *
   * Range is checked against `holderPosition` rather than trusted from the
   * client, because the client's raycast reach (34 m) is far wider than the
   * server's grab range and the difference is exactly where cheating lives.
   *
   * SERVER-OWNED OBJECTS ARE NOT GRABBABLE, and that check is here rather than in
   * the session's command layer because the flag is written by the store's own
   * `upsert` and read by the store's own `claim` — a caller that skipped it would
   * be the only thing standing between a loot drop and a player carrying it.
   *
   * The flag exists because the drop is not a prop. A crate on the ground is a
   * thing the world owns and a player may pick up; a loot drop is a thing the
   * AUTHORITY owns, registered in `dropPickupStore` with a cooldown and consumed
   * by id. Letting one be grabbed makes its position a client's decision: a player
   * picks the drop up, walks to the one other player, puts it at their feet, and
   * the per-drop cooldown that makes two players on one corpse a *rule* becomes
   * something the winner arranges. It also produced a concrete bug on the client:
   * the drag arrives as `WORLD_OBJECT_UPDATE`, which registered a movement collider
   * for the drop — a 35 cm box under a player standing near their own loot.
   */
  claim(objectId: string, playerId: string, holderPosition: Vec3): WorldObjectIntentResult {
    const object = this.objects.get(objectId);
    if (!object) return { accepted: false, reason: 'not_found' };
    if (object.serverAuthoritative) {
      return { accepted: false, reason: 'not_grabbable' };
    }
    if (object.holderPlayerId && object.holderPlayerId !== playerId) {
      return { accepted: false, reason: 'held_by_other' };
    }
    if (object.holderPlayerId === playerId) {
      return { accepted: true, object, clamped: false };
    }

    const distanceSquared = distanceSquaredBetween(holderPosition, object.position);
    if (distanceSquared > WORLD_OBJECT_GRAB_RANGE_METERS * WORLD_OBJECT_GRAB_RANGE_METERS) {
      return { accepted: false, reason: 'out_of_range' };
    }

    const timestamp = this.now();
    object.holderPlayerId = playerId;
    object.updatedAt = timestamp;
    object.lastMoveAt = timestamp;
    object.velocity = { x: 0, y: 0, z: 0 };
    return { accepted: true, object, clamped: false };
  }

  /** Give up ownership. Only the current holder may do this. */
  release(objectId: string, playerId: string): WorldObjectIntentResult {
    const object = this.objects.get(objectId);
    if (!object) return { accepted: false, reason: 'not_found' };
    if (object.holderPlayerId !== playerId) {
      return { accepted: false, reason: 'not_held_by_you' };
    }
    object.holderPlayerId = null;
    object.updatedAt = this.now();
    return { accepted: true, object, clamped: false };
  }

  /**
   * Drop everything a disconnecting player carried, so no prop is stranded.
   * Returns the affected objects so the caller can replicate each one.
   */
  releaseAllFor(playerId: string): ManagedWorldObject[] {
    const released = this.heldBy(playerId);
    const timestamp = this.now();
    for (const object of released) {
      object.holderPlayerId = null;
      object.velocity = { x: 0, y: 0, z: 0 };
      object.updatedAt = timestamp;
    }
    return released;
  }

  /**
   * Apply an accepted move: write the transform, derive velocity, refresh the
   * speed budget clock. Callers must go through `resolveWorldObjectIntent`.
   */
  applyMove(object: ManagedWorldObject, position: Vec3, elapsedSeconds: number): void {
    const dt = Math.max(MIN_MOVE_INTERVAL_SECONDS, elapsedSeconds);
    const previous = object.position;
    object.position = { ...position };
    object.velocity = {
      x: (position.x - previous.x) / dt,
      y: (position.y - previous.y) / dt,
      z: (position.z - previous.z) / dt,
    };
    object.updatedAt = this.now();
    object.lastMoveAt = object.updatedAt;
  }
}

/**
 * Everything the validator needs from the outside world, as ports.
 *
 * The collision authority is injected rather than imported so the rules can be
 * tested with a two-line fake, and so a future server that validates against a
 * different spatial index does not have to touch these rules.
 */
export interface WorldObjectIntentPorts {
  distanceBetween(a: Vec3, b: Vec3): number;
  /** Is a capsule of this radius/height legal at this position? */
  isPositionValid(position: Vec3, radius: number, halfHeight: number): boolean;
  /** Clamp a raw client vector into finite numbers, or null when unusable. */
  readVector(raw: unknown): Vec3 | null;
}

export interface WorldObjectIntentRequest {
  playerId: string;
  objectId: string;
  /** Where the player claims the object should be. Untrusted. */
  targetPosition: unknown;
  /** Server wall-clock when the packet arrived. Never the client's clock. */
  now: number;
  holderPosition: Vec3;
}

/**
 * Validate one move intent and, if legal, apply it.
 *
 * WHY CLAMPING BEATS REJECTING
 * ----------------------------
 * The obvious implementation rejects an over-fast intent. That is worse than it
 * looks: the client has already moved the prop locally, so a rejection leaves
 * the two sides disagreeing until the next full snapshot — which reads to the
 * player as the prop teleporting backwards. Clamping accepts the direction and
 * truncates the magnitude, so server and client stay within one frame of each
 * other and a teleport attempt still fails. `clamped` is reported so the
 * session can log repeat offenders.
 *
 * An illegal *destination* is different — there is no partial version of
 * "inside a wall" — so that one is rejected outright and the object simply
 * stays where it was while the holder keeps their grip.
 */
export function resolveWorldObjectIntent(
  store: WorldObjectStore,
  ports: WorldObjectIntentPorts,
  request: WorldObjectIntentRequest,
): WorldObjectIntentResult {
  const object = store.get(request.objectId);
  if (!object) return { accepted: false, reason: 'not_found' };
  if (object.holderPlayerId !== request.playerId) {
    return { accepted: false, reason: object.holderPlayerId ? 'held_by_other' : 'not_held_by_you' };
  }

  const requested = ports.readVector(request.targetPosition);
  if (!requested) return { accepted: false, reason: 'invalid_position' };

  const elapsedSeconds = clamp(
    (request.now - object.lastMoveAt) / 1000,
    MIN_MOVE_INTERVAL_SECONDS,
    MAX_MOVE_INTERVAL_SECONDS,
  );
  const maxDelta = WORLD_OBJECT_MAX_HOLD_SPEED_METERS_PER_SEC * elapsedSeconds;

  const from = object.position;
  const rawDelta = ports.distanceBetween(from, requested);
  const scale = rawDelta > maxDelta && rawDelta > 0 ? maxDelta / rawDelta : 1;
  const target: Vec3 = {
    x: from.x + (requested.x - from.x) * scale,
    y: from.y + (requested.y - from.y) * scale,
    z: from.z + (requested.z - from.z) * scale,
  };

  // The holder must stay within hold range of the object AFTER the move, not
  // before it — otherwise walking away while carrying would be legal until the
  // object silently stopped following.
  if (ports.distanceBetween(request.holderPosition, target) > WORLD_OBJECT_HOLD_RANGE_METERS) {
    return { accepted: false, reason: 'out_of_range' };
  }

  const halfExtents = objectHalfExtents(object);
  const radius = Math.max(halfExtents.x, halfExtents.z);
  if (!ports.isPositionValid(target, radius, halfExtents.y)) {
    return { accepted: false, reason: 'invalid_position' };
  }

  store.applyMove(object, target, elapsedSeconds);
  return { accepted: true, object, clamped: scale < 1 };
}

/**
 * The writer rule, expressed once.
 *
 * `false` means the legacy client channels may handle this object exactly as
 * they always have. `true` means the server owns the transform and a client
 * packet must be dropped rather than applied.
 */
export function canClientMutateWorldObject(object: ManagedWorldObject | undefined, playerId: string): boolean {
  if (!object) return true;
  if (object.holderPlayerId) return false;
  if (object.serverAuthoritative) return false;
  // An unheld, client-placed object stays writable by whoever placed it.
  if (object.placementOwnerPlayerId && object.placementOwnerPlayerId !== playerId) return false;
  return true;
}

/** Half-extents fallback used when geometry is missing or degenerate. */
export function objectHalfExtents(object: WorldObjectState): Vec3 {
  const geometry = (object.renderData?.geometry ?? {}) as Record<string, unknown>;
  const read = (key: string): number | undefined => {
    const value = geometry[key];
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
  };
  const width = read('width') ?? read('size') ?? 1;
  const height = read('height') ?? read('length') ?? width;
  const depth = read('depth') ?? read('size') ?? width;

  switch (object.renderData?.meshType) {
    case 'sphere': {
      const radius = read('radius') ?? width * 0.5;
      return { x: radius, y: radius, z: radius };
    }
    case 'cylinder':
    case 'cone':
    case 'capsule': {
      const radius = read('radius') ?? read('radiusTop') ?? read('radiusBottom') ?? Math.max(width, depth) * 0.5;
      return { x: radius, y: Math.max(height * 0.5, radius), z: radius };
    }
    default:
      return { x: width * 0.5, y: height * 0.5, z: depth * 0.5 };
  }
}

function distanceBetween(a: Vec3, b: Vec3): number {
  return Math.sqrt(distanceSquaredBetween(a, b));
}

/**
 * Squared distance, for pure range comparisons (`dist > RANGE` becomes
 * `distSq > RANGE * RANGE` with no root at all). Used by `claim()`; kept as a
 * separate function so the un-squared helper above stays available to callers
 * that need a true distance.
 */
function distanceSquaredBetween(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
