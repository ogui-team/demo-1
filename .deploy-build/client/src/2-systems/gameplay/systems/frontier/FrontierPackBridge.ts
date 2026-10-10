/**
 * FrontierPackBridge — connects FrontierPackSystem and FrontierCrowdSystem to
 * the dummy movement step.
 *
 * WHY A BRIDGE AND NOT DIRECT WIRING
 * ----------------------------------
 * The three systems sit on opposite sides of a layering boundary and none of
 * them may import the others:
 *
 *   FrontierPackSystem    2-systems/gameplay/systems/frontier  (owns AI state)
 *   FrontierCrowdSystem   2-systems/gameplay/systems/frontier  (owns the grid)
 *   DummyEnemySystem      2-systems/gameplay/systems/spawning   (owns movement)
 *
 * `DummyEnemySystem` already declares its collaborators structurally
 * (`DummyEnemyRuntimeSurface`, `DummyPackAiSurface`) precisely so it never has
 * to import a concrete system. This bridge is the concrete side of that port:
 * it implements `DummyPackAiSurface`, and it is the only object that knows all
 * three systems at once.
 *
 * ORDER OF OPERATIONS PER SWEEP — this is the whole point of the file
 * -------------------------------------------------------------------
 *   1. sync the mob population   (register/deregister pack slots)
 *   2. packSystem.update(dt)      (state machine: wander, alert, aggro tokens)
 *   3. packSystem.fillCrowdFrame  (stage every mob in the grid WITH ITS WEIGHT)
 *   4. crowdSystem.update()       (solve asymmetric separation)
 *   5. crowdSystem.apply()        (emit deltas)
 *   6. packSystem.captureSeparation(dt)
 *
 * Step 3 must follow step 2: the weight a mob is separated with is its AI
 * state, so solving before the state machine has run would separate the whole
 * population as if it were passive. Step 6 must follow step 5, or the nudges
 * are read before they are written.
 *
 * The bridge never writes a position. The dummy movement step adds the nudge
 * to its own desired velocity, and the walkability check and leash downstream
 * still run — so `CollisionAuthoritySystem` remains the only authority over
 * where a body ends up.
 */

import { getDummyEnemyVariant, levelSpeedMultiplier } from '../spawning/DummyEnemyVariants';
import type { DummyEnemyVariantId } from '../spawning/DummyEnemyVariants';
import { FrontierPackSystem } from './FrontierPackSystem';
import type { FrontierCrowdSystem } from './FrontierCrowdSystem';
import type { DummyPackAiSurface } from '../spawning/DummyEnemySystem';

/**
 * Per-dummy extras the monster-design agent may attach, keyed by entity id.
 *
 * Supplied as a lookup rather than folded into `FrontierPackDummySource`
 * because the spawner does not know about archetypes and should not have to.
 * The bridge consults it once per mob per sweep and applies whatever it finds.
 */
export interface FrontierArchetypeExtras {
  /** Fliers are excluded from the 2D ground crowd grid. */
  isAirborne?(entityId: string): boolean;
  /** Per-archetype push authority. 0/omitted uses the state default. */
  separationWeight?(entityId: string): number;
}

