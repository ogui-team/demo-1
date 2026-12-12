/**
 * GltfModelCache — optional authored-model layer over the procedural library.
 *
 * THE PROBLEM THIS SOLVES
 * -----------------------
 * Every model in this project is procedurally built from Three.js primitives.
 * `AssetRegistry.registerModelTemplate` is idempotent and `createInstance`
 * resolves templates before `AssetLoader`, so a procedural template ALWAYS wins
 * over a loaded file. Dropping `model_axe.glb` into `public/assets/models/`
 * therefore changes nothing by itself.
 *
 * This cache is the explicit override layer. `createInstance` here prefers a
 * loaded `.glb` and only falls back to the procedural template when the file is
 * absent or unusable — so authoring a model can never silently re-skin existing
 * content, and can never break the world by producing nothing.
 *
 * WHY THIS FETCHES BY HAND INSTEAD OF USING GLTFLoader.load()
 * ------------------------------------------------------------
 * `devServer.historyApiFallback: true` answers every unmatched path with
 * `index.html`, HTTP 200, `content-type: text/html`. A missing `.glb` handed to
 * `loader.load()` therefore fails deep inside the parser with a JSON/token
 * error that looks like a CORRUPT MODEL rather than a missing file. This module
 * checks `content-type` before parsing, so "absent" and "present but broken"
 * are distinguishable and both are reportable.
 *
 * THE TWO CONTRACTS A LOADED MODEL MUST HONOUR
 * --------------------------------------------
 * Both are enforced HERE, not left to the author, because violating either
 * fails silently in play:
 *
 *   1. ORIGIN AT THE FEET. `dummy.baseY` is the terrain height at the model's
 *      XZ and the position buffer is written straight from it. A GLB exported
 *      around its geometric centre spawns half-buried. `normalizeToFeet`
 *      offsets the model so its lowest vertex sits on y = 0.
 *
 *   2. SHOULDER PIVOTS. `DummyEnemyVisualSync.poseArms` writes `rotation.x`
 *      every frame on `userData.leftArmPivot` / `rightArmPivot`. Absent pivots
 *      mean rigid arms, which is indistinguishable from "arm animation is
 *      paused". Blender node names do not survive `.glb` export by default, so
 *      `resolveArmPivots` matches on name and can usually recover them; when it
 *      cannot, the caller is told rather than the tell silently degrading.
 *
 * LAYERING
 * --------
 * `2-systems/gameplay/systems/assets` — same layer as `AssetRegistry`. It
 * imports `AssetLoader` and Three.js only, and nothing from `4-runtime`, so
 * both the renderer and the enemy system can use it without a boundary
 * violation.
 */

import * as THREE from 'three';
import { clone as cloneSkeletonModel } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { createInstance as createProceduralInstance } from './AssetRegistry';
import * as AssetLoader from './AssetLoader';
import {
  getClipsForKey,
} from '../animation/AnimationClipRegistry';
import {
  fetchSparseModelGlb,
  type RangeFetcher,
} from './SparseGlbReader';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

/** Where authored models live. Matches the webpack static/copy mapping. */
const MODEL_URL_PREFIX = '/assets/models/';

export interface GltfModelReport {
  readonly key: string;
  readonly status: 'loaded' | 'missing' | 'invalid' | 'unsupported-content-type' | 'failed';
  /** Meshes in the loaded hierarchy. */
  readonly meshCount: number;
  /** True when the file loaded but exposed no arm pivots the sim can animate. */
  readonly armPivotsResolved: boolean;
  /** True when the model's origin was shifted to sit on y = 0. */
  readonly originNormalized: boolean;
  readonly detail?: string;
}

export interface GltfModelBounds {
  readonly min: { x: number; y: number; z: number };
  readonly max: { x: number; y: number; z: number };
  readonly size: { x: number; y: number; z: number };
  readonly center: { x: number; y: number; z: number };
}

interface CacheEntry {
  /** Origin-normalised template. Never handed out directly — always cloned. */
  readonly prototype: THREE.Object3D;
  readonly meshCount: number;
  readonly armPivotsResolved: boolean;
  readonly originNormalized: boolean;
  /** World-aligned bounds of the NORMALISED prototype (bottom-center at origin). */
  readonly bounds: GltfModelBounds;
  /**
   * The authored animation clips that came with the file.
   *
   * EMPTY for a rig with no animation, and that is a normal answer: a model
   * that is not animated keeps the procedural rendering it has always had.
   * The clips are SHARED between instances — a `THREE.AnimationClip` is bound
   * by NAME against whichever root the mixer is given, so one clip drives any
   * number of instances, and the `AnimationAction` that reads it belongs to
   * one mixer.
   */
  readonly clips: readonly THREE.AnimationClip[];
}

/**
 * The authored clips of every instance this cache handed out.
 *
 * A `WeakMap`, so an instance that is dropped takes its clips with it and
 * nothing has to be unregistered. The KEY is the instance rather than the
 * asset key on purpose: an asset key can have an authored `.glb` on disk
 * while the object in front of the player is still the procedural instance
 * that was created before the file arrived. Asking by key would answer with
 * clips that belong to a different hierarchy.
 */
const instanceClips = new WeakMap<THREE.Object3D, readonly THREE.AnimationClip[]>();

/**
 * A bounded map whose insertion order is recency.
 *
 * The eviction policy the asset caches need: a read re-inserts the
 * entry, so eviction drops the LEAST recently used. `onEvict` is the
 * hook that makes eviction more than a `Map.delete` — for the model
 * cache it disposes the GPU resources the evicted entry owns, which is
 * the exact work `clearGltfModelCache` performs at teardown.
 *
 * `undefined` is not a storable value; use `has` to probe for a key
 * that may hold one.
 */
