/**
 * AssetLoader
 * Central registry for all game assets: GLTF models, textures, and manually
 * registered Object3D / BufferGeometry instances.
 *
 * Usage:
 *   import * as AssetLoader from './systems/AssetLoader';
 *
 *   const gltf  = await AssetLoader.loadGLTF('enemy', 'assets/enemy.glb');
 *   const tex   = await AssetLoader.loadTexture('wall', 'assets/wall.png');
 *   const mesh  = AssetLoader.get<THREE.Group>('enemy')?.scene;   // typed retrieval
 *   AssetLoader.dispose('enemy');                                  // cleanup
 *
 * THE NETWORK IS NOT THIS MODULE'S BUSINESS ANY MORE
 * -------------------------------------------------
 * The bytes come from `AssetFetchBudget`, which owns the concurrency cap, the
 * per-request timeout, the `AbortController`, the bounded retry and the
 * content-addressed cache. This module owns the DECODE and the REGISTRY, and
 * nothing else. The split matters because a loader that fetches its own
 * bytes cannot be given a budget: it would have to be re-implemented per
 * asset kind, and the second one would not get the budget.
 *
 * ONE FAILURE POLICY
 * ------------------
 * `loadGLTF` used to swallow a failure into a primitive placeholder that was
 * cached forever and never retried; `loadTexture` used to rethrow. Both are
 * gone. Both loaders now:
 *
 *   1. record the failure in the shared `assetLoadReport`,
 *   2. RESOLVE with a degraded value the renderer can draw,
 *   3. never throw at their API.
 *
 * The rule lives in `AssetLoadReport.loadWithUnifiedFailurePolicy` and is
 * called by both, so the two cannot drift apart again. The old "a correct
 * answer to a question nobody asked" — a log line nobody reads and a
 * placeholder nobody can retry — is what the report replaces.
 */

import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { AssetFetchBudget } from '@engine/2-systems/gameplay/systems/assets/AssetFetchBudget';
import { IndexedDbAssetCache } from '@engine/2-systems/gameplay/systems/assets/IndexedDbAssetCache';
import {
  assetLoadReport,
  loadWithUnifiedFailurePolicy,
  type AssetLoadKind,
  type AssetLoadReport as AssetLoadReportType,
} from '@engine/2-systems/gameplay/systems/assets/AssetLoadReport';
import type { AssetCache, AssetCacheManifest } from '@engine/2-systems/gameplay/systems/assets/AssetCache';
import { contentHash } from '@engine/2-systems/gameplay/systems/assets/AssetCache';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

// ─── Types ────────────────────────────────────────────────────────────────────

export type { GLTF };

type AssetEntry =
  | { kind: 'gltf';    data: GLTF }
  | { kind: 'texture'; data: THREE.Texture }
  | { kind: 'object3d'; data: THREE.Object3D };

export type AssetKind = AssetEntry['kind'];

export interface AssetInfo {
  name: string;
  kind: AssetKind;
}

// ─── Internal state ───────────────────────────────────────────────────────────

const _registry = new Map<string, AssetEntry>();
const _pending   = new Map<string, Promise<unknown>>();
const _readyListeners = new Map<string, Array<() => void>>();

const _textureLoader = new THREE.TextureLoader();
let _baseUrl = '';
let _gltfLoaderPromise: Promise<{
  load: (
    url: string,
    onLoad: (gltf: GLTF) => void,
    onProgress?: (event: ProgressEvent<EventTarget>) => void,
    onError?: (event: unknown) => void,
  ) => void;
  parse: (
    data: ArrayBuffer,
    path: string,
    onLoad: (gltf: GLTF) => void,
    onError?: (event: unknown) => void,
  ) => void;
  setPath: (base: string) => unknown;
}> | null = null;

/**
 * The network budget the loader fetches through.
 *
 * A module-level singleton, like the registry beside it: there is ONE
 * concurrency cap for the client, not one per asset kind. `setFetchBudget`
 * exists so a test (or a host that wants its own cache) can replace it.
 */
let _fetchBudget: AssetFetchBudget | null = null;

function resolveFetchBudget(): AssetFetchBudget {
  if (!_fetchBudget) {
    const cache: AssetCache & AssetCacheManifest = new IndexedDbAssetCache();
    _fetchBudget = new AssetFetchBudget({ cache });
  }
  return _fetchBudget;
}

