import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import type { Entity, Vector3 } from '../../1-kernel/core/Entity';
import type { NetworkSyncSystem } from '../../3-network/network/NetworkSyncSystem';
import type { PhysicsSystem } from '../../2-systems/gameplay/systems/physics/PhysicsSystem';
import { getCameraStateAdapter, setCameraAuthority } from '../../2-systems/camera/CameraStateAdapter';
import { OriginRebaseSystem } from '@engine/2-systems/render/world/OriginRebaseSystem';

interface PlayerPossessionServiceConfig {
  networkSyncSystem: NetworkSyncSystem;
  getMapRootNode?: () => THREE.Object3D | null;
  /**
   * Seeds the DOD kernel's position store for the possessed player.
   *
   * The kernel keeps its own position buffer, and it is the one that places the
   * player's mesh (`MeshBindingTable.syncFromPositionBuffer`) and that
   * `MovementIntegrateSystem` integrates velocity into. `forceLocalState` below
   * writes only the ENTITY store, so without this the kernel entry stays wherever
   * it was created — the origin — while the camera and the entity are at the
   * editor camera's position. The player then walks away from the world origin
   * instead of from where they were placed.
   *
   * Optional so a caller that has no kernel (the editor-only tests, and any
   * minimal facade) keeps working unchanged.
   */
  syncKernelPlayerPosition?: (playerId: string, position: { x: number; y: number; z: number }) => void;
  getLocalPlayerId?: () => string | null;
}

interface PossessionResult {
  success: boolean;
  entityId?: string;
  reason?: string;
}

interface PhysicsBodyLike {
  position: Vector3;
  velocity: Vector3;
  gravityScale: number;
  grounded: boolean;
  isStatic: boolean;
}

const DEFAULT_POSSESSION_OFFSET: Vector3 = { x: 0, y: 0, z: 0 };
const ZERO_VECTOR: Vector3 = { x: 0, y: 0, z: 0 };

/**
 * The floating origin, when there is not one.
 *
 * Frozen so a stray write cannot corrupt every later probe — `getGroundHeightAtWorldPosition`
 * reads it on each possession, and these methods destructure it into arithmetic rather
 * than mutating it.
 */
const ZERO_ORIGIN: Readonly<{ x: number; y: number; z: number }> = Object.freeze({ x: 0, y: 0, z: 0 });
const GRAVITY_RESTORE_DELAY_MS = 100;

export class PlayerPossessionService {
  private readonly networkSyncSystem: NetworkSyncSystem;
  private readonly getMapRootNode: (() => THREE.Object3D | null) | null;
  private readonly syncKernelPlayerPosition: ((playerId: string, position: { x: number; y: number; z: number }) => void) | null;
  private readonly getLocalPlayerId: (() => string | null) | null;
  private gravityRestoreTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPossessedEntityId: string | null = null;

  constructor(config: PlayerPossessionServiceConfig) {
    this.networkSyncSystem = config.networkSyncSystem;
    this.getMapRootNode = config.getMapRootNode ?? null;
    this.syncKernelPlayerPosition = config.syncKernelPlayerPosition ?? null;
    this.getLocalPlayerId = config.getLocalPlayerId ?? null;
  }

  /**
   * Seed the kernel position store, if this service was given one.
   *
   * WORLD space, and it has to stay world space: this buffer is what entity meshes are
   * positioned from, so a render-space value here would place the player's own model
   * a whole origin away from the physics body that was just moved to the same
   * coordinates.
   *
   * A no-op without a bridge, which is the same degradation the launch path accepts.
   */
  private seedKernelPosition(position: { x: number; y: number; z: number }): void {
    if (!this.syncKernelPlayerPosition) return;
    const playerId = this.getLocalPlayerId?.() ?? null;
    if (!playerId) return;
    this.syncKernelPlayerPosition(playerId, position);
  }

  dispose(): void {
    this.clearGravityRestoreTimer();
  }

  findReusablePlayerEntity(): Entity | null {
    const entityManager = Engine.getEntityManager();
    if (!entityManager) {
      return null;
    }

    const entities = entityManager.getEntities();

    const byPlayerComponent = entities.find((entity) => entity.hasComponent('PlayerComponent'));
    if (byPlayerComponent) {
      return byPlayerComponent;
    }

    const byLocalPlayer = entities.find((entity) => entity.hasComponent('localPlayer'));
    if (byLocalPlayer) {
      return byLocalPlayer;
    }

    const byAvatar = entities.find((entity) => {
      if (!entity.hasComponent('dodPlayerAvatar')) {
        return false;
      }
      const typeLower = (entity.type ?? '').toLowerCase();
      return typeLower.includes('local');
    });

    return byAvatar ?? null;
  }

