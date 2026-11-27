// @vitest-environment happy-dom
//
// Milestone 22 — string table, pseudolocalization, CSV/PO round-trip.

import { describe, expect, it } from 'vitest';
import { StringTable, pseudolocalize, toPo } from '@engine/1-kernel/core/public-api';

describe('Localization', () => {
  it('stores and reads namespaced values', () => {
    const t = new StringTable();
    t.set('ui', 'play', 'Play');
    expect(t.get('ui', 'play')).toBe('Play');
    expect(t.get('ui', 'missing', 'fallback')).toBe('fallback');
    expect(t.has('ui', 'play')).toBe(true);
  });

  it('pseudolocalizes with ~30% expansion and brackets', () => {
    // "Play" (4) + round(4*0.3)=1 pad space, wrapped in brackets.
    expect(pseudolocalize('Play', 0.3)).toBe('[Play] ');
  });

  it('round-trips CSV and exports PO', () => {
    const t = new StringTable();
    t.set('ui', 'quit', 'Quit');
    const csv = t.toCsv();
    const restored = new StringTable();
    restored.loadCsv(csv);
    expect(restored.get('ui', 'quit')).toBe('Quit');
    expect(toPo(t)).toContain('msgid "ui.quit"');
  });
});