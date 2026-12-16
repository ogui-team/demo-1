/**
 * Asset audit (E18).
 *
 * Checks a manifest of model/reference entries against the filesystem: the file
 * must exist, be a plausible non-empty asset, and (for JSON) parse without NaN
 * in numeric leaves. Missing entries are reported, never silently skipped — the
 * audit is a gate, so absence must be observable.
 */

export interface AssetAuditEntry {
  readonly id: string;
  readonly path: string;
  readonly kind: 'model' | 'json' | 'texture';
}

export interface AssetAuditIssue {
  readonly id: string;
  readonly path: string;
  readonly reason: 'missing' | 'empty' | 'invalid_json' | 'nan_in_json' | 'too_small';
}

export interface AssetAuditOptions {
  readonly exists: (path: string) => boolean;
  readonly readText: (path: string) => string;
  readonly minBytes?: number;
}

export interface AssetAuditResult {
  readonly ok: boolean;
  readonly issues: readonly AssetAuditIssue[];
  readonly checked: number;
}

function hasNaN(value: unknown): boolean {
  if (typeof value === 'number') return Number.isNaN(value);
  if (Array.isArray(value)) return value.some(hasNaN);
  if (value && typeof value === 'object') return Object.values(value).some(hasNaN);
  return false;
}

export function auditAssets(entries: readonly AssetAuditEntry[], options: AssetAuditOptions): AssetAuditResult {
  const minBytes = options.minBytes ?? 16;
  const issues: AssetAuditIssue[] = [];
  for (const entry of entries) {
    if (!options.exists(entry.path)) {
      issues.push({ id: entry.id, path: entry.path, reason: 'missing' });
      continue;
    }
    const text = options.readText(entry.path);
    if (text.length === 0) {
      issues.push({ id: entry.id, path: entry.path, reason: 'empty' });
      continue;
    }
    if (entry.kind === 'json') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        issues.push({ id: entry.id, path: entry.path, reason: 'invalid_json' });
        continue;
      }
      if (hasNaN(parsed)) issues.push({ id: entry.id, path: entry.path, reason: 'nan_in_json' });
    }
    if (text.length < minBytes && entry.kind !== 'texture') {
      issues.push({ id: entry.id, path: entry.path, reason: 'too_small' });
    }
  }
  return { ok: issues.length === 0, issues, checked: entries.length };
}