/** Replace the budget the loader fetches through. Pass `null` to restore. */
export function setFetchBudget(budget: AssetFetchBudget | null): void {
  _fetchBudget = budget;
}

/** The budget the loader fetches through. */
export function getFetchBudget(): AssetFetchBudget {
  return resolveFetchBudget();
}

/** The shared failure report. One owner, so the loader and the manager agree. */
export function getLoadReport(): AssetLoadReportType {
  return assetLoadReport;
}

function describeLoaderError(event: unknown): string {
  if (event instanceof Error) return event.message;
  if (typeof event === 'object' && event !== null && 'message' in event) {
    const message = (event as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return String(event);
}

function isTextureAsset(value: unknown): value is THREE.Texture {
  return typeof value === 'object' && value !== null && 'isTexture' in value;
}

function isObject3DAsset(value: unknown): value is THREE.Object3D {
  return typeof value === 'object' && value !== null && 'isObject3D' in value;
}

function notifyAssetReady(name: string): void {
  const listeners = _readyListeners.get(name);
  if (!listeners) return;
  _readyListeners.delete(name);
  for (const callback of listeners) {
    try {
      callback();
    } catch (error) {
      getEngineLogger().error('AssetLoader', `onReady callback failed for '${name}'`, error);
    }
  }
}

async function getGLTFLoader(): Promise<{
  load: (
    url: string,
    onLoad: (gltf: GLTF) => void,
    onProgress?: (event: ProgressEvent<EventTarget>) => void,
    onError?: (event: unknown) => void,
  ) => void;
  parse: (
    data: ArrayBuffer,
    path: string,
    onLoad: (gltf: GLTF) => void,
    onError?: (event: unknown) => void,
  ) => void;
  setPath: (base: string) => unknown;
}> {
  if (!_gltfLoaderPromise) {
    // MeshoptDecoder wired for parity with GltfModelCache.getLoader: the
    // packed authored models ship meshopt-compressed, and a compressed file
    // reaching an unwired loader fails parse outright. One decoder decision,
    // both loaders (legacy-core audit M4).
    _gltfLoaderPromise = Promise.all([
      import('three/examples/jsm/loaders/GLTFLoader.js'),
      import('three/examples/jsm/libs/meshopt_decoder.module.js'),
    ]).then(([{ GLTFLoader }, { MeshoptDecoder }]) => {
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      if (_baseUrl) {
        loader.setPath(_baseUrl);
      }
      return loader;
    });
  }

  return _gltfLoaderPromise;
}

function getFallbackLightColor(prefabId: string): number {
  const value = prefabId.toLowerCase();
  if (value.includes('violet') || value.includes('occult')) return 0x8800ff;
  if (value.includes('green') || value.includes('toxic') || value.includes('venom')) return 0x22ff55;
  if (value.includes('blood') || value.includes('crimson') || value.includes('fire')) return 0xff2200;
  if (value.includes('ember') || value.includes('ash')) return 0xff8844;
  return 0xffdd55;
}

function createProceduralPlaceholder(modelAsset: string, prefabId?: string): THREE.Group {
  const placeholder = new THREE.Group();
  placeholder.name = prefabId || modelAsset;
  placeholder.userData.assetLoadFallback = true;
  placeholder.userData.missingAsset = true;
  placeholder.userData.assetKey = modelAsset;
  placeholder.userData.prefabId = prefabId ?? modelAsset;

  const id = (prefabId ?? modelAsset).toLowerCase();
  if (id.startsWith('enemy_') || modelAsset.toLowerCase().startsWith('enemy_')) {
    const geometry = new THREE.ConeGeometry(0.5, 1.5, 4);
    const material = new THREE.MeshBasicMaterial({ color: 0xff3333, wireframe: true });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.rotation.x = Math.PI;
    mesh.position.y = 0.75;
    placeholder.add(mesh);
    return placeholder;
  }

  if (id.startsWith('prop_altar_') || id.startsWith('prop_chest_') || modelAsset.toLowerCase().includes('altar') || modelAsset.toLowerCase().includes('chest')) {
    const material = new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.9 });
    const slab = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.8, 1.5), material);
    placeholder.add(slab);
    return placeholder;
  }

  if (
    id.includes('jungle_palm')
    || id.includes('plant_')
    || id.includes('tree_')
    || id.includes('flora')
    || id.includes('mushroom')
    || id.includes('vine')
    || modelAsset.toLowerCase().includes('jungle_palm')
    || modelAsset.toLowerCase().includes('plant_')
    || modelAsset.toLowerCase().includes('tree_')
    || modelAsset.toLowerCase().includes('flora')
    || modelAsset.toLowerCase().includes('mushroom')
    || modelAsset.toLowerCase().includes('vine')
  ) {
    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.16, 1.8, 8),
      new THREE.MeshStandardMaterial({ color: 0x5f3a11, roughness: 0.9 }),
    );
    stem.position.y = 0.9;
    placeholder.add(stem);

    const leaves = new THREE.Mesh(
      new THREE.SphereGeometry(0.9, 12, 10),
      new THREE.MeshStandardMaterial({ color: 0x1c6f2f, roughness: 0.7 }),
    );
    leaves.position.y = 2.0;
    placeholder.add(leaves);
    return placeholder;
  }

  if (id.startsWith('fx_light_') || id.startsWith('fx_torch_') || id.includes('torch') || id.startsWith('fx_')) {
    const color = getFallbackLightColor(id);
    const material = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.2, roughness: 0.5, metalness: 0.0 });
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 10), material);
    orb.position.y = 0.25;
    placeholder.add(orb);
    return placeholder;
  }

  const defaultMaterial = new THREE.MeshStandardMaterial({ color: 0x444444, roughness: 0.95 });
  const defaultBox = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.0, 1.0), defaultMaterial);
  placeholder.add(defaultBox);
  return placeholder;
}