/** The slice of `DummyEnemySystem` the bridge reads. */
export interface FrontierPackDummySource {
  getActiveDummies(): ReadonlyArray<{
    /**
     * `undefined` included on purpose. `DummyEnemy` declares it
     * `visualEntityId?: string | null`, so before `createVisualEntity` has run it
     * is genuinely absent. Declaring the port as `string | null` made the real
     * type unassignable, and the error surfaced in the bootstrap where the
     * mismatch is least legible.
     */
    visualEntityId?: string | null;
    position: readonly [number, number, number];
    variantId: DummyEnemyVariantId;
    level: number;
    /**
     * Template role this enemy was spawned as, or undefined for a zone spawn.
     *
     * Carried through from `spawnDummy` rather than re-derived from the variant,
     * because the same variant legitimately plays more than one role across the
     * shipped templates: `rot-mask` is the ground shaman in `husk_swarm_standard`
     * and the flying harasser in `phantom_coven`. The variant cannot answer the
     * question, so the spawner has to.
     */
    packRole?: number;
    /** Silhouette multiplier actually applied to the visual at spawn. */
    visualScale?: number;
    /** Body class, so the pack system can flag a role/mesh mismatch. */
    enemyType: 'default' | 'flyingMask';
    /**
     * Id of whatever created this mob: `pack:<id>` for a pack member, otherwise
     * the id of the spawner entity that produced it.
     *
     * THE PORT FIELD THAT DECIDES PACK MEMBERSHIP. The pack system cannot infer
     * this from a variant, a role or a position — a district mob and a pack mob
     * are the same three variants — so it has to be told, and the only honest
     * source is the spawner's own id.
     *
     * Without it the pack system fell back to nearest-anchor, which is what let
     * every district mob in the world adopt the one starting pack and be governed
     * by a 28 m leash centred 100 m from it. Note that this is a *structural*
     * port, and narrowing the element type silently breaks the behaviour rather
     * than the build: reading an absent field yields `undefined`, which is falsy,
     * which is indistinguishable from "not a pack member".
     */
    sourceSpawnerId?: string;
    /**
     * The district boundary this mob may not leave, as the dummy system holds it.
     *
     * Read for the same reason: the pack system decides where an idle mob walks,
     * and a mob belonging to no pack has no anchor to keep its step inside.
     */
    leash?: { x: number; z: number; radius: number } | null;
  }>;
  setPackAiSurface(surface: DummyPackAiSurface | null): void;
}

export class FrontierPackBridge implements DummyPackAiSurface {
  private readonly pack: FrontierPackSystem;
  private readonly crowd: FrontierCrowdSystem;
  private readonly source: FrontierPackDummySource;
  /** Monster-design agent's per-archetype attributes. Null until supplied. */
  private extras: FrontierArchetypeExtras | null;
  private bound = false;

  constructor(
    pack: FrontierPackSystem,
    crowd: FrontierCrowdSystem,
    source: FrontierPackDummySource,
    extras: FrontierArchetypeExtras | null = null,
  ) {
    this.pack = pack;
    this.crowd = crowd;
    this.source = source;
    this.extras = extras;
  }

  /**
   * Installs (or replaces) the archetype extras and installs the specialist
   * steering delegate on the pack system.
   *
   * The delegate is the monster agent's one required hook; the extras are
   * optional. Both are hot-path callables, so they are resolved ONCE here
   * rather than looked up per mob per frame.
   */
  configureArchetypes(options: {
    extras?: FrontierArchetypeExtras | null;
    steer?: Parameters<FrontierPackSystem['setSteeringDelegate']>[0];
  }): void {
    this.extras = options.extras ?? null;
    this.pack.setSteeringDelegate(options.steer ?? null);
  }

  /**
   * Hands this bridge to the dummy system as its pack AI port.
   *
   * Separate from the constructor so the caller controls the moment movement
   * starts consulting it, and so `detach()` has a matching inverse.
   */
  attach(): void {
    if (this.bound) return;
    this.bound = true;
    this.source.setPackAiSurface(this);
  }

  /**
   * Releases the port and drops the observer wiring.
   *
   * Mandatory, not optional: leaving this bound keeps a live reference from the
   * dummy system into the frontier systems across a mode change, which is the
   * dangling-listener class of leak the runtime teardown gate checks for.
   */
  detach(): void {
    if (!this.bound) return;
    this.bound = false;
    this.source.setPackAiSurface(null);
  }

  isAttached(): boolean {
    return this.bound;
  }

  // ── DummyPackAiSurface ────────────────────────────────────────────────

  /**
   * The mob's crowd-solver nudge, in m/s — separation plus the
   * flocking forces, which share one clamped output channel.
   *
   * @returns false when the mob has no resolved delta this sweep, which makes
   * the caller fall back to its own all-pairs separation rather than silently
   * skipping separation entirely.
   */
  resolveSeparation(entityId: string, _x: number, _z: number, out: { x: number; z: number }): boolean {
    return this.pack.getSeparationVelocity(entityId, out);
  }

  /**
   * The mob's wander velocity, in m/s, or false when it should chase.
   *
   * This is the single decision that turns a zone of fifty simultaneous
   * attackers into a pack: a milling mob returns a velocity and the movement
   * step never reaches its A* branch.
   */
  resolveWander(entityId: string, out: { x: number; z: number }): boolean {
    return this.pack.getWanderVelocity(entityId, out);
  }

