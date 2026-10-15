// File: client/src/2-systems/render/cinematic/FlythroughControlBar.ts
//
// THE BUTTON BAR, RENDERED
// ------------------------
// `FlythroughControls.ts` shipped the action table alone: every action the fly
// camera can take, as data, with the note that "the overlay renders buttons
// from them, and the camera system dispatches them". Neither half existed, so
// the table was an orphan and the tech demo stayed keyboard-only — on a tablet
// there was nothing to press, and a desktop user who never learned the key map
// had nothing to click. `FlythroughLightingControls.test.ts` (shipped with the
// table) specified the contract this implements: the bar lives INSIDE the
// overlay, buttons carry `data-flythrough-control`, held axes release on a
// WINDOW pointerup, and the HUD toggle hides the readings but never the bar.
//
// ONE ROUTE, NOT A SECOND IMPLEMENTATION
// --------------------------------------
// A press here is dispatched as the SAME `FlythroughControlAction` the key
// handler's switch consumes, and the camera system routes both through one
// `pressControl` — so a button can never drift from its key. Nothing in this
// file contains engine logic.
//
// HELD BUTTONS
// ------------
// The free-camera pad's axes are HELD, not tapped: a one-shot tap would move
// the camera a fixed step and stop, which reads as a stutter rather than as
// flying. Press sets the axis through the handler, and ONE window-level
// pointerup releases every held axis — a finger that slides off the pad, or a
// blur, or a second finger, all release, because a held axis with no way to
// clear it is a camera that flies into the ground forever.

import {
  FLYTHROUGH_CONTROLS,
  FLYTHROUGH_FREE_CAMERA_CONTROLS,
  isSeparator,
  type FlythroughControlAction,
  type FlythroughControlEntry,
  type FlythroughControlReadout,
} from './FlythroughControls';

/** How the bar reports a press, and its release. */
export type FlythroughControlPhase = 'press' | 'release';

export interface FlythroughControlBarHandlers {
  /** A press or release of one action. Held axes fire both phases. */
  readonly onAction: (action: FlythroughControlAction, phase: FlythroughControlPhase) => void;
}

export class FlythroughControlBar {
  private readonly barRow: HTMLDivElement;
  private readonly padRow: HTMLDivElement;

  /** Buttons whose label or toggle styling reads from the live state. */
  private readonly readoutRefreshers = new Map<string, () => void>();
  /** Axes currently held, so the window pointerup can clear them all. */
  private readonly heldActions: FlythroughControlAction[] = [];

  private lastReadout: FlythroughControlReadout | null = null;

  constructor(
    parent: HTMLElement,
    private readonly handlers: FlythroughControlBarHandlers,
  ) {
    this.barRow = document.createElement('div');
    this.barRow.setAttribute('data-flythrough-control-bar', '');
    Object.assign(this.barRow.style, {
      display: 'flex',
      flexWrap: 'wrap',
      justifyContent: 'center',
      alignItems: 'center',
      gap: '6px',
      padding: '6px 0 0',
    });

    this.padRow = document.createElement('div');
    this.padRow.setAttribute('data-flythrough-free-pad', '');
    Object.assign(this.padRow.style, {
      display: 'none',
      gridTemplateColumns: 'repeat(4, 56px)',
      justifyContent: 'center',
      gap: '6px',
      padding: '8px 0 0',
    });

    this.buildRow(this.barRow, FLYTHROUGH_CONTROLS as readonly FlythroughControlEntry[], false);
    this.buildRow(this.padRow, FLYTHROUGH_FREE_CAMERA_CONTROLS as readonly FlythroughControlEntry[], true);

    parent.append(this.barRow, this.padRow);

    // ONE window listener releases every held axis. A per-button release fails
    // the case this exists for: the finger that slides off the pad while held.
    window.addEventListener('pointerup', this.releaseHeld);
    window.addEventListener('pointercancel', this.releaseHeld);
    // Alt-tabbing with an axis held must not leave the camera flying.
    window.addEventListener('blur', this.releaseHeld);
  }

