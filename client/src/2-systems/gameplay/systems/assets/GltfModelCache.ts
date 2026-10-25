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
import { createInstance as createProceduralInstance } from './AssetRegistry';
import { withContentHashBust } from './AssetCache';
import * as AssetLoader from './AssetLoader';
import {
  getClipsForKey,
} from '../animation/AnimationClipRegistry';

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

interface CacheEntry {
  /** Origin-normalised template. Never handed out directly — always cloned. */
  readonly prototype: THREE.Object3D;
  readonly meshCount: number;
  readonly armPivotsResolved: boolean;
  readonly originNormalized: boolean;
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
function getLoader(): Promise<GlbParser> {
  if (!loaderPromise) {
    loaderPromise = import('three/examples/jsm/loaders/GLTFLoader.js')
      .then(({ GLTFLoader }) => new GLTFLoader() as unknown as GlbParser)
      .catch((error: unknown) => {
        // Clear the memo so a later attempt can retry: a transient chunk-load
        // failure should not permanently disable the authored-model path.
        loaderPromise = null;
        throw error;
      });
  }
  return loaderPromise;
}

/**
 * Fetches a model file and returns its bytes, or null if it is not there.
 *
 * The content-type check is the whole point of this function. See the file
 * header for why `res.ok` is not sufficient under `historyApiFallback`.
 *
 * ── WHY THE HASH IS READ FROM A MAP AND NOT AWAITED INLINE ───────────────────
 *
 * `createBestAvailableInstance` promises its callers that the load starts NOW:
 * the request goes out in the same tick, so the NEXT instance of the key gets
 * the authored model rather than the procedural one. A hash read is async, and
 * awaiting it before the `fetch()` call defers the request by a microtask —
 * which is enough to break that promise, and enough to break the test that
 * pins it (`GltfModelCache.fallbackChain.test.ts`).
 *
 * So the hash is kept in a SYNCHRONOUS map, written from the bytes of the
 * last successful fetch, and the request is issued with whatever the map
 * holds. The persisted manifest is still read (asynchronously, it never
 * blocks) so a hash from an earlier session is used once it has landed.
 *
 * The read and the write both go through the shared content-addressed cache,
 * so there is one manifest and one hash per URL. The hash is written under
 * the BASE url (without the query): the manifest is keyed by URL, and storing
 * the hash under the busted URL would write it to a key the next lookup
 * never reads — which is the same never-invalidating bug wearing a different
 * hat.
 */
async function fetchModelBytes(key: string): Promise<ArrayBuffer | null> {
  const modelUrl = `${MODEL_URL_PREFIX}${key}.glb`;
  seedContentHash(modelUrl);
  const url = withContentHashBust(modelUrl, lastKnownHashes.get(modelUrl) ?? null);
  let response: Response;
  try {
    response = await fetch(url, { cache: 'no-cache' });
  } catch (error: unknown) {
    console.warn('[GltfModelCache] Network failure fetching authored model', {
      key,
      url,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }

  if (!response.ok) return null;

  // `historyApiFallback` hands back index.html with a 200 for unknown paths, so
  // this is the check that distinguishes "not authored" from "authored".
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('text/html')) {
    return null;
  }

  try {
    const bytes = await response.arrayBuffer();
    // Remember what this URL now holds, so the NEXT request for it carries a
    // bust that changes when the file changes.
    await rememberContentHash(modelUrl, bytes);
    return bytes;
  } catch (error: unknown) {
    console.warn('[GltfModelCache] Could not read authored model body', {
      key,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * The content hash of the bytes last fetched for a URL, in this session.
 *
 * Synchronous on purpose — see the header of `fetchModelBytes`. It is a cache
 * of the manifest, not a second source of truth: the manifest is written on
 * every successful fetch, and this map is refreshed from it.
 */
const lastKnownHashes = new Map<string, string>();

/**
 * Refreshes the session's hash map from the persisted manifest.
 *
 * Fire-and-forget: the request must not wait for it. A hash that lands after
 * the request went out is used by the NEXT one, and the request itself is
 * already revalidated by the server (`cache: 'no-cache'`).
 */
function seedContentHash(url: string): void {
  if (lastKnownHashes.has(url)) return;
  void AssetLoader.getLastKnownContentHash(url)
    .then((hash) => {
      if (hash) lastKnownHashes.set(url, hash);
    })
    .catch((error: unknown) => {
      console.warn('[GltfModelCache] Could not read the content hash', {
        url,
        error: error instanceof Error ? error.message : String(error),
      });
    });
}

/**
 * Records the content hash of the bytes just fetched.
 *
 * A failure here costs the NEXT request its cache-bust, not this one: the
 * bytes are already in hand and the model is still loadable. The failure is
 * warned about, because a store that is always throwing is a store nobody is
 * maintaining.
 */
async function rememberContentHash(url: string, bytes: ArrayBuffer): Promise<void> {
  try {
    lastKnownHashes.set(url, await AssetLoader.setContentHash(url, bytes));
  } catch (error: unknown) {
    console.warn('[GltfModelCache] Could not record the content hash', {
      url,
      error: error instanceof Error ? error.message : String(error),
    });
  }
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
function normalizeToFeet(source: THREE.Object3D): { model: THREE.Object3D; normalized: boolean } {
  const bounds = new THREE.Box3().setFromObject(source);
  if (bounds.isEmpty()) return { model: source, normalized: false };

  const minY = bounds.min.y;
  // Sub-millimetre tolerance: float32 vertex data and exporters both produce
  // tiny non-zero values for a model authored exactly on the ground plane, and
  // re-wrapping those would add a pointless node to every instance.
  if (Math.abs(minY) < 1e-4) return { model: source, normalized: false };

  const wrapper = new THREE.Group();
  wrapper.name = `${source.name || 'model'}_feet`;
  wrapper.position.y = -minY;
  wrapper.add(source);
  return { model: wrapper, normalized: true };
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
  const instance = entry.prototype.clone(true);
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
  const bytes = await fetchModelBytes(key);
  if (!bytes) {
    reports.set(key, {
      key,
      status: 'missing',
      meshCount: 0,
      armPivotsResolved: false,
      originNormalized: false,
      detail: `No authored model at ${MODEL_URL_PREFIX}${key}.glb — using the procedural template.`,
    });
    return null;
  }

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
      const parsed = await parseAsync.call(parser, bytes, `${MODEL_URL_PREFIX}${key}.glb`);
      scene = parsed.scene;
      clips = parsed.animations ?? [];
    } else {
      // `parseAsync` exists on GLTFLoader in every Three.js version this project
      // supports, but a loader without it must not silently produce nothing.
      const parsed = await new Promise<{ scene: THREE.Object3D; animations?: THREE.AnimationClip[] }>(
        (resolve, reject) => {
          parser.parse(
            bytes,
            `${MODEL_URL_PREFIX}${key}.glb`,
            (gltf) => resolve({ scene: gltf.scene, animations: gltf.animations }),
            reject,
          );
        },
      );
      scene = parsed.scene;
      clips = parsed.animations ?? [];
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
    console.warn('[GltfModelCache] Authored model failed to parse; using the procedural template.', { key, detail });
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

  const { model, normalized } = normalizeToFeet(scene);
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
  if (!armPivotsResolved) {
    console.warn('[GltfModelCache] Authored model exposes no shoulder pivots.', {
      key,
      hint: 'Name the nodes LeftArm/RightArm (or L_Shoulder/R_Shoulder) before exporting.',
    });
  }

  return { prototype: model, meshCount, armPivotsResolved, originNormalized: normalized, clips };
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
  if (!cache.has(key) && report === undefined) void loadGltfModel(key);
  return createProceduralInstance(key);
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
  if (owned) return owned;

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