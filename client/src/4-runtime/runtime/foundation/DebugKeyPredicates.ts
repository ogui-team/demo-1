/**
 * DebugKeyPredicates — the keyboard split between engine debug bindings and
 * gameplay keys.
 *
 * WHY THIS MODULE EXISTS
 * ----------------------
 * Plain `T` used to be owned twice: the frontier skill tree (`SkillPanel`)
 * opened on it, and the engine bootstrapper's debug torch toggled on it. One
 * press fired both — the skill tree opened AND the player's torch flipped —
 * with no error, no log line that connected them, and a code comment in the
 * skill panel asserting "T is free on the frontier keymap". Two writers of
 * one key is the duplicate-mapping-ownership shape with a key where the
 * mapping should be.
 *
 * The split: plain `T` is the SKILL TREE (a player feature, so its key lives
 * in the binding store and is the player's to move), Shift+T is the TORCH (a
 * debug binding, which stays a literal — a player who unbound the debug torch
 * would have no way back). These predicates are the one definition of the
 * debug half, in a leaf module without runtime imports, because
 * `EngineBootstrapper` cannot be collected by a test (it pulls the whole
 * engine at module scope — see `systemRegistration.test.ts`) and a rule that
 * cannot be tested is a rule that drifts. The player half delegates to
 * `KeybindingStore` below, so this module never becomes a second owner of it.
 */

import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';

/**
 * True when a keydown carries no modifier chord.
 *
 * Shared by the engine's debug key bindings (graphics pipeline, torch) so
 * "plain key" has ONE definition. Two inline copies of this had already
 * drifted: the torch's excluded Shift while the pipeline's included it.
 */
export function isUnmodifiedKey(event: KeyboardEvent): boolean {
  return !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey;
}

/**
 * True for the torch toggle: Shift+T.
 *
 * Shift (not Ctrl/Alt) because those two already carry editor and browser
 * chords on the platforms this runs on, and the torch is the debug binding
 * that lost the coin flip — it moves to the chord, not to a new bare key
 * that would collide with the next feature to claim one.
 */
export function isTorchToggleKey(event: KeyboardEvent): boolean {
  return event.key.toLowerCase() === 't' && event.shiftKey && !event.ctrlKey && !event.metaKey;
}

/**
 * True for the skill-tree key: the player's `skill_tree` binding, no modifier.
 *
 * DELEGATED, not re-derived. The registry owns the mapping (default plain T)
 * and the settings panel is its editor, so this predicate reads it — a
 * literal here would be a second owner, which is the original bug one level
 * out: the settings row and the touch bar's SKILL button followed the
 * binding, this kept answering plain T, and a rebind moved the button while
 * the handler stayed behind.
 *
 * The modifier exactness that keeps the torch out comes from the store's own
 * matcher: the default `KeyT` combo requires no modifiers, so Shift+T cannot
 * match it and the torch keeps its key.
 */
export function isSkillTreeKey(event: KeyboardEvent): boolean {
  return isActionBindingActive(event, 'skill_tree');
}

/**
 * True for the character-sheet key: the player's `character` binding, no
 * modifier. Same delegation as `isSkillTreeKey` — the store owns the mapping
 * (default plain C) and this predicate only reads it, so a rebind moves the
 * handler with the settings row.
 */
export function isCharacterSheetKey(event: KeyboardEvent): boolean {
  return isActionBindingActive(event, 'character');
}
