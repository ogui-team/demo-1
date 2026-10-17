import { Entity, Vector3 } from '@engine/1-kernel/core/public-api';
import { ObjectPool, type IPoolable } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
// The single source of truth for gravity, shared with the server copy on
// purpose: a projectile that arcs at a different rate than the world falls is
// the kind of divergence nobody finds by playing. Resolved through the
// `@engine/*` alias rather than a four-level relative path, because `src/` is
// covered by the bare alias in tsconfig and a `../../../../` specifier is one
// directory move away from breaking.
import { PHYSICS_CONSTANTS } from '@engine/PhysicsConstants';
import { triggerExplosionShockwave } from '@engine/2-systems/render/ShockwaveRegistry';
// Via the `@engine/*` alias for the same reason as PHYSICS_CONSTANTS above: a
// four-level relative path out of `systems/combat/` is one move away from breaking.
import { InputBuffer } from '@engine/2-systems/gameplay/systems/feel/InputBuffer';
type GameplayCommandTransport = any;
import { gameBus } from '@engine/1-kernel/core/public-api';
import { WEAPON_PRESETS, resolveCombatWeaponKey, type FireMode, type WeaponDefinition } from './WeaponContracts';
import {
  computeEffectiveWeaponStats,
  createEffectiveWeaponStats,
  DEFAULT_WEAPON_DURABILITY,
  MAX_ENHANCEMENT_LEVEL,
  type EffectiveWeaponStats,
  type WeaponStatModifier,
} from './WeaponStatCalculator';

type DamageType = 'bullet' | 'explosion' | 'melee' | 'fire' | 'poison' | 'fall' | 'generic';

interface PhysicsBodyAdapter {
  position: Vector3;
  velocity?: Vector3;
  gravityScale?: number;
  isStatic?: boolean;
}

interface PhysicsSystemAdapter {
  getBody(id: string): PhysicsBodyAdapter | undefined;
  overlapSphere(position: Vector3, radius: number, layers: string[]): string[];
  raycastFirst(origin: Vector3, direction: Vector3, options: { maxDistance: number; layerMask?: string[]; ignore?: string[] }): { entityId: string; point: Vector3 } | null;
  addBody(id: string, config: { shape: 'aabb' | 'sphere'; halfExtents?: Vector3; radius?: number; layer?: string; isStatic?: boolean; isTrigger?: boolean; isSensor?: boolean }): void;
  removeBody(id: string): void;
}

interface HealthSystemAdapter {
  applyDamage(targetId: string, opts: { amount: number; type?: DamageType; sourceId?: string }): number;
}

interface EntityWithRenderAdapter {
  id: string;
  addComponent(component: { name: string; data: unknown }): void;
}

interface EntityManagerAdapter {
  createEntity(entityType: string, config: { position: Vector3; rotation: Vector3 }): EntityWithRenderAdapter;
  getEntity(entityId: string): { setPosition(position: Vector3): void } | undefined;
  destroyEntity(entity: string | { id: string }): void;
}

interface PrefabSpawnerAdapter {
  create(prefabName: string, position: Vector3): { id: string };
}

interface WeaponStateStoreAdapter {
  set(path: string, value: unknown): void;
}

export type PlayerRef = string | Entity | { id: string };

export interface WeaponFireContext {
  origin: Vector3;
  direction: Vector3;
  layerMask?: string[];
}

/**
 * ONE PHYSICAL WEAPON IN A PLAYER'S INVENTORY.
 *
 * The key change is the split of the two identities that used to be conflated
 * into `weaponId`:
 *
 *  - `instanceId` is the inventory identity. It keys `weapons`, so a player can
 *    own two rifles that were smithed to different plus levels. The map was
 *    previously keyed by the definition id, which made that impossible.
 *  - `itemDefId` is the `WEAPON_PRESETS` key. It is SHARED by every copy of the
 *    weapon and is what the HUD, the presentation system and the network
 *    protocol still speak, because none of them have a reason to care which
 *    copy it is.
 *
 * `stats` is the resolved block from `WeaponStatCalculator`. It is owned by
 * this object and rewritten IN PLACE, never reallocated, so the frame tick
 * reads `state.stats.damage` without allocating.
 */
export interface WeaponInventoryState {
  /** Inventory identity; the key of `PlayerWeaponState.weapons`. */
  instanceId: string;
  /** Shared definition key. Two copies of a pistol share this. */
  itemDefId: string;
  /** Resolved effective stats. Mutated in place by `recomputeStats`. */
  readonly stats: EffectiveWeaponStats;
  /** 0..MAX_ENHANCEMENT_LEVEL. Written only by the smith. */
  enhancementLevel: number;
  isCorrupted: boolean;
  /** Durability ceiling before corruption penalties. Worn down over time. */
  baseDurability: number;
  currentDurability: number;
  currentAmmo: number;
  reserveAmmo: number;
  fireCooldown: number;
  isReloading: boolean;
  reloadTimer: number;
  burstRemaining: number;
  burstTimer: number;
  equippedAt: number;
}

interface PlayerWeaponState {
  /** Instance identity of the held weapon; null when nothing is equipped. */
  equippedInstanceId: string | null;
  /** Keyed by `instanceId`. */
  weapons: Map<string, WeaponInventoryState>;
  /**
   * The trigger is DOWN right now.
   *
   * Latched here rather than read from the DOM every frame: the input layer
   * pushes edges, this system reads the level. Two booleans on the state object
   * that already exists, so full-auto costs two bytes per player and no
   * allocation on the tick.
   *
   * The invariant that matters: this is ONLY ever true while the input layer
   * believes the button is down. Every path that can take focus away from the
   * game — window blur, tab hide, a context switch — has to clear it, or the
   * player alt-tabs mid-burst and comes back to a weapon firing on its own.
   */
  triggerHeld: boolean;
  /**
   * A `semi` weapon has already fired on the CURRENT press.
   *
   * Distinct from `triggerHeld` because a pistol is held down continuously
   * between shots, and only this flag is what turns "held" into "may fire
   * again". It clears on release, which is the entire re-arming mechanism.
   *
   * A second `pointerdown` for one physical press — some browsers emit one for
   * a right-to-left drag, the router can deliver a synthetic retry — is
   * swallowed by this flag rather than producing a free extra round.
   */
  triggerConsumed: boolean;
  /**
   * Seconds the CURRENT press has been drawing a charge weapon, or 0 when no
   * draw is in progress.
   *
   * Only a weapon whose definition carries `charge` (the longbow) uses it: the
   * press starts a draw instead of a shot, and the release looses the arrow.
   * Kept on the player rather than the weapon because it belongs to the PRESS —
   * swapping weapons mid-draw cancels it, which is what a draw that survives a
   * weapon swap would get wrong.
   */
  chargeTime: number;
}

// A buffered fire press is one that arrived while the weapon was still on
// cooldown, tagged with the weapon it was meant for.
//
// Deliberately NOT buffered for the other three reasons `fire()` can refuse: a
// reload is a long, visible commitment the player can see coming; an empty
// magazine is a resource problem, not a timing one; and the semi-auto gate means
// the player has not actually pressed again yet. Only the cooldown is invisible
// and momentary, which is exactly the case that reads as "the game ignored me".

/** Emitted when a smith roll changed an item's plus level or corruption. */
export interface EnhancementEvent {
  playerId: string;
  instanceId: string;
  itemDefId: string;
  enhancementLevel: number;
  isCorrupted: boolean;
  maxDurability: number;
}

interface ActiveProjectile extends IPoolable {
  id: string;
  ownerId: string;
  weaponId: string;
  position: Vector3;
  direction: Vector3;
  speed: number;
  /**
   * Downward acceleration in units/s²: the preset's `projectile.gravityScale`
   * times world gravity. Per projectile, not a constant — the staff and the
   * flare gun are authored at 0.02 and 0.1 and must not arc like a grenade.
   */
  gravityAcceleration: number;
  /**
   * Vertical velocity, integrated in `update()`. Deliberately NOT read back from
   * the physics body: `update()` overwrites that body's position every frame, so
   * the body is a trigger, not the authority on where the projectile is.
   */
  verticalVelocity: number;
  /**
   * The radius within which the projectile DETONATES — its own body, taken from
   * `projectile.radius`.
   *
   * NOT the same thing as `splashRadius`, and keeping them separate is the whole
   * point of the field. They used to be one value, which meant a grenade
   * launcher authored with a 4.5 m splash never travelled closer than 4.5 m to
   * anything before it exploded: it detonated in open air, at almost full
   * damage, and the arc it was supposed to have was cut short every time.
   */
  impactRadius: number;
  damage: number;
  damageType: DamageType;
  splashRadius: number;
  splashDamage: number;
  lifetime: number;
  age: number;
  visualEntityId: string | null;
}

export interface FireEvent {
  shooterId: string;
  weaponId: string;
  origin: Vector3;
  direction: Vector3;
}

export interface HitEvent {
  shooterId: string;
  weaponId: string;
  targetId: string;
  point: Vector3;
  damage: number;
}

export interface MissEvent {
  shooterId: string;
  weaponId: string;
  origin: Vector3;
  direction: Vector3;
}

export interface ReloadEvent {
  playerId: string;
  weaponId: string;
}

export interface EquipEvent {
  playerId: string;
  weaponId: string;
}

export interface AmmoChangeEvent {
  entityId: string;
  weaponId: string;
  current: number;
  reserve: number;
}

export interface WeaponDiagnostics {
  timestamp: number;
  registeredWeapons: number;
  trackedPlayers: number;
  equippedPlayers: number;
  reloadingWeapons: number;
  coolingWeapons: number;
  burstingWeapons: number;
  activeProjectiles: number;
  players: Array<{
    playerId: string;
    /** Definition key of the held weapon, for existing consumers. */
    equippedWeaponId: string | null;
    /** Inventory identity of the held weapon. */
    equippedInstanceId: string | null;
    weaponCount: number;
    reloading: boolean;
    coolingDown: boolean;
    bursting: boolean;
    /**
     * Latched input, not weapon state. On the player because a stuck trigger is
     * the one fire bug that looks exactly like a working weapon: every other
     * field here is derived from the bag, and none of them can tell a player
     * who is holding the button from one who is not.
     */
    triggerHeld: boolean;
  }>;
}

export type FireCallback = (event: FireEvent) => void;
export type HitCallback = (event: HitEvent) => void;
export type MissCallback = (event: MissEvent) => void;
export type ReloadCallback = (event: ReloadEvent) => void;
export type EquipCallback = (event: EquipEvent) => void;
export type AmmoChangeCallback = (event: AmmoChangeEvent) => void;
export type EnhancementCallback = (event: EnhancementEvent) => void;
export type AnimationEventSink = (playerId: string, weaponId: string, clip: string) => void;
export type HitscanResolver = (playerId: string, weaponId: string, origin: Vector3, direction: Vector3, range: number, layerMask?: string[]) => {
  entityId: string;
  point: Vector3;
} | null;
export type FireContextResolver = (playerId: string, weaponId: string) => WeaponFireContext | null;

interface FireExecutionOptions {
  consumeAmmo: boolean;
  setCooldown: boolean;
  queueBurst: boolean;
  emitNetwork: boolean;
}

function toPlayerId(player: PlayerRef): string {
  if (typeof player === 'string') return player;
  if (player instanceof Entity) return player.id;
  return player.id;
}

