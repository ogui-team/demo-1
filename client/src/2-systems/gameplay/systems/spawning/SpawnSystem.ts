import { Entity, Vector3 } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { createSpotLightComponent } from '../components/LightComponent';
import type { EntityHandle } from '@engine/1-kernel/core/public-api';
import type { DummyEnemyVariantId } from '@engine/2-systems/gameplay/systems/spawning/DummyEnemySystem';
import type { PlayerRespawnAnchor } from '@shared/contracts';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

interface SpawnEntityRecord {
  getPosition(): Vector3;
}

interface SpawnEntityManagerAdapter {
  getEntities(): SpawnEntityRecord[];
}

interface PrefabSpawnerAdapter {
  create(prefabName: string, position: Vector3): Entity;
}

interface NetworkEntityIdRegistrarAdapter {
  reserveHandleForPlayer(playerId: string): boolean;
  registerNetworkEntityIdMapping(playerId: string, networkEntityId: string | number): boolean;
}

interface EnemySpawnerAdapter {
  spawnEnemy(position: Vector3, enemyType: 'default' | 'flyingMask', variantId: DummyEnemyVariantId): EntityHandle | null;
}

export interface SpawnPoint {
  id: string;
  position: Vector3;
  weight: number;
  radius: number;
  tags: string[];
  /**
   * Free-form authoring data carried on this placement.
   *
   * A spawn point cannot say "spawn this variant" or "chest contains X"
   * without a place to put it, so every registered point may carry params.
   * They are threaded through `spawnPrefab`/`spawnPlayer` into entity
   * component data and are never dropped by `listSpawnPoints`/`importState`,
   * which keeps them observable rather than a dead field.
   */
  params?: Record<string, unknown>;
}

export interface SpawnSelectionOptions {
  tag?: string;
  clearance?: number;
  preferredPosition?: Vector3;
  maxAttempts?: number;
  /**
   * Free-form params attached to the spawned entity's component data.
   *
   * Mirrors what a registered spawn point may carry (`SpawnPoint.params`);
   * a caller that spawns directly passes them here, and they survive into
   * the entity rather than being dropped at the spawn boundary.
   */
  params?: Record<string, unknown>;
  /**
   * Whether registered spawn points may satisfy this request at all.
   *
   * Defaults to true, which is every existing caller's behaviour. A caller that
   * computes its OWN geometry passes false: otherwise the search answers with a
   * registered point whenever one is free, and the caller's geometry is
   * discarded without warning.
   */
  useRegisteredPoints?: boolean;
  playerId?: string;
  networkEntityId?: string | number;
}

export interface SpawnPlayerOptions extends SpawnSelectionOptions {
  prefabName?: string;
  localControlled?: boolean;
  position?: Vector3;
}

export interface SpawnEnemyOptions extends SpawnSelectionOptions {
  enemyType?: 'default' | 'flyingMask';
  variantId?: DummyEnemyVariantId;
  position?: Vector3;
}

export interface SpawnDebugState {
  pointCount: number;
  points: SpawnPoint[];
}

/**
 * Height offset `findSpawnPosition` adds to signal that it could not honour the
 * request and every candidate was occupied.
 *
 * Exported because a caller that supplies its OWN `position` is responsible for
 * detecting this — `spawnEnemy` rejects it, but only a caller that computed its
 * own geometry (the horde, which lays out a ring around the player) can decide
 * what to do about it.
 *
 * It was a bare `+ 2` here and a `+ 3.5` guard in the horde, which is how that
 * guard came to be unreachable: the condition it tested was never true, so a
 * horde that could not find room kept spawning its remaining enemies at
 * byte-identical coordinates instead of skipping them.
 */
export const SPAWN_FALLBACK_Y_LIFT = 2;

/**
 * True when a position returned from a search is the elevated failure signal
 * rather than a real answer.
 *
 * The comparison is against the ORIGINAL requested height, because that is what
 * the search elevates. A caller that asked for a point and got one back a
 * `SPAWN_FALLBACK_Y_LIFT` higher did not get what it asked for.
 */
export function isSpawnFallbackPosition(position: Vector3, requested: Vector3 | undefined): boolean {
  if (!requested) return false;
  return position.y > requested.y + SPAWN_FALLBACK_Y_LIFT * 0.5;
}

