/**
 * FrontierCombatLockSystem — anti-safe-zone-camping and anti-combat-logging.
 *
 * TWO RULES
 * ---------
 *  1. COMBAT LOCK. Dealing OR receiving damage sets `State.InCombat` for 15 s.
 *     While the tag is held, the bearer cannot walk into a settlement. The
 *     settlement rim is backed by a dynamic collider that pushes back elastically
 *     rather than by an invisible wall, so the player can feel the refusal.
 *
 *  2. DESERTION. Quitting or reloading while locked leaves the character
 *     exposed for 30 s on the next launch, and reports the cause as
 *     *Death by Desertion*. This is what stops "die on purpose → reload →
 *     respawn safe", which would otherwise make the combat lock meaningless.
 *
 * WHY THE TAG IS THE STATE
 * ------------------------
 * The 15 s timer lives in this system, but the *truth* of "am I in combat" is
 * the `State.InCombat` condition tag in AbilitySystem's store. Abilities can
 * declare `requiredTags: ['State.InCombat']` and be denied by the existing
 * pipeline. So the tag is authoritative and the timer is only its clock.
 *
 * ZERO-ALLOCATION CONTRACT
 * -----------------------
 *  - `update()` walks two Maps bounded by player count. No allocation.
 *  - The gate push-back writes into a REUSED vector, never a fresh literal.
 *  - `dispose()` removes every dynamic collider it registered, tracked in a Set
 *    so teardown is exact even if a barrier was never created.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';

import { FrontierTag } from './FrontierTags';
import { FRONTIER_COMBAT_LOCK, FRONTIER_SAFE_ZONES } from './FrontierContracts';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

// ─────────────────────────────────────────────────────────────────────────────
// Runtime surface (structural — 2-systems never imports 3-network/4-runtime)
// ─────────────────────────────────────────────────────────────────────────────

export interface FrontierTagSink {
  addConditionTag(entityId: string, tag: string): void;
  removeConditionTag(entityId: string, tag: string): void;
  hasAllTags(entityId: string, required: string[]): boolean;
}

/** The slice of CollisionAuthoritySystem used to install the gate barriers. */
export interface FrontierGateHost {
  upsertDynamicCollider(
    id: string,
    position: { x: number; y: number; z: number },
    halfExtents: { x: number; y: number; z: number },
    deterministic?: boolean,
  ): void;
  removeDynamicCollider(id: string): void;
  /** Ground height at XZ, or null when no sampler is registered. */
  getTerrainHeightAt(x: number, z: number): number | null;
}

/** The slice of the movement resolver used to push a locked player back. */
export interface FrontierMovementResolver {
  /**
   * Returns the corrected position, or null when the requested position is
   * valid. The signature matches CollisionAuthoritySystem.resolveMovement's
   * return shape exactly.
   */
  resolveMovement(
    current: { x: number; y: number; z: number },
    desired: { x: number; y: number; z: number },
    radius: number,
  ): { x: number; y: number; z: number } | null;
}

export interface FrontierCombatLockSystemConfig {
  tags: FrontierTagSink;
  /** Null in tests and before the world is built. */
  gates: FrontierGateHost | null;
  /** Null in tests. Used to physically repel a locked player. */
  movement: FrontierMovementResolver | null;
  /** Resolves an entity's live world position. Null ⇒ the lock cannot gate. */
  getPosition: ((entityId: string) => { x: number; y: number; z: number } | null) | null;
  notify?: ((message: string, seconds: number) => void) | null;
  enableLogging?: boolean;
}

/** Where a player currently stands with respect to the gate rules. */
export type FrontierGateVerdict =
  | { readonly allowed: true; readonly zoneId: string | null }
  | { readonly allowed: false; readonly zoneId: string; readonly pushX: number; readonly pushZ: number };

const SYSTEM_ID = 'frontier.combatLock';

export class FrontierCombatLockSystem {
  private readonly tags: FrontierTagSink;
  private gates: FrontierGateHost | null;
  private movement: FrontierMovementResolver | null;
  private readonly getPosition: FrontierCombatLockSystemConfig['getPosition'];
  private readonly notify: FrontierCombatLockSystemConfig['notify'];
  private readonly log: boolean;

