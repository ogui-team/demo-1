/**
 * 4-runtime/lifecycle/ResourceScope.ts
 *
 * Milestone 0.3.1 — formal resource-scope primitive for engine lifecycle
 * hardening (Strangler pattern, Phase 1: zero breakage).
 *
 * A ResourceScope is an IDisposable owner of cleanup callbacks and disposable
 * objects. Cleanup runs in LIFO order (Last In, First Out): resources added
 * last are released first, mirroring natural stack unwinding and letting
 * dependents assume their dependencies are still alive during teardown.
 *
 * Guarantees:
 * - Exception-safe: a throwing cleanup is logged and skipped; the rest run.
 * - Idempotent: dispose() multiple times is a safe no-op.
 * - Add-after-dispose: the resource is disposed immediately (no silent leak).
 * - Hierarchical: createChild() scopes are disposed with the parent.
 *
 * Managed helpers (onDOM / interval / timeout / raf) register the matching
 * browser resource so a disposed scope cannot leave ghost listeners, timers
 * or RAF handles behind — the exact leak classes observed during Play/Editor
 * transitions and soft reloads.
 */

export interface IDisposable {
  dispose(): void;
}

export type CleanupCallback = () => void;

function isDisposable(resource: IDisposable | CleanupCallback): resource is IDisposable {
  return typeof resource === 'object' && resource !== null && typeof resource.dispose === 'function';
}

export class ResourceScope implements IDisposable {
  private cleanups: Array<IDisposable | CleanupCallback> = [];
  private _isDisposed = false;

  get isDisposed(): boolean {
    return this._isDisposed;
  }

  add(resource: IDisposable | CleanupCallback): void {
    if (this._isDisposed) {
      // Scope already torn down: dispose immediately so nothing leaks silently.
      if (isDisposable(resource)) {
        resource.dispose();
      } else {
        resource();
      }
      return;
    }
    this.cleanups.push(resource);
  }

  onDOM<K extends keyof WindowEventMap>(
    target: Window,
    type: K,
    listener: (event: WindowEventMap[K]) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): void;
  onDOM<K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    listener: (event: HTMLElementEventMap[K]) => unknown,
    options?: boolean | AddEventListenerOptions,
  ): void;
  onDOM(target: EventTarget, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void {
    target.addEventListener(type, listener, options);
    this.add(() => target.removeEventListener(type, listener, options));
  }

  interval(handler: () => void, timeoutMs: number): void {
    const id = setInterval(handler, timeoutMs);
    this.add(() => clearInterval(id));
  }

  timeout(handler: () => void, timeoutMs: number): void {
    const id = setTimeout(handler, timeoutMs);
    this.add(() => clearTimeout(id));
  }

  raf(callback: FrameRequestCallback): void {
    const id = requestAnimationFrame(callback);
    this.add(() => cancelAnimationFrame(id));
  }

  createChild(): ResourceScope {
    const child = new ResourceScope();
    this.add(child);
    return child;
  }

  dispose(): void {
    if (this._isDisposed) return;
    this._isDisposed = true;

    while (this.cleanups.length > 0) {
      const resource = this.cleanups.pop() as IDisposable | CleanupCallback;
      try {
        if (isDisposable(resource)) {
          resource.dispose();
        } else {
          resource();
        }
      } catch (error) {
        console.error('[ResourceScope] Error executing cleanup callback:', error);
      }
    }
  }
}
