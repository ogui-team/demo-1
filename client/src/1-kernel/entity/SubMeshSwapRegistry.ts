// File: client/src/1-kernel/entity/SubMeshSwapRegistry.ts
// Phase 2 / P1 — Entity & Archetype Architecture.
//
// Data structures for dynamic armor swaps. Each race model (and each procedural
// tier variant of it) is authored as a single mesh with named sub-mesh regions
// (e.g. "torso", "legs", "hands", "head", "cape"). Equipping armor swaps the
// sub-mesh index rendered at an equipment slot instead of spawning a separate
// mesh per piece.
//
// This registry owns:
//  - Slot IDs -> human-readable slot names (helm, chest, legs, hands, boots,
//    cloak, mainHand, offHand).
//  - Per race model + tier: sub-mesh index per slot (which slice of the
//    authored mesh the slot draws).
//  - Per entity: the currently equipped sub-mesh index per slot, so a swap is a
//    single integer write that the render layer reads to rebind the instance.
//
// Design rules:
//  - Data-driven only: no render, gameplay, or runtime imports.
//  - Slot IDs are Smi integers; sub-mesh indices are Smi integers.
//  - Unknown slots and missing race/tier entries degrade to "no swap" (sub-mesh
//    index -1) rather than throwing, so an un-authored race never crashes the
//    swap path.

import { assertSmi } from '@engine/0-foundation/foundation/SmiNumbers';

export type SubMeshSlotId = number;
export type SubMeshIndex = number;
export const NO_SUB_MESH: SubMeshIndex = -1;

export interface SubMeshSlotDef {
  readonly id: SubMeshSlotId;
  readonly name: string;
}

/**
 * A race model + procedural tier keyed by (raceId, tierId). The tier lets a
 * single race model have progressively detailed armor slices (e.g. tier 0 =
 * whitebox placeholder, tier 3 = final high-poly).
 */
export interface RaceTierKey {
  readonly raceId: string;
  readonly tierId: number;
}

function raceTierKeyString(key: RaceTierKey): string {
  return `${key.raceId}|${key.tierId}`;
}

/** Per (race, tier): slot id -> sub-mesh index. */
export interface SubMeshMap {
  readonly slots: Map<SubMeshSlotId, SubMeshIndex>;
}

/** Per entity: slot id -> equipped sub-mesh index. */
export interface EntitySwapState {
  readonly entityId: number;
  readonly swaps: Map<SubMeshSlotId, SubMeshIndex>;
}

const DEFAULT_SLOTS: SubMeshSlotDef[] = [
  { id: 0, name: 'helm' },
  { id: 1, name: 'chest' },
  { id: 2, name: 'legs' },
  { id: 3, name: 'hands' },
  { id: 4, name: 'boots' },
  { id: 5, name: 'cloak' },
  { id: 6, name: 'mainHand' },
  { id: 7, name: 'offHand' },
];

export class SubMeshSwapRegistry {
  private readonly slotsById = new Map<SubMeshSlotId, SubMeshSlotDef>();
  private readonly slotsByName = new Map<string, SubMeshSlotDef>();
  /** (raceId|tierId) -> slot id -> sub-mesh index. */
  private readonly raceTierMaps = new Map<string, SubMeshMap>();
  /** entityId -> slot id -> equipped sub-mesh index. */
  private readonly entitySwaps = new Map<number, EntitySwapState>();
  private _nextSlotId = DEFAULT_SLOTS.length;

  constructor() {
    for (const def of DEFAULT_SLOTS) {
      this.registerSlot(def.id, def.name);
    }
  }

  /** Number of registered slots. */
  get slotCount(): number {
    return this.slotsById.size;
  }

  /** Number of entities carrying swap state. */
  get entityCount(): number {
    return this.entitySwaps.size;
  }

  /**
   * Register an equipment slot. Returns the slot id.
   *
   * Slots are stable across sessions: the same name always maps to the same id.
   */
  registerSlot(id: SubMeshSlotId, name: string): SubMeshSlotId {
    assertSmi(id, 'SubMeshSwapRegistry.registerSlot id');
    if (this.slotsById.has(id)) {
      throw new Error(`[SubMeshSwapRegistry] slot id ${id} already registered.`);
    }
    if (this.slotsByName.has(name)) {
      throw new Error(`[SubMeshSwapRegistry] slot name '${name}' already registered.`);
    }
    const def: SubMeshSlotDef = { id, name };
    this.slotsById.set(id, def);
    this.slotsByName.set(name, def);
    return id;
  }

  /** Allocate a fresh slot id for a new slot name. */
  allocateSlot(name: string): SubMeshSlotId {
    if (this.slotsByName.has(name)) {
      return this.slotsByName.get(name)!.id;
    }
    const id = this._nextSlotId;
    this._nextSlotId += 1;
    assertSmi(id, 'SubMeshSwapRegistry.allocateSlot');
    return this.registerSlot(id, name);
  }

  /** Slot id by name, or null when unknown. */
  slotIdByName(name: string): SubMeshSlotId | null {
    const def = this.slotsByName.get(name);
    return def ? def.id : null;
  }

