// File: client/src/2-gameplay/dungeon/DungeonFloorOrchestrator.ts
// Phase 5 — Procedural Dungeon Floor Loop.
//
// Integrates WorldSeedGenerator, SpatialHashGrid3D, AIMobSpawnerOrchestrator,
// and QuestSystemOrchestrator. Manages procedural dungeon generation, room
// clear triggers, boss door unlock logic, and exit portal spawn.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// timestamps and world seed.
//
// Layer rule: imports from 0-foundation, 1-kernel, and within 2-gameplay.

import { Vec3 } from '@engine/1-kernel/core/runtime';
import { WorldSeedGenerator, type DungeonGraph, type SpawnDistribution } from '@engine/1-kernel/procedural/WorldSeedGenerator';
import { SpatialHashGrid3D } from '@engine/1-kernel/spatial/SpatialHashGrid3D';
import { AIMobSpawnerOrchestrator, type MobTemplate, type SpawnZone } from '../ai/AIMobSpawnerOrchestrator';
import { QuestSystemOrchestrator } from '../quest/QuestSystemOrchestrator';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type RoomId = string;
export type DoorId = string;
export type FloorState = 'generating' | 'exploring' | 'boss_active' | 'completed';

export interface DungeonRoom {
  readonly id: RoomId;
  readonly index: number;
  readonly position: { x: number; y: number; z: number };
  readonly radius: number;
  readonly type: 'entrance' | 'normal' | 'treasure' | 'boss' | 'exit';
  readonly cleared: boolean;
}

export interface DungeonDoor {
  readonly id: DoorId;
  readonly fromRoom: RoomId;
  readonly toRoom: RoomId;
  readonly locked: boolean;
  readonly requiredKey?: string;
  readonly opened: boolean;
}

export interface DungeonFloorDef {
  readonly floorId: string;
  readonly dungeonId: string;
  readonly floorNumber: number;
  readonly rooms: ReadonlyArray<DungeonRoom>;
  readonly doors: ReadonlyArray<DungeonDoor>;
  readonly entranceRoomId: RoomId;
  readonly bossRoomId: RoomId | null;
  readonly exitRoomId: RoomId | null;
}

export interface FloorClearResult {
  readonly roomId: RoomId;
  readonly cleared: boolean;
  readonly allRoomsCleared: boolean;
  readonly bossDefeated: boolean;
  readonly exitUnlocked: boolean;
}

export interface DungeonFloorOptions {
  /** World seed for deterministic generation. */
  readonly worldSeed: number;
  /** Spatial grid cell size. Default 8 metres. */
  readonly cellSize?: number;
}

export class DungeonFloorOrchestrator {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly worldSeed: WorldSeedGenerator;
  private spatialGrid: SpatialHashGrid3D;
  private readonly mobSpawner: AIMobSpawnerOrchestrator;
  private readonly questOrchestrator: QuestSystemOrchestrator;

  private readonly floors = new Map<string, DungeonFloorDef>();
  private readonly roomMobs = new Map<RoomId, string[]>(); // roomId -> mob ids
  private readonly doorStates = new Map<DoorId, boolean>(); // doorId -> opened
  private readonly roomCleared = new Map<RoomId, boolean>();
  private _currentFloorId: string | null = null;
  private floorState: FloorState = 'generating';

  constructor(options: DungeonFloorOptions, questOrchestrator: QuestSystemOrchestrator, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.worldSeed = new WorldSeedGenerator(options.worldSeed);
    this.questOrchestrator = questOrchestrator;
    this.spatialGrid = new SpatialHashGrid3D(options.cellSize ?? 8);
    this.mobSpawner = new AIMobSpawnerOrchestrator({
      worldSeed: options.worldSeed,
      cellSize: options.cellSize ?? 8,
    });
  }

  /** Subscribe to dungeon events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a dungeon event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Spatial hash grid for dungeon entity broadphase. */
  getGrid(): SpatialHashGrid3D {
    return this.spatialGrid;
  }

  /** Mob spawner for dungeon mob population. */
  getMobSpawner(): AIMobSpawnerOrchestrator {
    return this.mobSpawner;
  }

  /** Quest orchestrator for dungeon quests. */
  getQuestOrchestrator(): QuestSystemOrchestrator {
    return this.questOrchestrator;
  }

  /** Current floor state. */
  get state(): FloorState {
    return this.floorState;
  }

  /** Current floor id. */
  get currentFloorId(): string | null {
    return this._currentFloorId;
  }

  /** All floor definitions. */
  get allFloors(): ReadonlyArray<DungeonFloorDef> {
    return [...this.floors.values()];
  }

