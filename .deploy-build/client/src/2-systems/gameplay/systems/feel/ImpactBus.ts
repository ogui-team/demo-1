/**
 * ImpactBus — the only door into the feel layer.
 *
 * WHY A BUFFER AND NOT DIRECT CALLS
 * ---------------------------------
 * An impact is resolved deep inside the GAS reaction chain, during a call stack
 * that is already several frames deep. If the feel systems ran inline at that
 * point, every one of them would execute at an arbitrary point inside combat
 * resolution, and the ordering between them would depend on which reaction
 * happened to fire first. Buffering and draining at a fixed point in the tick
 * makes the whole layer order-independent: `drain()` visits impacts in resolve
 * order, every frame, at one place.
 *
 * ZERO ALLOCATION
 * ---------------
 * The ring slots are pre-allocated `ImpactEvent` objects created once in the
 * constructor. `publish()` mutates a slot; it never creates one. `drain()` walks
 * a primitive range and never iterates a copied array (note the contrast with
 * `0-foundation/foundation/EventBus.emit`, which does `[...bucket]` on every
 * emit — fine for config events, wrong for this).
 *
 * The visitor receives a BORROWED reference that the bus will overwrite on the
 * next publish after the drain. Consumers must not retain it.
 *
 * OVERFLOW
 * --------
 * On a full ring the oldest pending impact is overwritten, not the newest. A
 * late heavy impact that displaces a stale light one is the better failure: the
 * frame you can see is the frame that still matters. `droppedCount` makes the
 * loss observable instead of silent.
 */

import { createPooledImpact, type ImpactEvent } from './ImpactEvent';

export type ImpactVisitor = (impact: ImpactEvent) => void;

export const DEFAULT_IMPACT_CAPACITY = 256;

export class ImpactBus {
  private readonly ring: ImpactEvent[];
  private readonly ringSize: number;

  /** Index of the next slot to write. */
  private head = 0;
  /** Pending impacts, valid in [oldest, head). */
  private count = 0;
  private sequence = 0;
  private dropped = 0;
  private currentTick = 0;

  constructor(capacity: number = DEFAULT_IMPACT_CAPACITY) {
    const size = Math.max(1, Math.floor(capacity));
    this.ringSize = size;
    this.ring = new Array<ImpactEvent>(size);
    for (let i = 0; i < size; i++) {
      this.ring[i] = createPooledImpact('', '', '');
    }
  }

  /**
   * Stamps every subsequent impact with this tick. The caller owns the tick
   * counter; the bus never reads a clock, which is what keeps this layer
   * replay-deterministic.
   */
  setTick(tick: number): void {
    this.currentTick = tick;
  }

  publish(
    kind: number,
    attackerId: string,
    targetId: string,
    weaponId: string,
    attackerX: number, attackerY: number, attackerZ: number,
    targetX: number, targetY: number, targetZ: number,
    damage: number,
    isCrit: boolean,
    isKill: boolean,
  ): void {
    if (this.count === this.ringSize) {
      this.dropped++;
    } else {
      this.count++;
    }

    const slot = this.ring[this.head];
    this.head = this.head + 1 === this.ringSize ? 0 : this.head + 1;

    slot.tick = this.currentTick;
    slot.sequence = this.sequence++;
    slot.kind = kind;
    slot.attackerId = attackerId;
    slot.targetId = targetId;
    slot.weaponId = weaponId;
    slot.attackerX = attackerX;
    slot.attackerY = attackerY;
    slot.attackerZ = attackerZ;
    slot.targetX = targetX;
    slot.targetY = targetY;
    slot.targetZ = targetZ;
    slot.damage = damage;
    slot.isCrit = isCrit;
    slot.isKill = isKill;
  }

  /**
   * Visit every pending impact oldest-first, then clear the queue.
   * Re-entrant publishing from inside a visitor is deliberately not supported:
   * a publish during drain would land in a slot that has already been visited.
   * Combat code publishes during simulation; the coordinator drains afterwards.
   */
  drain(visitor: ImpactVisitor): void {
    if (this.count === 0) return;

    const ringSize = this.ringSize;
    let oldest = this.head - this.count;
    if (oldest < 0) oldest += ringSize;

    for (let i = 0; i < this.count; i++) {
      visitor(this.ring[oldest]);
      oldest = oldest + 1 === ringSize ? 0 : oldest + 1;
    }

    this.count = 0;
  }

  get pendingCount(): number { return this.count; }
  get droppedCount(): number { return this.dropped; }
  get capacity(): number { return this.ring.length; }
}
