// File: client/src/1-kernel/memory/BumpArrayAllocator.ts
// Phase 4 — Worker Thread Pool, Bump Allocator & Kernel Metrics Profiler.
//
// Ultra-schneller, allokationsfreier Frame-Bump-Allocator für temporäre
// Berechnungen (Transform-Matrizen, AABB-Hüllen, Kollisions-Manifolds,
// Worker-Transfer-Payloads). Ein Bump-Allocator vergibt Speicher linear aus
// einem vorab allozierten Puffer; `reset()` setzt den Zeiger auf Null zurück
// (instant, Zero-Garbage-Collection-Pressure). Ideal pro Frame bzw. pro
// Simulationstick.
//
// Design rules:
//  - Data-driven only: reine TypedArray-Puffer, keine DOM/UI-Imports.
//  - Deterministisch: gleiche alloca-Folge → gleiche Pointer-Offsets.
//  - Allocation-free auf dem Hot-Path (nur Pointer-Verschiebung).
//  - Instant-Reset am Ende jedes Ticks (kein GC-Druck, keine Fragmentierung).
//  - Optional scoped Checkpoints für Teil-Reset innerhalb eines Frames
//    (z. B. pro-Entity temporäre Manifolds).

export type BumpElementType = 'f32' | 'f64' | 'i32' | 'u32' | 'i16' | 'u16' | 'u8';

const BYTES_PER_ELEMENT: ReadonlyMap<BumpElementType, number> = new Map([
  ['f32', 4],
  ['f64', 8],
  ['i32', 4],
  ['u32', 4],
  ['i16', 2],
  ['u16', 2],
  ['u8', 1],
]);

export interface BumpArrayAllocatorOptions {
  /** Startkapazität in Bytes. Default 1 MiB. */
  capacityBytes?: number;
  /** Cache-Line-Ausrichtung in Bytes (Default 64). */
  alignment?: number;
  /** Maximal zulässige Wachstums-Schritte; 0 = kein nachträgliches Wachsen. */
  maxGrowthBytes?: number;
}

/**
 * Bump-Allocator über einen einzelnen ArrayBuffer.
 *
 * `alloc<T>(count, type)` liefert einen contiguous View über `count`
 * Elemente des Typs `type`. Der Offset wird um `count * elementSize`
 * (auf `alignment` gerückt) vorangeschoben. `reset()` setzt den Offset auf
 * 0 zurück — alle zuvor allozierten Views werden ungültig (Caller darf nicht
 * nach dem Reset darauf schreiben).
 *
 * Scoped Allocation: `checkpoint()` liefert den aktuellen Offset;
 * `restore(checkpoint)` springt zurück (wirkt wie ein Teil-Reset für alles,
 * was nach dem Checkpoint alloziert wurde).
 */
export class BumpArrayAllocator {
  private buffer: ArrayBuffer;
  private view: DataView;
  private offset = 0;
  private readonly alignment: number;
  private readonly maxGrowthBytes: number;

  private _peakBytes = 0;
  private _allocCount = 0;
  private _resetCount = 0;

  constructor(options: BumpArrayAllocatorOptions = {}) {
    const capacityBytes = options.capacityBytes ?? 1024 * 1024;
    if (!Number.isInteger(capacityBytes) || capacityBytes <= 0) {
      throw new RangeError('BumpArrayAllocator: capacityBytes must be > 0');
    }
    const alignment = options.alignment ?? 64;
    if (!Number.isInteger(alignment) || alignment <= 0 || (alignment & (alignment - 1)) !== 0) {
      throw new RangeError('BumpArrayAllocator: alignment must be a power of two');
    }
    this.alignment = alignment;
    this.maxGrowthBytes = options.maxGrowthBytes ?? 0;
    this.buffer = new ArrayBuffer(capacityBytes);
    this.view = new DataView(this.buffer);
  }

  /** Aktueller belegter Byte-Offset (genutzt von alloc). */
  get usedBytes(): number {
    return this.offset;
  }

  /** Noch freie Bytes im Puffer. */
  get remainingBytes(): number {
    return this.buffer.byteLength - this.offset;
  }

  /** Puffer-Gesamtkapazität in Bytes. */
  get capacityBytes(): number {
    return this.buffer.byteLength;
  }

  /** Verhältnis belegt/kapazität (0..1). */
  get usageRatio(): number {
    return this.offset / this.buffer.byteLength;
  }

  /** Höchster je belegter Offset (Peak, hilft beim Capacity-Planning). */
  get peakBytes(): number {
    return this._peakBytes;
  }

  /** Anzahl der je durchgeführten allocs. */
  get allocCount(): number {
    return this._allocCount;
  }

  /** Anzahl der je durchgeführten Resets. */
  get resetCount(): number {
    return this._resetCount;
  }

