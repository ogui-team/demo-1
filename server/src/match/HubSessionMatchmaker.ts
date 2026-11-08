// File: server/src/match/HubSessionMatchmaker.ts
// Phase 5 — Server Game State Loop & Hub Instance Matchmaking Core.
//
// Hub & Instance Room Allocation: Player room join/leave, Hub channel
// balancing (max 50 players per Hub instance), and Party dungeon instance
// routing.
//
// Design rules:
//  - Data-driven only: pure number math + plain objects, no DOM / UI imports.
//  - Deterministic: same inputs + same initial state = same outputs.
//  - Hub capacity: max 50 players per Hub instance.
//  - Party dungeon instances: separate instanced rooms for party content.
//  - Only imports from @shared/contracts, ../net/ServerNetcodeRelay,
//    ../db/SQLiteAccountDatabase, ../game/AuthoritativeServerWorldLoop,
//    and Node built-ins.

import { Vec3 } from '@shared/contracts';
import { ServerNetcodeRelay } from '../net/ServerNetcodeRelay';
import { SQLiteAccountDatabase } from '../db/SQLiteAccountDatabase';
import { AuthoritativeServerWorldLoop } from '../game/AuthoritativeServerWorldLoop';

// ─── Room / Hub types ──────────────────────────────────────────────────────

export type EntityId = string;
export type PlayerId = string;
export type RoomId = string;
export type HubId = string;

export interface RoomConfig {
  /** Maximum players allowed in this hub instance. */
  maxPlayers: number;
  /** Whether this is a dungeon instance (instanced, separate from hub). */
  isDungeonInstance: boolean;
  /** World seed for procedural generation of this instance. */
  worldSeed?: number;
}

export interface Room {
  readonly id: RoomId;
  readonly type: 'hub' | 'dungeon';
  readonly config: RoomConfig;
  readonly players: Map<PlayerId, PlayerSession>;
  readonly createdAt: number;
  lastActivity: number;
}

export interface PlayerSession {
  readonly playerId: PlayerId;
  readonly characterId: string;
  readonly roomId: RoomId;
  readonly joinedAt: number;
  lastActivity: number;
}

export interface MatchmakerOptions {
  /** Maximum players per hub instance. Default 50 (legacy). MMO starter profile may use 16. */
  maxPlayersPerHub?: number;
  /** World seed template for dungeon instances. */
  defaultWorldSeed?: number;
  /** Optional: netcode relay for broadcasting (not wired in live server; explicit). */
  netcode?: ServerNetcodeRelay | null;
  /** Optional: database for persistence (not wired in live server; explicit). */
  db?: SQLiteAccountDatabase | null;
}

export interface MatchResult {
  readonly success: boolean;
  readonly roomId?: RoomId;
  readonly hubId?: HubId;
  readonly error?: string;
}

// ─── HubSessionMatchmaker ─────────────────────────────────────────────────

export class HubSessionMatchmaker {
  private readonly options: MatchmakerOptions;
  private readonly netcode: ServerNetcodeRelay | null | undefined;
  private readonly db: SQLiteAccountDatabase | null | undefined;

  private readonly rooms = new Map<RoomId, Room>();
  private readonly playerRooms = new Map<PlayerId, RoomId>();
  private readonly hubRooms = new Map<HubId, RoomId[]>();
  private readonly dungeonRooms = new Map<RoomId, RoomId>();
  private nextRoomId = 1;
  private nextHubId = 1;

  constructor(options: MatchmakerOptions = {}) {
    this.options = {
      maxPlayersPerHub: options.maxPlayersPerHub ?? 50,
      defaultWorldSeed: options.defaultWorldSeed ?? 0x9e3779b9,
      netcode: options.netcode,
      db: options.db,
    };
    this.netcode = options.netcode;
    this.db = options.db;
  }

