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
  setPath: (base: string) => unknown;
}> | null = null;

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
    notifyAssetReady(name);
    return gltf;
  }).catch((err: unknown) => {
      _pending.delete(name);
      const message = err instanceof Error ? err.message : String(err);
      // Log ONCE: a 404 (or any load failure) is degraded to a primitive
      // bounding-box fallback and cached so the asset is never retried.
      // This path must stay headless-safe: it never throws and never touches
      // the renderer.
      console.warn(
        `[AssetLoader] GLB load failed for '${name}' (${src}) — ${message}. Caching primitive fallback; will not retry.`,
      );
    const fallback = createPlaceholderGLTF(src, prefabId ?? name);
    _registry.set(name, { kind: 'gltf', data: fallback });
    notifyAssetReady(name);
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
    notifyAssetReady(name);
    return tex;
  }).catch((err: unknown) => {
    _pending.delete(name);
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
