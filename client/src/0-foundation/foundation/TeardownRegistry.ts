/**
 * 0-foundation/foundation/TeardownRegistry.ts
 *
 * Lightweight teardown and disposable registry.
 * Zero dependencies on higher engine layers.
 */

import { getEngineLogger } from '../logging/EngineLogger';

export interface DisposableLike {
  dispose(): void;
}

export interface TeardownLike {
  teardown(): void;
}

export interface DestroyLike {
  destroy(): void;
}

export type TeardownTarget = (() => void) | DisposableLike | TeardownLike | DestroyLike;

function hasDispose(target: unknown): target is DisposableLike {
  return typeof target === 'object' && target !== null && 'dispose' in target && typeof (target as { dispose?: unknown }).dispose === 'function';
}

function hasTeardown(target: unknown): target is TeardownLike {
  return typeof target === 'object' && target !== null && 'teardown' in target && typeof (target as { teardown?: unknown }).teardown === 'function';
}

function hasDestroy(target: unknown): target is DestroyLike {
  return typeof target === 'object' && target !== null && 'destroy' in target && typeof (target as { destroy?: unknown }).destroy === 'function';
}

export class TeardownRegistry {
  private readonly teardowns: Array<() => void> = [];
  private disposed = false;

  /** Number of cleanup callbacks still owned by this registry. */
  public get size(): number {
    return this.teardowns.length;
  }

  public register(target: TeardownTarget): () => void {
    if (this.disposed) {
      this.executeTarget(target);
      return () => {};
    }

    const cleanup = () => this.executeTarget(target);
    this.teardowns.push(cleanup);

    return () => {
      const idx = this.teardowns.indexOf(cleanup);
      if (idx !== -1) {
        this.teardowns.splice(idx, 1);
      }
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    while (this.teardowns.length > 0) {
      const cleanup = this.teardowns.pop();
      if (cleanup) {
        try {
          cleanup();
        } catch (e) {
          getEngineLogger().error('TeardownRegistry', 'Error during teardown execution:', e);
        }
      }
    }
  }

  private executeTarget(target: TeardownTarget): void {
    try {
      if (typeof target === 'function') {
        target();
      } else if (hasDispose(target)) {
        target.dispose();
      } else if (hasTeardown(target)) {
        target.teardown();
      } else if (hasDestroy(target)) {
        target.destroy();
      }
    } catch (e) {
      getEngineLogger().error('TeardownRegistry', 'Error executing teardown target:', e);
    }
  }
}