  possessFromEditorCamera(offset: Vector3 = DEFAULT_POSSESSION_OFFSET): PossessionResult {
    this.clearEditorPlayerMarkers();

    const player = this.findReusablePlayerEntity();
    if (!player) {
      return { success: false, reason: 'no_player_entity' };
    }

    const camera = Engine.getEngineCamera();
    if (camera) {
      if (offset.x !== 0 || offset.y !== 0 || offset.z !== 0) {
        const camWorldPos = new THREE.Vector3();
        camera.getWorldPosition(camWorldPos);
        const customWorldPos = new THREE.Vector3(
          camWorldPos.x + offset.x,
          camWorldPos.y + offset.y,
          camWorldPos.z + offset.z,
        );
        this.applyPlayerWorldSpawn(player, customWorldPos, 0.5);
      } else {
        this.forcePlayerToCamera(player, camera);
      }
    } else {
      const currentPosition = player.getPosition();
      const currentRotation = player.getRotation();
      player.setPosition(currentPosition);
      player.setRotation(currentRotation);
      this.networkSyncSystem.forceLocalState(currentPosition, currentRotation, ZERO_VECTOR, {
        clearPendingInputs: true,
      });
      this.seedKernelPosition(currentPosition);
      this.stabilizePhysicsAfterPossession(player.id, currentPosition);
      this.lastPossessedEntityId = player.id;
    }

    return {
      success: true,
      entityId: player.id,
    };
  }

  forcePlayerToCamera(player: Entity, camera: THREE.Camera): void {
    const camWorldPos = new THREE.Vector3();
    camera.getWorldPosition(camWorldPos);
    this.applyPlayerWorldSpawn(player, camWorldPos, 0.5);
  }

  releaseToEditorMode(): PossessionResult {
    this.clearGravityRestoreTimer();
    this.clearEditorPlayerMarkers();

    const entityManager = Engine.getEntityManager();
    const runtimePlayers = this.collectRuntimePlayerEntities();
    const player = this.resolvePossessedPlayer() ?? runtimePlayers[0] ?? null;
    this.lastPossessedEntityId = null;
    if (!player || !entityManager) {
      return { success: false, reason: 'no_player_entity' };
    }

    const playerPosition = player.getPosition();
    const playerRotation = player.getRotation();
    const camera = Engine.getEngineCamera();
    const freshEditorPosition = camera
      ? new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld)
      : new THREE.Vector3(playerPosition.x, playerPosition.y, playerPosition.z);

    const releasePos = {
      x: freshEditorPosition.x,
      y: freshEditorPosition.y,
      z: freshEditorPosition.z,
    };

    const rotation = playerRotation;

    // Transfer the view target before destroying the runtime pawn. This keeps
    // the editor camera authoritative throughout the possession handoff.
    setCameraAuthority('editor');
    getCameraStateAdapter()?.applySnapshot({
      position: releasePos,
      rotation: camera
        ? { x: camera.rotation.x, y: camera.rotation.y, z: camera.rotation.z }
        : rotation,
    }, 'editor');

    this.networkSyncSystem.forceLocalState(releasePos, rotation, ZERO_VECTOR, {
      clearPendingInputs: true,
    });

    const playerIdsToDestroy = new Set(runtimePlayers.map((entity) => entity.id));
    playerIdsToDestroy.add(player.id);

    for (const entityId of playerIdsToDestroy) {
      const body = this.getBody(entityId);
      if (body) {
        body.isStatic = true;
        body.gravityScale = 0;
        body.grounded = true;
        body.position = { ...releasePos };
      }
      this.getPhysicsSystem()?.setVelocity(entityId, ZERO_VECTOR);
      entityManager.destroyEntity(entityId);
    }

    console.log('[Physics] Released player to editor and removed runtime player entities', {
      playerPosition,
      releasePos,
      removedPlayers: [...playerIdsToDestroy],
    });

