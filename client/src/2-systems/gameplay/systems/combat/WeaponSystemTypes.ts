/**
 * WeaponSystemTypes.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * All interfaces, types, and adapter surfaces formerly defined inline in
 * WeaponSystem.ts, extracted so the simulation file is not a wall of type
 * declarations. No behaviour changes — every field, docblock and optional
 * marker is identical.
 */

import type { Entity, Vector3 } from '@engine/1-kernel/core/public-api';
import type { IPoolable } from '@engine/1-kernel/core/public-api';
import type { EffectiveWeaponStats, WeaponStatModifier } from './WeaponStatCalculator';
import type { WeaponDefinition, FireMode } from './WeaponContracts';
import type { PhysicalDamageSplit } from '@shared/contracts';
import type { HitLocation } from '@engine/1-kernel/combat/HitLocationEffects';

// ─── Internal adapter surfaces (structural, injected by bootstrap) ──────────

type GameplayCommandTransport = any;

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
  applyDamage(targetId: string, opts: {
    amount: number;
    type?: DamageType;
    sourceId?: string;
    /** Blunt/pierce/slash packet; replaces `amount` and the scalar armour. */
    physical?: PhysicalDamageSplit;
    /** Which part of the target was hit, for feedback and zone rules. */
    hitLocation?: HitLocation;
  }): number;
}

/**
 * Resolves where on the target a ray hit landed.
 *
 * Optional because a WeaponSystem without one still hits: it deals its damage
 * through the torso row. The runtime installs the real one (entity mesh bounds),
 * which is the only place that knows what the target looks like.
 */
export type HitLocationResolver = (targetId: string, point: Vector3) => HitLocation;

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

interface FireExecutionOptions {
  consumeAmmo: boolean;
  setCooldown: boolean;
  queueBurst: boolean;
  emitNetwork: boolean;
}

// ─── Public types (re-exported by WeaponSystem.ts) ──────────────────────────

export type PlayerRef = string | Entity | { id: string };

export interface WeaponFireContext {
  origin: Vector3;
  direction: Vector3;
  layerMask?: string[];
}

export interface WeaponInventoryState {
  instanceId: string;
  itemDefId: string;
  readonly stats: EffectiveWeaponStats;
  enhancementLevel: number;
  isCorrupted: boolean;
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
  equippedInstanceId: string | null;
  weapons: Map<string, WeaponInventoryState>;
  triggerHeld: boolean;
  triggerConsumed: boolean;
  chargeTime: number;
}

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
  gravityAcceleration: number;
  verticalVelocity: number;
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
    equippedWeaponId: string | null;
    equippedInstanceId: string | null;
    weaponCount: number;
    reloading: boolean;
    coolingDown: boolean;
    bursting: boolean;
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

// ─── Re-exports for consumers that imported from WeaponSystem.ts ────────────

export type { GameplayCommandTransport };
export type { DamageType };

export {
  PhysicsBodyAdapter,
  PhysicsSystemAdapter,
  HealthSystemAdapter,
  EntityWithRenderAdapter,
  EntityManagerAdapter,
  PrefabSpawnerAdapter,
  WeaponStateStoreAdapter,
  PlayerWeaponState,
  ActiveProjectile,
  FireExecutionOptions,
};