  /**
   * Direct charge at the player for a committed chaser, bypassing A*.
   */
  resolveChase(entityId: string, playerX: number, playerZ: number, out: { x: number; z: number }): boolean {
    return this.pack.getChaseVelocity(entityId, playerX, playerZ, out);
  }

  markAttacking(entityId: string): void {
    this.pack.markAttacking(entityId);
  }

  /**
   * Whether this mob is allowed to strike in melee.
   *
   * The role is the authority, so it is asked here rather than inferred from
   * range or from whether the mob is moving. A shaman holds its ground next to
   * the fight by design, which means "close enough" and "should swing" are
   * genuinely different questions for it.
   */
  dealsMeleeDamage(entityId: string): boolean {
    return this.pack.dealsMeleeDamage(entityId);
  }

  /**
   * Yaw override for the visual layer: a milling mob faces its wander heading,
   * a chaser falls through to the default player-facing.
   */
  resolveFacingYaw(entityId: string): number | null {
    return this.pack.getFacingYaw(entityId);
  }

  /**
   * "Has this mob noticed the player", read off the state machine.
   *
   * The pack is the only thing in the codebase that knows, which is why this is
   * a port and not a distance check on the bridge: a mob that has noticed you and
   * is walking back to its anchor is close enough to look aggroed by any
   * proximity test, and the walk home is precisely when the player most needs
   * to see that a pack is no longer hunting.
   */
  resolveAggro(entityId: string): boolean {
    return this.pack.isAggro(entityId);
  }

  /**
   * Ground authority. The movement step must not terrain-seat a flier.
   */
  isAirborne(entityId: string): boolean {
    return this.pack.isAirborne(entityId);
  }

  /**
   * The flying mask's motion for this frame.
   *
   * `out.x` / `out.z` are velocities in m/s; `out.y` is an ABSOLUTE world Y.
   * The asymmetry is deliberate and load-bearing — see
   * `FrontierPackSystem.resolveFlyMotion` for why the altitude cannot be a
   * velocity.
   *
   * @returns false for a grounded mob, so the caller keeps its own orbit path.
   * That fallback is what lets a non-frontier level spawn a `flyingMask` through
   * the same `spawnDummy` with no pack system bound at all.
   */
  resolveFlyMotion(entityId: string, dt: number, out: { x: number; y: number; z: number }): boolean {
    return this.pack.resolveFlyMotion(entityId, dt, out);
  }

  /**
   * One-shot fire intent for a RANGED_KITER. Consuming the latch is what makes
   * the shot rate independent of the frame rate.
   *
   * `out.y` is a height ABOVE THE SHOOTER'S OWN GROUND LINE, not an absolute Y.
   */
  resolveRangedFire(entityId: string, out: { x: number; y: number; z: number }): boolean {
    return this.pack.resolveRangedFire(entityId, out);
  }

  /**
   * One-shot cast intent for a SWARMER, consumed by the first call.
   *
   * The bridge adds no logic here on purpose: the reservation decision belongs
   * to the pack system, which owns the 10 Hz sweep, the role and the cooldown.
   * A bridge that filtered or re-tested the latch would be a second place for
   * the two sides to disagree about what a cast is.
   */
  resolveAbilityCast(
    entityId: string,
    out: { abilityId: string; x: number; y: number; z: number; rangeSq: number; windUp: number; recovery: number },
  ): boolean {
    return this.pack.resolveAbilityCast(entityId, out);
  }

  /**
   * A cast began and did not land. Rearms the reservation timer when the caller
   * says the mob was interrupted, so a stunned caster does not get a free cast
   * the instant the stun wears off.
   */
  onAbilityCastEnded(entityId: string, rearmCooldown: boolean): void {
    this.pack.onAbilityCastEnded(entityId, rearmCooldown);
  }

  /** Live role census, for the F12 hook and the director's pack stats. */
  getRoleCounts(): Record<string, number> {
    return this.pack.getRoleCounts();
  }

  // ── The sweep ─────────────────────────────────────────────────────────

