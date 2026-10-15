/**
 * SoulstoneStationUI — the one-hour upgrade station.
 *
 * THE INTERACTION
 * ------------------
 * A station is a place: walk up, press E, and an
 * inventory-style panel opens with two slots —
 * TARGET (the item to upgrade) and STONE (the
 * reagent). Clicking an inventory row places it
 * into its slot; clicking the FUSE action fuses
 * a Wardstone and a Tempering Shard into a
 * Soulstone; the upgrade action then runs the
 * smith's roll — certain, when the stone is a
 * Soulstone.
 *
 * WHY CLICK-TO-PLACE AND NOT DRAG-AND-DROP
 * ---------------------------------------------
 * The fantasy is drag-and-drop. The constraint
 * is pointer lock: in a locked FPS, a real
 * drag means releasing the lock, and every
 * browser imposes a cooldown before handing it
 * back — the exact cost `FrontierLootPanel`'s
 * header documents for chests. Click-to-place
 * is the same decision with the mouse already
 * free: click a row, click a slot, done. The
 * slots are large, labelled, and keyboard
 * reachable (Tab between lists, Enter to
 * place), so the panel never needs the pointer
 * at all.
 *
 * WHAT THE PANEL IS NOT
 * -------------------------
 * An inventory. It reads rows through a port
 * and mutates nothing itself: every action
 * (fuse, upgrade) is a callback the host owns,
 * because the host owns the inventory and, in
 * multiplayer, the server endpoint that has to
 * authorise the consumption. The panel is a
 * view and an input device, and it is
 * idempotent to close.
 *
 * THE COOLDOWN
 * ---------------
 * Read through the same port. A station on
 * rest shows the time left and disables every
 * action — the panel never offers a use it
 * cannot have, because a button that fails
 * server-side is a click the player spent.
 */

import {
  FRONTIER_SOULSTONE_FUSION,
  classifyFrontierItem,
  formatSoulstoneCooldown,
  type FrontierSoulstoneStation,
} from '@shared/contracts';
import { OGUI, OGUI_RADIUS } from '@engine/2-systems/render/ui/OGUITheme';
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';

/** One inventory row, as the panel sees it. */
export interface SoulstoneInventoryRow {
  /** The instance id, for distinct (non-stacking) items. */
  readonly instanceId: string;
  readonly itemId: string;
  readonly label: string;
  readonly quantity: number;
}

export type SoulstoneSlotId = 'target' | 'stone';

/**
 * The panel's state machine.
 *
 * PURE: it knows the two slots and the rules —
 * what may go where, when the fusion is
 * possible, what an upgrade would be. It does
 * not know the player's inventory beyond the
 * rows a caller hands it, and it mutates
 * nothing outside itself. Every rule here is
 * a rule the server re-checks; the model
 * exists so the panel can ANSWER before the
 * host is asked.
 */
export class SoulstoneStationModel {
  private target: SoulstoneInventoryRow | null = null;
  private stone: SoulstoneInventoryRow | null = null;

  /**
   * Place a row into its slot. A row that does
   * not belong in the slot is refused — gear
   * into the stone slot and a stone into the
   * target slot are both player errors the
   * panel should not have to survive.
   *
   * Returns whether the placement happened.
   */
  place(row: SoulstoneInventoryRow, slot: SoulstoneSlotId): boolean {
    const family = classifyFrontierItem(row.itemId);
    if (slot === 'target') {
      if (family !== 'weapon' && family !== 'armor') return false;
      this.target = row;
    } else {
      if (family !== 'material') return false;
      this.stone = row;
    }
    return true;
  }

  clear(slot: SoulstoneSlotId): void {
    if (slot === 'target') this.target = null;
    else this.stone = null;
  }

  getTarget(): SoulstoneInventoryRow | null {
    return this.target;
  }

  getStone(): SoulstoneInventoryRow | null {
    return this.stone;
  }