  get playerCount(): number {
    return this.playerRooms.size;
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  get hubCount(): number {
    return this.hubRooms.size;
  }

  /** Join a player to a room. If no roomId specified, find or create a hub. */
  joinRoom(playerId: string, characterId: string, roomId?: RoomId): MatchResult {
    // Player already in a room
    const existingRoomId = this.playerRooms.get(playerId);
    if (existingRoomId) {
      return {
        success: false,
        error: 'Player already in a room',
      };
    }

    let targetRoomId: RoomId;

    if (roomId) {
      // Join specific room
      const existingRoom = this.rooms.get(roomId);
      if (!existingRoom) {
        return {
          success: false,
          error: 'Room not found',
        };
      }
      if (existingRoom.players.size >= existingRoom.config.maxPlayers) {
        return {
          success: false,
          error: 'Room is full',
        };
      }
      targetRoomId = roomId;
    } else {
      // Find or create a hub
      targetRoomId = this.findOrCreateHub();
    }

    const room = this.rooms.get(targetRoomId);
    if (!room) {
      return {
        success: false,
        error: 'Room not found',
      };
    }

    const playerSession: PlayerSession = {
      playerId,
      characterId,
      roomId: targetRoomId,
      joinedAt: Date.now(),
      lastActivity: Date.now(),
    };

    room.players.set(playerId, playerSession);
    this.playerRooms.set(playerId, targetRoomId);

    return {
      success: true,
      roomId: targetRoomId,
      hubId: room.type === 'hub' ? targetRoomId : undefined,
    };
  }

  /** Leave a room. */
  leaveRoom(playerId: string): boolean {
    const roomId = this.playerRooms.get(playerId);
    if (!roomId) return false;

    const room = this.rooms.get(roomId);
    if (room) {
      room.players.delete(playerId);
      if (room.players.size === 0 && room.type === 'dungeon') {
        // Empty dungeon instance can be cleaned up
        this.rooms.delete(roomId);
        this.hubRooms.delete(roomId);
      }
    }
    this.playerRooms.delete(playerId);
    return true;
  }

  /** Get the room a player is in. */
  getPlayerRoom(playerId: string): RoomId | undefined {
    return this.playerRooms.get(playerId);
  }

  /** Get a room by id. */
  getRoom(roomId: RoomId): Room | undefined {
    return this.rooms.get(roomId);
  }

  /** Get all rooms. */
  getAllRooms(): Room[] {
    return Array.from(this.rooms.values());
  }

  /** Get all hub rooms. */
  getHubRooms(): Room[] {
    return Array.from(this.rooms.values()).filter(r => r.type === 'hub');
  }

  /** Get all dungeon instances. */
  getDungeonRooms(): Room[] {
    return Array.from(this.rooms.values()).filter(r => r.type === 'dungeon');
  }

  /** Create a new hub instance. */
  private createHub(): RoomId {
    const hubId = `hub_${++this.nextHubId}`;
    const roomId = `room_${++this.nextRoomId}`;
    const room: Room = {
      id: roomId,
      type: 'hub',
      config: {
        maxPlayers: this.options.maxPlayersPerHub ?? 50,
        isDungeonInstance: false,
      },
      players: new Map(),
      createdAt: Date.now(),
      lastActivity: Date.now(),
    };
    this.rooms.set(roomId, room);
    if (!this.hubRooms.has(hubId)) {
      this.hubRooms.set(hubId, []);
    }
    this.hubRooms.get(hubId)!.push(roomId);
    return roomId;
  }

  /** Create a new dungeon instance (separate instanced room; entered via portal/teleport). */
  createDungeonInstance(worldSeed?: number, maxPlayers = 5): RoomId {
    const roomId = `dungeon_${++this.nextRoomId}`;
    const room: Room = {
      id: roomId,
      type: 'dungeon',
      config: {
        maxPlayers,
        isDungeonInstance: true,
        worldSeed: worldSeed ?? this.options.defaultWorldSeed,
      },
      players: new Map(),
      createdAt: Date.now(),
      lastActivity: Date.now(),
    };
    this.rooms.set(roomId, room);
    return roomId;
  }

  /**
   * Explicit MMO allocation: create/reserve a dungeon instance for a portal request.
   * This is the policy/routing layer; the live server still provisions the actual
   * LobbyManager/GameSession and performs the client room transition.
   */
  allocateDungeonInstance(params: {
    portalId: string;
    dungeonId: string;
    maxPlayers?: number;
    worldSeed?: number;
  }): { ok: true; portalId: string; dungeonId: string; instanceId: string; roomId: string; seed: number; maxPlayers: number; topology: 'separate_instance_via_portal' } {
    const maxPlayers = params.maxPlayers ?? 5;
    const seed = params.worldSeed ?? this.options.defaultWorldSeed ?? 0x9e3779b9;
    const roomId = this.createDungeonInstance(seed, maxPlayers);
    return {
      ok: true,
      portalId: params.portalId,
      dungeonId: params.dungeonId,
      instanceId: roomId,
      roomId,
      seed,
      maxPlayers,
      topology: 'separate_instance_via_portal',
    };
  }

  /** Find or create a hub with available space. */
  private findOrCreateHub(): RoomId {
    // First, try to find an existing hub with space
    for (const [hubId, roomIds] of this.hubRooms) {
      for (const roomId of roomIds) {
        const room = this.rooms.get(roomId);
        if (room && room.players.size < room.config.maxPlayers) {
          return roomId;
        }
      }
    }

    // No existing hub with space, create a new one
    return this.createHub();
  }

  /** Get players in a room. */
  getPlayersInRoom(roomId: RoomId): PlayerSession[] {
    const room = this.rooms.get(roomId);
    if (!room) return [];
    return Array.from(room.players.values());
  }

  /** Get the hub for a dungeon instance. */
  getHubForDungeon(dungeonRoomId: RoomId): HubId | undefined {
    // In this implementation, dungeon rooms don't belong to hubs directly.
    // They are standalone instances. Return undefined for now.
    return undefined;
  }

  /** Update player activity. */
  updatePlayerActivity(playerId: string): void {
    const roomId = this.playerRooms.get(playerId);
    if (!roomId) return;

    const room = this.rooms.get(roomId);
    if (room) {
      const session = room.players.get(playerId);
      if (session) {
        session.lastActivity = Date.now();
        room.lastActivity = Date.now();
      }
    }
  }

  /** Get stats about the matchmaker. */
  getStats(): {
    playerCount: number;
    roomCount: number;
    hubCount: number;
    dungeonCount: number;
    totalPlayersInHubs: number;
    totalPlayersInDungeons: number;
  } {
    let totalPlayersInHubs = 0;
    let totalPlayersInDungeons = 0;

    for (const [roomId, room] of this.rooms) {
      if (room.type === 'hub') {
        totalPlayersInHubs += room.players.size;
      } else {
        totalPlayersInDungeons += room.players.size;
      }
    }

    return {
      playerCount: this.playerRooms.size,
      roomCount: this.rooms.size,
      hubCount: this.hubRooms.size,
      dungeonCount: this.dungeonRooms.size,
      totalPlayersInHubs,
      totalPlayersInDungeons,
    };
  }
}

/** Process-local singleton. Live server multiplayer uses LobbyManager/GameSession;
 *  this matchmaker is an explicit allocation/routing layer (hub sharding, dungeon
 *  instance policy) until fully wired into that runtime. */
export const hubSessionMatchmaker = new HubSessionMatchmaker();
