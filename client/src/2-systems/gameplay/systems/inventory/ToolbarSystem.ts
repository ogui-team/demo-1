/**
 * ToolbarSystem — 5-slot quick-access hotbar (keys 1-5, mouse wheel).
 *
 *  ALL FIVE SLOTS ARE EQUAL. There is no reserved slot and no special item.
 *  Every slot is filled from the grid inventory with whatever the player
 *  actually owns, and switching between them switches between ordinary items.
 *
 *  WHY THE RESERVATION IS GONE. Slot 0 used to be hard-wired to the Gravity Gun
 *  because the physgun is the one catalog item with no `WeaponSystem` entry, and
 *  the toolbar needed a state meaning "nothing equipped, a tool is in hand". A
 *  hard-coded slot was the way to get one, and it cost ten coupled sites: the
 *  constructor, the inventory sync, the assignable-range helper, three
 *  eligibility and activation branches, the wheel predicate, the disable path
 *  and both physgun toggles all encoded the same one-off in a different form.
 *
 *  The state it was standing in for is free. A slot that holds a tool IS a tool
 *  in hand, the catalog's `type` already separates `weapon` from `misc`, and an
 *  item you do not own has no slot at all — so "equipped nothing" is simply the
 *  combination of a non-weapon item being active, and it falls out of the data
 *  rather than out of a slot index.
 *
 *  `setPhysGunEnabled` survives as a per-mode FILTER, which is what it was
 *  actually for: "this mode has no physgun" excludes the item, rather than
 *  reserving an empty slot beside it.
 *
 *  Implements RoutedInputHandler so InputRouter can slot it in the
 *  game-context chain BEFORE PlayController.
 */

import type { RoutedInputHandler } from '@engine/1-kernel/core/public-api';
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';
import type {
  InventoryGridManager,
  GridInventory,
  ItemInfo,
} from './InventoryGridManager';
import { gameBus, getContext, onContextChange } from '@engine/1-kernel/core/public-api';
import { OGUI, OGUI_MOTION, OGUI_RADIUS } from '@engine/2-systems/render/ui/OGUITheme';
import { GOLD_ITEM_ID, GOLD_BAG_ITEM_ID } from '@shared/contracts';
import { getGeneratedItemIconUrl } from '@engine/2-systems/render/ui/GeneratedItemTextures';
import { goldBagChargeFraction } from '../frontier/FrontierGroundDropSystem';
import { readFrontierItemMetadata } from '../frontier/FrontierLootContract';

// ── Constants ─────────────────────────────────────────────────────────────────

const SLOT_COUNT   = 5;
const CELL_SIZE    = 48;           // px, width & height
const CELL_GAP     = 4;            // px between cells
const PHYSGUN_ITEM = 'physgun_tool';
/**
 * Debounce window for hotkey slot switches, in ms.
 *
 * Rapidly tapping the same digit must not flip the same slot on and off in
 * consecutive frames. One timestamp per slot, so different keys stay
 * independent — pressing 1 then 2 immediately is two distinct intents.
 */
const HOTKEY_DEBOUNCE_MS = 150;
/**
 * The canonical `GOLD_ITEM_ID` used to be duplicated here as a bare literal,
 * because the only other definition lived in a 4-runtime economy service and a
 * 2-systems module importing upward breaks the layer order
 * `validate:architecture` enforces. So this file paid a duplicated constant to
 * stay inside its layer — and then `validate-domain-leakage` correctly reported
 * the growth when this comment mentioned that service by name.
 *
 * RESOLVED, and the resolution is why this note is worded the way it is. The
 * constant now lives in `packages/shared-contracts/src/gameplay/frontier-gold.ts`
 * beside the id list and the membership predicate. That package is layer-null,
 * so 2-systems, 4-runtime and the server all read the same declaration: there is
 * one list, three importers, and no duplicated string.
 *
 * Naming the service is deliberately avoided below, for the same reason the
 * duplicated literal was not acceptable. A comment that reaches across layers by
 * name is the same coupling in a form the compiler cannot see.
 */

/**
 * Elevation of the hotbar above the bottom edge.
 *
 * Sits above the health and ammo panels, which are anchored to the same bottom
 * gutter by the HUD, and above the engine hotkey strip, which occupies the
 * bottom 18px of the viewport. The number is here rather than inline so this
 * file and the hotkey strip cannot drift into overlapping.
 */
const TOOLBAR_BOTTOM = '34px';

/**
 * The catalog id of the gold bag the player throws.
 *
 * This is a TOOL, not currency, and that distinction is the whole reason it can
 * sit in a slot at all. Gold is a counter now and never enters a cell — but a
 * gold BAG is an object a player carries, and the frontier grants it as a
 * `misc` item that the toolbar's eligibility filter already accepts.
 *
 * The item is NOT the money. `GOLD_ITEM_ID` (the five coin denominations) is
 * excluded from the toolbar by id in `isEligibleToolbarItem`, and this is a
 * different id entirely: one item in a cell that spends gold from the counter.
 *
 * Id comes from shared contracts to keep toolbar/runtime parity.
 */

// ── Types ─────────────────────────────────────────────────────────────────────

export interface ToolbarSlot {
  index:      number;
  instanceId: string | null;
  itemId:     string | null;
}

type ActiveSlotCallback = (slot: ToolbarSlot) => void;

// ── Class ─────────────────────────────────────────────────────────────────────

/**
 * How a mode equips its starting kit.
 *
 * The toolbar no longer knows about the Gravity Gun. It knows that a mode may
 * hand the player a tool before the bar is populated, which is the ordinary
 * case for any starting item and not a physgun-specific fact.
 */
export interface ToolbarOptions {
  /**
   * Item ids granted into the grid when the toolbar is enabled, if the player
   * does not already have them.
   *
   * This is what the slot-0 reservation used to be, in the only form that was
   * ever true: the player always has a physgun. The difference is that the item
   * now arrives as a real grid item — it occupies an ordinary slot, it can be
   * pinned, it can be dropped, it can be missing, and it is filtered out
   * entirely when `setPhysGunEnabled(false)` says this mode has no such tool.
   *
   * Empty by default. A toolbar that invented a tool nobody declared is exactly
   * the behaviour this refactor removed, so the mode has to say so.
   */
  startingToolItemIds?: readonly string[];
}

export class ToolbarSystem implements RoutedInputHandler {
  private manager: InventoryGridManager;

  private slots: ToolbarSlot[] = Array.from({ length: SLOT_COUNT }, (_, i) => ({
    index: i, instanceId: null, itemId: null,
  }));
  private activeIndex = 0;
  private preferredActiveItemId: string | null = (() => {
    try { return window.localStorage?.getItem('nexus-toolbar-active-item-v1') || null; } catch { return null; }
  })();

  private physGunActivate:   (() => void) | null = null;
  private physGunDeactivate: (() => void) | null = null;
  /**
   * The tool ITEM the player currently holds, or null when a weapon is.
   *
   * Keyed by item, not by slot. It used to be "is index 0 active", which meant
   * the grab physics was wired to a number on the toolbar rather than to what
   * the player picked up, and every future tool would have needed the same
   * index test. Now the callback fires when the held ITEM changes, so a mode
   * that grants a second tool needs no change here at all.
   */
  private activeToolItemId: string | null = null;

  private activeSlotCallbacks: ActiveSlotCallback[] = [];
  private cooldownProvider: ((slot: ToolbarSlot) => number) | null = null;
  private physGunEnabled = true;
  private readonly pinnedSlotInstanceIds = new Map<number, string>();
  private dragHoverIndex: number | null = null;

  // DOM
  private container: HTMLDivElement | null = null;
  private cells:     HTMLDivElement[]      = [];

  // onChange subscription cancel fn
  private unsubInventory: (() => void) | null = null;
  /**
   * One-shot `INVENTORY_READY` subscription, held only while the grid is still
   * empty at `enable()` time and cleared the moment it fires. `null` otherwise,
   * so there is never a listener left parked on a disabled toolbar.
   */
  private unsubInventoryReady: (() => void) | null = null;

  private enabled = false;
  /**
   * Last press timestamp per slot index, for hotkey debounce.
   *
   * Pressing the same digit within `HOTKEY_DEBOUNCE_MS` is treated as bounce
   * and ignored. Different slots are independent, so 1→2 in quick succession
   * still switches twice.
   */
  private _lastKeyPressBySlot = new Map<number, number>();
  /**
   * Cooldown bar and fill per slot, held by reference for the per-frame path.
   *
   * Parallel to `cells` and written at the same moment, so they cannot drift out
   * of step with it — and both are emptied together in `_destroyDOM`.
   */
  private readonly _cooldownBars: HTMLElement[] = [];
  private readonly _cooldownFills: HTMLDivElement[] = [];
  /**
   * The last percentage written to each fill, as a number.
   *
   * The reason an idle hotbar costs ZERO DOM writes per frame. A cooldown fraction
   * only moves while something is actually on cooldown, but the loop still runs
   * every frame; without this comparison it would reassign the same `width` to
   * five elements sixty times a second, which dirties style for no visible change.
   * `-1` rather than `0`, so a real 0% is written once on the first frame.
   */
  private readonly _cooldownPercents: number[] = new Array<number>(SLOT_COUNT).fill(-1);
  /** Last opacity written to each bar, for the same reason. */
  private readonly _cooldownOpacities: string[] = new Array<string>(SLOT_COUNT).fill('');

