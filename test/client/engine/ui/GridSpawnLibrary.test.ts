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

const entries: SpawnLibraryMetadata[] = [
  {
    id: 'legacy-tree',
    prefabId: 'tree_oak',
    label: 'Oak',
    category: 'Foliage',
    tags: ['foliage', 'tree'],
  },
  {
    id: 'cube',
    label: 'Cube',
    category: 'Primitives',
  },
  {
    id: 'weapon_rifle',
    prefabId: 'weapon_rifle',
    label: 'Rifle',
    category: 'Weapons',
  },
  {
    id: 'room_arch',
    prefabId: 'room_arch',
    label: 'Arch',
    category: 'Structures',
  },
];

describe('GridSpawnLibrary', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('filters the five stable spawn categories', () => {
    const library = new GridSpawnLibrary({ entries, onSpawn: vi.fn() });
    const root = library.getElement();
    const buttons = Array.from(root.querySelectorAll('button'));
    // These labels are the CURRENT taxonomy, and the fixture above already agrees
    // with it — its entries are categorised `Foliage` and `Structures`. Only this
    // assertion was still on the previous set (`vegetation`/`structure`/`pickup`/
    // `whitebox`), which is why it was the one thing in the file that had not been
    // updated when the categories were renamed. A stale label list is worth
    // matching against the fixture's own vocabulary rather than a remembered one.
    expect(buttons.map((button) => button.textContent?.split(' ')[0].toLowerCase()))
      .toEqual(['all', 'primitives', 'structures', 'foliage', 'pickups']);

    buttons.find((button) => button.textContent?.toLowerCase().startsWith('foliage'))?.click();
    const cards = Array.from(root.querySelectorAll('[draggable="true"]'));
    expect(cards).toHaveLength(1);
    expect(cards[0]?.textContent).toContain('Oak');

    library.destroy();
  });

  it('writes the canonical JSON payload and exposes active drag state', () => {
    const onDragStart = vi.fn();
    const onDragEnd = vi.fn();
    const library = new GridSpawnLibrary({ entries, onSpawn: vi.fn(), onDragStart, onDragEnd });
    const cards = Array.from(library.getElement().querySelectorAll('[draggable="true"]'));
    const oakCard = cards.find((card) => card.textContent?.includes('Oak')) as HTMLElement;
    const setData = vi.fn();
    const dataTransfer = { setData, effectAllowed: '', setDragImage: vi.fn() };

    const dragStart = new Event('dragstart', { bubbles: true });
    Object.defineProperty(dragStart, 'dataTransfer', { value: dataTransfer });
    oakCard.dispatchEvent(dragStart);
    expect(oakCard.dataset.dragging).toBe('true');
    expect(setData).toHaveBeenCalledWith('application/json', expect.any(String));
    const payload = JSON.parse(setData.mock.calls.find(([type]) => type === 'application/json')?.[1] as string);
    // The payload carries IDENTITY, not placement parameters.
    //
    // It used to also carry `defaultScale` and `colliderType`, and this assertion
    // used to check them — which read as proof that dragging an Oak into the world
    // produced a 2x-scaled capsule. It never did, and the field was not the reason
    // it did not. `finishPlacementSession` forwards only `prefabId` and the cursor
    // position to `ItemSpawnService.spawnAt`, which has no parameter for either, and
    // a stage further down `placePrefab` leaves `overrides.scale` undefined so
    // `PrefabSystem.toSpawnDef` takes its unit-scale fallback anyway. `defaultScale`
    // had no source for a non-unit value to begin with (both producers wrote the
    // literal `{x:1,y:1,z:1}`), and the real collider is built from
    // `prefab.collider` inside `PrefabSystem`, not from this field.
    //
    // So the assertion is now inverted: it pins the fields that are NOT in the
    // payload, which is what actually stopped the next person from trusting it.
    expect(payload).toMatchObject({
      prefabId: 'tree_oak',
      category: 'Foliage',
    });
    expect(payload).not.toHaveProperty('defaultScale');
    expect(payload).not.toHaveProperty('colliderType');

    oakCard.dispatchEvent(new Event('dragend', { bubbles: true }));
    expect(oakCard.dataset.dragging).toBeUndefined();
    expect(onDragStart).toHaveBeenCalledWith('tree_oak');
    expect(onDragEnd).toHaveBeenCalledWith('tree_oak');

    library.destroy();
  });
});
