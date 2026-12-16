/**
 * Bug reports (F8) + Discord webhook bridge (E18).
 *
 * A bug report is rate-limited per account, appended to a NDJSON file, and
 * optionally forwarded to a Discord webhook. The bridge never throws on a failed
 * POST (log-only) and the report file is append-only with a stable schema.
 */

export interface BugReport {
  readonly id: string;
  readonly accountId: string;
  readonly kind: 'bug' | 'feature' | 'performance';
  readonly title: string;
  readonly description: string;
  readonly steps?: string;
  readonly expected?: string;
  readonly actual?: string;
  readonly severity: 'low' | 'medium' | 'high' | 'critical';
  readonly context?: Record<string, string | number | boolean>;
  readonly at: number;
}

export interface BugReportSink {
  append(report: BugReport): void;
}

export interface BugReportOptions {
  readonly minIntervalMs: number;
  readonly maxDescriptionLength: number;
  readonly now?: () => number;
  readonly newId?: () => string;
}

export class BugReportService {
  private readonly lastByAccount = new Map<string, number>();
  private readonly now: () => number;
  private readonly newId: () => string;

  constructor(
    private readonly sink: BugReportSink,
    private readonly options: BugReportOptions,
  ) {
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? (() => `bug_${this.now()}_${Math.random().toString(36).slice(2, 10)}`);
  }

  /** Accepts a report or returns a rejection (rate-limited / too long). */
  submit(input: Omit<BugReport, 'id' | 'at'>, accountId?: string): { ok: boolean; report?: BugReport; reason?: string } {
    const account = accountId ?? input.accountId;
    if (!input.title.trim()) return { ok: false, reason: 'empty_title' };
    if (input.title.length > 200) return { ok: false, reason: 'title_too_long' };
    if (input.description.length > this.options.maxDescriptionLength) return { ok: false, reason: 'description_too_long' };
    if (!['low', 'medium', 'high', 'critical'].includes(input.severity)) return { ok: false, reason: 'bad_severity' };

    const now = this.now();
    const last = this.lastByAccount.get(account) ?? 0;
    if (now - last < this.options.minIntervalMs) return { ok: false, reason: 'rate_limited' };

    const report: BugReport = { ...input, id: this.newId(), accountId: account, at: now };
    this.sink.append(report);
    this.lastByAccount.set(account, now);
    return { ok: true, report };
  }
}

export interface DiscordWebhookConfig {
  readonly url: string;
  readonly enabled: boolean;
}

export interface DiscordWebhook {
  /** Posts to the webhook; resolves false on any failure (never throws). */
  send(payload: { content: string; embeds?: readonly unknown[] }): Promise<boolean>;
}

export class HttpDiscordWebhook implements DiscordWebhook {
  constructor(private readonly config: DiscordWebhookConfig, private readonly fetchImpl: typeof fetch = fetch) {}

  async send(payload: { content: string; embeds?: readonly unknown[] }): Promise<boolean> {
    if (!this.config.enabled) return false;
    try {
      const res = await this.fetchImpl(this.config.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return res.ok;
    } catch {
      return false;
    }
  }
}

export function formatBugReportForDiscord(report: BugReport): string {
  return `**Bug Report** — ${report.severity.toUpperCase()}\n**${report.title}** (by ${report.accountId})\n${report.description}\n<#report:${report.id}>`;
}