function createPlaceholderGLTF(modelAsset: string, prefabId?: string): GLTF {
  const scene = createProceduralPlaceholder(modelAsset, prefabId);
  return {
    scene,
    scenes: [scene],
    animations: [],
    parser: null as any,
    cameras: [],
    asset: { version: '2.0' },
    userData: {},
  } as GLTF;
}

/**
 * The degraded texture a failed `loadTexture` resolves with.
 *
 * Magenta at 1×1: unmistakable at a glance (a missing texture should never be
 * mistaken for a dark one) and free (1×1 is not a texture anybody will
 * mistake for art). It is marked `missingAsset` so the renderer and the
 * diagnostics can tell it apart from a texture that really is magenta.
 */
export function createMissingTexture(): THREE.Texture {
  const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : null;
  if (!canvas) {
    const texture = new THREE.Texture();
    texture.userData.missingAsset = true;
    return texture;
  }
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext('2d');
  if (context) {
    context.fillStyle = '#ff00ff';
    context.fillRect(0, 0, 1, 1);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.userData.missingAsset = true;
  texture.needsUpdate = true;
  return texture;
}

// ─── GLTF ─────────────────────────────────────────────────────────────────────

/**
 * Load (and cache) a GLTF/GLB file.
 *
 * @param name  Registry key. If `url` is omitted, `name` is also used as URL.
 * @param url   Optional explicit URL to fetch from.
 */
export async function loadGLTF(name: string, url?: string, prefabId?: string): Promise<GLTF> {
  const cached = _registry.get(name);
  if (cached) {
    if (cached.kind !== 'gltf') {
      throw new Error(`[AssetLoader] '${name}' is already registered as '${cached.kind}', not 'gltf'.`);
    }
    return cached.data;
  }

  if (_pending.has(name)) return _pending.get(name) as Promise<GLTF>;

  const src = url ?? name;
  const requestUrl = resolveUrl(src);
  let fetchedBytes = 0;
  const promise = loadWithUnifiedFailurePolicy<GLTF>({
    key: name,
    url: requestUrl,
    kind: 'model',
    report: assetLoadReport,
    bytesOf: () => fetchedBytes,
    load: async () => {
      const knownHash = await readManifestHash(requestUrl);
      const result = await resolveFetchBudget().fetchBytes(requestUrl, { knownContentHash: knownHash });
      fetchedBytes = result.bytes.byteLength;
      await writeManifestHash(requestUrl, result.contentHash, result.bytes.byteLength);
      return await parseGLTFBuffer(name, result.bytes, requestUrl);
    },
    fallback: (failure) => {
      getEngineLogger().warn('AssetLoader', `GLB load failed for '${name}' (${requestUrl}) — ${failure.reason}. Caching primitive fallback; the failure is recorded and the player is told.`, );
      const fallback = createPlaceholderGLTF(src, prefabId ?? name);
      _registry.set(name, { kind: 'gltf', data: fallback });
      notifyAssetReady(name);
      return fallback;
    },
  }).then((outcome) => {
    _pending.delete(name);
    if (outcome.failed) return outcome.value;
    _registry.set(name, { kind: 'gltf', data: outcome.value });
    notifyAssetReady(name);
    return outcome.value;
  });

  _pending.set(name, promise);
  return promise;
}

/**
 * Decode a GLTF from bytes the caller already has.
 *
 * Used by the resource manager, which fetches through the budget itself so
 * the bytes can be content-addressed on the way in. Throws on a decode
 * failure — the caller decides what a failure means, and for the registry
 * that decision has already been made by the unified policy.
 */
export async function parseGLTFBuffer(name: string, bytes: ArrayBuffer, url: string): Promise<GLTF> {
  const loader = await getGLTFLoader();
  return await new Promise<GLTF>((resolve, reject) => {
    loader.parse(
      bytes,
      directoryOf(url),
      resolve,
      (event) => reject(new Error(`[AssetLoader] Failed to parse GLTF '${url}': ${describeLoaderError(event)}`)),
    );
  });
}

// ─── Texture ──────────────────────────────────────────────────────────────────

/**
 * Load (and cache) a texture.
 * Applies `NearestFilter` by default for PS1-style pixelated look.
 *
 * @param name  Registry key. If `url` is omitted, `name` is also used as URL.
 * @param url   Optional explicit URL to fetch from.
 * @param nearestFilter  Use NearestFilter (default true for PS1 look).
 */
export async function loadTexture(
  name: string,
  url?: string,
  nearestFilter: boolean = true,
): Promise<THREE.Texture> {
  const cached = _registry.get(name);
  if (cached) {
    if (cached.kind !== 'texture') {
      throw new Error(`[AssetLoader] '${name}' is already registered as '${cached.kind}', not 'texture'.`);
    }
    return cached.data;
  }

  if (_pending.has(name)) return _pending.get(name) as Promise<THREE.Texture>;

  const src = url ?? name;
  const requestUrl = resolveUrl(src);
  let fetchedBytes = 0;
  const promise = loadWithUnifiedFailurePolicy<THREE.Texture>({
    key: name,
    url: requestUrl,
    kind: 'texture',
    report: assetLoadReport,
    bytesOf: () => fetchedBytes,
    load: async () => {
      const knownHash = await readManifestHash(requestUrl);
      const result = await resolveFetchBudget().fetchBytes(requestUrl, { knownContentHash: knownHash });
      fetchedBytes = result.bytes.byteLength;
      await writeManifestHash(requestUrl, result.contentHash, result.bytes.byteLength);
      return await parseTextureBuffer(result.bytes, requestUrl, nearestFilter);
    },
    fallback: (failure) => {
      getEngineLogger().warn('AssetLoader', `Texture load failed for '${name}' (${requestUrl}) — ${failure.reason}. Using the missing-texture fallback; the failure is recorded and the player is told.`, );
      const fallback = createMissingTexture();
      _registry.set(name, { kind: 'texture', data: fallback });
      notifyAssetReady(name);
      return fallback;
    },
  }).then((outcome) => {
    _pending.delete(name);
    if (outcome.failed) return outcome.value;
    _registry.set(name, { kind: 'texture', data: outcome.value });
    notifyAssetReady(name);
    return outcome.value;
  });

  _pending.set(name, promise);
  return promise;
}

/**
 * Decode texture bytes into a `THREE.Texture`.
 *
 * The bytes go through a Blob and an object URL rather than being handed to
 * the image decoder directly, because that keeps Three.js's own image path —
 * `flipY`, the decode, the mipmap chain — exactly as it was when the loader
 * fetched the URL itself. Only WHERE the bytes came from changed.
 */
export async function parseTextureBuffer(
  bytes: ArrayBuffer,
  url: string,
  nearestFilter: boolean = true,
): Promise<THREE.Texture> {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error(`[AssetLoader] Cannot decode texture '${url}' without a DOM.`);
  }
  const blob = new Blob([bytes]);
  const objectUrl = URL.createObjectURL(blob);
  try {
    const texture = await new Promise<THREE.Texture>((resolve, reject) => {
      _textureLoader.load(
        objectUrl,
        resolve,
        undefined,
        (event) => reject(new Error(`[AssetLoader] Failed to decode texture '${url}': ${describeLoaderError(event)}`)),
      );
    });
    texture.colorSpace = THREE.SRGBColorSpace;
    if (nearestFilter) {
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestMipmapLinearFilter;
    }
    return texture;
  } finally {
    // The object URL is the loader's to release, and only after the decode
    // has settled: revoking it earlier aborts the image load.
    URL.revokeObjectURL(objectUrl);
  }
}