  /**
   * Satchel bar: one fill bar above the toolbar showing backpack fill level.
   *
   * Mirror of the HUD's satchel bar but placed directly above the hotbar so the
   * player sees fill level at a glance without opening the inventory panel.
   * Injected as a provider thunk, same discipline as the cooldown provider —
   * 2-systems stays below the GAS layer that owns satchel data.
   */
  private _satchelProvider: (() => { fill: number; count: number; capacity: number } | null) | null = null;
  private _satchelBarEl: HTMLDivElement | null = null;
  private _satchelFillEl: HTMLDivElement | null = null;
  private _satchelLabelEl: HTMLDivElement | null = null;
  private _satchelTextEl: HTMLDivElement | null = null;
  /** Last percentage written to the satchel fill, for change detection. */
  private _satchelLastPercent = -1;
  /** Last opacity written to the satchel bar, for change detection. */
  private _satchelLastOpacity = '';
  /** Last count/capacity text written to the satchel bar, for change detection. */
  private _satchelLastText = '';
  /**
   * Whether the bar is ON SCREEN. Separate from `enabled` because they answer
   * different questions: `enabled` is "does this toolbar exist and own a
   * loadout", `visible` is "should the player be looking at it right now".
   *
   * They came apart because the main menu sets the input context to `'ui'` and
   * nothing ever unset it outside play — the bar was mounted once at bootstrap
   * and stayed mounted through the menu, the level list and the settings panel.
   * Folding the menu into `disable()` would fix the pixels and cost the loadout:
   * `disable` clears every slot, the pins and the active index, so closing the
   * menu would hand the player back an empty hotbar and a re-granted tool.
   */
  private visible = true;
  /**
   * Element the bar currently lives in, or null for the floating HUD position.
   *
   * The bar is ONE element, never two. The inventory panel docks it by handing
   * over an element; the same `#ogui-toolbar` node that sits above the hotkey
   * strip is moved into the panel's footer and moved back on close. A second
   * copy would be two sources of truth for one loadout, and the copy inside the
   * panel would be the one nobody drags items onto.
   *
   * Held independently of `container` on purpose: the panel docks BEFORE the
   * toolbar is enabled, and `enable()` is what builds the DOM. Remembering the
   * host means the bar is created straight into the dock instead of appearing
   * at the bottom of the screen for a frame first.
   */
  private dockHost: HTMLElement | null = null;
  /**
   * Context subscription, held only while enabled.
   *
   * Same discipline as `unsubInventory`: a listener left parked on a torn-down
   * toolbar is a toolbar that outlives its own DOM.
   */
  private unsubContext: (() => void) | null = null;
  private unsubModeStarted: (() => void) | null = null;
  private readonly startingToolItemIds: readonly string[];

  /**
   * The equipped weapon as of the last inventory sync.
   *
   * Stored on the instance because "did the loadout change" cannot be answered
   * inside a single call: `inv` is the same object throughout, so comparing its
   * `equippedWeapon` to itself is a tautology. This is the only place the
   * previous state survives to be compared against.
   *
   * Reset in `disable()` for the same reason: a mode switch hands out a different
   * loadout, so a value carried across a mode boundary could suppress the very
   * first equip of the new one.
   */
  private lastSyncedEquippedInstanceId: string | null = null;

  constructor(manager: InventoryGridManager, options: ToolbarOptions = {}) {
    this.manager = manager;
    this.startingToolItemIds = options.startingToolItemIds ?? [];
    // No slot is seeded here on purpose. Every slot starts empty and is filled
    // from the inventory, which is why the physgun is an ordinary item now: it
    // appears because the mode declares it in `startingToolItemIds`, and it
    // disappears when it is not declared — instead of being painted into slot 0
    // whether the player owns it or not.
  }

  /**
   * Grants the mode's declared starting tools, if they are missing.
   *
   * Runs on `enable()`, before the inventory seed, so a fresh session shows them
   * on the first sync rather than a moment later. Idempotent: it asks the grid
   * what it already holds instead of trusting a flag, so re-enabling on a mode
   * switch does not hand out a second physgun.
   *
   * A grid that refuses the add (full, or the id is unknown) is not an error
   * here. `addItemLocal` returns 0 and the bar simply comes up without the item,
   * which is the same outcome as a mode that declared a tool it does not have.
   */
  private grantStartingTools(): void {
    if (this.startingToolItemIds.length === 0) return;
    const held = new Set((this.manager.getInventory()?.items ?? []).map((item) => item.itemId));
    for (const itemId of this.startingToolItemIds) {
      if (held.has(itemId)) continue;
      this.manager.addItemLocal(itemId, 1);
    }
  }

  // ── Public API ────────────────────────────────────────────────────────────

  enable(): void {
    if (this.enabled) return;
    this.enabled = true;
    console.log('[ToolbarSystem] Enabling toolbar...');
    this._buildDOM();
    // Two independent ways to learn that the bar is wanted, because either one
    // alone has a hole the other covers.
    //
    // The input context is the direct answer: `MainMenu.show()` sets `'ui'` and
    // `hide()` restores the authoritative one, so this is exactly "a modal is
    // open". It cannot re-show the bar on its own after a launch, because the
    // launch path hides the menu with `preserveInputContext` — play is expected
    // to claim the context, and on a same-mode relaunch `ModeManager.applyMode`
    // early-outs without re-asserting it.
    //
    // `gameModeStarted` closes that hole: a mode can only activate from a launch,
    // and a launch only happens after the menu hid itself, so this cannot fire
    // with a menu on screen.
    // Only the GAME context shows the bar.
    //
    // `next !== 'ui'` used to be the rule, which admits the `editor` context —
    // so opening the map editor put a gameplay hotbar across the bottom of the
    // viewport, overlapping the dock. Nothing in the editor is playable, and
    // its own Spawn Library is the way to put something in the world, so the
    // bar is pure noise there.
    //
    // Enumerated positively rather than as `!== 'ui'` for the same reason
    // `getContextRaycastLayers` enumerates: a new context added later should
    // default to NOT showing gameplay chrome, not inherit it silently.
    const isGameplayContext = (context: string): boolean => context === 'game';
    this.unsubContext = onContextChange((next) => this.setVisible(isGameplayContext(next)));
    this.unsubModeStarted = gameBus.on('gameModeStarted', () => this.setVisible(true));
    // Applied immediately, because the menu is already open at bootstrap — the
    // toolbar is constructed and enabled from the same pass that shows the menu.
    this.setVisible(isGameplayContext(getContext()));
    // BEFORE the inventory seed, so a session that has just started comes up
    // with the mode's declared tools already in it rather than filling in a
    // moment later — and before `onChange` is attached, so the grant does not
    // race the subscription that would have to catch it.
    this.grantStartingTools();
    // Do not auto-select physgun on toolbar enable.
    // Inventory sync will choose a real equipped weapon if available.
    console.log('[ToolbarSystem] Subscribing to inventory changes');
    this.unsubInventory = this.manager.onChange((inv) => {
      console.log(`[ToolbarSystem] Inventory changed - syncing ${inv.items.length} items to toolbar`);
      this._syncFromInventory(inv);
    });
    // Seed from current inventory if already loaded
    const inv = this.manager.getInventory();
    if (inv) {
      console.log(`[ToolbarSystem] Current inventory has ${inv.items.length} items, seeding toolbar`);
      this._syncFromInventory(inv);
    } else {
      // Not an error, and not something to warn about. The launch path fills
      // the grid asynchronously (`InventoryGridManager.initOffline`), so the
      // toolbar is routinely enabled BEFORE the inventory exists — the state
      // resolves itself a moment later.
      //
      // The `onChange` subscription above already covers every subsequent
      // mutation, but `INVENTORY_READY` is what marks the FIRST population and
      // that event is not replayed or buffered, so a toolbar enabled after the
      // launch but before the grid filled would never get its seed. `once`
      // self-removes on fire, so this cannot outlive the first load.
      this.unsubInventoryReady = gameBus.once('INVENTORY_READY', () => {
        this.unsubInventoryReady = null;
        if (!this.enabled) return;
        const ready = this.manager.getInventory();
        if (!ready) return;
        console.log(`[ToolbarSystem] Inventory ready - syncing ${ready.items.length} items to toolbar`);
        this._syncFromInventory(ready);
      });
    }
    gameBus.emit('stateMutation', {
      source: 'ToolbarSystem',
      path: 'toolbar.enabled',
      changedCount: 1,
    });
  }

  disable(): void {
    if (!this.enabled) return;
    this.enabled = false;
    // Released here, ahead of the DOM teardown below. The early-out above is
    // safe for these two and only because `enable()` is the sole place that
    // attaches them and it early-outs when already enabled — so a live listener
    // implies `enabled` was true on entry, and this line is always reached.
    if (this.unsubContext) { this.unsubContext(); this.unsubContext = null; }
    if (this.unsubModeStarted) { this.unsubModeStarted(); this.unsubModeStarted = null; }
    // The loadout memory is cleared UNCONDITIONALLY, before the early-out can
    // skip it — and this method can be reached with `enabled` already false.
    //
    // `_syncFromInventory` is public-reachable through `assignInstanceToSlot`
    // and `setPhysGunEnabled`, neither of which checks `enabled`, so it can run
    // against a disabled toolbar and rewrite this field. If a later `enable()`
    // then read a value left over from before the mode switch, its first sync
    // would compare a loadout against itself, find no change, and decline to
    // follow the new one.
    this.lastSyncedEquippedInstanceId = null;
    // Unsubscribe
    if (this.unsubInventory) { this.unsubInventory(); this.unsubInventory = null; }
    // Drop the pending INVENTORY_READY hook too: a toolbar that is disabled
    // before the grid fills must not sync itself back to life.
    if (this.unsubInventoryReady) { this.unsubInventoryReady(); this.unsubInventoryReady = null; }
    // Drop whatever tool was in hand. Keyed on the held ITEM, because that is
    // what the grab physics is actually bound to; the old `activeIndex === 0`
    // test released the physgun only when slot zero was active, which left the
    // grab mode live whenever the same tool sat in another slot.
    if (this.activeToolItemId !== null) {
      this.activeToolItemId = null;
      this.physGunDeactivate?.();
    }
    // Destroy DOM
    this._destroyDOM();
    // Clear EVERY slot. This looped from 1 because slot 0 was a constant; with
    // no reserved slot there is no reason for any of them to survive teardown,
    // and a stale icon in a disabled toolbar reads as a broken loadout.
    for (let i = 0; i < SLOT_COUNT; i++) {
      this.slots[i].instanceId = null;
      this.slots[i].itemId     = null;
    }
    this.pinnedSlotInstanceIds.clear();
    this.activeIndex = 0;
    gameBus.emit('stateMutation', {
      source: 'ToolbarSystem',
      path: 'toolbar.enabled',
      changedCount: 1,
    });
  }

