import type { Entity } from '../../1-kernel/core/Entity';
import type { SaveLoadManager, SavedWorldState } from '../../1-kernel/core/SaveLoadManager';
import type { Object3D } from 'three';
import type { AutosaveQueue } from '../../2-systems/gameplay/systems/persistence/AutosaveQueue';
import { gameBus } from '@engine/1-kernel/core/public-api';
import * as Engine from './foundation/Engine';

const DATABASE_NAME = 'ps1-engine-levels';
const DATABASE_VERSION = 1;
const STORE_NAME = 'levels';
const LOCAL_STORAGE_PREFIX = 'level_persistence:';

export interface LevelPersistenceServiceConfig {
  saveLoadManager: SaveLoadManager;
  entityManager: {
    getEntities(): Entity[];
    destroyEntity(idOrEntity: string | Entity): boolean;
  };
  entityRenderer?: {
    rebindSceneMeshes?(liveScene: Object3D): void;
    syncEntity(entity: Entity): void;
  } | null;
  rebuildPrefabRegistry?: () => void;
  ensureEnvironmentEntities?: () => void;
  /**
   * The debounced autosave queue this service schedules unsaved progress
   * onto. Optional: explicit save/load (toolbar, Ctrl+S, import) work without
   * it. When wired, `scheduleAutosave()` becomes the cheap write path
   * (enqueue, collapse inside the debounce window) and `dispose()` flushes
   * what the player left dirty. The queue stays OWNED by whoever injected it;
   * this service only reads, enqueues and flushes it.
   */
  autosave?: AutosaveQueue | null;
}

export interface LevelPersistenceResult {
  success: boolean;
  /** The medium that answered. 'memory' autosave is NOT durable across reloads. */
  storage: 'indexeddb' | 'localstorage' | 'memory' | 'custom' | 'none';
  slot: string;
  entityCount?: number;
  reason?: string;
  reasonDetail?: unknown;
}

function normalizeSlotName(slot: string): string {
  const normalized = typeof slot === 'string' ? slot.trim() : '';
  return normalized || 'autosave_level';
}

function validateSavedWorld(value: unknown): value is SavedWorldState {
  if (!value || typeof value !== 'object') return false;
  const world = value as Partial<SavedWorldState>;
  return typeof world.version === 'string'
    && Array.isArray(world.entities)
    && !!world.settings;
}

export class LevelPersistenceService {
  private readonly config: LevelPersistenceServiceConfig;
  /**
   * Slots this service knows about. The primary Save path (toolbar/Ctrl+S)
   * writes here, but `Engine.listMaps()`/`getSavedLevelNames()` enumerate only
   * the `world_`/`titan_world_` prefixes — so every Ctrl+S save was invisible
   * to the load list and to the main-menu map list. The cache is seeded by
   * `refreshSlots()` and maintained by every mutation below; `listSlotsSync`
   * is what the (synchronous) UI reads.
   */
  private cachedSlots: string[] = [];
  /** Registered only when an autosave queue was injected. See `dispose()`. */
  private unloadListener: (() => void) | null = null;

  constructor(config: LevelPersistenceServiceConfig) {
    this.config = config;
    if (config.autosave) {
      this.unloadListener = () => {
        // Best effort by nature: beforeunload cannot await. The IndexedDB
        // transaction of `flushNow` usually commits before the page tears
        // down; a failure here has nowhere to be reported.
        void this.flushAutosave();
      };
      window.addEventListener('beforeunload', this.unloadListener);
    }
  }

  /**
   * The autosave key for one slot. THE place the prefix is named: the queue
   * is a shared instance and `clearAll(matchPrefix)` scopes by it, so the
   * prefix (`level:`) must be stable — a second copy of this string is the
   * duplicate-mapping bug.
   */
  private autosaveKey(slot: string): string {
    return `level:${slot}`;
  }

  serialize(): SavedWorldState {
    return this.config.saveLoadManager.serializeWorld({ includeRuntimeEntities: false });
  }

  async save(slot = 'autosave_level'): Promise<LevelPersistenceResult> {
    const slotName = normalizeSlotName(slot);
    const world = this.serialize();
    if (world.entities.length === 0) {
      return { success: false, storage: 'none', slot: slotName, reason: 'The current level contains no persistable entities.' };
    }

    const result = await this.persistWorld(slotName, world);
    if (result.success) this.rememberSlot(slotName);
    return result;
  }

