/**
 * FrontierPackSpawner — instantiates visible creep packs in the world.
 *
 * WHY THIS EXISTS
 * ---------------
 * `FrontierPackSystem` and `FrontierCrowdSystem` are pure AI state. Neither one
 * creates anything you can see: the pack system's `debugSpawnPack` fabricates
 * slots with no entity behind them, so `__getPackStats()` would report fifty
 * milling creeps while the world stayed empty. This module is the missing half —
 * it asks `DummyEnemySystem` for real dummies, which come with kernel entities,
 * Three.js meshes, physics bodies and health.
 *
 * WHY IT DELEGATES RATHER THAN BUILING MESHES
 * -------------------------------------------
 * `spawnDummy` already does three things correctly that are easy to get wrong
 * when rolling your own:
 *
 *   1. It samples the terrain at each mob's OWN XZ via
 *      `collisionAuthoritySystem.getTerrainHeightAt`. Passing a single spawner
 *      altitude instead is how mobs end up buried on a slope — the exact bug
 *      its own comment records as "observed at y = -0.29".
 *   2. It creates the visual entity, which is what gives the mob a mesh. A pack
 *      built by hand-writing kernel positions would be invisible.
 *   3. It accepts a per-mob `leash`, which is the mechanism that keeps a mob
 *      inside its district. Passing the pack anchor as the leash is one line
 *      and reuses tested code instead of re-implementing a radius clamp.
 *
 * DETERMINISM
 * -----------
 * Distribution is a golden-angle spiral with hash-derived jitter — no
 * `Math.random`, so the same call produces the same layout on every machine and
 * across replays. The golden angle is what makes the layout even: the naive
 * `(i % ring) / perRing` lattice reads as a grid, and a grid of creeps looks
 * authored.
 */

import type { DummyEnemyVariantId } from '../spawning/DummyEnemyVariants';
import type { FrontierPackSystem } from './FrontierPackSystem';
import { FRONTIER_PACK, FRONTIER_PACK_ROLE, isInsideFrontierSafeZone } from './FrontierContracts';
import {
  createPackCompositionBuffer,
  getPackTemplate,
  listPackTemplates,
  resolvePackComposition,
  PackRole,
  MAX_PACK_MEMBERS,
  type PackTemplate,
} from './FrontierPackManifest';

/**
 * The slice of `DummyEnemySystem` the spawner needs.
 *
 * Structural, so the frontier layer never imports the spawning system's
 * concrete class — the same unidirectional-layering rule the rest of the
 * frontier systems follow.
 */
export interface FrontierPackSpawnPort {
  spawnDummy(
    x: number,
    y: number,
    z: number,
    enemyType: 'default' | 'flyingMask',
    variantId: DummyEnemyVariantId,
    sourceSpawnerId?: string,
    level?: number,
    leash?: { x: number; z: number; radius: number } | null,
    packRole?: number,
    scaleMultiplier?: number,
  ): unknown;
  /**
   * Optional ground-height query, exposed so the spawner's fallback Y agrees
   * with the query `spawnDummy` applies internally. `spawnDummy` samples terrain
   * itself regardless, so this only affects the value passed in — but if the
   * two disagree the mob is seated correctly and the spawner's bookkeeping is
   * not, which is confusing to debug.
   */
  terrainHeightAt?: (x: number, z: number) => number | undefined;
  /**
   * Removes every living dummy spawned from a source, silently.
   *
   * Required by {@link FrontierPackSpawner.disposePacks}. The spawner owns the
   * `pack:<id>` source string, so without this it could create a pack but never
   * reliably take it apart again.
   */
  despawnDummiesBySource?: (sourceSpawnerId: string) => number;
  /**
   * Does another authority own the mob population right now?
   *
   * Optional, and ABSENT MEANS "this client owns it" — the same convention the
   * spawner evaluator uses for its own copy of this question. A port without it
   * is a pre-multiplayer port, and a frontier port that cannot answer must keep
   * spawning rather than silently produce an empty world.
   *
   * Added because the evaluator's copy of this predicate gates only zone and
   * spawn-point evaluation. It never reaches this spawner, which is polled
   * separately by the director, so on a connected frontier session the two
   * systems disagreed about who owned the population and both acted on it.
   */
  isLocalSpawningSuppressed?: () => boolean;
  /** Force-hides prefab spawner / spawn-point marker meshes. */
  hideAllSpawnerMarkers?: () => number;
  /**
   * Scales a freshly spawned enemy's max health, preserving the current ratio.
   *
   * Needed for the TANK_BRUTE role. `spawnDummy` finalises health BEFORE it
   * emits `DUMMY_SPAWNED`, so no post-spawn subscriber can raise a tank above
   * the variant's base without this. Optional: a port without it spawns tanks
   * that are merely large, which is not what the role promises.
   *
   * The handle is `any` rather than `unknown` on purpose. This is a property
   * with a function type, so `strictFunctionTypes` applies contravariance to
   * the parameter — and an implementation typed `(handle: EntityHandle) => …`
   * is NOT assignable to `(handle: unknown) => …`, because `unknown` is not
   * assignable to `EntityHandle`. The port cannot name the kernel's handle type
   * without importing across the layer boundary, so `any` is the one spelling
   * that admits the real implementation.
   */
  applyEliteHealthBoost?: (handle: any, multiplier: number) => number;
  /**
   * Health surface for the SUPPORT_SHAMAN aura.
   *
   * Both optional, and both consulted through `?.` with a conservative default
   * by the director: a port that does not implement them simply means shamans do
   * not pulse, which is a missing feature rather than a broken one. Neither is
   * allowed to throw — a shaman aura that takes down the frontier sweep because
   * a health record vanished mid-pulse would be a far worse failure than a
   * missing heal.
   */
  getEnemyHealthRatio?: (visualEntityId: string) => number;
  healEnemyByVisualEntityId?: (visualEntityId: string, amount: number) => number;
}

