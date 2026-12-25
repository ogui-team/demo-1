/**
 * KeybindingStore — ONE source of truth for "what key does what".
 *
 * WHY THIS MODULE IS IN 0-FOUNDATION
 * ----------------------------------
 * Every layer needs this answer. The settings panel (4-runtime/ui) writes it,
 * `PickupSystem` (2-systems) reads it for the E key, the touch action bar
 * (4-runtime) reads it for its buttons, and `PlayController` (4-runtime) reads
 * it for movement. A store any of them may read must sit below all of them, so
 * it lives in the bottom layer and imports nothing.
 *
 * WHY A STORE AT ALL
 * ------------------
 * The keys used to be literals scattered through the handlers — 'e' in
 * `PickupSystem`, 'KeyR' in the combat assembly, `['w','W']` arrays in
 * `PlayController`, a descriptor list in the touch bar. Five copies of one
 * mapping, and the moment a player rebinds one of them, four of the five
 * silently disagree. This module is the mapping; every consumer derives its
 * key from here.
 *
 * STORAGE
 * -------
 * `localStorage['nexus-keybindings-v1']`, JSON, shape:
 *   `{ "version": 1, "bindings": { "<actionId>": [{ "code": "KeyE" }] } }`
 * A binding is a LIST of combos, because several actions legitimately accept
 * two keys (ShiftLeft OR ShiftRight for sprint; W is a single key but a combo
 * like Shift+G for the physgun needs its modifier recorded, not derived).
 *
 * The parsed map is cached in module scope; every mutator writes the cache
 * AND the store, so a read after a write can never be a stale snapshot.
 */

import { getEngineLogger } from '../logging/EngineLogger';

// ── Key catalogue ────────────────────────────────────────────────────────

/**
 * Everything a binding may name: the `KeyboardEvent.code`, the
 * `KeyboardEvent.key` a real press of it produces, and the label the settings
 * panel shows.
 *
 * The `key` half exists because the touch action bar dispatches SYNTHETIC
 * events, and some handlers (the ones written before this store) read
 * `event.key`. Deriving it here is what keeps the bar from holding its own
 * second copy of the key map — see `keyForCode`.
 */
