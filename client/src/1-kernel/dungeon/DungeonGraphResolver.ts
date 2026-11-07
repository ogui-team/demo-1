/**
 * DungeonGraphResolver — high-level dungeon layout resolver.
 *
 * Takes a generated topology (BSP rooms or cave regions) and assigns special
 * roles: Start/Entrance, Boss Room, Exit Portal, Treasure Rooms, and
 * Key-Locked Doors. Produces a resolved graph with adjacency edges so the
 * gameplay layer can place encounters, loot, and triggers.
 *
 * Deterministic given a `WorldSeed`/`SeededRNG`. Output is plain serializable
 * data — the server sends only the seed + resolution choices, clients rebuild
 * identically for multiplayer.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

import { WorldSeed, type WorldSeedKind, SeededRNG } from '@engine/0-foundation/public-api';

export type RoomRole =
  | 'entrance'
  | 'boss'
  | 'exit'
  | 'treasure'
  | 'key_door'
  | 'normal';

export interface DungeonNode {
  readonly id: string;
  readonly role: RoomRole;
  readonly position: { x: number; y: number };
  readonly bounds: { x: number; y: number; w: number; h: number };
  readonly connectsTo: ReadonlyArray<string>;
  readonly requiresKey: boolean;
  readonly keyId?: string;
}

export interface DungeonEdge {
  readonly from: string;
  readonly to: string;
  readonly type: 'corridor' | 'stairs' | 'door';
  readonly locked: boolean;
}

export interface DungeonGraph {
  readonly seed: number;
  readonly width: number;
  readonly height: number;
  readonly nodes: ReadonlyArray<DungeonNode>;
  readonly edges: ReadonlyArray<DungeonEdge>;
  readonly entranceId: string;
  readonly bossId: string;
  readonly exitId: string;
}

export interface DungeonGraphOptions {
  /** WorldSeed domain kind. Default 'dungeon_graph'. */
  readonly seedKind?: WorldSeedKind;
  /** Derivation index. Default 0. */
  readonly index?: number;
  /** Map width. Default 60. */
  readonly width?: number;
  /** Map height. Default 40. */
  readonly height?: number;
  /** Number of treasure rooms to place. Default 2. */
  readonly treasureCount?: number;
  /** Chance each corridor has a key-locked door. Default 0.25. */
  readonly keyDoorChance?: number;
}

interface PlacedRoom {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly role: RoomRole;
}

export class DungeonGraphResolver {
  private readonly seedKind: WorldSeedKind;
  private readonly index: number;
  private readonly width: number;
  private readonly height: number;
  private readonly treasureCount: number;
  private readonly keyDoorChance: number;

  constructor(options: DungeonGraphOptions = {}) {
    this.seedKind = options.seedKind ?? 'dungeon_graph';
    this.index = options.index ?? 0;
    this.width = Math.max(8, options.width ?? 60);
    this.height = Math.max(8, options.height ?? 40);
    this.treasureCount = Math.max(0, Math.min(8, options.treasureCount ?? 2));
    this.keyDoorChance = Math.max(0, Math.min(1, options.keyDoorChance ?? 0.25));
    if (!WorldSeed.hasSeed()) {
      throw new Error('DungeonGraphResolver: WorldSeed must be set before resolving a graph.');
    }
  }

