import * as THREE from 'three';
import {
  gameBus,
  type Entity,
  type SystemCapabilities,
  type SystemContext,
} from '@engine/1-kernel/core/public-api';
import type { HealthSystem } from '../HealthSystem';
import {
  normalizeObjectEffects,
  createObjectBehaviorRuntimeState,
  type ObjectBehaviorRuntimeState,
  type ObjectEffect,
} from '../../game/components/ObjectBehaviorComponent';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export const OBJECT_BEHAVIOR_COMPONENT = 'objectBehavior';

interface EntityManagerAdapter {
  getEntity(entityId: string): Entity | undefined;
  getEntities(): Entity[];
  onEntityCreated(listener: (entity: Entity) => void): () => void;
  onEntityDestroyed(listener: (entity: Entity) => void): () => void;
  onEntityUpdated(listener: (entity: Entity) => void): () => void;
}

interface EntityRendererAdapter {
  getMeshForEntity?(entityId: string): THREE.Object3D | null | undefined;
  syncEntity?(entity: Entity): void;
}

interface DamageablePlayerLike {
  getPosition?(): { x: number; y: number; z: number };
}

/** One tracked object plus its transient runtime bookkeeping. */
interface TrackedBehavior {
  entityId: string;
  effects: ObjectEffect[];
  runtime: ObjectBehaviorRuntimeState;
  /** Authored rotation captured once, so spin is always relative to it. */
  baseRotation: { x: number; y: number; z: number };
  /** Base emissive colour cached so the fire glow can be restored cleanly. */
  baseEmissive: number;
}

/**
 * ObjectBehaviorRuntimeSystem
 * ===========================
 * Interprets the declarative `objectBehavior` component on authored world
 * objects. One system drives every behaviour so the cost stays predictable and
 * all effects respect the same reset/teardown lifecycle.
 *
 * Implemented effects:
 *   - rotate      : continuous spin around one axis
 *   - burn        : emissive fire flicker + area damage over time
 *   - damageZone  : pure area damage over time (no fire visuals)
 *
 * Damage is applied through HealthSystem so armor/shield/death handling and
 * multiplayer feedback all keep working unchanged.
 *
 * Multiplayer authority
 * ---------------------
 * Visual effects (rotation, fire glow) are cosmetic and run on every client so
 * the world looks alive everywhere. Damage is gameplay state: applying it on
 * every client would multiply the incoming damage by the player count and
 * diverge each client's health. It is therefore gated behind
 * `isAuthoritativeSession()`, which is true offline and for the session host.
 */
export class ObjectBehaviorRuntimeSystem {
  private readonly healthSystem: HealthSystem;
  private readonly entityRenderer: EntityRendererAdapter;
  private readonly isAuthoritativeSession: () => boolean;
  private readonly tracked = new Map<string, TrackedBehavior>();
  private readonly lifecycleDisposers: Array<() => void> = [];
  private readonly scratchVector = new THREE.Vector3();
  private entityManager: EntityManagerAdapter | null = null;
  private skippedDamageTicks = 0;

  constructor(config: {
    healthSystem: HealthSystem;
    entityRenderer: EntityRendererAdapter;
    /**
     * Whether this context may apply gameplay damage. Defaults to always
     * authoritative (offline / single-player). Injected by the bootstrap so
     * this system does not need to know about the network layer.
     */
    isAuthoritativeSession?: () => boolean;
  }) {
    this.healthSystem = config.healthSystem;
    this.entityRenderer = config.entityRenderer;
    this.isAuthoritativeSession = config.isAuthoritativeSession ?? ((): boolean => true);
  }

  /** True when this context may apply gameplay damage. */
  hasDamageAuthority(): boolean {
    try {
      return this.isAuthoritativeSession() === true;
    } catch (error) {
      // Fail CLOSED: without a trustworthy authority check, applying damage
      // from every client is worse than not applying it at all.
      getEngineLogger().warn('ObjectBehaviorRuntime', 'Authority check failed; suppressing damage', { error });
      return false;
    }
  }