function v3len(v: Vector3): number {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

function v3scale(v: Vector3, scalar: number): Vector3 {
  return { x: v.x * scalar, y: v.y * scalar, z: v.z * scalar };
}

function v3norm(v: Vector3): Vector3 {
  const length = v3len(v);
  if (length === 0) return { x: 0, y: 0, z: -1 };
  return v3scale(v, 1 / length);
}

function v3dist(a: Vector3, b: Vector3): number {
  return v3len({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
}

function assignVector(target: Vector3, source: Vector3): void {
  target.x = source.x;
  target.y = source.y;
  target.z = source.z;
}

function createPooledProjectile(): ActiveProjectile {
  return {
    isActive: false,
    id: '',
    ownerId: '',
    weaponId: '',
    position: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 0, z: -1 },
    speed: 0,
    gravityAcceleration: 0,
    verticalVelocity: 0,
    impactRadius: 0,
    damage: 0,
    damageType: 'bullet',
    splashRadius: 0,
    splashDamage: 0,
    lifetime: 0,
    age: 0,
    visualEntityId: null,
    reset() {
      this.id = '';
      this.ownerId = '';
      this.weaponId = '';
      this.position.x = 0;
      this.position.y = 0;
      this.position.z = 0;
      this.direction.x = 0;
      this.direction.y = 0;
      this.direction.z = -1;
      this.speed = 0;
      this.gravityAcceleration = 0;
      this.verticalVelocity = 0;
      this.impactRadius = 0;
      this.damage = 0;
      this.damageType = 'bullet';
      this.splashRadius = 0;
      this.splashDamage = 0;
      this.lifetime = 0;
      this.age = 0;
      this.visualEntityId = null;
      this.isActive = false;
    },
  };
}

/**
 * File-local scratch for `applySpreadInto`.
 *
 * Safe without locking or a scratch pool: the result is consumed by the caller
 * before the next call, and nothing in between re-enters this module. The
 * alternative was roughly ten temporaries per pellet per shot — the shotgun's
 * eight pellets alone churned eighty objects for arithmetic that never left the
 * function.
 */
const SPREAD_RIGHT: Vector3 = { x: 0, y: 0, z: 0 };
const SPREAD_UP: Vector3 = { x: 0, y: 0, z: 0 };

/**
 * Applies `spread` radians of cone around `direction`, writing into `out`.
 *
 * A cone offset in the ray's own basis rather than around a world axis, so the
 * spread stays circular when the player looks straight up or straight down — a
 * world-axis basis collapses to a line there, which is the classic "the shotgun
 * becomes laser-accurate above the horizon" bug.
 */
function applySpreadInto(out: Vector3, direction: Vector3, spread: number): Vector3 {
  if (spread <= 0) {
    out.x = direction.x;
    out.y = direction.y;
    out.z = direction.z;
    return out;
  }

  // An arbitrary axis that is never parallel to `direction`.
  const axisX = Math.abs(direction.y) < 0.9 ? 0 : 1;
  const axisY = Math.abs(direction.y) < 0.9 ? 1 : 0;

  // right = direction × axis
  SPREAD_RIGHT.x = -direction.z * axisY;
  SPREAD_RIGHT.y = direction.z * axisX;
  SPREAD_RIGHT.z = direction.x * axisY - direction.y * axisX;
  const rightLength = v3len(SPREAD_RIGHT);
  if (rightLength > 0) {
    SPREAD_RIGHT.x /= rightLength;
    SPREAD_RIGHT.y /= rightLength;
    SPREAD_RIGHT.z /= rightLength;
  }

  // up = direction × right
  SPREAD_UP.x = direction.y * SPREAD_RIGHT.z - direction.z * SPREAD_RIGHT.y;
  SPREAD_UP.y = direction.z * SPREAD_RIGHT.x - direction.x * SPREAD_RIGHT.z;
  SPREAD_UP.z = direction.x * SPREAD_RIGHT.y - direction.y * SPREAD_RIGHT.x;
  const upLength = v3len(SPREAD_UP);
  if (upLength > 0) {
    SPREAD_UP.x /= upLength;
    SPREAD_UP.y /= upLength;
    SPREAD_UP.z /= upLength;
  }

  const angle = Engine.random.next() * Math.PI * 2;
  const magnitude = Engine.random.next() * Math.tan(spread);
  const cos = Math.cos(angle) * magnitude;
  const sin = Math.sin(angle) * magnitude;

  out.x = direction.x + SPREAD_RIGHT.x * cos + SPREAD_UP.x * sin;
  out.y = direction.y + SPREAD_RIGHT.y * cos + SPREAD_UP.y * sin;
  out.z = direction.z + SPREAD_RIGHT.z * cos + SPREAD_UP.z * sin;
  return v3normInto(out);
}

/** In-place normalise, so the spread result is still a single allocation total. */
function v3normInto(v: Vector3): Vector3 {
  const length = v3len(v);
  if (length === 0) {
    v.x = 0;
    v.y = 0;
    v.z = -1;
    return v;
  }
  v.x /= length;
  v.y /= length;
  v.z /= length;
  return v;
}

export class WeaponSystem {
  private readonly definitions = new Map<string, WeaponDefinition>();
  private readonly playerStates = new Map<string, PlayerWeaponState>();
  private readonly projectiles = new Map<string, ActiveProjectile>();
  private readonly projectilePool = new ObjectPool<ActiveProjectile>(() => createPooledProjectile());
  private readonly expiredProjectileIds: string[] = [];
  private physics: PhysicsSystemAdapter;
  private health: HealthSystemAdapter;
  private readonly stateManager: WeaponStateStoreAdapter | null;
  private entityManager: EntityManagerAdapter | null;
  private prefabSystem: PrefabSpawnerAdapter | null;
  private readonly enableLogging: boolean;
  private multiplayer: GameplayCommandTransport | null = null;
  private systemContext: SystemContext | null = null;
  private hitscanResolver: HitscanResolver | null = null;
  private fireContextResolver: FireContextResolver | null = null;
  private animationSink: AnimationEventSink | null = null;
  private fireCallbacks: FireCallback[] = [];
  private hitCallbacks: HitCallback[] = [];
  private missCallbacks: MissCallback[] = [];
  private reloadCallbacks: ReloadCallback[] = [];
  private equipCallbacks: EquipCallback[] = [];
  private ammoCallbacks: AmmoChangeCallback[] = [];
  private enhancementCallbacks: EnhancementCallback[] = [];
  /**
   * Additive damage fraction from learned skills, per player. Kept OUTSIDE the
   * weapon state because it belongs to the player, not to the item: buying
   * 'Marksman Drill' must buff weapons the player does not own yet, and selling
   * a weapon must not remove the buff. Recomputed onto every owned weapon
   * through `applySkillBonus`.
   */
  private skillDamageBonus = new Map<string, number>();
  private agiReloadSpeedBonus = new Map<string, number>();
  private tecMagazineBonus = new Map<string, number>();
  private instanceCounter = 0;
  private projectileCounter = 0;
  private shotCounter = 0;
  // ─ DEATH-SPIRAL-RESILIENCE: Throttle weapon_equip commands to prevent spam
  private lastEquipNetworkSync = new Map<string, { weaponId: string; timestamp: number }>();
  private lastReloadNetworkSync = new Map<string, { weaponId: string; timestamp: number }>();
  /**
   * The player whose trigger the LOCAL input drives.
   *
   * The trigger is a local-input concept — it is the mouse button under this
   * machine's player's finger — and remote players fire through
   * `recordRemoteShot` and never touch it. So rather than making every
   * subscriber resolve a player id, the host states once who "local" is and the
   * bus event carries only the edge.
   *
   * Null until a host sets it, and that is not fatal: `applyLocalTrigger` falls
   * back to the only player state the system holds, which is the local player in
   * every single-player session. The explicit id exists so a multiplayer room
   * does not have to rely on map order to pick the right one.
   */
  private localPlayerId: string | null = null;

  /**
   * The weapon system that owns local trigger input right now.
   *
   * A SINGLETON ON PURPOSE, and the alternative was worse. A per-instance
   * `gameBus.on` with no teardown leaves every previous weapon system still
   * listening: each mode change builds a new one, and the old ones keep their own
   * player states, so a held trigger drives a hidden second weapon system that
   * fires shots nobody can see. There is no host call in this codebase that
   * reliably disposes a weapon system, so "subscribe and unsubscribe" would have
   * been a subscription that leaks once per mode change.
   *
   * The last instance to be constructed wins, and the listener is installed
   * exactly once at module scope. A mode change therefore hands ownership over
   * as a side effect of building the new system, with nothing to forget.
   */
  private static localTriggerOwner: WeaponSystem | null = null;
  private static triggerListenerInstalled = false;

  private static claimLocalTriggerOwnership(system: WeaponSystem): void {
    if (!WeaponSystem.triggerListenerInstalled) {
      WeaponSystem.triggerListenerInstalled = true;
      // Deliberately not unsubscribed: it forwards to a mutable owner and costs
      // one null check per press.
      gameBus.on('input:trigger', (payload) => {
        WeaponSystem.localTriggerOwner?.handleLocalTriggerEdge(payload.held === true);
      });
    }
    WeaponSystem.localTriggerOwner = system;
  }

  constructor(
    physics: PhysicsSystemAdapter,
    health: HealthSystemAdapter,
    stateManager?: WeaponStateStoreAdapter,
    deps: {
      entityManager?: EntityManagerAdapter;
      prefabSystem?: PrefabSpawnerAdapter;
      multiplayer?: GameplayCommandTransport;
      hitscanResolver?: HitscanResolver;
      fireContextResolver?: FireContextResolver;
      animationSink?: AnimationEventSink;
      enableLogging?: boolean;
    } = {},
  ) {
    this.physics = physics;
    this.health = health;
    this.stateManager = stateManager ?? null;
    this.entityManager = deps.entityManager ?? null;
    this.prefabSystem = deps.prefabSystem ?? null;
    this.multiplayer = deps.multiplayer ?? null;
    this.hitscanResolver = deps.hitscanResolver ?? null;
    this.fireContextResolver = deps.fireContextResolver ?? null;
    this.animationSink = deps.animationSink ?? null;
    this.enableLogging = deps.enableLogging ?? false;
    // The router is built before this system exists, so the trigger cannot be
    // handed over at construction. It arrives as an event instead, dispatched
    // to whichever instance is current — see `localTriggerOwner`.
    WeaponSystem.claimLocalTriggerOwnership(this);
  }

  /**
   * States which player the local trigger belongs to.
   *
   * Call this when the local player entity is created or respawned — the entity
   * is destroyed and recreated on respawn, so an id captured at mode start goes
   * stale and the trigger would then drive a player state that no longer
   * corresponds to anything.
   */
  setLocalPlayerId(playerId: string | null | undefined): void {
    this.localPlayerId = playerId ?? null;
  }

  private applyLocalTrigger(held: boolean): void {
    const playerId = this.localPlayerId ?? this.firstKnownPlayerId();
    if (playerId === null) return;
    this.setTriggerHeld(playerId, held);
  }

  /**
   * The fallback local player: whichever player this system already tracks.
   *
   * Iterates rather than reading a cached field so it cannot drift out of date,
   * and it costs nothing: it runs on a trigger EDGE, a handful of times per
   * minute, never per frame.
   */
  private firstKnownPlayerId(): string | null {
    for (const playerId of this.playerStates.keys()) {
      return playerId;
    }
    return null;
  }

  /**
   * Applies a trigger edge. Module-internal, reached only from the bus listener.
   */
  private handleLocalTriggerEdge(held: boolean): void {
    this.applyLocalTrigger(held);
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.multiplayer = this.multiplayer ?? (ctx.network.getClient() as GameplayCommandTransport | null);
    this.physics = (ctx.systems.physicsSystem as PhysicsSystemAdapter | undefined) ?? this.physics;
    this.health = (ctx.systems.healthSystem as HealthSystemAdapter | undefined) ?? this.health;
    this.entityManager = (ctx.entityManager as EntityManagerAdapter | null) ?? this.entityManager;
    this.prefabSystem = (ctx.systems.prefabSystem as PrefabSpawnerAdapter | undefined) ?? this.prefabSystem;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  registerWeapon(id: string, definition: WeaponDefinition): void {
    this.definitions.set(id, {
      ...definition,
      type: definition.type ?? (definition.fireMode === 'projectile' ? 'projectile' : 'hitscan'),
    });
  }

  registerPresets(): void {
    Object.entries(WEAPON_PRESETS).forEach(([id, definition]) => this.registerWeapon(id, definition));
  }

  /**
   * Register a map of additional weapon definitions on top of (or overriding)
   * the built-in presets.  Call this with `ProjectConfig.weapons` during boot.
   *
   * @example
   * weaponSystem.registerDefinitions(config.weapons ?? {});
   */
  registerDefinitions(defs: Record<string, WeaponDefinition>): void {
    Object.entries(defs).forEach(([id, def]) => this.registerWeapon(id, def));
  }

  listWeapons(): string[] {
    return [...this.definitions.keys()].sort();
  }

  logWeapons(): string {
    const summary = this.listWeapons().map((weaponId) => {
      const definition = this.definitions.get(weaponId)!;
      return `${weaponId} -> ${definition.fireMode} dmg:${definition.damage} mag:${definition.magazineSize ?? -1}`;
    }).join('\n');
    if (summary) console.log(summary);
    return summary;
  }

  getDefinition(id: string): WeaponDefinition | undefined {
    return this.definitions.get(id);
  }

  attachMultiplayer(multiplayer: GameplayCommandTransport | null): void {
    this.multiplayer = multiplayer;
  }

  setHitscanResolver(resolver: HitscanResolver | null): void {
    this.hitscanResolver = resolver;
  }

  setFireContextResolver(resolver: FireContextResolver | null): void {
    this.fireContextResolver = resolver;
  }

  setAnimationSink(sink: AnimationEventSink | null): void {
    this.animationSink = sink;
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: true,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: true,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'ok',
      active: true,
      metrics: {
        ...this.getDiagnostics(),
        hasSystemContext: this.systemContext !== null,
        usingNetworkFacade: this.systemContext !== null,
        legacyMultiplayerAttached: this.multiplayer !== null,
        trackedPlayerIds: [...this.playerStates.keys()].slice(0, 12),
        projectileIds: [...this.projectiles.keys()].slice(0, 12),
      },
    };
  }

  getDiagnostics(): WeaponDiagnostics {
    const players = [...this.playerStates.entries()].map(([playerId, playerState]) => {
      const weaponStates = [...playerState.weapons.values()];
      const equipped = playerState.equippedInstanceId
        ? playerState.weapons.get(playerState.equippedInstanceId)
        : undefined;
      return {
        playerId,
        equippedWeaponId: equipped?.itemDefId ?? null,
        equippedInstanceId: playerState.equippedInstanceId,
        weaponCount: weaponStates.length,
        reloading: weaponStates.some((entry) => entry.isReloading),
        coolingDown: weaponStates.some((entry) => entry.fireCooldown > 0),
        bursting: weaponStates.some((entry) => entry.burstRemaining > 0),
        triggerHeld: playerState.triggerHeld,
      };
    });

    return {
      timestamp: Engine.time.now(),
      registeredWeapons: this.definitions.size,
      trackedPlayers: this.playerStates.size,
      equippedPlayers: players.filter((entry) => entry.equippedWeaponId).length,
      reloadingWeapons: players.filter((entry) => entry.reloading).length,
      coolingWeapons: players.filter((entry) => entry.coolingDown).length,
      burstingWeapons: players.filter((entry) => entry.bursting).length,
      activeProjectiles: this.projectiles.size,
      players,
    };
  }

  ensurePlayer(player: PlayerRef): void {
    this.ensurePlayerState(toPlayerId(player));
  }

  /**
   * Grants a weapon instance.
   *
   * The `already owned → no-op` short circuit this used to carry is GONE, and
   * that is the whole point of the re-key: with `weapons` keyed by
   * `instanceId` a player can hold two rifles that were smithed to different
   * plus levels. `giveWeapon` now always mints a new instance.
   *
   * Pass `instanceId` when the caller already holds an inventory identity (the
   * grid item's), otherwise a synthetic one is minted.
   *
   * Returns a boolean because that is what every existing caller tests. Callers
   * that need to know WHICH instance was granted use `grantInstance` — the
   * boolean cannot answer it, which is exactly how `pickupWeapon` used to
   * re-equip the wrong copy.
   */
  giveWeapon(player: PlayerRef, itemDefId: string, reserveAmmo = -1, instanceId?: string): boolean {
    return this.grantInstance(player, itemDefId, reserveAmmo, instanceId) !== null;
  }

  /**
   * `giveWeapon`, returning the instance id (or null for an unknown definition).
   *
   * The id is the whole point: a player may own several copies of one definition,
   * smithed apart, and every equip/transfer path has to name the exact copy.
   */
  private grantInstance(
    player: PlayerRef,
    itemDefId: string,
    reserveAmmo = -1,
    instanceId?: string,
  ): string | null {
    const playerId = toPlayerId(player);
    // Resolved ONCE, here, for every caller. A grid id (`weapon_bow`) and a
    // definition key (`quetzalBow`) now grant the same weapon, so the caller
    // sends whatever it is holding and this is the only place that knows the
    // difference.
    const resolvedId = this.toDefinitionKey(itemDefId);
    const definition = resolvedId ? this.definitions.get(resolvedId) : undefined;
    if (!definition || !resolvedId) return null;
    itemDefId = resolvedId;

    const playerState = this.ensurePlayerState(playerId);
    const resolvedInstanceId = instanceId ?? this.mintInstanceId(itemDefId);
    if (playerState.weapons.has(resolvedInstanceId)) return resolvedInstanceId;

    playerState.weapons.set(
      resolvedInstanceId,
      this.createWeaponState(resolvedInstanceId, itemDefId, definition, reserveAmmo, playerId),
    );

    if (!playerState.equippedInstanceId) {
      this.equipInstance(playerId, resolvedInstanceId, true, true);
    } else {
      this.syncWeaponState(playerId);
    }

    return resolvedInstanceId;
  }

  /**
   * Links an EXISTING grid instance to the combat layer.
   *
   * This is the bridge between the grid inventory, which has been
   * instance-based all along (`InventoryGridItem.instanceId`), and the combat
   * layer, which was not. Called from the INVENTORY_READY handler so a bag
   * item's plus level reaches the shots it fires. Returns false for an unknown
   * definition.
   */
  registerInstance(player: PlayerRef, instanceId: string, itemDefId: string, reserveAmmo?: number): boolean {
    const playerId = toPlayerId(player);
    const definition = this.definitions.get(itemDefId);
    if (!definition) return false;

    const playerState = this.ensurePlayerState(playerId);
    if (playerState.weapons.has(instanceId)) return true;

    playerState.weapons.set(
      instanceId,
      this.createWeaponState(
        instanceId,
        itemDefId,
        definition,
        reserveAmmo ?? definition.reserveAmmoCap ?? -1,
        playerId,
      ),
    );
    this.syncWeaponState(playerId);
    return true;
  }

  pickupWeapon(player: PlayerRef, itemDefId: string, reserveAmmo = -1, autoEquip = true): boolean {
    const playerId = toPlayerId(player);
    // The instance we JUST granted. This used to go through `equip(playerId,
    // itemDefId)`, which resolves "the first pistol the player owns" — so
    // picking up a second rifle equipped the first one you already had, and the
    // plus level you were handed never reached your hand.
    const instanceId = this.grantInstance(playerId, itemDefId, reserveAmmo);
    if (!instanceId) return false;
    if (autoEquip) {
      this.equipInstance(playerId, instanceId, true, true);
    }
    return true;
  }

  /** Accepts either identity: an instanceId or a definition key. */
  removeWeapon(player: PlayerRef, key: string): void {
    const playerId = toPlayerId(player);
    const playerState = this.playerStates.get(playerId);
    if (!playerState) return;

    const instanceId = playerState.weapons.has(key) ? key : this.resolveInstanceId(playerId, key);
    if (!instanceId) return;
    playerState.weapons.delete(instanceId);
    if (playerState.equippedInstanceId === instanceId) {
      const replacement = playerState.weapons.keys().next().value as string | undefined;
      if (replacement) {
        // Through `equipInstance`, not a bare field write. The replacement really
        // is the held weapon now, so it owes the player an equip animation, the
        // equip callbacks and the network sync, exactly as if they had equipped
        // it. A field write left the viewmodel on the deleted weapon while the
        // HUD already showed the new one, and told nobody else.
        this.equipInstance(playerId, replacement, true, true);
        return;
      }
      playerState.equippedInstanceId = null;
    }
    this.syncWeaponState(playerId);
  }

  /**
   * Definition-keyed equip, resolving to the first copy the player owns.
   *
   * Eight call sites pass a bare definition key (spawn loadouts, vendor
   * purchases, the INVENTORY_READY bridge, the network path), and the network
   * protocol has no instance id on the wire at all, so this stays the compat
   * entry point. Anything that HOLDS a grid instance should call
   * `equipInstance` instead.
   *
   * Accepts GRID vocabulary as well (`weapon_bow`) — see `toDefinitionKey`. The
   * vendor and loot grants used to strip the prefix themselves to get here,
   * which is four copies of the guess this class now owns.
   */
  equip(player: PlayerRef, itemDefId: string): boolean {
    const playerId = toPlayerId(player);
    // A grid id equips too: the loot and vendor paths hand this method the id
    // they were given, and the eight definition-key call sites pass a preset
    // key that resolves to itself. One resolution at the door, so no caller has
    // to know which of the two it is holding.
    const resolved = this.toDefinitionKey(itemDefId);
    if (!resolved) return false;
    const instanceId = this.resolveInstanceId(playerId, resolved);
    if (instanceId) return this.equipInstance(playerId, instanceId, true, true);
    return this.setEquippedWeapon(playerId, resolved, true, true);
  }

  equipWeapon(player: PlayerRef, itemDefId: string): boolean {
    return this.equip(player, itemDefId);
  }

  /**
   * Instance-precise equip.
   *
   * The toolbar slot and the smith both hold a grid `instanceId`, so this is
   * the path they must use. With two pistols in the bag, only this one puts the
   * right plus level, glow tier and durability on screen.
   */
  equipInstance(
    player: PlayerRef,
    instanceId: string,
    syncToNetwork = true,
    emitCallbacks = true,
  ): boolean {
    const playerId = toPlayerId(player);
    const playerState = this.playerStates.get(playerId);
    const weaponState = playerState?.weapons.get(instanceId);
    if (!playerState || !weaponState) return false;

    const itemDefId = weaponState.itemDefId;
    playerState.equippedInstanceId = instanceId;
    weaponState.equippedAt = Engine.time.now();
    this.syncWeaponState(playerId);

    if (emitCallbacks) {
      this.emitAnimation(playerId, itemDefId, this.definitions.get(itemDefId)?.animation?.equipClip);
      this.equipCallbacks.forEach((callback) => callback({ playerId, weaponId: itemDefId }));
    }
    if (syncToNetwork) {
      this._sendEquipCommandWithThrottling(playerId, itemDefId);
    }
    return true;
  }

  /**
   * Definition key of the held weapon.
   *
   * Deliberately still a DEFINITION key, not an instance id: all four callers
   * (HUD, presentation system, aux assembly, multiplayer coordinator) feed it
   * into `getDefinition()` / `weaponVisuals[]`, which are keyed by weapon type.
   */
  getEquipped(player: PlayerRef): string | undefined {
    return this.getEquippedState(player)?.itemDefId;
  }

  /** Inventory identity of the held weapon. */
  getEquippedInstance(player: PlayerRef): string | undefined {
    return this.getEquippedState(player)?.instanceId;
  }

  getEquippedState(player: PlayerRef): WeaponInventoryState | undefined {
    const playerState = this.playerStates.get(toPlayerId(player));
    if (!playerState?.equippedInstanceId) return undefined;
    return playerState.weapons.get(playerState.equippedInstanceId);
  }

  /**
   * Overwrites the held weapon's plus level, then recomputes its stats.
   *
   * Exists for the F12 tier preview. It deliberately routes through
   * `setEnhancement` rather than writing `enhancementLevel` directly, so a
   * previewed weapon behaves exactly like a smithed one — including the stat
   * recompute and the enhancement callback. Setting the field by hand would light
   * up the inlays while the damage stayed at the old level, which is the kind of
   * half-truth a debug tool must never tell.
   *
   * @param level 0 clears the preview and returns the item to unsmithed.
   * @returns false when nothing is held or the level is unusable.
   */
  setEquippedEnhancementLevel(player: PlayerRef, level: number): boolean {
    const state = this.getEquippedState(player);
    if (!state) return false;
    if (!Number.isFinite(level)) return false;
    const clamped = Math.max(0, Math.min(MAX_ENHANCEMENT_LEVEL, Math.round(level)));
    return this.setEnhancement(player, state.instanceId, clamped, state.isCorrupted);
  }

  /**
   * Smith level of one SPECIFIC instance, or undefined when the player does not
   * own it.
   *
   * Used by the view model, which learns the held item from the TOOLBAR slot and
   * therefore has an `instanceId` rather than a definition key. Returning
   * `undefined` for an unowned instance matters: it lets the caller fall back to
   * its own resolution instead of silently reading 0 and drawing an unlit weapon
   * that is actually +12.
   */
  getEnhancementLevelForInstance(player: PlayerRef, instanceId: string): number | undefined {
    return this.playerStates.get(toPlayerId(player))?.weapons.get(instanceId)?.enhancementLevel;
  }

  /**
   * Whether an instance is a branded relic, or undefined when not owned.
   *
   * Read by the view model alongside the level, because the level alone cannot
   * distinguish a +12 relic from a +12 clean weapon.
   */
  isInstanceCorrupted(player: PlayerRef, instanceId: string): boolean | undefined {
    return this.playerStates.get(toPlayerId(player))?.weapons.get(instanceId)?.isCorrupted;
  }

  /** Accepts either identity: an instanceId or a definition key. */
  getInventoryEntry(player: PlayerRef, key: string): WeaponInventoryState | undefined {
    const playerId = toPlayerId(player);
    const playerState = this.playerStates.get(playerId);
    if (!playerState) return undefined;
    const direct = playerState.weapons.get(key);
    if (direct) return direct;
    const instanceId = this.resolveInstanceId(playerId, key);
    return instanceId ? playerState.weapons.get(instanceId) : undefined;
  }

  getWeaponStates(player: PlayerRef): WeaponInventoryState[] {
    return [...(this.playerStates.get(toPlayerId(player))?.weapons.values() ?? [])].map((entry) => this.cloneWeaponState(entry));
  }

  addAmmo(player: PlayerRef, key: string, amount: number): boolean {
    const playerId = toPlayerId(player);
    const entry = this.getInventoryEntry(player, key);
    if (!entry) return false;
    if (entry.reserveAmmo < 0) return true;
    const cap = entry.stats.reserveAmmoCap < 0 ? Number.MAX_SAFE_INTEGER : entry.stats.reserveAmmoCap;
    entry.reserveAmmo = Math.min(cap, entry.reserveAmmo + Math.max(0, amount));
    this.syncAmmoState(playerId, entry.instanceId, entry);
    return true;
  }

  // ── Smith / enhancement surface ──────────────────────────────────────────

  onEnhancement(callback: EnhancementCallback): () => void {
    this.enhancementCallbacks.push(callback);
    return () => { this.enhancementCallbacks = this.enhancementCallbacks.filter((c) => c !== callback); };
  }

  /**
   * Applies a smith result to one instance and recomputes its stat block.
   *
   * This is the ONLY writer of `enhancementLevel` outside construction, and the
   * only place besides equip/import that calls `recomputeStats`. Keeping the
   * invalidation that narrow is what makes the cache safe: a shot may read
   * `state.stats.damage` without knowing whether the player just got a +1.
   */
  setEnhancement(
    player: PlayerRef,
    instanceId: string,
    enhancementLevel: number,
    isCorrupted?: boolean,
  ): boolean {
    const playerId = toPlayerId(player);
    const entry = this.playerStates.get(playerId)?.weapons.get(instanceId);
    if (!entry) return false;

    entry.enhancementLevel = Math.max(0, Math.min(MAX_ENHANCEMENT_LEVEL, Math.floor(enhancementLevel)));
    if (typeof isCorrupted === 'boolean') entry.isCorrupted = isCorrupted;
    this.recomputeStats(playerId, entry);

    this.enhancementCallbacks.forEach((callback) => callback({
      playerId,
      instanceId,
      itemDefId: entry.itemDefId,
      enhancementLevel: entry.enhancementLevel,
      isCorrupted: entry.isCorrupted,
      maxDurability: entry.stats.maxDurability,
    }));
    this.syncWeaponState(playerId);
    return true;
  }

  /**
   * Sets the player's additive skill damage fraction and folds it into every
   * weapon they own.
   *
   * This is what makes the purchased 'Marksman Drill' (+18%) and 'Frontier
   * Wrath' (+30%) skills actually do something: `AureliaSkillApplication`
   * computes the multiplier and previously dropped it on the floor.
   */
  setSkillDamageBonus(player: PlayerRef, bonus: number): void {
    const playerId = toPlayerId(player);
    this.skillDamageBonus.set(playerId, bonus);
    const playerState = this.playerStates.get(playerId);
    if (!playerState) return;
    for (const entry of playerState.weapons.values()) {
      this.recomputeStats(playerId, entry);
    }
    this.syncWeaponState(playerId);
  }

  /**
   * Sets the player's AGI reload-speed bonus and folds it into every
   * weapon they own. A bonus of 0.15 means 15 % faster reload (reloadTime
   * is multiplied by 0.85). Stacks with enhancement-level fire-rate changes
   * but is independent of the damage bonus.
   */
  setAgiReloadSpeedBonus(player: PlayerRef, bonus: number): void {
    const playerId = toPlayerId(player);
    this.agiReloadSpeedBonus.set(playerId, bonus);
    const playerState = this.playerStates.get(playerId);
    if (!playerState) return;
    for (const entry of playerState.weapons.values()) {
      this.recomputeStats(playerId, entry);
    }
    this.syncWeaponState(playerId);
  }

  /**
   * Sets the player's TEC magazine/recoil bonus and folds it into every
   * weapon they own. A bonus of 0.20 means +20 % magazine size (rounded up)
   * and proportional recoil scaling. Stacks with enhancement-level changes
   * but is independent of the damage bonus.
   */
  setTecMagazineBonus(player: PlayerRef, bonus: number): void {
    const playerId = toPlayerId(player);
    this.tecMagazineBonus.set(playerId, bonus);
    const playerState = this.playerStates.get(playerId);
    if (!playerState) return;
    for (const entry of playerState.weapons.values()) {
      this.recomputeStats(playerId, entry);
    }
    this.syncWeaponState(playerId);
  }

  /** Read-only view of one instance, or null. For the smith and admin panel. */
  getInstance(player: PlayerRef, instanceId: string): WeaponInventoryState | undefined {
    return this.playerStates.get(toPlayerId(player))?.weapons.get(instanceId);
  }

  /**
   * The held weapon's plus level, or 0.
   *
   * Read by `WeaponPresentationSystem` to drive the emissive inlays, which is
   * the only consumer that needs the level itself rather than the resolved
   * stats. Returns the level off the instance, so two rifles that were smithed
   * apart report different numbers.
   *
   * A NAMED READER rather than letting the presentation system pick the field out
   * of `getEquippedState`, because that system declares the method OPTIONAL. A
   * `WeaponSystem` without it compiles, runs, and renders every weapon with dark
   * inlays — which is exactly how the whole +7 / +10 / +12 ladder shipped dead
   * while looking completely finished: the factory tiers existed, `applyEmissiveTier`
   * existed, the per-build glow material existed, and nothing read the number. A
   * named reader is greppable and testable; an optional property access is neither.
   *
   * For the INSTANCE-scoped variant see `getEnhancementLevelForInstance` — the
   * view model prefers that one, because the toolbar knows the exact grid instance
   * in the player's hand and two copies of the same weapon are smithed apart.
   */
  getEquippedEnhancementLevel(player: PlayerRef): number {
    return this.getEquippedState(player)?.enhancementLevel ?? 0;
  }

  applyRemoteEquip(playerId: string, weaponId: string): boolean {
    return this.setEquippedWeapon(playerId, weaponId, false, false);
  }

  applyRemoteReload(playerId: string, weaponId: string): boolean {
    this.ensureWeaponEntry(playerId, weaponId);
    return this.beginReload(playerId, weaponId, false, false);
  }

  syncAuthoritativeAmmoState(
    playerId: string,
    weaponId: string,
    snapshot: {
      currentAmmo?: number;
      reserveAmmo?: number;
      isReloading?: boolean;
    },
  ): boolean {
    const weaponState = this.ensureWeaponEntry(playerId, weaponId);
    if (!weaponState) return false;
    if (!this.playerStates.get(playerId)?.equippedInstanceId) {
      this.setEquippedWeapon(playerId, weaponId, false, false);
    }

    // Boundary validation on the way IN: a weapon whose own definition says
    // `magazineSize === -1` is melee/no-magazine and its only honest ammo
    // values are `-1/-1` (the HUD's `∞` branch). The server is authoritative
    // for ammo, but a payload that hands a sword a positive magazine — which
    // is exactly what the shared-per-player server state used to do after
    // `weapon_equip` relabelled the pistol's block — must not be able to arm
    // the display path. See `server/src/rules/WeaponRuntime.ts`.
    const isMeleeNoMagazine = this.definitions.get(weaponId)?.magazineSize === -1;

    if (typeof snapshot.currentAmmo === 'number') {
      weaponState.currentAmmo = isMeleeNoMagazine ? -1 : snapshot.currentAmmo;
    }
    if (typeof snapshot.reserveAmmo === 'number') {
      weaponState.reserveAmmo = isMeleeNoMagazine ? -1 : snapshot.reserveAmmo;
    }
    if (typeof snapshot.isReloading === 'boolean') {
      weaponState.isReloading = snapshot.isReloading;
      weaponState.reloadTimer = snapshot.isReloading
        ? Math.max(weaponState.reloadTimer, weaponState.stats.reloadTime)
        : 0;
    }

    this.syncAmmoState(playerId, weaponState.instanceId, weaponState);

    // BRIDGE: Emit ammo state to gameBus so InventorySystem can access it across domains
    gameBus.emit('ammoStateSyncBridge', {
      playerId,
      weaponId,
      currentAmmo: weaponState.currentAmmo,
      reserveAmmo: weaponState.reserveAmmo,
      isReloading: weaponState.isReloading,
    });

    return true;
  }

  recordRemoteShot(playerId: string, weaponId: string, origin: Vector3, direction: Vector3): boolean {
    const definition = this.definitions.get(weaponId);
    const weaponState = this.ensureWeaponEntry(playerId, weaponId);
    if (!definition || !weaponState) return false;

    this.setEquippedWeapon(playerId, weaponId, false, false);
    weaponState.fireCooldown = Math.max(weaponState.fireCooldown, 1 / Math.max(0.01, weaponState.stats.fireRate));

    const normalizedDirection = v3norm(direction);
    this.fireCallbacks.forEach((callback) => callback({
      shooterId: playerId,
      weaponId,
      origin,
      direction: normalizedDirection,
    }));
    gameBus.emit('weaponFired', { entityId: playerId, weaponId });
    this.emitAnimation(playerId, weaponId, definition.animation?.fireClip);
    return true;
  }

  fire(player: PlayerRef, origin?: Vector3, direction?: Vector3, layerMask?: string[]): boolean {
    const playerId = toPlayerId(player);
    const playerState = this.ensurePlayerState(playerId);
    const instanceId = playerState.equippedInstanceId;
    if (!instanceId) return false;

    const weaponState = playerState.weapons.get(instanceId);
    if (!weaponState) return false;
    const definition = this.definitions.get(weaponState.itemDefId);
    if (!definition) return false;
    const weaponId = weaponState.itemDefId;

    // SEMI-AUTO GATE — one shot per press, not per call.
    //
    // Checked before the fire context is resolved so a blocked shot costs a Map
    // read and nothing else. The condition reads "held AND already fired on this
    // press", which is deliberately two flags: `triggerHeld` alone would block
    // the FIRST shot, because the router presses before it fires.
    //
    // Absent `triggerMode` means semi, so every weapon that has never been
    // classified keeps its single-shot behaviour. That is the safe default for
    // this gate in particular — a weapon wrongly read as automatic sprays, and
    // a weapon wrongly read as semi-auto merely needs a second click.
    if (definition.triggerMode !== 'auto' && playerState.triggerHeld && playerState.triggerConsumed) {
      return false;
    }

    // CHARGE GATE — a draw weapon only fires at full draw.
    //
    // This is the gate that makes hold-to-draw real, and it has to sit HERE
    // rather than in the input layer because the click reaches this method from
    // two independent places: the trigger edge (the bus) and the combat
    // system's `handlePointerDown`, which calls `fire` directly on the press. A
    // gate in either caller alone leaves the other one firing the bow on the
    // press — one click, one arrow, draw time decorative.
    //
    // `chargeTime` is set to the full draw while the release fires and is only
    // cleared afterwards, so a release that comes through here passes; a press
    // that comes through here finds an incomplete draw and is refused.
    const charge = this.getEquippedChargeDefinition(playerState);
    if (charge && playerState.chargeTime < charge.drawTime) {
      return false;
    }

    const context = origin && direction
      ? { origin, direction, layerMask }
      : this.fireContextResolver?.(playerId, weaponId) ?? null;
    if (!context) return false;

    if (weaponState.isReloading || weaponState.fireCooldown > 0) {
      // A press during cooldown is buffered, not dropped.
      //
      // This is the spec's "press 50 ms before the animation ends and the click
      // evaporates", and for a shooter it is the single most responsiveness-
      // damaging thing in the fire path: the player is aiming at something, they
      // click, and nothing happens, with no feedback to tell them the click was
      // received at all.
      //
      // Reloading is excluded on purpose — see `BufferedFirePress`.
      if (!weaponState.isReloading && weaponState.fireCooldown > 0 && this.fireBufferingEnabled) {
        this.getFireBuffer(playerId).push(weaponId);
      }
      return false;
    }
    if (weaponState.currentAmmo === 0) {
      if (definition.autoReload) this.reload(playerId);
      return false;
    }

    // Latch the press CONSUMED only when a trigger is actually down. `fire()` is
    // also reachable with no input at all — a scripted shot, a test, a remote
    // replay — and latching there would arm-block the player's next real click,
    // because the press would arrive with the flag already set.
    if (playerState.triggerHeld) playerState.triggerConsumed = true;

    return this.executeShot(playerId, weaponId, definition, weaponState, context.origin, context.direction, context.layerMask, {
      consumeAmmo: true,
      setCooldown: true,
      queueBurst: true,
      emitNetwork: true,
    });
  }

  reload(player: PlayerRef): boolean {
    const playerId = toPlayerId(player);
    const weaponState = this.getEquippedState(playerId);
    if (!weaponState) return false;
    return this.beginReload(playerId, weaponState.itemDefId, true, true);
  }

  cancelReload(player: PlayerRef): void {
    const playerId = toPlayerId(player);
    const weaponState = this.getEquippedState(playerId);
    if (!weaponState) return;
    weaponState.isReloading = false;
    weaponState.reloadTimer = 0;
    this.syncWeaponState(playerId);
  }

  // ─── Buffered fire presses ───────────────────────────────────────────────────

  /**
   * Buffer a press that arrived during cooldown, per player.
   *
   * A flag rather than a new behaviour because this trades input latency for
   * forgiveness, and that is a design decision, not a fix. Turning it off
   * restores the exact previous behaviour: presses during cooldown are dropped.
   */
  private fireBufferingEnabled = true;

  /** Window and capacity are the spec's 150 ms; capacity 2 leaves room to mash. */
  private readonly fireBuffers: Map<string, InputBuffer> = new Map();

  private getFireBuffer(playerId: string): InputBuffer {
    let buffer = this.fireBuffers.get(playerId);
    if (!buffer) {
      buffer = new InputBuffer({ windowMs: 150, capacity: 2 });
      this.fireBuffers.set(playerId, buffer);
    }
    return buffer;
  }

  /**
   * Fire a buffered press once its weapon is actually ready.
   *
   * The "give up" branches below are all cases where waiting longer cannot help:
   * no weapon is equipped, no fire context, or the definition has gone. Left
   * alone they would sit until the window expired and then fire at a target the
   * player had long since stopped looking at.
   */
  private drainFireBuffer(playerId: string, playerState: PlayerWeaponState, dt: number): void {
    const buffer = this.fireBuffers.get(playerId);
    if (!buffer) return;
    buffer.update(dt * 1000);

    const outcome = buffer.peek();
    if (outcome.kind === 'empty') return;
    if (outcome.kind === 'expired') {
      // "Too old" and "you did not press" are different problems. Drop it rather
      // than replaying a press the player has forgotten.
      buffer.consume();
      return;
    }

    const instanceId = playerState.equippedInstanceId;
    const weaponState = instanceId ? playerState.weapons.get(instanceId) : null;
    if (!weaponState) { buffer.clear(); return; }

    // Still blocked, but for a reason that can resolve: let it keep ageing.
    // A press is deliberately NOT buffered across a reload or an empty magazine.
    if (weaponState.isReloading) return;
    if (weaponState.currentAmmo === 0) return;
    if (weaponState.fireCooldown > 0) return;

    const definition = this.definitions.get(weaponState.itemDefId);
    if (!definition) { buffer.clear(); return; }

    // Uses the CURRENT fire context, not the one from the press. The shot lands
    // where the player is aiming now, which is what they meant by pressing again.
    const context = this.fireContextResolver?.(playerId, weaponState.itemDefId);
    if (!context) { buffer.clear(); return; }

    buffer.consume();
    // Deliberately does NOT re-latch `triggerConsumed`: the press already
    // happened, and latching again would block the NEXT real click until the
    // player released and pressed once more.
    this.executeShot(
      playerId,
      weaponState.itemDefId,
      definition,
      weaponState,
      context.origin,
      context.direction,
      context.layerMask,
      { consumeAmmo: true, setCooldown: true, queueBurst: true, emitNetwork: true },
    );
  }

  resetPlayerState(player: PlayerRef, position?: Vector3): void {
    const playerId = toPlayerId(player);
    const playerState = this.playerStates.get(playerId);
    if (!playerState) return;
    // A respawn must not inherit a held trigger. The player is very probably
    // dead BECAUSE they were holding the fire button down, and a latched trigger
    // means the new life opens by emptying a magazine into whatever happens to
    // be in front of it, with no input from the player at all.
    playerState.triggerHeld = false;
    playerState.triggerConsumed = false;
    // And it must not inherit a buffered press either, for the same reason and
    // more sharply: the press belonged to the previous life, and firing it on
    // respawn would be the game shooting at something the player never aimed at.
    this.fireBuffers.get(playerId)?.clear();
    for (const [instanceId, weaponState] of playerState.weapons) {
      weaponState.isReloading = false;
      weaponState.reloadTimer = 0;
      weaponState.fireCooldown = 0;
      weaponState.burstRemaining = 0;
      weaponState.burstTimer = 0;
      const magazineSize = weaponState.stats.magazineSize;
      if (magazineSize > -1 && weaponState.currentAmmo <= 0) {
        // Top up on respawn — but PAY for it.
        //
        // This used to set `currentAmmo = magazineSize` and leave `reserveAmmo`
        // completely untouched, so dying with an empty magazine handed back a
        // full one AND a full reserve: respawning was a free reload button, and
        // the cheapest way to keep a weapon loaded was to empty it on purpose.
        //
        // The intent — never come back defenseless — is kept. The free lunch is
        // not. A weapon whose reserve is also empty stays empty, and the normal
        // reload path reports that honestly rather than silently conjuring rounds.
        if (weaponState.reserveAmmo < 0) {
          // Unlimited reserve: there is nothing to deduct from and nothing to
          // refill either, so leave the sentinel alone.
          weaponState.currentAmmo = Math.max(1, magazineSize);
        } else {
          const topUp = Math.min(magazineSize, weaponState.reserveAmmo);
          if (topUp > 0) {
            weaponState.currentAmmo = topUp;
            weaponState.reserveAmmo -= topUp;
          }
        }
      }
      this.syncAmmoState(playerId, instanceId, weaponState);
    }
    if (position) {
      this.stateManager?.set(`weapons.${playerId}.lastRespawnPosition`, position);
    }
  }

  update(deltaTime: number, entityPositions?: Map<string, Vector3>): void {
    const dt = Math.min(deltaTime, 0.1);

    for (const [playerId, playerState] of this.playerStates) {
      for (const [instanceId, weaponState] of playerState.weapons) {
        const definition = this.definitions.get(weaponState.itemDefId);
        if (!definition) continue;
        const weaponId = weaponState.itemDefId;

        if (weaponState.fireCooldown > 0) {
          weaponState.fireCooldown = Math.max(0, weaponState.fireCooldown - dt);
        }

        if (weaponState.burstRemaining > 0) {
          weaponState.burstTimer = Math.max(0, weaponState.burstTimer - dt);
          if (weaponState.burstTimer === 0) {
            const fireContext = this.fireContextResolver?.(playerId, weaponId);
            if (fireContext) {
              weaponState.burstRemaining -= 1;
              const fired = this.executeShot(
                playerId,
                weaponId,
                definition,
                weaponState,
                fireContext.origin,
                fireContext.direction,
                fireContext.layerMask,
                {
                  consumeAmmo: true,
                  setCooldown: false,
                  queueBurst: false,
                  emitNetwork: false,
                },
              );
              if (fired && weaponState.burstRemaining > 0) {
                weaponState.burstTimer = definition.burstInterval ?? 0.08;
              } else {
                weaponState.burstRemaining = 0;
                weaponState.burstTimer = 0;
              }
            } else {
              weaponState.burstRemaining = 0;
              weaponState.burstTimer = 0;
            }
          }
        }

        if (weaponState.isReloading) {
          weaponState.reloadTimer = Math.max(0, weaponState.reloadTimer - dt);
          if (weaponState.reloadTimer === 0) {
            weaponState.isReloading = false;
            const magazineSize = weaponState.stats.magazineSize;
            if (magazineSize === -1) {
              weaponState.currentAmmo = -1;
            } else if (weaponState.reserveAmmo < 0) {
              weaponState.currentAmmo = magazineSize;
            } else {
              const needed = Math.max(0, magazineSize - weaponState.currentAmmo);
              const transferred = Math.min(needed, weaponState.reserveAmmo);
              weaponState.currentAmmo += transferred;
              weaponState.reserveAmmo -= transferred;
            }
            this.syncAmmoState(playerId, instanceId, weaponState);
          }
        }
      }

      // AFTER the per-weapon pass, so the cooldown, the burst timer and a
      // reload that completed on THIS frame are all already resolved before the
      // trigger asks for a shot. Running it earlier would spend a frame firing
      // against a stale cooldown and skipping the round a completed reload just
      // made available.
      //
      // The buffered press drains here for the same reason, and the ordering
      // inside it is load-bearing: the cooldown has already been decremented, so a
      // weapon whose cooldown expires THIS frame fires immediately instead of
      // waiting a frame for a buffer that would otherwise be a frame late.
      if (this.fireBufferingEnabled) this.drainFireBuffer(playerId, playerState, dt);
      this.tickCharge(playerState, dt);
      this.tickHeldTrigger(playerId, playerState);
    }

    this.expiredProjectileIds.length = 0;
    for (const projectile of this.projectiles.values()) {
      projectile.age += dt;
      if (projectile.age >= projectile.lifetime) {
        this.expiredProjectileIds.push(projectile.id);
        continue;
      }

      // GRAVITY — this used to be dead, and quietly so.
      //
      // `spawnProjectile` wrote `gravityScale` onto the physics body, and then
      // this loop OVERWROTE that body's position with a straight-line
      // integration on the very next frame. So whatever the physics engine did
      // with the scale was discarded before anything could show it, and a
      // grenade launcher authored with `gravityScale: 0.55` threw a perfectly
      // flat grenade across the map. The body is a trigger the engine never
      // moves authoritatively, so the arc belongs here.
      //
      // Semi-implicit on the vertical term only: the horizontal heading stays
      // whatever the shot was fired along, which is what every projectile in the
      // game already assumed and what the visual prefabs are oriented for.
      projectile.verticalVelocity -= projectile.gravityAcceleration * dt;
      projectile.position.x += projectile.direction.x * projectile.speed * dt;
      projectile.position.y += projectile.direction.y * projectile.speed * dt + projectile.verticalVelocity * dt;
      projectile.position.z += projectile.direction.z * projectile.speed * dt;
      entityPositions?.set(projectile.id, {
        x: projectile.position.x,
        y: projectile.position.y,
        z: projectile.position.z,
      });

      const body = this.physics.getBody(projectile.id);
      if (body) {
        assignVector(body.position, projectile.position);
      }

      if (projectile.visualEntityId) {
        this.entityManager?.getEntity(projectile.visualEntityId)?.setPosition({
          x: projectile.position.x,
          y: projectile.position.y,
          z: projectile.position.z,
        });
      }

      // IMPACT, NOT SPLASH.
      //
      // The detonation test uses the projectile's OWN radius. It used to use
      // `splashRadius > 0 ? splashRadius : 0.3`, which made a grenade launcher
      // (splashRadius 4.5) detonate the instant anything came within 4.5 m —
      // four and a half metres of air in front of the target, at nearly full
      // damage, with the flight path it was supposed to take never travelled.
      // Splash is now queried exactly once, inside `applyProjectileImpact`, and
      // only after something has actually been hit.
      const impactRadius = projectile.impactRadius;
      // A MOVING sphere has to be tested as a swept sphere or it tunnels. The
      // grenade launcher throws at 18 m/s — 0.30 m of travel per 60 Hz frame,
      // more than the 0.18 m body it now detonates within — so a fast round
      // could pass clean through a thin target between two frames. Widening the
      // query by the distance actually covered is the cheap conservative test,
      // and it costs one multiply.
      const sweepRadius = impactRadius + projectile.speed * dt;
      const damageTargets = this.physics.overlapSphere(projectile.position, sweepRadius, ['enemy', 'player']);
      let detonated = false;
      for (const targetId of damageTargets) {
        if (targetId === projectile.ownerId || targetId === projectile.id) continue;
        this.applyProjectileImpact(projectile, targetId);
        detonated = true;
        break;
      }
      if (detonated) {
        this.expiredProjectileIds.push(projectile.id);
        continue;
      }

      // Terrain, checked UNCONDITIONALLY.
      //
      // This lived in the `else` of the enemy query, so a projectile that had
      // already passed through a wall kept flying for as long as some enemy
      // happened to be in range — and one that hit a wall with no enemy nearby
      // was only destroyed by the `environment` branch's own radius, which was
      // also the splash radius. A wall is not a thing you splash against; it is
      // a thing you stop at.
      const environmentHits = this.physics.overlapSphere(projectile.position, sweepRadius, ['environment']);
      if (environmentHits.length > 0) {
        this.expiredProjectileIds.push(projectile.id);
      }
    }

    for (const projectileId of this.expiredProjectileIds) {
      this.destroyProjectile(projectileId);
    }
    this.expiredProjectileIds.length = 0;
  }

  onFire(callback: FireCallback): () => void {
    this.fireCallbacks.push(callback);
    return () => { this.fireCallbacks = this.fireCallbacks.filter((current) => current !== callback); };
  }

  onHit(callback: HitCallback): () => void {
    this.hitCallbacks.push(callback);
    return () => { this.hitCallbacks = this.hitCallbacks.filter((current) => current !== callback); };
  }

  onMiss(callback: MissCallback): () => void {
    this.missCallbacks.push(callback);
    return () => { this.missCallbacks = this.missCallbacks.filter((current) => current !== callback); };
  }

  onReload(callback: ReloadCallback): () => void {
    this.reloadCallbacks.push(callback);
    return () => { this.reloadCallbacks = this.reloadCallbacks.filter((current) => current !== callback); };
  }

  onEquip(callback: EquipCallback): () => void {
    this.equipCallbacks.push(callback);
    return () => { this.equipCallbacks = this.equipCallbacks.filter((current) => current !== callback); };
  }

  onAmmoChange(callback: AmmoChangeCallback): () => void {
    this.ammoCallbacks.push(callback);
    return () => { this.ammoCallbacks = this.ammoCallbacks.filter((current) => current !== callback); };
  }

  getCurrentAmmo(player: PlayerRef): number {
    return this.getEquippedState(player)?.currentAmmo ?? 0;
  }

  getReserveAmmo(player: PlayerRef): number {
    return this.getEquippedState(player)?.reserveAmmo ?? 0;
  }

  isReloading(player: PlayerRef): boolean {
    return this.getEquippedState(player)?.isReloading ?? false;
  }

  getActiveProjectileCount(): number {
    return this.projectiles.size;
  }

  exportState(): Record<string, { equippedWeaponId: string | null; weapons: WeaponInventoryState[] }> {
    const out: Record<string, { equippedWeaponId: string | null; weapons: WeaponInventoryState[] }> = {};
    for (const [playerId, playerState] of this.playerStates) {
      const equipped = playerState.equippedInstanceId
        ? playerState.weapons.get(playerState.equippedInstanceId)
        : undefined;
      out[playerId] = {
        // Still the DEFINITION key on the wire: both save-load call sites cast
        // the payload, and the entity snapshot the multiplayer path builds from
        // this speaks definition keys too.
        equippedWeaponId: equipped?.itemDefId ?? null,
        weapons: [...playerState.weapons.values()].map((weapon) => this.cloneWeaponState(weapon)),
      };
    }
    return out;
  }

  clearAll(): void {
    this.expiredProjectileIds.length = 0;
    for (const projectileId of this.projectiles.keys()) {
      this.expiredProjectileIds.push(projectileId);
    }
    for (const projectileId of this.expiredProjectileIds) {
      this.destroyProjectile(projectileId);
    }
    this.expiredProjectileIds.length = 0;
    this.playerStates.clear();
    this.skillDamageBonus.clear();
    // The throttle maps are per player and were never cleared here, so every
    // session that ended left one entry per player behind, and the maps grew
    // across respawns and reconnects for the life of the page.
    this.lastEquipNetworkSync.clear();
    this.lastReloadNetworkSync.clear();
  }

  importState(snapshot: Record<string, { equippedWeaponId: string | null; weapons: WeaponInventoryState[] }> | undefined): void {
    this.playerStates.clear();
    for (const [playerId, state] of Object.entries(snapshot ?? {})) {
      const weapons = new Map<string, WeaponInventoryState>();
      for (const saved of state.weapons ?? []) {
        // `instanceId` is the key now. A save written by the pre-instance build
        // has no such field, so fall back to the definition key — that keeps
        // old saves loadable instead of collapsing every weapon onto ''.
        const instanceId = saved.instanceId || saved.itemDefId;
        const itemDefId = saved.itemDefId || (saved as { weaponId?: string }).weaponId;
        // Guard BEFORE the lookup, not after. A pre-instance save carrying
        // neither `itemDefId` nor `weaponId` has no usable definition key:
        // `definitions.get(undefined)` returns undefined, but the state object
        // would still be created with `itemDefId: undefined`, and every later
        // comparison against the definition key would then silently fail.
        if (!itemDefId || !instanceId) continue;
        const definition = this.definitions.get(itemDefId);
        if (!definition) continue;

        const restored: WeaponInventoryState = {
          instanceId,
          itemDefId,
          stats: createEffectiveWeaponStats(),
          enhancementLevel: saved.enhancementLevel ?? 0,
          isCorrupted: saved.isCorrupted ?? false,
          baseDurability: saved.baseDurability ?? definition.maxDurability ?? DEFAULT_WEAPON_DURABILITY,
          currentDurability: saved.currentDurability ?? saved.baseDurability ?? definition.maxDurability ?? DEFAULT_WEAPON_DURABILITY,
          currentAmmo: saved.currentAmmo,
          reserveAmmo: saved.reserveAmmo,
          fireCooldown: 0,
          isReloading: false,
          reloadTimer: 0,
          burstRemaining: 0,
          burstTimer: 0,
          equippedAt: saved.equippedAt ?? 0,
        };
        // Recompute rather than trust the saved block: a hand-edited save could
        // otherwise inject a NaN damage straight into the fire path.
        this.recomputeStats(playerId, restored);
        weapons.set(instanceId, restored);
      }

      const equippedDefId = state.equippedWeaponId;
      const equippedEntry = [...weapons.values()].find((entry) => entry.itemDefId === equippedDefId);
      this.playerStates.set(playerId, {
        equippedInstanceId: equippedEntry?.instanceId ?? weapons.keys().next().value ?? null,
        weapons,
        // A trigger is never restored from a save. It is a property of the
        // button under the player's finger right now, not of the character, and
        // loading it would open the game already firing.
        triggerHeld: false,
        triggerConsumed: false,
        // Nor is a half-drawn bow. A bow that is still held from last session
        // would answer the NEXT release with a shot the player never drew.
        chargeTime: 0,
      });
      this.syncWeaponState(playerId);
    }
  }

  private ensurePlayerState(playerId: string): PlayerWeaponState {
    const existing = this.playerStates.get(playerId);
    if (existing) return existing;
    const created: PlayerWeaponState = {
      equippedInstanceId: null,
      weapons: new Map(),
      triggerHeld: false,
      triggerConsumed: false,
      chargeTime: 0,
    };
    this.playerStates.set(playerId, created);
    return created;
  }

  // ── Trigger ─────────────────────────────────────────────────────────────

  /**
   * Latches the trigger edge. The ONLY writer of `triggerHeld`.
   *
   * Push, not poll: the input router owns the button and reports the edge, and
   * `update()` reads the level once per frame. Keeping the DOM out of the
   * simulation is what makes the frame path allocation-free, and it is also why
   * the release has to be pushed just as deliberately as the press — a trigger
   * nobody releases is a weapon that fires forever.
   *
   * Releasing RE-ARMS. That is the whole semi-auto mechanism: `triggerConsumed`
   * goes back to false so the next press is allowed to fire, and a release that
   * arrives while the trigger was not held is a harmless no-op rather than an
   * error, because a browser can deliver a `pointerup` for a press that was
   * never routed.
   *
   * A CHARGE WEAPON inverts the two edges: the press starts the draw and the
   * release fires. That is why both branches live HERE rather than in the
   * callers — the input router delivers press and release through the same
   * port, so the bow's whole trigger shape is expressed in one method and no
   * second implementation of "when does the shot leave" can appear upstream.
   */
  setTriggerHeld(player: PlayerRef, held: boolean): void {
    const playerState = this.playerStates.get(toPlayerId(player));
    // Deliberately does NOT create a player state. A release that arrives for a
    // player who has never held a weapon has nothing to re-arm, and minting a
    // state here would put an entry in `playerStates` for every stray mouseup in
    // the world — the frame tick then walks a map that grows with noise.
    if (!playerState) return;
    playerState.triggerHeld = held;

    if (held) {
      playerState.triggerConsumed = false;
      // Start the draw BEFORE any fire decision: a charge weapon never shoots
      // on the press, so latching `triggerConsumed` here would be wrong — it is
      // the release that spends the round.
      if (this.getEquippedChargeDefinition(playerState)) {
        playerState.chargeTime = 0;
      }
      return;
    }

    playerState.triggerConsumed = false;

    // Release on a charge weapon: loose the arrow if the draw completed.
    if (playerState.chargeTime > 0) {
      const charge = this.getEquippedChargeDefinition(playerState);
      const drewLongEnough = charge !== null && playerState.chargeTime >= charge.drawTime;
      if (drewLongEnough) {
        // Through `fire`, not `executeShot`: the arrow still owes the cooldown,
        // the magazine, the reload and the network emit, exactly as a pistol's
        // shot does. A charge weapon that skipped those would spend no ammo.
        //
        // `chargeTime` is still at full draw here and is cleared AFTER the shot,
        // because `fire`'s own charge gate reads it — a release that zeroed the
        // draw first would fire nothing, silently, with no error anywhere.
        this.fire(player);
      }
      // Below the draw time the string is let down and NOTHING happens: no
      // shot, no ammo, no cooldown. A snap-shot is a mistake, not a free round,
      // and silently firing a weak arrow instead would make the draw time
      // decorative.
      playerState.chargeTime = 0;
    }
  }

  /**
   * The equipped weapon's charge block, or null when it is not a draw weapon.
   *
   * Reads the LIVE equipped instance rather than a cached key, so a swap
   * mid-draw is answered by the new weapon: the bow's draw is cancelled the
   * moment the player changes slot.
   */
  private getEquippedChargeDefinition(playerState: PlayerWeaponState): { drawTime: number } | null {
    if (!playerState.equippedInstanceId) return null;
    const weaponState = playerState.weapons.get(playerState.equippedInstanceId);
    if (!weaponState) return null;
    return this.definitions.get(weaponState.itemDefId)?.charge ?? null;
  }

  /** True while the trigger is down. Read by the HUD and the input diagnostics. */
  isTriggerHeld(player: PlayerRef): boolean {
    return this.playerStates.get(toPlayerId(player))?.triggerHeld ?? false;
  }

  /**
   * Fires a held trigger, at most once per cooldown.
   *
   * The auto-fire half of full-auto, and the reason `update()` owns it rather
   * than the input layer: the rate limit lives in `fireCooldown`, which is part
   * of the weapon state this system already ticks. An input layer that called
   * `fire()` on its own schedule would need a second timer to stay honest, and
   * two timers for one rate is exactly how a fire rate drifts.
   *
   * Semi weapons are excluded HERE as well as in `fire()`. `fire()`'s guard is
   * what makes a double-press safe; this gate is what stops a held pistol from
   * being fired sixty times a second, which the guard would otherwise allow the
   * instant the flag was cleared.
   */
  private tickHeldTrigger(playerId: string, playerState: PlayerWeaponState): void {
    if (!playerState.triggerHeld) return;
    const instanceId = playerState.equippedInstanceId;
    if (!instanceId) return;
    const weaponState = playerState.weapons.get(instanceId);
    if (!weaponState) return;
    if (this.definitions.get(weaponState.itemDefId)?.triggerMode !== 'auto') return;
    // `fire` is the rate limiter: it returns false on cooldown, while reloading
    // and on an empty magazine, so the cooldown never has to be read here.
    this.fire(playerId);
  }

  /**
   * Advances a charge weapon's draw.
   *
   * No firing here — a charge weapon fires on the RELEASE, never on the tick,
   * which is what separates it from an automatic. The tick only accumulates, so
   * the presentation system can read a fraction and the release can test it.
   *
   * A charge weapon that is NOT held does not decay here: `chargeTime` is
   * cleared by `setTriggerHeld(false)` and by a weapon swap, so a draw can never
   * be banked across presses. Drawing a bow you are not holding is not a thing.
   */
  private tickCharge(playerState: PlayerWeaponState, dt: number): void {
    if (!playerState.triggerHeld) return;
    const charge = this.getEquippedChargeDefinition(playerState);
    if (!charge) return;
    playerState.chargeTime = Math.min(charge.drawTime, playerState.chargeTime + dt);
  }

  /**
   * The held weapon's draw progress, 0..1. Non-charge weapons report 0.
   *
   * Read by the presentation system (the bow pulls back) and by the HUD (the
   * charge pip). A named reader rather than a field on `getDiagnostics`,
   * because a caller that has to cast a diagnostics blob to find out whether
   * the bow is drawn is a caller that will not find out.
   */
  getChargeFraction(player: PlayerRef): number {
    const playerState = this.playerStates.get(toPlayerId(player));
    if (!playerState || !playerState.triggerHeld) return 0;
    const charge = this.getEquippedChargeDefinition(playerState);
    if (!charge || charge.drawTime <= 0) return 0;
    return Math.min(1, playerState.chargeTime / charge.drawTime);
  }

  /**
   * Synthetic identity for a weapon granted without a grid item behind it. */
  private mintInstanceId(itemDefId: string): string {
    this.instanceCounter += 1;
    return `wpn_${itemDefId}_${this.instanceCounter}`;
  }

  /**
   * Item vocabulary → definition key, or null when neither form is a weapon.
   *
   * THE SINGLE OWNER of that question, and the reason it lives HERE rather than
   * at the call sites: four callers used to resolve it themselves by stripping
   * the `weapon_` prefix and hoping the remainder was a preset key — the vendor
   * grant, the loot grant, the skill grant and the `/giveWeapon` console
   * command. Four copies of one guess, and the guess is wrong for exactly the
   * ids the aliases exist for: the frontier drop table emits `weapon_bow` and
   * `weapon_scimitar`, neither of which is a preset, so every one of those
   * paths handed a string the definition table could not answer and returned
   * "unknown weapon" — which is a normal return value, so the player picked up
   * a bow that never became one.
   *
   * Registered definitions win first (this system may hold keys the shared
   * presets do not, and a bare preset key must never be rewritten), so the
   * alias table is consulted only for what this system does not already know.
   *
   * @see resolveCombatWeaponKey in the shared contracts for the table itself.
   */
  private toDefinitionKey(id: string | null | undefined): string | null {
    if (!id) return null;
    if (this.definitions.has(id)) return id;
    return resolveCombatWeaponKey(id);
  }

  /**
   * First instance the player owns for a definition key, or null.
   *
   * A linear scan over a handful of entries, and never on the frame tick: the
   * frame tick reads `equippedInstanceId` directly. This exists only so the
   * eight definition-keyed call sites and the network path (which has no
   * instance id on the wire) keep working unchanged.
   */
  private resolveInstanceId(playerId: string, itemDefId: string): string | null {
    const playerState = this.playerStates.get(playerId);
    if (!playerState) return null;
    for (const [instanceId, entry] of playerState.weapons) {
      if (entry.itemDefId === itemDefId) return instanceId;
    }
    return null;
  }

  /**
   * A DETACHED copy of one weapon state.
   *
   * `{ ...entry }` is not enough, and the gap is not cosmetic. `stats` is a
   * nested object this system OWNS and rewrites in place on every smith roll
   * (`recomputeStats` never reallocates, on purpose), so a spread copy shares
   * the live block. That makes every one of these a moving target: the save
   * writer in `exportState` could serialise a half-updated block, and a caller
   * that "just adjusted" `copy.stats.damage` would silently re-equip the weapon
   * behind the system's back — including, if it is holding a pooled object, for
   * every other weapon in the bag.
   *
   * `stats` is therefore copied by value here, and for this reason alone.
   */
  private cloneWeaponState(entry: WeaponInventoryState): WeaponInventoryState {
    return { ...entry, stats: { ...entry.stats } };
  }

  private createWeaponState(
    instanceId: string,
    itemDefId: string,
    definition: WeaponDefinition,
    reserveAmmo: number,
    playerId: string,
  ): WeaponInventoryState {
    const baseDurability = definition.maxDurability ?? DEFAULT_WEAPON_DURABILITY;
    const state: WeaponInventoryState = {
      instanceId,
      itemDefId,
      // Owned by this state for its whole lifetime. The smith rewrites it in
      // place, so no upgrade ever produces a second block.
      stats: createEffectiveWeaponStats(),
      enhancementLevel: 0,
      isCorrupted: false,
      baseDurability,
      currentDurability: baseDurability,
      currentAmmo: definition.magazineSize === -1 ? -1 : (definition.magazineSize ?? -1),
      reserveAmmo,
      fireCooldown: 0,
      isReloading: false,
      reloadTimer: 0,
      burstRemaining: 0,
      burstTimer: 0,
      equippedAt: Engine.time.now(),
    };
    // playerId is required, not optional: a weapon granted to a player who has
    // already bought 'Marksman Drill' must come out of the bag with the bonus
    // already folded in, otherwise it shoots at base damage until something
    // else happens to recompute it.
    this.recomputeStats(playerId, state);
    return state;
  }

  private ensureWeaponEntry(playerId: string, itemDefId: string): WeaponInventoryState | null {
    const definition = this.definitions.get(itemDefId);
    if (!definition) return null;

    const playerState = this.ensurePlayerState(playerId);
    const existingId = this.resolveInstanceId(playerId, itemDefId);
    if (existingId) return playerState.weapons.get(existingId) ?? null;

    const instanceId = this.mintInstanceId(itemDefId);
    const created = this.createWeaponState(instanceId, itemDefId, definition, definition.reserveAmmoCap ?? -1, playerId);
    playerState.weapons.set(instanceId, created);
    return created;
  }

  /**
   * Rewrites `entry.stats` from its current inputs. The ONLY place a stat block
   * is written after construction.
   */
  private recomputeStats(playerId: string, entry: WeaponInventoryState): void {
    const definition = this.definitions.get(entry.itemDefId);
    if (!definition) return;
    const modifier: WeaponStatModifier = {
      enhancementLevel: entry.enhancementLevel,
      isCorrupted: entry.isCorrupted,
      affixDamageBonus: 0,
      skillDamageBonus: playerId ? this.skillDamageBonus.get(playerId) ?? 0 : 0,
      agiReloadSpeedBonus: playerId ? this.agiReloadSpeedBonus.get(playerId) ?? 0 : 0,
      tecMagazineBonus: playerId ? this.tecMagazineBonus.get(playerId) ?? 0 : 0,
    };
    computeEffectiveWeaponStats(definition, modifier, entry.stats, entry.baseDurability, entry.currentDurability);
  }

  /**
   * Writes one instance's WORN durability and recomputes its stat block.
   *
   * The single writer of `currentDurability`, for the same reason
   * `setEnhancement` is the single writer of `enhancementLevel`: a stat block
   * is only trustworthy if the number that feeds it goes through a place that
   * recomputes. Without this, a weapon that the alchemy port ground down to
   * zero kept shooting at full damage until the player happened to re-equip or
   * re-smith it.
   *
   * @returns false when nothing is held or the value is not a finite number.
   */
  setCurrentDurability(player: PlayerRef, key: string, currentDurability: number): boolean {
    if (!Number.isFinite(currentDurability)) return false;
    const playerId = toPlayerId(player);
    const entry = this.getInventoryEntry(playerId, key);
    if (!entry) return false;

    // Clamped to [0, baseDurability]. A repair must not be able to push a weapon
    // past the durability it was smithed with, which is what `baseDurability`
    // exists to record.
    entry.currentDurability = Math.max(0, Math.min(entry.baseDurability, Math.floor(currentDurability)));
    this.recomputeStats(playerId, entry);
    this.syncWeaponState(playerId);
    return true;
  }

  private setEquippedWeapon(playerId: string, itemDefId: string, syncToNetwork: boolean, emitCallbacks: boolean): boolean {
    const instanceId = this.resolveInstanceId(playerId, itemDefId) ?? (this.ensureWeaponEntry(playerId, itemDefId)?.instanceId ?? null);
    if (!instanceId) return false;
    return this.equipInstance(playerId, instanceId, syncToNetwork, emitCallbacks);
  }

  private _sendEquipCommandWithThrottling(playerId: string, weaponId: string): void {
    const lastSync = this.lastEquipNetworkSync.get(playerId);
    const now = Engine.time.now();
    
    // Only send if weapon changed or enough time has passed (50ms throttle)
    if (lastSync && lastSync.weaponId === weaponId && (now - lastSync.timestamp) < 50) {
      return; // Skip, same weapon and too recent
    }
    
    this.lastEquipNetworkSync.set(playerId, { weaponId, timestamp: now });
    this.sendGameplayCommand('weapon_equip', { weaponId });
  }

  private beginReload(playerId: string, itemDefId: string, syncToNetwork: boolean, emitCallbacks: boolean): boolean {
    const weaponState = this.getInventoryEntry(playerId, itemDefId);
    if (!weaponState) return false;
    const magazineSize = weaponState.stats.magazineSize;
    if (weaponState.isReloading || magazineSize === -1) return false;
    if (weaponState.currentAmmo === magazineSize) return false;
    if (weaponState.reserveAmmo === 0) return false;

    weaponState.isReloading = true;
    weaponState.reloadTimer = weaponState.stats.reloadTime || 1.5;

    if (emitCallbacks) {
      this.emitAnimation(playerId, itemDefId, this.definitions.get(itemDefId)?.animation?.reloadClip);
      this.reloadCallbacks.forEach((callback) => callback({ playerId, weaponId: itemDefId }));
    }

    if (syncToNetwork) {
      // ─ DEATH-SPIRAL-RESILIENCE: Throttle weapon_reload to prevent spam
      this._sendReloadCommandWithThrottling(playerId, itemDefId);
    }

    this.syncWeaponState(playerId);
    return true;
  }

  private _sendReloadCommandWithThrottling(playerId: string, weaponId: string): void {
    const lastSync = this.lastReloadNetworkSync.get(playerId);
    const now = Engine.time.now();
    
    // Only send if weapon changed or enough time has passed (50ms throttle)
    if (lastSync && lastSync.weaponId === weaponId && (now - lastSync.timestamp) < 50) {
      return; // Skip, same weapon and too recent
    }
    
    this.lastReloadNetworkSync.set(playerId, { weaponId, timestamp: now });
    this.sendGameplayCommand('weapon_reload', { weaponId });
  }

  private executeShot(
    playerId: string,
    weaponId: string,
    definition: WeaponDefinition,
    weaponState: WeaponInventoryState,
    origin: Vector3,
    direction: Vector3,
    layerMask: string[] | undefined,
    options: FireExecutionOptions,
  ): boolean {
    const ammoPerShot = weaponState.stats.ammoPerShot;
    if (options.consumeAmmo && weaponState.currentAmmo > -1 && weaponState.currentAmmo < ammoPerShot) {
      if (definition.autoReload) this.beginReload(playerId, weaponId, true, true);
      return false;
    }

    const normalizedDirection = v3norm(direction);
    const stats = weaponState.stats;
    const pellets = stats.pellets;

    if (options.consumeAmmo && weaponState.currentAmmo > -1) {
      weaponState.currentAmmo = Math.max(0, weaponState.currentAmmo - stats.ammoPerShot);
    }
    if (options.setCooldown) {
      // SEMI-AUTO CLICK-RATE UNLOCK (M3): semi-auto weapons fire as fast as the
      // player can click — the only gate is `triggerConsumed` (one shot per
      // press). A 50 ms floor prevents accidental double-triggers from input
      // jitter but doesn't meaningfully limit click rate. Auto weapons keep
      // their full fire-rate cooldown.
      weaponState.fireCooldown = definition.triggerMode === 'semi'
        ? 0.05
        : 1 / Math.max(0.01, stats.fireRate);
    }

    this.fireCallbacks.forEach((callback) => callback({ shooterId: playerId, weaponId, origin, direction: normalizedDirection }));
    gameBus.emit('weaponFired', { entityId: playerId, weaponId });
    this.emitAnimation(playerId, weaponId, definition.animation?.fireClip);

    // One scratch per branch, reused across pellets. `applySpreadInto` writes
    // into it and returns the same object every time, so the loop below allocates
    // nothing beyond what the physics query itself costs.
    if (definition.fireMode === 'projectile') {
      const spreadDirection: Vector3 = { x: 0, y: 0, z: -1 };
      for (let index = 0; index < pellets; index += 1) {
        applySpreadInto(spreadDirection, normalizedDirection, stats.spread);
        this.spawnProjectile(playerId, weaponId, definition, weaponState, origin, spreadDirection);
      }
    } else {
      const hitDirection: Vector3 = { x: 0, y: 0, z: -1 };
      for (let index = 0; index < pellets; index += 1) {
        applySpreadInto(hitDirection, normalizedDirection, stats.spread);
        this.fireHitscan(playerId, weaponId, definition, weaponState, origin, hitDirection, layerMask);
      }
    }

    if (options.queueBurst && definition.fireMode === 'burst') {
      weaponState.burstRemaining = Math.max(0, (definition.burstCount ?? 3) - 1);
      weaponState.burstTimer = weaponState.burstRemaining > 0 ? (definition.burstInterval ?? 0.08) : 0;
    }

    this.syncAmmoState(playerId, weaponState.instanceId, weaponState);

    if (options.consumeAmmo && weaponState.currentAmmo === 0 && definition.autoReload) {
      this.beginReload(playerId, weaponId, true, true);
    }

    if (options.emitNetwork) {
      this.sendGameplayCommand('player_shoot', {
        weapon: weaponId,
        origin,
        direction: normalizedDirection,
        shotId: `${playerId}_${weaponId}_${++this.shotCounter}`,
        timestamp: Engine.time.now(),
      });
    }

    return true;
  }

  private fireHitscan(
    playerId: string,
    weaponId: string,
    definition: WeaponDefinition,
    weaponState: WeaponInventoryState,
    origin: Vector3,
    direction: Vector3,
    layerMask?: string[],
  ): void {
    const stats = weaponState.stats;
    const resolved = this.hitscanResolver
      ? this.hitscanResolver(playerId, weaponId, origin, direction, stats.range || 1000, layerMask)
      : this.physics.raycastFirst(origin, direction, {
          maxDistance: stats.range || 1000,
          layerMask: (layerMask as any) ?? ['enemy', 'player', 'environment'],
          ignore: [playerId],
        });

    if (resolved) {
      this.health.applyDamage(resolved.entityId, {
        amount: stats.damage,
        type: definition.damageType ?? 'bullet',
        sourceId: playerId,
      });
      this.hitCallbacks.forEach((callback) => callback({
        shooterId: playerId,
        weaponId,
        targetId: resolved.entityId,
        point: resolved.point,
        damage: stats.damage,
      }));
      // The hitscan path emitted NO `ENTITY_HIT` at all until now, which is not an
      // oversight in the sense of "nobody noticed" — it is an omission that only
      // became load-bearing once something downstream needed the impact point.
      //
      // Every other damage route already emits it: projectiles do, twice, from
      // `applyProjectileImpact`; `HealthSystem` health changes reach the mob system
      // separately. What a hitscan weapon did was apply damage and call its own
      // callbacks, so a rifle shot produced a hit marker and a damage number and
      // then went silent to every listener on the bus. The consequences were that
      // hitcan weapons never flashed the mob and never ran any listener-driven hit
      // response — which is invisible until a listener needs to know WHERE, and then
      // it is the whole feature.
      //
      // `resolved.point` is the raycast impact point, which is the best answer
      // available and is genuinely exact for the legacy raycast path. Copied, not
      // aliased, for the same reason the miss path copies `direction`: `resolved` is
      // freshly built per shot here, but the copy is free and the aliasing bug this
      // file already paid for once is not worth a second chance.
      gameBus.emit('ENTITY_HIT', {
        targetId: resolved.entityId,
        sourceId: playerId,
        amount: stats.damage,
        position: { ...resolved.point },
        // Marked so a listener can tell "a bullet arrived here" from "a rocket
        // detonated near here". The projectile path sends the projectile's own
        // position rather than a surface point, so a listener that reasons about
        // precision has to know which of the two it is looking at.
        sourceKind: 'hitscan',
      });
    } else {
      // Copied, not aliased. `direction` is the caller's per-pellet scratch
      // vector, reused on the next iteration of the pellet loop — handing it to
      // a callback by reference meant a shotgun that missed produced eight miss
      // events that all pointed at the eighth pellet by the time anything looked
      // at them, which is a very convincing bug to chase in a tracer VFX.
      this.missCallbacks.forEach((callback) => callback({ shooterId: playerId, weaponId, origin, direction: { ...direction } }));
    }
  }

  private spawnProjectile(
    playerId: string,
    weaponId: string,
    definition: WeaponDefinition,
    weaponState: WeaponInventoryState,
    origin: Vector3,
    direction: Vector3,
  ): void {
    const projectileConfig = definition.projectile;
    if (!projectileConfig) return;
    const stats = weaponState.stats;

    const projectileId = `weapon_projectile_${++this.projectileCounter}`;
    let visualEntityId: string | null = null;

    if (this.prefabSystem && definition.projectilePrefab) {
      visualEntityId = this.prefabSystem.create(definition.projectilePrefab, origin).id;
    } else if (this.entityManager) {
      const projectileEntity = this.entityManager.createEntity('WeaponProjectile', {
        position: origin,
        rotation: { x: 0, y: 0, z: 0 },
      });
      projectileEntity.addComponent({
        name: 'render',
        data: {
          meshType: definition.projectileAssetKey ? 'custom' : 'sphere',
          color: this.resolveProjectileColor(weaponId),
          geometry: definition.projectileAssetKey
            ? { assetKey: definition.projectileAssetKey }
            : { radius: Math.max(0.1, projectileConfig.radius), segments: 8 },
        },
      });
      visualEntityId = projectileEntity.id;
    }

    this.physics.addBody(projectileId, {
      shape: 'sphere',
      radius: projectileConfig.radius,
      layer: 'projectile',
      isStatic: false,
      isTrigger: true,
      isSensor: true,
    });

    const body = this.physics.getBody(projectileId);
    if (body) {
      assignVector(body.position, origin);
      body.velocity = v3scale(direction, projectileConfig.speed);
      body.gravityScale = projectileConfig.gravityScale ?? 0;
    }

    const projectile = this.projectilePool.acquire();
    projectile.id = projectileId;
    projectile.ownerId = playerId;
    projectile.weaponId = weaponId;
    assignVector(projectile.position, origin);
    assignVector(projectile.direction, direction);
    projectile.speed = projectileConfig.speed;
    projectile.gravityAcceleration = (projectileConfig.gravityScale ?? 0) * PHYSICS_CONSTANTS.PLAYER_GRAVITY;
    projectile.verticalVelocity = 0;
    // Its own body, not its damage radius. The physics body spawned just above is
    // sized from the same number, so what detonates the projectile is exactly what
    // the engine is already testing the body against.
    projectile.impactRadius = Math.max(0.1, projectileConfig.radius);
    projectile.damage = stats.damage;
    projectile.damageType = definition.damageType ?? 'bullet';
    projectile.splashRadius = stats.splashRadius;
    projectile.splashDamage = stats.splashDamage;
    projectile.lifetime = projectileConfig.lifetime;
    projectile.age = 0;
    projectile.visualEntityId = visualEntityId;

    this.projectiles.set(projectileId, projectile);
  }

/**
   * A projectile's colour.
   *
   * REACHED BY EXACTLY TEN OF THE THIRTY PRESETS, and that is the single most
   * important fact about this function. The guard in `executeShot` is
   * `if (definition.fireMode === 'projectile')`, so every hitscan and every
   * burst weapon never calls it at all — the pistol, the SMG, the assault rifle,
   * the revolver and the melee weapons do not spawn a projectile entity, which
   * means they have nothing here to colour.
   *
   * WHAT THEY GET INSTEAD is `weaponVisuals.tracerColor`, which is a per-weapon
   * field on the presentation system and is why the earlier "18 of 30 share an
   * orange" observation was about the WRONG number: it counted the fallback arm,
   * and the arms above it were largely unreachable in the first place.
   *
   * The ten that DO fly a body are the launchers, the casters and the plasma
   * weapons. Those are exactly the ones where a visible sphere matters, because
   * it is the only thing the player sees between the muzzle and the hit — so
   * these ten are the whole reason this function exists and they are listed
   * individually.
   *
   * Keyed on the raw weapon id: the id arrives from `weaponState.itemDefId`,
   * which IS the preset key by definition. An earlier version normalised it
   * through `resolveCombatWeaponKey` "in case a catalogue id arrives" — it
   * cannot, and the normaliser was a no-op that existed only to need an import.
   */
  private resolveProjectileColor(weaponId: string): number {
    switch (weaponId) {
      // ── Casters ──────────────────────────────────────────────────────────
      case 'spiritSwarmStaff':  return 0xb8f0cd;
      case 'spiritLantern':     return 0xa8f0d8;
      case 'boneCaster':        return 0xa8e8b0;
      // ── Fire ─────────────────────────────────────────────────────────────
      case 'debug_fireball':    return 0xff7a33;
      case 'flareGun':          return 0xff8e52;
      case 'flamethrower':      return 0xff8a3c;
      // ── Cold / energy ────────────────────────────────────────────────────
      case 'arcProjector':      return 0xc8b4ff;
      case 'plasmaCarbine':     return 0xb8e0ff;
      // ── Conventional ordnance. Cool grey-white, so a grenade reads as a
      //    projectile rather than as a spell. ───────────────────────────────
      case 'grenadeLauncher':   return 0xd8d8e0;
      case 'nailgun':           return 0xc8d8e8;
      default:
        // Reachable only for a weapon id that is not a preset at all — a
        // registered custom weapon. Kept, and kept warm, because the alternative
        // is a projectile with colour 0 rendering as a black dot.
        return 0xffaa55;
    }
  }

  private applyProjectileImpact(projectile: ActiveProjectile, targetId: string): void {
    if (projectile.splashRadius > 0) {
      // The pressure wave goes in FIRST, before any of the damage bookkeeping
      // below, because it is the one part of this that the frame after must not
      // miss: a splash that resolves inside a microsecond still has to look like
      // something went off. The registry advances itself per frame, so this only
      // has to state where and how big.
      triggerExplosionShockwave(
        projectile.position.x,
        projectile.position.y,
        projectile.position.z,
        projectile.splashRadius,
      );
      const targets = this.physics.overlapSphere(projectile.position, projectile.splashRadius, ['enemy', 'player']);
      let feedbackTargetId: string | null = null;
      let feedbackDamage = 0;
      for (const splashTarget of targets) {
        if (splashTarget === projectile.ownerId) continue;
        const targetBody = this.physics.getBody(splashTarget);
        if ((targetBody as any)?.isStatic) continue;  // ← DEFENSIVE: Skip static/editor objects
        const distance = v3dist(projectile.position, targetBody?.position ?? projectile.position);
        const falloff = Math.max(0, 1 - distance / projectile.splashRadius);
        const damage = projectile.splashDamage * falloff;
        const appliedDamage = this.health.applyDamage(splashTarget, { amount: damage, type: projectile.damageType, sourceId: projectile.ownerId });
        if (appliedDamage > feedbackDamage) {
          feedbackTargetId = splashTarget;
          feedbackDamage = appliedDamage;
        }
      }

      this.hitCallbacks.forEach((callback) => callback({
        shooterId: projectile.ownerId,
        weaponId: projectile.weaponId,
        targetId: feedbackTargetId ?? targetId,
        point: { ...projectile.position },
        damage: feedbackDamage,
      }));

      if (feedbackTargetId) {
        gameBus.emit('ENTITY_HIT', {
          targetId: feedbackTargetId,
          sourceId: projectile.ownerId,
          amount: feedbackDamage,
          position: { ...projectile.position },
          // The splash path reports where the PROJECTILE was, not where the surface
          // was — a listener reasoning about precision has to know which of the two it
          // is looking at, which is the entire reason this field exists.
          sourceKind: 'projectile',
        });
      }

      return;
    }

    // ← DEFENSIVE: Skip damage to static/editor objects
    const targetBody = this.physics.getBody(targetId);
    if ((targetBody as any)?.isStatic) return;

    this.health.applyDamage(targetId, { amount: projectile.damage, type: projectile.damageType, sourceId: projectile.ownerId });
    this.hitCallbacks.forEach((callback) => callback({
      shooterId: projectile.ownerId,
      weaponId: projectile.weaponId,
      targetId,
      point: { ...projectile.position },
      damage: projectile.damage,
    }));
    gameBus.emit('ENTITY_HIT', {
      targetId,
      sourceId: projectile.ownerId,
      amount: projectile.damage,
      position: { ...projectile.position },
      // Projectile position, not an impact point — see the splash emit above.
      sourceKind: 'projectile',
    });
  }

  private destroyProjectile(projectileId: string): void {
    const projectile = this.projectiles.get(projectileId);
    if (!projectile) return;
    if (projectile.visualEntityId) {
      this.entityManager?.destroyEntity(projectile.visualEntityId);
    }
    this.physics.removeBody(projectileId);
    this.projectiles.delete(projectileId);
    this.projectilePool.release(projectile);
  }

  private emitAnimation(playerId: string, weaponId: string, clip?: string): void {
    if (!clip || !this.animationSink) return;
    this.animationSink(playerId, weaponId, clip);
  }

  private sendGameplayCommand(type: string, payload: Record<string, unknown>): void {
    const network = this.systemContext?.network ?? null;
    if (network && (network.getClient() || network.getSync())) {
      network.sendCommand({ type, payload, timestamp: Engine.time.now() });
      return;
    }
    if (this.multiplayer?.connected) {
      this.multiplayer.sendGameplayCommand(type, payload);
    }
  }

  private syncAmmoState(playerId: string, instanceId: string, weaponState: WeaponInventoryState): void {
    const weaponId = weaponState.itemDefId;
    if (this.stateManager) {
      // Keyed by INSTANCE, not by definition: two rifles of the same type would
      // otherwise write their ammo onto each other.
      const base = `weapons.${playerId}.${instanceId}`;
      this.stateManager.set(`${base}.currentAmmo`, weaponState.currentAmmo);
      this.stateManager.set(`${base}.reserveAmmo`, weaponState.reserveAmmo);
      this.stateManager.set(`${base}.isReloading`, weaponState.isReloading);
    }
    this.ammoCallbacks.forEach((callback) => callback({
      entityId: playerId,
      weaponId,
      current: weaponState.currentAmmo,
      reserve: weaponState.reserveAmmo,
    }));
    // Mirror on the global event bus for HUD / audio consumers. Still keyed by
    // definition id, because InventorySystem's ammo bridge is.
    gameBus.emit('ammoChanged', {
      entityId: playerId,
      weaponId,
      current:  weaponState.currentAmmo,
      reserve:  weaponState.reserveAmmo,
      max:      weaponState.stats.magazineSize ?? weaponState.currentAmmo,
      isReloading: weaponState.isReloading,
    });
  }

  private syncWeaponState(playerId: string): void {
    const playerState = this.playerStates.get(playerId);
    if (!playerState || !this.stateManager) return;
    const equipped = playerState.equippedInstanceId
      ? playerState.weapons.get(playerState.equippedInstanceId)
      : undefined;
    this.stateManager.set(`weapons.${playerId}.equipped`, equipped?.itemDefId ?? null);
    this.stateManager.set(`weapons.${playerId}.inventory`, [...playerState.weapons.values()].map((entry) => this.cloneWeaponState(entry)));
    for (const [instanceId, weaponState] of playerState.weapons) {
      this.syncAmmoState(playerId, instanceId, weaponState);
    }
  }
}