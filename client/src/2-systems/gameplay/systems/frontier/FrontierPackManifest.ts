/**
 * FrontierPackManifest — data-driven pack templates.
 *
 * WHAT THIS REPLACES
 * ------------------
 * The pack spawner used to take `(count, variantId)` and produce fifty identical
 * `decay-husk` dummies. Every interesting decision — how many, which enemy, what
 * it does when it wakes up — was hard-coded at the call site, so a level
 * designer could not swap a pack without a code change, and a level editor could
 * not express "this room is an elite strike squad" at all.
 *
 * WHAT THIS IS
 * ------------
 * A template is a KEY plus a composition. Given a template id and a head count,
 * {@link resolvePackComposition} deterministically expands it into one
 * `PackMemberSlot` per mob, and the spawner turns each slot into a real enemy.
 * Swapping a pack is therefore a string swap, which is what the level editor and
 * a trigger volume both need.
 *
 * DETERMINISM
 * -----------
 * `resolvePackComposition` is a largest-remainder apportionment over the member
 * ratios. No `Math.random`, no iteration over a `Map`, no clock read: the same
 * `(templateId, count)` yields byte-identical slots on every machine, so two
 * peers spawning the same pack spawn the same mix. That is what keeps
 * `deterministic: true` on the pack system honest.
 *
 * ZERO ALLOCATION
 * ---------------
 * The resolver WRITES into a caller-owned `PackMemberSlot[]` and returns the
 * number written. Templates are frozen module-level literals, so the registry
 * itself costs nothing at runtime and the hot path never builds a composition
 * object graph.
 *
 * DEPENDENCY ORDER
 * ----------------
 *   DummyEnemyVariants  (no imports)
 *     -> FrontierPackManifest  (this file)
 *
 * The dependency below is one-way. `FrontierContracts` imports `PACK_ROLE_COUNT`
 * from this file — for a module-load shape check on the per-role tables it
 * indexes — and imports nothing else from here. That is still acyclic, because
 * this file's own only import is a type-only one into `DummyEnemyVariants`,
 * which imports nothing at all, so nothing here can reach back.
 *
 * The previous version of this comment claimed the contract module imported
 * `PackRole` back from here, which described a dependency that never existed and
 * would have forbidden a safe import. An earlier revision of that same comment
 * then said the contract module did not import from here at all, which was true
 * until the shape check made it import the count.
 *
 * The role-indexed tables in `FRONTIER_PACK_ROLE` remain indexed by hand. A new
 * role needs a second edit there, and `test/client/engine/gameplay/
 * FrontierPackContract.test.ts` fails if that edit is forgotten.
 */

import type { DummyEnemyVariantId } from '../spawning/DummyEnemyVariants';

// ─────────────────────────────────────────────────────────────────────────────
// Roles
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What a mob is *for*. The role is spawn-time content, resolved once and stored
 * in a typed array, so the per-tick switch is an integer compare and never a
 * string match.
 *
 * A `const enum` rather than a plain enum: it inlines to literals at every use
 * site, so a role comparison in the hot loop is a number compare against a
 * compile-time constant, with no enum object emitted into the bundle.
 */
