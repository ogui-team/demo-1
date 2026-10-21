import * as AssetLoader from '@engine/2-systems/gameplay/systems/assets/AssetLoader';
import type { Vector3 } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import * as THREE from 'three';
import { AssetFetchBudget } from '@engine/2-systems/gameplay/systems/assets/AssetFetchBudget';
import {
  assetLoadReport,
  loadWithUnifiedFailurePolicy,
  type AssetLoadReport,
} from '@engine/2-systems/gameplay/systems/assets/AssetLoadReport';
import { IndexedDbAssetCache } from '@engine/2-systems/gameplay/systems/assets/IndexedDbAssetCache';
import type { AssetCache, AssetCacheManifest } from '@engine/2-systems/gameplay/systems/assets/AssetCache';

export type ResourceKind = 'model' | 'texture' | 'sound';
export type ResourceStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface ResourceDescriptor {
  id: string;
  kind: ResourceKind;
  url: string;
  unloadDelayMs?: number;
  /**
   * The GPU cost of this resource, in bytes.
   *
   * A budget expressed in COUNTS is a budget about bookkeeping, not about
   * memory: 40 models is nothing if they are 2 KB each and everything if one
   * of them carries a 4096² texture. So the number that bounds residency is
   * bytes, and this is where a resource states its own.
   */
  gpuBytes?: number;
}

export interface StreamingSource {
  id: string;
  position: Vector3;
  radius: number;
  resourceIds: string[];
  visibilityTag?: string;
}

interface ResourceRecord {
  descriptor: ResourceDescriptor;
  status: ResourceStatus;
  refCount: number;
  asset?: unknown;
  lastUsedTime: number;
  error?: string;
  /** GPU bytes this resource is currently holding. */
  gpuBytes: number;
  /** Content hash of the bytes last fetched for this resource. */
  contentHash?: string;
}

interface StreamingSourceRecord extends StreamingSource {
  active: boolean;
}

/**
 * The default GPU residency budget, in bytes.
 *
 * 256 MiB of texture and geometry residency. A count-based budget would let a
 * hundred 4K textures through, which is a quarter of a gigabyte of VRAM on a
 * machine that may not have that much to give.
 */
export const DEFAULT_GPU_BYTE_BUDGET = 256 * 1024 * 1024;

/**
 * The default per-resource GPU cost when the descriptor does not state one.
 *
 * Deliberately a real number rather than zero: a resource whose cost is
 * unknown must not be free, or the budget stops bounding anything. 4 MiB is
 * roughly a 1024² RGBA texture with mipmaps.
 */
export const DEFAULT_RESOURCE_GPU_BYTES = 4 * 1024 * 1024;

/** How many resources one GC pass is allowed to unload. */
export const DEFAULT_MAX_RELEASES_PER_PASS = 8;

export interface ResourceManagerOptions {
  /** Total GPU bytes the residency set may hold. */
  readonly gpuBudgetBytes?: number;
  /** The network budget this manager's loads go through. */
  readonly fetchBudget?: AssetFetchBudget;
  /** The content-addressed store. Defaults to an IndexedDB-backed one. */
  readonly cache?: AssetCache & Partial<AssetCacheManifest>;
  /** The shared failure report. Defaults to the module singleton. */
  readonly report?: AssetLoadReport;
  /** Injected for tests. */
  readonly now?: () => number;
}

