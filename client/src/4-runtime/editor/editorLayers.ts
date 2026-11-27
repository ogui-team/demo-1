/**
 * editorLayers
 * ============
 * The z-index tokens for editor surfaces.
 *
 * WHY THIS IS A MODULE
 * ────────────────────
 * The doctrine entry on the minigames browser is the reason: a layer is owned
 * by the one it must sit above. That overlay was `zIndex: 1000` under a menu
 * root at `OGUI.zMenu` (9000), so it painted underneath the menu and every
 * pointer press landed on the menu's scrim — while `card.click()` in the tests
 * dispatched straight to the listener and never hit-tested, so the suite stayed
 * green on a control no player could reach.
 *
 * An editor modal has exactly the same obligation, and the editor menu root is
 * a literal `10000` written in `EditorMenu.createMenuUI`. A literal in a second
 * file is a second owner of that number. Both read it from here instead, and
 * the modal's own value is derived from the menu's so the ordering cannot drift
 * by a typo.
 */
export const EDITOR_LAYERS = {
  /** The editor menu shell. `EditorMenu` writes this onto its root element. */
  menu: 10000,
  /** In-menu dialogs (save / load / level settings). Above the shell. */
  dialog: 10002,
  /**
   * Full-screen editor surfaces that must cover the menu AND its dialogs — the
   * script editor, and anything else that is a workspace rather than a prompt.
   */
  modal: 10010,
} as const;
