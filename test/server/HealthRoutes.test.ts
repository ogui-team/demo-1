import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { createHealthRouter } from '../../server/src/http/HealthRoutes';

async function withServer(
  persistence: { isHealthy: () => boolean; ping: () => Promise<boolean> },
  fn: (base: string) => Promise<void>,
): Promise<void> {
  const app = (await import('express')).default();
  app.use('/healthz', createHealthRouter({ persistence }));
  const http = createServer(app);
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
  const addr = http.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => http.close(() => resolve()));
  }
}

const getJson = async (url: string) => {
  const res = await fetch(url);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe('/healthz + /readyz (E22 wiring)', () => {
  it('/healthz is 200 even when persistence is down (liveness only)', async () => {
    await withServer({ isHealthy: () => false, ping: async () => false }, async (base) => {
      const r = await getJson(`${base}/healthz/healthz`);
      expect(r.status).toBe(200);
      expect(r.body.status).toBe('ok');
    });
  });

  it('/readyz is 200 when persistence is healthy and 503 otherwise', async () => {
    await withServer({ isHealthy: () => true, ping: async () => true }, async (base) => {
      const r = await getJson(`${base}/healthz/readyz`);
      expect(r.status).toBe(200);
      expect(r.body.ready).toBe(true);
    });
    await withServer({ isHealthy: () => false, ping: async () => false }, async (base) => {
      const r = await getJson(`${base}/healthz/readyz`);
      expect(r.status).toBe(503);
      expect(r.body.ready).toBe(false);
      const persistence = (r.body.checks as Array<{ name: string; ok: boolean }>).find((c) => c.name === 'persistence');
      expect(persistence?.ok).toBe(false);
    });
  });

  it('/readyz runs extra checks and fails closed when one fails', async () => {
    const app = (await import('express')).default();
    app.use('/healthz', createHealthRouter({
      persistence: { isHealthy: () => true, ping: async () => true },
      extraChecks: [{ name: 'world', ok: () => false, detail: 'build stalled' }],
    }));
    const http = createServer(app);
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const addr = http.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    try {
      const r = await getJson(`http://127.0.0.1:${port}/healthz/readyz`);
      expect(r.status).toBe(503);
      const world = (r.body.checks as Array<{ name: string; ok: boolean }>).find((c) => c.name === 'world');
      expect(world?.ok).toBe(false);
    } finally {
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  });
});
