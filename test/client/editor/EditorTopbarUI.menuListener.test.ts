// @vitest-environment happy-dom
//
// The topbar menu outside-click listener lifecycle, driven through the REAL
// EditorTopbarUI in a DOM.
//
// The bug this guards: `tbMenuButton` registered a permanent capture-phase
// `window` mousedown listener per menu (6 per topbar build) that nothing ever
// removed — `destroy()` only removes the root, and these closures pinned each
// detached host/menu tree on `window` for the page's lifetime. The listener
// now exists only while its menu is open: the toggle adds it on open and
// every close path (toggle, item click, outside click) removes it.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorTopbarUI } from '../../../client/src/4-runtime/editor/EditorTopbarUI';

function findMenuButton(label: string): HTMLButtonElement {
  const btn = [...document.querySelectorAll('button')].find((b) => b.textContent === label);
  if (!btn) throw new Error(`topbar menu button "${label}" not found`);
  return btn;
}

function menuOf(button: HTMLButtonElement): HTMLElement {
  const host = button.parentElement;
  const menu = host?.querySelector<HTMLElement>('[data-pointer-barrier="true"]');
  if (!menu) throw new Error('menu element not found next to button');
  return menu;
}

describe('EditorTopbarUI menu outside-click listener', () => {
  let topbar: EditorTopbarUI;

  beforeEach(() => {
    topbar = new EditorTopbarUI({});
    document.body.appendChild(topbar.getElement());
  });

  afterEach(() => {
    topbar.destroy();
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('adds the outside-click listener only when a menu opens', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const file = findMenuButton('File');
    file.click();
    const menu = menuOf(file);
    expect(menu.style.display).toBe('block');
    expect(addSpy.mock.calls.some(([type]) => type === 'mousedown')).toBe(true);
  });

  it('closes on an outside mousedown and removes its own listener', () => {
    const file = findMenuButton('File');
    const menu = menuOf(file);
    file.click();
    expect(menu.style.display).toBe('block');

    const removeSpy = vi.spyOn(window, 'removeEventListener');
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(menu.style.display).toBe('none');
    expect(removeSpy.mock.calls.some(([type]) => type === 'mousedown')).toBe(true);

    // Reopening re-arms the listener (the toggle adds it again).
    file.click();
    expect(menu.style.display).toBe('block');
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(menu.style.display).toBe('none');
  });

  it('removes the listener when a menu item is clicked', () => {
    const file = findMenuButton('File');
    file.click();
    const menu = menuOf(file);
    const item = [...menu.querySelectorAll('button')].find((b) => b.textContent === 'New World');
    if (!item) throw new Error('New World item not found');

    const removeSpy = vi.spyOn(window, 'removeEventListener');
    item.click();
    expect(menu.style.display).toBe('none');
    expect(removeSpy.mock.calls.some(([type]) => type === 'mousedown')).toBe(true);
  });
});
