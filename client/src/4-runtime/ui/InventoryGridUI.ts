/**
 * InventoryGridUI
 *
 * Diablo 2–style grid inventory panel, with a World-of-Warcraft-style paper
 * doll: the character stands in the middle of the equipment column and the slots
 * sit around him.
 *
 * Layout (numbers approximate):
 *   ┌────────────────────────────────────────────────────────────────────┐
 *   │  INVENTORY              [I] Toggle · Drag · Right-click · [Close]  │
 *   ├────────────────────┬──────────────────┬────────────────────────────┤
 *   │ EQUIPPED           │                  │  Satchel                   │
 *   │      ┌───┐         │   ┌──────────┐   │   ┌──┬──┬──┬──┬──┬──┬──┐   │
 *   │  ┌─┐ │HLM│         │   │          │   │   ├──┼──┼──┼──┼──┼──┤   │
 *   │  │AMU│ └─┘         │   │          │   │   │  │  │  │  │  │  │   │
 *   │  ├─┴┬───────┬──┬──┐ │   │ character│   │   ├──┼──┼──┼──┼──┼──┤   │
 *   │  │R1│  (the figure  │ │   ├──────────┤   │   │  │  │  │  │  │  │   │
 *   │  ├─┤│       │ARM│ │ │   │  │BELT │  │   │   ├──┼──┼──┼──┼──┼──┤   │
 *   │  │R2│       │  │ │ │   │  │BOT │  │   │   │  │  │  │  │  │  │   │
 *   │  └─┘└───────┴──┴──┘ │   └──────────┘   │   └──┴──┴──┴──┴──┴──┘   │
 *   │  DEFENSE        0   │  ┌─┬─┬─┬─┬─┬─┬─┐ │   MAIN: sigil_meteor     │
 *   │  DAMAGE       +20   │  │ │ │ │ │ │ │ │ │                            │
 *   │  RANGE        +30   │  ├─┼─┼─┼─┼─┼─┼─┤ │                            │
 *   │  RATE OF FIRE  +3   │  │ │ │ │ │ │ │ │ │                            │
 *   ├────────────────────┴──┴─┴─┴─┴─┴─┴─┴─┴─┴─┴────────────────────────────┤
 *   │  [item name]  [description]  [stat block]                          │
 *   └────────────────────────────────────────────────────────────────────┘
 *
 * The slot list is NOT written out here — it is `EQUIPMENT_SLOTS` from
 * `@shared/contracts`, which the server's `toggleEquip` also validates against.
 * Adding a slot is one line in that file plus one table entry in `EQUIP_DOLL`,
 * and this panel draws it.
 *
 * Features:
 *   - 44 px² grid cells; items span their catalogued gridW × gridH
 *   - Drag & drop with snap-to-grid and green/red placement highlight
 *   - Right-click context menu: Equip / Drop
 *   - Nine equipment slots, drag-to-equip or click-to-equip
 *   - Engine-rendered character in the middle of the doll, holding the weapon
 *   - Worn-stat totals summed under the slots
 *   - Hover tooltip in the info bar
 *   - Fully OGUI-themed (grey/monochrome)
 *   - Toggle with [I]; releases pointer lock when open
 *   - Enable/disable tied to play mode via enable() / disable()
 */

import { OGUI, OGUI_FOCUS, OGUI_MOTION, OGUI_SHADOW } from '@engine/2-systems/render/ui/OGUITheme';
import type { InventoryGridManager, GridInventory, GridItem, ItemInfo } from '../../2-systems/gameplay/systems/inventory/InventoryGridManager';
import { isConsoleOpen } from '../editor/Console';
import {
  readFrontierItemMetadata,
  describeLootAffixes,
  FRONTIER_LOOT_AFFIXES,
} from '@engine/2-systems/gameplay/systems/frontier/FrontierLootContract';import { getGeneratedItemIconUrl } from '@engine/2-systems/render/ui/GeneratedItemTextures';
import { EQUIPMENT_SLOTS, isEquipmentSlot, kindFitsSlot, slotsForKind, type EquipmentSlot, TOME_TAG_TO_SKILL_ID } from '@shared/contracts';
import { EventListenerRegistry } from '../../1-kernel/core/EventListenerRegistry';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { InventoryCharacterView } from './InventoryCharacterView';
import type { WeaponInventoryState } from '../../2-systems/gameplay/systems/combat/WeaponSystemTypes';
import {
  CELL,
  CELL_GAP,
  EQUIP_DOLL_COLUMN_TRACKS,
  EQUIP_DOLL_ROWS,
  EQUIP_DOLL_STAGE_HEIGHT,
  EQUIP_DOLL_STAGE_WIDTH,
  equipLayoutFor,
} from './InventoryDollLayout';

// ─── Constants ────────────────────────────────────────────────────────────────
//
// The paper doll's geometry — where each slot sits, how big the stage is, and
// what the character's track is — lives in `InventoryDollLayout`. It was inline
// here once, and a mistake in it drew two slots on top of each other without
// producing an error anywhere, which is the whole class of "the menu looks
// buggy" this panel had. See that module's header.

// ─── InventoryGridUI ──────────────────────────────────────────────────────────

/**
 * The GAS inventory, reduced to the five operations the satchel performs.
 *
 * `unequip` and NOT `unequipSlot`, which is what `ItemInstanceSystem` actually
 * calls it. An earlier version of this port asked for `unequipSlot`, which no
 * system has — and because the port is STRUCTURAL the compiler accepted the
 * fiction happily and would have failed at runtime with
 * "port.unequipSlot is not a function", on the first click of the panel.
 *
 * That is the one failure mode a hand-written port cannot catch, and it is the
 * reason the adapter below exists: it re-declares every method it delegates, so a
 * rename upstream becomes a compile error here instead of a runtime one.
 *
 * `EquipSlot` is the GAS union, not the grid's `EquipmentSlot`. They overlap on
 * `'Primary'` and mean different things on the others, and conflating them would
 * eventually put armour in a spellbook.
 */
interface SatchelPort {
  initPlayer(playerId: string): unknown;
  getInventory(playerId: string): {
    backpack: string[];
    equipped: Partial<Record<string, string>>;
    maxBackpackSize: number;
  } | undefined;
  getInstance(uuid: string): { uuid: string; templateId: string; level: number } | undefined;
  equip(playerId: string, uuid: string, slot: string): boolean;
  unequip(playerId: string, slot: string): boolean;
}

/** Resolves the GAS item system. Null on a build without one. */
type SatchelResolver = () => SatchelPort | null;

/**
 * Builds the satchel port from the live item system.
 *
 * A FUNCTION rather than a captured instance because the panel is constructed
 * during bootstrap and the item system may not be bound yet. Capturing null
 * leaves the satchel permanently empty with no error anywhere — which is the
 * exact failure the resolver exists to prevent.
 */
function resolveSatchel(): SatchelPort | null {
  const items = Engine.getGasItemSystem();
  if (items === null) return null;
  return {
    initPlayer: (playerId) => items.initPlayer(playerId),
    getInventory: (playerId) => items.getInventory(playerId),
    getInstance: (uuid) => items.getInstance(uuid),
    equip: (playerId, uuid, slot) => items.equip(playerId, uuid, slot as never),
    unequip: (playerId, slot) => items.unequip(playerId, slot as never),
  };
}

/**
 * The GAS slots this section shows, and the order they appear in.
 *
 * NOT the shared `EQUIPMENT_SLOTS`: that is the GRID's armour and weapon slot
 * list, validated by the server's `toggleEquip`, and the GAS inventory uses a
 * different one — `EquipSlot` from the combat contracts. Overlapping them would
 * put a helmet in a spellbook.
 */
const SATCHEL_SLOTS = ['Primary', 'Secondary', 'Spellbook'] as const;

/**
 * Two letters per satchel slot, on the slot itself.
 *
 * Abbreviated rather than written out because the slots are `CELL` px wide and
 * "Spellbook" at 7 px does not fit. The full name is in the tooltip.
 */
const SATCHEL_SLOT_LABEL: Record<string, string> = {
  Primary: 'MAIN',
  Secondary: 'OFF',
  Spellbook: 'BOOK',
};

/**
 * Two glyphs from a sigil id.
 *
 * Derived from the TEMPLATE id rather than looked up per item, because the ids
 * already say what the thing is: `sigil_meteor` is a meteor. A glyph table would
 * be a third place to update every time an item is added, next to the label and
 * the icon key.
 */
function shortSigils(templateId: string): string {
  // `sigil_`, `token_` AND `codex_` are all stripped. The prefix list is data in
  // two places — here and in the id namespace itself — and a missing entry does
  // not error, it just renders `CO` for `codex_hexmark`, which is indistinguishable
  // from a broken glyph. Cheap to keep correct.
  const parts = templateId.replace(/^(sigil|token|codex)_/, '').split('_');
  const first = parts[0] ?? '?';
  const second = parts[1] ?? '';
  return (second.length > 0 ? first[0]!.toUpperCase() + second[0]!.toUpperCase() : first.slice(0, 2)).toUpperCase();
}

/** The GAS ability system, or null. Registered as `abilitySystem`, not `gasX`. */
function resolveAbilitySystem(): {
  getAbilitySourceItem(casterId: string, abilityId: string): string | null;
  getCooldownFraction(casterId: string, abilityId: string): number;
} | null {
  const systems = Engine.getSystemContext()?.systems as
    | Record<string, unknown>
    | undefined;
  const candidate = systems?.['abilitySystem'] as
    | { getAbilitySourceItem?: unknown; getCooldownFraction?: unknown }
    | undefined;
  if (candidate === undefined) return null;
  const getAbilitySourceItem = candidate.getAbilitySourceItem;
  const getCooldownFraction = candidate.getCooldownFraction;
  if (typeof getAbilitySourceItem !== 'function') return null;
  if (typeof getCooldownFraction !== 'function') return null;
  return {
    // Bound to the candidate: both methods read instance fields via `this`,
    // and an extracted-but-unbound method runs with this shim as `this`,
    // dereferencing `undefined` fields (the open-inventory crash in
    // `_renderSatchelGrants`).
    getAbilitySourceItem: (getAbilitySourceItem as (c: string, a: string) => string | null).bind(candidate),
    getCooldownFraction: (getCooldownFraction as (c: string, a: string) => number).bind(candidate),
  };
}

type WeaponInventoryReader = {
  getInventoryEntry(playerId: string, instanceId: string): WeaponInventoryState | undefined;
};

function isWeaponInventoryReader(value: unknown): value is WeaponInventoryReader {
  if (typeof value !== 'object' || value === null || !('getInventoryEntry' in value)) return false;
  return typeof value.getInventoryEntry === 'function';
}

/**
 * The inventory panel.
 *
 * The three satchel methods (`_renderSatchel`, `_satchelSlot`,
 * `_renderSatchelGrants`) are class MEMBERS and live at the top of the class
 * body below. An earlier revision of this file declared them at module scope —
 * with `this` in their bodies and no class around them — which is a parse error
 * rather than a type error, and therefore the kind that a plain `tsc --noEmit`
 * on a cached build can hide until the next full webpack pass.
 *
 * They are here, inside the class, and that is the only correct place for them.
 */
