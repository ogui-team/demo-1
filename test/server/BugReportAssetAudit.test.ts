import { describe, expect, it } from 'vitest';
import {
  BugReportService,
  HttpDiscordWebhook,
  formatBugReportForDiscord,
  type BugReportSink,
} from '../../server/src/gameplay/BugReport';
import { auditAssets, type AssetAuditEntry } from '../../server/src/gameplay/AssetAudit';

describe('BugReportService', () => {
  const memSink = (): { sink: BugReportSink; reports: unknown[] } => {
    const reports: unknown[] = [];
    return { sink: { append: (r) => reports.push(r) }, reports };
  };

  it('appends a report and enforces a per-account rate limit', () => {
    const { sink, reports } = memSink();
    const svc = new BugReportService(sink, { minIntervalMs: 1000, maxDescriptionLength: 1000, now: () => 1000, newId: () => 'b1' });
    const first = svc.submit({ accountId: 'p1', kind: 'bug', title: 'T', description: 'D', severity: 'high' });
    expect(first.ok).toBe(true);
    // immediately again -> rate limited
    const second = svc.submit({ accountId: 'p1', kind: 'bug', title: 'T2', description: 'D2', severity: 'low' });
    expect(second.ok).toBe(false);
    expect(second.reason).toBe('rate_limited');
    expect(reports.length).toBe(1);
  });

  it('rejects empty titles and over-long descriptions', () => {
    const { sink } = memSink();
    const svc = new BugReportService(sink, { minIntervalMs: 0, maxDescriptionLength: 10, now: () => 1, newId: () => 'x' });
    expect(svc.submit({ accountId: 'p', kind: 'bug', title: '  ', description: 'd', severity: 'low' }).reason).toBe('empty_title');
    expect(svc.submit({ accountId: 'p', kind: 'bug', title: 't', description: '0123456789abcdefghij', severity: 'low' }).reason).toBe('description_too_long');
  });
});

describe('HttpDiscordWebhook', () => {
  it('returns false when disabled and when the POST fails', async () => {
    const disabled = new HttpDiscordWebhook({ url: 'https://x', enabled: false }, (async () => new Response('ok', { status: 200 })) as typeof fetch);
    expect(await disabled.send({ content: 'hi' })).toBe(false);

    const failing = new HttpDiscordWebhook({ url: 'https://x', enabled: true }, (async () => { throw new Error('net'); }) as typeof fetch);
    expect(await failing.send({ content: 'hi' })).toBe(false);

    const ok = new HttpDiscordWebhook({ url: 'https://x', enabled: true }, (async () => new Response('ok', { status: 200 })) as typeof fetch);
    expect(await ok.send({ content: 'hi' })).toBe(true);
  });
});

describe('formatBugReportForDiscord', () => {
  it('includes title/severity/account and a stable id', () => {
    const msg = formatBugReportForDiscord({
      id: 'b1', accountId: 'p1', kind: 'bug', title: 'Crash', description: 'd',
      severity: 'critical', at: 1,
    });
    expect(msg).toContain('Crash');
    expect(msg).toContain('CRITICAL');
    expect(msg).toContain('p1');
  });
});

describe('auditAssets', () => {
  const entries: AssetAuditEntry[] = [
    { id: 'a', path: 'a.glb', kind: 'model' },
    { id: 'b', path: 'b.json', kind: 'json' },
  ];
  const opts = (files: Record<string, string>) => ({
    exists: (p: string) => p in files,
    readText: (p: string) => files[p] ?? '',
  });

  it('passes healthy assets', () => {
    const r = auditAssets(entries, opts({ 'a.glb': 'glb-bytes-are-long-enough', 'b.json': '{"x":1,"y":2,"z":3}' }));
    expect(r.ok).toBe(true);
    expect(r.checked).toBe(2);
  });

  it('reports missing files instead of skipping them', () => {
    const r = auditAssets(entries, opts({ 'a.glb': 'glb' }));
    expect(r.ok).toBe(false);
    expect(r.issues.some((i) => i.id === 'b' && i.reason === 'missing')).toBe(true);
  });

  it('reports invalid JSON (NaN is not a JSON literal)', () => {
    const r = auditAssets(entries, opts({ 'a.glb': 'glb-bytes-are-long-enough', 'b.json': '{not json' }));
    expect(r.issues.some((i) => i.id === 'b' && i.reason === 'invalid_json')).toBe(true);

    const r2 = auditAssets(entries, opts({ 'a.glb': 'glb-bytes-are-long-enough', 'b.json': '{"x":NaN}' }));
    expect(r2.issues.some((i) => i.id === 'b' && i.reason === 'invalid_json')).toBe(true);
  });
});