// ─── Manual registration ──────────────────────────────────────────────────────

/**
 * Register a programmatically created asset.
 * Silently skips if `name` is already registered.
 */
export function register(name: string, asset: THREE.Object3D | THREE.Texture | GLTF): void {
  if (_registry.has(name)) {
    getEngineLogger().warn('AssetLoader', `'${name}' is already in the registry — skipping register().`);
    return;
  }

  if (isTextureAsset(asset)) {
    _registry.set(name, { kind: 'texture', data: asset });
  } else if (isObject3DAsset(asset)) {
    _registry.set(name, { kind: 'object3d', data: asset });
  } else {
    // Treat as GLTF (has .scene, .animations, etc.)
    _registry.set(name, { kind: 'gltf', data: asset as GLTF });
  }
  notifyAssetReady(name);
}

// ─── Retrieval ────────────────────────────────────────────────────────────────

/**
 * Retrieve a cached asset by name with an optional type parameter.
 *
 * @example
 * const gltf = AssetLoader.get<GLTF>('enemy');
 * const tex  = AssetLoader.get<THREE.Texture>('wall');
 */
export function get<T = unknown>(name: string): T | undefined {
  const entry = _registry.get(name);
  if (!entry) return undefined;
  return entry.data as unknown as T;
}

/** Returns true if the asset is in the registry **or** currently loading. */
export function has(name: string): boolean {
  return _registry.has(name) || _pending.has(name);
}

