/**
 * FrontierGroundDropSystem — what a dead mob leaves on the floor.
 *
 * WHY THE LOOT SERVICE DOES NOT DO THIS ITSELF
 * -------------------------------------------
 * The roll decides WHAT dropped; this decides WHEN the player gets it. That split
 * is not an aesthetic preference — it is the only version that does not hand the
 * player two war scythes. `FrontierLootService` used to grant through its ports
 * the instant it decided something, so any drop object layered on top would pay
 * out twice: once on the roll, once on pickup. It now supports `deferGrant`,
 * which returns a `FrontierLootPending` and touches nothing, and this system is
 * what settles that pending.
 *
 * ONE ROLL, TWO OBJECTS
 * ---------------------
 * An elite's pending payload carries gold AND an item, and they are not the same
 * pickup. Gold is a coin bag you walk over; a weapon is a chest you open. So one
 * roll spawns up to two objects, split by WHO pays out rather than by a clean
 * half each — the bag owns the gold, the chest owns everything the pickup system
 * cannot carry in a single item id — and neither can grant the other's share.
 * Collecting the bag does not silently swallow the chest standing next to it, and
 * a full inventory costs the player the chest, not both.
 *
 * THE LIGHT COLUMN IS A SEPARATE OBJECT
 * -------------------------------------
 * `createRenderComponent` takes emissive flags, but a `RenderCompositePart` has
 * only a `color`. A column built as a composite part cannot glow, and a loot
 * beam that does not glow is a grey stick in the dirt. So the column is its own
 * object with an emissive, transparent material and no interaction of its own.
 *
 * REMOVAL IS DEFERRED, ALWAYS
 * ---------------------------
 * Every path that takes a drop off the ground calls `despawn`, which DESTROYS the
 * object and records the record for removal. Nothing splices the live array
 * inside the update walk: the walk is a reverse index loop, and splicing it
 * mid-walk makes it skip the very next element — which is how a coin bag gets
 * picked up and leaves a ghost behind that can never be collected again.
 */

import { LOOT_CHEST_COLOR, buildLootChestParts } from '@shared/contracts';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { createRenderComponent } from '../../game/components/RenderComponent';
import { createInteractableComponent } from '../components/InteractableComponent';
import type { Component, SpawnDef } from '../../game/ObjectCreatorSystem';
import type { FrontierLootPending, FrontierLootResult } from './FrontierLootService';
import type { FrontierLootAffixId } from './FrontierLootContract';
import { hash32Pair, signedNoise } from '../feel/Deterministic';

/** How long a drop stays on the ground before it rots away. */
export const FRONTIER_DROP_LIFETIME_SECONDS = 300;

/**
 * Distance at which a coin bag is picked up by walking over it.
 *
 * Generous, because a coin bag is not a decision. The chest has a prompt and an E
 * press; the bag has neither — it carries an `interactable` only so the crosshair
 * can see it — and simply belongs to whoever walks past.
 */
const GOLD_PICKUP_RADIUS = 2.2;

/**
 * The light column: how tall, how thin.
 *
 * Tall on purpose. A loot marker is read from across a field, and at the old
 * 6 m it was a stub you could only find by walking to it — the "not just five
 * metres high" complaint. 300 m clears the terrain relief of the whole 1 km
 * map and is still far inside the camera's far plane.
 *
 * Thin on purpose, and this number is only half the story: `radiusTop` /
 * `radiusBottom` were silently discarded by the renderer's cylinder path, which
 * derived the radius from `width`/`depth` instead and so drew a 2 m-wide post no
 * matter what the beam asked for. Both are fixed here; `EntityRenderer`'s
 * `case 'cylinder'` now honours the taper.
 *
 * `radiusBottom` flares because a shaft that meets the ground at a hard edge
 * reads as a solid object standing on the dirt. The flare is a fifth of the
 * top radius, not the old 2.4×: a flare that wide is what made the column look
 * like a pillar rather than a ray.
 */
const BEAM_HEIGHT = 300;
const BEAM_RADIUS_TOP = 0.05;
const BEAM_RADIUS_BOTTOM = 0.11;

const GOLD_COLOR = 0xd8a531;

/** The beam colour for a GOLD drop. Unchanged: the coin bag's own colour. */
export const BEAM_GOLD = 0xffd873;
/** The beam colour for a PLAIN drop — no affixes rolled. */
export const BEAM_ITEM = 0x9fd8ff;
/** One affix rolled: warmer than plain, sits clearly below the two-affix tier. */
export const BEAM_AFFIXED_1 = 0xfff0a8;
/** Two affixes rolled: the rare column. */
export const BEAM_AFFIXED_2 = 0xc47ff0;

const RARITY_BEAM_COLORS: Record<string, number> = {
  Common: BEAM_ITEM,
  Magic: 0x5aa8ff,
  Rare: 0xfff0a8,
  Unique: 0xff9a3c,
  Legendary: 0xff66cc,
};

function hashTint(seed: number): number {
  // Deterministic small tint variance per instance (keeps cached base materials intact;
  // applied as beam/emissive accent, not by mutating shared meshes).
  const h = ((seed >>> 0) * 2654435761) >>> 0;
  const r = 180 + (h & 0x3f);
  const g = 160 + ((h >>> 8) & 0x5f);
  const b = 140 + ((h >>> 16) & 0x5f);
  return (r << 16) | (g << 8) | b;
}

/**
 * The beam colour for a pending drop.
 *
 * For rolled/marketable gear the beam reflects GAS rarity plus enhancement and
 * corruption (so a +10 corrupted legendary reads differently at range) while
 * keeping a deterministic per-seed tint. Gold still wins. Falls back to the
 * D2 affix-count tiers for non-rolled drops so existing behavior never changes.
 */
export function beamColorForPending(pending: {
  gold?: number;
  affixIds?: readonly unknown[];
  rolled?: { rarity?: string; enhancementLevel?: number; isCorrupted?: boolean; seed?: number } | null;
}): number {
  const gold = typeof pending.gold === 'number' && Number.isFinite(pending.gold) ? pending.gold : 0;
  if (gold > 0) return BEAM_GOLD;
  const rolled = pending.rolled ?? null;
  if (rolled) {
    if (rolled.isCorrupted) return 0xff3b3b;
    const base = RARITY_BEAM_COLORS[rolled.rarity ?? ''] ?? BEAM_ITEM;
    const plus = Math.max(0, Math.min(12, Math.floor(rolled.enhancementLevel ?? 0)));
    if (plus >= 10) return 0xffd24a;
    if (plus >= 7) return base;
    // Subtle per-instance variance for lower rolls (same rarity still feels distinct).
    return ((base & 0xfefefe) >>> 1) + ((hashTint(rolled.seed ?? 0) & 0xfefefe) >>> 1);
  }
  const affixes = pending.affixIds;
  const count = Array.isArray(affixes) ? affixes.length : 0;
  if (count >= 2) return BEAM_AFFIXED_2;
  if (count === 1) return BEAM_AFFIXED_1;
  return BEAM_ITEM;
}

function humaniseBaseId(itemId: string): string {
  return itemId.replace(/^weapon_/, '').replace(/_/g, ' ');
}

/** Display label for prompts/UI (unique per roll) without changing matching ids. */
function displayLabelForPending(pending: FrontierLootPending): string {
  const baseId = pending.itemId ?? pending.consumableId ?? 'item';
  const rolled = pending.rolled ?? null;
  if (!rolled) return baseId;
  const plus = rolled.enhancementLevel > 0 ? `+${rolled.enhancementLevel} ` : '';
  const corrupt = rolled.isCorrupted ? ' (Corrupted)' : '';
  return `${plus}${humaniseBaseId(baseId)}${corrupt} [${rolled.rarity}]`;
}

// The chest's colour and parts are the SHARED definition
// (`LOOT_CHEST_COLOR` / `buildLootChestParts`), not a copy of it: the server
// builds multiplayer drops from the same data, and two copies is how
// multiplayer spent months rendering a box while singleplayer rendered a
// chest. See `shared-contracts/src/gameplay/loot-drop-render.ts`.

// ── Loot spill kinematics ─────────────────────────────────────────────────────