export class InventoryGridUI {
  /**
   * Renders the satchel: the three GAS slots, then the backpack.
   *
   * THE SLOT ROW COMES FIRST, deliberately. A player who has just been handed
   * twenty-six sigils needs to see that they are wearing one and carry the rest,
   * and the equipped row is the answer to "is this thing on?". Leading with the
   * backpack puts the answer below twenty-six tiles.
   *
   * A missing player renders as a short explanation rather than as twenty-six
   * empty cells, because "no player yet" and "an empty satchel" look identical
   * otherwise and mean completely different things.
   */
  private _renderSatchel(): void {
    const container = this._satchelSlots;
    if (container === null) return;
    container.replaceChildren();

    const port = this._satchelResolver?.() ?? null;
    const playerId = Engine.getRuntimePlayerId();
    if (port === null || playerId === null) {
      const empty = document.createElement('div');
      empty.className = 'inv-satchel-empty';
      empty.textContent = port === null
        ? 'No satchel in this mode.'
        : 'No active player.';
      container.appendChild(empty);
      if (this._satchelGrants !== null) this._satchelGrants.textContent = '';
      return;
    }

    const inventory = port.getInventory(playerId);
    if (inventory === null || inventory === undefined) {
      const empty = document.createElement('div');
      empty.className = 'inv-satchel-empty';
      empty.textContent = 'Satchel unavailable.';
      container.appendChild(empty);
      return;
    }
    const registry = Engine.getGasDataRegistry();

    // ── The three equipped slots ───────────────────────────────────────────
    // `equipped` / `backpack` / `maxBackpackSize` are required by the port
    // contract, but a resolver that returns a partial object must not crash
    // the panel. Default each to its empty shape before reading.
    const equipped = inventory.equipped ?? {};
    const backpack = inventory.backpack ?? [];
    const maxBackpackSize = inventory.maxBackpackSize ?? 0;

    for (const slot of SATCHEL_SLOTS) {
      const uuid = equipped[slot];
      const instance = uuid === undefined ? undefined : port.getInstance(uuid);
      const template = instance === undefined || registry === null
        ? undefined
        : registry.getItem(instance.templateId) ?? undefined;
      const cell = this._satchelSlot({
        instance,
        label: SATCHEL_SLOT_LABEL[slot] ?? slot,
        equipped: true,
        onActivate: () => {
          port.unequip(playerId, slot);
          this._renderSatchel();
        },
      });
      cell.title = template === undefined
        ? `${slot}\n\nEmpty.`
        : `${template.label}\n${slot}\n\nClick to unequip.`;
      container.appendChild(cell);
    }

    // ── The backpack ───────────────────────────────────────────────────────
    const capacity = Math.max(maxBackpackSize, backpack.length);
    for (let index = 0; index < capacity; index += 1) {
      const uuid = backpack[index];
      const instance = uuid === undefined ? undefined : port.getInstance(uuid);
      const template = instance === undefined || registry === null
        ? undefined
        : registry.getItem(instance.templateId) ?? undefined;

      const cell = this._satchelSlot({
        instance,
        label: template?.label.slice(0, 9) ?? '',
        equipped: false,
        onActivate: instance === undefined || template === undefined
          ? undefined
          : () => {
            const target = template.equipSlot;
            // Only when the slot is FREE. Overwriting would silently unequip
            // whatever the player was testing, and with every sigil declaring
            // `Spellbook` that is the normal case rather than an edge one.
            if (target !== undefined && target !== 'None' && equipped[target] !== undefined) {
              port.unequip(playerId, target);
            }
            port.equip(playerId, instance.uuid, template.equipSlot ?? 'Spellbook');
            this._renderSatchel();
          },
      });
      if (instance === undefined || template === undefined) {
        cell.disabled = true;
        cell.style.opacity = '0.35';
        cell.title = 'Empty';
      } else {
        cell.title = [
          template.label,
          `lvl ${instance.level}`,
          template.equipSlot !== undefined && template.equipSlot !== 'None'
            ? `slot: ${template.equipSlot}`
            : '',
          (template.grantedAbilities ?? []).length > 0
            ? `grants: ${(template.grantedAbilities ?? []).join(', ')}`
            : '',
          template.description ?? '',
        ].filter((line) => line.length > 0).join('\n');
        cell.setAttribute('aria-label', template.label);
      }
      container.appendChild(cell);
    }

    // ── Inventory size: how full the backpack is ─────────────────────────────
    const sizeLine = document.createElement('div');
    sizeLine.className = 'inv-satchel-size';
    sizeLine.textContent = `${backpack.filter((uuid) => uuid !== undefined).length} / ${maxBackpackSize}`;
    container.appendChild(sizeLine);

    this._renderSatchelGrants(playerId);
  }

  /**
   * One satchel cell.
   *
   * Built by a helper rather than inline twice, because the two call sites differ
   * only in label and behaviour and the CSS class list is the part that has to
   * match between them.
   */
  private _satchelSlot(opts: {
    instance: { templateId: string } | undefined;
    label: string;
    equipped: boolean;
    onActivate: (() => void) | undefined;
  }): HTMLButtonElement {
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = `inv-satchel-slot${opts.equipped ? ' equipped' : ' equippable'}`;

    const glyph = document.createElement('div');
    glyph.className = 'inv-satchel-glyph';
    glyph.textContent = opts.instance !== undefined
      ? shortSigils(opts.instance.templateId)
      : '·';
    cell.appendChild(glyph);

    const label = document.createElement('div');
    label.className = 'inv-satchel-label';
    label.textContent = opts.label;
    cell.appendChild(label);

    if (opts.onActivate !== undefined) {
      this._listenerRegistry.addEventListener(cell, 'click', opts.onActivate);
    }
    return cell;
  }

  /**
   * The grant readout: what each slot fires, and what owns it.
   *
   * PRESENT BECAUSE "I equipped it and nothing happened" is the most expensive
   * question in this whole feature, and a line naming the ability turns it into
   * one the player can check against `__getGrants()`. A source item of null is
   * printed as a FAILURE because it is one: an ability with no owning item casts
   * fine, but its projectiles get no ownership key and the zero-leak sweep can
   * never find them.
   */
  private _renderSatchelGrants(playerId: string): void {
    const grantsEl = this._satchelGrants;
    if (grantsEl === null) return;
    grantsEl.replaceChildren();
    const abilitySystem = resolveAbilitySystem();
    if (abilitySystem === null) return;
    const items = Engine.getGasItemSystem();
    if (items === null) return;

    for (const slot of SATCHEL_SLOTS) {
      const abilityId = items.getActiveAbilityId(playerId, slot);
      if (abilityId === null) continue;
      const source = abilitySystem.getAbilitySourceItem(playerId, abilityId);
      const line = document.createElement('div');
      line.className = source === null ? 'grant-off' : 'grant-on';
      line.textContent = `${SATCHEL_SLOT_LABEL[slot] ?? slot}: ${abilityId}`
        + (source === null ? ' · NOT ITEM-BOUND' : ` · ${source}`);
      line.title = source === null
        ? 'This ability has no owning item. Its world objects cannot be cleaned up on unequip.'
        : `Owned by ${source}`;
      grantsEl.appendChild(line);
    }
  }

  private _manager: InventoryGridManager;
  private _enabled  = false;
  private _open     = false;
  private _listenerRegistry = new EventListenerRegistry();
  private _toolbarEnabledForInventory = false;
  /**
   * The GAS item system, resolved LATE rather than captured.
   *
   * The panel is constructed in `bootstrapInventoryStack` and the item system is
   * bound later, so a captured instance is null forever and the satchel renders
   * "no satchel in this mode" with no error anywhere. A resolver is the difference
   * between that and a working panel.
   */
  private _satchelResolver: SatchelResolver | null = null;

  // DOM nodes
  private _panel:      HTMLDivElement | null = null;
  private _grid:       HTMLDivElement | null = null;
  private _equip:      HTMLDivElement | null = null;
  private _infoBar:    HTMLDivElement | null = null;
  /** The GAS inventory section. See `_buildPanel` for why it lives here. */
  private _satchel:      HTMLDivElement | null = null;
  private _satchelSlots: HTMLDivElement | null = null;
  private _satchelGrants: HTMLDivElement | null = null;
  /**
   * The engine-rendered character at the centre of the doll.
   *
   * BUILT ON THE FIRST RENDER, NOT IN THE CONSTRUCTOR. A `WebGLRenderer` is a
   * GPU context for the whole session, and a player who never opens the bag
   * should not be paying for one — the panel is constructed during bootstrap
   * for every client, in play mode and in the editor.
   *
   * Built once and then kept, rather than per open, because of what a browser
   * does to a failed request: Chrome allows sixteen live contexts and the
   * seventeenth request FAILS. Retrying on every open would mean a player who
   * hit the cap sees the doll once, then never again, with nothing to
   * distinguish that from a panel that is merely closed.
   */
  private _character: InventoryCharacterView | null = null;
  /** Latched when no context was available, so `_ensureCharacter` stops asking. */
  private _characterUnavailable = false;
  /**
   * Footer slot the live toolbar is docked into while the panel is open.
   *
   * The panel OWNS this host and is responsible for releasing it: `close()`
   * undocks and `destroy()` undocks, because `ToolbarSystem` remembers the host
   * across a teardown by design. A dock left pointing at a removed subtree would
   * quietly swallow the toolbar's next build into nothing.
   */
  private _toolbarDock: HTMLDivElement | null = null;
  /**
   * Whether the toolbar was on screen before the panel docked it.
   *
   * Docking forces the bar visible — `ToolbarSystem.setVisible` is wired to the
   * INPUT CONTEXT, not to this panel, so a bag opened outside gameplay would
   * otherwise dock a `display: none` bar the player cannot see. Restoring this on
   * close is what keeps that force from leaking past the panel.
   */
  private _toolbarWasVisible = true;
  private _ghost:      HTMLDivElement | null = null;
  private _highlight:  HTMLDivElement | null = null;
  private _ctxMenu:    HTMLDivElement | null = null;

  // Drag state
  private _drag: {
    instanceId: string;
    itemId:     string;
    def:        ItemInfo;
    /** Pixel offset of cursor within the item's top-left corner */
    offPxX:     number;
    offPxY:     number;
    /** Current snap cell (grid coords) */
    snapX:      number;
    snapY:      number;
    toolbarSlotIndex: number | null;
    /**
     * Equipment slot under the cursor, or null.
     *
     * The file header has claimed "drag-to-equip" since before the paper doll
     * had more than two slots, but `_onMouseMove` only ever looked at the grid
     * and the toolbar — so the claim described a gesture that did not exist.
     * Dragging a helmet onto the head is what a player reaches for without being
     * told, and with nine slots it is the primary gesture.
     */
    equipSlot:  EquipmentSlot | null;
    valid:      boolean;
  } | null = null;

  // Key handler ref for cleanup
  private _keyHandler: ((e: KeyboardEvent) => void) | null = null;
  private _boundMouseMove: ((e: MouseEvent) => void) | null = null;
  private _boundMouseUp:   ((e: MouseEvent) => void) | null = null;

  constructor(manager: InventoryGridManager, satchelResolver?: SatchelResolver) {
    this._manager = manager;
    // Default to the live resolver rather than requiring every construction site
    // to remember. There are two of them and both had to pass it explicitly for
    // the panel to work, which is the signature of a default that should have
    // been the default.
    this._satchelResolver = satchelResolver ?? resolveSatchel;
    this._injectCSS();
    this._buildPanel();
    this._attachKeys();

    // Re-render whenever inventory changes
    manager.onChange(() => {
      console.log(`[InventoryGridUI] Inventory changed, panel open: ${this._open}`);
      if (this._open) {
        console.log('[InventoryGridUI] Re-rendering inventory panel');
        this._render();
      }
    });

    // The GRID's change signal is not enough for the satchel. The two are
    // separate stores with separate notifications, so a grant given through the
    // GAS inventory fires nothing on the grid and the satchel would keep showing
    // the state from the last time the panel happened to be open.
    //
    // `stateMutation` is the project's general inventory-notification channel and
    // several systems publish on it, so the payload is FILTERED BY SOURCE rather
    // than re-derived: reacting to all of them would rebuild the whole panel on
    // every pickup and every gold change in the world.
    //
    // `_open` is checked here and not inside the handler for a reason that is
    // about correctness rather than speed — the mutation fires while the window
    // is hidden, and re-rendering into a detached subtree is how these panels
    // accumulate detached nodes.
    this._disposers.push(gameBus.on('stateMutation', (payload: { source?: unknown }) => {
      if (payload?.source !== 'itemInstanceSystem') return;
      if (this._open) this._renderSatchel();
    }));
  }

  /**
   * Release handlers owned by this panel.
   *
   * Its OWN array rather than the `EventListenerRegistry`, because that registry
   * is for DOM listeners and this is a bus subscription with a different
   * teardown contract — the bus outlives the panel, so leaving this attached is
   * a listener on a destroyed UI, which is exactly the shape the teardown gate
   * looks for.
   */
  private _disposers: Array<() => void> = [];

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  enable(): void  { this._enabled = true; }
  disable(): void { this._enabled = false; this.close(); }

  open(): void {
    if (!this._panel) {
      console.warn('[InventoryGridUI.open] Cannot open - panel missing');
      return;
    }

    const toolbar = Engine.getToolbarSystem();
    if (toolbar && !toolbar.isEnabled()) {
      this._toolbarEnabledForInventory = true;
    }
    Engine.ensureGameplayUiActive();
    this._enabled = true;

    // Dock the hotbar into the panel's footer. AFTER `ensureGameplayUiActive()`
    // — which is what creates the toolbar — and BEFORE the panel is shown, so the
    // bar is never on screen at the bottom of the viewport for a frame between
    // being moved and the panel covering it.
    this._dockToolbar();

    console.log('[InventoryGridUI] Opening inventory panel');
    this._open = true;
    this._panel.style.display = 'flex';
    // Release pointer lock so the player can interact
    if (document.pointerLockElement) document.exitPointerLock();
    this._render();
    // AFTER the first render, so the doll's first painted frame is the one the
    // panel opens on rather than the bare-handed default that preceded it.
    this._character?.start();

    // Move focus into the panel. Without this the first Tab press after
    // opening goes wherever the document happened to leave focus, so the
    // panel is keyboard-invisible until the player tabs their way across the
    // whole page to reach it.
    this._panel.querySelector<HTMLElement>('.inv-item, .inv-equip-slot')?.focus();
  }