  /**
   * Resolve a graph from placed rooms (output of BSP generator or manual
   * placement). Assigns entrance, boss, exit, treasure, and key-door roles.
   */
  resolve(rooms: ReadonlyArray<{ readonly id: string; readonly x: number; readonly y: number; readonly w: number; readonly h: number }>): DungeonGraph {
    const rng = WorldSeed.createRNG(this.seedKind, this.index);

    if (rooms.length === 0) {
      return {
        seed: WorldSeed.getSeed() ?? 0,
        width: this.width,
        height: this.height,
        nodes: [],
        edges: [],
        entranceId: '',
        bossId: '',
        exitId: '',
      };
    }

    // Sort rooms by distance from top-left to pick a natural entrance.
    const sorted = [...rooms].sort((a, b) => {
      const da = a.x + a.y;
      const db = b.x + b.y;
      return da - db;
    });

    const entranceRoom = sorted[0];
    const farthest = sorted[sorted.length - 1];

    const nodes: DungeonNode[] = [];

    // Assign roles: entrance, boss, exit, treasures, normals.
    let bossRoom = farthest;
    let exitRoom = bossRoom;
    if (rooms.length > 1) {
      // Prefer a different room for exit when possible.
      const nonEntrance = rooms.filter((r) => r.id !== entranceRoom.id);
      exitRoom = nonEntrance[Math.floor(rng.nextFloat() * nonEntrance.length)];
      if (rooms.length > 2) {
        const nonEntranceNonExit = rooms.filter((r) => r.id !== entranceRoom.id && r.id !== exitRoom.id);
        bossRoom = nonEntranceNonExit[Math.floor(rng.nextFloat() * nonEntranceNonExit.length)];
      } else {
        bossRoom = exitRoom;
      }
    }

    const treasureIds = new Set<string>();
    const treasureRooms = rooms.filter((r) => r.id !== entranceRoom.id && r.id !== bossRoom.id && r.id !== exitRoom.id);
    const treasurePicks = Math.min(this.treasureCount, treasureRooms.length);
    for (let i = 0; i < treasurePicks; i += 1) {
      const pick = treasureRooms[Math.floor(rng.nextFloat() * treasureRooms.length)];
      treasureIds.add(pick.id);
      treasureRooms.splice(treasureRooms.indexOf(pick), 1);
    }

    for (const room of rooms) {
      let role: RoomRole = 'normal';
      if (room.id === entranceRoom.id) role = 'entrance';
      else if (room.id === bossRoom.id) role = 'boss';
      else if (room.id === exitRoom.id) role = 'exit';
      else if (treasureIds.has(room.id)) role = 'treasure';

      // Boss rooms require a key found in a treasure room.
      const requiresKey = role === 'boss';
      const keyId = requiresKey ? `key_${room.id}` : undefined;

      const node: DungeonNode = {
        id: room.id,
        role,
        position: { x: room.x + Math.floor(room.w / 2), y: room.y + Math.floor(room.h / 2) },
        bounds: { x: room.x, y: room.y, w: room.w, h: room.h },
        connectsTo: [],
        requiresKey,
        keyId,
      };
      nodes.push(node);
    }

    // Build edges: connect rooms in a chain (entrance -> ... -> boss -> exit)
    // plus extra links for treasure rooms.
    const edges: DungeonEdge[] = [];

    const orderedIds = nodes.map((n) => n.id);
    // Entrance first, then a randomized order, boss near end, exit last.
    orderedIds.sort((a, b) => {
      if (a === entranceRoom.id) return -1;
      if (b === entranceRoom.id) return 1;
      if (a === exitRoom.id) return 1;
      if (b === exitRoom.id) return -1;
      return 0;
    });

    // Shuffle the middle (non-entrance, non-exit).
    const middle = orderedIds.filter((id) => id !== entranceRoom.id && id !== exitRoom.id);
    for (let i = middle.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng.nextFloat() * (i + 1));
      const tmp = middle[i];
      middle[i] = middle[j];
      middle[j] = tmp;
    }

    const chain = [entranceRoom.id, ...middle, exitRoom.id];

    for (let i = 0; i < chain.length - 1; i += 1) {
      const from = chain[i];
      const to = chain[i + 1];
      const locked = rng.nextFloat() < this.keyDoorChance;
      edges.push({ from, to, type: 'corridor', locked });
    }

    // Treasure rooms branch off the main chain.
    let chainIdx = 1;
    for (const treasureId of treasureIds) {
      const attachTo = chain[chainIdx % chain.length];
      chainIdx += 1;
      const locked = rng.nextFloat() < this.keyDoorChance;
      edges.push({ from: attachTo, to: treasureId, type: 'corridor', locked });
    }

    // Compute connectsTo adjacency from edges (immutable after construction).
    const connectsToMap = new Map<string, string[]>();
    for (const n of nodes) connectsToMap.set(n.id, []);
    for (const e of edges) {
      connectsToMap.get(e.from)!.push(e.to);
      connectsToMap.get(e.to)!.push(e.from);
    }
    const resolvedNodes = nodes.map((n) => ({
      ...n,
      connectsTo: connectsToMap.get(n.id) ?? [],
    }));

    return {
      seed: WorldSeed.getSeed() ?? 0,
      width: this.width,
      height: this.height,
      nodes: resolvedNodes.map((n) => ({ ...n, connectsTo: [...n.connectsTo] })),
      edges: edges.map((e) => ({ ...e })),
      entranceId: entranceRoom.id,
      bossId: bossRoom.id,
      exitId: exitRoom.id,
    };
  }

  /** Get a node by id. */
  getNode(nodes: ReadonlyArray<DungeonNode>, id: string): DungeonNode | null {
    for (const n of nodes) {
      if (n.id === id) return n;
    }
    return null;
  }

  /** Nodes that require a key to enter. */
  getKeyDoorNodes(nodes: ReadonlyArray<DungeonNode>): DungeonNode[] {
    return nodes.filter((n) => n.requiresKey);
  }

  /** Whether the graph is fully connected (every node reachable from entrance). */
  isConnected(graph: DungeonGraph): boolean {
    if (graph.nodes.length === 0) return true;
    const visited = new Set<string>();
    const stack: string[] = [graph.entranceId];
    visited.add(graph.entranceId);
    const byId = new Map<string, DungeonNode>();
    for (const n of graph.nodes) byId.set(n.id, n);
    const adj = new Map<string, string[]>();
    for (const e of graph.edges) {
      if (!adj.has(e.from)) adj.set(e.from, []);
      if (!adj.has(e.to)) adj.set(e.to, []);
      adj.get(e.from)!.push(e.to);
      adj.get(e.to)!.push(e.from);
    }
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const neighbors = adj.get(cur) ?? [];
      for (const nb of neighbors) {
        if (!visited.has(nb)) {
          visited.add(nb);
          stack.push(nb);
        }
      }
    }
    return visited.size === graph.nodes.length;
  }
}