export class BoundedCache<K, V> {
  private readonly entries = new Map<K, V>();
  private evictionCount = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly onEvict?: (key: K, value: V) => void,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  /** How many entries have been evicted — the leak, made observable. */
  get evictions(): number {
    return this.evictionCount;
  }

  get(key: K): V | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    // Re-insert to mark as most recently used.
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  has(key: K): boolean {
    return this.entries.has(key);
  }

  set(key: K, value: V): void {
    // Re-setting an existing key is a refresh, not growth.
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldestValue = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      this.evictionCount += 1;
      if (oldestValue !== undefined && this.onEvict) {
        this.onEvict(oldestKey, oldestValue);
      }
    }
  }

  delete(key: K): boolean {
    return this.entries.delete(key);
  }

  /**
   * Empties the cache and resets the eviction count: a cleared
   * cache is a fresh one, and the count describes the window
   * since the last clear, not the process lifetime. Callers that
   * want the lifetime number snapshot it before clearing.
   */
  clear(): void {
    this.entries.clear();
    this.evictionCount = 0;
  }

  keys(): IterableIterator<K> {
    return this.entries.keys();
  }

  values(): IterableIterator<V> {
    return this.entries.values();
  }
}

/**
 * How many loaded authored models stay resident.
 *
 * The authored layer is an override for a procedural library — the
 * common session holds zero or a handful of keys. The bound exists
 * for the authoring session that places one model per brush for
 * hours: without it, every distinct key ever loaded stays on the GPU
 * for the session's lifetime, which is the leak this cache had.
 */
export const MAX_CACHED_MODELS = 32;

/**
 * How many load reports stay resident.
 *
 * Reports are pure data (a few strings), but they are written for
 * EVERY key ever asked about — including every procedural key whose
 * `.glb` is absent, which is most keys — so an unbounded map grows
 * with the level's key count, not with the authored set.
 */
export const MAX_MODEL_REPORTS = 512;

/** Loaded `.glb`s, by asset key. Evicts the least recently used at `MAX_CACHED_MODELS`. */
const cache = new BoundedCache<string, CacheEntry>(
  MAX_CACHED_MODELS,
  (_key, entry) => disposeEntry(entry),
);

/** Asset keys for which the shoulder-pivot warning has already been logged. */
const warnedModels = new Set<string>();

/** In-flight loads, so N entities asking for the same key issue one request.
 *
 * Self-bounding: a key is deleted the moment its load settles, so
 * this map's size is the count of concurrent distinct loads, not the
 * count of keys ever seen. */
const pending = new Map<string, Promise<CacheEntry | null>>();

/** Last report per key, for the model browser and boot diagnostics. FIFO-bounded at `MAX_MODEL_REPORTS`. */
const reports = new BoundedCache<string, GltfModelReport>(MAX_MODEL_REPORTS);

/**
 * The slice of `GLTFLoader` this module uses.
 *
 * Declared structurally rather than importing the class type, because the class
 * only exists after a dynamic import and typing the loader as the base
 * `THREE.Loader` hides `parse`/`parseAsync` entirely — which is exactly the
 * error this shape exists to prevent.
 *
 * `animations` is part of the shape ON PURPOSE. `GLTFLoader` returns the
 * authored clips alongside the scene, and the loader used to throw them away
 * by keeping only `.scene` — so a rig with a walk cycle loaded, rendered and
 * animated its arms procedurally, and had no clip to play. The clips are the
 * whole of the authored animation, and a loader that drops them is a loader
 * that silently disables the feature.
 */
interface GlbParser {
  parseAsync(
    data: ArrayBuffer,
    path: string,
  ): Promise<{ scene: THREE.Group; animations?: THREE.AnimationClip[] }>;
  parse(
    data: ArrayBuffer,
    path: string,
    onLoad: (gltf: { scene: THREE.Group; animations?: THREE.AnimationClip[] }) => void,
    onError: (error: unknown) => void,
  ): void;
}

let loaderPromise: Promise<GlbParser> | null = null;

/**
 * Dynamic-imports GLTFLoader, keeping it out of the initial bundle.
 *
 * The project's models are all procedural, so the loader is pure overhead for
 * every player who never authors a `.glb` — and it is a large one. Mirrors
 * `AssetLoader.getGLTFLoader` so there is one chunking behaviour, not two.
 */
/**
 * Dynamic-imports GLTFLoader (plus its decoders), keeping them out of the
 * initial bundle.
 *
 * The project's models are all procedural, so the loader is pure overhead for
 * every player who never authors a `.glb` — and it is a large one. Mirrors
 * `AssetLoader.getGLTFLoader` so there is one chunking behaviour, not two.
 *
 * THE DECODERS
 * ------------
 * `setMeshoptDecoder` is wired because a meshopt- or Draco-compressed `.glb`
 * used to fail parse outright — `BiomeAssetPack` documents the gap, and the
 * authored-model README says the decoders must be wired here. Draco and KTX2
 * still need their decoder ASSETS served (basis transcoder / draco wasm); a
 * file compressed with those is reported as `invalid` with the parse error,
 * which is the same loud answer as before, not a silent nothing.
 */
export function getLoader(): Promise<GlbParser> {
  if (!loaderPromise) {
    loaderPromise = Promise.all([
      import('three/examples/jsm/loaders/GLTFLoader.js'),
      import('three/examples/jsm/libs/meshopt_decoder.module.js'),
    ])
      .then(([{ GLTFLoader }, { MeshoptDecoder }]) => {
        const loader = new GLTFLoader();
        loader.setMeshoptDecoder(MeshoptDecoder);
        return loader as unknown as GlbParser;
      })
      .catch((error: unknown) => {
        // Clear the memo so a later attempt can retry: a transient chunk-load
        // failure should not permanently disable the authored-model path.
        loaderPromise = null;
        throw error;
      });
  }
  return loaderPromise;
}