  async load(slot = 'autosave_level'): Promise<LevelPersistenceResult> {
    const slotName = normalizeSlotName(slot);
    let world: SavedWorldState | null = null;
    let storage: LevelPersistenceResult['storage'] = 'none';

    try {
      world = await this.readIndexedDb(slotName);
      if (world) storage = 'indexeddb';
    } catch {
      // Continue with localStorage fallback.
    }
    if (!world) {
      const raw = this.readLocalStorage(slotName);
      if (raw) {
        world = this.parseWorld(raw);
        storage = raw ? 'localstorage' : 'none';
      }
    }
    if (!world) {
      return { success: false, storage, slot: slotName, reason: `No saved level was found in slot "${slotName}".` };
    }

    try {
      const result = this.deserialize(world);
      // `deserialize` reports `entityCount`; the `persistenceLifecycle` payload
      // field is `entitiesCreated`. They are the same quantity under two names,
      // and reading the wrong one emitted `undefined` on every successful load,
      // which the admin panel then rendered as a blank count.
      this.emitLifecycle('load', slotName, result.success, result.entityCount);
      return { ...result, storage, slot: slotName };
    } catch (error) {
      return { success: false, storage, slot: slotName, reason: 'Saved level could not be deserialized.', reasonDetail: error };
    }
  }

  async hasSlot(slot = 'autosave_level'): Promise<boolean> {
    const slotName = normalizeSlotName(slot);
    try {
      if (await this.readIndexedDb(slotName)) return true;
    } catch {
      // Fall through to localStorage.
    }
    return this.readLocalStorage(slotName) !== null;
  }

  /**
   * The AUTOSAVE write path: schedule the current world onto the queue
   * instead of writing it through. Two properties come from the queue and
   * are deliberately NOT re-implemented here — writes collapse inside the
   * debounce window (one dirty payload per slot) and the stored record
   * carries the queue's `AUTOSAVE_SCHEMA_VERSION`, which `loadAutosave()`
   * refuses to serve when it differs. This method does not emit a
   * `persistenceLifecycle` event: nothing has been written yet, and a
   * listener that counts saves would count a write that never happened.
   */
  scheduleAutosave(slot = 'autosave_level'): { accepted: boolean; slot: string; entityCount?: number; reason?: string } {
    if (!this.config.autosave) {
      throw new Error('Autosave queue is not wired into this LevelPersistenceService.');
    }
    const slotName = normalizeSlotName(slot);
    const world = this.serialize();
    if (world.entities.length === 0) {
      return { accepted: false, slot: slotName, reason: 'The current level contains no persistable entities.' };
    }
    this.config.autosave.enqueue(this.autosaveKey(slotName), world);
    return { accepted: true, slot: slotName, entityCount: world.entities.length };
  }

  /**
   * The autosave read path. The queue answers schema-versioned (`load()`
   * discards a record whose `schemaVersion` differs, counted in its stats),
   * so a null here means "nothing this build can serve" — no
   * deserialization trap is ever handed to `deserializeWorld`.
   */
  async loadAutosave(slot = 'autosave_level'): Promise<LevelPersistenceResult> {
    if (!this.config.autosave) {
      throw new Error('Autosave queue is not wired into this LevelPersistenceService.');
    }
    const slotName = normalizeSlotName(slot);
    const storage = this.config.autosave.getBackendName() as LevelPersistenceResult['storage'];
    const payload = await this.config.autosave.load(this.autosaveKey(slotName));
    if (!payload || !validateSavedWorld(payload)) {
      return {
        success: false,
        storage,
        slot: slotName,
        reason: `No autosave for slot "${slotName}" was written by this build's schema.`,
      };
    }
    try {
      const result = this.deserialize(payload);
      this.emitLifecycle('load', slotName, result.success, result.entityCount);
      return { ...result, storage, slot: slotName };
    } catch (error) {
      return { success: false, storage, slot: slotName, reason: 'Autosaved level could not be deserialized.', reasonDetail: error };
    }
  }

  /**
   * Flush the queue NOW — the match-end / teardown call. No-op (not an
   * error) when no queue was wired: without one nothing was scheduled, so
   * there is nothing to flush and nothing to fail on.
   */
  async flushAutosave(): Promise<void> {
    if (!this.config.autosave) return;
    await this.config.autosave.flushNow();
  }

  /**
   * Removes the `beforeunload` listener and flushes the queue. Does NOT
   * dispose the queue itself: it was injected and may outlive this service
   * (other consumers), so closing its backend here would be a teardown of
   * something this service does not own.
   */
  async dispose(): Promise<void> {
    if (this.unloadListener) {
      window.removeEventListener('beforeunload', this.unloadListener);
      this.unloadListener = null;
    }
    await this.config.autosave?.flushNow();
  }