/**
 * WHY THE DROPS MOVE AT ALL
 * -------------------------
 * Before this, `place()` spawned the object at the mob's position and it never
 * moved again: the `GroundDrop` record had no height and no velocity, because
 * there was nothing to integrate. A loot pile that simply APPEARS at the exact
 * point where a mob was standing reads as a UI event, not as something physical
 * — the player has no idea whether the drop is theirs, where it landed, or how
 * far the fight moved them. A short arc that erupts from the corpse, bounces and
 * locks answers all three without a single line of UI.
 *
 * ANALYTIC, NOT A PHYSICS BODY
 * ----------------------------
 * Semi-implicit Euler on three fields in this record. Not a Rapier body: the
 * engine's own note in `WeaponSystem` is that Rapier bodies here are triggers
 * the engine never moves authoritatively, and a rigid body per loot item would
 * put a solver in front of a cosmetic animation, in a system whose whole
 * authority is over a payout. Three floats and a multiply is the entire cost.
 *
 * HALF-IMPLICIT, SPECIFICALLY
 * ---------------------------
 * `vy` is decremented BEFORE the position uses it. With explicit Euler a bag
 * launched straight up would rise for one extra frame longer than the arithmetic
 * says, and the height of the first bounce would depend on where in the frame the
 * spawn happened. Implicit is one multiply different and lands exactly on the
 * ground at the height the launch speed implies, which is what makes a bounce
 * reproducible at all.
 */
const LOOT_SPILL_GRAVITY = 9.8;

/**
 * Vertical launch speed, m/s. About 0.9 m of hop and 0.86 s of air time.
 *
 * Fast enough to clear the light column's own base and to visibly travel, slow
 * enough that the player watches it land rather than losing it. A loot drop that
 * takes two seconds to arrive is not exciting, it is a loading screen.
 */
const LOOT_SPILL_LAUNCH_UP = 4.2;

/**
 * Horizontal launch speed, m/s, giving roughly 1.6 m of travel.
 *
 * Wide enough to separate a coin bag from a chest — otherwise the two halves of
 * one roll land on top of each other and the player opens one and walks away
 * from the other without knowing it is still there.
 */
const LOOT_SPILL_LAUNCH_PLANAR = 1.9;

/**
 * Bounciness on impact: `vy = -vy * e`.
 *
 * 0.35 is the spec's number and it is about right for the material — a hard
 * little metal-and-leather object. Higher stops reading as an object hitting
 * dirt and starts reading as a rubber ball; lower reads as a thud with no second
 * beat at all, which is one bounce fewer than the effect needs.
 */
const LOOT_SPILL_RESTITUTION = 0.35;

/**
 * Horizontal speed kept across a bounce.
 *
 * Without friction a bounced bag slides off downhill forever, because gravity
 * is the only force in this model and it acts on Y alone. 0.6 is what makes the
 * second bounce land noticeably closer than the first, which is the visual cue
 * that the item is coming to rest instead of jittering in place forever.
 */
const LOOT_SPILL_FRICTION = 0.6;

/**
 * Bounces before the tick is frozen for good.
 *
 * Two, and the freeze is the point: after the second impact the item must cost
 * ZERO cpu forever, because a drop can sit on the ground for five minutes and a
 * five-minute integration loop is five minutes of work per corpse. The resting
 * item is skipped by a single boolean test.
 */
const LOOT_SPILL_BOUNCE_LIMIT = 2;

/**
 * An impact weaker than this ends the item instead of bouncing it.
 *
 * Without it, 0.35 restitution applied to an already-dying velocity produces an
 * infinite sequence of ever-smaller bounces, each one an `updateTransform` call
 * for a millimetre of movement nobody can see.
 */
const LOOT_SPILL_MIN_BOUNCE_SPEED = 0.9;

/**
 * Hard ceiling on a spill, in seconds.
 *
 * Reached only by a degenerate frame or a broken height provider. The same
 * reasoning as `GOLD_THROW_MAX_FLIGHT_SECONDS`: the only way here is NaN, and
 * catching it here beats leaving loot orbiting a point for its whole lifetime.
 */
const LOOT_SPILL_MAX_SECONDS = 4;

/**
 * How far above the ground a settled item rests.
 *
 * Six centimetres. A bag resting at exactly the terrain height is half-buried on
 * any slope, and the coin-bag composite is only 30 cm tall to begin with — this
 * is what keeps it visible on the ground it actually landed on.
 */
const LOOT_SPILL_REST_CLEARANCE = 0.06;

// ── Thrown gold ───────────────────────────────────────────────────────────────

/**
 * How short and how long a throw can be, in meters.
 *
 * The minimum is not zero and that is deliberate: a bag that lands under your own
 * feet is not a throw, and a mechanic whose floor is "you drop your gift at your
 * own boots" invites players to wonder why the button did nothing.
 */
const GOLD_THROW_MIN_REACH = 6;
const GOLD_THROW_MAX_REACH = 26;

/**
 * What fraction of the stack a bag carries at zero charge and at full.
 *
 * 0.2 at the near end, not 0: see `resolveThrow`. And 1.0 at the far end, because
 * a full throw should be a complete gift — the point of throwing at all is that
 * the other person does not have to ask.
 */
const GOLD_THROW_MIN_FILL = 0.2;
const GOLD_THROW_MAX_FILL = 1.0;

/**
 * How long the gold-bag toolbar utility takes to charge from nothing to full.
 *
 * TEN SECONDS, and that is the whole balance of the mechanic. A click must be a
 * real option — it throws a 20%-full bag 6 m — and a hold must be a commitment
 * you can feel. Ten seconds is long enough that you cannot charge one inside a
 * firefight without deciding to, and short enough that a player who is moving
 * around a camp after a fight will actually do it.
 *
 * Halfway through the charge the fill is 60% of the purse and the reach is 16 m.
 * The curve is LINEAR because a curve has to be explained and this one does not:
 * every second you hold is worth a tenth of the whole.
 */
export const GOLD_BAG_CHARGE_SECONDS = 10;

/**
 * Charge fraction from how long the button has been held.
 *
 * The one place hold time becomes a number, so there is exactly one curve and
 * every caller reports the same one. The toolbar draws it, the reticle reads it
 * and `resolveThrow` consumes it — a charge bar that disagreed with the throw
 * would be an interface lie, and the cheapest interface lie to avoid is a shared
 * function.
 *
 * Negative time is clamped to zero rather than allowed to go negative: a bobbled
 * pointer event can deliver a release timestamp before its own press on a frame
 * boundary, and a negative charge flowing into `resolveThrow` would throw a bag
 * worth LESS than a click.
 */
export function goldBagChargeFraction(heldSeconds: number): number {
  if (!Number.isFinite(heldSeconds) || heldSeconds <= 0) return 0;
  return Math.max(0, Math.min(1, heldSeconds / GOLD_BAG_CHARGE_SECONDS));
}

/**
 * Vertical launch speed, m/s, for the 55° arc.
 *
 * With gravity at ~9.8 that puts the flight time near 0.85 s at full speed, which
 * is long enough to read the arc and short enough that a throw does not feel
 * like waiting. A pouch that takes three seconds to arrive is a lag, not a
 * throw.
 */
const GOLD_THROW_LAUNCH_SPEED = 7.5;

/**
 * A flight longer than this is treated as broken and the bag is deleted.
 *
 * With the authored launch speed the arc takes about 0.85 s, so five seconds is
 * nearly six times the expected flight. The margin is large on purpose: the only
 * way to reach it is a NaN or a degenerate arc, and catching that at five seconds
 * is far better than leaving a bag circling a point forever.
 */
const GOLD_THROW_MAX_FLIGHT_SECONDS = 5;

/** A gold bag between the thrower's hand and the ground. */
interface ThrownGoldBag {
  readonly objectId: string;
  readonly gold: number;
  /** Live position, integrated each frame while airborne. */
  x: number;
  y: number;
  z: number;
  readonly startX: number;
  readonly startY: number;
  readonly startZ: number;
  readonly landingX: number;
  readonly landingZ: number;
  /** Vertical velocity, decreasing. Kept as a field because it is integrated. */
  vy: number;
  readonly vy0: number;
  landed: boolean;
  age: number;
}

interface Vec3 { x: number; y: number; z: number }