/** Returns true only if the asset has finished loading and is in the registry. */
export function isReady(name: string): boolean {
  return _registry.has(name);
}

// ─── Disposal ─────────────────────────────────────────────────────────────────

function _disposeGLTF(gltf: GLTF): void {
  gltf.scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.geometry?.dispose();
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      // Dispose any textures stored on the material
      for (const value of Object.values(mat)) {
        if (value instanceof THREE.Texture) value.dispose();
      }
      mat.dispose();
    }
  });
}

/**
 * Dispose and remove an asset (or all assets if no name is given).
 * Frees GPU memory for textures and GLTF geometries/materials.
 */
export function dispose(name?: string): void {
  if (name !== undefined) {
    const entry = _registry.get(name);
    if (!entry) return;
    if (entry.kind === 'gltf')    _disposeGLTF(entry.data);
    if (entry.kind === 'texture') entry.data.dispose();
    // object3d — caller owns the geometry/material lifecycle
    _registry.delete(name);
    _readyListeners.delete(name);
    return;
  }
  // Dispose ALL
  _registry.forEach((_, key) => dispose(key));
}

// ─── Inspection ───────────────────────────────────────────────────────────────

/** Names of all loaded (ready) assets. */
export function getNames(): string[] {
  return Array.from(_registry.keys());
}

/** Number of loaded assets currently in the registry. */
export function getSize(): number {
  return _registry.size;
}

/** Summary of all registered assets. */
export function listAssets(): AssetInfo[] {
  const out: AssetInfo[] = [];
  _registry.forEach((entry, name) => out.push({ name, kind: entry.kind }));
  return out;
}

// ─── Loader configuration ─────────────────────────────────────────────────────

/**
 * Set a base path for all subsequent GLTF and texture loads.
 * @example AssetLoader.setBaseUrl('/assets/');
 */
export function setBaseUrl(base: string): void {
  _baseUrl = base;
  if (_gltfLoaderPromise) {
    void _gltfLoaderPromise.then((loader) => {
      loader.setPath(base);
    });
  }
  _textureLoader.setPath(base);
}

export function onReady(name: string, callback: () => void): void {
  if (isReady(name)) {
    callback();
    return;
  }

  const listeners = _readyListeners.get(name) ?? [];
  listeners.push(callback);
  _readyListeners.set(name, listeners);
}

/**
 * Preload a list of assets concurrently and resolve when all are ready.
 */
export async function preloadGLTF(entries: Array<{ name: string; url: string }>): Promise<void> {
  await Promise.all(entries.map(({ name, url }) => loadGLTF(name, url)));
}

export async function preloadTextures(entries: Array<{ name: string; url: string }>): Promise<void> {
  await Promise.all(entries.map(({ name, url }) => loadTexture(name, url)));
}

// ─── GPU cost ─────────────────────────────────────────────────────────────────

