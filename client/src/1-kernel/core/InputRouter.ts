import type { InputContext } from './InputContext';
import { getContext, onContextChange, setContext } from './InputContext';
import { getContextRaycastLayers, type RaycastLayer } from './RaycastLayers';

type InputResult = boolean | void;

export interface RoutedInputHandler {
  handleKeyDown?(event: KeyboardEvent): InputResult;
  handleKeyUp?(event: KeyboardEvent): InputResult;
  handlePointerDown?(event: MouseEvent): InputResult;
  handlePointerMove?(event: MouseEvent): InputResult;
  handlePointerUp?(event: MouseEvent): InputResult;
  handleDoubleClick?(event: MouseEvent): InputResult;
  handleWheel?(event: WheelEvent): InputResult;
}

export interface PointerLockHandler {
  requestPointerLock?(): void;
  releasePointerLock?(): void;
  syncPointerLockState?(): void;
  isMouseLocked?(): boolean;
}

export interface InputRouterConfig {
  canvas: HTMLCanvasElement;
  editorTool?: RoutedInputHandler;
  editorSelection?: RoutedInputHandler;
  editorGizmo?: RoutedInputHandler;
  editorController?: RoutedInputHandler;
  playController?: RoutedInputHandler & PointerLockHandler;
  combatSystem?: RoutedInputHandler;
  /** Physgun / grab tool — checked before combatSystem in play context. */
  physGun?: RoutedInputHandler;
  /** Pickup / interaction system — E-key proximity pickup. */
  interactionSystem?: RoutedInputHandler;
  /** Toolbar hotbar — 1-5 hotkeys; checked before playController. */
  toolbarSystem?: RoutedInputHandler;
  uiManager?: RoutedInputHandler;
  gameModeHandler?: RoutedInputHandler;
  enableDebugOverlay?: boolean;
}

export class InputRouter {
  private canvas: HTMLCanvasElement;
  private editorTool?: RoutedInputHandler;
  private editorSelection?: RoutedInputHandler;
  private editorGizmo?: RoutedInputHandler;
  private editorController?: RoutedInputHandler;
  private playController?: RoutedInputHandler & PointerLockHandler;
  private combatSystem?: RoutedInputHandler;
  private physGun?: RoutedInputHandler;
  private interactionSystem?: RoutedInputHandler;
  private toolbarSystem?: RoutedInputHandler;
  private uiManager?: RoutedInputHandler;
  private gameModeHandler?: RoutedInputHandler;
  private currentContext: InputContext;
  private activeRaycastLayers: RaycastLayer[];
  private overlayEl: HTMLDivElement | null = null;
  private contextUnsub: (() => void) | null = null;
  private inputEnabled = true;
  private inputGateUntil = 0;
  private inputGateTimer: number | null = null;
  private _keyCount: number | undefined;
  private transitionGuardHandler!: (event: Event) => void;
  private hardResetHandler!: () => void;
  private globalPToggleHandler!: (event: KeyboardEvent) => void;

  constructor(config: InputRouterConfig) {
    this.canvas = config.canvas;
    this.editorTool        = config.editorTool;
    this.editorSelection   = config.editorSelection;
    this.editorGizmo        = config.editorGizmo;
    this.editorController   = config.editorController;
    this.playController     = config.playController;
    this.combatSystem       = config.combatSystem;
    this.physGun            = config.physGun;
    this.interactionSystem  = config.interactionSystem;
    this.toolbarSystem      = config.toolbarSystem;
    this.uiManager          = config.uiManager;
    this.gameModeHandler     = config.gameModeHandler;
    this.currentContext = getContext();
    this.activeRaycastLayers = getContextRaycastLayers(this.currentContext);

    if (config.enableDebugOverlay !== false) {
      this.mountDebugOverlay();
    }

    this.mountGlobalHandlers();
  }

  /**
   * Rebind the routed play controller. The router keeps a static reference from
   * construction; when a launch/gameplay phase later binds a NEW controller
   * (e.g. the multiplayer launch path binds its own instance), the router must
   * follow or it keeps routing keys to a dead instance while the engine-bound
   * one (the one movement reads) never sees input.
   */
  setPlayController(playController: RoutedInputHandler & PointerLockHandler | undefined): void {
    this.playController = playController;
  }

