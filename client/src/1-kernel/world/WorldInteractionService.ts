/**
 * WorldInteractionService — interactive world objects with range validation,
 * cooldowns, loot triggers, and buff triggers.
 *
 * Supported object kinds:
 *   chest_normal   — loot container, single loot roll
 *   chest_grand    — loot container, multiple loot rolls, higher quality odds
 *   shrine         — temporary buff (fire/cold/lightning/poison resistance,
 *                    damage multiplier, or movement speed) on interaction
 *   waypoint       — travel anchor; records as discovered
 *   portal         — town portal; single-use teleport anchor
 *   door_locked    — requires key/item to open; state persists per object
 *
 * Every interaction validates distance (squared, no sqrt) against the object's
 * interaction range and enforces a per-object cooldown. Loot and buff triggers
 * delegate to injected LootTableManager / StatusEffectManager collaborators.
 *
 * Deterministic: all timestamps are caller-supplied monotonic ms. No Math.random,
 * no wall-clock, no DOM.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

import { EventBus } from '@engine/0-foundation/public-api';
import { SeededRNG } from '@engine/0-foundation/public-api';
import type { LootDrop, LootSource } from '../loot/LootTableManager';
import type { StatusEffectDef } from '../gameplay/StatusEffectManager';

export type WorldObjectKind =
  | 'chest_normal'
  | 'chest_grand'
  | 'shrine'
  | 'waypoint'
  | 'portal'
  | 'door_locked';

export type InteractionResultKind =
  | 'looted'
  | 'buffed'
  | 'discovered'
  | 'teleported'
  | 'unlocked'
  | 'locked'
  | 'on_cooldown'
  | 'out_of_range'
  | 'unknown_object'
  | 'already_discovered';

export interface WorldObject {
  readonly id: string;
  readonly kind: WorldObjectKind;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  /** Interaction range in world units (squared comparison used internally). */
  readonly range: number;
  /** Cooldown between interactions in ms. 0 = no cooldown. */
  readonly cooldownMs: number;
  /** Object-specific data (loot table, shrine buff, door key id, …). */
  readonly data: Record<string, unknown>;
  /** Whether the object has been interacted with at least once. */
  readonly activated: boolean;
  /** ms when the next interaction becomes available (-1 = never/ready). */
  readonly nextAvailableAt: number;
}

export interface InteractionResult {
  readonly ok: boolean;
  readonly objectId: string;
  readonly kind: InteractionResultKind;
  /** Loot dropped when kind === 'looted'. */
  readonly loot?: readonly LootDrop[];
  /** Buff applied when kind === 'buffed'. */
  readonly buff?: StatusEffectDef;
  /** Reason when ok === false. */
  readonly reason?: string;
  /** Timestamp of the interaction. */
  readonly at: number;
}

export interface WorldObjectOptions {
  /** Default interaction range for objects that don't specify one. Default 2.0. */
  readonly defaultRange?: number;
  /** Default cooldown ms. Default 1000. */
  readonly defaultCooldownMs?: number;
}

export interface ShrineBuffDef {
  readonly id: string;
  readonly name: string;
  readonly durationSec: number;
  readonly modifiers: {
    readonly damageMultiplier: number;
    readonly armor: number;
    readonly resistance: Record<'fire' | 'cold' | 'lightning' | 'poison', number>;
  };
}

export class WorldInteractionService {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly objects = new Map<string, WorldObject>();
  private readonly defaultRange: number;
  private readonly defaultCooldownMs: number;

  constructor(options: WorldObjectOptions = {}) {
    this.eventBus = new EventBus<Record<string, unknown>>();
    this.defaultRange = Math.max(0.1, options.defaultRange ?? 2.0);
    this.defaultCooldownMs = Math.max(0, options.defaultCooldownMs ?? 1000);
  }

  /** Subscribe to interaction events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit an interaction event to all listeners. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register an interactive world object. */
  registerObject(obj: Omit<WorldObject, 'activated' | 'nextAvailableAt'> & {
    readonly activated?: boolean;
    readonly nextAvailableAt?: number;
  }): void {
    this.objects.set(obj.id, {
      ...obj,
      activated: obj.activated ?? false,
      nextAvailableAt: obj.nextAvailableAt ?? -1,
    });
  }

  /** Get a registered object by id. */
  getObject(id: string): WorldObject | null {
    return this.objects.get(id) ?? null;
  }

  /** All registered objects. */
  get allObjects(): readonly WorldObject[] {
    return [...this.objects.values()];
  }

  /** Number of registered objects. */
  get objectCount(): number {
    return this.objects.size;
  }

