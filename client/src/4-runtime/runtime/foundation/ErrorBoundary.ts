/**
 * The client's error boundary.
 *
 * WHAT IT IS FOR
 * --------------
 * A fatal error in the client used to do exactly nothing useful: the error
 * escaped, the console printed it, and the player was left looking at a frozen
 * frame with no idea whether the game was still running. The boundary turns
 * that into a sequence a player can act on:
 *
 *   1. PAUSE the simulation, so a broken frame does not keep writing state.
 *   2. SAVE the state, so the session is not lost with the crash.
 *   3. SHOW a player-facing panel (*Retry* / *Return to menu*).
 *   4. RE-THROW, so the global handler still fires and the crash is REPORTED.
 *
 * STEP 4 IS THE ONE THAT IS EASY TO GET WRONG
 * --------------------------------------------
 * The re-throw is what keeps the crash report alive. A boundary that catches,
 * recovers and returns has SWALLOWED the failure: the run looks clean, the
 * exit code is zero, and the crash that the whole subsystem exists to catch
 * never reaches the reporter. `handle()` therefore re-throws; `react()` is the
 * non-throwing variant for the callers that must not throw (the global
 * `error` / `unhandledrejection` handlers, where throwing would raise a second
 * uncaught error and loop).
 *
 * THE BOUNDARY DOES NOT OWN THE RECOVERY MECHANISMS
 * --------------------------------------------------
 * It owns the ORDER and the re-throw. Pausing, saving, showing and reporting
 * are the host's business, because each of them reaches a different subsystem:
 * the simulation clock, the save store, the DOM, the crash endpoint. A default
 * that quietly did nothing would be a control that reads nothing — the same
 * shape as a settings switch with no reader.
 *
 * ONE PANEL PER CRASH EPISODE
 * ---------------------------
 * A crash often surfaces more than once: the boundary catches it, re-throws
 * it, and the global handler sees the same error object. The episode flag
 * keeps that from stacking two panels on top of each other, and the
 * `WeakSet` of reported errors keeps it from sending two crash reports for one
 * crash. The episode ends when the player picks a recovery, so the NEXT crash
 * gets its own panel.
 */

import { getEngineTimeScale, setEngineTimeScale } from './GameLoop';

/** What the panel needs to know about the crash it is showing. */
export interface ErrorPanelContext {
  /** The error, normalised to an `Error`. */
  error: Error;
  /** Whether the state was saved before the panel was shown. */
  stateSaved: boolean;
  /** Re-attempt whatever failed. */
  retry: () => Promise<void>;
  /** Take the player back to the main menu. */
  returnToMenu: () => Promise<void>;
}

/** The handle the panel factory returns, so the boundary can close it. */
export interface ErrorPanelHandle {
  hide(): void;
  destroy?(): void;
}

export interface ErrorBoundaryOptions {
  /**
   * Show the player-facing crash UI. REQUIRED: a boundary that cannot tell the
   * player is a boundary that fails silently, which is the failure it exists to
   * prevent.
   */
  showPanel: (context: ErrorPanelContext) => ErrorPanelHandle | void;
  /**
   * Report the crash. REQUIRED for the same reason: the report is the thing
   * that must not be swallowed.
   */
  reportCrash: (error: Error) => void;
  /** Re-attempt whatever failed. Defaults to a resolved no-op. */
  onRetry?: () => void | Promise<void>;
  /** Return the player to the main menu. Defaults to a resolved no-op. */
  onReturnToMenu?: () => void | Promise<void>;
  /**
   * Freeze the simulation. Defaults to the engine's simulation time scale,
   * which is what the admin panel's own Pause uses.
   */
  pauseSimulation?: () => void;
  /** Undo the pause. Defaults to restoring the scale that was in force. */
  resumeSimulation?: () => void;
  /**
   * Persist the state. Defaults to "there is no state store", which the panel
   * reports honestly instead of claiming the progress was saved.
   */
  saveState?: () => boolean;
}

/** Normalise anything that was thrown into an `Error`. */
export function toError(reason: unknown): Error {
  if (reason instanceof Error) {
    return reason;
  }
  return new Error(typeof reason === 'string' ? reason : String(reason));
}

export class ErrorBoundary {
  private readonly options: ErrorBoundaryOptions;
  /** Errors already reported, so one crash is one report. */
  private readonly reported = new WeakSet<object>();
  /** True while a crash panel is on screen. */
  private episodeActive = false;
  /** True while the simulation is frozen by this boundary. */
  private paused = false;
  /** The scale in force before the pause, for the resume. */
  private previousTimeScale: number | null = null;
  /** The panel currently on screen. */
  private panel: ErrorPanelHandle | null = null;

  constructor(options: ErrorBoundaryOptions) {
    this.options = options;
  }