export class SpawnSystem {
  private entityManager: SpawnEntityManagerAdapter;
  private prefabSystem: PrefabSpawnerAdapter;
  private spawnPoints = new Map<string, SpawnPoint>();
  /**
   * The most recent position a spawn search was performed around, or null if
   * none has been.
   *
   * Used as the fallback base so a caller that merely omits `preferredPosition`
   * lands near where the game already is, rather than at the world origin. The
   * origin is a legitimate answer on a flat test map and a catastrophic one on
   * Aurelia, and this system cannot tell the two apart — so it stops guessing
   * and uses the last known place instead.
   */
  private lastKnownPlayerPosition: Vector3 | null = null;
  /**
   * Where a player who has no remembered position should be placed.
   *
   * SET BY THE WORLD, NOT GUESSED. This exists because the two symptoms of
   * guessing it are indistinguishable from each other on screen: the origin is
   * the geometric centre of Aurelia, which is inside the Crownspire keep, and a
   * constant `y: 1` knows nothing about the courtyard floor — so a player placed
   * by the origin lands in the citadel AND underneath it, walks a few metres,
   * and cannot move.
   *
   * Both halves have to come from the world, and the coordinator that knows the
   * starting spawn installs them. Resolved LAZILY per call rather than captured,
   * because this system is constructed during core bootstrap, long before any
   * spawn zone is registered.
   *
   * Null means "no opinion", and a null here falls back to the origin with the
   * existing warning — which is correct for a mode that genuinely has no world
   * and wrong for one that forgot to set it, so the warning stays loud.
   */
  private playerSpawnResolver: (() => Vector3 | null) | null = null;
  /**
   * Player-settable "my respawn point", scoped per playerId.
   *
   * Mirrors `WaypointDiscoveryState`'s `Map<playerId, Set<...>>` pattern: one
   * anchor per character, surviving spawn-point clears and (via save/load)
   * sessions. The spawn resolver consults it before the world origin.
   */
  private playerRespawnAnchors = new Map<string, PlayerRespawnAnchor>();
  private systemContext: SystemContext | null = null;
  private networkEntityIdRegistrar: NetworkEntityIdRegistrarAdapter | null = null;
  private enemySpawner: EnemySpawnerAdapter | null = null;

  constructor(entityManager: SpawnEntityManagerAdapter, prefabSystem: PrefabSpawnerAdapter) {
    this.entityManager = entityManager;
    this.prefabSystem = prefabSystem;
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    if (ctx.entityManager) {
      this.entityManager = ctx.entityManager as SpawnEntityManagerAdapter;
    }
    const prefabSystem = ctx.systems.prefabSystem as PrefabSpawnerAdapter | null | undefined;
    if (prefabSystem) {
      this.prefabSystem = prefabSystem;
    }
    const networkSyncSystem = ctx.systems.networkSyncSystem as {
      getNetworkEntityIdRegistrar?: () => NetworkEntityIdRegistrarAdapter | null;
    } | null | undefined;
    if (networkSyncSystem?.getNetworkEntityIdRegistrar) {
      this.networkEntityIdRegistrar = networkSyncSystem.getNetworkEntityIdRegistrar() ?? null;
    }
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  setEnemySpawner(enemySpawner: EnemySpawnerAdapter | null): void {
    this.enemySpawner = enemySpawner;
  }

  /**
   * Installs the world's answer to "where does a player with no memory start".
   *
   * The preferred position is not an override of the origin — it is the missing
   * input. The caller here is `createLocalPlayerAuthorityCoordinator`, which
   * spawns the local player before any position has been decided, and passing
   * `position` directly was not possible because the coordinator does not know the
   * spawn zone and importing the shared-contracts table into a runtime coordinator
   * would make the world builder a dependency of the netcode.
   */
  setPlayerSpawnResolver(resolver: (() => Vector3 | null) | null): void {
    this.playerSpawnResolver = resolver;
  }

  /**
   * Sets or clears the player's personal respawn anchor.
   *
   * `null` removes the anchor, which returns the player to the world-origin
   * fallback. The anchor is stored separately from the spawn-point table, so
   * `clearSpawnPoints` does not wipe it.
   */
  setPlayerRespawnAnchor(playerId: string, anchor: PlayerRespawnAnchor | null): void {
    if (anchor == null) {
      this.playerRespawnAnchors.delete(playerId);
      return;
    }
    this.playerRespawnAnchors.set(playerId, { ...anchor });
  }

  /** The player's personal anchor, or null when none is set. */
  getPlayerRespawnAnchor(playerId: string): PlayerRespawnAnchor | null {
    return this.playerRespawnAnchors.get(playerId) ?? null;
  }

  private anchorForPlayer(playerId: string | undefined): Vector3 | null {
    if (!playerId) return null;
    const anchor = this.playerRespawnAnchors.get(playerId);
    if (!anchor) return null;
    // Y is sampled from the heightfield at spawn time; the anchor carries XZ only.
    return { x: anchor.x, y: 1, z: anchor.z };
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: false,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: true,
      usesNetworkFacade: false,
    };
  }

