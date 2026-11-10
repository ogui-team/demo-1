/**
 * EditorStudioTheme - Modern Dark Studio Design System
 *
 * Extends the existing `--suite-*` CSS variables (defined by ThemeManager)
 * with editor-specific tokens for surfaces, borders, accents, typography,
 * hover/active states, context menus, foldout headers, numeric inputs,
 * and color pickers.
 *
 * Call `applyStudioTheme()` once at editor bootstrap. It injects a single
 * `<style>` block and adds the `engine-studio-theme` class to `<html>`.
 * Call `destroy()` to remove it.
 */

const STYLE_ID = 'engine-studio-theme-vars';

const STUDIO_VARS = `
/* ─── Surfaces ─── */
--studio-surface: #0f1419;
--studio-surface-elev: #151b22;
--studio-surface-raised: #1b232c;
--studio-surface-input: #13181e;

/* ─── Borders ─── */
--studio-border: rgba(90, 104, 118, 0.45);
--studio-border-focus: rgba(110, 168, 214, 0.6);
--studio-border-hover: rgba(110, 168, 214, 0.35);

/* ─── Text ─── */
--studio-text: #dfe7ee;
--studio-text-muted: #8a97a8;
--studio-text-dim: #637282;

/* ─── Accents ─── */
--studio-accent: #6ea8d6;
--studio-accent-hover: #8dbfe0;
--studio-accent-active: #5d93bd;
--studio-accent-soft: rgba(110, 168, 214, 0.15);

/* ─── Feedback ─── */
--studio-success: #7bb37b;
--studio-warning: #e0c06a;
--studio-error: #e06c6c;
--studio-info: #6ea8d6;

/* ─── Radius ─── */
--studio-radius: 4px;

/* ─── Foldout / collapsible headers ─── */
--studio-foldout-bg: rgba(90, 104, 118, 0.12);
--studio-foldout-hover: rgba(110, 168, 214, 0.1);

/* ─── Numeric input / drag field ─── */
--studio-input-bg: #0d1116;
--studio-input-border: rgba(90, 104, 118, 0.5);
--studio-input-focus-border: var(--studio-accent);

/* ─── Context menu ─── */
--studio-menu-bg: #151b22;
--studio-menu-border: rgba(90, 104, 118, 0.5);
--studio-menu-item-hover: rgba(110, 168, 214, 0.2);

/* ─── Scrollbar (dark) ─── */
--studio-scrollbar-track: rgba(0,0,0,0.2);
--studio-scrollbar-thumb: rgba(110,168,214,0.25);
--studio-scrollbar-thumb-hover: rgba(110,168,214,0.45);

/* ─── Dropdown / select ─── */
--studio-select-bg: var(--studio-input-bg);
--studio-select-border: var(--studio-input-border);
--studio-select-arrow: var(--studio-text-muted);

/* ─── Checkbox / toggle ─── */
--studio-checkbox-size: 16px;
--studio-checkbox-bg: var(--studio-input-bg);
--studio-checkbox-border: var(--studio-input-border);
--studio-checkbox-check: var(--studio-accent);

/* ─── Slider / range ─── */
--studio-slider-track: rgba(90, 104, 118, 0.3);
--studio-slider-thumb: var(--studio-accent);
--studio-slider-thumb-hover: var(--studio-accent-hover);

/* ─── Color picker / swatch ─── */
--studio-swatch-size: 20px;
--studio-swatch-border: var(--studio-border);

/* ─── Notifications / toasts ─── */
--studio-toast-bg: rgba(15, 20, 25, 0.95);
--studio-toast-border: var(--studio-border);
--studio-toast-shadow: 0 8px 32px rgba(0,0,0,0.5);
`;

export function applyStudioTheme(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ID)) return;

  document.documentElement.classList.add('engine-studio-theme');

  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
:root {
  ${STUDIO_VARS}
}

