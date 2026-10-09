import { OGUI, OGUI_MOTION, OGUI_RADIUS } from '@engine/2-systems/render/ui/OGUITheme';

/**
 * Adds a close affordance to an existing overlay and returns its disposer.
 *
 * The button used to be a bare "✕" glyph in a circle: a font-dependent
 * character as its only label, a 30px hit area on the control that is the sole
 * way out of the panel, and no accessible name for it. It is now a labelled
 * text button on the OGUI palette, sized to be a comfortable target, and
 * announced as what it does.
 *
 * Escape and a click on the backdrop both close the panel, as before.
 *
 * `handleClose`, when given, OWNS the close: it runs instead of the default
 * `display = 'none'` and must hide the panel itself. Passing it is not
 * optional polish for a panel with teardown beyond hiding — EditorMenu owes
 * its caller an input-context restore, and Escape, the backdrop and this
 * button are three of its close paths. A callback that only hid the panel
 * would leave the cursor captured behind a panel nobody can see.
 */
export function createClosablePanel(rootElement: HTMLElement, handleClose?: () => void): () => void {
  if (!rootElement.style.position || rootElement.style.position === 'static') {
    rootElement.style.position = 'relative';
  }

  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.textContent = 'Close';
  // The visible label says "Close"; this says what it is and does, for a
  // screen reader that never sees the visible text as anything but two words.
  closeButton.setAttribute('aria-label', 'Close panel');
  closeButton.style.cssText = `
    position:absolute;
    top:10px;
    right:10px;
    /* 30px was below the comfortable minimum for a pointer target, and this
       button is the only way out of the panel it belongs to. */
    min-width:64px;
    height:30px;
    padding:0 12px;
    border:1px solid ${OGUI.border};
    background:${OGUI.bgSunken};
    color:${OGUI.textSec};
    font-family:${OGUI.font};
    font-size:10px;
    letter-spacing:2px;
    text-transform:uppercase;
    border-radius:${OGUI_RADIUS.sm};
    cursor:pointer;
    z-index:10001;
    transition:color ${OGUI_MOTION.fast} ${OGUI_MOTION.ease}, border-color ${OGUI_MOTION.fast} ${OGUI_MOTION.ease};
  `;

  const hide = (): void => {
    if (handleClose) {
      handleClose();
      return;
    }
    rootElement.style.display = 'none';
  };

  const closeButtonClickHandler = (): void => {
    hide();
  };

  const overlayClickHandler = (event: MouseEvent): void => {
    // Clicking the backdrop closes the panel. Only a click that lands on the
    // backdrop ITSELF counts — a click that started on a row inside the panel
    // and was released outside it must not close the panel the user was
    // interacting with. `mousedown` on the root is the closest thing to that
    // and is what this used to use.
    if (event.target === rootElement) {
      event.preventDefault();
      hide();
    }
  };

  const escHandler = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      hide();
    }
  };

  closeButton.addEventListener('click', closeButtonClickHandler);
  rootElement.addEventListener('mousedown', overlayClickHandler);
  window.addEventListener('keydown', escHandler, true);
  rootElement.appendChild(closeButton);

  const dispose = (): void => {
    closeButton.removeEventListener('click', closeButtonClickHandler);
    rootElement.removeEventListener('mousedown', overlayClickHandler);
    window.removeEventListener('keydown', escHandler, true);
    if (closeButton.parentElement) {
      closeButton.parentElement.removeChild(closeButton);
    }
  };

  return dispose;
}
