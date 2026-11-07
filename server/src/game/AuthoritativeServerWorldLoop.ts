// File: server/src/game/AuthoritativeServerWorldLoop.ts
// Phase 5 — Server Game State Loop.
//
// Authoritative server world loop: runs ECS systems server-side, ticks AI
// behavior trees, applies DoTs/status effects, resolves combat hitboxes, and
// emits authoritative snapshots via ServerNetcodeRelay.
//
// Design rules:
//  - Authoritative: the server is the sole source of truth for all entity
//    state. Client inputs are intents; the server applies them and broadcasts
//    the resulting state.
//  - Fixed tick: runs at SERVER_TICK_RATE_HZ (20 Hz / 50 ms) regardless of
//    client send rate.
//  - Deterministic: same inputs + same initial state = same outputs.
//  - Data-driven only: pure number math + plain objects, no DOM / UI imports.
//  - Only imports from @shared/contracts, ../net/ServerNetcodeRelay,
//    ../db/SQLiteAccountDatabase, and Node built-ins.

import { Vec3, EntityState } from '@shared/contracts';
import { ServerNetcodeRelay, encodeSnapshotDiff } from '../net/ServerNetcodeRelay';
import type { PlayerInputPacket } from '../net/ServerNetcodeRelay';
import { SQLiteAccountDatabase } from '../db/SQLiteAccountDatabase';

// ─── Behavior tree node types (local to game module) ───────────────────────

export type BTStatus = 'running' | 'success' | 'failure';

export interface BTNode {
  readonly id: string;
  tick(blackboard: Map<string, unknown>): BTStatus;
  reset(): void;
}

// Selector: tries children in order; Success on first success, Running on
// first running, Failure only when all fail ("OR").
export class SelectorNode implements BTNode {
  readonly id: string;
  private readonly children: BTNode[];

  constructor(id: string, children: BTNode[] = []) {
    this.id = id;
    this.children = children;
  }

  addChild(child: BTNode): void {
    this.children.push(child);
  }

  tick(blackboard: Map<string, unknown>): BTStatus {
    for (const child of this.children) {
      const status = child.tick(blackboard);
      if (status === 'success') return 'success';
      if (status === 'running') return 'running';
    }
    return 'failure';
  }

  reset(): void {
    for (const child of this.children) child.reset();
  }
}

// Sequence: runs children in order; Failure on first failure, Running on
// first running, Success only when all succeed ("AND").
export class SequenceNode implements BTNode {
  readonly id: string;
  private readonly children: BTNode[];

  constructor(id: string, children: BTNode[] = []) {
    this.id = id;
    this.children = children;
  }

  addChild(child: BTNode): void {
    this.children.push(child);
  }

  tick(blackboard: Map<string, unknown>): BTStatus {
    for (const child of this.children) {
      const status = child.tick(blackboard);
      if (status === 'failure') return 'failure';
      if (status === 'running') return 'running';
    }
    return 'success';
  }

  reset(): void {
    for (const child of this.children) child.reset();
  }
}

// Inverter: flips Success <-> Failure, passes Running through.
export class InverterNode implements BTNode {
  readonly id: string;
  private readonly child: BTNode;

  constructor(id: string, child: BTNode) {
    this.id = id;
    this.child = child;
  }

  tick(blackboard: Map<string, unknown>): BTStatus {
    const status = this.child.tick(blackboard);
    if (status === 'success') return 'failure';
    if (status === 'failure') return 'success';
    return 'running';
  }

  reset(): void {
    this.child.reset();
  }
}

// Cooldown: prevents child from running more often than cooldownSeconds.
export class CooldownNode implements BTNode {
  readonly id: string;
  private readonly child: BTNode;
  private readonly cooldownSeconds: number;
  private lastRunTime = -Infinity;

  constructor(id: string, child: BTNode, cooldownSeconds: number) {
    this.id = id;
    this.child = child;
    this.cooldownSeconds = cooldownSeconds;
  }

  tick(blackboard: Map<string, unknown>): BTStatus {
    const now = (blackboard.get('__now') as number) ?? 0;
    if (now - this.lastRunTime < this.cooldownSeconds) return 'failure';
    const status = this.child.tick(blackboard);
    if (status === 'running') return 'running';
    this.lastRunTime = now;
    return status;
  }

  reset(): void {
    this.child.reset();
    this.lastRunTime = -Infinity;
  }
}

