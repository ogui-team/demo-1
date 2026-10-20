// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GridSpawnLibrary } from '@engine/4-runtime/ui/docking/GridSpawnLibrary';
import type { SpawnLibraryMetadata } from '@engine/4-runtime/ui/SpawnLibraryMetadata';

/**
 * The spawn library sidebar.
 *
 * The category bar used to be ONE ROW of pills, so every new collection had to
 * fight for horizontal space and a user could not see the taxonomy at once.
 * The sidebar tree replaces it with a file-system column on the left, and
 * gives the Tropical Horror pack its own folder — it was flat `'Props'` at the
 * producer, which buried ~90 authored models among the barrels.
 */
describe('GridSpawnLibrary sidebar tree', () => {
  const spawned: string[] = [];

  function entry(id: string, category: string, tags: string[] = []): SpawnLibraryMetadata {
    return { id, label: id.replace(/_/g, ' '), category, tags };
  }

  function makeLibrary(entries: SpawnLibraryMetadata[]): GridSpawnLibrary {
    return new GridSpawnLibrary({
      entries,
      onSpawn: (prefabId) => spawned.push(prefabId),
    });
  }

  beforeEach(() => {
    document.body.innerHTML = '';
    spawned.length = 0;
  });

  it('gives the temple pack its own folder, separate from the flat props lane', () => {
    const entries = [
      entry('barrel_rust', 'Props'),
      entry('prop_temple_step_pyramid', 'Props'),
      entry('prop_fountain_blood', 'Props'),
      entry('prop_shrine_jade_totem', 'Props'),
    ];
    const library = makeLibrary(entries);
    const ids = [...library.getElement().querySelectorAll('[data-tree-node]')]
      .map((node) => (node as HTMLElement).dataset.treeNode);

    expect(ids).toContain('folder:temple');
    expect(ids).toContain('leaf:temple_props');
    // A props-only pack must NOT render an empty enemies row.
    expect(ids).not.toContain('leaf:temple_enemies');

    const cards = () => {
      library.getElement().querySelector<HTMLElement>('[data-tree-node="folder:temple"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return [...library.getElement().querySelectorAll('[data-prefab-id]')]
        .map((card) => (card as HTMLElement).dataset.prefabId);
    };
    const temple = cards();
    expect(temple).toHaveLength(3);
    expect(temple).toContain('prop_temple_step_pyramid');
    expect(temple).not.toContain('barrel_rust');
    library.destroy();
  });

  it('assings each entry to exactly one pack even when ids overlap', () => {
    // `prop_altar_sacrificial_sun` matches BOTH the temple rule and the
    // tropical `prop_altar_` rule. First match must win, or the same altar is
    // listed in two folders and the counts disagree with the grid.
    const entries = [
      entry('prop_altar_sacrificial_sun', 'Props'),
      entry('prop_altar_sacrificial_obsidian', 'Props'),
      entry('prop_mask_voodoo_tree', 'Props'),
    ];
    const library = makeLibrary(entries);

    const templeCards = () => {
      library.getElement().querySelector<HTMLElement>('[data-tree-node="folder:temple"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return [...library.getElement().querySelectorAll('[data-prefab-id]')]
        .map((card) => (card as HTMLElement).dataset.prefabId);
    };
    const tropicalCards = () => {
      library.getElement().querySelector<HTMLElement>('[data-tree-node="folder:tropical"]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return [...library.getElement().querySelectorAll('[data-prefab-id]')]
        .map((card) => (card as HTMLElement).dataset.prefabId);
    };

    // It lands in Temples only.
    expect(templeCards()).toEqual(['prop_altar_sacrificial_sun']);
    expect(tropicalCards()).not.toContain('prop_altar_sacrificial_sun');
    // The other two stay in the tropical pack.
    expect(tropicalCards()).toEqual(['prop_altar_sacrificial_obsidian', 'prop_mask_voodoo_tree']);
    library.destroy();
  });

  it('keeps existing flat lanes free of every pack entry', () => {
    const entries = [
      entry('barrel_rust', 'Props'),
      entry('prop_temple_step_pyramid', 'Props'),
      entry('prop_altar_sacrificial_obsidian', 'Props'),
    ];
    const library = makeLibrary(entries);
    library.getElement().querySelector<HTMLElement>('[data-tree-node="leaf:props"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const cards = [...library.getElement().querySelectorAll('[data-prefab-id]')]
      .map((card) => (card as HTMLElement).dataset.prefabId);
    expect(cards).toEqual(['barrel_rust']);
    library.destroy();
  });

  it('gives the tropical horror pack its own folder, out of the flat props lane', () => {
    const entries = [
      entry('barrel_rust', 'Props'),
      entry('prop_altar_sacrificial_obsidian', 'Props'),
      entry('prop_mask_voodoo_tree', 'Props'),
      entry('enemy_panther_shadow', 'Enemies'),
      entry('enemy_tusked_brute', 'Enemies'),
    ];
    const library = makeLibrary(entries);
    const rows = () => [...library.getElement().querySelectorAll('[data-tree-node]')]
      .map((node) => ({
        id: (node as HTMLElement).dataset.treeNode,
        label: (node as HTMLElement).textContent ?? '',
      }));

    const ids = rows().map((row) => row.id);
    // The pack folder and its two lanes all exist after the first render.
    expect(ids).toContain('all');
    expect(ids).toContain('folder:tropical');
    expect(ids).toContain('leaf:tropical_props');
    expect(ids).toContain('leaf:tropical_enemies');
    // barrel_rust stays in Props — the pack did not eat the lane.
    expect(ids).toContain('leaf:props');

    // The tropical folder is expanded by default (it is a curated collection,
    // not an implementation detail) and shows only the pack's own entries.
    const propsRow = rows().find((row) => row.id === 'leaf:tropical_props');
    expect(propsRow?.label).toContain('2');
    const enemiesRow = rows().find((row) => row.id === 'leaf:tropical_enemies');
    expect(enemiesRow?.label).toContain('2');
    library.destroy();
  });

  it('clicking a pack folder filters the grid to the pack, excluding flat-lane entries', () => {
    const entries = [
      entry('barrel_rust', 'Props'),
      entry('prop_altar_sacrificial_obsidian', 'Props'),
      entry('prop_mask_voodoo_tree', 'Props'),
      entry('enemy_panther_shadow', 'Enemies'),
      entry('crate_supply', 'Props'),
    ];
    const library = makeLibrary(entries);
    library.getElement().querySelector<HTMLElement>('[data-tree-node="folder:tropical"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const cards = [...library.getElement().querySelectorAll('[data-prefab-id]')]
      .map((card) => (card as HTMLElement).dataset.prefabId);
    // The three pack entries; NOT barrel_rust or crate_supply.
    expect(cards).toHaveLength(3);
    expect(cards).toContain('prop_altar_sacrificial_obsidian');
    expect(cards).toContain('prop_mask_voodoo_tree');
    expect(cards).toContain('enemy_panther_shadow');
    expect(cards).not.toContain('barrel_rust');
    expect(cards).not.toContain('crate_supply');
    library.destroy();
  });

  it('a pack leaf shows only its own lane', () => {
    const entries = [
      entry('prop_altar_sacrificial_obsidian', 'Props'),
      entry('enemy_panther_shadow', 'Enemies'),
      entry('enemy_tusked_brute', 'Enemies'),
      entry('enemy_witch_doctor', 'Enemies'),
    ];
    const library = makeLibrary(entries);
    library.getElement().querySelector<HTMLElement>('[data-tree-node="leaf:tropical_enemies"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const cards = [...library.getElement().querySelectorAll('[data-prefab-id]')]
      .map((card) => (card as HTMLElement).dataset.prefabId);
    expect(cards).toHaveLength(3);
    expect(cards.every((id) => id?.startsWith('enemy_'))).toBe(true);
    library.destroy();
  });

  it('a flat category still shows its non-pack entries and the count matches', () => {
    const entries = [
      entry('barrel_rust', 'Props'),
      entry('crate_supply', 'Props'),
      entry('prop_altar_sacrificial_obsidian', 'Props'),
      entry('tree_pine', 'Foliage'),
    ];
    const library = makeLibrary(entries);
    library.getElement().querySelector<HTMLElement>('[data-tree-node="leaf:props"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const cards = [...library.getElement().querySelectorAll('[data-prefab-id]')]
      .map((card) => (card as HTMLElement).dataset.prefabId);
    // The pack entry is EXCLUDED from the flat lane — it lives in the folder.
    expect(cards).toEqual(['barrel_rust', 'crate_supply']);
    library.destroy();
  });

  it('collapsing a folder hides its children from the sidebar', () => {
    const entries = [
      entry('prop_altar_sacrificial_obsidian', 'Props'),
      entry('enemy_panther_shadow', 'Enemies'),
    ];
    const library = makeLibrary(entries);
    // Expanded by default → the leaves are present.
    expect(library.getElement().querySelector('[data-tree-node="leaf:tropical_props"]')).not.toBeNull();

    library.getElement().querySelector<HTMLElement>('[data-tree-node="folder:tropical"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    expect(library.getElement().querySelector('[data-tree-node="leaf:tropical_props"]')).toBeNull();
    library.destroy();
  });

  it('shows all entries when the All Assets root is selected', () => {
    const entries = [
      entry('barrel_rust', 'Props'),
      entry('prop_altar_sacrificial_obsidian', 'Props'),
      entry('enemy_panther_shadow', 'Enemies'),
      entry('tree_pine', 'Foliage'),
    ];
    const library = makeLibrary(entries);
    library.getElement().querySelector<HTMLElement>('[data-tree-node="leaf:props"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    library.getElement().querySelector<HTMLElement>('[data-tree-node="all"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const cards = [...library.getElement().querySelectorAll('[data-prefab-id]')];
    expect(cards).toHaveLength(4);
    library.destroy();
  });

  it('search still works across the sidebar selection', () => {
    const entries = [
      entry('prop_altar_sacrificial_obsidian', 'Props'),
      entry('enemy_panther_shadow', 'Enemies'),
      entry('barrel_rust', 'Props'),
    ];
    const library = makeLibrary(entries);
    library.getElement().querySelector<HTMLElement>('[data-tree-node="folder:tropical"]')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const search = library.getElement().querySelector<HTMLInputElement>('input[type="search"]')!;
    search.value = 'panther';
    search.dispatchEvent(new Event('input', { bubbles: true }));

    const cards = [...library.getElement().querySelectorAll('[data-prefab-id]')]
      .map((card) => (card as HTMLElement).dataset.prefabId);
    expect(cards).toEqual(['enemy_panther_shadow']);
    library.destroy();
  });
});
