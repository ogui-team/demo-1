/**
 * The crash dialog and the player-facing error panel.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * "The client could not finish starting" and "something went wrong mid-match"
 * are the SAME moment seen from two sides: a thing failed, the player has to be
 * told in the same words, with the same buttons, in the same visual language.
 * The boot-failure modal used to live inside `bootloader.ts` as a private
 * function, which meant the runtime had no panel at all and the boot had no
 * reusable half. This file is the single owner of the crash-dialog language:
 * `createCrashDialog` builds the dialog, and BOTH callers — the boot-failure
 * modal and the runtime error panel — build on it. A second dialog would be a
 * second owner of the same visual contract, which is where the next drift
 * starts.
 *
 * THE PANEL REACHES THE DOM, OR IT DOES NOT EXIST
 * ------------------------------------------------
 * A panel that is constructed but never shown is a dead feature, and a factory
 * that returns an object proves nothing about it. `createErrorPanel` builds the
 * element but does NOT attach it: `show()` appends the root to `document.body`
 * and `hide()` removes it. The guard for this is the test that drives the real
 * crash path and asserts the panel is IN the document — not that a factory
 * returned a handle.
 *
 * THE OVERLAY IS FIXED, NOT ABSOLUTE
 * ----------------------------------
 * The panel is `position: fixed` with `left/right: 0` and flex centring. The
 * `left: 50%` + `translateX(-50%)` recipe centres an element against its
 * CONTAINING BLOCK, so an overlay that is re-parented lands somewhere else
 * depending on who re-parented it. A crash panel is shown over the game and
 * over the boot screen — two different parents — so it must not use it.
 */

import { OGUI, OGUI_SPACE, OGUI_MOTION, OGUI_RADIUS } from '@engine/2-systems/render/ui/OGUITheme';

/** A button in a crash dialog. */
export interface CrashDialogAction {
  /** The visible label. */
  label: string;
  /** The label shown while the action is running. Defaults to `label`. */
  busyLabel?: string;
  /** The action. A rejected promise re-enables the button. */
  onSelect: () => void | Promise<void>;
  /** The primary action gets the brighter border. */
  primary?: boolean;
}

export interface CrashDialogOptions {
  /** The short headline, uppercased by the dialog. */
  title: string;
  /** One sentence, in the player's language. */
  headline: string;
  /** The technical detail (an error message). Optional. */
  detail?: string;
  /** A short line under the detail — what the recovery managed to do. */
  note?: string;
  /** The buttons, in reading order. */
  actions?: CrashDialogAction[];
  /** The id of the root element, so a caller and a test can find it. */
  id?: string;
}

export interface CrashDialog {
  /** The dialog column. Not attached to the document. */
  readonly element: HTMLElement;
  /** Remove the listeners this dialog owns. */
  dispose(): void;
}

function applyButtonStyle(button: HTMLButtonElement, primary: boolean): void {
  Object.assign(button.style, {
    marginTop: '6px',
    padding: `${OGUI_SPACE.xs} ${OGUI_SPACE.lg}`,
    background: OGUI.bgSunken,
    border: `1px solid ${primary ? OGUI.borderSel : OGUI.borderDim}`,
    borderRadius: OGUI_RADIUS.sm,
    color: primary ? OGUI.textPri : OGUI.textSec,
    fontFamily: OGUI.font,
    fontSize: '11px',
    letterSpacing: '2px',
    textTransform: 'uppercase',
    cursor: 'pointer',
    transition: `background ${OGUI_MOTION.fast} ${OGUI_MOTION.ease}`,
  });
}

/**
 * Build the shared crash dialog: a title, a sentence, an optional technical
 * detail and a row of buttons.
 *
 * The error detail is assigned as TEXT, never as markup. A boot failure
 * carrying an angle bracket in its message — a missing import path, a
 * malformed URL — used to be rendered through `innerHTML` at exactly the
 * moment the user needs to read it.
 */