  private buildRow(row: HTMLDivElement, entries: readonly FlythroughControlEntry[], isPad: boolean): void {
    for (const entry of entries) {
      if (isSeparator(entry)) {
        const separator = document.createElement('div');
        Object.assign(separator.style, {
          width: '1px',
          height: '20px',
          margin: '0 4px',
          background: 'rgba(255,255,255,0.12)',
        });
        row.appendChild(separator);
        continue;
      }

      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('data-flythrough-control', entry.id);
      button.textContent = entry.label;
      button.title = entry.hint;
      button.setAttribute('aria-label', entry.hint);
      this.applyButtonStyle(button, isPad);

      // `pointerdown` with a plain-Event fallback: the tests (and older
      // webviews) dispatch `new Event('pointerdown')`, which has no pointerId
      // and no preventDefault guard — so the handler reads neither.
      const press = (): void => {
        if (entry.action.kind === 'freeMove' && entry.action.held) {
          this.heldActions.push(entry.action);
        }
        this.handlers.onAction(entry.action, 'press');
      };
      button.addEventListener('pointerdown', press as EventListener);

      row.appendChild(button);
      if (entry.labelFor || entry.toggleFor) {
        this.readoutRefreshers.set(entry.id, () => {
          const readout = this.lastReadout;
          if (!readout) return;
          if (entry.labelFor) button.textContent = entry.labelFor(readout);
          const on = entry.toggleFor ? entry.toggleFor(readout) : false;
          button.dataset.active = on ? 'true' : 'false';
          this.applyToggleStyling(button, on, isPad);
        });
      }
    }
  }

  private applyButtonStyle(button: HTMLButtonElement, isPad: boolean): void {
    Object.assign(button.style, {
      minWidth: isPad ? '56px' : '38px',
      minHeight: isPad ? '44px' : '30px',
      padding: isPad ? '10px 6px' : '5px 8px',
      borderRadius: '8px',
      border: `1px solid ${isPad ? 'rgba(0,255,0,0.5)' : 'rgba(255,255,255,0.14)'}`,
      background: isPad ? 'rgba(10, 16, 10, 0.72)' : 'rgba(8, 14, 26, 0.72)',
      color: isPad ? '#7dff9a' : '#d6e2ff',
      font: `700 ${isPad ? 11 : 9}px/1 ui-monospace, monospace`,
      letterSpacing: '1px',
      cursor: 'pointer',
      // The bar is chrome, not game input: a click must never reach the canvas.
      pointerEvents: 'auto',
      // A held pad axis must not become a scroll or a long-press menu.
      touchAction: 'none',
    });
  }

  private applyToggleStyling(button: HTMLButtonElement, on: boolean, isPad: boolean): void {
    button.style.background = on ? 'rgba(127, 199, 255, 0.25)' : isPad ? 'rgba(10, 16, 10, 0.72)' : 'rgba(8, 14, 26, 0.72)';
    button.style.borderColor = on ? '#ffffff' : isPad ? 'rgba(0,255,0,0.5)' : 'rgba(255,255,255,0.14)';
  }

  /** Release every held axis. Window-level on purpose — see the docblock. */
  private releaseHeld = (): void => {
    if (this.heldActions.length === 0) return;
    for (const action of [...this.heldActions]) {
      this.handlers.onAction(action, 'release');
    }
    this.heldActions.length = 0;
  };

  /** Detach the window listeners. The bar's own nodes go with the overlay. */
  dispose(): void {
    this.releaseHeld();
    window.removeEventListener('pointerup', this.releaseHeld);
    window.removeEventListener('pointercancel', this.releaseHeld);
    window.removeEventListener('blur', this.releaseHeld);
    this.barRow.remove();
    this.padRow.remove();
  }

  /** The free-camera pad only exists while the free camera holds the camera. */
  setPadVisible(visible: boolean): void {
    this.padRow.style.display = visible ? 'grid' : 'none';
  }

  /**
   * Push the live readout: labels (pause shows RESUME once paused) and toggle
   * styling read from it. Called by the camera system at the same throttled
   * cadence as the HUD, so the two never disagree about what frame they show.
   */
  updateReadout(readout: FlythroughControlReadout): void {
    this.lastReadout = readout;
    for (const refresh of this.readoutRefreshers.values()) refresh();
  }
}
