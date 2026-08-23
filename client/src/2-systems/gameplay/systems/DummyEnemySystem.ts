/**
 * DummyEnemySystem.ts
 * ═════════════════════════════════════════════════════════════════════════════
 * 
 * v0.2.5 Gameplay: Spawn dummy enemies that take damage, navigate, and move smoothly
 * 
 * - Call spawnDummy(position) to create individual dummies
 * - Call spawnArmyFromBlob(count) for FROSTBITE zero-allocation batch spawning
 * - Enemies have health backed by kernel buffer
 * - Enemies can be damaged via damage events
 * - Enemies die when health reaches 0
 * - Enemies are rendered as 2D sprites or 3D prefabs in the game world
 */

import * as Engine from '../../../0-foundation/foundation/Engine';
import { gameBus, setInvisible } from '@engine/1-kernel/core/public-api';
import type { EntityHandle, SimulationKernel } from '@engine/1-kernel/core/public-api';
import { createAIControllerComponent } from '../game/components/AIControllerComponent';
import { createBoxCollider } from '../game/components/ColliderComponent';
import { BinaryEntityTemplate } from './BinaryEntityTemplate';
import type { SpriteComponentData } from '../../../4-runtime/ui/2d/TwoDTypes';
import type { Vector3 as Vec3 } from '@shared/contracts';

interface DummyHealthSystemAdapter {
  get(entityId: string): { hp: number; maxHp: number; isDead?: boolean } | undefined;
  register(entityId: string, config?: { maxHp?: number; revivable?: boolean }): { hp: number; maxHp: number };
  syncVitals?(entityId: string, vitals: { hp?: number; maxHp?: number }): void;
  unregister?(entityId: string): void;
  applyDamage?(targetId: string, opts: { amount: number; type?: string; sourceId?: string }): number;
}

interface DummyPhysicsBodyAdapter {
  position: { x: number; y: number; z: number };
}

interface DummyPhysicsSystemAdapter {
  addBody(id: string, config: { shape: 'aabb' | 'sphere'; halfExtents?: { x: number; y: number; z: number }; radius?: number; layer?: string; isStatic?: boolean; isTrigger?: boolean; isSensor?: boolean }): void;
  getBody(id: string): DummyPhysicsBodyAdapter | undefined;
  removeBody(id: string): void;
}

interface DummyPathfindingAdapter {
  findPath(start: Vec3, end: Vec3): Vec3[];
  isWalkableWorld?(position: Vec3): boolean;
}

interface DummyCollisionAuthorityAdapter {
  batchUpsertDynamicColliders(entries: Array<{ id: string; position: Vec3; halfExtents: Vec3 }>): void;
  removeDynamicCollider(id: string): void;
}

export type DummyEnemyVariantId = 'decay-husk' | 'canopy-stalker' | 'rot-mask';

interface DummyEnemyVariantDefinition {
  maxHealth: number;
  moveSpeed: number;
  renderColor: number;
  emissive: number;
  emissiveIntensity: number;
  hitFlash: number;
  scale: { x: number; y: number; z: number };
  geometry: { width: number; height: number; depth: number };
  meshType: 'dummyPrefab' | 'flyingMaskPrefab';
  projectileColor?: number;
  projectileEmissive?: number;
}

const DUMMY_ENEMY_VARIANTS: Record<DummyEnemyVariantId, DummyEnemyVariantDefinition> = {
  'decay-husk': {
    maxHealth: 58,
    moveSpeed: 2.18,
    renderColor: 0x6d7f58,
    emissive: 0x23311f,
    emissiveIntensity: 0.56,
    hitFlash: 0xd7efad,
    scale: { x: 1.05, y: 1.08, z: 1.05 },
    geometry: { width: 0.44, height: 1.1, depth: 0.34 },
    meshType: 'dummyPrefab',
  },
  'canopy-stalker': {
    maxHealth: 64,
    moveSpeed: 2.68,
    renderColor: 0x3f7d4f,
    emissive: 0x173621,
    emissiveIntensity: 0.66,
    hitFlash: 0xbde7a4,
    scale: { x: 0.96, y: 1.02, z: 0.96 },
    geometry: { width: 0.39, height: 1.02, depth: 0.3 },
    meshType: 'dummyPrefab',
  },
  'rot-mask': {
    maxHealth: 72,
    moveSpeed: 0,
    renderColor: 0x848b5b,
    emissive: 0x2f4528,
    emissiveIntensity: 0.82,
    hitFlash: 0xe1f1b8,
    scale: { x: 1.08, y: 1.08, z: 1.08 },
    geometry: { width: 0.46, height: 1.0, depth: 0.24 },
    meshType: 'flyingMaskPrefab',
    projectileColor: 0xd0dc78,
    projectileEmissive: 0x7ea84b,
  },
};

function getDummyEnemyVariant(variantId: DummyEnemyVariantId): DummyEnemyVariantDefinition {
  return DUMMY_ENEMY_VARIANTS[variantId] ?? DUMMY_ENEMY_VARIANTS['decay-husk'];
}

export interface DummyEnemy {
  handle: EntityHandle;
  denseIndex: number;
  position: [number, number, number];
  baseY: number; // Base Y position for idle-bob calculations (CRITICAL FIX)
  isDead: boolean;
  createdAt: number;
  hitFlashTimer: number;
  deathTimer: number;
  corpseBlockerTimer?: number;
  visualEntityId?: string | null;
  visualEntity?: any; // Reference to entityManager entity
  variantId: DummyEnemyVariantId;
  meleeCooldown?: number; // seconds until next melee hit
  armL?: any;            // left arm pivot (THREE.Object3D) for animation
  armR?: any;            // right arm pivot (THREE.Object3D) for animation
  path?: Vec3[];         // current A* waypoints
  pathIndex?: number;    // index into path array
  pathRefreshTimer?: number; // countdown until next path recalculation
  pendingCleanup?: boolean;
  sourceSpawnerId?: string;
  enemyType?: string;
  orbitPhase?: number;
  orbitRadius?: number;
  shootTimer?: number;
  shotEffectEntityId?: string | null;
}

export class DummyEnemySystem {
  private kernel: SimulationKernel;
  private dummies: Map<EntityHandle, DummyEnemy> = new Map();
  private pendingKernelCleanupHandles: EntityHandle[] = [];
  private idleBobTime: number = 0; // Accumulator for sine-wave bobbing
  private idleBobActive: boolean = false; // Enable/disable bobbing
  private readonly IDLE_BOB_FREQUENCY = 2.0; // Hz (cycles per second)
  private readonly IDLE_BOB_AMPLITUDE = 0.5; // World units vertical bob
  private entityManager: any = null; // Reference to EntityManager for rendering
  private healthSystem: DummyHealthSystemAdapter | null = null;
  private physicsSystem: DummyPhysicsSystemAdapter | null = null;
  private kernelInitialized: boolean = false; // WATCHDOG: Track kernel readiness
  localPlayerId: string | null = null; // Authoritative playerId key used by HealthSystem (public for debug menu)
  private localPlayerIdResolver: (() => string | null) | null = null; // Fallback resolver for active player ID
  private pathfindingSystem: DummyPathfindingAdapter | null = null;
  private collisionAuthoritySystem: DummyCollisionAuthorityAdapter | null = null;
  private spawnPointCooldowns: Map<string, number> = new Map();
  private spawnerCooldowns: Map<string, number> = new Map();
  private navMeshInitApplied: Set<string> = new Set();
  private markerVisibilityByEntityId: Map<string, boolean> = new Map();