.engine-studio-theme {
  color: var(--studio-text);
  font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
  font-size: 12px;
  line-height: 1.4;
}

/* ─── Base surfaces ─── */
.engine-studio-theme .studio-surface {
  background: var(--studio-surface);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius);
  color: var(--studio-text);
}
.engine-studio-theme .studio-surface-elev {
  background: var(--studio-surface-elev);
}
.engine-studio-theme .studio-surface-raised {
  background: var(--studio-surface-raised);
  box-shadow: 0 4px 12px rgba(0,0,0,0.3);
}

/* ─── Typography ─── */
.engine-studio-theme .studio-label {
  font-size: 10px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--studio-text-muted);
  margin-bottom: 4px;
  user-select: none;
}
.engine-studio-theme .studio-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--studio-text);
  margin-bottom: 8px;
}

/* ─── Buttons ─── */
.engine-studio-theme .studio-btn {
  height: 26px;
  padding: 0 10px;
  border: 1px solid var(--studio-border);
  background: var(--studio-surface-elev);
  color: var(--studio-text);
  font-size: 11px;
  border-radius: var(--studio-radius);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  user-select: none;
}
.engine-studio-theme .studio-btn:hover:not(:disabled) {
  border-color: var(--studio-border-hover);
  background: var(--studio-surface-raised);
}
.engine-studio-theme .studio-btn:active:not(:disabled) {
  background: var(--studio-accent-soft);
}
.engine-studio-theme .studio-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.engine-studio-theme .studio-btn--primary {
  background: var(--studio-accent);
  border-color: var(--studio-accent);
  color: #0b1218;
}
.engine-studio-theme .studio-btn--primary:hover:not(:disabled) {
  background: var(--studio-accent-hover);
}
.engine-studio-theme .studio-btn--danger {
  border-color: rgba(224, 108, 108, 0.5);
  color: var(--studio-error);
}
.engine-studio-theme .studio-btn--danger:hover:not(:disabled) {
  background: rgba(224, 108, 108, 0.15);
  border-color: var(--studio-error);
}

/* ─── Inputs ─── */
.engine-studio-theme .studio-input {
  width: 100%;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--studio-input-border);
  background: var(--studio-input-bg);
  color: var(--studio-text);
  font-size: 11px;
  border-radius: var(--studio-radius);
  box-sizing: border-box;
}
.engine-studio-theme .studio-input:focus {
  outline: 0;
  border-color: var(--studio-input-focus-border);
}

/* ─── Numeric drag field (position/rotation/scale) ─── */
.engine-studio-theme .studio-numfield {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--studio-input-border);
  background: var(--studio-input-bg);
  color: var(--studio-text);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  border-radius: var(--studio-radius);
  cursor: default;
  user-select: none;
}
.engine-studio-theme .studio-numfield:focus-within,
.engine-studio-theme .studio-numfield:hover {
  border-color: var(--studio-input-focus-border);
  background: var(--studio-surface-elev);
}
.engine-studio-theme .studio-numfield__label {
  font-size: 10px;
  color: var(--studio-text-muted);
  white-space: nowrap;
  min-width: 28px;
}
.engine-studio-theme .studio-numfield__value {
  font-family: 'JetBrains Mono', 'Fira Code', monospace;
  font-size: 11px;
  width: 56px;
  text-align: right;
  color: var(--studio-text);
  user-select: text;
}

/* ─── Foldout / collapsible component blocks ─── */
.engine-studio-theme .studio-foldout {
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius);
  margin-bottom: 6px;
  background: var(--studio-surface-elev);
  overflow: hidden;
}
.engine-studio-theme .studio-foldout__header {
  height: 24px;
  padding: 0 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--studio-foldout-bg);
  cursor: pointer;
  user-select: none;
  font-size: 11px;
  font-weight: 600;
  color: var(--studio-text);
}
.engine-studio-theme .studio-foldout__header:hover {
  background: var(--studio-foldout-hover);
}
.engine-studio-theme .studio-foldout__header__arrow {
  font-size: 9px;
  color: var(--studio-text-muted);
  transition: transform 120ms ease;
}
.engine-studio-theme .studio-foldout__header__arrow--open {
  transform: rotate(90deg);
}
.engine-studio-theme .studio-foldout__body {
  padding: 8px 10px;
  font-size: 11px;
}

