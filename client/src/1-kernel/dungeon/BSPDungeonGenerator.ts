/**
 * BSPDungeonGenerator — Binary Space Partitioning dungeon generator.
 *
 * Recursively splits a rectangular region into leaf cells, carves rooms inside
 * each leaf, then stitches rooms together with corridors. Fully deterministic
 * given a `WorldSeed`/`SeededRNG` — the same seed yields the same dungeon on
 * every client and server, which is the foundation for multiplayer dungeon
 * sync (server sends only the seed, clients regenerate identically).
 *
 * Output is plain serializable data (tiles grid + rooms + corridors); no
 * three.js, no DOM, no rendering.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

import { WorldSeed, type WorldSeedKind, SeededRNG } from '@engine/0-foundation/public-api';

export type Tile = 0 | 1; // 0 = wall, 1 = floor

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface BSPRoom {
  readonly id: string;
  readonly rect: Rect;
  readonly center: { x: number; y: number };
  readonly type: 'normal' | 'treasure' | 'boss' | 'start' | 'exit';
}

export interface BSPCorridor {
  readonly from: string; // room id
  readonly to: string;   // room id
  readonly path: ReadonlyArray<{ x: number; y: number }>;
}

export interface BSPDungeonResult {
  readonly seed: number;
  readonly width: number;
  readonly height: number;
  /** 2D tile grid [y][x], 0 = wall, 1 = floor. */
  readonly tiles: ReadonlyArray<ReadonlyArray<Tile>>;
  readonly rooms: ReadonlyArray<BSPRoom>;
  readonly corridors: ReadonlyArray<BSPCorridor>;
}

export interface BSPDungeonOptions {
  /** WorldSeed domain kind. Default 'dungeon'. */
  readonly seedKind?: WorldSeedKind;
  /** Derivation index for this dungeon instance. Default 0. */
  readonly index?: number;
  /** Map width in tiles. Default 60. */
  readonly width?: number;
  /** Map height in tiles. Default 40. */
  readonly height?: number;
  /** Min room width/height. Default 5. */
  readonly minRoomSize?: number;
  /** Max room width/height. Default 12. */
  readonly maxRoomSize?: number;
  /** Max BSP split depth. Default 6. */
  readonly maxDepth?: number;
  /** Chance a split produces a room (vs further splitting). Default 0.55. */
  readonly roomChance?: number;
  /** Corridor width in tiles. Default 1. */
  readonly corridorWidth?: number;
}

interface BSPNode {
  readonly rect: Rect;
  readonly left: BSPNode | null;
  readonly right: BSPNode | null;
  readonly room: BSPRoom | null;
  readonly depth: number;
}

function makeRect(x: number, y: number, w: number, h: number): Rect {
  return { x, y, w, h };
}

function rectIntersects(a: Rect, b: Rect): boolean {
  return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);
}

function rectContains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
}

/**
 * Build a dungeon via recursive BSP splitting.
 */
export class BSPDungeonGenerator {
  private readonly seedKind: WorldSeedKind;
  private readonly index: number;
  private readonly width: number;
  private readonly height: number;
  private readonly minRoomSize: number;
  private readonly maxRoomSize: number;
  private readonly maxDepth: number;
  private readonly roomChance: number;
  private readonly corridorWidth: number;
  private roomCounter = 0;

  constructor(options: BSPDungeonOptions = {}) {
    this.seedKind = options.seedKind ?? 'dungeon';
    this.index = options.index ?? 0;
    this.width = Math.max(8, options.width ?? 60);
    this.height = Math.max(8, options.height ?? 40);
    this.minRoomSize = Math.max(3, options.minRoomSize ?? 5);
    this.maxRoomSize = Math.max(this.minRoomSize, options.maxRoomSize ?? 12);
    this.maxDepth = Math.max(1, options.maxDepth ?? 6);
    this.roomChance = Math.max(0, Math.min(1, options.roomChance ?? 0.55));
    this.corridorWidth = Math.max(1, Math.min(3, options.corridorWidth ?? 1));
    if (!WorldSeed.hasSeed()) {
      throw new Error('BSPDungeonGenerator: WorldSeed must be set before generating a dungeon.');
    }
  }