/** The single packed GLB containing every authored model, keyed by node name. */
const PACKED_MODEL_URL = `${MODEL_URL_PREFIX}all_models.glb`;

/** The packed file's bytes, fetched once and reused for every key. */
let packedBytes: ArrayBuffer | null = null;

/** Whether the packed file fetch is in flight (shared across all keys). */
let packedFetchPromise: Promise<ArrayBuffer | null> | null = null;

/**
 * Fetches the packed models file once, then resolves with its bytes.
 *
 * Every key shares this single fetch: instead of 106 HTTP requests (one per
 * `.glb`), the client makes ONE request for `all_models.glb` and extracts
 * each model by node name from the packed scene.
 */
/**
 * Fetches the packed models file once, then resolves with its bytes.
 *
 * Every key shares this single fetch: instead of 106 HTTP requests (one per
 * `.glb`), the client makes ONE request for `all_models.glb` and extracts
 * each model by node name from the packed scene.
 *
 * The fetch goes through `AssetLoader.getFetchBudget()` — the ONE concurrency
 * cap for the client (6 slots, 15 s timeout, 2 retries), not a parallel raw
 * fetch beside it. The RAW URL is passed: the budget applies its own
 * `withCacheBust`, and the hash is null here, so double-busting would be a
 * no-op that still reads as two owners of one query string.
 *
 * The response guard rejects `text/html` NON-retryably: this dev server's
 * `historyApiFallback: true` answers every unmatched path with `index.html`,
 * HTTP 200, `content-type: text/html` — a response that IS ok and is NOT the
 * file. Without the guard the HTML bytes reach the GLB parser and surface as
 * a corrupt-asset error instead of the missing-file one.
 */
