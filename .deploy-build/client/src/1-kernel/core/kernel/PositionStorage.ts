export class PositionStorage {
  private readonly capacity: number;
  private readonly readPage: Float32Array;
  private readonly writePage: Float32Array;
  private reader: Float32Array;
  private writer: Float32Array;
  private readonly authoritativeReadPage: Float32Array;
  private readonly authoritativeWritePage: Float32Array;
  private authoritativeReader: Float32Array;
  private authoritativeWriter: Float32Array;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error('PositionStorage capacity must be a positive integer');
    }
    this.capacity = capacity;
    this.readPage = new Float32Array(capacity * 3);
    this.writePage = new Float32Array(capacity * 3);
    this.reader = this.readPage;
    this.writer = this.writePage;
    this.authoritativeReadPage = new Float32Array(capacity * 3);
    this.authoritativeWritePage = new Float32Array(capacity * 3);
    this.authoritativeReader = this.authoritativeReadPage;
    this.authoritativeWriter = this.authoritativeWritePage;
  }

  get maxCapacity(): number {
    return this.capacity;
  }

  getReadBuffer(): Float32Array {
    return this.reader;
  }

  getWriteBuffer(): Float32Array {
    return this.writer;
  }

  setWriteXYZ(denseIndex: number, x: number, y: number, z: number): void {
    const base = denseIndex * 3;
    this.writer[base] = x;
    this.writer[base + 1] = y;
    this.writer[base + 2] = z;
  }

  /**
   * Carry read-page values forward into the write page, for `activeCount`
   * entities.
   *
   * An explicit element loop, not `writer.set(reader.subarray(0, n), 0)`.
   *
   * `subarray` allocates: it builds a new `Float32Array` view object every call,
   * and this runs once per tick. Measured at ~106 B/tick per copy site, twice a
   * frame, from two lines that read like a memcpy and are not.
   *
   * The trade is memcpy-speed for allocation-free. `TypedArray.prototype.set` has
   * no length argument, so the only ways to express "the first n elements" with
   * it are a `subarray` (allocating) or copying the whole page regardless of
   * `activeCount` (wasteful, and increasingly so as a registry fills up). For
   * the entity counts this engine runs — thousands, not millions — a tight
   * element loop over `Float32Array`s that V8 already knows are the same type
   * lands within a rounding error of memcpy and costs nothing on the heap.
   */
  copyReadToWrite(activeCount: number): void {
    const count = activeCount * 3;
    const reader = this.reader;
    const writer = this.writer;
    for (let i = 0; i < count; i += 1) {
      writer[i] = reader[i];
    }
  }

  publish(): void {
    const nextReader = this.writer;
    this.writer = this.reader;
    this.reader = nextReader;
  }

  getAuthoritativeReadBuffer(): Float32Array {
    return this.authoritativeReader;
  }

  setAuthoritativeWriteXYZ(denseIndex: number, x: number, y: number, z: number): void {
    const base = denseIndex * 3;
    this.authoritativeWriter[base] = x;
    this.authoritativeWriter[base + 1] = y;
    this.authoritativeWriter[base + 2] = z;
  }

  /**
   * Same element loop and same reasoning as {@link copyReadToWrite} — this is
   * the second of the two per-tick `subarray` allocations it was written to
   * remove.
   */
  copyAuthoritativeReadToWrite(activeCount: number): void {
    const count = activeCount * 3;
    const source = this.authoritativeReader;
    const writer = this.writer;
    for (let i = 0; i < count; i += 1) {
      writer[i] = source[i];
    }
  }

  publishAuthoritative(): void {
    const nextReader = this.authoritativeWriter;
    this.authoritativeWriter = this.authoritativeReader;
    this.authoritativeReader = nextReader;
  }

  /**
   * Moves one dense index's data onto another, after a registry swap-remove.
   *
   * FOUR pages have to be moved, not one, and the reason is the double
   * buffering: `reader`/`writer` and `authoritativeReader`/`authoritativeWriter`
   * are just two references each pointing at one of the two pages in a pair, and
   * `publish()` swaps the references without touching the bytes. A caller holds
   * a live reference to the page it is writing into, so "which page is current"
   * is not knowable from inside the storage.
   *
   * Moving only the current reader would leave the write page — the one the
   * next `publish()` promotes, and the one `copyReadToWrite` fills from a
   * different generation — holding the destroyed entity's coordinates, and the
   * teleported mob would reappear one frame later.
   *
   * `from` and `to` are dense indices. The vacated row is left as-is: it is
   * beyond `activeCount` from the next `create()`'s point of view, and every
   * writer overwrites its row before it is read.
   */
  swapDense(from: number, to: number): void {
    if (from === to) return;
    if (!Number.isInteger(from) || !Number.isInteger(to)) return;
    if (from < 0 || to < 0 || from >= this.capacity || to >= this.capacity) return;

    const fromBase = from * 3;
    const toBase = to * 3;
    for (const page of [this.readPage, this.writePage, this.authoritativeReadPage, this.authoritativeWritePage]) {
      const x = page[fromBase];
      const y = page[fromBase + 1];
      const z = page[fromBase + 2];
      page[toBase] = x;
      page[toBase + 1] = y;
      page[toBase + 2] = z;
    }
  }
}