  private generateRoomId(rng: SeededRNG): string {
    this.roomCounter += 1;
    return `room_${this.index}_${this.roomCounter}_${rng.next()}`;
  }

  /** Generate a fresh dungeon. Deterministic for the same WorldSeed + options. */
  generate(): BSPDungeonResult {
    const rng = WorldSeed.createRNG(this.seedKind, this.index);

    const tiles: Tile[][] = [];
    for (let y = 0; y < this.height; y += 1) {
      const row: Tile[] = [];
      for (let x = 0; x < this.width; x += 1) row.push(0);
      tiles.push(row);
    }

    const rootRect = makeRect(1, 1, this.width - 2, this.height - 2);
    const root = this.split(rootRect, 0, rng);

    const rooms: BSPRoom[] = [];
    this.collectRooms(root, rooms, rng);

    // Carve rooms into tiles.
    for (const room of rooms) {
      this.carveRect(tiles, room.rect);
    }

    // Sort rooms by creation order, then connect adjacent rooms with corridors.
    rooms.sort((a, b) => a.id.localeCompare(b.id));
    const corridors: BSPCorridor[] = [];
    this.connectRooms(rooms, tiles, corridors, rng);

    return {
      seed: WorldSeed.getSeed() ?? 0,
      width: this.width,
      height: this.height,
      tiles: tiles.map((row) => [...row] as ReadonlyArray<Tile>),
      rooms: rooms.map((r) => ({ ...r })),
      corridors: corridors.map((c) => ({ ...c, path: [...c.path] })),
    };
  }

  // ─── Internal ────────────────────────────────────────────────────────────

  private split(rect: Rect, depth: number, rng: SeededRNG): BSPNode {
    const canSplitH = rect.h > this.minRoomSize * 2 + 2;
    const canSplitV = rect.w > this.minRoomSize * 2 + 2;
    const canSplit = canSplitH || canSplitV;
    const tooDeep = depth >= this.maxDepth;
    const forceRoom = depth >= this.maxDepth - 1;

    if (!canSplit || tooDeep || forceRoom || rng.nextFloat() < this.roomChance) {
      // Make this leaf a room, possibly smaller than the rect.
      const roomW = canSplitV
        ? this.minRoomSize + Math.floor(rng.nextFloat() * Math.min(this.maxRoomSize, rect.w) - this.minRoomSize + 1)
        : rect.w;
      const roomH = canSplitH
        ? this.minRoomSize + Math.floor(rng.nextFloat() * Math.min(this.maxRoomSize, rect.h) - this.minRoomSize + 1)
        : rect.h;
      const clampedW = Math.min(roomW, rect.w);
      const clampedH = Math.min(roomH, rect.h);
      // Center the room within the rect with a small wall border.
      const rx = rect.x + Math.floor((rect.w - clampedW) / 2);
      const ry = rect.y + Math.floor((rect.h - clampedH) / 2);
      const roomRect = makeRect(rx, ry, clampedW, clampedH);
      return {
        rect,
        left: null,
        right: null,
        room: {
          id: this.generateRoomId(rng),
          rect: roomRect,
          center: { x: roomRect.x + Math.floor(roomRect.w / 2), y: roomRect.y + Math.floor(roomRect.h / 2) },
          type: 'normal',
        },
        depth,
      };
    }

    const splitVertical = canSplitV && (!canSplitH || rng.nextBoolean());
    if (splitVertical) {
      const splitX = rect.x + this.minRoomSize + Math.floor(rng.nextFloat() * (rect.w - this.minRoomSize * 2 + 1));
      const leftRect = makeRect(rect.x, rect.y, splitX - rect.x, rect.h);
      const rightRect = makeRect(splitX, rect.y, rect.w - (splitX - rect.x), rect.h);
      return {
        rect,
        left: this.split(leftRect, depth + 1, rng),
        right: this.split(rightRect, depth + 1, rng),
        room: null,
        depth,
      };
    } else {
      const splitY = rect.y + this.minRoomSize + Math.floor(rng.nextFloat() * (rect.h - this.minRoomSize * 2 + 1));
      const topRect = makeRect(rect.x, rect.y, rect.w, splitY - rect.y);
      const bottomRect = makeRect(rect.x, splitY, rect.w, rect.h - (splitY - rect.y));
      return {
        rect,
        left: this.split(topRect, depth + 1, rng),
        right: this.split(bottomRect, depth + 1, rng),
        room: null,
        depth,
      };
    }
  }