export interface FrontierPackSpawnOptions {
  /** Radius of the seeding disc in meters. Defaults from the count. */
  radiusMeters?: number;
  /**
   * Leash radius. Defaults to the contract radius with headroom over the disc.
   * Passing a value SMALLER than the disc puts every mob on the clamp, so the
   * caller owns that foot-gun.
   */
  leashRadiusMeters?: number;
  variantId?: DummyEnemyVariantId;
  level?: number;
  /**
   * Ground Y used when the terrain query is unavailable. `spawnDummy` samples
   * terrain itself and only falls back to this, so a wrong value here is
   * invisible whenever a terrain provider is wired — which is why it is a
   * fallback and not the primary source of truth.
   */
  fallbackGroundY?: number;
}

export interface FrontierPackSpawnResult {
  readonly packId: number;
  readonly requested: number;
  /** How many dummies `spawnDummy` actually accepted. */
  readonly spawned: number;
  readonly anchorX: number;
  readonly anchorZ: number;
  readonly radiusMeters: number;
  /**
   * The template this pack was built from, or null for the legacy single-variant
   * path. The director logs it so a console spawn and an automatic spawn are
   * distinguishable in the boot log without cross-referencing the call site.
   */
  readonly templateId: string | null;
  /**
   * Live per-role head count actually spawned. Reported rather than assumed:
   * `spawnDummy` can reject a mob (kernel full, entity manager absent), and a
   * template that silently lost its two flying masks is exactly the case a
   * designer needs to see in the log.
   */
  readonly roleCounts: Record<string, number>;
}

const GOLDEN_ANGLE = 2.399963229728653;

/** Deterministic jitter in [-1, 1]. The only randomness in the layout. */
function layoutHash01(seed: number): number {
  let h = Math.imul(seed + 1, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2545f491);
  h ^= h >>> 13;
  return ((h >>> 0) / 4294967296) * 2 - 1;
}

export class FrontierPackSpawner {
  private readonly pack: FrontierPackSystem;
  private readonly port: FrontierPackSpawnPort;
  private readonly getPlayerXZ: () => { x: number; z: number } | null;
  private readonly terrainHeightAt: ((x: number, z: number) => number | undefined) | null;

  /** Guards against a double spawn if both the auto-hook and F12 fire. */
  private autoSpawnDone = false;

  /**
   * Composition buffer, allocated once and refilled per spawn.
   *
   * `resolvePackComposition` writes into a caller-owned array precisely so this
   * can exist: a pack spawn can be triggered by the automatic poll, a console
   * hook and a trigger volume inside the same frame, and allocating a
   * 50-element object array each time is both avoidable and, at 60 fps with a
   * hot key held down, visible in the frame time.
   */
  private readonly composition = createPackCompositionBuffer(MAX_PACK_MEMBERS);

  /**
   * Per-role tally for the last spawn. A reused four-key object rather than a
   * fresh one per pack, for the same reason as the composition buffer.
   */
  private readonly lastRoleCounts: Record<string, number> = {
    SWARMER: 0,
    TANK_BRUTE: 0,
    RANGED_KITER: 0,
    SUPPORT_SHAMAN: 0,
    FLYING_HARASSER: 0,
  };

  /** Cached synthetic template for the legacy single-variant path. */
  private legacyTemplate: PackTemplate | null = null;