  // Flying Mask projectile variables & constants
  private projectileEffects: Array<{
    entityId: string;
    age: number;
    lifetime: number;
    start: [number, number, number];
    end: [number, number, number];
    targetPlayerId: string | null;
    sourceId: string;
    impactRadius: number;
  }> = [];

  private readonly FLYING_MASK_ORBIT_SPEED = 0.8;
  private readonly FLYING_MASK_BASE_HEIGHT = 1.2;
  private readonly FLYING_MASK_SHOOT_INTERVAL_MIN = 3.0;
  private readonly FLYING_MASK_SHOOT_INTERVAL_MAX = 6.0;
  private readonly FLYING_MASK_PROJECTILE_LIFETIME = 2.0;
  private readonly FLYING_MASK_DAMAGE = 10;

  constructor(kernel: SimulationKernel, entityManager?: any) {
    this.kernel = kernel;
    this.entityManager = entityManager || null;
    this.kernelInitialized = !!kernel && !!kernel.positions && !!kernel.velocities; // WATCHDOG CHECK

    // CRITICAL: Expose system globally so EntityRenderer can discover the kernel
    (globalThis as any).__dummyEnemySystem = this;

    // REGISTER WITH SIMULATION KERNEL SO TICKONCE RUNS THIS SYSTEM'S UPDATE LOOP
    if (this.kernel && typeof this.kernel.setDummyEnemySystem === 'function') {
      this.kernel.setDummyEnemySystem(this);
    }

    // Capture the authoritative player ID as soon as the local player is actualized.
    gameBus.on('LOCAL_PLAYER_ACTUALIZED', ({ playerId }) => {
      if (playerId) this.localPlayerId = playerId;
    });

    // Subscribe to damage events to track deaths
    (gameBus as any).on('ENTITY_TOOK_DAMAGE', (payload: any) => {
      this.onEntityTookDamage(payload);
    });
    (gameBus as any).on('healthChanged', (payload: any) => {
      this.onHealthChanged(payload);
    });
    (gameBus as any).on('ENTITY_HIT', (payload: any) => {
      this.onEntityHit(payload);
    });
    gameBus.on('hordeClearEnemiesRequested', () => {
      this.clearAll();
    });

    // Subscribe to adopted prefab spawn events to link custom/tropical mesh visuals
    gameBus.on('HORDE_PREFAB_SPAWNED', (payload: { handle: EntityHandle; entityId: string }) => {
      if (payload && payload.handle !== undefined && payload.entityId) {
        this.adoptPrefabVisualEntity(payload.handle, payload.entityId);
      }
    });

    console.log('[DummyEnemySystem] Initialized', { kernelInitialized: this.kernelInitialized });
  }

  /**
   * Satisfies SpawnSystem's EnemySpawnerAdapter interface
   */
  spawnEnemy(
    position: Vec3,
    enemyType: 'default' | 'flyingMask',
    variantId: DummyEnemyVariantId,
    spawnSource?: string,
  ): EntityHandle | null {
    return this.spawnDummy(position.x, position.y, position.z, variantId, spawnSource);
  }

  setEntityManager(entityManager: any): void {
    this.entityManager = entityManager || null;
    if (!this.entityManager) {
      return;
    }

    for (const dummy of this.dummies.values()) {
      if (!dummy.visualEntity) {
        this.createVisualEntity(dummy, dummy.handle, dummy.denseIndex);
      }
    }
  }

  setHealthSystem(healthSystem: DummyHealthSystemAdapter | null): void {
    this.healthSystem = healthSystem ?? null;
    if (!this.healthSystem) {
      return;
    }

    for (const dummy of this.dummies.values()) {
      this.registerDummyCombatState(dummy);
    }
  }

  setPhysicsSystem(physicsSystem: DummyPhysicsSystemAdapter | null): void {
    this.physicsSystem = physicsSystem ?? null;
    if (!this.physicsSystem) {
      return;
    }

    for (const dummy of this.dummies.values()) {
      this.ensureDummyPhysicsBody(dummy);
    }
  }

  setPathfindingSystem(ps: DummyPathfindingAdapter | null): void {
    this.pathfindingSystem = ps ?? null;
  }

  setCollisionAuthoritySystem(cas: DummyCollisionAuthorityAdapter | null): void {
    this.collisionAuthoritySystem = cas ?? null;
  }

  clearAll(): void {
    for (const dummy of this.dummies.values()) {
      this.disposeDummyVisuals(dummy);
      if (this.kernel.entities.getDenseIndex(dummy.handle) >= 0) {
        this.kernel.destroyEntity(dummy.handle);
      }
    }

    for (const effect of this.projectileEffects) {
      this.entityManager?.destroyEntity?.(effect.entityId);
    }

    this.projectileEffects = [];
    this.pendingKernelCleanupHandles = [];
    this.dummies.clear();
    this.spawnPointCooldowns.clear();
    this.spawnerCooldowns.clear();
    this.navMeshInitApplied.clear();
    this.markerVisibilityByEntityId.clear();
  }

  /**
   * Provide a fallback resolver for the active player ID.
   * Called when LOCAL_PLAYER_ACTUALIZED has not yet fired (e.g. early frames).
   */
  setLocalPlayerIdResolver(resolver: () => string | null): void {
    this.localPlayerIdResolver = resolver;
  }

  /** Resolve the health-system key for the local player. */
  private resolveLocalPlayerId(): string | null {
    return this.localPlayerId ?? this.localPlayerIdResolver?.() ?? null;
  }

