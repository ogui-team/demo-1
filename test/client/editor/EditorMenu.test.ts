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

/**
 * EditorMenu — pointer-lock context contract, panel structure, physgun grant.
 *
 * THE BUG THIS LOCKS: opening the object editor (hotkey N) during a play
 * session left the pointer captured. The panel showed, but the cursor was
 * still locked to the canvas, so nothing in it could be clicked. The fix is a
 * context round-trip: `open()` takes the input context away from `'game'`
 * (which is what releases the lock AND disarms `InputContextManager`'s
 * click-to-relock fallback — a bare `document.exitPointerLock()` is undone by
 * the very next click), and `close()` hands the authoritative context back.
 *
 * The second half of the contract is the STEAL guard: a menu opened over an
 * overlay that already owns a non-`'game'` context (the main menu's `'ui'`,
 * editor mode's `'editor'`) must neither take that context nor hand `'game'`
 * back on close. And the restore must run on EVERY close path — panel ✕,
 * ClosablePanel's button, Escape and backdrop — because hiding without the
 * restore leaves the cursor captured behind a panel nobody can see.
 *
 * The Engine facade is mocked only at the four getters this menu consults;
 * everything else — the real `open()`/`close()`, the real template, the real
 * grant logic — runs unmocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { EditorMenu } from '@engine/4-runtime/editor/EditorMenu';
import { getContext, setContext } from '@engine/1-kernel/core/public-api';

/**
 * Controllable stand-in for `GltfModelCache`, hoisted so the `vi.mock`
 * factory below can close over it without a TDZ violation.
 */
const cacheMock = vi.hoisted(() => ({
  modelLoaded: false,
  resolveModelLoad: null as (() => void) | null,
  loadCalls: [] as string[],
}));

vi.mock('@engine/2-systems/gameplay/systems/assets/GltfModelCache', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    loadGltfModel: (key: string) => new Promise<void>((resolve) => {
      cacheMock.loadCalls.push(key);
      cacheMock.resolveModelLoad = resolve;
    }),
    hasLoadedGltfModel: () => cacheMock.modelLoaded,
  };
});

interface MockInventory {
  getInventory: () => { items: { itemId: string }[] } | null;
  addItemLocal: ReturnType<typeof vi.fn>;
}

const harness = vi.hoisted(() => ({
  /** What `Engine.getAuthoritativeInputContext()` reports — `'game'` simulates a live play session. */
  authoritative: 'game' as 'game' | 'editor',
  inventory: null as unknown,
  physgun: null as unknown,
  modeAvailable: false,
}));

// The menu imports `* as Engine` from EngineRuntimeApi (the facade module's
// real name — the old mock targeted a `.../Engine` path that no longer
// exists, so the mock never applied and the close restored the REAL
// authoritative context, which answers 'editor' outside a play session).
vi.mock('@engine/4-runtime/runtime/foundation/EngineRuntimeApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/EngineRuntimeApi')>();
  return {
    ...actual,
    getAuthoritativeInputContext: () => harness.authoritative,
    getInventoryGridManager: () => harness.inventory,
    setPhysGunModeAvailable: (available: boolean): boolean => {
      harness.modeAvailable = available;
      return harness.physgun !== null;
    },
    getPhysGunSystem: () => harness.physgun,
  };
});