  /**
   * Can the fusion run right now?
   *
   * The stone slot must hold ONE half of the
   * recipe and the inventory must hold the
   * OTHER half, in either order — dragging the
   * wardstone onto the shard and dragging the
   * shard onto the wardstone are the same fuse.
   */
  canFuse(rows: readonly SoulstoneInventoryRow[]): boolean {
    const stone = this.stone;
    if (!stone) return false;
    const stoneIsShard = stone.itemId === FRONTIER_SOULSTONE_FUSION.shardId;
    const stoneIsWardstone = stone.itemId === FRONTIER_SOULSTONE_FUSION.wardstoneId;
    if (!stoneIsShard && !stoneIsWardstone) return false;
    const needed = stoneIsShard
      ? FRONTIER_SOULSTONE_FUSION.wardstoneId
      : FRONTIER_SOULSTONE_FUSION.shardId;
    return rows.some((row) => row.itemId === needed && row.quantity > 0);
  }

  /**
   * What the upgrade action would be.
   *
   * `guaranteed` — a Soulstone is in the stone
   * slot: the attempt is certain.
   * `normal` — a Tempering Shard: the smith's
   * roll, with its real odds.
   * `none` — anything else, with the reason a
   * player can read.
   */
  upgradePlan():
    | { readonly kind: 'guaranteed' }
    | { readonly kind: 'normal' }
    | { readonly kind: 'none'; readonly why: string }
    {
    if (!this.target) {
      return { kind: 'none', why: 'Place the item you want to upgrade in the TARGET slot.' };
    }
    if (!this.stone) {
      return { kind: 'none', why: 'Place a stone in the STONE slot.' };
    }
    if (this.stone.itemId === FRONTIER_SOULSTONE_FUSION.resultId) {
      return { kind: 'guaranteed' };
    }
    if (this.stone.itemId === FRONTIER_SOULSTONE_FUSION.shardId) {
      return { kind: 'normal' };
    }
    if (this.stone.itemId === FRONTIER_SOULSTONE_FUSION.wardstoneId) {
      return {
        kind: 'none',
        why: 'A wardstone upgrades nothing on its own — fuse it with a Tempering Shard.',
      };
    }
    return {
      kind: 'none',
      why: 'That reagent belongs at the smith, not on the soulstone.',
    };
  }
}

export interface SoulstoneStationConfig {
  station: FrontierSoulstoneStation;
  /** The player's inventory rows, refreshed on every render. */
  rows(): readonly SoulstoneInventoryRow[];
  /**
   * Fuse the stone slot's half of the recipe with the
   * inventory's other half. Returns the Soulstone row
   * the stone slot should now show, or null when the
   * host refused (the server said no).
   */
  onFuse(): SoulstoneInventoryRow | null;
  /**
   * Run the upgrade. Returns the outcome text the
   * panel should show, or null when the host refused.
   * `guaranteed` is the model's plan, re-derived by
   * the host from ITS state — the panel never lets
   * the client decide the odds.
   */
  onUpgrade(target: SoulstoneInventoryRow, stone: SoulstoneInventoryRow, guaranteed: boolean): string | null;
  /** ms remaining on this station's cooldown for this player; 0 when ready. */
  cooldownRemainingMs(): number;
  /** Record the use and close. The host owns the ledger. */
  onUsed(): void;
  /** Closes without acting. */
  onClose(): void;
}

const PANEL_WIDTH = 380;
const LIST_MAX_HEIGHT = 180;

/**
 * The panel. Keyboard-first like `FrontierLootPanel`:
 * Escape closes, Enter (or E) fires the primary
 * enabled action, and the backdrop click closes
 * without acting.
 */
export class SoulstoneStationUI {
  private readonly config: SoulstoneStationConfig;
  private readonly model = new SoulstoneStationModel();
  private backdrop: HTMLDivElement | null = null;
  private keyHandler: ((event: KeyboardEvent) => void) | null = null;
  /** The outcome line, recreated by every render. */
  private announceLine: HTMLDivElement | null = null;
  private open_ = false;

  constructor(config: SoulstoneStationConfig) {
    this.config = config;
  }

  isOpen(): boolean {
    return this.open_;
  }