export function createCrashDialog(options: CrashDialogOptions): CrashDialog {
  const column = document.createElement('div');
  if (options.id) {
    column.id = options.id;
  }
  Object.assign(column.style, {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: '14px',
    maxWidth: '520px',
    padding: '24px',
    textAlign: 'center',
  });

  const title = document.createElement('h1');
  title.textContent = options.title;
  Object.assign(title.style, {
    fontSize: '16px',
    fontWeight: 'bold',
    margin: '0',
    letterSpacing: '3px',
    color: OGUI.deathText,
    textTransform: 'uppercase',
  });

  const headline = document.createElement('p');
  headline.textContent = options.headline;
  Object.assign(headline.style, {
    margin: '0',
    color: OGUI.textPri,
    fontSize: '12px',
    lineHeight: '1.6',
  });

  column.appendChild(title);
  column.appendChild(headline);

  if (options.detail) {
    const detail = document.createElement('p');
    detail.textContent = options.detail;
    Object.assign(detail.style, {
      margin: '0',
      color: OGUI.textSec,
      fontSize: '11px',
      lineHeight: '1.6',
      wordBreak: 'break-word',
      maxWidth: '460px',
    });
    column.appendChild(detail);
  }

  if (options.note) {
    const note = document.createElement('p');
    note.textContent = options.note;
    Object.assign(note.style, {
      margin: '0',
      color: OGUI.textDim,
      fontSize: '10px',
      lineHeight: '1.6',
      letterSpacing: '1px',
      textTransform: 'uppercase',
    });
    column.appendChild(note);
  }

  const disposers: Array<() => void> = [];

  if (options.actions && options.actions.length > 0) {
    const row = document.createElement('div');
    Object.assign(row.style, {
      display: 'flex',
      gap: OGUI_SPACE.md,
      flexWrap: 'wrap',
      justifyContent: 'center',
    });

    for (const action of options.actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = action.label;
      button.setAttribute('aria-label', action.label);
      applyButtonStyle(button, action.primary === true);

      const onClick = async (): Promise<void> => {
        // Disabled for the duration so a double click cannot start two
        // recoveries, and the label says which one is running.
        button.disabled = true;
        button.textContent = action.busyLabel ?? action.label;
        try {
          await action.onSelect();
        } catch (error) {
          console.error('[ErrorPanel] Action failed:', error);
          button.disabled = false;
          button.textContent = action.label;
        }
      };

      // The handler is kept in a binding so the disposer removes THIS
      // listener. An inline arrow would have removed nothing, and the panel
      // would keep the click alive after it was torn down.
      const clickHandler = (): void => {
        void onClick();
      };
      button.addEventListener('click', clickHandler);
      disposers.push(() => button.removeEventListener('click', clickHandler));
      row.appendChild(button);
    }

    column.appendChild(row);
  }

  return {
    element: column,
    dispose(): void {
      for (const dispose of disposers) dispose();
    },
  };
}

export interface ErrorPanelOptions {
  /** Re-attempt whatever failed. */
  onRetry: () => void | Promise<void>;
  /** Take the player back to the main menu. */
  onReturnToMenu: () => void | Promise<void>;
  /** The title. Defaults to the player-facing crash title. */
  title?: string;
  /** The sentence under the title. */
  headline?: string;
}

export interface ErrorPanel {
  /** The overlay root. It is NOT attached to the document until `show()`. */
  readonly element: HTMLElement;
  /** Attach the panel to the document and make it visible. */
  show(detail?: string, note?: string): void;
  /** Detach the panel from the document. */
  hide(): void;
  /** True while the panel is attached and visible. */
  isVisible(): boolean;
  /** Remove the panel and its listeners. */
  destroy(): void;
}

/** The id the crash panel carries in the document. */
export const ERROR_PANEL_ID = 'error-panel';

/**
 * The runtime crash panel: "Something went wrong", with *Retry* and *Return
 * to menu*.
 *
 * `show()` is the only thing that attaches the panel to the document, so a
 * caller that builds a panel and forgets to show it has produced nothing a
 * player can see — and the test that drives a real crash asserts the element
 * is IN the document, not that this factory returned a handle.
 */
export function createErrorPanel(options: ErrorPanelOptions): ErrorPanel {
  const root = document.createElement('div');
  root.id = ERROR_PANEL_ID;
  Object.assign(root.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    right: '0',
    bottom: '0',
    display: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    background: OGUI.bgOverlay,
    zIndex: '12000',
    fontFamily: OGUI.font,
    color: OGUI.textPri,
  });

  let dialog: CrashDialog | null = null;
  let attached = false;

  const buildDialog = (detail?: string, note?: string): CrashDialog => {
    dialog?.dispose();
    dialog = createCrashDialog({
      id: 'error-panel-dialog',
      title: options.title ?? 'Something went wrong',
      headline: options.headline ?? 'The game hit an error it could not recover from.',
      detail,
      note,
      actions: [
        {
          label: 'Retry',
          busyLabel: 'Retrying',
          primary: true,
          onSelect: options.onRetry,
        },
        {
          label: 'Return to menu',
          onSelect: options.onReturnToMenu,
        },
      ],
    });
    return dialog;
  };

  return {
    element: root,

    show(detail?: string, note?: string): void {
      const built = buildDialog(detail, note);
      root.textContent = '';
      root.appendChild(built.element);
      root.style.display = 'flex';
      if (!attached && typeof document !== 'undefined' && document.body) {
        document.body.appendChild(root);
        attached = true;
      }
    },

    hide(): void {
      root.style.display = 'none';
      if (attached && root.parentElement) {
        root.parentElement.removeChild(root);
      }
      attached = false;
    },

    isVisible(): boolean {
      return attached && root.style.display !== 'none';
    },

    destroy(): void {
      dialog?.dispose();
      dialog = null;
      if (attached && root.parentElement) {
        root.parentElement.removeChild(root);
      }
      attached = false;
    },
  };
}
