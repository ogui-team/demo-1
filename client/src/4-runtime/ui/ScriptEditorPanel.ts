/**
 * ScriptEditorPanel
 * =================
 * The authoring surface for the scripting system: a library of named sources,
 * a code editor, and the attachment list for the current selection.
 *
 * WHAT THIS PANEL IS RESPONSIBLE FOR
 * ──────────────────────────────────
 * Exactly three things, and it delegates the rest:
 *  1. Let the author pick / name / edit a script source  → `ScriptLibrary`
 *  2. Prove the source compiles before it is saved       → `compileScriptSource`
 *  3. Attach it to the selected entities and report      → `ScriptRuntimeBinding`
 *
 * The panel never executes a script itself. `TEST` compiles; `APPLY` writes the
 * `editorScript` component and lets the binding attach. That split is what
 * makes the feature testable without a renderer and what keeps "it compiled" a
 * different statement from "it ran".
 *
 * MODALITY
 * ────────
 * A full-screen surface is not modal because it covers pixels — it is modal
 * when the keyboard owner knows it is there. The editor menu binds its hotkey
 * on `window` in the bubble phase, so while this panel is open a capture-phase
 * listener swallows every key it does not handle. Without that, typing `n` in
 * the code editor closes the whole editor, and typing `w` walks the camera.
 *
 * The capture listener is installed on `open` and removed on `close`/`destroy`,
 * because a capture listener that outlives its panel eats every keystroke in
 * the game.
 */

import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import {
  compileScriptSource,
  type ScriptCompileResult,
  type ScriptingSystem,
} from '@engine/1-kernel/core/public-api';
import type { EntityManager } from '@engine/1-kernel/core/EntityManager';
import {
  EDITOR_SCRIPT_COMPONENT,
  normalizeEditorScripts,
  type EditorScriptEntry,
} from '@engine/2-systems/gameplay/game/components/EditorScriptComponent';
import { ScriptLibrary } from '../editor/ScriptLibrary';
import type { ScriptRuntimeBinding } from '../editor/ScriptRuntimeBinding';
import { EDITOR_LAYERS } from '../editor/editorLayers';

export interface ScriptEditorPanelOptions {
  library: ScriptLibrary;
  /** Live scripting system. Null before bootstrap; the panel stays usable. */
  getScriptingSystem: () => ScriptingSystem | null;
  getEntityManager: () => EntityManager | null;
  /** The binding that owns attach/restore. Null when scripting is unavailable. */
  getBinding: () => ScriptRuntimeBinding | null;
  /** Ids of the entities the editor currently has selected. */
  getSelectedIds: () => string[];
  /** Optional sink for attach/compile failures, for the host's own log. */
  onReport?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

interface PanelRefs {
  overlay: HTMLElement;
  libraryList: HTMLElement;
  attachedList: HTMLElement;
  nameInput: HTMLInputElement;
  editor: HTMLTextAreaElement;
  gutter: HTMLElement;
  status: HTMLElement;
  selectionLabel: HTMLElement;
}

const PANEL_ID = 'script-editor-overlay';

export class ScriptEditorPanel {
  private readonly options: ScriptEditorPanelOptions;
  private readonly library: ScriptLibrary;
  private refs: PanelRefs | null = null;
  private isOpen = false;
  private keyHandler: ((event: KeyboardEvent) => void) | null = null;
  /** Name of the script currently loaded in the editor, or '' for a new one. */
  private activeName = '';

  constructor(options: ScriptEditorPanelOptions) {
    this.options = options;
    this.library = options.library;
  }

  get open_(): boolean {
    return this.isOpen;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.mount();
    // Start on something real rather than an empty textarea: the first thing an
    // author sees should be a working script, not a blank page and a guess.
    const first = this.library.list()[0];
    if (first) this.loadScript(first.name);
    else this.loadScript('');
    this.installKeyCapture();
    this.refreshAttached();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.removeKeyCapture();
    this.refs?.overlay.remove();
    this.refs = null;
  }

  destroy(): void {
    this.close();
  }

  /** Re-read the library and the selection. Safe to call while closed. */
  refresh(): void {
    if (!this.isOpen) return;
    this.renderLibrary();
    this.refreshAttached();
  }

  // ── DOM ───────────────────────────────────────────────────────────────

