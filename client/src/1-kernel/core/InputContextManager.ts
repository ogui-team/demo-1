/**
 * ─ INPUT-LOCKOUT-MANAGER: Stack-based Pointer Lock Context System
 * 
 * Prevents "Mouse locked/unlocked" spam by maintaining a context stack:
 * - Only the TOP context can request pointerLock
 * - When one context activates, it PAUSES (doesn't delete) the context below
 * - Lock state changesmust pass: currentState !== desiredState check
 * 
 * Stack example: [EDITOR (paused)] → [PLAY (active)] → [UI (hidden)]
 * Only PLAY can request lock when active
 */

import { onContextChange } from './InputContext';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

const INPUT_CONTEXT_MANAGER_DEBUG = false;
function debugInputContextManager(...args: unknown[]): void {
  if (INPUT_CONTEXT_MANAGER_DEBUG) {
    getEngineLogger().debug('InputContextManager', args[0] as string, args.length > 1 ? args.slice(1) : undefined);
  }
}
export type InputContext = 'editor' | 'game' | 'ui' | 'loading';
export type InputFsmState = 'UNFOCUSED' | 'MENU' | 'IN_GAME_LOCKED' | 'IN_GAME_PENDING_CLICK' | 'MODAL';

interface ContextStackEntry {
  context: InputContext;
  isActive: boolean;
  requestedLockState: boolean | null; // null = not requested, true = want lock, false = want unlock
}

// ─ CONTEXT WAIT QUEUE: For operations waiting for context activation
interface ContextWaitPromise {
  context: InputContext;
  resolve: () => void;
  reject: (reason?: unknown) => void;
  timeoutHandle: ReturnType<typeof setTimeout>;
}

export class InputContextManager {
  private contextStack: ContextStackEntry[] = [];
  private currentLockState: boolean = false; // document.pointerLockElement !== null
  private fsmState: InputFsmState = 'MENU';
  private fsmListeners: Array<(state: InputFsmState) => void> = [];
  private lastLockChangeTime = Number.NEGATIVE_INFINITY;
  private readonly MIN_LOCK_CHANGE_INTERVAL_MS = 50; // Debounce lock changes
  private readonly CONTEXT_WAIT_TIMEOUT_MS = 5000; // Max wait time for context
  private contextWaitQueue: ContextWaitPromise[] = [];
  private attachedCanvas: HTMLCanvasElement | null = null;
  private unsubscribeGlobalContext: (() => void) | null = null;

  // Named handler fields, not constructor closures: dispose() must be able
  // to remove exactly what the constructor registered. An anonymous
  // listener can never be unregistered, and this manager is rebuilt per
  // PlayController, so anonymous registration stacked permanently.
  private readonly onPointerLockChange = (): void => {
    this.currentLockState = document.pointerLockElement !== null;
    if (this.currentLockState) {
      if (this.getActiveContext() === 'game') {
        this.setFsmState('IN_GAME_LOCKED');
      }
    } else {
      if (this.fsmState === 'IN_GAME_LOCKED') {
        this.setFsmState('IN_GAME_PENDING_CLICK');
      }
    }
    debugInputContextManager('[InputContextManager] Pointer lock changed', {
      newLockState: this.currentLockState,
      fsmState: this.fsmState,
      timestamp: Date.now(),
      activeContext: this.getActiveContext(),
    });
  };

  private readonly onPointerLockError = (): void => {
    if (this.getActiveContext() === 'game' && this.fsmState !== 'IN_GAME_LOCKED') {
      this.setFsmState('IN_GAME_PENDING_CLICK');
    }
  };

  private readonly onWindowClick = (_event: MouseEvent): void => {
    if (this.fsmState === 'IN_GAME_PENDING_CLICK' && this.getActiveContext() === 'game' && this.attachedCanvas) {
      this.requestPointerLock(this.attachedCanvas);
    }
  };

  private readonly onGlobalContextChange = (next: InputContext): void => {
    debugInputContextManager('[InputContextManager] Global context changed', {
      nextContext: next,
      wasActiveContext: this.getActiveContext(),
    });
    this.setActiveContext(next);
  };

  constructor() {
    // ─ INITIAL STACK: Default contexts in priority order
    this.contextStack = [
      { context: 'editor', isActive: false, requestedLockState: null },
      { context: 'game', isActive: false, requestedLockState: null },
      { context: 'ui', isActive: false, requestedLockState: null },
      { context: 'loading', isActive: false, requestedLockState: null },
    ];

    // ─ LOCK STATE MONITOR: Track actual pointer lock state changes
    if (typeof document !== 'undefined') {
      document.addEventListener('pointerlockchange', this.onPointerLockChange);
      document.addEventListener('pointerlockerror', this.onPointerLockError);

      // User click fallback when pending user interaction
      window.addEventListener('click', this.onWindowClick, true);
    }

    // ─ GLOBAL CONTEXT SYNC: Keep in sync with global InputContext
    this.unsubscribeGlobalContext = onContextChange(this.onGlobalContextChange);
  }