  close(): void {
    if (!this._panel) return;
    this._open = false;
    this._panel.style.display = 'none';
    this._stopDrag();
    this._hideCtxMenu();
    // The doll's render loop stops with the panel. A modal that is open for four
    // seconds and then closed for six minutes must not keep a WebGL context
    // submitting frames for those six minutes — and `start()` on the next open
    // picks the loop back up where it left off.
    this._character?.stop();

    // Hand the hotbar back to the HUD. This is the mirror of `_dockToolbar` and
    // has to run BEFORE the teardown branch below: that branch calls
    // `toolbar.disable()`, which destroys the bar's DOM, and undocking a
    // destroyed element would leave the toolbar believing it is docked with
    // nothing in it.
    this._undockToolbar();

    // Return focus to whatever opened the panel. Without this the focused cell
    // stays focused inside a `display: none` subtree, so the next Tab press
    // starts from the top of the document again — and, in a game where the
    // panel opens on a keypress, the browser scrolls the page to do it.
    if (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement) {
      const active = document.activeElement;
      if (this._panel.contains(active)) {
        (document.body as HTMLElement).focus?.();
      }
    }

    if (this._toolbarEnabledForInventory && !Engine.isEngineInPlayMode()) {
      Engine.getToolbarSystem()?.disable();
      this._toolbarEnabledForInventory = false;
    }
  }

  toggle(): void {
    if (this._open) this.close(); else this.open();
  }

  isOpen(): boolean { return this._open; }

  /**
   * NOT called every frame, whatever a comment here used to say.
   *
   * The engine only ticks an `update(dt)` that is registered as an auxiliary
   * system, and this panel is not: it is constructed by
   * `bootstrapInventoryStack`, which does not register with `EngineController`,
   * and it is absent from every live auxiliary list. The only registration is in
   * `EngineBootstrapper`, which is unreachable. Anything added here in the
   * belief that it runs per frame would never execute at all.
   *
   * So the two things that DO animate while the panel is open drive themselves:
   * the paper doll's character runs its own `requestAnimationFrame`, gated on
   * `open()`/`close()`, and the hotbar's cooldown meters are ticked by the
   * `ToolbarSystem` entry in `RuntimeAuxiliaryAssembly`. This method stays the
   * panel's seam for a future per-frame need, with the trap documented.
   */
  update(_dt: number): void { /* deliberately empty — see above */ }

  // ── CSS injection ─────────────────────────────────────────────────────────

  private _injectCSS(): void {
    if (document.getElementById('inv-styles')) return;
    const s = document.createElement('style');
    s.id = 'inv-styles';
    s.textContent = `
      #inv-panel {
        display: none;
        position: fixed;
        inset: 0;
        align-items: center;
        justify-content: center;
        background: rgba(0,0,0,0.72);
        z-index: ${OGUI.zMenu + 50};
        font-family: ${OGUI.font};
      }
      #inv-window {
        display: flex;
        flex-direction: column;
        background: rgba(12,12,12,0.97);
        border: 1px solid ${OGUI.border};
        box-shadow: 0 8px 48px rgba(0,0,0,0.9);
        min-width: 660px;
        /* Belt to the braces: the paper doll is sized to fit, but a long item
           tooltip, a 40-entry stat block or a very small window can still push
           past the viewport, and this panel has no other way out — the page
           itself is overflow:hidden. */
        max-height: 92vh;
        overflow-y: auto;
        overflow-x: hidden;
        user-select: none;
        /* THE PANEL USED TO BE ~1850px WIDE ON A 1920px SCREEN, with the doll and
           the bag crammed into the left third and a third of the height empty.
           The cause is not any one element but the SUM: a wrapping flex row's
           max-content width is the sum of its items, so the satchel's 26 tiles
           were allowed to sit in one 1300px line, and with no width on the
           window the panel grew to fit exactly that.

           So the window gets a WIDTH, not only a max-width. CSS min() rather than
           a bare max-width so a 1280px laptop gets a narrower panel instead of
           a horizontal scrollbar the panel has no way to shed. */
        width: min(1180px, 96vw);
      }
      #inv-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 10px 16px 8px;
        border-bottom: 1px solid ${OGUI.borderDim};
        background: rgba(20,20,20,0.6);
      }
      #inv-header-title {
        font-size: 12px;
        letter-spacing: 4px;
        color: ${OGUI.textHead};
      }
      #inv-header-hint {
        font-size: 9px;
        letter-spacing: 1.5px;
        color: ${OGUI.textDim};
      }
      #inv-close-btn {
        background: transparent;
        border: 1px solid ${OGUI.borderDim};
        color: ${OGUI.textSec};
        padding: 3px 10px;
        cursor: pointer;
        font-family: ${OGUI.font};
        font-size: 11px;
        letter-spacing: 1px;
        transition: color 0.1s, border-color 0.1s;
      }
      #inv-close-btn:hover { color: ${OGUI.textPri}; border-color: ${OGUI.border}; }
      /* The close button is reachable by keyboard (it is a real <button>), so
         it needs a focus ring as much as the rest of the interface does. */
      #inv-close-btn:focus-visible {
        outline: none;
        box-shadow: ${OGUI_FOCUS.ring};
      }
      #inv-body {
        display: flex;
        align-items: flex-start;
        gap: 0;
        padding: 14px;
        /* Wraps because the window is now width-bounded: on a narrow viewport the
           satchel drops under the doll and the bag rather than being clipped by
           the window's overflow-x:hidden. */
        flex-wrap: wrap;
      }
      #inv-equip-panel {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding-right: 14px;
        border-right: 1px solid ${OGUI.borderDim};
        margin-right: 14px;
      }
      /* ── The paper doll stage ─────────────────────────────────────────────
         The character lives here, at the BACK, and the slots live on top of it.
         Sized from InventoryDollLayout rather than per-slot, so the stage is
         the same whether it holds nine slots or one, and so the canvas has a box
         to be centred in that no slot can change. */
      #inv-doll-stage {
        position: relative;
        width: ${EQUIP_DOLL_STAGE_WIDTH}px;
        height: ${EQUIP_DOLL_STAGE_HEIGHT}px;
        /* The silhouette the doll falls back to. ON THE STAGE, not on the
           character's host, because the host does not exist when there was no
           WebGL context for it — and a doll whose middle is a flat black hole
           is exactly what made this look broken before. */
        background:
          radial-gradient(ellipse at 50% 26%, rgba(120,130,145,0.20) 0%, rgba(0,0,0,0) 40%),
          radial-gradient(ellipse at 50% 62%, rgba(120,130,145,0.12) 0%, rgba(0,0,0,0) 55%),
          linear-gradient(180deg, rgba(255,255,255,0.030), rgba(255,255,255,0) 74%);
      }
      /* The engine-rendered character. Transparent scene background so the
         stage's own backdrop shows through, and pointer-events ON because the
         doll is drag-to-turn. The slots above it are what take clicks. */
      #inv-character {
        position: absolute;
        inset: 0;
        z-index: 0;
        cursor: grab;
        touch-action: none;
      }
      #inv-character:active { cursor: grabbing; }
      #inv-character canvas {
        display: block;
        width: 100%;
        height: 100%;
        /* Rendered at a third of display size (see InventoryCharacterView), so
           the upscale has to be nearest-neighbour or the paper doll is the only
           smooth thing on the panel. */
        image-rendering: pixelated;
      }
      #inv-equip-doll {
        position: absolute;
        inset: 0;
        z-index: 1;
        display: grid;
        grid-template-columns: ${EQUIP_DOLL_COLUMN_TRACKS};
        grid-template-rows: repeat(${EQUIP_DOLL_ROWS}, ${CELL}px);
        gap: ${CELL_GAP}px;
        /* The GRID is a positioning context, not a click target. Without this the
           whole stage — including the gap between slots — would swallow pointer
           events that have to reach the panel's drag handling. */
        pointer-events: none;
      }
      .inv-section-label {
        font-size: 9px;
        letter-spacing: 2px;
        color: ${OGUI.textHead};
        margin-bottom: 6px;
      }
      /* ── The Satchel: the GAS inventory ──────────────────────────────────
         A SEPARATE SECTION IN THE SAME WINDOW, not a second panel and not a
         second window. Three reasons, and the first is the one that matters:

         1. The two inventories can only be edited through different systems, and
            a player has no reason to know that. \`ItemInstanceSystem\` holds the
            ability-granting items and \`InventoryGridManager\` holds the Frontier
            loadout; a second window for the first would be a modal over a modal,
            opened by a different key, and the player would learn two rules where
            one would do.
         2. Equipping has to actually WORK, and it only does through
            \`ItemInstanceSystem.equip\` — which is what re-derives the grant map
            that gives projectiles their ownership key. A read-only list would be
            decoration.
         3. The window is already tall, already scrollable and already has the
            paper doll. A section costs a row of CSS.

         Styled distinctly from the grid above so the two stores are never
         confused: the grid is the loadout, the satchel is what you are carrying. */
      #inv-satchel {
        flex: 1 1 300px;
        min-width: 240px;
        /* The upper bound is the fix, not the lower one. A bare flex-grow lets a
           26-tile satchel claim 1300px of the window and leaves the doll and the
           bag sharing the remainder; capped here it wraps into rows and the
           window keeps its proportions. */
        max-width: 460px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }
      #inv-satchel-slots {
        display: grid;
        /* auto-fill rather than a fixed column count, so the tiles reflow to
           whatever width the satchel actually got instead of overflowing it or
           leaving a gap when it is given more. */
        grid-template-columns: repeat(auto-fill, ${CELL}px);
        gap: 6px;
      }
      .inv-satchel-slot {
        width: ${CELL}px;
        height: ${CELL}px;
        border: 1px solid ${OGUI.borderDim};
        background: rgba(120,150,200,0.05);
        position: relative;
        cursor: pointer;
        box-sizing: border-box;
        transition: border-color 0.1s, background 0.1s;
        overflow: hidden;
      }
      .inv-satchel-slot:hover { border-color: ${OGUI.border}; background: rgba(120,150,200,0.10); }
      .inv-satchel-slot:focus-visible {
        outline: none;
        border-color: ${OGUI.textAct};
        box-shadow: ${OGUI_FOCUS.ring};
      }
      .inv-satchel-slot.equipped { border-color: ${OGUI.textAct}; background: rgba(120,150,200,0.16); }
      .inv-satchel-slot.equippable { border-style: dashed; }
      .inv-satchel-label {
        position: absolute;
        bottom: 3px;
        left: 0; right: 0;
        text-align: center;
        font-size: 7px;
        letter-spacing: 1px;
        color: ${OGUI.textDim};
        pointer-events: none;
      }
      .inv-satchel-glyph {
        position: absolute;
        top: 3px; left: 0; right: 0;
        text-align: center;
        font-size: 13px;
        color: ${OGUI.textSec};
        pointer-events: none;
      }
      .inv-satchel-empty {
        font-size: 10px;
        color: ${OGUI.textDim};
        padding: 6px 0;
        font-style: italic;
      }
      /* Backpack fill: how many of the capacity slots are occupied. Small,
         monochrome line under the tiles, so the player can see at a glance
         whether the bag is nearly full. */
      .inv-satchel-size {
        font-size: 9px;
        color: ${OGUI.textDim};
        padding-top: 4px;
        border-top: 1px solid ${OGUI.borderDim};
        margin-top: 4px;
        text-align: right;
      }
      /* The granted-ability readout. Present because "I equipped it and nothing
         happened" is the single most expensive question in this whole feature,
         and a line that names the ability turns it into one the player can
         check against \`__getGrants()\`. */
      #inv-satchel-grants {
        font-size: 9px;
        color: ${OGUI.textSec};
        line-height: 1.5;
        min-height: 12px;
      }
      #inv-satchel-grants .grant-on { color: ${OGUI.textAct}; }
      #inv-satchel-grants .grant-off { color: ${OGUI.textDim}; }
      .inv-equip-slot {
        /* Size comes from the grid track, not from a hardcoded height: the old
           fixed 2x3-cell box is what made nine slots overflow the viewport. */
        min-width: 0;
        min-height: 0;
        overflow: hidden;
        border: 1px solid ${OGUI.border};
        background: rgba(255,255,255,0.03);
        position: relative;
        cursor: pointer;
        transition: border-color 0.1s, background 0.1s;
        box-sizing: border-box;
        /* The grid is pointer-events:none so its gaps do not eat drags; every
           slot has to turn that back on for itself. */
        pointer-events: auto;
      }
      /* AN EMPTY SLOT HAS TO LOOK LIKE A SLOT.
         It used to be borderDim (rgba(70,70,70,0.6)) on a 1.2%-white fill,
         which against this panel is a border you cannot see and a fill you
         cannot see — so the doll read as the words AMULET HELM GLOVES floating in
         the dark and the panel read as broken. Dashed plus a real fill is the
         standard empty-container signal and costs one rule. */
      .inv-equip-slot[data-empty="true"] {
        border-style: dashed;
        border-color: rgba(96, 96, 96, 0.55);
        background:
          repeating-linear-gradient(
            135deg,
            rgba(255,255,255,0.022) 0 6px,
            rgba(255,255,255,0) 6px 12px
          );
      }
      .inv-equip-slot[data-empty="true"]:hover { border-color: ${OGUI.borderSel}; }
      .inv-equip-slot:hover { border-color: ${OGUI.borderSel}; }
      .inv-equip-slot:focus-visible {
        outline: none;
        border-color: ${OGUI.textAct};
        box-shadow: ${OGUI_FOCUS.ring};
      }
      .inv-equip-slot-label {
        position: absolute;
        bottom: 4px;
        left: 0; right: 0;
        text-align: center;
        font-size: 8px;
        letter-spacing: 2px;
        color: ${OGUI.textDim};
        pointer-events: none;
        /* The label now sits over the character as often as over the panel
           background — helm, amulet, belt and boots land on the figure — so it
           needs its own contrast rather than inheriting whatever is behind it. */
        text-shadow: 0 1px 2px rgba(0,0,0,0.95), 0 0 4px rgba(0,0,0,0.85);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      /* An equipped slot's name is a caption for a thing you can see; an empty
         slot's name is a placeholder, and the two should not compete. */
      .inv-equip-slot.equipped .inv-equip-slot-label { color: ${OGUI.textSec}; }
      /* Equipped reads as a FILLED socket, not as a brighter outline: the item's
         own colour is the background (see _renderEquipPanel), so the slot only
         has to stop looking like an empty box. */
      .inv-equip-slot.equipped {
        border-style: solid;
        border-color: ${OGUI.borderSel};
        box-shadow: inset 0 0 0 1px rgba(255,255,255,0.05);
      }
      /* ── The hotbar dock ───────────────────────────────────────────────────
         A footer row for the live in-game toolbar. justify-content: center
         because the toolbar's floating position centres itself with
         left:50% plus translateX(-50%), and the docked wrapper drops both in
         favour of margin:0 auto inside a flex row that is already centred —
         so without this the cells would sit hard left of the panel.

         No height of its own: an empty dock collapses to nothing rather than
         leaving a bordered bar with nothing in it, which is what happens before
         the toolbar is enabled or after it has been torn down. */
      #inv-toolbar-dock {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 16px;
        padding: 12px 16px;
        border-top: 1px solid ${OGUI.borderDim};
        background: rgba(8,8,8,0.55);
        flex-wrap: wrap;
        /* Transparent to clicks, like the toolbar's own wrapper. The dock's
           padding and its label are not controls, and a 72px strip in the middle
           of the panel that swallows presses aimed past it is worse than an
           inert one — the cells re-enable pointer events themselves. */
        pointer-events: none;
      }
      #inv-toolbar-dock > .inv-section-label { margin-bottom: 0; }
      /* The docked wrapper becomes a plain flex child (ToolbarSystem clears
         position, bottom, left, transform and z-index when docked), so it needs
         no rule of its own here — only the dock has to be a flex row for
         margin:0 auto to centre it. Cells keep the pointer-events:auto the
         toolbar gives them, which is what makes them droppable. */
      #inv-toolbar-dock > #ogui-toolbar { pointer-events: none; }
      #inv-grid-wrap { position: relative; }
      #inv-grid {
        position: relative;
        overflow: hidden;
      }
      .inv-grid-bg {
        position: absolute;
        inset: 0;
        pointer-events: none;
      }
      .inv-item {
        position: absolute;
        box-sizing: border-box;
        cursor: grab;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: flex-start;
        border: 1px solid rgba(255,255,255,0.12);
        transition: box-shadow 0.08s, border-color 0.08s;
        overflow: hidden;
        z-index: 1;
      }
      .inv-item:hover { border-color: ${OGUI.borderSel}; box-shadow: 0 0 6px rgba(180,180,180,0.15); }
      .inv-item:active { cursor: grabbing; }
      .inv-item.equipped { border-color: ${OGUI.ok}; }
      /* Grid cells are focusable (see _renderItem), so they get the same
         focus treatment as every other control. Without it, the entire
         inventory - the one panel that is pure pointer interaction - is
         unreachable by keyboard and its focus is invisible.
         NOTE: no backticks in comments inside this template literal. */
      .inv-item:focus-visible {
        outline: none;
        border-color: ${OGUI.textAct};
        box-shadow: ${OGUI_FOCUS.ring};
      }
      /* The generated icon is the item's real identity; the letter is a
         fallback. The icon therefore owns the upper part of the cell and the
         label sits BELOW it. Overlaying the letter on top of a semi-transparent
         icon — which is what this did — produced a double image and unreadable
         text on exactly the items that mattered most. */
      .inv-item-symbol {
        font-size: 9px;
        letter-spacing: 1.5px;
        color: ${OGUI.textPri};
        font-weight: bold;
        pointer-events: none;
        text-shadow: 0 1px 2px rgba(0,0,0,0.9);
        flex: 0 0 auto;
        max-width: 100%;
        padding: 0 2px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        text-align: center;
      }
      .inv-item-qty {
        position: absolute;
        bottom: 2px;
        right: 4px;
        font-size: 9px;
        color: ${OGUI.textWhite};
        font-weight: bold;
        pointer-events: none;
        /* 8px grey on a dark cell was the least legible number in the panel,
           and this is the number that decides how many you actually have. */
        text-shadow: 0 1px 3px rgba(0,0,0,0.95), 0 0 6px rgba(0,0,0,0.8);
        font-variant-numeric: tabular-nums;
      }
      .inv-item-equip-badge {
        position: absolute;
        top: 2px;
        right: 3px;
        font-size: 7px;
        letter-spacing: 0.5px;
        color: ${OGUI.ok};
        pointer-events: none;
      }
      #inv-highlight {
        position: absolute;
        pointer-events: none;
        z-index: 3;
        transition: background 0.05s;
      }
      #inv-ghost {
        position: fixed;
        pointer-events: none;
        z-index: ${OGUI.zMenu + 60};
        opacity: 0.82;
        cursor: grabbing;
        display: flex;
        align-items: center;
        justify-content: center;
        border: 1px solid ${OGUI.borderSel};
        overflow: hidden;
      }
      #inv-ghost-sym {
        font-size: 10px;
        letter-spacing: 1.5px;
        color: rgba(200,200,200,0.85);
        font-weight: bold;
        text-shadow: 0 1px 2px rgba(0,0,0,0.8);
      }
      #inv-info-bar {
        min-height: 52px;
        padding: 10px 16px;
        border-top: 1px solid ${OGUI.borderDim};
        background: rgba(10,10,10,0.5);
        display: flex;
        gap: 20px;
        align-items: flex-start;
      }
      #inv-info-name {
        font-size: 11px;
        color: ${OGUI.textPri};
        letter-spacing: 1px;
        white-space: nowrap;
      }
      #inv-info-desc {
        font-size: 10px;
        color: ${OGUI.textSec};
        letter-spacing: 0.5px;
        margin-top: 3px;
      }
      #inv-info-stats {
        font-size: 9px;
        color: ${OGUI.textHead};
        margin-top: 3px;
        letter-spacing: 0.8px;
      }
      #inv-ctx-menu {
        position: fixed;
        background: rgba(14,14,14,0.98);
        border: 1px solid ${OGUI.border};
        box-shadow: ${OGUI_SHADOW.panel};
        z-index: ${OGUI.zMenu + 70};
        min-width: 140px;
        padding: 4px 0;
        font-family: ${OGUI.font};
        text-transform: uppercase;
        letter-spacing: 1px;
      }
      .inv-ctx-item {
        padding: 6px 16px;
        font-size: 10px;
        letter-spacing: 1px;
        color: ${OGUI.textPri};
        cursor: pointer;
        transition: background ${OGUI_MOTION.fast} ${OGUI_MOTION.ease},
                    color ${OGUI_MOTION.fast} ${OGUI_MOTION.ease};
      }
      .inv-ctx-item:hover,
      .inv-ctx-item:focus-visible {
        background: ${OGUI.bgSelected};
        color: ${OGUI.textAct};
        outline: none;
      }
      .inv-ctx-item.danger { color: ${OGUI.warn}; }
      .inv-ctx-item.danger:hover,
      .inv-ctx-item.danger:focus-visible { color: ${OGUI.deathText}; }
      #inv-equip-totals {
        margin-top: 10px;
        padding-top: 8px;
        border-top: 1px solid ${OGUI.borderDim};
        font-size: 9px;
        letter-spacing: 0.8px;
      }
      .inv-equip-total-row {
        display: flex;
        justify-content: space-between;
        gap: 10px;
        color: ${OGUI.textSec};
        line-height: 1.7;
      }
      .inv-equip-total-defense {
        color: ${OGUI.textAct};
        font-weight: bold;
        font-variant-numeric: tabular-nums;
      }
    `;
    document.head.appendChild(s);
  }