/* ─── Context menu ─── */
.engine-studio-theme .studio-context-menu {
  position: absolute;
  z-index: 1400;
  min-width: 180px;
  border: 1px solid var(--studio-menu-border);
  background: var(--studio-menu-bg);
  color: var(--studio-text);
  border-radius: var(--studio-radius);
  box-shadow: 0 8px 24px rgba(0,0,0,0.4);
  padding: 4px 0;
  display: none;
}
.engine-studio-theme .studio-context-menu__item {
  width: 100%;
  text-align: left;
  padding: 6px 12px;
  border: 0;
  background: transparent;
  color: var(--studio-text);
  font-size: 11px;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 8px;
}
.engine-studio-theme .studio-context-menu__item:hover {
  background: var(--studio-menu-item-hover);
}
.engine-studio-theme .studio-context-menu__item:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.engine-studio-theme .studio-context-menu__item__kbd {
  font-size: 9px;
  color: var(--studio-text-dim);
  font-family: monospace;
  margin-left: auto;
}

/* ─── Scrollbar ─── */
.engine-studio-theme ::-webkit-scrollbar {
  width: 10px;
  height: 10px;
}
.engine-studio-theme ::-webkit-scrollbar-track {
  background: var(--studio-scrollbar-track);
  border-radius: var(--studio-radius);
}
.engine-studio-theme ::-webkit-scrollbar-thumb {
  background: var(--studio-scrollbar-thumb);
  border-radius: var(--studio-radius);
}
.engine-studio-theme ::-webkit-scrollbar-thumb:hover {
  background: var(--studio-scrollbar-thumb-hover);
}

/* ─── Studio panel scaffold ─── */
.engine-studio-theme .studio-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  background: var(--studio-surface);
  border: 1px solid var(--studio-border);
  border-radius: var(--studio-radius);
}
.engine-studio-theme .studio-panel__header {
  height: 30px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--studio-border);
  background: var(--studio-surface-elev);
  color: var(--studio-text-muted);
  font-size: 10px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  flex: 0 0 auto;
}
.engine-studio-theme .studio-panel__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 10px;
  box-sizing: border-box;
}

/* ─── Tabs ─── */
.engine-studio-theme .studio-tabs {
  display: flex;
  gap: 0;
  border-bottom: 1px solid var(--studio-border);
  flex: 0 0 auto;
}
.engine-studio-theme .studio-tabs__tab {
  height: 28px;
  padding: 0 14px;
  display: flex;
  align-items: center;
  font-size: 11px;
  color: var(--studio-text-muted);
  background: transparent;
  border: 0;
  border-bottom: 2px solid transparent;
  cursor: pointer;
  user-select: none;
}
.engine-studio-theme .studio-tabs__tab:hover {
  color: var(--studio-text);
  background: var(--studio-surface-elev);
}
.engine-studio-theme .studio-tabs__tab--active {
  color: var(--studio-accent);
  border-bottom-color: var(--studio-accent);
  background: var(--studio-surface-elev);
}

/* ─── Empty state ─── */
.engine-studio-theme .studio-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--studio-text-dim);
  font-size: 12px;
  text-align: center;
  padding: 24px;
}

