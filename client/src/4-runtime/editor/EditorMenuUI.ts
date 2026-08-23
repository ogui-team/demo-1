import { createClosablePanel } from '../ui/ClosablePanel';
import { saveLevelToStorage } from '../ui/LevelPersistence';

export interface EditorMenuUIResult {
  menuElement: HTMLElement;
  dispose: () => void;
}

export interface EditorMenuEventContext {
  menuElement: HTMLElement;
  onClose: () => void;
  renderSpawnCatalog: (filterText?: string) => void;
  deleteSelectedEntity: () => void;
  clearAll: () => void;
  materializeEditorPlayerMarker?: () => void;
}

export function createEditorMenuUI(container: HTMLElement, hotkey: string = 'M'): EditorMenuUIResult {
  const normalizedHotkey = hotkey.toUpperCase();
  const hotkeyHint = new Set(['Q', 'M']).has(normalizedHotkey) ? 'Q/M' : normalizedHotkey;
  const styleTag = document.createElement('style');
  styleTag.textContent = `
    #editor-menu { box-sizing: border-box; }
    #editor-menu::-webkit-scrollbar { width: 6px; }
    #editor-menu::-webkit-scrollbar-track { background: #0e0e0e; }
    #editor-menu::-webkit-scrollbar-thumb { background: rgba(80,80,80,0.45); border-radius: 3px; }
    #editor-menu::-webkit-scrollbar-thumb:hover { background: rgba(120,120,120,0.6); }
    #editor-menu-resize-handle {
      position: absolute; right: 0; top: 0; bottom: 0; width: 5px;
      cursor: ew-resize; z-index: 1;
      background: transparent;
      transition: background 0.15s;
    }
    #editor-menu-resize-handle:hover { background: rgba(80,80,80,0.3); }
    #editor-menu .editor-spawn-btn:hover {
      transform: translateY(-1px);
      box-shadow: 0 10px 28px rgba(0,0,0,0.28);
    }
  `;
  document.head.appendChild(styleTag);

  const menuElement = document.createElement('div');
  menuElement.id = 'editor-menu';
  menuElement.style.cssText = `
    display: none;
    position: fixed;
    top: 50%;
    left: 50%;
    transform: translate(-50%, -50%);
    width: 760px;
    min-width: 520px;
    max-width: 90vw;
    max-height: 90vh;
    background: rgba(14, 14, 14, 0.97);
    border: 1px solid rgba(80,80,80,0.55);
    border-radius: 18px;
    color: #909090;
    font-family: 'Courier New', Courier, monospace;
    z-index: 10000;
    overflow-y: auto;
    overflow-x: hidden;
    box-shadow: 0 0 48px rgba(0,0,0,0.7), 0 0 0 1px rgba(80,80,80,0.08);
    flex-direction: column;
  `;

  const resizeHandle = document.createElement('div');
  resizeHandle.id = 'editor-menu-resize-handle';
  let _dragging = false;
  let _startX = 0;
  let _startW = 0;
  resizeHandle.addEventListener('mousedown', (e) => {
    _dragging = true;
    _startX = e.clientX;
    _startW = menuElement.offsetWidth;
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!_dragging) return;
    const delta = e.clientX - _startX;
    const newW = Math.max(260, Math.min(window.innerWidth * 0.75, _startW + delta));
    menuElement.style.width = `${newW}px`;
  });
  window.addEventListener('mouseup', () => {
    if (_dragging) {
      _dragging = false;
      document.body.style.userSelect = '';
    }
  });

  const btnBase = `
    padding:8px 12px;cursor:pointer;
    font-family:'Courier New',Courier,monospace;font-size:11px;
    letter-spacing:1px;transition:background 0.12s,border-color 0.12s;
    text-transform:uppercase;
  `;
  const dangerBtn = `${btnBase}background:rgba(200,50,50,0.07);color:#e87070;border:1px solid rgba(200,50,50,0.32);`;
  const closeBtn = `padding:5px 12px;cursor:pointer;font-family:'Courier New',Courier,monospace;font-size:12px;letter-spacing:1px;background:transparent;color:#727272;border:1px solid rgba(80,80,80,0.4);transition:color 0.12s,border-color 0.12s;`;

  menuElement.innerHTML = `
    <!-- sticky header -->
    <div id="editor-header" style="
      position:sticky;top:0;z-index:2;
      display:flex;justify-content:space-between;align-items:center;
      padding:12px 16px 10px;
      background:rgba(18,18,18,0.97);
      border-bottom:1px solid rgba(80,80,80,0.55);
    ">
      <div>
        <div style="color:#c0c0c0;font-size:13px;letter-spacing:4px;font-weight:bold;">OBJECT EDITOR</div>
        <div style="color:#585858;font-size:9px;letter-spacing:2px;margin-top:2px;">[${hotkeyHint}] TOGGLE &nbsp;·&nbsp; DRAG RIGHT EDGE TO RESIZE</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <button id="editor-save-btn" style="${closeBtn}padding:6px 12px;min-width:90px;">SAVE LEVEL</button>
        <button id="editor-close-btn" style="${closeBtn}">✕</button>
      </div>
    </div>

    <div id="editor-save-dialog" style="display:none;position:absolute;top:80px;left:50%;transform:translateX(-50%);z-index:10002;width:460px;max-width:88%;padding:14px 16px;background:rgba(15,15,15,0.98);border:1px solid rgba(110,110,110,0.35);border-radius:14px;box-shadow:0 0 32px rgba(0,0,0,0.6);">
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
        <div style="color:#e0e0e0;font-size:12px;letter-spacing:1px;">SAVE LEVEL</div>
        <button id="editor-save-dialog-close" type="button" style="background:transparent;border:none;color:#999;cursor:pointer;font-size:16px;">✕</button>
      </div>
      <input id="editor-save-dialog-input" type="text" placeholder="Level name" style="width:100%;padding:10px 12px;background:#111;border:1px solid rgba(120,120,120,0.4);border-radius:10px;color:#f0f0f0;font-family:'Courier New',monospace;font-size:11px;outline:none;">
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
        <button id="editor-save-dialog-cancel" type="button" style="padding:8px 12px;background:rgba(80,80,80,0.12);border:1px solid rgba(80,80,80,0.4);color:#b0b0b0;border-radius:10px;cursor:pointer;">CANCEL</button>
        <button id="editor-save-dialog-confirm" type="button" style="padding:8px 12px;background:rgba(90,150,90,0.16);border:1px solid rgba(90,150,90,0.4);color:#c8ffc8;border-radius:10px;cursor:pointer;">SAVE</button>
      </div>
    </div>

    <div style="
      margin:12px 14px 0;padding:8px 12px;
      background:rgba(40,40,40,0.5);
      border:1px solid rgba(60,60,60,0.5);
      border-left:2px solid rgba(100,100,100,0.6);
      font-size:10px;line-height:1.8;color:#606060;letter-spacing:0.5px;
    ">
      <span style="color:#a0a0a0;letter-spacing:1px;">GIZMO</span>
      &nbsp;·&nbsp; Click object to select
      &nbsp;·&nbsp; Drag axis arrows to transform
      &nbsp;·&nbsp; Click gizmo to cycle MOVE / ROTATE / SCALE
    </div>
    <div style="
      margin:10px 14px 0;padding:8px 12px;
      background:rgba(40,40,40,0.5);
      border:1px solid rgba(60,60,60,0.5);
      border-left:2px solid rgba(100,100,100,0.6);
      font-size:10px;line-height:1.8;color:#606060;letter-spacing:0.5px;
    ">
      <span style="color:#a0a0a0;letter-spacing:1px;">EDITOR</span>
      &nbsp;·&nbsp; Press <strong>${normalizedHotkey}</strong> to toggle editor menu
      &nbsp;·&nbsp; Drag right edge to resize
    </div>

    <div id="editor-object-spawn" style="margin:14px 0 0;padding:0 14px 14px;border-bottom:1px solid rgba(60,60,60,0.5);">
      <div style="display:flex;justify-content:space-between;align-items:flex-end;margin-bottom:10px;padding-top:2px;gap:12px;">
        <div>
          <div style="font-size:9px;letter-spacing:3px;color:#606060;margin-bottom:4px;">OBJECT LIBRARY</div>
            <div style="font-size:11px;color:#9a9a9a;letter-spacing:0.6px;line-height:1.5;">Pick a category, then choose from the filtered asset inventory on the right.</div>
          </div>
        </div>
        <div style="display:flex;flex-direction:row;gap:10px;align-items:flex-start;">
          <div id="editor-spawn-categories" style="flex:0 0 250px;display:flex;flex-direction:column;gap:8px;padding:10px;background:#111111;border:1px solid rgba(80,80,80,0.35);border-radius:12px;min-height:240px;overflow-y:auto;">
          </div>
          <div style="flex:1 1 auto;display:flex;flex-direction:column;gap:10px;">
            <input id="editor-spawn-search" type="text" placeholder="Filter items in the selected category" style="
              width:100%;box-sizing:border-box;padding:10px 12px;
              background:#111111;color:#c0c0c0;border:1px solid rgba(80,80,80,0.4);border-radius:10px;
              font-family:'Courier New',Courier,monospace;font-size:11px;outline:none;
            ">
            <div id="editor-spawn-catalog" style="display:flex;flex-direction:column;gap:10px;"></div>
            <div id="editor-spawn-summary" style="font-size:9px;color:#626262;letter-spacing:0.8px;margin-top:0;">
              Loading object library... Objects spawn 5m in front of the camera.
            </div>
          </div>
        </div>
    <div id="editor-entity-list" style="margin:0;padding:12px 14px 14px;border-bottom:1px solid rgba(60,60,60,0.5);">
      <div style="font-size:9px;letter-spacing:3px;color:#606060;margin-bottom:8px;">SCENE ENTITIES</div>
      <div id="editor-entity-items" style="
        max-height:200px;overflow-y:auto;
        background:#111111;
        border:1px solid rgba(60,60,60,0.5);
        padding:8px;font-size:11px;
      ">
        <div style="color:#505050;">No entities</div>
      </div>
    </div>

    <div id="editor-properties" style="margin:0;padding:12px 14px 14px;border-bottom:1px solid rgba(60,60,60,0.5);">
      <div style="font-size:9px;letter-spacing:3px;color:#606060;margin-bottom:8px;">PROPERTIES</div>
      <div id="editor-properties-content" style="
        background:#111111;
        border:1px solid rgba(60,60,60,0.5);
        padding:12px;font-size:11px;
      ">
        <div style="color:#505050;">Select an entity</div>
      </div>
    </div>

    <div id="editor-controls" style="padding:12px 14px 16px;display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;">
      <button id="editor-delete-btn" style="${dangerBtn}opacity:0.4;pointer-events:none;">DELETE</button>
      <button id="editor-clear-all-btn" style="${dangerBtn}">CLEAR ALL</button>
      <button id="editor-player-btn" style="${btnBase}background:rgba(90,120,180,0.12);color:#a0c0ff;border:1px solid rgba(90,120,180,0.35);">PLAYER</button>
    </div>
  `;

  menuElement.appendChild(resizeHandle);

  const addHover = (selector: string, hoverBg: string, baseBg: string): void => {
    menuElement.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      el.addEventListener('mouseenter', () => { el.style.background = hoverBg; });
      el.addEventListener('mouseleave', () => { el.style.background = baseBg; });
    });
  };
  addHover('#editor-delete-btn,#editor-clear-all-btn', 'rgba(200,50,50,0.18)', 'rgba(200,50,50,0.07)');
  const cb = menuElement.querySelector<HTMLElement>('#editor-close-btn');
  cb?.addEventListener('mouseenter', () => { if(cb){ cb.style.color='#c0c0c0'; cb.style.borderColor='rgba(120,120,120,0.5)'; } });
  cb?.addEventListener('mouseleave', () => { if(cb){ cb.style.color='#727272'; cb.style.borderColor='rgba(80,80,80,0.4)'; } });

  container.appendChild(menuElement);
  const closePanelDispose = createClosablePanel(menuElement);
  return { menuElement, dispose: closePanelDispose };
}