  /** Generate a dungeon floor from a dungeon graph. */
  generateFloor(graph: DungeonGraph, floorNumber: number, dungeonId: string, nowMs: number): DungeonFloorDef {
    const floorId = `floor_${dungeonId}_${floorNumber}`;
    const rooms: DungeonRoom[] = [];
    const doors: DungeonDoor[] = [];

    // Create rooms from graph nodes.
    for (let i = 0; i < graph.roomCount; i += 1) {
      const x = graph.roomPositions[i * 2];
      const z = graph.roomPositions[i * 2 + 1];
      const r = graph.roomRadii[i];

      let type: 'entrance' | 'normal' | 'treasure' | 'boss' | 'exit' = 'normal';
      if (i === 0) type = 'entrance';
      else if (i === graph.roomCount - 1) type = 'exit';
      else if (graph.roomCount > 2 && i === Math.floor(graph.roomCount / 2)) type = 'boss';

      rooms.push({
        id: `room_${floorId}_${i}`,
        index: i,
        position: { x, y: 0, z },
        radius: r,
        type,
        cleared: false,
      });
    }

    // Create doors from graph edges.
    for (let i = 0; i < graph.corridorCount; i += 1) {
      const fromIdx = graph.adjacency[i * 2];
      const toIdx = graph.adjacency[i * 2 + 1];
      const fromRoom = rooms[fromIdx];
      const toRoom = rooms[toIdx];
      if (!fromRoom || !toRoom) continue;

      const isBossDoor = fromRoom.type === 'boss' || toRoom.type === 'boss';
      doors.push({
        id: `door_${floorId}_${i}`,
        fromRoom: fromRoom.id,
        toRoom: toRoom.id,
        locked: isBossDoor,
        requiredKey: isBossDoor ? `boss_key_${floorId}` : undefined,
        opened: false,
      });
    }

    const entranceRoom = rooms[0];
    const bossRoom = rooms.find((r) => r.type === 'boss') ?? null;
    const exitRoom = rooms.find((r) => r.type === 'exit') ?? null;

    const floor: DungeonFloorDef = {
      floorId,
      dungeonId,
      floorNumber,
      rooms,
      doors,
      entranceRoomId: entranceRoom.id,
      bossRoomId: bossRoom?.id ?? null,
      exitRoomId: exitRoom?.id ?? null,
    };

    this.floors.set(floorId, floor);
    this._currentFloorId = floorId;
    this.floorState = 'exploring';

    // Initialize room cleared states.
    for (const room of rooms) {
      this.roomCleared.set(room.id, false);
    }
    // Initialize door states.
    for (const door of doors) {
      this.doorStates.set(door.id, door.opened);
    }

    // Spawn mobs in each room.
    for (const room of rooms) {
      this.spawnRoomMobs(room, floorNumber, nowMs);
    }

    this.emit('floor_generated', { floorId, floorNumber, roomCount: rooms.length, doorCount: doors.length });

    return floor;
  }

  /** Get a floor definition. */
  getFloor(floorId: string): DungeonFloorDef | null {
    return this.floors.get(floorId) ?? null;
  }

  /** Get current floor. */
  getCurrentFloor(): DungeonFloorDef | null {
    if (!this._currentFloorId) return null;
    return this.floors.get(this._currentFloorId) ?? null;
  }

  /** Get a room by id. */
  getRoom(roomId: RoomId): DungeonRoom | null {
    const floor = this.getCurrentFloor();
    if (!floor) return null;
    return floor.rooms.find((r) => r.id === roomId) ?? null;
  }

  /** Get a door by id. */
  getDoor(doorId: DoorId): DungeonDoor | null {
    const floor = this.getCurrentFloor();
    if (!floor) return null;
    return floor.doors.find((d) => d.id === doorId) ?? null;
  }

  /** Check if a room is cleared. */
  isRoomCleared(roomId: RoomId): boolean {
    return this.roomCleared.get(roomId) ?? false;
  }

  /** Check if a door is locked. */
  isDoorLocked(doorId: DoorId): boolean {
    const door = this.getDoor(doorId);
    if (!door) return false;
    return door.locked && !door.opened;
  }