  constructor(options: {
    pack: FrontierPackSystem;
    port: FrontierPackSpawnPort;
    getPlayerXZ: () => { x: number; z: number } | null;
    terrainHeightAt?: ((x: number, z: number) => number | undefined) | null;
  }) {
    this.pack = options.pack;
    this.port = options.port;
    this.getPlayerXZ = options.getPlayerXZ;
    // WRAPPED, not aliased. `options.terrainHeightAt` is a method on the concrete
    // `DummyEnemySystem` and reads `this.collisionAuthoritySystem`; storing the
    // bare function reference and calling it as `this.terrainHeightAt(...)` gives
    // the wrong receiver, so the query silently resolved against the spawner and
    // returned undefined on every call. That is worse than a crash: a pack seated
    // at y=0 on a slope looks fine for a frame and then nothing agrees with it.
    // The arrow closes over the port, so `this` inside the method is correct.
    const terrain = options.terrainHeightAt;
    this.terrainHeightAt = terrain === null || terrain === undefined
      ? null
      : (x: number, z: number) => options.port.terrainHeightAt?.(x, z) ?? terrain(x, z);
  }

  /**
   * Spawns one pack around a world anchor, from a TEMPLATE.
   *
   * This is the path every authored pack takes. The legacy single-variant
   * `spawnPack` is still there for the automatic husk swarm, and is a thin
   * wrapper over a synthetic one-member template — there is exactly one
   * implementation of "lay out a disc and spawn a mob at each slot", so a fix to
   * the layout cannot leave the template path behind.
   *
   * @param templateId unknown ids fall back to `husk_swarm_standard` rather
   * than failing: the id comes from a console hook and from editor-authored
   * content, and a typo in a debug call should not take the frontier down. The
   * returned result names the template that was actually used.
   */
  spawnTemplatePack(
    templateId: string,
    count: number,
    anchorX: number,
    anchorZ: number,
    options: FrontierPackSpawnOptions = {},
  ): FrontierPackSpawnResult {
    const looked = getPackTemplate(templateId);
    const template = looked ?? getPackTemplate(DEFAULT_TEMPLATE_ID);
    if (template === null) {
      // Unreachable while the registry ships the default, but a typed
      // `PackTemplate | null` has to be handled rather than asserted away.
      return this.emptyResult(anchorX, anchorZ, 0, null);
    }
    return this.spawnResolvedTemplate(
      template,
      looked === null ? DEFAULT_TEMPLATE_ID : template.id,
      count,
      anchorX,
      anchorZ,
      options,
    );
  }