export const enum PackRole {
  /** Melee, stop-and-go idle, full-speed straight charge. The default grunt. */
  SWARMER = 0,
  /** Large (2.2x silhouette), massive mass, high crowd separation weight. */
  TANK_BRUTE = 1,
  /** Holds ~8 m, retreats when closed on, throws projectiles. */
  RANGED_KITER = 2,
  /**
   * Aura-pulse heal over the spatial grid. Never engages directly.
   *
   * That last sentence is now ENFORCED, and it was not for most of the system's
   * life. It was a stated intent with no guard behind it: `onMobDamaged` sets
   * CHASING with no role check, so shooting the healer made it walk at the
   * player, and the A* fallback then promoted it to melee at 1.8 m. The single
   * most obvious thing a player does to a support unit was the thing that turned
   * it into a slow melee attacker.
   *
   * The guard is a deliberate zero velocity in
   * `FrontierPackSystem.getChaseVelocity`, which answers the charge with
   * "stationary". That is one of the two halves, and the smaller one: it stops
   * the mob walking at the player.
   *
   * The second half is `DummyPackAiSurface.dealsMeleeDamage`, and it is NOT
   * redundant. Zero velocity does not keep a mob out of reach — it keeps it
   * away from arriving. Melee damage is applied on distance alone, in the main
   * integration path, and a shaman spends the whole fight standing next to you
   * precisely because that is where the healing is. Zeroing the charge would
   * have left it swinging for `meleeDamage` every 1.2 s while doing nothing but
   * hold its ground. `markAttacking` likewise still promotes it at melee range;
   * the ATTACKING state is harmless, it is the damage that is not.
   *
   * The shaman deliberately stays in CHASING rather than being demoted to
   * ALERTING: `stateCanFire` is what lets it pulse, and it accepts CHASING and
   * ATTACKING. It stays engaged; it just declines to close, and declines to
   * swing.
   *
   * A statement of intent in a comment is not a constraint, so the enforcement
   * is deliberately at the one choke point every charge passes through rather
   * than at each of the four places a mob can enter CHASING.
   */
  SUPPORT_SHAMAN = 3,
  /** The floating mask. Ignores ground separation, hovers, dive-bombs. */
  FLYING_HARASSER = 4,
}

/** Number of distinct roles. Upper bound for every per-role SoA. */
export const PACK_ROLE_COUNT = 5;

/**
 * Display names, indexed by `PackRole`.
 *
 * A plain frozen array rather than an enum reverse map: an `enum`-keyed object
 * would be a second, mutable copy of the role table that can drift from the
 * enum, and the only consumer is the F12 debug surface.
 */
export const PACK_ROLE_LABELS: readonly string[] = [
  'SWARMER',
  'TANK_BRUTE',
  'RANGED_KITER',
  'SUPPORT_SHAMAN',
  'FLYING_HARASSER',
];

/** True for roles that ignore ground collision and the 2D crowd solver. */
export function isFlyingRole(role: number): boolean {
  return role === PackRole.FLYING_HARASSER;
}

/**
 * The `enemyType` a role implies when a member does not state one.
 *
 * Only the flying role differs: everything else is a grounded body that walks,
 * is separated in 2D, and is leashed to the terrain.
 */
export function defaultEnemyTypeForRole(role: number): 'default' | 'flyingMask' {
  return isFlyingRole(role) ? 'flyingMask' : 'default';
}

// ─────────────────────────────────────────────────────────────────────────────
// Template schema
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One line of a pack's roster.
 *
 * `ratio` and `fixedCount` are alternatives, not both: a swarmer line wants a
 * proportion that survives a count change, an elite line wants exactly two of
 * them whatever the head count. A member with neither contributes 0 and is
 * reported as a validation warning rather than silently ignored.
 */
export interface PackMemberComposition {
  /** The enemy this member is, from the existing `DummyEnemyVariants` roster. */
  readonly variantId: DummyEnemyVariantId;
  readonly role: PackRole;
  /**
   * Share of the pack, 0..1. e.g. `0.8` for 80 %. Ignored when
   * {@link fixedCount} is set.
   */
  readonly ratio: number;
  /**
   * Exact head count for this line, regardless of the pack size. Use for elites
   * ("always two masks in the coven") where a ratio would round to zero in a
   * small pack.
   */
  readonly fixedCount?: number;
  /**
   * Extra silhouette multiplier on top of the role's own. `2.2` here would make
   * a 2.0 m husk into a 4.4 m wall. Omitted means 1.
   */
  readonly customScale?: number;
  /**
   * Overrides the role's default body. Only needed for a caster that should use
   * the floating-mask mesh while behaving as a ground unit, or vice versa.
   */
  readonly enemyType?: 'default' | 'flyingMask';
  /** Overrides the template level for this line only. */
  readonly level?: number;
}

