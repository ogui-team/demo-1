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
 */

import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { AssetPayloadStatus } from './AssetRegistry';
import { AssetPayloadDelivery, type AssetPayloadSource, type AssetPayloadRequestMessage } from './AssetPayloadDelivery';
import { createPlaceholderGLTF as createDeterministicPlaceholderGLTF, sha256Hash } from './DeterministicPlaceholderFactory';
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
const _payloadStatus = new Map<string, AssetPayloadStatus>();
const _payloadStatusListeners = new Map<string, Array<(status: AssetPayloadStatus) => void>>();
const _refCounts = new Map<string, number>();

const _textureLoader = new THREE.TextureLoader();
let _baseUrl = '';
let _gltfLoaderPromise: Promise<{
  load: (
    url: string,
    onLoad: (gltf: GLTF) => void,
    onProgress?: (event: ProgressEvent<EventTarget>) => void,
    onError?: (event: unknown) => void,
  ) => void;
  setPath: (base: string) => unknown;
}> | null = null;

const payloadDelivery = new AssetPayloadDelivery({
  p2pTimeoutMs: 5000,
  httpTimeoutMs: 45000,
});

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
      console.error(`[AssetLoader] onReady callback failed for '${name}'`, error);
    }
  }
}

function notifyPayloadStatusChange(name: string): void {
  const listeners = _payloadStatusListeners.get(name);
  if (!listeners) return;
  const status = getPayloadStatus(name);
  for (const callback of listeners) {
    try {
      callback(status);
    } catch (error) {
      console.error(`[AssetLoader] onPayloadStatusChange callback failed for '${name}'`, error);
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
  setPath: (base: string) => unknown;
}> {
  if (!_gltfLoaderPromise) {
    _gltfLoaderPromise = import('three/examples/jsm/loaders/GLTFLoader.js').then(({ GLTFLoader }) => {
      const loader = new GLTFLoader();
      if (_baseUrl) {
        loader.setPath(_baseUrl);
      }
      return loader;
    });
  }

  return _gltfLoaderPromise;
}

function createPlaceholderGLTF(modelAsset: string, prefabId?: string): GLTF {
  const assetId = prefabId ?? modelAsset;
  return createDeterministicPlaceholderGLTF(assetId) as unknown as GLTF;
}

function isPlaceholderGLTF(gltf: GLTF): boolean {
  return typeof gltf.scene === 'object' && gltf.scene !== null && (gltf.scene as any).userData?.placeholder === true;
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

  _payloadStatus.set(name, {
    state: 'pending-payload',
    loading: true,
    failed: false,
    placeholderActive: true,
  });
  notifyPayloadStatusChange(name);

  const src = url ?? name;
  const promise = getGLTFLoader().then((loader) => new Promise<GLTF>((resolve, reject) => {
    loader.load(
      src,
      resolve,
      undefined,
      (event) => reject(new Error(`[AssetLoader] Failed to load GLTF '${src}': ${describeLoaderError(event)}`)),
    );
  })).then((gltf) => {
    _registry.set(name, { kind: 'gltf', data: gltf });
    _pending.delete(name);
    _payloadStatus.set(name, {
      state: 'ready',
      loading: false,
      failed: false,
      placeholderActive: false,
    });
    notifyAssetReady(name);
    notifyPayloadStatusChange(name);
    return gltf;
  }).catch((err: unknown) => {
    _pending.delete(name);
    const fallback = createPlaceholderGLTF(src, prefabId ?? name);
    _registry.set(name, { kind: 'gltf', data: fallback });
    _payloadStatus.set(name, {
      state: 'failed',
      loading: false,
      failed: true,
      placeholderActive: true,
      lastError: String(err),
    });
    notifyAssetReady(name);
    notifyPayloadStatusChange(name);
    return fallback;
  });

  _pending.set(name, promise);
  return promise;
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
  const promise = new Promise<THREE.Texture>((resolve, reject) => {
    _payloadStatus.set(name, {
      state: 'pending-payload',
      loading: true,
      failed: false,
      placeholderActive: true,
    });
    notifyPayloadStatusChange(name);
    _textureLoader.load(
      src,
      resolve,
      undefined,
      (event) => reject(new Error(`[AssetLoader] Failed to load texture '${src}': ${(event as ErrorEvent).message ?? String(event)}`)),
    );
  }).then((tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    if (nearestFilter) {
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestMipmapLinearFilter;
    }
    _registry.set(name, { kind: 'texture', data: tex });
    _pending.delete(name);
    _payloadStatus.set(name, {
      state: 'ready',
      loading: false,
      failed: false,
      placeholderActive: false,
    });
    notifyAssetReady(name);
    notifyPayloadStatusChange(name);
    return tex;
  }).catch((err: unknown) => {
    _pending.delete(name);
    _payloadStatus.set(name, {
      state: 'failed',
      loading: false,
      failed: true,
      placeholderActive: true,
      lastError: String(err),
    });
    notifyPayloadStatusChange(name);
    throw err;
  });

  _pending.set(name, promise);
  return promise;
}

// ─── Manual registration ──────────────────────────────────────────────────────

/**
 * Register a programmatically created asset.
 * Silently skips if `name` is already registered.
 */
export function register(name: string, asset: THREE.Object3D | THREE.Texture | GLTF): void {
  if (_registry.has(name)) {
    console.warn(`[AssetLoader] '${name}' is already in the registry — skipping register().`);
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
  _payloadStatus.set(name, {
    state: 'ready',
    loading: false,
    failed: false,
    placeholderActive: false,
  });
  notifyAssetReady(name);
  notifyPayloadStatusChange(name);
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

export function getAsset<T = unknown>(name: string): T | undefined {
  const actual = get<T>(name);
  if (actual !== undefined) return actual;
  return createDeterministicPlaceholderGLTF(name) as unknown as T;
}

export function getPayloadStatus(name: string): AssetPayloadStatus {
  return _payloadStatus.get(name) ?? {
    state: 'not-registered',
    loading: false,
    failed: false,
    placeholderActive: true,
  };
}

export function onPayloadStatusChange(name: string, callback: (status: AssetPayloadStatus) => void): void {
  const listeners = _payloadStatusListeners.get(name) ?? [];
  listeners.push(callback);
  _payloadStatusListeners.set(name, listeners);
}

export function markPayloadPending(name: string): void {
  const current = _payloadStatus.get(name);
  if (current?.state === 'ready') return;
  _payloadStatus.set(name, {
    state: 'pending-payload',
    loading: true,
    failed: false,
    placeholderActive: true,
  });
  notifyPayloadStatusChange(name);
}

export async function registerReceivedPayload(assetId: string, payload: Blob, expectedHash: string): Promise<GLTF> {
  const actualHash = await sha256Hash(await payload.arrayBuffer());
  if (actualHash !== expectedHash) {
    _payloadStatus.set(assetId, {
      state: 'failed',
      loading: false,
      failed: true,
      placeholderActive: true,
      lastError: `Asset payload hash mismatch (expected ${expectedHash} actual ${actualHash})`,
    });
    notifyPayloadStatusChange(assetId);
    throw new Error(`Asset payload hash mismatch for '${assetId}'`);
  }

  if ((_refCounts.get(assetId) ?? 0) === 0) {
    _payloadStatus.set(assetId, {
      state: 'not-registered',
      loading: false,
      failed: false,
      placeholderActive: true,
    });
    notifyPayloadStatusChange(assetId);
    return createPlaceholderGLTF(assetId) as GLTF;
  }

  const existing = _registry.get(assetId);
  if (existing?.kind === 'gltf' && isPlaceholderGLTF(existing.data)) {
    _registry.delete(assetId);
  }

  await payloadDelivery.registerAvailablePayload(assetId, actualHash, payload);

  const objectUrl = URL.createObjectURL(payload);
  try {
    const gltf = await loadGLTF(assetId, objectUrl, assetId);
    return gltf;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function registerAssetBlob(assetId: string, hash: string, payload: Blob): Promise<GLTF> {
  return registerReceivedPayload(assetId, payload, hash);
}

export function setAssetP2PRequestSender(sender: (request: AssetPayloadRequestMessage) => void): void {
  payloadDelivery.setP2PRequestSender(sender);
}

export function registerAssetChunk(message: import('./AssetPayloadDelivery').AssetPayloadChunkMessage): void {
  payloadDelivery.registerChunk(message);
}

export function getAssetChunk(assetId: string, hash: string, chunkIndex: number): import('./AssetPayloadDelivery').AssetPayloadChunkMessage {
  return payloadDelivery.getAssetChunk(assetId, hash, chunkIndex);
}

export async function requestPayload(source: AssetPayloadSource): Promise<void> {
  markPayloadPending(source.assetId);
  const payload = await payloadDelivery.requestPayload(source);
  await registerReceivedPayload(source.assetId, payload, source.hash);
}

export function retain(assetId: string): void {
  const current = _refCounts.get(assetId) ?? 0;
  _refCounts.set(assetId, current + 1);
}

export function release(assetId: string): void {
  const current = _refCounts.get(assetId) ?? 0;
  if (current <= 1) {
    _refCounts.delete(assetId);
    disposeAsset(assetId);
    return;
  }
  _refCounts.set(assetId, current - 1);
}

function disposeAsset(assetId: string): void {
  payloadDelivery.abortTransfer(assetId);
  _pending.delete(assetId);

  const entry = _registry.get(assetId);
  if (entry) {
    if (entry.kind === 'gltf') _disposeGLTF(entry.data);
    if (entry.kind === 'texture') entry.data.dispose();
    _registry.delete(assetId);
  }

  _refCounts.delete(assetId);
  _readyListeners.delete(assetId);
  _payloadStatus.delete(assetId);
  _payloadStatusListeners.delete(assetId);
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
    disposeAsset(name);
    return;
  }
  // Dispose ALL
  Array.from(_registry.keys()).forEach((key) => dispose(key));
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

export function getAssetPayloadDelivery(): AssetPayloadDelivery {
  return payloadDelivery;
}
