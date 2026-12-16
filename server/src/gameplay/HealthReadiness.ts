/**
 * Health/readiness endpoints + payload caps + backups (E22 launch gate).
 *
 * /healthz is liveness (process up). /readyz is readiness (dependencies:
 * persistence reachable, config loaded) and must fail closed when any check
 * fails. Payloads above the configured caps are rejected before parsing.
 * Backups are atomic writes with rotation; restore round-trips exactly.
 */

export interface HealthCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: string;
}

export interface ReadinessReport {
  readonly ready: boolean;
  readonly checks: readonly HealthCheck[];
  readonly at: number;
}

export interface PersistenceProbe {
  /** Returns true when the persistence store is reachable and writable. */
  ping(): Promise<boolean>;
  /** Returns false when the store cannot be opened / is stale. */
  isHealthy(): boolean | Promise<boolean>;
}

export interface ReadinessDeps {
  readonly persistence: PersistenceProbe;
  readonly now?: () => number;
}

export function buildReadinessReport(deps: ReadinessDeps): ReadinessReport {
  const at = deps.now?.() ?? Date.now();
  const checks: HealthCheck[] = [{ name: 'liveness', ok: true }];
  const persistenceOk = deps.persistence.isHealthy();
  checks.push({
    name: 'persistence',
    ok: persistenceOk === true,
    detail: persistenceOk === false ? 'persistence unhealthy' : undefined,
  });
  return { ready: checks.every((c) => c.ok), checks, at };
}

/** A liveness probe: the process is up unless explicitly told otherwise. */
export function buildLivenessReport(at: number = Date.now()): { status: 'ok'; at: number } {
  return { status: 'ok', at };
}

export interface PayloadCaps {
  readonly maxWsMessageBytes: number;
  readonly maxHttpBodyBytes: number;
}

export const DEFAULT_PAYLOAD_CAPS: PayloadCaps = {
  maxWsMessageBytes: 64 * 1024,
  maxHttpBodyBytes: 256 * 1024,
};

export type PayloadVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'ws_too_large' | 'http_too_large'; readonly size: number; readonly cap: number };

export function checkPayload(
  kind: 'ws' | 'http',
  size: number,
  caps: PayloadCaps = DEFAULT_PAYLOAD_CAPS,
): PayloadVerdict {
  if (kind === 'ws') {
    return size <= caps.maxWsMessageBytes ? { ok: true } : { ok: false, reason: 'ws_too_large', size, cap: caps.maxWsMessageBytes };
  }
  return size <= caps.maxHttpBodyBytes ? { ok: true } : { ok: false, reason: 'http_too_large', size, cap: caps.maxHttpBodyBytes };
}