  /** Mount window/document-level global handlers (constructor tail). */
  private mountGlobalHandlers(): void {
    this.transitionGuardHandler = (event: Event) => {
      const durationMs = (event as CustomEvent<{ durationMs?: number }>).detail?.durationMs ?? 500;
      this.armInputGate(durationMs);
      this.drainPendingPointerState();
    };
    this.hardResetHandler = () => {
      this.forceMode('editor');
    };
    this.globalPToggleHandler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      if (event.key !== 'p' && event.key !== 'P') {
        return;
      }
      if (this.isTypingTarget()) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      window.dispatchEvent(new CustomEvent('ui:toggle-editor-play'));
    };

    window.addEventListener('ui:transition-guard', this.transitionGuardHandler, true);
    window.addEventListener('ui:hard-reset-input-stack', this.hardResetHandler, true);
    document.addEventListener('keydown', this.globalPToggleHandler, true);

    this.contextUnsub = onContextChange((next) => {
      const previous = this.currentContext;
      this.currentContext = next;
      this.activeRaycastLayers = getContextRaycastLayers(next);
      if (previous !== next && this.isGameplayContext(previous) && this.isGameplayContext(next)) {
        this.armInputGate();
      }
      this.syncPointerLockForContext();
      this.renderDebugOverlay();
    });

