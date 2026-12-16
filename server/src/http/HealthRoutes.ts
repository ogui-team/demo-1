/**
 * E22: /healthz (liveness) + /readyz (readiness) Express router.
 *
 * /healthz answers 200 while the process is up (no dependency checks — a slow
 * database must not make the orchestrator restart a healthy process).
 * /readyz answers 200 only when every dependency check passes (fail closed),
 * so a load balancer stops sending traffic until the world can serve.
 */

import { Router, type Request, type Response } from 'express';
import { buildLivenessReport, buildReadinessReport, type PersistenceProbe, type ReadinessDeps } from '../gameplay/HealthReadiness';

export interface HealthRouterDeps {
  readonly persistence: PersistenceProbe;
  readonly now?: () => number;
  /** Optional extra readiness checks (e.g. world build) run before answering. */
  readonly extraChecks?: ReadonlyArray<{ name: string; ok: boolean | (() => boolean); detail?: string }>;
}

export function createHealthRouter(deps: HealthRouterDeps): Router {
  const router = Router();
  const readinessDeps: ReadinessDeps = {
    persistence: deps.persistence,
    now: deps.now,
  };

  router.get('/healthz', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(buildLivenessReport(deps.now?.() ?? Date.now()));
  });

  router.get('/readyz', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const checks = [
      ...buildReadinessReport(readinessDeps).checks,
      ...(deps.extraChecks ?? []).map((c) => ({
        name: c.name,
        ok: typeof c.ok === 'function' ? (c.ok as () => boolean)() : c.ok,
        detail: c.detail,
      })),
    ];
    const ready = checks.every((c) => c.ok);
    res.status(ready ? 200 : 503).json({ ready, checks, at: deps.now?.() ?? Date.now() });
  });

  return router;
}