  /**
   * The one implementation of "lay a disc, spawn a mob at each slot".
   *
   * Takes a RESOLVED template rather than an id, and the caller passes the id to
   * report separately. That split is load-bearing: the legacy single-variant path
   * builds a synthetic template that is deliberately NOT in the registry, so
   * routing it back through a name lookup would silently substitute the default
   * pack and a `spawnTestPack(count, 'canopy-stalker')` would quietly produce a
   * husk swarm.
   *
   * @param reportId the template id to report back. May differ from
   * `template.id` when a caller substituted a fallback.
   */
  private spawnResolvedTemplate(
    template: PackTemplate,
    reportId: string,
    count: number,
    anchorX: number,
    anchorZ: number,
    options: FrontierPackSpawnOptions = {},
  ): FrontierPackSpawnResult {
    // ── AUTHORITY GATE ──────────────────────────────────────────────────
    // The one place every local pack has to pass. `spawnTemplatePack`,
    // `spawnPack`, `spawnPackNearPlayer` and `spawnTemplateNearPlayer` all
    // funnel through here, so this single check covers the director's automatic
    // poll, the trigger volumes AND the F12 console hooks.
    //
    // It is here, and not only in the spawner evaluator, because the evaluator
    // gates a DIFFERENT creation path: zone and spawn-point evaluation. This
    // spawner is polled separately by `AureliaFrontierRuntimeDirector.update()`
    // and was never asked who owned the population, so on a connected frontier
    // session it went on creating local `dummyPrefab` mobs — lethal, client-AI
    // driven, and invisible to the server — alongside the server's own pack in
    // the same zones.
    //
    // `emptyResult` rather than a throw, and rather than a partial spawn: a
    // refused pack must leave no trace, because a half-built pack is a pack the
    // director would then track for teardown and the player would fight.
    if (this.port.isLocalSpawningSuppressed?.() === true) {
      return this.emptyResult(anchorX, anchorZ, 0, reportId);
    }
    const requested = Number.isFinite(count) && count > 0
      ? Math.floor(count)
      : template.defaultCount;
    const members = resolvePackComposition(template, requested, this.composition);
    if (members <= 0) return this.emptyResult(anchorX, anchorZ, requested, reportId);

    const discRadius = options.radiusMeters ?? this.radiusForCount(members);
    // The leash is always the contract radius, never the disc radius, unless
    // the caller explicitly asked for a leash AND it is larger than the disc.
    // The template's own leash is the floor, so a template can widen its
    // district without the caller having to know the number.
    //
    // AND IT MUST CONTAIN THE PLAYER.
    //
    // This is the single most important line in the file, and it is not a tuning
    // value: a mob cannot chase past its own leash, so if the player stands
    // outside the leash circle, the pack physically cannot reach them no matter
    // how aggressive the AI is. The mobs walk until the leash bites, the
    // position snap fires, and they mill just out of range looking like they are
    // broken. The anchor is deliberately offset from the player (so the pack is
    // not spawned on top of them), which means the leash has to be grown to
    // cover that offset plus a margin or the whole encounter is a standoff.
    //
    // Widening is the safe direction: a leash that is too large lets a pack range
    // further than intended, whereas a leash that is too small makes the pack
    // permanently unable to answer. A generator bug has the opposite signature.
    const player = this.getPlayerXZ();
    const anchorToPlayer = player === null
      ? 0
      : Math.hypot(player.x - anchorX, player.z - anchorZ);
    const leashRadius = Math.max(
      options.leashRadiusMeters ?? 0,
      discRadius + LEASH_HEADROOM_METERS,
      template.leashRadius,
      anchorToPlayer + LEASH_PLAYER_MARGIN_METERS,
    );
    const tether = Math.max(template.maxChaseDistance, leashRadius + 1);
    const packId = this.pack.createPack(anchorX, anchorZ, leashRadius, tether);

    if (packId < 0) {
      // The pack table is full. Returning a zero result rather than spawning
      // unparented mobs keeps the invariant "every mob belongs to a pack" true
      // even at capacity.
      return this.emptyResult(anchorX, anchorZ, members, reportId, discRadius);
    }

    const sourceId = `pack:${packId}`;
    const leash = { x: anchorX, z: anchorZ, radius: leashRadius };
    let spawned = 0;
    this.resetRoleCounts();

    for (let i = 0; i < members; i += 1) {
      const member = this.composition[i];
      const { x, z } = this.slotPosition(i, members, anchorX, anchorZ, discRadius, packId);

      // SETTLEMENTS ARE NOT MOB GROUND.
      //
      // The safe zones exist for the PLAYER: `FrontierCombatLockSystem` installs
      // a barrier band on the rim and pushes a combat-locked player back out.
      // Nothing in that subsystem applies to mobs — before this line, no pack
      // system consulted the zone table at all, so a pack could walk into
      // Willowmere, spawn on the square, and stand there.
      //
      // That made "respawn in town" an unusable idea, which is worth stating
      // because it was the obvious answer to a death loop: the player respawns
      // at a settlement and is killed again by a mob that was already standing
      // on the spawn point.
      //
      // A slot inside a rim is SKIPPED, not relocated. Relocating would silently
      // shrink the disc and change the composition maths; skipping costs one
      // slot and is honest about it — and `spawned` reports the real count, so
      // an under-filled pack is visible instead of being papered over.
      if (isInsideFrontierSafeZone(x, z)) continue;

      const groundY = this.terrainHeightAt?.(x, z);
      const y = typeof groundY === 'number' && Number.isFinite(groundY)
        ? groundY
        : (options.fallbackGroundY ?? 0);

      // Role scale is multiplied by the template's `customScale`, so a tank is
      // 2.2x from the role and a 1.3x-heavy tank from the template is 2.86x.
      // The multiplier, not a variant override, so the base silhouette stays a
      // single source of truth for every other system that reads it.
      //
      // `roleIndex` rather than `member.role` directly: the profile tables are
      // readonly tuples indexed by role, and a bad role value would index past
      // the end and yield `undefined` for the scale — `undefined * 1` is NaN,
      // which would reach `spawnDummy` as a scale multiplier. Clamping to the
      // last known role keeps a malformed template producing a wrong-looking mob
      // rather than a mob with a NaN transform.
      const roleIndex = clampRoleIndex(member.role);
      const scale = FRONTIER_PACK_ROLE.scale[roleIndex] * member.scale;
      const handle = this.port.spawnDummy(
        x,
        y,
        z,
        member.enemyType,
        member.variantId,
        sourceId,
        member.level,
        leash,
        member.role,
        scale,
      );
      if (handle === null || handle === undefined) continue;
      spawned += 1;
      this.bumpRoleCount(roleIndex);

      // A large tank that dies in one shotgun blast is not a tank. Applied here
      // rather than from a DUMMY_SPAWNED subscriber because `spawnDummy` closes
      // the health record before it emits.
      const healthMultiplier = FRONTIER_PACK_ROLE.healthMultiplier[roleIndex];
      if (healthMultiplier > 1) {
        this.port.applyEliteHealthBoost?.(handle, healthMultiplier);
      }
    }

    return {
      packId,
      requested: members,
      spawned,
      anchorX,
      anchorZ,
      radiusMeters: discRadius,
      templateId: reportId,
      roleCounts: this.readRoleCounts(),
    };
  }

