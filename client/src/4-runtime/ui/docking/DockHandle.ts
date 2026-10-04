import { DockManager } from './DockManager';

type DockHandleTarget = 'left' | 'right' | 'bottom';

interface DockHandleOptions {
  target: DockHandleTarget;
  className: string;
  manager: DockManager;
}

export class DockHandle {
  private readonly element: HTMLDivElement;
  private readonly target: DockHandleTarget;
  private readonly manager: DockManager;

  constructor(options: DockHandleOptions) {
    this.target = options.target;
    this.manager = options.manager;
    this.element = document.createElement('div');
    this.element.className = options.className;
    this.element.setAttribute('role', 'separator');
    this.element.setAttribute('aria-orientation', this.target === 'bottom' ? 'horizontal' : 'vertical');
    // A focusable separator is a SLIDER, and a slider without a value is
    // worse than no role at all: it announces itself as adjustable and then
    // nothing happens when the arrow keys are pressed.
    //
    // The three attributes below are what turn the declared role into a
    // promise the handle keeps. Without `tabindex` the handle is not in the
    // tab order at all, so "separator" was a label on a control no keyboard
    // user could ever reach — the dock could only be resized with a pointer.
    this.element.tabIndex = 0;
    this.element.setAttribute('aria-label', `Resize ${options.target} panel`);
    this.element.addEventListener('pointerdown', this.onPointerDown);
    this.element.addEventListener('keydown', this.onKeyDown);
  }

  getElement(): HTMLElement {
    return this.element;
  }

  destroy(): void {
    this.element.removeEventListener('pointerdown', this.onPointerDown);
    this.element.removeEventListener('keydown', this.onKeyDown);
    this.element.remove();
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    this.element.setPointerCapture(event.pointerId);
    this.manager.beginResize(this.target, event);
  };

  /**
   * Arrow keys nudge the dock edge.
   *
   * Delegates to `DockManager.nudge` rather than opening a resize session:
   * `beginResize` starts a drag that only ends on a `pointerup` with a matching
   * `pointerId`, which a synthetic event cannot produce — the drag class and
   * the body cursor would stay latched and the next real drag would be dead.
   *
   * 16px is a deliberate step: large enough to cross a layout in a couple of
   * presses, small enough to land a split where you want it. Shift moves eight
   * at a time for fine adjustment.
   */
  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const step = event.shiftKey ? 4 : 16;
    const grow = this.target === 'bottom' ? 'ArrowUp' : 'ArrowLeft';
    const shrink = this.target === 'bottom' ? 'ArrowDown' : 'ArrowRight';

    let direction = 0;
    if (event.key === grow) direction = -1;
    else if (event.key === shrink) direction = 1;
    if (direction === 0) return;

    event.preventDefault();
    event.stopPropagation();

    const width = this.manager.nudge(this.target, direction * step);
    // A focusable separator is a slider, and a slider reports its value. The
    // attribute is written here because the handle is the only element that
    // knows it just changed.
    this.element.setAttribute('aria-valuenow', String(Math.round(width)));
  };
}