  /**
   * Every slot this service has written, as a synchronous read for the UI.
   * Seeded by `refreshSlots()` (IndexedDB keys plus the localStorage fallback)
   * and kept current by save/delete/import.
   */
  listSlotsSync(): string[] {
    return [...this.cachedSlots];
  }

  /**
   * Re-enumerate saved slots from both stores. Called at bootstrap and after
   * each mutation; failures degrade to whatever the localStorage scan found.
   */
  async refreshSlots(): Promise<string[]> {
    const slots = new Set<string>(this.scanLocalStorageSlots());
    try {
      const keys = await this.readIndexedDbKeys();
      for (const key of keys) slots.add(key);
    } catch {
      // IndexedDB is optional.
    }
    this.cachedSlots = [...slots].sort((left, right) => left.localeCompare(right));
    return [...this.cachedSlots];
  }

  private rememberSlot(slot: string): void {
    if (!this.cachedSlots.includes(slot)) {
      this.cachedSlots = [...this.cachedSlots, slot].sort((left, right) => left.localeCompare(right));
    }
  }

  private scanLocalStorageSlots(): string[] {
    try {
      const slots: string[] = [];
      for (let index = 0; index < window.localStorage.length; index += 1) {
        const key = window.localStorage.key(index);
        if (key && key.startsWith(LOCAL_STORAGE_PREFIX)) slots.push(key.slice(LOCAL_STORAGE_PREFIX.length));
      }
      return slots;
    } catch {
      return [];
    }
  }

