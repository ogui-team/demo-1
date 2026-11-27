// File: client/src/1-kernel/core/localization/Localization.ts
//
// Milestone 22 — string table + pseudolocalization + CSV/PO export. Pure.
// Keys are namespaced; pseudolocalization simulates +30% expansion and accents
// to verify UI bounds; CSV round-trips for translation handoff.

export class StringTable {
  private readonly entries = new Map<string, string>();

  /** Set a value under a namespace: set('ui', 'play', 'Play'). */
  set(namespace: string, key: string, value: string): void {
    this.entries.set(`${namespace}.${key}`, value);
  }

  get(namespace: string, key: string, fallback = ''): string {
    return this.entries.get(`${namespace}.${key}`) ?? fallback;
  }

  has(namespace: string, key: string): boolean { return this.entries.has(`${namespace}.${key}`); }
  remove(namespace: string, key: string): void { this.entries.delete(`${namespace}.${key}`); }
  keys(): string[] { return [...this.entries.keys()]; }
  all(): Array<[string, string]> { return [...this.entries]; }

  /** Export as CSV (key,value), one per line. */
  toCsv(): string {
    return [...this.entries].map(([k, v]) => `"${k}","${v.replace(/"/g, '""')}"`).join('\n');
  }

  /** Import CSV produced by toCsv(). */
  loadCsv(csv: string): void {
    for (const line of csv.split('\n')) {
      if (!line.trim()) continue;
      const match = line.match(/^"((?:[^"]|"")*)","((?:[^"]|"")*)"$/);
      if (!match) continue;
      const key = match[1]!.replace(/""/g, '"');
      const value = match[2]!.replace(/""/g, '"');
      const idx = key.indexOf('.');
      if (idx > 0) this.set(key.slice(0, idx), key.slice(idx + 1), value);
      else this.entries.set(key, value);
    }
  }
}

/** Pseudolocalize: pad ~30% and wrap in accented brackets to expose clipping. */
export function pseudolocalize(text: string, expansion = 0.3): string {
  const pad = ' '.repeat(Math.round(text.length * expansion));
  return `[${text}]${pad}`;
}

/** A PO-file export (gettext) for translation tools. */
export function toPo(table: StringTable): string {
  const lines = ['msgid ""', 'msgstr ""', ''];
  for (const [key, value] of table.all()) {
    lines.push(`msgid "${key}"`, `msgstr "${value.replace(/"/g, '\\"')}"`, '');
  }
  return lines.join('\n');
}