    this.syncPointerLockForContext();
    this.renderDebugOverlay();
  }

  setCombatSystem(handler: RoutedInputHandler | undefined): void {
    this.combatSystem = handler;
  }

  setPhysGun(handler: RoutedInputHandler | undefined): void {
    this.physGun = handler;
  }

  setToolbarSystem(handler: RoutedInputHandler | undefined): void {
    this.toolbarSystem = handler;
  }

  setUiManager(handler: RoutedInputHandler | undefined): void {
    this.uiManager = handler;
  }

  setGameModeHandler(handler: RoutedInputHandler | undefined): void {
    this.gameModeHandler = handler;
  }

  getActiveRaycastLayers(): RaycastLayer[] {
    return [...this.activeRaycastLayers];
  }

  getCurrentContext(): InputContext {
    return this.currentContext;
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      context: this.currentContext,
      inputEnabled: this.inputEnabled,
      inputGateUntil: this.inputGateUntil,
      inputGateRemainingMs: Math.max(0, this.inputGateUntil - Date.now()),
      pointerLocked: this.isPointerLocked(),
      hasPlayController: !!this.playController,
    };
  }

  public forceMode(mode: 'editor' | 'play'): void {
    const nextContext: InputContext = mode === 'play' ? 'game' : 'editor';
    this.currentContext = nextContext;
    if (nextContext === 'game' && document.activeElement !== this.canvas) {
      this.canvas.focus();
    }
    setContext(nextContext);
    this.inputEnabled = true;
    this.inputGateUntil = 0;
    if (this.inputGateTimer !== null) {
      window.clearTimeout(this.inputGateTimer);
      this.inputGateTimer = null;
    }
    this.drainPendingPointerState();
    this.syncPointerLockForContext();
    this.renderDebugOverlay();
  }

  isPointerLocked(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  handlePointerLockChange(): void {
    this.playController?.syncPointerLockState?.();
    this.renderDebugOverlay();
  }

  handleKeyDown(event: KeyboardEvent): boolean {
    if (this._keyCount === undefined) this._keyCount = 0;
    this._keyCount++;
    
    // Log every 50th keydown to see activity
    if (this._keyCount % 50 === 0 || event.key === 'w' || event.key === 'a' || event.key === 's' || event.key === 'd') {
      console.log(`[InputRouter.handleKeyDown] key=${event.key}, context=${this.currentContext}, count=${this._keyCount}`);
    }

    if (this.isInputBlocked(event)) {
      return true;
    }

    // CRITICAL FIX: In 'game' context, NEVER block input due to typing target
    // This allows WASD to work even if debug UI inputs have focus
    if (this.currentContext !== 'game' && this.isTypingTarget()) {
      console.warn(`[InputRouter] Keyboard blocked: isTypingTarget=true for key ${event.key}, currentContext=${this.currentContext}`);
      this.renderDebugOverlay();
      return false;
    }

    let handled = false;

    if (this.currentContext === 'editor') {
      handled = this.invoke(this.editorTool?.handleKeyDown, this.editorTool, event)
        || this.invoke(this.editorController?.handleKeyDown, this.editorController, event);
    } else if (this.currentContext === 'game') {
      handled = this.invoke(this.physGun?.handleKeyDown, this.physGun, event)
        || this.invoke(this.interactionSystem?.handleKeyDown, this.interactionSystem, event)
        || this.invoke(this.toolbarSystem?.handleKeyDown, this.toolbarSystem, event)
        || this.invoke(this.gameModeHandler?.handleKeyDown, this.gameModeHandler, event)
        || this.invoke(this.playController?.handleKeyDown, this.playController, event)
        || this.invoke(this.combatSystem?.handleKeyDown, this.combatSystem, event);
    } else if (this.currentContext === 'ui') {
      handled = this.invoke(this.uiManager?.handleKeyDown, this.uiManager, event);
    }

    this.renderDebugOverlay();
    return handled;
  }

  handleKeyUp(event: KeyboardEvent): boolean {
    if (this.isInputBlocked(event)) {
      return true;
    }

    let handled = false;

    if (this.currentContext === 'editor') {
      handled = this.invoke(this.editorTool?.handleKeyUp, this.editorTool, event)
        || this.invoke(this.editorController?.handleKeyUp, this.editorController, event);
    } else if (this.currentContext === 'game') {
      handled = this.invoke(this.gameModeHandler?.handleKeyUp, this.gameModeHandler, event)
        || this.invoke(this.playController?.handleKeyUp, this.playController, event);
    } else if (this.currentContext === 'ui') {
      handled = this.invoke(this.uiManager?.handleKeyUp, this.uiManager, event);
    }

    this.renderDebugOverlay();
    return handled;
  }

  handlePointerDown(event: MouseEvent): boolean {
    if (this.isInputBlocked(event)) {
      return true;
    }

    let handled = false;

    if (this.currentContext === 'ui' || this.isUiTarget(event.target) || this.isPointerBarrierHit(event)) {
      handled = this.invoke(this.uiManager?.handlePointerDown, this.uiManager, event);
      this.renderDebugOverlay();
      return handled || true;
    }

    if (this.currentContext === 'editor') {
      handled = this.invoke(this.editorTool?.handlePointerDown, this.editorTool, event)
        || this.invoke(this.editorGizmo?.handlePointerDown, this.editorGizmo, event)
        || this.invoke(this.editorSelection?.handlePointerDown, this.editorSelection, event)
        || this.invoke(this.editorController?.handlePointerDown, this.editorController, event);
    } else if (this.currentContext === 'game') {
      if (this.invoke(this.physGun?.handlePointerDown, this.physGun, event)) {
        handled = true;
      } else if (this.invoke(this.gameModeHandler?.handlePointerDown, this.gameModeHandler, event)) {
        handled = true;
      } else {
        const playHandled = this.invoke(this.playController?.handlePointerDown, this.playController, event);
        handled = playHandled;

        // ─ POINTER-LOCK: PlayController.handlePointerDown() already handles lock attempts
        // Do NOT call requestPointerLock() directly here - it causes debounce spam
        // Just let PlayController manage its own lock state

        if (!playHandled) {
          handled = this.invoke(this.combatSystem?.handlePointerDown, this.combatSystem, event);
        }
      }
    }

    this.renderDebugOverlay();
    return handled;
  }

  handlePointerMove(event: MouseEvent): boolean {
    if (this.isInputBlocked(event)) {
      return true;
    }

    let handled = false;

    if (this.currentContext === 'ui' || this.isUiTarget(event.target) || this.isPointerBarrierHit(event)) {
      return this.invoke(this.uiManager?.handlePointerMove, this.uiManager, event) || true;
    }

    if (this.currentContext === 'editor') {
      handled = this.invoke(this.editorTool?.handlePointerMove, this.editorTool, event)
        || this.invoke(this.editorGizmo?.handlePointerMove, this.editorGizmo, event)
        || this.invoke(this.editorController?.handlePointerMove, this.editorController, event)
        || this.invoke(this.editorSelection?.handlePointerMove, this.editorSelection, event);
    } else if (this.currentContext === 'game') {
      handled = this.invoke(this.gameModeHandler?.handlePointerMove, this.gameModeHandler, event)
        || this.invoke(this.playController?.handlePointerMove, this.playController, event);
    } else if (this.currentContext === 'ui') {
      handled = this.invoke(this.uiManager?.handlePointerMove, this.uiManager, event);
    }

    return handled;
  }

  handlePointerUp(event: MouseEvent): boolean {
    if (this.isInputBlocked(event)) {
      return true;
    }

    let handled = false;

    if (this.currentContext === 'ui' || this.isUiTarget(event.target) || this.isPointerBarrierHit(event)) {
      return this.invoke(this.uiManager?.handlePointerUp, this.uiManager, event) || true;
    }

    if (this.currentContext === 'editor') {
      handled = this.invoke(this.editorTool?.handlePointerUp, this.editorTool, event)
        || this.invoke(this.editorGizmo?.handlePointerUp, this.editorGizmo, event)
        || this.invoke(this.editorController?.handlePointerUp, this.editorController, event);
    } else if (this.currentContext === 'game') {
      handled = this.invoke(this.gameModeHandler?.handlePointerUp, this.gameModeHandler, event)
        || this.invoke(this.playController?.handlePointerUp, this.playController, event);
    } else if (this.currentContext === 'ui') {
      handled = this.invoke(this.uiManager?.handlePointerUp, this.uiManager, event);
    }

    this.renderDebugOverlay();
    return handled;
  }

  handleDoubleClick(event: MouseEvent): boolean {
    if (this.isInputBlocked(event)) {
      return true;
    }

    let handled = false;

    if (this.currentContext === 'editor' && !this.isUiTarget(event.target) && !this.isPointerBarrierHit(event)) {
      handled = this.invoke(this.editorTool?.handleDoubleClick, this.editorTool, event)
        || this.invoke(this.editorGizmo?.handleDoubleClick, this.editorGizmo, event);
    } else if (this.currentContext === 'ui') {
      handled = this.invoke(this.uiManager?.handleDoubleClick, this.uiManager, event);
    } else if (this.isPointerBarrierHit(event)) {
      handled = this.invoke(this.uiManager?.handleDoubleClick, this.uiManager, event) || true;
    }

    this.renderDebugOverlay();
    return handled;
  }

  handleWheel(event: WheelEvent): boolean {
    if (this.isInputBlocked(event)) {
      return true;
    }

    let handled = false;

    if (this.currentContext === 'ui' || this.isUiTarget(event.target) || this.isPointerBarrierHit(event)) {
      return this.invoke(this.uiManager?.handleWheel, this.uiManager, event) || true;
    }

    if (this.currentContext === 'editor') {
      handled = this.invoke(this.editorTool?.handleWheel, this.editorTool, event)
        || this.invoke(this.editorController?.handleWheel, this.editorController, event);
    } else if (this.currentContext === 'game') {
      handled = this.invoke(this.gameModeHandler?.handleWheel, this.gameModeHandler, event)
        || this.invoke(this.physGun?.handleWheel, this.physGun, event)
        || this.invoke(this.combatSystem?.handleWheel, this.combatSystem, event);
    } else if (this.currentContext === 'ui') {
      handled = this.invoke(this.uiManager?.handleWheel, this.uiManager, event);
    }

    return handled;
  }

  destroy(): void {
    this.contextUnsub?.();
    this.contextUnsub = null;
    this.gameModeHandler = undefined;
    window.removeEventListener('ui:transition-guard', this.transitionGuardHandler, true);
    window.removeEventListener('ui:hard-reset-input-stack', this.hardResetHandler, true);
    document.removeEventListener('keydown', this.globalPToggleHandler, true);
    if (this.inputGateTimer !== null) {
      window.clearTimeout(this.inputGateTimer);
      this.inputGateTimer = null;
    }
    this.overlayEl?.remove();
    this.overlayEl = null;
  }

  private isGameplayContext(context: InputContext): boolean {
    return context === 'editor' || context === 'game';
  }

  private armInputGate(durationMs = 300): void {
    this.inputEnabled = false;
    this.inputGateUntil = Date.now() + durationMs;
    if (this.inputGateTimer !== null) {
      window.clearTimeout(this.inputGateTimer);
    }
    this.inputGateTimer = window.setTimeout(() => {
      this.inputEnabled = true;
      this.inputGateTimer = null;
      this.renderDebugOverlay();
    }, durationMs);
  }

  private isInputBlocked(event: Event): boolean {
    if (this.inputEnabled || Date.now() >= this.inputGateUntil) {
      this.inputEnabled = true;
      return false;
    }

    event.preventDefault();
    event.stopPropagation();
    this.renderDebugOverlay();
    return true;
  }

  private syncPointerLockForContext(): void {
    if (this.currentContext !== 'game') {
      this.playController?.releasePointerLock?.();
    }

    this.playController?.syncPointerLockState?.();
  }

  private drainPendingPointerState(): void {
    // Release pointer lock if not in game context
    this.playController?.releasePointerLock?.();
    this.playController?.syncPointerLockState?.();
    if (typeof document !== 'undefined' && typeof document.exitPointerLock === 'function' && document.pointerLockElement) {
      document.exitPointerLock();
    }

    // CRITICAL: Clear keyboard state from previous context to prevent stale key presses
    // This prevents rapid Ctrl+Shift+WASD from creating inconsistent key state
    // when switching between editor and play modes
    console.warn('[InputRouter] Draining keyboard state for context switch', {
      context: this.currentContext,
      timestamp: Engine?.time?.now?.(),
    });
    
    // Force-clear both controllers' key state
    const editorCtrl = this.editorController as any;
    const playCtrl = this.playController as any;
    
    if (editorCtrl?.keys instanceof Set && editorCtrl.keys.size > 0) {
      console.warn('[InputRouter.drain] Clearing EditorController stale keys', {
        count: editorCtrl.keys.size,
        keys: Array.from(editorCtrl.keys),
      });
      editorCtrl.keys.clear();
    }
    
    if (playCtrl?.keys instanceof Set && playCtrl.keys.size > 0) {
      console.warn('[InputRouter.drain] Clearing PlayController stale keys', {
        count: playCtrl.keys.size,
        keys: Array.from(playCtrl.keys),
      });
      playCtrl.keys.clear();
    }
    
    if (playCtrl?.keyCodes instanceof Set && playCtrl.keyCodes.size > 0) {
      console.warn('[InputRouter.drain] Clearing PlayController stale keyCodes', {
        count: playCtrl.keyCodes.size,
        codes: Array.from(playCtrl.keyCodes),
      });
      playCtrl.keyCodes.clear();
    }
  }

  private isUiTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (target === this.canvas || this.canvas.contains(target)) return false;
    if (target.closest('[data-ui-interactive="true"]')) return true;
    if (target.closest('.editor-dock-layout__panel, .editor-dock-layout__slot--topbar, #editor-menu, #gizmo-mode-indicator')) return true;
    if (target.isContentEditable) return true;

    const interactive = target.closest('button, input, select, textarea, a[href], summary, label, [role="button"], [role="dialog"], [role="menu"], [tabindex]');
    return interactive instanceof HTMLElement;
  }

  private isPointerBarrierHit(event: MouseEvent | WheelEvent): boolean {
    if (typeof document === 'undefined') return false;

    const target = event.target;
    if (target instanceof HTMLElement && target.closest('[data-pointer-barrier="true"]')) {
      return true;
    }

    const barrierElements = document.querySelectorAll<HTMLElement>('[data-pointer-barrier="true"]');
    for (const barrier of barrierElements) {
      if (barrier.offsetParent === null && barrier !== document.body) {
        continue;
      }

      const rect = barrier.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        continue;
      }

      if (
        event.clientX >= rect.left
        && event.clientX <= rect.right
        && event.clientY >= rect.top
        && event.clientY <= rect.bottom
      ) {
        return true;
      }
    }

    return false;
  }

  private isTypingTarget(): boolean {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return false;
    return active.tagName === 'INPUT'
      || active.tagName === 'TEXTAREA'
      || active.isContentEditable;
  }

  private invoke<T extends Event>(
    handler: ((event: T) => InputResult) | undefined,
    scope: RoutedInputHandler | undefined,
    event: T,
  ): boolean {
    if (!handler || !scope) return false;
    try {
      return Boolean(handler.call(scope, event));
    } catch (error) {
      console.error('[InputRouter] Handler error (gracefully caught)', {
        handlerName: handler.name || 'anonymous',
        scopeName: scope.constructor?.name || 'unknown',
        eventType: event.type,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      // Return false instead of propagating - allows input to continue
      return false;
    }
  }

  private mountDebugOverlay(): void {
    if (this.overlayEl) return;

    this.overlayEl = document.createElement('div');
    this.overlayEl.id = 'input-debug-overlay';
    Object.assign(this.overlayEl.style, {
      position: 'fixed',
      top: '12px',
      left: '12px',
      zIndex: '9000',
      pointerEvents: 'none',
      background: 'rgba(10, 10, 10, 0.78)',
      border: '1px solid rgba(80, 80, 80, 0.65)',
      color: '#c0c0c0',
      padding: '6px 8px',
      fontFamily: '"Courier New", monospace',
      fontSize: '10px',
      lineHeight: '1.4',
      letterSpacing: '1px',
    });
    document.body.appendChild(this.overlayEl);
  }

  private renderDebugOverlay(): void {
    if (!this.overlayEl) return;

    this.overlayEl.innerHTML = [
      `context: ${this.currentContext}`,
      `layers: ${this.activeRaycastLayers.length > 0 ? this.activeRaycastLayers.join(', ') : 'none'}`,
      `pointer lock: ${this.isPointerLocked() ? 'locked' : 'unlocked'}`,
      `input gate: ${this.inputEnabled ? 'open' : `${Math.max(0, this.inputGateUntil - Date.now())}ms`}`,
    ].join('<br>');
  }
}