const KEY_CATALOGUE: Readonly<Record<string, { key: string; label: string }>> = {
  // Letters
  KeyA: { key: 'a', label: 'A' }, KeyB: { key: 'b', label: 'B' },
  KeyC: { key: 'c', label: 'C' }, KeyD: { key: 'd', label: 'D' },
  KeyE: { key: 'e', label: 'E' }, KeyF: { key: 'f', label: 'F' },
  KeyG: { key: 'g', label: 'G' }, KeyH: { key: 'h', label: 'H' },
  KeyI: { key: 'i', label: 'I' }, KeyJ: { key: 'j', label: 'J' },
  KeyK: { key: 'k', label: 'K' }, KeyL: { key: 'l', label: 'L' },
  KeyM: { key: 'm', label: 'M' }, KeyN: { key: 'n', label: 'N' },
  KeyO: { key: 'o', label: 'O' }, KeyP: { key: 'p', label: 'P' },
  KeyQ: { key: 'q', label: 'Q' }, KeyR: { key: 'r', label: 'R' },
  KeyS: { key: 's', label: 'S' }, KeyT: { key: 't', label: 'T' },
  KeyU: { key: 'u', label: 'U' }, KeyV: { key: 'v', label: 'V' },
  KeyW: { key: 'w', label: 'W' }, KeyX: { key: 'x', label: 'X' },
  KeyY: { key: 'y', label: 'Y' }, KeyZ: { key: 'z', label: 'Z' },
  // Digits
  Digit0: { key: '0', label: '0' }, Digit1: { key: '1', label: '1' },
  Digit2: { key: '2', label: '2' }, Digit3: { key: '3', label: '3' },
  Digit4: { key: '4', label: '4' }, Digit5: { key: '5', label: '5' },
  Digit6: { key: '6', label: '6' }, Digit7: { key: '7', label: '7' },
  Digit8: { key: '8', label: '8' }, Digit9: { key: '9', label: '9' },
  // Numpad
  Numpad0: { key: '0', label: 'Num 0' }, Numpad1: { key: '1', label: 'Num 1' },
  Numpad2: { key: '2', label: 'Num 2' }, Numpad3: { key: '3', label: 'Num 3' },
  Numpad4: { key: '4', label: 'Num 4' }, Numpad5: { key: '5', label: 'Num 5' },
  Numpad6: { key: '6', label: 'Num 6' }, Numpad7: { key: '7', label: 'Num 7' },
  Numpad8: { key: '8', label: 'Num 8' }, Numpad9: { key: '9', label: 'Num 9' },
  // Modifiers — bindable on their own (crouch) or as part of a combo (physgun).
  ShiftLeft: { key: 'Shift', label: 'Left Shift' },
  ShiftRight: { key: 'Shift', label: 'Right Shift' },
  ControlLeft: { key: 'Control', label: 'Left Ctrl' },
  ControlRight: { key: 'Control', label: 'Right Ctrl' },
  AltLeft: { key: 'Alt', label: 'Left Alt' },
  AltRight: { key: 'Alt', label: 'Right Alt' },
  // Navigation / editing
  Space: { key: ' ', label: 'Space' },
  Tab: { key: 'Tab', label: 'Tab' },
  Enter: { key: 'Enter', label: 'Enter' },
  NumpadEnter: { key: 'Enter', label: 'Num Enter' },
  Backspace: { key: 'Backspace', label: 'Backspace' },
  CapsLock: { key: 'CapsLock', label: 'Caps Lock' },
  ArrowUp: { key: 'ArrowUp', label: 'Up' },
  ArrowDown: { key: 'ArrowDown', label: 'Down' },
  ArrowLeft: { key: 'ArrowLeft', label: 'Left' },
  ArrowRight: { key: 'ArrowRight', label: 'Right' },
  // Punctuation
  Minus: { key: '-', label: '-' }, Equal: { key: '=', label: '=' },
  BracketLeft: { key: '[', label: '[' }, BracketRight: { key: ']', label: ']' },
  Backslash: { key: '\\', label: '\\' }, Semicolon: { key: ';', label: ';' },
  Quote: { key: "'", label: "'" }, Comma: { key: ',', label: ',' },
  Period: { key: '.', label: '.' }, Slash: { key: '/', label: '/' },
  Backquote: { key: '`', label: '`' },
  // Function keys
  F1: { key: 'F1', label: 'F1' }, F2: { key: 'F2', label: 'F2' },
  F3: { key: 'F3', label: 'F3' }, F4: { key: 'F4', label: 'F4' },
  F5: { key: 'F5', label: 'F5' }, F6: { key: 'F6', label: 'F6' },
  F7: { key: 'F7', label: 'F7' }, F8: { key: 'F8', label: 'F8' },
  F9: { key: 'F9', label: 'F9' }, F10: { key: 'F10', label: 'F10' },
  F11: { key: 'F11', label: 'F11' }, F12: { key: 'F12', label: 'F12' },
};

/**
 * The `event.key` a synthetic dispatch of `code` should carry.
 *
 * Falls back to the code itself for anything outside the catalogue, so a
 * synthetic event still arrives with SOMETHING and a `code`-reading handler
 * works regardless. The fallback is the raw code rather than a guess: a wrong
 * `key` is indistinguishable from a right one at the dispatch site, and the
 * catalogue is the only honest answer.
 */
export function keyForCode(code: string): string {
  return KEY_CATALOGUE[code]?.key ?? code;
}

/** Human label for a `KeyboardEvent.code`, for the settings panel. */
export function labelForCode(code: string): string {
  return KEY_CATALOGUE[code]?.label ?? code;
}

// ── Action registry ──────────────────────────────────────────────────────

export type KeybindingGroup = 'movement' | 'actions' | 'interface';