  /**
   * React to a fatal error WITHOUT throwing.
   *
   * Used by the global handlers, where a throw would escape into the event
   * dispatch, raise a second uncaught error and re-enter this method.
   */
  react(reason: unknown): Error {
    const error = toError(reason);
    this.reportOnce(error);

    if (this.episodeActive) {
      // A crash is already on screen. A second panel would stack on the first
      // and a second pause would be a second scale write; the error is still
      // reported above, so it is not lost.
      return error;
    }

    this.episodeActive = true;
    this.pause();
    const stateSaved = this.save();

    try {
      const handle = this.options.showPanel({
        error,
        stateSaved,
        retry: () => this.retry(),
        returnToMenu: () => this.returnToMenu(),
      });
      this.panel = handle ?? null;
    } catch (panelError) {
      // A panel that cannot be built must not replace the crash: the original
      // error is what the player and the reporter need to see.
      console.error('[ErrorBoundary] The crash panel could not be shown:', panelError);
      this.panel = null;
    }

    return error;
  }

  /**
   * React to a fatal error AND re-throw it, so the global handler still fires
   * and the crash is reported.
   */
  handle(reason: unknown): never {
    throw this.react(reason);
  }

  /** True while a crash panel is on screen. */
  isEpisodeActive(): boolean {
    return this.episodeActive;
  }

  /**
   * End the crash episode WITHOUT running a recovery.
   *
   * A client that starts over is a new episode: the old panel is closed and
   * the simulation is unfrozen, so the next crash gets its own panel instead
   * of being swallowed by the previous one.
   */
  reset(): void {
    try {
      if (this.panel?.destroy) {
        this.panel.destroy();
      } else {
        this.panel?.hide();
      }
    } catch (disposeError) {
      console.error('[ErrorBoundary] The crash panel could not be closed:', disposeError);
    }
    this.panel = null;
    this.episodeActive = false;
    this.resume();
  }

  /** True while this boundary has frozen the simulation. */
  isPaused(): boolean {
    return this.paused;
  }

  private reportOnce(error: Error): void {
    if (this.reported.has(error)) {
      return;
    }
    this.reported.add(error);
    try {
      this.options.reportCrash(error);
    } catch (reportError) {
      // A reporter that throws must not take the crash down with it: the
      // panel still has to reach the player.
      console.error('[ErrorBoundary] The crash report could not be sent:', reportError);
    }
  }

  private pause(): void {
    if (this.paused) {
      return;
    }
    this.paused = true;

    if (this.options.pauseSimulation) {
      this.options.pauseSimulation();
      return;
    }

    this.previousTimeScale = getEngineTimeScale();
    setEngineTimeScale(0);
  }

  private resume(): void {
    if (!this.paused) {
      return;
    }
    this.paused = false;

    if (this.options.resumeSimulation) {
      this.options.resumeSimulation();
      return;
    }

    if (this.previousTimeScale !== null) {
      setEngineTimeScale(this.previousTimeScale);
      this.previousTimeScale = null;
    }
  }

  private save(): boolean {
    if (!this.options.saveState) {
      return false;
    }
    try {
      return this.options.saveState() === true;
    } catch (saveError) {
      console.error('[ErrorBoundary] The state could not be saved:', saveError);
      return false;
    }
  }

  /**
   * End the crash episode: close the panel and unfreeze the simulation.
   *
   * Called AFTER a recovery action succeeded. If the action failed the panel
   * stays up and the simulation stays frozen, because a crashed client that
   * resumes running is a crashed client that keeps corrupting state.
   */
  private endEpisode(): void {
    try {
      this.panel?.hide();
    } catch (hideError) {
      console.error('[ErrorBoundary] The crash panel could not be closed:', hideError);
    }
    this.panel = null;
    this.episodeActive = false;
    this.resume();
  }

  private async retry(): Promise<void> {
    try {
      await this.options.onRetry?.();
    } catch (retryError) {
      console.error('[ErrorBoundary] The retry failed:', retryError);
      // Rethrown so the panel can re-enable its button: the failure has to be
      // visible on the screen the player is looking at.
      throw retryError;
    }
    this.endEpisode();
  }

  private async returnToMenu(): Promise<void> {
    try {
      await this.options.onReturnToMenu?.();
    } catch (menuError) {
      console.error('[ErrorBoundary] The return to the menu failed:', menuError);
      throw menuError;
    }
    this.endEpisode();
  }
}

let activeErrorBoundary: ErrorBoundary | null = null;

/** Install the boundary the global handlers use. */
export function setErrorBoundary(boundary: ErrorBoundary | null): void {
  activeErrorBoundary = boundary;
}

/** The installed boundary, or null when none is installed. */
export function getErrorBoundary(): ErrorBoundary | null {
  return activeErrorBoundary;
}