  /** Slot name by id, or null when unknown. */
  slotNameById(id: SubMeshSlotId): string | null {
    const def = this.slotsById.get(id);
    return def ? def.name : null;
  }

  /** All registered slot definitions. */
  getSlots(): SubMeshSlotDef[] {
    return [...this.slotsById.values()];
  }

  /**
   * Author the sub-mesh index for a slot on a (race, tier).
   *
   * Call once per authored race/tier/slot combination. Overwriting replaces the
   * previous index (last author wins).
   */
  authorSubMeshIndex(key: RaceTierKey, slotId: SubMeshSlotId, subMeshIndex: SubMeshIndex): void {
    assertSmi(slotId, 'SubMeshSwapRegistry.authorSubMeshIndex slotId');
    assertSmi(subMeshIndex, 'SubMeshSwapRegistry.authorSubMeshIndex subMeshIndex');
    if (!this.slotsById.has(slotId)) {
      throw new RangeError(
        `[SubMeshSwapRegistry] slot id ${slotId} is not registered.`,
      );
    }
    const mapKey = raceTierKeyString(key);
    let map = this.raceTierMaps.get(mapKey);
    if (!map) {
      map = { slots: new Map() };
      this.raceTierMaps.set(mapKey, map);
    }
    map.slots.set(slotId, subMeshIndex);
  }

  /** The authored sub-mesh index for a slot on a (race, tier), or NO_SUB_MESH. */
  authoredSubMeshIndex(key: RaceTierKey, slotId: SubMeshSlotId): SubMeshIndex {
    assertSmi(slotId, 'SubMeshSwapRegistry.authoredSubMeshIndex slotId');
    const map = this.raceTierMaps.get(raceTierKeyString(key));
    if (!map) return NO_SUB_MESH;
    const index = map.slots.get(slotId);
    return index ?? NO_SUB_MESH;
  }

  /** All authored (race, tier) keys. */
  getAuthoredKeys(): RaceTierKey[] {
    const keys: RaceTierKey[] = [];
    for (const mapKey of this.raceTierMaps.keys()) {
      const [raceId, tierId] = mapKey.split('|');
      keys.push({ raceId, tierId: Number(tierId) });
    }
    return keys;
  }

  /**
   * Equip a sub-mesh index on an entity for a slot.
   *
   * `subMeshIndex` is the index into the race model's sub-mesh array for the
   * equipped item. Use NO_SUB_MESH to unequip (draw the base body slice).
   */
  equipSubMesh(
    entityId: number,
    slotId: SubMeshSlotId,
    subMeshIndex: SubMeshIndex,
  ): void {
    assertSmi(entityId, 'SubMeshSwapRegistry.equipSubMesh entityId');
    assertSmi(slotId, 'SubMeshSwapRegistry.equipSubMesh slotId');
    assertSmi(subMeshIndex, 'SubMeshSwapRegistry.equipSubMesh subMeshIndex');
    if (!this.slotsById.has(slotId)) {
      throw new RangeError(
        `[SubMeshSwapRegistry] slot id ${slotId} is not registered.`,
      );
    }
    let state = this.entitySwaps.get(entityId);
    if (!state) {
      state = { entityId, swaps: new Map() };
      this.entitySwaps.set(entityId, state);
    }
    state.swaps.set(slotId, subMeshIndex);
  }

  /** Unequip a slot on an entity (revert to NO_SUB_MESH). */
  unequipSubMesh(entityId: number, slotId: SubMeshSlotId): void {
    assertSmi(entityId, 'SubMeshSwapRegistry.unequipSubMesh entityId');
    assertSmi(slotId, 'SubMeshSwapRegistry.unequipSubMesh slotId');
    const state = this.entitySwaps.get(entityId);
    if (!state) return;
    state.swaps.delete(slotId);
    if (state.swaps.size === 0) {
      this.entitySwaps.delete(entityId);
    }
  }

  /** The equipped sub-mesh index for an entity/slot, or NO_SUB_MESH. */
  equippedSubMeshIndex(entityId: number, slotId: SubMeshSlotId): SubMeshIndex {
    assertSmi(entityId, 'SubMeshSwapRegistry.equippedSubMeshIndex entityId');
    assertSmi(slotId, 'SubMeshSwapRegistry.equippedSubMeshIndex slotId');
    const state = this.entitySwaps.get(entityId);
    if (!state) return NO_SUB_MESH;
    const index = state.swaps.get(slotId);
    return index ?? NO_SUB_MESH;
  }

  /** All swaps for an entity (slot id -> sub-mesh index). */
  getEntitySwaps(entityId: number): Map<SubMeshSlotId, SubMeshIndex> | undefined {
    return this.entitySwaps.get(entityId)?.swaps;
  }

  /** Remove all swap state for an entity. */
  clearEntity(entityId: number): void {
    this.entitySwaps.delete(entityId);
  }

  /** Clear all swap state (world reset / new seed). */
  clear(): void {
    this.entitySwaps.clear();
  }
}

export const subMeshSwapRegistry = new SubMeshSwapRegistry();
