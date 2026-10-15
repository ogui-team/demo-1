/**
 * AureliaVoxelTool
 * ================
 * The Minecraft slice's placement tool and crafting panel, hosted in the
 * Aurelia frontier slice.
 *
 * This is the integration the colleague asked for: voxel placement and crafting
 * inside the real Aurelia world, next to the real Frontier systems, without
 * adopting the sandbox.
 *
 * ── What is reused verbatim ─────────────────────────────────────────────────
 *   - `AureliaVoxelLayer`      placement, targeting, collision, instancing
 *   - `VoxelBodyPhysics`       the sweep solver (via the layer's getBlock)
 *   - `VoxelCrafting`          recipes and grid matching
 *   - `VoxelItems`             item ids, tool tiers, mining rules
 *   - `VoxelInventory`         the slice's bag, mirrored into the engine grid
 *
 * ── What is deliberately different from the sandbox ─────────────────────────
 *   - INVENTORY: the engine's `InventoryGridManager` is the single source of
 *     truth. The slice's `VoxelInventory` is a working copy used to move stacks
 *     around the crafting grid, and every change is written back through
 *     `addItemLocal` / `removeItemLocal`. A second persistent inventory in the
 *     slice is exactly the kind of duplication this port is supposed to remove.
 *   - INPUT: left click is Aurelia's weapon. Placement is on RIGHT click and
 *     break on `X` (hold), because rebinding the rifle button in an FPS combat
 *     slice would break the thing players came for.
 *   - HEALTH: the engine's `HealthSystem`, reached through the runtime director.
 *   - NO MINING OF TERRAIN: Aurelia's ground is a pure height function with no
 *     inverse, so breaking it is not implementable without turning the whole
 *     world query into a mutable override. Break applies to placed structures.
 */

import * as THREE from 'three';

import { TerrainHeightProvider } from '@engine/0-foundation/foundation/TerrainHeightProvider';
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';
import { getCamera } from '@engine/2-systems/render/Camera';
import { getScene } from '@engine/2-systems/render/Scene';

import { BLOCK, getBlockDef, type BlockId } from '../minecraft_slice/VoxelBlocks';
import { emptyGrid, previewCraft, applyCraft, type CraftCell } from '../minecraft_slice/VoxelCrafting';
import { blockDropItem, getItemDef, itemLabel, itemPlaceBlock, type ItemId } from '../minecraft_slice/VoxelItems';
import { VoxelInventory, type ItemStack } from '../minecraft_slice/VoxelInventory';
import { VoxelBlockHighlight } from '../minecraft_slice/VoxelWorldRenderer';
import type { Box3 } from '../minecraft_slice/VoxelWorld';
import { AureliaVoxelLayer, type DynamicColliderPort, type VoxelHit } from './AureliaVoxelLayer';

// ─── Ports ────────────────────────────────────────────────────────────────────

/**
 * The engine grid, structurally.
 *
 * The director's `AureliaInventoryGridLike` is deliberately narrow and its own
 * doc says a method used here but missing there is how a port stops describing
 * what the owner needs. This is the same idea on the grid side: three calls.
 *
 * NOTE the inverted return of `addItemLocal` — it returns the LEFTOVER, not the
 * amount added. That is the single easiest thing to get wrong when writing
 * against this port, and getting it wrong deletes the overflow silently.
 */
export interface AureliaGridPort {
  addItemLocal(itemId: string, quantity?: number): number;
  removeItemLocal(itemId: string, quantity?: number): boolean;
  getInventory(): {
    items: Array<{ instanceId: string; itemId: string }>;
  } | null;
}

export interface AureliaVoxelToolOptions {
  /** Collision authority, for placed blocks. */
  colliders: DynamicColliderPort;
  /** The engine inventory grid. */
  grid: AureliaGridPort | null;
  /** Map from a slice item id to the engine grid's string item id. */
  itemIdMap?: Partial<Record<number, string>>;
  /** Blocks the placement tool can cycle through, with the arrows. */
  palette?: readonly BlockId[];
  reach?: number;
}

const DEFAULT_PALETTE: readonly BlockId[] = [
  BLOCK.WOOD,
  BLOCK.PLANKS,
  BLOCK.STONE,
  BLOCK.BRICK,
  BLOCK.GLASS,
  BLOCK.LAMP,
];

