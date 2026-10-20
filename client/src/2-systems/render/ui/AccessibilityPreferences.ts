/**
 * AccessibilityPreferences — the ONE owner of the accessibility state.
 *
 * WHY A MODULE AND NOT FOUR FIELDS ON THE SETTINGS PANEL
 * -------------------------------------------------------
 * The settings panel is the EDITOR of a preference, not its owner. That is
 * the pattern the keymap already uses: `KeybindingStore` owns the bindings
 * and the settings panel edits them. The same rule applies here, and it is
 * not cosmetic:
 *
 *   1. The panel lives at 4-runtime. The 3D feel layer lives at 2-systems
 *      and cannot import upward — so a preference the feel layer has to
 *      consult has to live at or below 2-systems. A field on the panel
 *      would be unreadable from the layer that needs it.
 *   2. The panel is only CONSTRUCTED when the player opens the menu. The
 *      OS's reduced-motion preference has to be in force from the first
 *      frame of a match, long before anybody opens Settings.
 *   3. One owner means one place to look for "what does the engine think the
 *      player asked for", and one place that can be wrong.
 *
 * So this module owns the state, the persistence and the side effects; the
 * settings panel is the editor; the consumers READ.
 *
 * EVERY VALUE HERE HAS A READER, OR IT WILL NOT BE HERE
 * ------------------------------------------------------
 * A preference nothing reads is a promise the engine does not keep, and it
 * reads exactly like a working preference. The readers are:
 *
 *   motion      → `FeelCoordinator` (the trauma shake and the FOV impulse)
 *                 and the OGUI stylesheet (the reduced-motion attribute)
 *   colorVision → `OGUITheme.applyColorVisionPalette` (the token map)
 *   uiScale     → `OGUITheme.applyUiScale` (the whole-HUD scale)
 *   captions    → `NPCConversationUI` (the caption strip)
 *
 * If a value here stops having a reader, it must be removed rather than
 * left in place looking like a feature.
 */

import {
  applyColorVisionPalette,
  applyReducedMotionFlag,
  applyUiScale,
  clampUiScale,
  type ColorVisionMode,
} from './OGUITheme';

/**
 * How much motion the player wants.
 *
 * `System` follows the OS. `Reduced` and `Full` override it in either
 * direction, because the OS preference is a DEFAULT and not a decision: a
 * player on a machine that asks for reduced motion may still want the
 * camera to react, and a player on a machine that does not may not.
 *
 * The values are the labels the settings panel shows, so the persisted blob
 * is human-readable and the panel does not need a second table to translate
 * an identifier into a word.
 */
export type MotionPreference = 'System' | 'Reduced' | 'Full';

export interface AccessibilityState {
  /** The player's motion choice. */
  motion: MotionPreference;
  /** Which colour-vision remap the palette uses. */
  colorVision: ColorVisionMode;
  /** The player's multiplier on the HUD's whole-HUD scale. */
  uiScale: number;
  /** Whether NPC voice lines are captioned. */
  captions: boolean;
}

export const DEFAULT_ACCESSIBILITY_STATE: AccessibilityState = {
  motion: 'System',
  colorVision: 'Default',
  uiScale: 1,
  captions: true,
};

const STORAGE_KEY = 'nexus-accessibility-v1';

let state: AccessibilityState = { ...DEFAULT_ACCESSIBILITY_STATE };
let loaded = false;

/** Listeners notified after the state (and its side effects) have changed. */
const listeners = new Set<() => void>();

// ─── Persistence ──────────────────────────────────────────────────────────────

/**
 * Read the persisted state, once.
 *
 * The merge is KEY-FILTERED for the same reason the settings panel's is: a
 * plain `{ ...DEFAULT, ...parsed }` carries every unrecognised key into the
 * live state, and the state is written back on the next change — so a field
 * this module deleted would round-trip forever instead of dying on first
 * load.
 */
function ensureLoaded(): void {
  if (loaded) return;
  loaded = true;

  if (typeof window === 'undefined' || !window.localStorage) {
    applyState();
    return;
  }
  let parsed: Record<string, unknown> | null = null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    // A corrupt blob is not a crash: the defaults are a valid answer.
    parsed = null;
  }
  if (parsed) {
    const next: AccessibilityState = { ...DEFAULT_ACCESSIBILITY_STATE };
    for (const [key, value] of Object.entries(parsed)) {
      if (Object.prototype.hasOwnProperty.call(next, key)) {
        (next as unknown as Record<string, unknown>)[key] = value;
      }
    }

    // Clamp on the way IN. A hand-edited store is data the look math and the
    // stylesheet would otherwise read as truth.
    state = {
      motion: isMotionPreference(next.motion) ? next.motion : DEFAULT_ACCESSIBILITY_STATE.motion,
      colorVision: isColorVisionMode(next.colorVision) ? next.colorVision : DEFAULT_ACCESSIBILITY_STATE.colorVision,
      uiScale: clampUiScale(Number(next.uiScale)),
      captions: typeof next.captions === 'boolean' ? next.captions : DEFAULT_ACCESSIBILITY_STATE.captions,
    };
  }

  // The state is applied whether it came from storage or from the defaults:
  // the DEFAULTS are a state too, and a fresh page has to end up with the
  // right palette, the right scale and the right motion flag even though
  // nothing was ever stored.
  applyState();
}

function persist(): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Best effort only — a full storage quota must not break the settings.
  }
}

export function isMotionPreference(value: unknown): value is MotionPreference {
  return value === 'System' || value === 'Reduced' || value === 'Full';
}

export function isColorVisionMode(value: unknown): value is ColorVisionMode {
  return value === 'Default' || value === 'Deuteranopia' || value === 'Protanopia' || value === 'Tritanopia';
}

// ─── The OS preference ────────────────────────────────────────────────────────