  private collectRooms(node: BSPNode | null, out: BSPRoom[], rng: SeededRNG): void {
    if (!node) return;
    if (node.room) {
      out.push(node.room);
      return;
    }
    if (node.left) this.collectRooms(node.left, out, rng);
    if (node.right) this.collectRooms(node.right, out, rng);
  }

  private carveRect(tiles: Tile[][], rect: Rect): void {
    for (let y = rect.y; y < rect.y + rect.h; y += 1) {
      const row = tiles[y];
      if (!row) continue;
      for (let x = rect.x; x < rect.x + rect.w; x += 1) {
        row[x] = 1;
      }
    }
  }

  private connectRooms(
    rooms: BSPRoom[],
    tiles: Tile[][],
    corridors: BSPCorridor[],
    rng: SeededRNG,
  ): void {
    if (rooms.length < 2) return;

    // Connect each room to the nearest previous room (minimum spanning tree-ish).
    const connected = new Set<string>([rooms[0].id]);
    const ordered = rooms.slice(1);
    // Shuffle order for variety but keep determinism.
    for (let i = ordered.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng.nextFloat() * (i + 1));
      const tmp = ordered[i];
      ordered[i] = ordered[j];
      ordered[j] = tmp;
    }

    for (const room of ordered) {
      let best: BSPRoom | null = null;
      let bestDist = Infinity;
      for (const other of rooms) {
        if (other.id === room.id || !connected.has(other.id)) continue;
        const dx = room.center.x - other.center.x;
        const dy = room.center.y - other.center.y;
        const d = dx * dx + dy * dy;
        if (d < bestDist) {
          bestDist = d;
          best = other;
        }
      }
      if (!best) continue;
      connected.add(room.id);
      const path = this.carveCorridor(tiles, room.center, best.center, rng);
      corridors.push({ from: room.id, to: best.id, path });
    }
  }

  private carveCorridor(
    tiles: Tile[][],
    a: { x: number; y: number },
    b: { x: number; y: number },
    rng: SeededRNG,
  ): { x: number; y: number }[] {
    const path: { x: number; y: number }[] = [];
    let cx = a.x;
    let cy = a.y;
    const targetX = b.x;
    const targetY = b.y;

    // Randomly choose horizontal-first or vertical-first.
    const hFirst = rng.nextBoolean();

    if (hFirst) {
      while (cx !== targetX) {
        path.push({ x: cx, y: cy });
        this.carveCell(tiles, cx, cy);
        cx += targetX > cx ? 1 : -1;
      }
      while (cy !== targetY) {
        path.push({ x: cx, y: cy });
        this.carveCell(tiles, cx, cy);
        cy += targetY > cy ? 1 : -1;
      }
    } else {
      while (cy !== targetY) {
        path.push({ x: cx, y: cy });
        this.carveCell(tiles, cx, cy);
        cy += targetY > cy ? 1 : -1;
      }
      while (cx !== targetX) {
        path.push({ x: cx, y: cy });
        this.carveCell(tiles, cx, cy);
        cx += targetX > cx ? 1 : -1;
      }
    }
    path.push({ x: cx, y: cy });
    this.carveCell(tiles, cx, cy);
    return path;
  }

  private carveCell(tiles: Tile[][], x: number, y: number): void {
    const w = this.corridorWidth;
    const half = Math.floor(w / 2);
    for (let dy = -half; dy <= half; dy += 1) {
      for (let dx = -half; dx <= half; dx += 1) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && nx < this.width && ny >= 0 && ny < this.height) {
          tiles[ny][nx] = 1;
        }
      }
    }
  }
}