export class AureliaVoxelTool {
  readonly layer: AureliaVoxelLayer;

  private readonly grid: AureliaGridPort | null;
  private readonly itemIdMap: Partial<Record<number, string>>;
  private readonly palette: readonly BlockId[];
  private paletteIndex = 0;

  /** Working copy of the bag the crafting grid reads from and writes back. */
  private readonly bag = new VoxelInventory({ rows: 3, columns: 9, hotbarSize: 0 });
  private craftGrid: CraftCell[][] = emptyGrid(3, 3);
  private craftCursor: ItemStack | null = null;
  private craftOpen = false;
  private craftDirty = true;

  private active = false;
  private breaking = false;
  private breakProgress = 0;
  private breakTargetKey = '';
  private target: VoxelHit | null = null;

  private hud: HTMLElement | null = null;
  private hudInfo: HTMLElement | null = null;
  private hudBlockName: HTMLElement | null = null;
  private hudSwatch: HTMLElement | null = null;
  private toastEl: HTMLElement | null = null;
  private toastTimer = 0;
  private panel: HTMLElement | null = null;
  private gridCells: HTMLElement[] = [];
  private bagCells: HTMLElement[] = [];
  private resultEl: HTMLElement | null = null;

  private readonly disposers: Array<() => void> = [];
  private readonly look = new THREE.Vector3();
  private scene: THREE.Scene;
  private readonly highlight: VoxelBlockHighlight;
  private disposed = false;

  constructor(options: AureliaVoxelToolOptions) {
    const scene = getScene();
    if (!scene) {
      throw new Error('[AureliaVoxel] Scene not initialised — start the Aurelia slice first.');
    }
    this.scene = scene;

    this.layer = new AureliaVoxelLayer({
      // The canonical placement query, so a block placed here and the ground
      // movement stands on can never disagree about where the ground is.
      terrain: TerrainHeightProvider,
      colliders: options.colliders,
      reach: options.reach ?? 6,
    });
    this.grid = options.grid;
    this.itemIdMap = options.itemIdMap ?? {};
    this.palette = options.palette ?? DEFAULT_PALETTE;

    this.highlight = new VoxelBlockHighlight();
    scene.add(this.highlight.object);

    this.installInput();
    this.installHud();
  }

