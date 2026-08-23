import * as THREE from 'three';
import { gameBus } from '@engine/1-kernel/core/public-api';
import * as AssetLoader from './AssetLoader';

export interface RegisteredAssetInfo {
  key: string;
  source: 'template' | 'loader';
  variants?: number;
}

export type RuntimeAssetType = 'model' | 'texture' | 'material' | 'audio' | 'prefab' | 'world' | 'chunk';

export type AssetPayloadState = 'not-registered' | 'pending-payload' | 'ready' | 'failed';

export interface AssetPayloadStatus {
  state: AssetPayloadState;
  loading: boolean;
  failed: boolean;
  placeholderActive: boolean;
  lastError?: string;
}

export interface AssetMetadata {
  id: string;
  hash: string;
  type: RuntimeAssetType;
  format: 'gltf' | 'glb' | 'png' | 'jpg' | 'ogg' | 'wav' | 'binary';
  source: 'builtin' | 'local-import' | 'runtime' | 'object3d';
  sizeBytes: number;
  payloadUri?: string;
  originalName?: string;
  status: AssetPayloadStatus;
  metadata?: Record<string, unknown>;
}

export interface RuntimeAssetRegistration {
  id: string;
  type: RuntimeAssetType;
  path?: string;
  data?: unknown;
  loader?: () => Promise<unknown>;
  metadata?: {
    hash?: string;
    format?: AssetMetadata['format'];
    source?: AssetMetadata['source'];
    sizeBytes?: number;
    originalName?: string;
    [key: string]: unknown;
  };
}

export interface RuntimeAssetRecord {
  id: string;
  type: RuntimeAssetType;
  path: string | null;
  loaded: boolean;
  metadata: Record<string, unknown>;
}

type TemplateFactory = () => THREE.Object3D;

export interface AssetTemplateOptions {
  lods?: Array<{ distance: number; factory: TemplateFactory }>;
  drawDistance?: number;
  ps1Style?: boolean;
}

interface TemplateEntry {
  key: string;
  factory: TemplateFactory;
  template?: THREE.Object3D;
  options?: AssetTemplateOptions;
}

interface RuntimeAssetEntry {
  id: string;
  type: RuntimeAssetType;
  path: string | null;
  data?: unknown;
  loader?: () => Promise<unknown>;
  pending?: Promise<unknown>;
  metadata: Record<string, unknown>;
}

const templates = new Map<string, TemplateEntry>();
const runtimeAssets = new Map<string, RuntimeAssetEntry>();

function getDefaultAssetPath(key: string, type: RuntimeAssetType): string {
  switch (type) {
    case 'model':
      return `/assets/models/${key}`;
    case 'texture':
      return `/assets/textures/${key}`;
    case 'material':
      return `/assets/materials/${key}`;
    case 'audio':
      return `/assets/audio/${key}`;
    case 'prefab':
      return `/assets/prefabs/${key}.prefab`;
    case 'world':
      return `/assets/worlds/${key}.titanworld`;
    case 'chunk':
      return `/assets/worlds/${key}.titanchunk`;
    default:
      return `/${type}/${key}`;
  }
}

const assetMetadataRegistry = new Map<string, AssetMetadata>();

export function registerAssetMetadata(metadata: AssetMetadata): AssetMetadata {
  const existing = assetMetadataRegistry.get(metadata.id);
  if (existing && existing.hash !== metadata.hash) {
    throw new Error(`Asset metadata mismatch for '${metadata.id}': existing hash=${existing.hash} new hash=${metadata.hash}`);
  }
  assetMetadataRegistry.set(metadata.id, metadata);
  gameBus.emit('assetMetadataRegistered', { metadata });
  return metadata;
}

export function registerPendingAssetMetadata(params: Omit<AssetMetadata, 'status'>): AssetMetadata {
  return registerAssetMetadata({
    ...params,
    status: {
      state: 'pending-payload',
      loading: true,
      failed: false,
      placeholderActive: true,
    },
  });
}

export function getAssetMetadata(id: string): AssetMetadata | null {
  return assetMetadataRegistry.get(id) ?? null;
}

export function getAssetPayloadStatus(id: string): AssetPayloadStatus {
  return assetMetadataRegistry.get(id)?.status ?? {
    state: 'not-registered',
    loading: false,
    failed: false,
    placeholderActive: true,
  };
}

export function listAssetMetadata(): AssetMetadata[] {
  return Array.from(assetMetadataRegistry.values());
}

export function clearAssetMetadataRegistry(): void {
  assetMetadataRegistry.clear();
}