  /**
   * One full population + state + separation pass.
   *
   * @param dt seconds since the previous sweep. Only token regen and the
   * separation-to-velocity conversion use it; wander is heading-based and so is
   * frame-rate independent by construction.
   */
  update(dt: number): void {
    this.syncPopulation();
    this.pack.update(dt);
    // MUST precede fillCrowdFrame. `pushActor` appends at `actorCount` and only
    // `beginFrame` resets it, so without this the grid keeps every actor from
    // every previous sweep: 60 mobs at 10 Hz fills the 2048 buffer in about
    // three seconds, after which every push returns -1 and the grid is frozen
    // on a stale snapshot while `capacityOverflow` climbs forever. It compiles
    // cleanly and fails silently, which is the worst combination.
    this.crowd.beginFrame();
    this.pack.fillCrowdFrame(this.crowd);
    this.crowd.update();
    this.crowd.apply();
    this.pack.captureSeparation(dt);
  }

  /**
   * Mirrors the live dummy population into the pack system.
   *
   * `endMobSync` is what reclaims slots for mobs that died since the last
   * sweep, so a pack does not accumulate ghost members that keep drawing crowd
   * weight and never path anywhere.
   */
  private syncPopulation(): void {
    const extras = this.extras;
    for (const dummy of this.source.getActiveDummies()) {
      const entityId = dummy.visualEntityId;
      if (!entityId) continue;
      const variant = getDummyEnemyVariant(dummy.variantId);
      this.pack.syncMob({
        entityId,
        x: dummy.position[0],
        z: dummy.position[2],
        // Speed is the VARIANT's, unscaled. The role applies its own speed scale
        // inside the pack system, so passing a role-adjusted number here would
        // square the factor.
        chaseSpeed: variant.moveSpeed * levelSpeedMultiplier(dummy.level),
        // Every mob is a candidate; the pack enforces its own quota so the
        // decision does not depend on spawn order.
        sentinelCandidate: true,
        // Whether this mob was actually SEEDED BY a pack, as opposed to being a
        // district spawn that happens to be alive at the same time.
        //
        // This is provenance, read from the spawner's own source id, and it is
        // the difference between a mob that belongs somewhere and a mob that
        // belongs nowhere. Without it the pack system assigned packs by
        // PROXIMITY (`nearestPackId`), so every zone mob adopted the single
        // starting pack: it was then governed by a 28 m leash centred 100 m away
        // while its OWN leash was the 150 m district it spawned into. The moment
        // the player hurt it, the tether check said "you are 100 m from your
        // anchor" and it turned around and walked back to a pack it had never
        // joined — while its real leash let it keep going, and the two disagreed
        // every step until one of them snapped.
        //
        // `pack:` is the prefix `FrontierPackSpawner` mints; a zone spawner is
        // keyed by its own entity id.
        packMember: typeof dummy.sourceSpawnerId === 'string'
          && dummy.sourceSpawnerId.startsWith('pack:'),
        // The district boundary, forwarded so idle steps can be planned inside
        // it instead of being snapped across it. A zone mob belongs to no pack,
        // so this is the only leash the pack system has for it.
        leash: dummy.leash ?? null,
        // Spawn-time template role. Undefined for a zone spawn that declares no
        // role, which the pack system reads as SWARMER — the behaviour every
        // Aurelia zone had before templates existed.
        role: dummy.packRole,
        scale: dummy.visualScale,
        enemyType: dummy.enemyType,
        // Archetype extras, when the monster-design agent has supplied any.
        // Both are optional and each costs one call per mob per sweep.
        // A missing extra must NOT demote a template flier: the OR with the
        // role-derived airborne flag in the pack system is what keeps the two
        // sources of truth from fighting.
        airborne: extras?.isAirborne?.(entityId) === true,
        separationWeight: extras?.separationWeight?.(entityId) ?? 0,
      });
    }
    this.pack.endMobSync();
  }

  // ── Damage entry point ────────────────────────────────────────────────

  /**
   * A mob took damage at a world point. Wakes it and spends pack tokens to
   * ripple into the surrounding crowd.
   *
   * @returns how many neighbours were woken, or 0 when the pack bucket was
   * empty. The caller logs this; the return exists for the damage diagnostics.
   */
  onMobDamaged(entityId: string, impactX: number, impactZ: number): number {
    return this.pack.onMobDamaged(entityId, impactX, impactZ);
  }

  getPackSystem(): FrontierPackSystem {
    return this.pack;
  }

  getCrowdSystem(): FrontierCrowdSystem {
    return this.crowd;
  }
}
