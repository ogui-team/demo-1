// File: client/src/1-kernel/world/WorldChunkStreamer.ts
// Phase 3 & 4 — World & Dungeon Chunk Streamer.
//
// Seamless spatial chunk loading & unloading based on player position radius.
// Manages chunk active states, visibility flags, and integrates with
// BinaryWorldSerializer for state persistence. Ring-buffer allocation avoids
// memory churn during continuous player movement.
//
// Pure data; no render/DOM/three.js imports. Deterministic: same player
// trajectory + seed → same chunk load/unload sequence.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { Vec3 } from '@engine/1-kernel/core/public-api';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';
import {
  BinaryWorldWriter,
  BinaryWorldReader,
  SectionTag,
  serializeWorldSnapshot,
  deserializeWorldSnapshot,
  type EntityStateSnapshot,
} from '@engine/1-kernel/core/public-api';

export type ChunkState = 'unloaded' | 'loading' | 'active' | 'unloading';

export interface ChunkCoord {
  readonly x: number;
  readonly z: number;
}

export interface ChunkData {
  readonly id: ChunkCoord;
  readonly tileVersion: number;
  readonly entities: ReadonlyArray<EntityStateSnapshot>;
  readonly dirty: boolean;
  readonly loadedAt: number;
}

export interface ChunkSlot {
  id: ChunkCoord | null;
  state: ChunkState;
  data: ChunkData | null;
  lastAccessed: number;
  loadStartAt: number | null;
}

export interface WorldChunkStreamerOptions {
  /** World units per chunk. Default 32. */
  readonly chunkSize: number;
  /** Chunks to load around player (radius). Default 3. */
  readonly loadRadius: number;
  /** Chunks beyond this radius are candidates for unload. Default 5. */
  readonly unloadRadius: number;
  /** Ring-buffer slot count. Default 64. */
  readonly maxSlots: number;
  /** Ms before an inactive unloaded slot can be reused. Default 10000. */
  readonly slotReuseMs: number;
}

const DEFAULT_OPTIONS: Required<WorldChunkStreamerOptions> = {
  chunkSize: 32,
  loadRadius: 3,
  unloadRadius: 5,
  maxSlots: 64,
  slotReuseMs: 10000,
};

export interface StreamerEvent {
  readonly type: 'chunk_loaded' | 'chunk_unloaded' | 'chunk_activated' | 'chunk_deactivated';
  readonly chunkX: number;
  readonly chunkZ: number;
  readonly at: number;
}

export interface PlayerPosition {
  readonly x: number;
  readonly z: number;
}

export class WorldChunkStreamer {
  private readonly opts: Required<WorldChunkStreamerOptions>;
  private readonly slots: ChunkSlot[];
  private readonly slotIndexByKey = new Map<string, number>();
  private readonly loadCallbacks = new Map<string, (chunkId: ChunkCoord) => Promise<ChunkData | null>>();
  private readonly saveCallbacks = new Map<string, (chunkId: ChunkCoord, data: ChunkData) => Promise<void>>();
  private ringCursor = 0;
  private nextEventId = 0;
  private readonly pendingEvents: StreamerEvent[] = [];

  constructor(options: Partial<WorldChunkStreamerOptions> = {}) {
    this.opts = { ...DEFAULT_OPTIONS, ...options };
    this.slots = [];
    for (let i = 0; i < this.opts.maxSlots; i += 1) {
      this.slots.push({ id: null, state: 'unloaded', data: null, lastAccessed: -Infinity, loadStartAt: null });
    }
  }

  /** Chunk size in world units. */
  get chunkSize(): number {
    return this.opts.chunkSize;
  }

  /** Number of slots in the ring buffer. */
  get maxSlots(): number {
    return this.opts.maxSlots;
  }

  /** Number of currently active chunks. */
  get activeChunkCount(): number {
    let n = 0;
    for (const s of this.slots) {
      if (s.state === 'active') n += 1;
    }
    return n;
  }

  /** Number of currently loading chunks. */
  get loadingChunkCount(): number {
    let n = 0;
    for (const s of this.slots) {
      if (s.state === 'loading') n += 1;
    }
    return n;
  }

  /** Pending streamer events (drain with takeEvents). */
  get pendingEventCount(): number {
    return this.pendingEvents.length;
  }

  /**
   * Register a loader for a chunk key ("x,z"). The loader returns ChunkData or
   * null when the chunk has no data yet.
   */
  setLoader(key: string, loader: (chunkId: ChunkCoord) => Promise<ChunkData | null>): void {
    this.loadCallbacks.set(key, loader);
  }

  /** Register a saver for a chunk key. */
  setSaver(key: string, saver: (chunkId: ChunkCoord, data: ChunkData) => Promise<void>): void {
    this.saveCallbacks.set(key, saver);
  }

  /** World position → chunk coordinate. */
  positionToChunk(x: number, z: number): ChunkCoord {
    const cx = Math.floor(x / this.opts.chunkSize);
    const cz = Math.floor(z / this.opts.chunkSize);
    return { x: cx, z: cz };
  }