export interface KeyCombo {
  /** `KeyboardEvent.code`, physical key position. Layout-independent. */
  code: string;
  /**
   * Modifiers that must ALSO be held. Only these three are modelled; a combo
   * requiring any other combination is a key nobody can find again.
   */
  shift?: boolean | undefined;
  ctrl?: boolean | undefined;
  meta?: boolean | undefined;
}

export interface KeybindingAction {
  id: string;
  /** What the player calls the thing. */
  label: string;
  group: KeybindingGroup;
  /** One line on what it does, shown under the row in the settings panel. */
  description: string;
  /** The factory binding. Also what "Reset" restores this action to. */
  defaults: readonly KeyCombo[];
  /**
   * True for the actions held down rather than tapped. The settings panel
   * labels these, because rebinding a hold to a tap-shaped key reads as broken
   * ("I held sprint and it only sprinted once").
   */
  hold: boolean;
}

/** The slot actions, generated so the registry and the touch bar agree. */
const SLOT_ACTIONS: readonly KeybindingAction[] = Array.from(
  { length: 9 },
  (_, index): KeybindingAction => {
    const digit = index + 1;
    return {
      id: `slot_${digit}`,
      label: `Weapon slot ${digit}`,
      group: 'actions',
      description:
        digit <= 5
          ? 'Selects toolbar slot ' + digit + '.'
          : 'Selects inventory slot ' + digit + '.',
      defaults: [{ code: `Digit${digit}` }],
      hold: false,
    };
  },
);

/**
 * Every rebindable action, in the order the settings panel renders them.
 *
 * Adding an action here is the whole task: the store, the panel rows and the
 * conflict map all derive from this list, and each consumer asks for its
 * action by id.
 */
