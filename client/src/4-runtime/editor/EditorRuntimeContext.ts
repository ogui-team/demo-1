/**
 * The typed seam between the editor and the runtime that hosts it.
 *
 * THE LEGACY COUPLING THIS REPLACES
 * ----------------------------------
 * The editor was built on top of an older pre-editor window, and the parts that
 * grew afterwards still talk to each other through `window` CustomEvents:
 *
 *   editor:spawn-library-updated      EditorMenu -> dock coordinator
 *   editor:spawn-library-drag-start   dock coordinator -> placement preview
 *   editor:spawn-library-drag-end     dock coordinator -> placement preview
 *   editor:world-settings-refresh     WorldEnvironmentService -> world panel
 *   ui:toggle-editor-play             PlayController / coordinator -> mode
 *   editor:save-shortcut              menu -> coordinator
 *   editor:save-as                    menu -> coordinator
 *   ui:hard-reset-input-stack         input stack -> placement session
 *
 * A stringly-typed channel has no compiler and no owner: any file can emit, any
 * file can listen, and a rename is silent. It is also the reason
 * `window.__Engine` had to exist at all — the editor had no handle to the engine
 * it was embedded in, so it reached for a global.
 *
 * This module is that handle. It is a plain object, built once and passed
 * explicitly; nothing reads `window` to find it. The channels are TYPED METHODS,
 * so a rename is a type error and the listener set is owned here rather than
 * scattered across `addEventListener` calls.
 *
 * SCOPE
 * -----
 * This is the seam, not a god object: it carries only what the editor and its
 * host must agree on. Systems are reached through `engine`, never re-exported
 * here, so the context cannot become a second service locator.
 */
import type * as EngineModule from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { getEngineLogger } from '@engine/0-foundation/logging';

export type EditorContextListener = () => void;

export interface EditorRuntimeContext {
  /** The live engine module. The one place the editor is handed the engine. */
  readonly engine: typeof EngineModule;

  /** The spawn catalogue changed (import, load, reset): re-render the library. */
  notifySpawnLibraryUpdated(): void;
  onSpawnLibraryUpdated(listener: EditorContextListener): () => void;

  /** A spawn-library drag began / ended, for the placement preview. */
  notifySpawnLibraryDragStart(prefabId?: string | null): void;
  notifySpawnLibraryDragEnd(): void;
  onSpawnLibraryDragStart(
    listener: (prefabId: string | null) => void,
  ): () => void;
  onSpawnLibraryDragEnd(listener: EditorContextListener): () => void;

  /** The world settings panel changed the environment. */
  notifyWorldSettingsRefresh(): void;
  onWorldSettingsRefresh(listener: EditorContextListener): () => void;

  /** The user asked to toggle editor/play (the P key, the toolbar button). */
  requestToggleEditorPlay(): void;
  onToggleEditorPlay(listener: EditorContextListener): () => void;

  /** Save / save-as shortcuts, owned by the host, not by the menu. */
  requestSave(): void;
  requestSaveAs(): void;
  onSave(listener: EditorContextListener): () => void;
  onSaveAs(listener: EditorContextListener): () => void;

  /** The input stack was rebuilt: drop any in-flight placement session. */
  requestHardResetInputStack(): void;
  onHardResetInputStack(listener: EditorContextListener): () => void;
}

class Channel<Payload = void> {
  private readonly listeners = new Set<(payload: Payload) => void>();

  on(listener: (payload: Payload) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(payload: Payload): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(payload);
      } catch (error) {
        // One listener throwing must not starve the rest: the old
        // `dispatchEvent` had the same isolation, and losing it here would turn
        // a bad panel into a dead spawn library.
        getEngineLogger().error('Editor', 'EditorRuntimeContext listener failed', error);
      }
    }
  }
}

class Context implements EditorRuntimeContext {
  private readonly spawnLibraryUpdated = new Channel();
  private readonly spawnLibraryDragStart = new Channel<string | null>();
  private readonly spawnLibraryDragEnd = new Channel();
  private readonly worldSettingsRefresh = new Channel();
  private readonly toggleEditorPlay = new Channel();
  private readonly save = new Channel();
  private readonly saveAs = new Channel();
  private readonly hardResetInputStack = new Channel();

  constructor(readonly engine: typeof EngineModule) {}

  notifySpawnLibraryUpdated(): void {
    this.spawnLibraryUpdated.emit();
  }
  onSpawnLibraryUpdated(listener: EditorContextListener): () => void {
    return this.spawnLibraryUpdated.on(listener);
  }

  notifySpawnLibraryDragStart(prefabId?: string | null): void {
    this.spawnLibraryDragStart.emit(prefabId ?? null);
  }
  notifySpawnLibraryDragEnd(): void {
    this.spawnLibraryDragEnd.emit();
  }
  onSpawnLibraryDragStart(
    listener: (prefabId: string | null) => void,
  ): () => void {
    return this.spawnLibraryDragStart.on(listener);
  }
  onSpawnLibraryDragEnd(listener: EditorContextListener): () => void {
    return this.spawnLibraryDragEnd.on(listener);
  }

  notifyWorldSettingsRefresh(): void {
    this.worldSettingsRefresh.emit();
  }
  onWorldSettingsRefresh(listener: EditorContextListener): () => void {
    return this.worldSettingsRefresh.on(listener);
  }

  requestToggleEditorPlay(): void {
    this.toggleEditorPlay.emit();
  }
  onToggleEditorPlay(listener: EditorContextListener): () => void {
    return this.toggleEditorPlay.on(listener);
  }

  requestSave(): void {
    this.save.emit();
  }
  requestSaveAs(): void {
    this.saveAs.emit();
  }
  onSave(listener: EditorContextListener): () => void {
    return this.save.on(listener);
  }
  onSaveAs(listener: EditorContextListener): () => void {
    return this.saveAs.on(listener);
  }

  requestHardResetInputStack(): void {
    this.hardResetInputStack.emit();
  }
  onHardResetInputStack(listener: EditorContextListener): () => void {
    return this.hardResetInputStack.on(listener);
  }
}

let context: EditorRuntimeContext | null = null;

/**
 * The one context for this process.
 *
 * Built on first use with the live engine module, so a caller that has the
 * engine passes it and a caller that does not is handed the same object rather
 * than a second one. There is deliberately no `reset()`: a second context would
 * be a second owner, which is the bug this module exists to remove.
 */
export function getEditorRuntimeContext(
  engine?: typeof EngineModule,
): EditorRuntimeContext {
  if (!context) {
    // Resolved lazily so this module has no static edge to the engine (the
    // engine imports the editor, so a static import here would be a cycle).
    const resolved =
      engine ??
      (requireEngine() as typeof EngineModule | null) ??
      ({} as typeof EngineModule);
    context = new Context(resolved);
  }
  return context;
}

function requireEngine(): typeof EngineModule | null {
  // A probe/debug handle is the only non-import route, and it is optional: the
  // context is still valid without it (channels work; `engine` is empty).
  const candidate = (globalThis as { __engineDebug?: unknown }).__engineDebug;
  return candidate && typeof candidate === 'object'
    ? (candidate as typeof EngineModule)
    : null;
}