/**
 * Measure the GPU bytes an asset is holding.
 *
 * A residency budget expressed in COUNTS is a budget about bookkeeping, not
 * about memory: forty 4K textures and forty 2 KB sounds cost the same to it.
 * So the number that matters is bytes, and it is measured from the asset
 * rather than declared by it, because a declared number is a number nobody
 * updates.
 *
 * Returns `null` when the asset's cost cannot be measured — a sound buffer is
 * CPU memory and is NOT GPU memory, and reporting it as GPU bytes would
 * charge the GPU budget for memory the GPU never sees.
 */
export function measureGpuBytes(asset: unknown): number | null {
  if (!asset) return null;
  if (asset instanceof ArrayBuffer) return null;
  if (isTextureAsset(asset)) {
    return textureGpuBytes(asset as THREE.Texture);
  }
  if (isObject3DAsset(asset)) {
    return objectGpuBytes(asset as THREE.Object3D);
  }
  if (typeof asset === 'object' && asset !== null && 'scene' in (asset as Record<string, unknown>)) {
    const scene = (asset as { scene?: THREE.Object3D }).scene;
    if (scene) return objectGpuBytes(scene);
  }
  return null;
}

function textureGpuBytes(texture: THREE.Texture): number {
  const image = texture.image as { width?: number; height?: number } | undefined;
  const width = image?.width ?? 0;
  const height = image?.height ?? 0;
  if (width <= 0 || height <= 0) return 0;
  // RGBA, plus a mip chain that is a third again on top.
  const base = width * height * 4;
  return Math.round(base * 1.34);
}

function objectGpuBytes(root: THREE.Object3D): number | null {
  let total = 0;
  let meshCount = 0;
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    meshCount += 1;
    total += geometryGpuBytes(object.geometry);
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if (!material) continue;
      for (const value of Object.values(material)) {
        if (value instanceof THREE.Texture) total += textureGpuBytes(value);
      }
    }
  });
  // NO MESHES MEANS "NOT MEASURABLE", not "FREE". A resource whose cost
  // cannot be determined must not be charged zero: a zero makes the budget
  // unbounded while looking exactly like a working budget.
  if (meshCount === 0) return null;
  return total;
}

function geometryGpuBytes(geometry: THREE.BufferGeometry | undefined): number {
  if (!geometry) return 0;
  let total = 0;
  for (const attribute of Object.values(geometry.attributes)) {
    const buffer = attribute as unknown as { array?: ArrayLike<number>; count?: number; itemSize?: number };
    if (buffer.array && buffer.count && buffer.itemSize) {
      total += buffer.count * buffer.itemSize * 4;
    }
  }
  if (geometry.index) {
    total += geometry.index.count * 4;
  }
  return total;
}

// ─── Internals ────────────────────────────────────────────────────────────────

function resolveUrl(src: string): string {
  if (!_baseUrl) return src;
  if (src.startsWith(_baseUrl)) return src;
  return `${_baseUrl}${src}`;
}

function directoryOf(url: string): string {
  const index = url.lastIndexOf('/');
  return index >= 0 ? url.slice(0, index + 1) : '';
}

async function readManifestHash(url: string): Promise<string | null> {
  const cache = resolveFetchBudget().store;
  if (!cache || typeof cache.getEntry !== 'function') return null;
  const entry = await cache.getEntry(url);
  return entry?.contentHash ?? null;
}

/**
 * The content hash last seen for a URL, from the shared content-addressed
 * cache.
 *
 * This is the value a cache-bust is built from. A URL cannot say whether the
 * file behind it changed — the URL is exactly what did not change — so the
 * request has to carry the hash of what was last fetched from it.
 */
export async function getLastKnownContentHash(url: string): Promise<string | null> {
  return await readManifestHash(url);
}

/**
 * Remember the hash of the bytes that were just fetched for a URL.
 *
 * Returns the hash so the caller can use it straight away.
 */
export async function setContentHash(url: string, bytes: ArrayBuffer): Promise<string> {
  const hash = contentHash(bytes);
  await writeManifestHash(url, hash, bytes.byteLength);
  return hash;
}

async function writeManifestHash(url: string, hash: string, size: number): Promise<void> {
  const cache = resolveFetchBudget().store;
  if (!cache || typeof cache.setEntry !== 'function') return;
  await cache.setEntry({ url, contentHash: hash, size, storedAt: Date.now() });
}

export type { AssetLoadKind };