  // ── Panel construction ────────────────────────────────────────────────────

  private _buildPanel(): void {
    this._panel = document.createElement('div');
    this._panel.id = 'inv-panel';
    // The panel is a modal dialog: it traps nothing today, so a Tab press can
    // walk out of it into the HUD behind it while the panel is still open. The
    // role and label let assistive technology announce what opened.
    this._panel.setAttribute('role', 'dialog');
    this._panel.setAttribute('aria-modal', 'true');
    this._panel.setAttribute('aria-label', 'Inventory');

    const win = document.createElement('div');
    win.id = 'inv-window';

    // Header
    const header = document.createElement('div');
    header.id = 'inv-header';

    const headerText = document.createElement('div');

    const headerTitle = document.createElement('div');
    headerTitle.id = 'inv-header-title';
    headerTitle.textContent = 'Inventory';
    headerText.appendChild(headerTitle);

    // Built from nodes rather than an innerHTML string with `&nbsp;` separators.
    // The hint is the panel's only explanation of its three interactions, so
    // it is worth reading; the separators were non-breaking spaces, which
    // screen readers announce as nothing at all.
    const headerHint = document.createElement('div');
    headerHint.id = 'inv-header-hint';
    const hints: Array<[string, string]> = [
      ['I', 'Toggle'],
      ['Drag', 'Move items'],
      ['Right-click', 'Options'],
    ];
    hints.forEach(([key, text], index) => {
      if (index > 0) {
        const sep = document.createElement('span');
        sep.textContent = '·';
        sep.style.margin = '0 6px';
        sep.style.opacity = '0.5';
        headerHint.appendChild(sep);
      }
      if (key.length <= 2) {
        const cap = document.createElement('span');
        cap.className = 'ogui-kbd';
        cap.textContent = key;
        headerHint.appendChild(cap);
        headerHint.appendChild(document.createTextNode(` ${text}`));
      } else {
        headerHint.appendChild(document.createTextNode(text));
      }
    });

    headerText.appendChild(headerHint);
    header.appendChild(headerText);

    const closeBtn = document.createElement('button');
    closeBtn.id = 'inv-close-btn';
    closeBtn.type = 'button';
    // The visible label was a bare "✕" glyph, which is a font-dependent
    // character rather than a shape, and announced nothing useful.
    closeBtn.textContent = 'Close';
    closeBtn.setAttribute('aria-label', 'Close inventory');
    // Wired here rather than looked up after the panel is assembled. The
    // element is in hand, so a second `querySelector` for the same id would
    // only be a way to end up binding to the wrong node if the id ever
    // appeared twice.
    this._listenerRegistry.addEventListener(closeBtn, 'click', () => this.close());
    header.appendChild(closeBtn);

    win.appendChild(header);

    // Body
    const body = document.createElement('div');
    body.id = 'inv-body';

    // Equip panel
    this._equip = document.createElement('div');
    this._equip.id = 'inv-equip-panel';
    body.appendChild(this._equip);

    // Grid wrap
    const gridWrap = document.createElement('div');
    gridWrap.id = 'inv-grid-wrap';

    this._grid = document.createElement('div');
    this._grid.id = 'inv-grid';
    gridWrap.appendChild(this._grid);
    body.appendChild(gridWrap);

    // ── The Satchel: the GAS inventory, below the grid ────────────────────
    // A SIBLING of the grid inside the same body, so it gets the grid's column
    // for free and needs no absolute positioning or a second window.
    this._satchel = document.createElement('div');
    this._satchel.id = 'inv-satchel';

    const satchelLabel = document.createElement('div');
    satchelLabel.className = 'inv-section-label';
    // Named in the UI, not in a tooltip: the two inventories are different
    // systems and a player who does not know that will spend the whole session
    // wondering why an item they were given is nowhere to be found.
    satchelLabel.textContent = 'Satchel';
    this._satchel.appendChild(satchelLabel);

    this._satchelSlots = document.createElement('div');
    this._satchelSlots.id = 'inv-satchel-slots';
    this._satchel.appendChild(this._satchelSlots);

    this._satchelGrants = document.createElement('div');
    this._satchelGrants.id = 'inv-satchel-grants';
    this._satchel.appendChild(this._satchelGrants);

    body.appendChild(this._satchel);

    // ── The satchel swallows its own clicks (UI-001) ─────────────────────────
    //
    // The inventory panel is a DOM overlay over a WebGL canvas that is running a
    // game, so EVERY event that reaches a global listener is a game input unless
    // somebody stops it. Three phases, because three separate things in this
    // engine are listening for a mouse:
    //
    //  - `pointerdown` — engine input router and the camera
    //  - `mousedown`   — input router / debug hotkeys / the dismiss-on-click-outside
    //                    listener this very panel installs for its context menu
    //  - `click`       — `Engine` click-to-select / pick
    //
    // Stopping one is not stopping the others: an event that is prevented at
    // `mousedown` has already delivered its `pointerdown`, and the camera has
    // already turned a corner toward it. The tell that this was missing at all
    // was a RIGHT-CLICK on a satchel slot rotating the view — the same click the
    // menu was meant to answer.
    //
    // ATTACHED TO THE CONTAINER, not to each tile. A listener that has to be
    // re-attached whenever a tile is re-rendered is a listener that gets missed,
    // and the tiles are re-rendered on every inventory change, which on the
    // frontier is every kill.
    //
    // The handler is on the CONTAINER and the tiles are children, so a click on
    // a tile bubbles to it. It stops there. The panel's own handlers run first —
    // they are attached to the tiles and to the panel, closer to the target — so
    // nothing the player is trying to do is prevented by this.
    const swallowPointer = (event: Event) => { event.stopPropagation(); };
    this._listenerRegistry.addEventListener(this._satchel, 'pointerdown', swallowPointer);
    this._listenerRegistry.addEventListener(this._satchel, 'mousedown', swallowPointer);
    this._listenerRegistry.addEventListener(this._satchel, 'click', swallowPointer);
    // Pointerup as well: the camera's drag-to-look tracks the gesture, and a
    // pointerup that escapes after a pointerdown that did not leaves the camera
    // believing the drag is still live. It reads as a camera that keeps turning
    // after the button is released.
    this._listenerRegistry.addEventListener(this._satchel, 'pointerup', swallowPointer);
    // And contextmenu: the right-click that opens this menu is a right-click the
    // browser wants to answer with its own menu on the canvas below.
    this._listenerRegistry.addEventListener(this._satchel, 'contextmenu', swallowPointer);

    win.appendChild(body);

    // ── The hotbar dock ─────────────────────────────────────────────────────
    // The footer slot the LIVE in-game toolbar moves into while this panel is
    // open. Empty until then, and that is not a placeholder: `open()` docks the
    // real `#ogui-toolbar` element in and `close()` moves the same element back
    // out, so there is exactly one toolbar and this is only ever where it sits.
    // A second toolbar built here would be a second copy of the loadout, and the
    // copy inside the panel would be the one nobody can drag items onto.
    this._toolbarDock = document.createElement('div');
    this._toolbarDock.id = 'inv-toolbar-dock';

    const dockLabel = document.createElement('div');
    dockLabel.className = 'inv-section-label';
    dockLabel.textContent = 'Hotbar';
    this._toolbarDock.appendChild(dockLabel);

    win.appendChild(this._toolbarDock);

    // Info bar
    this._infoBar = document.createElement('div');
    this._infoBar.id = 'inv-info-bar';

    const infoText = document.createElement('div');
    infoText.id = 'inv-info-text';

    const infoName = document.createElement('div');
    infoName.id = 'inv-info-name';
    infoName.style.color = OGUI.textDim;
    infoName.textContent = 'Hover an item';
    infoText.appendChild(infoName);

    const infoDesc = document.createElement('div');
    infoDesc.id = 'inv-info-desc';
    infoText.appendChild(infoDesc);

    const infoStats = document.createElement('div');
    infoStats.id = 'inv-info-stats';
    infoText.appendChild(infoStats);

    this._infoBar.appendChild(infoText);
    win.appendChild(this._infoBar);

    this._panel.appendChild(win);
    document.body.appendChild(this._panel);

    // Click-outside to close [Tier 0A: Tracked listener]
    this._listenerRegistry.addEventListener(this._panel, 'mousedown', (e) => {
      if (e.target === this._panel) this.close();
    });

    // The close button's own click handler is attached at creation, above.

    // Context menu container
    this._ctxMenu = document.createElement('div');
    this._ctxMenu.id = 'inv-ctx-menu';
    this._ctxMenu.style.display = 'none';
    document.body.appendChild(this._ctxMenu);

    // Ghost drag element
    this._ghost = document.createElement('div');
    this._ghost.id = 'inv-ghost';
    this._ghost.style.display = 'none';
    this._ghost.innerHTML = `<span id="inv-ghost-sym"></span>`;
    document.body.appendChild(this._ghost);

    // Highlight overlay
    this._highlight = document.createElement('div');
    this._highlight.id = 'inv-highlight';
    this._highlight.style.display = 'none';
  }

