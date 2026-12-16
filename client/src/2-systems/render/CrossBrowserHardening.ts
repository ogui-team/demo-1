/**
 * Cross-browser hardening (E21).
 *
 * - WebGL context loss/restored shows a reconnect banner instead of a white
 *   screen; the handler is idempotent and exposes a small state the UI reads.
 * - The AudioContext is unlocked on the first user gesture (Safari/Chrome autoplay
 *   policy), not at load.
 * - UI scale is clamped to 85–125%, with high-contrast mode for telegraphs/loot.
 */

export type BrowserContextStatus = 'running' | 'lost' | 'restored';

export interface ContextLossState {
  status: BrowserContextStatus;
  /** How many times a loss has been observed (for diagnostics). */
  losses: number;
}

export interface ContextLossHandlers {
  onLost(): void;
  onRestored(): void;
}

/**
 * Wires the two canvas listeners. Returns a teardown that removes both.
 * `onLost` is the banner trigger; `preventDefault` is required for restore.
 */
export function attachContextLossHandlers(
  canvas: { addEventListener: (t: string, fn: EventListener) => void; removeEventListener: (t: string, fn: EventListener) => void },
  handlers: ContextLossHandlers,
): () => void {
  const onLost = (event: Event): void => {
    // Keep the context restorable.
    event.preventDefault();
    handlers.onLost();
  };
  const onRestored = (): void => handlers.onRestored();

  canvas.addEventListener('webglcontextlost', onLost as EventListener);
  canvas.addEventListener('webglcontextrestored', onRestored as EventListener);

  return () => {
    canvas.removeEventListener('webglcontextlost', onLost as EventListener);
    canvas.removeEventListener('webglcontextrestored', onRestored as EventListener);
  };
}

/** Tracks loss/restore and never double-counts a restore as a new loss. */
export class ContextLossTracker {
  readonly state: ContextLossState = { status: 'running', losses: 0 };
  private restoredFromLoss = false;

  markLost(): void {
    if (this.state.status === 'lost') return;
    this.state.status = 'lost';
    this.state.losses += 1;
    this.restoredFromLoss = false;
  }

  markRestored(): void {
    if (this.state.status !== 'lost') return;
    this.state.status = 'restored';
    this.restoredFromLoss = true;
  }

  /** After restore, settle back to running so the banner can be hidden. */
  settle(): void {
    if (this.restoredFromLoss) this.state.status = 'running';
  }
}

export class AudioUnlock {
  private unlocked = false;

  /**
   * Calls `unlock` at most once, on the first user gesture. The caller wires this
   * to its first pointerdown/keydown; autoplay policies require the gesture.
   */
  onGesture(unlock: () => void): void {
    if (this.unlocked) return;
    this.unlocked = true;
    unlock();
  }

  get isUnlocked(): boolean {
    return this.unlocked;
  }
}

export const UI_SCALE_MIN = 0.85;
export const UI_SCALE_MAX = 1.25;

/** Clamp a requested UI scale into the supported band. */
export function clampUiScale(scale: number): number {
  if (Number.isNaN(scale)) return 1;
  return Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, scale));
}

export function isHighContrastActive(settings: { readonly highContrast?: boolean }): boolean {
  return settings.highContrast === true;
}
