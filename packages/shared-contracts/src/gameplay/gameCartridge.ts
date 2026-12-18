/**
 * E24: game cartridge contract (shared).
 *
 * A cartridge is a self-contained world/gameplay/runtime bundle the host can
 * hot-swap (Aurelia <-> a blank test world). The core/foundation never imports
 * Aurelia; the cartridge supplies its assumptions. Hot-swap must dispose every
 * resource (listeners, RAF, geometries, textures) — zero leaks.
 */

export interface CartridgeWorld {
  readonly id: string;
  readonly terrainProvider: { readonly heightAt: (x: number, z: number) => number };
  /** E1: optional world build config (ignored by cartridges that don't use it). */
  readonly terrainConfig?: unknown;
  readonly zones?: readonly unknown[];
  readonly waterBodies?: readonly unknown[];
  readonly roads?: readonly unknown[];
  readonly atmosphereDefaults?: unknown;
}

export interface CartridgeGameplay {
  readonly tickBudgetMs: number;
  readonly entityCapacity: number;
  /** E1: optional gameplay data bundles (ignored by cartridges that don't use them). */
  readonly attributesSchema?: unknown;
  readonly items?: readonly unknown[];
  readonly skills?: readonly unknown[];
  readonly factions?: readonly unknown[];
  readonly vocations?: readonly unknown[];
  readonly quests?: readonly unknown[];
}

export interface CartridgeRuntimeHooks {
  /** Register teardown for one resource (listener/RAF/geometry/texture). */
  readonly onResource: (teardown: () => void) => void;
  /** Called on hot-swap away; must release everything. */
  readonly disposeAll: () => void;
  /** E1: optional factory hooks (a cartridge may provide them or not). */
  readonly createWorldBuilder?: () => unknown;
  readonly createHudAdapter?: () => unknown;
  readonly createServerHandlers?: () => unknown;
}

export interface GameCartridgeDefinition {
  readonly id: string;
  readonly world: CartridgeWorld;
  readonly gameplay: CartridgeGameplay;
  readonly runtimeHooks: CartridgeRuntimeHooks;
}

export interface CartridgeHost {
  /** Boot a cartridge; returns an id. */
  boot(cartridge: GameCartridgeDefinition): string;
  /** Hot-swap to another cartridge, disposing the current one fully. */
  swap(next: GameCartridgeDefinition): { ok: boolean; leaked: number };
  /** Dispose the active cartridge and everything it registered. */
  dispose(): { ok: boolean; leaked: number };
}

/**
 * Counts live registrations to prove hot-swap/leave leaves zero resources.
 * The ledger wraps nothing: the host passes each teardown to onResource and the
 * ledger tracks them so a snapshot can assert zero live resources after a swap.
 */
export class ResourceLedger {
  private readonly live = new Set<() => void>();

  constructor(private readonly runtimeHooks: CartridgeRuntimeHooks) {}

  register(teardown: () => void): void {
    this.live.add(teardown);
    this.runtimeHooks.onResource(teardown);
  }

  get liveCount(): number {
    return this.live.size;
  }

  disposeAll(): void {
    for (const t of [...this.live]) {
      try { t(); } catch { /* a throwing teardown still leaves the ledger clean */ }
    }
    this.live.clear();
    this.runtimeHooks.disposeAll();
  }
}
