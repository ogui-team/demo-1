import type { InputContext } from './InputContext';
import { getContext, onContextChange, setContext } from './InputContext';
import { isTextEntryTarget } from '@engine/0-foundation/foundation/Utils';
import { time } from '@engine/0-foundation/foundation/EngineGlobals';
import { isActionBindingActive } from '@engine/0-foundation/foundation/KeybindingStore';
import { isInputTraceLogEnabled } from '@engine/0-foundation/foundation/DiagnosticLogFlags';
import { getContextRaycastLayers, type RaycastLayer } from './RaycastLayers';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

type InputResult = boolean | void;

/** Log every Nth editor pointer event to keep the trace readable. */
const POINTER_TRACE_INTERVAL = 25;

/** Compact, human-readable label for a pointer event target in traces. */
function describeEventTarget(target: EventTarget | null): string {
  if (!(target instanceof HTMLElement)) return String(target);
  const id = target.id ? `#${target.id}` : '';
  const classes = target.classList.length > 0 ? `.${Array.from(target.classList).join('.')}` : '';
  return `${target.tagName.toLowerCase()}${id}${classes}`;
}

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

/**
 * The primary attack trigger, reported as a LEVEL rather than as edges.
 *
 * A dedicated port rather than one more `RoutedInputHandler` slot, and the
 * reason is asymmetry of risk. A press is a `pointerdown` that some handler may
 * legitimately consume — the physgun is grabbing, the play controller is taking
 * pointer lock, the click landed on UI chrome — and those are all cases where
 * the weapon must NOT start firing. A RELEASE has no such consumer. It arrives
 * from outside the canvas when the player drags off the window, from `blur` when
 * the player alt-tabs, from `visibilitychange` when the tab is hidden, and from
 * a context switch that drops pointer lock — and in every one of those the
 * weapon has to stop, immediately, whether or not anything is listening.
 *
 * A `||`-chained routed chain expresses the first rule and actively fights the
 * second: the release would be swallowed by any handler that returned true, and
 * a trigger latched across an alt-tab is a gun that keeps firing into an empty
 * window. So both edges go straight to this sink, and the press is gated
 * separately.
 */
export interface TriggerSink {
  setTriggerHeld(held: boolean): void;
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
  /**
   * Receives the primary trigger level. Separate from `combatSystem` because
   * the release has to be deliverable from window-level events the router never
   * routes; see {@link TriggerSink}.
   */
  triggerSink?: TriggerSink;
  /**
   * The frontier world map (M). Separate from `gameModeHandler` because that
   * slot is OWNED BY RTS — `RTSGamemodeOrchestrator` sets and clears it on mode
   * entry, so claiming it for the map would take the RTS hotkeys away whenever
   * both modes were reachable, and the map would silently stop responding the
   * next time RTS started.
   *
   * A second slot is cheaper than that coupling.
   */
  globalMapHandler?: RoutedInputHandler;
  enableDebugOverlay?: boolean;
}

export class InputRouter {
  private canvas: HTMLCanvasElement;
  private editorTool?: RoutedInputHandler | undefined;
  private editorSelection?: RoutedInputHandler | undefined;
  private editorGizmo?: RoutedInputHandler | undefined;
  private editorController?: RoutedInputHandler | undefined;
  private playController?: (RoutedInputHandler & PointerLockHandler) | undefined;
  private combatSystem?: RoutedInputHandler | undefined;
  private physGun?: RoutedInputHandler | undefined;
  private interactionSystem?: RoutedInputHandler | undefined;
  private toolbarSystem?: RoutedInputHandler | undefined;
  private uiManager?: RoutedInputHandler | undefined;
  private gameModeHandler?: RoutedInputHandler | undefined;
  private globalMapHandler?: RoutedInputHandler | undefined;
  private triggerSink?: TriggerSink | undefined;
  private currentContext: InputContext;
  private activeRaycastLayers: RaycastLayer[];
  private overlayEl: HTMLDivElement | null = null;
  private contextUnsub: (() => void) | null = null;
  private inputEnabled = true;
  private inputGateUntil = 0;
  private inputGateTimer: number | null = null;
  private _keyCount: number | undefined;
  private pointerTraceCount = 0;
  private transitionGuardHandler!: (event: Event) => void;
  private hardResetHandler!: () => void;
  private globalPToggleHandler!: (event: KeyboardEvent) => void;
  private globalMapToggleHandler!: (event: KeyboardEvent) => void;
  private globalPointerUpHandler!: (event: MouseEvent) => void;
  private globalBlurHandler!: () => void;
  private globalVisibilityHandler!: () => void;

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
    this.globalMapHandler    = config.globalMapHandler;
    this.triggerSink         = config.triggerSink;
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

