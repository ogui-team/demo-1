/**
 * FrontierLootPanel — "what is actually in this chest", before it is taken.
 *
 * WHY IT IS KEYBOARD-ONLY
 * -----------------------
 * The obvious design is a modal with buttons you click. In a pointer-locked FPS
 * that means releasing the pointer lock to click, and every browser then imposes
 * a cooldown before it will hand the lock back — so the panel would cost the
 * player their aim every single time they open a chest. `GameLaunchCoordinator`
 * already has `requestGameplayPointerCapture` for exactly that, but going through
 * it from a chest prompt would make the loot flow the only part of the game that
 * takes the controls away.
 *
 * So: E or Enter takes, Escape leaves it, nothing else. The panel is a decision,
 * not a destination, and it never has to give the pointer back.
 *
 * WHAT IT CHANGES ABOUT THE PICKUP PATH
 * -------------------------------------
 * It does not change any of it. The panel is opened by INTERCEPTING the E press
 * (`PickupSystem.onPickupBlocked`) rather than by replacing it, so the world
 * object, the grid and the drop bookkeeping stay exactly where they were; the
 * panel only decides whether anyone presses "take" before the chest rots.
 *
 * That is also why taking is not "press E again": the second E would arrive
 * through the same interception and would have to be distinguishable from the
 * first, which is exactly the state a two-key sequence cannot keep.
 */

import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import { isActionBindingActive, keyCapForAction } from '@engine/0-foundation/foundation/KeybindingStore';

/** One line in the panel. */
export interface FrontierLootPanelLine {
  readonly kind: 'item' | 'affix' | 'consumable' | 'gold';
  readonly text: string;
  /** Optional right-hand column — the number a stat line wants. */
  readonly value?: string;
}

export interface FrontierLootPanelContents {
  readonly lines: readonly FrontierLootPanelLine[];
  /** Used for the header and for the window's own title attribute. */
  readonly title: string;
}

export interface FrontierLootPanelConfig {
  /** Grants everything and closes. Only the panel may call it. */
  onTake(): void;
  /** Closes and leaves the chest in the world. */
  onLeave(): void;
}

const PANEL_WIDTH = 340;
const ROW_COLOR: Record<FrontierLootPanelLine['kind'], string> = {
  item: OGUI.textWhite,
  affix: OGUI.textAct,
  consumable: OGUI.textSec,
  gold: OGUI.ok,
};

/** Slightly indented under the item it belongs to. */
const ROW_INDENT: Record<FrontierLootPanelLine['kind'], string> = {
  item: '0px',
  affix: '14px',
  consumable: '14px',
  gold: '0px',
};

export class FrontierLootPanel {
  private readonly config: FrontierLootPanelConfig;
  private backdrop: HTMLDivElement | null = null;
  private panel: HTMLDivElement | null = null;
  private keyHandler: ((event: KeyboardEvent) => void) | null = null;
  private open_ = false;

  constructor(config: FrontierLootPanelConfig) {
    this.config = config;
  }

  isOpen(): boolean {
    return this.open_;
  }

  /**
   * Shows the panel. A second `open` while one is showing replaces the contents
   * rather than stacking — the player pressed E on a different chest without
   * closing the first, and two stacked panels with one shared key handler is a
   * worse state than the latest contents winning.
   */
  open(contents: FrontierLootPanelContents): void {
    this.close();
    this.open_ = true;

    const backdrop = document.createElement('div');
    Object.assign(backdrop.style, {
      position: 'fixed',
      inset: '0',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      // No backdrop dimming. The chest is still visible behind this, and dimming
      // it would be the one thing that makes the panel feel like a loading
      // screen instead of a look at what is on the ground in front of you.
      background: 'transparent',
      pointerEvents: 'none',
      zIndex: String(OGUI.zHUD + 20),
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
    });
    this.panel = panel;

    const header = document.createElement('div');
    Object.assign(header.style, {
      fontSize: '11px',
      letterSpacing: '2px',
      color: OGUI.textHead,
      marginBottom: '10px',
      textTransform: 'uppercase',
    });
    header.textContent = contents.title;
    panel.appendChild(header);

    if (contents.lines.length === 0) {
      // Reachable: a chest whose only payload was gold above zero never happens,
      // but a future drop shape could produce one, and an empty box reads as a
      // bug rather than as an empty chest.
      const empty = document.createElement('div');
      Object.assign(empty.style, { fontSize: '11px', color: OGUI.textDim });
      empty.textContent = '— empty —';
      panel.appendChild(empty);
    }

    for (const line of contents.lines) {
      const row = document.createElement('div');
      Object.assign(row.style, {
        display: 'flex',
        justifyContent: 'space-between',
        gap: '12px',
        marginLeft: ROW_INDENT[line.kind],
        fontSize: '12px',
        lineHeight: '1.7',
        color: ROW_COLOR[line.kind],
      });
      const label = document.createElement('span');
      label.textContent = line.text;
      row.appendChild(label);
      if (line.value !== undefined) {
        const value = document.createElement('span');
        Object.assign(value.style, { color: OGUI.textSec, whiteSpace: 'nowrap' });
        value.textContent = line.value;
        row.appendChild(value);
      }
      panel.appendChild(row);
    }

    const hint = document.createElement('div');
    Object.assign(hint.style, {
      marginTop: '12px',
      paddingTop: '8px',
      borderTop: `1px solid ${OGUI.border}`,
      fontSize: '10px',
      letterSpacing: '1px',
      color: OGUI.textDim,
    });
    // The key the hint line names, from the live binding via the store's
    // single `keyCapForAction` rule — the hardcoded "[ E ]" this replaced
    // silently started lying the moment a player rebound "pick up / interact",
    // asking for a key that does nothing and ignoring the one that works.
    hint.textContent = `[ ${keyCapForAction('interact')} ] TAKE      [ ESC ] LEAVE IT`;
    panel.appendChild(hint);

    backdrop.appendChild(panel);
    document.body.appendChild(backdrop);

    // Capture on the WINDOW, not on the panel: the panel has `pointer-events:
    // none` and no focus, so a keydown targeted at the canvas would never reach
    // it. Capture phase puts this ahead of the canvas and window listeners the
    // input stack installs, which is what lets `stopImmediatePropagation` keep a
    // single "take" press from also being a pickup, a hotkey swap and a shot.
    this.keyHandler = (event: KeyboardEvent) => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (isActionBindingActive(event, 'interact') || event.key === 'Enter') {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.config.onTake();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        this.config.onLeave();
      }
    };
    window.addEventListener('keydown', this.keyHandler, true);
  }

  /**
   * Tears the panel down and releases the key capture.
   *
   * Idempotent, and safe to call when nothing is open — the director closes it
   * on mode exit and on drop teardown, and neither of those knows or cares
   * whether the player had a chest open at the time.
   */
  close(): void {
    if (this.keyHandler) {
      window.removeEventListener('keydown', this.keyHandler, true);
      this.keyHandler = null;
    }
    this.backdrop?.remove();
    this.backdrop = null;
    this.panel = null;
    this.open_ = false;
  }

  dispose(): void {
    this.close();
  }
}