  // ── Rendering ─────────────────────────────────────────────────────────────

  /**
   * Full re-render of equip panel, grid and satchel from current inventory state.
   *
   * The satchel is a SIBLING render, not part of either of the two above: it
   * reads a different store through a different port, and folding it into
   * `_renderGrid` would make the grid's data source the satchel's. It is called
   * here so that opening the panel shows all three, rather than the satchel
   * waiting for a mutation that may never come — which is what an earlier version
   * did, because the only caller was the bus listener.
   */
  private _render(): void {
    const inv = this._manager.getInventory();
    const character = this._ensureCharacter();
    this._renderEquipPanel(inv);
    this._renderGrid(inv);
    this._renderSatchel();
    if (character === null) return;
    // The appearance, unlike the loadout, is not an argument to `_render`: it
    // lives in the state store and the panel has no change signal for it. It is
    // read here as well as on the `PLAYER_APPEARANCE_CHANGED` bus event because
    // the menu writes it straight to the store, with no event, and a doll that
    // shows the default body until the player next reskins is worse than the
    // cost of one stringified compare per render.
    character.syncFromPlayer();
    character.setHeldItem(this._heldItemId(inv));
  }

  /**
   * The paper doll's character, built on first use.
   *
   * Returns null — permanently — when the browser would not give out a WebGL
   * context. The doll then keeps its slots and its backdrop, which is the whole
   * point of the fallback: an inventory panel that cannot render a picture must
   * still be an inventory panel.
   */
  private _ensureCharacter(): InventoryCharacterView | null {
    if (this._characterUnavailable) return null;
    if (this._character === null) {
      this._character = InventoryCharacterView.create();
      if (this._character === null) this._characterUnavailable = true;
    }
    return this._character;
  }

  /**
   * Moves the live in-game hotbar into the panel's footer.
   *
   * One toolbar, not two. `ToolbarSystem` hands over the same `#ogui-toolbar`
   * element it renders over the HUD, so the slots, the pins, the active-slot
   * indicator and the drag-hover state are the same objects the player has been
   * using all game — and a drop from the bag onto a hotbar slot inside the panel
   * is the same `assignInstanceToSlot` call that path always made.
   *
   * `setDockHost` handles the case where the toolbar has not been built yet by
   * remembering the host, which is why this does not care whether `enable()`
   * created the bar a moment ago or found one already running.
   */
  private _dockToolbar(): void {
    const dock = this._toolbarDock;
    const toolbar = Engine.getToolbarSystem();
    if (dock === null || toolbar === null) return;

    this._toolbarWasVisible = toolbar.isVisible();
    toolbar.setDockHost(dock);
    // `setVisible` follows the INPUT CONTEXT, not this panel. A bag opened from
    // the menu — where the context is 'ui' — would otherwise dock a bar the
    // player is looking straight at and cannot see. The previous state is in
    // `_toolbarWasVisible` and goes back on close.
    if (!this._toolbarWasVisible) toolbar.setVisible(true);
  }

  /** The inverse of `_dockToolbar`: the bar returns to the bottom of the HUD. */
  private _undockToolbar(): void {
    const toolbar = Engine.getToolbarSystem();
    if (toolbar === null || !toolbar.isDocked()) return;
    toolbar.setDockHost(null);
    if (!this._toolbarWasVisible) toolbar.setVisible(false);
    // Reset, so a close that ran without an open cannot restore a stale answer.
    this._toolbarWasVisible = true;
  }

  private _renderEquipPanel(inv: GridInventory | null): void {
    if (!this._equip) return;
    this._equip.innerHTML = '';

    const label = document.createElement('div');
    label.className = 'inv-section-label';
    label.textContent = 'EQUIPPED';
    this._equip.appendChild(label);

    // The view omits the weapon slot because the toolbar is its player-facing
    // home. The item remains equipped in inventory state and on the paper doll.
    // Other slots still come from the shared contract, so new slots are not
    // silently dropped here.
    for (const slot of EQUIPMENT_SLOTS) {
      if (slot === 'weapon') continue;
      const equippedId = inv?.equipment?.[slot] ?? null;
      const equippedItem: GridItem | undefined = inv?.items.find(
        (i) => i.instanceId === equippedId,
      );
      const info: ItemInfo | undefined = equippedItem
        ? this._manager.getItemInfo(equippedItem.itemId)
        : undefined;

      const slotEl = document.createElement('div');
      slotEl.className = 'inv-equip-slot' + (equippedItem ? ' equipped' : '');
      slotEl.dataset['slot'] = slot;
      // The empty/occupied distinction is an ATTRIBUTE, not a class, so the CSS
      // has one selector for it and the render loop has one line. It used to be
      // implied by nothing at all, which is why empty slots vanished.
      slotEl.dataset['empty'] = equippedItem ? 'false' : 'true';
      // Paper doll placement, 0-based -> CSS grid lines, which are 1-based.
      const place = equipLayoutFor(slot);
      slotEl.style.gridColumn = `${place.col + 1} / span ${place.w}`;
      slotEl.style.gridRow = `${place.row + 1} / span ${place.h}`;
      // Focusable and labelled, so the equipment side of the panel is not
      // pointer-only either.
      slotEl.tabIndex = 0;
      slotEl.setAttribute(
        'aria-label',
        equippedItem
          ? `${slot}: ${info?.label ?? 'equipped item'}. Press Enter to unequip.`
          : `${slot}: empty`,
      );

      if (info && equippedItem) {
        slotEl.style.background = this._darken(info.color);
        // Same icon/label separation as the grid cells (see `_renderItem`).
        slotEl.style.backgroundImage = `linear-gradient(rgba(255,255,255,0.04), rgba(0,0,0,0.08)), url(${getGeneratedItemIconUrl(info.id)})`;
        slotEl.style.backgroundSize = `100% 100%, calc(100% - 10px) calc(100% - 34px)`;
        slotEl.style.backgroundPosition = 'center, center 8px';
        slotEl.style.backgroundRepeat = 'no-repeat';
        const sym = document.createElement('div');
        sym.className = 'inv-item-symbol';
        sym.textContent = info.symbol;
        Object.assign(sym.style, {
          position: 'absolute',
          bottom: '14px',
          left: '0',
          right: '0',
          textAlign: 'center',
        });
        slotEl.appendChild(sym);
        this._bindItemHover(slotEl, equippedItem, info);
      }

      const slotLbl = document.createElement('div');
      slotLbl.className = 'inv-equip-slot-label';
      // "ring1" reads as an implementation detail in a game UI. A player is
      // looking at a finger, not at a record key.
      slotLbl.textContent = (slot === 'ring1' || slot === 'ring2' ? 'RING' : slot).toUpperCase();
      slotEl.appendChild(slotLbl);

      // Click equip slot → unequip [Tier 0A: Tracked listener]
      this._listenerRegistry.addEventListener(slotEl, 'click', () => {
        if (equippedItem) {
          this._manager.equipItem(equippedItem.instanceId, slot);
        }
      });

      // Keyboard equivalent of the click above.
      this._listenerRegistry.addEventListener(slotEl, 'keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        if (equippedItem) {
          this._manager.equipItem(equippedItem.instanceId, slot);
        }
      });