/* ─── Dropdown / select ─── */
.engine-studio-theme .studio-select {
  width: 100%;
  height: 22px;
  padding: 0 24px 0 8px;
  border: 1px solid var(--studio-select-border);
  background: var(--studio-select-bg);
  color: var(--studio-text);
  font-size: 11px;
  border-radius: var(--studio-radius);
  box-sizing: border-box;
  appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='10' viewBox='0 0 10 10'%3E%3Cpath d='M1 4l4 2 4-2' stroke='%236e7d8c' stroke-width='1.2' fill='none'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 6px center;
  background-size: 10px 10px;
  cursor: pointer;
}
.engine-studio-theme .studio-select:focus {
  outline: 0;
  border-color: var(--studio-input-focus-border);
}

/* ─── Checkbox ─── */
.engine-studio-theme .studio-checkbox {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  user-select: none;
  font-size: 11px;
  color: var(--studio-text);
}
.engine-studio-theme .studio-checkbox input {
  position: absolute;
  opacity: 0;
  cursor: pointer;
  height: 0;
  width: 0;
}
.engine-studio-theme .studio-checkbox__box {
  width: var(--studio-checkbox-size);
  height: var(--studio-checkbox-size);
  border: 1px solid var(--studio-checkbox-border);
  background: var(--studio-checkbox-bg);
  border-radius: 3px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.engine-studio-theme .studio-checkbox input:checked + .studio-checkbox__box {
  background: var(--studio-checkbox-check);
  border-color: var(--studio-checkbox-check);
}
.engine-studio-theme .studio-checkbox input:checked + .studio-checkbox__box::after {
  content: '✔';
  color: #0b1218;
  font-size: 10px;
  font-weight: bold;
}

/* ─── Slider / range ─── */
.engine-studio-theme .studio-slider {
  width: 100%;
  height: 6px;
  -webkit-appearance: none;
  background: var(--studio-slider-track);
  border-radius: 3px;
  outline: none;
  margin: 4px 0;
}
.engine-studio-theme .studio-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 14px;
  height: 14px;
  background: var(--studio-slider-thumb);
  border-radius: 50%;
  cursor: pointer;
  border: none;
}
.engine-studio-theme .studio-slider::-webkit-slider-thumb:hover {
  background: var(--studio-slider-thumb-hover);
}
.engine-studio-theme .studio-slider::-moz-range-thumb {
  width: 14px;
  height: 14px;
  background: var(--studio-slider-thumb);
  border-radius: 50%;
  cursor: pointer;
  border: none;
}

/* ─── Color swatch / picker ─── */
.engine-studio-theme .studio-swatch {
  width: var(--studio-swatch-size);
  height: var(--studio-swatch-size);
  border: 1px solid var(--studio-swatch-border);
  border-radius: var(--studio-radius);
  cursor: pointer;
  display: inline-block;
  box-sizing: border-box;
}
.engine-studio-theme .studio-swatch--active {
  border-color: var(--studio-text);
  box-shadow: 0 0 0 2px var(--studio-accent);
}

/* ─── Notifications / toasts ─── */
.engine-studio-theme .studio-toast-container {
  position: fixed;
  top: 60px;
  right: 16px;
  z-index: 1500;
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
}
.engine-studio-theme .studio-toast {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border: 1px solid var(--studio-toast-border);
  background: var(--studio-toast-bg);
  color: var(--studio-text);
  border-radius: var(--studio-radius);
  box-shadow: var(--studio-toast-shadow);
  font-size: 11px;
  min-width: 200px;
  max-width: 400px;
  animation: studioToastSlide 200ms ease-out;
}
@keyframes studioToastSlide {
  from { transform: translateX(100%); opacity: 0; }
  to { transform: translateX(0); opacity: 1; }
}
.engine-studio-theme .studio-toast--success { border-left: 3px solid var(--studio-success); }
.engine-studio-theme .studio-toast--error { border-left: 3px solid var(--studio-error); }
.engine-studio-theme .studio-toast--warning { border-left: 3px solid var(--studio-warning); }
.engine-studio-theme .studio-toast--info { border-left: 3px solid var(--studio-info); }
.engine-studio-theme .studio-toast__icon {
  font-size: 14px;
  flex-shrink: 0;
}
.engine-studio-theme .studio-toast__message {
  flex: 1;
  font-size: 11px;
  line-height: 1.4;
}
.engine-studio-theme .studio-toast__close {
  background: transparent;
  border: 0;
  color: var(--studio-text-dim);
  font-size: 16px;
  cursor: pointer;
  padding: 0;
  line-height: 1;
}
.engine-studio-theme .studio-toast__close:hover {
  color: var(--studio-text);
}