export const KEYBINDING_ACTIONS: readonly KeybindingAction[] = [
  // ── Movement ──
  {
    id: 'move_forward',
    label: 'Move forward',
    group: 'movement',
    description: 'Walk / run forward.',
    defaults: [{ code: 'KeyW' }],
    hold: true,
  },
  {
    id: 'move_backward',
    label: 'Move backward',
    group: 'movement',
    description: 'Walk / run backward.',
    defaults: [{ code: 'KeyS' }],
    hold: true,
  },
  {
    id: 'move_left',
    label: 'Strafe left',
    group: 'movement',
    description: 'Step sideways to the left.',
    defaults: [{ code: 'KeyA' }],
    hold: true,
  },
  {
    id: 'move_right',
    label: 'Strafe right',
    group: 'movement',
    description: 'Step sideways to the right.',
    defaults: [{ code: 'KeyD' }],
    hold: true,
  },
  {
    id: 'jump',
    label: 'Jump',
    group: 'movement',
    description: 'Hop. In fly mode it also climbs.',
    defaults: [{ code: 'Space' }],
    hold: true,
  },
  // ── Camera ──
  {
    id: 'camera_zoom_in',
    label: 'Zoom camera in',
    group: 'actions',
    description: 'Pull the third-person camera closer, all the way to first person. Hold to keep closing.',
    defaults: [{ code: 'Equal' }, { code: 'NumpadAdd' }],
    hold: true,
  },
  {
    id: 'camera_zoom_out',
    label: 'Zoom camera out',
    group: 'actions',
    description: 'Push the third-person camera back out.',
    defaults: [{ code: 'Minus' }, { code: 'NumpadSubtract' }],
    hold: true,
  },
  {
    id: 'sprint',
    label: 'Sprint',
    group: 'movement',
    description: 'Hold to run faster. Either Shift works.',
    defaults: [{ code: 'ShiftLeft' }, { code: 'ShiftRight' }],
    hold: true,
  },
  {
    id: 'crouch',
    label: 'Crouch',
    group: 'movement',
    description: 'Hold to crouch. Either Ctrl works.',
    defaults: [{ code: 'ControlLeft' }, { code: 'ControlRight' }],
    hold: true,
  },
  // ── Actions ──
  {
    id: 'interact',
    label: 'Pick up / interact',
    group: 'actions',
    description: 'Use the highlighted item: pick weapons up, open stations, mount. Hold to revive a downed teammate.',
    defaults: [{ code: 'KeyE' }],
    hold: false,
  },
  {
    id: 'giveUp',
    label: 'Give up (while downed)',
    group: 'actions',
    description: 'While downed, hold to give up and respawn at the nearest sanctuary instead of waiting for a revive.',
    defaults: [{ code: 'KeyX' }],
    hold: true,
  },
  {
    id: 'reload',
    label: 'Reload',
    group: 'actions',
    description: 'Reload the equipped weapon.',
    defaults: [{ code: 'KeyR' }],
    hold: false,
  },
  {
    id: 'physgun',
    label: 'Gravity gun',
    group: 'actions',
    description: 'Toggle the gravity gun on and off (Shift + G by default).',
    defaults: [{ code: 'KeyG', shift: true }],
    hold: false,
  },
  {
    id: 'mount',
    label: 'Summon mount',
    group: 'actions',
    description: 'Call or dismiss your ride on the frontier.',
    defaults: [{ code: 'KeyZ' }],
    hold: false,
  },
  ...SLOT_ACTIONS,
  // ── Interface ──
  // The three the first pass of this store missed. Each was added because a
  // LIVE handler binds that key and neither the store nor the touch bar knew:
  // `i` (InventoryGridUI, document), `t` (SkillPanel, document), `p` (the
  // editor/play toggle in UICompositionCoordinator plus the router's capture
  // handler). An action absent from here is invisible to the rebinding UI and
  // to the touch bar's button builder alike.
  {
    id: 'inventory',
    label: 'Inventory',
    group: 'interface',
    description: 'Open and close your bags.',
    defaults: [{ code: 'KeyI' }],
    hold: false,
  },
  {
    id: 'skill_tree',
    label: 'Skill tree',
    group: 'interface',
    description: 'Open and close the skill tree on the frontier.',
    defaults: [{ code: 'KeyT' }],
    hold: false,
  },
  {
    id: 'character',
    label: 'Character sheet',
    group: 'interface',
    description: 'Open and close your character stats screen (attack rating, stamina, resistances).',
    defaults: [{ code: 'KeyC' }],
    hold: false,
  },
  {
    id: 'editor_toggle',
    label: 'Toggle editor / play',
    group: 'interface',
    description: 'Swap between playing and the map editor.',
    defaults: [{ code: 'KeyP' }],
    hold: false,
  },
  {
    id: 'map',
    label: 'World map',
    group: 'interface',
    description: 'Open and close the frontier world map.',
    defaults: [{ code: 'KeyM' }],
    hold: false,
  },
  {
    id: 'mode_panel',
    label: 'Mode panel',
    group: 'interface',
    description: 'The in-game mode / roster panel.',
    defaults: [{ code: 'KeyO' }],
    hold: false,
  },
  {
    id: 'fly_up',
    label: 'Fly up',
    group: 'movement',
    description: 'Ascend while in fly mode (V by default; jump also climbs).',
    defaults: [{ code: 'KeyV' }],
    hold: true,
  },
  {
    id: 'fly_down',
    label: 'Fly down',
    group: 'movement',
    description: 'Descend while in fly mode (B by default; crouch also descends).',
    defaults: [{ code: 'KeyB' }],
    hold: true,
  },
  {
    id: 'scoreboard',
    label: 'Scoreboard',
    group: 'interface',
    description: 'Show scores and players while held.',
    defaults: [{ code: 'Tab' }],
    hold: true,
  },
  {
    id: 'pointer_lock',
    label: 'Mouse look',
    group: 'interface',
    description: 'Toggle the captured mouse cursor in play.',
    defaults: [{ code: 'KeyK' }],
    hold: false,
  },
  {
    id: 'video_capture',
    label: 'Record video',
    group: 'interface',
    description: 'Toggle recording the 3D viewport to a WebM file.',
    defaults: [{ code: 'KeyU' }],
    hold: false,
  },
];