describe('EditorMenu', () => {
  let container: HTMLElement;
  let menu: EditorMenu;

  const root = (): HTMLElement => menu['menuElement'] as HTMLElement;

  const makeInventory = (items: { itemId: string }[] = []): MockInventory => {
    const stock = [...items];
    return {
      getInventory: () => ({ items: stock }),
      addItemLocal: vi.fn((itemId: string) => {
        stock.push({ itemId });
        return 0;
      }),
    };
  };

  beforeEach(() => {
    harness.authoritative = 'game';
    harness.inventory = null;
    harness.physgun = null;
    harness.modeAvailable = false;
    setContext('editor'); // module default; keep every case hermetic
    container = document.createElement('div');
    document.body.appendChild(container);
    menu = new EditorMenu({ container });
  });

  afterEach(() => {
    menu.close(); // run any owed context restore before teardown
    menu.destroy(); // removes the hotkey + panel listeners
    setContext('editor'); // reset the global for the next case
    container.remove();
    vi.clearAllMocks();
  });

  // ── Pointer lock / input context ─────────────────────────────────────────

  it('takes the context away from game on open — this is what releases the pointer lock', () => {
    setContext('game');
    menu.open();
    // Non-'game' is the release: InputRouter.syncPointerLockForContext drops
    // the lock for any non-'game' context, and the click-to-relock fallback
    // only fires while the context IS 'game'. Leaving it at 'game' is the
    // original bug — the panel shows over a captured cursor.
    expect(getContext()).toBe('editor');
    expect(root().style.display).toBe('flex');
  });

  it('restores the authoritative game context on close', () => {
    setContext('game');
    menu.open();
    menu.close();
    expect(getContext()).toBe('game');
    expect(root().style.display).toBe('none');
  });

  it('round-trips game → editor → game across repeated toggles', () => {
    setContext('game');
    menu.open();
    menu.close();
    menu.open();
    expect(getContext()).toBe('editor');
    menu.close();
    expect(getContext()).toBe('game');
  });

  it("does not steal an overlay's context (ui) and hands nothing back on close", () => {
    setContext('ui');
    menu.open();
    expect(getContext()).toBe('ui');
    menu.close();
    expect(getContext()).toBe('ui');
  });

  it('leaves editor-mode context alone through a full open/close', () => {
    setContext('editor');
    menu.open();
    expect(getContext()).toBe('editor');
    menu.close();
    expect(getContext()).toBe('editor');
  });

  it('restores context when closed via Escape (ClosablePanel path), not merely hidden', () => {
    setContext('game');
    menu.open();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(root().style.display).toBe('none');
    expect(getContext()).toBe('game');
  });

  it('restores context when closed via the panel close button (ClosablePanel path)', () => {
    setContext('game');
    menu.open();
    const panelClose = root().querySelector('button[aria-label="Close panel"]') as HTMLButtonElement;
    expect(panelClose).not.toBeNull();
    panelClose.click();
    expect(root().style.display).toBe('none');
    expect(getContext()).toBe('game');
  });

  it('restores context when closed via a backdrop click (ClosablePanel path)', () => {
    setContext('game');
    menu.open();
    root().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(root().style.display).toBe('none');
    expect(getContext()).toBe('game');
  });

  it('restores context when closed via the panel ✕ button', () => {
    setContext('game');
    menu.open();
    (root().querySelector('#editor-close-btn') as HTMLButtonElement).click();
    expect(root().style.display).toBe('none');
    expect(getContext()).toBe('game');
  });

  // ── Panel structure (UI reorganization) ──────────────────────────────────

  it('keeps every section a direct child of the panel, in reading order', () => {
    // The template used to open #editor-object-spawn and never close it, so
    // the entity list, properties and action strip parsed as its CHILDREN:
    // the section's border-bottom rendered after the whole panel instead of
    // between sections, and the grouping the styles implied was a lie.
    const ids = Array.from(root().children).map((child) => (child as HTMLElement).id);
    const sections = [
      'editor-object-spawn',
      'editor-tools',
      'editor-entity-list',
      'editor-properties',
      'editor-controls',
    ];
    for (const id of sections) {
      expect(ids).toContain(id);
    }
    const idx = (id: string): number => ids.indexOf(id);
    expect(idx('editor-object-spawn')).toBeLessThan(idx('editor-tools'));
    expect(idx('editor-tools')).toBeLessThan(idx('editor-entity-list'));
    expect(idx('editor-entity-list')).toBeLessThan(idx('editor-properties'));
    expect(idx('editor-properties')).toBeLessThan(idx('editor-controls'));
  });

  it('carries exactly one merged hint strip', () => {
    // Two stacked hint boxes used to push the library down, and the second
    // (EDITOR) box repeated the hotkey and resize facts already in the header.
    const hints = root().querySelectorAll('#editor-hints');
    expect(hints.length).toBe(1);
    expect(hints[0].textContent ?? '').toContain('GIZMO');
    expect(hints[0].textContent ?? '').toContain('MOUSE');
  });

  it('exposes the physgun grant entry in the TOOLS strip', () => {
    const btn = root().querySelector('#editor-tools #editor-physgun-btn');
    expect(btn).not.toBeNull();
    expect((btn as HTMLElement).textContent).toContain('PHYSGUN');
    expect(root().querySelector('#editor-physgun-status')?.textContent).toContain('physgun_tool');
  });

  // ── Physgun grant ────────────────────────────────────────────────────────

  it('grants the physgun end to end: item, mode policy, activation, status', () => {
    const inventory = makeInventory();
    const activate = vi.fn();
    harness.inventory = inventory;
    harness.physgun = { activate };
    harness.modeAvailable = false;

    const btn = root().querySelector('#editor-physgun-btn') as HTMLButtonElement;
    btn.click();

    expect(inventory.addItemLocal).toHaveBeenCalledWith('physgun_tool', 1);
    expect(harness.modeAvailable).toBe(true);
    expect(activate).toHaveBeenCalledTimes(1);
    expect(btn.textContent).toBe('PHYSGUN READY');
    expect(root().querySelector('#editor-physgun-status')?.textContent).toContain('In your inventory');
  });

  it('is idempotent: a second grant does not duplicate the held item', () => {
    const inventory = makeInventory();
    const activate = vi.fn();
    harness.inventory = inventory;
    harness.physgun = { activate };

    const btn = root().querySelector('#editor-physgun-btn') as HTMLButtonElement;
    btn.click();
    btn.click();

    expect(inventory.addItemLocal).toHaveBeenCalledTimes(1);
    expect(activate).toHaveBeenCalledTimes(2); // activation re-asserts; the item does not duplicate
    expect(btn.textContent).toBe('PHYSGUN READY');
  });

  it('reports honestly and does nothing when the session has no inventory', () => {
    const activate = vi.fn();
    harness.inventory = null;
    harness.physgun = { activate };
    harness.modeAvailable = false;

    const btn = root().querySelector('#editor-physgun-btn') as HTMLButtonElement;
    expect(() => btn.click()).not.toThrow();

    expect(activate).not.toHaveBeenCalled();
    expect(harness.modeAvailable).toBe(false);
    expect(btn.textContent).toBe('GIVE PHYSGUN');
  });

  it('does not claim a grant the inventory refused (bag full)', () => {
    const activate = vi.fn();
    harness.inventory = {
      getInventory: () => ({ items: [] }),
      addItemLocal: vi.fn(() => 1), // leftover = 1: nothing fit
    };
    harness.physgun = { activate };
    harness.modeAvailable = false;

    const btn = root().querySelector('#editor-physgun-btn') as HTMLButtonElement;
    btn.click();

    expect(activate).not.toHaveBeenCalled();
    expect(harness.modeAvailable).toBe(false);
    expect(btn.textContent).toBe('GIVE PHYSGUN');
    expect(root().querySelector('#editor-physgun-status')?.textContent).toContain('Adds physgun_tool');
  });

  it('reflects pre-existing inventory state on open, not construction-time state', () => {
    // The panel is constructed at bootstrap, before any inventory exists. The
    // TOOLS strip must answer from the live grid each time it opens, or it
    // would read "GIVE PHYSGUN" over a physgun the player is already holding.
    harness.inventory = makeInventory([{ itemId: 'physgun_tool' }]);
    menu.close();
    menu.open();
    const btn = root().querySelector('#editor-physgun-btn') as HTMLButtonElement;
    expect(btn.textContent).toBe('PHYSGUN READY');
    expect(root().querySelector('#editor-physgun-status')?.textContent).toContain('In your inventory');
  });

  it('wires the UE5-style additions: LOAD LEVEL, DUPLICATE, entity-list SELECT ALL', () => {
    setContext('game');
    menu.open();
    // The buttons exist and are clickable through the real handler chain.
    expect(root().querySelector('#editor-load-btn')?.textContent).toContain('LOAD LEVEL');
    expect(root().querySelector('#editor-duplicate-btn')?.textContent).toContain('DUPLICATE');
    const selectAll = root().querySelector('#editor-select-all-btn');
    expect(selectAll).not.toBeNull();
    // Open the load dialog with no saves: shows the hint row, closes cleanly.
    (root().querySelector('#editor-load-btn') as HTMLButtonElement).click();
    const dialog = document.querySelector('#editor-load-dialog') as HTMLElement | null;
    expect(dialog).not.toBeNull();
    (dialog!.querySelector('button[type="button"]') as HTMLButtonElement).click();
    expect(document.querySelector('#editor-load-dialog')).toBeNull();
  });

  it('wires the new selection-tools: HIDE/SHOW SELECTED, SNAP TO GRID, RESET POSITION', () => {
    setContext('game');
    menu.open();
    const hideToggle = root().querySelector('#editor-hide-toggle-btn') as HTMLButtonElement | null;
    const snapGrid = root().querySelector('#editor-snap-grid-btn') as HTMLButtonElement | null;
    const resetPos = root().querySelector('#editor-reset-position-btn') as HTMLButtonElement | null;
    expect(hideToggle?.textContent).toContain('HIDE/SHOW SELECTED');
    expect(snapGrid?.textContent).toContain('SNAP TO GRID');
    expect(resetPos?.textContent).toContain('RESET POSITION');
    // They run without a selection and don't throw.
    expect(() => hideToggle?.click()).not.toThrow();
    expect(() => snapGrid?.click()).not.toThrow();
    expect(() => resetPos?.click()).not.toThrow();
  });
});

