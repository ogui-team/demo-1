// File: client/src/1-kernel/core/assets/AssetDatabase.ts
//
// Milestone 4 — in-memory VFS + asset metadata + dependency graph. Implements
// the IVirtualFileSystem / IAssetDatabase contracts (M4) with a Map backend and a
// deterministic content hash (FNV-1a — dependency-free). The bi-directional
// dependency tracker answers findDependents before a delete.

import type { AssetId, IAssetDatabase, IAssetMetadata, IVirtualFileSystem } from '../contracts/EditorContracts';

export type AssetType = IAssetMetadata['type'];

/** A deterministic, dependency-free content hash (FNV-1a 32-bit, hex). */
export function contentHash(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i]!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export class MemoryVFS implements IVirtualFileSystem {
  private readonly files = new Map<string, Uint8Array>();
  private readonly watchers = new Map<string, Set<(event: 'created' | 'modified' | 'deleted', path: string) => void>>();

  async exists(path: string): Promise<boolean> { return this.files.has(path); }
  async readFile(path: string): Promise<Uint8Array> {
    const data = this.files.get(path);
    if (!data) throw new Error(`VFS: not found: ${path}`);
    return data;
  }
  async writeFile(path: string, content: Uint8Array): Promise<void> {
    const existed = this.files.has(path);
    this.files.set(path, content);
    this.notify(path, existed ? 'modified' : 'created');
  }
  async deleteFile(path: string): Promise<void> {
    if (this.files.delete(path)) this.notify(path, 'deleted');
  }
  watch(glob: string, onChange: (event: 'created' | 'modified' | 'deleted', path: string) => void): () => void {
    let set = this.watchers.get(glob);
    if (!set) { set = new Set(); this.watchers.set(glob, set); }
    set.add(onChange);
    return () => { set!.delete(onChange); };
  }
  private notify(path: string, event: 'created' | 'modified' | 'deleted'): void {
    for (const [glob, set] of this.watchers) {
      if (glob === '*' || glob === path) for (const cb of set) cb(event, path);
    }
  }
}

export class AssetDatabase implements IAssetDatabase {
  readonly vfs: IVirtualFileSystem;
  private readonly byGuid = new Map<AssetId, IAssetMetadata>();
  private readonly byUri = new Map<string, AssetId>();
  private readonly dependents = new Map<AssetId, Set<AssetId>>();

  constructor(vfs: IVirtualFileSystem = new MemoryVFS()) { this.vfs = vfs; }

  async registerAsset(uri: string, data: Uint8Array): Promise<IAssetMetadata> {
    const guid = uri as AssetId;
    const meta: IAssetMetadata = {
      guid, uri, type: 'scene', hashBLAKE3: contentHash(data), byteLength: data.length, dependencies: [],
    };
    this.byGuid.set(guid, meta);
    this.byUri.set(uri, guid);
    await this.vfs.writeFile(uri, data);
    return meta;
  }

  getMetadata(guid: AssetId): IAssetMetadata | null { return this.byGuid.get(guid) ?? null; }

  async loadAsset<T>(guid: AssetId): Promise<T> {
    const meta = this.byGuid.get(guid);
    if (!meta) throw new Error(`AssetDatabase: unknown guid ${guid}`);
    const bytes = await this.vfs.readFile(meta.uri);
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  }

  async saveAsset<T>(guid: AssetId, assetData: T): Promise<void> {
    const meta = this.byGuid.get(guid);
    if (!meta) throw new Error(`AssetDatabase: unknown guid ${guid}`);
    await this.vfs.writeFile(meta.uri, new TextEncoder().encode(JSON.stringify(assetData)));
  }

  /** Register a dependency edge (dependent → dependency). */
  linkDependency(dependent: AssetId, dependency: AssetId): void {
    let set = this.dependents.get(dependency);
    if (!set) { set = new Set(); this.dependents.set(dependency, set); }
    set.add(dependent);
  }

  findDependents(guid: AssetId): ReadonlyArray<AssetId> {
    return [...(this.dependents.get(guid) ?? [])];
  }
}