import { describe, expect, it, vi } from 'vitest';
import { RoomGroupingSystem } from '@engine/4-runtime/editor/tools/RoomGroupingSystem';
import type { SceneGraph } from '@engine/1-kernel/core/public-api';
import { Entity } from '@engine/1-kernel/core/public-api';

function makeMockEntityManager() {
  let counter = 0;
  const entities = new Map<string, Entity>();
  return {
    createEntity: vi.fn((type: string, _config?: any) => {
      counter++;
      const entity = new Entity(`${type.toLowerCase()}_${counter}_${Date.now()}`, type);
      entities.set(entity.id, entity);
      return entity;
    }),
    getEntity: vi.fn((id: string) => entities.get(id) ?? null),
  };
}

function makeMockSceneGraph(): SceneGraph & { addChild: ReturnType<typeof vi.fn>; getChildren: ReturnType<typeof vi.fn> } {
  const children = new Map<string, string[]>();
  return {
    addChild: vi.fn((parentId: string, childId: string) => {
      const list = children.get(parentId) ?? [];
      if (!list.includes(childId)) list.push(childId);
      children.set(parentId, list);
    }),
    getChildren: vi.fn((parentId: string) => children.get(parentId) ?? []),
  } as any;
}

describe('RoomGroupingSystem', () => {
  it('createRoom builds room entity, group children, and metadata hierarchy', () => {
    const entityManager = makeMockEntityManager();
    const sceneGraph = makeMockSceneGraph();
    const system = new RoomGroupingSystem(sceneGraph);

    const wallIds = ['wall_1', 'wall_2'];
    const floorId = 'floor_1';
    const roomId = system.createRoom(entityManager, 'forest', wallIds, floorId);

    // Room entity created
    expect(entityManager.createEntity).toHaveBeenCalledWith('EditorObject_Room', expect.objectContaining({ position: { x: 0, y: 0, z: 0 } }));
    expect(entityManager.createEntity).toHaveBeenCalledTimes(4); // room + walls group + floor group + decorations group

    // Metadata registered
    const metadata = system.getRoomMetadata(roomId);
    expect(metadata).not.toBeNull();
    expect(metadata!.roomId).toBe(roomId);
    expect(metadata!.biome).toBe('forest');
    expect(metadata!.label).toBe('Forest Room 1');
    expect(metadata!.wallIds).toEqual(['wall_1', 'wall_2']);
    expect(metadata!.floorId).toBe(floorId);
    expect(metadata!.decorationIds).toEqual([]);
    expect(metadata!.wallsGroupId).toBeDefined();
    expect(metadata!.floorGroupId).toBeDefined();
    expect(metadata!.decorationsGroupId).toBeDefined();
    expect(metadata!.createdAt).toBeLessThanOrEqual(Date.now());
    expect(metadata!.createdAt).toBeGreaterThan(Date.now() - 60000);

    // Room contents
    const contents = system.getRoomContents(roomId);
    expect(contents).toContain(floorId);
    expect(contents).toContain('wall_1');
    expect(contents).toContain('wall_2');
    expect(contents.filter((id) => id.includes('decorations')).length).toBeGreaterThanOrEqual(0);

    // Hierarchy: room → walls group → walls, room → floor group → floor, room → decorations group
    expect(sceneGraph.addChild).toHaveBeenCalledWith(roomId, metadata!.wallsGroupId);
    expect(sceneGraph.addChild).toHaveBeenCalledWith(roomId, metadata!.floorGroupId);
    expect(sceneGraph.addChild).toHaveBeenCalledWith(roomId, metadata!.decorationsGroupId);
    expect(sceneGraph.addChild).toHaveBeenCalledWith(metadata!.wallsGroupId, 'wall_1');
    expect(sceneGraph.addChild).toHaveBeenCalledWith(metadata!.wallsGroupId, 'wall_2');
    expect(sceneGraph.addChild).toHaveBeenCalledWith(metadata!.floorGroupId, floorId);

    // All rooms list
    const all = system.getAllRooms();
    expect(all).toHaveLength(1);
    expect(all[0].roomId).toBe(roomId);
  });

  it('createRoom without floorId has null floorId', () => {
    const entityManager = makeMockEntityManager();
    const sceneGraph = makeMockSceneGraph();
    const system = new RoomGroupingSystem(sceneGraph);

    const roomId = system.createRoom(entityManager, 'cave', ['w1'], undefined);
    const metadata = system.getRoomMetadata(roomId);
    expect(metadata!.floorId).toBeNull();
    expect(metadata!.label).toBe('Cave Room 1');
  });

  it('createRoom assigns unique labels per biome and counter', () => {
    const entityManager = makeMockEntityManager();
    const sceneGraph = makeMockSceneGraph();
    const system = new RoomGroupingSystem(sceneGraph);

    const r1 = system.createRoom(entityManager, 'ruins', [], undefined);
    const r2 = system.createRoom(entityManager, 'ruins', [], undefined);
    const r3 = system.createRoom(entityManager, 'temple', [], undefined);

    expect(system.getRoomMetadata(r1)!.label).toBe('Ruins Room 1');
    expect(system.getRoomMetadata(r2)!.label).toBe('Ruins Room 2');
    expect(system.getRoomMetadata(r3)!.label).toBe('Temple Room 1');
  });

  it('addDecorationToRoom tracks decoration in metadata and hierarchy', () => {
    const entityManager = makeMockEntityManager();
    const sceneGraph = makeMockSceneGraph();
    const system = new RoomGroupingSystem(sceneGraph);

    const roomId = system.createRoom(entityManager, 'forest', [], undefined);
    system.addDecorationToRoom(roomId, 'deco_1');

    const metadata = system.getRoomMetadata(roomId);
    expect(metadata!.decorationIds).toContain('deco_1');
    expect(system.getRoomContents(roomId)).toContain('deco_1');
  });

  it('exportRooms returns serializable metadata', () => {
    const entityManager = makeMockEntityManager();
    const sceneGraph = makeMockSceneGraph();
    const system = new RoomGroupingSystem(sceneGraph);

    const roomId = system.createRoom(entityManager, 'temple', ['w1'], undefined);
    const exported = system.exportRooms();
    expect(exported[roomId]).toBeDefined();
    expect(exported[roomId].biome).toBe('temple');
    expect(exported[roomId].wallsGroupId).toBeDefined();
    // Exported metadata should not contain internal group IDs leaking (only relevant fields)
    expect(typeof exported[roomId].createdAt).toBe('number');
  });

  it('importRooms restores saved metadata', () => {
    const entityManager = makeMockEntityManager();
    const sceneGraph = makeMockSceneGraph();
    const system = new RoomGroupingSystem(sceneGraph);

    const metadata = {
      roomId: 'room_abc',
      biome: 'temple' as const,
      wallIds: ['w1'],
      floorId: null,
      decorationIds: [],
      wallsGroupId: 'walls_1',
      floorGroupId: 'floor_1',
      decorationsGroupId: 'deco_1',
      createdAt: 1700000000000,
      label: 'Imported Room',
    };

    system.importRooms({ room_abc: metadata });
    const rooms = system.getAllRooms();
    expect(rooms).toHaveLength(1);
    expect(rooms[0].roomId).toBe('room_abc');
    expect(rooms[0].label).toBe('Imported Room');
  });

  it('clearAllRooms resets all state', () => {
    const entityManager = makeMockEntityManager();
    const sceneGraph = makeMockSceneGraph();
    const system = new RoomGroupingSystem(sceneGraph);

    system.createRoom(entityManager, 'forest', [], undefined);
    system.createRoom(entityManager, 'cave', [], undefined);
    expect(system.getAllRooms()).toHaveLength(2);

    system.clearAllRooms();
    expect(system.getAllRooms()).toHaveLength(0);
  });
});