// Repeater: runs child repeatCount times per tick (forever if null).
export class RepeaterNode implements BTNode {
  readonly id: string;
  private readonly child: BTNode;
  private readonly repeatCount: number | null;

  constructor(id: string, child: BTNode, repeatCount: number | null = null) {
    this.id = id;
    this.child = child;
    this.repeatCount = repeatCount;
  }

  tick(blackboard: Map<string, unknown>): BTStatus {
    let lastStatus: BTStatus = 'success';
    const times = this.repeatCount ?? Infinity;
    for (let i = 0; i < times; i += 1) {
      lastStatus = this.child.tick(blackboard);
      if (lastStatus === 'running') return 'running';
    }
    return lastStatus;
  }

  reset(): void {
    this.child.reset();
  }
}

// BlackboardEquals: succeeds when blackboard[key] === expected.
export class BlackboardEqualsNode implements BTNode {
  readonly id: string;
  private readonly key: string;
  private readonly expected: unknown;

  constructor(id: string, key: string, expected: unknown) {
    this.id = id;
    this.key = key;
    this.expected = expected;
  }

  tick(blackboard: Map<string, unknown>): BTStatus {
    return blackboard.get(this.key) === this.expected ? 'success' : 'failure';
  }

  reset(): void {
    // no-op
  }
}

// BlackboardSet: sets blackboard[key] = value, then succeeds.
export class BlackboardSetNode implements BTNode {
  readonly id: string;
  private readonly key: string;
  private readonly value: unknown;

  constructor(id: string, key: string, value: unknown) {
    this.id = id;
    this.key = key;
    this.value = value;
  }

  tick(blackboard: Map<string, unknown>): BTStatus {
    blackboard.set(this.key, this.value);
    return 'success';
  }

  reset(): void {
    // no-op
  }
}

// InRange: succeeds when distance between two stored positions is within range.
export class InRangeNode implements BTNode {
  readonly id: string;
  private readonly sourceKey: string;
  private readonly targetKey: string;
  private readonly range: number;

  constructor(id: string, sourceKey: string, targetKey: string, range: number) {
    this.id = id;
    this.sourceKey = sourceKey;
    this.targetKey = targetKey;
    this.range = range;
  }

  tick(blackboard: Map<string, unknown>): BTStatus {
    const s = blackboard.get(this.sourceKey) as Vec3 | undefined;
    const t = blackboard.get(this.targetKey) as Vec3 | undefined;
    if (!s || !t) return 'failure';
    const dx = s.x - t.x;
    const dy = s.y - t.y;
    const dz = s.z - t.z;
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
    return dist <= this.range ? 'success' : 'failure';
  }

  reset(): void {
    // no-op
  }
}

// ─── World entity ──────────────────────────────────────────────────────────

export interface WorldEntity {
  entityId: string;
  type: string;
  position: Vec3;
  rotation: Vec3;
  velocity: Vec3;
  health: number;
  maxHealth: number;
  isPlayer: boolean;
  isMob: boolean;
  archetypeId?: string;
  level?: number;
  experience?: number;
  behaviorTree?: BTNode[];
  blackboard: Map<string, unknown>;
  statusEffects: Array<{ effectId: string; remainingMs: number; magnitude: number }>;
  lastUpdated: number;
}

// ─── AuthoritativeServerWorldLoop ─────────────────────────────────────────

export interface AuthoritativeServerWorldLoopOptions {
  tickRateHz?: number;
  netcode: ServerNetcodeRelay;
  db: SQLiteAccountDatabase;
  maxEntities?: number;
}

export class AuthoritativeServerWorldLoop {
  private readonly options: Required<AuthoritativeServerWorldLoopOptions>;
  private readonly netcode: ServerNetcodeRelay;
  private readonly db: SQLiteAccountDatabase;

  private readonly entities = new Map<string, WorldEntity>();
  private tickInterval: ReturnType<typeof setInterval> | null = null;
  private currentTickValue = 0;
  private serverStartTimeMs = 0;
  private nextEntityId = 0;

  constructor(options: AuthoritativeServerWorldLoopOptions) {
    this.options = {
      tickRateHz: options.tickRateHz ?? 20,
      netcode: options.netcode,
      db: options.db,
      maxEntities: options.maxEntities ?? 1000,
    };
    this.netcode = options.netcode;
    this.db = options.db;
    this.serverStartTimeMs = Date.now();
  }

  get tickRateHz(): number {
    return this.options.tickRateHz;
  }

