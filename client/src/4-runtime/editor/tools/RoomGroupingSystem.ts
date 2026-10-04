import { editorError, editorInfo, editorLog, editorWarn } from '../EditorLogger';
/**
 * Room Grouping System
 * Organizes walls, floors, and decorations into hierarchical room groups
 * 
 * Each room is a parent entity that contains:
 * - Floor entity (child)
 * - Wall entities (children)
 * - Biome metadata (stored on parent)
 * - Optional decoration prefabs (children)
 * 
 * Usage:
 * ```
 * const groupSystem = new RoomGroupingSystem(sceneGraph);
 * const roomId = groupSystem.createRoom('forest', [wallId1, wallId2, floorId]);
 * groupSystem.addDecorationToRoom(roomId, decorationId);
 * ```
 */

import type { SceneGraph } from '@engine/1-kernel/core/public-api';
import { Entity } from '@engine/1-kernel/core/public-api';
import type { BiomeType } from './BiomeSystem';

export interface RoomGroupMetadata {
  roomId: string;
  biome: BiomeType;
  wallIds: string[];
  floorId: string | null;
  decorationIds: string[];
  wallsGroupId?: string;
  floorGroupId?: string;
  decorationsGroupId?: string;
  createdAt: number;
  label: string; // e.g. "Forest Room 1"
}

/** The slice of the entity manager this system needs. */
type RoomEntityManager = { getEntity(id: string): Entity | null | undefined };

export class RoomGroupingSystem {
  private sceneGraph: SceneGraph;
  private rooms: Map<string, RoomGroupMetadata> = new Map();
  private roomCounter: Map<BiomeType, number> = new Map();
  /**
   * The manager the most recent `createRoom` was called with.
   *
   * `createRoom` takes it as a parameter rather than receiving it in the
   * constructor, so `setRoomBiome` had no handle on the entities it needs to
   * update. Remembering the last one seen is what lets the setter write the
   * component through; without it the method could only touch the private map,
   * which is exactly the desync this exists to fix.
   */
  private entityManager: RoomEntityManager | null = null;

  constructor(sceneGraph: SceneGraph) {
    this.sceneGraph = sceneGraph;
  }

  /**
   * Create a new room hierarchy
   * @param biome - The biome type for this room
   * @param wallIds - IDs of wall entities to group
   * @param floorId - ID of floor entity (optional)
   * @returns The room parent entity ID
   */
  createRoom(
    entityManager: RoomEntityManager & { createEntity(type: string, config?: any): Entity },
    biome: BiomeType,
    wallIds: string[],
    floorId?: string,
  ): string {
    // Create room parent entity
    const roomNumber = (this.roomCounter.get(biome) ?? 0) + 1;
    this.roomCounter.set(biome, roomNumber);
    // Remembered so `setRoomBiome` can reach the room entities later.
    this.entityManager = entityManager;

    const label = `${biome.charAt(0).toUpperCase() + biome.slice(1)} Room ${roomNumber}`;
    
    const roomEntity = entityManager.createEntity('EditorObject_Room', {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
    });

    // Store room metadata in component
    roomEntity.addComponent({
      name: 'room',
      data: {
        biome,
        label,
        createdAt: Date.now(),
        wallCount: wallIds.length,
        hasFloor: !!floorId,
      },
    });
    roomEntity.addComponent({
      name: 'editorPlacement',
      data: {
        serialize: true,
        kind: 'entity',
        prefabId: null,
        entityType: roomEntity.type,
        authority: 'local',
        label,
      },
    });

    const roomId = roomEntity.id;

    const wallsGroupEntity = entityManager.createEntity('EditorObject_RoomWalls', {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
    });
    wallsGroupEntity.addComponent({
      name: 'editorPlacement',
      data: {
        serialize: true,
        kind: 'entity',
        prefabId: null,
        entityType: wallsGroupEntity.type,
        authority: 'local',
        label: 'Walls',
      },
    });

    const floorGroupEntity = entityManager.createEntity('EditorObject_RoomFloor', {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
    });
    floorGroupEntity.addComponent({
      name: 'editorPlacement',
      data: {
        serialize: true,
        kind: 'entity',
        prefabId: null,
        entityType: floorGroupEntity.type,
        authority: 'local',
        label: 'Floor',
      },
    });

    const decorationsGroupEntity = entityManager.createEntity('EditorObject_RoomDecorations', {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
    });
    decorationsGroupEntity.addComponent({
      name: 'editorPlacement',
      data: {
        serialize: true,
        kind: 'entity',
        prefabId: null,
        entityType: decorationsGroupEntity.type,
        authority: 'local',
        label: 'Decorations',
      },
    });

    const wallsGroupId = wallsGroupEntity.id;
    const floorGroupId = floorGroupEntity.id;
    const decorationsGroupId = decorationsGroupEntity.id;

    // Register metadata
    this.rooms.set(roomId, {
      roomId,
      biome,
      wallIds: [...wallIds],
      floorId: floorId || null,
      decorationIds: [],
      wallsGroupId,
      floorGroupId,
      decorationsGroupId,
      createdAt: Date.now(),
      label,
    });

    // Build hierarchy: group children under dedicated room subfolders
    this.sceneGraph.addChild(roomId, wallsGroupId);
    this.sceneGraph.addChild(roomId, floorGroupId);
    this.sceneGraph.addChild(roomId, decorationsGroupId);

    for (const wallId of wallIds) {
      this.sceneGraph.addChild(wallsGroupId, wallId);
    }

    if (floorId) {
      this.sceneGraph.addChild(floorGroupId, floorId);
    }

    editorLog('[RoomGroupingSystem] Room created', {
      roomId,
      label,
      biome,
      walls: wallIds.length,
      floor: !!floorId,
    });

    return roomId;
  }

