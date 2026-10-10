import { logEvent } from '@engine/1-kernel/core/public-api';

// Some DOM library versions omit the optional mobile orientation lock API.
type LockableOrientation = ScreenOrientation & {
  lock?: (orientation: 'portrait' | 'landscape' | 'any') => Promise<void>;
};
type FullscreenDocument = Document & {
  mozFullScreenElement?: Element | null;
  webkitFullscreenElement?: Element | null;
  msFullscreenElement?: Element | null;
};

/**
 * Display controller for fullscreen and screen orientation management
 * 
 * This service provides safe wrappers around browser Fullscreen and Screen Orientation APIs.
 * It handles user gesture requirements and browser compatibility.
 */
export class DisplayController {
  private readonly canvas: HTMLCanvasElement | null;
  private lockedOrientation: LockableOrientation | null = null;

  constructor(canvas?: HTMLCanvasElement) {
    this.canvas = canvas || (typeof document !== 'undefined' ? document.querySelector('canvas[data-engine-canvas="true"]') : null);
  }

  /**
   * Request fullscreen mode for the canvas
   * @returns Promise<void> resolves when fullscreen is active or rejected if failed
   */
  async requestFullscreen(): Promise<void> {
    if (!this.canvas) {
      logEvent('display.fullscreen_failed', 'no canvas available', { reason: 'no_canvas' });
      return;
    }

    if (typeof this.canvas.requestFullscreen !== 'function') {
      logEvent('display.fullscreen_failed', 'Fullscreen API unavailable', { reason: 'not_supported' });
      return;
    }

    try {
      await this.canvas.requestFullscreen();
      logEvent('display.fullscreen_success', 'fullscreen active');
    } catch (error) {
      logEvent('display.fullscreen_failed', 'fullscreen request rejected', {
        reason: (error as Error).message,
        name: (error as Error).name 
      });
      // Common errors: NotAllowedError (user gesture required), NotSupportedError
      throw error;
    }
  }

  /**
   * Exit fullscreen mode
   * @returns Promise<void>
   */
  async exitFullscreen(): Promise<void> {
    if (typeof document === 'undefined' || typeof document.exitFullscreen !== 'function') {
      return;
    }

    try {
      await document.exitFullscreen();
      logEvent('display.fullscreen_exit', 'Exited fullscreen');
    } catch (error) {
      logEvent('display.fullscreen_exit_failed', 'Fullscreen exit rejected', { reason: String(error) });
      throw error;
    }
  }

  /** Check standard and legacy fullscreen state. */
  isFullscreen(): boolean {
    if (typeof document === 'undefined') return false;
    const doc = document as FullscreenDocument;
    return !!(doc.fullscreenElement || doc.mozFullScreenElement ||
      doc.webkitFullscreenElement || doc.msFullscreenElement);
  }

  /** Lock orientation; auto permits any orientation. Unsupported browsers are a no-op. */
  async lockOrientation(orientation: 'portrait' | 'landscape' | 'auto' = 'auto'): Promise<void> {
    const target = typeof screen === 'undefined' ? undefined : screen.orientation as LockableOrientation | undefined;
    if (typeof target?.lock !== 'function') {
      logEvent('display.orientation_lock_failed', 'Orientation lock unavailable', { reason: 'not_supported' });
      return;
    }

    try {
      await target.lock(orientation === 'auto' ? 'any' : orientation);
      this.lockedOrientation = target;
      logEvent('display.orientation_lock_success', 'Orientation lock requested', { orientation });
    } catch (error) {
      logEvent('display.orientation_lock_failed', 'Orientation lock rejected', { reason: String(error), orientation });
      throw error;
    }
  }

  /** Release the orientation lock through the Screen Orientation API. */
  async unlockOrientation(): Promise<void> {
    const target = typeof screen === 'undefined' ? undefined : screen.orientation;
    if (typeof target?.unlock !== 'function') {
      logEvent('display.orientation_unlock_failed', 'Orientation unlock unavailable', { reason: 'not_supported' });
      return;
    }

    try {
      target.unlock();
      this.lockedOrientation = null;
      logEvent('display.orientation_unlock_success', 'Orientation unlocked');
    } catch (error) {
      logEvent('display.orientation_unlock_failed', 'Orientation unlock rejected', { reason: String(error) });
      throw error;
    }
  }

  /** Tracks this controller's successful request, not browser-initiated lock changes. */
  isOrientationLocked(): boolean {
    return typeof screen !== 'undefined' && this.lockedOrientation !== null &&
      this.lockedOrientation === screen.orientation;
  }
}