/** One object on the ground, and what it is holding. */
interface GroundDrop {
  /** The object id `ObjectCreatorSystem.spawn` returned. */
  readonly objectId: string;
  /**
   * The column above it. MUTABLE because it is no longer born with the drop: the
   * beam is spawned when the item SETTLES, so a 300 m shaft of light does not
   * stand in mid-air over a corpse while the coin bag is still bouncing toward it.
   */
  beamId: string | null;
  /** What this specific object owns. Never shares the other object's half. */
  readonly pending: FrontierLootPending;
  /** True for the coin bag, false for the chest. Drives auto-collect. */
  readonly autoCollect: boolean;
  /** Where it sits. Kept here because the tick needs it every frame. */
  x: number;
  z: number;
  /** Height. Did not exist before the spill; it is what makes the item physical. */
  y: number;
  /**
   * The flat height this item's spill is tested against when the world has no
   * terrain provider. Captured at spawn because the fallback plane must not move
   * as the item travels — a plane that followed the item would never be hit.
   */
  readonly flatY: number;
  vx: number;
  vy: number;
  vz: number;
  /** Impacts so far. Reaching the limit is what freezes the tick. */
  bounceCount: number;
  /** True once it is at rest. A settled drop is skipped by one boolean test. */
  settled: boolean;
  /** Seconds since launch. Bounded by `LOOT_SPILL_MAX_SECONDS`. */
  age: number;
  /** Seconds left before it rots. */
  life: number;
}

/** What this system needs from the world. Injected; it reaches for nothing. */
export interface FrontierGroundDropPorts {
  /**
   * Spawns a world object and returns its id, or null when the spawn failed.
   *
   * Null is a real outcome — the object creator can refuse — and the caller must
   * treat it as "pay the player directly" rather than as dropped loot. A failed
   * spawn must never become lost loot.
   */
  spawnObject(def: SpawnDef): string | null;
  /** Removes an object. Safe to call with an id that is already gone. */
  destroyObject(objectId: string): void;
  /**
   * Moves an existing object. OPTIONAL: without it a thrown bag spawns at the
   * thrower's hand and simply never appears to travel, which looks like the
   * object creator ignoring the spawn rather than like a missing port.
   */
  updateTransform?(objectId: string, position: Vec3, extra?: { rotation?: Vec3 }): void;
  /**
   * Ground height at a point, for the spill to bounce off.
   *
   * OPTIONAL, and its absence is not a degraded mode but the same assumption the
   * thrown-gold arc has always made: a flat plane at the height the item was
   * spawned from. The Frontier hands a mob death position that already sits on the
   * terrain, so the flat fallback lands items correctly on level ground and only
   * differs on a slope — where the item stops where the corpse was rather than
   * sliding downhill, which is the better of the two failure modes anyway.
   */
  terrainHeightAt?(x: number, z: number): number;
  /** The local player's position, or null when there is no player yet. */
  getPlayerPosition(): Vec3 | null;
  /**
   * Where the local player is LOOKING FROM, for the coin sprite to face.
   *
   * Optional, and unlike most of these ports its absence is not a degraded mode
   * but the cheapest baseline: the coin plane is drawn at its zero yaw, which is
   * facing world +Z. From most angles on a first-person game that is a coin seen
   * edge-on and therefore invisible, so a mode that forgets to wire this gets a
   * bag whose coins the player cannot see. That is a real defect and it is worth
   * a wiring, but it is a MISSING ROTATION rather than a broken system, which is
   * why this is optional and not required.
   *
   * `getPlayerPosition()` alone cannot answer it. The player's capsule centre and
   * their eye are a different number of metres apart, and a plane aimed at the
   * wrong point is a plane aimed at the wrong place.
   */
  eyeSource?: () => Vec3 | undefined;
  grantGold(amount: number): number;
  /**
   * Puts a grid item in the player's bag.
   *
   * Needed for exactly one situation — a drop that never reached the ground —
   * plus an elite's bonus consumable. Both are cases where NOBODY else pays:
   * the pickup system never fires because there is no chest to press E on, and
   * a chest can only name one item in its own prompt. Without this port a world
   * that refuses a spawn does not cost the player a beam, it costs them the
   * war scythe.
   */
  addItem(itemId: string, quantity?: number): number;
  /**
   * Grants a rolled, non-stacking per-instance item with metadata. Returns the
   * stable instanceId (or null). REQUIRED for marketable rolled gear; when the
   * pending carries `rolled` metadata, grant paths MUST use this (never
   * `addItem`) to avoid collapsing unique instances into a plain stack.
   */
  addRolledItem?(itemId: string, metadata: Record<string, unknown>, quantity?: number): string | null;
  /**
   * Resolves an item id to its 3D model key, so a drop can render the actual
   * item instead of the generic chest. Optional: when absent or returning null
   * the chest composite is used (previous behaviour).
   */
  resolveItemModel?(itemId: string): { assetKey: string } | null;
  /**
   * Attaches a dropped weapon's affixes to the character.
   *
   * Typed as the affix union, not as strings. The pending payload already carries
   * the union, and widening it to `string[]` here would push an unchecked string
   * into the one function that writes attribute bases onto a character — which is
   * exactly the kind of cast that turns a typo in a drop table into a silent
   * stat change, or a crash, several frames later.
   */
  applyAffixes(affixIds: readonly FrontierLootAffixId[]): boolean;
  notify?(message: string, seconds: number): void;
}

/**
 * How close the player must be at the moment they press "take" in the loot
 * panel.
 *
 * Deliberately generous — the chest was in reach when it was opened, and this
 * only exists to stop "open it, walk to the other side of the zone, loot it".
 * Not tuned against the interaction radius because the panel is not bound by it;
 * the real radius belongs to the proximity scanner and tightening this to match
 * would make the panel feel broken on a chest that sits on a slope.
 */
const LOOT_MENU_REACH = 3.5;

export class FrontierGroundDropSystem {
  private readonly ports: FrontierGroundDropPorts;
  /** Resolved per frame; see the port declaration. */
  private readonly eye: () => Vec3 | undefined;
  private readonly drops: GroundDrop[] = [];
  /** Reused across frames so the despawn sweep allocates nothing. */
  private readonly expiring: GroundDrop[] = [];
  private disposed = false;
  private autoCollectedGold = 0;
  private chestsOpened = 0;
  private rottedDrops = 0;
  /** Drops paid out because the world would not take them. See `getDebugState`. */
  private directGrants = 0;
  /** Thrown bags launched, landed, and destroyed for having never landed. */
  private thrownGoldCount = 0;
  private thrownGoldLanded = 0;
  private thrownGoldFailed = 0;
  /**
   * Counter feeding the deterministic spill direction. A monotonic sequence
   * rather than a clock or `Math.random`: the same kill on the same tick must
   * produce the same arc, or a replay would scatter loot differently from the run
   * it is reproducing.
   */
  private spillSequence = 0;
  /** Spills launched, and how many items have reached their rest. */
  private spilledCount = 0;
  private restedCount = 0;

  constructor(ports: FrontierGroundDropPorts) {
    this.ports = ports;
    // Bound once, not per bag. The coin billboard asks for the eye on every
    // airborne bag on every frame, and a frontier with a full pack of thrown
    // gifts would otherwise re-resolve an optional member access per bag per
    // frame in a system whose diagnostic contract is that it allocates nothing.
    this.eye = ports.eyeSource ?? (() => undefined);
  }

  dispose(): void {
    this.disposed = true;
    this.clearDrops();
  }

  /**
   * Takes everything off the ground WITHOUT latching `disposed`.
   *
   * Separate from `dispose()` because the two have different callers and
   * different consequences. `dispose` is the end of the director; this is what a
   * MODE CHANGE needs, and the same director is reused for the next frontier
   * session. Latching here would leave the second entry into Aurelia a session
   * with nothing on the floor at all — the exact failure the loot service's
   * `revive()` exists to prevent, one layer over.
   *
   * Called before the worlds are torn down, so `destroyObject` still reaches a
   * live object creator and the objects actually leave the scene rather than
   * going with it.
   *
   * @returns how many drops were cleared.
   */
  clearDrops(): number {
    const cleared = this.drops.length;
    for (const drop of this.drops) this.destroy(drop);
    this.drops.length = 0;
    this.expiring.length = 0;
    // A bag still in the air is NOT on the ground, so `drops.length` does not
    // include it — and a mode change that leaves one hanging over a world which
    // no longer exists is a leaked mesh with no owner and no way to clear it
    // later. The count returned stays about GROUND drops, because that is what
    // the callers report and a number that changes meaning per call site is a
    // number nobody can use.
    for (const bag of this.thrownGold) {
      this.ports.destroyObject(bag.objectId);
      this.thrownGoldFailed += 1;
    }
    this.thrownGold.length = 0;
    return cleared;
  }