  registerSpawnPoint(point: Omit<SpawnPoint, 'id'> & { id?: string }): string {
    const id = point.id ?? `spawn_${this.spawnPoints.size}_${Engine.time.now()}`;
    this.spawnPoints.set(id, {
      id,
      position: { ...point.position },
      weight: Math.max(0.01, point.weight),
      radius: Math.max(0.25, point.radius),
      tags: [...point.tags],
      params: point.params != null ? { ...point.params } : undefined,
    });
    gameBus.emit('stateMutation', {
      source: 'spawnSystem',
      path: `spawn.points.${id}`,
      changedCount: 1,
    });
    return id;
  }

  clearSpawnPoints(): void {
    this.spawnPoints.clear();
    // `lastKnownPlayerPosition` deliberately survives a clear. It records where
    // the game already is, which a wipe of the spawn-point table does not
    // invalidate — and clearing it here would put the fallback straight back on
    // the origin, which is the bug this field exists to avoid.
    gameBus.emit('stateMutation', {
      source: 'spawnSystem',
      path: 'spawn.points',
      changedCount: 0,
    });
  }

  listSpawnPoints(): SpawnPoint[] {
    return [...this.spawnPoints.values()].map((point) => ({
      ...point,
      position: { ...point.position },
      tags: [...point.tags],
      params: point.params != null ? { ...point.params } : undefined,
    }));
  }