  /**
   * Mark a room as cleared when all mobs in it are dead.
   * Returns the floor clear result.
   */
  clearRoom(roomId: RoomId, nowMs: number): FloorClearResult {
    const floor = this.getCurrentFloor();
    if (!floor) {
      return { roomId, cleared: false, allRoomsCleared: false, bossDefeated: false, exitUnlocked: false };
    }

    const room = floor.rooms.find((r) => r.id === roomId);
    if (!room) {
      return { roomId, cleared: false, allRoomsCleared: false, bossDefeated: false, exitUnlocked: false };
    }

    // Check if all mobs in this room are dead.
    const roomMobs = this.roomMobs.get(roomId) ?? [];
    const allDead = roomMobs.length > 0 && roomMobs.every((mId) => {
      const mob = this.mobSpawner.getMob(mId);
      return mob ? mob.state === 'dead' : true;
    });

    if (!allDead) {
      return { roomId, cleared: false, allRoomsCleared: false, bossDefeated: false, exitUnlocked: false };
    }

    this.roomCleared.set(roomId, true);
    const allRoomsCleared = floor.rooms.every((r) => this.roomCleared.get(r.id) === true);

    let bossDefeated = false;
    let exitUnlocked = false;

    if (room.type === 'boss' && floor.bossRoomId) {
      bossDefeated = true;
      // Unlock the exit door when boss is defeated.
      const exitDoor = floor.doors.find((d) => d.toRoom === floor.exitRoomId || d.fromRoom === floor.bossRoomId);
      if (exitDoor) {
        this.doorStates.set(exitDoor.id, true);
        exitUnlocked = true;
        this.emit('boss_door_unlocked', { floorId: this._currentFloorId ?? '', doorId: exitDoor.id, at: nowMs });
      }
    }

    if (allRoomsCleared) {
      this.floorState = 'completed';
      this.emit('floor_completed', { floorId: this._currentFloorId ?? '', at: nowMs });
    }

    this.emit('room_cleared', { floorId: this._currentFloorId ?? '', roomId, allRoomsCleared, bossDefeated, exitUnlocked, at: nowMs });

    return {
      roomId,
      cleared: true,
      allRoomsCleared,
      bossDefeated,
      exitUnlocked,
    };
  }

  /**
   * Attempt to open a door. Returns true when opened.
   */
  openDoor(doorId: DoorId, hasKey: boolean, nowMs: number): { readonly opened: boolean; readonly reason?: string } {
    const door = this.getDoor(doorId);
    if (!door) return { opened: false, reason: 'door_not_found' };
    if (door.opened) return { opened: true };
    if (door.locked && !hasKey) return { opened: false, reason: 'door_locked' };

    this.doorStates.set(doorId, true);
    this.emit('door_opened', { floorId: this.currentFloorId ?? '', doorId, at: nowMs });
    return { opened: true };
  }

  /** Spawn mobs in a room based on the room type. */
  private spawnRoomMobs(room: DungeonRoom, floorNumber: number, nowMs: number): void {
    const template: MobTemplate = room.type === 'boss' ? { archetype: 'boss', name: 'Boss', baseLevel: floorNumber * 5 + 10, health: 500, damage: 50, speed: 3, aggroRadius: 8, leashRadius: 12, lootTableId: 'boss_loot' } : { archetype: 'skeleton', name: 'Skeleton', baseLevel: floorNumber + 1, health: 50, damage: 15, speed: 2, aggroRadius: 6, leashRadius: 10, lootTableId: 'normal_loot' };

    const zone: SpawnZone = {
      id: `zone_${room.id}`,
      center: room.position,
      radius: room.radius,
      minMobs: room.type === 'boss' ? 1 : 2,
      maxMobs: room.type === 'boss' ? 1 : 4,
      archetypes: [room.type === 'boss' ? 'boss' : 'skeleton'],
      levelOffset: 0,
      respawnMs: 60000,
    };

    const result = this.mobSpawner.spawnZone(zone.id, nowMs);
    // store mob ids for room
    const mobIds = result.spawned.map((m) => m.id);
    this.roomMobs.set(room.id, mobIds);

    // Register mob hurt-boxes in spatial grid.
    for (const mob of result.spawned) {
      this.spatialGrid.insert(
        mob.id,
        new Vec3(mob.position.x - 0.5, mob.position.y - 0.5, mob.position.z - 0.5),
        new Vec3(mob.position.x + 0.5, mob.position.y + 0.5, mob.position.z + 0.5),
      );
    }
  }

  /** Get mobs in a room. */
  getRoomMobs(roomId: RoomId): string[] {
    return this.roomMobs.get(roomId) ?? [];
  }

  /** Clear all floors and mobs. */
  clear(): void {
    this.floors.clear();
    this.roomMobs.clear();
    this.doorStates.clear();
    this.roomCleared.clear();
    this._currentFloorId = null;
    this.floorState = 'generating';
    this.mobSpawner.clear();
    const cellSize = this.spatialGrid.size;
    this.spatialGrid = new SpatialHashGrid3D(cellSize);
  }
}
