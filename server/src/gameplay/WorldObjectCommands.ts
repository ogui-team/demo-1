/**
 * WorldObjectCommands — the only path by which a *client* may move a world
 * object during a live round.
 *
 * THREE COMMANDS, ONE WRITER
 * --------------------------
 *   world_object_grab     take the holder lock (range-checked)
 *   world_object_move     move it, one validated intent at a time
 *   world_object_release  give the lock back
 *
 * The legacy channels (`WORLD_OBJECT_PLACE` / `_UPDATE` / `_REMOVE`) still exist
 * and still work for editor authoring and for objects nobody is holding. They
 * are simply *refused* for an object that currently has a holder — see
 * `canClientMutateWorldObject` in `WorldObjectStore.ts`. That is the entire
 * conflict resolution: rather than migrating every existing caller in one
 * commit, the new path takes priority and the old path is gated.
 *
 * WHY A SEPARATE FILE AND NOT THREE MORE `case`s IN GameplayCommands.ts
 * ---------------------------------------------------------------------
 * `GameplayCommands.ts` is a `switch` over a flat union whose every branch is
 * about one actor's own combat state. World-object ownership is a *session*
 * question: it needs the object map, the collision authority, and a broadcast
 * to everyone rather than an event about the sender. Folding it into the
 * actor-shaped switch would mean widening that union with commands that cannot
 * be expressed in terms of an actor, and every future ownership command would
 * inherit the same awkwardness.
 *
 * All of the *rules* live in `WorldObjectStore.ts`. This file is transport and
 * wiring only — it parses, delegates, and replicates. If a rule changes, it
 * changes in one place and is unit-testable without a WebSocket.
 */

import { type Vec3 } from '../sessionContracts';
import {
  resolveWorldObjectIntent,
  type ManagedWorldObject,
  type WorldObjectIntentPorts,
  type WorldObjectStore,
} from '../world/WorldObjectStore';
import { type WorldObjectState } from '../world/WorldObjects';

export type WorldObjectCommand = 'world_object_grab' | 'world_object_move' | 'world_object_release';

export const WORLD_OBJECT_COMMANDS: ReadonlySet<string> = new Set<string>([
  'world_object_grab',
  'world_object_move',
  'world_object_release',
]);

export function isWorldObjectCommand(action: string): action is WorldObjectCommand {
  return WORLD_OBJECT_COMMANDS.has(action);
}

/**
 * Map the uppercase action names the client actually puts on the wire.
 *
 * The client sends these as `ACTION` payloads. Note the deliberate asymmetry
 * with `mapLegacyGameplayAction` in `GameplayCommands.ts`: that one maps
 * `WEAPON_EQUIP` → `weapon_equip`, because the *client* picks the lowercase
 * name. Here the wire already carries the lowercase command directly, so the
 * mapping is for the uppercase alias only.
 */
/**
 * Legacy-handled actions that are not world-object commands. Kept quiet for the
 * same reason as `LEGACY_HANDLED_ACTIONS` in `GameplayCommands.ts`: the legacy
 * handler owns them, and a warning here made working behaviour look broken.
 */
const LEGACY_HANDLED_ACTIONS: ReadonlySet<string> = new Set([
  'PLAYER_APPEARANCE',
  'WORLD_OBJECT_REMOVE',
  'WORLD_OBJECT_PLACE',
  'WORLD_OBJECT_UPDATE',
  // Phase-4 loot intents, handled by dedicated GameSession branches downstream
  // (see `_handleItemPickupIntent` / `_handleInventoryDrop`).
  'item_pickup_intent',
  'ITEM_PICKUP_INTENT',
  'inventory_drop',
  'INVENTORY_DROP',
]);

export function mapWorldObjectAction(action: string): WorldObjectCommand | null {
  switch (action) {
    case 'WORLD_OBJECT_GRAB':
      return 'world_object_grab';
    case 'WORLD_OBJECT_MOVE':
      return 'world_object_move';
    case 'WORLD_OBJECT_RELEASE':
      return 'world_object_release';
    default:
      if (!LEGACY_HANDLED_ACTIONS.has(action)) {
        console.warn(`mapWorldObjectAction: unknown action "${action}", returning null`);
      }
      return null;
  }
}

export interface WorldObjectCommandActor {
  id: string;
  position: Vec3;
  dead: boolean;
}

/** The wire shape the server replicates for a holder-locked object. */
export interface ReplicatedWorldObject extends WorldObjectState {
  holderPlayerId: string | null;
  velocity: Vec3;
}