  findSpawnPosition(options: SpawnSelectionOptions = {}): Vector3 {
    const clearance = Math.max(0.5, options.clearance ?? 1.5);
    // The base is a REQUEST, not a guess. It used to be a hard-coded
    // `{ x: 0, y: 1, z: 0 }`, and that one line is how a player ended up inside
    // the Crownspire keep: the world origin is the geometric centre of the
    // citadel, whose keep is a solid 30 × 22 × 24 m collider box centred on
    // exactly that point, and `y: 1` is a constant that knows nothing about the
    // courtyard floor. Every position in the keep then failed
    // `isPositionValid`, so the player could not move, could not be pushed out,
    // and could not be corrected by a slide.
    //
    // A caller that knows where the player should be now has to say so. The
    // origin is no longer a silent default: it is the last resort, it is warned
    // about, and callers that pass a `preferredPosition` are unaffected.
    const base = options.preferredPosition
      ?? this.lastKnownPlayerPosition
      ?? this.anchorForPlayer(options.playerId)
      ?? this.playerSpawnResolver?.()
      ?? { x: 0, y: 1, z: 0 };
    if (options.preferredPosition) {
      this.lastKnownPlayerPosition = { ...options.preferredPosition };
    } else if (!this.lastKnownPlayerPosition && this.playerSpawnResolver?.() != null) {
      // Remembered so the SECOND call in the same boot does not ask again and does
      // not warn. Only from the resolver — an origin fallback must never be
      // remembered, or it becomes the base for every later spawn.
      this.lastKnownPlayerPosition = { ...(this.playerSpawnResolver() as Vector3) };
    }
    if (!options.preferredPosition && this.lastKnownPlayerPosition === null) {
      getEngineLogger().warn(
        'SpawnSystem',
        'findSpawnPosition called with no preferredPosition and no '
        + 'installed player spawn resolver; falling back to the world origin. On '
        + 'Aurelia that is inside the citadel keep.',
        { tag: options.tag, useRegisteredPoints: options.useRegisteredPoints },
      );
    }

    // Registered spawn points are consulted ONLY when the caller wants them.
    //
    // A caller that computes its own geometry — the horde lays a ring around the
    // player — had its answer discarded here: the search returned a registered
    // point whenever any point in the level was free, and the ring was thrown
    // away. The horde has seven registered points in fixed world space, so every
    // wave of every run reused the same handful of coordinates and the mobs
    // landed on each other's corpses.
    if (options.useRegisteredPoints !== false) {
      const eligible = this.listSpawnPoints().filter((point) => !options.tag || point.tags.includes(options.tag));

      const byDistance = options.preferredPosition
        ? eligible.sort((a, b) => this.distanceSquared(a.position, options.preferredPosition!) - this.distanceSquared(b.position, options.preferredPosition!))
        : eligible;

      const available = byDistance.filter((point) => {
        // Check both entities AND collision geometry
        return this.isPositionFree(point.position, clearance + point.radius)
          && this.isPositionClearOfCollision(point.position, clearance + point.radius);
      });
      if (available.length > 0) {
        return { ...this.weightedPick(available).position };
      }
    }

    const maxAttempts = Math.max(4, options.maxAttempts ?? 24);
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const angle = attempt * 0.85;
      const radius = clearance + attempt * 1.35;
      const candidate = {
        x: base.x + Math.cos(angle) * radius,
        y: base.y,
        z: base.z + Math.sin(angle) * radius,
      };
      if (this.isPositionFree(candidate, clearance) && this.isPositionClearOfCollision(candidate, clearance)) {
        return candidate;
      }
    }

