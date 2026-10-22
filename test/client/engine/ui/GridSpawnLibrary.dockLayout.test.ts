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
import { TabbedBottomPanel } from '@engine/4-runtime/ui/docking/TabbedBottomPanel';
import type { SpawnLibraryMetadata } from '@engine/4-runtime/ui/SpawnLibraryMetadata';

/**
 * The spawn library's RIGHT-HAND FIELD.
 *
 * The panel is two regions: the category TREE on the left, and the asset GRID
 * on the right - the filtered inventory of everything in the selected category.
 * The playtest reported, verbatim: *"the spawn library doesnt show anything in
 * the right hand field, only the left is propagated with primitives structures
 * etc."*
 *
 * THE GRID WAS NEVER EMPTY. Every card was in the DOM the whole time. The
 * panel's own root declared `flex-direction:row` (tree | grid), and
 * `TabbedBottomPanel.selectTab` - the dock that hosts the panel - stamps
 * `flexDirection = 'column'` onto whatever it hosts. The row became a column,
 * so the tree (hundreds of pixels of rows against a 220px bottom dock) took the
 * whole height and pushed the grid to a height of ZERO, clipped away by the
 * root's `overflow:hidden`.
 *
 * The visible result: the tree on the left, and NOTHING to the right of it.
 *
 * A LAYOUT defect is invisible to a DOM-content assertion - the cards are
 * there - so these tests assert the LAYOUT CONTRACT the panel depends on:
 * the container that holds BOTH regions must lay them out in a ROW, so the
 * grid sits BESIDE the tree rather than below it.
 */

/** The nearest ancestor of `a` that also contains `b`. */
function commonAncestor(a: Element, b: Element): Element | null {
  let node: Element | null = a;
  while (node && !node.contains(b)) node = node.parentElement;
  return node;
}

/**
 * Host the library the way the dock does.
 *
 * `createRuntimeUiCompositionCoordinator` puts the spawn library in a
 * `TabbedBottomPanel` as its FIRST tab, and `TabbedBottomPanel`'s constructor
 * activates that first tab - which is where the root's flex direction is
 * stamped. Hosting the panel here reproduces the real dock path exactly; the
 * panel under test is the real one, not a stand-in.
 */
function hostInDock(library: GridSpawnLibrary): HTMLElement {
  const tabs = new TabbedBottomPanel([
    { id: 'spawn-library-tab', label: 'Spawn Library', content: library.getElement() },
  ]);
  document.body.appendChild(tabs.getElement());
  return library.getElement();
}

function entry(id: string, category: string): SpawnLibraryMetadata {
  return { id, prefabId: id, label: id.replace(/_/g, ' '), category };
}

/**
 * The panel's two regions must share a ROW container.
 *
 * This is the assertion that fails when the panel's layout is collapsed into a
 * column: the grid is then stacked UNDER the tree, and in the 220px bottom
 * dock it is pushed out of the visible area entirely - present in the DOM,
 * invisible on the screen.
 */
function expectGridBesideTree(root: HTMLElement): void {
  const tree = root.querySelector<HTMLElement>('[data-spawn-library-tree]');
  const grid = root.querySelector<HTMLElement>('[data-spawn-library-grid]');
  expect(tree).not.toBeNull();
  expect(grid).not.toBeNull();

  const columns = commonAncestor(tree as Element, grid as Element);
  expect(columns).not.toBeNull();
  expect((columns as HTMLElement).style.flexDirection).toBe('row');
}

describe('GridSpawnLibrary right-hand field', () => {
  const entries: SpawnLibraryMetadata[] = [
    entry('prop_barrel', 'Props'),
    entry('prop_crate', 'Props'),
    entry('room_arch', 'Structures'),
    entry('tree_pine', 'Foliage'),
  ];

  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('lays the asset grid out BESIDE the category tree, not below it', () => {
    const library = new GridSpawnLibrary({ entries, onSpawn: vi.fn() });
    const root = hostInDock(library);

    expectGridBesideTree(root);

    library.destroy();
  });

  it('shows the selected lane entries in the right-hand field when a lane is clicked', () => {
    const library = new GridSpawnLibrary({ entries, onSpawn: vi.fn() });
    // Hosted, because that is how the panel actually ships - and the layout
    // collapse only happens once something hosts it.
    const root = hostInDock(library);

    // The REAL selection path: a click on the tree lane. No private setter.
    const lane = root.querySelector<HTMLElement>('[data-tree-node="leaf:props"]');
    expect(lane).not.toBeNull();
    lane?.dispatchEvent(new MouseEvent('click', { bubbles: true }));

    const grid = root.querySelector<HTMLElement>('[data-spawn-library-grid]');
    expect(grid).not.toBeNull();

    // The field shows THAT lane's entries...
    const shown = [...(grid as HTMLElement).querySelectorAll('[data-prefab-id]')]
      .map((card) => (card as HTMLElement).dataset.prefabId);
    expect(shown).toEqual(['prop_barrel', 'prop_crate']);

    // ...and it is not silently empty: a valid selection leaves visible text
    // in the field, not a blank region.
    expect((grid as HTMLElement).textContent?.trim().length ?? 0).toBeGreaterThan(0);

    // ...and it is REACHABLE: the entries the user selected are in the field
    // that sits BESIDE the tree they clicked, not in one stacked underneath it
    // where the dock clips it away.
    expectGridBesideTree(root);

    library.destroy();
  });

  it('leaves an explicit empty state when a selection matches nothing', () => {
    const library = new GridSpawnLibrary({ entries, onSpawn: vi.fn() });
    const root = hostInDock(library);

    // The REAL filter path: typing into the search box.
    const search = root.querySelector<HTMLInputElement>('input[type="search"]');
    expect(search).not.toBeNull();
    if (search) {
      search.value = 'nothing-matches-this';
      search.dispatchEvent(new Event('input', { bubbles: true }));
    }

    const grid = root.querySelector<HTMLElement>('[data-spawn-library-grid]');
    expect(grid).not.toBeNull();

    // An EMPTY field must be distinguishable from a MISSING one: the field is
    // still there and says so, rather than being an unexplained blank.
    expect((grid as HTMLElement).textContent?.trim().length ?? 0).toBeGreaterThan(0);
    expect(grid?.querySelectorAll('[data-prefab-id]')).toHaveLength(0);

    library.destroy();
  });
});