  /**
   * Add a decoration to a room (will be positioned relative to room)
   */
  addDecorationToRoom(roomId: string, decorationId: string): void {
    const room = this.rooms.get(roomId);
    if (!room) {
      editorWarn('[RoomGroupingSystem] Room not found', { roomId });
      return;
    }

    room.decorationIds.push(decorationId);
    if (room.decorationsGroupId) {
      this.sceneGraph.addChild(room.decorationsGroupId, decorationId);
    } else {
      this.sceneGraph.addChild(roomId, decorationId);
    }

    editorLog('[RoomGroupingSystem] Decoration added to room', {
      roomId,
      decorationId,
      totalDecorations: room.decorationIds.length,
    });
  }

  /**
   * Get all entities that belong to a room (walls, floor, decorations)
   */
  getRoomContents(roomId: string): string[] {
    const room = this.rooms.get(roomId);
    if (!room) return [];

    const contents: string[] = [];
    if (room.floorId) contents.push(room.floorId);
    contents.push(...room.wallIds);
    contents.push(...room.decorationIds);
    return contents;
  }

  /**
   * Get room metadata
   */
  getRoomMetadata(roomId: string): RoomGroupMetadata | null {
    return this.rooms.get(roomId) || null;
  }

  /**
   * List all rooms
   */
  getAllRooms(): RoomGroupMetadata[] {
    return Array.from(this.rooms.values());
  }

  /**
   * Update room biome (doesn't change visual immediately, but stores the assignment)
   */
  setRoomBiome(roomId: string, biome: BiomeType): void {
    const room = this.rooms.get(roomId);
    if (!room) {
      editorWarn('[RoomGroupingSystem] Room not found', { roomId });
      return;
    }

    room.biome = biome;

    // Writes the component, not just the in-memory map.
    //
    // `createRoom` stores `biome` on the entity's `room` component, and that
    // component is what the Inspector reads and what serialization exports. This
    // setter only touched the private map, so the two went out of step the
    // moment a biome was changed: the Inspector kept showing the old value, the
    // save file kept the old value, and the change existed only until the map
    // was rebuilt.
    //
    // The component is the source of truth, so the source of truth is updated.
    //
    // `Entity` has no `setComponent`: components live in a `Map` keyed by name
    // and `addComponent` sets by key, so re-adding under the same name is the
    // replacement. `getComponent` returns the component object, whose `data` is
    // the payload — hence the spread below, which preserves the fields
    // `createRoom` wrote (label, wallCount, hasFloor, createdAt).
    const entity = this.entityManager?.getEntity(roomId) ?? null;
    const roomComponent = entity?.getComponent?.('room');
    if (entity && roomComponent) {
      entity.addComponent({
        name: 'room',
        data: { ...roomComponent.data, biome },
      });
    } else {
      // No component to update. Warned rather than silently dropped, because
      // the map now claims a value the world does not have.
      editorWarn('[RoomGroupingSystem] Room entity or component missing; biome not persisted', {
        roomId,
        biome,
      });
    }

    editorLog('[RoomGroupingSystem] Room biome updated', { roomId, biome });
  }

  /**
   * Export all room assignments for saving
   */
  exportRooms(): Record<string, RoomGroupMetadata> {
    const exported: Record<string, RoomGroupMetadata> = {};
    for (const [roomId, metadata] of this.rooms.entries()) {
      exported[roomId] = { ...metadata };
    }
    return exported;
  }

  /**
   * Import room assignments from saved data
   */
  importRooms(data: Record<string, RoomGroupMetadata>): void {
    for (const [roomId, metadata] of Object.entries(data)) {
      this.rooms.set(roomId, { ...metadata });
      const count = this.roomCounter.get(metadata.biome) ?? 0;
      this.roomCounter.set(metadata.biome, Math.max(count, 1));
    }
  }

  /**
   * Clear all room groupings (typically on map reset)
   */
  clearAllRooms(): void {
    this.rooms.clear();
    this.roomCounter.clear();
  }
}