  /** Chunk coordinate → world-space center. */
  chunkToCenter(cx: number, cz: number): { x: number; z: number } {
    return { x: cx * this.opts.chunkSize + this.opts.chunkSize * 0.5, z: cz * this.opts.chunkSize + this.opts.chunkSize * 0.5 };
  }

  private chunkKey(cx: number, cz: number): string {
    return `${cx},${cz}`;
  }

  /** Get the slot index for a chunk, or -1 when not loaded. */
  slotIndex(cx: number, cz: number): number {
    const idx = this.slotIndexByKey.get(this.chunkKey(cx, cz));
    return idx ?? -1;
  }

  /** Get chunk data by coordinate, or null when not loaded. */
  getChunk(cx: number, cz: number): ChunkData | null {
    const idx = this.slotIndex(cx, cz);
    if (idx < 0) return null;
    const slot = this.slots[idx];
    return slot.state === 'active' || slot.state === 'loading' ? slot.data ?? null : null;
  }

  /** Whether a chunk is active (loaded and visible). */
  isActive(cx: number, cz: number): boolean {
    const idx = this.slotIndex(cx, cz);
    if (idx < 0) return false;
    return this.slots[idx].state === 'active';
  }

  /**
   * Main update call. Invoke every frame with player position and monotonic
   * ms. Loads chunks within loadRadius, unloads beyond unloadRadius, and
   * returns pending events.
   */
  update(player: PlayerPosition, nowMs: number): StreamerEvent[] {
    this.pendingEvents.length = 0;
    const playerChunk = this.positionToChunk(player.x, player.z);

    // Determine which chunks should be active.
    const wanted = new Set<string>();
    for (let dz = -this.opts.loadRadius; dz <= this.opts.loadRadius; dz += 1) {
      for (let dx = -this.opts.loadRadius; dx <= this.opts.loadRadius; dx += 1) {
        wanted.add(this.chunkKey(playerChunk.x + dx, playerChunk.z + dz));
      }
    }

    // Activate / load wanted chunks.
    for (const key of wanted) {
      const [cx, cz] = key.split(',').map(Number) as [number, number];
      const idx = this.slotIndex(cx, cz);
      if (idx >= 0) {
        const slot = this.slots[idx];
        if (slot.state === 'unloading') {
          slot.state = 'active';
          slot.lastAccessed = nowMs;
          this.pushEvent('chunk_activated', cx, cz, nowMs);
        } else if (slot.state === 'active' || slot.state === 'loading') {
          slot.lastAccessed = nowMs;
        }
        continue;
      }
      this.loadChunk(cx, cz, nowMs);
    }

    // Unload chunks beyond unloadRadius.
    for (const slot of this.slots) {
      if (!slot.id || slot.state === 'unloaded' || slot.state === 'loading') continue;
      const dist = Math.max(Math.abs(slot.id.x - playerChunk.x), Math.abs(slot.id.z - playerChunk.z));
      if (dist > this.opts.unloadRadius) {
        this.unloadChunk(slot, nowMs);
      }
    }

    // Process async load completions (poll-based: callers drive loadAsync).
    this.processPendingLoads(nowMs);

    const events = [...this.pendingEvents];
    this.pendingEvents.length = 0;
    return events;
  }

  /**
   * Begin loading a chunk. Allocates a ring-buffer slot. Returns the slot index
   * or -1 when no slot is available.
   */
  private loadChunk(cx: number, cz: number, nowMs: number): number {
    const key = this.chunkKey(cx, cz);
    const loader = this.loadCallbacks.get(key);
    if (!loader) return -1;

    const slotIdx = this.allocateSlot(cx, cz, nowMs);
    if (slotIdx < 0) return -1;

    const slot = this.slots[slotIdx];
    slot.state = 'loading';
    slot.loadStartAt = nowMs;

    // Kick off async load. Result applied on next update via processPendingLoads.
    void (async () => {
      try {
        const data = await loader({ x: cx, z: cz });
        if (data) {
          slot.data = data;
          slot.loadStartAt = null;
          // Will be activated on next update cycle.
        } else {
          slot.state = 'active';
          slot.data = {
            id: { x: cx, z: cz },
            tileVersion: 0,
            entities: [],
            dirty: false,
            loadedAt: nowMs,
          };
          slot.lastAccessed = nowMs;
          this.pushEvent('chunk_loaded', cx, cz, nowMs);
          this.pushEvent('chunk_activated', cx, cz, nowMs);
        }
      } catch {
        slot.state = 'unloaded';
        slot.id = null;
        slot.data = null;
        slot.loadStartAt = null;
        this.slotIndexByKey.delete(key);
      }
    })();

    return slotIdx;
  }

  /** Apply a deserialized chunk from BinaryWorldSerializer. */
  applySerializedChunk(cx: number, cz: number, blob: Uint8Array | ArrayBuffer, nowMs: number): boolean {
    const idx = this.slotIndex(cx, cz);
    if (idx < 0) return false;
    const slot = this.slots[idx];
    try {
      const { entities } = deserializeWorldSnapshot(blob);
      slot.data = {
        id: { x: cx, z: cz },
        tileVersion: 0,
        entities,
        dirty: false,
        loadedAt: nowMs,
      };
      slot.state = 'active';
      slot.lastAccessed = nowMs;
      slot.loadStartAt = null;
      this.pushEvent('chunk_loaded', cx, cz, nowMs);
      this.pushEvent('chunk_activated', cx, cz, nowMs);
      return true;
    } catch {
      return false;
    }
  }

