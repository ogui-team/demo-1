/**
 * 2-systems/minigames/MinigameRegistry.ts
 * Registry of minigame factories.
 *
 * The registry owns the id -> factory mapping only. It does NOT tick, wire, or
 * hold live instances (Doctrine #2: constructed is not wired, wired is not
 * ticked). Unknown ids fail fast — there is no catch-all default to game 0
 * (Doctrine #4).
 */

import type { Minigame, MinigameId, MinigameFactory } from './types';

export class MinigameRegistry {
  private readonly factories = new Map<MinigameId, MinigameFactory>();

  /**
   * Register a factory under `id`. Throws on a duplicate id so a silent
   * clobbering of an existing game stays observable.
   */
  register(id: MinigameId, factory: MinigameFactory): void {
    if (this.factories.has(id)) {
      throw new Error(`[MinigameRegistry] Duplicate minigame registration for id "${id}".`);
    }
    this.factories.set(id, factory);
  }

  unregister(id: MinigameId): boolean {
    return this.factories.delete(id);
  }

  has(id: MinigameId): boolean {
    return this.factories.has(id);
  }

  list(): MinigameId[] {
    return [...this.factories.keys()];
  }

  /**
   * Create a fresh instance of the registered game. Throws on an unknown id —
   * never silently resolves to another game.
   */
  create(id: MinigameId): Minigame {
    const factory = this.factories.get(id);
    if (!factory) {
      throw new Error(
        `[MinigameRegistry] Unknown minigame id "${id}". Registered ids: ${this.list().join(', ') || 'none'}`,
      );
    }
    return factory();
  }

  /** Number of registered games (diagnostics). */
  get size(): number {
    return this.factories.size;
  }
}