function ensureRuntimeAssetEntry(registration: RuntimeAssetRegistration): RuntimeAssetEntry {
  const existing = runtimeAssets.get(registration.id);
  if (existing) {
    if (existing.type !== registration.type) {
      throw new Error(`Asset '${registration.id}' is already registered as '${existing.type}'.`);
    }
    if (registration.path && existing.path && existing.path !== registration.path) {
      throw new Error(`Asset '${registration.id}' is already registered for '${existing.path}'.`);
    }
    existing.path = registration.path ?? existing.path;
    if (registration.data !== undefined) {
      existing.data = registration.data;
    }
    if (registration.loader) {
      existing.loader = registration.loader;
    }
    if (registration.metadata) {
      existing.metadata = { ...existing.metadata, ...registration.metadata };
    }
    return existing;
  }

  const created: RuntimeAssetEntry = {
    id: registration.id,
    type: registration.type,
    path: registration.path ?? getDefaultAssetPath(registration.id, registration.type),
    data: registration.data,
    loader: registration.loader,
    metadata: { ...(registration.metadata ?? {}) },
  };
  if (registration.metadata?.hash) {
    registerPendingAssetMetadata({
      id: registration.id,
      hash: registration.metadata.hash as string,
      type: registration.type,
      format: registration.metadata.format as AssetMetadata['format'] ?? 'binary',
      source: registration.metadata.source as AssetMetadata['source'] ?? 'runtime',
      sizeBytes: registration.metadata.sizeBytes ?? 0,
      originalName: registration.metadata.originalName,
      metadata: registration.metadata,
    });
  }
  runtimeAssets.set(created.id, created);
  return created;
}