  /**
   * Alloziere `count` Elemente des Typs `type` contiguous im Puffer.
   *
   * Gibt einen TypedArray-View (Float32Array / Int32Array / …) zurück, der
   * direkt auf den internen Puffer zeigt. Der Caller darf genau `count`
   * Elemente schreiben/lesen; darüber hinausgehender Zugriff greift in
   * fremde allozierte Regionen.
   *
   * @throws RangeError wenn nicht genug freier Speicher (und kein Wachstum
   * konfiguriert/erlaubt).
   */
  alloc<T extends BumpElementType>(
    count: number,
    type: T,
  ): T extends 'f32' ? Float32Array : T extends 'f64' ? Float64Array : T extends 'i32' ? Int32Array : T extends 'u32' ? Uint32Array : T extends 'i16' ? Int16Array : T extends 'u16' ? Uint16Array : Uint8Array {
    if (!Number.isInteger(count) || count < 0) {
      throw new RangeError('BumpArrayAllocator: count must be a non-negative integer');
    }
    const elemSize = BYTES_PER_ELEMENT.get(type)!;
    const byteCount = count * elemSize;
    const byteOffset = this._alignOffset(this.offset, elemSize);

    if (byteOffset + byteCount > this.buffer.byteLength) {
      this._grow(byteOffset + byteCount);
      if (byteOffset + byteCount > this.buffer.byteLength) {
        throw new RangeError(
          `BumpArrayAllocator: out of memory (needed ${byteOffset + byteCount}B, capacity ${this.buffer.byteLength}B)`,
        );
      }
    }

    // TypedArray-View über den internen Puffer.
    let view: Float32Array | Float64Array | Int32Array | Uint32Array | Int16Array | Uint16Array | Uint8Array;
    switch (type) {
      case 'f32': view = new Float32Array(this.buffer, byteOffset, count); break;
      case 'f64': view = new Float64Array(this.buffer, byteOffset, count); break;
      case 'i32': view = new Int32Array(this.buffer, byteOffset, count); break;
      case 'u32': view = new Uint32Array(this.buffer, byteOffset, count); break;
      case 'i16': view = new Int16Array(this.buffer, byteOffset, count); break;
      case 'u16': view = new Uint16Array(this.buffer, byteOffset, count); break;
      case 'u8': view = new Uint8Array(this.buffer, byteOffset, count); break;
    }

    this.offset = byteOffset + byteCount;
    if (this.offset > this._peakBytes) this._peakBytes = this.offset;
    this._allocCount += 1;
    return view as any;
  }

  /**
   * Alloziere `byteCount` rohe Bytes (Byte-aligned, kein TypedArray-Typ).
   * Gibt einen Uint8Array-View zurück.
   */
  allocBytes(byteCount: number): Uint8Array {
    if (!Number.isInteger(byteCount) || byteCount < 0) {
      throw new RangeError('BumpArrayAllocator: byteCount must be a non-negative integer');
    }
    const byteOffset = this._alignOffset(this.offset, 1);
    if (byteOffset + byteCount > this.buffer.byteLength) {
      this._grow(byteOffset + byteCount);
      if (byteOffset + byteCount > this.buffer.byteLength) {
        throw new RangeError(
          `BumpArrayAllocator: out of memory (needed ${byteOffset + byteCount}B, capacity ${this.buffer.byteLength}B)`,
        );
      }
    }
    const view = new Uint8Array(this.buffer, byteOffset, byteCount);
    this.offset = byteOffset + byteCount;
    if (this.offset > this._peakBytes) this._peakBytes = this.offset;
    this._allocCount += 1;
    return view;
  }

  /**
   * Setzt den Alloc-Offset auf 0 zurück. Alle bisher allozierten Views
   * werden ungültig. Das ist der Frame-Ende-Reset (instant, zero-GC).
   */
  reset(): void {
    this.offset = 0;
    this._resetCount += 1;
  }

  /**
   * Legt einen Checkpoint (aktuellen Offset) fest. `restore(cp)` springt
   * zurück zu diesem Offset und macht alles danach wieder frei.
   */
  checkpoint(): number {
    return this.offset;
  }

  /** Springt zurück zu einem früheren Checkpoint (freigibt danach allozierten Speicher). */
  restore(checkpoint: number): void {
    if (!Number.isInteger(checkpoint) || checkpoint < 0 || checkpoint > this.buffer.byteLength) {
      throw new RangeError('BumpArrayAllocator: invalid checkpoint');
    }
    this.offset = checkpoint;
  }

  /** Kopiert Daten in den Puffer und gibt den View zurück (bequemer Einmal-Set). */
  copy<T extends BumpElementType>(data: ArrayLike<number>, type: T): ReturnType<BumpArrayAllocator['alloc']> {
    const view = this.alloc(data.length, type);
    for (let i = 0; i < data.length; i += 1) {
      view[i] = data[i] as number;
    }
    return view as ReturnType<BumpArrayAllocator['alloc']>;
  }

  // ─── internals ───────────────────────────────────────────────────

  private _alignOffset(offset: number, elemSize: number): number {
    // Erst auf Elementgröße ausrichten, dann auf alignment.
    const alignedElem = Math.ceil(offset / elemSize) * elemSize;
    return Math.ceil(alignedElem / this.alignment) * this.alignment;
  }

  private _grow(neededBytes: number): void {
    if (this.maxGrowthBytes <= 0) return;
    let growBy = Math.max(this.maxGrowthBytes, neededBytes - this.buffer.byteLength);
    // Runde auf alignment auf.
    growBy = Math.ceil(growBy / this.alignment) * this.alignment;
    const old = new Uint8Array(this.buffer);
    this.buffer = new ArrayBuffer(this.buffer.byteLength + growBy);
    new Uint8Array(this.buffer).set(old);
    this.view = new DataView(this.buffer);
  }
}

export const bumpArrayAllocator = new BumpArrayAllocator();
