import { TraceStrideOffset } from './TraceStrideLayout';
import { PositionStorage } from './PositionStorage';
import { VelocityStorage } from './VelocityStorage';
import { HealthStorage } from './HealthStorage';
import { EntityRegistry } from './EntityRegistry';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

/**
 * Binary Flight Recorder (BITE-System) - High-Performance Trace Coordinator
 * 
 * Manages a fixed 300KB SharedArrayBuffer (300 frames × 1024 bytes per stride).
 * Zero-allocation frame recording with O(N) entity selection and O(1) seeking.
 * 
 * All writes are atomic; DataView ensures proper Float64 alignment.
 * Bulk data sections use typed array views for maximum throughput.
 */
export class BinaryTraceCoordinator {
  private buffer: ArrayBufferLike;
  private dataView: DataView;
  private uint8View: Uint8Array;
  private currentFrameIndex: number = 0;
  private readonly maxFrames = 300;
  private readonly frameSize = TraceStrideOffset.STRIDE_SIZE;
  private useSharedBuffer: boolean;

  /**
   * Top-K selection scratch, sized to the widest TRANSFORM section.
   *
   * Two parallel primitive arrays, NOT an array of objects. See
   * `writeTopEntitiesTransforms` for why the object version was the most
   * expensive line in the tick.
   */
  private readonly topDenseIndex: Int32Array;
  private readonly topSquaredSpeed: Float64Array;
  private topCount = 0;

  constructor() {
    const bufferSize = this.frameSize * this.maxFrames;
    this.topDenseIndex = new Int32Array(TraceStrideOffset.MAX_ACTIVE_ENTITIES);
    this.topSquaredSpeed = new Float64Array(TraceStrideOffset.MAX_ACTIVE_ENTITIES);
    
    // Check if SharedArrayBuffer is available (requires COOP/COEP headers)
    try {
      if (typeof SharedArrayBuffer !== 'undefined') {
        this.buffer = new SharedArrayBuffer(bufferSize);
        this.useSharedBuffer = true;
      } else {
        this.buffer = new ArrayBuffer(bufferSize);
        this.useSharedBuffer = false;
        getEngineLogger().warn('BinaryTraceCoordinator', 'SharedArrayBuffer not available, using ArrayBuffer fallback');
      }
    } catch (e) {
      // SharedArrayBuffer disabled or restricted by headers
      this.buffer = new ArrayBuffer(bufferSize);
      this.useSharedBuffer = false;
      getEngineLogger().warn('BinaryTraceCoordinator', 'SharedArrayBuffer creation failed, using ArrayBuffer fallback:', e);
    }
    
    this.dataView = new DataView(this.buffer);
    this.uint8View = new Uint8Array(this.buffer);

    // Pre-fill with zeros
    this.uint8View.fill(0);
    
    getEngineLogger().debug('BinaryTraceCoordinator', 'Initialized with', this.useSharedBuffer ? 'SharedArrayBuffer' : 'ArrayBuffer');
  }