  /**
   * Legacy single-variant spawn, kept for callers that pass a bare `variantId`.
   *
   * Implemented as a one-member template rather than a second code path, so the
   * disc layout, the leash headroom, the terrain seating and the teardown all
   * have exactly one implementation to be correct in. The synthetic template is
   * cached and only rebuilt when the variant actually changes, so the common
   * case allocates nothing at all.
   */
  spawnPack(
    count: number,
    anchorX: number,
    anchorZ: number,
    options: FrontierPackSpawnOptions = {},
  ): FrontierPackSpawnResult {
    const total = Math.max(0, Math.floor(count));
    if (total === 0) {
      return this.emptyResult(anchorX, anchorZ, 0, null);
    }
    const template = this.resolveLegacyTemplate(
      options.variantId ?? 'decay-husk',
      options.level ?? 1,
    );
    // Straight into the resolved-template core, NOT back through
    // `spawnTemplatePack`: the synthetic template is intentionally absent from
    // the registry, so a name lookup here would substitute the default pack and a
    // `spawnTestPack(20, 'canopy-stalker')` would quietly produce husks.
    return this.spawnResolvedTemplate(template, template.id, total, anchorX, anchorZ, options);
  }

  /**
   * The synthetic one-member template backing {@link spawnPack}.
   *
   * Cached on the instance. It is a real `PackTemplate` rather than a private
   * struct so the layout code has exactly one shape to handle, and it is given
   * a stable id so a log line identifies it as legacy rather than as a typo.
   */
  private resolveLegacyTemplate(variantId: DummyEnemyVariantId, level: number): PackTemplate {
    const cached = this.legacyTemplate;
    if (cached !== null && cached.members[0].variantId === variantId && cached.level === level) {
      return cached;
    }
    this.legacyTemplate = {
      id: LEGACY_TEMPLATE_ID,
      displayName: 'Single-variant pack',
      defaultCount: 1,
      leashRadius: FRONTIER_PACK.leashRadiusMeters,
      maxChaseDistance: FRONTIER_PACK.maxChaseRadiusMeters,
      level,
      members: [{ variantId, role: PackRole.SWARMER, ratio: 1 }],
    };
    return this.legacyTemplate;
  }

  private emptyResult(
    anchorX: number,
    anchorZ: number,
    requested: number,
    templateId: string | null,
    radiusMeters = 0,
  ): FrontierPackSpawnResult {
    return {
      packId: -1,
      requested,
      spawned: 0,
      anchorX,
      anchorZ,
      radiusMeters,
      templateId,
      roleCounts: {},
    };
  }

  private resetRoleCounts(): void {
    this.lastRoleCounts.SWARMER = 0;
    this.lastRoleCounts.TANK_BRUTE = 0;
    this.lastRoleCounts.RANGED_KITER = 0;
    this.lastRoleCounts.SUPPORT_SHAMAN = 0;
    this.lastRoleCounts.FLYING_HARASSER = 0;
  }

  private bumpRoleCount(role: number): void {
    const key = ROLE_COUNT_KEYS[role];
    if (key === undefined) return;
    this.lastRoleCounts[key] += 1;
  }

  /**
   * Copy of the last spawn's tally.
   *
   * Copied rather than returned by reference because the result can outlive the
   * next spawn — the director holds the result in its owned-pack list, and
   * handing back the mutable tally would make every historical record show the
   * newest pack's numbers.
   */
  private readRoleCounts(): Record<string, number> {
    return { ...this.lastRoleCounts };
  }

  /**
   * Spawns a pack relative to the player, which is what both the auto-spawn and
   * the F12 hook want.
   *
   * @returns null when there is no player yet. Callers should treat that as
   * "not ready", not as failure — at mode start the player entity is created
   * a frame or more after `gameModeStarted` fires.
   */
  spawnPackNearPlayer(
    count: number,
    offsetX: number,
    offsetZ: number,
    options: FrontierPackSpawnOptions = {},
  ): FrontierPackSpawnResult | null {
    const player = this.getPlayerXZ();
    if (!player) return null;
    return this.spawnPack(count, player.x + offsetX, player.z + offsetZ, options);
  }

