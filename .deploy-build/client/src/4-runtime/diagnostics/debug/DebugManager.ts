import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { ParameterRegistry, ParameterBinding } from './ParameterBinding';
import { DebugUI } from './DebugUI';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { setContext } from '@engine/1-kernel/core/public-api';

/**
 * Debug Manager
 * Central controller for debugging system
 * Orchestrates parameter binding and UI
 */

export interface DebugManagerConfig {
  enableKeyToggle?: boolean;
  toggleKey?: string;
  enabled?: boolean;
}

export class DebugManager {
  private parameterRegistry: ParameterRegistry;
  private debugUI: DebugUI | null = null;
  private enabled: boolean;
  private toggleKey: string;
  private enableKeyToggle: boolean;
  private keyboardHandler: ((e: KeyboardEvent) => void) | null = null;
  /** Escape-to-close, paired with the toggle handler. */
  private escapeHandler: ((e: KeyboardEvent) => void) | null = null;
  private systemContext: SystemContext | null = null;

  constructor(config: DebugManagerConfig = {}) {
    this.parameterRegistry = new ParameterRegistry();
    this.enabled = config.enabled ?? false;
    // F3, not F1.
    //
    // The badge in the debug panel header has always read "F3" while the
    // handler listened for F1, so the panel advertised a key that did not
    // open it. F1 is also the browser's own help key, which is intercepted
    // before the page sees it in most configurations — meaning the documented
    // default did not merely disagree with the badge, it frequently did not
    // work at all.
    this.toggleKey = config.toggleKey ?? 'F3';
    this.enableKeyToggle = config.enableKeyToggle ?? true;

    this.setupUI();
    this.setupKeyboardToggle();
  }

  /** The key that toggles the debug panel. Single source for the UI badge. */
  getToggleKey(): string {
    return this.toggleKey;
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: false,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'ok',
      active: this.enabled,
      metrics: {
        hasSystemContext: this.systemContext !== null,
        toggleKey: this.toggleKey,
        keyToggleEnabled: this.enableKeyToggle,
        groupCount: this.parameterRegistry.getGroups().length,
        parameterCount: this.parameterRegistry.getGroups().reduce((count, group) => count + group.parameters.length, 0),
      },
    };
  }

  private setupUI(): void {
    this.debugUI = new DebugUI(this.parameterRegistry);
    // The badge in the panel header comes from the same field the keyboard
    // handler compares against, so the advertised key and the working key
    // cannot disagree.
    this.debugUI.setToggleKeyLabel(this.enableKeyToggle ? this.toggleKey : null);
    if (!this.enabled) {
      this.debugUI.hide();
    } else {
      this.debugUI.show();
    }
  }

  private setupKeyboardToggle(): void {
    if (!this.enableKeyToggle) return;

    this.keyboardHandler = (e: KeyboardEvent) => {
      if (e.key === this.toggleKey) {
        this.toggle();
      }
    };

    window.addEventListener('keydown', this.keyboardHandler);

    // Escape closes the panel.
    //
    // Without it the only way out was the same function key that opened it, and
    // that one is F3 — a key the browser, the OS and most laptops reserve. A
    // panel that can be opened but not dismissed is a trap.
    this.escapeHandler = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.enabled) {
        e.preventDefault();
        this.disable();
      }
    };
    window.addEventListener('keydown', this.escapeHandler);
  }

  addParameter(groupName: string, binding: ParameterBinding): void {
    this.parameterRegistry.addParameter(groupName, binding);
    this.refreshUI();
  }

  addGroup(groupName: string): void {
    this.parameterRegistry.addGroup(groupName);
  }

  toggle(): void {
    if (!this.enabled) {
      this.enable();
    } else {
      this.disable();
    }
  }

  enable(): void {
    this.enabled = true;
    setContext('ui');
    if (this.debugUI) {
      this.debugUI.show();
    }
    gameBus.emit('stateMutation', {
      source: 'debugManager',
      path: 'debug.enabled',
      changedCount: 1,
    });
    console.log('[Debug] Debug system enabled');
  }

  disable(): void {
    this.enabled = false;
    if (this.debugUI) {
      this.debugUI.hide();
    }
    // The authoritative context, which already accounts for whether the engine
    // is in play or in the editor. Storing a "previous" value on enable would
    // be the same answer computed earlier and would go stale the moment the mode
    // changed while the panel was open.
    setContext(Engine.getAuthoritativeInputContext());
    gameBus.emit('stateMutation', {
      source: 'debugManager',
      path: 'debug.enabled',
      changedCount: 1,
    });
    console.log('[Debug] Debug system disabled');
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  refreshUI(): void {
    if (this.debugUI) {
      this.debugUI.refresh();
    }
  }

  getRegistry(): ParameterRegistry {
    return this.parameterRegistry;
  }

  destroy(): void {
    if (this.keyboardHandler) {
      window.removeEventListener('keydown', this.keyboardHandler);
      this.keyboardHandler = null;
    }
    // Added alongside the toggle handler in `setupKeyboardToggle`; removing
    // only one of the pair left the other running against a destroyed instance.
    if (this.escapeHandler) {
      window.removeEventListener('keydown', this.escapeHandler);
      this.escapeHandler = null;
    }
    if (this.debugUI) {
      this.debugUI.destroy();
      this.debugUI = null;
    }
    this.parameterRegistry.clear();

    // `enable()` switches the input context to 'ui' so keyboard shortcuts do
    // not reach the game while the panel is open. That switch was never undone,
    // so a destroyed debug manager left the engine in UI context for good — the
    // symptom being that no movement keys did anything, with nothing on screen
    // to explain it.
    //
    // Same restoration as `disable()`, deliberately: the engine's mode is the
    // authority on which context is correct, not a snapshot taken at open time.
    if (this.enabled) {
      this.enabled = false;
      setContext(Engine.getAuthoritativeInputContext());
    }
    this.systemContext = null;
  }
}

let debugManagerInstance: DebugManager | null = null;

export function initDebugManager(config: DebugManagerConfig = {}): DebugManager {
  if (debugManagerInstance) {
    console.warn('[Debug] Debug manager already initialized');
    return debugManagerInstance;
  }

  debugManagerInstance = new DebugManager(config);
  return debugManagerInstance;
}

export function getDebugManager(): DebugManager | null {
  return debugManagerInstance;
}

export function destroyDebugManager(): void {
  if (debugManagerInstance) {
    debugManagerInstance.destroy();
    debugManagerInstance = null;
  }
}