  getDebugState(): Record<string, unknown> {
    return {
      systemId: 'frontier.groundDrop',
      active: !this.disposed,
      metrics: {
        onGround: this.drops.length,
        autoCollectedGold: this.autoCollectedGold,
        chestsOpened: this.chestsOpened,
        rottedDrops: this.rottedDrops,
        // The number that separates "the kill dropped nothing" from "the drop
        // was rolled and then paid without ever appearing". A non-zero value is
        // the whole story for a tester who saw no light column: the object
        // creator was unreachable, the loot was not lost, and the loot roll was
        // never the thing that failed.
        directGrants: this.directGrants,
        lifetimeSeconds: FRONTIER_DROP_LIFETIME_SECONDS,
        goldPickupRadius: GOLD_PICKUP_RADIUS,
      },
      spill: {
        // `launched` below `rested` by more than the number of drops in flight is
        // the tell that something is stuck mid-air; equal to `launched` means the
        // `updateTransform` port was missing and everything was placed directly,
        // which is the one case where no spill is expected at all.
        launched: this.spilledCount,
        rested: this.restedCount,
        inFlight: this.drops.length - this.drops.filter((drop) => drop.settled).length,
        bounceLimit: LOOT_SPILL_BOUNCE_LIMIT,
        restitution: LOOT_SPILL_RESTITUTION,
        friction: LOOT_SPILL_FRICTION,
        hasMovePort: this.ports.updateTransform !== undefined,
        hasTerrainPort: this.ports.terrainHeightAt !== undefined,
      },
      thrownGold: {
        // `airborne` is the one to look at first when a throw appears to do
        // nothing: a non-zero `launched` with zero `landed` means the bags are
        // still in the air or never resolved, and `failed` separates the two.
        launched: this.thrownGoldCount,
        landed: this.thrownGoldLanded,
        failed: this.thrownGoldFailed,
        airborne: this.thrownGold.length,
        reachRange: [GOLD_THROW_MIN_REACH, GOLD_THROW_MAX_REACH],
        hasMovePort: this.ports.updateTransform !== undefined,
      },
    };
  }

  /**
   * Places a rolled drop on the ground.
   *
   * A null or pending-free result is the common case — most husk kills roll
   * nothing — and returns 0 without touching the world. Anything the world
   * refuses to spawn is paid straight to the player instead, so a spawn failure
   * costs a beam, never the loot.
   *
   * @returns how many objects were actually placed.
   */
  spawnFrom(result: FrontierLootResult | null, position: Vec3): number {
    if (this.disposed) return 0;
    const pending = result?.pending;
    if (!pending) return 0;

    let placed = 0;

    // ── The coin bag ─────────────────────────────────────────────────────
    if (pending.gold > 0) {
      const half: FrontierLootPending = {
        gold: pending.gold, itemId: null, affixIds: [], isElixir: false, consumableId: null,
      };
      if (this.place(half, position, true, position)) placed += 1;
      else this.settleDirectly(half);
    }

    // ── The chest ────────────────────────────────────────────────────────
    if (pending.itemId !== null || pending.consumableId !== null) {
      const half: FrontierLootPending = {
        gold: 0,
        itemId: pending.itemId,
        affixIds: pending.affixIds,
        isElixir: pending.isElixir,
        consumableId: pending.consumableId,
        rolled: pending.rolled ?? null,
      };
      if (this.place(half, position, false, position)) placed += 1;
      else this.settleDirectly(half);
    }

    return placed;
  }

  /**
   * Settles a chest the player opened.
   *
   * Matched on the CHEST'S CONTENTS, not on an id handed in by the caller, and
   * that is not a shortcut — it is forced. The `itemPicked` payload carries the
   * ECS `entityId`, and this system only ever holds the `ObjectCreatorSystem`'s
   * own object id. The two are different identities, and the mapping between them
   * lives in a map the loot system has no business reading. Carrying the item id
   * through the pending payload sidesteps the translation entirely, and the item
   * is already the one thing both sides are certain about: the pickup system
   * named it in the event because it just added it to the grid.
   *
   * Two identical chests would resolve to the first one in the list. That is
   * harmless: both contain the same thing and the player pressed E on one of them.
   *
   * @param itemId the grid item id from the `itemPicked` payload.
   * @returns true when a chest held it and was settled.
   */
  /**
   * Settles a chest matched by item id (pickup/itemPicked path).
   * Returns the removed pending payload (truthy) so callers can perform
   * post-grant registration (weapon/enhancement/glow) without re-finding it,
   * or null when no matching settled chest exists.
   */
  openChest(itemId: string | null | undefined): FrontierLootPending | null {
    if (this.disposed || !itemId) return null;
    const index = this.drops.findIndex(
      // `settled` here for the same reason the coin-bag walk checks it: the
      // proximity scanner can see a chest that is still in the air, and a player
      // standing under the corpse that spawned it could open a chest that has
      // not landed yet — paying out loot whose position they never saw and whose
      // marker has not appeared.
      (drop) => drop.settled && !drop.autoCollect && drop.pending.itemId === itemId,
    );
    if (index < 0) return null;
    const drop = this.drops[index];
    this.drops.splice(index, 1);
    this.destroy(drop);
    // A rolled chest carries a per-instance identity/metadata. The panel path
    // (onPickupBlocked → takeChestByLabel) is the intended full grant and blocks
    // pickup, so itemPicked→openChest should not fire for it; if it does fire,
    // grant the rolled instance here rather than assuming a plain stacked pickup
    // happened (which would lose metadata and stack incorrectly). Non-rolled
    // chests keep the original split: pickup added the plain item, here we pay
    // D2 affixes + consumable only.
    if (drop.pending.rolled) {
      this.grantItem(drop.pending);
    }
    if (drop.pending.affixIds.length > 0) this.ports.applyAffixes(drop.pending.affixIds);
    if (drop.pending.consumableId !== null) this.ports.addItem(drop.pending.consumableId, 1);
    this.chestsOpened += 1;
    return drop.pending;
  }

  update(dt: number): void {
    if (this.disposed) return;
    this.stepThrownGold(dt);
    if (this.drops.length === 0) return;
    this.stepSpills(dt);
    const player = this.ports.getPlayerPosition();
    const radiusSq = GOLD_PICKUP_RADIUS * GOLD_PICKUP_RADIUS;

    this.expiring.length = 0;
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const drop = this.drops[i];
      drop.life -= dt;
      if (drop.life <= 0) {
        this.rottedDrops += 1;
        this.expiring.push(drop);
        continue;
      }
      // Only the bag auto-collects. The chest is a decision, and a decision made
      // by accident — sprinting past a corpse — is not one.
      //
      // `settled` is load-bearing: without it a bag arcing over the player's feet
      // is collected in mid-air, two seconds before the player can see where it
      // was going. The player has to be able to watch it land.
      if (!drop.settled || !drop.autoCollect || player === null) continue;
      const dx = player.x - drop.x;
      const dz = player.z - drop.z;
      if (dx * dx + dz * dz > radiusSq) continue;
      this.expiring.push(drop);
      // `settle` pays items too, and that is safe here only because
      // `spawnFrom` builds the auto-collect half with nothing but gold in it.
      // A bag that could carry an item would hand it over on a walk-past.
      this.settle(drop.pending);
    }