  /**
   * Rebind the routed editor input chain. The live boot path constructs the
   * router before the editor stack exists; without this setter the editor
   * slots stay undefined and editor-context events are dropped on the floor.
   */
  setEditorHandlers(handlers: {
    editorTool?: RoutedInputHandler;
    editorSelection?: RoutedInputHandler;
    editorGizmo?: RoutedInputHandler;
    editorController?: RoutedInputHandler;
  }): void {
    if (handlers.editorTool !== undefined) this.editorTool = handlers.editorTool;
    if (handlers.editorSelection !== undefined) this.editorSelection = handlers.editorSelection;
    if (handlers.editorGizmo !== undefined) this.editorGizmo = handlers.editorGizmo;
    if (handlers.editorController !== undefined) this.editorController = handlers.editorController;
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
      // The binding store owns the key; this handler owns the routing. A
      // literal check here would keep P working after the player moved the
      // toggle elsewhere, which is the same key-ownership split the skill
      // tree and the torch just had.
      if (!isActionBindingActive(event, 'editor_toggle')) {
        return;
      }
      if (this.isTypingTarget()) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      window.dispatchEvent(new CustomEvent('ui:toggle-editor-play'));
    };

    this.globalMapToggleHandler = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.altKey || event.ctrlKey || event.metaKey) {
        return;
      }
      if (!isActionBindingActive(event, 'map')) {
        return;
      }
      // Typing guard, same as the p-toggle: a character named "M" must not open
      // a map over the character sheet.
      if (this.isTypingTarget()) {
        return;
      }
      // The handler itself decides whether the map exists in this mode. A map
      // that consumed the key in the editor and did nothing would make M look
      // broken.
      if (!this.invoke(this.globalMapHandler?.handleKeyDown, this.globalMapHandler, event)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    };

    // ── Trigger release, from OUTSIDE the routed chain ──────────────────────
    // Three cases the routed handlers can never see, and all three end with the
    // player expecting the weapon to have stopped.
    this.globalPointerUpHandler = (event: MouseEvent) => {
      // Primary button only: releasing the right mouse button must not drop a
      // trigger that is still physically down.
      if (event.button !== 0) return;
      this.releaseTrigger();
    };
    this.globalBlurHandler = () => {
      this.releaseTrigger();
    };
    this.globalVisibilityHandler = () => {
      // `document.hidden` is the only reliable signal that the player cannot see
      // the canvas. A `blur` alone fires for devtools, for a permission prompt
      // and for alt-tab, none of which stop the render loop, so a hidden tab is
      // the case that would otherwise keep ticking shots at 60 fps into a
      // background window.
      if (document.hidden) this.releaseTrigger();
    };

    window.addEventListener('ui:transition-guard', this.transitionGuardHandler, true);
    window.addEventListener('ui:hard-reset-input-stack', this.hardResetHandler, true);
    document.addEventListener('keydown', this.globalPToggleHandler, true);
    document.addEventListener('keydown', this.globalMapToggleHandler, true);
    // Capture phase, and on the WINDOW rather than the canvas: the whole point
    // is to catch a release that happens somewhere this router is not listening.
    window.addEventListener('pointerup', this.globalPointerUpHandler, true);
    window.addEventListener('blur', this.globalBlurHandler, true);
    document.addEventListener('visibilitychange', this.globalVisibilityHandler, true);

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

  /**
   * Rebind the routed interact handler (`PickupSystem` on the live route).
   *
   * The `interactionSystem` slot was constructor-only, and the only place that
   * ever passed one was `EngineBootstrapper` — the full-bootstrap path the app
   * does not boot through. So `handleKeyDown`'s `physGun → interactionSystem`
   * chain invoked `undefined`, the chain short-circuited, and E reached neither
   * the toolbar nor combat. The chain itself was correct; the handler was never
   * in it.
   *
   * A setter rather than a constructor argument, for the same reason as
   * `setToolbarSystem`: the live boot path builds the router before the
   * interaction stack exists, and a handler captured at construction would be
   * null forever.
   */
  setInteractionSystem(handler: RoutedInputHandler | undefined): void {
    this.interactionSystem = handler;
  }

  setUiManager(handler: RoutedInputHandler | undefined): void {
    this.uiManager = handler;
  }

  setGameModeHandler(handler: RoutedInputHandler | undefined): void {
    this.gameModeHandler = handler;
  }

  /**
   * Install or clear the world-map key handler.
   *
   * Separate from `setGameModeHandler` because that slot belongs to RTS. See
   * `InputRouterConfig.globalMapHandler` for why sharing it is not safe.
   */
  setGlobalMapHandler(handler: RoutedInputHandler | undefined): void {
    this.globalMapHandler = handler;
  }

  setTriggerSink(sink: TriggerSink | undefined): void {
    // Releasing on rebind is not optional. The outgoing sink may own a latched
    // trigger, and swapping sinks without a release leaves that latch alive in
    // an object nobody will ever clear — which is a weapon that fires on its own
    // for the rest of the session, from a system that is no longer wired up.
    this.releaseTrigger();
    this.triggerSink = sink;
  }

  /**
   * Arms the trigger. Gated by the SAME precedence the shot itself uses.
   *
   * Placed exactly where `combatSystem.handlePointerDown` is reached, which is
   * the point in the chain where the click has survived the physgun, the game
   * mode handler and the play controller. Above that point the click belongs to
   * someone else — a grab, a pointer-lock acquisition, a UI button — and firing
   * on any of them means the player opens a menu with a live weapon.
   *
   * Deliberately NOT `||`-chained on the handler's return value: this is a
   * level, and the click's consumption says nothing about whether the button is
   * down. See {@link TriggerSink}.
   */
  private pressTrigger(): void {
    this.triggerSink?.setTriggerHeld(true);
  }

  /** Drops the trigger. Idempotent, and safe with no sink bound. */
  private releaseTrigger(): void {
    this.triggerSink?.setTriggerHeld(false);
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
      inputGateRemainingMs: Math.max(0, this.inputGateUntil - this.gateNowMs()),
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
    // Gameplay activation must retain capture acquired in the launch gesture.
    this.drainPendingPointerState(nextContext === 'game');
    this.syncPointerLockForContext();
    this.renderDebugOverlay();
  }

  /**
   * Switch into or out of the LOADING input context.
   *
   * While loading, every input event is blocked: no movement, no clicks, no
   * pointer lock changes. This is what keeps a player from driving into a
   * half-built level while `loadMap` is still tearing down the old level and
   * building the new one. The previous context is remembered so `setLoadingContext(false)`
   * restores exactly what was active before the load began.
   */
  private previousContextBeforeLoading: InputContext | null = null;

  public setLoadingContext(loading: boolean): void {
    if (loading) {
      if (this.currentContext === 'loading') return;
      this.previousContextBeforeLoading = this.currentContext;
      this.currentContext = 'loading';
      setContext('loading');
      this.inputEnabled = false;
      this.inputGateUntil = 0;
      if (this.inputGateTimer !== null) {
        window.clearTimeout(this.inputGateTimer);
        this.inputGateTimer = null;
      }
      this.renderDebugOverlay();
      return;
    }
    if (this.currentContext !== 'loading') return;
    const restored = this.previousContextBeforeLoading ?? 'editor';
    this.previousContextBeforeLoading = null;
    this.currentContext = restored;
    setContext(restored);
    this.inputEnabled = true;
    this.inputGateUntil = 0;
    if (this.inputGateTimer !== null) {
      window.clearTimeout(this.inputGateTimer);
      this.inputGateTimer = null;
    }
    this.drainPendingPointerState(restored === 'game');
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

    // While loading, every input event is blocked: no movement, no clicks,
    // no pointer changes. A half-built level must not be driveable.
    if (this.currentContext === 'loading') return true;
    
    // Log every 50th keydown to see activity
    //
    // Gated (default OFF) — this used to fire on EVERY WASD press and once per
    // 50 keys otherwise, which is several lines a second any time the player
    // moves and reads as a stuck key. `?inputtrace=1` (or INPUT_TRACE_LOG=1)
    // restores the stream for a debug session.
    if (isInputTraceLogEnabled() && (this._keyCount % 50 === 0 || event.key === 'w' || event.key === 'a' || event.key === 's' || event.key === 'd')) {
      getEngineLogger().debug('InputRouter.handleKeyDown', `key=${event.key}, context=${this.currentContext}, count=${this._keyCount}`);
    }

    if (this.isInputBlocked(event)) {
      return true;
    }

    // CRITICAL FIX: In 'game' context, NEVER block input due to typing target
    // This allows WASD to work even if debug UI inputs have focus
    if (this.currentContext !== 'game' && this.isTypingTarget()) {
      // Same gate, same reason: one warning per keystroke typed into any
      // non-game input is the loudest line in the console during normal chat.
      if (isInputTraceLogEnabled()) {
        getEngineLogger().warn('InputRouter', `Keyboard blocked: isTypingTarget=true for key ${event.key}, currentContext=${this.currentContext}`);
      }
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
        // combatSystem BEFORE playController — and the order is load-bearing.
        // `PlayController.handleKeyDown` ingests EVERY key it sees (into the
        // sets that drive `getMovementInput`) and then returns `true`
        // unconditionally, so while it sat here it answered `true` for `KeyR`
        // and `combatSystem` — the one handler that knows `tryManualReload` —
        // was never reached: reload was structurally dead in the game context
        // while looking fully wired. `combatSystem` claims only `KeyR` and
        // `Digit1-9` (and returns false for everything else), so placing it
        // first costs playController nothing it reads: every other key still
        // falls through to it exactly as before.
        || this.invoke(this.combatSystem?.handleKeyDown, this.combatSystem, event)
        || this.invoke(this.playController?.handleKeyDown, this.playController, event);
    } else if (this.currentContext === 'ui') {
      handled = this.invoke(this.uiManager?.handleKeyDown, this.uiManager, event);
    }

    this.renderDebugOverlay();
    return handled;
  }

  handleKeyUp(event: KeyboardEvent): boolean {
    if (this.currentContext === 'loading') return true;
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
    if (this.currentContext === 'loading') return true;
    if (this.isInputBlocked(event)) {
      return true;
    }

    let handled = false;

    if (this.shouldRouteToUiManager(event)) {
      handled = this.invoke(this.uiManager?.handlePointerDown, this.uiManager, event);
      this.renderDebugOverlay();
      return handled || true;
    }

    if (this.currentContext === 'editor') {
      handled = this.invoke(this.editorTool?.handlePointerDown, this.editorTool, event)
        || this.invoke(this.editorGizmo?.handlePointerDown, this.editorGizmo, event)
        || this.invoke(this.editorSelection?.handlePointerDown, this.editorSelection, event)
        || this.invoke(this.editorController?.handlePointerDown, this.editorController, event);
      this.traceEditorPointer('pointerdown', event, handled);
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
          // Past the grab and the lock, so this click is a shot. The level goes
          // out regardless of whether `combatSystem` consumed the click, because
          // "handled" is a statement about the EVENT, not about the button.
          if (event.button === 0) this.pressTrigger();
        }
      }
    }

    this.renderDebugOverlay();
    return handled;
  }

  handlePointerMove(event: MouseEvent): boolean {
    if (this.currentContext === 'loading') return true;
    if (this.isInputBlocked(event)) {
      return true;
    }

    let handled = false;

    if (this.shouldRouteToUiManager(event)) {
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
    if (this.currentContext === 'loading') return true;
    if (this.isInputBlocked(event)) {
      return true;
    }

    let handled = false;

    if (this.shouldRouteToUiManager(event)) {
      return this.invoke(this.uiManager?.handlePointerUp, this.uiManager, event) || true;
    }

    if (this.currentContext === 'editor') {
      handled = this.invoke(this.editorTool?.handlePointerUp, this.editorTool, event)
        || this.invoke(this.editorGizmo?.handlePointerUp, this.editorGizmo, event)
        || this.invoke(this.editorController?.handlePointerUp, this.editorController, event);
      this.traceEditorPointer('pointerup', event, handled);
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
    if (this.currentContext === 'loading') return true;
    if (this.isInputBlocked(event)) {
      return true;
    }

    let handled = false;

    if (this.currentContext === 'editor' && !this.shouldRouteToUiManager(event)) {
      handled = this.invoke(this.editorTool?.handleDoubleClick, this.editorTool, event)
        || this.invoke(this.editorGizmo?.handleDoubleClick, this.editorGizmo, event);
    } else if (this.currentContext === 'ui' || this.shouldRouteToUiManager(event)) {
      handled = this.invoke(this.uiManager?.handleDoubleClick, this.uiManager, event) || true;
    }

    this.renderDebugOverlay();
    return handled;
  }

  handleWheel(event: WheelEvent): boolean {
    if (this.currentContext === 'loading') return true;
    if (this.isInputBlocked(event)) {
      return true;
    }

    let handled = false;

    if (this.shouldRouteToUiManager(event)) {
      return this.invoke(this.uiManager?.handleWheel, this.uiManager, event) || true;
    }

    if (this.currentContext === 'editor') {
      handled = this.invoke(this.editorTool?.handleWheel, this.editorTool, event)
        || this.invoke(this.editorController?.handleWheel, this.editorController, event);
    } else if (this.currentContext === 'game') {
      handled = this.invoke(this.gameModeHandler?.handleWheel, this.gameModeHandler, event)
        || this.invoke(this.physGun?.handleWheel, this.physGun, event)
        // The toolbar owns the active slot for every input device. It has to
        // precede combatSystem here, because combatSystem.handleWheel drives
        // the ECS inventory store instead of the toolbar slots and therefore
        // never reaches onActiveSlotChange → WeaponSystem.equip → viewmodel.
        || this.invoke(this.toolbarSystem?.handleWheel, this.toolbarSystem, event)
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
    // Before dropping the reference, not after: the sink is the only thing that
    // can clear a latched trigger, and a router destroyed mid-burst that just
    // forgets its sink leaves the weapon firing for the rest of the page's life.
    this.releaseTrigger();
    this.triggerSink = undefined;
    window.removeEventListener('ui:transition-guard', this.transitionGuardHandler, true);
    window.removeEventListener('ui:hard-reset-input-stack', this.hardResetHandler, true);
    document.removeEventListener('keydown', this.globalPToggleHandler, true);
    // Without this the M handler outlives the router and keeps answering key
    // events for a world that has been torn down — a disposed router that still
    // opens a map over the menu.
    document.removeEventListener('keydown', this.globalMapToggleHandler, true);
    this.globalMapHandler = undefined;
    window.removeEventListener('pointerup', this.globalPointerUpHandler, true);
    window.removeEventListener('blur', this.globalBlurHandler, true);
    document.removeEventListener('visibilitychange', this.globalVisibilityHandler, true);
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

  /** Monotonic clock for gate durations. Wall-clock (Date.now) jumps with
   *  NTP/clock changes and would wedge or skip the gate; durations must be
   *  measured in one monotonic domain — arm, check and diagnostics alike. */
  private gateNowMs(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  private armInputGate(durationMs = 300): void {
    this.inputEnabled = false;
    this.inputGateUntil = this.gateNowMs() + durationMs;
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
    if (this.inputEnabled || this.gateNowMs() >= this.inputGateUntil) {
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

  private drainPendingPointerState(preservePointerLock = false): void {
    // A context switch is a hard stop for held input. `preservePointerLock`
    // deliberately does NOT exempt the trigger: that flag is about keeping
    // pointer CAPTURE across the editor→play switch so the launch gesture is not
    // lost, and a weapon that resumes firing on the far side of it is not what
    // "preserve capture" was ever for.
    this.releaseTrigger();
    if (!preservePointerLock) {
      this.playController?.releasePointerLock?.();
      if (typeof document !== 'undefined' && typeof document.exitPointerLock === 'function' && document.pointerLockElement) {
        document.exitPointerLock();
      }
    }
    this.playController?.syncPointerLockState?.();

    // CRITICAL: Clear keyboard state from previous context to prevent stale key presses
    // This prevents rapid Ctrl+Shift+WASD from creating inconsistent key state
    // when switching between editor and play modes
      getEngineLogger().warn('InputRouter', 'Draining keyboard state for context switch', {
        context: this.currentContext,
        timestamp: time.now(),
      });
    
    // Force-clear both controllers' key state
    const editorCtrl = this.editorController as any;
    const playCtrl = this.playController as any;
    
    if (editorCtrl?.keys instanceof Set && editorCtrl.keys.size > 0) {
      getEngineLogger().warn('InputRouter.drain', 'Clearing EditorController stale keys', {
        count: editorCtrl.keys.size,
        keys: Array.from(editorCtrl.keys),
      });
      editorCtrl.keys.clear();
    }
    
    if (playCtrl?.keys instanceof Set && playCtrl.keys.size > 0) {
      getEngineLogger().warn('InputRouter.drain', 'Clearing PlayController stale keys', {
        count: playCtrl.keys.size,
        keys: Array.from(playCtrl.keys),
      });
      playCtrl.keys.clear();
    }
    
    if (playCtrl?.keyCodes instanceof Set && playCtrl.keyCodes.size > 0) {
      getEngineLogger().warn('InputRouter.drain', 'Clearing PlayController stale keyCodes', {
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

  /**
   * True when the event did not land on the WebGL canvas (or its host overlay).
   *
   * Pure layout wrappers (dock grid, center slot, viewport layer) legitimately
   * become event.target when they are not pointer-events:none. Those must not
   * divert a viewport click into the UI branch, otherwise the active editor
   * tool never sees the click. Only genuine UI chrome is excluded here.
   */
  private isViewportSurfaceTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    if (target === this.canvas || this.canvas.contains(target)) return true;
    return target.closest('.editor-dock-layout__grid, .editor-dock-layout__viewport, .editor-dock-layout__slot, .editor-dock-layout__center-workspace, .editor-dock-layout__center-title, #editor-ui-container') !== null;
  }

  /**
   * Forwarding trace for the editor pointer chain.
   *
   * The whitebox/terrain/texture authoring tools are invoked through a
   * composite chain that silently returns false when no tool is active. Without
   * a record of the routing decision, a left click that "does nothing" is
   * indistinguishable from a click that never reached the tool at all. This
   * throttled trace makes the break point observable in the browser console.
   */
  private traceEditorPointer(phase: 'pointerdown' | 'pointerup', event: MouseEvent, handled: boolean): void {
    if (this.pointerTraceCount % POINTER_TRACE_INTERVAL !== 0) {
      this.pointerTraceCount += 1;
      return;
    }
    this.pointerTraceCount += 1;
    getEngineLogger().debug('InputRouter.editor', `${phase} button=${event.button}`, {
      context: this.currentContext,
      handled,
      onCanvas: event.target === this.canvas,
      target: describeEventTarget(event.target),
      editorToolBound: this.editorTool !== undefined,
    });
  }

  /**
   * Central gate for the UI short-circuit.
   *
   * In the 'ui' context everything goes to the UI manager. In the editor/game
   * contexts a click only goes to the UI manager when it landed on real UI
   * chrome. The pointer-barrier geometry test keeps priority so a canvas-targeted
   * event inside a panel's bounds still belongs to the UI; only the DOM-ancestor
   * test is relaxed for pure layout wrappers, which must not swallow viewport
   * clicks.
   */
  private shouldRouteToUiManager(event: MouseEvent | WheelEvent): boolean {
    if (this.currentContext === 'ui') return true;
    if (this.isPointerBarrierHit(event)) return true;
    if (this.isViewportSurfaceTarget(event.target)) return false;
    return this.isUiTarget(event.target);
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

      // Hidden dock panels retain their layout bounds in play mode, but must
      // not consume mouse movement based on those invisible rectangles.
      const visibility = window.getComputedStyle(barrier).visibility;
      if (visibility === 'hidden' || visibility === 'collapse') {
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

  /**
   * Delegated to the one owner of this question.
   *
   * This was a private copy, and a second consumer needed the same answer — the `P`
   * play/editor toggle in `UICompositionCoordinator`, which is a capture-phase `window`
   * handler and therefore could not be protected by the console stopping propagation on
   * its own input. Two copies of "is the user typing" is how they drift apart, so both
   * now ask the foundation.
   */
  private isTypingTarget(): boolean {
    return isTextEntryTarget();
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
      getEngineLogger().error('InputRouter', 'Handler error (gracefully caught)', {
        handlerName: handler.name || 'anonymous',
        scopeName: scope.constructor?.name || 'unknown',
        eventType: event.type,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        handlerSource: handler.toString().slice(0, 200),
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
      `input gate: ${this.inputEnabled ? 'open' : `${Math.max(0, this.inputGateUntil - this.gateNowMs())}ms`}`,
    ].join('<br>');
  }
}