function distanceSquared(a: Vector3, b: Vector3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * ResourceManager — what is resident, what is not, and how much of it fits.
 *
 * WHAT CHANGED AND WHY
 * ---------------------
 * This class was fully implemented and had ZERO call sites. It was
 * constructed by the bootstrap, registered with the system registry, and
 * never ticked, never asked for anything, and never told about the world
 * around it. "Constructed" is not "wired", and "wired" is not "ticked": all
 * three were false here.
 *
 *  - THE TICK IS NOW REAL. `update(dt)` is SYNCHRONOUS and returns void, so
 *    it satisfies the `IUpdatable` contract the engine's per-frame system
 *    list uses, and an exception inside it is caught by that list rather
 *    than becoming an unhandled rejection. The previous `async update()`
 *    returned a promise the tick path could not await, which is why it could
 *    not be registered as a ticked system at all without the tick path
 *    learning about promises.
 *
 *  - THE BUDGET IS IN BYTES. `garbageCollect` used to release at most TWO
 *    resources per pass — a COUNT — while the thing that actually runs out
 *    is memory. It now releases until the resident set is under its byte
 *    budget, bounded per pass so a single frame cannot stall.
 *
 *  - THE LOADS GO THROUGH A BUDGET. Every fetch now has a concurrency cap,
 *    a timeout, a bounded retry and an `AbortController`, and the bytes land
 *    in a content-addressed cache keyed by their own hash.
 */
export class ResourceManager {
  private readonly resources = new Map<string, ResourceRecord>();
  private readonly pendingLoads = new Map<string, Promise<unknown>>();
  private readonly streamingSources = new Map<string, StreamingSourceRecord>();
  private readonly soundCache = new Map<string, ArrayBuffer>();
  private streamingEnabled = true;
  private lastFocusPosition: Vector3 | null = null;
  private gcAccumulator = 0;
  private readonly gcInterval = 0.5;

  private readonly gpuBudgetBytes: number;
  private readonly fetchBudget: AssetFetchBudget;
  private readonly cache: AssetCache & Partial<AssetCacheManifest>;
  private readonly report: AssetLoadReport;
  private readonly now: () => number;
  private readonly maxReleasesPerPass: number;
  private updateCount = 0;
  private lastUpdateAt = 0;
  private tickDisposer: (() => void) | null = null;

  constructor(options: ResourceManagerOptions = {}) {
    this.gpuBudgetBytes = Math.max(0, options.gpuBudgetBytes ?? DEFAULT_GPU_BYTE_BUDGET);
    this.report = options.report ?? assetLoadReport;
    this.now = options.now ?? (() => Date.now());
    this.maxReleasesPerPass = DEFAULT_MAX_RELEASES_PER_PASS;
    this.cache = options.cache ?? (new IndexedDbAssetCache() as AssetCache & Partial<AssetCacheManifest>);
    this.fetchBudget = options.fetchBudget ?? new AssetFetchBudget({ cache: this.cache });
  }

  /**
   * Attach to a per-frame callback source.
   *
   * The 2-systems layer cannot import the runtime's game loop (the layer
   * order is law), so the tick SOURCE is injected — the same shape
   * `WeatherSystem.attach` uses. The returned disposer MUST be called on
   * teardown, or the manager keeps ticking against a dead world.
   */
  attach(onUpdate: (callback: (dt: number) => void) => () => void): () => void {
    this.detach();
    const unsubscribe = onUpdate((dt: number) => {
      this.update(dt);
    });
    this.tickDisposer = unsubscribe;
    return () => {
      this.detach();
    };
  }

  /** Stop being ticked. Safe to call when never attached. */
  detach(): void {
    if (this.tickDisposer) {
      this.tickDisposer();
      this.tickDisposer = null;
    }
  }

  /** True when this manager is subscribed to a tick source. */
  get isAttached(): boolean {
    return this.tickDisposer !== null;
  }

  registerResource(descriptor: ResourceDescriptor): void {
    if (this.resources.has(descriptor.id)) return;
    this.resources.set(descriptor.id, {
      descriptor,
      status: 'idle',
      refCount: 0,
      lastUsedTime: this.now(),
      gpuBytes: 0,
    });
    this.emitMutation(`resources.${descriptor.id}`);
  }

  registerModel(id: string, url: string, unloadDelayMs: number = 10_000, gpuBytes?: number): void {
    this.registerResource({ id, url, kind: 'model', unloadDelayMs, gpuBytes });
  }

  registerTexture(id: string, url: string, unloadDelayMs: number = 10_000, gpuBytes?: number): void {
    this.registerResource({ id, url, kind: 'texture', unloadDelayMs, gpuBytes });
  }

  registerSound(id: string, url: string, unloadDelayMs: number = 15_000, gpuBytes?: number): void {
    this.registerResource({ id, url, kind: 'sound', unloadDelayMs, gpuBytes });
  }

  async acquire(id: string): Promise<unknown | undefined> {
    const resource = this.resources.get(id);
    if (!resource) return undefined;

    resource.refCount += 1;
    resource.lastUsedTime = this.now();
    if (resource.status === 'ready') {
      return resource.asset;
    }

    if (this.pendingLoads.has(id)) {
      return this.pendingLoads.get(id);
    }

    resource.status = 'loading';
    this.emitMutation(`resources.${id}.status`);
    const loadPromise = this.loadResource(resource)
      .then((asset) => {
        resource.asset = asset;
        resource.status = 'ready';
        resource.error = undefined;
        resource.lastUsedTime = this.now();
        resource.gpuBytes = this.estimateGpuBytes(resource);
        this.pendingLoads.delete(id);
        this.emitMutation(`resources.${id}.status`);
        return asset;
      })
      .catch((error: unknown) => {
        resource.status = 'error';
        resource.error = error instanceof Error ? error.message : String(error);
        this.pendingLoads.delete(id);
        this.emitMutation(`resources.${id}.status`);
        throw error;
      });
    this.pendingLoads.set(id, loadPromise);
    return loadPromise;
  }

  release(id: string): void {
    const resource = this.resources.get(id);
    if (!resource) return;
    resource.refCount = Math.max(0, resource.refCount - 1);
    resource.lastUsedTime = this.now();
  }

  addStreamingSource(source: StreamingSource): void {
    this.streamingSources.set(source.id, { ...source, active: false });
    this.emitMutation(`resources.streaming.${source.id}`);
  }

  updateStreamingSource(id: string, position: Vector3): void {
    const source = this.streamingSources.get(id);
    if (!source) return;
    source.position = { ...position };
  }

  removeStreamingSource(id: string): void {
    const source = this.streamingSources.get(id);
    if (!source) return;
    if (source.active) {
      for (const resourceId of source.resourceIds) {
        this.release(resourceId);
      }
    }
    this.streamingSources.delete(id);
    this.emitMutation(`resources.streaming.${id}`);
  }

  async updateStreaming(focusPosition: Vector3, visibleTags: Set<string> = new Set()): Promise<void> {
    this.lastFocusPosition = { ...focusPosition };
    if (!this.streamingEnabled) {
      for (const source of this.streamingSources.values()) {
        if (!source.active) continue;
        source.active = false;
        for (const resourceId of source.resourceIds) {
          this.release(resourceId);
        }
      }
      return;
    }
    for (const source of this.streamingSources.values()) {
      const near = distanceSquared(source.position, focusPosition) <= source.radius * source.radius;
      const visible = !source.visibilityTag || visibleTags.has(source.visibilityTag);
      const shouldBeActive = near && visible;
      if (shouldBeActive === source.active) continue;

      source.active = shouldBeActive;
      this.emitMutation(`resources.streaming.${source.id}.active`);
      if (shouldBeActive) {
        for (const resourceId of source.resourceIds) {
          void this.acquire(resourceId);
        }
      } else {
        for (const resourceId of source.resourceIds) {
          this.release(resourceId);
        }
      }
    }
  }

  /**
   * The per-frame tick. SYNCHRONOUS, and it stays that way.
   *
   * The engine's tick list calls `update(dt)` and catches what it throws; a
   * method that returned a promise would turn any failure inside it into an
   * unhandled rejection — invisible to the tick, fatal to the session. So the
   * GC runs synchronously and the async work (streaming) is a separate,
   * explicitly-awaited call.
   */
  update(dt: number): void {
    this.updateCount += 1;
    this.lastUpdateAt = this.now();
    this.gcAccumulator += dt;
    if (this.gcAccumulator < this.gcInterval) return;
    this.gcAccumulator = 0;
    this.garbageCollect();
  }

  /**
   * Release resources until the resident set is inside its byte budget.
   *
   * The old version released at most TWO resources per pass, whatever they
   * weighed. That is a budget in counts pretending to be a budget in bytes:
   * two 64 MiB textures and two 2 KB sounds cost the same to it. The pass is
   * still BOUNDED — a single frame must not stall — but the bound is on how
   * much work one frame may do, and the stopping condition is BYTES.
   */
  garbageCollect(maxReleasesPerPass: number = this.maxReleasesPerPass): number {
    const now = this.now();
    let releases = 0;

    for (const [id, resource] of this.resources.entries()) {
      if (releases >= maxReleasesPerPass) break;
      if (resource.refCount > 0 || resource.status !== 'ready') continue;
      if (this.gpuBytesInUse <= this.gpuBudgetBytes) break;
      const delay = resource.descriptor.unloadDelayMs ?? 10_000;
      if (now - resource.lastUsedTime < delay) continue;
      this.unloadResource(id, resource);
      releases += 1;
    }
    return releases;
  }

  /** Total GPU bytes currently held by resident resources. */
  get gpuBytesInUse(): number {
    let total = 0;
    for (const resource of this.resources.values()) {
      total += resource.gpuBytes;
    }
    return total;
  }

  /** The byte budget this manager is holding itself to. */
  get gpuBudget(): number {
    return this.gpuBudgetBytes;
  }

  /** How many times the tick has run. Non-zero means it is really wired. */
  get ticks(): number {
    return this.updateCount;
  }

  getDiagnostics(): Record<string, unknown> {
    const resources = [...this.resources.values()];
    return {
      streamingEnabled: this.streamingEnabled,
      focusPosition: this.lastFocusPosition,
      loadedAssetsCount: resources.filter((resource) => resource.status === 'ready').length,
      gpuBytesInUse: this.gpuBytesInUse,
      gpuBudgetBytes: this.gpuBudgetBytes,
      gpuBudgetExceeded: this.gpuBytesInUse > this.gpuBudgetBytes,
      updateCount: this.updateCount,
      lastUpdateAt: this.lastUpdateAt,
      attached: this.isAttached,
      fetchBudget: this.fetchBudget.getDiagnostics(),
      loadReport: this.report.getDiagnostics(),
      resources: resources.map((resource) => ({
        id: resource.descriptor.id,
        kind: resource.descriptor.kind,
        status: resource.status,
        refCount: resource.refCount,
        lastUsedTime: resource.lastUsedTime,
        gpuBytes: resource.gpuBytes,
        contentHash: resource.contentHash,
        error: resource.error,
      })),
      streamingSources: [...this.streamingSources.values()].map((source) => ({
        id: source.id,
        active: source.active,
        radius: source.radius,
        resourceIds: [...source.resourceIds],
      })),
    };
  }

  setStreamingEnabled(enabled: boolean): void {
    this.streamingEnabled = enabled;
    this.emitMutation('resources.streaming.enabled');
  }

  isStreamingEnabled(): boolean {
    return this.streamingEnabled;
  }

  private async loadResource(resource: ResourceRecord): Promise<unknown> {
    const { id, url, kind } = resource.descriptor;

    switch (kind) {
      case 'model':
      case 'texture': {
        // The bytes go through the budget: concurrency cap, timeout,
        // `AbortController`, bounded retry. Then the content hash is
        // remembered so the NEXT request for this URL carries a cache-bust
        // that actually changes when the file does.
        const known = await this.readManifestHash(url);
        const result = await this.fetchBudget.fetchBytes(url, { knownContentHash: known });
        resource.contentHash = result.contentHash;
        await this.writeManifestHash(url, result.contentHash, result.bytes.byteLength);

        const outcome = await loadWithUnifiedFailurePolicy<unknown>({
          key: id,
          url,
          kind: kind === 'model' ? 'model' : 'texture',
          report: this.report,
          bytesOf: () => result.bytes.byteLength,
          load: async () => {
            if (kind === 'model') {
              return await AssetLoader.parseGLTFBuffer(id, result.bytes, url);
            }
            return await AssetLoader.parseTextureBuffer(result.bytes, url);
          },
          fallback: () => (kind === 'model' ? null : AssetLoader.createMissingTexture()),
        });

        if (outcome.failed) {
          // A failed load is NOT resident. Throwing here puts the resource
          // into the 'error' state, which is what stops it counting against
          // the GPU byte budget and what makes `acquire` report the failure
          // to its caller instead of quietly handing back a placeholder.
          throw new Error(outcome.failure?.reason ?? `[ResourceManager] Failed to load '${id}'.`);
        }

        // The registry is what owns the GPU resources' disposal. A resource
        // that is resident but not in the registry could never be released.
        if (AssetLoader.isReady(id)) AssetLoader.dispose(id);
        AssetLoader.register(id, outcome.value as THREE.Object3D);
        return outcome.value;
      }
      case 'sound': {
        const known = await this.readManifestHash(url);
        const result = await this.fetchBudget.fetchBytes(url, { knownContentHash: known });
        resource.contentHash = result.contentHash;
        await this.writeManifestHash(url, result.contentHash, result.bytes.byteLength);
        const arrayBuffer = result.bytes;
        this.soundCache.set(id, arrayBuffer);
        return arrayBuffer;
      }
      default:
        return undefined;
    }
  }

  private async readManifestHash(url: string): Promise<string | null> {
    const manifest = this.cache as Partial<AssetCacheManifest>;
    if (typeof manifest.getEntry !== 'function') return null;
    const entry = await manifest.getEntry(url);
    return entry?.contentHash ?? null;
  }

  private async writeManifestHash(url: string, hash: string, size: number): Promise<void> {
    const manifest = this.cache as Partial<AssetCacheManifest>;
    if (typeof manifest.setEntry !== 'function') return;
    await manifest.setEntry({ url, contentHash: hash, size, storedAt: this.now() });
  }

  /**
   * The GPU cost of a resident resource.
   *
   * The descriptor's own number wins. Otherwise the cost is MEASURED from
   * the asset where that is possible — a texture knows its width and height,
   * a model can be walked for its geometry — and falls back to a real
   * default rather than zero. Zero would make the budget unbounded while
   * looking exactly like a working budget.
   */
  private estimateGpuBytes(resource: ResourceRecord): number {
    // A sound buffer is CPU memory. It is never uploaded, so charging it to
    // the GPU budget would be charging for memory the GPU never sees — and
    // the budget would then be bounded by the wrong quantity.
    if (resource.descriptor.kind === 'sound') return 0;
    const declared = resource.descriptor.gpuBytes;
    if (typeof declared === 'number' && declared >= 0) return declared;
    const measured = AssetLoader.measureGpuBytes(resource.asset);
    if (measured !== null) return measured;
    return DEFAULT_RESOURCE_GPU_BYTES;
  }

  private unloadResource(id: string, resource: ResourceRecord): void {
    switch (resource.descriptor.kind) {
      case 'model':
      case 'texture':
        AssetLoader.dispose(id);
        break;
      case 'sound':
        this.soundCache.delete(id);
        break;
      default:
        break;
    }
    resource.asset = undefined;
    resource.status = 'idle';
    resource.gpuBytes = 0;
    this.emitMutation(`resources.${id}.status`);
  }

  private emitMutation(path: string): void {
    gameBus.emit('stateMutation', {
      source: 'resourceManager',
      path,
      changedCount: 1,
    });
  }

  dispose(): void {
    this.detach();
    // Clear all pending loads
    this.pendingLoads.clear();
    // Release all resources
    for (const id of this.resources.keys()) {
      const resource = this.resources.get(id);
      if (resource) {
        resource.refCount = 0;
        resource.asset = undefined;
        resource.gpuBytes = 0;
      }
    }
    // Clear sound cache
    this.soundCache.clear();
    // Clear streaming sources
    this.streamingSources.clear();
    // Reset state
    this.lastFocusPosition = null;
    this.gcAccumulator = 0;
  }
}