async function fetchPackedBytes(): Promise<ArrayBuffer | null> {
  if (packedBytes !== null) return packedBytes;
  if (packedFetchPromise) return packedFetchPromise;

  const attempt = (async (): Promise<ArrayBuffer | null> => {
    try {
      const result = await AssetLoader.getFetchBudget().fetchBytes(PACKED_MODEL_URL, {
        requestInit: { cache: 'no-cache' },
        rejectResponse: (response) => {
          const contentType = response.headers.get('content-type') ?? '';
          return contentType.includes('text/html')
            ? 'historyApiFallback answered with text/html (file missing)'
            : null;
        },
      });
      packedBytes = result.bytes;
      return result.bytes;
    } catch (error: unknown) {
      getEngineLogger().logDeduped('warn', 'GltfModelCache', 'Packed models fetch failed; procedural templates serve', {
        url: PACKED_MODEL_URL,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  })();

  packedFetchPromise = attempt;
  const settled = await attempt;
  // A null result must not stick: a transient failure would otherwise disable
  // the packed path for the whole session (the memo-cleared-throw pattern the
  // loader memo below already uses). The next model request retries once.
  if (settled === null) {
    packedFetchPromise = null;
  }
  return settled;
}

/**
 * The sparse-GLB streaming switch — `?glbstream=1`. A/B, default OFF.
 *
 * Read ONCE at module load (the house pattern: `DiagnosticLogFlags.ts`,
 * `?chunks=0`, `SNAPSHOT_BINARY=1`), because the answer must not be able to
 * differ between two calls in one session — a per-call URL read would let two
 * models in one page take different paths.
 *
 * OFF (default): the packed file is fetched whole, as before. ON: each model
 * is extracted with ranged requests and a rebuilt minimal GLB, falling back
 * to the whole-file fetch on every bail. Defaulting OFF is deliberate: the
 * path needs a range-capable static server (webpack-dev-server answers
 * ranges; some proxies do not), and the A/B stays available until a
 * playtest proves it on the real pack.
 */
const GLB_STREAM_ENABLED =
  typeof window !== 'undefined' &&
  typeof window.location?.search === 'string' &&
  new URLSearchParams(window.location.search).get('glbstream') === '1';

/**
 * The fetcher the sparse reader uses: a RAW `fetch`.
 *
 * WHY NOT THE BUDGET (documented limit): `AssetFetchBudget.fetchBytes` reads
 * the body and treats non-2xx as failure — it cannot express a 206 Partial
 * Content, which is the whole currency of this path. So the sparse path runs
 * outside the budget's concurrency cap and owns its own guards: the
 * `historyApiFallback` HTML answer (HTTP 200 + text/html for a missing file)
 * must THROW here, so the reader bails to the full-bytes path instead of
 * parsing HTML as GLB. The guard is the same contract `rejectResponse`
 * gives the budget; it is duplicated in shape only because the two paths
 * cannot share one fetch implementation.
 */
const sparseStreamFetcher: RangeFetcher = async (requestUrl, init) => {
  const response = await fetch(requestUrl, { ...init, cache: 'no-cache' });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for range request`);
  }
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('text/html')) {
    throw new Error('range request answered with text/html (historyApiFallback)');
  }
  return response;
};

/** What a model's bytes fetch resolves to. `bail` carries WHY the sparse path fell back. */
interface ModelBytes {
  bytes: ArrayBuffer | null;
  bail: string | null;
}

/**
 * Fetches a model's bytes. Under the packed model layout every key shares the
 * single `all_models.glb` fetch, so the default path returns the packed bytes
 * and lets `buildPrototype` extract the right node by name.
 *
 * With `?glbstream=1`, the key's subgraph is fetched with ranged requests
 * first (`SparseGlbReader`); its result is a rebuilt minimal GLB whose BIN
 * chunk holds only the bytes this node needs. EVERY bail — no range support,
 * skins, buffer-backed textures, sparse accessors, cross-node animations —
 * falls back to the whole-file fetch and carries the reason, so the report
 * says which path a model actually took. The whole-file result is kept in
 * `packedBytes` so the other keys do not pay for the probe twice.
 */
async function fetchModelBytes(key: string): Promise<ModelBytes> {
  if (!GLB_STREAM_ENABLED) {
    return { bytes: await fetchPackedBytes(), bail: null };
  }

  const sparse = await fetchSparseModelGlb(PACKED_MODEL_URL, key, sparseStreamFetcher);
  if (sparse.glb !== null) {
    getEngineLogger().logDeduped(
      'info',
      'GltfModelCache',
      `Sparse stream extracted '${key}'`,
      { spanBytes: sparse.spanBytes, fullBytes: sparse.fullBytes },
    );
    return { bytes: sparse.glb, bail: null };
  }
  if (sparse.full !== null) {
    // The server ignored the Range header and answered with the whole file —
    // the fallback is already in hand. Remember it so the other keys reuse it.
    packedBytes ??= sparse.full;
    return { bytes: sparse.full, bail: sparse.bail ?? 'server does not answer ranges' };
  }
  getEngineLogger().logDeduped(
    'info',
    'GltfModelCache',
    `Sparse stream bailed for '${key}'; falling back to the packed file`,
    { bail: sparse.bail },
  );
  return { bytes: await fetchPackedBytes(), bail: sparse.bail };
}

/**
 * Shifts a model so its lowest vertex sits on y = 0.
 *
 * Wraps rather than mutating in place: the GLTF scene is about to be cached and
 * re-used, and moving it directly would make a second normalisation a no-op
 * that silently measures against already-shifted bounds.
 *
 * Returns whether anything moved — a model already authored on its base plane
 * is left alone, so the wrapper is skipped entirely in the common good case.
 */
/**
 * Bounds snapshot in the normalised frame: bottom-center at (0,0,0).
 * Exported logic is exercised by tests via `normalizeToBottomCenter`.
 */
export function computeModelBounds(box: THREE.Box3): GltfModelBounds {
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);
  return {
    min: { x: box.min.x, y: box.min.y, z: box.min.z },
    max: { x: box.max.x, y: box.max.y, z: box.max.z },
    size: { x: size.x, y: size.y, z: size.z },
    center: { x: center.x, y: center.y, z: center.z },
  };
}

function normalizeToBottomCenter(source: THREE.Object3D): { model: THREE.Object3D; normalized: boolean; bounds: GltfModelBounds } {
  const bounds = new THREE.Box3().setFromObject(source);
  if (bounds.isEmpty()) {
    return {
      model: source,
      normalized: false,
      bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 }, size: { x: 0, y: 0, z: 0 }, center: { x: 0, y: 0, z: 0 } },
    };
  }

  const center = new THREE.Vector3();
  bounds.getCenter(center);
  // Bottom-center pivot: min.y -> 0, center.x/z -> 0. Y-only shifting (the old
  // contract) left XZ-off-origin models spawning offset from their collider
  // and from the editor gizmo.
  const offset = { x: -center.x, y: -bounds.min.y, z: -center.z };
  // Sub-millimetre tolerance: float32 vertex data and exporters both produce
  // tiny non-zero values for a model authored exactly on the ground plane, and
  // re-wrapping those would add a pointless node to every instance.
  const shifted = Math.abs(offset.x) >= 1e-4 || Math.abs(offset.y) >= 1e-4 || Math.abs(offset.z) >= 1e-4;
  const normalizedBounds: GltfModelBounds = shifted
    ? {
        min: { x: bounds.min.x + offset.x, y: 0, z: bounds.min.z + offset.z },
        max: { x: bounds.max.x + offset.x, y: bounds.max.y + offset.y, z: bounds.max.z + offset.z },
        size: computeModelBounds(bounds).size,
        center: { x: 0, y: computeModelBounds(bounds).center.y + offset.y, z: 0 },
      }
    : computeModelBounds(bounds);
  if (!shifted) return { model: source, normalized: false, bounds: normalizedBounds };

  const wrapper = new THREE.Group();
  wrapper.name = `${source.name || 'model'}_feet`;
  wrapper.position.set(offset.x, offset.y, offset.z);
  wrapper.add(source);
  return { model: wrapper, normalized: true, bounds: normalizedBounds };
}

/** Back-compat name: feet == bottom-center for callers/tests that used it. */
export const normalizeToFeet = normalizeToBottomCenter;

/** Force fresh geometry bounds so frustum culling never hides a scaled model. */
export function ensureGeometryBounds(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    object.geometry?.computeBoundingBox();
    object.geometry?.computeBoundingSphere();
  });
}

function containsSkinnedMesh(root: THREE.Object3D): boolean {
  let found = false;
  root.traverse((object) => {
    if (object instanceof THREE.SkinnedMesh) found = true;
  });
  return found;
}

/**
 * Deep-clone a model template for ONE instance. Plain `Object3D.clone(true)`
 * shares the `Skeleton` between instances (all rigs animate one skeleton);
 * `SkeletonUtils.clone` rebinds bones per instance. Static models use the
 * cheap clone. The cached template itself is NEVER added to the scene.
 */
export function cloneModelInstance<T extends THREE.Object3D>(source: T): T {
  return (containsSkinnedMesh(source) ? cloneSkeletonModel(source) : source.clone(true)) as T;
}

/**
 * Visible fallback for a missing/corrupt asset in the EDITOR pipeline:
 * a 1x1x1 magenta wireframe cube sitting on y=0. Never an invisible empty
 * Group — placement/selection still work and the missing asset is obvious.
 */
export function createGltfErrorProxy(assetKey: string): THREE.Group {
  const group = new THREE.Group();
  group.name = `error_proxy_${assetKey}`;
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0xff00ff, wireframe: true }),
  );
  mesh.position.y = 0.5;
  mesh.name = 'error_proxy_cube';
  group.add(mesh);
  group.userData.isErrorProxy = true;
  group.userData.assetKey = assetKey;
  mesh.userData.isErrorProxy = true;
  return group;
}

/**
 * Finds shoulder joints by node name and publishes them on `userData`.
 *
 * Searches top-down and keeps the OUTERMOST match, because a GLB commonly
 * contains both `Armature/L.Shoulder` and `Armature/Bone.L.UpperArm`; the
 * outer one is the shoulder, and animating the upper arm instead rotates the
 * arm about its own centre rather than the joint.
 *
 * Matched against the whole lowercased name (not just the node's own name), so
 * `Bip01_L_UpperArm` and `mixamorig:LeftArm` both resolve.
 *
 * Exported for unit tests of the Mixamo/HL1 retarget naming convention. The
 * matching rules here ARE the retarget map: changing them changes which authored
 * models animate, so the convention is pinned by test, not by comment.
 */
export function resolveArmPivots(model: THREE.Object3D): boolean {
  if (model.userData.leftArmPivot && model.userData.rightArmPivot) return true;

  let bestLeft: THREE.Object3D | null = null;
  let bestRight: THREE.Object3D | null = null;
  let bestLeftDepth = Number.POSITIVE_INFINITY;
  let bestRightDepth = Number.POSITIVE_INFINITY;

  model.traverse((object) => {
    const name = object.name.toLowerCase().replace(/[\s\-.:_]/g, '');
    if (!name) return;

    // Depth is measured from the model root so "outermost" is a real ordering
    // rather than whichever node traversal happened to reach first.
    let depth = 0;
    for (let node: THREE.Object3D | null = object; node; node = node.parent) depth += 1;

    const isLeft = name.includes('leftarm') || name.includes('lshoulder')
      || name.includes('arml') || name.includes('larm') || name.includes('lupperarm');
    const isRight = name.includes('rightarm') || name.includes('rshoulder')
      || name.includes('armr') || name.includes('rarm') || name.includes('rupperarm');
    if (isLeft && !name.includes('upperarm') && !name.includes('lowerarm') && depth < bestLeftDepth) {
      bestLeft = object;
      bestLeftDepth = depth;
    } else if (isRight && !name.includes('upperarm') && !name.includes('lowerarm') && depth < bestRightDepth) {
      bestRight = object;
      bestRightDepth = depth;
    }
  });

  // A single-side match is enough to mark the model resolved: a deliberately
  // one-armed creature should not be reported as a contract violation.
  if (bestLeft) model.userData.leftArmPivot = bestLeft;
  if (bestRight) model.userData.rightArmPivot = bestRight;
  return !!(bestLeft || bestRight);
}

function countMeshes(root: THREE.Object3D): number {
  let total = 0;
  root.traverse((object) => {
    if (object instanceof THREE.Mesh) total += 1;
  });
  return total;
}

/**
 * Clones a cached prototype into a fresh instance.
 *
 * Materials are cloned once per KEY, in `buildPrototype`, and then shared by
 * every instance of that key — so per-instance material edits cannot cross-talk
 * between mobs, and there is exactly one material set per key rather than one
 * per mob.
 */
function instantiate(entry: CacheEntry, key: string): THREE.Object3D | null {
  const instance = cloneModelInstance(entry.prototype);
  instance.userData.assetRegistryKey = key;
  // Matches `AssetRegistry.cloneWithMarkers`. The renderer's disposal path
  // skips anything so marked, which is correct here: geometry and materials are
  // owned by the CACHE and outlive every instance of them.
  instance.userData.sharedAssetInstance = true;
  instance.traverse((object) => {
    object.userData.assetRegistryKey = key;
    object.userData.sharedAssetInstance = true;
  });

  // `Object3D.clone` copies `userData` by reference-free JSON-ish clone, so the
  // pivots on the instance point at PROTOTYPE nodes, not at this instance's own
  // nodes. Animating those would rotate a detached copy every frame while the
  // visible mesh never moved — a bug that looks exactly like "arm animation is
  // off". Re-resolving against this instance is the fix.
  resolveArmPivots(instance);

  // The clips belong to THIS instance. They are not in `userData`: `clone()`
  // copies `userData` through a JSON clone, and an `AnimationClip` does not
  // survive that — its keyframe values are typed arrays, and the track objects
  // would arrive as plain objects.
  instanceClips.set(instance, entry.clips);

  return instance;
}

async function buildPrototype(key: string): Promise<CacheEntry | null> {
  const fetched = await fetchModelBytes(key);
  if (!fetched.bytes) {
    reports.set(key, {
      key,
      status: 'missing',
      meshCount: 0,
      armPivotsResolved: false,
      originNormalized: false,
      detail: `No authored model at ${MODEL_URL_PREFIX}${key}.glb — using the procedural template.${fetched.bail ? ` Stream bailed: ${fetched.bail}.` : ''}`,
    });
    return null;
  }
  const bytes = fetched.bytes;

  let parser: GlbParser;
  try {
    parser = await getLoader();
  } catch (error: unknown) {
    reports.set(key, {
      key,
      status: 'failed',
      meshCount: 0,
      armPivotsResolved: false,
      originNormalized: false,
      detail: `GLTFLoader unavailable: ${error instanceof Error ? error.message : String(error)}`,
    });
    return null;
  }

  const parseAsync = (parser as Partial<GlbParser>).parseAsync;

   let scene: THREE.Object3D;
   // The authored clips, KEPT. They used to be dropped on the floor here: the
   // loader kept `.scene` and threw the rest away, so a rig with a walk cycle
   // arrived with no clip to play and nothing said so.
   let clips: THREE.AnimationClip[] = [];
   try {
      if (typeof parseAsync === 'function') {
        const parsed = await parseAsync.call(parser, bytes, `${MODEL_URL_PREFIX}${key}.glb`) as { scene: THREE.Object3D; animations?: THREE.AnimationClip[] };
        // The packed file holds EVERY model in one scene; extract this key's
        // subgraph by node name. A key that is NOT present must be `missing` —
        // adopting the whole scene (the old fallback) is the "all models
        // stacked inside each other" bug.
        const rootScene = parsed.scene;
        const direct = rootScene?.children?.find((c: THREE.Object3D) => c.name === key);
        const found = direct ?? rootScene?.getObjectByName?.(key) ?? null;
        if (!found) {
          reports.set(key, { key, status: 'missing', meshCount: 0, armPivotsResolved: false, originNormalized: false, detail: `Key ${key} not found in packed all_models.glb.` });
          return null;
        }
        scene = cloneModelInstance(found) as THREE.Object3D;
       // Keep only the clips whose tracks touch this subgraph's nodes.
       const packedClips = parsed.animations ?? [];
       if (found) {
         const names = new Set<string>();
         scene.traverse((o) => { if (o.name) names.add(o.name); });
         const filtered = packedClips.filter((clip) =>
           clip.tracks.some((t) => names.has(String(t.name).split('.')[0])),
         );
         clips = filtered.length > 0 ? filtered : packedClips;
       } else {
         clips = packedClips;
       }
      } else {
        // `parseAsync` exists on GLTFLoader in every Three.js version this project
        // supports, but a loader without it must not silently produce nothing.
        const parsed = await new Promise<{ scene: THREE.Object3D; animations?: THREE.AnimationClip[] }>((resolve, reject) => {
          parser.parse(bytes, `${MODEL_URL_PREFIX}${key}.glb`, (gltf) => resolve({ scene: gltf.scene, animations: gltf.animations }), reject);
        });
        const rootScene = parsed.scene;
        const direct = rootScene?.children?.find((c: THREE.Object3D) => c.name === key);
        const found = direct ?? rootScene?.getObjectByName?.(key) ?? null;
        if (!found) {
          reports.set(key, { key, status: 'missing', meshCount: 0, armPivotsResolved: false, originNormalized: false, detail: `Key ${key} not found in packed all_models.glb.` });
          return null;
        }
        scene = cloneModelInstance(found) as THREE.Object3D;
       const packedClips = parsed.animations ?? [];
       if (found) {
         const names = new Set<string>();
         scene.traverse((o) => { if (o.name) names.add(o.name); });
         const filtered = packedClips.filter((clip) =>
           clip.tracks.some((t) => names.has(String(t.name).split('.')[0])),
         );
         clips = filtered.length > 0 ? filtered : packedClips;
       } else {
         clips = packedClips;
       }
      }
    } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    reports.set(key, {
      key,
      status: 'invalid',
      meshCount: 0,
      armPivotsResolved: false,
      originNormalized: false,
      detail: `Parse failed: ${detail}`,
    });
    getEngineLogger().warn('GltfModelCache', 'Authored model failed to parse; using the procedural template.', { key, detail });
    return null;
  }

  if (!scene) {
    reports.set(key, {
      key,
      status: 'invalid',
      meshCount: 0,
      armPivotsResolved: false,
      originNormalized: false,
      detail: 'File parsed but contained no scene.',
    });
    return null;
  }

  // Own the graph before anything can be shared: clone materials per key so no
  // instance can mutate a buffer another instance draws from.
  scene.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    object.castShadow = true;
    object.receiveShadow = true;
    if (Array.isArray(object.material)) {
      object.material = object.material.map((material) => material.clone());
    } else if (object.material) {
      object.material = object.material.clone();
    }
  });

  ensureGeometryBounds(scene);
  const { model, normalized, bounds } = normalizeToBottomCenter(scene);
  const armPivotsResolved = resolveArmPivots(model);
  const meshCount = countMeshes(model);

  const report: GltfModelReport = {
    key,
    status: 'loaded',
    meshCount,
    armPivotsResolved,
    originNormalized: normalized,
    detail: armPivotsResolved
      ? undefined
      : 'No arm pivot nodes found — the model will render but procedural arm animation will be a no-op.',
  };
  reports.set(key, report);
  // Only ENEMY/rigged keys need arm pivots; a static prop (barrel, beam) never
  // has them, so warning for every authored prop is pure console spam.
  const isEnemyKey = key.startsWith('enemy') || key.startsWith('model_enemy');
  if (isEnemyKey && !armPivotsResolved && !warnedModels.has(key)) {
    warnedModels.add(key);
    getEngineLogger().warn('GltfModelCache', 'Authored model exposes no shoulder pivots.', {
      key,
      hint: 'Name the nodes LeftArm/RightArm (or L_Shoulder/R_Shoulder) before exporting.',
    });
  }

  return { prototype: model, meshCount, armPivotsResolved, originNormalized: normalized, bounds, clips };
}

/**
 * Loads a model if authored, returning null when the procedural fallback should
 * be used.
 *
 * Concurrent callers share one request via `pending`; without that, a level with
 * forty braziers of the same authored key would fire forty fetches.
 */
export function loadGltfModel(key: string): Promise<CacheEntry | null> {
  const cached = cache.get(key);
  if (cached) return Promise.resolve(cached);

  const inFlight = pending.get(key);
  if (inFlight) return inFlight;

  const promise = buildPrototype(key)
    .then((entry) => {
      pending.delete(key);
      if (entry) cache.set(key, entry);
      return entry;
    })
    .catch((error: unknown) => {
      pending.delete(key);
      reports.set(key, {
        key,
        status: 'failed',
        meshCount: 0,
        armPivotsResolved: false,
        originNormalized: false,
        detail: error instanceof Error ? error.message : String(error),
      });
      return null;
    });

  pending.set(key, promise);
  return promise;
}

/** True once a `.glb` for this key has loaded and is ready to instantiate. */
export function hasLoadedGltfModel(key: string): boolean {
  return cache.has(key);
}

/** Cached normalised bounds for a loaded key (bottom-center origin frame). */
export function getGltfModelBounds(key: string): GltfModelBounds | null {
  return cache.get(key)?.bounds ?? null;
}

/**
 * THE ONE RULE for "does this body draw an authored `.glb`?".
 *
 * Two decisions hang off the answer, and they must agree:
 *
 *  1. `EntityRenderer.applyMaterialSettings` must not repaint the artist's
 *     materials with the prefab's swatch (a `.glb` carries 1–6 authored
 *     materials; stamping one colour collapses them all).
 *  2. `InspectorPanel` must not OFFER that swatch, because a control that
 *     visibly changes nothing is worse than no control.
 *
 * Written out at both call sites it would be a second owner of one mapping —
 * the shape that put a detailed model in singleplayer and a box rig online. A
 * key that RESOLVES is not the same question as a key that is PRESENT: a
 * declared-but-unbuilt key falls back to a procedural template, which is
 * generated geometry whose colour is ours to set.
 */
export function isAuthoredModelBody(key: string | null | undefined): boolean {
  return typeof key === 'string' && key.length > 0 && cache.has(key);
}

/**
 * Synchronously builds an instance from a loaded authored model.
 *
 * Returns null when nothing is loaded yet — callers MUST then fall back to
 * `createProceduralInstance`. This is synchronous on purpose: the render path
 * runs inside a `switch` that has no await, and blocking it on a fetch would
 * stall the first frame of a level. The correct pattern for a caller that knows
 * a model may be authored is:
 *
 *   if (!hasLoadedGltfModel(key)) void loadGltfModel(key);
 *   const object = createGltfInstance(key) ?? createProceduralInstance(key);
 */
export function createGltfInstance(key: string): THREE.Object3D | null {
  const entry = cache.get(key);
  if (!entry) return null;
  return instantiate(entry, key);
}

/**
 * The one call most callers want.
 *
 * Prefers the authored model, falls back to the procedural template, and kicks
 * off a background load so the NEXT instance gets the real thing.
 *
 * A key whose load already TERMINATED without a model is not re-fetched. The
 * guard used to be `!cache.has(key)`, which is only true while a load is
 * outstanding: `cache` holds successes, so a 404 or a parse failure left it empty
 * and the next caller paid for the whole round trip again — one request per
 * caller, forever. That was invisible while the one real caller spawned a single
 * entity at a time; the frontier pack spawns a few hundred mobs across a few
 * dozen keys and would have fired a few hundred 404s on every pack rebuild, each
 * one logging a network error.
 */
export function createBestAvailableInstance(key: string): THREE.Object3D | null {
  const authored = createGltfInstance(key);
  if (authored) return authored;

  // Only pay for a fetch if a procedural template exists to stand in — a key
  // with neither is already reported by AssetIntegrityValidator. And only pay
  // once: `reports` already records the terminal outcome of the last attempt.
  const report = reports.get(key);
  // Only pay for a fetch if a procedural template exists to stand in — a key
  // with neither is already reported by AssetIntegrityValidator. And only pay
  // once: `reports` records the terminal outcome. (Re-fetching EVICTED keys
  // here caused a per-frame clone storm in the hover preview — LRU < card
  // count — so an evicted key falls back to procedural until its report ages
  // out, exactly as before.)
  if (!cache.has(key) && report === undefined) void loadGltfModel(key);
  return createProceduralInstance(key);
}

/**
 * A NON-EVICTING cache of prototypes for PREVIEWS (spawn-library cards, hover,
 * model browser, inspector). The world cache is an LRU 32; a card that rendered
 * a model could be evicted, and the hover then re-resolved to a 404. Previews
 * hold their prototype here so a loaded card never flips to 404.
 */
const previewModelCache = new Map<string, CacheEntry>();

export type ModelResolution =
  | { state: 'loaded'; object: THREE.Object3D }
  | { state: 'loading' }
  | { state: 'missing' };

/**
 * THE one rule for "which body is this key" — used by the card, the hover, the
 * inspector, the model browser and the world. Three states, no 404 flicker:
 *  - loaded   — a prototype (authored or procedural) exists.
 *  - loading  — a load is in flight (or about to start); re-render on settle.
 *  - missing  — no `.glb` AND no procedural template (terminal; a "missing"
 *               glyph, not a red 404 or a buggy stand-in).
 */
export function resolveModel(key: string): ModelResolution {
  const entry = cache.get(key);
  if (entry) {
    const object = instantiate(entry, key);
    if (object) return { state: 'loaded', object };
  }
  if (pending.has(key)) return { state: 'loading' };
  // A procedural template is a real body — "loaded", not "missing".
  const procedural = createProceduralInstance(key);
  if (procedural) return { state: 'loaded', object: procedural };
  const report = reports.get(key);
  if (report?.status === 'missing' || report?.status === 'invalid' || report?.status === 'failed') {
    return { state: 'missing' };
  }
  void loadGltfModel(key);
  return { state: 'loading' };
}

/**
 * The preview object for a key, from the NON-EVICTING preview cache. Returns a
 * clone (marked `sharedAssetInstance`, so the preview's dispose skips it) or
 * null while loading. Never 404s a model that was once loaded.
 */
export function getPreviewModel(key: string): THREE.Object3D | null {
  const entry = previewModelCache.get(key) ?? cache.get(key);
  if (entry) {
    previewModelCache.set(key, entry);
    return instantiate(entry, key);
  }
  const report = reports.get(key);
  if (report?.status === 'missing' || report?.status === 'invalid' || report?.status === 'failed') {
    return createProceduralInstance(key);
  }
  const procedural = createProceduralInstance(key);
  if (procedural) return procedural;
  if (!pending.has(key)) void loadGltfModel(key);
  return null;
}

export function getGltfModelReport(key: string): GltfModelReport | null {
  return reports.get(key) ?? null;
}

/**
 * THE AUTHORED CLIPS OF AN OBJECT — the one question, asked in one place.
 *
 * Two layers can hold an authored model, and the answer is looked for in both:
 *
 *   1. The `.glb` override layer — this cache. The instance is in
 *      `instanceClips` because this cache created it, so the answer is exact:
 *      these clips belong to THIS hierarchy.
 *   2. The registered-GLTF layer — `AssetLoader`. An instance cloned from a
 *      GLTF the loader holds. `AssetRegistry.cloneWithMarkers` stamps the
 *      asset key on the instance, so the registry can be asked for it.
 *
 * A procedural model answers EMPTY, and that is the normal answer: every
 * model in this repository is procedurally built and has no clips at all. The
 * caller treats an empty answer as "leave this entity alone", which is what
 * keeps the procedural rendering the default.
 */
export function getAuthoredAnimationClips(object: THREE.Object3D): readonly THREE.AnimationClip[] {
   const owned = instanceClips.get(object);
   if (owned && owned.length > 0) return owned;

  const key = object.userData?.assetRegistryKey;
  if (typeof key !== 'string' || key.length === 0) return [];

  // Runtime-registered authored clips (from the animation suite) keyed by
  // model key. A model key can have authored clips without a .glb file, so
  // this is consulted independently of the GLTF cache.
  const registered = getClipsForKey(key);
  if (registered.length > 0) return registered;

  const gltfRegistered = AssetLoader.get<{ animations?: THREE.AnimationClip[] }>(key);
  return gltfRegistered?.animations ?? [];
}

export function listGltfModelReports(): GltfModelReport[] {
  return [...reports.values()];
}

/** True when any authored model is currently cached — used by diagnostics. */
export function listLoadedGltfModelKeys(): string[] {
  return [...cache.keys()];
}

/**
 * Disposes the GPU resources one cached entry owns: geometry,
 * and every material together with its textures.
 *
 * Shared by teardown (`clearGltfModelCache`) and eviction:
 * eviction is the same operation at a smaller scale — the
 * entry leaves the map and its buffers leave the GPU.
 *
 * Instances already handed out are clones that SHARE these
 * buffers, so a renderer still holding one will re-upload from
 * the surviving JS-side attributes on its next draw — the same
 * contract `clearGltfModelCache` documents. Callers that want
 * no re-upload must clear their meshes first.
 */
function disposeEntry(entry: CacheEntry): void {
  entry.prototype.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    object.geometry?.dispose();
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      // Textures are cloned per key alongside the material; walk the maps so
      // a texture-heavy GLB does not keep its bitmaps resident.
      for (const value of Object.values(material as unknown as Record<string, unknown>)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      material.dispose();
    }
  });
}

/**
 * Releases every cached model.
 *
 * Required before a GPU-context reset and at teardown. Does not touch
 * instances already handed out — those are clones sharing the buffers, so a
 * renderer that still holds one will draw from a disposed geometry. Callers
 * must clear their meshes first (which is what `EntityRenderer.destroy` does).
 */
export function clearGltfModelCache(): void {
  for (const entry of cache.values()) {
    disposeEntry(entry);
  }
  cache.clear();
  pending.clear();
  reports.clear();
  // The fetched packed bytes (and in-flight fetch) are memoized; drop them so a
  // re-fetch (HMR) and test isolation both re-fetch cleanly.
  packedBytes = null;
  packedFetchPromise = null;
  // Preview prototypes are (mostly) shared with the world cache above; drop the
  // references. A preview-only entry is a minor teardown leak, not a live one.
  previewModelCache.clear();
  warnedModels.clear();
}

/**
 * The cache's own numbers — the leak, made observable.
 *
 * `cachedModels` approaching `MAX_CACHED_MODELS` with a climbing
 * `modelEvictions` is the authored-content churn this bound exists
 * to cap; `reports` approaching `MAX_MODEL_REPORTS` is a level
 * touching more distinct keys than the report history holds.
 */
export function getGltfModelCacheStats(): {
  cachedModels: number;
  pendingLoads: number;
  reports: number;
  modelEvictions: number;
} {
  return {
    cachedModels: cache.size,
    pendingLoads: pending.size,
    reports: reports.size,
    modelEvictions: cache.evictions,
  };
}