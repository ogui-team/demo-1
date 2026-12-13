// File: client/src/1-kernel/mount/MountVehicleEngine.ts
// Phase 3 & 4 — Mount & Companion Pet System.
//
// Mount & Companion Pet System: movement speed multipliers, mount/dismount
// animation states, dismount on heavy hit/damage threshold. Companion Pet
// auto-loot pick-up radius logic.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// state and monotonic time.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type MountId = string;
export type PetId = string;
export type MountState = 'idle' | 'mounted' | 'dismounting' | 'dismounted';
export type PetState = 'idle' | 'following' | 'auto_looting' | 'stay';

export interface MountDef {
  readonly id: MountId;
  readonly name: string;
  /** Movement speed multiplier while mounted (1.0 = base, 1.6 = +60%). */
  readonly speedMultiplier: number;
  /** Dismount damage threshold — damage >= this forces dismount. Default Infinity (never). */
  readonly dismountDamageThreshold: number;
  /** Whether the mount can be used in combat. Default true. */
  readonly combatUsable: boolean;
  readonly iconId?: string;
}

export interface MountInstance {
  readonly mountId: MountId;
  readonly name: string;
  readonly speedMultiplier: number;
  readonly dismountDamageThreshold: number;
  readonly combatUsable: boolean;
}

export interface PetDef {
  readonly id: PetId;
  readonly name: string;
  /** Auto-loot pick-up radius in world units. Default 2.5. */
  readonly autoLootRadius: number;
  /** Whether the pet auto-loots nearby items. Default true. */
  readonly autoLootEnabled: boolean;
  readonly iconId?: string;
}

export interface PetInstance {
  readonly petId: PetId;
  readonly name: string;
  readonly autoLootRadius: number;
  readonly autoLootEnabled: boolean;
}

export interface MountVehicleOptions {
  /** Default mount speed multiplier. Default 1.6. */
  readonly defaultMountSpeedMultiplier?: number;
  /** Default dismount damage threshold. Default Infinity. */
  readonly defaultDismountDamageThreshold?: number;
}

export interface MountResult {
  readonly ok: boolean;
  readonly mountId: MountId | null;
  readonly reason?: string;
}

export interface PetLootResult {
  readonly looted: boolean;
  readonly itemId: string | null;
  readonly reason?: string;
}

/** Monotonic ms for duration maths. Injected `nowMs` stamps must be in this
 *  same domain (performance.now) or the duration getters mix clocks. */
function monotonicNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export class MountVehicleEngine {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<MountVehicleOptions>;
  private readonly mounts = new Map<MountId, MountDef>();
  private readonly pets = new Map<PetId, PetDef>();
  private activeMount: MountInstance | null = null;
  private activePet: PetInstance | null = null;
  private mountState: MountState = 'dismounted';
  private petState: PetState = 'idle';
  private mountStateSince = 0;
  private petStateSince = 0;

  constructor(options: Partial<MountVehicleOptions> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.opts = {
      defaultMountSpeedMultiplier: options.defaultMountSpeedMultiplier ?? 1.6,
      defaultDismountDamageThreshold: options.defaultDismountDamageThreshold ?? Infinity,
    };
  }

  /** Subscribe to mount/pet events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a mount/pet event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Register a mount definition. */
  registerMount(def: MountDef): void {
    this.mounts.set(def.id, def);
    this.emit('mount_registered', { mountId: def.id, name: def.name });
  }

  /** Register a pet definition. */
  registerPet(def: PetDef): void {
    this.pets.set(def.id, def);
    this.emit('pet_registered', { petId: def.id, name: def.name });
  }

  /** Get a mount definition. */
  getMount(mountId: MountId): MountDef | null {
    return this.mounts.get(mountId) ?? null;
  }

  /** Get a pet definition. */
  getPet(petId: PetId): PetDef | null {
    return this.pets.get(petId) ?? null;
  }

  /** All mounts. */
  get allMounts(): ReadonlyArray<MountDef> {
    return [...this.mounts.values()];
  }

  /** All pets. */
  get allPets(): ReadonlyArray<PetDef> {
    return [...this.pets.values()];
  }

  /** Current mount state. */
  get state(): MountState {
    return this.mountState;
  }

  /** Current pet state. */
  get petMountState(): PetState {
    return this.petState;
  }

  /** Currently mounted mount, or null. */
  get activeMountInstance(): MountInstance | null {
    return this.activeMount;
  }

  /** Currently active pet, or null. */
  get activePetInstance(): PetInstance | null {
    return this.activePet;
  }

  /** Current movement speed multiplier (1.0 when dismounted). */
  get currentSpeedMultiplier(): number {
    return this.mountState === 'mounted' && this.activeMount ? this.activeMount.speedMultiplier : 1.0;
  }

  /**
   * Mount a mount. Returns MountResult.
   */
  mount(mountId: MountId, nowMs: number): MountResult {
    const def = this.mounts.get(mountId);
    if (!def) return { ok: false, mountId: null, reason: 'mount_not_found' };
    if (this.mountState === 'mounted') return { ok: false, mountId: null, reason: 'already_mounted' };

    const instance: MountInstance = {
      mountId: def.id,
      name: def.name,
      speedMultiplier: def.speedMultiplier,
      dismountDamageThreshold: def.dismountDamageThreshold,
      combatUsable: def.combatUsable,
    };

    this.activeMount = instance;
    this.mountState = 'mounted';
    this.mountStateSince = nowMs;
    this.emit('mounted', { mountId: def.id, name: def.name, at: nowMs });
    return { ok: true, mountId: def.id };
  }

  /** Dismount the current mount. */
  dismount(nowMs: number): MountResult {
    if (this.mountState !== 'mounted' || !this.activeMount) {
      return { ok: false, mountId: null, reason: 'not_mounted' };
    }

    const mountId = this.activeMount.mountId;
    const name = this.activeMount.name;
    this.activeMount = null;
    this.mountState = 'dismounted';
    this.mountStateSince = nowMs;
    this.emit('dismounted', { mountId, name, at: nowMs });
    return { ok: true, mountId };
  }

  /**
   * Apply damage to the mounted player. If damage >= dismount threshold,
   * force dismount. Returns true when a dismount occurred.
   */
  applyHit(damage: number, nowMs: number): { readonly dismounted: boolean; readonly mountId?: MountId } {
    if (this.mountState !== 'mounted' || !this.activeMount) {
      return { dismounted: false };
    }

    const threshold = this.activeMount.dismountDamageThreshold;
    if (damage >= threshold) {
      const mountId = this.activeMount.mountId;
      this.activeMount = null;
      this.mountState = 'dismounted';
      this.mountStateSince = nowMs;
      this.emit('dismounted_on_hit', { mountId, damage, at: nowMs });
      return { dismounted: true, mountId };
    }

    return { dismounted: false };
  }

  /**
   * Set mount state manually (e.g. for animation states).
   */
  setMountState(state: MountState, nowMs: number): void {
    this.mountState = state;
    this.mountStateSince = nowMs;
    this.emit('mount_state_changed', { state, at: nowMs });
  }

  /** Summon a pet. */
  summonPet(petId: PetId, nowMs: number): { readonly ok: boolean; readonly petId: PetId | null; readonly reason?: string } {
    const def = this.pets.get(petId);
    if (!def) return { ok: false, petId: null, reason: 'pet_not_found' };
    if (this.petState !== 'idle' && this.activePet) {
      return { ok: false, petId: null, reason: 'pet_already_active' };
    }

    const instance: PetInstance = {
      petId: def.id,
      name: def.name,
      autoLootRadius: def.autoLootRadius,
      autoLootEnabled: def.autoLootEnabled,
    };

    this.activePet = instance;
    this.petState = 'following';
    this.petStateSince = nowMs;
    this.emit('pet_summoned', { petId: def.id, name: def.name, at: nowMs });
    return { ok: true, petId: def.id };
  }

  /** Dismiss the active pet. */
  dismissPet(nowMs: number): { readonly ok: boolean; readonly petId?: PetId } {
    if (this.petState === 'idle' || !this.activePet) {
      return { ok: false };
    }

    const petId = this.activePet.petId;
    this.activePet = null;
    this.petState = 'idle';
    this.petStateSince = nowMs;
    this.emit('pet_dismissed', { petId, at: nowMs });
    return { ok: true, petId };
  }

  /**
   * Auto-loot check: when a pet is following and auto-loot is enabled, return
   * item ids within the pet's pick-up radius. Caller removes looted items.
   */
  checkAutoLoot(
    petPosition: { x: number; y: number; z: number },
    nearbyItems: ReadonlyArray<{ readonly itemId: string; readonly x: number; readonly y: number; readonly z: number }>,
    nowMs: number = monotonicNowMs(),
  ): PetLootResult[] {
    const results: PetLootResult[] = [];
    if (!this.activePet || !this.activePet.autoLootEnabled || this.petState !== 'following') {
      return results;
    }

    const radius = this.activePet.autoLootRadius;
    const radiusSq = radius * radius;

    for (const item of nearbyItems) {
      const dx = item.x - petPosition.x;
      const dy = item.y - petPosition.y;
      const dz = item.z - petPosition.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq <= radiusSq) {
        this.petState = 'auto_looting';
        this.petStateSince = nowMs;
        this.emit('pet_loot_pickup', { petId: this.activePet.petId, itemId: item.itemId, at: Date.now() });
        results.push({ looted: true, itemId: item.itemId });
      }
    }

    if (results.length === 0 && this.petState === 'auto_looting') {
      this.petState = 'following';
    }

    return results;
  }

  /** Set pet state. */
  setPetState(state: PetState, nowMs: number): void {
    this.petState = state;
    this.petStateSince = nowMs;
    this.emit('pet_state_changed', { state, at: nowMs });
  }

  /** Mount state duration ms (monotonic domain; see monotonicNowMs). */
  get mountStateDurationMs(): number {
    return this.mountStateSince >= 0 ? monotonicNowMs() - this.mountStateSince : 0;
  }

  /** Pet state duration ms (monotonic domain; see monotonicNowMs). */
  get petStateDurationMs(): number {
    return this.petStateSince >= 0 ? monotonicNowMs() - this.petStateSince : 0;
  }

  /** Clear everything. */
  clear(): void {
    this.activeMount = null;
    this.activePet = null;
    this.mountState = 'dismounted';
    this.petState = 'idle';
    this.mountStateSince = 0;
    this.petStateSince = 0;
  }
}

/** Build a mount definition. */
export function makeMountDef(def: {
  readonly id: MountId;
  readonly name: string;
  readonly speedMultiplier?: number;
  readonly dismountDamageThreshold?: number;
  readonly combatUsable?: boolean;
  readonly iconId?: string;
}): MountDef {
  return {
    id: def.id,
    name: def.name,
    speedMultiplier: def.speedMultiplier ?? 1.6,
    dismountDamageThreshold: def.dismountDamageThreshold ?? Infinity,
    combatUsable: def.combatUsable ?? true,
    iconId: def.iconId,
  };
}

/** Build a pet definition. */
export function makePetDef(def: {
  readonly id: PetId;
  readonly name: string;
  readonly autoLootRadius?: number;
  readonly autoLootEnabled?: boolean;
  readonly iconId?: string;
}): PetDef {
  return {
    id: def.id,
    name: def.name,
    autoLootRadius: def.autoLootRadius ?? 2.5,
    autoLootEnabled: def.autoLootEnabled ?? true,
    iconId: def.iconId,
  };
}
