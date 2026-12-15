/**
 * Dungeon instance allocation.
 *
 * WHY THIS EXISTS
 * ---------------
 * Every portal entry used to create a NEW room and a NEW `GameSession`, even
 * when the same player entered the same dungeon twice. That is not instancing —
 * it is a fresh world per click. The MMO topology needs the opposite: one
 * instance per (dungeon, player), reused while it has room and released when it
 * empties.
 *
 * INDIVIDUAL, NOT PARTY-SHARED
 * ----------------------------
 * Each player gets their own dungeon. A party is a social group (chat, roster,
 * a leader) but it does not teleport the whole group into one instance: the
 * player who steps through the portal is the one who gets the dungeon, and the
 * hub keeps running for everyone else. This is also what keeps the hub server
 * alive while other players are still in it.
 *
 * WHAT THIS DOES NOT OWN
 * ----------------------
 * It does not create rooms or sessions. It answers "does this player already
 * have an instance?" and records which room belongs to which player. The
 * connection layer creates the room when the answer is "no" and registers it
 * here. Keeping allocation pure is what makes the reuse rule testable without a
 * WebSocket server.
 *
 * This replaces the old `HubSessionMatchmaker` singleton, whose
 * `allocateDungeonInstance` had no call sites and whose process-local state was
 * never cleaned up.
 */

interface InstanceRoomLike {
  id: string;
  /** `LobbyRoom` spells it `selectedMap`; a generic room may spell it `map`. */
  selectedMap?: string;
  selectedMode?: string;
  worldSeed?: number;
  map?: string;
  persistent?: boolean;
  status?: string;
  maxPlayers?: number;
  players: Map<string, unknown>;
}

export interface DungeonInstanceServiceOptions {
  getRoom: (roomId: string) => InstanceRoomLike | undefined;
  listRooms: () => readonly InstanceRoomLike[];
}

export interface DungeonInstanceAllocation {
  roomId: string;
  dungeonId: string;
  playerId: string;
  reused: boolean;
}

interface InstanceRecord {
  roomId: string;
  dungeonId: string;
  playerId: string;
  /** Raid group key when this is a GROUP instance; absent for individual. */
  groupKey?: string;
}

export class DungeonInstanceService {
  private readonly options: DungeonInstanceServiceOptions;
  private readonly byRoom = new Map<string, InstanceRecord>();
  /** Keyed `dungeonId:playerId`; one instance per player per dungeon. */
  private readonly byPlayerDungeon = new Map<string, string>();
  /** Keyed `dungeonId:groupKey`; one SHARED instance per raid group. */
  private readonly byGroupDungeon = new Map<string, string>();

  constructor(options: DungeonInstanceServiceOptions) {
    this.options = options;
  }

  /**
   * Find the instance this player already owns, or null if they need a new one.
   *
   * A player who returns to the same dungeon (reconnect, or a portal that loops)
   * gets the same room. A different player always gets a different room.
   */
  findReusable(input: {
    dungeonId: string;
    playerId: string;
    maxPlayers: number;
  }): InstanceRoomLike | null {
    if (!input.dungeonId || !input.playerId) return null;

    const key = this.playerKey(input.dungeonId, input.playerId);
    const roomId = this.byPlayerDungeon.get(key);
    if (!roomId) return null;

    const room = this.options.getRoom(roomId);
    if (!room || !this.hasCapacity(room, input.maxPlayers)) {
      this.release(roomId);
      return null;
    }
    return room;
  }

  /** Record a newly created room as this player's instance. */
  register(roomId: string, dungeonId: string, playerId: string): void {
    this.byRoom.set(roomId, { roomId, dungeonId, playerId });
    this.byPlayerDungeon.set(this.playerKey(dungeonId, playerId), roomId);
  }

  /**
   * Find the shared instance for a raid group, or null. Group allocation is
   * ADDITIVE beside the individual rule above: the individual tests pinning
   * "one player, one instance" keep passing because group rooms register
   * under the group key only, and individual lookups never consult it.
   */
  findReusableForGroup(input: {
    dungeonId: string;
    groupKey: string;
    maxPlayers: number;
  }): InstanceRoomLike | null {
    if (!input.dungeonId || !input.groupKey) return null;
    const key = this.groupKeyOf(input.dungeonId, input.groupKey);
    const roomId = this.byGroupDungeon.get(key);
    if (!roomId) return null;
    const room = this.options.getRoom(roomId);
    if (!room || !this.hasCapacity(room, input.maxPlayers)) {
      this.release(roomId);
      return null;
    }
    return room;
  }

  /** Record a newly created room as a raid group's shared instance. */
  registerGroup(roomId: string, dungeonId: string, groupKey: string): void {
    this.byRoom.set(roomId, { roomId, dungeonId, playerId: '', groupKey });
    this.byGroupDungeon.set(this.groupKeyOf(dungeonId, groupKey), roomId);
  }

  /** Forget a room. Safe to call twice. */
  release(roomId: string): void {
    const record = this.byRoom.get(roomId);
    if (!record) return;
    this.byRoom.delete(roomId);
    const key = this.playerKey(record.dungeonId, record.playerId);
    if (this.byPlayerDungeon.get(key) === roomId) this.byPlayerDungeon.delete(key);
    if (record.groupKey) {
      const gkey = this.groupKeyOf(record.dungeonId, record.groupKey);
      if (this.byGroupDungeon.get(gkey) === roomId) this.byGroupDungeon.delete(gkey);
    }
  }

  /** Forget every instance whose room is gone or has no players. */
  releaseEmpty(): number {
    let released = 0;
    for (const [roomId, record] of [...this.byRoom]) {
      const room = this.options.getRoom(roomId);
      if (!room || (room.players?.size ?? 0) === 0) {
        this.release(record.roomId);
        released += 1;
      }
    }
    return released;
  }

  list(): InstanceRecord[] {
    return [...this.byRoom.values()];
  }

  private hasCapacity(room: InstanceRoomLike, maxPlayers: number): boolean {
    const used = room.players?.size ?? 0;
    return used < Math.max(1, room.maxPlayers ?? maxPlayers);
  }

  private playerKey(dungeonId: string, playerId: string): string {
    return `${dungeonId}:${playerId}`;
  }

  private groupKeyOf(dungeonId: string, groupKey: string): string {
    return `${dungeonId}:group:${groupKey}`;
  }
}