const ACTIONS_BY_ID: ReadonlyMap<string, KeybindingAction> = new Map(
  KEYBINDING_ACTIONS.map((action) => [action.id, action]),
);

/** The action an `id` names, or null when the id is not in the registry. */
export function getKeybindingAction(id: string): KeybindingAction | null {
  return ACTIONS_BY_ID.get(id) ?? null;
}

// ── Persistence ──────────────────────────────────────────────────────────

const STORAGE_KEY = 'nexus-keybindings-v1';
const STORE_VERSION = 1;

/** `actionId` → the combos currently bound to it. Always fully populated. */
export type KeybindingMap = Readonly<Record<string, readonly KeyCombo[]>>;

interface StoredKeybindings {
  version: number;
  bindings: Record<string, KeyCombo[]>;
}

/**
 * The parsed map, cached.
 *
 * `null` means "not read yet". Every mutator overwrites this AND localStorage
 * together, so the only way to hold a stale map is to bypass every mutator in
 * this module — which is exactly the window `invalidateKeybindingCache()`
 * exists for (a hand-edited store, a test seeding localStorage directly).
 */
let cachedMap: KeybindingMap | null = null;

/** Defaults as a fresh map. The fallback for a missing or corrupt store. */
function defaultMap(): Record<string, KeyCombo[]> {
  const map: Record<string, KeyCombo[]> = {};
  for (const action of KEYBINDING_ACTIONS) {
    map[action.id] = action.defaults.map((combo) => ({ ...combo }));
  }
  return map;
}

function readStorage(): StoredKeybindings | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredKeybindings;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.bindings !== 'object' || parsed.bindings === null) {
      return null;
    }
    return parsed;
  } catch {
    // Corrupt JSON is not a crash: the defaults below are a full keyboard.
    return null;
  }
}

/**
 * Merge the stored map onto the defaults.
 *
 * The merge direction is the whole point. A NEW action added in a later build
 * has no stored entry, so it must come from the defaults or it would arrive
 * unbound and inert; and a REMOVED action's stored entry has nowhere to go and
 * must be dropped rather than lingering as a binding nothing reads.
 */
function mergeWithDefaults(bindings: Record<string, KeyCombo[]> | undefined): KeybindingMap {
  const merged = defaultMap();
  if (bindings) {
    for (const [id, combos] of Object.entries(bindings)) {
      const action = ACTIONS_BY_ID.get(id);
      if (!action) {
        getEngineLogger().warn('Keybindings', `Stored binding for unknown action "${id}" ignored.`);
        continue;
      }
      if (!Array.isArray(combos)) continue;
      const clean = combos.filter(
        (combo): combo is KeyCombo =>
          !!combo && typeof combo === 'object' && typeof combo.code === 'string' && combo.code.length > 0,
      );
      // An EMPTY list is a legal state (the player unbound the action), so it
      // is kept as-is rather than falling back to the default. Restoring the
      // default here would make "unbind" impossible.
      merged[id] = clean.map((combo) => ({ code: combo.code, shift: combo.shift, ctrl: combo.ctrl, meta: combo.meta }));
    }
  }
  return merged;
}

/** The current bindings, defaults merged in. Cached after the first read. */
export function loadKeybindingMap(): KeybindingMap {
  if (cachedMap) return cachedMap;
  cachedMap = mergeWithDefaults(readStorage()?.bindings);
  return cachedMap;
}

/** Drop the cache. After this, the next `loadKeybindingMap` re-reads storage. */
export function invalidateKeybindingCache(): void {
  cachedMap = null;
}

function persist(map: Record<string, KeyCombo[]>): void {
  cachedMap = map;
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const payload: StoredKeybindings = { version: STORE_VERSION, bindings: map };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Best effort only, exactly like the settings store: a private-mode
    // browser must not take the menu down with it.
  }
}