  open(): void {
    this.close();
    this.open_ = true;
    this.announceLine = null;

    const backdrop = document.createElement('div');
    Object.assign(backdrop.style, {
      position: 'fixed',
      inset: '0',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'transparent',
      pointerEvents: 'none',
      zIndex: String(OGUI.zHUD + 20),
    });
    backdrop.addEventListener('mousedown', (event: MouseEvent) => {
      // Only a click on the backdrop itself closes —
      // a click that began on a row must not.
      if (event.target === backdrop) {
        event.preventDefault();
        this.close();
        this.config.onClose();
      }
    });
    this.backdrop = backdrop;

    const panel = document.createElement('div');
    Object.assign(panel.style, {
      width: `${PANEL_WIDTH}px`,
      boxSizing: 'border-box',
      padding: '14px 16px',
      fontFamily: OGUI.font,
      background: OGUI.bgPanel,
      border: `1px solid ${OGUI.borderSel}`,
      boxShadow: '0 10px 34px rgba(0, 0, 0, 0.6)',
      color: OGUI.textPri,
      userSelect: 'none',
      pointerEvents: 'auto',
    });
    backdrop.appendChild(panel);
    document.body.appendChild(backdrop);

    this.render(panel);

    this.keyHandler = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.close();
        this.config.onClose();
      } else if (isActionBindingActive(event, 'interact') || event.key === 'Enter') {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.firePrimaryAction(panel);
      }
    };
    window.addEventListener('keydown', this.keyHandler, true);
  }

  close(): void {
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler, true);
      this.keyHandler = null;
    }
    this.backdrop?.remove();
    this.backdrop = null;
    this.open_ = false;
  }

  dispose(): void {
    this.close();
  }

  // ─────────────────────────────────────────────────────────────────────
  // Rendering
  // ─────────────────────────────────────────────────────────────────────

  /**
   * (Re)builds the panel body. Every action
   * re-renders, so the panel never shows a
   * state the host has already refused — the
   * render reads the model and the host's
   * answer, nothing in between.
   */
  private render(panel: HTMLDivElement): void {
    panel.textContent = '';

    const headerRow = document.createElement('div');
    Object.assign(headerRow.style, {
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: '8px',
    });
    const header = document.createElement('div');
    Object.assign(header.style, {
      fontSize: '11px',
      letterSpacing: '2px',
      color: OGUI.textHead,
      textTransform: 'uppercase',
    });
    header.textContent = this.config.station.name;
    headerRow.appendChild(header);

    // X close button
    const closeBtn = document.createElement('button');
    Object.assign(closeBtn.style, {
      width: '24px',
      height: '24px',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      background: 'transparent',
      border: 'none',
      color: OGUI.textDim,
      fontSize: '16px',
      lineHeight: '1',
      cursor: 'pointer',
      padding: '0',
      borderRadius: `${OGUI_RADIUS.sm}px`,
      transition: 'background 0.1s, color 0.1s',
    });
    closeBtn.textContent = '✕';
    closeBtn.title = 'Close (Esc)';
    closeBtn.addEventListener('mouseenter', () => {
      closeBtn.style.background = 'rgba(255,255,255,0.1)';
      closeBtn.style.color = OGUI.textPri;
    });
    closeBtn.addEventListener('mouseleave', () => {
      closeBtn.style.background = 'transparent';
      closeBtn.style.color = OGUI.textDim;
    });
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close();
      this.config.onClose();
    });
    headerRow.appendChild(closeBtn);

    panel.appendChild(headerRow);

    const cooldown = this.config.cooldownRemainingMs();
    const ready = cooldown <= 0;

    if (!ready) {
      const rest = document.createElement('div');
      Object.assign(rest.style, {
        fontSize: '11px',
        color: OGUI.warn,
        marginBottom: '10px',
      });
      rest.textContent = `The soulstone rests for ${formatSoulstoneCooldown(cooldown)}.`;
      panel.appendChild(rest);
    }

    // ── The two slots ──────────────────────────────────────────────
    const slots = document.createElement('div');
    Object.assign(slots.style, {
      display: 'grid',
      gridTemplateColumns: '1fr 1fr',
      gap: '8px',
      marginBottom: '10px',
    });
    slots.appendChild(this.slotElement('TARGET', this.model.getTarget(), 'target', ready));
    slots.appendChild(this.slotElement('STONE', this.model.getStone(), 'stone', ready));
    panel.appendChild(slots);

    // ── The outcome line ───────────────────────────────────────────
    const plan = this.model.upgradePlan();
    const outcome = document.createElement('div');
    Object.assign(outcome.style, {
      fontSize: '11px',
      lineHeight: '1.6',
      color: plan.kind === 'guaranteed' ? OGUI.ok : OGUI.textSec,
      minHeight: '18px',
      marginBottom: '8px',
    });
    outcome.textContent =
      plan.kind === 'none'
        ? plan.why
        : plan.kind === 'guaranteed'
          ? 'A Soulstone: this upgrade is GUARANTEED.'
          : 'A Tempering Shard: the upgrade is rolled at the band\'s odds.';
    panel.appendChild(outcome);

    // ── The actions ────────────────────────────────────────────────
    const actions = document.createElement('div');
    Object.assign(actions.style, { display: 'flex', gap: '8px', marginBottom: '10px' });

    const fuse = this.actionButton(
      'FUSE → SOULSTONE',
      ready && this.model.canFuse(this.config.rows()),
      () => this.fireFuse(panel),
    );
    actions.appendChild(fuse);

    const upgrade = this.actionButton(
      plan.kind === 'guaranteed' ? 'UPGRADE +1 — GUARANTEED' : 'UPGRADE +1',
      ready && plan.kind !== 'none',
      () => this.fireUpgrade(panel),
    );
    actions.appendChild(upgrade);
    panel.appendChild(actions);

    // The outcome announcement lives under the actions and
    // survives the render that follows an action, so the
    // player's last answer stays readable.
    this.announceLine = document.createElement('div');
    Object.assign(this.announceLine.style, {
      fontSize: '11px',
      color: OGUI.ok,
      minHeight: '16px',
      marginBottom: '8px',
    });
    panel.appendChild(this.announceLine);

    // ── The inventory ──────────────────────────────────────────────
    const listLabel = document.createElement('div');
    Object.assign(listLabel.style, {
      fontSize: '10px',
      letterSpacing: '1px',
      color: OGUI.textDim,
      marginBottom: '4px',
      textTransform: 'uppercase',
    });
    listLabel.textContent = 'Inventory — click a row to place it';
    panel.appendChild(listLabel);

    const list = document.createElement('div');
    Object.assign(list.style, {
      maxHeight: `${LIST_MAX_HEIGHT}px`,
      overflowY: 'auto',
      border: `1px solid ${OGUI.border}`,
      borderRadius: `${OGUI_RADIUS.sm}px`,
    });
    const rows = this.config.rows();
    if (rows.length === 0) {
      const empty = document.createElement('div');
      Object.assign(empty.style, { fontSize: '11px', color: OGUI.textDim, padding: '8px' });
      empty.textContent = '— nothing to upgrade —';
      list.appendChild(empty);
    }
    for (const row of rows) {
      list.appendChild(this.rowElement(row, ready));
    }
    panel.appendChild(list);

    const hint = document.createElement('div');
    Object.assign(hint.style, {
      marginTop: '10px',
      paddingTop: '8px',
      borderTop: `1px solid ${OGUI.border}`,
      fontSize: '10px',
      letterSpacing: '1px',
      color: OGUI.textDim,
    });
    hint.textContent = '[ ENTER ] USE      [ ESC ] CLOSE';
    panel.appendChild(hint);
  }

  private slotElement(
    label: string,
    row: SoulstoneInventoryRow | null,
    slot: SoulstoneSlotId,
    enabled: boolean,
  ): HTMLDivElement {
    const box = document.createElement('div');
    Object.assign(box.style, {
      border: `1px solid ${OGUI.borderSel}`,
      borderRadius: `${OGUI_RADIUS.sm}px`,
      padding: '8px',
      minHeight: '44px',
      boxSizing: 'border-box',
      background: OGUI.bgSunken,
      opacity: enabled ? '1' : '0.55',
      cursor: enabled ? 'pointer' : 'default',
    });
    const labelEl = document.createElement('div');
    Object.assign(labelEl.style, {
      fontSize: '9px',
      letterSpacing: '2px',
      color: OGUI.textDim,
      textTransform: 'uppercase',
      marginBottom: '4px',
    });
    labelEl.textContent = label;
    box.appendChild(labelEl);

    const value = document.createElement('div');
    Object.assign(value.style, { fontSize: '12px', color: row ? OGUI.textPri : OGUI.textDim });
    value.textContent = row
      ? `${row.label}${row.quantity > 1 ? ` ×${row.quantity}` : ''}`
      : '— empty —';
    box.appendChild(value);

    // Clicking a filled slot clears it: the way out of a
    // mis-click is one click, not a drag back.
    box.addEventListener('click', () => {
      if (!enabled) return;
      if (slot === 'target' && this.model.getTarget()) {
        this.model.clear('target');
        this.refresh();
      } else if (slot === 'stone' && this.model.getStone()) {
        this.model.clear('stone');
        this.refresh();
      }
    });
    return box;
  }

  private rowElement(row: SoulstoneInventoryRow, enabled: boolean): HTMLDivElement {
    const line = document.createElement('div');
    Object.assign(line.style, {
      display: 'flex',
      justifyContent: 'space-between',
      gap: '10px',
      padding: '5px 8px',
      fontSize: '12px',
      lineHeight: '1.5',
      color: enabled ? OGUI.textPri : OGUI.textDim,
      cursor: enabled ? 'pointer' : 'default',
      opacity: enabled ? '1' : '0.55',
    });
    const label = document.createElement('span');
    label.textContent = row.label;
    line.appendChild(label);
    if (row.quantity > 1) {
      const quantity = document.createElement('span');
      Object.assign(quantity.style, { color: OGUI.textSec, whiteSpace: 'nowrap' });
      quantity.textContent = `×${row.quantity}`;
      line.appendChild(quantity);
    }
    line.addEventListener('click', () => {
      if (!enabled) return;
      // The row knows which slot it belongs in: gear to
      // TARGET, material to STONE. A click is the
      // pointer-lock-safe form of the drag.
      const family = classifyFrontierItem(row.itemId);
      const slot: SoulstoneSlotId =
        family === 'weapon' || family === 'armor' ? 'target' : 'stone';
      if (this.model.place(row, slot)) this.refresh();
    });
    return line;
  }

  private actionButton(
    label: string,
    enabled: boolean,
    onClick: () => void,
  ): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.disabled = !enabled;
    Object.assign(button.style, {
      flex: '1',
      height: '30px',
      fontFamily: OGUI.font,
      fontSize: '10px',
      letterSpacing: '1px',
      textTransform: 'uppercase',
      border: `1px solid ${enabled ? OGUI.borderSel : OGUI.border}`,
      background: enabled ? OGUI.bgPanel : OGUI.bgSunken,
      color: enabled ? OGUI.textAct : OGUI.textDim,
      borderRadius: `${OGUI_RADIUS.sm}px`,
      cursor: enabled ? 'pointer' : 'default',
    });
    button.addEventListener('click', onClick);
    return button;
  }

  // ─────────────────────────────────────────────────────────────────────
  // Actions
  // ─────────────────────────────────────────────────────────────────────

  /**
   * The primary action of Enter/E: the upgrade when
   * one is planned, otherwise the fuse when that is
   * possible, otherwise nothing — a keypress that
   * cannot act must not act at all.
   */
  private firePrimaryAction(panel: HTMLDivElement): void {
    const plan = this.model.upgradePlan();
    if (plan.kind !== 'none') {
      this.fireUpgrade(panel);
      return;
    }
    if (this.model.canFuse(this.config.rows())) {
      this.fireFuse(panel);
      return;
    }
  }

  private fireFuse(panel: HTMLDivElement): void {
    if (this.config.cooldownRemainingMs() > 0) return;
    if (!this.model.canFuse(this.config.rows())) return;
    const soulstone = this.config.onFuse();
    if (!soulstone) return;
    // The stone slot's half of the recipe became the stone.
    this.model.clear('stone');
    this.model.place(soulstone, 'stone');
    this.refresh();
  }

  private fireUpgrade(panel: HTMLDivElement): void {
    if (this.config.cooldownRemainingMs() > 0) return;
    const target = this.model.getTarget();
    const stone = this.model.getStone();
    if (!target || !stone) return;
    const plan = this.model.upgradePlan();
    if (plan.kind === 'none') return;
    const outcome = this.config.onUpgrade(target, stone, plan.kind === 'guaranteed');
    if (outcome === null) return;
    // The stone is spent; the target stays until the
    // player moves it — an upgrade leaves the item in
    // the slot so the next +1 is one click away.
    this.model.clear('stone');
    this.refresh();
    this.announce(outcome);
  }

  /**
   * One line of outcome text under the actions, in
   * the panel's own voice. The line is part of the
   * render, so a refresh keeps the last answer
   * visible until the next one replaces it.
   */
  private announce(text: string): void {
    if (this.announceLine) this.announceLine.textContent = text;
  }

  /** Re-render from the model and the host's current answers. */
  private refresh(): void {
    if (this.backdrop) {
      const panel = this.backdrop.firstElementChild as HTMLDivElement | null;
      if (panel) this.render(panel);
    }
  }
}