  get currentTick(): number {
    return this.currentTickValue;
  }

  get entityCount(): number {
    return this.entities.size;
  }

  /** Start the world loop tick timer. */
  start(): void {
    const stepMs = 1000 / this.options.tickRateHz;
    let nextTickTime = Date.now();

    this.tickInterval = setInterval(() => {
      const now = Date.now();
      nextTickTime += stepMs;
      if (nextTickTime < now) nextTickTime = now;
      this.tick(now);
    }, stepMs);

    this.tickInterval.unref?.();
  }

  /** Stop the world loop. */
  stop(): void {
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
  }

  /** Create a new entity and add it to the world. */
  spawnEntity(type: string, position: Vec3, rotation: Vec3, options?: {
    health?: number;
    maxHealth?: number;
    isPlayer?: boolean;
    isMob?: boolean;
    archetypeId?: string;
  }): string {
    const entityId = `entity_${++this.nextEntityId}`;
    const entity: WorldEntity = {
      entityId,
      type,
      position: { ...position },
      rotation: { ...rotation },
      velocity: { x: 0, y: 0, z: 0 },
      health: options?.health ?? 100,
      maxHealth: options?.maxHealth ?? 100,
      isPlayer: options?.isPlayer ?? false,
      isMob: options?.isMob ?? false,
      archetypeId: options?.archetypeId,
      level: options?.isMob ? 1 : undefined,
      experience: 0,
      behaviorTree: options?.isMob ? this.createMobBehaviorTree() : undefined,
      blackboard: new Map(),
      statusEffects: [],
      lastUpdated: Date.now(),
    };
    this.entities.set(entityId, entity);
    return entityId;
  }

  /** Remove an entity from the world. */
  destroyEntity(entityId: string): boolean {
    return this.entities.delete(entityId);
  }

  /** Get an entity by id. */
  getEntity(entityId: string): WorldEntity | undefined {
    return this.entities.get(entityId);
  }

  /** Get all entities. */
  getAllEntities(): WorldEntity[] {
    return Array.from(this.entities.values());
  }

  /** Apply a player input packet to the entity. */
  applyPlayerInput(clientId: string, packet: PlayerInputPacket): void {
    const entity = this.entities.get(clientId);
    if (!entity || !entity.isPlayer) return;

    const blackboard = entity.blackboard;
    blackboard.set('lastInput', {
      forward: packet.forward,
      right: packet.right,
      yaw: packet.yaw,
      pitch: packet.pitch,
      jump: packet.jump,
      fire: packet.fire,
      timestamp: packet.timestampSeconds,
    });
    blackboard.set('__now', Date.now() / 1000);
  }

