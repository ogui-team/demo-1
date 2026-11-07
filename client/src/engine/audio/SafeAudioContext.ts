/**
 * SafeAudioContext — singleton gatekeeper for the Web Audio API `AudioContext`.
 *
 * Browsers refuse to start an audio context without a user gesture (autoplay
 * policy). This module constructs the context lazily on first access, leaves
 * it in `suspended` until a real gesture arrives, and installs exactly one
 * `pointerdown`/`keydown` listener pair for the whole application. The first
 * gesture resumes the context and tears the listeners down.
 *
 * Zero dependencies beyond the browser's Web Audio API.
 */

interface UnlockWaiter {
  resolve: () => void;
  reject: (reason: unknown) => void;
}

export class SafeAudioContext {
  private static instance: SafeAudioContext | null = null;

  private readonly audioContext: AudioContext;
  private unlockInstalled = false;
  private unlockHandler: (() => void) | null = null;
  private waiters: UnlockWaiter[] = [];

  private constructor() {
    this.audioContext = new AudioContext();
    if (this.audioContext.state !== 'running') {
      this.installUnlockListeners();
    }
  }

  /** The single shared instance. Constructs the context on first access. */
  static getInstance(): SafeAudioContext {
    if (!SafeAudioContext.instance) {
      SafeAudioContext.instance = new SafeAudioContext();
    }
    return SafeAudioContext.instance;
  }

  /** The underlying `AudioContext`. */
  getContext(): AudioContext {
    return this.audioContext;
  }

  /** Current context state. */
  getState(): AudioContextState {
    return this.audioContext.state;
  }

  /** True while the context is running and audible. */
  isRunning(): boolean {
    return this.audioContext.state === 'running';
  }

  /**
   * Resume the context. Resolves immediately when already running; otherwise
   * attempts `resume()`, which only succeeds inside a user gesture.
   */
  async resume(): Promise<void> {
    if (this.audioContext.state === 'running') return;
    try {
      await this.audioContext.resume();
    } catch (error) {
      console.warn('[SafeAudioContext] resume() rejected:', error);
      throw error;
    }
  }

  /**
   * Promise that resolves once the context is running. While suspended the
   * waiter is parked until the first gesture unlocks the context; on close the
   * waiter rejects.
   */
  whenUnlocked(): Promise<void> {
    if (this.audioContext.state === 'running') return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.installUnlockListeners();
    });
  }

  /** Suspend the context. No-op when already suspended. */
  async suspend(): Promise<void> {
    if (this.audioContext.state === 'suspended') return;
    await this.audioContext.suspend();
  }

  /**
   * Close the context, drop the gate listeners, reject parked waiters and
   * clear the singleton so a fresh context can be constructed later.
   */
  async close(): Promise<void> {
    this.unlockInstalled = false;
    if (this.unlockHandler && typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', this.unlockHandler);
      window.removeEventListener('keydown', this.unlockHandler);
      this.unlockHandler = null;
    }
    this.rejectWaiters(new Error('AudioContext closed'));
    if (this.audioContext.state !== 'closed') {
      await this.audioContext.close();
    }
    SafeAudioContext.instance = null;
  }

  private installUnlockListeners(): void {
    if (this.unlockInstalled || typeof window === 'undefined') return;
    this.unlockInstalled = true;

    const unlock = (): void => {
      this.unlockInstalled = false;
      this.unlockHandler = null;
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointerdown', unlock);
        window.removeEventListener('keydown', unlock);
      }
      void this.resumePending();
    };

    this.unlockHandler = unlock;
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
  }

  private async resumePending(): Promise<void> {
    if (this.audioContext.state === 'running') {
      this.resolveWaiters();
      return;
    }
    if (this.audioContext.state === 'suspended') {
      try {
        await this.audioContext.resume();
      } catch (error) {
        console.warn('[SafeAudioContext] gesture resume() rejected:', error);
      }
    }
    this.resolveWaiters();
  }

  private resolveWaiters(): void {
    const waiters = this.waiters;
    this.waiters = [];
    const ok = this.audioContext.state === 'running';
    for (const waiter of waiters) {
      if (ok) waiter.resolve();
      else waiter.reject(new Error('AudioContext could not be unlocked'));
    }
  }

  private rejectWaiters(reason: unknown): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) {
      waiter.reject(reason);
    }
  }
}