export function attachEditorMenuEventListeners(context: EditorMenuEventContext): void {
  const saveDialog = context.menuElement.querySelector('#editor-save-dialog') as HTMLElement | null;
  const saveInput = context.menuElement.querySelector('#editor-save-dialog-input') as HTMLInputElement | null;
  const saveConfirm = context.menuElement.querySelector('#editor-save-dialog-confirm') as HTMLElement | null;
  const saveCancel = context.menuElement.querySelector('#editor-save-dialog-cancel') as HTMLElement | null;
  const saveDialogClose = context.menuElement.querySelector('#editor-save-dialog-close') as HTMLElement | null;

  const showSaveDialog = (): void => {
    if (!saveDialog || !saveInput) return;
    saveDialog.style.display = 'block';
    saveInput.value = '';
    saveInput.focus();
  };

  const hideSaveDialog = (): void => {
    if (!saveDialog) return;
    saveDialog.style.display = 'none';
  };

  const performSave = (): void => {
    if (!saveInput || typeof saveInput.value !== 'string') return;
    const name = (saveInput.value || '').trim();
    if (!name) return;
    if (saveLevelToStorage(name)) {
      alert(`Level saved: ${name}`);
      hideSaveDialog();
    } else {
      alert('Failed to save level.');
    }
  };

  const saveBtn = context.menuElement.querySelector('#editor-save-btn');
  saveBtn?.addEventListener('click', showSaveDialog);
  saveConfirm?.addEventListener('click', performSave);
  saveCancel?.addEventListener('click', hideSaveDialog);
  saveDialogClose?.addEventListener('click', hideSaveDialog);
  saveInput?.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      performSave();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      hideSaveDialog();
    }
  });

  const closeBtn = context.menuElement.querySelector('#editor-close-btn');
  closeBtn?.addEventListener('click', context.onClose);

  const spawnSearch = context.menuElement.querySelector('#editor-spawn-search') as HTMLInputElement | null;
  spawnSearch?.addEventListener('input', () => context.renderSpawnCatalog(spawnSearch.value));

  const deleteBtn = context.menuElement.querySelector('#editor-delete-btn');
  deleteBtn?.addEventListener('click', context.deleteSelectedEntity);

  const clearBtn = context.menuElement.querySelector('#editor-clear-all-btn');
  clearBtn?.addEventListener('click', () => {
    if (confirm('Delete ALL entities? This cannot be undone.')) {
      context.clearAll();
    }
  });
  const playerBtn = context.menuElement.querySelector('#editor-player-btn');
  playerBtn?.addEventListener('click', () => {
    if (typeof context.materializeEditorPlayerMarker === 'function') {
      context.materializeEditorPlayerMarker();
    }
  });
}