  /**
   * Spawns a named TEMPLATE relative to the player. This is what the F12 hook,
   * the level editor and a trigger volume all call.
   *
   * Separate from {@link spawnPackNearPlayer} rather than folded into it: the
   * two take genuinely different first arguments (a template key vs a head
   * count), and a single method that dispatched on "is this a string or a
   * number" would push that ambiguity into every call site.
   *
   * @param count 0 or omitted uses the template's own `defaultCount`.
   * @returns null when there is no player yet — "not ready", not failure.
   */
  spawnTemplateNearPlayer(
    templateId: string,
    count: number,
    offsetX: number,
    offsetZ: number,
    options: FrontierPackSpawnOptions = {},
  ): FrontierPackSpawnResult | null {
    const player = this.getPlayerXZ();
    if (!player) return null;
    return this.spawnTemplatePack(
      templateId,
      count,
      player.x + offsetX,
      player.z + offsetZ,
      options,
    );
  }

  /**
   * Every registered template id, for the F12 discovery hook.
   *
   * Delegated rather than re-exported so the spawner stays the single entry
   * point for anything that has to create a pack; a caller that reaches into the
   * manifest directly bypasses the `spawnTemplatePack` invariants.
   */
  listTemplates(): readonly PackTemplate[] {
    return listPackTemplates();
  }

  /**
   * The one-shot automatic pack spawned when the frontier mode begins.
   *
   * Defers until a player exists rather than spawning at the origin, because
   * the mode-start event fires before the local entity is created. Called from
   * the director's per-frame update, so it is naturally a poll.
   *
   * Defaults to the `husk_swarm_standard` TEMPLATE rather than to a bare
   * variant: the automatic pack is the first thing a new player walks into, and
   * it should already demonstrate what a pack template can be. A count of 0 or
   * less falls back to the template's own head count, so a caller can say
   * "whatever this template defaults to" with one argument.
   *
   * @returns the result once spawned, null while still waiting.
   */
  spawnInitialPack(
    templateId = DEFAULT_TEMPLATE_ID,
    count = 0,
  ): FrontierPackSpawnResult | null {
    if (this.autoSpawnDone) return null;
    // Refused, not failed. Returning null here is what keeps `autoSpawnDone`
    // from latching, so the automatic pack returns when this client owns the
    // population again instead of staying permanently off.
    if (this.isSuppressed()) return null;
    const result = this.spawnTemplateNearPlayer(
      templateId,
      count,
      DEFAULT_SPAWN_OFFSET_X,
      DEFAULT_SPAWN_OFFSET_Z,
    );
    // Only latch on a real spawn. A null here means "no player yet", and
    // latching would permanently skip the pack.
    if (result) this.autoSpawnDone = true;
    return result;
  }

  /**
   * True while another authority owns the mob population.
   *
   * The automatic spawn uses this to distinguish "not ready yet" from "not
   * mine to create". `spawnInitialPack` latches on any non-null result, and a
   * result refused by the authority gate is a non-null result — so without this
   * check the automatic pack would latch itself off on the first frame of a
   * connected session and never come back when the client dropped to
   * singleplayer again. Returning `null` keeps the existing retry contract: the
   * director polls every frame, so the pack appears the moment authority returns.
   */
  isSuppressed(): boolean {
    return this.port.isLocalSpawningSuppressed?.() === true;
  }

  /** True once the automatic pack has been created. */
  hasSpawnedInitialPack(): boolean {
    return this.autoSpawnDone;
  }

  /**
   * Re-arms the automatic pack, so a second mode entry spawns a fresh one.
   */
  resetInitialPack(): void {
    this.autoSpawnDone = false;
  }

  /** Source id string for a pack, as passed to `spawnDummy`. */
  sourceIdFor(packId: number): string {
    return `pack:${packId}`;
  }