/**
 * A mutable deep copy of the current map, for the mutators.
 *
 * Deep, because a combo is an object: sharing the instances between the
 * cached map and the map being persisted means a later in-place edit of one
 * is an edit of both, and the cached map is what every reader sees.
 */
function toMutableMap(): Record<string, KeyCombo[]> {
  const map: Record<string, KeyCombo[]> = {};
  for (const [id, combos] of Object.entries(loadKeybindingMap())) {
    map[id] = combos.map((combo) => ({ ...combo }));
  }
  return map;
}

/** The combos bound to one action. Never empty unless deliberately unbound. */
export function getBinding(actionId: string): readonly KeyCombo[] {
  return loadKeybindingMap()[actionId] ?? [];
}

/** The first (primary) combo of an action, or null when unbound. */
export function getPrimaryBinding(actionId: string): KeyCombo | null {
  return getBinding(actionId)[0] ?? null;
}

/** Pretty label for the whole binding, e.g. "Shift + G" or "Left Shift / Right Shift". */
export function describeBinding(actionId: string): string {
  const combos = getBinding(actionId);
  if (combos.length === 0) return 'Unbound';
  return combos.map(describeCombo).join(' / ');
}

/** Pretty label for one combo, e.g. "Shift + G". */
export function describeCombo(combo: KeyCombo): string {
  const parts: string[] = [];
  if (combo.ctrl) parts.push('Ctrl');
  if (combo.shift) parts.push('Shift');
  if (combo.meta) parts.push('Meta');
  parts.push(labelForCode(combo.code));
  return parts.join(' + ');
}

/**
 * The short key cap a prompt should draw for an action — "E", "Space", "Tab".
 *
 * ONE definition, because the prompts used to carry one each: `PickupSystem`'s
 * DOM bar, its world billboard and `FrontierLootPanel`'s hint every rendered
 * their own literal "E", and a second copy of the clip width or the unbound
 * fallback is a promise the other prompt can break silently. Long labels are
 * clipped to 6 characters, which still fits "Space"/"Tab" and keeps the cap
 * width stable.
 */
export function keyCapForAction(actionId: string): string {
  const primary = getPrimaryBinding(actionId);
  if (!primary) return '—';
  const label = labelForCode(primary.code);
  return label.length > 6 ? label.slice(0, 6) : label;
}

// ── Mutation ─────────────────────────────────────────────────────────────

export type RebindOutcome =
  | { status: 'bound'; actionId: string }
  | { status: 'conflict'; actionId: string; conflictActionId: string }
  | { status: 'invalid'; actionId: string; reason: string }
  | { status: 'noop'; actionId: string };

/** Actions whose combo exactly equals `code` + modifiers, ignoring one id. */
export function findConflicts(code: string, modifiers: Pick<KeyCombo, 'shift' | 'ctrl' | 'meta'>, excludeActionId: string): KeybindingAction[] {
  const conflicts: KeybindingAction[] = [];
  for (const action of KEYBINDING_ACTIONS) {
    if (action.id === excludeActionId) continue;
    for (const combo of getBinding(action.id)) {
      if (combo.code === code && !!combo.shift === !!modifiers.shift && !!combo.ctrl === !!modifiers.ctrl && !!combo.meta === !!modifiers.meta) {
        conflicts.push(action);
        break;
      }
    }
  }
  return conflicts;
}

/**
 * Bind `actionId` to `code` with the given modifiers, replacing whatever it
 * held. Refuses nothing but nonsense; a key another action already owns is
 * reported as a `conflict` outcome so the CALLER decides (swap vs cancel),
 * because a silent overwrite loses the other binding without saying so.
 */