  init(ctx: SystemContext): void {
    if (this.entityManager) return;
    const entityManager = ctx.entityManager as unknown as EntityManagerAdapter | null;
    if (!entityManager) return;

    this.entityManager = entityManager;
    this.lifecycleDisposers.push(
      entityManager.onEntityCreated((entity) => this.trackEntity(entity)),
      entityManager.onEntityDestroyed((entity) => this.releaseEntity(entity.id)),
      // THE EDITOR PATH. Without this, behaviour only ever worked for entities
      // that already existed when `init` ran. Placing a prefab in the editor,
      // or adding a `+ Rotate` / `+ Fire` effect in the Inspector, produced an
      // object that did absolutely nothing — the component was written to the
      // entity and never read again. `onEntityUpdated` fires from
      // `EntityManager.update()` every frame for every live entity, so this
      // re-reads the component cheaply and picks the change up on the next
      // frame instead of requiring a scene reload.
      entityManager.onEntityUpdated((entity) => this.trackEntity(entity)),
      gameBus.on('RUNTIME_RESET', () => this.reset()),
    );
    entityManager.getEntities().forEach((entity) => this.trackEntity(entity));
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
      // Rotation is integrated from dt, which is deterministic; the fire
      // flicker uses a monotonic time purely for the emissive pulse.
      deterministic: true,
      usesSystemContext: this.entityManager !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'active',
      active: true,
      metrics: {
        trackedObjects: this.tracked.size,
        burningObjects: [...this.tracked.values()].filter((entry) => (
          entry.effects.some((effect) => effect.kind === 'burn' && effect.enabled)
        )).length,
        rotatingObjects: [...this.tracked.values()].filter((entry) => (
          entry.effects.some((effect) => effect.kind === 'rotate' && effect.enabled)
        )).length,
        hasSystemContext: this.entityManager !== null,
        hasDamageAuthority: this.hasDamageAuthority(),
        skippedDamageTicks: this.skippedDamageTicks,
      },
    };
  }

  update(dt: number): void {
    if (this.tracked.size === 0 || !this.entityManager) return;
    const step = Number.isFinite(dt) ? Math.min(Math.max(dt, 0), 0.25) : 0;
    // Resolved once per tick, not per effect: authority does not change
    // mid-frame, and the hot loop must not repeat the check.
    const mayDamage = this.hasDamageAuthority();

    for (const [entityId, entry] of this.tracked) {
      const entity = this.entityManager.getEntity(entityId);
      if (!entity) {
        this.releaseEntity(entityId);
        continue;
      }

      let rotationChanged = false;
      let burnActive = false;
      let burnDamagePerSecond = 0;
      let burnRadius = 0;
      let burnGlow = 0;

      for (const effect of entry.effects) {
        if (!effect.enabled) continue;

        if (effect.kind === 'rotate') {
          const deltaRad = (effect.speedDegPerSec * Math.PI / 180) * step;
          entry.runtime.spinAngleRad += deltaRad;
          rotationChanged = true;
          continue;
        }

        if (effect.kind === 'burn' || effect.kind === 'damageZone') {
          // A finite burn that ran out stops damaging but keeps the effect
          // visible until the author disables it, so the object still looks
          // scorched/burning without being a permanent damage source.
          if (entry.runtime.burnFinished) continue;

          burnActive = true;
          burnDamagePerSecond = Math.max(burnDamagePerSecond, effect.damagePerSecond);
          burnRadius = Math.max(burnRadius, effect.radius);
          if (effect.kind === 'burn') {
            burnGlow = Math.max(burnGlow, effect.glowIntensity);
          }

          if (effect.kind === 'burn' && effect.durationSec > 0) {
            entry.runtime.burnElapsed += step;
            if (entry.runtime.burnElapsed >= effect.durationSec) {
              entry.runtime.burnFinished = true;
              this.clearBurnVisual(entityId, entry);
              continue;
            }
          }

          // Accumulate so low frame rates cannot silently skip damage.
          // Non-authoritative clients still advance visuals but never deal it.
          if (mayDamage) {
            entry.runtime.damageAccumulator += burnDamagePerSecond * step;
            this.applyAreaDamage(entity, burnRadius, entry.runtime.damageAccumulator);
            entry.runtime.damageAccumulator = 0;
          } else {
            this.skippedDamageTicks += 1;
          }
        }
      }

      if (rotationChanged) {
        this.applyRotation(entity, entry);
      }
      if (burnActive && burnGlow > 0) {
        this.applyBurnVisual(entityId, entry, burnGlow, step);
      }
    }
  }

  /**
   * How many objects this system is currently driving.
   *
   * Exposed because "the Rotate button does nothing" is impossible to diagnose
   * from the outside: the system is registered through a `{ update }` ADAPTER
   * (`RuntimeAuxiliaryAssembly`), so the registry entry is a plain object whose
   * `getDebugState` reports the adapter's derived capabilities, not this class.
   * There was previously no way to ask the question "is it tracking anything?"
   * without adding a temporary console.log, which is exactly the wrong instinct
   * when the interesting state is one boolean away.
   */
  getTrackedObjectCount(): number {
    return this.tracked.size;
  }

  destroy(): void {
    while (this.lifecycleDisposers.length > 0) {
      this.lifecycleDisposers.pop()?.();
    }
    this.reset();
    this.entityManager = null;
  }

  /** Clear all transient state; used on hard runtime reset. */
  reset(): void {
    for (const [entityId, entry] of [...this.tracked]) {
      this.clearBurnVisual(entityId, entry);
      this.releaseEntity(entityId);
    }
    this.tracked.clear();
  }

  /** Read-only introspection for editor tooling. */
  getEffectsFor(entityId: string): ObjectEffect[] {
    return this.tracked.get(entityId)?.effects ?? [];
  }

  private trackEntity(entity: Entity): void {
    const effects = this.readEffects(entity);
    if (effects.length === 0) {
      // The component may have just been emptied or removed (the Inspector's
      // "Remove effect" rewrites the list in place). Keeping a stale entry
      // would spin an object that the author just un-configured.
      this.releaseEntity(entity.id);
      return;
    }

    const existing = this.tracked.get(entity.id);
    if (existing) {
      // Refresh the effect list, but KEEP the runtime state. That state holds
      // the integrated spin angle and the burn elapsed timer: resetting it
      // because a slider moved would visibly snap the object back to its
      // authored rotation and restart a burning object's timer mid-flame.
      // Changed effects are rare (an inspector edit) and a stale field here is
      // far less bad than a jump cut, so the conservative merge wins.
      existing.effects = effects;
      return;
    }

    const rotation = entity.getRotation();
    this.tracked.set(entity.id, {
      entityId: entity.id,
      effects,
      runtime: createObjectBehaviorRuntimeState(),
      baseRotation: { x: rotation.x, y: rotation.y, z: rotation.z },
      baseEmissive: 0,
    });
  }

  private readEffects(entity: Entity): ObjectEffect[] {
    const component = entity.getComponent(OBJECT_BEHAVIOR_COMPONENT);
    if (!component) return [];
    const data = component.data as { effects?: unknown } | undefined;
    return normalizeObjectEffects(data?.effects);
  }

  private releaseEntity(entityId: string): void {
    this.tracked.delete(entityId);
  }

  private applyRotation(entity: Entity, entry: TrackedBehavior): void {
    let axis: 'x' | 'y' | 'z' = 'y';
    for (const effect of entry.effects) {
      if (effect.kind === 'rotate' && effect.enabled) {
        axis = effect.axis;
        break;
      }
    }

    const angle = entry.runtime.spinAngleRad;
    entity.setRotation({
      x: axis === 'x' ? entry.baseRotation.x + angle : entry.baseRotation.x,
      y: axis === 'y' ? entry.baseRotation.y + angle : entry.baseRotation.y,
      z: axis === 'z' ? entry.baseRotation.z + angle : entry.baseRotation.z,
    });
    // Push the rotation onto the live mesh too, otherwise the gizmo/inspector
    // and the visible object would drift apart during play.
    this.entityRenderer.syncEntity?.(entity);
  }

  private applyBurnVisual(
    entityId: string,
    entry: TrackedBehavior,
    glowIntensity: number,
    dt: number,
  ): void {
    const mesh = this.entityRenderer.getMeshForEntity?.(entityId);
    if (!mesh) return;

    // 9 Hz flicker reads as fire without shimmering at 144 fps.
    const phase = (entry.runtime.burnElapsed * 9) % (Math.PI * 2);
    const pulse = 0.72 + Math.sin(phase) * 0.28;
    mesh.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const material = child.material as THREE.MeshStandardMaterial | THREE.MeshBasicMaterial | undefined;
      if (!material || !('emissive' in material)) return;
      const materialTyped = material as THREE.MeshStandardMaterial;
      if (entry.baseEmissive === 0 && materialTyped.emissive) {
        entry.baseEmissive = materialTyped.emissive.getHex();
      }
      materialTyped.emissive.setHex(0xff5a1a);
      materialTyped.emissiveIntensity = glowIntensity * pulse;
    });

    if (dt > 0) {
      entry.runtime.burnElapsed = Math.max(0, entry.runtime.burnElapsed);
    }
  }

  private clearBurnVisual(entityId: string, entry: TrackedBehavior): void {
    const mesh = this.entityRenderer.getMeshForEntity?.(entityId);
    if (!mesh) return;
    mesh.traverse((child) => {
      if (!(child instanceof THREE.Mesh)) return;
      const material = child.material as THREE.MeshStandardMaterial | undefined;
      if (!material || !('emissive' in material)) return;
      material.emissive.setHex(entry.baseEmissive);
      material.emissiveIntensity = 1;
    });
  }

  /**
   * Applies accumulated damage to every health-registered entity inside the
   * radius. HealthSystem already handles armor, shields and death events.
   */
  private applyAreaDamage(source: Entity, radius: number, amount: number): void {
    if (amount <= 0 || radius <= 0 || !this.entityManager) return;

    const origin = source.getPosition();
    const radiusSq = radius * radius;

    for (const candidate of this.entityManager.getEntities()) {
      if (candidate.id === source.id) continue;
      const health = this.healthSystem.get(candidate.id);
      if (!health || !health.isAlive) continue;
      // Environment objects are not damage sources themselves; without this a
      // burning rock would also hurt the other rocks in the radius.
      if (candidate.hasComponent(OBJECT_BEHAVIOR_COMPONENT)) continue;

      const position = candidate.getPosition();
      const dx = position.x - origin.x;
      const dy = position.y - origin.y;
      const dz = position.z - origin.z;
      if (dx * dx + dy * dy + dz * dz > radiusSq) continue;

      this.healthSystem.applyDamage(candidate.id, {
        amount,
        type: 'fire',
        sourceId: source.id,
      });
    }
  }

  /** Exposed for tooling: position helper avoids allocating in the hot loop. */
  distanceSqTo(entity: Entity, x: number, y: number, z: number): number {
    this.scratchVector.set(x, y, z);
    const position = entity.getPosition();
    const dx = position.x - x;
    const dy = position.y - y;
    const dz = position.z - z;
    return dx * dx + dy * dy + dz * dz;
  }
}

export type { DamageablePlayerLike };
