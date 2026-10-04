// File: client/src/4-runtime/ui/MainMenuInfoPanel.ts
//
// THE MAIN MENU'S REFERENCE PANEL
// ------------------------------
// A side panel listing every fly-through hotkey, the URL parameters that shape a
// run, and the keys the engine owns.
//
// WHY IT IS BUILT FROM THE KEYMAP TABLE AND NOT WRITTEN OUT
// ---------------------------------------------------------
// Because there are now two surfaces showing bindings — this and the in-flight
// HUD footer — and a hand-written copy of each is a copy that drifts. Two keys were
// changed once already (`M` for the free camera, `P` off shot navigation) and both
// listings went stale with no test failing. The panel renders
// `FlythroughKeymap`; adding a binding adds it here for free.
//
// WHY THE ENGINE'S KEYS ARE LISTED HERE
// -------------------------------------
// The user cannot act on them while the demo is running, so listing them would be
// noise — except that the next binding someone picks has to avoid them, and the
// failure is silent. `preventDefault()` stops the browser acting on a key; it does
// not stop another JavaScript listener receiving the same event, which is why an
// overlapping binding opens a menu on top of the demo instead of erroring.
//
// So the panel says two things at once: what you can press, and what is already
// taken.

import { OGUI, OGUI_RADIUS, OGUI_SPACE } from '@engine/2-systems/render/ui/OGUITheme';
import { ALL_KEYMAP_GROUPS } from '@engine/2-systems/render/cinematic/FlythroughKeymap';

/** Build the panel. The caller owns it; `dispose()` is not needed for a detached tree. */
export function buildInfoPanel(): HTMLElement {
  const panel = document.createElement('div');
  Object.assign(panel.style, {
    width: 'min(560px, 46vw)',
    padding: `${OGUI_SPACE.lg} ${OGUI_SPACE.lg}`,
    boxSizing: 'border-box',
    background: 'rgba(10, 16, 28, 0.92)',
    border: `1px solid ${OGUI.borderDim}`,
    borderRadius: OGUI_RADIUS.md,
    fontFamily: OGUI.font,
    color: OGUI.textPri,
    overflowY: 'auto',
    maxHeight: 'calc(100vh - 140px)',
  });

  const title = document.createElement('div');
  title.textContent = 'CONTROLS';
  Object.assign(title.style, {
    fontSize: '13px',
    letterSpacing: '5px',
    color: OGUI.textHead,
    marginBottom: OGUI_SPACE.md,
  });
  panel.appendChild(title);

  for (const group of ALL_KEYMAP_GROUPS) {
    const heading = document.createElement('div');
    heading.textContent = group.heading;
    Object.assign(heading.style, {
      fontSize: '10px',
      letterSpacing: '3px',
      marginTop: OGUI_SPACE.md,
      marginBottom: OGUI_SPACE.xs,
      color: group.engineOwned === true ? OGUI.textDim : OGUI.textVer,
    });
    panel.appendChild(heading);

    for (const binding of group.bindings) {
      const row = document.createElement('div');
      Object.assign(row.style, {
        display: 'flex',
        gap: OGUI_SPACE.md,
        fontSize: '11px',
        lineHeight: '1.7',
      });

      const key = document.createElement('div');
      key.textContent = binding.keys;
      Object.assign(key.style, {
        flex: '0 0 96px',
        color: OGUI.textWhite,
        whiteSpace: 'nowrap',
      });

      const action = document.createElement('div');
      action.textContent = binding.action;
      Object.assign(action.style, {
        flex: '1 1 auto',
        color: group.engineOwned === true ? OGUI.textDim : OGUI.textSec,
      });

      row.append(key, action);
      panel.appendChild(row);
    }
  }

  const note = document.createElement('div');
  note.textContent =
    'Keys shown as read-only belong to the engine. A fly-through binding that overlaps one of them ' +
    'opens that feature instead of running, because a key event reaches every listener — so check ' +
    'this list before adding a new binding.';
  Object.assign(note.style, {
    marginTop: OGUI_SPACE.lg,
    fontSize: '10px',
    lineHeight: '1.6',
    color: OGUI.textDim,
    borderTop: `1px solid ${OGUI.borderDim}`,
    paddingTop: OGUI_SPACE.md,
  });
  panel.appendChild(note);

  return panel;
}