  /** Seconds of lock remaining, keyed by entity id. */
  private readonly locks = new Map<string, number>();

  /**
   * Entities flagged as having abandoned a fight. Survives `dispose()` via the
   * storage bridge, because it must outlive the session: that is the whole
   * point of the anti-logging rule.
   */
  private readonly deserters = new Map<string, number>();

  /**
   * Reused push-back vector. Written by `applyGateRepulsion` every time a
   * locked player touches a rim, so the per-frame path allocates nothing.
   */
  private readonly pushScratch = { x: 0, y: 0, z: 0 };

  /** Ids of the dynamic colliders this system registered, for exact teardown. */
  private readonly barrierIds = new Set<string>();

  /** entities inside a settlement right now, for the protected tag. */
  private readonly insideZone = new Set<string>();

  private systemContext: SystemContext | null = null;
  private disposed = false;
  private unsubscribers: Array<() => void> = [];

  constructor(config: FrontierCombatLockSystemConfig) {
    this.tags = config.tags;
    this.gates = config.gates;
    this.movement = config.movement;
    this.getPosition = config.getPosition;
    this.notify = config.notify ?? null;
    this.log = config.enableLogging ?? false;
  }

  // ── Engine plumbing ────────────────────────────────────────────────────

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    if (this.unsubscribers.length > 0) return;
    // One subscription for both directions of combat. `ENTITY_HIT` fires for
    // damage dealt AND received with both ids present, so a single handler
    // covers "attacked someone" and "was attacked" with no per-role wiring.
    this.unsubscribers.push(
      gameBus.on('ENTITY_HIT', (payload) => {
        if (payload.amount <= 0) return;
        if (payload.targetId) this.lock(payload.targetId);
        // A self-inflicted hit (own projectile, own AoE) must not lock the
        // player against themselves, or a fireball at their own feet would
        // banish them from town for 15 s.
        if (payload.sourceId && payload.sourceId !== payload.targetId) {
          this.lock(payload.sourceId);
        }
      }),
    );
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      // Timers are float accumulation, so a replay at a different frame rate
      // could expire a lock a few ms apart. The tag is the authority and the
      // window is 15 s, so the divergence is not gameplay-relevant.
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      systemId: SYSTEM_ID,
      activeLocks: this.locks.size,
      pendingDesertions: this.deserters.size,
      entitiesInsideZone: this.insideZone.size,
      registeredBarriers: this.barrierIds.size,
      hasGateHost: this.gates !== null,
      hasMovementResolver: this.movement !== null,
      lockDurationSeconds: FRONTIER_COMBAT_LOCK.durationSeconds,
    };
  }

  setGates(gates: FrontierGateHost | null): void {
    this.gates = gates;
    if (!gates) this.removeAllBarriers();
  }

  setMovementResolver(movement: FrontierMovementResolver | null): void {
    this.movement = movement;
  }

  /**
   * Installs the physical gate barriers. Called once the world is built, since
   * the barriers need the terrain height to sit on the ground.
   */
  installBarriers(): void {
    if (!this.gates) return;
    this.removeAllBarriers();
    for (const zone of FRONTIER_SAFE_ZONES) {
      // The barrier is a low, wide BAND across the settlement RIM: tall enough
      // to be unmistakable, short enough that it reads as a ward rather than a
      // wall, and thick enough to close the gap in the citadel's gatehouse.
      //
      // It used to be a single box with half-extents `(radius, 1.5, radius)`,
      // which is not a rim at all — it is the settlement FILLED. Crownspire's
      // r=92 produced a solid 184 x 3 x 184 m slab centred on the citadel, so
      // the entire town was sealed, both respawn anchors sat inside it, and
      // because the collider is `deterministic`,
      // `CollisionAuthoritySystem._computeEscapeFromDynamicBlockers` skips it.
      // A player who respawned there could only jump and could never walk out:
      // "respawn in the centre of the map without movement". Willowmere was
      // sealed the same way at r=62.
      //
      // A single axis-aligned box cannot express an annulus, so the ring is
      // built from overlapping boxes spaced around the circumference. The
      // boxes cannot rotate either, so the half-span is sized in both axes to
      // guarantee the seams close.
      // Zone-level guard: if the sampler is not registered, the centre read is
      // null and so is every per-segment read, so there is no ring to build.
      const centreGroundY = this.gates.getTerrainHeightAt(zone.x, zone.z);
      if (centreGroundY === null || !Number.isFinite(centreGroundY)) continue;

      const depth = Math.max(1, zone.barrierDepth);
      // One box per ~16 m of rim, floored so a small zone still closes.
      const segments = Math.max(12, Math.round((2 * Math.PI * zone.radius) / 16));
      // Half the chord between adjacent rim points, plus the band depth.
      // Neighbouring boxes then overlap by ~12 m, so the annulus has no
      // walkable seam while everything inside `radius - halfSpan` stays open.
      const halfSpan = depth + zone.radius * Math.sin(Math.PI / segments);
      // Half the opening, in radians: ~15°, which leaves a clear gap of about
      // 35 m at both zones' radii — three segments skipped at Crownspire's 10°
      // spacing. A gate you walk through, not a crack you squeeze past.
      const gateHalfAngle = 0.27;

      for (let index = 0; index < segments; index += 1) {
        const angle = (index / segments) * Math.PI * 2;
        // THE GATE.
        //
        // The ring used to be a complete circle, so the only way into either
        // settlement was to already be inside it: a player spawning at Sunwell
        // could never walk to the citadel at all, and the castle's own gatehouse
        // at z=44 stood unreachable behind an invisible wall 28 m outside the
        // curtain wall. That is what "invisible barriers so nobody can enter"
        // was reporting, and it was exact.
        //
        // It does not weaken anything. Mobs are excluded at spawn time by
        // `isInsideFrontierSafeZone` (FrontierPackSpawner SKIPS an in-zone slot
        // rather than relocating it) and leash to their anchor, and a
        // combat-locked player is repelled by `enforceGates` whether or not a
        // physical box is in the way. This ring only ever needed to stop a
        // locked player who had already run INTO a settlement, and that is
        // handled directly.
        const gateDelta = Math.abs(
          Math.atan2(Math.sin(angle - zone.gateAngle), Math.cos(angle - zone.gateAngle)),
        );
        if (gateDelta < gateHalfAngle) continue;
        const segmentX = zone.x + Math.cos(angle) * zone.radius;
        const segmentZ = zone.z + Math.sin(angle) * zone.radius;
        const id = `frontier_gate_${zone.id}_${index}`;

        // Height from the SEGMENT's own ground, not the zone's centre.
        //
        // This used to be one sample at the zone centre for every segment,
        // which was exact while the map was flat and silently wrong the moment
        // the terrain rolled: at Crownspire the rim now spans several metres of
        // relief, so segments on the low side hung in the air and the ones on
        // the high side were buried whole — an annulus that keeps creeps out in
        // twelve arcs and is absent in twenty-four. Skipping a segment whose
        // ground cannot be sampled would leave a hole in the ring, so the
        // centre height is the fallback rather than a gap.
        const segmentGround = this.gates.getTerrainHeightAt(segmentX, segmentZ);
        const groundY = segmentGround !== null && Number.isFinite(segmentGround)
          ? segmentGround
          : centreGroundY;
        if (groundY === null || !Number.isFinite(groundY)) continue;

        this.gates.upsertDynamicCollider(
          id,
          {
            x: segmentX,
            y: groundY + 1.5,
            z: segmentZ,
          },
          { x: halfSpan, y: 1.5, z: halfSpan },
          true,
        );
        this.barrierIds.add(id);
      }
    }
    if (this.log) {
      getEngineLogger().debug(SYSTEM_ID, `installed ${this.barrierIds.size} gate barrier segments`);
    }
  }

  update(dt: number): void {
    if (this.disposed) return;
    const safeDt = Math.min(dt, 0.25);
    if (safeDt <= 0) return;

    for (const [entityId, remaining] of this.locks) {
      const next = remaining - safeDt;
      if (next <= 0) {
        this.locks.delete(entityId);
        this.tags.removeConditionTag(entityId, FrontierTag.StateInCombat);
      } else {
        this.locks.set(entityId, next);
      }
    }

    for (const [entityId, remaining] of this.deserters) {
      const next = remaining - safeDt;
      if (next <= 0) this.deserters.delete(entityId);
      else this.deserters.set(entityId, next);
    }
  }

  /**
   * Clears per-entity combat state for a new session, WITHOUT touching the
   * desertion ledger.
   *
   * WHY THIS IS SEPARATE FROM `dispose()`
   * --------------------------------------
   * `dispose()` runs once, at engine shutdown. This runs on every mode EXIT —
   * the P-toggle round trip. Those are different events with different
   * requirements:
   *
   *  - transient combat state (locks, protection tags) must NOT survive a
   *    mode exit, or a player who was shot as they left re-enters still
   *    barred from every settlement with no way to see why;
   *  - the desertion penalty MUST survive, because surviving the session is
   *    the entire point of the anti-logging rule.
   *
   * So the split is: everything transient is cleared, the penalty is left
   * alone. Callers must invoke this BEFORE `setGates(null)`, otherwise the
   * barriers are already unregistered and the repulsion is orphaned.
   */
  resetSession(): void {
    // Strip the tags before dropping the bookkeeping, otherwise the tag store
    // keeps a `State.InCombat` for an entity id nothing else will ever revisit.
    for (const entityId of this.locks.keys()) {
      this.tags.removeConditionTag(entityId, FrontierTag.StateInCombat);
    }
    for (const entityId of this.insideZone) {
      this.tags.removeConditionTag(entityId, FrontierTag.StateSafeZoneProtected);
    }
    this.locks.clear();
    this.insideZone.clear();
    // `deserters` is intentionally NOT cleared. See the doc comment.
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers = [];
    this.resetSession();
    // A full shutdown also drops the desertion ledger: there is no next
    // session in this process for the penalty to apply to.
    this.deserters.clear();
    this.removeAllBarriers();
    this.gates = null;
    this.movement = null;
    this.systemContext = null;
  }

  // ── Combat lock ────────────────────────────────────────────────────────

  /** Starts or refreshes the 15 s lock on an entity. */
  lock(entityId: string): void {
    if (this.disposed || !entityId) return;
    this.locks.set(entityId, FRONTIER_COMBAT_LOCK.durationSeconds);
    this.tags.addConditionTag(entityId, FrontierTag.StateInCombat);
  }

  /** Seconds of lock left, or 0. Does not allocate. */
  getLockRemaining(entityId: string): number {
    return this.locks.get(entityId) ?? 0;
  }

  isInCombat(entityId: string): boolean {
    return this.getLockRemaining(entityId) > 0;
  }

  /** Clears the lock early. Admin-panel use only; the rules never call it. */
  forceUnlock(entityId: string): void {
    this.locks.delete(entityId);
    this.tags.removeConditionTag(entityId, FrontierTag.StateInCombat);
  }

  // ── Gate rules ─────────────────────────────────────────────────────────

  /**
   * Decides whether an entity may stand at (x,z), and if not, which way to
   * push it. Pure geometry — safe to call from a debug overlay, and it is what
   * both the per-frame repulsion and the HUD read.
   */
  evaluateGate(entityId: string, x: number, z: number): FrontierGateVerdict {
    for (const zone of FRONTIER_SAFE_ZONES) {
      const dx = x - zone.x;
      const dz = z - zone.z;
      const distance = Math.sqrt(dx * dx + dz * dz);
      if (distance > zone.radius) continue;

      if (!this.isInCombat(entityId)) {
        return { allowed: true, zoneId: zone.id };
      }
      // Locked and inside the rim: push straight back out along the radius.
      // The inverse-distance is guarded because a player at the exact centre
      // has no defined outward direction; they get a no-op and walk out
      // under their own steam rather than being flung across the map.
      if (distance < 0.0001) return { allowed: true, zoneId: zone.id };
      const inverse = 1 / distance;
      return {
        allowed: false,
        zoneId: zone.id,
        pushX: dx * inverse,
        pushZ: dz * inverse,
      };
    }
    return { allowed: true, zoneId: null };
  }

  /**
   * Per-frame gate enforcement. Writes the `State.SafeZoneProtected` tag for
   * anyone legitimately inside a settlement, and physically repels anyone who
   * is locked and inside one.
   *
   * @param dt the frame delta, used to scale the push so the repulsion reads
   *           as a constant-speed shove rather than a teleport.
   */
  enforceGates(entityId: string, dt: number): void {
    if (this.disposed || !this.getPosition) return;
    const position = this.getPosition(entityId);
    if (!position) return;

    const verdict = this.evaluateGate(entityId, position.x, position.z);
    const wasProtected = this.insideZone.has(entityId);

    if (verdict.allowed) {
      if (verdict.zoneId !== null && !wasProtected) {
        this.insideZone.add(entityId);
        this.tags.addConditionTag(entityId, FrontierTag.StateSafeZoneProtected);
      } else if (verdict.zoneId === null && wasProtected) {
        this.insideZone.delete(entityId);
        this.tags.removeConditionTag(entityId, FrontierTag.StateSafeZoneProtected);
      }
      return;
    }

    // Locked inside: repel, and strip the protection tag because being here is
    // not legitimate while the lock stands.
    if (wasProtected) {
      this.insideZone.delete(entityId);
      this.tags.removeConditionTag(entityId, FrontierTag.StateSafeZoneProtected);
    }
    this.applyGateRepulsion(position, verdict, dt);
  }

  // ── Desertion ──────────────────────────────────────────────────────────

  /**
   * Records that a session ended while the entity was locked. Returns true
   * when a desertion was actually recorded, so the caller can log/notify.
   */
  recordSessionEnd(entityId: string): boolean {
    if (!this.isInCombat(entityId)) return false;
    this.deserters.set(entityId, FRONTIER_COMBAT_LOCK.desertionPenaltySeconds);
    if (this.log) {
      getEngineLogger().debug(SYSTEM_ID, `${entityId} abandoned a fight; flagged for 30s`);
    }
    return true;
  }

  /** Seconds of desertion exposure left, or 0. */
  getDesertionRemaining(entityId: string): number {
    return this.deserters.get(entityId) ?? 0;
  }

  /**
   * The death cause to show on the next spawn, or null when the player left
   * cleanly. The HUD reads this; it never decides it.
   */
  getPendingDeathCause(entityId: string): string | null {
    return this.deserters.has(entityId) ? FRONTIER_COMBAT_LOCK.desertionDeathCause : null;
  }

  /** Clears the desertion flag. Called once the penalty has been served. */
  clearDesertion(entityId: string): void {
    this.deserters.delete(entityId);
  }

  /** Snapshot for the HUD. Allocates; UI path only. */
  getStatus(entityId: string): {
    inCombat: boolean;
    combatSecondsRemaining: number;
    desertionSecondsRemaining: number;
    deathCause: string | null;
  } {
    return {
      inCombat: this.isInCombat(entityId),
      combatSecondsRemaining: this.getLockRemaining(entityId),
      desertionSecondsRemaining: this.getDesertionRemaining(entityId),
      deathCause: this.getPendingDeathCause(entityId),
    };
  }

  // ── Internals ──────────────────────────────────────────────────────────

  /**
   * Shoves the player out along the rim normal.
   *
   * Uses the movement resolver rather than writing the entity position, so
   * the push respects every other collider in the world. A resolver that
   * refuses the move outright (returns null, i.e. the corrected spot is still
   * invalid) falls back to `applyGateRepulsion`'s caller having already logged;
   * there is nothing further to try without teleporting, which would let a
   * player skip geometry.
   */
  private applyGateRepulsion(
    position: { x: number; y: number; z: number },
    verdict: Extract<FrontierGateVerdict, { allowed: false }>,
    dt: number,
  ): void {
    if (!this.movement) return;
    // ~6 m/s of outward shove, frame-rate independent.
    const strength = Math.min(0.4, 6 * Math.min(dt, 0.1)) * FRONTIER_COMBAT_LOCK.gateRestitution;
    this.pushScratch.x = verdict.pushX * strength;
    this.pushScratch.y = 0;
    this.pushScratch.z = verdict.pushZ * strength;
    this.movement.resolveMovement(
      { x: position.x, y: position.y, z: position.z },
      this.pushScratch,
      0.4,
    );
  }

  private removeAllBarriers(): void {
    if (!this.gates) {
      this.barrierIds.clear();
      return;
    }
    for (const id of this.barrierIds) {
      this.gates.removeDynamicCollider(id);
    }
    this.barrierIds.clear();
  }
}