  private readIndexedDbKeys(): Promise<string[]> {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB is unavailable.'));
        return;
      }
      void this.openDatabase().then((db) => {
        const request = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAllKeys();
        request.onsuccess = () => {
          db.close();
          resolve((request.result ?? []).map((key) => String(key)));
        };
        request.onerror = () => {
          db.close();
          reject(request.error);
        };
      }).catch(reject);
    });
  }

  async deleteSlot(slot = 'autosave_level'): Promise<boolean> {
    const slotName = normalizeSlotName(slot);
    let deleted = false;
    try {
      const db = await this.openDatabase();
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readwrite');
        const request = transaction.objectStore(STORE_NAME).delete(slotName);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
      db.close();
      deleted = true;
    } catch {
      // IndexedDB is optional.
    }
    const key = this.getLocalStorageKey(slotName);
    if (this.readLocalStorage(slotName) !== null) {
      window.localStorage.removeItem(key);
      deleted = true;
    }
    if (deleted) {
      this.cachedSlots = this.cachedSlots.filter((cached) => cached !== slotName);
    }
    return deleted;
  }

  exportJson(): string {
    return JSON.stringify(this.serialize(), null, 2);
  }

  /**
   * Persist a built-in map into a slot WITHOUT applying it to the live
   * world. The first-boot drift-bomb seed used `importJson`, which also
   * deserializes — and `deserializeWorld` clears the entity manager. The
   * seed ran as a floating async task, so on a fresh profile it landed
   * whenever IndexedDB answered, wiping whatever the player had just
   * placed in the editor ("placed, then gone"). Seeding writes storage;
   * loading is a user act.
   */
  async seedSlot(json: string, slot: string): Promise<LevelPersistenceResult> {
    const slotName = normalizeSlotName(slot);
    const world = this.parseWorld(json);
    if (!world) {
      return { success: false, storage: 'none', slot: slotName, reason: 'Seed payload is not a valid level JSON.' };
    }
    try {
      const stored = await this.persistWorld(slotName, world);
      if (!stored.success) return stored;
      this.rememberSlot(slotName);
      return { success: true, storage: stored.storage, slot: slotName, entityCount: world.entities.length };
    } catch (error) {
      return { success: false, storage: 'none', slot: slotName, reason: 'Seed payload could not be stored.', reasonDetail: error };
    }
  }

  async importJson(json: string, slot = 'autosave_level'): Promise<LevelPersistenceResult> {
    const slotName = normalizeSlotName(slot);
    const world = this.parseWorld(json);
    if (!world) {
      return { success: false, storage: 'none', slot: slotName, reason: 'The selected file is not a valid level JSON payload.' };
    }
    try {
      const stored = await this.persistWorld(slotName, world);
      if (!stored.success) return stored;
      this.rememberSlot(slotName);
      const result = this.deserialize(world);
      this.emitLifecycle('import', slotName, true, result.entityCount);
      return {
        success: true,
        storage: stored.storage,
        slot: slotName,
        entityCount: result.entityCount,
      };
    } catch (error) {
      return { success: false, storage: 'none', slot: slotName, reason: 'The selected level JSON could not be applied.', reasonDetail: error };
    }
  }

  clearLevel(): { removed: number; retained: number } {
    const entities = [...this.config.entityManager.getEntities()];
    let removed = 0;
    let retained = 0;
    for (const entity of entities) {
      if (this.isEnvironmentEntity(entity)) {
        retained += 1;
        continue;
      }
      if (this.config.entityManager.destroyEntity(entity.id)) {
        removed += 1;
      }
    }
    this.config.ensureEnvironmentEntities?.();
    this.config.rebuildPrefabRegistry?.();
    gameBus.emit('stateMutation', {
      source: 'LevelPersistenceService',
      path: 'level.cleared',
      changedCount: removed,
    });
    return { removed, retained };
  }

  private deserialize(world: SavedWorldState): { success: boolean; entityCount: number } {
    const result = this.config.saveLoadManager.deserializeWorld(world);
    this.config.ensureEnvironmentEntities?.();
    this.config.rebuildPrefabRegistry?.();
    // Rebind against the LIVE scene, not an argless re-traversal: a load after
    // any editor↔play cycle mounts a captured scene root and detaches the
    // entity root the renderer held at bootstrap, and binding the stale
    // reference leaves every recreated entity outside the scene graph.
    const engineScene = Engine.getEngineScene();
    if (engineScene) this.config.entityRenderer?.rebindSceneMeshes?.(engineScene);
    for (const entity of this.config.entityManager.getEntities()) {
      this.config.entityRenderer?.syncEntity(entity);
    }
    return { success: true, entityCount: result.entitiesCreated };
  }

  private async persistWorld(slot: string, world: SavedWorldState): Promise<LevelPersistenceResult> {
    try {
      await this.writeIndexedDb(slot, world);
      this.emitLifecycle('save', slot, true, world.entities.length);
      return { success: true, storage: 'indexeddb', slot, entityCount: world.entities.length };
    } catch (indexedDbError) {
      try {
        window.localStorage.setItem(this.getLocalStorageKey(slot), JSON.stringify(world));
        this.emitLifecycle('save', slot, true, world.entities.length, indexedDbError);
        return { success: true, storage: 'localstorage', slot, entityCount: world.entities.length };
      } catch (fallbackError) {
        return {
          success: false,
          storage: 'none',
          slot,
          reason: 'IndexedDB and localStorage are unavailable.',
          reasonDetail: fallbackError,
        };
      }
    }
  }

  private isEnvironmentEntity(entity: Entity): boolean {
    const type = entity.type.toLowerCase();
    return type === 'worldground'
      || type === 'editorobject_floor'
      || type === 'skybox'
      || type === 'skylight'
      || type === 'worldskylight';
  }

  private parseWorld(raw: string | null): SavedWorldState | null {
    if (!raw) return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      return validateSavedWorld(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  private getLocalStorageKey(slot: string): string {
    return `${LOCAL_STORAGE_PREFIX}${slot}`;
  }

  private readLocalStorage(slot: string): string | null {
    try {
      return window.localStorage.getItem(this.getLocalStorageKey(slot));
    } catch {
      return null;
    }
  }

  private openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB is unavailable.'));
        return;
      }
      const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  private async writeIndexedDb(slot: string, world: SavedWorldState): Promise<void> {
    const db = await this.openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readwrite');
        transaction.objectStore(STORE_NAME).put(world, slot);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted.'));
      });
    } finally {
      db.close();
    }
  }

  private async readIndexedDb(slot: string): Promise<SavedWorldState | null> {
    const db = await this.openDatabase();
    try {
      const value = await new Promise<unknown>((resolve, reject) => {
        const transaction = db.transaction(STORE_NAME, 'readonly');
        const request = transaction.objectStore(STORE_NAME).get(slot);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return validateSavedWorld(value) ? value : null;
    } finally {
      db.close();
    }
  }

  /**
   * The operations the `persistenceLifecycle` event models.
   *
   * Mirrors the `action` union in the `GameEvents` payload. Declared as a
   * literal union rather than `string` so that a typo in a call site is a
   * compile error instead of an event no listener can match — which is exactly
   * what happened when this parameter was plain `string`.
   */
  private emitLifecycle(
    action: 'serialize' | 'deserialize' | 'save' | 'load' | 'export' | 'import' | 'delete' | 'download',
    slot: string,
    success: boolean,
    entitiesCreated: number,
    detail?: unknown,
  ): void {
    gameBus.emit('persistenceLifecycle', {
      action,
      name: slot,
      success,
      entitiesCreated,
      ...(detail !== undefined ? { detail } : {}),
    });
  }
}