    // The walk above is a reverse index loop over the live array, so nothing may
    // splice it. Removal happens here, after the walk, and `indexOf` is safe
    // because the array was not touched while it was being walked.
    for (const drop of this.expiring) {
      const index = this.drops.indexOf(drop);
      if (index < 0) continue;
      this.drops.splice(index, 1);
      this.destroy(drop);
    }
  }

  // ── Thrown gold ─────────────────────────────────────────────────────────

  /**
   * A gold bag in flight.
   *
   * NOT a `GroundDrop` and not a `projectile` component. It is its own record
   * because it is in flight and neither of those can express that: a
   * `GroundDrop` is already on the ground by definition, and the engine's
   * projectile component is a gameplay-damage thing owned by `ObjectCreatorSystem`
   * that has no notion of what the object is worth.
   *
   * The ballistics are integrated here rather than delegated because the throw
   * is not a shot — it is an arc that ENDS on the ground, and the interesting
   * part is the landing, which is the part the existing systems already own.
   */
  private readonly thrownGold: ThrownGoldBag[] = [];

  /**
   * Throws a bag of gold that lands at `landingPoint` and stays there.
   *
   * THE WHOLE POINT IS THE CONTRADICTION: the further it flies, the fuller it
   * is. A bag that goes far and carries little is a taxi; one that stays home and
   * carries a fortune is a bait. A player holding a lot of gold can therefore
   * throw a modest bag deep into a pack they cannot fight, which is the single
   * most useful thing a rich player has to give a beginner.
   *
   * `travelled` is the DIRECTION, and it is also the fill — see the caller for
   * why those are the same number rather than two.
   *
   * @returns the object id, or null when the world refused the spawn. A refused
   *   spawn must NOT pay the gold: the caller's whole promise is that this gold
   *   now exists in the world for somebody else, and handing it straight back
   *   would be a silent no-op that still charged the cooldown.
   */
  throwGoldBag(gold: number, origin: Vec3, aimX: number, aimZ: number, chargedFraction: number): string | null {
    if (this.disposed || gold <= 0) return null;
    // Clamped rather than trusted. A charge of 1.5 or a negative one from a
    // mis-clamped reticle would put gold on the floor that the player never had,
    // which is the one outcome this mechanic must not have: a bag thrown by a
    // broke player is not a gift, it is money from nowhere.
    const charge = Math.max(0, Math.min(1, chargedFraction));
    const reach = GOLD_THROW_MIN_REACH + (GOLD_THROW_MAX_REACH - GOLD_THROW_MIN_REACH) * charge;

    const dx = aimX - origin.x;
    const dz = aimZ - origin.z;
    const aimLength = Math.hypot(dx, dz);
    // Aim straight ahead when the aim point is the caster's own position, which
    // is what a cursor sitting on the player produces. Normalising a zero-length
    // vector would send the bag at NaN and it would never land.
    const dirX = aimLength > 1e-4 ? dx / aimLength : 0;
    const dirZ = aimLength > 1e-4 ? dz / aimLength : -1;
    const landing = {
      x: origin.x + dirX * reach,
      z: origin.z + dirZ * reach,
    };

    const objectId = this.ports.spawnObject(buildCoinBagDef(gold, origin));
    if (objectId === null) return null;

    this.thrownGold.push({
      objectId,
      gold,
      x: origin.x,
      y: origin.y + 1.2,
      z: origin.z,
      startX: origin.x,
      startY: origin.y + 1.2,
      startZ: origin.z,
      landingX: landing.x,
      landingZ: landing.z,
      // A 55° launch. Chosen because it is the classic maximum-range angle for a
      // given speed, and because it is what makes the arc READ as a throw: a
      // flat one looks like a slide and a steep one looks like a lob into your
      // own feet.
      vy: GOLD_THROW_LAUNCH_SPEED,
      vy0: GOLD_THROW_LAUNCH_SPEED,
      landed: false,
      age: 0,
    });
    this.thrownGoldCount += 1;
    return objectId;
  }

  /**
   * How far a bag flies and how full it is, for one charge.
   *
   * PUBLIC AND STATIC because the input layer needs the reach to draw the reticle
   * and the throw to know where it will land — and if those were two independent
   * functions, the marker the player aimed with and the bag that flew would
   * disagree, which is the same class of bug as the charge reticle and worth
   * solving once here rather than twice in the callers.
   *
   * THE COUPLING IS THE DESIGN, so it is stated here rather than left to be
   * discovered: reach and fill are the SAME number. Longer hold means the bag
   * both travels further AND carries more gold, so a long throw is a generous
   * gift and a short one is a modest one. Decoupling them would mean a long throw
   * carrying a fortune, which trivialises the entire mechanic by making "throw it
   * far" strictly dominant.
   */
  static resolveThrow(gold: number, chargedFraction: number): { reach: number; gold: number } {
    const charge = Math.max(0, Math.min(1, chargedFraction));
    return {
      reach: GOLD_THROW_MIN_REACH + (GOLD_THROW_MAX_REACH - GOLD_THROW_MIN_REACH) * charge,
      // `floor` with a minimum of one coin: a bag the player can SEE but that is
      // worth nothing is worse than no bag, because walking over it is a wasted
      // trip for whoever picks it up.
      gold: Math.max(1, Math.floor(gold * (GOLD_THROW_MIN_FILL + (GOLD_THROW_MAX_FILL - GOLD_THROW_MIN_FILL) * charge))),
    };
  }

  // ── Internals ──────────────────────────────────────────────────────────

  /**
   * Integrates every airborne bag and converts each landing into a real drop.
   *
   * THE CONVERSION IS THE WHOLE MECHANIC. A bag in flight is a flying object
   * owned by this system; the instant it lands it becomes an ordinary
   * `GroundDrop` — the same record, the same auto-collect, the same five-minute
   * lifetime, the same `settle` — so another player walking over it gets it
   * through exactly the path a monster's loot does. Nothing about the gift is
   * special-cased at the pickup end, which is what makes it work for a person who
   * is not thinking about gifts at all.
   *
   * Integration rather than a closed-form position at time t, because a bag that
   * lands on a slope should be at the LANDING POINT the player was shown, not at
   * wherever an un-terrained parabola happens to be. The horizontal line is
   * linear; only the height is integrated.
   */
  private stepThrownGold(dt: number): void {
    if (this.thrownGold.length === 0) return;
    for (let i = this.thrownGold.length - 1; i >= 0; i -= 1) {
      const bag = this.thrownGold[i];
      bag.age += dt;
      if (bag.landed) {
        // Already converted and waiting for removal; this branch exists only so a
        // second landing frame cannot place it twice.
        continue;
      }

      // The horizontal move is the whole way, at constant speed. Solving it as
      // `lerp(start, landing, age / flightTime)` rather than as a velocity keeps
      // the bag exactly on the marker at every instant, including the one frame
      // where it lands.
      bag.vy -= 9.8 * dt;
      bag.y += bag.vy * dt;

      const totalDrop = bag.startY;
      const peak = bag.startY + (bag.vy0 * bag.vy0) / (2 * 9.8);
      // Progress along the arc, derived from height rather than from a stored
      // flight time: it is correct even when `dt` is large and the bag would
      // otherwise overshoot the ground in a single step.
      const climbed = bag.y - totalDrop;
      const arcTotal = peak - totalDrop;
      const t = arcTotal > 1e-4 ? Math.max(0, Math.min(1, climbed / arcTotal)) : 1;
      bag.x = bag.startX + (bag.landingX - bag.startX) * t;
      bag.z = bag.startZ + (bag.landingZ - bag.startZ) * t;

      this.ports.updateTransform?.(bag.objectId, { x: bag.x, y: bag.y, z: bag.z });

      // The coin sprite turns to face the player, every frame, for free.
      //
      // `updateTransform` already delivers a position to the renderer; handing it
      // the yaw at the same time is the same number of calls the frame was making
      // before, so a billboard costs nothing at the call site and one `atan2` in
      // the loop. Compared with a camera-facing mesh three.js would have to hold a
      // list of and rotate each frame, this is the cheapest billboard available in
      // this engine.
      const eye = this.eye();
      if (eye !== undefined) {
        const dx = eye.x - bag.x;
        const dz = eye.z - bag.z;
        // A zero horizontal distance means the camera is directly above or below
        // the bag, where `atan2(x, z)` is undefined and a NaN yaw silently drops
        // the mesh from the scene. Skipping the update in that case leaves the
        // last good yaw in place, which faces nowhere in particular and is fully
        // visible — the opposite of the NaN outcome.
        if (Math.abs(dx) > 1e-6 || Math.abs(dz) > 1e-6) {
        this.ports.updateTransform?.(
          bag.objectId,
          { x: bag.x, y: bag.y, z: bag.z },
          { rotation: { x: 0, y: Math.atan2(dx, dz), z: 0 } },
        );
      }
      }

      if (bag.y <= totalDrop) {
        bag.landed = true;
        // A bag whose age is absurd is a bag whose arc never resolved — a NaN
        // reach, a zero gravity. It is removed rather than placed, because
        // placing it would create gold out of a broken throw.
        if (bag.age > GOLD_THROW_MAX_FLIGHT_SECONDS) {
          this.ports.destroyObject(bag.objectId);
          this.thrownGoldFailed += 1;
          this.thrownGold.splice(i, 1);
          continue;
        }
        const placed = this.place(
          { gold: bag.gold, itemId: null, affixIds: [], isElixir: false, consumableId: null },
          { x: bag.landingX, y: totalDrop, z: bag.landingZ },
          true,
        );
        // The flying bag is removed in EITHER case. On a successful place it has
        // been replaced by a real drop; on a failure the caller is refunded by
        // `settleDirectly`'s sibling below, and leaving the flying mesh behind
        // would be a bag in mid-air that never lands and never pays.
        this.ports.destroyObject(bag.objectId);
        this.thrownGold.splice(i, 1);
        if (!placed) {
          // The world refused the landing. The gold still exists and the promise
          // was that it goes to the ground — so pay it HERE rather than back to
          // the thrower, which would make the whole mechanic a no-op that still
          // charged a cooldown. Refunding to the thrower would also be wrong on
          // its own terms: the point of the throw is that somebody else gets it.
          this.ports.grantGold(bag.gold);
          this.thrownGoldLanded += bag.gold;
        } else {
          this.thrownGoldLanded += bag.gold;
        }
      }
    }
  }

  /**
   * Spawns one drop plus its column. Returns false when the object could not be
   * created, so the caller can pay the player rather than losing the loot.
   *
   * `spillOrigin` is where the loot ERUPTS FROM — the mob's position. Omit it and
   * the item is simply placed, which is what a thrown gold bag does when it lands:
   * the bag was already seen flying, so replaying an arc on touchdown would make
   * it jump.
   *
   * The spill needs `updateTransform`, and without that port it is not attempted
   * at all — the item is placed at the resting point instead. That is the honest
   * fallback: an object that cannot be moved would erupt out of the corpse and
   * then stay there, which is strictly worse than appearing.
   */
  private place(
    pending: FrontierLootPending,
    position: Vec3,
    autoCollect: boolean,
    spillOrigin: Vec3 | null = null,
  ): boolean {
    const canSpill = spillOrigin !== null && this.ports.updateTransform !== undefined;
    const origin: Vec3 = canSpill && spillOrigin !== null ? spillOrigin : position;

    const objectId = this.ports.spawnObject(
      autoCollect
        ? buildCoinBagDef(pending.gold, origin)
        : ((): SpawnDef => {
            const label = pending.itemId ?? pending.consumableId;
            const model = !autoCollect && label !== null
              ? this.ports.resolveItemModel?.(label) ?? null
              : null;
            if (model !== null) return buildModelItemDef(pending, model.assetKey, origin);
            return buildChestDef(pending, origin);
          })(),
    );
    if (objectId === null) return false;

    const drop: GroundDrop = {
      objectId,
      // Null while in flight; `restDrop` spawns the beam.
      beamId: null,
      pending,
      autoCollect,
      x: origin.x,
      y: origin.y,
      z: origin.z,
      flatY: origin.y,
      vx: 0,
      vy: 0,
      vz: 0,
      bounceCount: 0,
      settled: false,
      age: 0,
      life: FRONTIER_DROP_LIFETIME_SECONDS,
    };

    if (canSpill) {
      this.launchSpill(drop);
      this.spilledCount += 1;
    } else {
      // Placed, not spilled: it is at rest where it was asked to be, so it needs
      // its column now rather than a frame later.
      this.restDrop(drop, position.y);
    }

    this.drops.push(drop);
    return true;
  }

  /**
   * Gives a drop its initial impulse, away from the corpse.
   *
   * Direction comes from `hash32Pair` over a monotonic sequence, not from
   * `Math.random` or a clock. That makes it a pure function of "which drop is
   * this", so two runs of the same fight throw the same arcs in the same
   * directions — which is what makes a server replay of a kill reproducible, and
   * it matches why `feel/Deterministic` exists at all.
   *
   * The angle is hashed to a full circle and the speed is jittered, so a fight
   * that drops six bags does not produce six parallel hops off the same corpse.
   */
  private launchSpill(drop: GroundDrop): void {
    const seq = this.spillSequence++;
    const angle = (hash32Pair(seq, 0x5117d) / 0xffffffff) * Math.PI * 2;
    const speedJitter = 0.82 + 0.36 * (signedNoise(seq, 0x1ce) + 1) * 0.5;

    drop.vx = Math.cos(angle) * LOOT_SPILL_LAUNCH_PLANAR * speedJitter;
    drop.vz = Math.sin(angle) * LOOT_SPILL_LAUNCH_PLANAR * speedJitter;
    drop.vy = LOOT_SPILL_LAUNCH_UP * speedJitter;
  }

  /**
   * Integrates every in-flight item and puts the settled ones to rest.
   *
   * Runs BEFORE the pickup walk in `update`, so an item that lands this frame is
   * collectable on the next one rather than the frame after — the difference
   * between the bag vanishing as it touches down and the bag vanishing a frame
   * later for no visible reason.
   *
   * A settled drop is skipped by one boolean test and costs nothing after that:
   * the whole reason `LOOT_SPILL_BOUNCE_LIMIT` exists is that a five-minute
   * lifetime must not mean five minutes of integration.
   */
  private stepSpills(dt: number): void {
    if (this.drops.length === 0) return;

    for (let i = this.drops.length - 1; i >= 0; i -= 1) {
      const drop = this.drops[i];
      if (drop.settled) continue;
      drop.age += dt;

      // Semi-implicit Euler: velocity first, then position from the NEW velocity.
      drop.vy -= LOOT_SPILL_GRAVITY * dt;
      drop.x += drop.vx * dt;
      drop.y += drop.vy * dt;
      drop.z += drop.vz * dt;

      // A NaN here means a broken position or a broken height provider, and it is
      // terminal: `NaN <= anything` is false, so without this the drop would
      // never land, never settle, and would keep integrating forever.
      const broken = !Number.isFinite(drop.x)
        || !Number.isFinite(drop.y)
        || !Number.isFinite(drop.z)
        || !Number.isFinite(drop.vy);
      if (broken) {
        this.restDrop(drop, drop.flatY);
        continue;
      }

      const ground = this.groundHeightAt(drop.x, drop.z, drop.flatY);

      if (drop.y <= ground) {
        // Captured before anything below mutates the velocity. This is the speed
        // the item actually ARRIVED with, and it is what the landing cue's
        // loudness is scaled by. Reading it afterwards would always yield zero:
        // `restDrop` zeroes all three velocity components, so a post-hoc read
        // would make every landing equally quiet and the cue meaningless.
        const impactSpeed = Math.abs(drop.vy);

        drop.y = ground;
        drop.bounceCount += 1;

        const rebound = -drop.vy * LOOT_SPILL_RESTITUTION;
        // The two ways to stop: out of bounces, or into an impact too weak to be
        // worth a visible hop. The second is not a shortcut — a restitution of
        // 0.35 on a dying velocity yields an endless tail of millimetre bounces,
        // each one a transform write for movement under a pixel.
        const resting = drop.bounceCount >= LOOT_SPILL_BOUNCE_LIMIT
          || rebound < LOOT_SPILL_MIN_BOUNCE_SPEED;

        // Announced HERE rather than from inside `restDrop`, which is the whole
        // reason this event exists. `restDrop` is reached from three places —
        // this contact, the NaN guard, and the lifetime timeout — and only the
        // first is a collision. Emitting there would have made a broken terrain
        // sample and a four-second timeout both clatter, and would have silenced
        // every genuine bounce that did not happen to be the resting one.
        gameBus.emit('LOOT_DROP_IMPACT', {
          position: { x: drop.x, y: ground, z: drop.z },
          speed: impactSpeed,
          contact: drop.bounceCount,
          resting,
        });

        if (resting) {
          this.restDrop(drop, ground);
          continue;
        }

        drop.vy = rebound;
        drop.vx *= LOOT_SPILL_FRICTION;
        drop.vz *= LOOT_SPILL_FRICTION;
      }

      if (drop.age >= LOOT_SPILL_MAX_SECONDS) {
        this.restDrop(drop, ground);
        continue;
      }

      this.ports.updateTransform?.(drop.objectId, { x: drop.x, y: drop.y, z: drop.z });
    }
  }

  /**
   * Puts an item at rest and gives it its column of light.
   *
   * The beam belongs HERE rather than at spawn: a 300 m shaft standing over a
   * corpse while the loot is still arcing away from it points at nothing, and a
   * beam that appears a beat after its item does reads as the item having
   * landed, which is the whole effect.
   *
   * A beam that fails to spawn is not a failure to rest. Loot without a column is
   * still loot — a dark bag on the ground is a worse advertisement, not a broken
   * drop.
   */
  private restDrop(drop: GroundDrop, ground: number): void {
    drop.y = ground + LOOT_SPILL_REST_CLEARANCE;
    drop.vx = 0;
    drop.vy = 0;
    drop.vz = 0;
    drop.settled = true;

    this.ports.updateTransform?.(drop.objectId, { x: drop.x, y: drop.y, z: drop.z });

    if (drop.beamId === null) {
      drop.beamId = this.ports.spawnObject(
        buildBeamDef(beamColorForPending(drop.pending), { x: drop.x, y: drop.y, z: drop.z }),
      );
    }
    this.restedCount += 1;
  }

  /**
   * The height the spill bounces off.
   *
   * Falls back to the spawn height — a flat plane — when no provider is wired,
   * which is the same assumption `stepThrownGold` makes. A non-finite answer from
   * a wired provider is treated as no answer rather than trusted: one bad sample
   * from a height function must not teleport a coin bag into the sky.
   */
  private groundHeightAt(x: number, z: number, fallback: number): number {
    const provider = this.ports.terrainHeightAt;
    if (!provider) return fallback;
    const height = provider(x, z);
    return Number.isFinite(height) ? height : fallback;
  }

  /**
   * Pays out the half of the payload this object owns.
   *
   * ONLY for a drop that never reached the ground, plus the coin bag the player
   * walked over. That restriction is what keeps it from double-paying: a chest
   * that DID reach the ground is settled by `openChest`, and its item was
   * already added by the pickup system on the E press. Calling this on a placed
   * chest would hand the player two war scythes.
   *
   * It pays every field, and the omission it used to have was the reason a
   * missing object creator — the one case where this runs at all — silently ate
   * every weapon and consumable an elite dropped while still crediting the gold.
   * A drop that cannot be seen is a cosmetic failure; a drop that cannot be seen
   * AND is not in the bag is the loot system lying to the player.
   */
  private grantItem(pending: FrontierLootPending): string | null {
    if (pending.itemId === null) return null;
    const rolled = pending.rolled ?? null;
    if (rolled && this.ports.addRolledItem) {
      return this.ports.addRolledItem(
        pending.itemId,
        rolled.metadata as unknown as Record<string, unknown>,
        1,
      );
    }
    this.ports.addItem(pending.itemId, 1);
    return null;
  }

  private settle(pending: FrontierLootPending): void {
    if (pending.gold > 0) {
      this.ports.grantGold(pending.gold);
      this.autoCollectedGold += pending.gold;
    }
    this.grantItem(pending);
    if (pending.affixIds.length > 0) this.ports.applyAffixes(pending.affixIds);
    if (pending.consumableId !== null) this.ports.addItem(pending.consumableId, 1);
  }

  /**
   * `settle` for a drop that never became an object, plus the counter.
   *
   * Split out rather than folded into `settle` because the coin bag the player
   * walks over goes through the same payout and must NOT count as a world
   * failure — folding them together would make a healthy session report a
   * climbing `directGrants`, which is precisely the number that has to stay at
   * zero for the "no light column" question to mean anything.
   */
  private settleDirectly(pending: FrontierLootPending): void {
    this.directGrants += 1;
    this.settle(pending);
  }

  private destroy(drop: GroundDrop): void {
    this.ports.destroyObject(drop.objectId);
    if (drop.beamId !== null) this.ports.destroyObject(drop.beamId);
  }

  /**
   * Index of the chest advertising this label, or -1.
   *
   * `itemId ?? consumableId` mirrors `buildChestDef`'s own labelling EXACTLY,
   * which is what lets the loot panel find a chest from the prompt text without
   * a second id channel. Coin bags are excluded: they are walked over, never
   * opened.
   */
  private findChestIndex(label: string): number {
    return this.drops.findIndex(
      (drop) => drop.settled && !drop.autoCollect && (drop.pending.itemId ?? drop.pending.consumableId) === label,
    );
  }

  /** What a chest is holding, for display. Null when no chest carries this label. */
  findChestByLabel(label: string): FrontierLootPending | null {
    const index = this.findChestIndex(label);
    return index < 0 ? null : this.drops[index].pending;
  }

  /**
   * Takes a chest the pickup system never touched.
   *
   * The counterpart to `openChest`, and the reason both exist rather than one:
   * `openChest` pays affixes and the bonus consumable but NOT the item, because
   * on the plain E path the pickup system already put it in the bag. When the
   * loot panel intercepts the press instead, nothing has been granted yet, so
   * this pays the item as well — and it is the only caller that does, which is
   * what keeps the two paths from double-paying.
   *
   * The drop is removed LAST, so nothing here can consume a chest whose contents
   * the player then has neither on the floor nor in the bag.
   */
  /**
   * Takes a chest the pickup system never touched (panel path).
   * Returns the removed pending payload (truthy) on success so callers can
   * perform post-grant registration (weapon/enhancement/glow) from the actual
   * rolled instance metadata; null when missing or out of reach.
   */
  takeChestByLabel(label: string): FrontierLootPending | null {
    const index = this.findChestIndex(label);
    if (index < 0) return null;
    const drop = this.drops[index];
    // Reachability is re-checked at TAKE time, not only at open time. Without it
    // the panel is a loot-from-anywhere button: open a chest, walk out of the
    // zone, press E, and the drop is granted from the far side of the map — and
    // then rots 300 s later having already paid out.
    if (!this.isNear(drop, LOOT_MENU_REACH)) return null;
    const pending = drop.pending;
    this.grantItem(pending);
    if (pending.affixIds.length > 0) this.ports.applyAffixes(pending.affixIds);
    if (pending.consumableId !== null) this.ports.addItem(pending.consumableId, 1);
    this.drops.splice(index, 1);
    this.destroy(drop);
    this.chestsOpened += 1;
    return pending;
  }

  /** Squared planar distance test. Same basis as the coin-bag walk: x/z only. */
  private isNear(drop: GroundDrop, radius: number): boolean {
    const player = this.ports.getPlayerPosition();
    if (!player) return false;
    const dx = player.x - drop.x;
    const dz = player.z - drop.z;
    return dx * dx + dz * dz <= radius * radius;
  }
}