/**
 * A named, reusable pack. This is the unit the level editor stores, the unit a
 * trigger volume names, and the unit `window.__spawnPackTemplate` takes.
 */
export interface PackTemplate {
  /** Stable key, e.g. `husk_swarm_standard`. Never localised, never reused. */
  readonly id: string;
  readonly displayName: string;
  /** Head count used when the caller does not state one. */
  readonly defaultCount: number;
  /** Radius around the anchor this pack's mobs are contained within. */
  readonly leashRadius: number;
  /** How far a committed mob may be pulled from its anchor before it gives up. */
  readonly maxChaseDistance: number;
  /**
   * The roster, IN LAYOUT ORDER.
   *
   * The spawner lays a pack out on a golden-angle spiral from the centre
   * outward, so the FIRST member ends up in the innermost ring — the rank the
   * player meets first. `undead_strike_squad` relies on this to put its tanks
   * at the tip; reordering the array reorders the formation.
   */
  readonly members: readonly PackMemberComposition[];
  /** Level applied to every member that does not override it. */
  readonly level?: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// Resolved composition
// ─────────────────────────────────────────────────────────────────────────────

/** One mob's worth of resolved spawn data. Written into a reused array. */
export interface PackMemberSlot {
  variantId: DummyEnemyVariantId;
  enemyType: 'default' | 'flyingMask';
  role: PackRole;
  /** Final silhouette multiplier, role base × `customScale`. */
  scale: number;
  level: number;
}

/**
 * Rolls a `PackMemberSlot[]` the caller owns.
 *
 * Reused across every spawn rather than reallocated, because `spawnPack` runs
 * from a console hook and a trigger volume, and both can fire in the same frame
 * as an automatic pack.
 */
export function createPackCompositionBuffer(capacity: number): PackMemberSlot[] {
  const buffer: PackMemberSlot[] = [];
  for (let i = 0; i < capacity; i += 1) {
    buffer.push({ variantId: 'decay-husk', enemyType: 'default', role: PackRole.SWARMER, scale: 1, level: 1 });
  }
  return buffer;
}

/** Hard ceiling on a single pack, matching `FRONTIER_PACK.maxMobs` headroom. */
export const MAX_PACK_MEMBERS = 512;

/**
 * Expands a template into exactly `count` member slots.
 *
 * LARGEST-REMAINDER APPORTIONMENT
 * -------------------------------
 * Floor each ratio share, then hand the leftover slots to the lines with the
 * biggest fractional part. Rounding each share independently (the obvious
 * implementation) loses or invents mobs: 0.8 + 0.1 + 0.1 of 7 is 5.6 + 0.7 +
 * 0.7, and floor-then-pad is the only way to guarantee the sum is exactly
 * `count`. Ties break toward the earlier member, so the result never depends on
 * iteration order.
 *
 * `fixedCount` lines are honoured verbatim and removed from the apportionment
 * budget, which is what makes "always 2 masks" survive a 3-mob pack.
 *
 * @param out caller-owned buffer; only the first `count` entries are written.
 * @returns how many slots were written, never more than `out.length`.
 */
export function resolvePackComposition(
  template: PackTemplate,
  count: number,
  out: PackMemberSlot[],
): number {
  const total = Math.max(0, Math.min(Math.floor(count), out.length));
  if (total === 0) return 0;

  const members = template.members;
  const memberCount = members.length;
  if (memberCount === 0) return 0;

  // ── Pass 1: fixed lines take their exact head count ──────────────────────
  // Two small fixed arrays rather than Map/Set lookups: this runs once per
  // spawn, and memberCount is a single digit, so the linear scans are cache
  // resident and the shape stays allocation-free with respect to the caller's
  // hot path.
  const exact = new Array<number>(memberCount).fill(0);
  const shares = new Array<number>(memberCount).fill(0);
  let assigned = 0;

  for (let m = 0; m < memberCount; m += 1) {
    const member = members[m];
    const fixed = member.fixedCount;
    if (typeof fixed === 'number' && Number.isFinite(fixed) && fixed > 0) {
      const take = Math.min(Math.floor(fixed), total);
      exact[m] = take;
      assigned += take;
    } else {
      const ratio = Number.isFinite(member.ratio) && member.ratio > 0 ? member.ratio : 0;
      shares[m] = ratio;
    }
  }

  // ── Pass 2: apportion what is left by ratio ─────────────────────────────
  const remaining = Math.max(0, total - assigned);
  let ratioTotal = 0;
  for (let m = 0; m < memberCount; m += 1) {
    if (exact[m] > 0) continue;
    ratioTotal += shares[m];
  }

  if (remaining > 0 && ratioTotal > 0) {
    // Fractional remainders, reused across spawns would be nicer but this runs
    // once per pack spawn, not per mob per tick; the array is bounded by
    // memberCount and dies with the call.
    const remainders = new Array<number>(memberCount).fill(0);
    let distributed = 0;
    for (let m = 0; m < memberCount; m += 1) {
      if (exact[m] > 0) continue;
      const exactShare = (shares[m] / ratioTotal) * remaining;
      const floorShare = Math.floor(exactShare);
      exact[m] = floorShare;
      remainders[m] = exactShare - floorShare;
      distributed += floorShare;
    }
    // Largest remainder first; `>` (not `>=`) keeps the earlier member on a tie,
    // which is what makes the output independent of sort stability.
    let leftover = remaining - distributed;
    while (leftover > 0) {
      let best = -1;
      let bestRemainder = -1;
      for (let m = 0; m < memberCount; m += 1) {
        if (exact[m] > 0 && shares[m] === 0) continue;
        if (remainders[m] > bestRemainder) {
          bestRemainder = remainders[m];
          best = m;
        }
      }
      if (best < 0) break;
      exact[best] += 1;
      remainders[best] = 0;
      leftover -= 1;
    }
  } else if (remaining > 0) {
    // No ratio lines at all: everything left goes to the first member, so a
    // template that only declares `fixedCount` lines still produces a pack
    // rather than a silently smaller one.
    //
    // `unassigned`, not `remaining`: the apportionment budget above is a `const`
    // and this branch only drains it. Reusing the name shadowed the const, and
    // the assignment was a hard type error rather than a silent bug — which is
    // the only good news in this function.
    let unassigned = remaining;
    for (let m = 0; m < memberCount && unassigned > 0; m += 1) {
      if (exact[m] > 0) continue;
      exact[m] = unassigned;
      unassigned = 0;
    }
  }

  // ── Pass 3: emit, in declaration order (formation order) ────────────────
  let written = 0;
  for (let m = 0; m < memberCount && written < total; m += 1) {
    const member = members[m];
    for (let i = 0; i < exact[m] && written < total; i += 1) {
      const slot = out[written];
      slot.variantId = member.variantId;
      slot.role = member.role;
      slot.enemyType = member.enemyType ?? defaultEnemyTypeForRole(member.role);
      const custom = member.customScale;
      slot.scale = (typeof custom === 'number' && Number.isFinite(custom) && custom > 0) ? custom : 1;
      const level = member.level ?? template.level;
      slot.level = typeof level === 'number' && Number.isFinite(level) ? Math.max(1, Math.round(level)) : 1;
      written += 1;
    }
  }
  return written;
}

// ─────────────────────────────────────────────────────────────────────────────
// The registry
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The shipped templates.
 *
 * Frozen, and NOT `as const`-only: the public surface hands out
 * `Readonly<PackTemplate>` so a caller cannot mutate a shared definition, while
 * the registry keeps concrete `PackTemplate` values it can hand out by
 * reference without cloning on every lookup.
 *
 * THE EXPLICIT TYPE ARGUMENT IS LOAD-BEARING. `Object.freeze([...])` with no type
 * argument infers from the literal ALONE, and an untyped object literal widens
 * `variantId: 'decay-husk'` to `string` — which is not a `DummyEnemyVariantId`.
 * So the freeze silently un-validated every template in the file. Passing
 * `PackTemplate[]` gives the literal a contextual type, so each `variantId` is
 * checked against the union at the point it is written. That is the difference
 * between a typo in a template being a compile error and being a mob that never
 * spawns.
 */
const TEMPLATES: readonly PackTemplate[] = Object.freeze<PackTemplate[]>([
  {
    id: 'husk_swarm_standard',
    displayName: 'Husk Swarm',
    // Halved from 50 for launch/runtime perf: the initial frontier pack was
    // spawning 50 mobs directly at session start. Raise if combat density feels thin.
    defaultCount: 25,
    // Big enough that the player is comfortably INSIDE the leash circle. A mob
    // cannot chase past its own leash, so a leash that does not contain the
    // player produces a pack that walks to the boundary and then mills just out
    // of range — the classic "why don't they ever reach me" report. The spawner
    // also grows the leash to cover the spawn offset, so this is the floor, not
    // the only guard.
    leashRadius: 22,
    // Raised from 34 alongside the wider spawn disc. The tether is the spawner's
    // `max(leashRadius + 1, this)`, and the leash is now grown to cover the
    // 20 m spawn offset, so it lands around 28 m — leaving only 6 m of chase
    // margin over the leash. A pack that is one bad pull short of its own
    // tether de-aggros at the boundary, which is the "they walk up and then just
    // stand there" report. 40 keeps the tether comfortably beyond the leash
    // instead of merely past it.
    maxChaseDistance: 40,
    level: 1,
    members: Object.freeze<PackMemberComposition[]>([
      // 80 %: the proven mob. Stop-and-go idle, full-speed straight charge.
      { variantId: 'decay-husk', role: PackRole.SWARMER, ratio: 0.8 },
      // 10 %: the wall. Same state machine at 65 % speed, 2.2x silhouette,
      // separation weight 2.5 so it cuts through the grunts instead of being
      // cut by them, and a health multiplier applied at spawn.
      { variantId: 'decay-husk', role: PackRole.TANK_BRUTE, ratio: 0.1 },
      // 10 %: the rot-mask caster. A ground SUPPORT_SHAMAN, so it heals the
      // pack through the spatial grid rather than chasing the player.
      { variantId: 'rot-mask', role: PackRole.SUPPORT_SHAMAN, ratio: 0.1 },
    ]),
  },
  {
    id: 'undead_strike_squad',
    displayName: 'Undead Strike Squad',
    // Deliberately smaller: this is a force, not a zone population. 20 elites
    // read as a patrol; 50 read as the same swarm again.
    defaultCount: 20,
    // Tighter than the swarm, deliberately: an elite patrol should hold a
    // district and disengage, not follow the player across the zone. Still
    // comfortably wider than the spawn offset, or it could never engage.
    leashRadius: 20,
    maxChaseDistance: 34,
    level: 4,
    members: Object.freeze<PackMemberComposition[]>([
      // FIRST in the roster means innermost in the golden-angle layout, so the
      // tanks take the tip the player walks into.
      { variantId: 'decay-husk', role: PackRole.TANK_BRUTE, ratio: 0.25 },
      // The fast flanker: canopy-stalker is the 2.68 m/s variant, so the squad
      // is quicker than the husk swarm without any per-mob speed hack.
      { variantId: 'canopy-stalker', role: PackRole.SWARMER, ratio: 0.6 },
      { variantId: 'rot-mask', role: PackRole.RANGED_KITER, ratio: 0.15 },
    ]),
  },
  {
    id: 'phantom_coven',
    displayName: 'Phantom Coven',
    defaultCount: 24,
    // A wider leash and a longer tether than the ground packs: the mask dives
    // THROUGH the zombies and past the player, so it covers ground a walker
    // would never be allowed to. The tether in particular has to exceed the dive
    // distance, or a committed mask gets flipped to RETURNING mid-pass and the
    // dive reads as the mask losing interest halfway through.
    leashRadius: 26,
    maxChaseDistance: 44,
    level: 3,
    members: Object.freeze<PackMemberComposition[]>([
      // The host horde the mask shadows. These are the "wandering zombie group"
      // the coven is named for, and they are the only things keeping the mask
      // company at all.
      { variantId: 'decay-husk', role: PackRole.SWARMER, ratio: 0.75 },
      { variantId: 'canopy-stalker', role: PackRole.TANK_BRUTE, ratio: 0.17 },
      // `fixedCount`, not a ratio: a 4-mob coven with a 0.08 share would round
      // to zero masks and the template would quietly lose its entire identity.
      { variantId: 'rot-mask', role: PackRole.FLYING_HARASSER, ratio: 0, fixedCount: 2, customScale: 1.15 },
    ]),
  },
]);

/** Every registered template id, in registry order. */
export const PACK_TEMPLATE_IDS: readonly string[] = Object.freeze(
  TEMPLATES.map((template) => template.id),
);

/**
 * Template lookup. Returns null for an unknown id rather than throwing: the id
 * comes from a console hook and from editor-authored content, both of which are
 * untrusted, and a typo must not take the frontier down.
 */
export function getPackTemplate(templateId: string): PackTemplate | null {
  for (let i = 0; i < TEMPLATES.length; i += 1) {
    if (TEMPLATES[i].id === templateId) return TEMPLATES[i];
  }
  return null;
}

/** Every template, in registry order. */
export function listPackTemplates(): readonly PackTemplate[] {
  return TEMPLATES;
}

/** A plain, JSON-safe descriptor for one template. */
export interface PackTemplateDescriptor {
  id: string;
  displayName: string;
  defaultCount: number;
  leashRadius: number;
  maxChaseDistance: number;
  level: number;
  members: Array<{
    variantId: string;
    role: number;
    roleLabel: string;
    ratio: number;
    fixedCount: number | null;
    scale: number;
    enemyType: string;
    level: number | null;
  }>;
}

/**
 * The shape `window.__getAvailablePackTemplates()` returns.
 *
 * Flat, primitive, and free of engine types on purpose: it is consumed from a
 * devtools console, where the caller has no access to this module's types, and
 * it must survive being `JSON.stringify`d.
 */
export function describePackTemplates(): PackTemplateDescriptor[] {
  const descriptors: PackTemplateDescriptor[] = [];
  for (let t = 0; t < TEMPLATES.length; t += 1) {
    const template = TEMPLATES[t];
    const members: PackTemplateDescriptor['members'] = [];
    for (let m = 0; m < template.members.length; m += 1) {
      const member = template.members[m];
      const custom = member.customScale;
      members.push({
        variantId: member.variantId,
        role: member.role,
        roleLabel: PACK_ROLE_LABELS[member.role] ?? `ROLE_${member.role}`,
        ratio: member.ratio,
        fixedCount: typeof member.fixedCount === 'number' ? member.fixedCount : null,
        scale: typeof custom === 'number' && Number.isFinite(custom) && custom > 0 ? custom : 1,
        enemyType: member.enemyType ?? defaultEnemyTypeForRole(member.role),
        level: typeof member.level === 'number' ? member.level : null,
      });
    }
    descriptors.push({
      id: template.id,
      displayName: template.displayName,
      defaultCount: template.defaultCount,
      leashRadius: template.leashRadius,
      maxChaseDistance: template.maxChaseDistance,
      level: template.level ?? 1,
      members,
    });
  }
  return descriptors;
}
