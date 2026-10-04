const EDITOR_COMMAND_KEYS = new Set(['k', 's', 'z', 'y', 'r', 'w']);

/**
 * Prevents held editor shortcuts from issuing repeated destructive commands and
 * blocks Ctrl/Cmd+W while the editor is active. Browsers may still reserve
 * Ctrl/Cmd+W; dirty-state beforeunload remains the authoritative close prompt.
 */
export class EditorInputSafetyGuard {
  private readonly isDirty: () => boolean;
  private readonly isEditorActive: () => boolean;
  private readonly keydownHandler: (event: KeyboardEvent) => void;
  private readonly beforeUnloadHandler: (event: BeforeUnloadEvent) => void;

  constructor(isDirty: () => boolean, isEditorActive: () => boolean = isDirty) {
    this.isDirty = isDirty;
    this.isEditorActive = isEditorActive;
    this.keydownHandler = (event) => this.handleKeyDown(event);
    this.beforeUnloadHandler = (event) => this.handleBeforeUnload(event);
  }

  attach(): void {
    if (typeof window === 'undefined') return;
    window.addEventListener('keydown', this.keydownHandler, true);
    window.addEventListener('beforeunload', this.beforeUnloadHandler, true);
  }

  destroy(): void {
    if (typeof window === 'undefined') return;
    window.removeEventListener('keydown', this.keydownHandler, true);
    window.removeEventListener('beforeunload', this.beforeUnloadHandler, true);
  }

  private handleBeforeUnload(event: BeforeUnloadEvent): void {
    if (!this.isEditorActive() || !this.isDirty()) return;
    event.preventDefault();
    event.returnValue = 'You have unsaved editor changes. Leave without saving?';
  }

  private handleKeyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || (!event.ctrlKey && !event.metaKey) || !this.isEditorActive()) return;

    const key = event.key.toLowerCase();
    if (!EDITOR_COMMAND_KEYS.has(key)) return;

    if (key === 'w') {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }

    if (event.repeat) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }
}