  private mount(): void {
    const existing = document.getElementById(PANEL_ID);
    if (existing) existing.remove();

    const overlay = document.createElement('div');
    overlay.id = PANEL_ID;
    // `position: fixed` + auto margins, never `left: 50%` + translateX: this
    // element is appended to `body` and must centre against the VIEWPORT, and
    // the translate recipe centres against the parent (see the doctrine entry
    // on the latest-updates panel).
    overlay.style.cssText = [
      'position:fixed',
      'inset:0',
      `z-index:${EDITOR_LAYERS.modal}`,
      'display:flex',
      'align-items:center',
      'justify-content:center',
      'background:rgba(0,0,0,0.72)',
      `font-family:${OGUI.font}`,
      'color:' + OGUI.textPri,
    ].join(';');

    const panel = document.createElement('div');
    panel.id = 'script-editor-panel';
    panel.style.cssText = [
      'width:min(1180px, 94vw)',
      'height:min(760px, 90vh)',
      `background:${OGUI.bgBase}`,
      `border:1px solid ${OGUI.border}`,
      'border-radius:14px',
      'box-shadow:0 0 40px rgba(0,0,0,0.7)',
      'display:flex',
      'flex-direction:column',
      'overflow:hidden',
    ].join(';');

    // Header
    const header = document.createElement('div');
    header.style.cssText = [
      'display:flex',
      'align-items:center',
      'gap:12px',
      'padding:12px 16px',
      `border-bottom:1px solid ${OGUI.borderDim}`,
      'flex:0 0 auto',
    ].join(';');

    const title = document.createElement('div');
    title.textContent = 'SCRIPTING';
    title.style.cssText = `font-size:12px;letter-spacing:2px;color:${OGUI.textHead};`;
    header.appendChild(title);

    const selectionLabel = document.createElement('div');
    selectionLabel.id = 'script-editor-selection';
    selectionLabel.style.cssText = `font-size:10px;letter-spacing:0.5px;color:${OGUI.textSec};`;
    header.appendChild(selectionLabel);

    const spacer = document.createElement('div');
    spacer.style.cssText = 'flex:1 1 auto;';
    header.appendChild(spacer);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.id = 'script-editor-close';
    closeBtn.textContent = '✕';
    closeBtn.title = 'Close (Esc)';
    closeBtn.style.cssText = `background:transparent;border:none;color:${OGUI.textSec};cursor:pointer;font-size:16px;font-family:${OGUI.font};`;
    closeBtn.addEventListener('click', () => this.close());
    header.appendChild(closeBtn);

    // Body
    const body = document.createElement('div');
    body.style.cssText = 'display:flex;flex:1 1 auto;min-height:0;';

    // ── Left: library ────────────────────────────────────────────────────
    const left = document.createElement('div');
    left.style.cssText = [
      'flex:0 0 240px',
      'display:flex',
      'flex-direction:column',
      'min-height:0',
      `border-right:1px solid ${OGUI.borderDim}`,
    ].join(';');

    const leftHead = document.createElement('div');
    leftHead.style.cssText = `padding:10px 12px 6px;font-size:10px;letter-spacing:1px;color:${OGUI.textSec};`;
    leftHead.textContent = 'LIBRARY';
    left.appendChild(leftHead);

    const newBtn = document.createElement('button');
    newBtn.type = 'button';
    newBtn.id = 'script-editor-new';
    newBtn.textContent = 'NEW SCRIPT';
    newBtn.style.cssText = this.buttonStyle('primary');
    newBtn.style.margin = '0 12px 8px';
    newBtn.addEventListener('click', () => this.startNewScript());
    left.appendChild(newBtn);

    const libraryList = document.createElement('div');
    libraryList.id = 'script-editor-library';
    libraryList.style.cssText = 'flex:1 1 auto;overflow-y:auto;padding:0 8px 10px;';
    left.appendChild(libraryList);

    // ── Middle: editor ───────────────────────────────────────────────────
    const middle = document.createElement('div');
    middle.style.cssText = 'flex:1 1 auto;display:flex;flex-direction:column;min-width:0;min-height:0;';

    const nameRow = document.createElement('div');
    nameRow.style.cssText = 'display:flex;align-items:center;gap:8px;padding:10px 12px 0;';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.id = 'script-editor-name';
    nameInput.placeholder = 'script-name';
    nameInput.spellcheck = false;
    nameInput.style.cssText = [
      'flex:1 1 auto',
      'padding:8px 10px',
      `background:${OGUI.bgSunken}`,
      `border:1px solid ${OGUI.border}`,
      'border-radius:8px',
      `color:${OGUI.textPri}`,
      `font-family:${OGUI.font}`,
      'font-size:12px',
      'outline:none',
    ].join(';');
    nameRow.appendChild(nameInput);
    middle.appendChild(nameRow);

    const codeWrap = document.createElement('div');
    codeWrap.style.cssText = [
      'flex:1 1 auto',
      'display:flex',
      'margin:10px 12px 0',
      `background:${OGUI.bgSunken}`,
      `border:1px solid ${OGUI.border}`,
      'border-radius:8px',
      'min-height:0',
      'overflow:hidden',
    ].join(';');

    const gutter = document.createElement('div');
    gutter.id = 'script-editor-gutter';
    gutter.style.cssText = [
      'flex:0 0 44px',
      'padding:10px 6px',
      'text-align:right',
      `color:${OGUI.textDim}`,
      'font-size:12px',
      'line-height:1.5',
      'user-select:none',
      'overflow:hidden',
      `border-right:1px solid ${OGUI.borderDim}`,
    ].join(';');
    codeWrap.appendChild(gutter);

    const editor = document.createElement('textarea');
    editor.id = 'script-editor-source';
    editor.spellcheck = false;
    editor.wrap = 'off';
    editor.style.cssText = [
      'flex:1 1 auto',
      'padding:10px 12px',
      'background:transparent',
      'border:none',
      'resize:none',
      'outline:none',
      `color:${OGUI.textPri}`,
      `font-family:${OGUI.font}`,
      'font-size:12px',
      'line-height:1.5',
      'white-space:pre',
      'overflow:auto',
      'tab-size:2',
    ].join(';');
    editor.addEventListener('input', () => this.syncGutter());
    editor.addEventListener('scroll', () => {
      if (this.refs) this.refs.gutter.scrollTop = this.refs.editor.scrollTop;
    });
    editor.addEventListener('keydown', (event) => this.onEditorKeyDown(event));
    codeWrap.appendChild(editor);
    middle.appendChild(codeWrap);

    const status = document.createElement('div');
    status.id = 'script-editor-status';
    status.style.cssText = `padding:6px 14px;font-size:10px;letter-spacing:0.4px;min-height:16px;color:${OGUI.textSec};`;
    middle.appendChild(status);

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;padding:8px 12px 12px;flex-wrap:wrap;';

    const saveBtn = this.makeActionButton('script-editor-save', 'SAVE', 'primary', () => this.saveCurrent());
    const testBtn = this.makeActionButton('script-editor-test', 'TEST', 'normal', () => this.testCurrent());
    const applyBtn = this.makeActionButton('script-editor-apply', 'APPLY TO SELECTION', 'ok', () => this.applyToSelection());
    const deleteBtn = this.makeActionButton('script-editor-delete', 'DELETE', 'danger', () => this.deleteCurrent());
    actions.append(saveBtn, testBtn, applyBtn, deleteBtn);
    middle.appendChild(actions);

    // ── Right: attachments ───────────────────────────────────────────────
    const right = document.createElement('div');
    right.style.cssText = [
      'flex:0 0 260px',
      'display:flex',
      'flex-direction:column',
      'min-height:0',
      `border-left:1px solid ${OGUI.borderDim}`,
    ].join(';');

    const rightHead = document.createElement('div');
    rightHead.style.cssText = `padding:10px 12px 6px;font-size:10px;letter-spacing:1px;color:${OGUI.textSec};`;
    rightHead.textContent = 'ATTACHED TO SELECTION';
    right.appendChild(rightHead);

    const refreshBtn = this.makeActionButton('script-editor-refresh', 'REFRESH', 'normal', () => this.refreshAttached());
    refreshBtn.style.margin = '0 12px 8px';
    right.appendChild(refreshBtn);

    const attachedList = document.createElement('div');
    attachedList.id = 'script-editor-attached';
    attachedList.style.cssText = 'flex:1 1 auto;overflow-y:auto;padding:0 8px 10px;display:flex;flex-direction:column;gap:6px;';
    right.appendChild(attachedList);

    body.append(left, middle, right);
    panel.append(header, body);
    overlay.appendChild(panel);
    // Clicking the backdrop closes; clicking inside must not.
    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) this.close();
    });
    document.body.appendChild(overlay);

    this.refs = { overlay, libraryList, attachedList, nameInput, editor, gutter, status, selectionLabel };
    this.renderLibrary();
    this.syncGutter();
  }

  private buttonStyle(kind: 'primary' | 'normal' | 'ok' | 'danger'): string {
    const palette: Record<typeof kind, { bg: string; border: string; color: string }> = {
      primary: { bg: 'rgba(120,120,120,0.16)', border: OGUI.border, color: OGUI.textAct },
      normal: { bg: 'rgba(80,80,80,0.12)', border: OGUI.borderDim, color: OGUI.textSec },
      ok: { bg: 'rgba(90,150,90,0.16)', border: 'rgba(90,150,90,0.45)', color: '#c8ffc8' },
      danger: { bg: 'rgba(150,90,90,0.14)', border: 'rgba(150,90,90,0.42)', color: '#e8b0b0' },
    };
    const p = palette[kind];
    return [
      `padding:8px 12px`,
      `background:${p.bg}`,
      `border:1px solid ${p.border}`,
      `color:${p.color}`,
      'border-radius:8px',
      'cursor:pointer',
      `font-family:${OGUI.font}`,
      'font-size:10px',
      'letter-spacing:1px',
    ].join(';');
  }

  private makeActionButton(id: string, label: string, kind: 'primary' | 'normal' | 'ok' | 'danger', onClick: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.id = id;
    button.textContent = label;
    button.style.cssText = this.buttonStyle(kind);
    button.addEventListener('click', onClick);
    return button;
  }

  // ── Library list ──────────────────────────────────────────────────────

  private renderLibrary(): void {
    const refs = this.refs;
    if (!refs) return;
    refs.libraryList.textContent = '';
    for (const entry of this.library.list()) {
      const row = document.createElement('button');
      row.type = 'button';
      row.dataset.scriptName = entry.name;
      row.style.cssText = [
        'display:block',
        'width:100%',
        'text-align:left',
        'padding:8px 10px',
        'margin-bottom:4px',
        'border-radius:8px',
        'cursor:pointer',
        'background:' + (entry.name === this.activeName ? OGUI.bgSelected : 'transparent'),
        'border:1px solid ' + (entry.name === this.activeName ? OGUI.borderSel : 'transparent'),
        'font-family:' + OGUI.font,
        'color:' + OGUI.textPri,
      ].join(';');

      const name = document.createElement('div');
      name.textContent = entry.name;
      name.style.cssText = `font-size:11px;letter-spacing:0.5px;color:${entry.builtIn ? OGUI.textAct : OGUI.textPri};`;
      row.appendChild(name);

      const description = document.createElement('div');
      description.textContent = entry.description || (entry.builtIn ? 'built-in template' : 'user script');
      description.style.cssText = `font-size:9px;color:${OGUI.textDim};margin-top:2px;line-height:1.3;`;
      row.appendChild(description);

      row.addEventListener('click', () => this.loadScript(entry.name));
      refs.libraryList.appendChild(row);
    }
  }

  // ── Editor state ──────────────────────────────────────────────────────

  loadScript(name: string): void {
    const refs = this.refs;
    if (!refs) return;
    const entry = this.library.get(name);
    this.activeName = entry ? entry.name : '';
    refs.nameInput.value = entry ? entry.name : '';
    refs.editor.value = entry ? entry.source : '';
    this.syncGutter();
    this.setStatus(entry ? '' : 'New script — name it, then SAVE.', 'info');
    this.renderLibrary();
  }

  private startNewScript(): void {
    const refs = this.refs;
    if (!refs) return;
    this.activeName = '';
    refs.nameInput.value = '';
    refs.editor.value = [
      '// New script. Must return an object of hooks.',
      '// Hooks: onSpawn(api), onUpdate(api, dt), onHit(api, data),',
      '//        onDestroy(api), onEvent(api, event, data).',
      'return {',
      '  onUpdate(api, dt) {',
      '    api.rotate(0, dt, 0);',
      '  },',
      '};',
      '',
    ].join('\n');
    this.syncGutter();
    this.setStatus('New script — name it, then SAVE.', 'info');
    this.renderLibrary();
    refs.nameInput.focus();
  }

  /** Compile the current editor text. Never throws, never runs the body. */
  compileCurrent(): ScriptCompileResult {
    const refs = this.refs;
    const source = refs ? refs.editor.value : '';
    return compileScriptSource(source);
  }

  private testCurrent(): void {
    const result = this.compileCurrent();
    if (!result.ok) {
      const where = result.line === null || result.line === undefined ? '' : ` (line ${result.line})`;
      this.setStatus(`Compile error${where}: ${result.error}`, 'error');
      this.report('error', `Compile error${where}: ${result.error}`);
      return;
    }
    // Compiling proves the text parses. `create()` proves the body RETURNS
    // hooks — a distinction that matters because `return` is the one thing a
    // syntax check cannot see. This runs the body once, which is why TEST is a
    // button and not something that happens on every keystroke.
    try {
      const { script, warnings } = result.compiled.create();
      const hooks = Object.keys(script).filter((key) => key !== 'state');
      if (warnings.length > 0) {
        this.setStatus(`Compiles. Hooks: ${hooks.join(', ') || 'none'}. Warnings: ${warnings.join(' ')}`, 'warn');
        return;
      }
      this.setStatus(`Compiles. Hooks: ${hooks.join(', ') || 'none'}.`, 'ok');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(message, 'error');
      this.report('error', message);
    }
  }

  private saveCurrent(): void {
    const refs = this.refs;
    if (!refs) return;
    const name = refs.nameInput.value.trim();
    if (name.length === 0) {
      this.setStatus('A script needs a name before it can be saved.', 'error');
      return;
    }
    const result = this.compileCurrent();
    if (!result.ok) {
      const where = result.line === null || result.line === undefined ? '' : ` (line ${result.line})`;
      this.setStatus(`Not saved — compile error${where}: ${result.error}`, 'error');
      return;
    }
    try {
      this.library.save(name, refs.editor.value);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setStatus(message, 'error');
      return;
    }
    this.activeName = name;
    this.renderLibrary();
    this.setStatus(`Saved "${name}".`, 'ok');
    this.report('info', `Saved script "${name}"`);
  }

  private deleteCurrent(): void {
    const refs = this.refs;
    if (!refs) return;
    const name = refs.nameInput.value.trim();
    if (!name) {
      this.setStatus('Nothing to delete.', 'warn');
      return;
    }
    if (this.library.isBuiltIn(name) && !this.library.get(name)?.builtIn) {
      // A user copy shadowing a built-in: deleting the copy restores the
      // template rather than leaving the name unresolvable.
      this.library.resetToBuiltIn(name);
      this.loadScript(name);
      this.setStatus(`Restored the built-in "${name}".`, 'info');
      return;
    }
    if (this.library.isBuiltIn(name)) {
      this.setStatus(`"${name}" is a built-in template and cannot be deleted. Save under a new name to fork it.`, 'warn');
      return;
    }
    const removed = this.library.delete(name);
    if (!removed) {
      this.setStatus(`"${name}" is not a user script.`, 'warn');
      return;
    }
    this.renderLibrary();
    const next = this.library.list()[0];
    if (next) this.loadScript(next.name);
    else this.startNewScript();
    this.setStatus(`Deleted "${name}".`, 'info');
  }

  // ── Attachment ────────────────────────────────────────────────────────

  /**
   * Write the current script onto every selected entity and attach it.
   *
   * Returns the counts so a test can assert against the real path instead of
   * against the button's existence. Failures are counted, not swallowed.
   */
  applyToSelection(): { applied: number; failed: number; errors: string[] } {
    const refs = this.refs;
    const errors: string[] = [];
    if (!refs) return { applied: 0, failed: 0, errors: ['panel is not open'] };

    const name = refs.nameInput.value.trim();
    if (!name) {
      this.setStatus('Name the script before applying it.', 'error');
      return { applied: 0, failed: 0, errors: ['script has no name'] };
    }
    const compiled = this.compileCurrent();
    if (!compiled.ok) {
      const where = compiled.line === null || compiled.line === undefined ? '' : ` (line ${compiled.line})`;
      this.setStatus(`Not applied — compile error${where}: ${compiled.error}`, 'error');
      return { applied: 0, failed: 0, errors: [compiled.error] };
    }

    const entityManager = this.options.getEntityManager();
    if (!entityManager) {
      this.setStatus('No entity manager — the editor is not running.', 'error');
      return { applied: 0, failed: 0, errors: ['no entity manager'] };
    }

    const selected = this.options.getSelectedIds();
    if (selected.length === 0) {
      this.setStatus('Select an entity first.', 'warn');
      return { applied: 0, failed: 0, errors: [] };
    }

    const binding = this.options.getBinding();
    const scripting = this.options.getScriptingSystem();
    const entry: EditorScriptEntry = { name, source: refs.editor.value, enabled: true };

    let applied = 0;
    let failed = 0;
    for (const entityId of selected) {
      const entity = entityManager.getEntity(entityId);
      if (!entity) {
        failed += 1;
        errors.push(`${entityId}: entity not found`);
        continue;
      }
      const existing = normalizeEditorScripts(entity.getComponent(EDITOR_SCRIPT_COMPONENT)?.data?.scripts);
      const next = existing.filter((item) => item.name !== name);
      next.push(entry);
      entity.addComponent({ name: EDITOR_SCRIPT_COMPONENT, data: { type: 'editorScript', scripts: next } });
      entity.touch();

      // Attach through the binding when it exists (it also owns the fingerprint
      // that keeps a later load from double-attaching); otherwise attach
      // directly so the panel still works in a bare editor.
      if (binding) {
        const count = binding.restoreEntity(entityId, true);
        if (count === 0) {
          failed += 1;
          errors.push(`${entityId}: script did not attach`);
          continue;
        }
      } else if (scripting) {
        const result = scripting.attachSource(entityId, entry.source, name);
        if (!result.ok) {
          failed += 1;
          errors.push(`${entityId}: ${result.error}`);
          continue;
        }
      } else {
        failed += 1;
        errors.push(`${entityId}: scripting system unavailable`);
        continue;
      }
      applied += 1;
    }

    this.refreshAttached();
    if (failed === 0) this.setStatus(`Applied "${name}" to ${applied} entit${applied === 1 ? 'y' : 'ies'}.`, 'ok');
    else this.setStatus(`Applied to ${applied}, failed on ${failed}: ${errors.slice(0, 3).join('; ')}`, 'error');
    for (const message of errors) this.report('error', message);
    return { applied, failed, errors };
  }

  /** Remove one script name from every selected entity. */
  detachFromSelection(name: string): number {
    const entityManager = this.options.getEntityManager();
    const binding = this.options.getBinding();
    if (!entityManager) return 0;
    let removed = 0;
    for (const entityId of this.options.getSelectedIds()) {
      const entity = entityManager.getEntity(entityId);
      if (!entity) continue;
      const existing = normalizeEditorScripts(entity.getComponent(EDITOR_SCRIPT_COMPONENT)?.data?.scripts);
      const next = existing.filter((item) => item.name !== name);
      if (next.length === existing.length) continue;
      if (next.length === 0) entity.removeComponent(EDITOR_SCRIPT_COMPONENT);
      else entity.addComponent({ name: EDITOR_SCRIPT_COMPONENT, data: { type: 'editorScript', scripts: next } });
      entity.touch();
      if (binding) binding.restoreEntity(entityId, true);
      else this.options.getScriptingSystem()?.detachAll(entityId);
      removed += 1;
    }
    this.refreshAttached();
    if (removed > 0) this.setStatus(`Detached "${name}" from ${removed} entit${removed === 1 ? 'y' : 'ies'}.`, 'info');
    return removed;
  }

  private refreshAttached(): void {
    const refs = this.refs;
    if (!refs) return;
    refs.attachedList.textContent = '';

    const selected = this.options.getSelectedIds();
    refs.selectionLabel.textContent = selected.length === 0
      ? 'no selection'
      : `${selected.length} selected`;

    if (selected.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText = `font-size:10px;color:${OGUI.textDim};padding:4px 4px;line-height:1.5;`;
      empty.textContent = 'Select an entity in the scene, then APPLY.';
      refs.attachedList.appendChild(empty);
      return;
    }

    const entityManager = this.options.getEntityManager();
    if (!entityManager) return;

    // The component is the source of truth for "what is attached". The live
    // instance list is shown beside it because the two can disagree — that
    // disagreement is exactly what a broken script looks like, and hiding it
    // would make a failed attach read as an empty list.
    for (const entityId of selected) {
      const entity = entityManager.getEntity(entityId);
      if (!entity) continue;
      const entries = normalizeEditorScripts(entity.getComponent(EDITOR_SCRIPT_COMPONENT)?.data?.scripts);
      const live = this.options.getScriptingSystem()?.listInstances(entityId) ?? [];

      const group = document.createElement('div');
      group.style.cssText = `border:1px solid ${OGUI.borderDim};border-radius:8px;padding:6px 8px;`;

      const heading = document.createElement('div');
      heading.textContent = `${entity.type} · ${entityId}`;
      heading.style.cssText = `font-size:9px;color:${OGUI.textDim};margin-bottom:4px;word-break:break-all;`;
      group.appendChild(heading);

      if (entries.length === 0) {
        const none = document.createElement('div');
        none.textContent = 'no scripts';
        none.style.cssText = `font-size:10px;color:${OGUI.textDim};`;
        group.appendChild(none);
      }

      for (const entry of entries) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;gap:6px;margin-top:2px;';

        const label = document.createElement('span');
        const isLive = live.some((instance) => instance.name === entry.name);
        label.textContent = `${entry.name}${entry.enabled ? '' : ' (disabled)'}`;
        label.title = isLive ? 'attached and running' : 'in the component but NOT running';
        label.style.cssText = `flex:1 1 auto;font-size:10px;color:${isLive ? OGUI.textPri : OGUI.warn};word-break:break-all;`;
        row.appendChild(label);

        const detach = document.createElement('button');
        detach.type = 'button';
        detach.dataset.detachScript = entry.name;
        detach.textContent = '✕';
        detach.title = 'Detach';
        detach.style.cssText = `background:transparent;border:none;color:${OGUI.textSec};cursor:pointer;font-family:${OGUI.font};font-size:11px;`;
        detach.addEventListener('click', () => this.detachFromSelection(entry.name));
        row.appendChild(detach);

        group.appendChild(row);
      }

      refs.attachedList.appendChild(group);
    }
  }

  // ── Editor mechanics ──────────────────────────────────────────────────

  private onEditorKeyDown(event: KeyboardEvent): void {
    // Ctrl/Cmd+S saves. Without `preventDefault` the browser's own save dialog
    // opens over the engine and the author loses their place.
    if ((event.ctrlKey || event.metaKey) && (event.key === 's' || event.key === 'S')) {
      event.preventDefault();
      event.stopPropagation();
      this.saveCurrent();
      return;
    }
    // Tab indents instead of leaving the editor — a code field that tabs away
    // on the first press is a code field nobody writes code in.
    if (event.key === 'Tab') {
      event.preventDefault();
      const target = event.currentTarget as HTMLTextAreaElement;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      target.value = `${target.value.slice(0, start)}  ${target.value.slice(end)}`;
      target.selectionStart = start + 2;
      target.selectionEnd = start + 2;
      this.syncGutter();
    }
  }

  private syncGutter(): void {
    const refs = this.refs;
    if (!refs) return;
    const lines = refs.editor.value.split('\n').length;
    const numbers: string[] = [];
    for (let i = 1; i <= lines; i += 1) numbers.push(String(i));
    refs.gutter.textContent = numbers.join('\n');
    refs.gutter.scrollTop = refs.editor.scrollTop;
  }

  private setStatus(message: string, level: 'info' | 'ok' | 'warn' | 'error'): void {
    const refs = this.refs;
    if (!refs) return;
    const colours: Record<typeof level, string> = {
      info: OGUI.textSec,
      ok: OGUI.ok,
      warn: OGUI.hpMid,
      error: OGUI.warn,
    };
    refs.status.textContent = message;
    refs.status.style.color = colours[level];
    refs.status.dataset.level = level;
  }

  private report(level: 'info' | 'warn' | 'error', message: string): void {
    this.options.onReport?.(level, message);
  }

  /**
   * Swallow every key while the panel is up.
   *
   * Capture phase on `window` and `stopPropagation` — the editor menu binds its
   * hotkey on `window` in the bubble phase, and the game's input router listens
   * further down. This is the same rule the rebind capture follows: a surface
   * that owns the keyboard must stop the thing behind it from answering.
   */
  private installKeyCapture(): void {
    if (this.keyHandler) return;
    this.keyHandler = (event: KeyboardEvent) => {
      if (!this.isOpen) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this.close();
        return;
      }
      // Every other key belongs to whatever is focused inside the panel.
      event.stopPropagation();
    };
    window.addEventListener('keydown', this.keyHandler, true);
  }

  private removeKeyCapture(): void {
    if (!this.keyHandler) return;
    window.removeEventListener('keydown', this.keyHandler, true);
    this.keyHandler = null;
  }
}