  // ─── Mode lifecycle ────────────────────────────────────────────────────────

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (active) {
      this.syncBagFromGrid();
      this.refreshHud();
      this.refreshPanel();
    } else {
      // Placed blocks are structures, not terrain, so they go with the mode.
      // Without this, a second Aurelia session starts inside the first one's
      // walls — and their colliders are still in the flat registry.
      this.layer.clear();
      this.closeCraftPanel();
      this.breaking = false;
      this.breakProgress = 0;
      // `update()` early-returns while inactive, so the HUD would never get
      // another chance to hide itself — it and the target box would sit on top
      // of the next mode for the rest of the session.
      this.target = null;
      this.highlight.clear();
      this.refreshHud();
    }
  }

  get isActive(): boolean {
    return this.active;
  }

  // ─── Engine frame ──────────────────────────────────────────────────────────

  /**
   * Called from the Aurelia director's `update()`, which is an engine auxiliary
   * system and therefore runs after the engine has written the camera.
   */
  update(dt: number): void {
    if (!this.active || this.disposed) return;
    const step = Math.min(Math.max(dt, 0), 0.05);

    this.ensureAttached();
    this.updateTargeting();
    if (this.breaking && this.target && !this.craftOpen) {
      this.updateBreaking(step);
    }
    this.layer.syncMeshes(this.scene);
    this.updateToast(step);
    if (this.craftDirty) this.refreshPanel();
  }

  /**
   * Re-resolves the scene and re-parents the highlight.
   *
   * Same reason as the sandbox's `ensureAttached`: a P-toggle runs
   * `replaceSceneRoot` and a renderer re-init replaces the `Scene` object
   * outright. The layer self-heals on its own, but the highlight was added once
   * and would otherwise be an orphan — a target box that silently disappears
   * after the first editor toggle.
   */
  private ensureAttached(): void {
    const live = getScene();
    if (!live || live === this.scene) return;
    this.scene = live;
    this.highlight.object.removeFromParent();
    this.scene.add(this.highlight.object);
  }

  private updateTargeting(): void {
    const camera = getCamera();
    if (!camera) {
      this.target = null;
      return;
    }
    camera.getWorldDirection(this.look);
    this.target = this.layer.raycast(camera.position, this.look);
    if (this.target) {
      this.highlight.setTarget(this.target.x, this.target.y, this.target.z);
    } else {
      this.highlight.clear();
    }
  }

  private updateBreaking(dt: number): void {
    const target = this.target;
    if (!target) {
      this.breaking = false;
      return;
    }
    const key = `${target.x},${target.y},${target.z}`;
    if (key !== this.breakTargetKey) {
      this.breakTargetKey = key;
      this.breakProgress = 0;
    }

    // Terrain is a function with no inverse, so it cannot be broken. Only what
    // the player built can. This is the one thing the sandbox does that this
    // port does not, and the HUD says so instead of ignoring the click.
    if (target.isTerrain) return;

    this.breakProgress += dt / 0.35;
    if (this.breakProgress < 1) return;
    this.breakProgress = 0;

    const removed = this.layer.remove(target.x, target.y, target.z);
    if (removed !== null) {
      const dropped = blockDropItem(removed);
      if (dropped !== null) this.grantItem(dropped);
      this.refreshHud();
    }
  }

  // ─── Placement ─────────────────────────────────────────────────────────────

  /** Places the selected block in front of the player. */
  place(): boolean {
    const target = this.target;
    if (!target) return false;
    const cell = {
      x: target.x + target.normal.x,
      y: target.y + target.normal.y,
      z: target.z + target.normal.z,
    };
    const placed = this.layer.place(cell.x, cell.y, cell.z, this.selectedBlock(), this.playerBox());
    if (!placed) {
      this.notify('Cannot build there — occupied, or inside the ground');
      return false;
    }
    this.refreshHud();
    return true;
  }

  selectedBlock(): BlockId {
    return this.palette[this.paletteIndex] ?? BLOCK.STONE;
  }

  cycleBlock(delta: number): void {
    const count = this.palette.length;
    if (count <= 1) return;
    this.paletteIndex = (this.paletteIndex + delta + count) % count;
    this.refreshHud();
  }

  /**
   * The player's own box, from the camera.
   *
   * Derived from the camera rather than from an ECS entity on purpose: the
   * research on this world found `Entity.setPosition` being overwritten by the
   * prediction path in the same call, so anything read from the entity for a
   * placement decision is a value that may be about to change. The camera is what
   * the player is actually looking through, and what `canPlaceAt` needs to know.
   */
  private playerBox(): Box3[] {
    const camera = getCamera();
    if (!camera) return [];
    return [{
      minX: camera.position.x - 0.3,
      minY: camera.position.y - 1.62,
      minZ: camera.position.z - 0.3,
      maxX: camera.position.x + 0.3,
      maxY: camera.position.y + 0.18,
      maxZ: camera.position.z + 0.3,
    }];
  }

  // ─── Items: slice bag <-> engine grid ───────────────────────────────────────

  /**
   * Re-reads the engine inventory into the working bag.
   *
   * Public because the HOST owns the moment: the grid is rebuilt per play
   * session, so the host has to say "the inventory changed under you" rather than
   * the tool guessing when that is.
   */
  syncInventory(): void {
    this.syncBagFromGrid();
  }

  /**
   * Mirrors the engine grid into the slice bag.
   *
   * The grid holds string ids and instance ids; the slice holds numeric ids. The
   * map is the bridge, and an id with no mapping is skipped rather than guessed —
   * a wrong id would silently create junk items in the real inventory.
   */
  private syncBagFromGrid(): void {
    for (let i = 0; i < this.bag.size; i++) this.bag.setSlot(i, null);

    const inventory = this.grid?.getInventory();
    if (!inventory || !this.grid) return;

    for (const item of inventory.items) {
      const numeric = this.toSliceItemId(item.itemId);
      if (numeric === null) continue;
      this.bag.add(numeric, 1);
    }
    this.craftDirty = true;
  }

  private toSliceItemId(engineItemId: string): ItemId | null {
    for (const [numeric, engine] of Object.entries(this.itemIdMap)) {
      if (engine === engineItemId) return Number(numeric);
    }
    return null;
  }

  private toEngineItemId(itemId: ItemId): string | null {
    return this.itemIdMap[itemId] ?? null;
  }

  /**
   * Debits the engine inventory.
   *
   * This is the half of the bridge that was missing: the bag MIRRORS the engine
   * grid, so moving an item onto the crafting grid has to remove it there too.
   * Without this the ingredients stayed in the inventory AND the result was
   * added, and every craft minted items out of nothing.
   */
  private debitFromGrid(itemId: ItemId, count: number): void {
    const engineId = this.toEngineItemId(itemId);
    if (!engineId || !this.grid) return;
    if (!this.grid.removeItemLocal(engineId, count)) {
      this.notify(`Engine inventory had no ${count}x ${itemLabel(itemId)} to take`);
    }
  }

  private grantItem(itemId: ItemId): void {
    this.bag.add(itemId, 1);
    const engineId = this.toEngineItemId(itemId);
    if (engineId && this.grid) {
      // `addItemLocal` returns the LEFTOVER, not the amount added.
      const leftover = this.grid.addItemLocal(engineId, 1);
      if (leftover > 0) this.notify('Inventory full — block was lost');
    }
    this.craftDirty = true;
  }

  // ─── Crafting ──────────────────────────────────────────────────────────────

  toggleCraftPanel(): void {
    this.craftOpen ? this.closeCraftPanel() : this.openCraftPanel();
  }

  private openCraftPanel(): void {
    this.craftOpen = true;
    this.syncBagFromGrid();
    if (this.panel) this.panel.style.display = 'flex';
    if (document.pointerLockElement !== null) document.exitPointerLock();
    this.breaking = false;
    this.craftDirty = true;
    this.refreshPanel();
  }

  private closeCraftPanel(): void {
    this.craftOpen = false;
    if (this.panel) this.panel.style.display = 'none';
    this.returnCursorToBag();
    this.craftGrid = emptyGrid(3, 3);
    this.craftDirty = true;
  }

  private returnCursorToBag(): void {
    if (!this.craftCursor) return;
    this.bag.add(this.craftCursor.itemId, this.craftCursor.count);
    // It was debited from the engine inventory when it left the bag, so putting
    // it back has to credit it again — and if the bag is full it goes straight to
    // the engine rather than being dropped.
    const engineId = this.toEngineItemId(this.craftCursor.itemId);
    if (engineId && this.grid) {
      const leftover = this.grid.addItemLocal(engineId, this.craftCursor.count);
      if (leftover > 0) this.notify(`Inventory full — ${leftover}x ${itemLabel(this.craftCursor.itemId)} lost`);
    }
    this.craftCursor = null;
  }

  private onGridCellClick(index: number): void {
    const y = Math.floor(index / 3);
    const x = index % 3;
    const cell = this.craftGrid[y][x];
    const cursor = this.craftCursor;

    if (cursor) {
      if (cell === null) {
        this.craftGrid[y][x] = cursor.itemId;
        const rest = cursor.count - 1;
        this.craftCursor = rest > 0 ? { itemId: cursor.itemId, count: rest } : null;
        // The bag mirrors the engine inventory, so an item leaving the bag has
        // to leave the inventory too. See `debitFromGrid`.
        this.debitFromGrid(cursor.itemId, 1);
      } else if (cell !== cursor.itemId) {
        this.craftGrid[y][x] = cursor.itemId;
        this.craftCursor = { itemId: cell, count: 1 };
      }
    } else if (cell !== null) {
      this.craftGrid[y][x] = null;
      this.craftCursor = { itemId: cell, count: 1 };
    }
    this.craftDirty = true;
  }

  private onBagCellClick(index: number): void {
    const slot = this.bag.getSlot(index);
    if (this.craftCursor) {
      this.craftCursor = this.bag.mergeAt(index, this.craftCursor);
    } else if (slot) {
      this.bag.setSlot(index, null);
      this.craftCursor = slot;
    }
    this.craftDirty = true;
  }

  private onResultClick(): void {
    const applied = applyCraft(this.craftGrid);
    if (!applied) {
      this.notify('No recipe for that layout');
      return;
    }
    this.craftGrid = emptyGrid(3, 3);
    const engineId = this.toEngineItemId(applied.result);
    if (engineId && this.grid) {
      const leftover = this.grid.addItemLocal(engineId, applied.count);
      if (leftover > 0) {
        this.craftCursor = { itemId: applied.result, count: leftover };
        this.notify(`Inventory full — ${leftover}x ${itemLabel(applied.result)} on the cursor`);
      } else {
        this.notify(`Crafted ${applied.count}x ${itemLabel(applied.result)}`);
      }
    } else {
      this.bag.add(applied.result, applied.count);
      this.notify(`Crafted ${applied.count}x ${itemLabel(applied.result)} (not in the engine inventory)`);
    }
    this.craftDirty = true;
  }

  // ─── Input ─────────────────────────────────────────────────────────────────

  private installInput(): void {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!this.active) return;
      if (isActionBindingActive(event, 'interact')) {
        if (this.craftOpen) event.preventDefault();
        this.toggleCraftPanel();
        return;
      }
      if (this.craftOpen) return;

      if (event.code === 'ArrowLeft') { event.preventDefault(); this.cycleBlock(-1); return; }
      if (event.code === 'ArrowRight') { event.preventDefault(); this.cycleBlock(1); return; }
      if (event.code === 'KeyX') { this.breaking = true; }
    };

    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code === 'KeyX') {
        this.breaking = false;
        this.breakProgress = 0;
        this.breakTargetKey = '';
      }
    };

    const onMouseDown = (event: MouseEvent): void => {
      if (!this.active || this.craftOpen) return;
      if (event.target instanceof HTMLElement && event.target.tagName !== 'CANVAS' && document.pointerLockElement === null) {
        return;
      }
      // Right click places. Left click stays Aurelia's rifle — rebinding it
      // would break the combat slice this tool lives inside.
      if (event.button === 2) {
        event.preventDefault();
        this.place();
      }
    };

    const onContextMenu = (event: Event): void => {
      if (!this.active || this.craftOpen) return;
      event.preventDefault();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('contextmenu', onContextMenu);

    this.disposers.push(
      () => window.removeEventListener('keydown', onKeyDown),
      () => window.removeEventListener('keyup', onKeyUp),
      () => window.removeEventListener('mousedown', onMouseDown),
      () => window.removeEventListener('contextmenu', onContextMenu),
    );
  }

  // ─── HUD ───────────────────────────────────────────────────────────────────

  private installHud(): void {
    if (typeof document === 'undefined' || !document.body) return;

    const root = document.createElement('div');
    root.id = 'aurelia-voxel-hud';
    root.style.cssText = [
      'position:fixed',
      'inset:0',
      'pointer-events:none',
      'z-index:900',
      'font-family:ui-monospace,SFMono-Regular,Menlo,monospace',
      'color:#f4f4f4',
      'text-shadow:0 1px 2px rgba(0,0,0,.85)',
      'display:none',
    ].join(';');

    const slot = document.createElement('div');
    slot.style.cssText = [
      'position:absolute',
      'left:50%',
      'bottom:20px',
      'transform:translateX(-50%)',
      'min-width:150px',
      'padding:6px 14px 7px',
      'display:flex',
      'flex-direction:column',
      'align-items:center',
      'gap:3px',
      'background:rgba(0,0,0,.5)',
      'border:2px solid #f4f4f4',
      'border-radius:4px',
      'box-sizing:border-box',
    ].join(';');

    const title = document.createElement('div');
    title.style.cssText = 'font-size:9px;letter-spacing:2px;opacity:.7;';
    title.textContent = 'BLOCK SPAWNER';

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:13px;';
    const swatch = document.createElement('div');
    swatch.style.cssText = 'width:24px;height:24px;border:1px solid rgba(0,0,0,.6);';
    const name = document.createElement('div');
    name.style.cssText = 'font-size:12px;line-height:1;';
    const hint = document.createElement('div');
    hint.style.cssText = 'font-size:9px;opacity:.55;line-height:1;';
    hint.textContent = 'RMB bauen · X abbauen · ◀ ▶ Block · E crafting';

    row.appendChild(swatch);
    row.appendChild(name);
    slot.appendChild(title);
    slot.appendChild(row);
    slot.appendChild(hint);
    root.appendChild(slot);

    const info = document.createElement('div');
    info.style.cssText = 'position:absolute;left:16px;bottom:124px;font-size:11px;line-height:1.5;opacity:.9;white-space:pre;';
    root.appendChild(info);

    const toast = document.createElement('div');
    toast.style.cssText = [
      'position:absolute', 'left:50%', 'top:12%',
      'transform:translateX(-50%)', 'padding:6px 12px',
      'background:rgba(0,0,0,.72)', 'border:1px solid rgba(255,255,255,.22)',
      'border-radius:4px', 'font-size:12px', 'opacity:0',
      'transition:opacity .2s linear',
    ].join(';');
    root.appendChild(toast);

    document.body.appendChild(root);
    this.hud = root;
    this.hudInfo = info;
    this.hudBlockName = name;
    this.hudSwatch = swatch;
    this.toastEl = toast;

    this.installPanel(root);
  }

  private installPanel(root: HTMLElement): void {
    const panel = document.createElement('div');
    panel.id = 'aurelia-voxel-craft';
    panel.style.cssText = [
      'position:fixed', 'inset:0', 'display:none',
      'align-items:center', 'justify-content:center',
      'background:rgba(0,0,0,.55)', 'z-index:950',
      'font-family:ui-monospace,SFMono-Regular,Menlo,monospace', 'color:#f4f4f4',
    ].join(';');

    const win = document.createElement('div');
    win.style.cssText = [
      'display:flex', 'flex-direction:column', 'gap:12px', 'padding:18px',
      'background:rgba(14,14,16,.96)', 'border:1px solid rgba(255,255,255,.22)',
      'border-radius:6px', 'box-shadow:0 10px 40px rgba(0,0,0,.8)',
    ].join(';');

    const title = document.createElement('div');
    title.textContent = 'AURELIA CRAFTING  ·  E schließt';
    title.style.cssText = 'font-size:12px;letter-spacing:2px;opacity:.8;';
    win.appendChild(title);

    const top = document.createElement('div');
    top.style.cssText = 'display:flex;align-items:center;gap:16px;';

    const grid = document.createElement('div');
    grid.style.cssText = 'display:grid;grid-template-columns:repeat(3,48px);gap:4px;';
    for (let i = 0; i < 9; i++) {
      const cell = document.createElement('div');
      cell.style.cssText = CELL_STYLE;
      cell.addEventListener('mousedown', (event) => {
        event.preventDefault();
        this.onGridCellClick(i);
      });
      grid.appendChild(cell);
      this.gridCells.push(cell);
    }
    top.appendChild(grid);

    const arrow = document.createElement('div');
    arrow.textContent = '→';
    arrow.style.cssText = 'font-size:20px;opacity:.6;';
    top.appendChild(arrow);

    const result = document.createElement('div');
    result.style.cssText = `${CELL_STYLE};width:56px;height:56px;`;
    result.addEventListener('mousedown', (event) => {
      event.preventDefault();
      this.onResultClick();
    });
    top.appendChild(result);
    this.resultEl = result;
    win.appendChild(top);

    const label = document.createElement('div');
    label.textContent = 'INVENTORY';
    label.style.cssText = 'font-size:10px;letter-spacing:2px;opacity:.6;';
    win.appendChild(label);

    const bag = document.createElement('div');
    bag.style.cssText = 'display:grid;grid-template-columns:repeat(9,48px);gap:4px;';
    for (let i = 0; i < this.bag.size; i++) {
      const cell = document.createElement('div');
      cell.style.cssText = CELL_STYLE;
      cell.addEventListener('mousedown', (event) => {
        event.preventDefault();
        this.onBagCellClick(i);
      });
      bag.appendChild(cell);
      this.bagCells.push(cell);
    }
    win.appendChild(bag);

    panel.appendChild(win);
    document.body.appendChild(panel);
    this.panel = panel;
  }

  private refreshPanel(): void {
    this.craftDirty = false;

    this.gridCells.forEach((cell, index) => {
      renderItemCell(cell, this.craftGrid[Math.floor(index / 3)][index % 3]);
    });
    this.bagCells.forEach((cell, index) => {
      const stack = this.bag.getSlot(index);
      renderItemCell(cell, stack?.itemId ?? null, stack?.count);
    });

    const preview = previewCraft(this.craftGrid);
    if (this.resultEl) {
      renderItemCell(this.resultEl, preview?.match.result ?? null, preview?.match.count);
    }
  }

  private refreshHud(): void {
    if (!this.hud) return;
    this.hud.style.display = this.active ? 'block' : 'none';
    if (!this.active) return;

    const selected = this.selectedBlock();
    if (this.hudSwatch) this.hudSwatch.style.background = hexCss(getBlockDef(selected).colorSide);
    if (this.hudBlockName) {
      this.hudBlockName.textContent = `${getBlockDef(selected).label} (${this.paletteIndex + 1}/${this.palette.length})`;
    }
    if (this.hudInfo) {
      this.hudInfo.textContent = [
        `voxel structures ${this.layer.size}`,
        this.target
          ? `target ${this.target.isTerrain ? 'terrain' : getBlockDef(this.target.block).label} @ ${this.target.x}/${this.target.y}/${this.target.z}`
          : 'target —',
        this.craftOpen ? 'crafting open' : '',
      ].filter(Boolean).join('\n');
    }
  }

  private notify(message: string, seconds = 2.4): void {
    if (!this.toastEl) return;
    this.toastEl.textContent = message;
    this.toastEl.style.opacity = '1';
    this.toastTimer = seconds;
  }

  private updateToast(dt: number): void {
    if (this.toastTimer <= 0) return;
    this.toastTimer -= dt;
    if (this.toastTimer <= 0 && this.toastEl) this.toastEl.style.opacity = '0';
  }

  // ─── Diagnostics ───────────────────────────────────────────────────────────

  getDiagnostics(): Record<string, unknown> {
    return {
      active: this.active,
      structures: this.layer.size,
      selectedBlock: getBlockDef(this.selectedBlock()).label,
      paletteIndex: this.paletteIndex,
      target: this.target
        ? {
          x: this.target.x, y: this.target.y, z: this.target.z,
          block: this.target.block, isTerrain: this.target.isTerrain,
        }
        : null,
      craftOpen: this.craftOpen,
      gridBound: this.grid !== null,
      itemMappings: Object.keys(this.itemIdMap).length,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const dispose of this.disposers.splice(0)) dispose();
    this.highlight.dispose();
    this.layer.dispose();
    this.hud?.remove();
    this.hud = null;
    this.panel?.remove();
    this.panel = null;
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const CELL_STYLE = [
  'width:48px', 'height:48px', 'position:relative', 'box-sizing:border-box',
  'background:rgba(255,255,255,.06)', 'border:1px solid rgba(255,255,255,.18)',
  'border-radius:3px', 'cursor:pointer',
].join(';');

function hexCss(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}

function renderItemCell(cell: HTMLElement, itemId: ItemId | null, count?: number): void {
  cell.textContent = '';
  if (itemId === null) return;

  const label = itemLabel(itemId);
  const swatch = document.createElement('div');
  swatch.style.cssText = [
    'position:absolute', 'left:50%', 'top:50%',
    'transform:translate(-50%,-50%)', 'width:26px', 'height:26px',
    `background:${hexCss(itemColor(itemId))}`,
    'border:1px solid rgba(0,0,0,.55)', 'border-radius:2px',
  ].join(';');
  cell.appendChild(swatch);

  if (count !== undefined && count > 1) {
    const text = document.createElement('div');
    text.style.cssText = 'position:absolute;right:2px;bottom:1px;font-size:10px;font-weight:700;line-height:1;';
    text.textContent = String(count);
    cell.appendChild(text);
  }
  cell.title = label;
}

/** Block colour for a block item, tool colour otherwise. */
function itemColor(itemId: ItemId): number {
  const block = itemPlaceBlock(itemId);
  return block === null ? (getItemDef(itemId)?.color ?? 0x9aa0a6) : getBlockDef(block).colorSide;
}