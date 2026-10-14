/**
 * touchActionBar — every non-movement keyboard action as a touch button.
 *
 * THE DESIGN RULE: EMULATE THE KEY, NEVER RE-IMPLEMENT THE ACTION
 * -----------------------------------------------------------------
 * The obvious way to build this is a button per action with its own handler
 * calling the inventory, the map, the menu. That duplicates every binding in
 * the game — a second source of truth for "what does R do", which is exactly
 * the `duplicate-mapping-ownership` shape the doctrine gate rejects, and which
 * drifts the moment a key is remapped.
 *
 * So each button here carries the KEY it stands in for and dispatches a real
 * `KeyboardEvent` for it, on `document`, bubbling. The live handlers — the
 * InputRouter chain on `window`, the router's capture-phase P/M handlers on
 * `document`, and every panel's own `window` listener — are the ONLY
 * implementations, and they stay the single source of truth. A touch button
 * cannot drift from its key because it IS its key.
 *
 * The dispatch target is `document`, not `window`: an event dispatched on
 * `window` has a propagation path of `[window]` and never reaches
 * `document`-bound listeners (the InputRouter's P/M handlers live there).
 * Dispatched on `document` with `bubbles: true` it crosses document → window
 * and therefore reaches every listener above, in the same order a real key
 * does.
 *
 * Hold buttons (scoreboard, sprint, crouch) dispatch keydown on press and
 * keyup on release, because their handlers are edge-triggered on exactly
 * those two events — a synthetic press without its release is a stuck key.
 */

export interface TouchActionButton {
  /** Stable id, also the test hook. */
  id: string;
  /** Short label for the button face. */
  label: string;
  /** The `KeyboardEvent.key` this button stands in for. */
  key: string;
  /** The `KeyboardEvent.code` this button stands in for. */
  code: string;
  /**
   * `tap` = one keydown per press (menu, map, reload, interact, slots).
   * `hold` = keydown on press, keyup on release (scoreboard, sprint, crouch).
   */
  mode: 'tap' | 'hold';
  /** What the key does, for the button's tooltip and for review. */
  title: string;
}

/**
 * The non-movement actions, in the order they sit on the bar.
 *
 * Movement (WASD, look) is deliberately absent — the sticks own those, and a
 * button for a movement key would be a second, worse movement input.
 */
export const TOUCH_ACTION_BUTTONS: readonly TouchActionButton[] = [
  { id: 'menu',     label: 'MENU',   key: 'Escape',  code: 'Escape',     mode: 'tap',  title: 'Escape — pause menu' },
  { id: 'mode',     label: 'MODE',   key: 'o',       code: 'KeyO',       mode: 'tap',  title: 'O — in-game mode panel' },
  { id: 'map',      label: 'MAP',    key: 'm',       code: 'KeyM',       mode: 'tap',  title: 'M — world map (frontier)' },
  { id: 'score',    label: 'SCORE',  key: 'Tab',     code: 'Tab',        mode: 'hold', title: 'Tab — scoreboard (hold)' },
  { id: 'reload',   label: 'RELOAD', key: 'r',       code: 'KeyR',       mode: 'tap',  title: 'R — reload' },
  { id: 'interact', label: 'USE',    key: 'e',       code: 'KeyE',       mode: 'tap',  title: 'E — interact / pick up' },
  { id: 'sprint',   label: 'SPRINT', key: 'Shift',   code: 'ShiftLeft',  mode: 'hold', title: 'Shift — sprint (hold)' },
  { id: 'crouch',   label: 'CROUCH', key: 'Control', code: 'ControlLeft', mode: 'hold', title: 'Control — crouch (hold)' },
  { id: 'admin',    label: 'ADMIN',  key: 'F1',      code: 'F1',         mode: 'tap',  title: 'F1 — admin & debug panel' },
];

/**
 * The weapon/toolbar slots, 1–9, as the keyboard offers them.
 *
 * Nine because the keyboard is nine: the toolbar polices 1–5 and the combat
 * handler 1–9, and a touch bar that only offered the toolbar's five would
 * silently strand the ECS-inventory slots on a phone. Each real handler still
 * refuses what it does not own — the buttons emulate keys, they do not grant
 * capabilities the keys do not have.
 */
export const TOUCH_SLOT_BUTTONS: readonly TouchActionButton[] = Array.from(
  { length: 9 },
  (_, index): TouchActionButton => {
    const digit = index + 1;
    return {
      id: `slot${digit}`,
      label: String(digit),
      key: String(digit),
      code: `Digit${digit}`,
      mode: 'tap',
      title: `${digit} — toolbar / inventory slot`,
    };
  },
);

/** Every button the bar renders: actions first, then the slot row. */
export const TOUCH_BAR_BUTTONS: readonly TouchActionButton[] = [
  ...TOUCH_ACTION_BUTTONS,
  ...TOUCH_SLOT_BUTTONS,
];

/**
 * Dispatch the key event for a touch button.
 *
 * `repeat` is deliberately left false: the handlers that check it (the P
 * toggle, the editor command guard) are checking for an OS auto-repeat, which
 * a finger tap is not, and a tap that read as a repeat would be dropped.
 */
export function dispatchTouchActionKey(button: TouchActionButton, phase: 'down' | 'up'): void {
  if (typeof document === 'undefined') return;
  const event = new KeyboardEvent(phase === 'down' ? 'keydown' : 'keyup', {
    key: button.key,
    code: button.code,
    bubbles: true,
    cancelable: true,
  });
  document.dispatchEvent(event);
}