/* ─── Badge / pill indicator ─── */
.engine-studio-theme .studio-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  background: var(--studio-accent);
  color: #0b1218;
  font-size: 9px;
  font-weight: 600;
  flex-shrink: 0;
}
.engine-studio-theme .studio-badge--danger {
  background: var(--studio-error);
  color: #fff;
}
.engine-studio-theme .studio-badge--warning {
  background: var(--studio-warning);
  color: #0b1218;
}
`;
  document.head.appendChild(style);
}

export function destroyStudioTheme(): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.remove('engine-studio-theme');
  const el = document.getElementById(STYLE_ID);
  if (el) el.remove();
}

/**
 * ToastManager - Non-blocking notifications for editor feedback.
 *
 * Shows toasts in the top-right corner. Auto-dismisses after a timeout.
 * Safe to call from any editor module.
 */
export class ToastManager {
  private container: HTMLElement | null = null;
  private toasts = new Map<string, { el: HTMLElement; timer: number }>();
  private counter = 0;

  private ensureContainer(): HTMLElement {
    if (this.container) return this.container;
    const c = document.createElement('div');
    c.className = 'studio-toast-container';
    document.body.appendChild(c);
    this.container = c;
    return c;
  }

  /** Show a toast notification. Returns an id you can pass to dismiss(). */
  show(message: string, opts: { type?: 'info' | 'success' | 'warning' | 'error'; durationMs?: number; icon?: string } = {}): string {
    const id = `toast-${++this.counter}`;
    const type = opts.type ?? 'info';
    const duration = opts.durationMs ?? 4000;
    const icon = opts.icon ?? (type === 'success' ? '✓' : type === 'error' ? '✕' : type === 'warning' ? '⚠' : 'ℹ');

    const container = this.ensureContainer();
    const el = document.createElement('div');
    el.className = `studio-toast studio-toast--${type}`;
    el.setAttribute('role', 'alert');
    el.setAttribute('aria-live', 'polite');

    const iconEl = document.createElement('span');
    iconEl.className = 'studio-toast__icon';
    iconEl.textContent = icon;

    const msgEl = document.createElement('span');
    msgEl.className = 'studio-toast__message';
    msgEl.textContent = message;

    const closeBtn = document.createElement('button');
    closeBtn.className = 'studio-toast__close';
    closeBtn.textContent = '✕';
    closeBtn.addEventListener('click', () => this.dismiss(id));

    el.append(iconEl, msgEl, closeBtn);
    container.appendChild(el);

    const timer = window.setTimeout(() => this.dismiss(id), duration);
    this.toasts.set(id, { el, timer });

    return id;
  }

  /** Dismiss a toast by id. Returns true if it was found and removed. */
  dismiss(id: string): boolean {
    const entry = this.toasts.get(id);
    if (!entry) return false;
    this.toasts.delete(id);
    if (entry.timer !== null) window.clearTimeout(entry.timer);
    entry.el.remove();
    if (this.toasts.size === 0 && this.container) {
      this.container.remove();
      this.container = null;
    }
    return true;
  }

  /** Dismiss all toasts. */
  dismissAll(): void {
    for (const id of [...this.toasts.keys()]) {
      this.dismiss(id);
    }
  }

  destroy(): void {
    this.dismissAll();
  }
}

/** Shared singleton for editor-wide notifications. */
export const editorToast = new ToastManager();
