/**
 * SpatialHashGrid — client-side entity chunk streaming for the caravan route.
 *
 * Partitions entities into fixed-size chunks so the client only renders its
 * own chunk plus neighbours. Keeps world positions bounded (±5000 m) to avoid
 * float jitter on large open-world maps.
 *
 * Pure data structure — no scene graph, no three.js. Client layer only.
 */

export type ChunkKey = string;

interface GridEntry<T> {
  id: string;
  x: number;
  z: number;
  data: T;
}

export interface SpatialHashGridOptions {
  /** Chunk size in metres (default 200 m, matches CARAVAN_CHUNK_SIZE). */
  chunkSize?: number;
  /** Stream radius in chunks around the viewer (default 1 → 3×3 chunk window). */
  streamRadiusChunks?: number;
  /** Coordinate safety bound (default 5000 m). */
  coordBound?: number;
}

export class SpatialHashGrid<T> {
  private readonly chunks = new Map<string, GridEntry<T>[]>();
  private readonly chunkSize: number;
  private readonly streamRadiusChunks: number;
  private readonly coordBound: number;

  constructor(options: SpatialHashGridOptions = {}) {
    this.chunkSize = options.chunkSize ?? 200;
    this.streamRadiusChunks = options.streamRadiusChunks ?? 1;
    this.coordBound = options.coordBound ?? 5000;
  }

  private chunkKey(x: number, z: number): ChunkKey {
    const cx = Math.floor(x / this.chunkSize);
    const cz = Math.floor(z / this.chunkSize);
    return `${cx},${cz}`;
  }

  /** Insert or update an entity at (x, z). Rejects out-of-bounds positions. */
  insert(id: string, x: number, z: number, data: T): boolean {
    if (!isFinite(x) || !isFinite(z)) return false;
    if (Math.abs(x) > this.coordBound || Math.abs(z) > this.coordBound) return false;

    this.remove(id);
    const key = this.chunkKey(x, z);
    let bucket = this.chunks.get(key);
    if (!bucket) {
      bucket = [];
      this.chunks.set(key, bucket);
    }
    bucket.push({ id, x, z, data });
    return true;
  }

  /** Remove an entity by id (searches all chunks, cleans up empty buckets). */
  remove(id: string): void {
    for (const [key, bucket] of this.chunks.entries()) {
      const idx = bucket.findIndex((e) => e.id === id);
      if (idx !== -1) {
        bucket.splice(idx, 1);
        if (bucket.length === 0) {
          this.chunks.delete(key);
        }
        return;
      }
    }
  }

  /** Remove an entity by id and position (efficient chunk-targeted removal). */
  removeAt(id: string, x: number, z: number): void {
    const key = this.chunkKey(x, z);
    const bucket = this.chunks.get(key);
    if (!bucket) return;
    const idx = bucket.findIndex((e) => e.id === id);
    if (idx !== -1) {
      bucket.splice(idx, 1);
      if (bucket.length === 0) this.chunks.delete(key);
    }
  }

  /** Get all entries in the chunk containing (x, z). */
  getChunk(x: number, z: number): GridEntry<T>[] {
    return this.chunks.get(this.chunkKey(x, z)) ?? [];
  }

  /** Get all entries within stream radius of the viewer position. */
  getStreamWindow(viewerX: number, viewerZ: number): GridEntry<T>[] {
    const cx = Math.floor(viewerX / this.chunkSize);
    const cz = Math.floor(viewerZ / this.chunkSize);
    const r = this.streamRadiusChunks;
    const out: GridEntry<T>[] = [];

    for (let dz = -r; dz <= r; dz += 1) {
      for (let dx = -r; dx <= r; dx += 1) {
        const key = `${cx + dx},${cz + dz}`;
        const bucket = this.chunks.get(key);
        if (bucket) out.push(...bucket);
      }
    }
    return out;
  }

  /** Get all entries in the grid (for teardown). */
  getAll(): GridEntry<T>[] {
    const out: GridEntry<T>[] = [];
    for (const bucket of this.chunks.values()) out.push(...bucket);
    return out;
  }

  /** Clear the grid. */
  clear(): void {
    this.chunks.clear();
  }

  /** Number of occupied chunks. */
  chunkCount(): number {
    return this.chunks.size;
  }

  /** Total entity count across all chunks. */
  size(): number {
    let n = 0;
    for (const bucket of this.chunks.values()) n += bucket.length;
    return n;
  }
}