export function setBinding(
  actionId: string,
  code: string,
  modifiers: Pick<KeyCombo, 'shift' | 'ctrl' | 'meta'> = {},
): RebindOutcome {
  const action = ACTIONS_BY_ID.get(actionId);
  if (!action) return { status: 'invalid', actionId, reason: `Unknown action "${actionId}".` };
  if (typeof code !== 'string' || code.length === 0) {
    return { status: 'invalid', actionId, reason: 'No key was captured.' };
  }
  const combo: KeyCombo = { code, shift: modifiers.shift || undefined, ctrl: modifiers.ctrl || undefined, meta: modifiers.meta || undefined };

  const current = getBinding(actionId);
  const alreadyBound = current.some(
    (existing) => existing.code === combo.code && !!existing.shift === !!combo.shift && !!existing.ctrl === !!combo.ctrl && !!existing.meta === !!combo.meta,
  );
  if (alreadyBound) return { status: 'noop', actionId };

  const conflicts = findConflicts(code, modifiers, actionId);
  if (conflicts.length > 0) {
    return { status: 'conflict', actionId, conflictActionId: conflicts[0].id };
  }

  const map = toMutableMap();
  map[actionId] = [combo];
  persist(map);
  return { status: 'bound', actionId };
}

/**
 * Take the combo OFF the conflicting action and give it to this one.
 *
 * A swap rather than an overwrite: the conflict outcome told the player which
 * action holds the key, and "that key now does the new thing" is only fair if
 * the old thing visibly moves out of the way.
 */
export function swapBindings(actionId: string, conflictActionId: string, code: string, modifiers: Pick<KeyCombo, 'shift' | 'ctrl' | 'meta'> = {}): RebindOutcome {
  const combo: KeyCombo = { code, shift: modifiers.shift || undefined, ctrl: modifiers.ctrl || undefined, meta: modifiers.meta || undefined };
  const map: Record<string, KeyCombo[]> = toMutableMap();
  map[conflictActionId] = (map[conflictActionId] ?? []).filter(
    (existing) => !(existing.code === combo.code && !!existing.shift === !!combo.shift && !!existing.ctrl === !!combo.ctrl && !!existing.meta === !!combo.meta),
  );
  map[actionId] = [combo];
  persist(map);
  return { status: 'bound', actionId };
}

/** Restore one action to its factory binding. */
export function resetBinding(actionId: string): void {
  const action = ACTIONS_BY_ID.get(actionId);
  if (!action) return;
  const map = toMutableMap();
  map[actionId] = action.defaults.map((combo) => ({ ...combo }));
  persist(map);
}

/** Restore every action to its factory binding. */
export function resetAllBindings(): void {
  persist(defaultMap());
}

// ── Matching ─────────────────────────────────────────────────────────────

/** The slice of a `KeyboardEvent` the matcher needs. */
export interface KeyEventLike {
  code?: string;
  key?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
}

function comboMatches(combo: KeyCombo, event: KeyEventLike): boolean {
  // `code` first: it is the binding's identity and survives every keyboard
  // layout. `key` is the fallback for synthetic and exotic events that carry
  // no code — compared case-insensitively, because `key` is the character the
  // press produced and its case is the shift state, not the key's identity.
  const eventCode = typeof event.code === 'string' && event.code.length > 0 ? event.code : null;
  const sameKey = eventCode === null && typeof event.key === 'string'
    ? event.key.toLowerCase() === keyForCode(combo.code).toLowerCase()
    : eventCode === combo.code;
  if (!sameKey) return false;
  // Modifiers must match EXACTLY. A binding of plain E must not fire on
  // Ctrl+E, or every browser shortcut the game suppresses would also trigger
  // the game action behind it.
  if (!!combo.shift !== !!event.shiftKey) return false;
  if (!!combo.ctrl !== !!event.ctrlKey) return false;
  if (!!combo.meta !== !!event.metaKey) return false;
  return !event.altKey;
}

/**
 * True when `event` is a press of any combo bound to `actionId`.
 */
export function isActionBindingActive(event: KeyEventLike, actionId: string): boolean {
  const combos = getBinding(actionId);
  for (const combo of combos) {
    if (comboMatches(combo, event)) return true;
  }
  return false;
}