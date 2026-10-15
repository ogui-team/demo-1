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
 * AND THE KEY ITSELF COMES FROM THE BINDING STORE. `getTouchActionButtons()`
 * reads the player's live bindings, so a rebound "reload" changes the button
 * the bar builds on its next pass. `TOUCH_BAR_BUTTONS` is the same function
 * evaluated once at import — the factory picture, for tests and for callers
 * that only ever see the defaults.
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

import {
  getPrimaryBinding,
  keyForCode,
  labelForCode,
} from '@engine/0-foundation/foundation/KeybindingStore';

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

/** The descriptor for a button whose key comes from the binding store. */
interface BindableButtonSpec {
  /** The action id in the keybinding store. */
  actionId: string;
  /** Short label for the button face. */
  label: string;
  mode: 'tap' | 'hold';
  /** What the key does, after the key name in the tooltip. */
  blurb: string;
}

/**
 * The bindable action buttons, in the order they sit on the bar.
 *
 * Movement (WASD, look) is deliberately absent — the sticks own those, and a
 * button for a movement key would be a second, worse movement input.
 *
 * The order is the bar's own: the frequently-reached actions first (mode,
 * map, scoreboard), then the item screens (inventory, skills, editor), then
 * the combat keys (reload, use), then the two holds a thumb rests on
 * (sprint, crouch). MENU and ADMIN bookend the group.
 */
const BINDABLE_ACTION_BUTTONS: readonly BindableButtonSpec[] = [
  { actionId: 'mode_panel', label: 'MODE', mode: 'tap', blurb: 'in-game mode panel' },
  { actionId: 'map', label: 'MAP', mode: 'tap', blurb: 'world map (frontier)' },
  { actionId: 'scoreboard', label: 'SCORE', mode: 'hold', blurb: 'scoreboard (hold)' },
  { actionId: 'inventory', label: 'BAG', mode: 'tap', blurb: 'inventory / bags' },
  { actionId: 'skill_tree', label: 'SKILL', mode: 'tap', blurb: 'skill tree' },
  { actionId: 'editor_toggle', label: 'EDIT', mode: 'tap', blurb: 'toggle editor / play' },
  { actionId: 'reload', label: 'RELOAD', mode: 'tap', blurb: 'reload' },
  { actionId: 'interact', label: 'USE', mode: 'tap', blurb: 'interact / pick up' },
  { actionId: 'sprint', label: 'SPRINT', mode: 'hold', blurb: 'sprint (hold)' },
  { actionId: 'crouch', label: 'CROUCH', mode: 'hold', blurb: 'crouch (hold)' },
];

/**
 * The engine-chrome buttons, whose keys are deliberately NOT rebindable.
 *
 * Escape closes every menu in the engine and F1 opens the admin panel; a
 * player who unbound either would have no way back. They keep their literals,
 * and they sit at the two ends of the bar where a thumb finds them.
 */
const STATIC_ACTION_BUTTONS: readonly TouchActionButton[] = [
  { id: 'menu', label: 'MENU', key: 'Escape', code: 'Escape', mode: 'tap', title: 'Escape — pause menu' },
  { id: 'admin', label: 'ADMIN', key: 'F1', code: 'F1', mode: 'tap', title: 'F1 — admin & debug panel' },
];

/**
 * The bindable action buttons, resolved against the player's live bindings.
 *
 * Resolved on every call rather than frozen at import so the bar follows a
 * rebind on its next build. An UNBOUND action renders with no key — the
 * button still exists (its handler is a key dispatch, so it simply does
 * nothing) rather than disappearing, because a bar whose layout changes under
 * the player's thumb is worse than one dead button.
 */
function resolveBindableButtons(): TouchActionButton[] {
  return BINDABLE_ACTION_BUTTONS.map((spec) => {
    const primary = getPrimaryBinding(spec.actionId);
    const code = primary?.code ?? '';
    return {
      id: spec.actionId,
      label: spec.label,
      key: code ? keyForCode(code) : '',
      code,
      mode: spec.mode,
      title: code ? `${labelForCode(code)} — ${spec.blurb}` : `Unbound — ${spec.blurb}`,
    };
  });
}

/** The weapon/toolbar slots as the keyboard offers them, from the bindings. */
function resolveSlotButtons(): TouchActionButton[] {
  const buttons: TouchActionButton[] = [];
  for (let digit = 1; digit <= 9; digit += 1) {
    const primary = getPrimaryBinding(`slot_${digit}`);
    // NO digit fallback. A fallback re-hardcodes the factory keys the store
    // already owns, and it gave slots a second unbound rule: unbinding slot 3
    // used to leave the bar drawing a live-looking "3" whose synthetic keydown
    // the toolbar then refused — a control that visibly does nothing. An
    // unbound slot now renders exactly like an unbound action.
    const code = primary?.code ?? '';
    buttons.push({
      id: `slot${digit}`,
      label: String(digit),
      key: code ? keyForCode(code) : '',
      code,
      mode: 'tap',
      title: code ? `${labelForCode(code)} — toolbar / inventory slot ${digit}` : `Unbound — slot ${digit}`,
    });
  }
  return buttons;
}

/**
 * Every button the bar renders RIGHT NOW: actions, then the slot row.
 *
 * MENU and ADMIN bookend the group, which is where they were and where a
 * thumb expects the pause button.
 */
export function getTouchActionButtons(): TouchActionButton[] {
  const bindable = resolveBindableButtons();
  const slots = resolveSlotButtons();
  return [
    STATIC_ACTION_BUTTONS[0],
    ...bindable,
    STATIC_ACTION_BUTTONS[1],
    ...slots,
  ];
}

/**
 * The factory picture: the same list, captured once at import.
 *
 * Exists for callers that only ever need the defaults (tests, and any code
 * path that runs before a player can have changed anything).
 */
export const TOUCH_BAR_BUTTONS: readonly TouchActionButton[] = getTouchActionButtons();

/**
 * Dispatch the key event for a touch button.
 *
 * `repeat` is deliberately left false: the handlers that check it (the P
 * toggle, the editor command guard) are checking for an OS auto-repeat, which
 * a finger tap is not, and a tap that read as a repeat would be dropped.
 */
export function dispatchTouchActionKey(button: TouchActionButton, phase: 'down' | 'up'): void {
  if (typeof document === 'undefined') return;
  if (!button.key && !button.code) return;
  const event = new KeyboardEvent(phase === 'down' ? 'keydown' : 'keyup', {
    key: button.key,
    code: button.code,
    bubbles: true,
    cancelable: true,
  });
  document.dispatchEvent(event);
}