function cloneWithMarkers(root: THREE.Object3D, key: string): THREE.Object3D {
  const instance = root.clone(true);
  instance.userData.assetRegistryKey = key;
  instance.userData.sharedAssetInstance = true;

  instance.traverse((obj) => {
    obj.userData.assetRegistryKey = key;
    obj.userData.sharedAssetInstance = true;
    if (obj instanceof THREE.Mesh) {
      if (Array.isArray(obj.material)) {
        obj.material = obj.material.map((material) => material.clone());
      } else {
        obj.material = obj.material.clone();
      }
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });

  return instance;
}

function isThreeObject(value: unknown): value is THREE.Object3D {
  return typeof value === 'object' && value !== null && 'isObject3D' in value;
}

function resolveTemplate(key: string): THREE.Object3D | undefined {
  const templateEntry = templates.get(key);
  if (templateEntry) {
    if (!templateEntry.template) {
      templateEntry.template = templateEntry.options?.lods?.length
        ? createLODTemplate(templateEntry)
        : templateEntry.factory();
      templateEntry.template.userData.assetRegistryKey = key;
      templateEntry.template.userData.sharedAssetTemplate = true;
      templateEntry.template.userData.drawDistance = templateEntry.options?.drawDistance ?? null;
      templateEntry.template.userData.ps1Style = templateEntry.options?.ps1Style ?? true;
    }
    return templateEntry.template;
  }

  const loaded = AssetLoader.get<any>(key);
  if (!loaded) return undefined;
  if (isThreeObject(loaded)) return loaded;
  if (typeof loaded === 'object' && loaded !== null && 'scene' in loaded && isThreeObject((loaded as any).scene)) {
    return (loaded as any).scene as THREE.Object3D;
  }
  return undefined;
}

function createLODTemplate(entry: TemplateEntry): THREE.Object3D {
  const lod = new THREE.LOD();
  lod.addLevel(entry.factory(), 0);
  for (const level of entry.options?.lods ?? []) {
    lod.addLevel(level.factory(), level.distance);
  }
  return lod;
}

export function registerModelTemplate(key: string, factory: TemplateFactory, options?: AssetTemplateOptions): void {
  if (templates.has(key) || AssetLoader.has(key)) return;
  templates.set(key, { key, factory, options });
  ensureRuntimeAssetEntry({
    id: key,
    type: 'model',
    metadata: {
      variants: 1 + (options?.lods?.length ?? 0),
      drawDistance: options?.drawDistance ?? null,
      ps1Style: options?.ps1Style ?? true,
    },
  });
}

export function registerObject3D(key: string, object: THREE.Object3D): void {
  if (templates.has(key) || AssetLoader.has(key)) return;
  AssetLoader.register(key, object);
  ensureRuntimeAssetEntry({
    id: key,
    type: 'model',
    data: object,
    metadata: {
      source: 'object3d',
    },
  });
}

export function registerAsset(registration: RuntimeAssetRegistration): RuntimeAssetRecord {
  const entry = ensureRuntimeAssetEntry(registration);
  return {
    id: entry.id,
    type: entry.type,
    path: entry.path,
    loaded: entry.data !== undefined,
    metadata: { ...entry.metadata },
  };
}

export function getAssetFromRegistry<T = unknown>(id: string): T | null {
  const entry = runtimeAssets.get(id);
  if (entry?.data !== undefined) {
    return entry.data as T;
  }
  return AssetLoader.get<T>(id) ?? null;
}

export async function loadAsset<T = unknown>(id: string): Promise<T | null> {
  const entry = runtimeAssets.get(id);
  if (entry?.data !== undefined) {
    return entry.data as T;
  }
  if (entry?.pending) {
    return entry.pending as Promise<T>;
  }

  const cached = AssetLoader.get<T>(id);
  if (cached !== undefined) {
    if (entry) {
      entry.data = cached;
    }
    return cached;
  }

  if (!entry) {
    return null;
  }

  const resolver = async (): Promise<unknown> => {
    if (entry.loader) {
      return entry.loader();
    }

    if (entry.path) {
      switch (entry.type) {
        case 'model':
          return AssetLoader.loadGLTF(id, entry.path, id);
        case 'texture':
          return AssetLoader.loadTexture(id, entry.path);
        default:
          return null;
      }
    }

    return null;
  };

  const pending = resolver().then((loaded) => {
    entry.pending = undefined;
    if (loaded !== undefined && loaded !== null) {
      entry.data = loaded;
      if (!AssetLoader.has(id)) {
        AssetLoader.register(id, loaded as any);
      }
    }
    return loaded as T;
  }).catch((error) => {
    entry.pending = undefined;
    throw error;
  });

  entry.pending = pending as Promise<unknown>;
  return pending as Promise<T>;
}

export function getAssetRecord(id: string): RuntimeAssetRecord | null {
  const entry = runtimeAssets.get(id);
  if (!entry) return null;
  return {
    id: entry.id,
    type: entry.type,
    path: entry.path,
    loaded: entry.data !== undefined,
    metadata: { ...entry.metadata },
  };
}

export function isLoaded(id: string): boolean {
  const entry = runtimeAssets.get(id);
  if (entry?.data !== undefined) {
    return true;
  }
  return AssetLoader.has(id);
}

export function listRuntimeAssets(type?: RuntimeAssetType): RuntimeAssetRecord[] {
  const assets = [...runtimeAssets.values()]
    .filter((entry) => !type || entry.type === type)
    .map((entry) => ({
      id: entry.id,
      type: entry.type,
      path: entry.path,
      loaded: entry.data !== undefined,
      metadata: { ...entry.metadata },
    }));
  assets.sort((left, right) => left.id.localeCompare(right.id));
  return assets;
}

export function clearRuntimeAssets(predicate?: (record: RuntimeAssetRecord) => boolean): void {
  for (const [id, entry] of runtimeAssets.entries()) {
    const record: RuntimeAssetRecord = {
      id: entry.id,
      type: entry.type,
      path: entry.path,
      loaded: entry.data !== undefined,
      metadata: { ...entry.metadata },
    };
    if (predicate && !predicate(record)) {
      continue;
    }
    runtimeAssets.delete(id);
  }
}

export function hasAsset(key: string): boolean {
  return templates.has(key) || AssetLoader.has(key) || runtimeAssets.has(key);
}

export function createInstance(key: string): THREE.Object3D | null {
  const template = resolveTemplate(key);
  if (template) return cloneWithMarkers(template, key);

  const runtimeEntry = runtimeAssets.get(key);
  if (runtimeEntry?.data !== undefined) {
    const data = runtimeEntry.data;
    if (isThreeObject(data)) {
      return cloneWithMarkers(data, key);
    }
    if (typeof data === 'object' && data !== null && 'scene' in data && isThreeObject((data as any).scene)) {
      return cloneWithMarkers((data as any).scene, key);
    }
  }

  if (runtimeEntry) {
    if (!runtimeEntry.pending) {
      void loadAsset(key).catch(() => {
        // Loading is best-effort; fallback behavior is handled by caller.
      });
    }

    const fallback = AssetLoader.getAsset<unknown>(key);
    if (fallback) {
      if (isThreeObject(fallback)) {
        return cloneWithMarkers(fallback, key);
      }
      if (typeof fallback === 'object' && fallback !== null && 'scene' in fallback && isThreeObject((fallback as any).scene)) {
        return cloneWithMarkers((fallback as any).scene, key);
      }
    }
  }

  return null;
}

export function getAssetOptions(key: string): AssetTemplateOptions | null {
  return templates.get(key)?.options ?? null;
}

export function listRegisteredAssets(): RegisteredAssetInfo[] {
  const result: RegisteredAssetInfo[] = [];
  for (const [key, entry] of templates.entries()) {
    result.push({ key, source: 'template', variants: 1 + (entry.options?.lods?.length ?? 0) });
  }
  for (const item of AssetLoader.listAssets()) {
    result.push({ key: item.name, source: 'loader' });
  }
  result.sort((a, b) => a.key.localeCompare(b.key));
  return result;
}

export function clearRegistry(): void {
  templates.clear();
  runtimeAssets.clear();
  assetMetadataRegistry.clear();
}

export function invalidateAsset(key: string): void {
  templates.delete(key);
  runtimeAssets.delete(key);
  assetMetadataRegistry.delete(key);
  AssetLoader.dispose(key);
}