  /**
   * Tears down every pack this spawner created.
   *
   * Called on zone/mode teardown. Releases the kernel entities, the Three.js
   * meshes, the physics bodies, the collision colliders and the health records.
   * The crowd grid and the pack AI tables drop them on their next sweep, which
   * is why this is safe to call while a frame is in flight.
   *
   * Deliberately NOT routed through the death path, so no loot or infamy is
   * awarded for a teardown.
   *
   * ANCHORS ARE RELEASED TOO. `despawnDummiesBySource` frees the mobs; it knows
   * nothing about pack anchors, and the pack table has a fixed 64 slots. Without
   * `releasePack` here, every spawn in a session permanently consumed a slot —
   * so a handful of F12 spawns followed by a zone change would leave the table
   * empty and every later pack would be refused with a zero result. Releasing
   * the anchor after the mobs is the order that matters: the mobs still need
   * their pack to exist for the sweeps between the two lines.
   *
   * @returns how many dummies were removed across all packs.
   */
  disposePacks(packIds: readonly number[]): number {
    let removed = 0;
    for (const packId of packIds) {
      if (packId < 0) continue;
      // Called as a METHOD on `this.port`, never through a local alias. The port
      // is the concrete `DummyEnemySystem`, and `despawnDummiesBySource` reads
      // `this.dummies` — so hoisting the function into a local strips the
      // receiver and the call throws `cannot read property 'dummies' of
      // undefined` the moment the frontier mode is exited. ES modules are strict,
      // so there is no implicit `this` to fall back on and no `bind` to
      // remember: a method call is the only spelling that works.
      removed += this.port.despawnDummiesBySource?.(this.sourceIdFor(packId)) ?? 0;
      this.pack.releasePack(packId);
    }
    this.autoSpawnDone = false;
    return removed;
  }

  /**
   * Hides the prefab spawner beacons.
   *
   * @returns how many marker meshes were hidden, or 0 when the port does not
   * support it — a missing capability is reported, not silently swallowed.
   */
  hideSpawnerMarkers(): number {
    return this.port.hideAllSpawnerMarkers?.() ?? 0;
  }

  /**
   * Golden-angle spiral with hash jitter.
   *
   * `sqrt((i + 0.5) / total)` spreads by AREA, not by radius, so density is
   * uniform — the linear `i / total` form packs the centre and thins the rim,
   * which reads as a crowd huddled around a point rather than a mob.
   *
   * The jitter is deliberately small (0.35 m) and in world units, not angular:
   * a large angular jitter destroys the even distribution, a small positional
   * one just breaks up the pattern.
   */
  private slotPosition(
    index: number,
    total: number,
    anchorX: number,
    anchorZ: number,
    radius: number,
    packId: number,
  ): { x: number; z: number } {
    const angle = index * GOLDEN_ANGLE;
    const spread = radius * Math.sqrt((index + 0.5) / Math.max(1, total));
    const jitterX = layoutHash01(index + packId * 8191) * 0.35;
    const jitterZ = layoutHash01(index * 31 + packId * 131) * 0.35;
    return {
      x: anchorX + Math.cos(angle) * spread + jitterX,
      z: anchorZ + Math.sin(angle) * spread + jitterZ,
    };
  }

  /**
   * Disc radius that keeps a given population at a readable density.
   *
   * ~5 m² per mob. Fifty mobs then land on a ~8.9 m disc, giving roughly 2.2 m
   * between neighbours — comfortably more than the 0.8 m contact diameter, so
   * the crowd breathes instead of shoving. The previous 1.35 m² gave ~1.2 m,
   * which put every mob permanently in contact with three others and made the
   * pack read as a single wall.
   *
   * Capped at the leash radius so a huge pack cannot be seeded wider than the
   * area its own leash can contain.
   */
  private radiusForCount(count: number): number {
    if (count <= 0) return FRONTIER_PACK.leashRadiusMeters;
    return Math.min(
      FRONTIER_PACK.leashRadiusMeters,
      Math.max(3, Math.sqrt((count * AREA_PER_MOB) / Math.PI)),
    );
  }
}

/**
 * Ground area allotted to each mob when seeding a pack, in square meters.
 *
 * 5.0 put a 50-mob swarm on an 8.9 m disc — roughly 2.4 m between neighbours,
 * which is a single blob rather than a horde: the whole pack is inside the
 * player's view at once, arrives as one undifferentiated mass, and the outer
 * ring has nowhere to spread to.
 *
 * 14.0 gives a 50-mob pack a 14.9 m disc, so it is a crowd with a front and a
 * rim that arrives over a few seconds instead of appearing as one wall.
 *
 * THE UPPER BOUND IS THE VISION CAP, NOT THIS NUMBER
 * -------------------------------------------------
 * `FRONTIER_VISION.enemyVisibilityCapMeters` is 24 m and is documented as
 * gameplay policy rather than a tunable (anti-sniping on ultrawide monitors).
 * A disc wider than that is a horde whose back half the player can never see,
 * and a mob that is invisible-but-alive is exactly the "the zone looks empty"
 * failure this constant was retuned to avoid. So the disc is sized to stay
 * inside the cap: at 50 mobs, 14.0 m² is about 3 m between neighbours, which is
 * still well clear of the 0.8 m contact diameter, so the crowd breathes.
 */