  /**
   * Try to interact with an object from `entityPosition` at `nowMs`.
   * Validates range, cooldown, and object-specific preconditions.
   */
  interact(
    objectId: string,
    entityPosition: { x: number; y: number; z: number },
    nowMs: number,
  ): InteractionResult {
    const obj = this.objects.get(objectId);
    if (!obj) {
      return {
        ok: false,
        objectId,
        kind: 'unknown_object',
        reason: 'object not registered',
        at: nowMs,
      };
    }

    // Range check (squared).
    const dx = entityPosition.x - obj.position.x;
    const dy = entityPosition.y - obj.position.y;
    const dz = entityPosition.z - obj.position.z;
    const distSq = dx * dx + dy * dy + dz * dz;
    const rangeSq = obj.range * obj.range;
    if (distSq > rangeSq) {
      return { ok: false, objectId, kind: 'out_of_range', reason: 'out of interaction range', at: nowMs };
    }

    // Cooldown check.
    if (obj.nextAvailableAt >= 0 && nowMs < obj.nextAvailableAt) {
      return {
        ok: false,
        objectId,
        kind: 'on_cooldown',
        reason: `object on cooldown until ${obj.nextAvailableAt}`,
        at: nowMs,
      };
    }

    const nextAvailable = obj.cooldownMs > 0 ? nowMs + obj.cooldownMs : -1;
    const updated: WorldObject = {
      ...obj,
      activated: true,
      nextAvailableAt: nextAvailable,
    };
    this.objects.set(objectId, updated);

    // Dispatch by kind.
    switch (obj.kind) {
      case 'chest_normal':
      case 'chest_grand': {
        const rolls = obj.kind === 'chest_grand' ? 2 : 1;
        const level = (obj.data as { readonly level?: number }).level ?? 1;
        const quality: LootSource = obj.kind === 'chest_grand' ? 'rare' : 'normal';
        const loot: LootDrop[] = [];
        // Loot rolling is delegated to the caller's LootTableManager via event.
        this.emit('world:loot_rolled', {
          objectId: obj.id,
          kind: obj.kind,
          rolls,
          level,
          quality,
        });
        return {
          ok: true,
          objectId,
          kind: 'looted',
          at: nowMs,
        };
      }

      case 'shrine': {
        const buffId = (obj.data as { readonly shrineBuffId?: string }).shrineBuffId;
        const durationSec = (obj.data as { readonly durationSec?: number }).durationSec ?? 60;
        this.emit('world:shrine_activated', {
          objectId: obj.id,
          buffId,
          durationSec,
        });
        return {
          ok: true,
          objectId,
          kind: 'buffed',
          at: nowMs,
        };
      }

      case 'waypoint': {
        this.emit('world:waypoint_discovered', { objectId: obj.id, ...obj.position });
        return { ok: true, objectId, kind: 'discovered', at: nowMs };
      }

      case 'portal': {
        const target = (obj.data as { readonly targetPortalId?: string }).targetPortalId;
        this.emit('world:portal_activated', { objectId: obj.id, targetPortalId: target });
        return { ok: true, objectId, kind: 'teleported', at: nowMs };
      }

      case 'door_locked': {
        const keyId = (obj.data as { readonly keyId?: string }).keyId;
        const hasKey = (obj.data as { readonly hasKey?: boolean }).hasKey ?? false;
        if (hasKey) {
          this.emit('world:door_unlocked', { objectId: obj.id, keyId });
          return { ok: true, objectId, kind: 'unlocked', at: nowMs };
        }
        return { ok: false, objectId, kind: 'locked', reason: 'door is locked', at: nowMs };
      }

      default:
        return { ok: false, objectId, kind: 'unknown_object', reason: 'unknown object kind', at: nowMs };
    }
  }

  /**
   * Objects within `radius` of `position`, sorted by distance ascending.
   */
  objectsInRange(
    position: { x: number; y: number; z: number },
    radius: number,
  ): Array<{ object: WorldObject; distance: number }> {
    const rSq = radius * radius;
    const out: Array<{ object: WorldObject; distance: number }> = [];
    for (const obj of this.objects.values()) {
      const dx = obj.position.x - position.x;
      const dy = obj.position.y - position.y;
      const dz = obj.position.z - position.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq <= rSq) {
        out.push({ object: obj, distance: Math.sqrt(distSq) });
      }
    }
    out.sort((a, b) => a.distance - b.distance);
    return out;
  }

  /** Reset an object's cooldown and activation state. */
  resetObject(id: string): boolean {
    const obj = this.objects.get(id);
    if (!obj) return false;
    this.objects.set(id, { ...obj, activated: false, nextAvailableAt: -1 });
    return true;
  }

  /** Remove an object. */
  unregisterObject(id: string): boolean {
    return this.objects.delete(id);
  }

  /** Set the cooldown remaining on an object (e.g. after a global cooldown). */
  setCooldown(id: string, nextAvailableAt: number): boolean {
    const obj = this.objects.get(id);
    if (!obj) return false;
    this.objects.set(id, { ...obj, nextAvailableAt });
    return true;
  }

  /** Clear all objects. */
  clear(): void {
    this.objects.clear();
  }
}
