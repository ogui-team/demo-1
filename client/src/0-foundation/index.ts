/**
 * ============================================================================
 * 0-foundation/index.ts - FOUNDATION DOMAIN TYPES
 * ============================================================================
 * 
 * Central location for foundation-layer interfaces and types.
 * These define the contracts that all systems must implement.
 * 
 * Phase 1.2: Temporary export location (will be moved to public-api.ts in Phase 3)
 */

// ============================================================
// SYSTEM INTERFACES
// ============================================================

/**
 * Network replication system
 */
export interface INetworkReplicator {
  replicate?(): Promise<void>;
  subscribe?(callback: (data: unknown) => void): void;
}

/**
 * Gameplay state provider
 */
export interface IGameplayStateProvider {
  getState?(): unknown;
  setState?(state: unknown): void;
}

/**
 * Weapon system rules interface
 */
export interface IWeaponRules {
  damage?: number;
  fireRate?: number;
}

/**
 * Player state manager
 */
export interface IPlayerStateManager {
  getHealth?(): number;
  takeDamage?(amount: number): void;
  heal?(amount: number): void;
}

/**
 * Kernel entity representation
 */
export interface IKernelEntity {
  id?: string;
  position?: { x: number; y: number; z: number };
  transform?: unknown;
}

/**
 * Physics simulation system
 */
export interface IPhysicsSystem {
  step?(deltaTime: number): void;
  addBody?(entity: unknown): void;
  removeBody?(entity: unknown): void;
}

/**
 * Mesh binding system
 */
export interface IMeshBinding {
  bind?(entity: unknown, mesh: unknown): void;
  unbind?(entity: unknown): void;
  update?(deltaTime: number): void;
}

/**
 * Main engine runtime interface
 */
export interface IEngineRuntime {
  boot?(): Promise<void>;
  tick?(deltaTime: number): void;
  shutdown?(): Promise<void>;
}

/**
 * System capabilities contract
 */
export interface SystemCapabilities {
  canUpdate?: boolean;
  canRender?: boolean;
  isDeterministic?: boolean;
  hasState?: boolean;
  [key: string]: unknown;
}

// Carmack-level primitives: memory arena, SoA entity storage, symplectic
// integration and the WebGPU-driven rendering building blocks.
//
// `./gpu` needs no special handling: the WebGPU ambient globals come from
// `/// <reference types="@webgpu/types" />` in client/src/global.d.ts, which puts
// them into the whole client program, and src/0-foundation/gpu/** is type-checked
// like everything else (it is no longer in tsconfig.json's `exclude`). The runtime
// bitflags live in ./gpu/GpuConstants because @webgpu/types ships types only —
// GPUBufferUsage is undefined outside a browser with WebGPU.
export * from './memory'
export * from './ecs'
export * from './gpu'
export * from './math'
export * from './render/NullRenderer'
export * from './render/EntityRendererPort'
export * from './render/types'