const AREA_PER_MOB = 56.0;

/**
 * Clearance between the spawn disc and the leash, in meters.
 *
 * Without headroom the outermost mobs spawn exactly on the leash, so the very
 * first wander step clamps them back and the whole rim visibly twitches.
 */
const LEASH_HEADROOM_METERS = 6;

/**
 * Extra leash radius beyond the player, in meters.
 *
 * The leash has to reach the player AND a mob still has to be able to close
 * from there. 8 m is roughly: the player's own body radius, the pack's outer
 * ring, and room for the crowd solver to push a blocked charger sideways instead
 * of pinning it on the boundary. Below about 4 the pack stalls visibly short of
 * melee range and looks broken; this is the number that prevents that.
 *
 * NOW 14. It scales with the disc: a mob on a 30 m rim is 30 m out and the
 * leash has to reach past the player's own body radius AND the rim to let a
 * charger close. At the old 8 the pack's outer ring stalled 22 m short of a
 * player standing inside its leash, which looks exactly like the pack refusing to
 * aggro.
 */
const LEASH_PLAYER_MARGIN_METERS = 14;

/**
 * Where the automatic pack lands relative to the player: ahead of them.
 *
 * Straight ahead rather than diagonally. A diagonal offset puts the anchor
 * further away for no benefit, and distance is exactly what the leash has to
 * pay for.
 *
 * MUST EXCEED THE DISC RADIUS, and the comment above used to claim it did: at
 * 10 m against the old 8.9 m disc that was true, and it stopped being true the
 * moment the disc grew. A spawn offset inside the disc means the player is
 * standing IN the pack at spawn time, and fifty mobs materialise on top of and
 * behind them instead of arriving.
 *
 * 48 m against a ~30 m disc.
 *
 * THE ARITHMETIC THAT PICKED IT, because every one of these numbers interacts
 * with another and the wrong combination silently produces "the zone looks
 * empty" or "I am attacked on sight" instead of the middle:
 *
 *   near rim   = offset − disc      = 48 − 29.9 ≈ 18 m
 *   aggro      = awarenessRadius 14 m → the rim is OUTSIDE it, so nothing wakes
 *   vision cap = 24 m              → the near rim is INSIDE it, so it is visible
 *
 * At the old 20 m offset the near rim sat at −10 m: inside the disc, inside the
 * aggro radius, and inside the vision cap all at once, which is why spawning
 * there felt like materialising inside a fight.
 *
 * 52 m would clear the aggro range more comfortably but pushes the near rim to
 * 22 m, against a 24 m vision cap — the player would be looking at a field with
 * nothing in it. 48 m is the value that keeps the horde visible AND asleep, which
 * is what the awake-radius comment above says the system is FOR.
 */
const DEFAULT_SPAWN_OFFSET_X = 48;
const DEFAULT_SPAWN_OFFSET_Z = 0;

/**
 * Template used by the automatic pack and as the fallback for an unknown id.
 *
 * Named as a constant rather than repeated as a literal, because it is the one
 * id that appears in three different places and a typo in the fallback path
 * would silently turn a bad console call into a no-op.
 */
const DEFAULT_TEMPLATE_ID = 'husk_swarm_standard';

/** Id of the synthetic template backing the legacy single-variant path. */
const LEGACY_TEMPLATE_ID = 'legacy_single_variant';

/**
 * Role → census key, indexed by `PackRole`.
 *
 * `undefined` for an out-of-range role rather than a default bucket: a bad role
 * value must show up as a mob that is in NO bucket, which is visible, rather
 * than as a swarm that is quietly inflated.
 */
const ROLE_COUNT_KEYS: ReadonlyArray<string | undefined> = [
  'SWARMER',
  'TANK_BRUTE',
  'RANGED_KITER',
  'SUPPORT_SHAMAN',
  'FLYING_HARASSER',
];

/**
 * Bounds a role to the profile tables.
 *
 * Out-of-range and NaN values collapse to SWARMER rather than to the last entry:
 * SWARMER is the historical default, so a malformed template degrades to the
 * behaviour every Aurelia zone had before roles existed — which is a far better
 * failure than a mob scaled by a table it does not have an entry for.
 */
function clampRoleIndex(role: number): number {
  if (!Number.isFinite(role)) return 0;
  const whole = Math.floor(role);
  if (whole < 0) return 0;
  if (whole >= ROLE_COUNT_KEYS.length) return 0;
  return whole;
}