      this._equip.appendChild(slotEl);
    }

    // ── The stage: character behind, slots in front ─────────────────────────
    //
    // The doll is a positioned GRID inside a sized STAGE, and the character's
    // canvas is the stage's background layer. That is what lets helm, amulet,
    // belt and boots sit on the figure instead of next to it — the arrangement
    // that reads as a paper doll rather than as a column of buttons.
    const stage = document.createElement('div');
    stage.id = 'inv-doll-stage';
    // The character's backdrop lives on the STAGE, not on the view's host, so
    // the doll still reads as a doll when `create()` returned null and there was
    // no host to style. `_render` builds the view before it gets here.
    const character = this._character;
    if (character !== null) stage.appendChild(character.element);

    // Move the slots into the doll grid. They were appended straight to the
    // panel above; the doll is a grid, so it owns placement and the flow order
    // of its children is irrelevant.
    const doll = document.createElement('div');
    doll.id = 'inv-equip-doll';
    while (label.nextSibling) doll.appendChild(label.nextSibling);
    stage.appendChild(doll);
    this._equip.appendChild(stage);

    // ── Totals ──────────────────────────────────────────────────────────────
    // The stat block of every worn piece, summed. Not decoration: the alternative
    // is the player adding up nine numbers by hand to decide whether the helmet
    // they just found is worth giving up the one they had.
    const totals = this._wornTotals();
    const totalEl = document.createElement('div');
    totalEl.id = 'inv-equip-totals';
    totalEl.className = 'inv-equip-totals';
    const rows: Array<[string, string]> = [];
    const armor = totals.armor ?? 0;
    rows.push(['DEFENSE', String(Math.round(armor))]);
    for (const [key, value] of Object.entries(totals)) {
      if (key === 'armor') continue;
      rows.push([key.replace(/([A-Z])/g, ' $1').toUpperCase(), `+${value}`]);
    }
    for (const [name, value] of rows) {
      const row = document.createElement('div');
      row.className = 'inv-equip-total-row';
      const n = document.createElement('span');
      n.textContent = name;
      const v = document.createElement('span');
      v.textContent = value;
      // Defense is the one number that is not a percentage and not a modifier —
      // it is the sum of the armour points. Given the same accent as everything
      // else it would read as another +stat.
      v.className = name === 'DEFENSE' ? 'inv-equip-total-defense' : '';
      row.appendChild(n);
      row.appendChild(v);
      totalEl.appendChild(row);
    }
    this._equip.appendChild(totalEl);
  }

  /**
   * Catalog id of whatever is in the `weapon` slot, or null.
   *
   * Read from the SAME `inv` the render above walked rather than from a second
   * `getInventory()` call: the doll is a picture of what the panel just drew,
   * and a second read could in principle be a different snapshot of it.
   */
  private _heldItemId(inv: GridInventory | null): string | null {
    const instanceId = inv?.equipment?.['weapon'] ?? null;
    if (instanceId === null) return null;
    const item = inv?.items.find((i) => i.instanceId === instanceId);
    return item?.itemId ?? null;
  }

  /**
   * Every numeric stat contributed by what is worn, summed.
   *
   * `getEquippedStat` sums one stat at a time and would re-walk the equipment
   * map per key, so this walks it once and returns the whole object. The
   * equipment map has nine entries at most; the cost of a second walk is not the
   * reason this exists, the duplication is.
   */
  private _wornTotals(): Record<string, number> {
    const inv = this._manager.getInventory();
    const totals: Record<string, number> = {};
    if (!inv) return totals;
    const seen = new Set<string>();
    for (const instanceId of Object.values(inv.equipment ?? {})) {
      // A ring appears twice in the map when both fingers have one; without the
      // guard its stats would be counted twice for wearing one ring on two
      // fingers, which is not a thing a player can do.
      if (seen.has(instanceId)) continue;
      seen.add(instanceId);
      const item = inv.items.find((i) => i.instanceId === instanceId);
      if (!item) continue;
      const stats = this._manager.getItemInfo(item.itemId)?.stats;
      if (!stats) continue;
      for (const [key, value] of Object.entries(stats)) {
        if (typeof value !== 'number') continue;
        totals[key] = (totals[key] ?? 0) + value;
      }
    }
    return totals;
  }

  private _renderGrid(inv: GridInventory | null): void {
    if (!this._grid) return;

    const cols = inv?.cols ?? 10;
    const rows = inv?.rows ?? 6;
    const W    = cols * CELL;
    const H    = rows * CELL;

    this._grid.style.width  = `${W}px`;
    this._grid.style.height = `${H}px`;

    // Clear previous items (keep highlight if present)
    Array.from(this._grid.children).forEach((c) => {
      if (c !== this._highlight) c.remove();
    });

    // Draw grid background with SVG lines
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width',  String(W));
    svg.setAttribute('height', String(H));
    svg.style.cssText = 'position:absolute;inset:0;pointer-events:none;';

    // Vertical lines
    for (let c = 0; c <= cols; c++) {
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', String(c * CELL));
      line.setAttribute('x2', String(c * CELL));
      line.setAttribute('y1', '0');
      line.setAttribute('y2', String(H));
      line.setAttribute('stroke', 'rgba(80,80,80,0.35)');
      line.setAttribute('stroke-width', '1');
      svg.appendChild(line);
    }
    // Horizontal lines
    for (let r = 0; r <= rows; r++) {
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.setAttribute('x1', '0');
      line.setAttribute('x2', String(W));
      line.setAttribute('y1', String(r * CELL));
      line.setAttribute('y2', String(r * CELL));
      line.setAttribute('stroke', 'rgba(80,80,80,0.35)');
      line.setAttribute('stroke-width', '1');
      svg.appendChild(line);
    }
    this._grid.appendChild(svg);

    // Highlight overlay (always on top)
    if (this._highlight) {
      this._highlight.style.display = 'none';
      this._grid.appendChild(this._highlight);
    }

    // Render items
    if (!inv) return;
    for (const item of inv.items) {
      const info = this._manager.getItemInfo(item.itemId);
      if (!info) continue;
      this._renderItem(item, info);
    }
  }

  private _renderItem(item: GridItem, info: ItemInfo): void {
    if (!this._grid) return;
    const el = document.createElement('div');
    el.className   = 'inv-item' + (item.equipped ? ' equipped' : '');
    el.dataset['id'] = item.instanceId;
    // Focusable, with a label. The panel is otherwise pointer-only, so this is
    // what makes it reachable by keyboard; the label is what a screen reader
    // announces for the cell, since the cell itself is a bare icon.
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.setAttribute(
      'aria-label',
      `${info.label}${item.quantity > 1 ? `, ${item.quantity} in stack` : ''}${item.equipped ? ', equipped' : ''}`,
    );

    el.style.left       = `${item.gridX * CELL + 1}px`;
    el.style.top        = `${item.gridY * CELL + 1}px`;
    el.style.width      = `${info.gridW * CELL - 2}px`;
    el.style.height     = `${info.gridH * CELL - 2}px`;
    el.style.background = this._darken(info.color);
    // The icon is inset from the top by the height of the label below it, so
    // the two never share pixels. The label height is fixed (9px type plus a
    // 4px gap) rather than measured, so this stays allocation-free on a
    // re-render that happens on every inventory change.
    el.style.backgroundImage = `linear-gradient(rgba(255,255,255,0.03), rgba(0,0,0,0.08)), url(${getGeneratedItemIconUrl(info.id)})`;
    el.style.backgroundSize = `100% 100%, calc(100% - 10px) calc(100% - 22px)`;
    el.style.backgroundPosition = 'center, center 5px';
    el.style.backgroundRepeat = 'no-repeat';

    // Label sits at the bottom of the cell, as a flow child — the flex
    // `justify-content: flex-start` plus `margin-top: auto` pushes it down
    // regardless of cell size, so a 1×1 and a 2×3 item both look right.
    const sym = document.createElement('div');
    sym.className   = 'inv-item-symbol';
    sym.textContent = info.symbol;
    sym.style.marginTop = 'auto';
    sym.style.width = '100%';
    el.appendChild(sym);

    if (info.maxStack > 1 && item.quantity > 1) {
      const qty = document.createElement('div');
      qty.className   = 'inv-item-qty';
      qty.textContent = String(item.quantity);
      el.appendChild(qty);
    }

    if (item.equipped) {
      const badge = document.createElement('div');
      badge.className   = 'inv-item-equip-badge';
      badge.textContent = 'E';
      el.appendChild(badge);
    }

    this._bindItemHover(el, item, info);
    this._bindDragStart(el, item, info);
    this._bindRightClick(el, item, info);

    // Keyboard equivalents for the two pointer-only gestures. Focus already
    // raises the same info bar as a hover, so the only thing missing was the
    // action itself.
    this._listenerRegistry.addEventListener(el, 'keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      if (!this._open) return;
      // Same shape as the right-click menu's primary action, so the keyboard
      // reaches the same place the mouse does.
      const target = this._resolveEquipTarget(item, info);
      if (target) this._manager.equipItem(item.instanceId, target);
    });

    // Hover information on focus, so tabbing through the grid is informative
    // rather than silent.
    this._listenerRegistry.addEventListener(el, 'focus', () => this._showInfo(item, info));
    this._listenerRegistry.addEventListener(el, 'blur', () => this._clearInfo());

    this._grid.appendChild(el);
  }

  // ── Hover tooltip ─────────────────────────────────────────────────────────

  private _bindItemHover(el: HTMLElement, item: GridItem, info: ItemInfo): void {
    // Tier 0A: Track hover listeners for cleanup
    this._listenerRegistry.addEventListener(el, 'mouseenter', () => this._showInfo(item, info));
    this._listenerRegistry.addEventListener(el, 'mouseleave', () => this._clearInfo());
  }

  /**
   * Which slot an equip gesture on this item means, or null if it is not gear.
   *
   * One implementation for the two entry points — the right-click menu and the
   * keyboard shortcut on a grid cell — because they used to disagree: the menu
   * derived the slot from `type` and the shortcut derived it from `type` too,
   * and `type` is a CATEGORY. Every helmet and every pair of boots reads as
   * `'armor'`, so both paths put them in the chest.
   *
   * Prefers the slot the item is already worn in (so the gesture toggles it
   * off), then the first empty slot of its kind (so a ring takes a free finger
   * rather than displacing one), and only then the first slot of the kind, which
   * is the deliberate swap.
   */
  private _resolveEquipTarget(item: GridItem, info: ItemInfo): EquipmentSlot | null {
    const kind = info.equipment;
    if (!kind) return null;
    const inv = this._manager.getInventory();
    const slots = slotsForKind(kind);
    return slots.find((s) => inv?.equipment?.[s] === item.instanceId)
      ?? slots.find((s) => inv?.equipment?.[s] === undefined)
      ?? slots[0]
      ?? null;
  }

  private _showInfo(item: GridItem, info: ItemInfo): void {
    const name  = document.getElementById('inv-info-name');
    const desc  = document.getElementById('inv-info-desc');
    const stats = document.getElementById('inv-info-stats');
    if (name)  name.style.color = OGUI.textWhite;

    const rawMeta = (item.metadata ?? {}) as Record<string, unknown>;
    const playerId = Engine.getRuntimePlayerId();
    const weaponSystem = Engine.getSystemContext()?.systems?.['weaponSystem'];
    const weaponState = playerId && isWeaponInventoryReader(weaponSystem)
      ? weaponSystem.getInventoryEntry(playerId, item.instanceId)
      : undefined;
    const frontierMeta = readFrontierItemMetadata(rawMeta);
    const enhancementLevel = frontierMeta?.enhancementLevel
      ?? (typeof rawMeta.enhancementLevel === 'number' ? rawMeta.enhancementLevel : 0);
    const isCorrupted = frontierMeta?.isCorrupted ?? rawMeta.isCorrupted === true;
    const isSoulbound = frontierMeta?.soulbound ?? rawMeta.soulbound === true;
    const affixIds = frontierMeta?.affixes?.ids ?? (Array.isArray((rawMeta.affixes as { ids?: unknown })?.ids) ? (rawMeta.affixes as { ids: string[] }).ids : []);
    const affixLabels = affixIds.map((id) => FRONTIER_LOOT_AFFIXES[id as keyof typeof FRONTIER_LOOT_AFFIXES]?.label ?? id).join(', ');
    const rarity = frontierMeta?.rarity ?? (typeof rawMeta.rarity === 'string' ? rawMeta.rarity : null);
    const gasAffixes = Array.isArray(frontierMeta?.gasAffixes) ? frontierMeta!.gasAffixes : (Array.isArray(rawMeta.gasAffixes) ? rawMeta.gasAffixes as Array<{ templateId?: string; tier?: number | string; rollMultiplier?: number }> : []);
    const rolledEffects = Array.isArray(rawMeta.rolledEffects) ? rawMeta.rolledEffects : (Array.isArray(rawMeta.effects) ? rawMeta.effects : []);
    const setBonus = rawMeta.setBonus ?? rawMeta.setName ?? rawMeta.set ?? null;
    const className = (rawMeta.className ?? rawMeta.baseClass ?? rawMeta.itemClass ?? info.type) as string;
    const specialName = (rawMeta.specialName ?? rawMeta.uniqueName ?? info.label) as string;

    const rarityColors: Record<string, string> = {
      Common: '#c8c8c8', Magic: '#6ea8fe', Rare: '#ffd54a', Unique: '#c78b3b', Legendary: '#ff8a3d',
    };
    if (name && rarity && rarityColors[rarity]) name.style.color = rarityColors[rarity];

    const gasAffixLabels = gasAffixes.map((a) => {
      const id = String(a?.templateId ?? '');
      const base = id.replace(/^affix_/, '').replace(/_/g, ' ').replace(/\b\w/g, (m) => m.toUpperCase());
      const tier = a?.tier !== undefined && a?.tier !== null ? ` [${a.tier}]` : '';
      const mult = typeof a?.rollMultiplier === 'number' ? ` ×${a.rollMultiplier.toFixed(2)}` : '';
      return base ? `${base}${tier}${mult}` : null;
    }).filter((v): v is string => !!v);

    const plusPrefix = enhancementLevel > 0 ? `+${enhancementLevel} ` : '';
    const d2Suffix = affixIds.length > 0 ? ` ${affixLabels}` : '';
    const displayName = `${plusPrefix}${specialName}${d2Suffix}${isCorrupted ? ' (Corrupted)' : ''}`;

    if (name) name.textContent = `${displayName}${item.quantity > 1 ? ' ×' + item.quantity : ''}`;

    const descParts: string[] = [];
    if (rarity) descParts.push(`${rarity} Item`);
    if (className && className !== info.label) descParts.push(String(className));
    if (info.description) descParts.push(info.description);
    if (affixLabels) descParts.push(`D2: ${affixLabels}`);
    if (gasAffixLabels.length > 0) descParts.push(`Affixes: ${gasAffixLabels.join(', ')}`);
    if (setBonus) descParts.push(`Set: ${setBonus}`);
    if (isSoulbound) descParts.push('Soulbound');
    if (frontierMeta?.instanceId) descParts.push('Unique');
    if (desc) desc.textContent = descParts.join('  ·  ');

    if (stats) {
      const parts: string[] = [];
      if (info.stats) {
        for (const [k, v] of Object.entries(info.stats)) {
          parts.push(`${k.toUpperCase()} ${v > 0 ? '+' : ''}${v}`);
        }
      }
      if (enhancementLevel > 0) {
        parts.push(`ENHANCEMENT +${enhancementLevel}`);
        parts.push(`DAMAGE ×${Math.pow(1.06, enhancementLevel).toFixed(2)}`);
      }
      if (isCorrupted) parts.push('CORRUPTED');
      // Rolled D2 affix stat lines
      for (const id of affixIds) {
        const def = FRONTIER_LOOT_AFFIXES[id as keyof typeof FRONTIER_LOOT_AFFIXES];
        if (def) parts.push(`${def.attribute.toUpperCase()} ${def.op === 'Add' ? '+' : '×'}${def.value}`);
      }
      // Rolled GAS affixes (marketable uniqueness metadata)
      for (const label of gasAffixLabels) {
        parts.push(`GAS ${label}`);
      }
      if (typeof rawMeta.colorSeed === 'number' || typeof frontierMeta?.colorSeed === 'number') {
        const cs = (frontierMeta?.colorSeed ?? (rawMeta.colorSeed as number)) >>> 0;
        parts.push(`COLOR SEED ${cs}`);
      }
      for (const effect of rolledEffects) {
        if (typeof effect === 'string') parts.push(effect);
        else if (effect && typeof effect === 'object') {
          const e = effect as Record<string, unknown>;
          const label = e.label ?? e.name ?? e.id ?? e.stat ?? e.attribute;
          const value = e.value ?? e.amount ?? e.magnitude;
          if (label !== undefined) parts.push(`${label}${value !== undefined ? ' ' + value : ''}`);
        }
      }
      // Durability
      const durCur = rawMeta.currentDurability ?? rawMeta.durability ?? rawMeta.current_durability ?? weaponState?.currentDurability;
      const durMax = rawMeta.maxDurability ?? rawMeta.baseDurability ?? rawMeta.max_durability ?? weaponState?.baseDurability ?? weaponState?.stats.maxDurability;
      if (durCur !== undefined || durMax !== undefined) {
        parts.push(`DURABILITY ${durCur ?? '?'}${durMax !== undefined ? '/' + durMax : ''}`);
      }
      // Requirements
      const req = (rawMeta.requirements ?? rawMeta.req ?? {}) as Record<string, unknown>;
      const reqParts: string[] = [];
      const levelReq = req.level ?? req.minLevel ?? rawMeta.requiredLevel ?? rawMeta.minLevel;
      if (levelReq !== undefined) reqParts.push(`LEVEL ${levelReq}`);
      const strReq = req.strength ?? req.RequiredStrength ?? rawMeta.requiredStrength;
      if (strReq !== undefined) reqParts.push(`STRENGTH ${strReq}`);
      const dexReq = req.dexterity ?? rawMeta.requiredDexterity;
      if (dexReq !== undefined) reqParts.push(`DEXTERITY ${dexReq}`);
      const vitReq = req.vitality ?? rawMeta.requiredVitality;
      if (vitReq !== undefined) reqParts.push(`VITALITY ${vitReq}`);
      const eneReq = req.energy ?? rawMeta.requiredEnergy;
      if (eneReq !== undefined) reqParts.push(`ENERGY ${eneReq}`);
      if (reqParts.length > 0) parts.push(`REQUIRES ${reqParts.join(', ')}`);
      // Set bonus text
      if (rawMeta.setBonusDescription) parts.push(String(rawMeta.setBonusDescription));

      parts.push(`${info.gridW}×${info.gridH}  STACK ${item.quantity}/${info.maxStack}`);
      stats.textContent = parts.join('  ·  ');
    }
  }

  private _clearInfo(): void {
    const name  = document.getElementById('inv-info-name');
    const desc  = document.getElementById('inv-info-desc');
    const stats = document.getElementById('inv-info-stats');
    if (name)  { name.textContent = 'Hover an item'; name.style.color = OGUI.textDim; }
    if (desc)  desc.textContent = '';
    if (stats) stats.textContent = '';
  }

  // Public aliases for tooltip access (hover info bar).
  showItemTooltip(item: GridItem, info: ItemInfo): void { this._showInfo(item, info); }
  showTooltip(item: GridItem, info: ItemInfo): void { this._showInfo(item, info); }
  hideItemTooltip(): void { this._clearInfo(); }
  hideTooltip(): void { this._clearInfo(); }

  // ── Context menu ──────────────────────────────────────────────────────────

  private _bindRightClick(el: HTMLElement, item: GridItem, info: ItemInfo): void {
    // Tier 0A: Track context menu listener for cleanup
    this._listenerRegistry.addEventListener(el, 'contextmenu', (e) => {
      e.preventDefault();
      this._showCtxMenu(e.clientX, e.clientY, item, info);
    });
  }

  private _showCtxMenu(x: number, y: number, item: GridItem, info: ItemInfo): void {
    if (!this._ctxMenu) return;
    this._ctxMenu.innerHTML = '';

    // Equip toggle. The slot is resolved through the shared helper rather than
    // re-derived here — see `_resolveEquipTarget` for why deriving it from
    // `type` puts every helmet in the chest.
    if (info.equipment) {
      const target = this._resolveEquipTarget(item, info);
      if (!target) { /* a wearable kind always has at least one slot */ }
      else {
        // "Unequip" only when the gesture really would take it off, which is the
        // case where the item is already in one of its own slots. `_resolveEquipTarget`
        // returns the worn slot in that case, so this is an identity check on the
        // resolved target rather than a second walk of the equipment map.
        const inv = this._manager.getInventory();
        const isEquipped = inv?.equipment?.[target] === item.instanceId;

        const equipBtn = document.createElement('div');
        equipBtn.className = 'inv-ctx-item';
        equipBtn.tabIndex = 0;
        equipBtn.setAttribute('role', 'menuitem');
        // Word, not glyph. A "⚙" renders in the platform's symbol font at a size
        // and weight this panel never chose, and it is the only part of the menu
        // the eye lands on first.
        equipBtn.textContent = isEquipped ? 'Unequip' : 'Equip';
        // Tier 0A: Track context menu button listener
        this._listenerRegistry.addEventListener(equipBtn, 'click', () => {
          this._manager.equipItem(item.instanceId, target);
          this._hideCtxMenu();
        });
        // Keyboard activation. A `role="menuitem"` element that only responds to
        // a click promises the keyboard something it does not deliver.
        this._listenerRegistry.addEventListener(equipBtn, 'keydown', (e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          this._manager.equipItem(item.instanceId, target);
          this._hideCtxMenu();
        });
        this._ctxMenu.appendChild(equipBtn);
      }
    }

    // Use — consumables only.
    //
    // The ask was "Equip for armor/weapon, Use for consumables, Drop general",
    // and the menu only ever had the first and the third. So a medkit was
    // right-clickable into two things it was not and one it was, with nothing
    // for the action the player opened the menu to take. The entry appears only
    // when the manager says the item IS consumable, which is the same predicate
    // `useItem` enforces — if the two ever disagreed, the menu would offer an
    // action that did nothing.
    if (this._manager.isConsumable(item.instanceId)) {
      const useBtn = document.createElement('div');
      useBtn.className = 'inv-ctx-item';
      useBtn.tabIndex = 0;
      useBtn.setAttribute('role', 'menuitem');
      useBtn.textContent = item.quantity > 1 ? `Use (${item.quantity})` : 'Use';
      // Shared body, so the keyboard path is not a second implementation of the
      // same effect. A `role=menuitem` that only answers a click promises the
      // keyboard something it does not deliver.
      const use = () => {
        // False here is a real refusal, not an error: the manager refuses an
        // item whose catalog entry is not a consumable, and a menu that stays
        // open after a refusal would invite a second click at a silent no-op.
        const used = this._manager.useItem(item.instanceId);
        if (used === null) {
          console.warn('[InventoryGridUI] Use refused for', item.itemId);
        }
        this._hideCtxMenu();
      };
      this._listenerRegistry.addEventListener(useBtn, 'click', use);
      this._listenerRegistry.addEventListener(useBtn, 'keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        use();
      });
      this._ctxMenu.appendChild(useBtn);
    }

    // Open Skill Tree — tomes only. Right-clicking a tome opens its internal
    // per-tome skill tree (level-by-use progression) in the SkillPanel.
    const skillId = TOME_TAG_TO_SKILL_ID[item.itemId as keyof typeof TOME_TAG_TO_SKILL_ID];
    if (skillId) {
      const openTreeBtn = document.createElement('div');
      openTreeBtn.className = 'inv-ctx-item';
      openTreeBtn.tabIndex = 0;
      openTreeBtn.setAttribute('role', 'menuitem');
      openTreeBtn.textContent = 'Open Skill Tree';
      const openTree = () => {
         gameBus.emit('INVENTORY_OPEN_SKILL_TREE' as any, { skillId });
        this._hideCtxMenu();
      };
      this._listenerRegistry.addEventListener(openTreeBtn, 'click', openTree);
      this._listenerRegistry.addEventListener(openTreeBtn, 'keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        openTree();
      });
      this._ctxMenu.appendChild(openTreeBtn);
    }

    // Drop [Tier 0A: Track listener]
    const dropBtn = document.createElement('div');
    dropBtn.className = 'inv-ctx-item danger';
    dropBtn.tabIndex = 0;
    dropBtn.setAttribute('role', 'menuitem');
    dropBtn.textContent = 'Drop';
    this._listenerRegistry.addEventListener(dropBtn, 'click', async () => {
      console.log('[InventoryGridUI] DROP BUTTON CLICKED for item:', item);
      console.log('[InventoryGridUI] Calling dropItem...');
      const success = await this._manager.dropItem(item.instanceId);
      if (!success) {
        console.warn('[InventoryGridUI] Drop failed, item remains in inventory');
        this._hideCtxMenu();
        return;
      }

      console.log('[InventoryGridUI] Drop confirmed, emitting ITEM_DROPPED_FROM_INVENTORY event...');
      gameBus.emit('ITEM_DROPPED_FROM_INVENTORY', {
        itemId: item.itemId,
        instanceId: item.instanceId,
        quantity: item.quantity ?? 1,
      });
      console.log('[InventoryGridUI] Event emitted');
      this._hideCtxMenu();
    });
    this._listenerRegistry.addEventListener(dropBtn, 'keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      // The Drop is destructive, so the keyboard path runs through the same
      // body as the click rather than a shortcut around it.
      dropBtn.click();
    });
    this._ctxMenu.appendChild(dropBtn);

    // Position and show
    this._ctxMenu.style.display = 'block';

    // Clamp inside the viewport.
    //
    // The menu is placed at the raw pointer position, so right-clicking near
    // the right or bottom edge pushed half of it off-screen — including, in the
    // bottom-right case, the "Drop" item, which is the destructive one and the
    // one you least want to have to scroll for.
    const rect = this._ctxMenu.getBoundingClientRect();
    const margin = 6;
    const maxX = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxY = Math.max(margin, window.innerHeight - rect.height - margin);
    this._ctxMenu.style.left = `${Math.min(Math.max(margin, x), maxX)}px`;
    this._ctxMenu.style.top  = `${Math.min(Math.max(margin, y), maxY)}px`;

    // Focus the first entry so the menu is usable from the keyboard as well as
    // the mouse. The menu items are focusable (see above), so this completes
    // the path: right-click opens, arrows/Enter operate.
    this._ctxMenu.querySelector<HTMLElement>('.inv-ctx-item')?.focus();

    // Escape closes.
    this._listenerRegistry.addEventListener(this._ctxMenu, 'keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this._hideCtxMenu();
      }
    });

    // Dismiss on click-outside
    const dismiss = (e: MouseEvent) => {
      if (!this._ctxMenu?.contains(e.target as Node)) {
        this._hideCtxMenu();
        document.removeEventListener('mousedown', dismiss);
      }
    };
    setTimeout(() => document.addEventListener('mousedown', dismiss), 0);
  }

  private _hideCtxMenu(): void {
    if (this._ctxMenu) this._ctxMenu.style.display = 'none';
  }

  // ── Drag & drop ───────────────────────────────────────────────────────────

  private _bindDragStart(el: HTMLElement, item: GridItem, info: ItemInfo): void {
    // Tier 0A: Track drag start listener for cleanup
    this._listenerRegistry.addEventListener(el, 'mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      const gridRect = this._grid!.getBoundingClientRect();
      const elRect   = el.getBoundingClientRect();

      this._drag = {
        instanceId: item.instanceId,
        itemId:     item.itemId,
        def:        info,
        offPxX:     e.clientX - elRect.left,
        offPxY:     e.clientY - elRect.top,
        snapX:      item.gridX,
        snapY:      item.gridY,
        toolbarSlotIndex: null,
        equipSlot: null,
        valid:      true,
      };

      // Build ghost
      if (this._ghost) {
        const sym = this._ghost.querySelector('#inv-ghost-sym') as HTMLElement;
        if (sym) sym.textContent = info.symbol;
        this._ghost.style.width      = `${info.gridW * CELL - 2}px`;
        this._ghost.style.height     = `${info.gridH * CELL - 2}px`;
        this._ghost.style.background = this._darken(info.color);
        this._ghost.style.backgroundImage = `linear-gradient(rgba(255,255,255,0.03), rgba(0,0,0,0.08)), url(${getGeneratedItemIconUrl(info.id)})`;
        this._ghost.style.backgroundSize = '100% 100%, calc(100% - 12px) calc(100% - 12px)';
        this._ghost.style.backgroundPosition = 'center, center';
        this._ghost.style.backgroundRepeat = 'no-repeat';
        this._ghost.style.display    = 'flex';
        this._ghost.style.left       = `${e.clientX - this._drag.offPxX}px`;
        this._ghost.style.top        = `${e.clientY - this._drag.offPxY}px`;
      }

      // Dim original item
      el.style.opacity = '0.35';

      // Global move/up
      this._boundMouseMove = this._onMouseMove.bind(this);
      this._boundMouseUp   = this._onMouseUp.bind(this);
      document.addEventListener('mousemove', this._boundMouseMove);
      document.addEventListener('mouseup',   this._boundMouseUp);
    });
  }

  private _onMouseMove(e: MouseEvent): void {
    if (!this._drag || !this._grid || !this._ghost) return;

    // Move ghost
    this._ghost.style.left = `${e.clientX - this._drag.offPxX}px`;
    this._ghost.style.top  = `${e.clientY - this._drag.offPxY}px`;

    // ── Equipment slots, checked first ─────────────────────────────────────
    // Before the toolbar and before the grid, because a slot is a smaller target
    // and the gesture the player means is the specific one. Hit-testing rather
    // than comparing rectangles is what lets the slot keep whatever size its CSS
    // gives it without this function growing an ignorance of the layout.
    const hoveredSlot = this._equipSlotAtPoint(e.clientX, e.clientY);
    if (hoveredSlot) {
      this._drag.equipSlot = hoveredSlot;
      this._drag.toolbarSlotIndex = null;
      if (this._highlight) this._highlight.style.display = 'none';
      return;
    }
    this._drag.equipSlot = null;

    // Calculate snap cell
    const toolbar = Engine.getToolbarSystem();
    const hoveredToolbarSlot = toolbar?.getSlotIndexAtPoint(e.clientX, e.clientY) ?? null;
    if (
      hoveredToolbarSlot !== null
      && toolbar
      && toolbar.canAssignInstanceToSlot(this._drag.instanceId, hoveredToolbarSlot)
    ) {
      this._drag.toolbarSlotIndex = hoveredToolbarSlot;
      if (this._highlight) {
        this._highlight.style.display = 'none';
      }
      toolbar.setDragHoverSlot(hoveredToolbarSlot);
      return;
    }

    this._drag.toolbarSlotIndex = null;
    toolbar?.setDragHoverSlot(null);

    const rect     = this._grid.getBoundingClientRect();
    const relX     = e.clientX - rect.left - this._drag.offPxX;
    const relY     = e.clientY - rect.top  - this._drag.offPxY;
    const snapX    = Math.round(relX / CELL);
    const snapY    = Math.round(relY / CELL);
    const valid    = this._manager.canPlace(this._drag.instanceId, this._drag.itemId, snapX, snapY);

    this._drag.snapX = snapX;
    this._drag.snapY = snapY;
    this._drag.valid = valid;

    // Show highlight on grid
    if (this._highlight) {
      const inv = this._manager.getInventory();
      if (inv && this._grid.contains(this._highlight)) {
        this._highlight.style.display  = 'block';
        this._highlight.style.left     = `${snapX * CELL}px`;
        this._highlight.style.top      = `${snapY * CELL}px`;
        this._highlight.style.width    = `${this._drag.def.gridW * CELL}px`;
        this._highlight.style.height   = `${this._drag.def.gridH * CELL}px`;
        this._highlight.style.background = valid
          ? 'rgba(80, 180, 80, 0.25)'
          : 'rgba(180, 60, 60, 0.30)';
        this._highlight.style.border   = `1px solid ${valid ? 'rgba(80,180,80,0.6)' : 'rgba(180,60,60,0.6)'}`;
      }
    }
  }

  /**
   * The equipment slot under the pointer, but only if this item may go there.
   *
   * The "may go there" part is the whole reason this is not a plain hit test: a
   * player dragging a ring onto the head should get nothing rather than a silent
   * no-op, and a manager that refuses is indistinguishable from a broken drag.
   * The check runs here rather than at drop time so the two disagree never.
   */
  private _equipSlotAtPoint(clientX: number, clientY: number): EquipmentSlot | null {
    if (!this._drag) return null;
    const kind = this._drag.def.equipment;
    if (!kind) return null;
    const el = document.elementFromPoint(clientX, clientY);
    if (!el) return null;
    const slotEl = (el as HTMLElement).closest?.('.inv-equip-slot');
    const slot = slotEl?.getAttribute('data-slot') ?? null;
    if (!slot) return null;
    if (!isEquipmentSlot(slot)) return null;
    return kindFitsSlot(kind, slot) ? slot : null;
  }

  private _onMouseUp(_e: MouseEvent): void {
    if (!this._drag) return;

    const { instanceId, snapX, snapY, toolbarSlotIndex, equipSlot } = this._drag;
    const toolbar = Engine.getToolbarSystem();

    // Restore item opacity
    const origEl = this._grid?.querySelector<HTMLElement>(`[data-id="${instanceId}"]`);
    if (origEl) origEl.style.opacity = '';

    // Equipment first, for the same reason it is hit-tested first. An unequipped
    // item stays in the grid — `equipItem` does not move it — so there is
    // nothing to reconcile afterwards, and the slot the player dropped it on is
    // the slot it ended up in.
    if (equipSlot !== null) {
      this._manager.equipItem(instanceId, equipSlot);
      this._stopDrag();
      return;
    }

    if (toolbar && toolbarSlotIndex !== null && toolbar.assignInstanceToSlot(instanceId, toolbarSlotIndex)) {
      this._stopDrag();
      return;
    }

    // ── Grid drop, and the cell decides move-or-swap ────────────────────────
    //
    // `canPlace` is no longer consulted here. It was a "is this cell free" check
    // standing in for a decision the manager makes in one place, and when the
    // answer was false the drop did NOTHING — the item stayed where it was and
    // the player's drag silently failed. That is the exact case a full bag makes
    // most common, so the one gesture people try most often was the broken one.
    //
    // `dropAtCell` swaps with whatever occupies the cell, moves to it if it is
    // free, and refuses only when the cell is out of bounds or the item is
    // unknown. Its return value is not examined on purpose: the manager applies
    // the change and notifies, so the grid re-renders either way, and a refusal
    // that reverted an optimistic write is not something this handler can undo.
    this._manager.dropAtCell(instanceId, snapX, snapY);

    this._stopDrag();
  }

  private _stopDrag(): void {
    if (this._ghost)     this._ghost.style.display = 'none';
    if (this._highlight) this._highlight.style.display = 'none';
    Engine.getToolbarSystem()?.setDragHoverSlot(null);

    // Restore opacity for any dimmed item
    this._grid?.querySelectorAll<HTMLElement>('.inv-item').forEach((el) => {
      el.style.opacity = '';
    });

    this._drag = null;

    if (this._boundMouseMove) {
      document.removeEventListener('mousemove', this._boundMouseMove);
      this._boundMouseMove = null;
    }
    if (this._boundMouseUp) {
      document.removeEventListener('mouseup', this._boundMouseUp);
      this._boundMouseUp = null;
    }
  }

  // ── Key bindings ──────────────────────────────────────────────────────────

  private _attachKeys(): void {
    this._keyHandler = (e: KeyboardEvent) => {
      if (!this._enabled) return;
      if (isConsoleOpen?.()) return;

      if (isActionBindingActive(e, 'inventory')) {
        e.preventDefault();
        this.toggle();
      }
      if (e.key === 'Escape' && this._open) {
        this.close();
      }
    };
    // Tier 0A: Track keyboard listener via EventListenerRegistry
    this._listenerRegistry.addEventListener(document, 'keydown', this._keyHandler);
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  /** Darken an item's theme colour slightly for the icon background. */
  private _darken(color: string): string {
    return color; // already dark in the catalog; pass through
  }

  destroy(): void {
    // Tier 0A: Dispose all tracked event listeners via EventListenerRegistry
    this._listenerRegistry.dispose();

    // The bus subscription, separately, because the bus OUTLIVES this panel and
    // `EventListenerRegistry` only knows about DOM nodes. Left attached, it is a
    // listener holding a destroyed panel and its whole detached subtree — which
    // is precisely the shape the teardown gate looks for.
    for (const off of this._disposers) {
      try { off(); } catch { /**/ }
    }
    this._disposers.length = 0;

    // Legacy cleanup for safety
    if (this._keyHandler) {
      document.removeEventListener('keydown', this._keyHandler);
      this._keyHandler = null;
    }
    this._stopDrag();
    // Before the panel node goes, and before the character view. Undocking is a
    // live reference the toolbar holds on this panel's DOM, and
    // `InventoryCharacterView` owns a WebGL context — the only two resources in
    // this class that a `remove()` would strand rather than release.
    this._undockToolbar();
    this._character?.dispose();
    this._character = null;
    this._panel?.remove();
    this._ghost?.remove();
    this._ctxMenu?.remove();
    this._satchel?.replaceChildren();
    document.getElementById('inv-styles')?.remove();
  }
}