/** Cached answer to the OS media query. Null until it is first read. */
let systemReducedMotion: boolean | null = null;
/** The media query list, kept so a live OS change can be observed. */
let mediaQueryList: MediaQueryList | null = null;

/**
 * True when the operating system asks for reduced motion.
 *
 * The query is asked ONCE and then observed: a player who changes the OS
 * setting while the game is running should not have to restart it, and the
 * media query list fires a change event for exactly that.
 */
export function systemPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  if (systemReducedMotion === null) {
    try {
      mediaQueryList = window.matchMedia('(prefers-reduced-motion: reduce)');
      systemReducedMotion = mediaQueryList.matches;
      if (typeof mediaQueryList.addEventListener === 'function') {
        mediaQueryList.addEventListener('change', (event) => {
          systemReducedMotion = event.matches;
          notify();
        });
      }
    } catch {
      systemReducedMotion = false;
    }
  }
  return systemReducedMotion;
}

// ─── Reads ────────────────────────────────────────────────────────────────────

/** The whole state. A copy, so a caller cannot mutate it behind the owner. */
export function getAccessibilityState(): Readonly<AccessibilityState> {
  ensureLoaded();
  return { ...state };
}

/**
 * The EFFECTIVE motion answer: is motion reduced right now?
 *
 * This is the question every consumer asks, and it is answered in one place
 * so that "reduced" cannot mean two different things to the camera and to
 * the stylesheet.
 */
export function isReducedMotion(): boolean {
  ensureLoaded();
  if (state.motion === 'Reduced') return true;
  if (state.motion === 'Full') return false;
  return systemPrefersReducedMotion();
}

/** Whether NPC voice lines are captioned. */
export function isCaptionsEnabled(): boolean {
  ensureLoaded();
  return state.captions;
}

/** The player's multiplier on the HUD's whole-HUD scale. */
export function getUiScale(): number {
  ensureLoaded();
  return state.uiScale;
}

/** Which colour-vision remap the palette is using. */
export function getColorVisionMode(): ColorVisionMode {
  ensureLoaded();
  return state.colorVision;
}

// ─── Writes ───────────────────────────────────────────────────────────────────

/**
 * Apply the state's side effects.
 *
 * Every effect is applied HERE, once, so there is no path that changes a
 * value without changing what the engine does with it. A preference that is
 * stored but not applied is the "written to localStorage and read by
 * nothing" defect with a different name.
 */
function applyState(): void {
  applyReducedMotionFlag(isReducedMotion());
  applyColorVisionPalette(state.colorVision);
  applyUiScale(state.uiScale);
}

function notify(): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // A listener that throws must not stop the others, and must not stop
      // the state from being applied.
    }
  }
}

/** Set the motion preference and apply it. */
export function setMotionPreference(motion: MotionPreference): void {
  ensureLoaded();
  if (!isMotionPreference(motion)) return;
  if (state.motion === motion) return;
  state = { ...state, motion };
  persist();
  applyState();
  notify();
}

/** Set the colour-vision mode and remap the palette. */
export function setColorVisionMode(mode: ColorVisionMode): void {
  ensureLoaded();
  if (!isColorVisionMode(mode)) return;
  if (state.colorVision === mode) return;
  state = { ...state, colorVision: mode };
  persist();
  applyState();
  notify();
}

/** Set the UI scale and apply it to the HUD. */
export function setUiScale(scale: number): void {
  ensureLoaded();
  const clamped = clampUiScale(scale);
  if (state.uiScale === clamped) return;
  state = { ...state, uiScale: clamped };
  persist();
  applyState();
  notify();
}

/** Turn captions on or off. */
export function setCaptionsEnabled(enabled: boolean): void {
  ensureLoaded();
  const value = !!enabled;
  if (state.captions === value) return;
  state = { ...state, captions: value };
  persist();
  notify();
}

/**
 * Apply a partial state in one go.
 *
 * Used by the settings panel's "restore defaults" path, where four values
 * change at once and the effects should land together.
 */
export function applyAccessibilityState(next: Partial<AccessibilityState>): void {
  ensureLoaded();
  const merged: AccessibilityState = {
    motion: isMotionPreference(next.motion) ? next.motion : state.motion,
    colorVision: isColorVisionMode(next.colorVision) ? next.colorVision : state.colorVision,
    uiScale: typeof next.uiScale === 'number' ? clampUiScale(next.uiScale) : state.uiScale,
    captions: typeof next.captions === 'boolean' ? next.captions : state.captions,
  };
  const changed =
    merged.motion !== state.motion ||
    merged.colorVision !== state.colorVision ||
    merged.uiScale !== state.uiScale ||
    merged.captions !== state.captions;
  state = merged;
  persist();
  if (!changed) return;
  applyState();
  notify();
}

/** Restore every accessibility preference to its factory value. */
export function resetAccessibilityState(): void {
  ensureLoaded();
  state = { ...DEFAULT_ACCESSIBILITY_STATE };
  persist();
  applyState();
  notify();
}

/**
 * Subscribe to accessibility changes.
 *
 * Returns the unsubscribe function, because a subscription that cannot be
 * cancelled is a leak, and the feel layer is rebuilt on every phase reload.
 */
export function onAccessibilityChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Forget the cached persisted state.
 *
 * For tests, and for a "the player changed the OS setting while the game was
 * closed" case: the next read re-reads storage. The OS media query is
 * re-read too, because it is a cache of the same kind — a stale answer about
 * what the operating system wants would be just as wrong as a stale answer
 * about what the player wants.
 */
export function invalidateAccessibilityCache(): void {
  loaded = false;
  state = { ...DEFAULT_ACCESSIBILITY_STATE };
  systemReducedMotion = null;
  mediaQueryList = null;
}