  /**
   * Record a complete simulation frame into the binary buffer.
   * 
   * Hot-path method: Must complete in O(N) time where N = active entity count.
   * Allocates zero temporary objects; all writes are direct to typed arrays.
   * 
   * @param frameIndex Current simulation frame number (auto-wrapped to 0-299)
   * @param timestamp Unix timestamp in milliseconds
   * @param stateHash CRC32 hash of positions + velocities + healths
   * @param commandCount Number of commands processed this frame
   * @param entities EntityRegistry for entity iteration
   * @param positions PositionStorage for entity positions
   * @param velocities VelocityStorage for entity velocities
   * @param healths HealthStorage for entity health values
   * @param inputs Raw input bitmasks (128 bytes)
   * @param networkSyncData Network reconciliation data (200 bytes)
   * @param gizmoData Editor transform overrides (56 bytes)
   * @param reconciliationData Network event log (216 bytes)
   */
  recordFrame(
    frameIndex: number,
    timestamp: number,
    stateHash: number,
    commandCount: number,
    entities: EntityRegistry,
    positions: PositionStorage,
    velocities: VelocityStorage,
    healths: HealthStorage,
    inputs: Uint8Array,
    networkSyncData: Uint8Array,
    gizmoData: Uint8Array,
    reconciliationData: Uint8Array
  ): void {
    // Ring buffer wraparound: convert frameIndex to 0-299 range
    const frameOffset = (frameIndex % this.maxFrames) * this.frameSize;

    // PHASE 1: Write header atomically (24 bytes, 8-byte aligned)
    this.writeHeader(frameOffset, frameIndex, timestamp, stateHash, commandCount);

    // PHASE 2: Copy input section (128 bytes)
    this.writeBulkSection(
      frameOffset + TraceStrideOffset.INPUT_BASE,
      inputs,
      TraceStrideOffset.INPUT_SIZE
    );

    // PHASE 3: Select top 10 entities by velocity magnitude and write transforms
    // This is O(N log N) due to sort, but N is typically <256 entities
    this.writeTopEntitiesTransforms(
      frameOffset,
      entities,
      positions,
      velocities,
      healths
    );

    // PHASE 4: Copy network sync data (200 bytes)
    this.writeBulkSection(
      frameOffset + TraceStrideOffset.NETWORK_BASE,
      networkSyncData,
      TraceStrideOffset.NETWORK_SIZE
    );

    // PHASE 5: Copy gizmo override data (56 bytes)
    this.writeBulkSection(
      frameOffset + TraceStrideOffset.GIZMO_BASE,
      gizmoData,
      TraceStrideOffset.GIZMO_SIZE
    );

    // PHASE 6: Copy reconciliation event data (216 bytes)
    this.writeBulkSection(
      frameOffset + TraceStrideOffset.RECONCILIATION_BASE,
      reconciliationData,
      TraceStrideOffset.RECONCILIATION_SIZE
    );

    this.currentFrameIndex = frameIndex + 1;
  }

  /**
   * Write 24-byte header with proper Float64 alignment.
   * Uses DataView for 8-byte atomicity on TIMESTAMP field.
   */
  private writeHeader(
    frameOffset: number,
    frameIndex: number,
    timestamp: number,
    stateHash: number,
    commandCount: number
  ): void {
    // Offset 0-3: FRAME_INDEX (Uint32)
    this.dataView.setUint32(frameOffset + TraceStrideOffset.FRAME_INDEX, frameIndex, true);

    // Offset 4-7: PADDING_1 (implicit zero from pre-fill)

    // Offset 8-15: TIMESTAMP (Float64 - now properly 8-byte aligned!)
    this.dataView.setFloat64(frameOffset + TraceStrideOffset.TIMESTAMP, timestamp, true);

    // Offset 16-19: STATE_HASH (Uint32)
    this.dataView.setUint32(frameOffset + TraceStrideOffset.STATE_HASH, stateHash, true);

    // Offset 20-21: COMMAND_COUNT (Uint16)
    this.dataView.setUint16(frameOffset + TraceStrideOffset.COMMAND_COUNT, commandCount, true);

    // Offset 22-23: PADDING_2 (implicit zero from pre-fill)
  }

  /**
   * Bulk copy data section using memcpy-like Uint8Array.set() operation.
   * Zero-allocation, maximum throughput.
   *
   * The length-matched case — which is every call on the frame path now that
   * `SimulationKernel` passes reused scratch views sized from the same
   * `TraceStrideOffset` constants — copies straight from the source view. The
   * `subarray` fallback exists only for an oversized caller, and it is the only
   * path that allocates: `subarray` builds a new view object, and this used to
   * build four of them every tick.
   */
  private writeBulkSection(offset: number, data: Uint8Array, size: number): void {
    if (data.length === size) {
      this.uint8View.set(data, offset);
      return;
    }
    const copySize = Math.min(size, data.length);
    if (copySize > 0) {
      this.uint8View.set(data.subarray(0, copySize), offset);
    }
  }