  /** Serialize an active chunk to a BinaryWorldSerializer blob. */
  serializeChunk(cx: number, cz: number): Uint8Array | null {
    const idx = this.slotIndex(cx, cz);
    if (idx < 0) return null;
    const slot = this.slots[idx];
    if (!slot.data) return null;
    const { entities } = slot.data;
    return serializeWorldSnapshot({ entities: entities as EntityStateSnapshot[] });
  }

  private processPendingLoads(nowMs: number): void {
    // Async loads complete via promise resolution above; this is a hook for
    // synchronous loaders that set slot.data directly between frames.
    for (const slot of this.slots) {
      if (slot.state !== 'loading') continue;
      if (slot.data) {
        slot.state = 'active';
        slot.loadStartAt = null;
        slot.lastAccessed = nowMs;
        const id = slot.id;
        if (id) {
          this.pushEvent('chunk_loaded', id.x, id.z, nowMs);
          this.pushEvent('chunk_activated', id.x, id.z, nowMs);
        }
      }
    }
  }

  private unloadChunk(slot: ChunkSlot, nowMs: number): void {
    if (!slot.id) return;
    const key = this.chunkKey(slot.id.x, slot.id.z);
    const saver = this.saveCallbacks.get(key);
    if (slot.data && slot.data.dirty && saver && slot.id) {
      const saveId = slot.id;
      const saveData = slot.data;
      void (async () => {
        try {
          await saver(saveId, saveData);
        } catch (error) {
          getEngineLogger().warn(
            'WorldChunkStreamer',
            `save failed for chunk ${key}`,
            error,
          );
        }
      })();
    }
    const prevState = slot.state;
    const victimId = slot.id;
    slot.state = 'unloaded';
    slot.id = null;
    slot.data = null;
    slot.lastAccessed = -Infinity;
    slot.loadStartAt = null;
    this.slotIndexByKey.delete(this.chunkKey(victimId!.x, victimId!.z));
    if (prevState === 'active') {
      this.pushEvent('chunk_deactivated', victimId!.x, victimId!.z, nowMs);
    }
    this.pushEvent('chunk_unloaded', victimId!.x, victimId!.z, nowMs);
  }

  private allocateSlot(cx: number, cz: number, nowMs: number): number {
    const key = this.chunkKey(cx, cz);

    // Find an empty slot first.
    for (let i = 0; i < this.slots.length; i += 1) {
      const s = this.slots[i];
      if (!s.id) {
        s.id = { x: cx, z: cz };
        s.state = 'loading';
        s.lastAccessed = nowMs;
        s.loadStartAt = nowMs;
        this.slotIndexByKey.set(key, i);
        return i;
      }
    }

    // All slots full: evict the least recently used unloaded/oldest slot.
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 0; i < this.slots.length; i += 1) {
      const s = this.slots[i];
      if (!s.id) continue;
      // Prefer unloaded slots, then oldest access.
      const age = nowMs - s.lastAccessed;
      let score = age;
      if (s.state === 'unloading') score -= 1000000;
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }

    if (bestIdx < 0) return -1;

    const victim = this.slots[bestIdx];
    const victimId = victim.id;
    victim.state = 'loading';
    victim.id = { x: cx, z: cz };
    victim.lastAccessed = nowMs;
    victim.loadStartAt = nowMs;
    if (victimId) {
      this.slotIndexByKey.delete(this.chunkKey(victimId.x, victimId.z));
    }
    victim.data = null;
    this.slotIndexByKey.set(key, bestIdx);
    return bestIdx;
  }

  private pushEvent(type: StreamerEvent['type'], cx: number, cz: number, at: number): void {
    this.pendingEvents.push({ type, chunkX: cx, chunkZ: cz, at });
  }

  /** Mark a chunk dirty (needs saving on unload). */
  setDirty(cx: number, cz: number, dirty: boolean): boolean {
    const idx = this.slotIndex(cx, cz);
    if (idx < 0) return false;
    const slot = this.slots[idx];
    if (!slot.data) return false;
    slot.data = { ...slot.data, dirty };
    return true;
  }

  /** Force-unload a specific chunk. */
  forceUnload(cx: number, cz: number, nowMs: number): boolean {
    const idx = this.slotIndex(cx, cz);
    if (idx < 0) return false;
    this.unloadChunk(this.slots[idx], nowMs);
    return true;
  }

  /** Force-unload all chunks. */
  unloadAll(nowMs: number): void {
    for (const slot of this.slots) {
      if (slot.id) this.unloadChunk(slot, nowMs);
    }
  }

  /** Drain pending events. */
  takeEvents(): StreamerEvent[] {
    const events = [...this.pendingEvents];
    this.pendingEvents.length = 0;
    return events;
  }
}