export interface ExecuteWorldObjectCommandOptions {
  store: WorldObjectStore;
  actor: WorldObjectCommandActor;
  command: WorldObjectCommand;
  data: Record<string, unknown>;
  now: number;
  ports: WorldObjectIntentPorts;
  /** Replicate to everyone, including the sender, who needs it to correct its own prediction. */
  broadcastAll: (message: unknown) => void;
  /**
   * Kept in sync with the object so the collision authority agrees with the
   * store. Without this, a held crate is a ghost: it renders and moves but
   * players walk through it.
   */
  syncCollider: (object: ManagedWorldObject) => void;
  /** Counters for the diagnostics endpoint. */
  onRejected?: (reason: string) => void;
}

export function executeWorldObjectCommand(options: ExecuteWorldObjectCommandOptions): boolean {
  const { store, actor, command, data, now } = options;

  // A dead player may not pick things up, and may not keep carrying. Dropping
  // the lock is the safe branch: refusing the whole command would leave a dead
  // player's crate locked to a corpse that will never release it.
  if (actor.dead && command !== 'world_object_release') {
    options.onRejected?.('actor_dead');
    return false;
  }

  const objectId = typeof data.id === 'string' ? data.id.trim() : '';
  if (!objectId) {
    options.onRejected?.('missing_id');
    return false;
  }

  switch (command) {
    case 'world_object_grab':
      return handleGrab(options, objectId);
    case 'world_object_move':
      return handleMove(options, objectId, now);
    case 'world_object_release':
      return handleRelease(options, objectId);
    default:
      return false;
  }
}

function handleGrab(options: ExecuteWorldObjectCommandOptions, objectId: string): boolean {
  const result = options.store.claim(objectId, options.actor.id, options.actor.position);
  if (!result.accepted) {
    options.onRejected?.(result.reason);
    return false;
  }

  const object = result.object;
  options.syncCollider(object);
  options.broadcastAll({
    type: 'WORLD_OBJECT_UPDATE',
    object: toReplicated(object),
  });
  return true;
}

function handleMove(options: ExecuteWorldObjectCommandOptions, objectId: string, now: number): boolean {
  const result = resolveWorldObjectIntent(options.store, options.ports, {
    playerId: options.actor.id,
    objectId,
    targetPosition: options.data.position,
    now,
    holderPosition: options.actor.position,
  });

  if (!result.accepted) {
    options.onRejected?.(result.reason);
    return false;
  }

  const object = result.object;
  options.syncCollider(object);
  options.broadcastAll({
    type: 'WORLD_OBJECT_UPDATE',
    object: toReplicated(object),
  });

  if (result.clamped) {
    // Deliberately a warning, not an error: a clamped intent is the system
    // working. It is only interesting if the same player produces them on
    // every single tick, which is the signature of a speedhack rather than a
    // dropped packet or a long GC pause.
    console.warn('[WorldObjectCommands] Move intent clamped', {
      objectId,
      playerId: options.actor.id,
    });
  }
  return true;
}

function handleRelease(options: ExecuteWorldObjectCommandOptions, objectId: string): boolean {
  const result = options.store.release(objectId, options.actor.id);
  if (!result.accepted) {
    options.onRejected?.(result.reason);
    return false;
  }

  const object = result.object;
  options.syncCollider(object);
  options.broadcastAll({
    type: 'WORLD_OBJECT_UPDATE',
    object: toReplicated(object),
  });
  return true;
}

/**
 * Project a store object onto the wire.
 *
 * The holder id is included on purpose: it is what lets a receiving client
 * know it must render the replicated transform instead of its own, and it is
 * what makes "who is holding this" visible to the UI without a second query.
 * `placementOwnerPlayerId` and the internal clocks stay server-side — they are
 * bookkeeping, and shipping them would invite clients to reason about fields
 * they must not be trusted with.
 */
export function toReplicated(object: ManagedWorldObject): ReplicatedWorldObject {
  return {
    id: object.id,
    entityType: object.entityType,
    position: { ...object.position },
    rotation: { ...object.rotation },
    renderData: object.renderData,
    components: object.components,
    metadata: object.metadata,
    holderPlayerId: object.holderPlayerId,
    velocity: { ...object.velocity },
  };
}

/**
 * The standard port implementation, built from the session's own helpers.
 *
 * Kept as a factory so a test can supply fakes without importing the collision
 * authority, and so the exact numbers used for validation live in one readable
 * place rather than being spread across a 300-line options object.
 */
export function createWorldObjectIntentPorts(dependencies: {
  distanceBetween: (a: Vec3, b: Vec3) => number;
  isPositionValid: (position: Vec3, radius: number, halfHeight: number) => boolean;
}): WorldObjectIntentPorts {
  return {
    distanceBetween: dependencies.distanceBetween,
    isPositionValid: dependencies.isPositionValid,
    readVector: (raw) => {
      if (!raw || typeof raw !== 'object') return null;
      const candidate = raw as Partial<Vec3>;
      const { x, y, z } = candidate;
      if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return null;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
      return { x, y, z };
    },
  };
}