  /**
   * Select the 10 fastest entities and write their transform deltas.
   *
   * Algorithm:
   * 1. Stream the active set through a fixed-width top-K insertion (O(N)).
   * 2. Compare squared speeds — `sqrt` is monotonic, so the ordering is
   *    unchanged and the N square roots disappear.
   * 3. Write each selected row into the TRANSFORM_DELTA section.
   *
   * Allocation-free: the selection lives in two preallocated primitive arrays.
   * The result is byte-identical to the stable `Array.sort` this replaced.
   * See the inline comment in phase 3A.
   */
  private writeTopEntitiesTransforms(
    frameOffset: number,
    entities: EntityRegistry,
    positions: PositionStorage,
    velocities: VelocityStorage,
    healths: HealthStorage
  ): void {
    const activeCount = entities.activeCount;
    if (activeCount === 0) return;

    const maxEntities = Math.min(TraceStrideOffset.MAX_ACTIVE_ENTITIES, activeCount);
    const topDenseIndex = this.topDenseIndex;
    const topSquaredSpeed = this.topSquaredSpeed;

    // PHASE 3A: Stream the active set through a fixed-width top-K insertion.
    //
    // WHAT THIS REPLACED, AND WHY IT MATTERED
    // ----------------------------------------
    // The previous version built `Array<{index, magnitude}>`, pushed ONE
    // OBJECT PER ACTIVE ENTITY into it, and then sorted the whole thing with a
    // comparator closure. At 50 000 entities that is 50 000 short-lived objects
    // plus O(N log N) comparator calls on the simulation's critical path, every
    // single tick — and the method's own docblock claimed "No temporary arrays
    // allocated", which was simply untrue.
    //
    // A fixed-width top-K is O(N) with zero allocation: at most 10 elements are
    // ever live, held in two preallocated primitive arrays, so there is no
    // object to allocate and nothing for the scavenger to chase.
    //
    // STABILITY — the reason this is not a hand-wave
    // ----------------------------------------------
    // `Array.prototype.sort` is stable in V8, so equal magnitudes came out in
    // ascending dense-index order. Entities are scanned in ascending dense order
    // here too, and an insertion always lands AFTER every equal element, which
    // reproduces exactly that ordering. The recorded trace is therefore
    // byte-identical to the sort-based version for any finite input.
    //
    // SQUARED, NOT ROOTED
    // -------------------
    // `sqrt` is strictly monotonic on non-negative reals, so ordering by speed²
    // is ordering by speed. That drops N square roots per tick down to the 10
    // that get written. NaN input is unspecified here exactly as it was under
    // the comparator (which returned NaN and fed that to the sort).
    let topCount = 0;
    const velocityBuffer = velocities.getAuthoritativeBuffer();

    for (let i = 0; i < activeCount; i += 1) {
      const base = i * 3;
      const vx = velocityBuffer[base];
      const vy = velocityBuffer[base + 1];
      const vz = velocityBuffer[base + 2];
      const squared = vx * vx + vy * vy + vz * vz;

      if (topCount === maxEntities && !(squared > topSquaredSpeed[maxEntities - 1])) {
        continue;
      }

      // Walk left while the previous element is strictly slower, and insert
      // there. Two things are load-bearing and easy to get backwards:
      //
      //   - "strictly slower" (`< squared`), not "faster". The array is ordered
      //     descending, so the insertion point is after everything that beats
      //     this candidate and before everything it beats.
      //   - strict, not `<=`. An equal element does NOT get jumped over, so a new
      //     candidate lands *after* its equals. Combined with scanning entities
      //     in ascending dense order, that reproduces the stable descending order
      //     `Array.prototype.sort` produced — which is what makes recorded traces
      //     comparable across this change.
      let slot = topCount;
      while (slot > 0 && topSquaredSpeed[slot - 1] < squared) {
        slot -= 1;
      }
      if (slot < maxEntities) {
        const end = topCount < maxEntities ? topCount : maxEntities - 1;
        for (let shift = end; shift > slot; shift -= 1) {
          topSquaredSpeed[shift] = topSquaredSpeed[shift - 1];
          topDenseIndex[shift] = topDenseIndex[shift - 1];
        }
        topSquaredSpeed[slot] = squared;
        topDenseIndex[slot] = i;
        if (topCount < maxEntities) {
          topCount += 1;
        }
      }
    }

    this.topCount = topCount;

    // PHASE 3B/3C: Write each selected entity's transform stride

    const positionBuffer = positions.getReadBuffer();
    const healthBuffer = healths.getHealthBuffer();

    for (let i = 0; i < topCount; i++) {
      const denseIndex = topDenseIndex[i];
      const strideBase = frameOffset + TraceStrideOffset.TRANSFORM_BASE + i * TraceStrideOffset.ACTIVE_ENTITY_STRIDE;

      // Read entity data from buffers
      const px = positionBuffer[denseIndex * 3];
      const py = positionBuffer[denseIndex * 3 + 1];
      const pz = positionBuffer[denseIndex * 3 + 2];
      const vx = velocityBuffer[denseIndex * 3];
      const vy = velocityBuffer[denseIndex * 3 + 1];
      const vz = velocityBuffer[denseIndex * 3 + 2];
      const health = healthBuffer[denseIndex];

      // Write transform stride (40 bytes total):
      // Offset 0-1: EntityId (Uint16)
      this.dataView.setUint16(strideBase + 0, denseIndex, true);
      // Offset 2-5: DeltaX (Float32)
      this.dataView.setFloat32(strideBase + 2, px, true);
      // Offset 6-9: DeltaY (Float32)
      this.dataView.setFloat32(strideBase + 6, py, true);
      // Offset 10-13: DeltaZ (Float32)
      this.dataView.setFloat32(strideBase + 10, pz, true);
      // Offset 14-17: VelX (Float32)
      this.dataView.setFloat32(strideBase + 14, vx, true);
      // Offset 18-21: VelY (Float32)
      this.dataView.setFloat32(strideBase + 18, vy, true);
      // Offset 22-25: VelZ (Float32)
      this.dataView.setFloat32(strideBase + 22, vz, true);
      // Offset 26: Health (Uint8)
      this.dataView.setUint8(strideBase + 26, Math.floor(health));
      // Offset 27-39: Padding (implicit zero from pre-fill)
    }
  }