  private getLockTimestamp(): number {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now();
    }
    return Date.now();
  }

  /**
   * Switch to a context, pausing all others
   */
  setActiveContext(context: InputContext): void {
    if (this.getActiveContext() === context) {
      return;
    }

    // Pause all contexts
    for (const entry of this.contextStack) {
      entry.isActive = false;
    }

    // Activate requested context
    const target = this.contextStack.find((e) => e.context === context);
    if (target) {
      target.isActive = true;
      debugInputContextManager('[InputContextManager] Context switched', {
        newActiveContext: context,
        stack: this.contextStack.map((e) => ({ context: e.context, active: e.isActive })),
        timestamp: Date.now(),
      });
      
      // ─ CONTEXT WAIT QUEUE: Notify waiting promises for this context
      this.contextWaitQueue = this.contextWaitQueue.filter((waitPromise) => {
        if (waitPromise.context === context) {
          clearTimeout(waitPromise.timeoutHandle);
          waitPromise.resolve();
          debugInputContextManager('[InputContextManager] Context wait completed', {
            context,
            timestamp: Date.now(),
          });
          return false; // Remove from queue
        }
        return true; // Keep in queue
      });
    }
  }

  /**
   * Get currently active context (top of stack)
   */
  getActiveContext(): InputContext | null {
    const active = this.contextStack.find((e) => e.isActive);
    return active ? active.context : null;
  }

  /**
   * Force-set context without regard for current state
   * ─ MULTIPLAYER SYNC FIX: Used to break deadlock when LIFECYCLE_PLAY_ACTIVE is reached ─
   * This ensures input is never blocked due to stale context state
   */
  forceSetContext(context: InputContext): void {
    getEngineLogger().warn('InputContextManager', '⚠️  forceSetContext called - bypassing normal stack mechanics', {
      targetContext: context,
      previousActiveContext: this.getActiveContext(),
      timestamp: Date.now(),
      reason: 'LIFECYCLE_PLAY_ACTIVE deadlock recovery',
    });

    // Deactivate all contexts
    for (const entry of this.contextStack) {
      entry.isActive = false;
    }

    // Force-activate requested context
    const target = this.contextStack.find((e) => e.context === context);
    if (target) {
      target.isActive = true;
      target.requestedLockState = null;

      debugInputContextManager('[InputContextManager] Context force-set to', {
        context,
        stack: this.contextStack.map((e) => ({ context: e.context, active: e.isActive })),
        timestamp: Date.now(),
      });

      // Notify waiting promises for this context
      this.contextWaitQueue = this.contextWaitQueue.filter((waitPromise) => {
        if (waitPromise.context === context) {
          clearTimeout(waitPromise.timeoutHandle);
          waitPromise.resolve();
          debugInputContextManager('[InputContextManager] Forced context wait completed', {
            context,
            timestamp: Date.now(),
          });
          return false;
        }
        return true;
      });
    }
  }

  /**
   * Request pointer lock for the active context
   * Returns true if lock was requested (not guaranteed to be granted)
   * Returns false gracefully if no active context exists - no crash
   * 
   * ─ SAFE-INPUT-GATING: Graceful failure instead of fatal error ─
   */
  requestPointerLock(canvas: HTMLCanvasElement | null): boolean {
    if (!canvas || !canvas.isConnected) {
      return false;
    }

    const activeContext = this.getActiveContext();
    if (!activeContext) {
      // ─ GRACEFUL FALLBACK: No context active - defer and log instead of crash ─
      if (INPUT_CONTEXT_MANAGER_DEBUG) {
        getEngineLogger().warn('Input', 'Lock deferred: No active context', {
          contextStack: this.contextStack.map((e) => ({ context: e.context, isActive: e.isActive })),
          timestamp: Date.now(),
        });
      }
      return false;
    }

    // ─ LOCK SPAM PREVENTION: Check if lock state change is already in progress
    const now = this.getLockTimestamp();
    if (now - this.lastLockChangeTime < this.MIN_LOCK_CHANGE_INTERVAL_MS) {
      if (INPUT_CONTEXT_MANAGER_DEBUG) {
        getEngineLogger().warn('InputContextManager', 'Lock request rejected: debounced', {
          lastChangeAge: now - this.lastLockChangeTime,
          threshold: this.MIN_LOCK_CHANGE_INTERVAL_MS,
        });
      }
      return false;
    }

    // ─ CRITICAL: Never request if already locked to this canvas
    if (this.currentLockState && document.pointerLockElement === canvas) {
      debugInputContextManager('[InputContextManager] Lock already active, skipping request', {
        context: activeContext,
      });
      return false;
    }

    // ─ REQUEST: Only the active context can request lock
    const entry = this.contextStack.find((e) => e.context === activeContext);
    if (!entry) {
      return false;
    }

    entry.requestedLockState = true;

    debugInputContextManager('[InputContextManager] Pointer lock requested', {
      context: activeContext,
      desiredLockState: true,
      currentLockState: this.currentLockState,
      canvasConnected: canvas?.isConnected,
      timestamp: now,
    });

    try {
      // Detect automation environments
      const isAutomated = (navigator as any).webdriver 
        || (window as any).playwright 
        || (window as any).isCI;
      const isHeadless = /HeadlessChrome/.test(navigator.userAgent);
      
      if (isAutomated || isHeadless) {
        getEngineLogger().warn('InputContextManager', '⚠️  AUTOMATION DETECTED - pointer lock disabled', {
          webdriver: (navigator as any).webdriver,
          playwright: !!(window as any).playwright,
          headless: isHeadless,
          userAgent: navigator.userAgent,
        });
        return false;
      }

      this.attachedCanvas = canvas;
      this.lastLockChangeTime = now;

      const requestResult = (canvas as HTMLCanvasElement & {
        requestPointerLock?: () => void | Promise<void>;
      }).requestPointerLock?.();
      
      // Check lock state immediately after request
      const lockStateAfterRequest = typeof document !== 'undefined' ? document.pointerLockElement : null;
      debugInputContextManager('[InputContextManager] After requestPointerLock() call', {
        context: activeContext,
        pointerLockElement: lockStateAfterRequest ? 'ACQUIRED' : 'NOT_ACQUIRED',
        requestReturned: typeof requestResult === 'undefined' ? 'void' : 'Promise',
      });
      
      if (typeof requestResult === 'object' && requestResult !== null && 'catch' in requestResult) {
        (requestResult as Promise<void>).then(() => {
          debugInputContextManager('[InputContextManager] Pointer lock Promise resolved');
          this.setFsmState('IN_GAME_LOCKED');
        }).catch((error: unknown) => {
          if (INPUT_CONTEXT_MANAGER_DEBUG) {
            getEngineLogger().warn('InputContextManager', 'Pointer lock request rejected by browser', {
              context: activeContext,
              error: error instanceof Error ? error.message : String(error),
            });
          }
          if (this.getActiveContext() === 'game') {
            this.setFsmState('IN_GAME_PENDING_CLICK');
          }
        });
      }
      return true;
    } catch (error: unknown) {
      if (INPUT_CONTEXT_MANAGER_DEBUG) {
        getEngineLogger().warn('InputContextManager', 'Pointer lock request threw', {
          context: activeContext,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (this.getActiveContext() === 'game') {
        this.setFsmState('IN_GAME_PENDING_CLICK');
      }
      return false;
    }
  }

  getFsmState(): InputFsmState {
    return this.fsmState;
  }

  setFsmState(state: InputFsmState): void {
    if (this.fsmState === state) return;
    this.fsmState = state;
    for (const listener of this.fsmListeners) {
      try {
        listener(state);
      } catch (err) {
        getEngineLogger().error('InputContextManager', 'FSM listener threw', err);
      }
    }
  }

  onFsmStateChange(callback: (state: InputFsmState) => void): () => void {
    this.fsmListeners.push(callback);
    return () => {
      this.fsmListeners = this.fsmListeners.filter((l) => l !== callback);
    };
  }

  /**
   * Release pointer lock for the active context
   */
  releasePointerLock(): boolean {
    const activeContext = this.getActiveContext();
    if (!activeContext) {
      return false;
    }

    if (!this.currentLockState) {
      debugInputContextManager('[InputContextManager] Lock already released', {
        context: activeContext,
      });
      return false;
    }

    const now = this.getLockTimestamp();
    if (now - this.lastLockChangeTime < this.MIN_LOCK_CHANGE_INTERVAL_MS) {
      if (INPUT_CONTEXT_MANAGER_DEBUG) {
        getEngineLogger().warn('InputContextManager', 'Release rejected: debounced', {
          lastChangeAge: now - this.lastLockChangeTime,
        });
      }
      return false;
    }

    const entry = this.contextStack.find((e) => e.context === activeContext);
    if (!entry) {
      return false;
    }

    entry.requestedLockState = false;
    this.lastLockChangeTime = now;

    debugInputContextManager('[InputContextManager] Pointer lock released', {
      context: activeContext,
      timestamp: now,
    });

    try {
      document.exitPointerLock();
      return true;
    } catch (error: unknown) {
      getEngineLogger().error('InputContextManager', 'exitPointerLock threw', {
        context: activeContext,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Synchronize lock state from document
   */
  syncLockState(): void {
    const wasLocked = this.currentLockState;
    this.currentLockState = document.pointerLockElement !== null;

    if (wasLocked !== this.currentLockState) {
      debugInputContextManager('[InputContextManager] Lock state synced', {
        previousState: wasLocked,
        currentState: this.currentLockState,
        activeContext: this.getActiveContext(),
        timestamp: Date.now(),
      });
    }
  }

  /**
   * Safe pointer lock - only locks if PLAY context is active
   * This is the recommended method for PlayController integration
   * 
   * ─ SAFE-INPUT-GATING: tryLock() ensures context is verified before locking ─
   */
  tryLock(canvas: HTMLCanvasElement | null): boolean {
    const activeContext = this.getActiveContext();
    
    if (activeContext !== 'game') {
      debugInputContextManager('[InputContextManager] tryLock() deferred: active context is not GAME', {
        currentContext: activeContext,
        contextStack: this.contextStack.slice().reverse(),
        timestamp: Date.now(),
      });
      return false;
    }

    // Safe to request lock - PLAY context is active
    debugInputContextManager('[InputContextManager] tryLock() proceeding - context is GAME', {
      canvasConnected: canvas?.isConnected,
      timestamp: Date.now(),
    });
    return this.requestPointerLock(canvas);
  }

  /**
   * Wait for a specific context to become active
   * Returns a promise that resolves when context is activated or rejects on timeout
   */
  waitForContext(desiredContext: InputContext): Promise<void> {
    // Check if already active
    if (this.getActiveContext() === desiredContext) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      const timeoutHandle = setTimeout(() => {
        // Remove from queue and reject
        this.contextWaitQueue = this.contextWaitQueue.filter((w) => w.timeoutHandle !== timeoutHandle);
        if (INPUT_CONTEXT_MANAGER_DEBUG) {
          getEngineLogger().warn('InputContextManager', 'Context wait timeout', {
            desiredContext,
            actualContext: this.getActiveContext(),
            timeoutMs: this.CONTEXT_WAIT_TIMEOUT_MS,
            timestamp: Date.now(),
          });
        }
        reject(new Error(`Context '${desiredContext}' not activated within ${this.CONTEXT_WAIT_TIMEOUT_MS}ms`));
      }, this.CONTEXT_WAIT_TIMEOUT_MS);

      const waitPromise: ContextWaitPromise = {
        context: desiredContext,
        resolve,
        reject,
        timeoutHandle,
      };
      this.contextWaitQueue.push(waitPromise);

      debugInputContextManager('[InputContextManager] Waiting for context', {
        desiredContext,
        actualContext: this.getActiveContext(),
        timeoutMs: this.CONTEXT_WAIT_TIMEOUT_MS,
        timestamp: Date.now(),
      });
    });
  }

  /**
   * Check if pointer is currently locked
   */
  isPointerLocked(): boolean {
    return this.currentLockState;
  }

  /**
   * Get diagnostics for debugging
   */
  getDiagnostics(): Record<string, unknown> {
    return {
      activeContext: this.getActiveContext(),
      isPointerLocked: this.isPointerLocked(),
      contextStack: this.contextStack.map((e) => ({
        context: e.context,
        isActive: e.isActive,
        requestedLockState: e.requestedLockState,
      })),
      lastLockChangeTime: this.lastLockChangeTime,
      minLockChangeInterval: this.MIN_LOCK_CHANGE_INTERVAL_MS,
      pendingContextWaits: this.contextWaitQueue.length,
    };
  }

  /**
   * Teardown: remove every listener registered in the constructor and reject
   * pending context waits. Without this a rebuilt manager (new
   * PlayController per level cycle) stacks another permanent set of
   * document/window handlers — anonymous closures could never be removed.
   * Idempotent: removeEventListener on an absent handler is a no-op.
   */
  dispose(): void {
    if (typeof document !== 'undefined') {
      document.removeEventListener('pointerlockchange', this.onPointerLockChange);
      document.removeEventListener('pointerlockerror', this.onPointerLockError);
      window.removeEventListener('click', this.onWindowClick, true);
    }
    this.unsubscribeGlobalContext?.();
    this.unsubscribeGlobalContext = null;
    this.attachedCanvas = null;
    this.cleanup();
  }

  /**
   * Cleanup: Cancel all pending context wait promises
   * Call this on destroy or reset
   */
  cleanup(): void {
    debugInputContextManager('[InputContextManager] Cleaning up context wait queue', {
      pendingCount: this.contextWaitQueue.length,
      timestamp: Date.now(),
    });

    for (const waitPromise of this.contextWaitQueue) {
      clearTimeout(waitPromise.timeoutHandle);
      waitPromise.reject(new Error('InputContextManager cleaned up'));
    }
    this.contextWaitQueue = [];
  }
}