  /** Main tick: apply inputs, run behavior trees, apply status effects,
   *  resolve combat, and broadcast snapshot. */
  tick(nowMs: number): void {
    this.currentTickValue += 1;
    const stepSec = 1 / this.options.tickRateHz;
    const nowSec = nowMs / 1000;

    // 1. Apply buffered player inputs to entities
    for (const [clientId, entity] of this.entities) {
      if (!entity.isPlayer) continue;
      const blackboard = entity.blackboard;
      const lastInput = blackboard.get('lastInput') as {
        forward: number;
        right: number;
        yaw: number;
        pitch: number;
        jump: boolean;
        fire: boolean;
        timestamp: number;
      } | undefined;
      if (lastInput) {
        const moveSpeed = 5.0;
        const yaw = entity.rotation.y;
        const forwardX = Math.sin(yaw);
        const forwardZ = Math.cos(yaw);
        const rightX = Math.cos(yaw);
        const rightZ = -Math.sin(yaw);

        let dx = 0;
        let dz = 0;
        if (lastInput.forward > 0) {
          dx += forwardX * moveSpeed * stepSec;
          dz += forwardZ * moveSpeed * stepSec;
        }
        if (lastInput.forward < 0) {
          dx -= forwardX * moveSpeed * stepSec;
          dz -= forwardZ * moveSpeed * stepSec;
        }
        if (lastInput.right > 0) {
          dx += rightX * moveSpeed * stepSec;
          dz += rightZ * moveSpeed * stepSec;
        }
        if (lastInput.right < 0) {
          dx -= rightX * moveSpeed * stepSec;
          dz -= rightZ * moveSpeed * stepSec;
        }

        entity.position.x += dx;
        entity.position.z += dz;
        entity.velocity.x = dx / stepSec;
        entity.velocity.z = dz / stepSec;

        if (lastInput.yaw !== 0) {
          entity.rotation.y += lastInput.yaw * 0.1;
        }

        if (lastInput.jump && entity.blackboard.get('jumpHeld') !== true) {
          entity.blackboard.set('jumpHeld', true);
          entity.position.y += 2.0;
        } else if (!lastInput.jump) {
          entity.blackboard.set('jumpHeld', false);
        }

        entity.position.y -= 9.81 * stepSec;
        if (entity.position.y < 1.0) {
          entity.position.y = 1.0;
          entity.velocity.y = 0;
        }
      }
    }

    // 2. Run behavior trees for mobs
    for (const [entityId, entity] of this.entities) {
      if (!entity.isMob || !entity.behaviorTree) continue;
      const blackboard = entity.blackboard;
      blackboard.set('__now', nowSec);
      blackboard.set('entityId', entityId);
      blackboard.set('position', { ...entity.position });

      for (const node of entity.behaviorTree) {
        node.tick(blackboard);
      }
    }

    // 3. Apply status effects (DoTs)
    for (const [entityId, entity] of this.entities) {
      const remaining: Array<{ effectId: string; remainingMs: number; magnitude: number }> = [];
      for (const effect of entity.statusEffects) {
        effect.remainingMs -= stepSec * 1000;
        if (effect.remainingMs > 0) {
          remaining.push(effect);
          if (effect.effectId === 'poison' || effect.effectId === 'bleed') {
            entity.health = Math.max(0, entity.health - effect.magnitude * stepSec);
          }
        }
      }
      entity.statusEffects = remaining;

      if (entity.health <= 0 && entity.isMob) {
        this.destroyEntity(entityId);
      }
    }

    // 4. Resolve combat hitboxes (simple proximity-based)
    this.resolveCombat();

    // 5. Broadcast snapshot
    this.broadcastSnapshot(nowMs);
  }

  /** Resolve combat hitboxes between entities. */
  private resolveCombat(): void {
    const entities = Array.from(this.entities.values());
    for (let i = 0; i < entities.length; i += 1) {
      const a = entities[i];
      for (let j = i + 1; j < entities.length; j += 1) {
        const b = entities[j];
        const dx = a.position.x - b.position.x;
        const dy = a.position.y - b.position.y;
        const dz = a.position.z - b.position.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const hitRange = 2.0;

        if (dist <= hitRange) {
          if (a.isPlayer && b.isMob) {
            b.health = Math.max(0, b.health - 10);
            a.blackboard.set('lastHit', { targetId: b.entityId, timestamp: Date.now() });
          }
          if (b.isPlayer && a.isMob) {
            a.health = Math.max(0, a.health - 10);
            b.blackboard.set('lastHit', { targetId: a.entityId, timestamp: Date.now() });
          }
        }
      }
    }
  }

  private broadcastSnapshot(nowMs: number): void {
    const entities: Array<{
      readonly entityId: string;
      readonly x: number;
      readonly y: number;
      readonly z: number;
      readonly yaw: number;
    }> = [];

    for (const entity of this.entities.values()) {
      entities.push({
        entityId: entity.entityId,
        x: entity.position.x,
        y: entity.position.y,
        z: entity.position.z,
        yaw: entity.rotation.y,
      });
    }

    const packet = {
      tick: this.currentTick,
      ack: 0,
      entityCount: entities.length,
      entities,
    };

    const buffer = encodeSnapshotDiff(packet);
    this.netcode.broadcastBinary(buffer);
  }

  /** Create a simple behavior tree for a mob. */
  private createMobBehaviorTree(): BTNode[] {
    const inRangeNode = new InRangeNode('inRange', 'entityPosition', 'playerPosition', 10);
    const attackNode = new BlackboardSetNode('attack', 'currentAction', 'attack');
    const wanderNode = new BlackboardSetNode('wander', 'currentAction', 'wander');

    const attackSequence = new SequenceNode('attackSeq', [inRangeNode, attackNode]);
    const wanderSequence = new SequenceNode('wanderSeq', [wanderNode]);
    const root = new SelectorNode('root', [attackSequence, wanderSequence]);

    return [root];
  }
}

export const authoritativeServerWorldLoop = new AuthoritativeServerWorldLoop({
  netcode: undefined as unknown as ServerNetcodeRelay,
  db: undefined as unknown as SQLiteAccountDatabase,
});