  private resolveLocalDamageTarget(localPlayerEntityId: string | null): string | null {
    const candidates = [this.resolveLocalPlayerId(), localPlayerEntityId];

    for (const candidate of candidates) {
      if (candidate && this.healthSystem?.get(candidate)) {
        return candidate;
      }
    }

    return candidates.find((candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0) ?? null;
  }

  getVisualEntityId(handle: EntityHandle): string | null {
    return this.dummies.get(handle)?.visualEntityId ?? null;
  }

  /**
   * Adopt an externally-spawned prefab entity as this dummy's visual.
   */
  adoptPrefabVisualEntity(handle: EntityHandle, prefabEntityId: string): boolean {
    const dummy = this.dummies.get(handle);
    if (!dummy) {
      console.warn('[DummyEnemySystem] adoptPrefabVisualEntity: no dummy for handle', handle);
      return false;
    }
    if (dummy.visualEntityId) {
      console.warn('[DummyEnemySystem] adoptPrefabVisualEntity: dummy already has visualEntityId', dummy.visualEntityId);
      return false;
    }
    dummy.visualEntityId = prefabEntityId;
    if (this.entityManager) {
      dummy.visualEntity = this.entityManager.getEntity?.(prefabEntityId) ?? null;
    }
    this.registerDummyCombatState(dummy);
    this.ensureDummyPhysicsBody(dummy);
    console.log('[DummyEnemySystem] Adopted prefab visual', prefabEntityId, 'for handle', handle);
    return true;
  }

  private getKernelPosition(denseIndex: number, fallbackY = 1): [number, number, number] {
    const readBuffer = this.kernel.positions?.getReadBuffer?.();
    if (!readBuffer) {
      return [0, fallbackY, 0];
    }

    const baseIndex = denseIndex * 3;
    return [
      readBuffer[baseIndex] ?? 0,
      readBuffer[baseIndex + 1] ?? fallbackY,
      readBuffer[baseIndex + 2] ?? 0,
    ];
  }

  /**
   * Spawn a dummy enemy at world position
   */
  spawnDummy(
    x: number,
    y: number,
    z: number,
    variantId: DummyEnemyVariantId = 'decay-husk',
    sourceSpawnerId?: string,
  ): EntityHandle | null {
    if (!this.kernelInitialized || !this.kernel.positions || !this.kernel.velocities) {
      console.error('[DummyEnemySystem] Kernel not initialized');
      return null;
    }

    const handle = this.kernel.createEntity(x, y, z);
    if (handle === null) {
      console.error('[DummyEnemySystem] Failed to create entity');
      return null;
    }

    const denseIndex = this.kernel.entities.getDenseIndex(handle);
    const variant = getDummyEnemyVariant(variantId);

    this.kernel.healths.setMaxHealth(denseIndex, variant.maxHealth);
    this.kernel.healths.setHealth(denseIndex, variant.maxHealth);

    const dummy: DummyEnemy = {
      handle,
      denseIndex,
      position: [x, y, z],
      baseY: y,
      isDead: false,
      createdAt: Engine.time.now(),
      hitFlashTimer: 0,
      deathTimer: 0,
      corpseBlockerTimer: 0,
      visualEntityId: null,
      variantId,
      meleeCooldown: 0,
      path: [],
      pathIndex: 0,
      pathRefreshTimer: 0,
      sourceSpawnerId,
    };

    if (variantId === 'rot-mask') {
      dummy.orbitPhase = Engine.random.next() * Math.PI * 2;
      dummy.orbitRadius = 3.2 + Engine.random.next() * 1.5;
      dummy.shootTimer = 1.5 + Engine.random.next() * 3.0;
    }

    this.dummies.set(handle, dummy);

    console.log('[DummyEnemySystem] Dummy spawned:', {
      handle,
      position: [x, y, z],
      baseY: y,
      health: variant.maxHealth,
      variantId,
    });

    (gameBus as any).emit('DUMMY_SPAWNED', {
      handle,
      position: [x, y, z],
    });

    if (this.entityManager && sourceSpawnerId !== 'prefab') {
      this.createVisualEntity(dummy, handle, denseIndex);
    }

    return handle;
  }

  /**
   * Update all dummy entities with Idle-Bob animation.
   */
  update(dt: number): void {
    // DOD enemies can be restored before the ECS manager is wired during a
    // play/editor transition. Materialize missing visuals on the next frame.
    if (this.entityManager) {
      for (const dummy of this.dummies.values()) {
        if (!dummy.visualEntity) {
          this.createVisualEntity(dummy, dummy.handle, dummy.denseIndex);
        }
      }
    }

    if (!this.kernelInitialized || this.dummies.size === 0) {
      return;
    }

    if (!this.kernel.positions || !this.kernel.velocities) {
      console.warn('[DummyEnemySystem] Buffers unavailable during update');
      return;
    }

    if (this.idleBobActive) {
      this.idleBobTime += dt;
    }

    this.processPrefabSpawners(dt);
    this.updateProjectileEffects(dt);

    const posBuffer = this.kernel.positions.getWriteBuffer();
    const readBuffer = this.kernel.positions.getReadBuffer();
    const velBuffer = this.kernel.velocities.getBuffer();

    const waveFreq = this.IDLE_BOB_FREQUENCY;
    const waveAmp = this.IDLE_BOB_AMPLITUDE;
    const phase = this.idleBobTime * Math.PI * 2 * waveFreq;

    const yOffset = this.idleBobActive ? Math.sin(phase) * waveAmp : 0;
    const yVelocity = this.idleBobActive ? Math.cos(phase) * waveAmp * 2 * Math.PI * waveFreq : 0;
    const localPlayer = Engine.getEntityManager()?.getEntities().find((entity) => entity.hasComponent('localPlayer')) ?? null;
    let localPlayerPosition = localPlayer?.getPosition() ?? null;

    if (!localPlayerPosition) {
      try {
        const runtimePlayerId = this.resolveLocalPlayerId();
        if (runtimePlayerId && this.kernel && this.kernel.entities && typeof this.kernel.entities.getHandleByNetworkId === 'function') {
          const playerHandle = this.kernel.entities.getHandleByNetworkId(runtimePlayerId);
          if (playerHandle != null) {
            const dense = this.kernel.entities.getDenseIndex(playerHandle);
            if (dense >= 0 && this.kernel.positions && typeof this.kernel.positions.getReadBuffer === 'function') {
              const rb = this.kernel.positions.getReadBuffer();
              const base = dense * 3;
              localPlayerPosition = {
                x: rb[base] ?? 0,
                y: rb[base + 1] ?? 1,
                z: rb[base + 2] ?? 0,
              };
            }
          }
        }
      } catch (err) {
        // ignore
      }
    }

    const liveDummyPositions: Array<[number, number]> = [];
    for (const d of this.dummies.values()) {
      if (!d.isDead || (d.corpseBlockerTimer ?? 0) > 0) {
        const di = this.kernel.entities.getDenseIndex(d.handle);
        if (di >= 0) {
          const bp = di * 3;
          liveDummyPositions.push([readBuffer[bp], readBuffer[bp + 2]]);
        } else {
          liveDummyPositions.push([d.position[0], d.position[2]]);
        }
      }
    }

    const casEntries: Array<{ id: string; position: Vec3; halfExtents: Vec3 }> = [];

    let updateCount = 0;
    for (const dummy of this.dummies.values()) {
      if (dummy.isDead) {
        this.updateDeathFeedback(dummy, dt);
        continue;
      }

      const denseIndex = this.kernel.entities.getDenseIndex(dummy.handle);
      if (denseIndex < 0) {
        continue;
      }

      dummy.denseIndex = denseIndex;
      const basePos = denseIndex * 3;
      const baseVel = denseIndex * 3;

      if (dummy.variantId === 'rot-mask') {
        this.updateFlyingMask(
          dummy,
          dt,
          localPlayerPosition,
          posBuffer,
          readBuffer,
          velBuffer,
          basePos,
          baseVel,
          yVelocity
        );
        updateCount++;
        continue;
      }

      const aiController = dummy.visualEntity?.getComponent?.('aiController')?.data as { targetPosition?: { x: number; y: number; z: number } } | undefined;

      const curX = readBuffer[basePos];
      const curZ = readBuffer[basePos + 2];
      let moveVelX = 0;
      let moveVelZ = 0;
      let chaseVelX = 0;
      let chaseVelZ = 0;

      if (localPlayerPosition) {
        if (aiController) aiController.targetPosition = { ...localPlayerPosition };
        const variant = getDummyEnemyVariant(dummy.variantId);

        dummy.pathRefreshTimer = (dummy.pathRefreshTimer ?? 0) - dt;
        if ((dummy.pathRefreshTimer ?? 0) <= 0 && this.pathfindingSystem) {
          dummy.path = this.pathfindingSystem.findPath(
            { x: curX, y: dummy.baseY, z: curZ },
            localPlayerPosition,
          );
          dummy.pathIndex = 0;

          // OPTIMIZATION: Scale pathfinding refresh intervals by density to prevent CPU spikes
          const scaleFactor = Math.max(1.0, this.dummies.size / 15.0);
          dummy.pathRefreshTimer = (0.5 + Engine.random.next() * 0.2) * scaleFactor;
        }

        let targetX = localPlayerPosition.x;
        let targetZ = localPlayerPosition.z;
        const path = dummy.path;
        if (path && path.length > 0 && (dummy.pathIndex ?? 0) < path.length) {
          const wp = path[dummy.pathIndex ?? 0];
          const wpDist = Math.sqrt((wp.x - curX) ** 2 + (wp.z - curZ) ** 2);
          if (wpDist < 0.6) {
            dummy.pathIndex = (dummy.pathIndex ?? 0) + 1;
          }
          const safeIdx = Math.min(dummy.pathIndex ?? 0, path.length - 1);
          targetX = path[safeIdx].x;
          targetZ = path[safeIdx].z;
        }

        const toX = targetX - curX;
        const toZ = targetZ - curZ;
        const dist = Math.sqrt(toX * toX + toZ * toZ);
        if (dist > 1.0) {
          const spd = variant.moveSpeed;
          chaseVelX = (toX / dist) * spd;
          chaseVelZ = (toZ / dist) * spd;
          moveVelX = chaseVelX;
          moveVelZ = chaseVelZ;
        }
      }

      // OPTIMIZATION: Only run boid separation if the active dummy count is low (< 64)
      // to avoid nested loop O(N^2) CPU thrashing and extreme game lag.
      if (liveDummyPositions.length > 0 && liveDummyPositions.length < 64) {
        const SEP_RADIUS = 0.95;
        const SEP_STRENGTH = 3.5;
        for (const [ox, oz] of liveDummyPositions) {
          const dx = curX - ox;
          const dz = curZ - oz;
          const d2 = dx * dx + dz * dz;
          if (d2 > 0.0001 && d2 < SEP_RADIUS * SEP_RADIUS) {
            const d = Math.sqrt(d2);
            const push = (SEP_RADIUS - d) / SEP_RADIUS * SEP_STRENGTH;
            moveVelX += (dx / d) * push;
            moveVelZ += (dz / d) * push;
          }
        }
      }

      const nextX = curX + moveVelX * dt;
      const nextY = dummy.baseY + yOffset;
      const nextZ = curZ + moveVelZ * dt;

      // STUCK PREVENTION / NAVMESH FALLBACK
      if (this.pathfindingSystem?.isWalkableWorld) {
        const separatedCandidate = { x: nextX, y: dummy.baseY, z: nextZ };
        if (!this.pathfindingSystem.isWalkableWorld(separatedCandidate)) {
          const chaseOnlyCandidate = { x: curX + chaseVelX * dt, y: dummy.baseY, z: curZ + chaseVelZ * dt };
          if (this.pathfindingSystem.isWalkableWorld(chaseOnlyCandidate)) {
            moveVelX = chaseVelX;
            moveVelZ = chaseVelZ;
          } else {
            // FALLBACK: If walkable check blocks both options, the zombie is likely off-navmesh.
            // Chase directly at a slower speed to prevent the zombie from freezing entirely.
            moveVelX = chaseVelX * 0.35;
            moveVelZ = chaseVelZ * 0.35;
            dummy.pathRefreshTimer = 0;
          }
        }
      }

      const resolvedNextX = curX + moveVelX * dt;
      const resolvedNextZ = curZ + moveVelZ * dt;

      posBuffer[basePos] = resolvedNextX;
      posBuffer[basePos + 1] = nextY;
      posBuffer[basePos + 2] = resolvedNextZ;

      velBuffer[baseVel] = moveVelX;
      velBuffer[baseVel + 1] = yVelocity;
      velBuffer[baseVel + 2] = moveVelZ;

      dummy.position[0] = resolvedNextX;
      dummy.position[1] = nextY;
      dummy.position[2] = resolvedNextZ;
      dummy.hitFlashTimer = Math.max(0, dummy.hitFlashTimer - dt);
      dummy.meleeCooldown = Math.max(0, (dummy.meleeCooldown ?? 0) - dt);

      if (dummy.visualEntityId) {
        casEntries.push({ id: dummy.visualEntityId, position: { x: resolvedNextX, y: nextY, z: resolvedNextZ }, halfExtents: { x: 0.45, y: 0.9, z: 0.45 } });
        const physBody = this.physicsSystem?.getBody(dummy.visualEntityId);
        if (physBody) {
          physBody.position = { x: resolvedNextX, y: nextY + 0.38, z: resolvedNextZ };
        }
      }

      // Melee damage: hurt the local player when close enough
      if (localPlayerPosition && dummy.meleeCooldown === 0) {
        const dx = localPlayerPosition.x - resolvedNextX;
        const dz = localPlayerPosition.z - resolvedNextZ;
        const distSq = dx * dx + dz * dz;
        if (distSq < 1.8 * 1.8) {
          const healthTarget = this.resolveLocalDamageTarget(localPlayer?.id ?? null);
          const MELEE_DAMAGE = 8;
          let dealt = 0;
          if (healthTarget && this.healthSystem?.applyDamage) {
            dealt = this.healthSystem.applyDamage(healthTarget, {
              amount: MELEE_DAMAGE,
              type: 'melee',
              sourceId: dummy.visualEntityId ?? 'enemy_zombie',
            });
          } else {
            (gameBus as any).emit('APPLY_DAMAGE_REQUESTED', {
              targetId: healthTarget ?? this.resolveLocalPlayerId() ?? localPlayer?.id,
              damageAmount: MELEE_DAMAGE,
              damageType: 'melee',
              sourceId: dummy.visualEntityId ?? 'enemy_zombie',
            });
            dealt = MELEE_DAMAGE;
          }
          dummy.meleeCooldown = 1.2;
          if (dealt > 0 || !healthTarget) {
            (gameBus as any).emit('ENEMY_MELEE_HIT', {
              sourceId: dummy.visualEntityId ?? 'enemy_zombie',
              targetId: healthTarget,
              damage: dealt,
              position: { x: resolvedNextX, y: nextY, z: resolvedNextZ },
            });
          }
          console.log('[DummyEnemySystem] Melee hit → target:', healthTarget, 'dealt:', dealt);
        }
      }

      updateCount++;
    }

    if (this.collisionAuthoritySystem && casEntries.length > 0) {
      this.collisionAuthoritySystem.batchUpsertDynamicColliders(casEntries);
    }

    if (Engine.random.next() < 0.016 && updateCount > 0) {
      console.log(`[DummyEnemySystem] Updated ${updateCount}/${this.dummies.size} dummies with idle-bob (offset: ${yOffset.toFixed(3)})`);
    }

    const readPosBuffer = this.kernel.positions.getReadBuffer();
    for (const dummy of this.dummies.values()) {
      if (dummy.isDead || !dummy.visualEntity) continue;

      try {
        const denseIndex = this.kernel.entities.getDenseIndex(dummy.handle);
        if (denseIndex < 0) {
          continue;
        }
        dummy.denseIndex = denseIndex;
        const basePos = denseIndex * 3;

        const posX = readPosBuffer[basePos];
        const posY = readPosBuffer[basePos + 1];
        const posZ = readPosBuffer[basePos + 2];

        // Face the local player each frame
        let rotY = 0;
        if (localPlayerPosition) {
          const dx = localPlayerPosition.x - posX;
          const dz = localPlayerPosition.z - posZ;
          rotY = Math.atan2(dx, dz);
        }

        let positionUpdated = false;

        // Strategy A: Direct standard Entity state methods
        if (typeof dummy.visualEntity.setPosition === 'function') {
          dummy.visualEntity.setPosition({ x: posX, y: posY, z: posZ });
          positionUpdated = true;
        } else if (dummy.visualEntity.position && typeof dummy.visualEntity.position.set === 'function') {
          dummy.visualEntity.position.set(posX, posY, posZ);
          positionUpdated = true;
        }

        if (typeof dummy.visualEntity.setRotation === 'function') {
          dummy.visualEntity.setRotation({ x: 0, y: rotY, z: 0 });
        } else if (dummy.visualEntity.rotation && typeof dummy.visualEntity.rotation.set === 'function') {
          dummy.visualEntity.rotation.set(0, rotY, 0);
        }

        // Strategy B: Fallback to transform model if present
        if (!positionUpdated && typeof dummy.visualEntity.getTransform === 'function') {
          const transform = dummy.visualEntity.getTransform();
          if (transform && transform.position) {
            transform.position.x = posX;
            transform.position.y = posY;
            transform.position.z = posZ;

            if (!transform.rotation) transform.rotation = { x: 0, y: 0, z: 0 };
            transform.rotation.y = rotY;
            
            if (typeof dummy.visualEntity.setTransform === 'function') {
              dummy.visualEntity.setTransform(transform);
            }
          }
        }

        // ────────────────────────────────────────────────────────
        // DIRECT MESH TRANSFORM SYNCHRONIZATION
        // ────────────────────────────────────────────────────────
        if (dummy.visualEntityId) {
          const mesh = Engine.getEntityRenderer()?.getMeshForEntity(dummy.visualEntityId);
          if (mesh) {
            mesh.position.set(posX, posY, posZ);
            mesh.rotation.set(0, rotY, 0);
          }
        }
        // ────────────────────────────────────────────────────────

        // Update physics body positions in the engine adapter
        const body = dummy.visualEntityId && this.physicsSystem
          ? this.physicsSystem.getBody(dummy.visualEntityId)
          : undefined;
        if (body) {
          body.position = {
            x: posX,
            y: posY + 0.38,
            z: posZ,
          };
        }
        
        this.applyHitFeedback(dummy);

        if (dummy.armL || dummy.armR) {
          const t = Engine.time.now() / 1000;
          if (dummy.armL) (dummy.armL as any).rotation.x = -Math.PI * 0.75 + Math.sin(t * 3.5) * 0.18;
          if (dummy.armR) (dummy.armR as any).rotation.x = -Math.PI * 0.75 + Math.sin(t * 3.5 + Math.PI) * 0.18;
        }
      } catch (error) {
        if (Engine.random.next() < 0.005) {
          console.error('[DummyEnemySystem] Error during visual entity position sync:', error);
        }
      }
    }

    this.flushPendingKernelCleanupHandles();
  }

  private processPrefabSpawners(dt: number): void {
    const entities = this.entityManager?.getEntities?.();
    if (!entities) {
      return;
    }

    for (const entity of entities as Array<any>) {
      const entityId = typeof entity?.id === 'string' ? entity.id : null;
      if (!entityId) {
        continue;
      }

      const navMeshInit = entity.getComponent?.('navMeshInit')?.data as Record<string, unknown> | undefined;
      if (navMeshInit && !this.navMeshInitApplied.has(entityId)) {
        const shouldRebuild = navMeshInit.rebuildOnLoad !== false;
        if (shouldRebuild && this.pathfindingSystem && typeof (this.pathfindingSystem as any).rebuildNavMesh === 'function') {
          (this.pathfindingSystem as any).rebuildNavMesh();
        }
        if (navMeshInit.once !== false) {
          this.navMeshInitApplied.add(entityId);
        }
      }

      const spawnPoint = entity.getComponent?.('enemySpawnPoint')?.data as Record<string, unknown> | undefined;
      const spawner = entity.getComponent?.('enemySpawner')?.data as Record<string, unknown> | undefined;
      const hasMarkerRole = !!(spawnPoint || spawner || navMeshInit);
      if (hasMarkerRole) {
        const hideInPlay = this.readBoolean(
          spawnPoint?.hideInPlay ?? spawner?.hideInPlay ?? navMeshInit?.hideInPlay,
          true,
        );
        this.applyMarkerVisibility(entity, entityId, hideInPlay);
      }
      if (spawnPoint) {
        const cooldown = Math.max(0, (this.spawnPointCooldowns.get(entityId) ?? 0) - dt);
        this.spawnPointCooldowns.set(entityId, cooldown);
        const maxAlive = this.readPositiveInt(spawnPoint.maxAlive, 1);
        if (this.countAliveFromSource(entityId) < maxAlive && cooldown <= 0) {
          const center = entity.getPosition?.() ?? { x: 0, y: 1, z: 0 };
          const radius = this.readNumber(spawnPoint.spawnRadius, 0);
          const position = this.randomPointAround(center, radius);
          const variantId = this.readVariantId(spawnPoint.variantId);
          this.spawnDummy(position.x, position.y, position.z, variantId, entityId);
          this.spawnPointCooldowns.set(entityId, Math.max(0.25, this.readNumber(spawnPoint.respawnDelaySec, 5)));
        }
      }

      if (spawner) {
        const cooldown = Math.max(0, (this.spawnerCooldowns.get(entityId) ?? 0) - dt);
        this.spawnerCooldowns.set(entityId, cooldown);
        const maxAlive = this.readPositiveInt(spawner.maxAlive, 6);
        if (this.countAliveFromSource(entityId) >= maxAlive || cooldown > 0) {
          continue;
        }

        const center = entity.getPosition?.() ?? { x: 0, y: 1, z: 0 };
        const radius = this.readNumber(spawner.spawnRadius, 8);
        const position = this.randomPointAround(center, radius);
        const pick = this.pickSpawnerEntry(spawner.enemyPool);
        const variantId = this.readVariantId(pick.variantId);
        this.spawnDummy(position.x, position.y, position.z, variantId, entityId);

        const interval = Math.max(0.25, this.readNumber(spawner.spawnIntervalSec, 3));
        this.spawnerCooldowns.set(entityId, interval);
      }
    }
  }

  private countAliveFromSource(sourceSpawnerId: string): number {
    let count = 0;
    for (const dummy of this.dummies.values()) {
      if (!dummy.isDead && dummy.sourceSpawnerId === sourceSpawnerId) {
        count += 1;
      }
    }
    return count;
  }

  private readNumber(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  private readPositiveInt(value: unknown, fallback: number): number {
    const next = this.readNumber(value, fallback);
    return Math.max(1, Math.floor(next));
  }

  private readBoolean(value: unknown, fallback: boolean): boolean {
    return typeof value === 'boolean' ? value : fallback;
  }

  private applyMarkerVisibility(entity: any, entityId: string, hideInPlay: boolean): void {
    const shouldBeInvisible = hideInPlay && Engine.isEngineInPlayMode();
    const previous = this.markerVisibilityByEntityId.get(entityId);
    if (previous === shouldBeInvisible) {
      return;
    }

    const stateManager = Engine.getStateManagerInstance?.();
    if (!stateManager) {
      return;
    }

    try {
      setInvisible(entity as any, stateManager as any, shouldBeInvisible);
      this.markerVisibilityByEntityId.set(entityId, shouldBeInvisible);
    } catch {
      // ignore
    }
  }

  private randomPointAround(center: { x: number; y: number; z: number }, radius: number): { x: number; y: number; z: number } {
    const clampedRadius = Math.max(0, radius);
    if (clampedRadius <= 0) {
      return { x: center.x, y: center.y, z: center.z };
    }
    const angle = Engine.random.next() * Math.PI * 2;
    const distance = Engine.random.next() * clampedRadius;
    return {
      x: center.x + Math.cos(angle) * distance,
      y: center.y,
      z: center.z + Math.sin(angle) * distance,
    };
  }

  private pickSpawnerEntry(pool: unknown): { enemyType?: unknown; variantId?: unknown } {
    if (!Array.isArray(pool) || pool.length === 0) {
      return { enemyType: 'default', variantId: 'decay-husk' };
    }
    const index = Math.floor(Engine.random.next() * pool.length);
    const picked = pool[Math.max(0, Math.min(index, pool.length - 1))] as Record<string, unknown> | undefined;
    return picked ?? { enemyType: 'default', variantId: 'decay-husk' };
  }

  private readVariantId(value: unknown): DummyEnemyVariantId {
    if (value === 'decay-husk' || value === 'canopy-stalker' || value === 'rot-mask') {
      return value;
    }
    return 'decay-husk';
  }

  setIdleBobActive(active: boolean): void {
    this.idleBobActive = active;
    if (!active) {
      this.idleBobTime = 0;
    }
  }

  isIdleBobActive(): boolean {
    return this.idleBobActive;
  }

  private onEntityTookDamage(payload: any): void {
    const { entityHandle, newHealth } = payload;

    const dummy = this.dummies.get(entityHandle);
    if (!dummy) return;

    const denseIndex = this.kernel.entities.getDenseIndex(entityHandle);
    const maxHealth = denseIndex >= 0 ? this.kernel.healths.getMaxHealth(denseIndex) : 50;
    this.syncDummyVitals(dummy, Math.max(0, Number(newHealth) || 0), maxHealth);

    console.log('[DummyEnemySystem] Dummy damaged:', {
      handle: entityHandle,
      newHealth,
    });

    if (newHealth <= 0) {
      this.killDummy(entityHandle);
    }
  }

  private onHealthChanged(payload: any): void {
    const targetId = typeof payload?.entityId === 'string' ? payload.entityId : null;
    if (!targetId) {
      return;
    }

    const dummy = this.findDummyByVisualEntityId(targetId);
    if (!dummy) {
      return;
    }

    const hp = Math.max(0, Number(payload.hp) || 0);
    const maxHp = Math.max(1, Number(payload.maxHp) || 50);
    this.syncDummyVitals(dummy, hp, maxHp);

    if (hp <= 0) {
      this.killDummy(dummy.handle);
    }
  }

  private onEntityHit(payload: any): void {
    const targetId = typeof payload?.targetId === 'string' ? payload.targetId : null;
    if (!targetId) {
      return;
    }

    const dummy = this.findDummyByVisualEntityId(targetId);
    if (!dummy || dummy.isDead) {
      return;
    }

    dummy.hitFlashTimer = 0.16;
  }

  private killDummy(handle: EntityHandle): void {
    const dummy = this.dummies.get(handle);
    if (!dummy || dummy.isDead) return;

    dummy.isDead = true;
    dummy.pendingCleanup = false;
    dummy.deathTimer = 0.42;
    dummy.corpseBlockerTimer = 0.75;
    dummy.hitFlashTimer = 0.2;

    console.log('[DummyEnemySystem] Dummy died:', handle);

    const denseIndex = this.kernel.entities.getDenseIndex(handle);
    if (denseIndex >= 0) {
      this.kernel.healths.setHealth(denseIndex, 0);
      const velocityBuffer = this.kernel.velocities.getBuffer();
      const baseVelocity = denseIndex * 3;
      velocityBuffer[baseVelocity] = 0;
      velocityBuffer[baseVelocity + 1] = 0;
      velocityBuffer[baseVelocity + 2] = 0;
    }
    if (dummy.visualEntityId) {
      this.physicsSystem?.removeBody(dummy.visualEntityId);
      this.healthSystem?.syncVitals?.(dummy.visualEntityId, { hp: 0 });
      this.collisionAuthoritySystem?.removeDynamicCollider(dummy.visualEntityId);
    }

    gameBus.emit('DUMMY_DIED', {
      handle,
      position: {
        x: dummy.position[0],
        y: dummy.position[1],
        z: dummy.position[2],
      },
    });
  }

  getActiveDummies(): DummyEnemy[] {
    return Array.from(this.dummies.values()).filter((d) => !d.isDead);
  }

  spawnRandomDummy(playerX: number, playerY: number): EntityHandle | null {
    const offsetX = (Engine.random.next() - 0.5) * 10;
    const offsetZ = (Engine.random.next() - 0.5) * 10;
    return this.spawnDummy(playerX + offsetX, playerY + 1, offsetZ);
  }

  spawnArmy(
    count: number,
    origin: { x: number; y: number; z: number } = { x: 16, y: 1, z: 16 },
    spacing: number = 2.0
  ): EntityHandle[] {
    if (!this.kernelInitialized || !this.kernel.spawnFromBlob) {
      console.error('[DummyEnemySystem] Cannot spawn army: kernel not initialized');
      return [];
    }

    const startTime = performance.now();

    const blob = BinaryEntityTemplate.createGridBlob(
      count,
      origin.x,
      origin.z,
      spacing,
      50
    );

    const spawnedHandles = this.kernel.spawnFromBlob(blob);

    for (const handle of spawnedHandles) {
      const denseIndex = this.kernel.entities.getDenseIndex(handle);
      if (denseIndex >= 0) {
        const [spawnX, spawnY, spawnZ] = this.getKernelPosition(denseIndex, origin.y);
        const dummy: DummyEnemy = {
          handle,
          denseIndex,
          position: [spawnX, spawnY, spawnZ],
          baseY: spawnY,
          isDead: false,
          createdAt: Engine.time.now(),
          hitFlashTimer: 0,
          deathTimer: 0,
          visualEntityId: null,
          enemyType: 'default',
          variantId: 'decay-husk',
          orbitPhase: undefined,
          orbitRadius: undefined,
          shootTimer: undefined,
          shotEffectEntityId: null,
        };
        this.dummies.set(handle, dummy);
        
        if (this.entityManager) {
          this.createVisualEntity(dummy, handle, denseIndex);
        }
      }
    }

    const elapsedMs = (performance.now() - startTime).toFixed(2);

    console.log('[DummyEnemySystem] Army spawned (FROSTBITE):', {
      requested: count,
      actual: spawnedHandles.length,
      grid: `${Math.ceil(Math.sqrt(count))}x${Math.ceil(Math.sqrt(count))}`,
      origin,
      spacing,
      elapsedMs: `${elapsedMs}ms`,
      blobSizeBytes: blob.byteLength,
    });

    (gameBus as any).emit('DUMMY_ARMY_SPAWNED', {
      count: spawnedHandles.length,
      handles: spawnedHandles,
      origin,
      spacing,
      timestamp: Engine.time.now(),
    });

    return spawnedHandles;
  }

  private updateFlyingMask(
    dummy: DummyEnemy,
    dt: number,
    localPlayerPosition: { x: number; y: number; z: number } | null,
    posBuffer: Float32Array,
    readBuffer: Float32Array,
    velBuffer: Float32Array,
    basePos: number,
    baseVel: number,
    yVelocity: number,
  ): void {
    const orbitPhase = (dummy.orbitPhase ?? 0) + dt * this.FLYING_MASK_ORBIT_SPEED;
    dummy.orbitPhase = orbitPhase;
    const radius = dummy.orbitRadius ?? 3.2;

    const targetCenter = localPlayerPosition ?? { x: dummy.position[0], y: dummy.baseY, z: dummy.position[2] };
    const orbitX = targetCenter.x + Math.cos(orbitPhase) * radius;
    const orbitZ = targetCenter.z + Math.sin(orbitPhase) * radius;
    const orbitY = targetCenter.y + this.FLYING_MASK_BASE_HEIGHT + Math.sin(this.idleBobTime * 1.7) * 0.16;

    posBuffer[basePos] = orbitX;
    posBuffer[basePos + 1] = orbitY;
    posBuffer[basePos + 2] = orbitZ;

    velBuffer[baseVel] = 0;
    velBuffer[baseVel + 1] = 0;
    velBuffer[baseVel + 2] = 0;

    dummy.position[0] = orbitX;
    dummy.position[1] = orbitY;
    dummy.position[2] = orbitZ;
    dummy.hitFlashTimer = Math.max(0, dummy.hitFlashTimer - dt);

    if (dummy.shootTimer !== undefined) {
      dummy.shootTimer -= dt;
      if (dummy.shootTimer <= 0 && localPlayerPosition) {
        this.fireFlyingMaskShot(dummy, localPlayerPosition);
        dummy.shootTimer = this.FLYING_MASK_SHOOT_INTERVAL_MIN + Engine.random.next() * (this.FLYING_MASK_SHOOT_INTERVAL_MAX - this.FLYING_MASK_SHOOT_INTERVAL_MIN);
      }
    }
  }

  private fireFlyingMaskShot(dummy: DummyEnemy, localPlayerPosition: { x: number; y: number; z: number }): void {
    const shooterPosition = { x: dummy.position[0], y: dummy.position[1], z: dummy.position[2] };
    const localPlayer = Engine.getEntityManager()?.getEntities().find((entity) => entity.hasComponent('localPlayer')) ?? null;
    const targetPlayerId = this.resolveLocalDamageTarget(localPlayer?.id ?? null);
    const variant = getDummyEnemyVariant(dummy.variantId);

    if (!this.entityManager) {
      if (targetPlayerId) {
        this.applyFlyingMaskImpact(targetPlayerId, dummy.visualEntityId ?? 'enemy_flying_mask');
      }
      return;
    }

    const effectEntity = this.entityManager.createEntity('FlyingMaskShot', {
      position: { ...shooterPosition },
      rotation: { x: 0, y: 0, z: 0 },
    });
    effectEntity.addComponent({
      name: 'render',
      data: {
        meshType: 'sphere',
        color: variant.projectileColor ?? 0xd0dc78,
        emissive: variant.projectileEmissive ?? 0x7ea84b,
        emissiveIntensity: 1.8,
        transparent: true,
        opacity: 0.92,
        flatShading: true,
        geometry: { radius: 0.12, segments: 10 },
      },
    });

    Engine.getEntityRenderer()?.syncEntity(effectEntity as any);

    const effectId = effectEntity.id;
    this.projectileEffects.push({
      entityId: effectId,
      age: 0,
      lifetime: this.FLYING_MASK_PROJECTILE_LIFETIME,
      start: [shooterPosition.x, shooterPosition.y, shooterPosition.z],
      end: [localPlayerPosition.x, localPlayerPosition.y + 0.4, localPlayerPosition.z],
      targetPlayerId,
      sourceId: dummy.visualEntityId ?? 'enemy_flying_mask',
      impactRadius: 1.05,
    });
  }

  private applyFlyingMaskImpact(targetPlayerId: string, sourceId: string): number {
    if (this.healthSystem?.applyDamage) {
      return this.healthSystem.applyDamage(targetPlayerId, {
        amount: this.FLYING_MASK_DAMAGE,
        type: 'magic',
        sourceId,
      });
    }

    (gameBus as any).emit('APPLY_DAMAGE_REQUESTED', {
      targetId: targetPlayerId,
      damageAmount: this.FLYING_MASK_DAMAGE,
      damageType: 'magic',
      sourceId,
    });
    return this.FLYING_MASK_DAMAGE;
  }

  private updateProjectileEffects(dt: number): void {
    if (!this.entityManager || this.projectileEffects.length === 0) {
      return;
    }

    const remaining: typeof this.projectileEffects = [];

    for (const effect of this.projectileEffects) {
      effect.age += dt;
      const t = Math.min(1, effect.age / effect.lifetime);
      const entity = this.entityManager.getEntity(effect.entityId);
      if (!entity) {
        continue;
      }

      const position = {
        x: effect.start[0] + (effect.end[0] - effect.start[0]) * t,
        y: effect.start[1] + (effect.end[1] - effect.start[1]) * t,
        z: effect.start[2] + (effect.end[2] - effect.start[2]) * t,
      };
      entity.setPosition(position);

      if (t >= 1 || effect.age >= effect.lifetime) {
        if (effect.targetPlayerId) {
          const localPlayer = Engine.getEntityManager()?.getEntities().find((entry) => entry.hasComponent('localPlayer')) ?? null;
          const currentPlayerPosition = localPlayer?.getPosition() ?? null;
          const impactRadius = Math.max(0.25, effect.impactRadius);
          const didImpact = currentPlayerPosition
            ? ((currentPlayerPosition.x - effect.end[0]) ** 2 + (currentPlayerPosition.y + 0.4 - effect.end[1]) ** 2 + (currentPlayerPosition.z - effect.end[2]) ** 2) <= impactRadius * impactRadius
            : false;

          if (didImpact) {
            const dealt = this.applyFlyingMaskImpact(effect.targetPlayerId, effect.sourceId);
            console.log('[FlyingMask] Projectile impact hit → targetId:', effect.targetPlayerId, 'damage dealt:', dealt);
          } else {
            console.log('[FlyingMask] Projectile impact missed');
          }
        }

        this.entityManager.destroyEntity(effect.entityId);
        continue;
      }

      remaining.push(effect);
    }

    this.projectileEffects = remaining;
  }

  private createVisualEntity(dummy: DummyEnemy, handle: EntityHandle, denseIndex: number): void {
    try {
      if (!this.entityManager) return;
      const variant = getDummyEnemyVariant(dummy.variantId);

      const visualEntity = this.entityManager.createEntity('DummyEnemy_Visual', {
        position: { x: dummy.position[0], y: dummy.position[1], z: dummy.position[2] },
        rotation: { x: 0, y: 0, z: 0 }
      });

      visualEntity.addComponent({
        name: 'render',
        data: {
          meshType: variant.meshType,
          color: variant.renderColor,
          emissive: variant.emissive,
          emissiveIntensity: variant.emissiveIntensity,
          scale: { ...variant.scale },
          geometry: {
            width: variant.geometry.width,
            height: variant.geometry.height,
            depth: variant.geometry.depth,
          }
        }
      });
      visualEntity.addComponent({
        name: 'health',
        data: {
          current: variant.maxHealth,
          max: variant.maxHealth,
        },
      });
      visualEntity.addComponent({
        name: 'collider',
        data: createBoxCollider(0.7, 1.2, 0.7, {
          offset: { x: 0, y: 0.6, z: 0 },
        }),
      });
      visualEntity.addComponent({
        name: 'aiController',
        data: createAIControllerComponent(
          { x: dummy.position[0], y: dummy.position[1], z: dummy.position[2] },
          {
            speed: variant.moveSpeed,
            repathIntervalMs: 200,
          },
        ),
      });

      Engine.getEntityRenderer()?.syncEntity(visualEntity as any);

      dummy.visualEntity = visualEntity;
      dummy.visualEntityId = visualEntity.id;
      this.registerDummyCombatState(dummy);
      this.ensureDummyPhysicsBody(dummy);

      const mesh = Engine.getEntityRenderer()?.getMeshForEntity(dummy.visualEntityId ?? '');
      if (mesh) {
        dummy.armL = (mesh as any).userData?.leftArmPivot ?? null;
        dummy.armR = (mesh as any).userData?.rightArmPivot ?? null;
      }
    } catch (error) {
      console.warn('[DummyEnemySystem] Failed to create visual entity:', error);
    }
  }

  spawnArmyCircle(
    count: number,
    centerX: number = 0,
    centerZ: number = 0,
    radius: number = 10
  ): EntityHandle[] {
    const blob = BinaryEntityTemplate.createCircleBlob(count, centerX, centerZ, radius, 50);
    const spawnedHandles = this.kernel.spawnFromBlob(blob);

    for (const handle of spawnedHandles) {
      const denseIndex = this.kernel.entities.getDenseIndex(handle);
      if (denseIndex >= 0) {
        const [spawnX, spawnY, spawnZ] = this.getKernelPosition(denseIndex, 1);
        const dummy: DummyEnemy = {
          handle,
          denseIndex,
          position: [spawnX, spawnY, spawnZ],
          baseY: spawnY,
          isDead: false,
          createdAt: Engine.time.now(),
          hitFlashTimer: 0,
          deathTimer: 0,
          visualEntityId: null,
          enemyType: 'default',
          variantId: 'decay-husk',
          orbitPhase: undefined,
          orbitRadius: undefined,
          shootTimer: undefined,
          shotEffectEntityId: null,
        };
        this.dummies.set(handle, dummy);

        if (this.entityManager) {
          this.createVisualEntity(dummy, handle, denseIndex);
        }
      }
    }

    console.log('[DummyEnemySystem] Army spawned (circle):', {
      count: spawnedHandles.length,
      center: [centerX, centerZ],
      radius,
    });

    return spawnedHandles;
  }

  private registerDummyCombatState(dummy: DummyEnemy): void {
    if (!this.healthSystem || !dummy.visualEntityId) {
      return;
    }

    const denseIndex = this.kernel.entities.getDenseIndex(dummy.handle);
    const kernelHealth = denseIndex >= 0 ? this.kernel.healths.getHealth(denseIndex) : 50;
    const kernelMaxHealth = denseIndex >= 0 ? this.kernel.healths.getMaxHealth(denseIndex) : 50;

    if (!this.healthSystem.get(dummy.visualEntityId)) {
      this.healthSystem.register(dummy.visualEntityId, {
        maxHp: kernelMaxHealth,
        revivable: false,
      });
    }
    this.healthSystem.syncVitals?.(dummy.visualEntityId, {
      hp: kernelHealth,
      maxHp: kernelMaxHealth,
    });
    this.syncDummyHealthComponent(dummy, kernelHealth, kernelMaxHealth);
  }

  private ensureDummyPhysicsBody(dummy: DummyEnemy): void {
    if (!this.physicsSystem || !dummy.visualEntityId) {
      return;
    }

    if (!this.physicsSystem.getBody(dummy.visualEntityId)) {
      this.physicsSystem.addBody(dummy.visualEntityId, {
        shape: 'sphere',
        radius: 0.42,
        layer: 'enemy',
        isStatic: false,
        isTrigger: false,
      });
    }

    const body = this.physicsSystem.getBody(dummy.visualEntityId);
    if (body) {
      body.position = {
        x: dummy.position[0],
        y: dummy.position[1] + 0.38,
        z: dummy.position[2],
      };
    }
  }

  private syncDummyVitals(dummy: DummyEnemy, hp: number, maxHp: number): void {
    const denseIndex = this.kernel.entities.getDenseIndex(dummy.handle);
    if (denseIndex >= 0) {
      dummy.denseIndex = denseIndex;
      this.kernel.healths.setMaxHealth(denseIndex, maxHp);
      this.kernel.healths.setHealth(denseIndex, hp);
    }

    this.syncDummyHealthComponent(dummy, hp, maxHp);
  }

  private syncDummyHealthComponent(dummy: DummyEnemy, hp: number, maxHp: number): void {
    const healthComponent = dummy.visualEntity?.getComponent?.('health');
    if (!healthComponent) {
      return;
    }

    healthComponent.data.current = hp;
    healthComponent.data.max = maxHp;
  }

  private findDummyByVisualEntityId(entityId: string): DummyEnemy | null {
    for (const dummy of this.dummies.values()) {
      if (dummy.visualEntityId === entityId) {
        return dummy;
      }
    }
    return null;
  }

  private applyHitFeedback(dummy: DummyEnemy): void {
    if (!dummy.visualEntityId) {
      return;
    }

    const mesh = Engine.getEntityRenderer()?.getMeshForEntity(dummy.visualEntityId);
    if (!mesh) {
      return;
    }

    const baseScale = mesh.userData.baseScale ?? { x: 1, y: 1, z: 1 };
    const flashAlpha = Math.max(0, Math.min(1, dummy.hitFlashTimer / 0.16));
    const pulse = flashAlpha * 0.18;
    const variant = getDummyEnemyVariant(dummy.variantId);

    mesh.scale.set(
      baseScale.x * (1 + pulse),
      baseScale.y * (1 + pulse * 0.8),
      baseScale.z * (1 + pulse),
    );

    mesh.traverse((child: any) => {
      const material = child?.material;
      if (!material) {
        return;
      }

      const materials = Array.isArray(material) ? material : [material];
      for (const currentMaterial of materials) {
        if (!('emissive' in currentMaterial)) {
          continue;
        }

        const baseEmissive = child.userData.baseEmissive ?? 0x000000;
        currentMaterial.emissive.setHex(flashAlpha > 0 ? variant.hitFlash : baseEmissive);
        currentMaterial.emissiveIntensity = flashAlpha > 0
          ? 0.7 + flashAlpha * 2.2
          : (child.userData.baseEmissiveIntensity ?? currentMaterial.emissiveIntensity ?? 0);
      }
    });
  }

  private updateDeathFeedback(dummy: DummyEnemy, dt: number): void {
    dummy.hitFlashTimer = Math.max(0, dummy.hitFlashTimer - dt);
    dummy.deathTimer -= dt;
    dummy.corpseBlockerTimer = Math.max(0, (dummy.corpseBlockerTimer ?? 0) - dt);

    if (dummy.visualEntityId) {
      const mesh = Engine.getEntityRenderer()?.getMeshForEntity(dummy.visualEntityId);
      if (mesh) {
        const collapse = Math.max(0, dummy.deathTimer / 0.42);
        const baseScale = mesh.userData.baseScale ?? { x: 1, y: 1, z: 1 };
        mesh.position.y = Math.max(0, mesh.position.y - dt * 1.8);
        mesh.scale.set(baseScale.x * collapse, baseScale.y * collapse, baseScale.z * collapse);
      }
    }

    if (dummy.deathTimer > 0) {
      return;
    }

    if (dummy.pendingCleanup) {
      return;
    }

    dummy.pendingCleanup = true;
    this.disposeDummyVisuals(dummy);
    this.pendingKernelCleanupHandles.push(dummy.handle);
  }

  private disposeDummyVisuals(dummy: DummyEnemy): void {
    if (dummy.visualEntityId) {
      this.physicsSystem?.removeBody(dummy.visualEntityId);
      this.collisionAuthoritySystem?.removeDynamicCollider(dummy.visualEntityId);
      this.healthSystem?.unregister?.(dummy.visualEntityId);
      this.entityManager?.destroyEntity?.(dummy.visualEntityId);
      dummy.visualEntityId = null;
      dummy.visualEntity = null;
    }

    if (dummy.shotEffectEntityId) {
      this.entityManager?.destroyEntity?.(dummy.shotEffectEntityId);
      dummy.shotEffectEntityId = null;
    }
  }

  private flushPendingKernelCleanupHandles(): void {
    if (this.pendingKernelCleanupHandles.length === 0) {
      return;
    }

    const handles = this.pendingKernelCleanupHandles;
    this.pendingKernelCleanupHandles = [];

    for (const handle of handles) {
      const dummy = this.dummies.get(handle);
      if (!dummy) {
        continue;
      }

      if (this.kernel.entities.getDenseIndex(handle) >= 0) {
        this.kernel.destroyEntity(handle);
      }
      dummy.denseIndex = -1;

      if ((dummy.corpseBlockerTimer ?? 0) <= 0) {
        this.dummies.delete(handle);
      }
    }
  }
}