/**
 * E16: hot-reloadable balance overrides (server).
 *
 * Loads DATA_DIR/balance-overrides.json (schema-validated via
 * validateBalanceOverrides), rejects negative/invalid values strictly, and can be
 * re-read without a restart. The admin calls `reload()`; a bad file leaves the
 * previous overrides in place (never a half-applied or negative state).
 */

import { DEFAULT_BALANCE_OVERRIDES, JsonBalanceOverridesStore, validateBalanceOverrides, type BalanceOverrides } from './BalanceAndLedger';

export interface BalanceRuntimeDeps {
  readonly readFile: (path: string) => string;
  readonly writeFile: (path: string, data: string) => void;
}

export class BalanceRuntime {
  private readonly store: JsonBalanceOverridesStore;
  private overrides: BalanceOverrides = DEFAULT_BALANCE_OVERRIDES;
  private readonly path: string;

  constructor(deps: BalanceRuntimeDeps, path: string) {
    this.path = path;
    this.store = new JsonBalanceOverridesStore(deps.readFile, deps.writeFile);
  }

  get current(): BalanceOverrides {
    return this.overrides;
  }

  /** Re-reads and validates the file (async: the store reads via fs). On failure the previous overrides stay. */
  async reload(): Promise<{ ok: boolean; reason?: string }> {
    const result = await this.store.load(this.path);
    if (!result.ok) return { ok: false, reason: result.reason };
    if (result.value) this.overrides = result.value;
    return { ok: true };
  }

  /** Applies a validated override set in memory and persists (async). */
  async apply(overrides: BalanceOverrides): Promise<{ ok: boolean; reason?: string }> {
    const validated = validateBalanceOverrides(overrides);
    if (!validated.ok || !validated.value) return { ok: false, reason: validated.reason };
    const saved = await this.store.save(this.path, validated.value);
    if (!saved.ok) return { ok: false, reason: saved.reason };
    this.overrides = validated.value;
    return { ok: true };
  }
}