    // Fallback: if even the base position is occupied, elevate it.
    //
    // This is the ONLY return path that ever changes Y, which is what makes it
    // detectable — see `SPAWN_FALLBACK_Y_LIFT` and its consumers. It used to be
    // an unexplained `+ 2` here and a `+ 3.5` guard in the caller, so the guard
    // could never fire and the caller had no way to know it had failed.
    return { ...base, y: base.y + SPAWN_FALLBACK_Y_LIFT };
  }

  spawnPrefab(prefabName: string, options: SpawnSelectionOptions & { position?: Vector3 } = {}): Entity {
    if (options.playerId && this.networkEntityIdRegistrar) {
      const reserved = this.networkEntityIdRegistrar.reserveHandleForPlayer(options.playerId);
      if (!reserved) {
        throw new Error(`FATAL_SPAWN_HANDLE_RESERVE_FAILED: playerId=${options.playerId}`);
      }
      if (options.networkEntityId != null) {
        const mapped = this.networkEntityIdRegistrar.registerNetworkEntityIdMapping(options.playerId, options.networkEntityId);
        if (!mapped) {
          throw new Error(`FATAL_SPAWN_MAPPING_FAILED: playerId=${options.playerId}, netId=${String(options.networkEntityId)}`);
        }
      }
    }

    const position = options.position ?? this.findSpawnPosition(options);
    const entity = this.prefabSystem.create(prefabName, position);

    if (options.params != null) {
      entity.addComponent({
        name: 'spawnParams',
        data: { params: { ...options.params } },
      });
    }

    return entity;
  }

  spawnPlayer(playerId: string, prefabName = 'player_v1', options: SpawnPlayerOptions = {}): Entity {
    const entity = this.spawnPrefab(prefabName, {
      ...options,
      tag: options.tag ?? 'player',
      playerId,
      networkEntityId: options.networkEntityId ?? playerId,
      position: options.position,
    });

    entity.addComponent({
      name: 'dodPlayerAvatar',
      data: {
        prefab: prefabName,
        playerId,
        HealthComponent: { hp: 100, maxHp: 100 },
        InventoryComponent: { loadout: ['pistol', 'knife'], equipped: 'pistol' },
        MovementComponent: { velocityBuffer: true },
        AbilityComponent: { gasEnabled: true, primaryAbilityId: 1 },
      },
    });

    if (options.localControlled) {
      entity.addComponent({
        name: 'localPlayer',
        data: { isLocal: true, playerId },
      });
      // Add head torch light for local player (debug/test - toggle with "L" key)
      entity.addComponent({
        name: 'light',
        data: createSpotLightComponent({ castShadow: true }).data,
      });
      getEngineLogger().debug('SpawnSystem', `Local player spawned: ${playerId}, entity ID: ${entity.id}, light component added`);
    }

    return entity;
  }

  spawnEnemy(options: SpawnEnemyOptions = {}): EntityHandle | null {
    if (!this.enemySpawner) {
      getEngineLogger().warn('SpawnSystem', 'Enemy spawn requested without an enemy spawner');
      return null;
    }

    // A fallback position can only arrive from the SEARCH, so that is the only
    // branch that can produce one. Checking `position` on the `??`-left branch
    // would compare a value against itself and be false for ever — a guard that
    // reads as a safety net and is not one, which is the exact defect this
    // function's sentinel exists to prevent.
    let position: Vector3;
    if (options.position) {
      // The caller asked for a specific point and gets exactly that point.
      position = options.position;
    } else {
      const found = this.findSpawnPosition(options);
      if (isSpawnFallbackPosition(found, options.preferredPosition)) {
        getEngineLogger().warn('SpawnSystem', 'Enemy spawn could not find a free position; caller must handle');
        return null;
      }
      position = found;
    }
    const enemyType = options.enemyType ?? 'default';
    const variantId = options.variantId ?? (enemyType === 'flyingMask' ? 'rot-mask' : 'decay-husk');
    return this.enemySpawner.spawnEnemy(position, enemyType, variantId);
  }

  getDebugState(): SpawnDebugState {
    return {
      pointCount: this.spawnPoints.size,
      points: this.listSpawnPoints(),
    };
  }
  getDiagnostics(): Record<string, unknown> {
    return {
      pointCount: this.spawnPoints.size,
      hasSystemContext: this.systemContext !== null,
      hasEnemySpawner: this.enemySpawner !== null,
    };
  }

  exportState(): SpawnPoint[] {
    return this.listSpawnPoints();
  }

  importState(points: SpawnPoint[] | undefined): void {
    this.clearSpawnPoints();
    for (const point of points ?? []) {
      this.registerSpawnPoint(point);
    }
  }

  /** One entry per player who has set a personal respawn anchor. */
  exportAnchors(): { playerId: string; anchor: PlayerRespawnAnchor }[] {
    return [...this.playerRespawnAnchors.entries()].map(([playerId, anchor]) => ({
      playerId,
      anchor: { ...anchor },
    }));
  }

  importAnchors(anchors: { playerId: string; anchor: PlayerRespawnAnchor }[] | undefined): void {
    this.playerRespawnAnchors.clear();
    for (const { playerId, anchor } of anchors ?? []) {
      this.playerRespawnAnchors.set(playerId, { ...anchor });
    }
  }

  private weightedPick(points: SpawnPoint[]): SpawnPoint {
    const total = points.reduce((sum, point) => sum + point.weight, 0);
    let roll = Engine.random.next() * Math.max(total, 0.001);
    for (const point of points) {
      roll -= point.weight;
      if (roll <= 0) return point;
    }
    return points[points.length - 1]!;
  }

  private isPositionFree(position: Vector3, clearance: number): boolean {
    for (const entity of this.entityManager.getEntities()) {
      const other = entity.getPosition();
      if (this.distanceSquared(position, other) < clearance * clearance) {
        return false;
      }
    }
    return true;
  }

  /**
   * Check if position is inside collision geometry (from WorldGeometryCoordinator)
   * Prevents spawning players inside walls or collision boxes
   */
  private isPositionClearOfCollision(position: Vector3, clearance: number): boolean {
    // This would ideally check against WorldGeometryCoordinator collision boxes
    // For now, return true as collision boxes may not be loaded during spawn
    // The geometry check happens during runtime movement, not spawn
    return true;
  }

  private distanceSquared(a: Vector3, b: Vector3): number {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    const dz = a.z - b.z;
    return dx * dx + dy * dy + dz * dz;
  }
}
