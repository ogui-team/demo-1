/**
 * ProjectileRuntimeAdapter — bridges ProjectileSystem to the live engine.
 *
 * Provides the physics and health adapters that ProjectileSystem needs,
 * implemented against the existing engine systems (CollisionAuthoritySystem,
 * PhysicsSystem, HealthSystem). Client layer only — imports from 2-systems and
 * 1-kernel.
 */

import type { Vector3 } from '@engine/1-kernel/core/public-api';
import type { ProjectilePhysicsAdapter, ProjectileHealthAdapter } from '@engine/2-systems/gameplay/systems/combat/ProjectileSystem';
import type { HealthSystem } from '@engine/2-systems/gameplay/systems/HealthSystem';

interface PhysicsWorldAdapter {
  getBody(id: string): { position: Vector3; velocity?: Vector3 } | undefined;
  overlapSphere(position: Vector3, radius: number, layers: string[]): string[];
  raycastFirst(origin: Vector3, direction: Vector3, options: {
    maxDistance: number;
    layerMask?: string[];
    ignore?: string[];
  }): { entityId: string; point: Vector3; normal?: Vector3 } | null;
  addBody(id: string, config: {
    shape: 'sphere';
    radius: number;
    layer: string;
    isStatic?: boolean;
    isTrigger?: boolean;
    isSensor?: boolean;
  }): void;
  removeBody(id: string): void;
}

/** Build a ProjectilePhysicsAdapter from the engine's collision/physics systems. */
export function createProjectilePhysicsAdapter(physics: PhysicsWorldAdapter): ProjectilePhysicsAdapter {
  return {
    getBody: (id: string) => physics.getBody(id),
    overlapSphere: (position: Vector3, radius: number, layers: string[]) => physics.overlapSphere(position, radius, layers),
    raycastFirst: (origin: Vector3, direction: Vector3, options: { maxDistance: number; layerMask?: string[]; ignore?: string[] }) => physics.raycastFirst(origin, direction, options),
    addBody: (id: string, config: { shape: 'sphere'; radius: number; layer: string; isStatic?: boolean; isTrigger?: boolean; isSensor?: boolean }) => physics.addBody(id, config),
    removeBody: (id: string) => physics.removeBody(id),
  };
}

/** Build a ProjectileHealthAdapter from HealthSystem. */
export function createProjectileHealthAdapter(health: HealthSystem): ProjectileHealthAdapter {
  return {
    applyDamage: (targetId: string, opts: { amount: number; type: string; sourceId?: string }): number => {
      health.applyDamage(targetId, { amount: opts.amount, type: opts.type as any, sourceId: opts.sourceId });
      return opts.amount;
    },
  };
}