// ── Spawn definitions ──────────────────────────────────────────────────────

/**
 * The `Component` union does not include an interactable component, but
 * `ObjectCreatorSystem.spawn` explicitly forwards one when it finds it in the
 * list — the comment at that call site names `interactable` as one of the three
 * types it honours. The cast is therefore not a way around a missing feature; it
 * is the only way to reach a feature the spawn path already implements.
 */
function asComponent(component: unknown): Component {
  return component as Component;
}

function baseTransform(position: Vec3): SpawnDef['transform'] {
  return { position, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
}

/** The column of light. Its own object, because a composite part cannot glow. */
function buildBeamDef(color: number, position: Vec3): SpawnDef {
  return {
    name: 'LootBeam',
    entityType: 'WorldObject',
    // Local-only. Loot belongs to the player who fought for it, and replicating a
    // column of light would be a visible tell that something dropped.
    networked: false,
    transform: baseTransform({ x: position.x, y: position.y + BEAM_HEIGHT / 2, z: position.z }),
    components: [
      createRenderComponent(
        'cylinder',
        color,
        {
          radiusTop: BEAM_RADIUS_TOP,
          radiusBottom: BEAM_RADIUS_BOTTOM,
          radialSegments: 8,
          height: BEAM_HEIGHT,
        },
        {
          emissive: color,
          emissiveIntensity: 2.4,
          transparent: true,
          // A 300 m column seen from the side covers a lot of frame, so this stays
          // well under the old 0.35 — at that value the whole distance glowed like
          // a wall. It still has to read from across a field, and at 5 cm wide the
          // shaft is sub-pixel at range, so the brightness has to carry the
          // visibility rather than the width.
          opacity: 0.28,
          castShadow: false,
          receiveShadow: false,
        },
      ),
    ],
  };
}

/**
 * A coin bag, sized by what is in it.
 *
 * `float` and `wiggle` animate ONE composite part each, which is why the bag
 * itself used to sit perfectly still while its knot and coins twitched: there
 * was no per-prefab motion, so nothing turned the bag or lifted the whole thing
 * off the ground. `compositeSpin` and `compositeBob` are that missing motion —
 * the renderer applies them to an inner group, so the entity transform can
 * rewrite the root every sync without cancelling them.
 *
 * The loose coins are capped at four: a bag holding a hundred gold is a bag
 * holding four coins and a bigger number, and a composite with a hundred parts
 * is a hundred meshes on the floor for a number that could have been in the HUD.
 */
function buildCoinBagDef(gold: number, position: Vec3): SpawnDef {
  const coins = Math.max(1, Math.min(4, Math.round(gold / 30)));
  const parts: NonNullable<Parameters<typeof createRenderComponent>[3]>['compositeParts'] = [
    { type: 'cylinder', color: '#3a2a1c', surfaceTexture: 'fabric', roughness: 0.95, metalness: 0.0, scale: [0.34, 0.30, 0.34], position: [0, 0.15, 0] },
    { type: 'sphere', color: '#4a3626', surfaceTexture: 'fabric', roughness: 0.92, metalness: 0.0, scale: [0.26, 0.22, 0.26], position: [0, 0.34, 0] },
    { type: 'sphere', color: '#c9a227', surfaceTexture: 'metal', roughness: 0.28, metalness: 0.85, emissive: '#c9a227', emissiveIntensity: 0.35, scale: [0.20, 0.18, 0.20], position: [0, 0.44, 0], animation: 'float' },
  ];
  for (let i = 0; i < coins; i++) {
    const angle = (i / coins) * Math.PI * 2;
    parts.push({
      type: 'sphere',
      color: '#d8a531',
      surfaceTexture: 'metal',
      roughness: 0.25,
      metalness: 0.9,
      emissive: '#d8a531',
      emissiveIntensity: 0.28,
      scale: [0.10, 0.10, 0.10],
      position: [Math.cos(angle) * 0.26, 0.06, Math.sin(angle) * 0.26],
      animation: 'wiggle',
    });
  }
  return {
    name: 'LootCoinBag',
    entityType: 'WorldItem',
    networked: false,
    transform: baseTransform(position),
    components: [
      createRenderComponent('composite', GOLD_COLOR, {}, {
        compositeParts: parts,
        // Slow enough to read as a bag being buffed by the wind rather than as a
        // fidgeting pickup, and the bob is 7 cm so the base stays visually planted
        // on the ground.
        compositeSpin: 0.6,
        compositeBob: 0.07,
        castShadow: false,
      }),
      // The COIN SPRITES that ride with the bag.
      //
      // 2D, BILLBOARDED, AND FREE. Three properties, and the last one is why the
      // shape is what it is: a plane with no shadow is one quad that the renderer
      // can defeat with the corpus it already has, whereas a sphere per coin on
      // top of the composite above doubles the mesh count of every bag in the world
      // and the frontier drops a LOT of gold.
      //
      // Faces the camera by the one route this codebase already owns:
      // `ObjectCreatorSystem.updateTransform` takes a rotation, and `stepThrownGold`
      // calls it every frame for the airborne bag. So the yaw is recomputed per
      // frame from the player's eye against the bag's own position, and a zero
      // yaw (directly in front of or behind the plane) is left untouched because
      // `atan2` is undefined at 0 distance and a NaN rotation silently vanishes a
      // mesh in three.js — the exact class of bug AGENTS.md §3 warns about, where
      // correct data produces a wrong scene with no error anywhere.
      //
      // Plane, not `THREE.Sprite`: the render component's `MeshType` union has no
      // sprite variant, and adding one would touch the renderer, which is another
      // agent's surface. A plane IS a 2D sprite by every property the ticket asks
      // for.
      createRenderComponent('plane', GOLD_COLOR, {}, {
        castShadow: false,
        receiveShadow: false,
        emissive: GOLD_COLOR,
        emissiveIntensity: 0.45,
      }),
      // THE INTERACTABLE IS FOR AIMING, NOT FOR TAKING.
      //
      // `RaycastInteraction` skips any entity without an `interactable` component
      // (`requireInteractable: true`), so with no component the bag was invisible
      // to the crosshair: you could not highlight it, and looking straight at it
      // produced no feedback at all.
      //
      // Both flags are then set against the use, and both matter:
      //  - `highlightable: false` keeps the bag out of `ProximityInteraction`,
      //    which is what would otherwise let it win the nearest-target race
      //    against the chest standing on top of it and steal the chest's E press.
      //  - `pickupable: false` is the second line of the same defence. The gold
      //    is paid by `update`'s walk-over, so anything that let E through as well
      //    would pay the same bag twice — once into the gold counter and once
      //    into the grid.
      asComponent(createInteractableComponent({
        interactionType: 'item',
        pickupable: false,
        // No `itemId`: it is only meaningful on a `pickupable` interactable,
        // and naming a grid item here would be a second, wrong answer to what
        // this bag holds.
        prompt: 'Pick up gold',
        highlightable: false,
      })),
    ],
  };
}

/**
 * A dropped item rendered as its actual model rather than the chest composite.
 *
 * The interactable keeps the deferred-grant contract: `openChest` /
 * `takeChestByLabel` match on `pending.itemId`, so payout logic is unchanged.
 * The render component uses `meshType: 'custom'` with the resolved `assetKey`,
 * the same mechanism `PrefabSystem.toSpawnDef` uses for authored models.
 */
function buildModelItemDef(pending: FrontierLootPending, assetKey: string, position: Vec3): SpawnDef {
  const baseId = pending.itemId ?? pending.consumableId;
  const display = baseId ? displayLabelForPending(pending) : 'item';
  return {
    name: 'LootItem',
    entityType: 'WorldItem',
    networked: false,
    transform: baseTransform(position),
    components: [
      createRenderComponent('custom', 0xffffff, { assetKey }, {
        castShadow: true,
        receiveShadow: true,
      }),
      asComponent(createInteractableComponent({
        interactionType: 'item',
        pickupable: true,
        // Base id is the matching key (findChest/openChest/takeChestByLabel). The
        // prompt shows the unique rolled label; never match on display text.
        itemId: baseId ?? undefined,
        prompt: `Take ${display}`,
        highlightable: true,
      })),
    ],
  };
}
/**
 * The chest. `pickupable` is TRUE, so the existing pickup system owns the E press
 *
 * The item id is the chest's own contents, which is the whole trick: the deferred
 * roll never added it to the grid, so the pickup system adding it here is the ONLY
 * time it is granted. A decorative container would have had to grant it itself and
 * would have needed its own input handling.
 */
function buildChestDef(pending: FrontierLootPending, position: Vec3): SpawnDef {
  // Only ONE id can be named, and the item wins the slot: an elite carrying a
  // consumable alongside a war scythe shows the scythe rather than silently
  // swapping it for a bandage. The consumable is not lost — it has no slot in
  // this prompt, so `openChest` pays it on the same E press.
  const baseId = pending.itemId ?? pending.consumableId;
  if (baseId === null) {
    // Cannot happen: caller only builds a chest when one of the two is non-null,
    // so the guard is cheap.
    return {
      name: 'LootChest',
      entityType: 'WorldItem',
      networked: false,
      transform: baseTransform(position),
      components: [createRenderComponent('box', LOOT_CHEST_COLOR, { width: 0.7, height: 0.5, depth: 0.5 })],
    };
  }
  const display = displayLabelForPending(pending);
  return {
    name: 'LootChest',
    entityType: 'WorldItem',
    networked: false,
    transform: baseTransform(position),
    components: [
      createRenderComponent('composite', LOOT_CHEST_COLOR, {}, {
        compositeParts: buildLootChestParts(),
      }),
      asComponent(createInteractableComponent({
        interactionType: 'item',
        pickupable: true,
        itemId: baseId,
        prompt: `Take ${display}`,
        highlightable: true,
      })),
    ],
  };
}
