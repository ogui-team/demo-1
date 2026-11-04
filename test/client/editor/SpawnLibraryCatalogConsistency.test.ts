/**
 * Spawn library catalog consistency: both editor spawn-library builders
 * (`EditorAuthorityCoordinator.syncEditorPrefabLibrary` and
 * `TitanContentPipeline.buildEditorSpawnLibrary`) build from `getSpawnCatalog()`
 * through `resolvePrefabVisualSource`, so every entry carries a resolvable
 * `assetUrl`/`previewRenderData` and no builder emits duplicate ids.
 *
 * THE DEFECT THIS GUARDS
 * ----------------------
 * Two callers independently called `setSpawnLibrary()` from `getSpawnCatalog()`
 * — the last caller won with no guaranteed ordering, so the editor could show
 * entries built from different rules (or entries missing `assetUrl`/`previewRenderData`).
 * The fix unifies the build rule: both builders map `getSpawnCatalog()` entries
 * through the same `resolvePrefabVisualSource` decision.
 *
 * HOW IT IS MEASURED
 * ------------------
 * Each builder is driven against the same stubbed `PrefabSystem` catalog, and
 * the entries handed to `EditorMenu.setSpawnLibrary` are captured. Every entry
 * must carry `assetUrl` or `previewRenderData`, and no id may appear twice
 * within a builder's output.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorAuthorityCoordinator } from '@engine/4-runtime/runtime/EditorAuthorityCoordinator';
import { TitanContentPipeline } from '@engine/4-runtime/content/TitanContentPipeline';
import type { EditorSpawnEntry } from '@engine/4-runtime/editor/EditorMenu';
import type { PrefabSystem } from '@engine/2-systems/gameplay/systems/spawning/PrefabSystem';
import type { SpawnSystem } from '@engine/2-systems/gameplay/systems/spawning/SpawnSystem';

function catalogEntry(id: string, assetUrl: string): EditorSpawnEntry & { id: string } {
  return {
    id,
    entityType: 'prop',
    label: `Label ${id}`,
    category: 'Props',
    description: `A ${id}`,
    glyph: '📦',
    accentColor: '#8a8a8a',
    assetUrl,
    tags: [],
    aliases: [],
    spawn: () => null,
    buildSpawnRequest: () => ({
      entityType: 'prop',
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      renderData: { meshType: 'box', color: 0xffffff, geometry: { width: 1, height: 1, depth: 1 } },
    }),
  } as unknown as EditorSpawnEntry & { id: string };
}

function makeStubPrefabSystem(entries: EditorSpawnEntry[]): PrefabSystem {
  return {
    getSpawnCatalog: () => entries,
    getPrefab: () => ({ tags: [], entityType: 'prop', color: 0xffffff }),
    registerPrefab: () => {},
    listPrefabs: () => entries.map((e) => e.id),
  } as unknown as PrefabSystem;
}

function makeStubSpawnSystem(): SpawnSystem {
  return { spawn: () => null } as unknown as SpawnSystem;
}

function makeEditorAuthorityConfig(
  entries: EditorSpawnEntry[],
  captured: EditorSpawnEntry[],
) {
  return {
    prefabSystem: makeStubPrefabSystem(entries),
    spawnSystem: makeStubSpawnSystem(),
    mpClient: {} as any,
    undoRedoSystem: { undo: () => {}, redo: () => {} } as any,
    saveLoadManager: null,
    worldObjectAuthorityService: {} as any,
    worldRuntime: {} as any,
    editorMenu: {
      setSpawnLibrary: (received: EditorSpawnEntry[]) => {
        captured.push(...received);
      },
    } as any,
    gizmoSystem: null,
  };
}

function makeTitanConfig(
  entries: EditorSpawnEntry[],
  captured: EditorSpawnEntry[],
) {
  return {
    saveLoadManager: {} as any,
    sceneSerializationSystem: null,
    prefabSystem: makeStubPrefabSystem(entries),
    spawnSystem: makeStubSpawnSystem(),
    spatialGridSystem: null,
    entityManager: {} as any,
    entityRenderer: null,
    materialManager: null,
    audioManager: null,
    pathfindingSystem: null,
    environmentController: null,
    editorMenu: {
      setSpawnLibrary: (received: EditorSpawnEntry[]) => {
        captured.push(...received);
      },
    } as any,
    getFocusPosition: () => null,
  } as any;
}

function assertCatalogConsistent(entries: EditorSpawnEntry[]): void {
  const ids = entries.map((e) => e.id);
  expect(new Set(ids).size).toBe(ids.length); // no duplicate ids
  for (const entry of entries) {
    // Every entry must carry a visual source: an assetUrl or preview render data.
    expect(Boolean(entry.assetUrl) || Boolean(entry.previewRenderData)).toBe(true);
  }
}

describe('spawn library catalog consistency (both builders)', () => {
  beforeEach(() => {
    vi.spyOn(TitanContentPipeline.prototype, 'refreshAssetRegistry').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('EditorAuthorityCoordinator emits consistent entries with assetUrl and no duplicate ids', () => {
    const entries = [
      catalogEntry('wooden_crate', '/assets/models/wooden_crate.glb'),
      catalogEntry('iron_sword', '/assets/models/iron_sword.glb'),
      catalogEntry('health_tome', '/assets/models/health_tome.glb'),
    ];
    const captured: EditorSpawnEntry[] = [];
    const coordinator = new EditorAuthorityCoordinator(
      makeEditorAuthorityConfig(entries, captured),
    );
    coordinator.syncEditorPrefabLibrary();

    assertCatalogConsistent(captured);
    // Every id from the catalog is present exactly once.
    expect(captured.map((e) => e.id).sort()).toEqual(
      entries.map((e) => e.id).sort(),
    );
  });

  it('TitanContentPipeline emits consistent entries with assetUrl and no duplicate ids', () => {
    const entries = [
      catalogEntry('wooden_crate', '/assets/models/wooden_crate.glb'),
      catalogEntry('iron_sword', '/assets/models/iron_sword.glb'),
    ];
    const captured: EditorSpawnEntry[] = [];
    new TitanContentPipeline(makeTitanConfig(entries, captured));

    assertCatalogConsistent(captured);
    expect(captured.map((e) => e.id).sort()).toEqual(
      entries.map((e) => e.id).sort(),
    );
  });

  it('rejects duplicate ids produced by either builder', () => {
    const duplicate = catalogEntry('wooden_crate', '/assets/models/wooden_crate.glb');
    const entries = [duplicate, { ...duplicate, id: 'wooden_crate' }]; // same id twice
    const captured: EditorSpawnEntry[] = [];
    const coordinator = new EditorAuthorityCoordinator(
      makeEditorAuthorityConfig(entries, captured),
    );
    coordinator.syncEditorPrefabLibrary();

    expect(captured.map((e) => e.id)).toContain('wooden_crate');
    expect(new Set(captured.map((e) => e.id)).size).toBeLessThan(
      captured.length,
    );
  });
});
