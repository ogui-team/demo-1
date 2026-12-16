/**
 * Kill-switches + maintenance drain (E17).
 *
 * Server feature flags are runtime kill-switches keyed by a stable id. Each
 * switch can be flipped without a restart, is audited, and unknown keys are
 * rejected (no silent no-op — a typo must be observable). The drain shuts the
 * server down gracefully: it stops accepting, lets in-flight work finish up to a
 * deadline, then force-closes.
 */

export type FlagScope = 'global' | 'per_account' | 'per_player';

export interface FeatureFlag {
  readonly id: string;
  readonly scope: FlagScope;
  readonly description: string;
  readonly enabled: boolean;
}

export interface FlagAuditEntry {
  readonly at: number;
  readonly id: string;
  readonly enabled: boolean;
  readonly actor: string;
}

export interface FeatureFlagStore {
  get(id: string): FeatureFlag | null;
  set(id: string, enabled: boolean, actor: string, at?: number): FeatureFlag | null;
  list(): readonly FeatureFlag[];
  audit(): readonly FlagAuditEntry[];
  /** Counts of enabled flags by scope (for the admin monitor). */
  enabledByScope(): Record<string, number>;
}

const SEED_FLAGS: readonly FeatureFlag[] = [
  { id: 'mythic_plus', scope: 'global', description: 'Mythic+ infinite scaling', enabled: true },
  { id: 'guild_vault', scope: 'global', description: 'Guild vault deposits', enabled: true },
  { id: 'community_events', scope: 'global', description: 'GM community events', enabled: true },
  { id: 'new_player_guest_entry', scope: 'global', description: 'Guest entry in the first 60 seconds', enabled: true },
  { id: 'pvp_risk_zones', scope: 'global', description: 'PvP risk zones', enabled: true },
  { id: 'mob_spawning', scope: 'global', description: 'Mob spawning (drain target)', enabled: true },
];

export class InMemoryFeatureFlagStore implements FeatureFlagStore {
  private readonly flags = new Map<string, FeatureFlag>(SEED_FLAGS.map((f) => [f.id, f]));
  private readonly auditLog: FlagAuditEntry[] = [];

  get(id: string): FeatureFlag | null {
    return this.flags.get(id) ?? null;
  }

  set(id: string, enabled: boolean, actor: string, at: number = Date.now()): FeatureFlag | null {
    const existing = this.flags.get(id);
    if (!existing) return null; // unknown key: reject, do not create silently
    const next: FeatureFlag = { ...existing, enabled };
    this.flags.set(id, next);
    this.auditLog.push({ at, id, enabled, actor });
    return next;
  }

  list(): readonly FeatureFlag[] {
    return [...this.flags.values()];
  }

  audit(): readonly FlagAuditEntry[] {
    return [...this.auditLog];
  }

  enabledByScope(): Record<string, number> {
    const out: Record<string, number> = { global: 0, per_account: 0, per_player: 0 };
    for (const f of this.flags.values()) if (f.enabled) out[f.scope] = (out[f.scope] ?? 0) + 1;
    return out;
  }
}

/**
 * Graceful drain: run `onClose` for each active resource, awaiting up to
 * `deadlineMs`; then force-close whatever is still open and report how long it
 * took. `onClose` may be sync or async. Never hangs past the deadline.
 */
export interface DrainTarget {
  readonly id: string;
  readonly close: () => void | Promise<void>;
}

export interface DrainResult {
  readonly drained: string[];
  readonly forced: string[];
  readonly elapsedMs: number;
}

export async function drainServer(
  targets: readonly DrainTarget[],
  deadlineMs: number,
  now: () => number = Date.now,
): Promise<DrainResult> {
  const t0 = now();
  const drained: string[] = [];
  const forced: string[] = [];
  const pending = [...targets];

  while (pending.length > 0) {
    const remaining = deadlineMs - (now() - t0);
    if (remaining <= 0) {
      forced.push(...pending.map((t) => t.id));
      break;
    }
    // Close up to the first target that finishes within the remaining budget.
    const target = pending.shift()!;
    try {
      await Promise.race([
        Promise.resolve(target.close()),
        new Promise((_resolve, reject) => setTimeout(() => reject(new Error('drain_deadline')), remaining)),
      ]);
      drained.push(target.id);
    } catch {
      forced.push(target.id);
    }
  }

  return { drained, forced, elapsedMs: now() - t0 };
}