  /**
   * How many entities the last `recordFrame` wrote into TRANSFORM_DELTA.
   *
   * Diagnostic only — a frame with fewer than `MAX_ACTIVE_ENTITIES` here simply
   * had fewer active entities, which is the normal case for an empty world and
   * not a bug.
   */
  getTrackedEntityCount(): number {
    return this.topCount;
  }

  /**
   * Get current frame number (accounting for wraparound).
   */
  getCurrentFrame(): number {
    return this.currentFrameIndex;
  }

  /**
   * Get a specific frame's data as a Uint8Array view.
   * O(1) access - no copying, just subarray view.
   * 
   * @param frameNum Absolute frame number (auto-wrapped to 0-299)
   * @returns Uint8Array view into the stride buffer
   */
  getFrameBuffer(frameNum: number): Uint8Array {
    const frameOffset = (frameNum % this.maxFrames) * this.frameSize;
    return new Uint8Array(this.buffer, frameOffset, this.frameSize);
  }

  /**
   * Export the underlying buffer (SharedArrayBuffer if available, ArrayBuffer otherwise).
   */
  getSharedBuffer(): SharedArrayBuffer | ArrayBuffer {
    return this.buffer;
  }

  /**
   * Check if using shared buffer (vs fallback ArrayBuffer)
   */
  isSharedBufferAvailable(): boolean {
    return this.useSharedBuffer;
  }

  /**
   * Get total capacity (in frames).
   */
  getCapacity(): number {
    return this.maxFrames;
  }

  /**
   * Get stride size (in bytes per frame).
   */
  getStrideSize(): number {
    return this.frameSize;
  }
}