  /**
   * The per-frame half of the repaint: the cooldown meters, and nothing else.
   *
   * THIS IS THE ONLY PART OF THE BAR THAT IS TIME-DEPENDENT, and the split is
   * what makes registering this system with the engine tick affordable.
   *
   * `_renderCells` is the full repaint: borders, background, box-shadow, the
   * 2px lift on the active cell, the key digit, the icon URL, the empty-slot
   * dimming. All of that is EVENT state — it changes when the loadout changes,
   * the selection moves, the pointer enters or leaves — and the events that move
   * it are already subscribed. Re-deriving it sixty times a second would mean
   * about a hundred style writes per frame on properties that invalidate paint
   * (border, box-shadow, transform), plus ten `querySelector` calls, in exchange
   * for nothing: the values would be identical.
   *
   * The cooldown fraction is the exception. It comes from the ability system and
   * moves on a clock, so an event can never carry it — which is exactly why it
   * did not animate before this system was registered anywhere in the live
   * build, and why the fix is a per-frame path rather than one more event.
   */
  update(_dt: number): void {
    if (!this.enabled) return;
    this._renderCooldowns();
  }

  /**
   * Shows or hides the bar WITHOUT touching its state.
   *
   * Presentation only, and that restriction is the whole point. `disable()` is
   * the teardown — it unsubscribes, empties every slot, drops the pins and
   * resets the active index — so using it for "the menu is open" would throw
   * away the loadout every time the player checks the settings and comes back.
   * `display: none` costs nothing and keeps the slots exactly as they were.
   *
   * `pointerEvents` goes with it. The bar is `pointer-events: none` at the
   * wrapper and `auto` on each cell, so a hidden bar that kept its cell hit
   * testing would still swallow clicks aimed at the menu underneath.
   */
  setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    const container = this.container;
    if (!container) return;
    container.style.display = visible ? 'flex' : 'none';
    for (const cell of this.cells) {
      cell.style.pointerEvents = visible ? 'auto' : 'none';
    }
    // The satchel bar rides the same visibility as the toolbar — hidden together,
    // shown together.
    const satchel = this._satchelBarEl;
    if (satchel) satchel.style.display = visible ? 'flex' : 'none';
    // Hover state belongs to the previous frame's pointer. Re-rendering makes the
    // border match the new reality instead of freezing a highlight the player can
    // no longer see the cause of.
    if (visible) {
      this._renderCells();
      this._renderSatchelBar();
    }
  }

  isVisible(): boolean {
    return this.visible;
  }

  /**
   * Moves the bar into `host`, or back to the bottom of the viewport for null.
   *
   * Nothing else in this class cares where the bar lives, and that is the reason
   * this is one method rather than a mount/unmount pair: `getSlotIndexAtPoint`
   * hit-tests `getBoundingClientRect()` in viewport coordinates, the cell
   * listeners are bound per-cell rather than to the wrapper, `_renderCells`
   * reaches only into each cell's own descendants, and `_destroyDOM` uses
   * `remove()`, which is parent-agnostic. The single parent assumption in the
   * whole file was the `document.body.appendChild` this replaces.
   *
   * What DOES have to change is placement. `position: fixed` resolves against
   * the viewport, and no ancestor of the inventory panel establishes a
   * containing block, so a docked bar left on `fixed; bottom: 26px; left: 50%`
   * would hover over the bottom of the SCREEN while claiming to be in the
   * panel. Hence `_applyContainerPlacement`, which is the whole difference
   * between docked and floating.
   *
   * Safe to call when the bar has not been built: the host is remembered and
   * `_buildDOM` honours it. Safe to call with the host it already has.
   */
  setDockHost(host: HTMLElement | null): void {
    if (this.dockHost === host) return;
    this.dockHost = host;
    const container = this.container;
    if (container === null) return;
    // Append first, restyle second. Re-parenting an element that is still
    // `position: fixed; left: 50%` inside the panel would flash it across the
    // screen before the placement swap lands.
    const resolvedHost = host ?? document.body;
    resolvedHost.appendChild(container);
    if (this._satchelBarEl && this._satchelBarEl.parentElement !== resolvedHost) {
      resolvedHost.appendChild(this._satchelBarEl);
    }
    this._applyContainerPlacement();
    this._applySatchelBarPlacement();
  }

  /** True while the bar is docked rather than floating over the HUD. */
  isDocked(): boolean {
    return this.dockHost !== null;
  }

  destroy(): void {
    this.disable();
    this.activeSlotCallbacks = [];
  }

  /**
   * Provide callbacks so the toolbar can activate / deactivate the PhysGun
   * when slot 0 is selected / deselected.
   */
  setPhysGunCallbacks(activate: () => void, deactivate: () => void): void {
    this.physGunActivate   = activate;
    this.physGunDeactivate = deactivate;
  }

  /**
   * Where a gold-bag toss goes. Receives the CHARGE FRACTION it was thrown with.
   *
   * Injected rather than imported, for the same reason the physgun callbacks are:
   * this system is 2-systems and the object-creating world authority is 4-runtime,
   * so reaching up for it would break the layer order `validate:architecture`
   * enforces. The mode wires it, and a mode with no world to throw into leaves it
   * null — which makes a click a no-op rather than a crash.
   *
   * The fraction and not the gold amount, deliberately. The mode owns the purse
   * (`getGold()`), the aim point and the call to `throwGoldBag`; this system owns
   * only how long the button was held. Splitting it that way is what lets the
   * charge be tested with a fake clock and no world at all.
   */
  goldBagToss: ((chargedFraction: number) => void) | null = null;

  /**
   * Subscribe to active-slot changes.  Fired on every slot switch.
   * Returns an unsubscribe function.
   */
  onActiveSlotChange(cb: ActiveSlotCallback): () => void {
    this.activeSlotCallbacks.push(cb);
    return () => {
      this.activeSlotCallbacks = this.activeSlotCallbacks.filter((c) => c !== cb);
    };
  }

  getActiveSlot(): ToolbarSlot { return this.slots[this.activeIndex]; }

  /** Label of the active slot's item, resolved through the catalog. */
  getActiveSlotLabel(): string {
    const slot = this.slots[this.activeIndex];
    if (!slot?.itemId) return '';
    const info = this.manager.getCatalog().get(slot.itemId);
    return info?.label ?? slot.itemId;
  }

  /** Whether the active slot holds a weapon (vs a tool/misc item). */
  isActiveWeapon(): boolean {
    const itemId = this.slots[this.activeIndex]?.itemId;
    if (!itemId) return false;
    return this.catalogTypeOf(itemId) === 'weapon';
  }

  getCatalog(): Map<string, { label?: string }> {
    return this.manager.getCatalog() as Map<string, { label?: string }>;
  }

  setCooldownProvider(provider: (slot: ToolbarSlot) => number): void {
    this.cooldownProvider = provider;
  }

  /**
   * Inject a satchel provider so the toolbar can draw a fill bar above itself.
   *
   * Same thunk discipline as `setCooldownProvider`: 2-systems stays below GAS,
   * so the provider is called at tick time rather than captured at registration.
   */
  setSatchelProvider(provider: () => { fill: number; count: number; capacity: number } | null): void {
    this._satchelProvider = provider;
  }

  selectSlotWithItem(itemId: string): boolean {
    const index = this.slots.findIndex((slot) => slot.itemId === itemId);
    if (index < 0) {
      return false;
    }
    this._activateSlot(index);
    return true;
  }

  selectFirstAvailableSlot(preferredItemIds: readonly string[] = []): boolean {
    for (const itemId of preferredItemIds) {
      if (this.selectSlotWithItem(itemId)) {
        return true;
      }
    }

    // First slot holding anything, in bar order. This used to skip index 0 and
    // fall back to it only for the physgun, which is the residue of the era when
    // slot 0 was reserved: "the first WEAPON" and "slot 0" were different things
    // and the distinction outlived the reservation. With no reserved slot, a
    // weapon sitting in slot 0 is now skipped by a filter that reads as arbitrary
    // — the player presses a key to equip and the toolbar picks a different gun.
    const fallback = this.slots.find((slot) => !!slot.itemId);
    if (!fallback?.itemId) {
      return false;
    }

    this._activateSlot(fallback.index);
    return true;
  }

  getSlotIndexAtPoint(clientX: number, clientY: number): number | null {
    if (!this.enabled || !this.container) {
      return null;
    }

    for (let index = 0; index < this.cells.length; index++) {
      const cell = this.cells[index];
      const rect = cell?.getBoundingClientRect();
      if (!rect) {
        continue;
      }

      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return index;
      }
    }

    return null;
  }

  /**
 * The pin map as it stands, for a caller that has to send it somewhere.
 *
 * Exposed because the pins are now a server fact: whoever owns the transport needs
 * the complete map on every change, and reading it out of a private field from
 * outside would be the kind of arrangement that quietly stops being the truth.
 */