// ── Static preview re-arm on model land ────────────────────────────────────

describe('EditorMenu static preview re-arm on model land', () => {
  const waitingEntry = (id: string) => ({
    id,
    spawn: () => null,
    buildSpawnRequest: () => ({
      entityType: 'editor_spawn_entry',
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
      renderData: { meshType: 'custom', color: 0xffffff, geometry: { assetKey: `waiting_key_${id}` } },
    }),
  });

  const staticPreview = () => ({
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(),
    objectRoot: new THREE.Group(),
    canvas: document.createElement('canvas'),
    hasRenderedOnce: true,
  });

  beforeEach(() => {
    cacheMock.modelLoaded = false;
    cacheMock.resolveModelLoad = null;
    cacheMock.loadCalls = [];
  });

  it('re-arms the static preview when the model it waits on lands', async () => {
    const m = new EditorMenu({ container: document.body });
    const entry = waitingEntry('test_preview_waiting');
    const preview = staticPreview();
    m['previewRenderers'].set(entry.id, preview);

    m['refreshPreviewWhenModelLands'](entry as never);

    // Waiting: the load is on its way and the static preview is not re-armed yet.
    expect(cacheMock.loadCalls).toContain('waiting_key_test_preview_waiting');
    expect((m['pendingPreviewRefreshes'] as Set<string>).has(entry.id)).toBe(true);
    expect(preview.hasRenderedOnce).toBe(true);

    cacheMock.modelLoaded = true;
    cacheMock.resolveModelLoad?.();
    await Promise.resolve();
    await Promise.resolve();

    // Landed: the subscription is gone and the preview is re-armed so the
    // loop swaps the 404 placeholder for the real model.
    expect((m['pendingPreviewRefreshes'] as Set<string>).has(entry.id)).toBe(false);
    expect(preview.hasRenderedOnce).toBe(false);
    m.destroy();
  });

  it('subscribes nothing when the preview has no waiting model', () => {
    const m = new EditorMenu({ container: document.body });
    const entry = {
      id: 'test_preview_no_wait',
      spawn: () => null,
      buildSpawnRequest: () => ({
        entityType: 'editor_spawn_entry',
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        renderData: { meshType: 'box', color: 0xffffff, geometry: { width: 1, height: 1, depth: 1 } },
      }),
    };
    m['refreshPreviewWhenModelLands'](entry as never);
    expect((m['pendingPreviewRefreshes'] as Set<string>).size).toBe(0);
    expect(cacheMock.loadCalls).toHaveLength(0);
    m.destroy();
  });
});