    return {
      success: true,
      entityId: player.id,
    };
  }

  /** Compatibility hook: remove legacy capsules without creating editor entities. */
  materializeEditorMarker(): string | null {
    this.clearEditorPlayerMarkers();
    return null;
  }

  private clearEditorPlayerMarkers(): void {
    const entityManager = Engine.getEntityManager();
    if (!entityManager) {
      return;
    }

    for (const entity of entityManager.getEntities()) {
      const typeLower = (entity.type ?? '').toLowerCase();
      if (entity.hasComponent('editorPlayerMarker') || typeLower === 'editorplayermarker') {
        entityManager.destroyEntity(entity.id);
      }
    }
  }

  private resolvePossessedPlayer(): Entity | null {
    const entityManager = Engine.getEntityManager();
    if (!entityManager) {
      return null;
    }

    if (this.lastPossessedEntityId) {
      const remembered = entityManager.getEntity(this.lastPossessedEntityId);
      if (remembered) {
        return remembered;
      }
    }

    return this.findReusablePlayerEntity();
  }

  private collectRuntimePlayerEntities(): Entity[] {
    const entityManager = Engine.getEntityManager();
    if (!entityManager) {
      return [];
    }

    return entityManager.getEntities().filter((entity) => this.isRuntimePlayerEntity(entity));
  }

  private isRuntimePlayerEntity(entity: Entity): boolean {
    const typeLower = (entity.type ?? '').toLowerCase();
    if (entity.hasComponent('localPlayer') || typeLower === 'remoteplayer' || typeLower === 'localplayer') {
      return true;
    }

    const prefabData = entity.getComponent('prefab')?.data as { tags?: unknown } | undefined;
    if (!prefabData) {
      return false;
    }

    const prefabTags = Array.isArray(prefabData.tags)
      ? (prefabData.tags as unknown[]).filter((tag): tag is string => typeof tag === 'string').map((tag) => tag.toLowerCase())
      : [];

    return prefabTags.includes('runtime') && prefabTags.includes('player');
  }

  private stabilizePhysicsAfterPossession(entityId: string, targetPosition: Vector3): void {
    this.clearGravityRestoreTimer();

    const physicsSystem = this.getPhysicsSystem();
    const body = physicsSystem?.getBody(entityId) as PhysicsBodyLike | undefined;
    if (!physicsSystem || !body) {
      return;
    }

    const previousGravityScale = body.gravityScale;
    // Physics-Force-Wakeup: Force dynamic state
    body.isStatic = false;
    body.gravityScale = 1.0;  // Force gravity immediately
    body.grounded = true;
    body.position = { ...targetPosition };
    physicsSystem.setVelocity(entityId, ZERO_VECTOR);

    // Force physics engine to recalculate collisions (wake up body)
    if ((physicsSystem as any).wakeUp) {
      (physicsSystem as any).wakeUp(entityId);
    }

    console.log(`[Physics] Stabilized player after possession: forced dynamic, gravity=1.0, position=`, targetPosition);

    this.gravityRestoreTimer = setTimeout(() => {
      const restoredBody = this.getBody(entityId);
      if (!restoredBody) {
        return;
      }
      restoredBody.isStatic = false;
      restoredBody.gravityScale = previousGravityScale;
      restoredBody.grounded = true;
      this.gravityRestoreTimer = null;
    }, GRAVITY_RESTORE_DELAY_MS);
  }

  /**
   * The world-space ground height under a world-space point.
   *
   * THE PROBE HAS TO HAPPEN IN THE SPACE THE GEOMETRY IS IN, THEN COME BACK.
   *
   * `applyRenderOriginToLevelGroup` offsets the active level group by `-origin`, so
   * every mesh in the scene reports `matrixWorld` in RENDER space. A `Raycaster` works
   * entirely in the space its targets live in, so a ray cast from a WORLD-space origin
   * against render-space geometry is a ray pointed at the wrong place — and its
   * `point.y` comes back in render space, which is then used as a world altitude.
   *
   * Step in, cast, step back. The round trip is written out rather than hidden because
   * a hidden one is what this was: the two spaces coincide whenever `origin` is the
   * identity, which is every fresh editor session and every launch before the first
   * rebase, so the code looked correct and was wrong only after a walk.
   */
  private getGroundHeightAtWorldPosition(worldPosition: THREE.Vector3): number | null {
    const scene = Engine.getEngineScene();
    if (!scene) {
      return null;
    }

    const shift = this.getRenderOriginShift();
    const renderOrigin = new THREE.Vector3(
      worldPosition.x - shift.x,
      worldPosition.y - shift.y,
      worldPosition.z - shift.z,
    );
    const raycaster = new THREE.Raycaster(renderOrigin, new THREE.Vector3(0, -1, 0), 0, 1000);
    const candidates: THREE.Object3D[] = [];
    scene.traverseVisible((object) => {
      if (object instanceof THREE.Mesh) {
        candidates.push(object);
      }
    });

    // Non-recursive: `candidates` already holds every visible mesh, so
    // testing them directly covers all ground without descending into
    // sprite children (which need `raycaster.camera` and only log errors).
    const intersections = raycaster.intersectObjects(candidates, false);
    if (intersections.length === 0) {
      return null;
    }

    return intersections[0].point.y + shift.y;
  }

  /**
   * The current floating origin, or the identity when there is none.
   *
   * `currentOriginShift()` answers `null` until a shift is installed, and the identity
   * is exactly the pre-rebase behaviour — so "no shift yet" and "shift at the origin"
   * collapse into the same correct value without a branch at the call sites.
   */
  private getRenderOriginShift(): { x: number; y: number; z: number } {
    const shift = OriginRebaseSystem.currentOriginShift();
    if (!shift) return ZERO_ORIGIN;
    return {
      x: shift.getOriginX(),
      y: shift.getOriginY(),
      z: shift.getOriginZ(),
    };
  }

  private applyPlayerWorldSpawn(player: Entity, cameraWorldPos: THREE.Vector3, yOffset: number): void {
    const mapRoot = this.getMapRootNode?.() ?? null;
    if (mapRoot) {
      mapRoot.updateWorldMatrix(true, true);
    }

    // Ground-validated spawn: when a ground hit exists the pawn always
    // materializes at standing height above the ground — never at the raw
    // (potentially sky-high) editor camera altitude. The camera altitude is
    // only used as a fallback when no ground exists below (void maps).
    //
    // `getGroundHeightAtWorldPosition` answers in WORLD space, which is what the four
    // consumers below all require.
    const safeGroundHeight = this.getGroundHeightAtWorldPosition(cameraWorldPos);
    const targetWorldY = safeGroundHeight !== null
      ? safeGroundHeight + 1.0
      : cameraWorldPos.y + yOffset;

    // WORLD, AND IT STAYS WORLD. This used to be routed through
    // `mapRoot.worldToLocal(...)`, which subtracts the floating origin a SECOND time —
    // once inside the ground probe and again here — and the result was then handed to
    // `player.setPosition`, `forceLocalState`, `seedKernelPosition` and the Rapier body.
    //
    // All four are world-space consumers: `seedKernelPosition` writes the kernel
    // position buffer that entity meshes are drawn from, and `forceLocalState` sends
    // the value to the server as authoritative. So the player was being placed up to a
    // whole origin away from the camera they were taking over from — a silent
    // misplacement, again only after a rebase.
    //
    // The reason this survived so long is the `localToWorld` a few lines below, applied
    // to `localSpawnVector` purely to draw the magenta debug line. That line was
    // therefore the ONE thing in the method that was right, and it is a debug overlay
    // nobody looks at.
    const spawnPos: Vector3 = {
      x: cameraWorldPos.x,
      y: targetWorldY,
      z: cameraWorldPos.z,
    };

    const rotation = player.getRotation();
    player.setPosition(spawnPos);
    player.setRotation(rotation);

    this.networkSyncSystem.forceLocalState(spawnPos, rotation, ZERO_VECTOR, {
      clearPendingInputs: true,
    });
    this.seedKernelPosition(spawnPos);

    this.stabilizePhysicsAfterPossession(player.id, spawnPos);
    this.lastPossessedEntityId = player.id;

    // Straight from the spawn position now that it is world: no round trip, so the
    // line can no longer disagree with the placement it is annotating.
    this.drawDebugLine(
      { x: cameraWorldPos.x, y: cameraWorldPos.y, z: cameraWorldPos.z },
      { x: spawnPos.x, y: spawnPos.y, z: spawnPos.z },
    );
  }

  private drawDebugLine(from: Vector3, to: Vector3): void {
    const scene = Engine.getEngineScene();
    if (!scene) {
      return;
    }

    const points = [
      new THREE.Vector3(from.x, from.y, from.z),
      new THREE.Vector3(to.x, to.y, to.z),
    ];
    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const material = new THREE.LineBasicMaterial({ color: 0xff00ff, depthTest: false });
    const line = new THREE.Line(geometry, material);
    line.name = '__debugSpawnLine__';
    scene.add(line);

    setTimeout(() => {
      scene.remove(line);
      geometry.dispose();
      material.dispose();
    }, 1000);
  }

  private getPhysicsSystem(): PhysicsSystem | null {
    return (Engine.getSystemRegistry()?.getSystem('physicsSystem') as PhysicsSystem | undefined) ?? null;
  }

  private getBody(entityId: string): PhysicsBodyLike | undefined {
    return this.getPhysicsSystem()?.getBody(entityId) as PhysicsBodyLike | undefined;
  }

  private clearGravityRestoreTimer(): void {
    if (this.gravityRestoreTimer) {
      clearTimeout(this.gravityRestoreTimer);
      this.gravityRestoreTimer = null;
    }
  }
}