getPins(): Record<string, string> {
  return Object.fromEntries(this.pinnedSlotInstanceIds);
}

canAssignInstanceToSlot(instanceId: string, slotIndex: number): boolean {
    if (!this.canAssignToSlotIndex(slotIndex)) {
      return false;
    }

    const item = this.manager.getItem(instanceId);
    if (!item) {
      return false;
    }

    return this.isEligibleToolbarItem(item.itemId);
  }

  assignInstanceToSlot(instanceId: string, slotIndex: number): boolean {
    if (!this.canAssignInstanceToSlot(instanceId, slotIndex)) {
      return false;
    }

    for (const [index, pinnedInstanceId] of [...this.pinnedSlotInstanceIds.entries()]) {
      if (index === slotIndex || pinnedInstanceId === instanceId) {
        this.pinnedSlotInstanceIds.delete(index);
      }
    }

    this.pinnedSlotInstanceIds.set(slotIndex, instanceId);
    // Into the INVENTORY DOCUMENT, not just into this map — and that is the whole
    // subtlety. `_syncFromInventory` below now adopts `inv.toolbarPins`, so a pin
    // that lived only in `pinnedSlotInstanceIds` would be wiped by the very next
    // re-sync: set it, read it back, gone. Writing the document first is what makes
    // the two agree.
    //
    // The manager owns the transport and the optimistic write; the toolbar owns the
    // arrangement. An `onPinsChanged` callback was the alternative and it was
    // wrong twice over: it made the toolbar's own consistency depend on whether the
    // caller had remembered to wire it, and it needed the hook to be handed the map
    // the document had to be given anyway.
    this.manager.sendToolbarPins(this.getPins());

    const inventory = this.manager.getInventory();
    if (inventory) {
      this._syncFromInventory(inventory);
    } else {
      this._renderCells();
    }

    return true;
  }

  setDragHoverSlot(slotIndex: number | null): void {
    const normalized = slotIndex !== null && this.canAssignToSlotIndex(slotIndex)
      ? slotIndex
      : null;
    if (this.dragHoverIndex === normalized) {
      return;
    }

    this.dragHoverIndex = normalized;
    this._renderCells();
  }

  /**
   * Whether this mode offers the Gravity Gun at all.
   *
   * A FILTER, not a reservation. Turning it off means "the physgun is not part of
   * this mode's kit", so the item becomes ineligible and a re-sync removes it
   * from whatever slot it was in — the way any other unavailable item leaves.
   * It used to mean "empty out slot zero and keep it empty", which is why
   * turning the tool off still left a reserved hole in the bar.
   *
   * Freeplay enables it; competitive/specialized modes disable it.
   *
   * The physgun IS hotbar-eligible (see `isEligibleToolbarItem`), so when a
   * mode enables it the next inventory sync re-admits it to any open slot.
   * What it still owns is the held-tool state: a session that was mid-grab
   * when the mode switched must release the grab, or the player keeps the
   * physics tool in a mode that has no use for it. That release is the reason
   * this method stays.
   */
  setPhysGunEnabled(enabled: boolean): void {
    if (this.physGunEnabled === enabled) return;
    this.physGunEnabled = enabled;
    if (!enabled) {
      // Release it FIRST, while the held item is still known, then let the
      // re-sync remove the slot. Reversing those two leaves the grab mode live
      // with nothing in hand to release it.
      if (this.activeToolItemId === PHYSGUN_ITEM) {
        this.activeToolItemId = null;
        this.physGunDeactivate?.();
      }
      const inventory = this.manager.getInventory();
      if (inventory) {
        this._syncFromInventory(inventory);
      }
      this.selectFirstAvailableSlot();
    }
    this._renderCells();
  }

  /**
   * Remove the physgun from slot 0 and switch to the first available weapon.
   * Call when entering a mode where physgun should not be accessible (e.g. horde).
   */
  clearPhysGunSlot(): void {
    this.setPhysGunEnabled(false);
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      status: this.enabled ? 'active' : 'idle',
      active: this.enabled,
      metrics: {
        activeIndex: this.activeIndex,
        // Reported next to `active` because the bug this fixed was invisible to
        // both: an enabled, populated toolbar that simply was not on screen.
        visible: this.visible,
        inputContext: getContext(),
        loadedSlots: this.slots.filter((slot) => !!slot.itemId).length,
        activeItemId: this.slots[this.activeIndex]?.itemId ?? null,
        equippedItemIds: this.slots.map((slot) => slot.itemId),
        // True while enabled but still waiting for the first INVENTORY_READY.
        awaitingInventory: this.unsubInventoryReady !== null,
      },
    };
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  // ── RoutedInputHandler ───────────────────────────────────────────────────

  handleKeyDown(event: KeyboardEvent): boolean {
    if (!this.enabled) return false;
    // The digit keys answer to the SLOT bindings, not to a literal 1-5. A
    // player who moves "weapon slot 3" onto a mouse button (or another key)
    // still selects slot 3, and nothing else in this file has to know.
    for (let slot = 1; slot <= SLOT_COUNT; slot += 1) {
      if (isActionBindingActive(event, `slot_${slot}`)) {
        const index = slot - 1;
        const now = performance.now();
        const last = this._lastKeyPressBySlot.get(index);
        if (last !== undefined && now - last < HOTKEY_DEBOUNCE_MS) return true;
        this._lastKeyPressBySlot.set(index, now);
        // Plan M4: "hotkey re-equip debounce (ignore if slot active)" — pressing
        // the key for the already-active slot is a no-op, so a player can't
        // re-trigger the same slot's equip on a stray repeat.
        if (this.activeIndex === index) return true;
        this._activateSlot(index);
        return true;
      }
    }
    return false;
  }

  /**
   * Mouse wheel cycles the active slot, same ownership as the number keys.
   *
   * The wheel used to fall through to `combatSystem.handleWheel`, which calls
   * `InventorySystem.quickSwap` — a DIFFERENT store than this toolbar. That one
   * holds the ECS `PlayerInventoryComponent` slots, which the offline/Aurelia
   * loadout never populates (it seeds `InventoryGridManager` instead), so
   * `quickSwap` saw `slots.length === 0` and returned false. It also has no
   * path to `onActiveSlotChange`, i.e. to `WeaponSystem.equip` and the viewmodel.
   * This handler keeps one owner for "which slot is active".
   *
    * Steps to the next/previous slot that actually holds an item. `!!itemId` is
    * exactly the predicate `_activateSlot` accepts, and it used to need a
    * footnote explaining why index 0 was exempt from the other half of that
    * rule. Every slot is now identical, so the one predicate is the whole
    * condition. No allocation.
   */
  handleWheel(event: WheelEvent): boolean {
    if (!this.enabled) return false;
    if (event.deltaY === 0) return false;

    const direction: 1 | -1 = event.deltaY > 0 ? 1 : -1;
    const count = this.slots.length;
    for (let step = 1; step < count; step++) {
      const candidate = (((this.activeIndex + direction * step) % count) + count) % count;
      if (!this.slots[candidate].itemId) continue;
      this._activateSlot(candidate);
      return true;
    }
    return false;
  }

  // ── Private — State ──────────────────────────────────────────────────────

  private _activateSlot(index: number): void {
    if (index < 0 || index >= SLOT_COUNT) return;
    // Already active: no-op. Prevents redundant re-render + callback fire when
    // the same slot is re-selected via key, wheel, or drag.
    if (this.activeIndex === index) return;
    const targetSlot = this.slots[index];
    if (!targetSlot?.itemId) {
      console.warn(`[ToolbarSystem] Cannot select empty slot ${index}`);
      return;
    }

    this.activeIndex = index;

    // Remember the held item across reloads. Persisted by item id (not slot
    // index) because slots are rebuilt from inventory on every sync, so an
    // index would point at a different item after a reload.
    this.preferredActiveItemId = targetSlot.itemId;
    try {
      if (targetSlot.itemId) {
        window.localStorage?.setItem('nexus-toolbar-active-item-v1', targetSlot.itemId);
      } else {
        window.localStorage?.removeItem('nexus-toolbar-active-item-v1');
      }
    } catch {
      // Best effort only.
    }

    // Tool state follows the ITEM, so moving the same tool between slots does
    // nothing (correct) and picking up a different tool in slot 4 works
    // (previously impossible — only slot 0 could ever hold one).
    const nextToolItemId = this.isToolItemId(targetSlot.itemId) ? targetSlot.itemId : null;
    if (nextToolItemId !== this.activeToolItemId) {
      if (this.activeToolItemId !== null) this.physGunDeactivate?.();
      this.activeToolItemId = nextToolItemId;
      if (nextToolItemId !== null) this.physGunActivate?.();
    }

    this._renderCells();

    for (const cb of this.activeSlotCallbacks) {
      try { cb(targetSlot); } catch { /* never crash main loop */ }
    }
    gameBus.emit('stateMutation', {
      source: 'ToolbarSystem',
      path: 'toolbar.activeSlot',
      changedCount: 1,
    });
  }

  /**
   * Called on every inventory change.  Fills slots 1-4 with weapons/tools
   * from the inventory, removing items that are no longer present.
   */
  private _syncFromInventory(inv: GridInventory): void {
    // This method runs on EVERY inventory mutation, and on the frontier most
    // mutations are gold: `DUMMY_ENEMY_KILLED` pays a kill reward into the same
    // grid, which fires `onChange`, which lands here. So "the inventory changed"
    // carries almost no information — but it was being read as "the loadout
    // changed", and the player was thrown back onto the equipped weapon after
    // every single kill.
    //
    // WHICH LOADOUT, THOUGH, is answered by a field rather than by comparing
    // `inv` to itself. An earlier version captured `inv.equippedWeapon` at the
    // top of this function and compared it to `inv.equippedWeapon` at the
    // bottom — the same object, the same property, never reassigned in between,
    // so the test was tautologically false and the guard it fed never fired.
    // A false guarantee is worse than no guard: the comment above promised the
    // slot would hold and it did not.
    //
    // The first call sees `null` and therefore reports a change, which is correct
    // — a toolbar with a loadout arriving should follow it.
    const previousEquippedInstanceId = this.lastSyncedEquippedInstanceId;
    this.lastSyncedEquippedInstanceId = inv.equippedWeapon ?? null;
    const presentIds = new Set(inv.items.map((i) => i.instanceId));
    // Capture the ACTIVE slot's instance BEFORE the rebuild below clears every
    // slot. The post-rebuild `activeMissing` check used to read the slot after
    // it had been rebuilt from present items only, so it could never be true —
    // a dropped active item was undetectable. Capture-first is the only honest
    // version of that check.
    const previousActiveInstanceId = this.slots[this.activeIndex]?.instanceId ?? null;

    // The pin map is a SERVER FACT, so the sync is what tells this toolbar where
    // the player's pins are. Before this, the map was written here and nowhere
    // else, which is precisely why the arrangement reset to inventory order on
    // every reconnect.
    //
    // ADOPTED WHOLESALE, not merged. Merging is what makes a pin the client already
    // dropped keep coming back: the server's map is the answer to "what are my
    // pins", and a map the server has no record of is a pin this client invented.
    for (const index of [...this.pinnedSlotInstanceIds.keys()]) {
      this.pinnedSlotInstanceIds.delete(index);
    }
    for (const [rawIndex, instanceId] of Object.entries(inv.toolbarPins ?? {})) {
      const index = Number(rawIndex);
      if (!Number.isInteger(index) || index < 0) continue;
      this.pinnedSlotInstanceIds.set(index, instanceId);
    }

    for (const [index, instanceId] of [...this.pinnedSlotInstanceIds.entries()]) {
      if (!presentIds.has(instanceId) || !this.canAssignToSlotIndex(index)) {
        this.pinnedSlotInstanceIds.delete(index);
      }
    }

    const slotStartIndex = this.getEquippableSlotStartIndex();
    for (let i = slotStartIndex; i < SLOT_COUNT; i++) {
      this.slots[i].instanceId = null;
      this.slots[i].itemId = null;
    }

    const eligibleItems = inv.items.filter((item) => this.isEligibleToolbarItem(item.itemId));
    const itemByInstanceId = new Map(eligibleItems.map((item) => [item.instanceId, item] as const));
    const slottedInstanceIds = new Set<string>();

    for (const [index, instanceId] of [...this.pinnedSlotInstanceIds.entries()].sort((a, b) => a[0] - b[0])) {
      const item = itemByInstanceId.get(instanceId);
      if (!item || !this.canAssignToSlotIndex(index)) {
        continue;
      }

      this.slots[index].instanceId = item.instanceId;
      this.slots[index].itemId = item.itemId;
      slottedInstanceIds.add(item.instanceId);
    }

    for (const item of eligibleItems) {
      if (slottedInstanceIds.has(item.instanceId)) {
        continue;
      }

      const emptySlot = this.slots.find((slot) => this.canAssignToSlotIndex(slot.index) && slot.instanceId === null);
      if (!emptySlot) {
        break;
      }

      emptySlot.instanceId = item.instanceId;
      emptySlot.itemId = item.itemId;
    }

    this._renderCells();

    // Tool state follows the ACTIVE SLOT's item, and a rebuild can change which
    // item that is without any slot activation: drop the held `physgun_tool`
    // and the refill puts a pistol in the active index — the physgun stayed
    // "active" (`activeToolItemId` still `physgun_tool`) while a weapon
    // viewmodel showed, so LMB grabbed instead of firing and no equip callback
    // fired. `_activateSlot` cannot repair this (it early-returns on the same
    // index), so re-derive the tool state here, mirroring `_activateSlot`'s
    // tool rule exactly.
    const activeItemIdAfterRebuild = this.slots[this.activeIndex]?.itemId ?? null;
    const nextToolItemId = this.isToolItemId(activeItemIdAfterRebuild) ? activeItemIdAfterRebuild : null;
    if (nextToolItemId !== this.activeToolItemId) {
      if (this.activeToolItemId !== null) this.physGunDeactivate?.();
      this.activeToolItemId = nextToolItemId;
      if (nextToolItemId !== null) this.physGunActivate?.();
    }

    const equippedSlotIndex = this.slots.findIndex((slot) => slot.instanceId === inv.equippedWeapon);
    const activeMissing = previousActiveInstanceId !== null && !presentIds.has(previousActiveInstanceId);
    // Did the LOADOUT change, as opposed to the contents?
    const equipmentChanged = previousEquippedInstanceId !== (inv.equippedWeapon ?? null);
    // Only these two justify moving the player's selection for them.
    //
    // The old third term — and the fallback below it — treated "you are sitting
    // on the physgun cell" as a reason to move you to a weapon. Sitting on the
    // physgun is a normal, deliberate choice; it is not an inconsistent state
    // to be rescued from. It fired on every inventory change, and since a kill
    // is an inventory change, the player could not hold the physgun for longer
    // than one kill — the shotgun swapped itself back the moment anything died
    // nearby.
    const shouldSyncToEquipped = equippedSlotIndex >= slotStartIndex && (
      activeMissing
      || equipmentChanged
    );

    if (shouldSyncToEquipped) {
      this._activateSlot(equippedSlotIndex);
      return;
    }

    // An EMPTY active slot is the only state worth rescuing, and it is the only
    // one there is now. This used to fire when slot 0 was active and the physgun
    // was switched off, and reach for a slot other than 0 — both halves of which
    // no longer mean anything.
    const activeIsEmpty = !this.slots[this.activeIndex]?.instanceId;
    if (activeIsEmpty) {
      const preferred = this.preferredActiveItemId
        ? this.slots.find((slot) => slot.itemId === this.preferredActiveItemId)
        : undefined;
      // Prefer the equipped weapon's slot over a merely-occupied one: after a
      // transition rebuild (inventory cleared, then refilled) the first
      // occupied slot can be a consumable, which resolves to no weapon and
      // leaves clicks dead until a manual switch. The equipped slot always
      // holds a weapon, so landing there makes firing work immediately
      // post-transition. This path only runs when the rebuild emptied the
      // active slot, so a deliberate tool/weapon hold (a non-empty active
      // slot) is untouched.
      const equippedSlot = equippedSlotIndex >= slotStartIndex ? this.slots[equippedSlotIndex] : undefined;
      const target = equippedSlot ?? preferred ?? this.slots.find((slot) => !!slot.itemId);
      if (target) {
        this._activateSlot(target.index);
      }
    }
  }

  /**
   * Where the assignable slots begin.
   *
   * Zero, unconditionally. It existed to carve slot 0 out of the range, and with
   * no reserved slot there is nothing to carve — so this is kept only as a named
   * value, because both the sync and the assign path read it and a bare `0` in
   * three places is how the next reader assumes the reservation is still there.
   */
  private getEquippableSlotStartIndex(): number {
    return 0;
  }

  private canAssignToSlotIndex(slotIndex: number): boolean {
    return slotIndex >= this.getEquippableSlotStartIndex() && slotIndex < SLOT_COUNT;
  }

  /**
   * The catalog `type` of an item, or '' when it is not in the catalog.
   *
   * Read once and used by both the slot filter and the tool test, because those
   * two must agree: a slot that accepts an item the activation path then
   * treats as a weapon would put the player in a state with a tool in hand and
   * no grab mode.
   */
  private catalogTypeOf(itemId: string): string {
    if (!itemId) return '';
    const def = this.manager.getCatalog().get(itemId) as (ItemInfo & { type?: string }) | undefined;
    if (def?.type) return def.type;
    // Catalog may not be hydrated yet (tests, early boot). Fall back to the
    // id prefix so a weapon-shaped item is still treated as a weapon.
    if (itemId.startsWith('weapon_')) return 'weapon';
    if (itemId === 'torch' || itemId.endsWith('_tool')) return 'misc';
    if (itemId.startsWith('health_') || itemId.startsWith('potion_') || itemId.startsWith('mana_potion') || itemId === 'stim_pack' || itemId === 'antidote_vial' || itemId === 'sunwell_water' || itemId === 'bandage' || itemId === 'antivenin' || itemId === 'stamina_tonic') return 'consumable';
    return '';
  }

  /**
   * Whether an item may occupy a toolbar slot.
   *
   * `weapon`, `misc`, and `consumable` — things a player may want visible/quick-
   * accessible on the hotbar (weapons/tools to hold, consumables to see/use/drop).
   * `consumable` slots do not create a "held weapon/tool" state; activation/click
   * uses the item via inventory.
   *
   * GOLD IS EXCLUDED BY ID, not by category, and it used to be excluded by
   * neither. The client fallback catalog declared `gold_coin` as
   * `type: 'currency'`, which is not a member of `ItemCategory` — so the allowlist
   * below happened to reject it, and the doc comment on this method described that
   * as the design. The server catalog has always said `type: 'misc'` for the same
   * id, so a connected session has been putting gold in the hotbar, and
   * `isToolItemId` calling `physGunActivate` on it, for as long as both existed.
   * `InventoryGridManager` now also says `'misc'` so the two agree; the exclusion
   * below is what makes the comment true.
   *
   * No OTHER item is special-cased. The physgun used to be excluded here AND
   * forced into slot 0, so it had to be in the bar without ever qualifying for it.
   *
   * The physgun IS now eligible. It is a `misc` item admitted by the allow-list,
   * so it can be auto-assigned to a slot during inventory sync or dragged onto
   * a slot from the grid. `setPhysGunEnabled` remains a per-mode FILTER: when a
   * mode disables it, the physgun is removed from slots; when re-enabled, the
   * next inventory sync re-admits it. The editor boots with the filter on for
   * `PHYSGUN_ENABLED_MODES` (which includes `editor`), so editor play sessions
   * get the grab tool like any other item in the kit.
   */
  private isEligibleToolbarItem(itemId: string): boolean {
    // A number pretending to be an item. Not a hotbar citizen.
    if (itemId === GOLD_ITEM_ID) return false;
    const type = this.catalogTypeOf(itemId);
    return type === 'weapon' || type === 'misc' || type === 'consumable';
  }

  /**
   * Whether an item is THE tool — the physgun.
   *
   * This used to mean "any eligible item that is neither a weapon nor a
   * consumable" (catalog `misc`), which made selecting a torch or a tome
   * fire `physGunActivate` and put the PHYSGUN hint bar on screen while the
   * player held a flame or a spellbook. That is the gold_coin bug from
   * `isEligibleToolbarItem`'s history, generalized: a category is not an
   * identity. Torch and tomes are held misc items (visible, equippable,
   * viewmodel shown) — they are not tools, and tool ACTIVATION belongs to
   * `physgun_tool` alone.
   */
  private isToolItemId(itemId: string | null): boolean {
    if (!itemId) return false;
    if (itemId !== PHYSGUN_ITEM) return false;
    return this.isEligibleToolbarItem(itemId);
  }

  private isConsumableItemId(itemId: string | null): boolean {
    if (!itemId) return false;
    return this.catalogTypeOf(itemId) === 'consumable';
  }

  // ── Private — DOM ────────────────────────────────────────────────────────

  private _buildDOM(): void {
    if (this.container) return;

    const wrap = document.createElement('div');
    wrap.id = 'ogui-toolbar';
    Object.assign(wrap.style, {
      display:   'flex',
      flexDirection: 'row',
      gap:       `${CELL_GAP}px`,
      userSelect: 'none',
      // The bar must never swallow a click meant for the world behind it.
      // Only the cells re-enable pointer events, and only so they can show a
      // hover state and a tooltip.
      pointerEvents: 'none',
    });

    this.cells = [];

    for (let i = 0; i < SLOT_COUNT; i++) {
      const cell = document.createElement('div');
      cell.className = 'ogui-hotbar-cell';
      Object.assign(cell.style, {
        width:       `${CELL_SIZE}px`,
        height:      `${CELL_SIZE}px`,
        background:  'linear-gradient(180deg, #1d1914 0%, #0d0b09 100%)',
        border:      '2px solid #5c4b2e',
        boxShadow:   'inset 0 0 8px rgba(0,0,0,0.9)',
        boxSizing:   'border-box',
        position:    'relative',
        display:     'flex',
        alignItems:  'center',
        justifyContent: 'center',
        borderRadius: '2px',
        fontFamily:  'Georgia, "Times New Roman", serif',
        pointerEvents: 'auto',
        cursor:      'pointer',
        transition: `transform ${OGUI_MOTION.fast} ${OGUI_MOTION.ease}, box-shadow ${OGUI_MOTION.fast} ${OGUI_MOTION.ease}`,
      });

      // Slot number label (top-left).
      //
      // A plain text digit. It is the one glyph in the cell that must stay
      // readable at a glance, because it is the only thing telling you which
      // key selects the slot.
      const numLabel = document.createElement('span');
      numLabel.className = 'ogui-hotbar-key';
      numLabel.textContent = String(i + 1);
      Object.assign(numLabel.style, {
        position:  'absolute',
        top:       '3px',
        left:      '4px',
        fontSize:  '9px',
        color:     OGUI.textDim,
        lineHeight: '1',
        transition: `color ${OGUI_MOTION.fast} ${OGUI_MOTION.ease}`,
      });
      cell.appendChild(numLabel);

      // Active-slot indicator: a rule along the bottom edge.
      //
      // The active slot used to be signalled only by a marginally lighter
      // background and a faint glow — a difference you had to already know to
      // look for. This is an unambiguous mark that reads at a glance and
      // survives a bright scene behind the bar.
      const activeMark = document.createElement('div');
      activeMark.className = 'ogui-hotbar-active';
      Object.assign(activeMark.style, {
        position:  'absolute',
        left:      '4px',
        right:     '4px',
        bottom:    '2px',
        height:    '2px',
        background: OGUI.textAct,
        opacity:   '0',
        transition: `opacity ${OGUI_MOTION.fast} ${OGUI_MOTION.ease}`,
      });
      cell.appendChild(activeMark);

      // Icon area (center)
      const icon = document.createElement('div');
      icon.className = 'toolbar-icon';
      Object.assign(icon.style, {
        width:      '30px',
        height:     '30px',
        background: 'transparent',
        display:    'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize:   '11px',
        fontWeight: 'bold',
        color:      OGUI.textPri,
        letterSpacing: '0.5px',
      });
      cell.appendChild(icon);

      const cooldownBar = document.createElement('div');
      cooldownBar.className = 'toolbar-cooldown-bar';
      Object.assign(cooldownBar.style, {
        position:  'absolute',
        left:      '4px',
        right:     '4px',
        bottom:    '4px',
        height:    '4px',
        background: 'rgba(255, 255, 255, 0.12)',
        borderRadius: OGUI_RADIUS.pill,
        overflow:  'hidden',
        pointerEvents: 'none',
        opacity:   '0',
        transition: `opacity ${OGUI_MOTION.fast} ${OGUI_MOTION.ease}`,
      });
      const cooldownFill = document.createElement('div');
      cooldownFill.className = 'toolbar-cooldown-fill';
      Object.assign(cooldownFill.style, {
        height:   '100%',
        width:    '0%',
        background: 'rgba(255, 112, 36, 0.85)',
        transformOrigin: 'left',
        transition: `width ${OGUI_MOTION.fast} linear`,
      });
      cooldownBar.appendChild(cooldownFill);
      cell.appendChild(cooldownBar);

      // Held directly rather than reached with `querySelector` later. The
      // cooldown meters are the only nodes this class writes every frame, and a
      // `querySelector` per slot per frame is ten selector-engine walks doing
      // work whose result never changes.
      this._cooldownBars.push(cooldownBar);
      this._cooldownFills.push(cooldownFill);

      this.cells.push(cell);
      wrap.appendChild(cell);
    }

    // ── Satchel bar: one fill bar directly above the hotbar ─────────────────
    //
    // Shown when a satchel provider is injected. Displays backpack fill level
    // as a progress bar plus a count, so the player sees at a glance how much
    // room is left without opening the full inventory panel. Styled to match
    // the hotbar — same OGUI tokens, same elevation, same fixed/docked placement.
    this._buildSatchelBar();

    // The host is read HERE, not only in `setDockHost`, because the panel docks
    // the bar before it is enabled and `enable()` is what gets here.
    // Satchel bar first, then the hotbar — they stack vertically and the satchel
    // reads as "above" the toolbar both visually and in DOM order.
    const host = this.dockHost ?? document.body;
    if (this._satchelBarEl) host.appendChild(this._satchelBarEl);
    host.appendChild(wrap);
    this.container = wrap;
    this._applyContainerPlacement();
    this._applySatchelBarPlacement();
    this._renderCells();
    this._renderSatchelBar();
    this._attachCellInteractions();
  }

  /**
   * Builds the satchel fill bar that sits above the toolbar.
   *
   * One bar, one fill, one count label. No cells, no slots — just a progress
   * bar and a `count / capacity` readout, so it stays tiny even at small scales.
   */
  private _buildSatchelBar(): void {
    const bar = document.createElement('div');
    bar.id = 'ogui-satchel-bar';
    Object.assign(bar.style, {
      display:   'flex',
      flexDirection: 'column',
      alignItems: 'center',
      gap:       '2px',
      userSelect: 'none',
      pointerEvents: 'none',
      zIndex:    '9000',
    });

    this._satchelLabelEl = document.createElement('div');
    this._satchelLabelEl.textContent = 'Satchel';
    Object.assign(this._satchelLabelEl.style, {
      fontSize:    '8px',
      letterSpacing: '1px',
      textTransform: 'uppercase',
      color:       OGUI.textDim,
      lineHeight:  '1',
    });
    bar.appendChild(this._satchelLabelEl);

    this._satchelBarEl = document.createElement('div');
    Object.assign(this._satchelBarEl.style, {
      background: 'rgba(120,150,200,0.15)',
      border:     `1px solid ${OGUI.border}`,
      borderRadius: OGUI_RADIUS.sm,
      height:     '6px',
      width:      '120px',
      overflow:   'hidden',
      pointerEvents: 'none',
    });
    this._satchelBarEl.id = 'ogui-satchel-bar-track';
    bar.appendChild(this._satchelBarEl);

    this._satchelFillEl = document.createElement('div');
    Object.assign(this._satchelFillEl.style, {
      height:   '100%',
      width:    '0%',
      background: OGUI.textAct,
      transformOrigin: 'left',
    });
    this._satchelFillEl.id = 'ogui-satchel-bar-fill';
    this._satchelBarEl.appendChild(this._satchelFillEl);

    this._satchelTextEl = document.createElement('div');
    this._satchelTextEl.textContent = '0 / 0';
    Object.assign(this._satchelTextEl.style, {
      fontSize:      '9px',
      letterSpacing: '0.5px',
      lineHeight:    '1',
      color:         OGUI.textPri,
      fontVariantNumeric: 'tabular-nums',
    });
    this._satchelTextEl.id = 'ogui-satchel-bar-text';
    bar.appendChild(this._satchelTextEl);

    this._satchelBarEl = bar;
  }

  /**
   * Placement for the bar's current home: the HUD anchor, or the dock's flow.
   *
   * The two states differ in more than `position`. Docked, the wrapper becomes an
   * ordinary flex child of the panel's footer, so it needs `margin: 0 auto` to
   * stay centred and its `z-index` has to go — `static` ignores it anyway, and
   * leaving `9000` behind would only mislead the next reader. Floating, all of it
   * comes back, including the elevation that puts the bar above the health and
   * ammo panels.
   */
  private _applyContainerPlacement(): void {
    const container = this.container;
    if (container === null) return;
    const style = container.style;
    if (this.dockHost !== null) {
      style.position  = 'static';
      style.bottom    = 'auto';
      style.left      = 'auto';
      style.transform = 'none';
      style.zIndex    = 'auto';
      style.margin    = '0 auto';
      return;
    }
    style.position  = 'fixed';
    style.bottom    = TOOLBAR_BOTTOM;
    style.left      = '50%';
    style.transform = 'translateX(-50%)';
    style.zIndex    = '9000';
    style.margin    = '0px';
  }

  /**
   * Placement for the satchel bar: mirrors the toolbar's fixed/docked state,
   * positioned just above the hotbar so the two read as one unit.
   */
  private _applySatchelBarPlacement(): void {
    const bar = this._satchelBarEl;
    if (!bar) return;
    const style = bar.style;
    if (this.dockHost !== null) {
      style.position  = 'static';
      style.bottom    = 'auto';
      style.left      = 'auto';
      style.transform = 'none';
      style.zIndex    = 'auto';
      style.margin    = '0 auto';
      return;
    }
    // Toolbar bottom is TOOLBAR_BOTTOM ('26px'). The satchel bar sits just
    // above it: its own height (~36px with label + track + text) plus a 6px
    // gap, so `bottom` is the toolbar bottom plus that offset.
    style.position  = 'fixed';
    style.bottom    = 'calc(26px + 42px)';
    style.left      = '50%';
    style.transform = 'translateX(-50%)';
    style.zIndex    = '9000';
    style.margin    = '0px';
  }

  /**
   * Draws the satchel fill bar, writing only what actually changed.
   *
   * Called once per frame from `update`. Hidden when the provider returns null
   * or when capacity is 0 (no satchel in this mode).
   */
  private _renderSatchelBar(): void {
    const provider = this._satchelProvider;
    const bar = this._satchelBarEl;
    const fill = this._satchelFillEl;
    const text = this._satchelTextEl;
    const label = this._satchelLabelEl;
    if (!bar || !fill || !text || !label) return;

    const state = provider !== null ? provider() : null;
    const show = state !== null && state.capacity > 0;
    bar.style.display = show ? 'flex' : 'none';
    if (!show) return;

    const fraction = Math.min(1, Math.max(0, state.fill));
    const percent = fraction * 100;
    if (percent !== this._satchelLastPercent) {
      this._satchelLastPercent = percent;
      fill.style.width = `${percent}%`;
    }

    const opacity = fraction > 0 ? '1' : '0.35';
    if (opacity !== this._satchelLastOpacity) {
      this._satchelLastOpacity = opacity;
      bar.style.opacity = opacity;
    }

    // Same write-on-change discipline as fill/opacity above: this runs per
    // frame, and an identical textContent assignment still replaces the
    // text node (a DOM mutation + layout pass) every frame.
    const countText = `${state.count} / ${state.capacity}`;
    if (countText !== this._satchelLastText) {
      this._satchelLastText = countText;
      text.textContent = countText;
    }
  }

  /**
   * Click and hover on the cells.
   *
   * The bar was previously keyboard- and wheel-only: it had no click handler
   * and no pointer events, so the one thing a hotbar is for — point at the item
   * you want and take it — required you to count to its position. The cells now
   * take pointer events (see `_buildDOM`) and select on click.
   *
   * Hover is visual only. It must not pre-select, because a stray mouse
   * crossing the bar during a fight would otherwise change the player's
   * weapon mid-shot; hover is only wired so the same gesture that reveals the
   * tooltip is the one that commits.
   */
  private _attachCellInteractions(): void {
    this.cells.forEach((cell, index) => {
      // ── The gold bag: click is a toss, hold is a charge ─────────────────
      //
      // FEAT-001, and the half that was missing. `throwGoldBag` existed and
      // worked; nothing CALLED it. The GAS ability (`ability_gilded_toss`) is fed
      // by a GAS inventory token that never enters the grid, and this toolbar is
      // fed exclusively from the grid — so the whole mechanic sat behind a path
      // no player can reach from the satchel.
      //
      // It is driven here, on a click/pointerdown/pointerup, because that IS the
      // interaction the ticket asks for and a pointer is what the toolbar cells
      // already have. No parallel system: the same `FrontierGroundDropSystem`
      // (`throwGoldBag` → `resolveThrow` → the existing arc and landing path) that
      // a monster's loot and a server drop both use.
      //
      // Pointer events, not `mousedown`, because a pointer sequence covers the
      // touch and the pen with no second code path.
      cell.addEventListener('pointerdown', (event) => {
        if (!this.enabled) return;
        if (this.slots[index]?.itemId !== GOLD_BAG_ITEM_ID) return;
        // Left button only: a right-click is the context menu's, and charging on
        // one would leave the bag in a held state for a gesture the player did
        // not intend as "hold".
        if (event.button !== 0) return;
        this._goldChargeStartAt = this._chargeClock();
        this._goldChargeSlot = index;
      });

      cell.addEventListener('pointerup', () => {
        if (this._goldChargeSlot !== index) return;
        this._releaseGoldCharge();
      });

      cell.addEventListener('click', () => {
        if (!this.enabled) return;
        const slot = this.slots[index];
        if (!slot?.itemId) return;
        // The gold bag does not "select" like a weapon. A click tosses; there is
        // no held state to enter and nothing to fire later. Selecting instead
        // would give the player a bag in the hand that does nothing.
        if (slot.itemId === GOLD_BAG_ITEM_ID) {
          this.goldBagToss?.(this._chargeFraction());
          return;
        }
        // Consumables: clicking uses one (quick-use) rather than "selecting a held
        // consumable". The inventory/grid emits effects via INVENTORY_ITEM_USED.
        if (this.isConsumableItemId(slot.itemId) && slot.instanceId) {
          this._activateSlot(index);
          this.manager.useItem(slot.instanceId);
          return;
        }
        this._activateSlot(index);
      });
      // QoL: right-click a toolbar slot to drop it (throw away for others / world).
      // InventoryGridManager.dropItem emits INVENTORY_ITEM_DROPPED for world pickup.
      cell.addEventListener('contextmenu', (ev) => {
        if (!this.enabled) return;
        const slot = this.slots[index];
        if (!slot?.instanceId) return;
        ev.preventDefault();
        ev.stopPropagation();
        void this.manager.dropItem(slot.instanceId);
      });

      cell.addEventListener('mouseenter', () => {
        if (!this.enabled) return;
        cell.style.borderColor = OGUI.borderSel;
      });

      cell.addEventListener('mouseleave', () => {
        if (!this.enabled) return;
        // Re-apply the state render so the border snaps back to whatever the
        // active/hover logic says it should be, rather than to a guess here.
        this._renderCells();
      });
    });
  }

  /** Wall clock, injected so the charge is testable without a real clock. */
  private _chargeClock: () => number = () =>
    typeof performance !== 'undefined' ? performance.now() / 1000 : Date.now() / 1000;

  private _goldChargeStartAt: number | null = null;
  private _goldChargeSlot = -1;
  /**
   * The charge the pointerup RESOLVED to, kept until the click that follows it.
   *
   * Held across the pointerup/click boundary because the two are separate events:
   * by the time `click` fires, the charge state has to still remember what the
   * hold reached. Reading the clock again inside the click handler would measure
   * how long ago the button was released, not how long it was held — and since a
   * release is strictly after a press, that difference is always positive, so the
   * bug reads as "the bag is always at least a little charged" rather than as a
   * crash.
   *
   * Null between gestures, so a click with no pointerdown (a keyboard activation)
   * charges ZERO — which is the click behaviour, not a degraded path.
   */
  private _goldChargedFraction = 0;

  /**
   * The charge the next toss will use.
   *
   * The fraction captured at the release, not recomputed at the click: the two
   * are separate events and the hold is over by the time the click lands. See
   * `_goldChargedFraction`.
   */
  private _chargeFraction(): number {
    return this._goldChargedFraction;
  }

  private _releaseGoldCharge(): void {
    this._goldChargedFraction = this._goldChargeStartAt === null
      ? 0
      : goldBagChargeFraction(this._chargeClock() - this._goldChargeStartAt);
    this._goldChargeStartAt = null;
    this._goldChargeSlot = -1;
  }

  private _destroyDOM(): void {
    if (this.container) {
      this.container.remove();
      this.container = null;
      this.cells = [];
      this._cooldownBars.length = 0;
      this._cooldownFills.length = 0;
      // The change-detection memos go with the nodes they describe. Left in
      // place, the next build's meters would compare against percentages from
      // bars that no longer exist and skip their first real write — a cooldown
      // that never appears until it moves again.
      this._cooldownPercents.fill(-1);
      this._cooldownOpacities.fill('');
      // Reset, so the next `_buildDOM` is not judged against a stale decision.
      // `_buildDOM` mounts the bar visible, and `enable()` immediately follows it
      // with `setVisible(getContext() !== 'ui')` — which early-outs when the
      // field already holds the hidden value, leaving a freshly built bar on
      // screen under a menu. Clearing it here makes that early-out unreachable
      // from a stale state.
      this.visible = true;
    }
    if (this._satchelBarEl) {
      this._satchelBarEl.remove();
      this._satchelBarEl = null;
      this._satchelFillEl = null;
      this._satchelTextEl = null;
      this._satchelLabelEl = null;
      this._satchelLastPercent = -1;
      this._satchelLastOpacity = '';
    }
    // `dockHost` deliberately SURVIVES, because the panel docks before the
    // toolbar is enabled and a later `enable()` should rebuild straight into
    // the dock. The panel owns that host and releases it in its own `destroy()`,
    // which is the only place that can know the dock is about to be detached —
    // a dock left pointing at a removed subtree would quietly swallow the next
    // build.
  }

  /**
   * The per-frame cooldown pass. See `update` for why this is separate from
   * `_renderCells`.
   */
  private _renderCooldowns(): void {
    if (this.container === null) return;
    // The cooldown provider is the common absence: no provider means no clock to
    // read. But the satchel provider is independent — a toolbar can have a
    // satchel bar without any cooldowns, so each is checked on its own.
    if (this.cooldownProvider !== null) {
      for (let i = 0; i < SLOT_COUNT; i++) {
        this._writeCooldown(i, this.slots[i]);
      }
    }
    this._renderSatchelBar();
  }

  /**
   * Draws one slot's cooldown meter, writing only what actually changed.
   *
   * Each slot that holds an item gets its own meter — the provider receives the
   * slot and may return a different fraction per slot. A slot at 0% shows no
   * bar at all (no white track, no orange fill), so an idle hotbar reads as
   * clean cells rather than five gray tracks. Only a weapon slot shows a meter;
   * a torch or physgun slot stays clean even if the provider returns a fraction.
   *
   * The change check is what makes the per-frame path free when it has nothing
   * to show. `style.width` and `style.opacity` are idempotent assignments to the
   * same string, but a browser still compares and style-recalcs them; over five
   * slots at sixty frames a second that wakes a repaint pipeline for no visible
   * change, on the HUD, in the middle of gameplay.
   */
  private _writeCooldown(index: number, slot: ToolbarSlot): void {
    const provider = this.cooldownProvider;
    // No provider means no clock to read. This is the common case in the menu
    // and in every mode that grants no tools.
    if (provider === null) {
      const fill = this._cooldownFills[index];
      if (fill !== undefined && this._cooldownPercents[index] !== 0) {
        this._cooldownPercents[index] = 0;
        fill.style.width = '0%';
      }
      const bar = this._cooldownBars[index];
      if (bar !== undefined && this._cooldownOpacities[index] !== '0') {
        this._cooldownOpacities[index] = '0';
        bar.style.opacity = '0';
      }
      return;
    }

    // Empty slot: no meter at all.
    if (!slot?.itemId) {
      const fill = this._cooldownFills[index];
      if (fill !== undefined && this._cooldownPercents[index] !== 0) {
        this._cooldownPercents[index] = 0;
        fill.style.width = '0%';
      }
      const bar = this._cooldownBars[index];
      if (bar !== undefined && this._cooldownOpacities[index] !== '0') {
        this._cooldownOpacities[index] = '0';
        bar.style.opacity = '0';
      }
      return;
    }

    // Hide the cooldown meter when a non-weapon (tool/misc) is selected — the
    // bar is meaningless for a torch or physgun in hand.
    const slotIsWeapon = !!slot.itemId && this.catalogTypeOf(slot.itemId) === 'weapon';
    if (!slotIsWeapon) {
      const fill = this._cooldownFills[index];
      if (fill !== undefined && this._cooldownPercents[index] !== 0) {
        this._cooldownPercents[index] = 0;
        fill.style.width = '0%';
      }
      const bar = this._cooldownBars[index];
      if (bar !== undefined && this._cooldownOpacities[index] !== '0') {
        this._cooldownOpacities[index] = '0';
        bar.style.opacity = '0';
      }
      return;
    }
    const fraction = provider(slot);
    const clamped = fraction > 0 ? (fraction < 1 ? fraction : 1) : 0;

    const fill = this._cooldownFills[index];
    if (fill !== undefined) {
      const percent = clamped * 100;
      if (percent !== this._cooldownPercents[index]) {
        this._cooldownPercents[index] = percent;
        fill.style.width = `${percent}%`;
      }
    }
    const bar = this._cooldownBars[index];
    if (bar !== undefined) {
      const opacity = clamped > 0 ? '1' : '0';
      if (opacity !== this._cooldownOpacities[index]) {
        this._cooldownOpacities[index] = opacity;
        bar.style.opacity = opacity;
      }
    }
  }

  private _renderCells(): void {
    if (!this.container) return;
    const catalog = this.manager.getCatalog();

    for (let i = 0; i < SLOT_COUNT; i++) {
      const cell = this.cells[i];
      if (!cell) continue;
      const slot    = this.slots[i];
      const active  = i === this.activeIndex;
      const hovered = i === this.dragHoverIndex;
      const def     = slot.itemId ? (catalog.get(slot.itemId) as (ItemInfo & { color?: string; symbol?: string }) | undefined) : undefined;
      const empty   = !def;

      // The active slot is raised slightly and carries a bright rule along its
      // bottom edge. Previously it differed from the rest only by a marginally
      // lighter background, which is invisible until you are already looking
      // for it — and the whole point of the hotbar is that you do not have to.
      cell.style.border     = active
        ? '2px solid #e2b857'
        : hovered
          ? '2px dashed #c89b3c'
          : '2px solid #5c4b2e';
      cell.style.background = active
        ? 'linear-gradient(180deg, #2d2316 0%, #14100b 100%)'
        : hovered
          ? 'linear-gradient(180deg, #241d15 0%, #110e0b 100%)'
          : 'linear-gradient(180deg, #1a1612 0%, #0c0a08 100%)';
      cell.style.boxShadow  = active
        ? '0 0 12px rgba(226, 184, 87, 0.45), inset 0 0 10px rgba(226, 184, 87, 0.2)'
        : hovered
          ? '0 0 0 1px rgba(226, 184, 87, 0.35)'
          : 'inset 0 0 8px rgba(0,0,0,0.9)';
      // A 1px lift on the active cell: small enough to read as "raised"
      // rather than as a size change, which would shift the whole bar.
      cell.style.transform  = active ? 'translateY(-2px)' : 'none';
      cell.style.zIndex     = active ? '1' : '0';

      // Active rule and key digit
      const activeMark = cell.querySelector<HTMLElement>('.ogui-hotbar-active');
      if (activeMark) activeMark.style.opacity = active ? '1' : '0';

      const numLabel = cell.querySelector<HTMLElement>('.ogui-hotbar-key');
      if (numLabel) numLabel.style.color = active ? OGUI.textAct : OGUI.textDim;

      // Icon
      const icon = cell.querySelector<HTMLDivElement>('.toolbar-icon');
      if (icon) {
        if (def) {
          icon.style.backgroundColor = def.color ?? 'rgba(30,30,60,0.8)';
          icon.style.backgroundImage = `url(${getGeneratedItemIconUrl(def.id)})`;
          icon.style.backgroundSize = '26px 26px';
          icon.style.backgroundPosition = 'center 4px';
          icon.style.backgroundRepeat = 'no-repeat';
          icon.style.borderRadius = OGUI_RADIUS.sm;
          // The symbol is a text fallback UNDER the generated icon. It used to
          // sit on top of it, so a partially transparent icon produced a
          // double image and unreadable letters.
          icon.textContent = '';
          icon.style.color = active ? OGUI.textWhite : OGUI.textPri;
          icon.style.alignItems = 'flex-end';
          icon.style.justifyContent = 'center';
          icon.style.paddingBottom = '2px';
          icon.style.textShadow = '0 1px 2px rgba(0,0,0,0.8)';
        } else {
          icon.style.backgroundColor = 'transparent';
          icon.style.backgroundImage = 'none';
          // `icon.textContent`, not `icon.style.textContent`. The style object is
          // a `CSSStyleDeclaration` and has no text node behind it, so the
          // stray `.style` was a type error — and, had it compiled, a silent
          // no-op that left the PREVIOUS item's fallback letter sitting in a slot
          // that no longer has an item.
          icon.textContent = '';
        }
      }

      // Cooldown
      //
      // The track was always visible, so an idle hotbar carried five grey
      // bars that looked like disabled content. It is now only drawn while
      // something is actually on cooldown.
      //
      // Written through the shared per-frame path rather than inline, so there is
      // ONE place that knows how a cooldown meter is drawn. Two copies of the
      // clamp-and-write pair would drift — the event path is the one that stops
      // being exercised the moment anything starts ticking.
      this._writeCooldown(i, slot);

      // An empty slot is dimmed as a whole, so the bar does not read as five
      // loaded items when the player owns two.
      cell.style.opacity = empty ? '0.5' : '1';

      // Tooltip
      //
      // `label`, not `name`. The grid catalog's `ItemInfo` has no `name` field —
      // a tooltip reading one renders as an empty title on every slot, which
      // looks like "the tooltip is broken" rather than "the wrong field is read".
      const label = def?.label ?? '';
      let rolledLabel = label;
      if (!empty && slot.instanceId) {
        const item = this.manager.getItem(slot.instanceId);
        const meta = readFrontierItemMetadata(item?.metadata);
        if (meta) {
          const plus = meta.enhancementLevel > 0 ? `+${meta.enhancementLevel} ` : '';
          const corrupt = meta.isCorrupted ? ' (Corrupted)' : '';
          const rare = meta.rarity ? `[${meta.rarity}] ` : '';
          rolledLabel = `${plus}${rare}${label}${corrupt}`;
        }
      }
      cell.title = empty ? `Slot ${i + 1} — empty` : `${rolledLabel} (${i + 1})`;
    }
  }
}
